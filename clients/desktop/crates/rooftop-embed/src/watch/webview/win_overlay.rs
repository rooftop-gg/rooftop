//! The Windows window that carries the player: it follows the main window and sits above its picture.

use super::{CutoutRegion, WebViewCutout, compute_win32_overlay_rect};
use std::{
    cell::{Cell, RefCell},
    num::NonZeroIsize,
    path::PathBuf,
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM},
        Graphics::Gdi::{BLACK_BRUSH, ClientToScreen, GetStockObject, HBRUSH},
        UI::{
            HiDpi::GetDpiForWindow,
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                CS_HREDRAW, CS_VREDRAW, CreateWindowExW, DefWindowProcW, DestroyWindow, GW_OWNER,
                GWLP_HINSTANCE, GWLP_USERDATA, GetWindow, GetWindowLongPtrW, HCURSOR, HICON,
                IsChild, IsIconic, IsWindow, IsWindowVisible, MA_NOACTIVATEANDEAT, PostMessageW,
                RegisterClassExW, SW_HIDE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE, SWP_NOOWNERZORDER,
                SWP_NOZORDER, SetWindowLongPtrW, SetWindowPos, ShowWindow, WM_CLOSE,
                WM_DPICHANGED, WM_MOUSEACTIVATE, WM_MOVE, WM_MOVING, WM_NCDESTROY, WM_SHOWWINDOW,
                WM_SIZE, WM_WINDOWPOSCHANGED, WNDCLASSEXW, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
                WS_EX_TOOLWINDOW, WS_POPUP,
            },
        },
    },
    core::{PCWSTR, w},
};
use wry::WebViewExtWindows;

struct HostWndDismiss {
    dismiss_on_click: Arc<AtomicBool>,
    dismiss_req: Arc<AtomicBool>,
}

static NEXT_SUBCLASS_ID: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new((0x0400 + 0x201) as usize);

pub struct WinOverlayShared {
    pub host_hwnd_raw: isize,
    pub bounds: (f64, f64, f64, f64),
    pub visible: bool,
    pub owner_destroyed: bool,
    pub owner_was_hidden: bool,
    pub restore_show_after: Option<std::time::Instant>,
}

struct WinHostHandle(raw_window_handle::Win32WindowHandle);

impl raw_window_handle::HasWindowHandle for WinHostHandle {
    fn window_handle(
        &self,
    ) -> Result<raw_window_handle::WindowHandle<'_>, raw_window_handle::HandleError> {
        Ok(unsafe {
            raw_window_handle::WindowHandle::borrow_raw(raw_window_handle::RawWindowHandle::Win32(
                self.0,
            ))
        })
    }
}

