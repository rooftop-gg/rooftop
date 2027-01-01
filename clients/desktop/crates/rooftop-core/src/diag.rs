//! Rolling local diagnostic logger + in-memory ring buffer for Rooftop Native.
//!
//! Writes structured audio, DSP (DeepFilterNet3), speaker, and LiveKit events to:
//! 1. `stderr` (terminal / compositor session log),
//! 2. a rolling local log file (`<config_dir>/rooftop-native/rooftop.log`, capped at 512 KB),
//! 3. an in-memory ring buffer of the last 250 timestamped lines that can be attached
//!    to Feedback or copied in one click for remote troubleshooting (Windows/macOS/Linux).

use parking_lot::Mutex;
use std::{
    collections::VecDeque,
    fs::{File, OpenOptions},
    io::Write,
    path::PathBuf,
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};

const MAX_RING_LINES: usize = 250;
const MAX_LOG_FILE_BYTES: u64 = 512 * 1024;
const MAX_SNAPSHOT_BYTES: usize = 28 * 1024;
/// How long `errors_since` gets, in characters.
pub const ERRORS_MAX: usize = 200;

struct DiagState {
    started: Instant,
    lines: VecDeque<(Instant, String)>,
    file: Option<File>,
    file_bytes: u64,
    file_path: Option<PathBuf>,
}

static DIAG: OnceLock<Mutex<DiagState>> = OnceLock::new();

/// libwebrtc says in its log, and nowhere else, that a video encoder refused to start.
static ENCODER_REFUSED: AtomicBool = AtomicBool::new(false);

fn note_encoder_refusal(webrtc_line: &str) {
    if webrtc_line.contains("Failed to initialize the encoder") {
        ENCODER_REFUSED.store(true, Ordering::Relaxed);
    }
}

/// Did a video encoder refuse to start since the last time this was asked?
pub fn take_encoder_refused() -> bool {
    ENCODER_REFUSED.swap(false, Ordering::Relaxed)
}

fn log_file_path() -> Option<PathBuf> {
    if cfg!(test) || !crate::store::keeps_a_log() {
        return None;
    }
    let base = crate::store::config_root()?;
    let dir = base.join("rooftop-native");
    let _ = std::fs::create_dir_all(&dir);
    Some(dir.join("rooftop.log"))
}

fn open_rolling_log(path: &PathBuf) -> Option<(File, u64)> {
    // Rotate oversized previous session log so disk usage stays bounded forever.
    if let Ok(meta) = std::fs::metadata(path) {
        if meta.len() >= MAX_LOG_FILE_BYTES {
            let prev = path.with_extension("log.prev");
            let _ = std::fs::rename(path, prev);
        }
    }
    let file = OpenOptions::new().create(true).append(true).open(path).ok()?;
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    Some((file, len))
}

fn state() -> &'static Mutex<DiagState> {
    DIAG.get_or_init(|| {
        let file_path = log_file_path();
        let (file, file_bytes) = file_path
            .as_ref()
            .and_then(open_rolling_log)
            .map(|(f, len)| (Some(f), len))
            .unwrap_or((None, 0));
        Mutex::new(DiagState {
            started: Instant::now(),
            lines: VecDeque::with_capacity(MAX_RING_LINES),
            file,
            file_bytes,
            file_path,
        })
    })
}

fn format_timestamp(started: Instant) -> String {
    let epoch_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let secs_of_day = epoch_secs % 86_400;
    let h = secs_of_day / 3600;
    let m = (secs_of_day % 3600) / 60;
    let s = secs_of_day % 60;
    let up = started.elapsed().as_secs_f32();
    format!("{h:02}:{m:02}:{s:02} +{up:7.2}s")
}

