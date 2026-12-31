//! Reusable overlay vertical scrollbar for GPUI `ScrollHandle` containers
//! (channel list, member list, DM/friends list, home feed, settings).
//! Zero layout width: stays unobtrusive at rest, reveals as a 4 px translucent pill when hovering
//! the scrollable area or actively scrolling (auto-hiding after 900 ms), and widens to 6 px with
//! crisp contrast on track hover or drag.

use std::time::{Duration, Instant};

use gpui::{
    Bounds, Context, CursorStyle, DispatchPhase, HitboxBehavior, IntoElement, MouseButton,
    MouseDownEvent, MouseMoveEvent, MouseUpEvent, PaintQuad, ScrollHandle, WeakEntity, point,
    prelude::*, px,
};

use crate::theme::ThemeTokens;
use crate::ui::RooftopApp;

const SCROLL_REVEAL_HOLD: Duration = Duration::from_millis(900);
const MIN_THUMB_PX: f32 = 28.0;

#[derive(Debug, Clone, Default)]
pub struct ScrollbarState {
    pub container_hover: bool,
    pub track_hover: bool,
    /// Offset in pixels from the thumb's top where the pointer grabbed it during a drag.
    pub drag_grab_y: Option<f32>,
    /// Last observed positive scroll top, used to detect active wheel/trackpad scrolling.
    pub last_scroll_top: f32,
    /// Last observed max scroll range, used to distinguish layout clamps from user wheel input.
    pub last_max_scroll: f32,
    /// Whether `last_scroll_top` / `last_max_scroll` has been seeded for the current mount/reset.
    pub baseline_seeded: bool,
    pub last_scrolled_at: Option<Instant>,
    /// Monotonic token so only the latest 900 ms auto-hide timer triggers a repaint.
    pub hide_timer_gen: u64,
}

/// Computes `(thumb_top_px, thumb_height_px)` inside a track of height `track_h`, or `None` when
/// content does not overflow.
pub fn thumb_metrics(scroll_top: f32, max_scroll: f32, track_h: f32) -> Option<(f32, f32)> {
    if !scroll_top.is_finite()
        || !max_scroll.is_finite()
        || !track_h.is_finite()
        || max_scroll <= 1.0
        || track_h <= 16.0
    {
        return None;
    }
    let content_h = track_h + max_scroll;
    let max_thumb = (track_h - 4.0).max(12.0);
    let min_thumb = MIN_THUMB_PX.min(max_thumb);
    let thumb_h = ((track_h / content_h) * track_h).clamp(min_thumb, max_thumb);
    let travel = (track_h - thumb_h).max(1.0);
    let frac = (scroll_top / max_scroll).clamp(0.0, 1.0);
    Some((frac * travel, thumb_h))
}

/// Maps a desired thumb top coordinate (relative to track top) back to the target positive scroll
/// offset in `[0, max_scroll]`.
pub fn scroll_top_from_thumb(thumb_top: f32, thumb_h: f32, max_scroll: f32, track_h: f32) -> f32 {
    if !thumb_top.is_finite()
        || !thumb_h.is_finite()
        || !max_scroll.is_finite()
        || !track_h.is_finite()
        || max_scroll <= 0.0
    {
        return 0.0;
    }
    let travel = (track_h - thumb_h).max(1.0);
    let frac = (thumb_top / travel).clamp(0.0, 1.0);
    frac * max_scroll
}

/// Overlay visibility rule (overlay scrollbar standard): shown while hovering the
/// scrollable panel, hovering or dragging the track/thumb, or briefly after scrolling.
pub fn scrollbar_visible(
    container_hover: bool,
    track_hover: bool,
    dragging: bool,
    recently_scrolled: bool,
) -> bool {
    container_hover || track_hover || dragging || recently_scrolled
}

/// Distinguishes genuine user scroll movement from programmatic resets, initial mounts, and
/// layout clamps (where `max_scroll` changes simultaneously with `scroll_top`).
pub fn is_user_scroll_delta(
    baseline_seeded: bool,
    prev_scroll_top: f32,
    prev_max_scroll: f32,
    scroll_top: f32,
    max_scroll: f32,
) -> bool {
    if !baseline_seeded || !scroll_top.is_finite() || !max_scroll.is_finite() {
        return false;
    }
    if (scroll_top - prev_scroll_top).abs() <= 0.5 {
        return false;
    }
    // If `max_scroll` changed in the same paint (content grew, shrunk, or clamped on async load),
    // treat any accompanying offset change as layout settling rather than user input.
    if (max_scroll - prev_max_scroll).abs() > 0.5 {
        return false;
    }
    true
}

