use gpui::{
    App, Bounds, Context, FontWeight, Render, RenderImage, Window, WindowBounds, WindowHandle,
    WindowKind, WindowOptions, div, img, point, prelude::*, px, rgb, rgba, size,
};
use parking_lot::Mutex;
use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use crate::assets::icon;
use rooftop_core::store::{OverlayCorner, OverlayMode, OverlaySettings, OverlaySize};

#[derive(Debug, Clone)]
pub struct OverlaySpeaker {
    pub id: String,
    pub name: String,
    pub talking: bool,
    pub muted: bool,
    pub deafened: bool,
    pub live: bool,
    pub cam: bool,
    pub is_self: bool,
    pub avatar: Option<Arc<RenderImage>>,
}

impl OverlaySpeaker {
    pub fn visually_eq(&self, other: &Self) -> bool {
        self.id == other.id
            && self.name == other.name
            && self.talking == other.talking
            && self.muted == other.muted
            && self.deafened == other.deafened
            && self.live == other.live
            && self.cam == other.cam
            && self.is_self == other.is_self
            && match (&self.avatar, &other.avatar) {
                (Some(a), Some(b)) => Arc::ptr_eq(a, b),
                (None, None) => true,
                _ => false,
            }
    }
}

pub const OVERLAY_NOTIF_MAX: usize = 3;
pub const OVERLAY_NOTIF_TTL: Duration = Duration::from_secs(5);
const OVERLAY_STACK_PAD: f32 = 8.0;
const OVERLAY_STACK_GAP: f32 = 6.0;
const OVERLAY_HEADER_HEIGHT: f32 = 24.0;
const OVERLAY_OVERFLOW_HEIGHT: f32 = 28.0;
const OVERLAY_NOTICE_HEIGHT: f32 = 28.0;

#[derive(Debug, Clone, Copy)]
struct OverlayNotifMetrics {
    height: f32,
    pad_y: f32,
    gap: f32,
    author_sz: f32,
    channel_sz: f32,
    head_lh: f32,
    snippet_sz: f32,
    snippet_lh: f32,
}

fn overlay_notif_metrics(sz: OverlaySize) -> OverlayNotifMetrics {
    match sz {
        OverlaySize::Compact => OverlayNotifMetrics {
            height: 52.0,
            pad_y: 7.0,
            gap: 2.0,
            author_sz: 11.5,
            channel_sz: 10.5,
            head_lh: 16.0,
            snippet_sz: 11.5,
            snippet_lh: 17.0,
        },
        OverlaySize::Normal => OverlayNotifMetrics {
            height: 56.0,
            pad_y: 8.0,
            gap: 2.0,
            author_sz: 12.0,
            channel_sz: 11.0,
            head_lh: 17.0,
            snippet_sz: 12.0,
            snippet_lh: 18.0,
        },
        OverlaySize::Large => OverlayNotifMetrics {
            height: 62.0,
            pad_y: 9.0,
            gap: 3.0,
            author_sz: 13.0,
            channel_sz: 11.5,
            head_lh: 18.0,
            snippet_sz: 13.0,
            snippet_lh: 19.0,
        },
    }
}

fn overlay_max_pill_width(sz: OverlaySize) -> f32 {
    (overlay_width(sz) - OVERLAY_STACK_PAD * 2.0).max(180.0)
}

#[derive(Debug, Clone)]
pub struct OverlayNotif {
    pub author: String,
    pub channel: String,
    pub snippet: String,
    pub expires_at: Instant,
}

impl OverlayNotif {
    pub fn visually_eq(&self, other: &Self) -> bool {
        self.author == other.author
            && self.channel == other.channel
            && self.snippet == other.snippet
    }
}

/// Push a transient chat/mention/DM notification pill, pruning expired items and capping at `OVERLAY_NOTIF_MAX`.
pub fn push_overlay_notif(
    notifs: &mut Vec<OverlayNotif>,
    author: String,
    channel: String,
    snippet: String,
    now: Instant,
) {
    notifs.retain(|n| n.expires_at > now);
    notifs.push(OverlayNotif {
        author,
        channel,
        snippet,
        expires_at: now + OVERLAY_NOTIF_TTL,
    });
    while notifs.len() > OVERLAY_NOTIF_MAX {
        notifs.remove(0);
    }
}

/// Remove expired overlay notification pills; returns `true` if any were pruned.
pub fn prune_overlay_notifs(notifs: &mut Vec<OverlayNotif>, now: Instant) -> bool {
    let before = notifs.len();
    notifs.retain(|n| n.expires_at > now);
    notifs.len() != before
}

#[derive(Debug, Clone, Default)]
pub struct OverlaySnapshot {
    pub room_name: String,
    pub preview: bool,
    pub recording: bool,
    pub is_en: bool,
    pub notice: Option<String>,
    pub notifs: Vec<OverlayNotif>,
    pub speakers: Vec<OverlaySpeaker>,
    pub settings: OverlaySettings,
}

