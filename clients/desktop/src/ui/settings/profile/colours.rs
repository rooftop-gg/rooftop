//! The colour of the card and of the name: the ready-made ones, and any other.

use gpui::{Context, Div, MouseButton, SharedString, Stateful, div, prelude::*, px, rgb};

use crate::{
    assets::icon,
    i18n::Words,
    theme::{BannerAmbiance, ThemeTokens},
    ui::RooftopApp,
};

/// The ready-made colours.
pub(super) fn swatches(kept: BannerAmbiance, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let mut swatch_rows = div().flex().flex_col().gap_2();
    for row in BannerAmbiance::COLORS.chunks(6) {
        let mut line = div().flex().gap_2();
        for &code in row {
            let amb = BannerAmbiance(code);
            let g = amb.gradient();
            let active = kept == amb;
            line = line.child(
                div()
                    .id(SharedString::from(format!("amb-{code:06X}")))
                    .flex_1()
                    .h(px(30.))
                    .rounded(px(8.))
                    .bg(gpui::linear_gradient(
                        135.,
                        gpui::linear_color_stop(rgb(g.mid), 0.0),
                        gpui::linear_color_stop(rgb(g.bottom), 1.0),
                    ))
                    .border_2()
                    .border_color(if active { t.c(t.t1) } else { t.c(t.s3) })
                    .when(!active, |el| el.hover(|s| s.border_color(t.c(t.t2))))
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(active, |el| el.child(icon("check", 14., rgb(g.tick).into())))
                    .cursor_pointer()
                    .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                        this.preview_banner(amb, *hovered);
                        cx.notify();
                    }))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.keep_banner(amb);
                        cx.notify();
                    })),
            );
        }
        swatch_rows = swatch_rows.child(line);
    }
    swatch_rows
}

/// Any other colour: a bar to click or drag along.
pub(super) fn hue_bar(
    app: &RooftopApp,
    kept: BannerAmbiance,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    const HUE_CELLS: usize = 72;
    let mut hue_bar = div().absolute().top_0().bottom_0().left(px(11.)).right(px(11.)).flex();
    for i in 0..HUE_CELLS {
        let amb = BannerAmbiance::from_hue(i as f64 / HUE_CELLS as f64);
        let next = BannerAmbiance::from_hue((i + 1) as f64 / HUE_CELLS as f64);
        hue_bar = hue_bar.child(
            div()
                .id(SharedString::from(format!("amb-hue-{i}")))
                .flex_1()
                .h_full()
                // Over the one before by a hair: no line shows between two.
                .ml(px(if i == 0 { 0. } else { -1. }))
                .bg(gpui::linear_gradient(
                    90.,
                    gpui::linear_color_stop(rgb(amb.0), 0.0),
                    gpui::linear_color_stop(rgb(next.0), 1.0),
                ))
                .cursor_crosshair()
                .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
                    this.preview_banner(amb, *hovered);
                    cx.notify();
                }))
                .on_mouse_down(MouseButton::Left, cx.listener(move |this, _, _, cx| {
                    this.banner_drag = Some(amb);
                    cx.notify();
                }))
                .on_mouse_move(cx.listener(move |this, ev: &gpui::MouseMoveEvent, _, cx| {
                    if this.banner_drag.is_none() {
                        return;
                    }
                    if ev.pressed_button != Some(MouseButton::Left) {
                        this.banner_drag = None;
                        cx.notify();
                    } else if this.banner_drag != Some(amb) {
                        this.banner_drag = Some(amb);
                        cx.notify();
                    }
                })),
        );
    }
    hue_bar = hue_bar
        .on_mouse_up(MouseButton::Left, cx.listener(|this, _, _, cx| {
            this.end_banner_drag();
            cx.notify();
        }))
        .on_mouse_up_out(MouseButton::Left, cx.listener(|this, _, _, cx| {
            this.end_banner_drag();
            cx.notify();
        }));
    let marked = app.banner_drag.unwrap_or(kept);
    if !marked.is_ready() {
        hue_bar = hue_bar.child(
            div()
                .absolute()
                .top(px(-3.))
                .left(gpui::relative(marked.hue() as f32))
                .ml(px(-6.))
                .w(px(12.))
                .h(px(28.))
                .rounded(px(6.))
                .border_2()
                .border_color(crate::ui::pieces::button::on_fill()),
        );
    }
    // Red on both ends: a round cap each side of the rainbow.
    let cap = || div().absolute().top_0().size(px(22.)).rounded_full().bg(rgb(BannerAmbiance::from_hue(0.).0));
    div()
        .id("prof-hue")
        .role(gpui::Role::Group)
        .aria_label(w.other_color())
        .relative()
        .w_full()
        .h(px(22.))
        .child(cap().left_0())
        .child(cap().right_0())
        .child(hue_bar)
}
