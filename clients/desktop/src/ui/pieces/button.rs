//! Buttons. Each already has its hover: an element takes only one (gpui stops on a second). What a screen draws
//! differently (a height, a radius, a size of text) is said after the piece.

use gpui::{Background, Div, ElementId, FontWeight, IntoElement, Rgba, Role, SharedString, Stateful, div, prelude::*, px, rgb};

use crate::theme::ThemeTokens;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// What the screen is for: « Envoyer », « Appeler ».
    Primary,
    /// The same without its shadow, on a card or in a message.
    Flat,
    /// The accent in one colour, which fades under the mouse.
    Accent,
    /// Everything else: « Annuler », « Copier ».
    Soft,
    /// Without a border: `border_1` and `border_color` add one.
    Quiet,
    /// What cannot be taken back: « Quitter », « Retirer ».
    Danger,
}

/// White on a filled button, on every theme.
pub fn on_fill() -> Rgba {
    rgb(0xFFFFFF) // design-ok: white on a filled button, on every theme
}

/// A button with a word: 30 px high, as wide as what it holds. `name` is what a screen reader says; the content
/// is added by the caller. A word alone is `text_button`, a sign and a word `sign_button`.
pub fn button(id: impl Into<ElementId>, kind: Kind, name: impl Into<SharedString>, t: ThemeTokens) -> Stateful<Div> {
    let (bg, ink): (Background, _) = match kind {
        Kind::Primary | Kind::Flat => (t.btn_pri_bg(), on_fill()),
        Kind::Accent => (t.c(t.accent).into(), on_fill()),
        Kind::Soft => (t.btn_soft_bg(), t.c(t.t1)),
        Kind::Quiet => (t.c(t.s2).into(), t.c(t.t2)),
        Kind::Danger => (t.btn_danger_bg(), on_fill()),
    };
    div()
        .id(id)
        .role(Role::Button)
        .aria_label(name)
        .h(px(30.))
        .px_3()
        .rounded(px(8.))
        .bg(bg)
        .hover(move |s| match kind {
            Kind::Primary | Kind::Flat => s.bg(t.btn_pri_hover_bg()),
            Kind::Accent | Kind::Danger => s.opacity(0.92),
            Kind::Soft => s.bg(t.btn_soft_hover_bg()),
            Kind::Quiet => s.bg(t.c(t.s3)),
        })
        .flex()
        .items_center()
        .justify_center()
        .text_xs()
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(ink)
        .cursor_pointer()
        .when(kind == Kind::Primary, |b| b.shadow(t.btn_pri_shadow()))
        .when(kind == Kind::Soft, |b| b.border_1().border_color(t.hairline_strong()))
}

/// A button that holds a word and nothing else.
pub fn text_button(id: impl Into<ElementId>, kind: Kind, word: impl Into<SharedString>, t: ThemeTokens) -> Stateful<Div> {
    let word = word.into();
    button(id, kind, word.clone(), t).child(word)
}

/// A button that holds a sign, then its word.
pub fn sign_button(id: impl Into<ElementId>, kind: Kind, sign: impl IntoElement, word: impl Into<SharedString>, t: ThemeTokens) -> Stateful<Div> {
    let word = word.into();
    button(id, kind, word.clone(), t).child(sign).child(word)
}

/// A square of `size` px that holds one sign and takes the colour `hover` under the mouse. Name it with `tip_button`,
/// or `role` and `aria_label` where a tooltip would be in the way (a cross).
pub fn icon_button(id: impl Into<ElementId>, size: f32, sign: impl IntoElement, hover: Rgba) -> Stateful<Div> {
    div()
        .id(id)
        .size(px(size))
        .rounded(px(7.)) // design-ok: the corner of the small buttons, in one place
        .hover(move |s| s.bg(hover))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .child(sign)
}
