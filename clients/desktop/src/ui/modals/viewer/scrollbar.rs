//! The scrollbar of a PDF or a text in the viewer.

use gpui::{Context, HitboxBehavior, IntoElement, MouseButton, Stateful, prelude::*, px};

use crate::{
    theme::ThemeTokens,
    ui::{RooftopApp, ViewKind, motion::scroll_thumb},
};

use super::TOP;

const FOOT: f32 = 24.;

fn track(app: &RooftopApp) -> f32 {
    app.viewing.window.1 - TOP - FOOT
}

pub(super) fn render(app: &RooftopApp, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<Stateful<gpui::Div>> {
    if !matches!(app.viewing.kind(), Some(ViewKind::Pdf | ViewKind::Text)) {
        return None;
    }
    let (above, max) = app.viewer_scroll()?;
    let (top, height) = scroll_thumb(track(app), max, above)?;
    let held = app.viewing.thumb_held.is_some();
    let (rest, lit) = (t.ca(t.t2, 0x8C), t.ca(t.t1, 0xE6));
    Some(
        gpui::div()
            .id("viewer-scrollbar")
            .group("viewer-scrollbar")
            .absolute()
            .top(px(TOP))
            .right(px(4.))
            .w(px(16.))
            .h(px(track(app)))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.viewer_drag = None;
                    let at = f32::from(ev.position.y) - TOP;
                    // Taken where it is; pressed elsewhere on the track, it comes under the pointer.
                    let on_thumb = (top..=top + height).contains(&at);
                    this.viewing.thumb_held = Some(if on_thumb { at - top } else { height * 0.5 });
                    drag(this, ev.position.y.into(), cx);
                }),
            )
            .child(
                gpui::div()
                    .absolute()
                    .right(px(4.))
                    .top(px(top))
                    .w(px(6.))
                    .h(px(height))
                    .rounded_full()
                    .bg(if held { lit } else { rest })
                    .group_hover("viewer-scrollbar", |s| s.bg(lit)),
            ),
    )
}

/// The held thumb follows the pointer.
pub(super) fn drag(app: &mut RooftopApp, y: f32, cx: &mut Context<RooftopApp>) {
    let (Some(grab), Some((above, max))) = (app.viewing.thumb_held, app.viewer_scroll()) else { return };
    let track = track(app);
    let Some((_, height)) = scroll_thumb(track, max, above) else { return };
    app.viewer_scroll_to((y - TOP - grab).clamp(0., track - height) / (track - height).max(1.) * max, cx);
}

/// Takes the mouse wheel before the list of a text does: the viewer glides, the list jumps. A trackpad is left to it.
pub(super) fn wheel_catcher(app: gpui::WeakEntity<RooftopApp>) -> impl IntoElement {
    gpui::canvas(
        |bounds, window, _| window.insert_hitbox(bounds, HitboxBehavior::Normal),
        move |_, hitbox, window, _| {
            window.on_mouse_event(move |ev: &gpui::ScrollWheelEvent, phase, window, cx| {
                if phase == gpui::DispatchPhase::Capture && !ev.delta.precise() && hitbox.should_handle_scroll(window) {
                    cx.stop_propagation();
                    let by = f32::from(ev.delta.pixel_delta(window.line_height()).y) * 3.;
                    let _ = app.update(cx, |this, cx| this.viewer_glide_by(-by, cx));
                }
            });
        },
    )
    .absolute()
    .inset_0()
}
