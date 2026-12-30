//! The screens and windows one can share, and whether the chosen one is still there.

use gpui::RenderImage;
use std::sync::Arc;

use super::{
    games::{looks_like_game, process_exe_hint},
    picture::bgra_to_render_image,
    pixels::{i420_to_bgra, rgba_to_i420},
};

#[derive(Clone)]
pub struct CaptureTarget {
    pub id: u32,
    pub name: String,
    pub is_window: bool,
    pub width: u32,
    pub height: u32,
    /// True physical pixel height of the captured source (differs from `height` on macOS Retina / Linux HiDPI).
    pub pixel_height: u32,
    pub thumbnail: Option<Arc<RenderImage>>,
    /// Process that owns the window (`None` for screens, or when the OS does not say).
    pub pid: Option<u32>,
    /// Owning app as the OS names it (X11 `WM_CLASS`, Windows file description, macOS owner name).
    pub app_name: String,
    /// The window looks like a running game (see `looks_like_game`).
    pub is_game: bool,
    /// True for the OS primary monitor (`false` for windows and secondary displays).
    pub is_primary: bool,
    /// Monitor refresh rate in Hz when reported by the OS (`None` for windows).
    pub refresh_hz: Option<u32>,
    /// Virtual desktop coordinates of a monitor (`0, 0` for windows).
    pub x: i32,
    pub y: i32,
    /// A game down in the taskbar: it stays in the list, its picture starts when it comes back.
    pub minimized: bool,
}

/// True when running under a Linux Wayland compositor (GNOME, KDE, Hyprland, Sway...).
pub fn is_wayland_session() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
            || std::env::var("XDG_SESSION_TYPE")
                .map(|v| v.eq_ignore_ascii_case("wayland"))
                .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

fn should_include_window_ex(
    title: &str,
    minimized: bool,
    width: u32,
    height: u32,
    allow_hidden: bool,
) -> bool {
    let trimmed = title.trim();
    !trimmed.is_empty()
        && !trimmed.eq_ignore_ascii_case("Rooftop Overlay")
        && (allow_hidden || !minimized)
        && width >= 120
        && height >= 80
}

/// A game played in exclusive fullscreen goes down to the taskbar as soon as another window is
/// clicked, Rooftop's share window included: hidden like any minimized window, it could never be
/// picked. `width` x `height` is the size it comes back to, `fills_monitor` whether that size is a
/// whole screen.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn keep_minimized_game(
    title: &str,
    app_name: &str,
    exe_hint: &str,
    width: u32,
    height: u32,
    fills_monitor: bool,
) -> bool {
    should_include_window_ex(title, true, width, height, true)
        && looks_like_game(app_name, exe_hint, fills_monitor)
}

/// The size a minimized window comes back to, and whether it fills its screen. Its rectangle while
/// minimized is a stub of the taskbar's (160x28), which says nothing of the window.
#[cfg(target_os = "windows")]
fn minimized_window_size(window_id: u32) -> Option<(u32, u32, bool)> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
    };
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowPlacement, WINDOWPLACEMENT};
    let hwnd = HWND(window_id as usize as *mut core::ffi::c_void);
    let mut place = WINDOWPLACEMENT {
        length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    unsafe { GetWindowPlacement(hwnd, &mut place) }.ok()?;
    let back = place.rcNormalPosition;
    let (w, h) = ((back.right - back.left).max(0) as u32, (back.bottom - back.top).max(0) as u32);
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    // For a minimized window, Windows answers with the screen it was on before.
    let screen = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    let known = unsafe { GetMonitorInfoW(screen, &mut info) }.as_bool();
    let (mw, mh) = (
        (info.rcMonitor.right - info.rcMonitor.left).max(0) as u32,
        (info.rcMonitor.bottom - info.rcMonitor.top).max(0) as u32,
    );
    Some((w, h, known && mw > 0 && w + 2 >= mw && h + 2 >= mh))
}

/// True while the shared window is down in the taskbar: Windows and X11 then have no picture of it
/// (X11 neither for a window on another workspace). macOS keeps the behaviour of its own capture.
pub(super) fn is_target_window_minimized(window_id: u32) -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::IsIconic;
        window_id != 0 && unsafe { IsIconic(HWND(window_id as usize as *mut core::ffi::c_void)) }.as_bool()
    }
    #[cfg(target_os = "linux")]
    {
        window_id != 0 && !is_wayland_session() && !is_x11_window_in_view(window_id)
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        let _ = window_id;
        false
    }
}

