//! A picture of the app's own window, or none.
//!
//! Each system is asked for the content of one window that is proven to belong to this process,
//! never for a part of the screen. There is no second try with something wider.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "linux")]
mod wayland;
#[cfg(windows)]
mod windows;
#[cfg(target_os = "linux")]
mod x11;

use crate::{BadPicture, Picture, random_hex};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::fmt;
use std::time::Duration;

/// Why there is no picture.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NotPossible {
    /// This system has no way to read one window alone.
    Unsupported,
    /// Wayland does not say which window is whose: the window must carry a [`Mark`].
    NeedsMark,
    /// The window is not proven to be this process's.
    NotOurs,
    /// Minimized, hidden or empty.
    Hidden,
    /// Windows share one image here (X11 without compositing): others would be in the picture.
    NotAlone,
    /// The system gave a picture of a single color: protected, or not drawn yet.
    Blank,
    /// To be called on the main thread.
    WrongThread,
    /// The system failed.
    Failed(String),
}

impl fmt::Display for NotPossible {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "no picture of the window: {self:?}")
    }
}

impl std::error::Error for NotPossible {}

impl From<BadPicture> for NotPossible {
    fn from(_: BadPicture) -> Self {
        Self::Hidden
    }
}

/// Pixels of a window: RGBA, alpha ignored.
struct Frame {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
}

impl Frame {
    fn picture(self) -> Result<Picture, NotPossible> {
        let first = self.rgba.get(..3).ok_or(NotPossible::Hidden)?;
        if self
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| &p[..3] == first)
        {
            return Err(NotPossible::Blank);
        }
        Ok(Picture::from_rgba(self.width, self.height, self.rgba)?)
    }
}

/// A picture of `window`, which must be this process's. Take it before the panel shows.
///
/// Windows, macOS (main thread only), and X11 when a compositor runs. Wayland: see [`Mark`].
/// A toolkit that can give its own frame should: [`Picture::from_rgba`] works everywhere.
pub fn capture_own_window(window: &impl HasWindowHandle) -> Result<Picture, NotPossible> {
    let window = window.window_handle().map_err(|_| NotPossible::Hidden)?;
    match window.as_raw() {
        #[cfg(windows)]
        RawWindowHandle::Win32(window) => windows::capture(window.hwnd.get())?.picture(),
        #[cfg(target_os = "macos")]
        // SAFETY: the borrowed handle keeps the view alive.
        RawWindowHandle::AppKit(window) => unsafe { macos::capture(window.ns_view) }?.picture(),
        #[cfg(target_os = "linux")]
        RawWindowHandle::Xlib(window) => u32::try_from(window.window)
            .map_err(|_| NotPossible::NotOurs)
            .and_then(x11::capture)?
            .picture(),
        #[cfg(target_os = "linux")]
        RawWindowHandle::Xcb(window) => x11::capture(window.window.get())?.picture(),
        #[cfg(target_os = "linux")]
        RawWindowHandle::Wayland(_) => Err(NotPossible::NeedsMark),
        _ => Err(NotPossible::Unsupported),
    }
}

/// Proof of a window on Wayland, where names and titles are free to all and no list says whose a
/// window is: a title nobody could guess, worn for the time of the picture.
///
/// Set the window's title to [`title`](Self::title), call [`capture`](Self::capture) from another
/// thread, put the title back.
pub struct Mark(String);

impl Default for Mark {
    fn default() -> Self {
        Self(random_hex(16))
    }
}

impl Mark {
    pub fn title(&self) -> &str {
        &self.0
    }

    /// Waits for one window to wear the mark, for `most` at most, and takes its picture.
    pub fn capture(&self, most: Duration) -> Result<Picture, NotPossible> {
        #[cfg(target_os = "linux")]
        return wayland::capture(&self.0, most)?.picture();
        #[cfg(not(target_os = "linux"))]
        {
            let _ = most;
            Err(NotPossible::Unsupported)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use raw_window_handle::{HandleError, OrbitalWindowHandle, WindowHandle};
    use std::ptr::NonNull;

    struct Window(RawWindowHandle);

    impl HasWindowHandle for Window {
        fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
            // SAFETY: only handles that nothing reads through are made here.
            Ok(unsafe { WindowHandle::borrow_raw(self.0) })
        }
    }

    #[test]
    fn a_system_that_cannot_promise_gives_none() {
        let unknown = OrbitalWindowHandle::new(NonNull::dangling());
        assert_eq!(
            capture_own_window(&Window(unknown.into())).unwrap_err(),
            NotPossible::Unsupported
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn wayland_without_a_mark_gives_none() {
        let window = raw_window_handle::WaylandWindowHandle::new(NonNull::dangling());
        assert_eq!(
            capture_own_window(&Window(window.into())).unwrap_err(),
            NotPossible::NeedsMark
        );
    }

    #[test]
    fn a_blank_frame_is_no_picture() {
        let blank = Frame {
            width: 2,
            height: 1,
            rgba: vec![0, 0, 0, 9, 0, 0, 0, 255],
        };
        assert_eq!(blank.picture().unwrap_err(), NotPossible::Blank);
        let drawn = Frame {
            width: 2,
            height: 1,
            rgba: vec![0, 0, 0, 0, 9, 9, 9, 0],
        };
        assert_eq!(drawn.picture().unwrap().size(), (2, 1));
    }

    #[cfg(windows)]
    #[test]
    fn a_window_of_another_process_gives_none() {
        use windows_sys::Win32::UI::WindowsAndMessaging::GetDesktopWindow;
        // SAFETY: takes nothing, reads nothing.
        let desktop = unsafe { GetDesktopWindow() };
        let window = raw_window_handle::Win32WindowHandle::new(
            std::num::NonZeroIsize::new(desktop as isize).unwrap(),
        );
        assert_eq!(
            capture_own_window(&Window(window.into())).unwrap_err(),
            NotPossible::NotOurs
        );
    }
}
