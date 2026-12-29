//! The player drawn inside the window by the system itself (Mac and Windows).

#[cfg(target_os = "windows")]
mod win_overlay;

/// Maps GPUI logical client-area bounds `(x, y, w, h)` with a Win32 window DPI (`96` = 100%)
/// and the client-origin screen offset `(origin_sx, origin_sy)` into physical screen pixels.
pub fn compute_win32_overlay_rect(
    bounds: (f64, f64, f64, f64),
    dpi: u32,
    origin_sx: i32,
    origin_sy: i32,
) -> (i32, i32, i32, i32) {
    let scale = if dpi >= 48 { dpi as f64 / 96.0 } else { 1.0 };
    let (x, y, w, h) = bounds;
    let sx = origin_sx + (x * scale).round() as i32;
    let sy = origin_sy + (y * scale).round() as i32;
    let pw = (w * scale).round().max(200.0) as i32;
    let ph = (h * scale).round().max(120.0) as i32;
    (sx, sy, pw, ph)
}

/// A GPUI floating surface (popover, menu, toast, DM dock window/bubble, incoming call card,
/// in-app PiP, or invite picker) that sits above the Windows WebView2 overlay in logical
/// coordinates relative to the WebView stage's top-left corner, with its corner radius in logical px.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WebViewCutout {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub radius: f64,
}

/// Physical-pixel cutout geometry applied to the Windows WebView2 host via `SetWindowRgn`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CutoutRegion {
    pub stage_w: i32,
    pub stage_h: i32,
    /// Each hole is `[left, top, right, bottom, corner_diameter]` in stage-local physical pixels.
    pub holes: Vec<[i32; 5]>,
}

/// Delay (ms) after restoring a minimized/hidden Windows owner window before re-showing the
/// owned WebView2 popup HWND, ensuring GPUI renders and presents the restored UI first instead
/// of flashing the video overlay in mid-air before the app window appears.
pub const WIN_OVERLAY_RESTORE_DEFER_MS: u64 = 180;

/// Compute whether the owned Windows WebView2 popup HWND should be visible now, updating
/// restore-deferral state so minimize hides immediately and restore waits `WIN_OVERLAY_RESTORE_DEFER_MS`
/// for the GPUI window frame to paint before showing the video overlay.
pub fn compute_win_overlay_restore_shown(
    owner_ok: bool,
    force_hide: bool,
    desired_visible: bool,
    owner_was_hidden: &mut bool,
    restore_show_after: &mut Option<std::time::Instant>,
    now: std::time::Instant,
) -> bool {
    if !owner_ok || force_hide {
        *owner_was_hidden = true;
        *restore_show_after = None;
        return false;
    }
    if *owner_was_hidden {
        *owner_was_hidden = false;
        *restore_show_after = Some(now + std::time::Duration::from_millis(WIN_OVERLAY_RESTORE_DEFER_MS));
        return false;
    }
    if let Some(until) = *restore_show_after {
        if now < until {
            return false;
        }
        *restore_show_after = None;
    }
    desired_visible
}

/// Retry interval (ms) after a transient Windows `SetWindowRgn`/`CombineRgn` failure so a
/// long-lived floating overlay (DM dock bubble, toast, PiP) never leaves a WebView hidden forever.
pub const CUTOUT_RETRY_INTERVAL_MS: u64 = 500;

/// Pauses the chat video while it is hidden, and remembers whether it was playing or about to: paused before its
/// first picture, a page never starts it by itself again.
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
const HOLD_VIDEO_JS: &str = "(function(){var v=document.querySelector('video');if(!v)return;v.__held=!v.ended&&(!v.paused||!v.played.length);v.pause();})();";

/// Plays again a video paused by `HOLD_VIDEO_JS`, never one the person paused.
#[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
const RESUME_VIDEO_JS: &str = "(function(){var v=document.querySelector('video');if(!v||!v.__held)return;v.__held=false;var p=v.play();if(p)p.catch(function(){});})();";

