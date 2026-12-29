//! The sliders: the one of a menu, the one beside a stream or a radio, and the settings' own.

use gpui::{
    AnyElement, Context, Div, FontWeight, MouseButton, MouseMoveEvent, MouseUpEvent, Rgba,
    SharedString, Window, div, prelude::*, px, relative, rgb, rgba,
};

use crate::{
    assets::icon,
    theme::ThemeTokens,
    ui::RooftopApp,
};

/// The invisible cells on top of a slider: pressing one sets its value, moving over them with the button held
/// follows the pointer. Only the slider being held moves.
pub fn draggable_range_hits(
    id: &str,
    steps: usize,
    min: f32,
    max: f32,
    on_set: impl Fn(&mut RooftopApp, f32) + Clone + 'static,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let steps = steps.max(1);
    let key: SharedString = id.to_string().into();
    let released = |this: &mut RooftopApp, _: &MouseUpEvent, _: &mut Window, cx: &mut Context<RooftopApp>| {
        this.slider_drag = None;
        cx.notify();
    };
    let mut hits = div()
        .absolute()
        .inset_0()
        .flex()
        .on_mouse_up(MouseButton::Left, cx.listener(released))
        .on_mouse_up_out(MouseButton::Left, cx.listener(released));
    for i in 0..=steps {
        let v = min + (i as f32 / steps as f32) * (max - min);
        let (key_d, key_m) = (key.clone(), key.clone());
        let (on_down, on_move) = (on_set.clone(), on_set.clone());
        hits = hits.child(
            div()
                .id(SharedString::from(format!("{id}-{i}")))
                .flex_1()
                .h_full()
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.slider_drag = Some(key_d.clone());
                        on_down(this, v);
                        cx.notify();
                    }),
                )
                .on_mouse_move(cx.listener(move |this, ev: &MouseMoveEvent, _, cx| {
                    if this.slider_drag.as_ref() != Some(&key_m) {
                        return;
                    }
                    if ev.pressed_button == Some(MouseButton::Left) {
                        on_move(this, v);
                    } else {
                        // The release never reached the window (Alt+Tab…): the drag ends here.
                        this.slider_drag = None;
                    }
                    cx.notify();
                }))
                .on_click(|_, _, cx| cx.stop_propagation()),
        );
    }
    hits
}

/// A small volume slider with its percentage, on one line: a stream, its full screen, Watch Together, the radio.
#[allow(clippy::too_many_arguments)]
pub fn inline_volume_slider(
    id: String,
    val: f32,
    min: f32,
    max: f32,
    width_px: f32,
    fill_color: Rgba,
    muted: bool,
    show_pct: bool,
    dark_surface: bool,
    t: ThemeTokens,
    on_set: impl Fn(&mut RooftopApp, f32) + Clone + 'static,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let eff_val = if muted { min } else { val.clamp(min, max) };
    let frac = ((eff_val - min) / (max - min).max(0.001)).clamp(0.0, 1.0);
    let display_pct = if muted { 0 } else { (val * 100.0).round() as i32 };
    let track_bg = if dark_surface { rgba(0xFFFFFF2E) } else { t.c(t.s4) };
    let active_col = if muted {
        if dark_surface { rgba(0xFFFFFF55) } else { t.c(t.t3) }
    } else {
        fill_color
    };
    let thumb_bg = if dark_surface { rgb(0xFFFFFF) } else { t.c(t.t1) };
    let pct_col = if dark_surface { rgba(0xFFFFFFCC) } else { t.c(t.t2) };

    let track = div()
        .relative()
        .w(px(width_px))
        .h(px(22.))
        .flex()
        .items_center()
        .child(div().w_full().h(px(4.)).rounded_full().bg(track_bg))
        .child(
            div()
                .absolute()
                .left_0()
                .top(px(9.))
                .h(px(4.))
                .w(relative(frac))
                .rounded_full()
                .bg(active_col),
        )
        .child(
            div()
                .absolute()
                .top(px(5.))
                .left(relative(frac))
                .ml(px(-6.))
                .w(px(12.))
                .h(px(12.))
                .rounded_full()
                .bg(thumb_bg)
                .border_2()
                .border_color(active_col),
        )
        .child(draggable_range_hits(&format!("{id}-d"), 40, min, max, on_set, cx));

    div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(6.))
        .px(px(4.))
        .child(track)
        .when(show_pct, |row| {
            row.child(
                div()
                    .min_w(px(30.))
                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(pct_col)
                    .child(format!("{display_pct}%")),
            )
        })
        .into_any_element()
}

/// The slider of a menu: its name and its percentage above a bar; a click anywhere on it, or a drag along it.
pub(super) fn menu_slider(
    id: &str,
    label: String,
    ico: &'static str,
    val: f32,
    min: f32,
    max: f32,
    t: ThemeTokens,
    on_set: impl Fn(&mut RooftopApp, f32) + Clone + 'static,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let pct = ((val - min) / (max - min).max(0.001)).clamp(0.0, 1.0);
    let display_pct = (val * 100.0).round() as i32;
    let track = div()
        .relative()
        .w_full()
        .h(px(18.))
        .flex()
        .items_center()
        .child(div().w_full().h(px(5.)).rounded(px(3.)).bg(t.c(t.s4)))
        .child(
            div()
                .absolute()
                .left_0()
                .top(px(6.5))
                .h(px(5.))
                .w(relative(pct))
                .rounded(px(3.))
                .bg(t.c(t.accent)),
        )
        .child(
            div()
                .absolute()
                .top(px(2.))
                .left(relative(pct))
                .ml(px(-7.))
                .w(px(14.))
                .h(px(14.))
                .rounded_full()
                .bg(t.c(t.t1))
                .border_2()
                .border_color(t.c(t.accent)),
        )
        .child(draggable_range_hits(&format!("{id}-s"), 100, min, max, on_set, cx));

    div()
        .px(px(10.))
        .py(px(6.))
        .flex()
        .flex_col()
        .gap(px(4.))
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .child(icon(ico, 13., t.c(t.t2)))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(12.))
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t2))
                                .child(label),
                        ),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(format!("{display_pct}%")),
                ),
        )
        .child(track)
        .into_any_element()
}
