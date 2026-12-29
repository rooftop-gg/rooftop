//! What several sections draw the same way.

use gpui::{Context, Div, FontWeight, SharedString, Stateful, div, prelude::*, px, rgb, rgba};

use crate::{
    assets::icon,
    store::PresenceStatus,
    theme::{ThemeTokens, fsz},
    ui::{RooftopApp, motion},
};

pub fn page_header(
    ico: &'static str,
    accent_hex: u32,
    title: &'static str,
    subtitle: &'static str,
    t: ThemeTokens,
) -> impl IntoElement {
    div()
        .id(SharedString::from(format!("settings-hdr-{title}")))
        .role(gpui::Role::Heading)
        .aria_label(title)
        .w_full()
        .pb_5()
        .border_b_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .items_center()
        .gap(px(14.))
        .child(
            div()
                .w(px(40.))
                .h(px(40.))
                .rounded(px(11.))
                .bg(rgb(accent_hex))
                .border_1()
                .border_color(rgba(0xFFFFFF2E))
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(icon(ico, 19., rgb(0xFFFFFF))),
        )
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .gap(px(3.))
                .child(
                    div()
                        .text_size(fsz(21.))
                        .font_weight(FontWeight::BOLD)
                        .text_color(t.c(t.t1))
                        .child(title),
                )
                .child(
                    div()
                        .text_size(fsz(13.))
                        .text_color(t.c(t.t3))
                        .child(subtitle),
                ),
        )
}

/// A card: what it holds goes from top to bottom.
pub fn card(t: ThemeTokens) -> Div {
    div()
        .rounded(px(16.))
        .bg(t.shell_header_bg(t.s1))
        .border_1()
        .border_color(t.c(t.border))
        .overflow_hidden()
        .flex()
        .flex_col()
}

