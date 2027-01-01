//! Cross-platform native crash capture, disk persistence, and dirty-exit sentinel.
//!
//! Captures crashes that Rust's `std::panic::set_hook` never sees:
//! - Unix fatal signals (`SIGSEGV`, `SIGABRT`, `SIGBUS`, `SIGILL`, `SIGFPE`) via an
//!   async-signal-safe raw-syscall writer.
//! - Windows fatal exceptions (`0xC0000005` Access Violation, stack overflow, etc.) via
//!   `SetUnhandledExceptionFilter`.
//! - Silent OOM kills, GPU driver crashes, and force-killed freezes via a `session_alive.json`
//!   dirty-exit sentinel written at startup, kept up to date while the app runs, and removed on
//!   clean shutdown. What it says last tells the causes apart (`how_it_ended`).
//!
//! All crashes are persisted to `pending_crash.json` on disk and deleted ONLY after the server
//! confirms delivery (HTTP 2xx), so offline or timed-out crashes are never lost.

use crate::event_log::Noted;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Mutex, OnceLock, PoisonError,
        atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub const PENDING_CRASH_FILE: &str = "pending_crash.json";
pub const SESSION_ALIVE_FILE: &str = "session_alive.json";
pub const MAX_PENDING_AGE_SECS: u64 = 7 * 86_400;

const VIEW_STARTUP: u8 = 0;
const VIEW_HOME: u8 = 1;
const VIEW_ROOM: u8 = 2;
const VIEW_DM: u8 = 3;
const VIEW_SETTINGS: u8 = 4;
const VIEW_GAMES: u8 = 5;
const VIEW_DOOR: u8 = 6;
const VIEW_DISCOVER: u8 = 7;
const VIEW_LOOT: u8 = 8;

/// How far the opening went: the process alone, its window, then the first turn of the window's loop.
const STEP_OPENING: u8 = 0;
const STEP_WINDOW: u8 = 1;
const STEP_TURNING: u8 = 2;

static CTX_VIEW: AtomicU8 = AtomicU8::new(VIEW_STARTUP);
static CTX_STEP: AtomicU8 = AtomicU8::new(STEP_OPENING);
static CTX_IN_CALL: AtomicBool = AtomicBool::new(false);
static CTX_IN_STREAM: AtomicBool = AtomicBool::new(false);
static CTX_WATCHING: AtomicBool = AtomicBool::new(false);
static SESSION_ACTIVE: AtomicBool = AtomicBool::new(false);
/// Something changed that the sentinel does not say yet.
static SENTINEL_LATE: AtomicBool = AtomicBool::new(false);
static LAST_SENTINEL_WRITE_SECS: AtomicU64 = AtomicU64::new(0);
static OPENED_AT_SECS: AtomicU64 = AtomicU64::new(0);
/// The app was asked to quit and is putting its things away.
static CLOSING: AtomicBool = AtomicBool::new(false);
/// How many times the window's own loop went round, and how many looks in a row found it had not.
static UI_TURNS: AtomicU64 = AtomicU64::new(0);
static UI_MISSED: AtomicU32 = AtomicU32::new(0);
static PANIC_NOTED_SECS: AtomicU64 = AtomicU64::new(0);
/// `UI_TURNS` at the last panic.
static PANIC_AT_TURN: AtomicU64 = AtomicU64::new(0);
/// Held to write the sentinel or to remove it, so that a late write never brings it back.
static SENTINEL: Mutex<()> = Mutex::new(());
/// How often the window's loop is looked at, and how often the sentinel is written when nothing changes.
const LOOK_EVERY: Duration = Duration::from_secs(5);
const ALIVE_EVERY_SECS: u64 = 30;
/// Looks without a turn after which the window counts as frozen: about 10 s.
const FROZEN_AFTER: u32 = 2;
/// The end of a panic nothing can catch comes at once, its report included (`send_panic_report_sync`).
const PANIC_ENDS_WITHIN_SECS: u64 = 10;
static ACTIVE_DIR: OnceLock<PathBuf> = OnceLock::new();
static ACTIVE_VERSION: OnceLock<String> = OnceLock::new();
static ACTIVE_SYSTEM: OnceLock<String> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PendingCrash {
    #[serde(rename = "where")]
    pub where_tag: String,
    pub message: String,
    pub version: String,
    pub system: String,
    #[serde(default)]
    pub created_at_secs: u64,
    /// When the session it tells of was opened, if the log of Windows may say how it ended; 0 otherwise.
    #[serde(default)]
    pub opened_at_secs: u64,
}

