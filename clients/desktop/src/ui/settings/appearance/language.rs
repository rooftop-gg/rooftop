//! The two languages, side by side: the app's own, and the one the chat is translated into.

use gpui::{Context, Div, Focusable, FontWeight, MouseButton, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::{self, Words},
    theme::ThemeTokens,
    ui::{
        RooftopApp, menu::{MenuKind, new_anchor_slot, track_anchor_bounds}, motion,
        pieces::settings::{card, card_title_icon, label, toggle_pill},
    },
};

pub(super) fn language(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let translates = app.translate_server_supported();
    let title = if translates { w.t("Langue et traduction", "Language & translation") } else { w.t("Langue", "Language") };
    card(t)
        .child(card_title_icon("globe", title, t))
        .child(app_language(app, w, t, cx))
        .when(translates, |card| translation(app, card, w, t, cx))
}

fn app_language(app: &RooftopApp, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let rect = new_anchor_slot();
    let rect_c = rect.clone();
    div()
        .px_5()
        .py_3()
        .flex()
        .items_center()
        .justify_between()
        .child(
            div()
                .flex()
                .items_center()
                .gap_2()
                .child(icon("globe", 14., t.c(t.t2)))
                .child(label(w.t("Langue de l'appli", "App language"), t)),
        )
        .child(
            div()
                .id("set-lang")
                .relative()
                .flex_shrink_0()
                .w(px(220.))
                .min_h(px(32.))
                .py(px(5.))
                .px(px(10.))
                .rounded(px(8.))
                .bg(t.c(t.s0))
                .border_1()
                .border_color(t.c(t.border))
                .hover(|s| s.bg(t.c(t.s2)).border_color(t.hairline_strong()))
                .transitions(motion::tr_btn)
                .flex()
                .items_center()
                .justify_between()
                .gap_2()
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        this.open_menu_from("set-lang", MenuKind::AppLang, rect_c.get(), ev.position, false);
                        cx.notify();
                    }),
                )
                .child(track_anchor_bounds(rect))
                .child(
                    div()
                        .truncate()
                        .text_xs()
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(t.c(t.t1))
                        .child(i18n::lang_name(app.read_lang()).to_string()),
                )
                .child(icon("chevron-down", 13., t.c(t.t3))),
        )
}

/// Translating the chat, and into which language.
fn translation(app: &RooftopApp, card: Div, w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    let tr_on = app.store.translate_enabled;
    let tr_rect = new_anchor_slot();
    let tr_rect_c = tr_rect.clone();
    let auto_code = crate::translate::default_translate_target(None, app.store.lang);
    let auto_native = crate::translate::translate_lang_info(auto_code)
        .map(|l| l.native)
        .unwrap_or(auto_code);
    let current_label = match app.store.translate_target.as_deref() {
        Some(code) => crate::translate::translate_lang_info(code)
            .map(|l| l.native.to_string())
            .unwrap_or_else(|| code.to_string()),
        None => format!("{} ({auto_native})", w.t("Automatique", "Automatic")),
    };
    card.child(
        div()
            .px_5()
            .py_3()
            .border_t_1()
            .border_color(t.c(t.border_subtle))
            .flex()
            .items_center()
            .justify_between()
            .gap_3()
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(icon("globe", 14., t.c(t.t2)))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .child(label(w.t("Traduction du chat", "Chat translation"), t))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(11.5))
                                    .text_color(t.c(t.t3))
                                    .child(w.t(
                                        "Afficher le bouton de traduction dans les salons et messages privés.",
                                        "Show the translate button in rooms and direct messages.",
                                    )),
                            ),
                    ),
            )
            .child(
                toggle_pill("set-translate-enabled", tr_on, t).on_click(
                    cx.listener(move |this, _, _, cx| {
                        this.set_translate_enabled(!tr_on);
                        cx.notify();
                    }),
                ),
            ),
    )
    .when(tr_on, |card| {
        card.child(
            div()
                .px_5()
                .py_3()
                .border_t_1()
                .border_color(t.c(t.border_subtle))
                .flex()
                .items_center()
                .justify_between()
                .gap_3()
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .items_center()
                        .gap_2()
                        .child(div().flex_shrink_0().child(icon("globe", 14., t.c(t.t2))))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .flex()
                                .flex_col()
                                .child(label(w.t("Langue de traduction", "Translation language"), t))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(11.5))
                                        .text_color(t.c(t.t3))
                                        .child(w.t(
                                            "Dans quelle langue traduire les messages du chat.",
                                            "Language used when translating chat messages.",
                                        )),
                                ),
                        ),
                )
                .child(
                    div()
                        .id("set-translate-lang")
                        .relative()
                        .flex_shrink_0()
                        .w(px(220.))
                        .min_h(px(32.))
                        .py(px(5.))
                        .px(px(10.))
                        .rounded(px(8.))
                        .bg(t.c(t.s0))
                        .border_1()
                        .border_color(t.c(t.border))
                        .hover(|s| s.bg(t.c(t.s2)).border_color(t.hairline_strong()))
                        .transitions(motion::tr_btn)
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .cursor_pointer()
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                                cx.stop_propagation();
                                this.translate_lang_search_input.update(cx, |s, cx| s.emplace("", cx));
                                this.open_menu_from(
                                    "translate-lang",
                                    MenuKind::TranslateLang,
                                    tr_rect_c.get(),
                                    ev.position,
                                    false,
                                );
                                if this.open_menu.is_some() {
                                    this.pending_focus = Some(this.translate_lang_search_input.focus_handle(cx));
                                }
                                cx.notify();
                            }),
                        )
                        .child(track_anchor_bounds(tr_rect))
                        .child(
                            div()
                                .truncate()
                                .text_xs()
                                .font_weight(FontWeight::MEDIUM)
                                .text_color(t.c(t.t1))
                                .child(current_label),
                        )
                        .child(icon("chevron-down", 13., t.c(t.t3))),
                ),
        )
    })
}