fn watch_webview2_data_dir() -> PathBuf {
    let dir = dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("rooftop")
        .join("watch-webview2");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

pub fn extract_hwnd(raw: raw_window_handle::RawWindowHandle) -> Option<HWND> {
    match raw {
        raw_window_handle::RawWindowHandle::Win32(h) => {
            Some(HWND(h.hwnd.get() as *mut core::ffi::c_void))
        }
        _ => None,
    }
}

unsafe extern "system" fn host_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_NCDESTROY {
        let ptr = unsafe { SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0) } as *mut HostWndDismiss;
        if !ptr.is_null() {
            let _ = unsafe { Box::from_raw(ptr) };
        }
        return unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) };
    }
    if msg == WM_MOUSEACTIVATE {
        let ptr = unsafe { GetWindowLongPtrW(hwnd, GWLP_USERDATA) } as *const HostWndDismiss;
        if !ptr.is_null() {
            let state = unsafe { &*ptr };
            if state.dismiss_on_click.swap(false, Ordering::AcqRel) {
                state.dismiss_req.store(true, Ordering::SeqCst);
                return LRESULT(MA_NOACTIVATEANDEAT as isize);
            }
        }
    }
    if msg == WM_CLOSE {
        // Forward Alt+F4 cleanly to the owning Rooftop window instead of destroying only the video host.
        if let Ok(owner) = unsafe { GetWindow(hwnd, GW_OWNER) } {
            if !owner.is_invalid() {
                let _ = unsafe { PostMessageW(Some(owner), WM_CLOSE, WPARAM(0), LPARAM(0)) };
            }
        }
        return LRESULT(0);
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

fn sync_host_window(
    owner_hwnd: HWND,
    shared: &RefCell<WinOverlayShared>,
    force_hide: bool,
) {
    let owner_ok =
        unsafe { IsWindowVisible(owner_hwnd).as_bool() && !IsIconic(owner_hwnd).as_bool() };
    let now = std::time::Instant::now();
    // Snapshot state and release the RefCell borrow before invoking Win32/COM calls so any
    // re-entrant subclass message (e.g. WM_WINDOWPOSCHANGED) can never double-borrow.
    let (host_hwnd_raw, bounds, shown, owner_destroyed) = {
        let Ok(mut st_guard) = shared.try_borrow_mut() else {
            return;
        };
        let st = &mut *st_guard;
        let shown = super::compute_win_overlay_restore_shown(
            owner_ok,
            force_hide,
            st.visible,
            &mut st.owner_was_hidden,
            &mut st.restore_show_after,
            now,
        );
        (st.host_hwnd_raw, st.bounds, shown, st.owner_destroyed)
    };
    if host_hwnd_raw == 0 || owner_destroyed {
        return;
    }
    let host_hwnd = HWND(host_hwnd_raw as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(host_hwnd)).as_bool() {
            return;
        }
        if shown {
            let mut origin = POINT { x: 0, y: 0 };
            let _ = ClientToScreen(owner_hwnd, &mut origin);
            let dpi = GetDpiForWindow(owner_hwnd);
            let (sx, sy, pw, ph) = compute_win32_overlay_rect(bounds, dpi, origin.x, origin.y);
            let _ = SetWindowPos(
                host_hwnd,
                None,
                sx,
                sy,
                pw,
                ph,
                SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOOWNERZORDER,
            );
            if !IsWindowVisible(host_hwnd).as_bool() {
                let _ = ShowWindow(host_hwnd, SW_SHOWNOACTIVATE);
            }
        } else if IsWindowVisible(host_hwnd).as_bool() {
            let _ = ShowWindow(host_hwnd, SW_HIDE);
        }
    }
}

unsafe extern "system" fn owner_subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    uid: usize,
    ref_data: usize,
) -> LRESULT {
    if ref_data == 0 {
        return unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    }
    if msg == WM_NCDESTROY {
        let shared = unsafe { Rc::from_raw(ref_data as *const RefCell<WinOverlayShared>) };
        let host_hwnd_raw = {
            let mut st = shared.borrow_mut();
            st.owner_destroyed = true;
            st.visible = false;
            st.host_hwnd_raw
        };
        let _ = unsafe { RemoveWindowSubclass(hwnd, Some(owner_subclass_proc), uid) };
        if host_hwnd_raw != 0 {
            let host = HWND(host_hwnd_raw as *mut core::ffi::c_void);
            let _ = unsafe { ShowWindow(host, SW_HIDE) };
        }
        return unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    }
    let res = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
    match msg {
        WM_MOVE | WM_MOVING | WM_SIZE | WM_WINDOWPOSCHANGED | WM_DPICHANGED => {
            let shared = unsafe { &*(ref_data as *const RefCell<WinOverlayShared>) };
            sync_host_window(hwnd, shared, false);
        }
        WM_SHOWWINDOW => {
            let shared = unsafe { &*(ref_data as *const RefCell<WinOverlayShared>) };
            sync_host_window(hwnd, shared, wparam.0 == 0);
        }
        _ => {}
    }
    res
}

pub struct WinOverlayHost {
    webview: Option<wry::WebView>,
    _web_context: wry::WebContext,
    owner_hwnd: HWND,
    host_hwnd: HWND,
    subclass_id: usize,
    shared: Rc<RefCell<WinOverlayShared>>,
    cutout_region: RefCell<Option<CutoutRegion>>,
    cutout_failed_at: Cell<Option<std::time::Instant>>,
    dismiss_on_click: Arc<AtomicBool>,
}