/// Report whether this CPU supports the full x86_64 SIMD path (`avx2 + fma + f16c`) used by `dfn3_rs`.
pub fn dfn3_simd_label() -> &'static str {
    #[cfg(target_arch = "x86_64")]
    {
        let avx2 = std::arch::is_x86_feature_detected!("avx2");
        let fma = std::arch::is_x86_feature_detected!("fma");
        let f16c = std::arch::is_x86_feature_detected!("f16c");
        if avx2 && fma && f16c {
            "x86_64(avx2+fma+f16c)"
        } else {
            "x86_64(scalar-fallback)"
        }
    }
    #[cfg(target_arch = "aarch64")]
    {
        "aarch64(scalar)"
    }
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        std::env::consts::ARCH
    }
}

/// Redact OS usernames inside home-directory paths so local usernames never leak into feedback or logs.
pub fn redact_paths(input: &str) -> String {
    let mut out = input.to_string();
    if let Some(home) = dirs::home_dir() {
        let h = home.to_string_lossy();
        if h.len() > 1 {
            out = out.replace(h.as_ref(), "~");
            let fwd = h.replace('\\', "/");
            if fwd != h.as_ref() {
                out = out.replace(&fwd, "~");
            }
        }
    }
    for prefix in ["/home/", "/Users/", "C:\\Users\\", "c:\\Users\\", "C:/Users/", "c:/Users/"] {
        let sep = if prefix.contains('\\') { '\\' } else { '/' };
        let mut search_from = 0usize;
        while let Some(rel) = out[search_from..].find(prefix) {
            let start = search_from + rel + prefix.len();
            let rest = &out[start..];
            let end = rest
                .find(|c: char| c == sep || c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ']' | ',' | ';'))
                .unwrap_or(rest.len());
            if end > 0 && &rest[..end] != "<user>" {
                out.replace_range(start..start + end, "<user>");
                search_from = start + "<user>".len();
            } else {
                search_from = start + end;
            }
        }
    }
    out
}

/// Record a timestamped diagnostic line to `stderr`, the rolling local log file, and the ring buffer.
pub fn log(msg: impl AsRef<str>) {
    let raw = msg.as_ref().trim();
    if raw.is_empty() {
        return;
    }
    let clean = redact_paths(raw);
    eprintln!("[rooftop-native] {clean}");
    let mut guard = state().lock();
    let ts = format_timestamp(guard.started);
    let line = format!("[{ts}] {clean}");
    if guard.lines.len() >= MAX_RING_LINES {
        guard.lines.pop_front();
    }
    guard.lines.push_back((Instant::now(), line.clone()));

    if let Some(file) = guard.file.as_mut() {
        let written = writeln!(file, "{line}").is_ok();
        if written {
            guard.file_bytes = guard.file_bytes.saturating_add(line.len() as u64 + 1);
            if guard.file_bytes >= MAX_LOG_FILE_BYTES {
                if let Some(path) = guard.file_path.clone() {
                    guard.file = None;
                    let prev = path.with_extension("log.prev");
                    let _ = std::fs::rename(&path, prev);
                    if let Some((f, len)) = open_rolling_log(&path) {
                        guard.file = Some(f);
                        guard.file_bytes = len;
                    }
                }
            }
        }
    }
}

/// Install a lightweight `log` subscriber that forwards `WARN` and `ERROR` diagnostics from
/// `livekit` and `libwebrtc` (NVENC/VAAPI/OpenH264 init errors, ICE/transport failures) into
/// `rooftop.log` and the in-memory ring buffer so WebRTC failures are never silently dropped.
pub fn install_webrtc_log_bridge() {
    struct WebRtcDiagLogger;

    impl log::Log for WebRtcDiagLogger {
        fn enabled(&self, metadata: &log::Metadata) -> bool {
            if metadata.level() > log::Level::Warn {
                return false;
            }
            let t = metadata.target();
            t.starts_with("livekit") || t.starts_with("libwebrtc") || t.starts_with("webrtc")
        }

        fn log(&self, record: &log::Record) {
            if !self.enabled(record.metadata()) {
                return;
            }
            let msg = format!("{}", record.args());
            // Skip expected teardown noise when closing a room/data channel.
            if msg.contains("User Initiated Abort") || msg.contains("abort chunk") {
                return;
            }
            note_encoder_refusal(&msg);
            let lvl = match record.level() {
                log::Level::Error => "ERR",
                log::Level::Warn => "WARN",
                _ => "INFO",
            };
            log(format!("[{lvl}:{}] {msg}", record.target()));
        }

        fn flush(&self) {}
    }

    static LOGGER: WebRtcDiagLogger = WebRtcDiagLogger;
    if log::set_logger(&LOGGER).is_ok() {
        log::set_max_level(log::LevelFilter::Warn);
    }
}