impl PendingCrash {
    /// Completes the report with what Windows noted between the opening of that session and the next launch.
    pub fn add_noted(&mut self, noted: &Noted) {
        let end = match noted {
            Noted::Crash { code, module } => format!("end=crashed exc=0x{code:08X} at={module}"),
            Noted::Hung => "end=hung".to_string(),
            Noted::Nothing => return self.message.push_str(" win_log=none"),
            Noted::Unread => return self.message.push_str(" win_log=unread"),
        };
        self.message = self.message.replacen("end=running", &end, 1);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionSentinel {
    pub version: String,
    pub system: String,
    /// When this was written: the last sign of life.
    pub started_at_secs: u64,
    /// 0 in what older versions wrote.
    #[serde(default)]
    pub opened_at_secs: u64,
    #[serde(default)]
    pub closing: bool,
    #[serde(default)]
    pub ui_missed: u32,
    /// Empty in what older versions wrote.
    #[serde(default)]
    pub step: String,
    #[serde(default)]
    pub view: String,
    #[serde(default)]
    pub in_call: bool,
    #[serde(default)]
    pub in_stream: bool,
    #[serde(default)]
    pub watching_stream: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionStartOutcome {
    pub had_prior_crash: bool,
    /// The last run died in native code while it showed a share: the graphics driver may have done it, on a
    /// thread of its own where nothing catches it.
    pub crashed_watching: bool,
}

impl PendingCrash {
    fn crashed_watching(&self) -> bool {
        self.where_tag == "native_crash" && self.message.contains(" watching=true")
    }
}

pub fn now_epoch_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn default_crash_dir() -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    let dir = crate::store::config_root()?.join("rooftop-native");
    let _ = fs::create_dir_all(&dir);
    Some(dir)
}

pub fn system_tag() -> String {
    let sys = format!("rust-{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    sys.chars().take(20).collect()
}

fn view_to_code(view: &str) -> u8 {
    match view {
        "home" => VIEW_HOME,
        "room" => VIEW_ROOM,
        "dm" => VIEW_DM,
        "settings" => VIEW_SETTINGS,
        "games" => VIEW_GAMES,
        "door" => VIEW_DOOR,
        "discover" => VIEW_DISCOVER,
        "loot" => VIEW_LOOT,
        _ => VIEW_STARTUP,
    }
}

fn code_to_view(code: u8) -> &'static str {
    match code {
        VIEW_HOME => "home",
        VIEW_ROOM => "room",
        VIEW_DM => "dm",
        VIEW_SETTINGS => "settings",
        VIEW_GAMES => "games",
        VIEW_DOOR => "door",
        VIEW_DISCOVER => "discover",
        VIEW_LOOT => "loot",
        _ => "startup",
    }
}

fn code_to_step(code: u8) -> &'static str {
    match code {
        STEP_OPENING => "opening",
        STEP_WINDOW => "window",
        _ => "turning",
    }
}

/// Update lock-free crash breadcrumbs so any subsequent panic, native signal, or dirty exit
/// carries minimal actionable state (`view`, `in_call`, `in_stream`, `watching`) with zero PII.
/// Called at each turn of the window's loop, which also shows that it still goes round.
pub fn set_context(view: &str, in_call: bool, in_stream: bool, watching_stream: bool) {
    UI_TURNS.fetch_add(1, Ordering::Relaxed);
    let code = view_to_code(view);
    let view_changed = CTX_VIEW.swap(code, Ordering::Relaxed) != code;
    let call_changed = CTX_IN_CALL.swap(in_call, Ordering::Relaxed) != in_call;
    let stream_changed = CTX_IN_STREAM.swap(in_stream, Ordering::Relaxed) != in_stream;
    let watching_changed = CTX_WATCHING.swap(watching_stream, Ordering::Relaxed) != watching_stream;
    let is_first_turn = CTX_STEP.swap(STEP_TURNING, Ordering::Relaxed) != STEP_TURNING;
    let changed = view_changed || call_changed || stream_changed || watching_changed || is_first_turn;
    if !changed || !SESSION_ACTIVE.load(Ordering::Relaxed) {
        return;
    }
    let now = now_epoch_secs();
    let prev = LAST_SENTINEL_WRITE_SECS.load(Ordering::Relaxed);
    if now.saturating_sub(prev) < 2 && !in_call && !is_first_turn {
        SENTINEL_LATE.store(true, Ordering::Relaxed);
        return;
    }
    write_active_sentinel(now);
}

/// Writes the sentinel of the running session; nothing once it ended cleanly.
fn write_active_sentinel(now: u64) {
    let _held = SENTINEL.lock().unwrap_or_else(PoisonError::into_inner);
    if !SESSION_ACTIVE.load(Ordering::Acquire) || !has_outlived_panic(now) {
        return;
    }
    SENTINEL_LATE.store(false, Ordering::Relaxed);
    LAST_SENTINEL_WRITE_SECS.store(now, Ordering::Relaxed);
    if let (Some(dir), Some(ver), Some(sys)) =
        (ACTIVE_DIR.get(), ACTIVE_VERSION.get(), ACTIVE_SYSTEM.get())
    {
        write_sentinel_in(dir, ver, sys, now);
    }
}

/// A panic took the sentinel away: it comes back once it is sure that the app outlived it, its window included.
fn has_outlived_panic(now: u64) -> bool {
    PANIC_NOTED_SECS.load(Ordering::Acquire) == 0
        || (!is_end_of_panic(true, now) && UI_TURNS.load(Ordering::Relaxed) != PANIC_AT_TURN.load(Ordering::Relaxed))
}

/// The window is there; its loop has not gone round yet.
pub fn note_window_open() {
    if CTX_STEP.fetch_max(STEP_WINDOW, Ordering::Relaxed) < STEP_WINDOW {
        write_active_sentinel(now_epoch_secs());
    }
}

/// The app is quitting: ended from here on, it did not crash in the middle of being used.
pub fn note_closing() {
    if !CLOSING.swap(true, Ordering::AcqRel) {
        write_active_sentinel(now_epoch_secs());
    }
}

/// One look at the window's loop, given its turns at the look before. True when it just froze or came back.
fn look_at_ui(turns_before: &mut u64) -> bool {
    let turns = UI_TURNS.load(Ordering::Relaxed);
    let was_frozen = UI_MISSED.load(Ordering::Relaxed) >= FROZEN_AFTER;
    // Before its first turn the window is only opening.
    let missed = if turns == 0 || turns != *turns_before {
        0
    } else {
        UI_MISSED.load(Ordering::Relaxed).saturating_add(1)
    };
    *turns_before = turns;
    UI_MISSED.store(missed, Ordering::Relaxed);
    was_frozen != (missed >= FROZEN_AFTER)
}

/// Is it time to write the sentinel, after one look at the window's loop?
fn is_write_due(has_changed: bool, now: u64) -> bool {
    has_changed
        || SENTINEL_LATE.load(Ordering::Relaxed)
        || now.saturating_sub(LAST_SENTINEL_WRITE_SECS.load(Ordering::Relaxed)) >= ALIVE_EVERY_SECS
}

/// Keeps the sentinel true from a thread of its own: a frozen window cannot say that it is.
fn spawn_alive_thread() {
    let _ = std::thread::Builder::new().name("rooftop-alive".to_string()).spawn(|| {
        let mut turns = 0;
        loop {
            std::thread::sleep(LOOK_EVERY);
            let has_changed = look_at_ui(&mut turns);
            let now = now_epoch_secs();
            if is_write_due(has_changed, now) {
                write_active_sentinel(now);
            }
        }
    });
}

/// When the computer was started, by the clock of now.
fn booted_at_secs(now_secs: u64) -> Option<u64> {
    #[cfg(target_os = "windows")]
    let up = {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetTickCount64() -> u64;
        }
        Some(unsafe { GetTickCount64() } / 1000)
    };
    #[cfg(target_os = "linux")]
    let up = fs::read_to_string("/proc/uptime")
        .ok()
        .and_then(|raw| raw.split('.').next()?.trim().parse::<u64>().ok());
    #[cfg(target_os = "macos")]
    let up = {
        let mut at = libc::timeval { tv_sec: 0, tv_usec: 0 };
        let mut len = std::mem::size_of::<libc::timeval>();
        let got = unsafe {
            libc::sysctlbyname(
                c"kern.boottime".as_ptr(),
                (&raw mut at).cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        };
        (got == 0 && at.tv_sec > 0).then(|| now_secs.saturating_sub(at.tv_sec as u64))
    };
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    let up: Option<u64> = None;
    up.map(|secs| now_secs.saturating_sub(secs))
}

/// What the last session was doing when it was cut, as far as its sentinel tells. `restarted`: the
/// computer was started since, so it may have lost its power or its system with the app open.
/// `running`: the app alone went, killed or crashed without a word.
fn how_it_ended(prev: &SessionSentinel, booted_at: Option<u64>) -> &'static str {
    if prev.opened_at_secs == 0 {
        "unknown"
    } else if prev.closing {
        "closing"
    } else if prev.ui_missed >= FROZEN_AFTER {
        "frozen"
    } else if booted_at.is_some_and(|at| at > prev.started_at_secs) {
        "restarted"
    } else {
        "running"
    }
}

fn lasted(secs: u64) -> &'static str {
    match secs {
        0..60 => "lt1m",
        60..600 => "1_10m",
        600..3600 => "10_60m",
        _ => "1h+",
    }
}

pub fn context_summary() -> String {
    let view = code_to_view(CTX_VIEW.load(Ordering::Relaxed));
    let in_call = CTX_IN_CALL.load(Ordering::Relaxed);
    let in_stream = CTX_IN_STREAM.load(Ordering::Relaxed);
    let watching = CTX_WATCHING.load(Ordering::Relaxed);
    format!("view={view} in_call={in_call} in_stream={in_stream} watching={watching}")
}

fn write_sentinel_in(dir: &Path, version: &str, system: &str, now_secs: u64) {
    let sentinel = SessionSentinel {
        version: version.to_string(),
        system: system.to_string(),
        started_at_secs: now_secs,
        // One written for a session never opened here (tests) opens with it.
        opened_at_secs: match OPENED_AT_SECS.load(Ordering::Relaxed) {
            0 => now_secs,
            at => at,
        },
        closing: CLOSING.load(Ordering::Relaxed),
        ui_missed: UI_MISSED.load(Ordering::Relaxed),
        step: code_to_step(CTX_STEP.load(Ordering::Relaxed)).to_string(),
        view: code_to_view(CTX_VIEW.load(Ordering::Relaxed)).to_string(),
        in_call: CTX_IN_CALL.load(Ordering::Relaxed),
        in_stream: CTX_IN_STREAM.load(Ordering::Relaxed),
        watching_stream: CTX_WATCHING.load(Ordering::Relaxed),
    };
    if let Ok(raw) = serde_json::to_string(&sentinel) {
        let _ = fs::write(dir.join(SESSION_ALIVE_FILE), raw);
    }
}

/// Inspect the previous session state on startup:
/// 1. Preserve any valid `pending_crash.json` (from a panic or native signal).
/// 2. Otherwise, if `session_alive.json` was left behind, synthesize a `dirty_exit` pending crash, unless the whole
///    computer was cut with the app.
/// 3. Write a fresh `session_alive.json` sentinel for the new session.
pub fn init_session_in(
    dir: &Path,
    version: &str,
    system: &str,
    now_secs: u64,
) -> SessionStartOutcome {
    init_session_since(dir, version, system, now_secs, booted_at_secs(now_secs))
}