impl OverlaySnapshot {
    pub fn visually_eq(&self, other: &Self) -> bool {
        self.room_name == other.room_name
            && self.preview == other.preview
            && self.recording == other.recording
            && self.is_en == other.is_en
            && self.notice == other.notice
            && self.notifs.len() == other.notifs.len()
            && self
                .notifs
                .iter()
                .zip(&other.notifs)
                .all(|(a, b)| a.visually_eq(b))
            && self.settings.enabled == other.settings.enabled
            && self.settings.corner == other.settings.corner
            && self.settings.mode == other.settings.mode
            && self.settings.size == other.settings.size
            && self.settings.opacity.to_bits() == other.settings.opacity.to_bits()
            && self.settings.offset_x == other.settings.offset_x
            && self.settings.offset_y == other.settings.offset_y
            && self.settings.display_idx == other.settings.display_idx
            && self.speakers.len() == other.speakers.len()
            && self
                .speakers
                .iter()
                .zip(&other.speakers)
                .all(|(a, b)| a.visually_eq(b))
    }
}

pub struct OverlayView {
    state: Arc<Mutex<OverlaySnapshot>>,
}

impl OverlayView {
    pub fn new(state: Arc<Mutex<OverlaySnapshot>>, _cx: &mut Context<Self>) -> Self {
        // Event-driven only: `RooftopApp::sync_overlay` notifies this window strictly when
        // `OverlaySnapshot::visually_eq` detects a real visual change (0 Hz idle GPU cost in-game).
        Self { state }
    }
}