/// Returns true when `WinOverlayHost::set_cutouts` should reapply `SetWindowRgn`: either the
/// physical cutout geometry changed, or a prior GDI failure has waited `CUTOUT_RETRY_INTERVAL_MS`.
pub fn should_reapply_cutout_region(region_changed: bool, failed_elapsed_ms: Option<u64>) -> bool {
    region_changed || failed_elapsed_ms.is_some_and(|ms| ms >= CUTOUT_RETRY_INTERVAL_MS)
}

/// WebView2 owns a popup above the GPUI window. Exclude every intersecting GPUI floating surface
/// (including its hit area) using stage-local physical coordinates rounded outward at fractional DPI.
/// Unclamped negative edges are kept (within safe GDI bounds) so popovers straddling a stage border
/// keep straight edges at the border and crisp rounded corners inside the stage.
pub fn compute_cutout_region(
    stage: (f64, f64, f64, f64),
    cutouts: &[WebViewCutout],
    dpi: u32,
) -> Option<CutoutRegion> {
    if cutouts.is_empty() {
        return None;
    }
    let (_, _, stage_w, stage_h) = compute_win32_overlay_rect(stage, dpi, 0, 0);
    let scale = if dpi >= 48 { dpi as f64 / 96.0 } else { 1.0 };
    let mut holes = Vec::with_capacity(cutouts.len());
    for c in cutouts {
        if !c.x.is_finite() || !c.y.is_finite() || !c.w.is_finite() || !c.h.is_finite() {
            continue;
        }
        if c.w <= 0.0 || c.h <= 0.0 {
            continue;
        }
        let left = (c.x * scale).floor();
        let top = (c.y * scale).floor();
        let right = ((c.x + c.w) * scale).ceil();
        let bottom = ((c.y + c.h) * scale).ceil();
        if right <= 0.0 || bottom <= 0.0 || left >= stage_w as f64 || top >= stage_h as f64 {
            continue;
        }
        let l = left.clamp(-16_384.0, 16_384.0) as i32;
        let t = top.clamp(-16_384.0, 16_384.0) as i32;
        let r = right.clamp(-16_384.0, 16_384.0) as i32;
        let b = bottom.clamp(-16_384.0, 16_384.0) as i32;
        if r <= l || b <= t {
            continue;
        }
        let radius = if c.radius.is_finite() { c.radius.max(0.0) } else { 0.0 };
        let max_diam = (r - l).min(b - t);
        let diam = ((radius * 2.0 * scale).round() as i32).clamp(0, max_diam);
        holes.push([l, t, r, b, diam]);
    }
    if holes.is_empty() {
        None
    } else {
        Some(CutoutRegion {
            stage_w,
            stage_h,
            holes,
        })
    }
}

