use std::time::Instant;

use gpui::{
    Animation, Motion, MotionDurationExt, Pixels, ScrollHandle, SpringConfig, StyleTransitions,
    millis, point, px,
};

/// Exact cubic-bezier evaluator matching Chromium/CSS easing curves (`cubic-bezier(x1, y1, x2, y2)`).
#[inline]
pub fn cubic_bezier(x1: f32, y1: f32, x2: f32, y2: f32, x: f32) -> f32 {
    let x = x.clamp(0.0, 1.0);
    if x <= 0.0 {
        return 0.0;
    }
    if x >= 1.0 {
        return 1.0;
    }
    // Solve B_x(t) = x via Newton-Raphson with safe bisection fallback.
    let mut t = x;
    for _ in 0..6 {
        let u = 1.0 - t;
        let bx = 3.0 * u * u * t * x1 + 3.0 * u * t * t * x2 + t * t * t;
        let dbx = 3.0 * u * u * x1 + 6.0 * u * t * (x2 - x1) + 3.0 * t * t * (1.0 - x2);
        let err = bx - x;
        if err.abs() < 1e-5 {
            break;
        }
        if dbx.abs() < 1e-5 {
            break;
        }
        t = (t - err / dbx).clamp(0.0, 1.0);
    }
    let u = 1.0 - t;
    3.0 * u * u * t * y1 + 3.0 * u * t * t * y2 + t * t * t
}

/// Rooftop signature `--ease: cubic-bezier(.22, .9, .24, 1)` (`src/style.css:26`).
#[inline]
pub fn rooftop_ease(t: f32) -> f32 {
    cubic_bezier(0.22, 0.9, 0.24, 1.0, t)
}

/// Rooftop expo-out sheet/toast/modal glide: `cubic-bezier(.22, 1, .36, 1)`.
#[inline]
pub fn sheet_ease(t: f32) -> f32 {
    cubic_bezier(0.22, 1.0, 0.36, 1.0, t)
}

/// Smooth UI motion curve (`120ms` Rooftop ease).
#[inline]
pub fn m_fast() -> Motion {
    millis(120).with_easing(rooftop_ease)
}

/// Standard interactive card/border motion (`150ms` Rooftop ease).
#[inline]
pub fn m_std() -> Motion {
    millis(150).with_easing(rooftop_ease)
}

/// Crisp menu row motion (`95ms` Rooftop ease, `src/app/shell/menus.css`).
#[inline]
pub fn m_menu_item() -> Motion {
    millis(95).with_easing(rooftop_ease)
}

/// Critically damped tactile spring for switches/knobs and subtle physics.
#[inline]
pub fn ui_spring() -> SpringConfig {
    SpringConfig::new(280.0, 28.0, 1.0)
}

/// Reusable `StyleTransitions` presets for interactive GPUI elements.
pub fn tr_btn(tr: StyleTransitions) -> StyleTransitions {
    let m = m_fast();
    tr.bg(m.clone()).border_color(m.clone()).text_color(m)
}

pub fn tr_row(tr: StyleTransitions) -> StyleTransitions {
    let m = m_fast();
    tr.bg(m.clone()).text_color(m.clone()).border_color(m)
}

pub fn tr_menu_row(tr: StyleTransitions) -> StyleTransitions {
    let m = m_menu_item();
    tr.bg(m.clone()).text_color(m)
}

pub fn tr_card(tr: StyleTransitions) -> StyleTransitions {
    let m = m_std();
    tr.bg(m.clone())
        .border_color(m.clone())
        .text_color(m.clone())
        .opacity(m)
}

pub fn tr_switch_track(tr: StyleTransitions) -> StyleTransitions {
    tr.bg(m_std()).border_color(m_std())
}

pub fn tr_switch_knob(tr: StyleTransitions) -> StyleTransitions {
    tr.left(ui_spring()).bg(m_std())
}

pub fn tr_meter(tr: StyleTransitions) -> StyleTransitions {
    tr.w(millis(90).with_easing(rooftop_ease))
}

/// Entrance animation builders matching Electron `@keyframes`.
pub fn anim_msg_in() -> Animation {
    Animation::new(millis(240)).with_easing(rooftop_ease)
}

pub fn anim_menu_in() -> Animation {
    Animation::new(millis(140)).with_easing(rooftop_ease)
}

pub fn anim_modal_backdrop() -> Animation {
    Animation::new(millis(140)).with_easing(rooftop_ease)
}