impl Render for OverlayView {
    fn render(&mut self, _window: &mut Window, _cx: &mut Context<Self>) -> impl IntoElement {
        let snap = self.state.lock().clone();
        let row_h = overlay_row_height(snap.settings.size);
        let max_pill_w = overlay_max_pill_width(snap.settings.size);
        let nm = overlay_notif_metrics(snap.settings.size);
        let (ava_sz, text_size, ico_sz) = match snap.settings.size {
            OverlaySize::Compact => (18.0, 12.5, 12.0),
            OverlaySize::Normal => (22.0, 14.0, 13.0),
            OverlaySize::Large => (26.0, 15.5, 15.0),
        };
        let alpha = (snap.settings.opacity.clamp(0.15, 1.0) * 185.0) as u8;
        let pill_bg = rgba((0x14141Eu32 << 8) | (alpha as u32));
        let talk_bg = rgba((0x14201Cu32 << 8) | ((alpha as u16 + 18).min(215) as u32));
        let self_alert_bg = rgba((0x221216u32 << 8) | ((alpha as u16 + 14).min(212) as u32));

        let mut visible: Vec<&OverlaySpeaker> = snap
            .speakers
            .iter()
            .filter(|s| match snap.settings.mode {
                OverlayMode::All => true,
                OverlayMode::Speaking => s.talking || snap.preview,
            })
            .collect();
        // Keep overlay order stable (never jump pills when someone speaks!).
        // Only prioritize talking/self when truncating rooms with >10 participants.
        let overflow = visible.len().saturating_sub(10);
        if visible.len() > 10 {
            visible.sort_by(|a, b| {
                (!a.talking)
                    .cmp(&(!b.talking))
                    .then_with(|| (!a.is_self).cmp(&(!b.is_self)))
                    .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            });
            visible.truncate(10);
        }
        visible.sort_by(|a, b| {
            (!a.is_self)
                .cmp(&(!b.is_self))
                .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
                .then_with(|| a.name.cmp(&b.name))
        });

        let right_aligned = matches!(
            snap.settings.corner,
            OverlayCorner::TopRight | OverlayCorner::BottomRight
        );
        let bottom_aligned = matches!(
            snap.settings.corner,
            OverlayCorner::BottomLeft | OverlayCorner::BottomRight
        );

        let mut stack = div()
            .size_full()
            .flex()
            .flex_col()
            .gap(px(OVERLAY_STACK_GAP))
            .p(px(OVERLAY_STACK_PAD))
            .bg(rgba(0x00000000));
        if right_aligned {
            stack = stack.items_end();
        } else {
            stack = stack.items_start();
        }
        if bottom_aligned {
            stack = stack.justify_end();
        } else {
            stack = stack.justify_start();
        }

        let mut header_node = if snap.preview || snap.recording {
            Some(
                div()
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .px(px(9.))
                    .h(px(OVERLAY_HEADER_HEIGHT))
                    .max_w(px(max_pill_w))
                    .rounded_full()
                    .bg(pill_bg)
                    .border_1()
                    .border_color(rgba(0xFFFFFF1C))
                    .child(
                        div()
                            .flex_shrink_0()
                            .w(px(7.))
                            .h(px(7.))
                            .rounded_full()
                            .bg(rgb(if snap.recording { 0xD63042 } else { 0x6554FA })),
                    )
                    .child(
                        div()
                            .min_w_0()
                            .truncate()
                            .text_size(px(11.))
                            .line_height(px(15.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(rgb(0xE7E7F0))
                            .child(if snap.room_name.is_empty() {
                                "Rooftop".to_string()
                            } else {
                                snap.room_name.clone()
                            }),
                    )
                    .child(
                        div()
                            .flex_shrink_0()
                            .px(px(5.))
                            .py(px(1.))
                            .rounded_full()
                            .bg(if snap.recording {
                                rgba(0xD6304248)
                            } else {
                                rgba(0x6554FA44)
                            })
                            .text_size(px(9.5))
                            .line_height(px(13.))
                            .font_weight(FontWeight::BOLD)
                            .text_color(rgb(if snap.recording { 0xFFD7DC } else { 0xCEC7FF }))
                            .child(if snap.recording {
                                "REC"
                            } else if snap.is_en {
                                "PREVIEW"
                            } else {
                                "APERÇU"
                            }),
                    ),
            )
        } else {
            None
        };

        if !bottom_aligned {
            if let Some(h) = header_node.take() {
                stack = stack.child(h);
            }
        }

        for sp in visible {
            let is_muted = sp.muted || sp.deafened;
            let self_alert = sp.is_self && is_muted && !sp.talking;
            let row_bg = if sp.talking {
                talk_bg
            } else if self_alert {
                self_alert_bg
            } else {
                pill_bg
            };
            let row_border = if sp.talking {
                rgba(0x34E58CBD)
            } else if self_alert {
                rgba(0xFF859072)
            } else {
                rgba(0xFFFFFF1C)
            };
            let initial = sp
                .name
                .chars()
                .next()
                .map(|c| c.to_uppercase().to_string())
                .unwrap_or_else(|| "?".to_string());

            stack = stack.child(
                div()
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .pl(px(5.))
                    .pr(px(11.))
                    .h(px(row_h))
                    .max_w(px(max_pill_w))
                    .rounded_full()
                    .bg(row_bg)
                    .border_1()
                    .border_color(row_border)
                    .child(
                        div()
                            .flex_shrink_0()
                            .w(px(ava_sz))
                            .h(px(ava_sz))
                            .rounded_full()
                            .overflow_hidden()
                            .bg(rgb(0x1C1C22))
                            .border_2()
                            .border_color(if sp.talking {
                                rgb(0x34E58C)
                            } else {
                                rgba(0xFFFFFF20)
                            })
                            .opacity(if is_muted && !sp.talking { 0.78 } else { 1.0 })
                            .flex()
                            .items_center()
                            .justify_center()
                            .map(|el| match &sp.avatar {
                                Some(im) => el.child(img(im.clone()).size_full().rounded_full()),
                                None => el
                                    .text_size(px(10.))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(rgb(0xF7F7FA))
                                    .child(initial),
                            }),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_size(px(text_size))
                            .line_height(px(text_size + 4.0))
                            .font_weight(FontWeight::MEDIUM)
                            .text_color(if sp.talking {
                                rgb(0xFFFFFF)
                            } else if is_muted {
                                rgb(0xB4B4C4)
                            } else {
                                rgb(0xEAEAF2)
                            })
                            .child(sp.name.clone()),
                    )
                    .when(sp.live || sp.cam || sp.deafened || sp.muted, |row| {
                        row.child(
                            div()
                                .flex_shrink_0()
                                .flex()
                                .items_center()
                                .gap(px(5.))
                                .when(sp.live, |b| {
                                    b.child(
                                        div()
                                            .px(px(5.))
                                            .py(px(2.))
                                            .rounded(px(4.))
                                            .bg(rgb(0xD63042))
                                            .text_size(px(9.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(rgb(0xFFFFFF))
                                            .child("LIVE"),
                                    )
                                })
                                .when(sp.cam, |b| b.child(icon("video", ico_sz, rgb(0x9E92FF))))
                                .when(sp.deafened, |b| {
                                    b.child(icon("headphone-off", ico_sz, rgb(0xFF8590)))
                                })
                                .when(!sp.deafened && sp.muted, |b| {
                                    b.child(icon("mic-off", ico_sz, rgb(0xFF8590)))
                                }),
                        )
                    }),
            );
        }

        if overflow > 0 {
            stack = stack.child(
                div()
                    .flex_shrink_0()
                    .h(px(OVERLAY_OVERFLOW_HEIGHT))
                    .max_w(px(max_pill_w))
                    .px(px(11.))
                    .rounded_full()
                    .bg(pill_bg)
                    .flex()
                    .items_center()
                    .text_size(px(12.))
                    .line_height(px(16.))
                    .text_color(rgb(0xC6C6D2))
                    .child(format!("+{overflow}")),
            );
        }

        if let Some(notice) = snap.notice {
            stack = stack.child(
                div()
                    .flex_shrink_0()
                    .h(px(OVERLAY_NOTICE_HEIGHT))
                    .max_w(px(max_pill_w))
                    .px(px(11.))
                    .rounded_full()
                    .bg(pill_bg)
                    .border_1()
                    .border_color(rgba(0x34E58CA0))
                    .flex()
                    .items_center()
                    .truncate()
                    .text_size(px(12.))
                    .line_height(px(17.))
                    .text_color(rgb(0x6AF0AB))
                    .child(notice),
            );
        }

        let notif_bg = rgba((0x181824u32 << 8) | ((alpha as u16 + 16).min(218) as u32));
        for notif in snap.notifs.iter().take(OVERLAY_NOTIF_MAX) {
            stack = stack.child(
                div()
                    .flex_shrink_0()
                    .h(px(nm.height))
                    .max_w(px(max_pill_w))
                    .px(px(12.))
                    .py(px(nm.pad_y))
                    .rounded(px(12.))
                    .bg(notif_bg)
                    .border_1()
                    .border_color(rgba(0x8A7EFFA8))
                    .flex()
                    .flex_col()
                    .justify_center()
                    .gap(px(nm.gap))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(6.))
                            .min_w_0()
                            .max_w_full()
                            .flex_shrink_0()
                            .h(px(nm.head_lh))
                            .child(
                                div()
                                    .min_w_0()
                                    .truncate()
                                    .text_size(px(nm.author_sz))
                                    .line_height(px(nm.head_lh))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(rgb(0xFFFFFF))
                                    .child(notif.author.clone()),
                            )
                            .when(!notif.channel.is_empty(), |row| {
                                row.child(
                                    div()
                                        .flex_shrink_0()
                                        .max_w(px(110.))
                                        .truncate()
                                        .text_size(px(nm.channel_sz))
                                        .line_height(px(nm.head_lh))
                                        .text_color(rgb(0xB8B0FF))
                                        .child(notif.channel.clone()),
                                )
                            }),
                    )
                    .child(
                        div()
                            .min_w_0()
                            .max_w_full()
                            .flex_shrink_0()
                            .h(px(nm.snippet_lh))
                            .truncate()
                            .text_size(px(nm.snippet_sz))
                            .line_height(px(nm.snippet_lh))
                            .text_color(rgb(0xD8D8E6))
                            .child(notif.snippet.clone()),
                    ),
            );
        }

        if bottom_aligned {
            if let Some(h) = header_node {
                stack = stack.child(h);
            }
        }

        stack
    }
}

fn overlay_row_height(sz: OverlaySize) -> f32 {
    match sz {
        OverlaySize::Compact => 26.0,
        OverlaySize::Normal => 32.0,
        OverlaySize::Large => 38.0,
    }
}

pub fn overlay_width(sz: OverlaySize) -> f32 {
    match sz {
        OverlaySize::Compact => 252.0,
        OverlaySize::Normal => 288.0,
        OverlaySize::Large => 328.0,
    }
}

/// Exact logical height needed to fit the rendered pills (mirroring `shared/overlay.ts`'s
/// `overlayLogicalSize`) so the native overlay window never allocates an oversized empty canvas.
pub fn overlay_height(snap: &OverlaySnapshot) -> f32 {
    let row_h = overlay_row_height(snap.settings.size);
    let total_matching = snap
        .speakers
        .iter()
        .filter(|s| match snap.settings.mode {
            OverlayMode::All => true,
            OverlayMode::Speaking => s.talking || snap.preview,
        })
        .count();
    let visible_count = total_matching.min(10);
    let has_overflow = total_matching > 10;
    let has_header = snap.preview || snap.recording;
    let has_notice = snap.notice.is_some();
    let notif_count = snap.notifs.len().min(OVERLAY_NOTIF_MAX);

    let gap = OVERLAY_STACK_GAP;
    let pad_y = OVERLAY_STACK_PAD * 2.0;
    // Extra 4px slack prevents subpixel clipping on fractional HiDPI scales (125%/150%).
    let slack = 4.0;
    let item_count = visible_count
        + usize::from(has_header)
        + usize::from(has_overflow)
        + usize::from(has_notice)
        + notif_count;

    let mut content_h = visible_count as f32 * row_h;
    if has_header {
        content_h += OVERLAY_HEADER_HEIGHT;
    }
    if has_overflow {
        content_h += OVERLAY_OVERFLOW_HEIGHT;
    }
    if has_notice {
        content_h += OVERLAY_NOTICE_HEIGHT;
    }
    content_h += notif_count as f32 * overlay_notif_metrics(snap.settings.size).height;
    let gaps_h = item_count.saturating_sub(1) as f32 * gap;
    (content_h + gaps_h + pad_y + slack).max(row_h + pad_y + slack)
}

/// Compact geometry signature combining corner, size, offsets, and rounded height.
#[cfg(test)]
pub fn overlay_geom_key(snap: &OverlaySnapshot) -> (OverlayCorner, OverlaySize, i32, i32, u32) {
    (
        snap.settings.corner,
        snap.settings.size,
        snap.settings.offset_x.max(0),
        snap.settings.offset_y.max(0),
        overlay_height(snap).round() as u32,
    )
}

/// Anchor signature independent of dynamic content height. When only height changes on an anchor
/// that supports flicker-free in-place resizing, `sync_overlay` calls `window.resize` instead of
/// tearing down and recreating the native overlay window.
pub fn overlay_anchor_key(snap: &OverlaySnapshot) -> (OverlayCorner, OverlaySize, i32, i32, usize) {
    (
        snap.settings.corner,
        snap.settings.size,
        snap.settings.offset_x.max(0),
        snap.settings.offset_y.max(0),
        snap.settings.display_idx,
    )
}

/// Whether resizing the overlay height in place keeps its pinned corner anchored without shifting.
pub fn overlay_can_resize_in_place(corner: OverlayCorner) -> bool {
    #[cfg(target_os = "windows")]
    {
        let _ = corner;
        return true;
    }
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return true;
    }
    #[cfg(not(target_os = "windows"))]
    matches!(corner, OverlayCorner::TopLeft | OverlayCorner::TopRight)
}

/// Resize (and for Windows bottom corners, re-anchor) the overlay window without activating it
/// or altering window Z-order. On Windows, GPUI's `window.resize()` calls `SetWindowPos` without
/// `SWP_NOACTIVATE | SWP_NOZORDER`, which disrupts Alt+Tab and foreground fullscreen games.
/// Defers `SetWindowPos` onto GPUI's foreground executor so Windows never delivers `WM_SIZE`
/// re-entrantly while the caller holds a mutable borrow of `App`.
pub fn resize_overlay_window(
    window: &mut Window,
    corner: OverlayCorner,
    w: f32,
    h: f32,
    cx: &gpui::App,
) {
    #[cfg(target_os = "windows")]
    {
        use raw_window_handle::{HasWindowHandle, RawWindowHandle};
        use windows::Win32::Foundation::{HWND, RECT};
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowRect, IsWindow, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOZORDER,
            SetWindowPos,
        };
        if let Ok(handle) = HasWindowHandle::window_handle(window) {
            if let RawWindowHandle::Win32(raw) = handle.as_raw() {
                let hwnd_raw = raw.hwnd.get() as usize;
                let scale = window.scale_factor().max(0.5);
                let phys_w = (w * scale).round().max(1.0) as i32;
                let phys_h = (h * scale).round().max(1.0) as i32;
                cx.foreground_executor()
                    .spawn(async move {
                        let hwnd = HWND(hwnd_raw as *mut core::ffi::c_void);
                        unsafe {
                            if !IsWindow(Some(hwnd)).as_bool() {
                                return;
                            }
                            if matches!(
                                corner,
                                OverlayCorner::BottomLeft | OverlayCorner::BottomRight
                            ) {
                                let mut rect = RECT::default();
                                if GetWindowRect(hwnd, &mut rect).is_ok() {
                                    let new_top = rect.bottom - phys_h;
                                    let _ = SetWindowPos(
                                        hwnd,
                                        None,
                                        rect.left,
                                        new_top,
                                        phys_w,
                                        phys_h,
                                        SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                                    );
                                    return;
                                }
                            }
                            let _ = SetWindowPos(
                                hwnd,
                                None,
                                0,
                                0,
                                phys_w,
                                phys_h,
                                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                            );
                        }
                    })
                    .detach();
                return;
            }
        }
    }
    let _ = (corner, cx);
    window.resize(size(px(w), px(h)));
}