impl WinOverlayHost {
    #[allow(clippy::too_many_arguments)]
    pub fn create(
        owner_hwnd: HWND,
        url: &str,
        html: Option<&str>,
        bounds: (f64, f64, f64, f64),
        media_error: std::sync::Arc<std::sync::atomic::AtomicBool>,
        fullscreen_req: std::sync::Arc<std::sync::atomic::AtomicBool>,
        page_words: super::PageWords,
        dismiss_req: std::sync::Arc<std::sync::atomic::AtomicBool>,
        initial_cutouts: &[WebViewCutout],
        initial_dismiss_on_click: bool,
    ) -> Result<Self, String> {
        let class_name = w!("RooftopWatchHost");
        let hinst_raw = unsafe { GetWindowLongPtrW(owner_hwnd, GWLP_HINSTANCE) };
        let hinstance = HINSTANCE(hinst_raw as *mut core::ffi::c_void);
        let bg = unsafe { HBRUSH(GetStockObject(BLACK_BRUSH).0) };
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(host_wnd_proc),
            hInstance: hinstance,
            hIcon: HICON::default(),
            hCursor: HCURSOR::default(),
            hbrBackground: bg,
            lpszMenuName: PCWSTR::null(),
            lpszClassName: class_name,
            hIconSm: HICON::default(),
            ..Default::default()
        };
        let _ = unsafe { RegisterClassExW(&wc) };

        let mut origin = POINT { x: 0, y: 0 };
        unsafe {
            let _ = ClientToScreen(owner_hwnd, &mut origin);
        }
        let dpi = unsafe { GetDpiForWindow(owner_hwnd) };
        let (sx, sy, pw, ph) = compute_win32_overlay_rect(bounds, dpi, origin.x, origin.y);

        // Owned borderless WS_POPUP with WS_EX_TOOLWINDOW:
        // - Always z-ordered strictly above `owner_hwnd` (even above GPUI DirectComposition topmost=true)
        // - Hidden from Windows Taskbar and Alt-Tab
        // - Never floats above other foreground apps (no WS_EX_TOPMOST)
        let host_hwnd = unsafe {
            CreateWindowExW(
                WS_EX_TOOLWINDOW,
                class_name,
                PCWSTR::null(),
                WS_POPUP | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                sx,
                sy,
                pw,
                ph,
                Some(owner_hwnd),
                None,
                Some(hinstance),
                None,
            )
        }
        .map_err(|e| format!("CreateWindowExW watch host failed: {e}"))?;

        let Some(nz_hwnd) = NonZeroIsize::new(host_hwnd.0 as isize) else {
            let _ = unsafe { DestroyWindow(host_hwnd) };
            return Err("null watch host HWND".to_string());
        };
        let dismiss_on_click = Arc::new(AtomicBool::new(initial_dismiss_on_click));
        let wnd_dismiss = Box::new(HostWndDismiss {
            dismiss_on_click: Arc::clone(&dismiss_on_click),
            dismiss_req: Arc::clone(&dismiss_req),
        });
        unsafe {
            SetWindowLongPtrW(
                host_hwnd,
                GWLP_USERDATA,
                Box::into_raw(wnd_dismiss) as isize,
            );
        }
        let mut win_handle = raw_window_handle::Win32WindowHandle::new(nz_hwnd);
        win_handle.hinstance = NonZeroIsize::new(hinst_raw);
        let host_handle = WinHostHandle(win_handle);

        let data_dir = watch_webview2_data_dir();
        let _ = std::fs::create_dir_all(&data_dir);
        let mut web_context = wry::WebContext::new(Some(data_dir));
        let builder = wry::WebViewBuilder::new_with_web_context(&mut web_context);
        let builder = if let Some(markup) = html {
            let err_flag = media_error;
            let fs_flag = fullscreen_req;
            builder.with_html(markup).with_ipc_handler(move |req| {
                match req.body().as_str() {
                    "video_error" => err_flag.store(true, std::sync::atomic::Ordering::SeqCst),
                    "video_fullscreen" => fs_flag.store(true, std::sync::atomic::Ordering::SeqCst),
                    other => super::hear_page(&page_words, other),
                }
            })
        } else {
            builder.with_url(url)
        };
        let webview = match builder
            .with_autoplay(true)
            .with_focused(false)
            .with_background_color((9, 9, 13, 255))
            .with_visible(true)
            .build(&host_handle)
        {
            Ok(wv) => wv,
            Err(e) => {
                let _ = unsafe { DestroyWindow(host_hwnd) };
                return Err(format!("wry WebView2 build failed: {e}"));
            }
        };