/// Format a sanitized diagnostic snapshot (header + recent ring buffer) bounded to 28 KB.
pub fn snapshot(header: &str) -> String {
    let guard = state().lock();
    let mut out = String::with_capacity(4096);
    out.push_str(&redact_paths(header.trim_end()));
    if let Some(p) = &guard.file_path {
        out.push_str(&format!("\nlog_file={}", redact_paths(&p.display().to_string())));
    }
    out.push_str(&format!("\ncpu_simd={}\n--- recent events ({}) ---\n", dfn3_simd_label(), guard.lines.len()));
    // Collect from newest backwards if needed so we always keep the most recent lines within budget.
    let budget = MAX_SNAPSHOT_BYTES.saturating_sub(out.len());
    let mut tail: Vec<&str> = Vec::new();
    let mut used = 0usize;
    for (_, line) in guard.lines.iter().rev() {
        let need = line.len() + 1;
        if used + need > budget {
            break;
        }
        used += need;
        tail.push(line.as_str());
    }
    for line in tail.into_iter().rev() {
        out.push_str(line);
        out.push('\n');
    }
    out
}

/// Compact redacted tail of recent error/warning lines from the in-memory ring buffer,
/// bounded for anonymous Goodbye diagnostics (zero file paths or secrets).
pub fn recent_error_lines(max_lines: usize, max_bytes: usize) -> String {
    let guard = state().lock();
    let mut picked: Vec<&str> = Vec::new();
    let mut used = 0usize;
    for (_, line) in guard.lines.iter().rev() {
        if picked.len() >= max_lines {
            break;
        }
        let low = line.to_ascii_lowercase();
        let is_err = low.contains("[err:")
            || low.contains("[warn:")
            || low.contains("failed")
            || low.contains("error")
            || low.contains("refused")
            || low.contains("stalled")
            || low.contains("timeout")
            || low.contains("panic");
        if !is_err {
            continue;
        }
        let clipped = if line.len() > 160 {
            let mut end = 160;
            while end > 0 && !line.is_char_boundary(end) {
                end -= 1;
            }
            &line[..end]
        } else {
            line.as_str()
        };
        let need = clipped.len() + 1;
        if used + need > max_bytes {
            break;
        }
        used += need;
        picked.push(clipped);
    }
    picked.reverse();
    redact_paths(&picked.join("\n"))
}

/// One packet of sound that could not be read, alone: a call goes on without it.
fn is_lone_packet(line: &str) -> bool {
    line.contains("Failed to unprotect RTP packet") && line.contains("previous failure count: 0")
}

/// How our own lines about a call going wrong start. What follows may name a device, a person or a file.
const OWN_ERRORS: [&str; 39] = [
    "speaker cannot play on",
    "speaker buffer xrun",
    "speaker stream error",
    "speaker stream stalled",
    "speaker stream (pipewire) error",
    "speaker stream (pipewire) stalled",
    "speaker (pipewire) transient BT target error",
    "speaker (pipewire) reopen after error",
    "mic falling back from saved",
    "mic buffer xrun",
    "mic stream error",
    "mic stream stalled",
    "mic stream (cpal) error",
    "mic stream (pipewire) error",
    "mic stream (pipewire) stalled",
    "mic flapping detected",
    "mic publish failed",
    "livekit mic publish deferred",
    "livekit connect failed",
    "livekit TrackSubscriptionFailed",
    "livekit camera publish failed",
    "livekit camera SW fallback failed",
    "livekit screen publish failed",
    "livekit screen audio publish failed",
    "livekit screen SW fallback failed",
    "health alert: livekit_flapping",
    "health alert: audio_tx_silent",
    "health alert: stream_tx_freeze",
    "health alert: stream_tx_unanswered",
    "health alert: stream_rx_black",
    "health alert: stream_rx_relaunch",
    "voice e2ee init failed",
    "voice e2ee key install failed",
    "camera failed on all candidates",
    "camera decode error",
    "camera aborted after",
    "screen audio capture_frame failed",
    "net ws error",
    "home ws error",
];

