//! Counts, « LIVE », and the small titles above a list.

use gpui::{Div, FontWeight, IntoElement, SharedString, div, prelude::*, px};

use super::button::on_fill;
use crate::theme::{ThemeTokens, fsz};

/// How many, up to « 99+ ».
pub fn capped(n: usize) -> String {
    if n > 99 { "99+".into() } else { n.to_string() }
}

/// The red pill of what is waiting: a count (`capped`), or « @3 ».
pub fn count_badge(text: impl Into<SharedString>, t: ThemeTokens) -> Div {
    div()
        .min_w(px(18.))
        .h(px(18.))
        .px(px(5.))
        .rounded_full()
        .bg(t.c(t.red))
        .flex()
        .items_center()
        .justify_center()
        .text_size(fsz(10.5))
        .font_weight(FontWeight::BOLD)
        .text_color(on_fill())
        .child(text.into())
}

/// « LIVE », on a shared screen.
pub fn live_badge(t: ThemeTokens) -> Div {
    div()
        .flex_none()
        .px(px(6.))
        .py(px(1.))
        .rounded_full()
        .bg(t.c(t.red))
        .text_size(fsz(10.)) // design-ok: the size of « LIVE », in one place
        .font_weight(FontWeight::BOLD)
        .text_color(on_fill())
        .child("LIVE")
}

/// The small title above a list, written in capitals by the caller: « EN LIGNE · 3 ».
pub fn caps_title(text: impl IntoElement, t: ThemeTokens) -> Div {
    div().text_size(fsz(10.5)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t3)).child(text)
}

/// The title of a part, in the settings of a room or a server.
pub fn part_title(text: impl IntoElement, t: ThemeTokens) -> Div {
    div().text_size(fsz(13.)).font_weight(FontWeight::SEMIBOLD).text_color(t.c(t.t2)).child(text)
}

#[cfg(test)]
mod tests {
    use super::capped;

    #[test]
    fn a_count_stops_at_99() {
        assert_eq!((capped(1), capped(99), capped(100)), ("1".into(), "99".into(), "99+".into()));
    }
}