/// Desired embedded WebView state computed inside `RooftopApp::render()` and applied by
/// `WatchWebViewController` on the main UI thread AFTER GPUI's `AppCell` borrow is released
/// (macOS `WKWebView` and Windows owned-popup `WebView2`).
#[derive(Clone, Debug, PartialEq)]
pub struct WatchWebViewDesired {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub url: String,
    /// Optional locked-down inline HTML document (used for inline chat video playback).
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub html: Option<String>,
    /// When true, destroy the WebView as soon as it is no longer the active URL (stops audio immediately).
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub ephemeral: bool,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub bounds: (f64, f64, f64, f64),
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    pub visible: bool,
    /// Floating GPUI surfaces (popovers, menus, toasts, DM dock, incoming call, PiP)
    /// punched out of the WebView2 HWND via `SetWindowRgn` so they draw and receive clicks above it.
    #[cfg(target_os = "windows")]
    pub cutouts: Vec<WebViewCutout>,
    /// When true, clicking the WebView2 area outside cutouts dismisses open GPUI popovers/menus.
    #[cfg(target_os = "windows")]
    pub dismiss_on_click: bool,
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
#[derive(Clone, Copy)]
pub struct WatchParentHandle(raw_window_handle::RawWindowHandle);

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[derive(Clone, Copy)]
pub struct WatchParentHandle;

impl WatchParentHandle {
    pub fn from_window(window: &gpui::Window) -> Option<Self> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            raw_window_handle::HasWindowHandle::window_handle(window)
                .ok()
                .map(|h| Self(h.as_raw()))
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = window;
            None
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
impl raw_window_handle::HasWindowHandle for WatchParentHandle {
    fn window_handle(
        &self,
    ) -> Result<raw_window_handle::WindowHandle<'_>, raw_window_handle::HandleError> {
        // SAFETY: Extracted from the live main GPUI Window on this main UI thread right before
        // `cx.update` returned, and consumed immediately on the same main UI thread.
        Ok(unsafe { raw_window_handle::WindowHandle::borrow_raw(self.0) })
    }
}

/// Owns the native embedded WebView outside GPUI's `AppCell` (held by the main-thread pump task
/// on macOS and Windows).
#[derive(Default)]
pub struct WatchWebViewController {
    #[cfg(target_os = "macos")]
    webview: Option<wry::WebView>,
    #[cfg(target_os = "windows")]
    win_host: Option<win_overlay::WinOverlayHost>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    last_url: Option<String>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    last_ephemeral: bool,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    last_bounds: Option<(f64, f64, f64, f64)>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    last_visible: bool,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    embed_failed: bool,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    media_error: std::sync::Arc<std::sync::atomic::AtomicBool>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    fullscreen_req: std::sync::Arc<std::sync::atomic::AtomicBool>,
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    page_words: PageWords,
    #[cfg(target_os = "windows")]
    dismiss_req: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

/// What an embedded video page said since it was last read (`inline_video::page_says`).
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) type PageWords = std::sync::Arc<std::sync::Mutex<Vec<String>>>;

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(super) fn hear_page(words: &PageWords, message: &str) {
    if message.starts_with("video_") && message.len() < 200 && let Ok(mut said) = words.lock() && said.len() < 256 {
        said.push(message.to_string());
    }
}

impl WatchWebViewController {
    /// What the embedded video page said since the last call.
    pub fn take_page_words(&self) -> Vec<String> {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.page_words.lock().map(|mut said| std::mem::take(&mut *said)).unwrap_or_default()
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            Vec::new()
        }
    }

    /// Asks something of the embedded video page.
    pub fn run_in_page(&self, js: &str) {
        #[cfg(target_os = "macos")]
        if let Some(wv) = self.webview.as_ref() {
            let _ = wv.evaluate_script(js);
        }
        #[cfg(target_os = "windows")]
        if let Some(host) = self.win_host.as_ref() {
            host.eval_script(js);
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let _ = js;
    }

    /// Returns true once if an embedded HTML5 `<video>` reported a decode/network error via IPC.
    pub fn take_media_error(&self) -> bool {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.media_error
                .swap(false, std::sync::atomic::Ordering::SeqCst)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            false
        }
    }

    /// Returns true once if an embedded HTML5 `<video>` requested a fullscreen toggle via IPC.
    pub fn take_fullscreen_request(&self) -> bool {
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        {
            self.fullscreen_req
                .swap(false, std::sync::atomic::Ordering::SeqCst)
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            false
        }
    }