/// Whether the X server draws this window. True when it cannot say. Asked for every picture: the
/// thread keeps its connection.
#[cfg(target_os = "linux")]
fn is_x11_window_in_view(window_id: u32) -> bool {
    use x11rb::protocol::xproto::{ConnectionExt, MapState};
    thread_local! {
        static X11: Option<x11rb::rust_connection::RustConnection> =
            x11rb::connect(None).ok().map(|(connection, _)| connection);
    }
    X11.with(|x11| {
        x11.as_ref()
            .and_then(|c| c.get_window_attributes(window_id).ok()?.reply().ok())
            .is_none_or(|window| window.map_state == MapState::VIEWABLE)
    })
}

fn should_include_window(title: &str, minimized: bool, width: u32, height: u32) -> bool {
    // On Linux X11, window managers set `_NET_WM_STATE_HIDDEN` (reported as `minimized` by xcap)
    // on windows living on other workspaces, so keep them visible in the picker.
    should_include_window_ex(title, minimized, width, height, cfg!(target_os = "linux"))
}

#[cfg(target_os = "linux")]
fn x11_window_title_fallback(window_id: u32) -> Option<(String, String, Option<u32>, u32, u32)> {
    use x11rb::protocol::xproto::{AtomEnum, ConnectionExt};
    let (conn, _) = x11rb::connect(None).ok()?;
    let geom = conn.get_geometry(window_id).ok()?.reply().ok()?;
    let w = geom.width as u32;
    let h = geom.height as u32;
    let read_str_prop = |prop: u32, ty: u32| -> Option<String> {
        let rep = conn
            .get_property(false, window_id, prop, ty, 0, 1024)
            .ok()?
            .reply()
            .ok()?;
        let s = String::from_utf8_lossy(&rep.value)
            .trim_end_matches('\0')
            .trim()
            .to_string();
        (!s.is_empty()).then_some(s)
    };
    let net_wm_name = conn.intern_atom(true, b"_NET_WM_NAME").ok()?.reply().ok()?.atom;
    let utf8_string = conn.intern_atom(true, b"UTF8_STRING").ok()?.reply().ok()?.atom;
    let net_wm_pid = conn.intern_atom(true, b"_NET_WM_PID").ok()?.reply().ok()?.atom;
    let mut title = String::new();
    if net_wm_name != 0 && utf8_string != 0 {
        if let Some(s) = read_str_prop(net_wm_name, utf8_string) {
            title = s;
        }
    }
    if title.is_empty() {
        title = read_str_prop(AtomEnum::WM_NAME.into(), AtomEnum::STRING.into())
            .or_else(|| {
                (utf8_string != 0)
                    .then(|| read_str_prop(AtomEnum::WM_NAME.into(), utf8_string))
                    .flatten()
            })
            .unwrap_or_default();
    }
    let wm_class_raw = conn
        .get_property(false, window_id, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 1024)
        .ok()
        .and_then(|c| c.reply().ok())
        .map(|r| String::from_utf8_lossy(&r.value).into_owned())
        .unwrap_or_default();
    let app_name = wm_class_raw
        .split('\0')
        .nth(1)
        .filter(|s| !s.trim().is_empty())
        .or_else(|| wm_class_raw.split('\0').next())
        .unwrap_or("")
        .trim()
        .to_string();
    if title.is_empty() {
        title = app_name.clone();
    }
    let pid = (net_wm_pid != 0)
        .then(|| {
            conn.get_property(false, window_id, net_wm_pid, AtomEnum::CARDINAL, 0, 4)
                .ok()?
                .reply()
                .ok()?
                .value32()?
                .next()
                .filter(|&p| p != 0)
        })
        .flatten();
    Some((title, app_name, pid, w, h))
}

