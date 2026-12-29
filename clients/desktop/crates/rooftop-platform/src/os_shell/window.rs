//! The window itself: kept above the others, or asking for attention.

/// Toggle OS-level always-on-top ("pin above other windows") for a GPUI window.
/// Returns `true` if the OS accepted the request, or `false` when unsupported (e.g. Wayland xdg_toplevel).
pub fn set_window_always_on_top(window: &gpui::Window, on_top: bool) -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::{
            HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos,
        };
        let Some(hwnd_raw) = windows_hwnd_raw(window) else {
            return false;
        };
        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
        let insert_after = if on_top { HWND_TOPMOST } else { HWND_NOTOPMOST };
        unsafe {
            SetWindowPos(
                hwnd,
                Some(insert_after),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
            .is_ok()
        }
    }
    #[cfg(target_os = "macos")]
    {
        use objc2::{msg_send, runtime::AnyObject};
        use raw_window_handle::{HasWindowHandle, RawWindowHandle};
        let Ok(handle) = HasWindowHandle::window_handle(window) else {
            return false;
        };
        let RawWindowHandle::AppKit(raw) = handle.as_raw() else {
            return false;
        };
        // NSFloatingWindowLevel = 3, NSNormalWindowLevel = 0.
        let level: isize = if on_top { 3 } else { 0 };
        unsafe {
            let view = raw.ns_view.as_ptr() as *mut AnyObject;
            let ns_window: *mut AnyObject = msg_send![view, window];
            if ns_window.is_null() {
                return false;
            }
            let _: () = msg_send![ns_window, setLevel: level];
        }
        true
    }
    #[cfg(target_os = "linux")]
    {
        use raw_window_handle::{HasWindowHandle, RawWindowHandle};
        use x11rb::connection::Connection as _;
        use x11rb::protocol::xproto::{
            CLIENT_MESSAGE_EVENT, ClientMessageData, ClientMessageEvent, ConnectionExt as _,
            EventMask,
        };

        let Ok(handle) = HasWindowHandle::window_handle(window) else {
            return false;
        };
        let xwin: u32 = match handle.as_raw() {
            RawWindowHandle::Xlib(h) => h.window as u32,
            RawWindowHandle::Xcb(h) => h.window.get(),
            _ => return false,
        };
        if xwin == 0 {
            return false;
        }
        let Ok((conn, screen_num)) = x11rb::connect(None) else {
            return false;
        };
        let Some(screen) = conn.setup().roots.get(screen_num) else {
            return false;
        };
        let root = screen.root;
        let Some(wm_state) = conn
            .intern_atom(false, b"_NET_WM_STATE")
            .ok()
            .and_then(|c| c.reply().ok())
        else {
            return false;
        };
        let Some(above) = conn
            .intern_atom(false, b"_NET_WM_STATE_ABOVE")
            .ok()
            .and_then(|c| c.reply().ok())
        else {
            return false;
        };
        // EWMH: _NET_WM_STATE_ADD = 1, _NET_WM_STATE_REMOVE = 0.
        let action: u32 = if on_top { 1 } else { 0 };
        let event = ClientMessageEvent {
            response_type: CLIENT_MESSAGE_EVENT,
            format: 32,
            sequence: 0,
            window: xwin,
            type_: wm_state.atom,
            data: ClientMessageData::from([action, above.atom, 0, 1, 0]),
        };
        let mask = EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY;
        let ok = conn.send_event(false, root, mask, event).is_ok() && conn.flush().is_ok();
        ok
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (window, on_top);
        false
    }
}

#[cfg(target_os = "windows")]
pub(super) fn windows_hwnd_raw(window: &gpui::Window) -> Option<isize> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let handle = HasWindowHandle::window_handle(window).ok()?;
    let RawWindowHandle::Win32(raw) = handle.as_raw() else {
        return None;
    };
    Some(raw.hwnd.get())
}

#[cfg(target_os = "macos")]
static LAST_MAC_ATTENTION: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(-1);

/// Request subtle OS attention while the window is unfocused (Windows taskbar flash / macOS dock bounce).
pub fn request_user_attention(critical: bool, window: &gpui::Window) {
    #[cfg(target_os = "windows")]
    if let Some(raw) = windows_hwnd_raw(window) {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{FLASHW_ALL, FLASHW_TIMERNOFG, FLASHWINFO, FlashWindowEx},
        };
        let info = FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd: HWND(raw as *mut core::ffi::c_void),
            dwFlags: FLASHW_ALL | FLASHW_TIMERNOFG,
            uCount: if critical { 5 } else { 3 },
            dwTimeout: 0,
        };
        unsafe {
            let _ = FlashWindowEx(&info);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
            let prev = LAST_MAC_ATTENTION.swap(-1, std::sync::atomic::Ordering::AcqRel);
            if prev >= 0 {
                app.cancelUserAttentionRequest(prev);
            }
            let kind = if critical {
                objc2_app_kit::NSRequestUserAttentionType::CriticalRequest
            } else {
                objc2_app_kit::NSRequestUserAttentionType::InformationalRequest
            };
            let id = app.requestUserAttention(kind);
            LAST_MAC_ATTENTION.store(id, std::sync::atomic::Ordering::Release);
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        // gpui-ce 0.3 does not expose a Wayland/X11 user-attention hook on Linux.
        let _ = (critical, window);
    }
}