        {
            // Fallback for Chromium child windows that activate WebView2 directly without bubbling
            // WM_MOUSEACTIVATE to `host_hwnd`: taking WebView2 focus while a GPUI popover is open
            // dismisses that popover cleanly.
            let mut focus_tok = 0i64;
            let dismiss_flag = Arc::clone(&dismiss_on_click);
            let dismiss_tx = Arc::clone(&dismiss_req);
            let _ = unsafe {
                webview.controller().add_GotFocus(
                    &webview2_com::FocusChangedEventHandler::create(Box::new(move |_, _| {
                        if dismiss_flag.swap(false, Ordering::AcqRel) {
                            dismiss_tx.store(true, Ordering::SeqCst);
                        }
                        Ok(())
                    })),
                    &mut focus_tok,
                )
            };
        }
        let owner_initially_hidden =
            unsafe { !IsWindowVisible(owner_hwnd).as_bool() || IsIconic(owner_hwnd).as_bool() };
        let shared = Rc::new(RefCell::new(WinOverlayShared {
            host_hwnd_raw: host_hwnd.0 as isize,
            bounds,
            visible: true,
            owner_destroyed: false,
            owner_was_hidden: owner_initially_hidden,
            restore_show_after: None,
        }));
        let raw_ptr = Rc::into_raw(shared.clone());
        let subclass_id = NEXT_SUBCLASS_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let installed = unsafe {
            SetWindowSubclass(
                owner_hwnd,
                Some(owner_subclass_proc),
                subclass_id,
                raw_ptr as usize,
            )
        }
        .as_bool();
        if !installed {
            let _ = unsafe { Rc::from_raw(raw_ptr) };
            {
                let mut st = shared.borrow_mut();
                st.owner_destroyed = true;
            }
            drop(webview);
            let _ = unsafe { DestroyWindow(host_hwnd) };
            return Err("SetWindowSubclass for WebView2 overlay failed".to_string());
        }

        let host = Self {
            webview: Some(webview),
            _web_context: web_context,
            owner_hwnd,
            host_hwnd,
            subclass_id,
            shared,
            cutout_region: RefCell::new(None),
            cutout_failed_at: Cell::new(None),
            dismiss_on_click,
        };
        // Apply any active GPUI floating-overlay cutouts BEFORE showing `host_hwnd` so popovers
        // never flash clipped underneath WebView2 on the initial reveal.
        host.set_cutouts(bounds, initial_cutouts, initial_dismiss_on_click);
        if !host.is_cutout_failed() {
            sync_host_window(owner_hwnd, &host.shared, false);
        }

