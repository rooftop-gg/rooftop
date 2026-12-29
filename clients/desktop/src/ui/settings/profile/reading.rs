//! How the others' styles show, and when one is shown away.

use gpui::{Context, Div, FontWeight, Stateful, div, prelude::*, px, rgba};

use crate::{
    i18n::{Lang, Words},
    profiles::ChatStyleView,
    theme::ThemeTokens,
    ui::{
        RooftopApp,
        pieces::settings::{card, card_title_icon, row, row_below, segments, setting_label, toggle_pill},
    },
};

pub(super) fn reading(
    app: &RooftopApp,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let is_en = app.store.lang == Lang::En;
    card(t)
        .child(card_title_icon("eye", w.t("Lecture & présence", "Reading & presence"), t))
        .child(
            row(8.)
                .gap_3()
                .child(setting_label(
                    w.t("Styles dans le chat", "Chat styles display"),
                    w.t(
                        "Vue sobre masque les couleurs et cadres des autres.",
                        "Sober view hides colors and frames from others.",
                    ),
                    t,
                ))
                .child(
                    segments(270., 10., t).flex_shrink_0()
                        .child(reader_view_seg("prof-view-full", ChatStyleView::Full, app, is_en, t, cx))
                        .child(reader_view_seg("prof-view-subtle", ChatStyleView::Subtle, app, is_en, t, cx))
                        .child(reader_view_seg("prof-view-sober", ChatStyleView::Sober, app, is_en, t, cx)),
                ),
        )
        .child(
            row_below(8., t)
                .child(setting_label(w.auto_away(), w.auto_away_about(), t))
                .child(toggle_pill("prof-auto-away", app.store.auto_away, t).on_click(cx.listener(|this, _, _, cx| {
                    this.store.auto_away = !this.store.auto_away;
                    this.store.save();
                    cx.notify();
                }))),
        )
}

fn reader_view_seg(
    id: &'static str,
    view: ChatStyleView,
    app: &RooftopApp,
    is_en: bool,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Stateful<Div> {
    let on = app.store.chat_style_view == view;
    div()
        .id(id)
        .flex_1()
        .h(px(28.))
        .rounded(px(7.))
        .bg(if on { t.c(t.chosen) } else { rgba(0) })
        .flex()
        .items_center()
        .justify_center()
        .text_xs()
        .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
        .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
        .cursor_pointer()
        .on_click(cx.listener(move |this, _, _, cx| {
            this.store.chat_style_view = view;
            this.store.save();
            this.chat_list_remeasure = true;
            this.sync_account_prefs(crate::account::AccountPrefs {
                chat_style_view: Some(RooftopApp::style_view_wire(view).to_string()),
                ..Default::default()
            });
            cx.notify();
        }))
        .child(view.label(is_en))
}