/// Cancel an active Windows taskbar flash or macOS dock bounce (e.g. when a call stops ringing or the window focuses).
pub fn cancel_user_attention(window: &gpui::Window) {
    #[cfg(target_os = "windows")]
    if let Some(raw) = windows_hwnd_raw(window) {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{FLASHW_STOP, FLASHWINFO, FlashWindowEx},
        };
        let info = FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd: HWND(raw as *mut core::ffi::c_void),
            dwFlags: FLASHW_STOP,
            uCount: 0,
            dwTimeout: 0,
        };
        unsafe {
            let _ = FlashWindowEx(&info);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let _ = window;
        let prev = LAST_MAC_ATTENTION.swap(-1, std::sync::atomic::Ordering::AcqRel);
        if prev >= 0 {
            if let Some(mtm) = objc2::MainThreadMarker::new() {
                objc2_app_kit::NSApplication::sharedApplication(mtm).cancelUserAttentionRequest(prev);
            }
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = window;
    }
}

#[cfg(any(target_os = "windows", test))]
const WIN_MSG_QUERYENDSESSION: u32 = 0x0011;
#[cfg(any(target_os = "windows", test))]
const WIN_MSG_ENDSESSION: u32 = 0x0016;

/// Pure Windows session-shutdown handler: clears the dirty-exit sentinel on `WM_QUERYENDSESSION`
/// and confirmed `WM_ENDSESSION` (`wparam != 0`), and re-arms it if the user cancels shutdown
/// (`WM_ENDSESSION` with `wparam == 0`). Returns `true` when the message was a session-end event.
#[cfg(any(target_os = "windows", test))]
pub(crate) fn handle_windows_session_end(
    msg: u32,
    wparam: usize,
    on_clean_exit: impl FnOnce(),
    on_restore: impl FnOnce(),
) -> bool {
    match msg {
        WIN_MSG_QUERYENDSESSION => {
            on_clean_exit();
            true
        }
        WIN_MSG_ENDSESSION => {
            if wparam != 0 {
                on_clean_exit();
            } else {
                on_restore();
            }
            true
        }
        _ => false,
    }
}

#[cfg(target_os = "windows")]
const HOTKEY_BEEP_SUBCLASS_ID: usize = 0x0400 + 0x299;

#[cfg(target_os = "windows")]
unsafe extern "system" fn hotkey_beep_guard_proc(
    hwnd: windows::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
    uid: usize,
    _ref_data: usize,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::Foundation::LRESULT;
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{MNC_CLOSE, WM_MENUCHAR, WM_NCDESTROY, WM_SYSCHAR};

    if msg == WM_NCDESTROY {
        let _ = unsafe { RemoveWindowSubclass(hwnd, Some(hotkey_beep_guard_proc), uid) };
        return unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    }
    // Windows OS shutdown / reboot / logoff kills GUI processes without running GPUI `on_app_quit`.
    // Mark clean exit here (and restore if shutdown is cancelled) while letting DefSubclassProc
    // return TRUE so Windows shutdown is never blocked.
    if handle_windows_session_end(
        msg,
        wparam.0,
        rooftop_core::crash_guard::mark_clean_exit,
        rooftop_core::crash_guard::restore_session_sentinel,
    ) {
        return unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    }
    // Frameless GPUI windows have no Win32 menu bar; letting Alt+<key> reach DefWindowProcW on
    // WM_MENUCHAR / WM_SYSCHAR emits the Windows default error ding (`MessageBeep`) on every
    // Alt-modified Mute/Deafen/Overlay hotkey press. Preserve Alt+Space (system window menu).
    if msg == WM_MENUCHAR {
        return LRESULT((MNC_CLOSE as isize) << 16);
    }
    if msg == WM_SYSCHAR && wparam.0 != (' ' as usize) {
        return LRESULT(0);
    }
    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

/// Install a lightweight Win32 window subclass that prevents Windows from playing its default
/// system error ding (`MessageBeep`) when pressing Alt-modified hotkeys (e.g. Mute / Deafen),
/// and marks clean exit on Windows OS session shutdown (`WM_QUERYENDSESSION` / `WM_ENDSESSION`).
pub fn install_windows_hotkey_beep_guard(window: &gpui::Window) {
    #[cfg(target_os = "windows")]
    if let Some(raw) = windows_hwnd_raw(window) {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::Shell::SetWindowSubclass;
        let hwnd = HWND(raw as *mut core::ffi::c_void);
        let _ = unsafe { SetWindowSubclass(hwnd, Some(hotkey_beep_guard_proc), HOTKEY_BEEP_SUBCLASS_ID, 0) };
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_session_end_marks_clean_exit_and_restores_on_cancel() {
        let mut cleaned = 0;
        let mut restored = 0;

        assert!(handle_windows_session_end(
            WIN_MSG_QUERYENDSESSION,
            0,
            || cleaned += 1,
            || restored += 1,
        ));
        assert_eq!((cleaned, restored), (1, 0));

        // Confirmed OS shutdown (`wparam != 0`) keeps clean exit marked.
        assert!(handle_windows_session_end(
            WIN_MSG_ENDSESSION,
            1,
            || cleaned += 1,
            || restored += 1,
        ));
        assert_eq!((cleaned, restored), (2, 0));

        // Cancelled OS shutdown (`wparam == 0`) re-arms the crash sentinel.
        assert!(handle_windows_session_end(
            WIN_MSG_ENDSESSION,
            0,
            || cleaned += 1,
            || restored += 1,
        ));
        assert_eq!((cleaned, restored), (2, 1));

        // Unrelated Win32 messages are ignored.
        assert!(!handle_windows_session_end(
            0x0112,
            0,
            || cleaned += 1,
            || restored += 1,
        ));
        assert_eq!((cleaned, restored), (2, 1));
    }
}