fn init_session_since(
    dir: &Path,
    version: &str,
    system: &str,
    now_secs: u64,
    booted_at: Option<u64>,
) -> SessionStartOutcome {
    let _ = fs::create_dir_all(dir);
    let mut had_prior_crash = false;
    let mut crashed_watching = false;

    if let Some(last) = read_valid_pending_crash(dir, now_secs) {
        had_prior_crash = true;
        crashed_watching = last.crashed_watching();
        let _ = fs::remove_file(dir.join(SESSION_ALIVE_FILE));
    } else if let Ok(raw) = fs::read_to_string(dir.join(SESSION_ALIVE_FILE)) {
        let _ = fs::remove_file(dir.join(SESSION_ALIVE_FILE));
        if let Ok(prev) = serde_json::from_str::<SessionSentinel>(&raw) {
            let age = now_secs.saturating_sub(prev.started_at_secs);
            let end = how_it_ended(&prev, booted_at);
            // The computer lost its power or its system: the app did nothing wrong, and nobody can mend it there.
            if age <= MAX_PENDING_AGE_SECS && end != "restarted" {
                let step = if prev.step.is_empty() { String::new() } else { format!(" step={}", prev.step) };
                let view = if prev.view.is_empty() { "unknown" } else { &prev.view };
                // What follows « more: » changes from one time to the next for the same cause, and does
                // not make another report.
                let msg = format!(
                    "unclean previous exit end={end}{step} prev_v={} view={} in_call={} in_stream={} watching={} more: open_for={} back_after={}",
                    prev.version,
                    view,
                    prev.in_call,
                    prev.in_stream,
                    prev.watching_stream,
                    if prev.opened_at_secs == 0 { "unknown" } else { lasted(prev.started_at_secs.saturating_sub(prev.opened_at_secs)) },
                    lasted(age),
                );
                // Windows may have noted what the app could not say itself.
                let opened_at_secs = match end {
                    "running" if prev.system.starts_with("rust-windows") => prev.opened_at_secs,
                    _ => 0,
                };
                let pending = PendingCrash {
                    where_tag: "dirty_exit".to_string(),
                    message: msg,
                    version: prev.version,
                    system: if prev.system.is_empty() {
                        system.to_string()
                    } else {
                        prev.system
                    },
                    created_at_secs: now_secs,
                    opened_at_secs,
                };
                if let Ok(payload) = serde_json::to_string(&pending) {
                    let _ = fs::write(dir.join(PENDING_CRASH_FILE), payload);
                    had_prior_crash = true;
                }
            }
        }
    }

    write_sentinel_in(dir, version, system, now_secs);
    SessionStartOutcome { had_prior_crash, crashed_watching }
}

/// Initialize the production crash directory, dirty-exit sentinel, and native signal/SEH handlers.
pub fn init_runtime_session(version: &str) -> SessionStartOutcome {
    let Some(dir) = default_crash_dir() else {
        return SessionStartOutcome {
            had_prior_crash: false,
            crashed_watching: false,
        };
    };
    let sys = system_tag();
    let _ = ACTIVE_DIR.set(dir.clone());
    let _ = ACTIVE_VERSION.set(version.to_string());
    let _ = ACTIVE_SYSTEM.set(sys.clone());
    let now = now_epoch_secs();
    OPENED_AT_SECS.store(now, Ordering::Relaxed);
    let outcome = init_session_in(&dir, version, &sys, now);
    LAST_SENTINEL_WRITE_SECS.store(now, Ordering::Relaxed);
    SESSION_ACTIVE.store(true, Ordering::Relaxed);
    install_native_crash_handlers(&dir, version, &sys);
    spawn_alive_thread();
    outcome
}

/// Persist a panic payload to `pending_crash.json` synchronously so offline or timed-out panics
/// are reliably flushed on next startup. Also clears `session_alive.json` to avoid double-reporting.
pub fn persist_panic_in(dir: &Path, version: &str, system: &str, message: &str, now_secs: u64) {
    let _ = fs::create_dir_all(dir);
    let pending = PendingCrash {
        where_tag: "panic".to_string(),
        message: message.chars().take(380).collect(),
        version: version.to_string(),
        system: system.to_string(),
        created_at_secs: now_secs,
        opened_at_secs: 0,
    };
    if let Ok(payload) = serde_json::to_string(&pending) {
        let _ = fs::write(dir.join(PENDING_CRASH_FILE), payload);
        PANIC_AT_TURN.store(UI_TURNS.load(Ordering::Relaxed), Ordering::Relaxed);
        PANIC_NOTED_SECS.store(now_secs, Ordering::Release);
    }
    let _ = fs::remove_file(dir.join(SESSION_ALIVE_FILE));
}

/// A panic that nothing can catch (in a function called from C) ends with an abort: the report of the
/// panic, with its words and its place, says more than the number of that signal.
fn is_end_of_panic(is_abort: bool, now_secs: u64) -> bool {
    let noted = PANIC_NOTED_SECS.load(Ordering::Acquire);
    is_abort && noted > 0 && now_secs.saturating_sub(noted) <= PANIC_ENDS_WITHIN_SECS
}

pub fn persist_panic(message: &str) {
    if let (Some(dir), Some(ver), Some(sys)) =
        (ACTIVE_DIR.get(), ACTIVE_VERSION.get(), ACTIVE_SYSTEM.get())
    {
        persist_panic_in(dir, ver, sys, message, now_epoch_secs());
    } else if let Some(dir) = default_crash_dir() {
        persist_panic_in(
            &dir,
            &crate::protocol::app_version().to_string(),
            &system_tag(),
            message,
            now_epoch_secs(),
        );
    }
}

pub fn mark_clean_exit_in(dir: &Path) {
    let _ = fs::remove_file(dir.join(SESSION_ALIVE_FILE));
}

pub fn mark_clean_exit() {
    let _held = SENTINEL.lock().unwrap_or_else(PoisonError::into_inner);
    if !SESSION_ACTIVE.swap(false, Ordering::AcqRel) {
        return;
    }
    if let Some(dir) = ACTIVE_DIR.get() {
        mark_clean_exit_in(dir);
    } else if let Some(dir) = default_crash_dir() {
        mark_clean_exit_in(&dir);
    }
}

/// Re-arm the session-alive sentinel in a directory (used when an update launch fails
/// or a Windows session shutdown is cancelled after `mark_clean_exit`).
pub fn restore_session_sentinel_in(dir: &Path, version: &str, system: &str, now_secs: u64) {
    let _ = fs::create_dir_all(dir);
    write_sentinel_in(dir, version, system, now_secs);
}

/// Re-arm the active production session sentinel after a cancelled shutdown or failed update launch.
/// No-op when this process never initialized a production crash session (tests, headless, ephemeral).
pub fn restore_session_sentinel() {
    let (Some(dir), Some(ver), Some(sys)) =
        (ACTIVE_DIR.get(), ACTIVE_VERSION.get(), ACTIVE_SYSTEM.get())
    else {
        return;
    };
    let _held = SENTINEL.lock().unwrap_or_else(PoisonError::into_inner);
    CLOSING.store(false, Ordering::Release);
    if SESSION_ACTIVE.swap(true, Ordering::AcqRel) {
        return;
    }
    let now = now_epoch_secs();
    restore_session_sentinel_in(dir, ver, sys, now);
    LAST_SENTINEL_WRITE_SECS.store(now, Ordering::Relaxed);
}

/// Read and validate `pending_crash.json`. Removes corrupt or expired (> 7d) files automatically.
pub fn read_valid_pending_crash(dir: &Path, now_secs: u64) -> Option<PendingCrash> {
    let path = dir.join(PENDING_CRASH_FILE);
    let raw = fs::read_to_string(&path).ok()?;
    let parsed = match serde_json::from_str::<PendingCrash>(&raw) {
        Ok(p) => p,
        Err(_) => {
            let _ = fs::remove_file(&path);
            return None;
        }
    };
    let valid_where = !parsed.where_tag.is_empty() && parsed.where_tag.len() <= 40;
    let valid_msg = parsed.message.trim().len() >= 4;
    let expired = parsed.created_at_secs > 0
        && now_secs.saturating_sub(parsed.created_at_secs) > MAX_PENDING_AGE_SECS;
    if !valid_where || !valid_msg || expired {
        let _ = fs::remove_file(&path);
        return None;
    }
    Some(parsed)
}

