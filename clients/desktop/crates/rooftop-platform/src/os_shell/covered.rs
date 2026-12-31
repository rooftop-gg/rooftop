//! Whether a window is wholly under the one in front, as behind a game in fullscreen. macOS and Wayland tell GPUI
//! (`Window::is_visible`); Windows, and X11 with a compositor, never do.
use gpui::Window;

/// Whether nothing of the window is left to see under the window in front. False when the system tells GPUI itself.
pub fn under_window_in_front(window: &Window) -> bool {
    #[cfg(windows)]
    return windows_says(window).unwrap_or(false);
    #[cfg(target_os = "linux")]
    return x11::says(window);
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = window;
        false
    }
}

/// Whether `front` hides all of `ours` on its screen (left, top, right, bottom): a maximized window goes a few
/// pixels past the edges.
#[cfg(any(windows, target_os = "linux", test))]
fn covers(front: [i32; 4], ours: [i32; 4], screen: Option<[i32; 4]>) -> bool {
    let s = screen.unwrap_or(ours);
    let seen = [ours[0].max(s[0]), ours[1].max(s[1]), ours[2].min(s[2]), ours[3].min(s[3])];
    front[0] <= seen[0] && front[1] <= seen[1] && front[2] >= seen[2] && front[3] >= seen[3]
}

#[cfg(windows)]
fn windows_says(window: &Window) -> Option<bool> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow};
    use windows::Win32::UI::WindowsAndMessaging::{GetClassNameW, GetForegroundWindow, GetWindowRect};

    let RawWindowHandle::Win32(raw) = HasWindowHandle::window_handle(window).ok()?.as_raw() else { return None };
    let hwnd = HWND(raw.hwnd.get() as *mut core::ffi::c_void);
    let sides = |r: RECT| [r.left, r.top, r.right, r.bottom];
    unsafe {
        let front = GetForegroundWindow();
        if front.is_invalid() || front == hwnd {
            return None;
        }
        // The desktop is under every window, though as large as all the screens.
        let mut name = [0u16; 16];
        let len = GetClassNameW(front, &mut name).max(0) as usize;
        if matches!(String::from_utf16_lossy(&name[..len]).as_str(), "Progman" | "WorkerW") {
            return None;
        }
        let (mut ours, mut theirs) = (RECT::default(), RECT::default());
        GetWindowRect(hwnd, &mut ours).ok()?;
        GetWindowRect(front, &mut theirs).ok()?;
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        let screen = GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info)
            .as_bool()
            .then(|| sides(info.rcMonitor));
        Some(covers(sides(theirs), sides(ours), screen))
    }
}

#[cfg(target_os = "linux")]
mod x11 {
    use std::{
        cell::RefCell,
        time::{Duration, Instant},
    };

    use gpui::Window;
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use x11rb::{
        connection::Connection as _,
        protocol::xproto::{AtomEnum, ConnectionExt as _},
        rust_connection::RustConnection,
    };

    /// Asked again after this long: each answer is a few round trips to the X server.
    const GOOD_FOR: Duration = Duration::from_millis(250);

    struct Server {
        conn: RustConnection,
        root: u32,
        active: u32,
        window_type: u32,
        desktop: u32,
    }

    struct Asked {
        /// None when the X server cannot be reached.
        server: Option<Server>,
        last: Option<(Instant, bool)>,
    }

    thread_local! {
        static ASKED: RefCell<Option<Asked>> = const { RefCell::new(None) };
    }

    pub(super) fn says(window: &Window) -> bool {
        let id = match HasWindowHandle::window_handle(window).map(|h| h.as_raw()) {
            Ok(RawWindowHandle::Xcb(h)) => h.window.get(),
            Ok(RawWindowHandle::Xlib(h)) => h.window as u32,
            _ => return false,
        };
        ASKED.with_borrow_mut(|asked| {
            let asked = asked.get_or_insert_with(|| Asked { server: connect(), last: None });
            if let Some((_, said)) = asked.last.filter(|(at, _)| at.elapsed() < GOOD_FOR) {
                return said;
            }
            let said = asked.server.as_ref().and_then(|server| under(server, id)).unwrap_or(false);
            asked.last = Some((Instant::now(), said));
            said
        })
    }

    fn connect() -> Option<Server> {
        let (conn, screen) = x11rb::connect(None).ok()?;
        let root = conn.setup().roots.get(screen)?.root;
        let atom = |name: &[u8]| Some(conn.intern_atom(false, name).ok()?.reply().ok()?.atom);
        let active = atom(b"_NET_ACTIVE_WINDOW")?;
        let window_type = atom(b"_NET_WM_WINDOW_TYPE")?;
        let desktop = atom(b"_NET_WM_WINDOW_TYPE_DESKTOP")?;
        Some(Server { conn, root, active, window_type, desktop })
    }

    fn under(server: &Server, ours: u32) -> Option<bool> {
        let &Server { ref conn, root, active, window_type, desktop } = server;
        let named = conn.get_property(false, root, active, AtomEnum::WINDOW, 0, 1).ok()?.reply().ok()?;
        let front = match named.value32().and_then(|mut v| v.next()) {
            Some(front) if front != 0 => front,
            // No window manager to say it: the one the keyboard writes to.
            _ => conn.get_input_focus().ok()?.reply().ok()?.focus,
        };
        // 0 and 1: nobody has the focus, or whoever is under the pointer.
        if front <= 1 || front == ours || front == root {
            return None;
        }
        // The desktop (KDE, XFCE) is under every window, though as large as the screen.
        let types = conn.get_property(false, front, window_type, AtomEnum::ATOM, 0, 16).ok()?.reply().ok()?;
        if types.value32().is_some_and(|mut types| types.any(|one| one == desktop)) {
            return None;
        }
        let place = |id: u32| {
            let size = conn.get_geometry(id).ok()?.reply().ok()?;
            let at = conn.translate_coordinates(id, root, 0, 0).ok()?.reply().ok()?;
            let (x, y) = (i32::from(at.dst_x), i32::from(at.dst_y));
            Some([x, y, x + i32::from(size.width), y + i32::from(size.height)])
        };
        Some(super::covers(place(front)?, place(ours)?, None))
    }
}

#[cfg(test)]
mod tests {
    use super::covers;

    #[test]
    fn a_window_is_under_the_one_in_front_only_when_nothing_of_it_is_left() {
        let screen = Some([0, 0, 1920, 1080]);
        let game = [0, 0, 1920, 1080];
        assert!(covers(game, [200, 100, 1400, 900], screen));
        assert!(covers(game, [200, 100, 1400, 900], None));
        assert!(covers(game, [-8, -8, 1928, 1048], screen), "maximized, a little past the edges");
        assert!(!covers(game, [1920, 0, 3286, 768], Some([1920, 0, 3286, 768])), "on the second screen");
        assert!(!covers(game, [1900, 100, 2500, 700], Some([1920, 0, 3286, 768])), "across two screens");
        assert!(!covers([0, 0, 1000, 800], [200, 100, 1400, 900], screen), "a corner is still seen");
    }
}
