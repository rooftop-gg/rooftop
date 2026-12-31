//! Rooftop and the computer it runs on: notifications, tray, badge, links, files, one app at a time.

mod badge;
mod clipboard;
mod covered;
mod feedback;
mod files;
mod idle;
mod instance;
mod links;
mod notify;
#[cfg(windows)]
mod placement;
mod registration;
mod streamer;
mod theme;
mod tray;
mod window;

pub use badge::{clear_unread_badge_sync, set_unread_badge};
pub use clipboard::read_clipboard_html;
pub use covered::under_window_in_front;
pub use feedback::{
    MAX_FEEDBACK_SHOTS, MAX_FEEDBACK_VIDEO_BYTES, capture_feedback_screenshot, encode_feedback_image, decode_feedback_image, feedback_window,
    load_feedback_image_bytes, load_feedback_image_path, load_feedback_video_path,
};
pub use files::{
    detect_image_extension, guess_mime, is_safe_open_extension, open_external, open_local_path,
    pick_attachment_files, pick_feedback_image_files, pick_feedback_video_file, pick_image_file,
    mark_internet_origin, pick_sound_file, safe_image_download_filename, safe_open_target, save_bytes_unique_in_dir,
    save_file_to_downloads, save_image_to_downloads,
};
pub use idle::{desk_state, session_locked, system_idle_secs};
pub use instance::{SingleInstanceGuard, acquire_single_instance, installer_at_work};
pub use links::{
    InviteKind, ParsedInvite, ResolvedDeepLink, extract_invites, message_link,
    parse_rooftop_deep_link, resolve_deep_link,
};
pub use notify::{
    DesktopNotifyCategory, DesktopNotifyOpts, DesktopNotifyUrgency, cache_notification_avatar,
    dismiss_all_delivered_notifications, dismiss_desktop_notifications, init_desktop_notifications,
    notify_desktop, notify_desktop_with_opts, send_test_desktop_notification,
};
#[cfg(windows)]
pub use placement::{monitor_frame, place_window, show_window_as_it_was, window_rects};
pub use registration::{app_window_icon, ensure_protocol_registered};
pub use streamer::{detect_streaming_app, set_streamer_mode};
pub use theme::detect_system_light_theme;
pub use tray::{
    TraySnapshot, destroy_system_tray, spawn_system_tray, tray_is_available, update_system_tray,
};
pub use window::{
    cancel_user_attention, install_windows_hotkey_beep_guard, request_user_attention,
    set_window_always_on_top,
};

use tokio::sync::mpsc;

use rooftop_core::store::PresenceStatus;

/// Commands emitted from OS-level integrations (system tray, single-instance IPC, deep links, OS notifications).
#[derive(Debug, Clone)]
pub enum OsCommand {
    Focus,
    DeepLink(String),
    OpenNotifTarget {
        is_dm: bool,
        target_id: String,
        space_url: Option<String>,
        msg_id: Option<u64>,
    },
    SetStatus(PresenceStatus),
    ToggleMute,
    LeaveVoice,
    Quit,
}

static OS_CMD_TX: std::sync::OnceLock<mpsc::UnboundedSender<OsCommand>> = std::sync::OnceLock::new();

/// Register the app's OS command channel so interactive OS notifications can route clicks back to GPUI.
pub fn register_os_cmd_sender(tx: mpsc::UnboundedSender<OsCommand>) {
    let _ = OS_CMD_TX.set(tx);
}

#[cfg(unix)]
const TARGET_NOFILE_LIMIT: u64 = 10_240;

#[cfg(unix)]
fn choose_nofile_target(cur: u64, max: u64, infinity: u64, desired: u64) -> Option<u64> {
    let cap = if max == infinity {
        desired
    } else {
        desired.min(max)
    };
    (cur < cap).then_some(cap)
}

/// Raise the soft open-file descriptor limit on Unix hosts whose default is too low for
/// multi-interface WebRTC ICE restarts alongside GPUI, audio, WebSockets, and E2EE state
/// persistence (notably macOS, where Finder and SSH default to `RLIMIT_NOFILE = 256`).
/// Never lowers an already higher limit and steps down cleanly if the kernel rejects `OPEN_MAX`.
#[cfg(unix)]
pub fn raise_open_file_limit() -> Option<u64> {
    let mut lim = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) } != 0 {
        return None;
    }
    let cur = lim.rlim_cur as u64;
    let max = lim.rlim_max as u64;
    let inf = libc::RLIM_INFINITY as u64;
    for desired in [TARGET_NOFILE_LIMIT, 4_096, 1_024] {
        let Some(target) = choose_nofile_target(cur, max, inf, desired) else {
            return Some(cur);
        };
        let next = libc::rlimit {
            rlim_cur: target as libc::rlim_t,
            rlim_max: lim.rlim_max,
        };
        if unsafe { libc::setrlimit(libc::RLIMIT_NOFILE, &next) } == 0 {
            return Some(target);
        }
    }
    Some(cur)
}

#[cfg(not(unix))]
pub fn raise_open_file_limit() -> Option<u64> {
    None
}

#[cfg(all(test, unix))]
mod nofile_tests {
    use super::*;

    #[test]
    fn choose_nofile_target_handles_infinity_caps_and_already_high_limits() {
        let inf = u64::MAX;
        assert_eq!(choose_nofile_target(256, inf, inf, 10_240), Some(10_240));
        assert_eq!(choose_nofile_target(1_024, 1_048_576, inf, 10_240), Some(10_240));
        assert_eq!(choose_nofile_target(256, 4_096, inf, 10_240), Some(4_096));
        assert_eq!(choose_nofile_target(65_536, 1_048_576, inf, 10_240), None);
        assert_eq!(choose_nofile_target(256, 256, inf, 10_240), None);
    }

    #[test]
    fn raise_open_file_limit_lifts_low_unix_soft_limit() {
        let raised = raise_open_file_limit().expect("getrlimit(RLIMIT_NOFILE) must succeed");
        let mut lim = libc::rlimit {
            rlim_cur: 0,
            rlim_max: 0,
        };
        assert_eq!(unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut lim) }, 0);
        let cur = lim.rlim_cur as u64;
        let max = lim.rlim_max as u64;
        let inf = libc::RLIM_INFINITY as u64;
        let expected_floor = if max == inf {
            1_024
        } else {
            1_024u64.min(max)
        };
        assert!(
            cur >= expected_floor,
            "soft RLIMIT_NOFILE ({cur}) stayed below floor ({expected_floor}); raised={raised:?}"
        );
        assert_eq!(cur, raised);
    }
}
