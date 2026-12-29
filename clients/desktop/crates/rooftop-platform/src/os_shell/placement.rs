//! The main window's frame on Windows, in real pixels: read, put back, and shown again as it was.
//! Rectangles are left, top, right, bottom, in the coordinates of `SetWindowPlacement` (the taskbar's side is 0).
use gpui::{App, Window};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, HMONITOR, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MonitorFromPoint,
    MonitorFromWindow,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, GetSystemMetricsForDpi, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, GetWindowRect, IsIconic, IsWindow, IsWindowVisible, IsZoomed, SM_CXPADDEDBORDER,
    SM_CXSIZEFRAME, SW_MAXIMIZE, SW_SHOWNA, SW_SHOWNOACTIVATE, SetWindowPlacement, ShowWindow, ShowWindowAsync,
    WINDOWPLACEMENT,
};

/// A monitor's scale, and the thickness of a window's invisible frame there.
#[derive(Debug, Clone, Copy)]
pub struct MonitorFrame {
    pub scale: f32,
    pub thickness: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowRects {
    /// The `HMONITOR` the window is on, asked now: GPUI's own answer may lag after a change of scale.
    pub monitor: u64,
    pub frame: MonitorFrame,
    pub shown: [i32; 4],
    pub normal: [i32; 4],
    pub maximized: bool,
}

fn hwnd_of(window: &Window) -> Option<HWND> {
    match HasWindowHandle::window_handle(window).ok()?.as_raw() {
        RawWindowHandle::Win32(raw) => Some(HWND(raw.hwnd.get() as *mut core::ffi::c_void)),
        _ => None,
    }
}

fn frame_of(monitor: HMONITOR) -> Option<MonitorFrame> {
    let (mut dpi, mut dpi_y) = (0, 0);
    unsafe { GetDpiForMonitor(monitor, MDT_EFFECTIVE_DPI, &mut dpi, &mut dpi_y) }.ok()?;
    let thickness = unsafe { GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi) + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi) };
    Some(MonitorFrame { scale: dpi as f32 / 96.0, thickness })
}

/// The frame on a monitor (its `HMONITOR`), or on the main one; none once it is unplugged.
pub fn monitor_frame(monitor: Option<u64>) -> Option<MonitorFrame> {
    let monitor = match monitor {
        Some(id) => HMONITOR(id as usize as *mut core::ffi::c_void),
        None => unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) },
    };
    frame_of(monitor)
}

fn placement_of(hwnd: HWND) -> Option<WINDOWPLACEMENT> {
    let mut placement = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
    unsafe { GetWindowPlacement(hwnd, &mut placement) }.ok()?;
    Some(placement)
}

/// Where the window is; none while it is hidden or minimized.
pub fn window_rects(window: &Window) -> Option<WindowRects> {
    let hwnd = hwnd_of(window)?;
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
            return None;
        }
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if !GetMonitorInfoW(monitor, &mut info).as_bool() {
            return None;
        }
        let (dx, dy) = (info.rcWork.left - info.rcMonitor.left, info.rcWork.top - info.rcMonitor.top);
        let mut shown = RECT::default();
        GetWindowRect(hwnd, &mut shown).ok()?;
        let normal = placement_of(hwnd)?.rcNormalPosition;
        Some(WindowRects {
            monitor: monitor.0 as usize as u64,
            frame: frame_of(monitor)?,
            shown: [shown.left - dx, shown.top - dy, shown.right - dx, shown.bottom - dy],
            normal: [normal.left, normal.top, normal.right, normal.bottom],
            maximized: IsZoomed(hwnd).as_bool(),
        })
    }
}

/// Puts the window's normal frame at `rect`, then maximizes it if asked. Out of the current update: Windows
/// answers with moves and resizes at once.
pub fn place_window(window: &Window, rect: Option<[i32; 4]>, maximize: bool, cx: &App) {
    let Some(raw) = hwnd_of(window).map(|h| h.0 as usize) else { return };
    cx.foreground_executor()
        .spawn(async move {
            let hwnd = HWND(raw as *mut core::ffi::c_void);
            if !unsafe { IsWindow(Some(hwnd)) }.as_bool() {
                return;
            }
            if let Some([left, top, right, bottom]) = rect {
                let wanted = RECT { left, top, right, bottom };
                // Arriving on a monitor of another scale, the window is resized by the ratio of the two: once
                // there, the second time gives it its exact size.
                for _ in 0..2 {
                    let Some(mut placement) = placement_of(hwnd).filter(|p| p.rcNormalPosition != wanted) else { break };
                    placement.rcNormalPosition = wanted;
                    placement.showCmd = SW_SHOWNOACTIVATE.0 as u32;
                    if unsafe { SetWindowPlacement(hwnd, &placement) }.is_err() {
                        break;
                    }
                }
            }
            if maximize {
                let _ = unsafe { ShowWindow(hwnd, SW_MAXIMIZE) };
            }
        })
        .detach();
}

/// Shows the window as it was, maximized included, without giving it the focus.
/// GPUI's `set_visible(true)` uses `SW_SHOWNOACTIVATE`, which restores a maximized window.
pub fn show_window_as_it_was(window: &Window, cx: &App) {
    let Some(raw) = hwnd_of(window).map(|h| h.0 as usize) else { return };
    cx.foreground_executor()
        .spawn(async move {
            let _ = unsafe { ShowWindowAsync(HWND(raw as *mut core::ffi::c_void), SW_SHOWNA) };
        })
        .detach();
}
