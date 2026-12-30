//! The writing bar: copy and paste, its « + », and the languages of the translation.

use gpui::{Context, prelude::*};

use crate::{
    i18n::Words,
    theme::ThemeTokens,
    ui::{At, RooftopApp},
};
use super::MenuKind;
use super::pieces::{Card, RowSpec, menu_head_icon, menu_row, menu_sep};
use crate::ui::pieces::button::icon_button;

/// Cut, copy, paste, select all.
pub(super) fn writing(
    app: &RooftopApp,
    card: Card,
    at: &At,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    use gpui_ce_elements::editable_text::actions as edit_actions;
    let has_text = app.writing_at(at).is_some_and(|wr| !wr.input.read(cx).as_str().is_empty());
    let (at_cut, at_copy, at_paste, at_all) = (at.clone(), at.clone(), at.clone(), at.clone());
    let (k_cut, k_copy, k_paste, k_all) = if cfg!(target_os = "macos") {
        ("⌘X", "⌘C", "⌘V", "⌘A")
    } else {
        ("Ctrl+X", "Ctrl+C", "Ctrl+V", "Ctrl+A")
    };
    card.child(menu_row(
        RowSpec::new("mci-cut", w.t("Couper", "Cut")).ico("scissors").shortcut(k_cut).disabled(!has_text),
        t,
        move |this, window, cx| {
            this.close_menu();
            this.focus_chat_input(&at_cut, window, cx);
            window.dispatch_action(Box::new(edit_actions::Cut), cx);
        },
        cx,
    ))
    .child(menu_row(
        RowSpec::new("mci-copy", w.t("Copier", "Copy")).ico("copy").shortcut(k_copy).disabled(!has_text),
        t,
        move |this, window, cx| {
            this.close_menu();
            this.focus_chat_input(&at_copy, window, cx);
            window.dispatch_action(Box::new(edit_actions::Copy), cx);
        },
        cx,
    ))
    .child(menu_row(
        RowSpec::new("mci-paste", w.t("Coller", "Paste")).ico("file-text").shortcut(k_paste),
        t,
        move |this, window, cx| {
            this.close_menu();
            this.focus_chat_input(&at_paste, window, cx);
            this.handle_chat_paste(&at_paste, window, cx);
        },
        cx,
    ))
    .child(menu_sep(t))
    .child(menu_row(
        RowSpec::new("mci-all", w.t("Tout sélectionner", "Select all"))
            .ico("check")
            .shortcut(k_all)
            .disabled(!has_text),
        t,
        move |this, window, cx| {
            this.close_menu();
            this.focus_chat_input(&at_all, window, cx);
            if let Some(wr) = this.writing_at(&at_all) {
                wr.input.update(cx, |s, cx| s.select_document(cx));
            }
        },
        cx,
    ))
}

/// « + » of the bar: a file, the writing style, one's answer translated. The last two open from « + » as it did.
pub(super) fn more(
    app: &RooftopApp,
    mut card: Card,
    at: &At,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let from = app.writing_at(at).and_then(|wr| wr.more_rect.get());
    let (at_file, at_style, at_tr) = (at.clone(), at.clone(), at.clone());
    card = card
        .child(menu_row(
            RowSpec::new("mwm-file", w.t("Joindre un fichier", "Attach a file")).ico("paperclip"),
            t,
            move |this, _, cx| {
                this.close_menu();
                this.attach_file_to_chat(&at_file, cx);
            },
            cx,
        ))
        .child(menu_row(
            RowSpec::new("mwm-style", w.t("Style d'écriture", "Writing style")).ico("palette"),
            t,
            move |this, window, _| {
                this.close_menu();
                this.open_menu_from("chat-style", MenuKind::ChatStyle(at_style.clone()), from, window.mouse_position(), true);
            },
            cx,
        ));
    if app.translate_available() {
        card = card.child(menu_row(
            RowSpec::new("mwm-translate", w.t("Traduire ma réponse…", "Translate my reply…")).ico("globe"),
            t,
            move |this, window, cx| {
                this.close_menu();
                this.translate_reply(&at_tr, from, window.mouse_position(), cx);
            },
            cx,
        ));
    }
    card
}