impl RooftopApp {
    /// Programmatically positions `handle` to positive vertical scroll offset `y_px` while syncing
    /// the overlay scrollbar baseline so screen switches and resets never flash or animate it.
    pub(crate) fn set_scroll_handle_programmatic(
        &mut self,
        key: &str,
        handle: &ScrollHandle,
        y_px: f32,
    ) {
        let clamped = y_px.max(0.0);
        handle.set_offset(point(handle.offset().x, px(-clamped)));
        self.sync_scrollbar_programmatic(key, clamped, f32::from(handle.max_offset().y).max(0.0));
    }

    /// Updates a scrollbar's baseline silently without triggering the 900 ms user-scroll reveal.
    pub(crate) fn sync_scrollbar_programmatic(
        &mut self,
        key: &str,
        scroll_top: f32,
        max_scroll: f32,
    ) {
        let st = self.scrollbars.entry(key.to_string()).or_default();
        st.last_scroll_top = scroll_top.max(0.0);
        st.last_max_scroll = max_scroll.max(0.0);
        st.baseline_seeded = true;
        st.last_scrolled_at = None;
        st.drag_grab_y = None;
        st.hide_timer_gen = st.hide_timer_gen.wrapping_add(1);
    }

    /// Clears transient hover/drag states across all scrollbars when switching views so unmounted
    /// panels never retain stale hover or stuck drag grips.
    pub(crate) fn reset_all_scrollbar_interactions(&mut self) {
        for st in self.scrollbars.values_mut() {
            st.container_hover = false;
            st.track_hover = false;
            st.drag_grab_y = None;
            st.last_scrolled_at = None;
            st.hide_timer_gen = st.hide_timer_gen.wrapping_add(1);
        }
        self.chat_scrollbar_hover = false;
        if self.chat_scrollbar_drag.take().is_some() {
            self.chat_list.scrollbar_drag_ended();
        }
    }

    pub(crate) fn set_scrollbar_container_hover(
        &mut self,
        key: &str,
        hovered: bool,
        cx: &mut Context<Self>,
    ) {
        let st = self.scrollbars.entry(key.to_string()).or_default();
        if st.container_hover != hovered {
            st.container_hover = hovered;
            cx.notify();
        }
    }

    pub(crate) fn sync_scrollbar_baseline_silent(
        &mut self,
        key: &str,
        scroll_top: f32,
        max_scroll: f32,
    ) {
        let st = self.scrollbars.entry(key.to_string()).or_default();
        st.last_scroll_top = scroll_top.max(0.0);
        st.last_max_scroll = max_scroll.max(0.0);
        st.baseline_seeded = true;
    }

