//! The settings: six dedicated category pages, a prominent top search bar that searches across all of them, and clean navigation beside them.

mod account;
mod agent;
mod appearance;
mod audio;
mod keys;
mod nav;
mod notifications;
pub(crate) mod profile;
mod search;
pub(in crate::ui) mod styled_preview;

use gpui::{AnyElement, Context, Div, Focusable, FontWeight, Window, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    theme::{ThemeTokens, fsz},
    ui::{
        RooftopApp, pieces::settings::hint, settings::search::settings_query_tokens,
        styled_text_input,
    },
};
use crate::ui::pieces::button::icon_button;

pub fn render_settings(
    app: &mut RooftopApp,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> impl IntoElement {
    if app.settings_search_needs_clear {
        app.settings_search_needs_clear = false;
        app.settings_search_input.update(cx, |s, cx| s.emplace("", cx));
    }

    let w = Words::new(app.store.lang);
    let win_w: f32 = window.viewport_size().width.into();
    let narrow = win_w < 740.0;

    let query = app.settings_search_input.read(cx).as_str().to_string();
    let tokens = settings_query_tokens(&query);
    let searching = !tokens.is_empty();

    // Render all sections when searching (cross-section results + per-tab match counts),
    // or ONLY the active category tab during normal browsing so the page stays calm and focused.
    let active_idx = RooftopApp::settings_section_index(app.settings_tab);
    let sections: [Option<(usize, AnyElement)>; 6] = if searching {
        [
            profile::render_tab_profile(app, t, &tokens, cx),
            audio::render_tab_audio(app, t, &tokens, cx),
            notifications::render_tab_notifications(app, t, &tokens, cx),
            appearance::render_tab_appearance(app, t, &tokens, cx),
            agent::render_tab_agent(app, t, &tokens, cx),
            account::render_tab_account(app, t, &tokens, cx),
        ]
    } else {
        let mut only: [Option<(usize, AnyElement)>; 6] = [None, None, None, None, None, None];
        only[active_idx] = match active_idx {
            0 => profile::render_tab_profile(app, t, &tokens, cx),
            1 => audio::render_tab_audio(app, t, &tokens, cx),
            2 => notifications::render_tab_notifications(app, t, &tokens, cx),
            3 => appearance::render_tab_appearance(app, t, &tokens, cx),
            4 => agent::render_tab_agent(app, t, &tokens, cx),
            _ => account::render_tab_account(app, t, &tokens, cx),
        };
        only
    };
    let found = sections.each_ref().map(|s| s.as_ref().map_or(0, |(n, _)| *n));
    let total_matches: usize = found.iter().sum();
    let nothing = searching && total_matches == 0;

    let pad_x = if narrow { px(14.) } else { px(32.) };

    let scroll_body = div()
        .id("settings-scroll")
        .flex_1()
        .min_h_0()
        .w_full()
        .overflow_x_hidden()
        .overflow_y_scroll()
        .track_scroll(&app.settings_scroll)
        .on_scroll_wheel(cx.listener(|this, ev, window, cx| {
            this.handle_settings_wheel(ev, window, cx);
        }))
        .flex()
        .flex_col()
        .items_center()
        .px(pad_x)
        .pt_6()
        .pb_6()
        .when(nothing, |page| page.child(no_match(w, t, cx)))
        .when(!nothing, |page| page.children(stack(sections, t)));

    let content_shell = div()
        .size_full()
        .when(!narrow, |d| {
            d.rounded(px(16.))
                .border_1()
                .border_color(t.hairline())
                .overflow_hidden()
        })
        .bg(t.ca(t.s1, 0x66))
        .flex()
        .flex_col()
        .child(top_search_header(app, &query, searching, total_matches, pad_x, w, t, cx))
        .child(
            div()
                .id("settings-scroll-wrap")
                .relative()
                .flex_1()
                .min_h_0()
                .w_full()
                .flex()
                .flex_col()
                .on_hover(cx.listener(|this, hovered, _, cx| {
                    this.set_scrollbar_container_hover("settings", *hovered, cx);
                }))
                .child(scroll_body)
                .child(crate::ui::scrollbar::overlay_scrollbar(
                    "settings",
                    app.settings_scroll.clone(),
                    t,
                    app,
                    cx.entity().downgrade(),
                )),
        );

    let rtl = crate::i18n::is_rtl(app.store.lang);
    div()
        .flex_1()
        .min_h_0()
        .w_full()
        .flex()
        .when(narrow, |d| d.flex_col())
        .when(!narrow && rtl, |d| d.flex_row_reverse())
        .bg(t.shell_panel_bg(t.s0))
        .child(nav::nav(app, &query, found, win_w, narrow, w, t, cx))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .min_h_0()
                .h_full()
                .when(!narrow && !rtl, |d| d.pr_3().pb_3())
                .when(!narrow && rtl, |d| d.pl_3().pb_3())
                .child(content_shell),
        )
}