/// The language the messages are translated into, chosen in the settings.
pub(super) fn chat_language(
    app: &RooftopApp,
    card: Card,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let auto_code = crate::translate::default_translate_target(None, app.store.lang);
    let auto_native = crate::translate::translate_lang_info(auto_code).map_or(auto_code, |l| l.native);
    let current = app.store.translate_target.as_deref();
    let title = w.t("Langue de traduction", "Translation language").to_string();
    let query = app.translate_lang_search_input.read(cx).as_str().to_string();
    let mut card = card
        .child(menu_head_icon("globe", title, None, t))
        .child(lang_search_bar(app, &query, w, t, cx));
    if query.trim().is_empty() {
        card = card.child(menu_row(
            RowSpec::new("tr-lang-auto", format!("{} ({auto_native})", w.t("Automatique", "Automatic")))
                .ico("globe")
                .checked(current.is_none()),
            t,
            |this, _, _| {
                this.set_translate_target(None);
                this.close_menu();
            },
            cx,
        ));
    }
    let pick = |this: &mut RooftopApp, code: &'static str, _: &mut Context<RooftopApp>| {
        this.set_translate_target(Some(code.to_string()));
        this.close_menu();
    };
    languages(app, card, "tr-lang", current, &query, pick, w, t, cx)
}

/// The language one's reply is translated into, kept for this conversation.
pub(super) fn reply_language(
    app: &RooftopApp,
    mut card: Card,
    at: &At,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    let scope = app.thread_key_at(at);
    let at = at.clone();
    let current = scope.as_deref().and_then(|s| app.draft_translate_lang_for(s));
    let title = w.t("Traduire la réponse en", "Translate reply to").to_string();
    let query = app.translate_lang_search_input.read(cx).as_str().to_string();
    card = card
        .child(menu_head_icon("globe", title, None, t))
        .child(lang_search_bar(app, &query, w, t, cx));
    if query.trim().is_empty() {
        if let (Some(_), Some(scope_clear)) = (current, scope.clone()) {
            card = card.child(menu_row(
                RowSpec::new("draft-tr-clear", w.t("Aucune langue mémorisée", "Clear reply language"))
                    .ico("x"),
                t,
                move |this, _, _| {
                    this.set_draft_translate_lang(&scope_clear, None);
                    this.close_menu();
                },
                cx,
            ));
        }
    }
    let pick = move |this: &mut RooftopApp, code: &'static str, cx: &mut Context<RooftopApp>| {
        if let Some(ref s) = scope {
            this.set_draft_translate_lang(s, Some(code));
        }
        this.close_menu();
        this.request_translate_draft(&at, Some(code), cx);
    };
    languages(app, card, "draft-tr", current, &query, pick, w, t, cx)
}

fn lang_search_bar(
    app: &RooftopApp,
    query: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::AnyElement {
    use gpui::{MouseButton, div, px};
    let has_query = !query.is_empty();
    div()
        .px(px(4.))
        .pb(px(4.))
        .child(
            div()
                .w_full()
                .h(px(30.))
                .px(px(8.))
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .gap(px(6.))
                .child(crate::assets::icon("search", 13., t.c(t.t3)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .overflow_hidden()
                        .child(
                            crate::ui::styled_text_input(
                                "tr-lang-search",
                                app.translate_lang_search_input.downgrade(),
                                w.t("Rechercher une langue…", "Search a language…"),
                                gpui::rgba(0),
                                gpui::rgba(0),
                                t.c(t.t1),
                                t.c(t.t3),
                            )
                            .w_full()
                            .min_w_0()
                            .text_size(crate::theme::fsz(12.5)),
                        ),
                )
                .when(has_query, |row| {
                    row.child(
                        icon_button("tr-lang-search-clear", 18., crate::assets::icon("x", 11., t.c(t.t3)), t.c(t.s3))
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Effacer", "Clear"))
                            .rounded_full()
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|this, _, _, cx| {
                                    cx.stop_propagation();
                                    this.translate_lang_search_input
                                        .update(cx, |s, cx| s.emplace("", cx));
                                    cx.notify();
                                }),
                            ),
                    )
                }),
        )
        .into_any_element()
}

