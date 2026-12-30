//! The picker above the message box: GIFs, emoji, sounds.

mod emoji;
mod gifs;
mod sounds;

use gpui::{BoxShadow, Context, Div, FontWeight, Stateful, div, point, prelude::*, px, rgba};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{BoardTab, RooftopApp},
};

pub(super) fn render_picker_board(
    app: &mut RooftopApp,
    tab: BoardTab,
    (card_w, card_h): (f32, f32),
    searching: bool,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let reacting_mode = app.react_target.is_some();
    let from_voice = app.soundbox_opened_from_voice;
    let gifs = !from_voice && app.gifs_available();
    let tab = app.board_tab(tab);
    let sounds = from_voice || tab == BoardTab::Soundbox || app.sounds_at(&app.picker_for);

    let content = match tab {
        BoardTab::Soundbox => sounds::sounds_tab(app, searching, w, t, cx),
        BoardTab::Emoji => emoji::emoji_tab(app, searching, w, t, cx),
        BoardTab::Gifs => gifs::gifs_tab(app, card_w, searching, w, t, cx),
    };

    // No cross: Escape, a press beside it and the button that opened it put it away, as on the site.
    div()
        .id("picker-board")
        .role(gpui::Role::Dialog)
        .aria_label(match tab {
            BoardTab::Soundbox => "Soundbox",
            BoardTab::Emoji => "Emojis",
            BoardTab::Gifs => "GIF",
        })
        .w(px(card_w))
        .h(px(card_h))
        .rounded(px(16.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex()
        .flex_col()
        .p(px(8.))
        .gap(px(8.))
        .overflow_hidden()
        .when(!reacting_mode, |card| {
            card.child(
                div()
                    .flex_none()
                    .flex()
                    .items_center()
                    .gap(px(4.))
                    .when(gifs, |row| {
                        row.child(tab_btn("bt-gif", BoardTab::Gifs, "GIF", tab, t, cx))
                    })
                    .when(!from_voice, |row| row.child(tab_btn("bt-em", BoardTab::Emoji, "Emojis", tab, t, cx)))
                    .when(sounds, |row| row.child(tab_btn("bt-sbx", BoardTab::Soundbox, "Soundbox", tab, t, cx))),
            )
        })
        .child(content)
}

/// The edge of a tab's search field: the accent's while one writes in it, as the bar's.
fn field_edge<E: Styled>(field: E, searching: bool, t: ThemeTokens) -> E {
    let halo = BoxShadow {
        color: gpui::rgb_to_hsla(t.ca(t.accent, 0x2E)).into(),
        offset: point(px(0.), px(0.)),
        blur_radius: px(0.),
        spread_radius: px(2.),
        inset: false,
    };
    let field = field.border_1().border_color(if searching { t.c(t.accent_soft) } else { t.hairline() });
    if searching { field.shadow(vec![halo]) } else { field }
}

fn tab_btn(
    id: &'static str,
    kind: BoardTab,
    label: &'static str,
    tab: BoardTab,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let on = tab == kind;
    div()
        .id(id)
        .role(gpui::Role::Tab)
        .aria_label(label)
        .aria_selected(on)
        .flex_none()
        .h(px(28.))
        .px(px(10.))
        .rounded(px(8.))
        .bg(if on { t.c(t.chosen) } else { rgba(0) })
        .when(!on, |d| d.hover(|s| s.bg(t.c(t.s2)).text_color(t.c(t.t1))))
        .flex()
        .items_center()
        .text_size(crate::theme::fsz(13.))
        .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::NORMAL })
        .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.switch_picker_board_tab(kind, cx);
        }))
        .child(label)
}