pub fn anim_modal_card() -> Animation {
    Animation::new(millis(180)).with_easing(sheet_ease)
}

pub fn anim_view_fade() -> Animation {
    Animation::new(millis(150)).with_easing(rooftop_ease)
}

pub fn anim_toast_in() -> Animation {
    Animation::new(millis(220)).with_easing(sheet_ease)
}

pub fn anim_dock_in() -> Animation {
    Animation::new(millis(220)).with_easing(sheet_ease)
}

/// Pictures a second of what moves for as long as it is shown. Each one draws the whole window again, so at the
/// screen's own pace (up to 144 or 240 a second) three small dots keep a processor core busy. At 30, a typing dot
/// moves by less than half a pixel from one picture to the next (2.6 px in 360 ms). Not for what travels far: one would see its steps.
pub const LOOP_FPS: f32 = 30.0;

/// Something that repeats while it is shown, in step with the others, at [`LOOP_FPS`]. Each element animated has a
/// timer of its own: parts that move together are animated as one, or their timers add up.
pub fn anim_loop(period_ms: u64) -> Animation {
    Animation::new(millis(period_ms)).repeat_synced().with_max_fps(LOOP_FPS)
}

pub fn anim_typing_loop() -> Animation {
    anim_loop(1200)
}

pub fn anim_live_pulse() -> Animation {
    anim_loop(1600)
}

pub fn anim_ring_pulse() -> Animation {
    anim_loop(1200)
}

/// Drives the frames of a Soundbox bubble for the whole life of its cue (3.8 s, see
/// `record_active_sound_cue`); the bubble's look comes from [`sound_bubble_state`].
pub fn anim_sound_bubble() -> Animation {
    Animation::new(millis(SOUND_BUBBLE_FRAMES_MS))
}

pub const SOUND_BUBBLE_FRAMES_MS: u64 = 4000;
const SOUND_BUBBLE_IN_MS: f32 = 220.0;
const SOUND_BUBBLE_OUT_MS: f32 = 450.0;
const SOUND_BUBBLE_RISE_PX: f32 = 6.0;
const SOUND_BUBBLE_LEAVE_PX: f32 = 4.0;

/// A Soundbox bubble laid over a seat, `shown_ms` after it appeared and `remaining_ms` before
/// its cue expires: it rises into place while fading in, holds, then drifts up as it fades out.
/// Returns `(opacity, y_offset_px)`, the offset added to the bubble's resting top (negative = up).
pub fn sound_bubble_state(shown_ms: f32, remaining_ms: f32) -> (f32, f32) {
    let entering = (shown_ms.max(0.0) / SOUND_BUBBLE_IN_MS).min(1.0);
    let entering = rooftop_ease(entering);
    let leaving = 1.0 - (remaining_ms.max(0.0) / SOUND_BUBBLE_OUT_MS).min(1.0);
    let opacity = (entering * (1.0 - leaving)).clamp(0.0, 1.0);
    let y = SOUND_BUBBLE_RISE_PX * (1.0 - entering) - SOUND_BUBBLE_LEAVE_PX * leaving;
    (opacity, y)
}

/// Evaluate one typing dot (`index` in `0..3`) given normalized loop phase `t` in `0.0..1.0`.
/// Matches `@keyframes typingBounce` (`1.2s` loop, `0.18s` stagger -> `0.15` phase offset):
/// `0%, 60%, 100% { opacity: 0.35; y: 0 } 30% { opacity: 1.0; y: -2.5px }`.
#[inline]
pub fn typing_dot_state(phase: f32, index: usize) -> (f32, f32) {
    let p = (phase - (index as f32) * 0.15).rem_euclid(1.0);
    let bump = if p < 0.30 {
        let u = p / 0.30;
        // Smooth ease-in-out rise
        0.5 - 0.5 * (u * std::f32::consts::PI).cos()
    } else if p < 0.60 {
        let u = (p - 0.30) / 0.30;
        0.5 + 0.5 * (u * std::f32::consts::PI).cos()
    } else {
        0.0
    };
    let opacity = 0.35 + 0.65 * bump;
    let lift_px = 2.6 * bump;
    (opacity, lift_px)
}

/// Smooth sine pulse in `min..=max` given linear loop phase `t` in `0.0..1.0`.
#[inline]
pub fn pulse_wave(phase: f32, min: f32, max: f32) -> f32 {
    let s = 0.5 - 0.5 * (phase * std::f32::consts::TAU).cos();
    min + (max - min) * s
}