/// Open a native GPUI in-game overlay window (Wayland `LayerShell` when available on Linux,
/// transparent click-through popup window elsewhere).
pub fn open_overlay_window(
    state: Arc<Mutex<OverlaySnapshot>>,
    cx: &mut App,
) -> Option<WindowHandle<OverlayView>> {
    let (settings, w, h) = {
        let snap = state.lock();
        (
            snap.settings.clone(),
            overlay_width(snap.settings.size),
            overlay_height(&snap),
        )
    };
    let target_disp = cx
        .displays()
        .into_iter()
        .nth(settings.display_idx)
        .or_else(|| cx.primary_display());
    let target_display_id = target_disp.as_ref().map(|d| d.id());

    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        use gpui::{
            LinuxWindowBackground, WindowBackgroundAppearance, WindowDecorations, layer_shell::*,
        };
        let anchor = match settings.corner {
            OverlayCorner::TopLeft => Anchor::TOP | Anchor::LEFT,
            OverlayCorner::TopRight => Anchor::TOP | Anchor::RIGHT,
            OverlayCorner::BottomLeft => Anchor::BOTTOM | Anchor::LEFT,
            OverlayCorner::BottomRight => Anchor::BOTTOM | Anchor::RIGHT,
        };
        let ox = px(settings.offset_x.max(0) as f32);
        let oy = px(settings.offset_y.max(0) as f32);
        let mut opts = WindowOptions::new()
            .titlebar(None)
            .focus(false)
            .is_movable(false)
            .is_resizable(false)
            .is_minimizable(false)
            .window_decorations(Some(WindowDecorations::Client))
            .window_bounds(Some(WindowBounds::Windowed(Bounds {
                origin: point(px(0.), px(0.)),
                size: size(px(w), px(h)),
            })))
            .app_id(Some("gg.rooftop.Overlay".to_string()))
            .kind(WindowKind::LayerShell(LayerShellOptions {
                namespace: "rooftop-overlay".to_string(),
                anchor,
                exclusive_zone: Some(px(-1.0)),
                margin: Some((oy, ox, oy, ox)),
                keyboard_interactivity: KeyboardInteractivity::None,
                layer: Layer::Overlay,
                ..Default::default()
            }))
            .linux_window_background(LinuxWindowBackground::Transparent);
        opts.display_id = target_display_id;
        if let Ok(handle) = cx.open_window(opts, |window, cx| {
            window.set_background_appearance(WindowBackgroundAppearance::Transparent);
            window.set_exclusive_zone(px(-1.0));
            window.set_input_region(Some(&[]));
            cx.new(|cx| OverlayView::new(state.clone(), cx))
        }) {
            return Some(handle);
        }
    }

    let (origin_x, origin_y) = if let Some(disp) = target_disp {
        let db = disp.bounds();
        let base_x: f32 = db.origin.x.into();
        let base_y: f32 = db.origin.y.into();
        let dw: f32 = db.size.width.into();
        let dh: f32 = db.size.height.into();
        let ox = settings.offset_x.max(0) as f32;
        let oy = settings.offset_y.max(0) as f32;
        let x = match settings.corner {
            OverlayCorner::TopLeft | OverlayCorner::BottomLeft => base_x + ox,
            OverlayCorner::TopRight | OverlayCorner::BottomRight => base_x + (dw - w - ox).max(0.0),
        };
        let y = match settings.corner {
            OverlayCorner::TopLeft | OverlayCorner::TopRight => base_y + oy,
            OverlayCorner::BottomLeft | OverlayCorner::BottomRight => base_y + (dh - h - oy).max(0.0),
        };
        (x, y)
    } else {
        (settings.offset_x.max(0) as f32, settings.offset_y.max(0) as f32)
    };

    let mut opts = WindowOptions::new()
        .titlebar(None)
        .focus(false)
        .is_movable(false)
        .is_resizable(false)
        .is_minimizable(false)
        .window_decorations(Some(gpui::WindowDecorations::Client))
        .kind(WindowKind::PopUp)
        .window_bounds(Some(WindowBounds::Windowed(Bounds {
            origin: point(px(origin_x), px(origin_y)),
            size: size(px(w), px(h)),
        })));
    opts.display_id = target_display_id;
    #[cfg(target_os = "linux")]
    {
        opts = opts.linux_window_background(gpui::LinuxWindowBackground::Transparent);
    }
    #[cfg(target_os = "macos")]
    {
        opts = opts.macos_window_background(gpui::MacosWindowBackground::Transparent);
    }
    #[cfg(target_os = "windows")]
    {
        opts = opts.windows_window_background(gpui::WindowsWindowBackground::Transparent);
    }
    cx.open_window(opts, |window, cx| {
        window.set_background_appearance(gpui::WindowBackgroundAppearance::Transparent);
        #[cfg(target_os = "linux")]
        window.set_input_region(Some(&[]));
        #[cfg(target_os = "macos")]
        mac_float_free(window);
        #[cfg(target_os = "windows")]
        win_float_free(window);
        cx.new(|cx| OverlayView::new(state, cx))
    })
    .ok()
}