/// Recent picks (when search is empty) followed by a compact 2-column filtered language grid.
fn languages(
    app: &RooftopApp,
    mut card: Card,
    id: &str,
    current: Option<&str>,
    query: &str,
    pick: impl Fn(&mut RooftopApp, &'static str, &mut Context<RooftopApp>) + Clone + 'static,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Card {
    use gpui::{FontWeight, MouseButton, SharedString, div, px};
    if query.trim().is_empty() {
        let recents: Vec<&'static crate::translate::TranslateLang> = app
            .store
            .recent_translate_langs
            .iter()
            .filter_map(|c| crate::translate::translate_lang_info(c))
            .take(crate::translate::TRANSLATE_RECENT_MAX)
            .collect();
        if !recents.is_empty() {
            let mut pills = div()
                .px(px(4.))
                .pb(px(4.))
                .flex()
                .flex_wrap()
                .gap(px(4.));
            for lang in recents {
                let active = current == Some(lang.code);
                let pick = pick.clone();
                pills = pills.child(
                    div()
                        .id(SharedString::from(format!("{id}-recent-{}", lang.code)))
                        .px(px(8.))
                        .py(px(4.))
                        .rounded(px(7.))
                        .border_1()
                        .border_color(if active {
                            t.ca(t.accent, 0x88)
                        } else {
                            t.hairline()
                        })
                        .bg(if active {
                            t.ca(t.accent, 0x26)
                        } else {
                            t.c(t.s3)
                        })
                        .hover(|s| s.bg(t.ca(t.accent, 0x20)).border_color(t.ca(t.accent, 0x66)))
                        .cursor_pointer()
                        .text_size(crate::theme::fsz(11.5))
                        .font_weight(if active { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                        .text_color(if active { t.c(t.accent_soft) } else { t.c(t.t1) })
                        .on_mouse_down(
                            MouseButton::Left,
                            cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                pick(this, lang.code, cx);
                                cx.notify();
                            }),
                        )
                        .child(lang.native),
                );
            }
            card = card
                .child(super::pieces::menu_sec(w.t("Récents", "Recent"), t))
                .child(pills);
        }
    }

    let matched = crate::translate::filter_translate_langs(query);
    card = card.child(menu_sep(t));
    if matched.is_empty() {
        return card.child(
            div()
                .px(px(10.))
                .py(px(14.))
                .text_center()
                .text_size(crate::theme::fsz(12.))
                .text_color(t.c(t.t3))
                .child(w.t("Aucune langue trouvée", "No language found")),
        );
    }

    let mut grid = div()
        .px(px(2.))
        .pb(px(2.))
        .flex()
        .flex_col()
        .gap(px(3.));
    for pair in matched.chunks(2) {
        let mut row = div().w_full().flex().items_stretch().gap(px(4.));
        for &lang in pair {
            let code = lang.code;
            let active = current == Some(code);
            let hint = w.t(lang.fr, lang.en);
            let show_hint = !hint.eq_ignore_ascii_case(lang.native);
            let pick = pick.clone();
            row = row.child(
                div()
                    .id(SharedString::from(format!("{id}-{code}")))
                    .flex_1()
                    .min_w_0()
                    .px(px(8.))
                    .py(px(6.))
                    .rounded(px(8.))
                    .border_1()
                    .border_color(if active {
                        t.ca(t.accent, 0x70)
                    } else {
                        gpui::rgba(0)
                    })
                    .bg(if active {
                        t.ca(t.accent, 0x22)
                    } else {
                        gpui::rgba(0)
                    })
                    .hover(|s| s.bg(t.c(t.s3)))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap(px(4.))
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            pick(this, code, cx);
                            cx.notify();
                        }),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .flex()
                            .flex_col()
                            .child(
                                div()
                                    .truncate()
                                    .text_size(crate::theme::fsz(12.5))
                                    .font_weight(if active {
                                        FontWeight::SEMIBOLD
                                    } else {
                                        FontWeight::MEDIUM
                                    })
                                    .text_color(if active {
                                        t.c(t.accent_soft)
                                    } else {
                                        t.c(t.t1)
                                    })
                                    .child(lang.native),
                            )
                            .when(show_hint, |col| {
                                col.child(
                                    div()
                                        .truncate()
                                        .text_size(crate::theme::fsz(10.5))
                                        .text_color(t.c(t.t3))
                                        .child(hint),
                                )
                            }),
                    )
                    .when(active, |cell| {
                        cell.child(crate::assets::icon("check", 12., t.c(t.accent_soft)))
                    }),
            );
        }
        if pair.len() == 1 {
            row = row.child(div().flex_1().min_w_0());
        }
        grid = grid.child(row);
    }
    card.child(grid)
}