/// 120fps exponential smooth scroll interpolator for mouse-wheel detents & animated section jumps.
#[derive(Default)]
pub struct SmoothScroll {
    target_y: Option<f32>,
    last_tick: Option<Instant>,
}

impl SmoothScroll {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&mut self) {
        self.target_y = None;
        self.last_tick = None;
    }

    /// Accumulate a discrete mouse-wheel pixel delta (`delta_y > 0` scrolls UP toward 0,
    /// `delta_y < 0` scrolls DOWN toward `-max_y`) and return the new target Y offset.
    pub fn add_wheel_delta(&mut self, handle: &ScrollHandle, delta_y: Pixels) -> f32 {
        let cur = f32::from(handle.offset().y);
        let max_y = f32::from(handle.max_offset().y).max(0.0);
        let base = self.target_y.unwrap_or(cur);
        // Slightly boost standard 3-line mouse wheel step to feel responsive like Chromium (~1.15x).
        let next = (base + f32::from(delta_y) * 1.15).clamp(-max_y, 0.0);
        self.target_y = Some(next);
        self.last_tick = Some(Instant::now());
        next
    }

    /// Step interpolation during `render()`; returns `true` while still gliding so the caller
    /// can schedule the next VSync frame via `window.on_next_frame(...)`.
    pub fn step(&mut self, handle: &ScrollHandle) -> bool {
        let Some(target) = self.target_y else {
            return false;
        };
        let max_y = f32::from(handle.max_offset().y).max(0.0);
        let clamped_target = target.clamp(-max_y, 0.0);
        let cur_pt = handle.offset();
        let cur = f32::from(cur_pt.y);
        let diff = clamped_target - cur;

        if diff.abs() < 0.45 {
            handle.set_offset(point(cur_pt.x, px(clamped_target)));
            self.target_y = None;
            self.last_tick = None;
            return false;
        }

        let now = Instant::now();
        let dt = self
            .last_tick
            .map(|t| now.duration_since(t).as_secs_f32())
            .unwrap_or(1.0 / 60.0)
            .clamp(0.001, 0.05);
        // Exponential decay lambda=18 -> ~95% settled in ~165ms, silky at 60Hz/120Hz/144Hz.
        let alpha = 1.0 - (-18.0_f32 * dt).exp();
        let next = cur + diff * alpha;
        handle.set_offset(point(cur_pt.x, px(next)));
        self.target_y = Some(clamped_target);
        self.last_tick = Some(now);
        true
    }
}

/// The same glide for a `gpui::ListState` (the chat thread). A list knows the height of the rows
/// it has measured only, so the glide keeps the distance still to go, not a target offset: rows
/// measured on the way do not move the goal.
#[derive(Default)]
pub struct Glide {
    left: f32,
    last_tick: Option<Instant>,
}

impl Glide {
    pub fn cancel(&mut self) {
        self.left = 0.0;
        self.last_tick = None;
    }

    /// Adds a mouse-wheel step (`delta_y > 0` toward the top) and returns the distance still to go,
    /// positive toward the end.
    pub fn add_wheel_delta(&mut self, delta_y: Pixels) -> f32 {
        self.left -= f32::from(delta_y) * 1.15;
        self.last_tick = Some(Instant::now());
        self.left
    }

    /// Glides `by` pixels, positive toward the end.
    pub fn glide_by(&mut self, by: f32) {
        self.left = by;
        self.last_tick = Some(Instant::now());
    }

    /// One frame of the glide, never past the rows measured `above` and `below` the view; returns
    /// `true` while still moving.
    pub fn step(&mut self, list: &gpui::ListState, above: f32, below: f32) -> bool {
        if self.left == 0.0 {
            return false;
        }
        if (self.left < 0.0 && above <= 0.5) || (self.left > 0.0 && below <= 0.5) {
            self.cancel();
            return false;
        }
        let now = Instant::now();
        let dt = self
            .last_tick
            .map(|t| now.duration_since(t).as_secs_f32())
            .unwrap_or(1.0 / 60.0)
            .clamp(0.001, 0.05);
        let alpha = 1.0 - (-18.0_f32 * dt).exp();
        let by = if self.left.abs() < 0.45 { self.left } else { self.left * alpha };
        let by = by.clamp(-above, below);
        // From the measured top, not `scroll_by`: a list resting at its end keeps no position to add to.
        list.set_offset_from_scrollbar(point(px(0.), px(-(above + by))));
        self.left -= by;
        self.last_tick = Some(now);
        if self.left.abs() < 0.45 {
            self.cancel();
            return false;
        }
        true
    }
}

