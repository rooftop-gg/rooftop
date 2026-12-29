//! Rooftop and the computer it runs on: notifications, tray, badge, links, files, one app at a time.

mod badge;
mod clipboard;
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
