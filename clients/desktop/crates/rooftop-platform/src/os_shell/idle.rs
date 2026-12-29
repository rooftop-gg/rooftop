//! Is the person at their computer: locked session, and time since the last key or move.

/// Whether the session's screen is locked, when the system says it: on Linux, logind's « LockedHint » (set by GNOME,
/// KDE and most lockers, X11 and Wayland alike). None when it cannot tell.
#[cfg(target_os = "linux")]
pub fn session_locked() -> Option<bool> {
    let out = std::process::Command::new("loginctl")
        .args(["show-session", "auto", "-p", "LockedHint", "--value"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    match String::from_utf8_lossy(&out.stdout).trim() {
        "yes" => Some(true),
        "no" => Some(false),
        _ => None,
    }
}

#[cfg(not(target_os = "linux"))]
pub fn session_locked() -> Option<bool> {
    None
}

/// Whether one is at the computer, for the phone (`shared/desk.ts`): « locked » since `locked_ago_ms`, « active » with
/// the last hand `idle` seconds back, or « unknown » when the system cannot tell (Linux under Wayland has no idle time:
/// then the phone rings). Returns the state and how long ago (ms).
pub fn desk_state(locked: Option<bool>, locked_ago_ms: u64, idle_secs: Option<u64>) -> (&'static str, u64) {
    if locked == Some(true) {
        return ("locked", locked_ago_ms);
    }
    match idle_secs {
        Some(idle) => ("active", idle.saturating_mul(1000)),
        None => ("unknown", 0),
    }
}

/// Query OS-wide user idle time in seconds when available (falls back to `None` so in-app activity tracker is used).
#[cfg(target_os = "linux")]
pub fn system_idle_secs() -> Option<u64> {
    // Fast optional probe via xprintidle on X11; returns None immediately if absent.
    let out = std::process::Command::new("xprintidle").output().ok()?;
    if !out.status.success() {
        return None;
    }
    let ms: u64 = String::from_utf8_lossy(&out.stdout).trim().parse().ok()?;
    Some(ms / 1000)
}

#[cfg(target_os = "windows")]
pub fn system_idle_secs() -> Option<u64> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    unsafe extern "system" {
        fn GetTickCount() -> u32;
    }
    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    let ok = unsafe { GetLastInputInfo(&mut info) };
    if ok == 0 {
        return None;
    }
    let now = unsafe { GetTickCount() };
    let idle_ms = now.wrapping_sub(info.dwTime) as u64;
    Some(idle_ms / 1000)
}

#[cfg(target_os = "macos")]
pub fn system_idle_secs() -> Option<u64> {
    let out = std::process::Command::new("ioreg")
        .args(["-c", "IOHIDSystem"])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    for line in text.lines() {
        if let Some(pos) = line.find("HIDIdleTime") {
            if let Some((_, rhs)) = line[pos..].split_once('=') {
                let digits: String = rhs.chars().filter(|c| c.is_ascii_digit()).collect();
                if let Ok(ns) = digits.parse::<u64>() {
                    return Some(ns / 1_000_000_000);
                }
            }
        }
    }
    None
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
pub fn system_idle_secs() -> Option<u64> {
    None
}
