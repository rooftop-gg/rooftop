//! The mouse in the viewer: zooming, dragging, closing.

use gpui::{Context, CursorStyle, Div, MouseButton, ScrollDelta, Stateful, prelude::*};

use crate::ui::{RooftopApp, ViewKind, ViewerDrag};

/// How far a press moves before it is a drag.
const DRAG_PX: f32 = 4.;
/// The zoom of a double click.
const NEAR: f32 = 2.5;

/// What the wheel or two fingers on a trackpad do.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Wheel {
    Zoom(f32),
    Pan(f32, f32),
}

/// `notches`: a mouse wheel, against a trackpad. Ctrl or Cmd always zooms. A picture at rest zooms; zoomed, a wheel goes
/// on zooming and two fingers move it. A PDF scrolls.
pub(super) fn wheel(kind: ViewKind, zoomed: bool, notches: bool, (dx, dy): (f32, f32), zoom_key: bool, shift: bool) -> Option<Wheel> {
    if kind == ViewKind::Video || (kind == ViewKind::Text && zoom_key) {
        return None;
    }
    let sideways = shift && dx.abs() < 0.1;
    let zooms = zoom_key || (kind == ViewKind::Image && (!zoomed || notches) && !shift);
    if zooms {
        // One notch is some 20 px: a tenth more, or less.
        return (dy.abs() > 0.1).then(|| Wheel::Zoom((dy * if notches { 0.005 } else { 0.0035 }).clamp(-0.5, 0.5).exp()));
    }
    // Three lines a notch, as everywhere on a computer.
    let by = if notches { 3. } else { 1. };
    Some(if sideways { Wheel::Pan(dy * by, 0.) } else { Wheel::Pan(dx * by, dy * by) })
}

/// Whether what was pressed and let go closes the viewer: a click on the dark, never the end of a drag.
pub(super) fn closes(drag: ViewerDrag) -> bool {
    drag.on_dark && !drag.moved
}

fn press(this: &mut RooftopApp, ev: &gpui::MouseDownEvent, on_dark: bool) {
    this.viewer_drag = Some(ViewerDrag {
        start_x: ev.position.x.into(),
        start_y: ev.position.y.into(),
        orig_pan_x: this.viewer_pan_x,
        orig_pan_y: this.viewer_pan_y,
        moved: false,
        on_dark,
    });
}

/// What lies behind, over the whole window: a click on it closes, the wheel and the drags are heard there.
pub(super) fn backdrop(el: Stateful<Div>, app: &RooftopApp, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    let dragging = app.viewer_drag.is_some_and(|d| d.moved) && app.viewer_zoom > 1.001;
    el.absolute()
        .inset_0()
        .occlude()
        .overflow_hidden()
        .cursor(if dragging { CursorStyle::ClosedHand } else { CursorStyle::Arrow })
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                press(this, ev, true);
            }),
        )
        .on_mouse_move(cx.listener(|this, ev: &gpui::MouseMoveEvent, _, cx| {
            let asleep = this.viewing.stirred.is_none_or(|at| at.elapsed() >= super::REST);
            this.viewing.stirred = Some(std::time::Instant::now());
            if asleep && this.video_viewer_os_fullscreen {
                cx.notify();
            }
            if this.viewing.thumb_held.is_some() {
                if ev.pressed_button == Some(MouseButton::Left) {
                    super::scrollbar::drag(this, ev.position.y.into(), cx);
                } else {
                    this.viewing.thumb_held = None;
                    cx.notify();
                }
                return;
            }
            let Some(mut drag) = this.viewer_drag else { return };
            if ev.pressed_button != Some(MouseButton::Left) {
                this.viewer_drag = None;
                cx.notify();
                return;
            }
            let (dx, dy) = (f32::from(ev.position.x) - drag.start_x, f32::from(ev.position.y) - drag.start_y);
            drag.moved |= dx.hypot(dy) >= DRAG_PX;
            this.viewer_drag = Some(drag);
            if drag.moved && this.viewer_zoom > 1.001 {
                this.viewer_pan_to(drag.orig_pan_x + dx, drag.orig_pan_y + dy, cx);
            }
        }))
        .on_mouse_up(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.viewing.thumb_held = None;
                if this.viewer_drag.take().is_some_and(closes) {
                    this.close_active_modal(cx);
                }
                cx.notify();
            }),
        )
        .on_mouse_up_out(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                if this.viewer_drag.take().is_some() | this.viewing.thumb_held.take().is_some() {
                    cx.notify();
                }
            }),
        )
        .on_scroll_wheel(cx.listener(|this, ev: &gpui::ScrollWheelEvent, window, cx| {
            cx.stop_propagation();
            let Some(kind) = this.viewing.kind() else { return };
            let delta = ev.delta.pixel_delta(window.line_height());
            let notches = matches!(ev.delta, ScrollDelta::Lines(_));
            let zoom_key = ev.modifiers.control || ev.modifiers.platform;
            let moved = (f32::from(delta.x), f32::from(delta.y));
            match wheel(kind, this.viewer_zoom > 1.001, notches, moved, zoom_key, ev.modifiers.shift) {
                Some(Wheel::Zoom(by)) => {
                    let at = (ev.position.x.into(), ev.position.y.into());
                    this.viewer_zoom_to(this.viewer_zoom * by, Some(at), cx);
                }
                Some(Wheel::Pan(0., dy)) if notches => this.viewer_glide_by(-dy, cx),
                Some(Wheel::Pan(dx, dy)) => {
                    this.viewing.glide = 0.0;
                    this.viewer_pan_by(dx, dy, cx);
                }
                None => {}
            }
        }))
}

