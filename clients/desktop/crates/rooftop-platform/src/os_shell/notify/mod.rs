//! Notifications of the computer: show, replace, dismiss, and what a click opens.

mod avatar;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(not(target_os = "windows"))]
mod queue;
mod toast_xml;
#[cfg(target_os = "windows")]
mod windows;

pub use avatar::cache_notification_avatar;

#[cfg(not(target_os = "windows"))]
use self::queue::{NotifCmd, Shown, notif_sender};
#[cfg(target_os = "windows")]
use self::windows::{WinToastCmd, ensure_windows_aumid, show_windows_toast, windows_toast_sender};
use crate::os_shell::streamer::STREAMER_MODE_ACTIVE;
#[cfg(target_os = "linux")]
use crate::os_shell::{OS_CMD_TX, OsCommand};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DesktopNotifyUrgency {
    #[default]
    Normal,
    Critical,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DesktopNotifyCategory {
    #[default]
    Message,
    Mention,
    Call,
    Friend,
    System,
}

impl DesktopNotifyCategory {
    #[cfg(target_os = "linux")]
    fn freedesktop_str(self) -> &'static str {
        match self {
            DesktopNotifyCategory::Message | DesktopNotifyCategory::Mention => "im.received",
            DesktopNotifyCategory::Call => "call.incoming",
            DesktopNotifyCategory::Friend => "presence.online",
            DesktopNotifyCategory::System => "x-rooftop.system",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct DesktopNotifyOpts {
    pub urgency: DesktopNotifyUrgency,
    pub category: DesktopNotifyCategory,
    /// When Rooftop already played its own cue, suppress the OS notification sound to avoid double-chiming.
    pub suppress_os_sound: bool,
    /// Optional per-thread collapse key (e.g. `"room:<id>"` or `"dm:<id>"`) so rapid bursts update in place on Linux/macOS.
    pub replace_tag: Option<String>,
    /// Optional space URL for cross-space / parked-voice notifications.
    pub space_url: Option<String>,
    /// Localized default action button label ("Ouvrir" / "Open") on Linux & Windows.
    pub open_label: Option<String>,
    /// Optional local PNG path for the sender's avatar (Linux `image-path`, macOS attachment, Windows `appLogoOverride`).
    pub avatar_path: Option<std::path::PathBuf>,
    /// Optional target message/note id so clicking the OS notification jumps directly to it.
    pub msg_id: Option<u64>,
}

#[cfg(target_os = "linux")]
static NOTIF_WAITERS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

static DELIVERED_NOTIF_TAGS: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::VecDeque<String>>,
> = std::sync::LazyLock::new(|| parking_lot::Mutex::new(std::collections::VecDeque::new()));

fn is_tracked_notif_tag(tag: &str) -> bool {
    matches!(
        tag.split_once(':').map(|(p, _)| p),
        Some("dm" | "room" | "mention" | "wizz" | "call" | "online")
    )
}

fn record_delivered_tag(tag: &str) {
    if !is_tracked_notif_tag(tag) {
        return;
    }
    let mut q = DELIVERED_NOTIF_TAGS.lock();
    if let Some(pos) = q.iter().position(|t| t == tag) {
        q.remove(pos);
    }
    while q.len() >= 128 {
        q.pop_front();
    }
    q.push_back(tag.to_string());
}

#[cfg(target_os = "linux")]
static LAST_NOTIF_BY_TAG: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::HashMap<String, (u32, std::time::Instant)>>,
> = std::sync::LazyLock::new(|| parking_lot::Mutex::new(std::collections::HashMap::new()));

#[cfg(target_os = "linux")]
static ACTIVE_LINUX_NOTIF_TARGETS: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::HashMap<u32, (Option<(bool, String)>, Option<String>, Option<u64>)>>,
> = std::sync::LazyLock::new(|| parking_lot::Mutex::new(std::collections::HashMap::new()));

/// Platform startup initialization for OS desktop notifications (Windows AUMID registration,
/// macOS UNUserNotificationCenter delegate installation). Safe to call multiple times.
pub fn init_desktop_notifications() {
    #[cfg(target_os = "windows")]
    ensure_windows_aumid();
    #[cfg(target_os = "macos")]
    mac::init();
}

/// Fire a native OS desktop notification (silently ignored on headless servers).
pub fn notify_desktop(title: &str, body: &str) {
    notify_desktop_with_opts(title, body, None, DesktopNotifyOpts::default());
}

#[cfg(not(target_os = "windows"))]
fn build_desktop_notification(
    title: &str,
    body: &str,
    opts: &DesktopNotifyOpts,
) -> notify_rust::Notification {
    let title = if title.trim().is_empty() {
        "Rooftop"
    } else {
        title
    };
    let body = if body.trim().is_empty() {
        "New message"
    } else {
        body
    };
    #[cfg(target_os = "macos")]
    {
        static MAC_NOTIF_INIT: std::sync::Once = std::sync::Once::new();
        MAC_NOTIF_INIT.call_once(|| {
            if let Err(err) = notify_rust::set_application("gg.rooftop.Rooftop") {
                rooftop_core::diag::log(format!("macos notify set_application failed: {err}"));
            }
        });
    }
    let mut n = notify_rust::Notification::new();
    n.summary(title).body(body).appname("Rooftop");
    #[cfg(target_os = "linux")]
    {
        n.icon("gg.rooftop.Rooftop");
        if let Some(ref p) = opts.avatar_path {
            n.hint(notify_rust::Hint::ImagePath(
                p.to_string_lossy().into_owned(),
            ));
        }
        n.action("default", opts.open_label.as_deref().unwrap_or("Open"));
        n.hint(notify_rust::Hint::DesktopEntry("gg.rooftop.Rooftop".into()));
        n.hint(notify_rust::Hint::Category(
            opts.category.freedesktop_str().into(),
        ));
        n.hint(notify_rust::Hint::SuppressSound(opts.suppress_os_sound));
        n.urgency(match opts.urgency {
            DesktopNotifyUrgency::Normal => notify_rust::Urgency::Normal,
            DesktopNotifyUrgency::Critical => notify_rust::Urgency::Critical,
        });
        if let Some(tag) = opts.replace_tag.as_deref() {
            let map = LAST_NOTIF_BY_TAG.lock();
            if let Some(&(prev_id, at)) = map.get(tag) {
                if at.elapsed() < std::time::Duration::from_secs(12) {
                    n.id(prev_id);
                }
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if !opts.suppress_os_sound {
            n.sound_name("default");
        }
    }
    n
}

/// Fire an interactive native OS desktop notification with urgency, category, sound-suppression,
/// burst-replacement tag, and click routing (DM / room / cross-space).
pub fn notify_desktop_with_opts(
    title: &str,
    body: &str,
    target: Option<(bool, String)>,
    opts: DesktopNotifyOpts,
) {
    if STREAMER_MODE_ACTIVE.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let title = title.to_string();
    let body = body.to_string();
    if let Some(tag) = opts.replace_tag.as_deref() {
        record_delivered_tag(tag);
    }
    #[cfg(target_os = "windows")]
    {
        let _ = windows_toast_sender().send(WinToastCmd::Show {
            title,
            body,
            target,
            opts,
            ack: None,
        });
        return;
    }
    #[cfg(not(target_os = "windows"))]
    let _ = notif_sender().send(NotifCmd::Show(Shown {
        title,
        body,
        target,
        opts,
        asked: std::time::Instant::now(),
    }));
}

/// Has nobody read what this notification is about? Only the tags the app takes away are followed.
#[cfg(not(target_os = "windows"))]
fn is_still_unread(tag: &str) -> bool {
    !is_tracked_notif_tag(tag) || DELIVERED_NOTIF_TAGS.lock().iter().any(|t| t == tag)
}

/// Hands one notification to the system, from the thread of `queue.rs`.
#[cfg(not(target_os = "windows"))]
fn show_now(shown: Shown) {
    let Shown {
        title,
        body,
        target,
        opts,
        asked: _,
    } = shown;
    #[cfg(target_os = "macos")]
    {
        match mac::send(&title, &body, target.as_ref(), &opts, false) {
            mac::SendOutcome::Delivered => return,
            mac::SendOutcome::Failed(err) => {
                rooftop_core::diag::log(format!("notify_desktop failed (macos): {err}"));
                return;
            }
            mac::SendOutcome::Unbundled => {
                let n = build_desktop_notification(&title, &body, &opts);
                if let Err(err) = n.show() {
                    rooftop_core::diag::log(format!("notify_desktop fallback failed (macos): {err}"));
                }
                return;
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let n = build_desktop_notification(&title, &body, &opts);
    // notify-rust >= 4.19 exposes NotificationHandle::wait_for_response on both Linux and Windows.
    #[cfg(target_os = "linux")]
    {
        match n.show() {
            Ok(handle) => {
                let id = handle.id();
                if let Some(tag) = opts.replace_tag.clone() {
                    let mut map = LAST_NOTIF_BY_TAG.lock();
                    if map.len() >= 64 {
                        map.retain(|_, (_, at)| at.elapsed() < std::time::Duration::from_secs(12));
                    }
                    let before = map.insert(tag, (id, std::time::Instant::now()));
                    // One bubble for each conversation, as on Mac and Windows: the older one, forgotten here, would stay.
                    if let Some((older, _)) = before.filter(|(older, _)| *older != id) {
                        close_notifications(vec![older]);
                    }
                }
                // If this id already has an active waiter (replaced in place), just refresh its
                // click target instead of stacking a second waiter thread for the same id.
                let need_waiter = {
                    let mut targets = ACTIVE_LINUX_NOTIF_TARGETS.lock();
                    let already = targets.contains_key(&id);
                    targets.insert(id, (target.clone(), opts.space_url.clone(), opts.msg_id));
                    !already
                };
                if need_waiter {
                    std::thread::spawn(move || open_on_click(handle, id));
                }
            }
            Err(err) => {
                rooftop_core::diag::log(format!("notify_desktop failed: {err}"));
            }
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
    {
        let _ = target;
        if let Err(err) = n.show() {
            rooftop_core::diag::log(format!("notify_desktop failed: {err}"));
        }
    }
}

/// Waits for the answer to a notification, on a thread of its own, and tells the app what to open.
#[cfg(target_os = "linux")]
fn open_on_click(handle: notify_rust::NotificationHandle, id: u32) {
    let prev = NOTIF_WAITERS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    if prev < 16 {
        let _ = handle.wait_for_response(|resp: &notify_rust::NotificationResponse| {
            if matches!(
                resp,
                notify_rust::NotificationResponse::Default | notify_rust::NotificationResponse::Action(_)
            ) {
                let latest = ACTIVE_LINUX_NOTIF_TARGETS.lock().get(&id).cloned();
                if let Some(tx) = OS_CMD_TX.get() {
                    if let Some((Some((is_dm, target_id)), space_url, msg_id)) = latest {
                        let _ = tx.send(OsCommand::OpenNotifTarget {
                            is_dm,
                            target_id,
                            space_url,
                            msg_id,
                        });
                    } else {
                        let _ = tx.send(OsCommand::Focus);
                    }
                }
            }
        });
    }
    ACTIVE_LINUX_NOTIF_TARGETS.lock().remove(&id);
    NOTIF_WAITERS.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
}

/// Dismiss previously delivered OS desktop notifications matching any of `tags` (when a thread is read).
/// Incoming-call tags (`call:*`) are always forwarded even if evicted from the bounded FIFO history.
pub fn dismiss_desktop_notifications(tags: &[String]) {
    if tags.is_empty() {
        return;
    }
    let to_clear: Vec<String> = {
        let mut q = DELIVERED_NOTIF_TAGS.lock();
        tags.iter()
            .filter(|t| {
                let removed = if let Some(pos) = q.iter().position(|x| x == t.as_str()) {
                    q.remove(pos);
                    true
                } else {
                    false
                };
                removed || t.starts_with("call:")
            })
            .cloned()
            .collect()
    };
    if to_clear.is_empty() {
        return;
    }
    ask_to_dismiss(to_clear);
}

/// Dismiss every delivered OS notification tracked in this session (e.g. on sign-out).
pub fn dismiss_all_delivered_notifications() {
    let to_clear: Vec<String> = DELIVERED_NOTIF_TAGS.lock().drain(..).collect();
    if !to_clear.is_empty() {
        ask_to_dismiss(to_clear);
    }
}

#[cfg(target_os = "linux")]
fn close_notifications(ids: Vec<u32>) {
    if ids.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        for id in ids {
            let _ = std::process::Command::new("gdbus")
                .args([
                    "call",
                    "--session",
                    "--dest",
                    "org.freedesktop.Notifications",
                    "--object-path",
                    "/org/freedesktop/Notifications",
                    "--method",
                    "org.freedesktop.Notifications.CloseNotification",
                    &id.to_string(),
                ])
                .output();
        }
    });
}

fn ask_to_dismiss(tags: Vec<String>) {
    #[cfg(target_os = "windows")]
    dismiss_tags_now(tags);
    #[cfg(not(target_os = "windows"))]
    let _ = notif_sender().send(NotifCmd::Dismiss(tags));
}

fn dismiss_tags_now(tags: Vec<String>) {
    #[cfg(target_os = "macos")]
    {
        for tag in tags {
            mac::remove(&tag);
        }
    }
    #[cfg(target_os = "windows")]
    {
        let tx = windows_toast_sender();
        for tag in tags {
            let _ = tx.send(WinToastCmd::Dismiss(tag));
        }
    }
    #[cfg(target_os = "linux")]
    {
        let ids: Vec<u32> = {
            let mut map = LAST_NOTIF_BY_TAG.lock();
            tags.iter()
                .filter_map(|t| map.remove(t.as_str()).map(|(id, _)| id))
                .collect()
        };
        close_notifications(ids);
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        let _ = tags;
    }
}

/// Send a synchronous diagnostic desktop notification (run on a worker thread) and report exact OS acceptance/error.
pub fn send_test_desktop_notification(
    title: &str,
    body: &str,
    suppress_os_sound: bool,
) -> Result<(), String> {
    let opts = DesktopNotifyOpts {
        urgency: DesktopNotifyUrgency::Normal,
        category: DesktopNotifyCategory::System,
        suppress_os_sound,
        replace_tag: Some("rooftop:test".into()),
        space_url: None,
        open_label: None,
        avatar_path: None,
        msg_id: None,
    };
    #[cfg(target_os = "windows")]
    {
        return show_windows_toast(title, body, None, &opts).map_err(|msg| {
            rooftop_core::diag::log(format!("test desktop notification failed (windows): {msg}"));
            msg
        });
    }
    #[cfg(target_os = "macos")]
    {
        match mac::send(title, body, None, &opts, true) {
            mac::SendOutcome::Delivered => return Ok(()),
            mac::SendOutcome::Failed(msg) => {
                rooftop_core::diag::log(format!("test desktop notification failed (macos): {msg}"));
                return Err(msg);
            }
            mac::SendOutcome::Unbundled => { /* fall through to notify-rust in unbundled cargo run */ }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let n = build_desktop_notification(title, body, &opts);
        match n.show() {
            Ok(_handle) => {
                #[cfg(target_os = "linux")]
                {
                    LAST_NOTIF_BY_TAG
                        .lock()
                        .insert("rooftop:test".into(), (_handle.id(), std::time::Instant::now()));
                }
                Ok(())
            }
            Err(err) => {
                let msg = err.to_string();
                rooftop_core::diag::log(format!("test desktop notification failed: {msg}"));
                Err(msg)
            }
        }
    }
}