/// What the libraries of the call may say, besides where they say it.
const LIBRARY_ERRORS: [&str; 7] = [
    "Failed to unprotect RTP packet",
    "Failed to initialize the encoder",
    "failed to negotiate the publisher",
    "failed to reconnect",
    "restarting connection",
    "resuming connection",
    "pc state failed",
];

/// « srtp_session.cc:301 », the place in libwebrtc its lines start with.
fn webrtc_place(said: &str) -> Option<&str> {
    let (place, _) = said.strip_prefix('(')?.split_once("):")?;
    let (file, line) = place.split_once(':')?;
    let is_file = file.strip_suffix(".cc").or_else(|| file.strip_suffix(".mm"))?.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
    (is_file && line.parse::<u32>().is_ok()).then_some(place)
}

/// « 0x88890004 », the error of Windows.
fn windows_code(line: &str) -> Option<&str> {
    line.match_indices("0x").find_map(|(at, _)| {
        let digits = line[at + 2..].bytes().take_while(u8::is_ascii_hexdigit).count();
        (digits == 8).then(|| &line[at..at + 10])
    })
}

/// What a report may say of a line: words written above, where a library said it, the code of an error. Nothing else of
/// the line is copied, and a line unknown here is not told at all.
fn tellable(line: &str) -> Option<String> {
    if is_lone_packet(line) {
        return None;
    }
    let mut told = match line.strip_prefix("[ERR:").or_else(|| line.strip_prefix("[WARN:")) {
        // From the bridge of the libraries' logs: a module of theirs, then their words.
        Some(rest) => {
            let (module, said) = rest.split_once("] ")?;
            let library = ["libwebrtc", "livekit", "webrtc"].into_iter().find(|known| module.starts_with(known))?;
            let words = LIBRARY_ERRORS.into_iter().find(|known| said.contains(known));
            [Some(library), webrtc_place(said), words].into_iter().flatten().collect::<Vec<_>>().join(" ")
        }
        None => OWN_ERRORS.into_iter().find(|known| line.starts_with(known))?.to_string(),
    };
    if let Some(code) = windows_code(line) {
        told = format!("{told} {code}");
    }
    Some(told)
}

/// The last three errors noted from `since` to `now`, the newest first, each with its age (`ERRORS_MAX`): what a bad
/// rating of a call may be about, without anything that tells who (`tellable`).
pub fn errors_since(since: Instant, now: Instant) -> String {
    errors_in(&state().lock().lines, since, now)
}

