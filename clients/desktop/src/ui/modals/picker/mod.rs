//! The picker above the message box: GIFs, emoji, sounds.

mod emoji;
mod gifs;
mod sounds;

use gpui::{Context, Div, FontWeight, Stateful, div, prelude::*, px, rgba};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    ui::{BoardTab, RooftopApp},
};
use crate::ui::pieces::button::icon_button;

pub(super) fn render_picker_board(
    app: &mut RooftopApp,
    tab: BoardTab,
    card_w: f32,
    card_h: f32,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let reacting_mode = app.react_target.is_some();
    let gifs_allowed = app.dm_dock_emoji_target.is_some()
        || !matches!(app.active_view, crate::ui::ActiveView::Place)
        || app.server_info.as_ref().map_or(true, |i| i.gifs);
    let effective_tab = if !gifs_allowed && tab == BoardTab::Gifs {
        BoardTab::Emoji
    } else {
        tab
    };

    let content = match effective_tab {
        BoardTab::Soundbox => sounds::sounds_tab(app, w, t, cx),
        BoardTab::Emoji => emoji::emoji_tab(app, w, t, cx),
        BoardTab::Gifs => gifs::gifs_tab(app, card_w, w, t, cx),
    };

    div()
        .w(px(card_w))
        .h(px(card_h))
        .rounded(px(16.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex()
        .flex_col()
        .overflow_hidden()
        .when(!reacting_mode, |card| {
            card.child(
                div()
                    .p_2()
                    .border_b_1()
                    .border_color(t.c(t.border))
                    .flex()
                    .items_center()
                    .gap_1()
                    .when(gifs_allowed, |row| {
                        row.child(tab_btn("bt-gif", BoardTab::Gifs, "GIF", effective_tab, t, cx))
                    })
                    .child(tab_btn("bt-em", BoardTab::Emoji, "Emojis", effective_tab, t, cx))
                    .when(app.dm_dock_emoji_target.is_none(), |row| {
                        row.child(tab_btn("bt-sbx", BoardTab::Soundbox, "Soundbox", effective_tab, t, cx))
                    })
                    .child(
                        icon_button("bt-close", 28., icon("x", 14., t.c(t.t3)), t.c(t.s3))
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Fermer", "Close"))
                            .flex_shrink_0()
                            .rounded(px(8.))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.close_active_modal(cx);
                            })),
                    ),
            )
        })
        .child(content)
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
        .flex_1()
        .py_2()
        .rounded(px(8.))
        .bg(if on { t.c(t.chosen) } else { rgba(0) })
        .flex()
        .justify_center()
        .text_xs()
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(if on { t.c(t.t1) } else { t.c(t.t3) })
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.switch_picker_board_tab(kind, cx);
        }))
        .child(label)
}
