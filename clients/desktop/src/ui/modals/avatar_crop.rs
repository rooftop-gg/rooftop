//! Framing a picture, one's own or the server's.

use gpui::{
    AnyElement, Context, Div, FontWeight, InteractiveElement, MouseButton, Stateful, div, img, prelude::*, px, rgba,
};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{AvatarCropState, AvatarCropTarget, RooftopApp},
};
use crate::ui::menu::draggable_range_hits;
use crate::ui::pieces::settings::{slider, slider_knob, step};
use crate::ui::pieces::button::{Kind, icon_button, on_fill, text_button};

/// Framing one's own photo: a step of the profile card, the picture beside what is done with it.
pub(in crate::ui) fn render_profile_crop(app: &RooftopApp, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let w = Words::new(app.store.lang);
    let Some(crop) = app.avatar_crop.clone() else { return div().into_any_element() };
    let banner = crop.target == AvatarCropTarget::ProfileBanner;
    follow_drag(step("profile-crop", t), 1., cx)
        .flex()
        .flex_wrap()
        .gap_5()
        .child(stage(&crop, AvatarCropState::VIEW_SIZE, t, cx))
        .child(
            div()
                .flex_1()
                .min_w(px(270.))
                .flex()
                .flex_col()
                .gap_4()
                .child(
                    div()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(div().text_sm().font_weight(FontWeight::BOLD).text_color(t.c(t.t1)).child(if banner { w.t("Recadrer la bannière", "Crop banner") } else { w.t("Recadrer ta photo", "Crop your photo") }))
                        .child(div().text_xs().text_color(t.c(t.t3)).child(w.t(
                            "Glisse l'image pour la centrer, molette pour zoomer.",
                            "Drag the image to center it, scroll to zoom.",
                        ))),
                )
                .when(!banner, |el| el.child(mini(&crop, app.display_name(), w, t)))
                .child(zoom_row(&crop, w, t, cx))
                .child(actions(&crop, w.t("Autre image", "Other image"), w, t, cx)),
        )
        .into_any_element()
}

/// Framing the server's logo or its banner: a step of the server's settings, back to « Général » once done.
pub(super) fn render_server_crop(app: &mut RooftopApp, narrow: bool, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> AnyElement {
    let w = Words::new(app.store.lang);
    let banner = app.avatar_crop.as_ref().is_some_and(|c| matches!(c.target, AvatarCropTarget::ServerBanner { .. }));
    let head = div()
        .flex()
        .flex_col()
        .items_start()
        .gap(px(2.))
        .child(
            div()
                .id("avcrop-back")
                .role(gpui::Role::Button)
                .aria_label(w.t("Retour à Général", "Back to Overview"))
                .h(px(30.))
                .px(px(8.))
                .ml(px(-8.))
                .mb(px(6.))
                .rounded(px(8.))
                .hover(|s| s.bg(t.c(t.s2)))
                .flex()
                .items_center()
                .gap(px(6.))
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| this.close_avatar_crop(cx)))
                .child(icon("arrow-left", 14., t.c(t.t2)))
                .child(w.t("Retour à Général", "Back to Overview")),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(16.))
                .font_weight(FontWeight::BOLD)
                .text_color(t.c(t.t1))
                .child(if banner { w.t("Recadrer la bannière", "Frame server banner") } else { w.t("Recadrer le logo", "Frame server icon") }),
        )
        .child(div().text_xs().text_color(t.c(t.t3)).child(if banner {
            w.t("Glisse la bannière et zoome avec la molette.", "Drag the banner and scroll to zoom.")
        } else {
            w.t("Glisse l'image pour centrer le logo, molette pour zoomer.", "Drag to frame the logo, scroll wheel to zoom.")
        }));
    // There is room for a banner twice as wide as a logo.
    let shown = if banner && !narrow { AvatarCropState::VIEW_SIZE * 2. } else { AvatarCropState::VIEW_SIZE };
    match framing(app, shown, head, t, cx) {
        Some(frame) => frame.id("server-crop").flex_1().min_h_0().overflow_y_scroll().px(px(24.)).py(px(16.)).into_any_element(),
        None => div().into_any_element(),
    }
}

