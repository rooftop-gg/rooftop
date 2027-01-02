//! A picture in the viewer.

use gpui::{AnimationExt, AnyElement, Context, MouseButton, ObjectFit, div, prelude::*, px};

use crate::ui::pieces::moving::moving_img;
use crate::{
    i18n::Words,
    ui::{RooftopApp, menu::MenuKind, motion},
};

use super::{compute_viewer_layout, gestures, waiting};

/// The picture where it has been zoomed and dragged, or what to say while it loads.
pub(super) fn render(app: &RooftopApp, w: Words, cx: &mut Context<RooftopApp>) -> AnyElement {
    let Some(file) = app.viewing.file() else { return waiting(w) };
    let key = file.picture_key();
    let whole = app.images.get_remote(&key);
    if whole.is_none() {
        app.fetch_viewed_picture(file);
    }
    // The chat's own picture holds the place, at the same size, until the whole one is here.
    let (Some(picture), Some((nw, nh))) = (whole.or_else(|| app.images.get_remote_chat(&key)), app.viewed_picture_size()) else {
        return waiting(w);
    };
    let (vp_w, vp_h) = app.viewing.window;
    let at = compute_viewer_layout(nw, nh, vp_w, vp_h, app.viewer_zoom, app.viewer_pan_x, app.viewer_pan_y);
    let (draw_w, draw_h) = (at.draw_w.round(), at.draw_h.round());
    let radius = if draw_w <= vp_w && draw_h <= vp_h { px(10.) } else { px(0.) };
    let mime = Some(file.mime.clone()).filter(|m| !m.is_empty());
    gestures::grab(
        div().id("viewer-img-hit").absolute().left(px(at.left.round())).top(px(at.top.round())).w(px(draw_w)).h(px(draw_h)),
        app,
        cx,
    )
    .on_mouse_down(
        MouseButton::Right,
        cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
            cx.stop_propagation();
            this.open_menu_at("viewer-img-ctx", MenuKind::Image { url: key.clone(), mime: mime.clone() }, ev.position, false);
            cx.notify();
        }),
    )
    .child(
        moving_img(("viewer-img", app.viewing.load_gen), picture)
            .w(px(draw_w))
            .h(px(draw_h))
            .rounded(radius)
            .object_fit(ObjectFit::Fill),
    )
    .with_animation(("viewer-img-in", app.viewing.load_gen), motion::anim_modal_card(), |el, d| el.opacity(d))
    .into_any_element()
}