        Ok(host)
    }

    pub fn is_cutout_failed(&self) -> bool {
        self.cutout_failed_at.get().is_some()
    }

    pub fn load_content(&self, url: &str, html: Option<&str>) {
        if let Some(wv) = self.webview.as_ref() {
            if let Some(markup) = html {
                let _ = wv.load_html(markup);
            } else {
                let _ = wv.load_url(url);
            }
        }
    }

    pub fn sync_owner_visibility(&self, desired_visible: bool) {
        // If the window recently restored from minimized/hidden, keep driving `sync_host_window`
        // on the GPUI render pump so the WebView2 popup appears strictly AFTER the restored UI.
        let needs_restore_sync = self
            .shared
            .try_borrow()
            .map(|st| !st.owner_destroyed && (st.owner_was_hidden || st.restore_show_after.is_some()))
            .unwrap_or(false);
        if needs_restore_sync {
            sync_host_window(self.owner_hwnd, &self.shared, !desired_visible);
        }
    }

    pub fn update(&self, bounds: (f64, f64, f64, f64), visible: bool) {
        {
            let mut st = self.shared.borrow_mut();
            st.bounds = bounds;
            st.visible = visible;
        }
        sync_host_window(self.owner_hwnd, &self.shared, false);
        if let Some(wv) = self.webview.as_ref() {
            let _ = wv.set_visible(visible);
        }
    }

    pub fn set_cutouts(
        &self,
        stage_bounds: (f64, f64, f64, f64),
        cutouts: &[WebViewCutout],
        dismiss_on_click: bool,
    ) {
        use windows::Win32::Graphics::Gdi::{
            CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, HGDIOBJ, RGN_DIFF,
            SetWindowRgn,
        };
        let prev_dismiss = self.dismiss_on_click.swap(dismiss_on_click, Ordering::SeqCst);
        if dismiss_on_click && !prev_dismiss {
            // Return Win32 keyboard focus to GPUI so Escape closes the open popover and any
            // subsequent click on WebView2 triggers WM_MOUSEACTIVATE / GotFocus cleanly.
            unsafe {
                let focused = HWND(
                    windows_sys::Win32::UI::Input::KeyboardAndMouse::GetFocus() as *mut _,
                );
                if focused == self.host_hwnd || IsChild(self.host_hwnd, focused).as_bool() {
                    let _ = windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus(
                        self.owner_hwnd.0,
                    );
                }
            }
        }

        let region = super::compute_cutout_region(
            stage_bounds,
            cutouts,
            unsafe { GetDpiForWindow(self.owner_hwnd) },
        );
        let region_changed = *self.cutout_region.borrow() != region;
        let failed_elapsed_ms = self
            .cutout_failed_at
            .get()
            .map(|at| at.elapsed().as_millis() as u64);
        if super::should_reapply_cutout_region(region_changed, failed_elapsed_ms) {
            // SetWindowRgn takes ownership of `outer` only on success. Never leak temporary masks.
            unsafe {
                if let Some(ref reg) = region {
                    let outer = CreateRectRgn(0, 0, reg.stage_w, reg.stage_h);
                    let mut ok = !outer.0.is_null();
                    if ok {
                        for &[l, t, r, b, diam] in &reg.holes {
                            let mask = if diam > 0 {
                                CreateRoundRectRgn(l, t, r, b, diam, diam)
                            } else {
                                CreateRectRgn(l, t, r, b)
                            };
                            if mask.0.is_null() {
                                ok = false;
                                break;
                            }
                            let combined =
                                CombineRgn(Some(outer), Some(outer), Some(mask), RGN_DIFF).0 != 0;
                            let _ = DeleteObject(HGDIOBJ(mask.0));
                            if !combined {
                                ok = false;
                                break;
                            }
                        }
                    }
                    let applied = ok && SetWindowRgn(self.host_hwnd, Some(outer), true) != 0;
                    if !applied {
                        if !outer.0.is_null() {
                            let _ = DeleteObject(HGDIOBJ(outer.0));
                        }
                        self.cutout_region.replace(region);
                        self.cutout_failed_at.set(Some(std::time::Instant::now()));
                        self.hide();
                        return;
                    }
                } else if SetWindowRgn(self.host_hwnd, None, true) == 0 {
                    self.cutout_failed_at.set(Some(std::time::Instant::now()));
                    return;
                }
            }
            self.cutout_region.replace(region);
            self.cutout_failed_at.set(None);
        }
    }

    pub fn eval_script(&self, js: &str) {
        if let Some(wv) = self.webview.as_ref() {
            let _ = wv.evaluate_script(js);
        }
    }

    pub fn hide(&self) {
        self.shared.borrow_mut().visible = false;
        // Hide the host HWND via SW_HIDE without calling `wv.set_visible(false)` so WebView2 does
        // not suspend background Watch Together video playback while obscured.
        sync_host_window(self.owner_hwnd, &self.shared, false);
    }
}

impl Drop for WinOverlayHost {
    fn drop(&mut self) {
        let owner_destroyed = {
            let mut st = self.shared.borrow_mut();
            st.visible = false;
            st.owner_destroyed
        };
        // 1. Drop wry::WebView FIRST so `ICoreWebView2Controller::Close` and wry's subclass
        //    detachment run while `host_hwnd` is still alive.
        let _ = self.webview.take();
        // 2. Remove our owner subclass if the owner HWND has not already been destroyed.
        if !owner_destroyed && unsafe { IsWindow(Some(self.owner_hwnd)).as_bool() } {
            let removed = unsafe {
                RemoveWindowSubclass(self.owner_hwnd, Some(owner_subclass_proc), self.subclass_id)
            }
            .as_bool();
            if removed {
                let _ = unsafe { Rc::from_raw(Rc::as_ptr(&self.shared)) };
            }
        }
        // 3. Hide and destroy the owned host popup HWND last.
        if unsafe { IsWindow(Some(self.host_hwnd)).as_bool() } {
            let _ = unsafe { ShowWindow(self.host_hwnd, SW_HIDE) };
            let _ = unsafe { DestroyWindow(self.host_hwnd) };
        }
    }
}