/// What both have: the picture to drag, `shown` px wide, its zoom, and what to do with it.
fn framing(app: &RooftopApp, shown: f32, head: Div, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Option<Div> {
    let w = Words::new(app.store.lang);
    let crop = app.avatar_crop.clone()?;
    let banner = matches!(crop.target, AvatarCropTarget::ServerBanner { .. });
    let is_server_icon = matches!(crop.target, AvatarCropTarget::ServerIcon { .. });
    let me_name = if is_server_icon {
        app.server_info
            .as_ref()
            .map(|i| i.name.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Rooftop".to_string())
    } else {
        app.display_name()
    };

    Some(
        follow_drag(div(), AvatarCropState::VIEW_SIZE / shown, cx)
            .flex()
            .flex_col()
            .gap_4()
            .child(head)
            .child(
                div()
                    .w_full()
                    .py_2()
                    .rounded(px(14.))
                    .bg(t.c(t.s0))
                    .border_1()
                    .border_color(t.c(t.border_subtle))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap_3()
                    .child(stage(&crop, shown, t, cx))
                    .when(!banner, |el| el.child(mini(&crop, me_name, w, t))),
            )
            .child(zoom_row(&crop, w, t, cx))
            .child(actions(&crop, w.t("Changer", "Change"), w, t, cx)),
    )
}

/// Moves the picture with the mouse until the button is let go; `per_px` is how far one pixel takes it.
fn follow_drag<E: InteractiveElement>(el: E, per_px: f32, cx: &mut Context<RooftopApp>) -> E {
    el.on_mouse_move(cx.listener(move |this, ev: &gpui::MouseMoveEvent, _, cx| {
        if let Some(c) = this.avatar_crop.as_mut() {
            if let Some((start_pt, start_x, start_y)) = c.drag_start {
                let dx: f32 = (ev.position.x - start_pt.x).into();
                let dy: f32 = (ev.position.y - start_pt.y).into();
                c.pan_x = start_x + dx * per_px;
                c.pan_y = start_y + dy * per_px;
                c.clamp_pan();
                cx.notify();
            }
        }
    }))
    .on_mouse_up(MouseButton::Left, cx.listener(|this, _, _, cx| let_go(this, cx)))
    .on_mouse_up_out(MouseButton::Left, cx.listener(|this, _, _, cx| let_go(this, cx)))
}

fn let_go(this: &mut RooftopApp, cx: &mut Context<RooftopApp>) {
    if this.avatar_crop.as_mut().is_some_and(|c| c.drag_start.take().is_some()) {
        cx.notify();
    }
}

/// Another picture, none, or this one.
fn actions(crop: &AvatarCropState, other: &'static str, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let target = crop.target.clone();
    div()
        .flex()
        .items_center()
        .justify_between()
        .gap_2()
        .child(
            text_button("avcrop-repick", Kind::Quiet, other, t)
                .h(px(34.))
                .rounded(px(9.))
                .border_1()
                .border_color(t.c(t.border))
                .on_click(cx.listener(move |this, _, _, cx| match target {
                    AvatarCropTarget::ServerBanner { .. } => this.upload_server_banner(),
                    AvatarCropTarget::ServerIcon { .. } => this.upload_server_icon(cx),
                    AvatarCropTarget::ProfileBanner => this.start_image_crop_picker(AvatarCropTarget::ProfileBanner),
                    AvatarCropTarget::Profile => this.upload_avatar_photo(cx),
                })),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(
                    text_button("avcrop-cancel", Kind::Quiet, w.t("Annuler", "Cancel"), t)
                        .h(px(34.))
                        .rounded(px(9.))
                        .border_1()
                        .border_color(t.c(t.border))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.close_avatar_crop(cx);
                        })),
                )
                .child(
                    div()
                        .id("avcrop-apply")
                        .role(gpui::Role::Button)
                        .aria_label(if crop.uploading {
                        w.t("Envoi…", "Saving…")
                    } else {
                        w.t("Appliquer", "Apply")
                    })
                        .h(px(34.))
                        .px_4()
                        .rounded(px(9.))
                        .bg(t.c(t.accent))
                        .opacity(if crop.uploading { 0.6 } else { 1.0 })
                        .hover(|s| s.bg(t.c(t.main_hover)))
                        .flex()
                        .items_center()
                        .text_xs()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.accent_ink))
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.confirm_avatar_crop(cx);
                        }))
                        .child(if crop.uploading {
                            w.t("Envoi…", "Saving…")
                        } else {
                            w.t("Appliquer", "Apply")
                        }),
                ),
        )
}

/// The picture to drag, in the frame it will be kept in.
fn stage(crop: &AvatarCropState, view: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Stateful<Div> {
    let (disp_w, disp_h, left, top) = crop.layout(view);
    let dragging = crop.drag_start.is_some();
    let is_server_icon = matches!(crop.target, AvatarCropTarget::ServerIcon { .. });
    let own = crop.target == AvatarCropTarget::Profile;
    // Match the exported frame.
    div()
        .id("avcrop-stage")
        .relative()
        .w(px(view))
        .h(px(crop.view_height(view)))
        .when(is_server_icon, |el| el.rounded(px(56.)))
        .when(own, |el| el.rounded(px(12.)))
        .overflow_hidden()
        .bg(t.c(t.s2))
        .when(!own, |el| el.border_2().border_color(if dragging { t.c(t.accent) } else { t.ca(t.accent, 0x99) }))
        .cursor(if dragging {
            gpui::CursorStyle::ClosedHand
        } else {
            gpui::CursorStyle::OpenHand
        })
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                if let Some(c) = this.avatar_crop.as_mut() {
                    c.drag_start = Some((ev.position, c.pan_x, c.pan_y));
                    cx.notify();
                }
            }),
        )
        .on_scroll_wheel(cx.listener(|this, ev: &gpui::ScrollWheelEvent, _, cx| {
            cx.stop_propagation();
            let dy: f32 = ev.delta.pixel_delta(px(24.)).y.into();
            if let Some(c) = this.avatar_crop.as_mut() {
                let factor = if dy > 0.0 { 1.12 } else if dy < 0.0 { 1.0 / 1.12 } else { 1.0 };
                c.zoom *= factor;
                c.clamp_pan();
                cx.notify();
            }
        }))
        .child(
            div()
                .absolute()
                .left(px(left))
                .top(px(top))
                .w(px(disp_w))
                .h(px(disp_h))
                .child(img(crop.preview.clone()).size_full()),
        )
        .when(own, |el| {
            el.child(around(view, rgba(0x0000008C))) // design-ok: the shade over a photo, on every theme
                .child(div().absolute().inset_0().rounded_full().border_2().border_color(if dragging { t.c(t.accent) } else { on_fill() }))
        })
}