/// The picture or the page itself: a press starts a drag, a double click zooms there or comes back.
pub(super) fn grab(el: Stateful<Div>, app: &RooftopApp, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    el.cursor(if app.viewer_zoom <= 1.001 {
        CursorStyle::Arrow
    } else if app.viewer_drag.is_some() {
        CursorStyle::ClosedHand
    } else {
        CursorStyle::OpenHand
    })
    .on_mouse_down(
        MouseButton::Left,
        cx.listener(|this, ev: &gpui::MouseDownEvent, _, cx| {
            cx.stop_propagation();
            press(this, ev, false);
            if ev.click_count == 2 {
                this.viewer_drag = None;
                let to = if this.viewer_zoom > 1.001 { 1.0 } else { NEAR };
                this.viewer_zoom_to(to, Some((ev.position.x.into(), ev.position.y.into())), cx);
            }
            cx.notify();
        }),
    )
}

/// A bar over the picture: pressing it neither closes the window nor drags the picture.
pub(super) fn keep_open(el: Stateful<Div>, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    el.on_mouse_down(
        MouseButton::Left,
        cx.listener(|this, _, _, cx| {
            cx.stop_propagation();
            this.viewer_drag = None;
        }),
    )
    .on_mouse_up(
        MouseButton::Left,
        cx.listener(|this, _, _, cx| {
            cx.stop_propagation();
            if this.viewer_drag.take().is_some() {
                cx.notify();
            }
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_wheel_zooms_a_picture_and_scrolls_a_pdf() {
        use ViewKind::{Image, Pdf, Text, Video};
        let up = (0., 20.);
        assert!(matches!(wheel(Image, false, true, up, false, false), Some(Wheel::Zoom(by)) if by > 1.05));
        assert!(matches!(wheel(Image, true, true, (0., -20.), false, false), Some(Wheel::Zoom(by)) if by < 0.95));
        // Two fingers move a zoomed picture; with Ctrl (or a pinch) they zoom.
        assert_eq!(wheel(Image, true, false, (5., 20.), false, false), Some(Wheel::Pan(5., 20.)));
        assert!(matches!(wheel(Image, true, false, up, true, false), Some(Wheel::Zoom(by)) if by > 1.));
        assert_eq!(wheel(Pdf, false, false, up, false, false), Some(Wheel::Pan(0., 20.)));
        assert!(matches!(wheel(Pdf, false, true, up, true, false), Some(Wheel::Zoom(by)) if by > 1.));
        assert_eq!(wheel(Pdf, true, false, up, false, true), Some(Wheel::Pan(20., 0.)));
        assert_eq!(wheel(Text, false, true, up, false, false), Some(Wheel::Pan(0., 60.)));
        assert_eq!(wheel(Text, false, true, up, true, false), None);
        assert_eq!(wheel(Video, false, true, up, false, false), None);
    }

    #[test]
    fn only_a_click_on_the_dark_closes() {
        let press = |on_dark, moved| ViewerDrag { start_x: 0., start_y: 0., orig_pan_x: 0., orig_pan_y: 0., moved, on_dark };
        assert!(closes(press(true, false)));
        assert!(!closes(press(true, true)), "the end of a drag");
        assert!(!closes(press(false, false)), "a click on the picture");
    }
}
