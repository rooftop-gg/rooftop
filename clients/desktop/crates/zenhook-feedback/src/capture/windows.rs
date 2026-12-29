//! Windows: the window draws itself into our bitmap. The screen is never read.

use super::{Frame, NotPossible};
use std::ptr::null_mut;
use windows_sys::Win32::Foundation::{HWND, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, CreateDIBSection, DIB_RGB_COLORS,
    DeleteDC, DeleteObject, GdiFlush, SelectObject,
};
use windows_sys::Win32::Storage::Xps::{PW_CLIENTONLY, PrintWindow};
use windows_sys::Win32::System::Threading::GetCurrentProcessId;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
};

/// Also what the graphics card composes, which is all a modern app draws.
const PW_RENDERFULLCONTENT: u32 = 2;

pub(super) fn capture(window: isize) -> Result<Frame, NotPossible> {
    let window = window as HWND;
    let failed = |what: &str| NotPossible::Failed(what.to_owned());
    // SAFETY: a window handle may be stale, and each call then says so. Pointers are to live
    // locals. `bits` is read before its bitmap is deleted, for the size it was made with.
    unsafe {
        let mut process = 0;
        GetWindowThreadProcessId(window, &mut process);
        if process != GetCurrentProcessId() {
            return Err(NotPossible::NotOurs);
        }
        let mut area = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if IsWindowVisible(window) == 0
            || IsIconic(window) != 0
            || GetClientRect(window, &mut area) == 0
            || area.right <= 0
            || area.bottom <= 0
        {
            return Err(NotPossible::Hidden);
        }
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: area.right,
            biHeight: -area.bottom, // rows from the top
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..std::mem::zeroed()
        };
        let context = CreateCompatibleDC(null_mut());
        if context.is_null() {
            return Err(failed("no drawing context"));
        }
        let mut bits = null_mut();
        let bitmap = CreateDIBSection(context, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if bitmap.is_null() || bits.is_null() {
            DeleteDC(context);
            return Err(failed("no bitmap"));
        }
        let before = SelectObject(context, bitmap);
        let drawn = PrintWindow(window, context, PW_CLIENTONLY | PW_RENDERFULLCONTENT);
        GdiFlush();
        let size = area.right as usize * area.bottom as usize * 4;
        let mut rgba = std::slice::from_raw_parts(bits.cast::<u8>(), size).to_vec();
        SelectObject(context, before);
        DeleteObject(bitmap);
        DeleteDC(context);
        if drawn == 0 {
            return Err(failed("the window did not draw itself"));
        }
        rgba.as_chunks_mut::<4>()
            .0
            .iter_mut()
            .for_each(|p| p.swap(0, 2));
        Ok(Frame {
            width: area.right as u32,
            height: area.bottom as u32,
            rgba,
        })
    }
}