/// On the Mac gpui makes every window a titled one: the overlay came with a window's rim, its shadow, and caught the
/// clicks meant for the game under its corner. As Electron's (`electron/overlay.ts`: `hasShadow: false`,
/// `setIgnoreMouseEvents`, `setAlwaysOnTop(true, 'screen-saver')`, `setVisibleOnAllWorkspaces`), it is only the pills:
/// no frame, no shadow, floating above fullscreen apps across all Spaces, and clicks go straight through.
#[cfg(target_os = "macos")]
fn mac_float_free(window: &Window) {
    use objc2::{msg_send, runtime::AnyObject};
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return;
    };
    let RawWindowHandle::AppKit(raw) = handle.as_raw() else {
        return;
    };
    // NSWindowStyleMaskBorderless, keeping NSWindowStyleMaskNonactivatingPanel (1 << 7): it never takes the focus.
    const BORDERLESS_NONACTIVATING: usize = 1 << 7;
    // NSScreenSaverWindowLevel (parity with Electron `setAlwaysOnTop(true, 'screen-saver')`).
    const SCREEN_SAVER_LEVEL: isize = 1000;
    // NSWindowCollectionBehaviorCanJoinAllSpaces (1 << 0) | NSWindowCollectionBehaviorFullScreenAuxiliary (1 << 8).
    const ALL_SPACES_FULLSCREEN_AUX: usize = (1 << 0) | (1 << 8);
    unsafe {
        let view = raw.ns_view.as_ptr() as *mut AnyObject;
        let ns_window: *mut AnyObject = msg_send![view, window];
        if ns_window.is_null() {
            return;
        }
        let _: () = msg_send![ns_window, setStyleMask: BORDERLESS_NONACTIVATING];
        let _: () = msg_send![ns_window, setHasShadow: false];
        let _: () = msg_send![ns_window, setIgnoresMouseEvents: true];
        let _: () = msg_send![ns_window, setLevel: SCREEN_SAVER_LEVEL];
        let _: () = msg_send![ns_window, setCollectionBehavior: ALL_SPACES_FULLSCREEN_AUX];
    }
}