/// A scrollbar's thumb in a track `track_h` tall over `max` pixels of scroll, `above` of them already passed:
/// its top in the track and its height, or `None` while everything fits. The thumb is the view's share of the
/// whole (Windows and macOS scrollbars), never under 28 px: a 2 px thumb on a year of messages could not be
/// taken (Fitts).
pub fn scroll_thumb(track_h: f32, max: f32, above: f32) -> Option<(f32, f32)> {
    if track_h <= 0.0 || max <= 1.0 {
        return None;
    }
    let thumb_h = (track_h * track_h / (track_h + max)).clamp(28.0_f32.min(track_h), track_h);
    Some((above.clamp(0.0, max) / max * (track_h - thumb_h), thumb_h))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_thread_scrollbar_thumb_is_the_views_share_and_never_too_small_to_take() {
        // Everything fits: no scrollbar.
        assert_eq!(scroll_thumb(600.0, 0.0, 0.0), None);
        // Two screens of thread: half the track, at the top, then at the bottom.
        assert_eq!(scroll_thumb(600.0, 600.0, 0.0), Some((0.0, 300.0)));
        assert_eq!(scroll_thumb(600.0, 600.0, 600.0), Some((300.0, 300.0)));
        // A year of messages: the thumb stays 28 px, and still travels the whole track.
        let (top, h) = scroll_thumb(600.0, 2_000_000.0, 2_000_000.0).unwrap();
        assert_eq!(h, 28.0);
        assert_eq!(top, 572.0);
        // A scroll reported past the ends stays on the track.
        assert_eq!(scroll_thumb(600.0, 600.0, 900.0), Some((300.0, 300.0)));
        assert_eq!(scroll_thumb(600.0, 600.0, -50.0), Some((0.0, 300.0)));
    }

    #[test]
    fn rooftop_and_sheet_curves_are_monotonic_and_normalized() {
        assert_eq!(rooftop_ease(0.0), 0.0);
        assert_eq!(rooftop_ease(1.0), 1.0);
        assert_eq!(sheet_ease(0.0), 0.0);
        assert_eq!(sheet_ease(1.0), 1.0);
        // Fast ease-out launch: at t=0.25 progress should already exceed 0.5
        assert!(rooftop_ease(0.25) > 0.55);
        assert!(sheet_ease(0.25) > 0.55);
        let mut prev = 0.0_f32;
        for i in 1..=20 {
            let cur = rooftop_ease(i as f32 / 20.0);
            assert!(cur >= prev);
            prev = cur;
        }
    }

    #[test]
    fn typing_dots_stagger_cleanly() {
        let (op0, lift0) = typing_dot_state(0.30, 0);
        let (op1, lift1) = typing_dot_state(0.30, 1);
        assert!((op0 - 1.0).abs() < 1e-3);
        assert!(lift0 > 2.5);
        assert!(op1 < op0 && lift1 < lift0);
    }

    #[test]
    fn sound_bubble_fades_in_holds_and_fades_out() {
        // Appears from below, transparent.
        let (op, y) = sound_bubble_state(0.0, 3800.0);
        assert_eq!(op, 0.0);
        assert!((y - SOUND_BUBBLE_RISE_PX).abs() < 1e-3);
        // Settled and fully visible in the middle of its life.
        let (op, y) = sound_bubble_state(1500.0, 2300.0);
        assert!((op - 1.0).abs() < 1e-3);
        assert!(y.abs() < 1e-3);
        // Halfway through leaving: half visible, drifting up.
        let (op, y) = sound_bubble_state(3575.0, 225.0);
        assert!((op - 0.5).abs() < 1e-2);
        assert!(y < 0.0);
        // Gone when the cue expires, and stays gone past it.
        assert_eq!(sound_bubble_state(3800.0, 0.0).0, 0.0);
        assert_eq!(sound_bubble_state(5000.0, -10.0).0, 0.0);
        // A cue shorter than both fades never goes above what both fades allow.
        let (op, _) = sound_bubble_state(100.0, 100.0);
        assert!(op < 0.5);
    }
}