/// Prominent sticky search bar anchored above the settings canvas.
#[allow(clippy::too_many_arguments)]
fn top_search_header(
    app: &RooftopApp,
    query: &str,
    searching: bool,
    total_matches: usize,
    pad_x: gpui::Pixels,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let shortcut = if cfg!(target_os = "macos") { "⌘F" } else { "Ctrl F" };
    let count_label = if total_matches == 1 {
        w.t("1 résultat", "1 result").to_string()
    } else {
        format!("{total_matches} {}", w.t("résultats", "results"))
    };
    div()
        .w_full()
        .flex_shrink_0()
        .px(pad_x)
        .py(px(12.))
        .bg(t.shell_header_bg(t.s0))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .justify_center()
        .child(
            div()
                .id("settings-search-box")
                .w_full()
                .max_w(px(760.))
                .min_h(px(42.))
                .px(px(12.))
                .rounded(px(11.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(if searching {
                    t.c(t.accent)
                } else {
                    t.hairline_strong()
                })
                .flex()
                .items_center()
                .gap(px(9.))
                .cursor_text()
                .on_mouse_down(
                    gpui::MouseButton::Left,
                    cx.listener(|this, _, window, cx| {
                        let fh = this.settings_search_input.focus_handle(cx);
                        window.focus(&fh, cx);
                        cx.notify();
                    }),
                )
                .on_click(cx.listener(|this, _, window, cx| {
                    let fh = this.settings_search_input.focus_handle(cx);
                    window.focus(&fh, cx);
                    cx.notify();
                }))
                .child(div().flex_shrink_0().child(icon(
                    "search",
                    15.,
                    if searching { t.c(t.accent_soft) } else { t.c(t.t3) },
                )))
                .child(
                    styled_text_input(
                        "settings-search-input",
                        app.settings_search_input.downgrade(),
                        w.t(
                            "Rechercher un réglage… (micro, thème, coffre, raccourci, overlay…)",
                            "Search settings… (mic, theme, vault, hotkey, overlay…)",
                        ),
                        gpui::rgba(0),
                        gpui::rgba(0),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .flex_1()
                    .min_w_0()
                    .py(px(8.))
                    .px_0()
                    .border_0()
                    .text_size(fsz(13.5)),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .when(query.is_empty(), |el| {
                            el.child(
                                div()
                                    .px(px(7.))
                                    .py(px(2.))
                                    .rounded(px(6.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.hairline())
                                    .text_size(fsz(11.))
                                    .font_weight(FontWeight::MEDIUM)
                                    .text_color(t.c(t.t3))
                                    .child(shortcut),
                            )
                        })
                        .when(!query.is_empty(), |el| {
                            el.when(searching, |el| {
                                el.child(
                                    div()
                                        .px(px(8.))
                                        .py(px(2.))
                                        .rounded_full()
                                        .bg(if total_matches > 0 {
                                            t.ca(t.accent, 0x22)
                                        } else {
                                            t.c(t.s2)
                                        })
                                        .text_size(fsz(11.))
                                        .font_weight(FontWeight::SEMIBOLD)
                                        .text_color(if total_matches > 0 {
                                            t.c(t.accent_soft)
                                        } else {
                                            t.c(t.t3)
                                        })
                                        .child(count_label),
                                )
                            })
                            .child(
                                icon_button("settings-search-clear", 22., icon("x", 12., t.c(t.t2)), t.c(t.s3))
                                    .role(gpui::Role::Button)
                                    .aria_label(w.t("Effacer la recherche", "Clear search"))
                                    .rounded_full()
                                    .bg(t.c(t.s2))
                                    .on_click(cx.listener(|this, _, _, cx| {
                                        this.settings_search_input
                                            .update(cx, |s, cx| s.emplace("", cx));
                                        cx.notify();
                                    })),
                            )
                        }),
                ),
        )
}

/// The sections one under the other, a line between two.
fn stack(sections: [Option<(usize, AnyElement)>; 6], t: ThemeTokens) -> Vec<Div> {
    let shown: Vec<_> = sections.into_iter().flatten().collect();
    let last = shown.len().saturating_sub(1);
    shown
        .into_iter()
        .enumerate()
        .map(|(i, (_, section))| {
            div()
                .w_full()
                .max_w(px(760.))
                .flex_shrink_0()
                .when(i > 0, |d| {
                    d.mt_8()
                        .pt_8()
                        .border_t_1()
                        .border_color(t.c(t.border_subtle))
                })
                .when(i == last, |d| d.pb_16())
                .flex()
                .flex_col()
                .gap_5()
                .child(section)
        })
        .collect()
}

/// The search finds nothing: what to try, and a way back.
fn no_match(w: Words, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> Div {
    div()
        .w_full()
        .max_w(px(760.))
        .my_12()
        .p_8()
        .rounded(px(16.))
        .bg(t.c(t.s1))
        .border_1()
        .border_color(t.c(t.border))
        .flex()
        .flex_col()
        .items_center()
        .gap_3()
        .child(
            div()
                .w(px(44.))
                .h(px(44.))
                .rounded_full()
                .bg(t.c(t.s2))
                .flex()
                .items_center()
                .justify_center()
                .child(icon("search", 20., t.c(t.t3))),
        )
        .child(
            div()
                .text_base()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .child(w.t("Aucun réglage trouvé", "No matching settings")),
        )
        .child(hint(
            w.t(
                "Essaie un autre mot-clé (ex. micro, thème, police, coffre, raccourci, overlay).",
                "Try another keyword (e.g. mic, theme, font, vault, shortcut, overlay).",
            ),
            t,
        ))
        .child(
            div()
                .id("settings-search-empty-clear")
                .role(gpui::Role::Button)
                .aria_label(w.t("Effacer la recherche", "Clear search"))
                .mt_1()
                .min_h(px(34.))
                .py(px(6.))
                .px_4()
                .rounded(px(9.))
                .bg(t.btn_soft_bg())
                .border_1()
                .border_color(t.hairline_strong())
                .hover(|s| s.bg(t.btn_soft_hover_bg()))
                .flex()
                .items_center()
                .text_xs()
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    this.settings_search_input.update(cx, |s, cx| s.emplace("", cx));
                    cx.notify();
                }))
                .child(w.t("Effacer la recherche", "Clear search")),
        )
}
