//! The windows that open over the app.

use gpui::{Context, Div, ElementId, Entity, Focusable, FontWeight, Role, SharedString, Stateful, Window, div, prelude::*, px, rgba};
use gpui_ce_elements::editable_text::EditableTextState;

use super::button::{Kind, icon_button, text_button};
use crate::{
    assets::icon,
    i18n::Words,
    theme::{ThemeTokens, fsz},
    ui::{RooftopApp, styled_text_input},
};

/// The frame of a window, `width` wide or less when the app is narrow: what it holds goes from top to bottom.
pub fn modal_card(width: f32, max_w: f32, t: ThemeTokens) -> Div {
    frame(width, max_w, t).overflow_hidden()
}

/// The frame of a small window, whose content keeps its distance from the edge.
pub fn modal_box(width: f32, max_w: f32, t: ThemeTokens) -> Div {
    frame(width, max_w, t).p_5().gap_3()
}

fn frame(width: f32, max_w: f32, t: ThemeTokens) -> Div {
    div()
        .w(px(width.min(max_w)))
        .rounded(px(16.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex()
        .flex_col()
}

/// The title of a small window and the cross that closes it.
pub fn modal_title(id: &'static str, title: impl Into<SharedString>, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .flex()
        .items_center()
        .justify_between()
        .child(div().text_size(fsz(16.)).font_weight(FontWeight::BOLD).text_color(t.c(t.t1)).child(title.into()))
        .child(
            icon_button(id, 28., icon("x", 14., t.c(t.t2)), t.c(t.s2))
                .role(Role::Button)
                .aria_label(w.t("Fermer", "Close"))
                .on_click(cx.listener(|this, _, _, cx| this.close_active_modal(cx))),
        )
}

/// A text to type, its name always above it; the edge lights up while one writes. The whole box takes the click.
pub fn labelled_field(
    id: &'static str,
    label: &'static str,
    hint: impl Into<SharedString>,
    state: &Entity<EditableTextState>,
    t: ThemeTokens,
    window: &Window,
    cx: &Context<RooftopApp>,
) -> Stateful<Div> {
    let focus = state.focus_handle(cx);
    let lit = focus.is_focused(window);
    div()
        .id(SharedString::from(format!("{id}-box")))
        .w_full()
        .min_w_0()
        .px_3()
        .py(px(7.))
        .rounded(px(10.))
        .bg(t.c(t.s0))
        .border_1()
        .border_color(if lit { t.c(t.accent) } else { t.c(t.s3) })
        .flex()
        .flex_col()
        .gap(px(1.))
        .cursor_text()
        .on_click(move |_, window, cx| window.focus(&focus, cx))
        .child(div().text_size(fsz(11.)).text_color(t.c(t.t3)).child(label))
        .child(
            styled_text_input(id, state.downgrade(), hint, rgba(0), rgba(0), t.c(t.t1), t.c(t.t3))
                .aria_label(label)
                .w_full()
                .px(px(0.))
                .py(px(1.))
                .text_size(fsz(14.))
                .line_height(fsz(20.)),
        )
}

/// One answer among a few, side by side: the chosen one has a lit edge.
pub fn choice_chip(id: impl Into<ElementId>, label: impl Into<SharedString>, on: bool, t: ThemeTokens) -> Stateful<Div> {
    let label = label.into();
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(label.clone())
        .aria_selected(on)
        .px_3()
        .py(px(6.))
        .rounded_full()
        .bg(t.c(t.s2))
        .border_1()
        .border_color(if on { t.c(t.accent) } else { t.c(t.s3) })
        .hover(move |s| s.bg(t.c(t.s3)))
        .text_size(fsz(12.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
        .whitespace_nowrap()
        .cursor_pointer()
        .child(label)
}

/// One of the two buttons at the bottom of a small window, or its only one.
pub fn foot_button(id: impl Into<ElementId>, kind: Kind, word: impl Into<SharedString>, t: ThemeTokens) -> Stateful<Div> {
    text_button(id, kind, word, t).flex_1().h(px(36.)).rounded(px(10.)).text_size(fsz(13.))
}