pub fn clear_pending_crash_in(dir: &Path) {
    let _ = fs::remove_file(dir.join(PENDING_CRASH_FILE));
}

pub fn clear_pending_crash() {
    if let Some(dir) = ACTIVE_DIR.get() {
        clear_pending_crash_in(dir);
    } else if let Some(dir) = default_crash_dir() {
        clear_pending_crash_in(&dir);
    }
}

pub fn active_or_default_dir() -> Option<PathBuf> {
    ACTIVE_DIR.get().cloned().or_else(default_crash_dir)
}

// ---- Async-signal-safe / SEH-safe native crash handlers (zero heap, zero locks) ----

struct StackBuf {
    data: [u8; 1024],
    len: usize,
}

impl StackBuf {
    const fn new() -> Self {
        Self {
            data: [0; 1024],
            len: 0,
        }
    }

    fn push_bytes(&mut self, src: &[u8]) {
        let avail = self.data.len().saturating_sub(self.len);
        let n = src.len().min(avail);
        self.data[self.len..self.len + n].copy_from_slice(&src[..n]);
        self.len += n;
    }

    fn push_sanitized(&mut self, src: &[u8]) {
        for &b in src {
            if self.len >= self.data.len() {
                break;
            }
            if b == b'"' || b == b'\\' || b < 0x20 || b >= 0x7f {
                continue;
            }
            self.data[self.len] = b;
            self.len += 1;
        }
    }

    fn push_u32_dec(&mut self, mut n: u32) {
        let mut tmp = [0u8; 10];
        let mut i = 0;
        if n == 0 {
            self.push_bytes(b"0");
            return;
        }
        while n > 0 {
            tmp[i] = b'0' + (n % 10) as u8;
            n /= 10;
            i += 1;
        }
        while i > 0 {
            i -= 1;
            self.push_bytes(&[tmp[i]]);
        }
    }

    fn push_u32_hex(&mut self, n: u32) {
        const HEX: &[u8; 16] = b"0123456789ABCDEF";
        self.push_bytes(b"0x");
        for shift in (0..8).rev() {
            let nib = ((n >> (shift * 4)) & 0xF) as usize;
            self.push_bytes(&[HEX[nib]]);
        }
    }

    fn push_usize_hex(&mut self, n: usize) {
        const HEX: &[u8; 16] = b"0123456789ABCDEF";
        self.push_bytes(b"0x");
        if n == 0 {
            self.push_bytes(b"0");
            return;
        }
        let mut tmp = [0u8; 16];
        let mut len = 0usize;
        let mut v = n;
        while v > 0 && len < tmp.len() {
            tmp[len] = HEX[v & 0xF];
            v >>= 4;
            len += 1;
        }
        while len > 0 {
            len -= 1;
            self.push_bytes(&[tmp[len]]);
        }
    }

    fn as_bytes(&self) -> &[u8] {
        &self.data[..self.len]
    }
}

/// Optional privacy-safe fault location recorded by a native crash handler (basename + RVA, no paths).
struct FaultLocation<'a> {
    module: &'a [u8],
    offset: usize,
    access_op: Option<u8>,
    /// The type of a C++ exception nobody caught, as its compiler wrote it.
    thrown: &'a [u8],
    /// The code it came through, nearest first, without the system's own: a C++ exception always says it is at the
    /// function of Windows that throws them.
    through: &'a [u8],
}

const THROWN_LONGEST: usize = 80;

/// The name of the type thrown, from what the Microsoft compiler gives `_CxxThrowException` (Rust's panics too). Offsets
/// are counted from `image`, the library that throws.
///
/// # Safety
/// `throw_info` and `image` come from an exception whose code is `CPP_EXCEPTION`.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
unsafe fn thrown_type(throw_info: *const u8, image: *const u8, name: &mut [u8; THROWN_LONGEST]) -> usize {
    if throw_info.is_null() || image.is_null() {
        return 0;
    }
    let at = |base: *const u8, offset: usize| unsafe { base.add(offset).cast::<u32>().read_unaligned() as usize };
    // ThrowInfo.pCatchableTypeArray, its first CatchableType, its pType, and the name after two pointers.
    let array = at(throw_info, 12);
    if array == 0 || at(image, array) == 0 {
        return 0;
    }
    let first = at(image, array + 4);
    if first == 0 {
        return 0;
    }
    let described = at(image, first + 4);
    if described == 0 {
        return 0;
    }
    let text = unsafe { image.add(described + 2 * size_of::<usize>()) };
    let mut len = 0;
    while len < name.len() {
        let b = unsafe { *text.add(len) };
        if b == 0 {
            break;
        }
        name[len] = b;
        len += 1;
    }
    len
}

/// The libraries every exception goes through: they say nothing of where it comes from.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn is_throwing_library(module: &[u8]) -> bool {
    [b"ntdll.".as_slice(), b"kernel32.", b"kernelbase.", b"ucrtbase.", b"vcruntime", b"msvcp"]
        .iter()
        .any(|start| module.len() >= start.len() && module[..start.len()].eq_ignore_ascii_case(start))
}

/// Strip directory components from a stack-allocated OS module path so crash reports never carry
/// drive letters, usernames, or install paths.
#[cfg_attr(not(any(target_os = "windows", test)), allow(dead_code))]
fn module_basename(path: &[u8]) -> &[u8] {
    let mut start = 0;
    for (idx, &b) in path.iter().enumerate() {
        if b == b'\\' || b == b'/' {
            start = idx + 1;
        }
    }
    &path[start..]
}

fn format_native_crash_json(
    out: &mut StackBuf,
    kind_label: &[u8],
    code: u32,
    is_hex: bool,
    fault: Option<&FaultLocation<'_>>,
    version: &[u8],
    system: &[u8],
) {
    let view = code_to_view(CTX_VIEW.load(Ordering::Relaxed)).as_bytes();
    let in_call = if CTX_IN_CALL.load(Ordering::Relaxed) {
        b"true".as_slice()
    } else {
        b"false".as_slice()
    };
    let in_stream = if CTX_IN_STREAM.load(Ordering::Relaxed) {
        b"true".as_slice()
    } else {
        b"false".as_slice()
    };
    let watching = if CTX_WATCHING.load(Ordering::Relaxed) {
        b"true".as_slice()
    } else {
        b"false".as_slice()
    };

    out.push_bytes(b"{\"where\":\"native_crash\",\"message\":\"");
    out.push_sanitized(kind_label);
    if is_hex {
        out.push_u32_hex(code);
    } else {
        out.push_u32_dec(code);
    }
    if let Some(loc) = fault {
        if let Some(op) = loc.access_op {
            out.push_bytes(b" op=");
            out.push_bytes(&[op]);
        }
        if !loc.module.is_empty() {
            out.push_bytes(b" at=");
            out.push_sanitized(loc.module);
            out.push_bytes(b"+");
            out.push_usize_hex(loc.offset);
        }
        if !loc.thrown.is_empty() {
            out.push_bytes(b" cpp=");
            out.push_sanitized(loc.thrown);
        }
    }
    out.push_bytes(b" view=");
    out.push_bytes(view);
    out.push_bytes(b" in_call=");
    out.push_bytes(in_call);
    out.push_bytes(b" in_stream=");
    out.push_bytes(in_stream);
    out.push_bytes(b" watching=");
    out.push_bytes(watching);
    // What follows « more: » does not make another report.
    if let Some(loc) = fault.filter(|loc| !loc.through.is_empty()) {
        out.push_bytes(b" more: through=");
        out.push_sanitized(loc.through);
    }
    out.push_bytes(b"\",\"version\":\"");
    out.push_sanitized(version);
    out.push_bytes(b"\",\"system\":\"");
    out.push_sanitized(system);
    out.push_bytes(b"\",\"created_at_secs\":0}");
}