pub fn card_title_icon(ico: &'static str, text: impl IntoElement, t: ThemeTokens) -> Div {
    div()
        .px_5()
        .py(px(13.))
        .border_b_1()
        .border_color(t.c(t.border_subtle))
        .flex()
        .items_center()
        .gap(px(10.))
        .child(
            div()
                .w(px(26.))
                .h(px(26.))
                .rounded(px(7.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_center()
                .child(icon(ico, 13.5, t.c(t.t2))),
        )
        .child(
            div()
                .text_size(fsz(13.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(text),
        )
}

/// The well a step opens in, inside its card.
pub fn step(id: &'static str, t: ThemeTokens) -> Stateful<Div> {
    div().id(id).mx_5().mb_5().p_4().rounded(px(12.)).bg(t.c(t.s0)).border_1().border_color(t.c(t.border_subtle))
}

pub fn row(pad_y: f32) -> Div {
    div()
        .px_5()
        .py(px(pad_y.max(12.)))
        .flex()
        .items_center()
        .justify_between()
        .gap_4()
}

/// A row with a line above it.
pub fn row_below(pad_y: f32, t: ThemeTokens) -> Div {
    row(pad_y).border_t_1().border_color(t.c(t.border_subtle))
}

pub fn label(text: impl IntoElement, t: ThemeTokens) -> Div {
    div()
        .text_size(fsz(13.5))
        .font_weight(FontWeight::MEDIUM)
        .text_color(t.c(t.t1))
        .child(text)
}

pub fn small(text: impl IntoElement, t: ThemeTokens) -> Div {
    div().text_xs().text_color(t.c(t.t2)).child(text)
}

pub fn hint(text: impl IntoElement, t: ThemeTokens) -> Div {
    div().text_xs().text_color(t.c(t.t3)).child(text)
}

/// What a setting is, and what it does. Takes the room its row leaves.
pub fn setting_text(name: impl IntoElement, about: impl IntoElement, size: f32, t: ThemeTokens) -> Div {
    div()
        .flex_1()
        .min_w_0()
        .flex()
        .flex_col()
        .gap(px(3.))
        .child(
            div()
                .text_size(fsz(size))
                .font_weight(FontWeight::MEDIUM)
                .text_color(t.c(t.t1))
                .child(name),
        )
        .child(hint(about, t))
}

/// The same, as wide as its words.
pub fn setting_label(name: impl IntoElement, about: impl IntoElement, t: ThemeTokens) -> Div {
    div().flex().flex_col().gap(px(3.)).child(label(name, t)).child(hint(about, t))
}

/// A setting that is on or off, and kept as soon as it changes.
pub fn switch_row(
    id: &'static str,
    name: &'static str,
    about: &'static str,
    on: bool,
    change: fn(&mut RooftopApp),
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    row_below(12., t).gap_4().child(setting_text(name, about, 13.5, t)).child(toggle_pill(id, on, t).on_click(
        cx.listener(move |this, _, _, cx| {
            change(this);
            this.store.save();
            cx.notify();
        }),
    ))
}

/// The box around a few `segment`s.
pub fn segments(width: f32, radius: f32, t: ThemeTokens) -> Div {
    div().min_w(px(width)).max_w_full().flex().p(px(3.)).rounded(px(radius)).bg(t.c(t.s0)).border_1().border_color(t.c(t.border))
}

/// One choice among a few that share the width.
pub fn segment(id: &'static str, on: bool, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(id)
        .flex_1()
        .min_h(px(26.))
        .px(px(8.))
        .py(px(4.))
        .rounded(px(6.))
        .bg(if on { t.c(t.chosen) } else { rgba(0) })
        .flex()
        .items_center()
        .justify_center()
        .whitespace_nowrap()
        .text_xs()
        .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
}

/// A quiet button: grey, its edge lights up under the mouse.
pub fn soft_button(id: &'static str, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(id)
        .flex_shrink_0()
        .min_h(px(30.))
        .py(px(5.))
        .px_3()
        .rounded(px(8.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.c(t.border))
        .hover(move |s| s.border_color(t.c(t.s4)))
        .flex()
        .items_center()
}

/// A slider's track, filled up to `filled` (0 to 1). What catches the mouse goes on top of it.
pub fn slider(width: f32, filled: f32, t: ThemeTokens) -> Div {
    div().relative().w(px(width)).h(px(18.)).flex().items_center().child(
        div()
            .w_full()
            .h(px(4.))
            .rounded_full()
            .bg(t.c(t.s3))
            .child(div().h_full().w(gpui::relative(filled)).rounded_full().bg(t.c(t.accent))),
    )
}

pub fn slider_knob(left: f32) -> Div {
    div().absolute().left(gpui::relative(left)).w(px(13.)).h(px(13.)).rounded_full().bg(rgb(0xFFFFFF))
}

pub fn toggle_pill(id: &'static str, on: bool, t: ThemeTokens) -> Stateful<Div> {
    div()
        .id(id)
        .w(px(40.))
        .h(px(22.))
        .rounded_full()
        .bg(if on { t.c(t.accent) } else { t.c(t.s3) })
        .transitions(motion::tr_switch_track)
        .relative()
        .cursor_pointer()
        .child(
            div()
                .id(SharedString::from(format!("{id}-knob")))
                .absolute()
                .top(px(2.))
                .left(if on { px(20.) } else { px(2.) })
                .w(px(18.))
                .h(px(18.))
                .rounded_full()
                .bg(rgb(0xFFFFFF))
                .transitions(motion::tr_switch_knob),
        )
}

pub fn status_dot(st: PresenceStatus, dot_hex: u32, size_px: f32, t: ThemeTokens) -> impl IntoElement {
    div()
        .w(px(size_px))
        .h(px(size_px))
        .rounded_full()
        .when(st != PresenceStatus::Invisible, |d| d.bg(t.c(dot_hex)))
        .when(st == PresenceStatus::Invisible, |d| {
            d.border_2().border_color(t.c(t.t3))
        })
        .flex()
        .items_center()
        .justify_center()
        .when(st == PresenceStatus::Busy, |d| {
            d.child(
                div()
                    .w(px((size_px * 0.58).round()))
                    .h(px(2.))
                    .rounded_full()
                    .bg(rgb(0xFFFFFF)),
            )
        })
}