/// Covers what is outside the circle of a square of that side: a picture is only cut square.
fn around(side: f32, colour: gpui::Rgba) -> Div {
    let thick = (side * 0.21).ceil() + 1.;
    div().absolute().left(px(-thick)).top(px(-thick)).size(px(side + 2. * thick)).rounded_full().border(px(thick)).border_color(colour)
}

/// How it will look in a room and in the chat.
fn mini(crop: &AvatarCropState, name: String, w: Words, t: ThemeTokens) -> Div {
    let mini_view = 48.0_f32;
    let (mini_w, mini_h, mini_left, mini_top) = crop.layout(mini_view);
    let is_server_icon = matches!(crop.target, AvatarCropTarget::ServerIcon { .. });
    div()
        .flex()
        .items_center()
        .gap_2()
        .px_3()
        .py(px(6.))
        .rounded_full()
        .self_start()
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.c(t.border))
        .child(
            div()
                .relative()
                .w(px(mini_view))
                .h(px(mini_view))
                .when(is_server_icon, |el| el.rounded(px(14.)))
                .when(!is_server_icon, |el| el.rounded_full())
                .overflow_hidden()
                .bg(t.c(t.s3))
                .child(
                    div()
                        .absolute()
                        .left(px(mini_left))
                        .top(px(mini_top))
                        .w(px(mini_w))
                        .h(px(mini_h))
                        .child(img(crop.preview.clone()).size_full()),
                )
                .when(!is_server_icon, |el| el.child(around(mini_view, t.c(t.s2)))),
        )
        .when(is_server_icon, |row| {
            let rail_sz = 36.0_f32;
            let (rw, rh, rl, rt) = crop.layout(rail_sz);
            row.child(
                div()
                    .relative()
                    .w(px(rail_sz))
                    .h(px(rail_sz))
                    .rounded_full()
                    .overflow_hidden()
                    .bg(t.c(t.s3))
                    .child(
                        div()
                            .absolute()
                            .left(px(rl))
                            .top(px(rt))
                            .w(px(rw))
                            .h(px(rh))
                            .child(img(crop.preview.clone()).size_full()),
                    ),
            )
        })
        .child(
            div()
                .flex()
                .flex_col()
                .child(
                    div()
                        .text_xs()
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(name),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(if is_server_icon {
                            w.t("Aperçu barre latérale & invitations", "Sidebar & invite preview")
                        } else {
                            w.t("Aperçu en vocal et dans le chat", "Preview in voice and chat")
                        }),
                ),
        )
}

fn zoom_row(crop: &AvatarCropState, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let nudge = |id: &'static str, sign: &'static str, name: &'static str, by: f32, cx: &mut Context<RooftopApp>| {
        icon_button(id, 26., icon(sign, 14., t.c(t.t2)), t.c(t.s2)).role(gpui::Role::Button).aria_label(name).on_click(
            cx.listener(move |this, _, _, cx| {
                if let Some(c) = this.avatar_crop.as_mut() {
                    c.zoom += by;
                    c.clamp_pan();
                    cx.notify();
                }
            }),
        )
    };
    let filled = ((crop.zoom - 1.) / 2.5).clamp(0., 1.);
    let hits = draggable_range_hits("avcrop-zoom", 50, 1., 3.5, |this, zoom| {
        if let Some(c) = this.avatar_crop.as_mut() {
            c.zoom = zoom;
            c.clamp_pan();
        }
    }, cx);
    div()
        .flex()
        .items_center()
        .gap_2()
        .child(nudge("avcrop-zoom-out", "minus", w.t("Dézoomer", "Zoom out"), -0.25, cx))
        .child(slider(170., filled, t).child(slider_knob((filled - 0.04).clamp(0., 0.92))).child(hits))
        .child(nudge("avcrop-zoom-in", "plus", w.t("Zoomer", "Zoom in"), 0.25, cx))
        .child(
            text_button("avcrop-reset", Kind::Quiet, w.t("Recentrer", "Recenter"), t).on_click(cx.listener(
                |this, _, _, cx| {
                    if let Some(c) = this.avatar_crop.as_mut() {
                        c.zoom = 1.0;
                        c.pan_x = 0.0;
                        c.pan_y = 0.0;
                        cx.notify();
                    }
                },
            )),
        )
}