#[cfg(unix)]
mod platform_crash {
    use super::{PENDING_CRASH_FILE, StackBuf, format_native_crash_json, is_end_of_panic, now_epoch_secs};
    use libc::{SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGSEGV};
    use std::path::Path;
    use std::sync::OnceLock;

    #[cfg(target_os = "macos")]
    const O_WRONLY_CREAT_TRUNC: i32 = 0x0001 | 0x0200 | 0x0400;
    #[cfg(not(target_os = "macos"))]
    const O_WRONLY_CREAT_TRUNC: i32 = 0x0001 | 0x0040 | 0x0200;

    static CRASH_PATH_CSTR: OnceLock<Vec<u8>> = OnceLock::new();
    static VER_BYTES: OnceLock<Vec<u8>> = OnceLock::new();
    static SYS_BYTES: OnceLock<Vec<u8>> = OnceLock::new();

    unsafe extern "C" {
        fn open(path: *const std::ffi::c_char, oflag: std::ffi::c_int, ...) -> std::ffi::c_int;
        fn write(fd: std::ffi::c_int, buf: *const std::ffi::c_void, count: usize) -> isize;
        fn close(fd: std::ffi::c_int) -> std::ffi::c_int;
    }

    extern "C" fn unix_signal_handler(sig: std::ffi::c_int) {
        if is_end_of_panic(sig == SIGABRT, now_epoch_secs()) {
            // Its report is already on disk.
        } else if let (Some(path), Some(ver), Some(sys)) =
            (CRASH_PATH_CSTR.get(), VER_BYTES.get(), SYS_BYTES.get())
        {
            let mut buf = StackBuf::new();
            format_native_crash_json(&mut buf, b"sig=", sig.max(0) as u32, false, None, ver, sys);
            let bytes = buf.as_bytes();
            unsafe {
                let fd = open(
                    path.as_ptr().cast::<std::ffi::c_char>(),
                    O_WRONLY_CREAT_TRUNC,
                    0o600u32 as std::ffi::c_uint,
                );
                if fd >= 0 {
                    let _ = write(fd, bytes.as_ptr().cast::<std::ffi::c_void>(), bytes.len());
                    let _ = close(fd);
                }
            }
        }
        unsafe {
            // Reset to default handler and re-raise so the OS preserves normal crash termination.
            libc::signal(sig, libc::SIG_DFL);
            libc::raise(sig);
        }
    }

