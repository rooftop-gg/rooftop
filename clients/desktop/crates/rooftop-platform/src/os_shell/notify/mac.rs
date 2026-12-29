//! Notifications on Mac, through the system's own notification centre (`mac_notifications.m`).

use std::ffi::{CStr, CString, c_char, c_int};

use super::DesktopNotifyOpts;
use crate::os_shell::{OS_CMD_TX, OsCommand};

static MAC_NOTIF_MSG_IDS: std::sync::LazyLock<
    parking_lot::Mutex<std::collections::HashMap<(bool, String), u64>>,
> = std::sync::LazyLock::new(|| parking_lot::Mutex::new(std::collections::HashMap::new()));

type ClickCb = extern "C" fn(is_dm: c_int, target_id: *const c_char, space_url: *const c_char);

unsafe extern "C" {
    fn rooftop_mac_notif_init(cb: ClickCb) -> c_int;
    fn rooftop_mac_notif_send(
        title: *const c_char,
        body: *const c_char,
        replace_tag: *const c_char,
        avatar_path: *const c_char,
        suppress_sound: c_int,
        is_dm: c_int,
        target_id: *const c_char,
        space_url: *const c_char,
        wait_auth_prompt: c_int,
        err_buf: *mut c_char,
        err_cap: usize,
    ) -> c_int;
    fn rooftop_mac_notif_remove(tag: *const c_char);
}

extern "C" fn on_click(is_dm: c_int, target_id: *const c_char, space_url: *const c_char) {
    let Some(tx) = OS_CMD_TX.get() else {
        return;
    };
    let target = if !target_id.is_null() {
        unsafe { CStr::from_ptr(target_id) }
            .to_str()
            .ok()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else {
        None
    };
    let space = if !space_url.is_null() {
        unsafe { CStr::from_ptr(space_url) }
            .to_str()
            .ok()
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    } else {
        None
    };
    if is_dm == 1 {
        let tid = target.unwrap_or_default();
        let msg_id = MAC_NOTIF_MSG_IDS.lock().remove(&(true, tid.clone()));
        let _ = tx.send(OsCommand::OpenNotifTarget {
            is_dm: true,
            target_id: tid,
            space_url: space,
            msg_id,
        });
    } else if let Some(tid) = target
        && is_dm == 0
    {
        let msg_id = MAC_NOTIF_MSG_IDS.lock().remove(&(false, tid.clone()));
        let _ = tx.send(OsCommand::OpenNotifTarget {
            is_dm: false,
            target_id: tid,
            space_url: space,
            msg_id,
        });
    } else {
        let _ = tx.send(OsCommand::Focus);
    }
}

pub enum SendOutcome {
    Delivered,
    Unbundled,
    Failed(String),
}

pub fn init() {
    static INIT: std::sync::Once = std::sync::Once::new();
    INIT.call_once(|| unsafe {
        let _ = rooftop_mac_notif_init(on_click);
    });
}

pub fn send(
    title: &str,
    body: &str,
    target: Option<&(bool, String)>,
    opts: &DesktopNotifyOpts,
    wait_auth_prompt: bool,
) -> SendOutcome {
    init();
    let clean = |s: &str| CString::new(s.replace('\0', "")).unwrap_or_else(|_| CString::new("").unwrap());
    let c_title = clean(if title.trim().is_empty() { "Rooftop" } else { title });
    let c_body = clean(if body.trim().is_empty() { "New message" } else { body });
    let c_tag = opts.replace_tag.as_deref().map(clean);
    let c_avatar = opts
        .avatar_path
        .as_deref()
        .and_then(|p| p.to_str())
        .map(clean);
    let c_target = target.map(|(_, id)| clean(id));
    let c_space = opts.space_url.as_deref().map(clean);
    if let Some((dm, tid)) = target {
        let mut map = MAC_NOTIF_MSG_IDS.lock();
        if let Some(mid) = opts.msg_id {
            if map.len() >= 128 {
                map.clear();
            }
            map.insert((*dm, tid.clone()), mid);
        } else {
            map.remove(&(*dm, tid.clone()));
        }
    }
    let is_dm: c_int = match target {
        Some((true, _)) => 1,
        Some((false, _)) => 0,
        None => -1,
    };
    let mut err_buf = [0u8; 256];
    let rc = unsafe {
        rooftop_mac_notif_send(
            c_title.as_ptr(),
            c_body.as_ptr(),
            c_tag.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
            c_avatar.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
            if opts.suppress_os_sound { 1 } else { 0 },
            is_dm,
            c_target.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
            c_space.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()),
            if wait_auth_prompt { 1 } else { 0 },
            err_buf.as_mut_ptr() as *mut c_char,
            err_buf.len(),
        )
    };
    match rc {
        0 => SendOutcome::Delivered,
        -1 => SendOutcome::Unbundled,
        _ => {
            let msg = unsafe { CStr::from_ptr(err_buf.as_ptr() as *const c_char) }
                .to_string_lossy()
                .trim()
                .to_string();
            SendOutcome::Failed(if msg.is_empty() {
                format!("UNUserNotificationCenter error ({rc})")
            } else {
                msg
            })
        }
    }
}

pub fn remove(tag: &str) {
    if let Ok(c_tag) = CString::new(tag.replace('\0', "")) {
        unsafe { rooftop_mac_notif_remove(c_tag.as_ptr()) };
    }
}