/// On Windows, strip every Win32/DWM window frame style (`GWL_STYLE` + `GWL_EXSTYLE`) and make the
/// in-game overlay always-on-top, hidden from Alt-Tab/taskbar, non-activating, and fully click-through
/// (`WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`) so mouse clicks pass
/// straight through into fullscreen/borderless games.
#[cfg(target_os = "windows")]
fn win_float_free(window: &Window) {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GWL_STYLE, GetWindowLongPtrW, HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SetWindowLongPtrW, SetWindowPos, WS_BORDER,
        WS_CAPTION, WS_DLGFRAME, WS_EX_APPWINDOW, WS_EX_CLIENTEDGE, WS_EX_DLGMODALFRAME,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_EX_WINDOWEDGE,
        WS_MAXIMIZEBOX, WS_MINIMIZEBOX, WS_POPUP, WS_SYSMENU, WS_THICKFRAME,
    };

    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return;
    };
    let RawWindowHandle::Win32(raw) = handle.as_raw() else {
        return;
    };
    let hwnd = HWND(raw.hwnd.get() as *mut core::ffi::c_void);
    unsafe {
        let cur_style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        let chrome_style = (WS_CAPTION.0
            | WS_THICKFRAME.0
            | WS_BORDER.0
            | WS_DLGFRAME.0
            | WS_SYSMENU.0
            | WS_MINIMIZEBOX.0
            | WS_MAXIMIZEBOX.0) as isize;
        SetWindowLongPtrW(
            hwnd,
            GWL_STYLE,
            (cur_style & !chrome_style) | (WS_POPUP.0 as isize),
        );

        let cur_ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let strip_ex = (WS_EX_APPWINDOW.0
            | WS_EX_WINDOWEDGE.0
            | WS_EX_CLIENTEDGE.0
            | WS_EX_DLGMODALFRAME.0) as isize;
        let extra_ex = (WS_EX_LAYERED.0
            | WS_EX_TRANSPARENT.0
            | WS_EX_NOACTIVATE.0
            | WS_EX_TOOLWINDOW.0) as isize;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, (cur_ex & !strip_ex) | extra_ex);

        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_FRAMECHANGED,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn speaker(name: &str, talking: bool) -> OverlaySpeaker {
        OverlaySpeaker {
            id: name.to_string(),
            name: name.to_string(),
            talking,
            muted: false,
            deafened: false,
            live: false,
            cam: false,
            is_self: false,
            avatar: None,
        }
    }

    #[test]
    fn overlay_height_fits_exact_pill_stack() {
        // Empty snapshot falls back to minimum single-row height + 16px padding + 4px HiDPI slack.
        let empty = OverlaySnapshot::default();
        assert_eq!(overlay_height(&empty), 32.0 + 20.0);

        // 3 speakers, Normal, no header/notice: 3*32 + 2*6 + 16 + 4 = 128.
        let mut snap = OverlaySnapshot::default();
        snap.speakers = vec![
            speaker("Alice", true),
            speaker("Bob", false),
            speaker("Cara", false),
        ];
        assert_eq!(overlay_height(&snap), 128.0);

        // Preview header adds 24 + 6 = 30 -> 158.
        snap.preview = true;
        assert_eq!(overlay_height(&snap), 158.0);

        // Notice adds 28 + 6 = 34 -> 192.
        snap.notice = Some("Alice joined".to_string());
        assert_eq!(overlay_height(&snap), 192.0);

        // Recording header yields the same header height when preview is off.
        snap.preview = false;
        snap.recording = true;
        assert_eq!(overlay_height(&snap), 192.0);
    }

    #[test]
    fn overlay_height_respects_mode_sizes_and_overflow() {
        let mut snap = OverlaySnapshot::default();
        snap.settings.size = OverlaySize::Compact;
        snap.settings.mode = OverlayMode::Speaking;
        snap.speakers = vec![speaker("Alice", true), speaker("Bob", false)];
        // Only 1 speaking row in Compact: 26 + 16 + 4 = 46.
        assert_eq!(overlay_height(&snap), 46.0);

        // Preview shows all rows even in Speaking mode: 2*26 + 24 + 2*6 + 16 + 4 = 108.
        snap.preview = true;
        assert_eq!(overlay_height(&snap), 108.0);

        // Large size with 12 speakers (10 visible + 1 overflow pill), no preview:
        // 10*38 + 28 + 10*6 + 16 + 4 = 488.
        snap.preview = false;
        snap.settings.size = OverlaySize::Large;
        snap.settings.mode = OverlayMode::All;
        snap.speakers = (0..12).map(|i| speaker(&format!("P{i}"), false)).collect();
        assert_eq!(overlay_height(&snap), 488.0);
    }

    #[test]
    fn overlay_geom_key_tracks_layout_and_clamps_offsets() {
        let mut snap = OverlaySnapshot::default();
        snap.settings.corner = OverlayCorner::BottomRight;
        snap.settings.size = OverlaySize::Normal;
        snap.settings.offset_x = -12;
        snap.settings.offset_y = 24;
        snap.speakers = vec![speaker("Alice", true)];

        let key1 = overlay_geom_key(&snap);
        assert_eq!(key1, (OverlayCorner::BottomRight, OverlaySize::Normal, 0, 24, 52));

        // Opacity or room name changes do not alter window geometry.
        snap.settings.opacity = 0.5;
        snap.room_name = "General".to_string();
        assert_eq!(overlay_geom_key(&snap), key1);

        // Adding a speaker updates the height component, while keeping the anchor key stable.
        let anchor1 = overlay_anchor_key(&snap);
        snap.speakers.push(speaker("Bob", false));
        let key2 = overlay_geom_key(&snap);
        assert_ne!(key2, key1);
        assert_eq!(key2.4, 90);
        assert_eq!(overlay_anchor_key(&snap), anchor1);

        // Changing display index changes the anchor key.
        snap.settings.display_idx = 1;
        assert_ne!(overlay_anchor_key(&snap), anchor1);
    }

    #[test]
    fn overlay_snapshot_visually_eq_detects_real_changes_and_ignores_identical_ticks() {
        let mut a = OverlaySnapshot::default();
        a.room_name = "Salon".to_string();
        a.speakers = vec![speaker("Alice", false), speaker("Bob", false)];
        let mut b = a.clone();
        assert!(a.visually_eq(&b));

        b.speakers[0].talking = true;
        assert!(!a.visually_eq(&b));

        b.speakers[0].talking = false;
        assert!(a.visually_eq(&b));

        b.recording = true;
        assert!(!a.visually_eq(&b));

        b.recording = false;
        b.settings.opacity = 0.75;
        assert!(!a.visually_eq(&b));
    }

    #[test]
    fn overlay_notifs_cap_at_three_auto_expire_and_grow_height() {
        let t0 = Instant::now();
        let mut notifs = Vec::new();
        for i in 1..=4 {
            push_overlay_notif(
                &mut notifs,
                format!("User{i}"),
                "#general".into(),
                format!("msg {i}"),
                t0 + Duration::from_millis(i as u64 * 100),
            );
        }
        assert_eq!(notifs.len(), OVERLAY_NOTIF_MAX);
        assert_eq!(notifs[0].author, "User2");
        assert_eq!(notifs[2].author, "User4");

        let mut snap = OverlaySnapshot::default();
        snap.speakers = vec![speaker("Alice", true)];
        let base_h = overlay_height(&snap);
        snap.notifs = notifs.clone();
        // 3 notifs in Normal size add 3 * (56 + 6) = 186px.
        assert_eq!(overlay_height(&snap), base_h + 186.0);

        // Still alive at t0 + 4.9s, expired after t0 + 5.5s.
        assert!(!prune_overlay_notifs(&mut notifs, t0 + Duration::from_millis(4900)));
        assert_eq!(notifs.len(), 3);
        assert!(prune_overlay_notifs(&mut notifs, t0 + Duration::from_millis(5500)));
        assert!(notifs.is_empty());
    }

    #[test]
    fn overlay_pills_fit_inside_window_bounds_for_all_sizes() {
        for sz in [OverlaySize::Compact, OverlaySize::Normal, OverlaySize::Large] {
            let nm = overlay_notif_metrics(sz);
            let min_vertical = nm.head_lh + nm.gap + nm.snippet_lh + nm.pad_y * 2.0 + 2.0;
            assert!(
                nm.height >= min_vertical,
                "notif height {} too tight for {:?} (needs >= {})",
                nm.height,
                sz,
                min_vertical
            );
            assert!(nm.head_lh >= nm.author_sz * 1.35);
            assert!(nm.snippet_lh >= nm.snippet_sz * 1.4);
            assert!(overlay_max_pill_width(sz) <= overlay_width(sz) - OVERLAY_STACK_PAD * 2.0);
        }
    }
}