    pub fn install(dir: &Path, version: &str, system: &str) {
        use std::os::unix::ffi::OsStrExt;
        let mut path_bytes = dir.join(PENDING_CRASH_FILE).as_os_str().as_bytes().to_vec();
        path_bytes.push(0);
        let _ = CRASH_PATH_CSTR.set(path_bytes);
        let _ = VER_BYTES.set(version.as_bytes().to_vec());
        let _ = SYS_BYTES.set(system.as_bytes().to_vec());

        let fn_addr = unix_signal_handler as *const () as usize;
        for sig in [SIGSEGV, SIGABRT, SIGBUS, SIGILL, SIGFPE] {
            // On the spare stack Rust gives each of its threads: with the ordinary one full, a handler
            // that runs there never starts. A thread without a spare one keeps its own.
            unsafe {
                let mut action: libc::sigaction = std::mem::zeroed();
                action.sa_sigaction = fn_addr;
                action.sa_flags = libc::SA_ONSTACK;
                libc::sigemptyset(&mut action.sa_mask);
                libc::sigaction(sig, &action, std::ptr::null_mut());
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod platform_crash {
    use super::{
        FaultLocation, PENDING_CRASH_FILE, StackBuf, THROWN_LONGEST, format_native_crash_json, is_end_of_panic,
        is_throwing_library, module_basename, now_epoch_secs, thrown_type,
    };
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::OnceLock;

    const GENERIC_WRITE: u32 = 0x4000_0000;
    const CREATE_ALWAYS: u32 = 2;
    const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
    const INVALID_HANDLE_VALUE: *mut c_void = (-1isize) as *mut c_void;
    const EXCEPTION_CONTINUE_SEARCH: i32 = 0;
    const EXCEPTION_ACCESS_VIOLATION: u32 = 0xC000_0005;
    const EXCEPTION_IN_PAGE_ERROR: u32 = 0xC000_0006;
    const GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT: u32 = 0x0000_0002;
    const GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS: u32 = 0x0000_0004;
    const CPP_EXCEPTION: u32 = 0xE06D_7363;
    const STACK_OVERFLOW_GUARD_BYTES: u32 = 32 * 1024;

    #[repr(C)]
    struct ExceptionRecord {
        exception_code: u32,
        exception_flags: u32,
        exception_record: *const ExceptionRecord,
        exception_address: *const c_void,
        number_parameters: u32,
        exception_information: [usize; 15],
    }

    #[repr(C)]
    struct ExceptionPointers {
        exception_record: *const ExceptionRecord,
        context_record: *const c_void,
    }

    type UnhandledFilter = unsafe extern "system" fn(*const ExceptionPointers) -> i32;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetUnhandledExceptionFilter(filter: Option<UnhandledFilter>) -> Option<UnhandledFilter>;
        fn SetThreadStackGuarantee(stack_size_in_bytes: *mut u32) -> i32;
        fn GetModuleHandleExW(
            dw_flags: u32,
            lp_module_name: *const c_void,
            ph_module: *mut *mut c_void,
        ) -> i32;
        fn GetModuleFileNameA(h_module: *mut c_void, lp_filename: *mut u8, n_size: u32) -> u32;
        fn CreateFileW(
            lp_file_name: *const u16,
            dw_desired_access: u32,
            dw_share_mode: u32,
            lp_security_attributes: *const c_void,
            dw_creation_disposition: u32,
            dw_flags_and_attributes: u32,
            h_template_file: *mut c_void,
        ) -> *mut c_void;
        fn WriteFile(
            h_file: *mut c_void,
            lp_buffer: *const u8,
            n_number_of_bytes_to_write: u32,
            lp_number_of_bytes_written: *mut u32,
            lp_overlapped: *mut c_void,
        ) -> i32;
        fn CloseHandle(h_object: *mut c_void) -> i32;
        fn RtlCaptureStackBackTrace(skip: u32, wanted: u32, frames: *mut *const c_void, hash: *mut u32) -> u16;
    }

    static CRASH_PATH_UTF16: OnceLock<Vec<u16>> = OnceLock::new();
    static VER_BYTES: OnceLock<Vec<u8>> = OnceLock::new();
    static SYS_BYTES: OnceLock<Vec<u8>> = OnceLock::new();

    /// The library that holds `addr`, and where in it.
    fn module_at(addr: *const c_void, path: &mut [u8; 260]) -> (&[u8], usize) {
        let mut hmod: *mut c_void = std::ptr::null_mut();
        let flags = GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT;
        if addr.is_null() || unsafe { GetModuleHandleExW(flags, addr, &mut hmod) } == 0 || hmod.is_null() {
            return (b"", 0);
        }
        let len = unsafe { GetModuleFileNameA(hmod, path.as_mut_ptr(), path.len() as u32) } as usize;
        (module_basename(&path[..len.min(path.len())]), (addr as usize).saturating_sub(hmod as usize))
    }

    /// The first three places of this thread's stack before `addr`, out of the libraries that throw.
    fn came_through(addr: *const c_void, out: &mut StackBuf) {
        const PLACES: usize = 3;
        let mut frames = [std::ptr::null::<c_void>(); 62];
        let found = unsafe {
            RtlCaptureStackBackTrace(0, frames.len() as u32, frames.as_mut_ptr(), std::ptr::null_mut())
        } as usize;
        let frames = &frames[..found.min(frames.len())];
        // Above it is this very report being written.
        let Some(at) = frames.iter().position(|&frame| frame == addr) else {
            return;
        };
        let mut places = 0;
        for &frame in &frames[at + 1..] {
            let mut path = [0u8; 260];
            let (module, offset) = module_at(frame, &mut path);
            if module.is_empty() || is_throwing_library(module) {
                continue;
            }
            if places > 0 {
                out.push_bytes(b",");
            }
            out.push_sanitized(&module[..module.len().min(40)]);
            out.push_bytes(b"+");
            out.push_usize_hex(offset);
            places += 1;
            if places == PLACES {
                break;
            }
        }
    }

    fn write_report(code: u32, fault: &FaultLocation<'_>) {
        let (Some(path), Some(ver), Some(sys)) = (CRASH_PATH_UTF16.get(), VER_BYTES.get(), SYS_BYTES.get()) else {
            return;
        };
        let mut buf = StackBuf::new();
        format_native_crash_json(&mut buf, b"exc=", code, true, Some(fault), ver, sys);
        let bytes = buf.as_bytes();
        unsafe {
            let handle = CreateFileW(
                path.as_ptr(),
                GENERIC_WRITE,
                0,
                std::ptr::null(),
                CREATE_ALWAYS,
                FILE_ATTRIBUTE_NORMAL,
                std::ptr::null_mut(),
            );
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                let mut written: u32 = 0;
                let _ = WriteFile(
                    handle,
                    bytes.as_ptr(),
                    bytes.len() as u32,
                    &mut written,
                    std::ptr::null_mut(),
                );
                let _ = CloseHandle(handle);
            }
        }
    }

    unsafe extern "system" fn windows_seh_handler(info: *const ExceptionPointers) -> i32 {
        let mut code = 0u32;
        let mut addr = std::ptr::null::<c_void>();
        let mut access_op: Option<u8> = None;
        if !info.is_null() {
            let rec = unsafe { (*info).exception_record };
            if !rec.is_null() {
                code = unsafe { (*rec).exception_code };
                addr = unsafe { (*rec).exception_address };
                if (code == EXCEPTION_ACCESS_VIOLATION || code == EXCEPTION_IN_PAGE_ERROR)
                    && unsafe { (*rec).number_parameters } >= 1
                {
                    access_op = match unsafe { (*rec).exception_information[0] } {
                        0 => Some(b'r'),
                        1 => Some(b'w'),
                        8 => Some(b'x'),
                        _ => None,
                    };
                }
            }
        }
        // A panic that reached the end of its thread: its report, with its words, is already on disk.
        if is_end_of_panic(code == CPP_EXCEPTION, now_epoch_secs()) {
            return EXCEPTION_CONTINUE_SEARCH;
        }
        let mut mod_path = [0u8; 260];
        let (mod_name, mod_rva) = module_at(addr, &mut mod_path);
        let mut fault = FaultLocation { module: mod_name, offset: mod_rva, access_op, thrown: b"", through: b"" };
        write_report(code, &fault);

        // Written again with what has to be read from memory: if that fails, the first one stays.
        let mut name = [0u8; THROWN_LONGEST];
        if code == CPP_EXCEPTION {
            let rec = unsafe { &*(*info).exception_record };
            if rec.number_parameters >= 4 {
                let [_, _, throw_info, image, ..] = rec.exception_information;
                let len = unsafe { thrown_type(throw_info as *const u8, image as *const u8, &mut name) };
                fault.thrown = &name[..len];
            }
        }
        let mut through = StackBuf::new();
        came_through(addr, &mut through);
        fault.through = through.as_bytes();
        if !fault.thrown.is_empty() || !fault.through.is_empty() {
            write_report(code, &fault);
        }
        EXCEPTION_CONTINUE_SEARCH
    }

    pub fn install(dir: &Path, version: &str, system: &str) {
        let mut wide: Vec<u16> = dir
            .join(PENDING_CRASH_FILE)
            .as_os_str()
            .encode_wide()
            .collect();
        wide.push(0);
        let _ = CRASH_PATH_UTF16.set(wide);
        let _ = VER_BYTES.set(version.as_bytes().to_vec());
        let _ = SYS_BYTES.set(system.as_bytes().to_vec());
        // Reserve stack space so stack-overflow exceptions (0xC00000FD) can run our SEH writer.
        let mut guard = STACK_OVERFLOW_GUARD_BYTES;
        unsafe {
            let _ = SetThreadStackGuarantee(&mut guard);
            let _ = SetUnhandledExceptionFilter(Some(windows_seh_handler));
        }
    }
}

#[cfg(not(any(unix, target_os = "windows")))]
mod platform_crash {
    use std::path::Path;
    pub fn install(_dir: &Path, _version: &str, _system: &str) {}
}

pub fn install_native_crash_handlers(dir: &Path, version: &str, system: &str) {
    if cfg!(test) {
        return;
    }
    platform_crash::install(dir, version, system);
}

#[cfg(test)]
mod tests {
    use super::*;
    use parking_lot::Mutex;

    static CTX_TEST_LOCK: Mutex<()> = Mutex::new(());

    fn temp_dir(label: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "rooftop-crash-guard-{label}-{}-{}",
            std::process::id(),
            now_epoch_secs()
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn clean_exit_produces_no_dirty_exit_report_on_next_launch() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("clean");
        let now = 1_800_000_000;
        let first = init_session_in(&dir, "3250", "rust-linux-x86_64", now);
        assert!(!first.had_prior_crash);
        assert!(dir.join(SESSION_ALIVE_FILE).exists());

        mark_clean_exit_in(&dir);
        assert!(!dir.join(SESSION_ALIVE_FILE).exists());

        let second = init_session_in(&dir, "3251", "rust-linux-x86_64", now + 60);
        assert!(!second.had_prior_crash);
        assert!(read_valid_pending_crash(&dir, now + 60).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn restore_session_sentinel_rearms_dirty_exit_after_failed_update_or_cancelled_shutdown() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("restore-sentinel");
        let now = 1_800_000_000;
        let first = init_session_in(&dir, "3587", "rust-windows-x86_64", now);
        assert!(!first.had_prior_crash);
        assert!(dir.join(SESSION_ALIVE_FILE).exists());

        // Marking clean exit (e.g. before spawning silent updater or on WM_QUERYENDSESSION) clears sentinel.
        mark_clean_exit_in(&dir);
        assert!(!dir.join(SESSION_ALIVE_FILE).exists());

        // If updater launch fails or Windows shutdown is cancelled (WM_ENDSESSION wparam=0), sentinel returns.
        restore_session_sentinel_in(&dir, "3587", "rust-windows-x86_64", now + 30);
        assert!(dir.join(SESSION_ALIVE_FILE).exists());

        // A real crash afterwards is still caught on next launch.
        let second = init_session_in(&dir, "3587", "rust-windows-x86_64", now + 90);
        assert!(second.had_prior_crash);
        let pending = read_valid_pending_crash(&dir, now + 90).expect("dirty_exit after restore");
        assert_eq!(pending.where_tag, "dirty_exit");
        assert_eq!(pending.version, "3587");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mark_clean_exit_is_idempotent_when_session_not_active() {
        let _guard = CTX_TEST_LOCK.lock();
        SESSION_ACTIVE.store(false, Ordering::Release);
        // Must be a no-op when called from an ephemeral/headless process or called twice.
        mark_clean_exit();
        assert!(!SESSION_ACTIVE.load(Ordering::Acquire));
    }

    #[test]
    fn unclean_exit_synthesizes_dirty_exit_pending_crash_with_previous_context() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("dirty");
        let now = 1_800_000_000;
        set_context("room", true, false, true);
        let first = init_session_in(&dir, "3250", "rust-windows-x86_64", now);
        assert!(!first.had_prior_crash);

        // Simulate abrupt crash/OOM/kill (no mark_clean_exit_in call).
        let second = init_session_in(&dir, "3251", "rust-windows-x86_64", now + 120);
        assert!(second.had_prior_crash);

        let pending = read_valid_pending_crash(&dir, now + 120).expect("dirty_exit pending crash");
        assert_eq!(pending.where_tag, "dirty_exit");
        assert_eq!(pending.version, "3250");
        assert_eq!(pending.system, "rust-windows-x86_64");
        assert!(pending.message.contains("view=room"));
        assert!(pending.message.contains("in_call=true"));
        assert!(pending.message.contains("watching=true"));

        // Stays on disk until explicitly cleared (HTTP 2xx).
        assert!(read_valid_pending_crash(&dir, now + 125).is_some());
        clear_pending_crash_in(&dir);
        assert!(read_valid_pending_crash(&dir, now + 125).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_dirty_exit_says_how_the_session_ended() {
        let prev = SessionSentinel {
            version: "3905".into(),
            system: "rust-windows-x86_64".into(),
            started_at_secs: 1_000,
            opened_at_secs: 400,
            closing: false,
            ui_missed: 0,
            step: "turning".into(),
            view: "home".into(),
            in_call: false,
            in_stream: false,
            watching_stream: false,
        };
        assert_eq!(how_it_ended(&prev, Some(200)), "running");
        assert_eq!(how_it_ended(&prev, None), "running", "a system that does not say");
        assert_eq!(how_it_ended(&prev, Some(1_030)), "restarted");
        let frozen = SessionSentinel { ui_missed: FROZEN_AFTER, ..prev.clone() };
        assert_eq!(how_it_ended(&frozen, Some(1_030)), "frozen");
        assert_eq!(how_it_ended(&SessionSentinel { closing: true, ..frozen }, Some(200)), "closing");
        // What a version before this one left.
        let old: SessionSentinel =
            serde_json::from_str(r#"{"version":"3905","system":"rust-windows-x86_64","started_at_secs":1000}"#).unwrap();
        assert_eq!(how_it_ended(&old, Some(200)), "unknown");
        let now = now_epoch_secs();
        assert!(booted_at_secs(now).is_none_or(|at| at > 0 && at <= now));
    }

    #[test]
    fn a_dirty_exit_report_keeps_one_cause_before_more() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("how");
        let now = now_epoch_secs();
        let left = |closing: bool, version: &str| {
            let sentinel = serde_json::json!({
                "version": version, "system": "rust-windows-x86_64", "started_at_secs": now - 30,
                "opened_at_secs": now - 700, "closing": closing, "ui_missed": 0, "view": "room",
            });
            clear_pending_crash_in(&dir);
            fs::write(dir.join(SESSION_ALIVE_FILE), sentinel.to_string()).unwrap();
            init_session_in(&dir, version, "rust-windows-x86_64", now);
            read_valid_pending_crash(&dir, now).unwrap().message
        };
        let message = left(false, "3910");
        assert!(message.starts_with("unclean previous exit end="), "{message}");
        assert!(message.ends_with(" watching=false more: open_for=10_60m back_after=lt1m"), "{message}");
        assert!(left(true, "3910").contains(" end=closing "));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_computer_cut_with_the_app_open_is_no_error_of_the_app() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("power");
        let now = 1_800_000_000;
        for (closing, booted_at, told) in [(false, now + 30, false), (false, now - 999, true), (true, now + 30, true)] {
            let sentinel = serde_json::json!({
                "version": "3985", "system": "rust-windows-x86_64", "started_at_secs": now,
                "opened_at_secs": now - 700, "closing": closing, "ui_missed": 0, "view": "room",
            });
            clear_pending_crash_in(&dir);
            fs::write(dir.join(SESSION_ALIVE_FILE), sentinel.to_string()).unwrap();
            let next = init_session_since(&dir, "3985", "rust-windows-x86_64", now + 60, Some(booted_at));
            assert_eq!(next.had_prior_crash, told);
            assert_eq!(read_valid_pending_crash(&dir, now + 60).is_some(), told);
            assert!(dir.join(SESSION_ALIVE_FILE).exists(), "the new session is watched");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_change_too_soon_to_be_written_goes_with_the_next_look() {
        let _guard = CTX_TEST_LOCK.lock();
        let now = now_epoch_secs();
        set_context("startup", false, false, false);
        SESSION_ACTIVE.store(true, Ordering::Release);
        SENTINEL_LATE.store(false, Ordering::Relaxed);
        LAST_SENTINEL_WRITE_SECS.store(now, Ordering::Relaxed);
        assert!(!is_write_due(false, now), "nothing to say");
        set_context("home", false, false, false);
        let is_due = is_write_due(false, now);
        SESSION_ACTIVE.store(false, Ordering::Release);
        SENTINEL_LATE.store(false, Ordering::Relaxed);
        assert!(is_due);
    }

    #[test]
    fn after_a_panic_the_sentinel_waits_for_the_window_to_go_round() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("outlived");
        let now = 1_800_000_000;
        persist_panic_in(&dir, "3910", "rust-windows-x86_64", "said by the panic", now);
        assert!(!has_outlived_panic(now + 60), "the window does not turn any more");
        set_context("home", false, false, false);
        assert!(!has_outlived_panic(now + 5), "it may still be ending");
        assert!(has_outlived_panic(now + 60));
        PANIC_NOTED_SECS.store(0, Ordering::Release);
        assert!(has_outlived_panic(now), "no panic");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_dirty_exit_says_how_far_the_opening_went() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("step");
        let now = now_epoch_secs();
        let left_at = |step: u8| {
            CTX_STEP.store(step, Ordering::Relaxed);
            clear_pending_crash_in(&dir);
            write_sentinel_in(&dir, "3910", "rust-windows-x86_64", now);
            init_session_in(&dir, "3910", "rust-windows-x86_64", now);
            read_valid_pending_crash(&dir, now).unwrap().message
        };
        assert!(left_at(STEP_OPENING).contains(" step=opening "));
        CTX_STEP.store(STEP_OPENING, Ordering::Relaxed);
        note_window_open();
        assert!(left_at(CTX_STEP.load(Ordering::Relaxed)).contains(" step=window "));
        set_context("home", false, false, false);
        note_window_open();
        assert!(left_at(CTX_STEP.load(Ordering::Relaxed)).contains(" step=turning "), "never back");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn what_windows_noted_completes_the_report() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("noted");
        let now = now_epoch_secs();
        let left = |closing: bool, system: &str| {
            let sentinel = serde_json::json!({
                "version": "3910", "system": system, "started_at_secs": now, "opened_at_secs": now - 20,
                "closing": closing, "step": "turning", "view": "home",
            });
            clear_pending_crash_in(&dir);
            fs::write(dir.join(SESSION_ALIVE_FILE), sentinel.to_string()).unwrap();
            init_session_in(&dir, "3910", system, now);
            read_valid_pending_crash(&dir, now).unwrap()
        };
        assert_eq!(left(true, "rust-windows-x86_64").opened_at_secs, 0, "its end is known");
        assert_eq!(left(false, "rust-linux-x86_64").opened_at_secs, 0, "no such log");
        let found = left(false, "rust-windows-x86_64");
        assert_eq!(found.opened_at_secs, now - 20);
        let with = |noted: Noted| {
            let mut told = found.clone();
            told.add_noted(&noted);
            told.message
        };
        let rest = "step=turning prev_v=3910 view=home in_call=false in_stream=false watching=false more: open_for=lt1m back_after=lt1m";
        let crash = Noted::Crash { code: 0xC000_0409, module: "ntdll.dll".into() };
        assert_eq!(with(crash), format!("unclean previous exit end=crashed exc=0xC0000409 at=ntdll.dll {rest}"));
        assert_eq!(with(Noted::Hung), format!("unclean previous exit end=hung {rest}"));
        assert_eq!(with(Noted::Nothing), format!("unclean previous exit end=running {rest} win_log=none"));
        assert_eq!(with(Noted::Unread), format!("unclean previous exit end=running {rest} win_log=unread"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_window_whose_loop_stops_is_seen_frozen_then_back() {
        let _guard = CTX_TEST_LOCK.lock();
        UI_MISSED.store(0, Ordering::Relaxed);
        let mut turns = 0;
        set_context("home", false, false, false);
        assert!(!look_at_ui(&mut turns));
        assert!(!look_at_ui(&mut turns), "one missed look is a slow moment");
        assert!(look_at_ui(&mut turns), "frozen");
        assert!(!look_at_ui(&mut turns), "said once");
        set_context("home", false, false, false);
        assert!(look_at_ui(&mut turns), "back");
        assert_eq!(UI_MISSED.load(Ordering::Relaxed), 0);
    }

    #[test]
    fn persisted_panic_takes_precedence_over_dirty_exit_and_survives_offline_restart() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("panic");
        let now = 1_800_000_000;
        let _ = init_session_in(&dir, "3250", "rust-macos-aarch64", now);
        persist_panic_in(
            &dir,
            "3250",
            "rust-macos-aarch64",
            "src/ui/room.rs:42:5: index out of bounds",
            now + 10,
        );
        assert!(!dir.join(SESSION_ALIVE_FILE).exists());

        let second = init_session_in(&dir, "3250", "rust-macos-aarch64", now + 30);
        assert!(second.had_prior_crash);
        let pending = read_valid_pending_crash(&dir, now + 30).expect("panic pending crash");
        assert_eq!(pending.where_tag, "panic");
        assert!(pending.message.contains("index out of bounds"));
        let _ = fs::remove_dir_all(&dir);
    }

    /// On Windows, 3967 crashed while a share was shown, and again 12 s later, on the same graphics card.
    #[test]
    fn only_a_native_crash_in_front_of_a_share_keeps_the_next_run_off_the_card() {
        let dir = temp_dir("watching");
        let now = 1_800_000_000;
        let next_run = |watching: bool, panic: bool| {
            let _guard = CTX_TEST_LOCK.lock();
            set_context("room", true, false, watching);
            if panic {
                persist_panic_in(&dir, "3967", "rust-windows-x86_64", "said watching=true", now);
            } else {
                let mut buf = StackBuf::new();
                format_native_crash_json(&mut buf, b"exc=", 0xE06D_7363, true, None, b"3967", b"rust-windows-x86_64");
                fs::write(dir.join(PENDING_CRASH_FILE), buf.as_bytes()).unwrap();
            }
            init_session_in(&dir, "3968", "rust-windows-x86_64", now + 12).crashed_watching
        };
        let _ = fs::create_dir_all(&dir);
        assert!(next_run(true, false));
        assert!(!next_run(false, false));
        assert!(!next_run(true, true));
        clear_pending_crash_in(&dir);
        mark_clean_exit_in(&dir);
        assert!(!init_session_in(&dir, "3968", "rust-windows-x86_64", now + 60).crashed_watching);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn signal_handler_stack_json_is_valid_pending_crash_for_unix_and_windows() {
        let _guard = CTX_TEST_LOCK.lock();
        set_context("room", true, true, false);
        let mut unix_buf = StackBuf::new();
        format_native_crash_json(
            &mut unix_buf,
            b"sig=",
            11,
            false,
            None,
            b"3250",
            b"rust-linux-x86_64",
        );
        let unix_parsed: PendingCrash =
            serde_json::from_slice(unix_buf.as_bytes()).expect("valid unix crash JSON");
        assert_eq!(unix_parsed.where_tag, "native_crash");
        assert_eq!(unix_parsed.version, "3250");
        assert!(unix_parsed.message.starts_with("sig=11 "));
        assert!(unix_parsed.message.contains("view=room"));
        assert!(unix_parsed.message.contains("in_call=true"));
        assert!(unix_parsed.message.contains("in_stream=true"));

        let mut win_buf = StackBuf::new();
        let loc = FaultLocation {
            module: module_basename(b"C:\\Users\\Alice\\AppData\\Local\\Rooftop\\rooftop-native.exe"),
            offset: 0x1A_2B3C,
            access_op: Some(b'r'),
            thrown: b"",
            through: b"",
        };
        format_native_crash_json(
            &mut win_buf,
            b"exc=",
            0xC000_0005,
            true,
            Some(&loc),
            b"3659",
            b"rust-windows-x86_64",
        );
        let win_parsed: PendingCrash =
            serde_json::from_slice(win_buf.as_bytes()).expect("valid windows crash JSON");
        assert_eq!(win_parsed.where_tag, "native_crash");
        assert!(win_parsed.message.starts_with("exc=0xC0000005 op=r at=rooftop-native.exe+0x1A2B3C "));
        assert!(!win_parsed.message.contains("Alice"));
        assert_eq!(module_basename(b"C:\\Windows\\System32\\mfh264dec.dll"), b"mfh264dec.dll");
        assert_eq!(module_basename(b"/usr/bin/rooftop-native"), b"rooftop-native");
        assert_eq!(module_basename(b"bare.dll"), b"bare.dll");
    }

    #[test]
    fn a_cpp_exception_says_its_type_and_where_it_comes_from() {
        // The library that throws, as the Microsoft compiler lays it out: offsets from its start.
        let mut image = vec![0u8; 256];
        let mut put = |at: usize, value: u32| image[at..at + 4].copy_from_slice(&value.to_le_bytes());
        put(16 + 12, 64); // ThrowInfo.pCatchableTypeArray
        put(64, 2);
        put(68, 96); // its first CatchableType
        put(96 + 4, 128); // its TypeDescriptor
        let text = 128 + 2 * size_of::<usize>();
        image[text..text + 20].copy_from_slice(b".?AVbad_alloc@std@@\0");
        let mut name = [0u8; THROWN_LONGEST];
        let len = unsafe { thrown_type(image.as_ptr().add(16), image.as_ptr(), &mut name) };
        assert_eq!(&name[..len], b".?AVbad_alloc@std@@");
        assert_eq!(unsafe { thrown_type(std::ptr::null(), image.as_ptr(), &mut name) }, 0);
        // No first type: what sits at the start of the library is not read as one.
        image[68..72].fill(0);
        image[4..8].copy_from_slice(&128u32.to_le_bytes());
        assert_eq!(unsafe { thrown_type(image.as_ptr().add(16), image.as_ptr(), &mut name) }, 0);

        assert!(is_throwing_library(b"KERNELBASE.dll") && is_throwing_library(b"VCRUNTIME140.dll"));
        assert!(!is_throwing_library(b"rooftop-native.exe") && !is_throwing_library(b"nvcuvid.dll"));

        let _guard = CTX_TEST_LOCK.lock();
        set_context("room", true, false, true);
        let (at, through) = ([b'm'; 300], [b't'; 300]);
        let report = |module: &[u8], through: &[u8]| {
            let loc = FaultLocation { module, offset: 0xC56CA, access_op: None, thrown: &name[..len], through };
            let mut buf = StackBuf::new();
            format_native_crash_json(&mut buf, b"exc=", 0xE06D_7363, true, Some(&loc), b"3990", b"rust-windows-x86_64");
            serde_json::from_slice::<PendingCrash>(buf.as_bytes()).expect("never cut").message
        };
        let message = report(b"KERNELBASE.dll", b"nvcuvid.dll+0x12,rooftop-native.exe+0x34");
        assert!(message.starts_with("exc=0xE06D7363 at=KERNELBASE.dll+0xC56CA cpp=.?AVbad_alloc@std@@ view=room "));
        assert!(message.ends_with(" watching=true more: through=nvcuvid.dll+0x12,rooftop-native.exe+0x34"));
        report(&at[..260], &through[..200]);
    }

    #[test]
    fn corrupt_or_expired_pending_crash_is_deleted_cleanly() {
        let _guard = CTX_TEST_LOCK.lock();
        let dir = temp_dir("corrupt");
        let now = 1_800_000_000;
        fs::write(dir.join(PENDING_CRASH_FILE), "{not json").unwrap();
        assert!(read_valid_pending_crash(&dir, now).is_none());
        assert!(!dir.join(PENDING_CRASH_FILE).exists());

        persist_panic_in(
            &dir,
            "3250",
            "rust-linux-x86_64",
            "old panic message",
            now - MAX_PENDING_AGE_SECS - 10,
        );
        assert!(read_valid_pending_crash(&dir, now).is_none());
        assert!(!dir.join(PENDING_CRASH_FILE).exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
