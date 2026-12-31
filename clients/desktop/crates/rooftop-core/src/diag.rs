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
    if cfg!(test) {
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

/// One packet of sound that could not be read, alone: a call goes on without it.
fn is_lone_packet(line: &str) -> bool {
    line.contains("Failed to unprotect RTP packet") && line.contains("previous failure count: 0")
}

fn is_error(line: &str) -> bool {
    let low = line.to_ascii_lowercase();
    ["[err", "[warn", "failed", "error", "crash", "flapping", "unanswered"].iter().any(|word| low.contains(word))
        && !is_lone_packet(line)
}

/// The last three errors noted from `since` to `now`, the newest first, each with its age (`ERRORS_MAX`): what a bad
/// rating of a call may be about, without anything that tells who.
pub fn errors_since(since: Instant, now: Instant) -> String {
    errors_in(&state().lock().lines, since, now)
}

fn errors_in(lines: &VecDeque<(Instant, String)>, since: Instant, now: Instant) -> String {
    let found: Vec<(u64, &str)> = lines
        .iter()
        .rev()
        .skip_while(|(at, _)| *at > now)
        .take_while(|(at, _)| *at >= since)
        // Without its « [hour +uptime] ».
        .map(|(at, line)| (now.duration_since(*at).as_secs(), line.split_once("] ").map_or(line.as_str(), |(_, said)| said)))
        .filter(|(_, said)| is_error(said))
        .take(3)
        .collect();
    if found.is_empty() {
        return "none".to_string();
    }
    let room = ERRORS_MAX / found.len();
    let told = found.iter().map(|(secs, said)| {
        let one = format!("{secs}s ago {said}");
        one.chars().take(room - 3).collect::<String>()
    });
    told.collect::<Vec<_>>().join(" | ")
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
            (30, "[WARN:livekit] first".to_string()),
            (40, "[WARN:livekit] second".to_string()),
            (50, packet(0)),
            (60, packet(100)),
            (70, "mic failed to open".to_string()),
            (95, "[ERR:livekit] after the call".to_string()),
        ] {
            lines.push_back((at(secs), format!("[20:11:09 +{secs:7.2}s] {said}")));
        }
        let call = errors_in(&lines, at(10), at(90));
        assert!(call.starts_with("20s ago mic failed to open | 30s ago [WARN:libwebrtc] (srtp_session.cc"), "{call}");
        assert!(call.ends_with(" | 50s ago [WARN:livekit] second"), "{call}");
        assert!(call.chars().count() <= ERRORS_MAX);
        assert_eq!(errors_in(&lines, at(71), at(90)), "none");
        assert_eq!(errors_in(&lines, at(45), at(55)), "none", "a lone packet");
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