    pub(crate) fn note_scrollbar_scrolled(
        &mut self,
        key: &str,
        scroll_top: f32,
        max_scroll: f32,
        cx: &mut Context<Self>,
    ) {
        let timer_gen = {
            let st = self.scrollbars.entry(key.to_string()).or_default();
            if !is_user_scroll_delta(
                st.baseline_seeded,
                st.last_scroll_top,
                st.last_max_scroll,
                scroll_top,
                max_scroll,
            ) {
                st.last_scroll_top = scroll_top.max(0.0);
                st.last_max_scroll = max_scroll.max(0.0);
                st.baseline_seeded = true;
                return;
            }
            st.last_scroll_top = scroll_top.max(0.0);
            st.last_max_scroll = max_scroll.max(0.0);
            st.baseline_seeded = true;
            st.last_scrolled_at = Some(Instant::now());
            st.hide_timer_gen = st.hide_timer_gen.wrapping_add(1);
            st.hide_timer_gen
        };
        let owned_key = key.to_string();
        let weak = cx.entity().downgrade();
        cx.spawn(async move |_, cx| {
            cx.background_executor()
                .timer(SCROLL_REVEAL_HOLD + Duration::from_millis(40))
                .await;
            let _ = weak.update(cx, |this, cx| {
                if let Some(st) = this.scrollbars.get_mut(&owned_key)
                    && st.hide_timer_gen == timer_gen
                {
                    st.last_scrolled_at = None;
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub(crate) fn scrollbar_mouse_down(
        &mut self,
        key: &str,
        handle: &ScrollHandle,
        y: f32,
        track_top: f32,
        track_h: f32,
        cx: &mut Context<Self>,
    ) {
        let max_scroll = f32::from(handle.max_offset().y).max(0.0);
        let cur_top = (-f32::from(handle.offset().y)).max(0.0);
        let Some((top, thumb_h)) = thumb_metrics(cur_top, max_scroll, track_h) else {
            if let Some(st) = self.scrollbars.get_mut(key) {
                st.drag_grab_y = None;
            }
            return;
        };
        let rel_y = y - track_top;
        let grab = if rel_y >= top && rel_y <= top + thumb_h {
            rel_y - top
        } else {
            let desired_top = (rel_y - thumb_h * 0.5).clamp(0.0, (track_h - thumb_h).max(0.0));
            let next = scroll_top_from_thumb(desired_top, thumb_h, max_scroll, track_h);
            handle.set_offset(point(handle.offset().x, px(-next)));
            thumb_h * 0.5
        };
        let next_top = (-f32::from(handle.offset().y)).max(0.0);
        let st = self.scrollbars.entry(key.to_string()).or_default();
        st.drag_grab_y = Some(grab);
        st.last_scroll_top = next_top;
        st.last_max_scroll = max_scroll;
        st.baseline_seeded = true;
        st.last_scrolled_at = Some(Instant::now());
        cx.notify();
    }

    pub(crate) fn scrollbar_mouse_move(
        &mut self,
        key: &str,
        handle: &ScrollHandle,
        over_track: bool,
        left_pressed: bool,
        y: f32,
        track_top: f32,
        track_h: f32,
        cx: &mut Context<Self>,
    ) {
        let mut changed = false;
        let grab = {
            let st = self.scrollbars.entry(key.to_string()).or_default();
            if st.track_hover != over_track {
                st.track_hover = over_track;
                changed = true;
            }
            // Clear any stale drag immediately if the mouse button was released outside the window
            // or while this panel was temporarily unmounted.
            if !left_pressed && st.drag_grab_y.take().is_some() {
                changed = true;
            }
            st.drag_grab_y
        };
        if let Some(grab) = grab {
            let max_scroll = f32::from(handle.max_offset().y).max(0.0);
            let cur_top = (-f32::from(handle.offset().y)).max(0.0);
            if let Some((_, thumb_h)) = thumb_metrics(cur_top, max_scroll, track_h) {
                let desired_top = (y - track_top - grab).clamp(0.0, (track_h - thumb_h).max(0.0));
                let next = scroll_top_from_thumb(desired_top, thumb_h, max_scroll, track_h);
                handle.set_offset(point(handle.offset().x, px(-next)));
                let st = self.scrollbars.entry(key.to_string()).or_default();
                st.last_scroll_top = next;
                st.last_max_scroll = max_scroll;
                st.baseline_seeded = true;
                st.last_scrolled_at = Some(Instant::now());
                changed = true;
            } else if let Some(st) = self.scrollbars.get_mut(key) {
                st.drag_grab_y = None;
                changed = true;
            }
        }
        if changed {
            cx.notify();
        }
    }

    pub(crate) fn scrollbar_mouse_up(&mut self, key: &str, cx: &mut Context<Self>) {
        if let Some(st) = self.scrollbars.get_mut(key)
            && st.drag_grab_y.take().is_some()
        {
            cx.notify();
        }
    }
}

/// Renders an absolute right-edge overlay scrollbar bound to `handle`. Place inside a `.relative()`
/// wrapper alongside the scrollable container (with `.on_hover` updating
/// `set_scrollbar_container_hover`). Keeps a slim track inside the outer right gutter so it
/// never steals clicks from row actions.
pub fn overlay_scrollbar(
    key: impl Into<String>,
    handle: ScrollHandle,
    t: ThemeTokens,
    app: &RooftopApp,
    entity: WeakEntity<RooftopApp>,
) -> impl IntoElement {
    overlay_scrollbar_inner(key.into(), handle, t, app, entity, false)
}

/// Variant of [`overlay_scrollbar`] that stays visibly anchored whenever content overflows
/// (used for chat surfaces like floating DM popouts, thread sidebars, and full-page hubs).
pub fn overlay_scrollbar_always(
    key: impl Into<String>,
    handle: ScrollHandle,
    t: ThemeTokens,
    app: &RooftopApp,
    entity: WeakEntity<RooftopApp>,
) -> impl IntoElement {
    overlay_scrollbar_inner(key.into(), handle, t, app, entity, true)
}

fn overlay_scrollbar_inner(
    key: String,
    handle: ScrollHandle,
    t: ThemeTokens,
    app: &RooftopApp,
    entity: WeakEntity<RooftopApp>,
    always_visible: bool,
) -> impl IntoElement {
    let st = app.scrollbars.get(&key);
    let container_hover = st.is_some_and(|s| s.container_hover);
    let track_hover = st.is_some_and(|s| s.track_hover);
    let dragging = st.is_some_and(|s| s.drag_grab_y.is_some());
    let baseline_seeded = st.is_some_and(|s| s.baseline_seeded);
    let prev_scroll = st.map_or(0.0, |s| s.last_scroll_top);
    let prev_max = st.map_or(0.0, |s| s.last_max_scroll);
    let recently_scrolled = st
        .and_then(|s| s.last_scrolled_at)
        .is_some_and(|at| at.elapsed() < SCROLL_REVEAL_HOLD);
    let track_rest = t.ca(t.t1, 0x0C);
    let track_lit = t.ca(t.t1, 0x18);
    let rest = t.ca(t.t2, 0x9E);
    let lit = t.ca(t.t1, 0xE2);
    let edge = t.ca(t.s0, 0x55);
    let hitbox_w = if always_visible { 11.0 } else { 9.0 };

    gpui::canvas(
        |bounds, window, _| window.insert_hitbox(bounds, HitboxBehavior::Normal),
        move |bounds, hitbox, window, _| {
            let track_top = f32::from(bounds.origin.y) + 3.0;
            let track_h = (f32::from(bounds.size.height) - 6.0).max(0.0);
            let max_scroll = f32::from(handle.max_offset().y).max(0.0);
            let scroll_top = (-f32::from(handle.offset().y)).max(0.0);
            let metrics = thumb_metrics(scroll_top, max_scroll, track_h);
            let user_moved_now = metrics.is_some()
                && is_user_scroll_delta(baseline_seeded, prev_scroll, prev_max, scroll_top, max_scroll);
            if user_moved_now {
                let ent = entity.clone();
                let k = key.clone();
                window.on_next_frame(move |_, cx| {
                    let _ = ent.update(cx, |this, cx| {
                        this.note_scrollbar_scrolled(&k, scroll_top, max_scroll, cx);
                    });
                });
            } else if !baseline_seeded
                || (scroll_top - prev_scroll).abs() > 0.5
                || (max_scroll - prev_max).abs() > 0.5
            {
                // Silently seed or re-sync baseline after programmatic reset/layout clamp without
                // revealing or animating the overlay scrollbar.
                let ent = entity.clone();
                let k = key.clone();
                window.on_next_frame(move |_, cx| {
                    let _ = ent.update(cx, |this, _| {
                        this.sync_scrollbar_baseline_silent(&k, scroll_top, max_scroll);
                    });
                });
            }
            let visible = metrics.is_some()
                && (always_visible
                    || scrollbar_visible(
                        container_hover,
                        track_hover,
                        dragging,
                        recently_scrolled || user_moved_now,
                    ));
            if let Some((top, thumb_h)) = metrics
                && visible
            {
                let wide = dragging || track_hover;
                if always_visible {
                    let rail_w = if wide { 8.0 } else { 7.0 };
                    let rail = Bounds::new(
                        point(
                            bounds.origin.x + bounds.size.width - px(rail_w + 1.5),
                            px(track_top),
                        ),
                        gpui::size(px(rail_w), px(track_h)),
                    );
                    window.paint_quad(
                        PaintQuad::new(rail)
                            .background(if wide { track_lit } else { track_rest })
                            .corner_radii(px(rail_w / 2.0)),
                    );
                }
                let w = if always_visible {
                    if wide { 7.0 } else { 5.0 }
                } else if wide {
                    6.0
                } else {
                    4.5
                };
                let thumb = Bounds::new(
                    point(
                        bounds.origin.x + bounds.size.width - px(w + 2.0),
                        px(track_top + top),
                    ),
                    gpui::size(px(w), px(thumb_h)),
                );
                window.paint_quad(
                    PaintQuad::new(thumb)
                        .background(if wide { lit } else { rest })
                        .border_widths(1.0)
                        .border_color(edge)
                        .corner_radii(px(w / 2.0)),
                );
                if wide || always_visible {
                    window.set_cursor_style(CursorStyle::Arrow, &hitbox);
                }
            }

            // Always register move/up listeners even when content stops overflowing mid-drag so
            // `drag_grab_y` can never remain stuck.
            if visible {
                let (down_box, down_app, down_h, down_k) =
                    (hitbox.clone(), entity.clone(), handle.clone(), key.clone());
                window.on_mouse_event(move |ev: &MouseDownEvent, phase, window, cx| {
                    if phase == DispatchPhase::Capture
                        && ev.button == MouseButton::Left
                        && down_box.is_hovered(window)
                    {
                        cx.stop_propagation();
                        let y = f32::from(ev.position.y);
                        let _ = down_app.update(cx, |this, cx| {
                            this.scrollbar_mouse_down(&down_k, &down_h, y, track_top, track_h, cx);
                        });
                    }
                });
            }

            let (move_box, move_app, move_h, move_k) =
                (hitbox.clone(), entity.clone(), handle.clone(), key.clone());
            window.on_mouse_event(move |ev: &MouseMoveEvent, phase, window, cx| {
                if phase != DispatchPhase::Bubble {
                    return;
                }
                let over = metrics.is_some() && move_box.is_hovered(window);
                let left_pressed = ev.pressed_button == Some(MouseButton::Left);
                let y = f32::from(ev.position.y);
                let _ = move_app.update(cx, |this, cx| {
                    this.scrollbar_mouse_move(
                        &move_k,
                        &move_h,
                        over,
                        left_pressed,
                        y,
                        track_top,
                        track_h,
                        cx,
                    );
                });
            });

            let (up_app, up_k) = (entity.clone(), key);
            window.on_mouse_event(move |ev: &MouseUpEvent, phase, _, cx| {
                if phase == DispatchPhase::Bubble && ev.button == MouseButton::Left {
                    let _ = up_app.update(cx, |this, cx| this.scrollbar_mouse_up(&up_k, cx));
                }
            });
        },
    )
    .absolute()
    .top_0()
    .bottom_0()
    .right_0()
    .w(px(hitbox_w))
}

#[cfg(test)]
mod tests {
    use super::{is_user_scroll_delta, scroll_top_from_thumb, scrollbar_visible, thumb_metrics};

    #[test]
    fn thumb_metrics_hides_when_content_fits_and_clamps_proportionally_when_overflowing() {
        assert_eq!(thumb_metrics(0.0, 0.0, 400.0), None);
        assert_eq!(thumb_metrics(0.0, 0.5, 400.0), None);
        assert_eq!(thumb_metrics(0.0, 200.0, 10.0), None);

        // Content is 2x viewport (400 track + 400 max_scroll) -> thumb is half track (200px)
        let (top0, h0) = thumb_metrics(0.0, 400.0, 400.0).expect("overflowing list");
        assert!((top0 - 0.0).abs() < 0.01);
        assert!((h0 - 200.0).abs() < 0.01);

        // Scrolled halfway -> thumb sits centered at 100px
        let (top_mid, _) = thumb_metrics(200.0, 400.0, 400.0).expect("mid scroll");
        assert!((top_mid - 100.0).abs() < 0.01);

        // Scrolled to bottom -> thumb ends flush with track bottom
        let (top_end, h_end) = thumb_metrics(400.0, 400.0, 400.0).expect("bottom scroll");
        assert!((top_end + h_end - 400.0).abs() < 0.01);

        // Very long list clamps thumb height to minimum 28px so it remains easy to grab
        let (_, h_min) = thumb_metrics(0.0, 50_000.0, 400.0).expect("very long list");
        assert!((h_min - 28.0).abs() < 0.01);
    }

    #[test]
    fn scroll_top_from_thumb_round_trips_and_clamps() {
        let track_h = 400.0;
        let max_scroll = 1200.0;
        let (top, thumb_h) = thumb_metrics(450.0, max_scroll, track_h).unwrap();
        let back = scroll_top_from_thumb(top, thumb_h, max_scroll, track_h);
        assert!((back - 450.0).abs() < 0.1);
        assert_eq!(scroll_top_from_thumb(-50.0, thumb_h, max_scroll, track_h), 0.0);
        assert_eq!(
            scroll_top_from_thumb(9999.0, thumb_h, max_scroll, track_h),
            max_scroll
        );
    }

    #[test]
    fn scrollbar_visible_only_on_hover_drag_or_recent_scroll() {
        assert!(!scrollbar_visible(false, false, false, false));
        assert!(scrollbar_visible(true, false, false, false));
        assert!(scrollbar_visible(false, true, false, false));
        assert!(scrollbar_visible(false, false, true, false));
        assert!(scrollbar_visible(false, false, false, true));
    }

    #[test]
    fn user_scroll_delta_suppresses_initial_seed_and_layout_clamps() {
        assert!(!is_user_scroll_delta(false, 0.0, 0.0, 500.0, 1200.0));
        assert!(!is_user_scroll_delta(true, 900.0, 1000.0, 600.0, 600.0));
        assert!(!is_user_scroll_delta(true, 500.0, 1000.0, 500.3, 1000.0));
        assert!(is_user_scroll_delta(true, 500.0, 1000.0, 420.0, 1000.0));
    }
}