fn errors_in(lines: &VecDeque<(Instant, String)>, since: Instant, now: Instant) -> String {
    let told: Vec<String> = lines
        .iter()
        .rev()
        .skip_while(|(at, _)| *at > now)
        .take_while(|(at, _)| *at >= since)
        .filter_map(|(at, line)| {
            // Without its « [hour +uptime] ».
            let (_, said) = line.split_once("] ")?;
            Some(format!("{}s ago {}", now.duration_since(*at).as_secs(), tellable(said)?))
        })
        .take(3)
        .collect();
    if told.is_empty() { "none".to_string() } else { told.join(" | ").chars().take(ERRORS_MAX).collect() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_encoder_is_told_once() {
        note_encoder_refusal("(video_stream_encoder.cc:1393): Encoder settings changed");
        assert!(!take_encoder_refused());
        note_encoder_refusal("(video_stream_encoder.cc:1393): Failed to initialize the encoder associated with codec type: H264 (H264). Error: -1");
        assert!(take_encoder_refused());
        assert!(!take_encoder_refused());
    }

    #[test]
    fn the_errors_of_a_call_are_its_own_with_their_age() {
        let mut lines = VecDeque::new();
        let t0 = Instant::now();
        let at = |secs: u64| t0 + std::time::Duration::from_secs(secs);
        let packet = |count: u32| {
            format!("[WARN:libwebrtc] (srtp_session.cc:301): Failed to unprotect RTP packet, err=7, previous failure count: {count}")
        };
        for (secs, said) in [
            (5, "[ERR:livekit] of the call before".to_string()),
            (20, "voice join room=a muted=false".to_string()),
            (30, "mic publish failed: first".to_string()),
            (40, "[ERR:livekit::rtc_engine] resuming connection failed: of Ana".to_string()),
            (50, packet(0)),
            (60, packet(100)),
            (70, "mic stream error: 0x88890004".to_string()),
            (95, "[ERR:livekit] after the call".to_string()),
        ] {
            lines.push_back((at(secs), format!("[20:11:09 +{secs:7.2}s] {said}")));
        }
        let call = errors_in(&lines, at(10), at(90));
        assert_eq!(
            call,
            "20s ago mic stream error 0x88890004 | 30s ago libwebrtc srtp_session.cc:301 Failed to unprotect RTP packet \
             | 50s ago livekit resuming connection"
        );
        assert_eq!(errors_in(&lines, at(71), at(90)), "none");
        assert_eq!(errors_in(&lines, at(45), at(55)), "none", "a lone packet");
    }

    #[test]
    fn a_report_never_tells_who() {
        // As written by the speaker, the connection to a server, the feedback window and the libraries.
        assert_eq!(tellable("speaker cannot play on 'Casque (AirPods de Ana)': no such device").unwrap(), "speaker cannot play on");
        let apostrophe = "speaker cannot play on 'Casque d'Ana': failed: 'Ana' (0x88890004)";
        assert_eq!(tellable(apostrophe).unwrap(), "speaker cannot play on 0x88890004");
        let library = "[ERR:livekit::room] engine_event is taking too much time: Participant { name: \"Ana\" }";
        assert_eq!(tellable(library).unwrap(), "livekit");
        let odd_place = "[WARN:libwebrtc] (Ana de 0x12:3): Failed";
        assert_eq!(tellable(odd_place).unwrap(), "libwebrtc");
        for unknown in [
            r#"net ws parse skipped: missing field `id` raw={"t":"error","text":"[ERR:livekit] Ana: mic stream error"}"#,
            "feedback image load failed (~/Photos/Ana crash.png): not an image",
            "feedback dropped image failed (D:\\Ana\\error.png): not an image",
            "PANIC src/main.rs:1:1: Ana",
            "[WARN:ana] Ana",
            "a line written tomorrow failed for Ana",
        ] {
            assert_eq!(tellable(unknown), None, "{unknown}");
        }
    }

    #[test]
    fn diag_log_records_and_snapshots_recent_events() {
        log("unit_test_diag_event_42");
        let snap = snapshot("app=rooftop-test");
        assert!(snap.contains("app=rooftop-test"));
        assert!(snap.contains("cpu_simd="));
        assert!(snap.contains("unit_test_diag_event_42"));
        assert!(snap.len() <= MAX_SNAPSHOT_BYTES + 256);
    }

    #[test]
    fn diag_redacts_os_user_paths() {
        assert_eq!(redact_paths("/home/alice/.config/rooftop/rooftop.log"), "/home/<user>/.config/rooftop/rooftop.log");
        assert_eq!(redact_paths("/Users/bob/Library/Application Support/rooftop"), "/Users/<user>/Library/Application Support/rooftop");
        assert_eq!(redact_paths(r"C:\Users\charlie\AppData\Roaming\rooftop.log"), r"C:\Users\<user>\AppData\Roaming\rooftop.log");
        log("failed reading /home/secret_user/Downloads/test.png");
        let snap = snapshot("path=/Users/secret_mac/file");
        assert!(!snap.contains("secret_user"));
        assert!(!snap.contains("secret_mac"));
    }
}
