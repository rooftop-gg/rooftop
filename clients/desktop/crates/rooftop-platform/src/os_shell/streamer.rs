//! Streamer mode: is a streaming app running, and no notification on screen while it is on.

pub(super) static STREAMER_MODE_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Update whether Streamer Mode is active so OS desktop notifications are suppressed globally.
pub fn set_streamer_mode(active: bool) {
    STREAMER_MODE_ACTIVE.store(active, std::sync::atomic::Ordering::Relaxed);
}

/// Returns true if `raw` matches a known streaming / broadcast application process name
/// (OBS Studio, Streamlabs, XSplit).
pub fn is_streaming_process_name(raw: &str) -> bool {
    let base = raw
        .trim()
        .trim_matches('"')
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let stem = base.strip_suffix(".exe").unwrap_or(&base);
    matches!(
        stem,
        "obs"
            | "obs64"
            | "obs32"
            | "obs-studio"
            | "streamlabs"
            | "streamlabs obs"
            | "streamlabs desktop"
            | "xsplit"
            | "xsplit.core"
            | "xsplit.broadcaster"
    ) || stem.starts_with("obs-studio")
        || stem.starts_with("streamlabs")
        || stem.starts_with("xsplit")
}

/// Lightweight, cross-platform check for running streaming software (OBS / Streamlabs / XSplit).
/// Intended to be called from a background blocking thread every ~10s.
pub fn detect_streaming_app() -> bool {
    #[cfg(target_os = "linux")]
    {
        let Ok(entries) = std::fs::read_dir("/proc") else {
            return false;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(pid) = name.to_str() else {
                continue;
            };
            if !pid.bytes().all(|b| b.is_ascii_digit()) {
                continue;
            }
            if let Ok(comm) = std::fs::read_to_string(entry.path().join("comm")) {
                if is_streaming_process_name(&comm) {
                    return true;
                }
            }
        }
        false
    }
    #[cfg(target_os = "macos")]
    {
        let Ok(out) = std::process::Command::new("ps")
            .args(["-axo", "comm"])
            .output()
        else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        stdout.lines().any(is_streaming_process_name)
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let Ok(out) = std::process::Command::new("tasklist")
            .args(["/FO", "CSV", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return false;
        };
        if !out.status.success() {
            return false;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        stdout.lines().any(|line| {
            let first_col = line.split(',').next().unwrap_or("");
            is_streaming_process_name(first_col)
        })
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn detects_streaming_process_names_across_platforms() {
        assert!(is_streaming_process_name("obs"));
        assert!(is_streaming_process_name("obs64.exe"));
        assert!(is_streaming_process_name("obs-studio"));
        assert!(is_streaming_process_name("/Applications/OBS.app/Contents/MacOS/obs"));
        assert!(is_streaming_process_name("\"Streamlabs Desktop.exe\""));
        assert!(is_streaming_process_name("XSplit.Core.exe"));
        assert!(!is_streaming_process_name("firefox"));
        assert!(!is_streaming_process_name("rooftop"));
        assert!(!is_streaming_process_name("obsidian"));
    }
}