#[cfg(target_os = "linux")]
fn x11_extra_client_window_ids() -> Vec<u32> {
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{AtomEnum, ConnectionExt};
    let Ok((conn, _)) = x11rb::connect(None) else {
        return Vec::new();
    };
    let Ok(atom_rep) = conn.intern_atom(true, b"_NET_CLIENT_LIST").and_then(|c| Ok(c.reply())) else {
        return Vec::new();
    };
    let Ok(atom_rep) = atom_rep else {
        return Vec::new();
    };
    if atom_rep.atom == 0 {
        return Vec::new();
    }
    let mut ids = Vec::new();
    for screen in &conn.setup().roots {
        if let Some(rep) = conn
            .get_property(false, screen.root, atom_rep.atom, AtomEnum::WINDOW, 0, 1024)
            .ok()
            .and_then(|c| c.reply().ok())
        {
            if let Some(iter) = rep.value32() {
                ids.extend(iter);
            }
        }
    }
    ids
}

/// Check whether a captured window handle still exists on the OS so screen sharing stops
/// immediately instead of streaming a frozen last frame after the app closes.
pub(super) fn is_target_window_alive(window_id: u32) -> bool {
    if window_id == 0 {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::WindowsAndMessaging::IsWindow;
        let hwnd = HWND(window_id as usize as *mut core::ffi::c_void);
        unsafe { IsWindow(Some(hwnd)).as_bool() }
    }
    #[cfg(target_os = "linux")]
    {
        if is_wayland_session() {
            return true;
        }
        use x11rb::protocol::xproto::ConnectionExt;
        let Ok((conn, _)) = x11rb::connect(None) else {
            return true;
        };
        match conn.get_window_attributes(window_id) {
            Ok(cookie) => cookie.reply().is_ok(),
            Err(_) => true,
        }
    }
    #[cfg(target_os = "macos")]
    {
        #[link(name = "CoreGraphics", kind = "framework")]
        unsafe extern "C" {
            fn CGWindowListCopyWindowInfo(
                option: u32,
                relative_to_window: u32,
            ) -> *const core::ffi::c_void;
        }
        #[link(name = "CoreFoundation", kind = "framework")]
        unsafe extern "C" {
            fn CFArrayGetCount(array: *const core::ffi::c_void) -> isize;
            fn CFRelease(cf: *const core::ffi::c_void);
        }
        // kCGWindowListOptionIncludingWindow (1 << 3): checks this specific CGWindowID
        // even when minimized, hidden via Cmd+H, or on another macOS Space.
        const K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW: u32 = 1 << 3;
        unsafe {
            let arr =
                CGWindowListCopyWindowInfo(K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW, window_id);
            if arr.is_null() {
                return true;
            }
            let alive = CFArrayGetCount(arr) > 0;
            CFRelease(arr);
            alive
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        true
    }
}

/// Physical pixel height from an OS-reported height and display scale factor.
/// When `height_is_logical` is true (macOS Retina points, Linux X11 xcap scaled height),
/// multiplies by `scale_factor.max(1.0)`; otherwise returns `height` as-is (Windows physical pixels).
pub(super) fn scaled_pixel_height(height: u32, scale_factor: f32, height_is_logical: bool) -> u32 {
    if !height_is_logical {
        return height;
    }
    let scale = if scale_factor.is_finite() && scale_factor > 1.0 {
        scale_factor
    } else {
        1.0
    };
    ((height as f64) * (scale as f64)).round().clamp(0.0, u32::MAX as f64) as u32
}

fn monitor_pixel_height(height: u32, scale_factor: f32) -> u32 {
    // Verified against pinned `xcap 0.9.11`:
    // - Windows `xcap::Monitor::height()` reads `dmPelsHeight` (already physical pixels).
    // - macOS (`CGDisplayBounds`) and Linux (`monitor_info.height() / scale_factor`) return logical height.
    scaled_pixel_height(height, scale_factor, !cfg!(target_os = "windows"))
}

fn window_pixel_height(height: u32, scale_factor: f32) -> u32 {
    // Only macOS `CGWindowBounds` returns logical points; Windows (`DWMWA_EXTENDED_FRAME_BOUNDS`)
    // and Linux X11 (`GetGeometry`) already report physical pixels.
    scaled_pixel_height(height, scale_factor, cfg!(target_os = "macos"))
}

/// Tallest connected monitor in physical pixels (`0` when the OS does not report monitors).
/// Does not capture thumbnails; safe and fast to call before a screen share starts.
pub fn max_monitor_pixel_height() -> u32 {
    let Ok(monitors) = xcap::Monitor::all() else {
        return 0;
    };
    monitors
        .into_iter()
        .filter_map(|m| {
            let h = m.height().ok()?;
            let scale = m.scale_factor().unwrap_or(1.0);
            Some(monitor_pixel_height(h, scale))
        })
        .max()
        .unwrap_or(0)
}

/// Physical pixel height of a specific monitor/window target (or primary monitor when `target_id` is `None`).
/// Returns `0` if unavailable without capturing any thumbnails.
pub fn target_pixel_height(target_id: Option<u32>, is_window: bool) -> u32 {
    if is_window {
        let Some(tid) = target_id else {
            return 0;
        };
        let Ok(windows) = xcap::Window::all() else {
            return 0;
        };
        return windows
            .into_iter()
            .find(|w| w.id().ok() == Some(tid))
            .and_then(|w| {
                let h = w.height().ok()?;
                let scale = w
                    .current_monitor()
                    .ok()
                    .and_then(|m| m.scale_factor().ok())
                    .unwrap_or(1.0);
                Some(window_pixel_height(h, scale))
            })
            .unwrap_or(0);
    }
    let Ok(monitors) = xcap::Monitor::all() else {
        return 0;
    };
    let chosen = target_id
        .and_then(|tid| monitors.iter().find(|m| m.id().ok() == Some(tid)))
        .or_else(|| monitors.iter().find(|m| m.is_primary().unwrap_or(false)))
        .or_else(|| monitors.first());
    chosen
        .and_then(|m| {
            let h = m.height().ok()?;
            let scale = m.scale_factor().unwrap_or(1.0);
            Some(monitor_pixel_height(h, scale))
        })
        .unwrap_or(0)
}

/// Enumerate available screens and open windows with live thumbnail previews for the Screen Share Picker.
pub fn list_capture_targets() -> Vec<CaptureTarget> {
    let mut out = Vec::new();
    if let Ok(monitors) = xcap::Monitor::all() {
        for (idx, m) in monitors.into_iter().enumerate() {
            let id = m.id().unwrap_or(idx as u32);
            let name = m
                .name()
                .ok()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("Écran {}", idx + 1));
            let w = m.width().unwrap_or(1920);
            let h = m.height().unwrap_or(1080);
            let pixel_height = monitor_pixel_height(h, m.scale_factor().unwrap_or(1.0));
            let is_primary = m.is_primary().unwrap_or(idx == 0);
            let refresh_hz = m.frequency().ok().map(|f| f.round() as u32).filter(|&f| f > 0);
            let mx = m.x().unwrap_or(0);
            let my = m.y().unwrap_or(0);
            let thumb = m.capture_image().ok().and_then(|img| {
                let mut i420 = rgba_to_i420(img.as_raw(), img.width(), img.height());
                i420 = i420.scale(320, 180);
                let (bw, bh, bgra) = i420_to_bgra(&i420);
                bgra_to_render_image(bw, bh, bgra)
            });
            out.push(CaptureTarget {
                id,
                name,
                is_window: false,
                width: w,
                height: h,
                pixel_height,
                thumbnail: thumb,
                pid: None,
                app_name: String::new(),
                is_game: false,
                is_primary,
                refresh_hz,
                x: mx,
                y: my,
                minimized: false,
            });
        }
    }
    let mut seen_ids = std::collections::HashSet::new();
    let mut added = 0usize;
    if let Ok(windows) = xcap::Window::all() {
        // Filter FIRST before capping so invisible/helper/dock OS windows never crowd out real user windows.
        for win in windows {
            if added >= 64 {
                break;
            }
            let id = win.id().unwrap_or(0);
            #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
            let mut app_name = win.app_name().unwrap_or_default();
            let mut title = win.title().unwrap_or_default();
            #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
            let mut w = win.width().unwrap_or(0);
            #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
            let mut h = win.height().unwrap_or(0);
            #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
            let mut pid = win.pid().ok().filter(|&p| p != 0);
            #[cfg(target_os = "linux")]
            if title.trim().is_empty() && id != 0 {
                if let Some((ft, fa, fp, fw, fh)) = x11_window_title_fallback(id) {
                    title = ft;
                    if app_name.trim().is_empty() {
                        app_name = fa;
                    }
                    if pid.is_none() {
                        pid = fp;
                    }
                    if w == 0 || h == 0 {
                        w = fw;
                        h = fh;
                    }
                }
            }
            if title.trim().is_empty() && !app_name.trim().is_empty() {
                title = app_name.clone();
            }
            let minimized = win.is_minimized().unwrap_or(false);
            #[cfg(target_os = "windows")]
            if minimized {
                let Some((back_w, back_h, fills)) = minimized_window_size(id) else {
                    continue;
                };
                let exe_hint = pid.map(process_exe_hint).unwrap_or_default();
                if keep_minimized_game(&title, &app_name, &exe_hint, back_w, back_h, fills)
                    && seen_ids.insert(id)
                {
                    out.push(CaptureTarget {
                        id,
                        name: title,
                        is_window: true,
                        width: back_w,
                        height: back_h,
                        pixel_height: back_h,
                        thumbnail: None,
                        pid,
                        app_name,
                        is_game: true,
                        is_primary: false,
                        refresh_hz: None,
                        x: 0,
                        y: 0,
                        minimized: true,
                    });
                    added += 1;
                }
                continue;
            }
            if !should_include_window(&title, minimized, w, h) {
                continue;
            }
            if id != 0 && !seen_ids.insert(id) {
                continue;
            }
            let thumb = if added < 24 {
                win.capture_image().ok().and_then(|img| {
                    let iw = img.width();
                    let ih = img.height();
                    if iw == 0 || ih == 0 {
                        return None;
                    }
                    let mut i420 = rgba_to_i420(img.as_raw(), iw, ih);
                    i420 = i420.scale(320, 180);
                    let (bw, bh, bgra) = i420_to_bgra(&i420);
                    bgra_to_render_image(bw, bh, bgra)
                })
            } else {
                None
            };
            let cur_mon = win.current_monitor().ok();
            let fills_monitor = cur_mon.as_ref().is_some_and(|m| {
                let (mw, mh) = (m.width().unwrap_or(u32::MAX), m.height().unwrap_or(u32::MAX));
                w + 2 >= mw && h + 2 >= mh
            });
            let win_scale = cur_mon
                .as_ref()
                .and_then(|m| m.scale_factor().ok())
                .unwrap_or(1.0);
            let pixel_height = window_pixel_height(h, win_scale);
            let exe_hint = pid.map(process_exe_hint).unwrap_or_default();
            let is_game = looks_like_game(&app_name, &exe_hint, fills_monitor);
            out.push(CaptureTarget {
                id,
                name: title,
                is_window: true,
                width: w,
                height: h,
                pixel_height,
                thumbnail: thumb,
                pid,
                app_name,
                is_game,
                is_primary: false,
                refresh_hz: None,
                x: 0,
                y: 0,
                minimized: false,
            });
            added += 1;
        }
    }
    #[cfg(target_os = "linux")]
    if !is_wayland_session() && added < 64 {
        for id in x11_extra_client_window_ids() {
            if added >= 64 {
                break;
            }
            if id == 0 || seen_ids.contains(&id) {
                continue;
            }
            if let Some((title, app_name, pid, w, h)) = x11_window_title_fallback(id) {
                if !should_include_window(&title, false, w, h) {
                    continue;
                }
                seen_ids.insert(id);
                let exe_hint = pid.map(process_exe_hint).unwrap_or_default();
                let is_game = looks_like_game(&app_name, &exe_hint, false);
                out.push(CaptureTarget {
                    id,
                    name: title,
                    is_window: true,
                    width: w,
                    height: h,
                    pixel_height: h,
                    thumbnail: None,
                    pid,
                    app_name,
                    is_game,
                    is_primary: false,
                    refresh_hz: None,
                    x: 0,
                    y: 0,
                    minimized: false,
                });
                added += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::video::stats::encode_i420_preview_jpeg;

    #[test]
    fn window_filter_allows_rooftop_and_excludes_empty_overlay_and_tiny_windows() {
        assert!(!should_include_window_ex("", false, 1920, 1080, false));
        assert!(!should_include_window_ex("   ", false, 1920, 1080, false));
        assert!(!should_include_window_ex("Rooftop Overlay", false, 300, 120, false));
        assert!(should_include_window_ex("Rooftop", false, 1280, 800, false));
        assert!(should_include_window_ex("Rooftop - Brave", false, 1440, 900, false));
        assert!(!should_include_window_ex("World of Warcraft", true, 1920, 1080, false));
        assert!(should_include_window_ex("World of Warcraft", true, 1920, 1080, true));
        assert!(!should_include_window_ex("Dock", false, 80, 800, false));
        assert!(should_include_window_ex("World of Warcraft", false, 1920, 1080, false));
        assert!(should_include_window_ex("Console", false, 1400, 900, false));
        // Verify hover preview JPEG encoder produces valid SOI-prefixed thumbnail under 96 KB.
        let mut i420 = rgba_to_i420(&vec![128u8; 640 * 360 * 4], 640, 360);
        let jpeg = encode_i420_preview_jpeg(&mut i420).expect("jpeg preview");
        assert!(jpeg.len() > 100 && jpeg.len() <= 96 * 1024);
        assert_eq!(&jpeg[..2], &[0xFF, 0xD8]);
    }

    /// Dec. 2026: a player could not share Counter-Strike. In exclusive fullscreen it goes down as
    /// soon as Rooftop is clicked, and minimized windows were left out of the list.
    #[test]
    fn a_minimized_game_stays_in_the_list_and_other_minimized_windows_do_not() {
        let cs2 = r"C:\Steam\steamapps\common\Counter-Strike Global Offensive\game\bin\win64\cs2.exe";
        let kept = |title, app, exe, w, h, fills| keep_minimized_game(title, app, exe, w, h, fills);
        assert!(kept("Counter-Strike 2", "Counter-Strike 2", cs2, 1280, 960, false));
        assert!(kept("Some Game", "Some Game", r"D:\Some Game\game.exe", 1920, 1080, true), "fills its screen");
        assert!(!kept("Notes", "Notepad", r"C:\Windows\notepad.exe", 1280, 800, false));
        assert!(!kept("Rooftop - Brave", "Brave Browser", r"C:\Brave\brave.exe", 1920, 1080, true));
        assert!(!kept("Steam", "Steam Client WebHelper", r"C:\Steam\bin\steamwebhelper.exe", 1280, 800, false));
        assert!(!kept("", "Counter-Strike 2", cs2, 1280, 960, false), "no name to show");
        assert!(!kept("Crash window", "Counter-Strike 2", cs2, 100, 40, false), "too small to be the game");
    }

    /// Windows' own answers about a real window, up then down in the taskbar.
    #[cfg(target_os = "windows")]
    #[test]
    fn a_minimized_window_tells_the_size_it_comes_back_to() {
        use windows::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, SW_SHOWMINNOACTIVE, ShowWindow, WINDOW_EX_STYLE, WS_POPUP,
        };
        use windows::core::w;
        let hwnd = unsafe {
            CreateWindowExW(
                WINDOW_EX_STYLE::default(), w!("STATIC"), w!("Rooftop test"), WS_POPUP,
                0, 0, 1280, 960, None, None, None, None,
            )
        }
        .expect("a window");
        let id = hwnd.0 as usize as u32;
        assert!(!is_target_window_minimized(id));
        assert_eq!(minimized_window_size(id).map(|(w, h, _)| (w, h)), Some((1280, 960)));
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWMINNOACTIVE);
        }
        assert!(is_target_window_minimized(id));
        assert_eq!(minimized_window_size(id).map(|(w, h, _)| (w, h)), Some((1280, 960)));
        unsafe {
            let _ = DestroyWindow(hwnd);
        }
        assert!(!is_target_window_minimized(id), "a closed window is not a minimized one");
        assert!(!is_target_window_minimized(0));
    }

    #[test]
    fn scaled_pixel_height_handles_physical_and_hidpi_logical_monitors() {
        // Windows: xcap already reports physical dmPelsHeight; DPI scaling must not double-multiply.
        assert_eq!(scaled_pixel_height(1440, 1.25, false), 1440);
        assert_eq!(scaled_pixel_height(1080, 1.5, false), 1080);
        // macOS Retina & Linux HiDPI: logical height multiplies by scale_factor to recover physical pixels.
        assert_eq!(scaled_pixel_height(982, 2.0, true), 1964);
        assert_eq!(scaled_pixel_height(1080, 2.0, true), 2160);
        assert_eq!(scaled_pixel_height(1152, 1.25, true), 1440);
        // Guards against invalid/sub-1 scale factors.
        assert_eq!(scaled_pixel_height(1440, 0.0, true), 1440);
        assert_eq!(scaled_pixel_height(1440, f32::NAN, true), 1440);
        assert_eq!(scaled_pixel_height(1440, 0.75, true), 1440);
    }
}