    /// Returns true once if clicking the Windows WebView2 surface outside an active GPUI popover
    /// cutout requested closing dismissible popovers (Inbox, Ambiances, floating menus).
    pub fn take_dismiss_request(&self) -> bool {
        #[cfg(target_os = "windows")]
        {
            self.dismiss_req
                .swap(false, std::sync::atomic::Ordering::SeqCst)
        }
        #[cfg(not(target_os = "windows"))]
        {
            false
        }
    }
    /// Applies desired WebView state on the main UI thread with ZERO `AppCell` borrow held.
    /// Returns `true` if creating the embedded WebView just failed so `WatchHost` can expose
    /// the external-window fallback button.
    pub fn apply(
        &mut self,
        parent: Option<WatchParentHandle>,
        desired: Option<&WatchWebViewDesired>,
    ) -> bool {
        #[cfg(target_os = "macos")]
        {
            if let Some(d) = desired.filter(|d| d.visible) {
                if self.embed_failed {
                    return true;
                }
                {
                    let (x, y, w, h) = d.bounds;
                    let rect = wry::Rect {
                        position: wry::dpi::LogicalPosition::new(x, y).into(),
                        size: wry::dpi::LogicalSize::new(w, h).into(),
                    };
                    if self.webview.is_none() {
                        let Some(parent) = parent else {
                            return false;
                        };
                        let builder = wry::WebViewBuilder::new();
                        let builder = if let Some(markup) = d.html.as_deref() {
                            let err_flag = std::sync::Arc::clone(&self.media_error);
                            let fs_flag = std::sync::Arc::clone(&self.fullscreen_req);
                            let words = std::sync::Arc::clone(&self.page_words);
                            builder.with_html(markup).with_ipc_handler(move |req| {
                                match req.body().as_str() {
                                    "video_error" => {
                                        err_flag.store(true, std::sync::atomic::Ordering::SeqCst);
                                    }
                                    "video_fullscreen" => {
                                        fs_flag.store(true, std::sync::atomic::Ordering::SeqCst);
                                    }
                                    other => hear_page(&words, other),
                                }
                            })
                        } else {
                            builder.with_url(&d.url)
                        };
                        match builder
                            .with_bounds(rect)
                            .with_visible(true)
                            .with_focused(false)
                            .with_autoplay(true)
                            .build_as_child(&parent)
                        {
                            Ok(wv) => {
                                self.webview = Some(wv);
                                self.last_url = Some(d.url.clone());
                                self.last_ephemeral = d.ephemeral;
                                self.last_bounds = Some(d.bounds);
                                self.last_visible = true;
                                return false;
                            }
                            Err(e) => {
                                rooftop_core::diag::log(format!("wry child webview failed: {e}"));
                                self.embed_failed = true;
                                return true;
                            }
                        }
                    } else if let Some(wv) = self.webview.as_ref() {
                        if self.last_url.as_deref() != Some(d.url.as_str()) {
                            self.media_error
                                .store(false, std::sync::atomic::Ordering::SeqCst);
                            self.fullscreen_req
                                .store(false, std::sync::atomic::Ordering::SeqCst);
                            if let Some(markup) = d.html.as_deref() {
                                let _ = wv.load_html(markup);
                            } else {
                                let _ = wv.load_url(&d.url);
                            }
                            self.last_url = Some(d.url.clone());
                        }
                        self.last_ephemeral = d.ephemeral;
                        if self.last_bounds != Some(d.bounds) {
                            let _ = wv.set_bounds(rect);
                            self.last_bounds = Some(d.bounds);
                        }
                        if !self.last_visible {
                            let _ = wv.set_visible(true);
                            self.last_visible = true;
                            if self.last_ephemeral {
                                let _ = wv.evaluate_script(RESUME_VIDEO_JS);
                            }
                        }
                    }
                    return false;
                }
            }
            let same_url = desired.map(|d| d.url.as_str()) == self.last_url.as_deref();
            if self.last_ephemeral && !same_url {
                self.webview = None;
                self.last_url = None;
                self.last_ephemeral = false;
                self.last_bounds = None;
                self.last_visible = false;
                self.media_error
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                self.fullscreen_req
                    .store(false, std::sync::atomic::Ordering::SeqCst);
            } else if let Some(wv) = self.webview.as_ref() {
                if self.last_visible {
                    if self.last_ephemeral {
                        let _ = wv.evaluate_script(HOLD_VIDEO_JS);
                    }
                    let _ = wv.set_visible(false);
                    self.last_visible = false;
                }
            }
            false
        }
        #[cfg(target_os = "windows")]
        {
            if let Some(d) = desired.filter(|d| d.visible) {
                if self.embed_failed {
                    return true;
                }
                {
                    if self.win_host.is_none() {
                        let Some(owner_hwnd) = parent.and_then(|p| win_overlay::extract_hwnd(p.0))
                        else {
                            return false;
                        };
                        match win_overlay::WinOverlayHost::create(
                            owner_hwnd,
                            &d.url,
                            d.html.as_deref(),
                            d.bounds,
                            std::sync::Arc::clone(&self.media_error),
                            std::sync::Arc::clone(&self.fullscreen_req),
                            std::sync::Arc::clone(&self.page_words),
                            std::sync::Arc::clone(&self.dismiss_req),
                            &d.cutouts,
                            d.dismiss_on_click,
                        ) {
                            Ok(host) => {
                                let visible = !host.is_cutout_failed();
                                self.win_host = Some(host);
                                self.last_url = Some(d.url.clone());
                                self.last_ephemeral = d.ephemeral;
                                self.last_bounds = Some(d.bounds);
                                self.last_visible = visible;
                                return false;
                            }
                            Err(e) => {
                                rooftop_core::diag::log(format!(
                                    "windows watch webview2 failed: {e}"
                                ));
                                self.embed_failed = true;
                                return true;
                            }
                        }
                    } else if let Some(host) = self.win_host.as_ref() {
                        if self.last_url.as_deref() != Some(d.url.as_str()) {
                            self.media_error
                                .store(false, std::sync::atomic::Ordering::SeqCst);
                            self.fullscreen_req
                                .store(false, std::sync::atomic::Ordering::SeqCst);
                            host.load_content(&d.url, d.html.as_deref());
                            self.last_url = Some(d.url.clone());
                        }
                        self.last_ephemeral = d.ephemeral;
                        host.set_cutouts(
                            d.bounds,
                            &d.cutouts,
                            d.dismiss_on_click,
                        );
                        if host.is_cutout_failed() {
                            self.last_bounds = Some(d.bounds);
                            self.last_visible = false;
                        } else {
                            host.sync_owner_visibility(true);
                            if self.last_bounds != Some(d.bounds) || !self.last_visible {
                                host.update(d.bounds, true);
                                if self.last_ephemeral && !self.last_visible {
                                    host.eval_script(RESUME_VIDEO_JS);
                                }
                                self.last_bounds = Some(d.bounds);
                                self.last_visible = true;
                            }
                        }
                    }
                    return false;
                }
            }
            let same_url = desired.map(|d| d.url.as_str()) == self.last_url.as_deref();
            if self.last_ephemeral && !same_url {
                self.win_host = None;
                self.last_url = None;
                self.last_ephemeral = false;
                self.last_bounds = None;
                self.last_visible = false;
                self.media_error
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                self.fullscreen_req
                    .store(false, std::sync::atomic::Ordering::SeqCst);
                self.dismiss_req
                    .store(false, std::sync::atomic::Ordering::SeqCst);
            } else if let Some(host) = self.win_host.as_ref() {
                if self.last_visible || host.is_cutout_failed() {
                    if self.last_visible && self.last_ephemeral {
                        host.eval_script(HOLD_VIDEO_JS);
                    }
                    if let Some(bounds) = self.last_bounds {
                        host.set_cutouts(bounds, &[], false);
                    }
                    host.hide();
                    self.last_visible = false;
                }
                self.dismiss_req
                    .store(false, std::sync::atomic::Ordering::SeqCst);
            }
            false
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = (parent, desired);
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_picker_hole_uses_stage_coordinates_and_fractional_dpi() {
        let stage = (130., 92., 800., 500.);
        let card = [WebViewCutout {
            x: 214.,
            y: 148.,
            w: 372.,
            h: 204.,
            radius: 14.,
        }];
        assert_eq!(
            compute_cutout_region(stage, &card, 96),
            Some(CutoutRegion {
                stage_w: 800,
                stage_h: 500,
                holes: vec![[214, 148, 586, 352, 28]],
            })
        );
        assert_eq!(
            compute_cutout_region(stage, &card, 120),
            Some(CutoutRegion {
                stage_w: 1000,
                stage_h: 625,
                holes: vec![[267, 185, 733, 440, 35]],
            })
        );
    }

    #[test]
    fn cutout_region_supports_straddling_inbox_popover_multiple_overlays_and_skips_disjoint() {
        let stage = (60., 82., 500., 900.);
        let cutouts = [
            // Unread inbox popover anchored at top: 44px straddles the top edge of the stage (-38px).
            WebViewCutout {
                x: 118.,
                y: -38.,
                w: 368.,
                h: 320.,
                radius: 12.,
            },
            // Bottom-right notification toast inside stage.
            WebViewCutout {
                x: 140.,
                y: 810.,
                w: 344.,
                h: 64.,
                radius: 14.,
            },
            // Off-stage element completely left of the game stage: must be skipped.
            WebViewCutout {
                x: -60.,
                y: 100.,
                w: 50.,
                h: 200.,
                radius: 10.,
            },
            // Zero-area element: must be skipped.
            WebViewCutout {
                x: 20.,
                y: 20.,
                w: 0.,
                h: 50.,
                radius: 8.,
            },
        ];
        assert_eq!(
            compute_cutout_region(stage, &cutouts, 96),
            Some(CutoutRegion {
                stage_w: 500,
                stage_h: 900,
                holes: vec![[118, -38, 486, 282, 24], [140, 810, 484, 874, 28]],
            })
        );
        assert_eq!(compute_cutout_region(stage, &cutouts[2..], 96), None);
    }

    #[test]
    fn cutout_region_retries_after_transient_gdi_failure() {
        assert!(!should_reapply_cutout_region(false, None));
        assert!(should_reapply_cutout_region(true, None));
        assert!(!should_reapply_cutout_region(false, Some(0)));
        assert!(!should_reapply_cutout_region(
            false,
            Some(CUTOUT_RETRY_INTERVAL_MS - 1)
        ));
        assert!(should_reapply_cutout_region(
            false,
            Some(CUTOUT_RETRY_INTERVAL_MS)
        ));
        assert!(should_reapply_cutout_region(true, Some(10)));
    }

    #[test]
    fn win32_overlay_rect_scales_logical_bounds_by_dpi() {
        assert_eq!(
            compute_win32_overlay_rect((100.0, 50.0, 800.0, 450.0), 96, 200, 120),
            (300, 170, 800, 450)
        );
        assert_eq!(
            compute_win32_overlay_rect((100.0, 50.0, 800.0, 450.0), 144, 200, 120),
            (350, 195, 1200, 675)
        );
        assert_eq!(
            compute_win32_overlay_rect((10.0, 20.0, 40.0, 30.0), 0, 50, 60),
            (60, 80, 200, 120)
        );
    }

    #[test]
    fn win_overlay_restore_defers_showing_until_ui_paints() {
        let t0 = std::time::Instant::now();
        let mut was_hidden = false;
        let mut show_after = None;

        // Visible normally.
        assert!(compute_win_overlay_restore_shown(true, false, true, &mut was_hidden, &mut show_after, t0));

        // Minimizing hides immediately and arms restore deferral.
        assert!(!compute_win_overlay_restore_shown(false, false, true, &mut was_hidden, &mut show_after, t0));
        assert!(was_hidden);

        // First restore event (WM_SIZE / WM_SHOWWINDOW) stays hidden until WIN_OVERLAY_RESTORE_DEFER_MS.
        let t1 = t0 + std::time::Duration::from_millis(10);
        assert!(!compute_win_overlay_restore_shown(true, false, true, &mut was_hidden, &mut show_after, t1));
        assert!(show_after.is_some());

        // Still hidden at 100ms while GPUI presents restored frames.
        let t2 = t1 + std::time::Duration::from_millis(100);
        assert!(!compute_win_overlay_restore_shown(true, false, true, &mut was_hidden, &mut show_after, t2));

        // Shown cleanly once restore settle window elapses.
        let t3 = t1 + std::time::Duration::from_millis(WIN_OVERLAY_RESTORE_DEFER_MS + 5);
        assert!(compute_win_overlay_restore_shown(true, false, true, &mut was_hidden, &mut show_after, t3));
        assert!(show_after.is_none());
    }
}
