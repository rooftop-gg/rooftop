//! Unicode 16.0 Emoji Picker: instant FR/EN search with Enter-to-pick, frecency, server emojis, and 9-category dock.

use gpui::{
    AnyElement, Context, Div, FontWeight, ObjectFit, SharedString, div, img, prelude::*, px, rgba,
};

use crate::{
    assets::icon,
    i18n::Words,
    protocol::CustomEmoji,
    theme::ThemeTokens,
    ui::{RooftopApp, styled_text_input},
};
use crate::ui::pieces::button::icon_button;
use crate::ui::pieces::badge::caps_title;

const MAX_SEARCH_RESULTS: usize = 120;

pub(super) fn emoji_tab(
    app: &RooftopApp,
    searching: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let em_q = app.emoji_search_input.read(cx).as_str().trim().to_string();
    let search_bar = div()
        .flex_none()
        .child(
            super::field_edge(div(), searching, t)
                .id("em-search")
                .role(gpui::Role::Group)
                .flex()
                .items_center()
                .gap_2()
                .px(px(2.))
                .h(px(36.))
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .child(
                    styled_text_input(
                        "em-search-input",
                        app.emoji_search_input.downgrade(),
                        w.t("Rechercher un emoji…", "Search emojis…"),
                        rgba(0),
                        rgba(0),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .flex_1()
                    .h(px(28.))
                    .py(px(5.))
                    .text_size(crate::theme::fsz(13.)),
                )
                .when(!em_q.is_empty(), |row| {
                    row.child(
                        icon_button("em-search-clear", 20., icon("x", 11., t.c(t.t3)), t.c(t.s2))
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Effacer la recherche", "Clear search"))
                            .rounded(px(5.))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.emoji_search_input
                                    .update(cx, |s, cx| s.emplace("", cx));
                                cx.notify();
                            })),
                    )
                }),
        );

    let mut body = div().flex().flex_col().gap(px(10.));

    // Custom server emojis at the top (in server rooms)
    let is_dm_ctx = app.picks_for_dm()
        || app.react_target.as_ref().is_some_and(|(is_dm, _, _)| *is_dm);
    let server_emojis = if is_dm_ctx {
        Vec::new()
    } else {
        app.custom_emojis.clone()
    };

    if !em_q.is_empty() {
        body = found_emojis(body, app, &server_emojis, &em_q, w, t, cx);
    } else {
        body = category_emojis(body, app, &server_emojis, is_dm_ctx, w, t, cx);
    }

    let dock = category_dock(app, !em_q.is_empty(), w, t, cx);

    div()
        .flex_1()
        .min_h_0()
        .flex()
        .flex_col()
        .gap(px(8.))
        .child(search_bar)
        .child(
            div()
                .id("em-scroll")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .child(body),
        )
        .child(dock)
        .into_any_element()
}

/// Fixed bottom category bar (`Recents` + 9 Unicode 16.0 category tabs).
fn category_dock(
    app: &RooftopApp,
    searching: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let active_cat = app.emoji_active_cat;
    let rec_on = !searching && active_cat.is_none();

    let mut bar = div()
        .flex_shrink_0()
        .pt(px(6.))
        .border_t_1()
        .border_color(t.c(t.border))
        .flex()
        .items_center()
        .justify_between()
        .gap(px(2.))
        .child(
            div()
                .id("em-cat-recent")
                .role(gpui::Role::Button)
                .aria_label(w.t("Les plus utilisés", "Frequently used"))
                .flex_1()
                .h(px(30.))
                .rounded(px(8.))
                .bg(if rec_on { t.c(t.chosen) } else { rgba(0) })
                .hover(|s| s.bg(if rec_on { t.c(t.chosen) } else { t.c(t.s2) }))
                .flex()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .tooltip(crate::ui::tooltip_pill(
                    w.t("Les plus utilisés", "Frequently used").to_string(),
                    t,
                ))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.emoji_active_cat = None;
                    if !this.emoji_search_input.read(cx).as_str().is_empty() {
                        this.emoji_search_input.update(cx, |s, cx| s.emplace("", cx));
                    }
                    cx.notify();
                }))
                .child(icon("clock", 14., if rec_on { t.c(t.t1) } else { t.c(t.t3) })),
        );

    for (idx, cat) in crate::emoji_catalog::EMOJI_CATEGORIES.iter().enumerate() {
        let on = !searching && active_cat == Some(idx);
        let tip = w.t(&cat.fr, &cat.en).to_string();
        bar = bar.child(
            div()
                .id(SharedString::from(format!("em-cat-{}", cat.id)))
                .role(gpui::Role::Button)
                .aria_label(tip.clone())
                .flex_1()
                .h(px(30.))
                .rounded(px(8.))
                .bg(if on { t.c(t.chosen) } else { rgba(0) })
                .hover(|s| s.bg(if on { t.c(t.chosen) } else { t.c(t.s2) }))
                .flex()
                .items_center()
                .justify_center()
                .font(crate::theme::rooftop_emoji_font())
                .text_size(crate::theme::fsz(15.))
                .opacity(if on { 1.0 } else { 0.72 })
                .cursor_pointer()
                .tooltip(crate::ui::tooltip_pill(tip, t))
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.emoji_active_cat = Some(idx);
                    if !this.emoji_search_input.read(cx).as_str().is_empty() {
                        this.emoji_search_input.update(cx, |s, cx| s.emplace("", cx));
                    }
                    cx.notify();
                }))
                .child(cat.icon.clone()),
        );
    }

    bar
}

fn render_custom_emoji_cell(
    app: &RooftopApp,
    ce: &CustomEmoji,
    id: String,
    highlighted: bool,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let token = format!(":{}:", ce.name);
    let tok_c = token.clone();
    let tip = token.clone();
    let child_el: AnyElement = if let Some(im) = app.custom_emoji_image(&ce.file_id) {
        img(im)
            .w(crate::theme::fsz(20.)) // design-ok: matches Unicode picker glyph size
            .h(crate::theme::fsz(20.)) // design-ok: matches Unicode picker glyph size
            .object_fit(ObjectFit::Contain)
            .into_any_element()
    } else {
        div()
            .text_size(crate::theme::fsz(10.))
            .text_color(t.c(t.t3))
            .child(ce.name.clone())
            .into_any_element()
    };
    div()
        .id(SharedString::from(id))
        .role(gpui::Role::Button)
        .aria_label(token.clone())
        .w(px(36.))
        .h(px(36.))
        .rounded(px(8.))
        .bg(if highlighted { t.c(t.s3) } else { t.c(t.s2) })
        .when(highlighted, |d| d.border_1().border_color(t.ca(t.accent, 0xAA)))
        .hover(|s| s.bg(t.c(t.s3)))
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tooltip(crate::ui::tooltip_pill(tip, t))
        .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, window, cx| {
            this.apply_picked_emoji(&tok_c, ev.modifiers().shift, window, cx);
        }))
        .child(child_el)
        .into_any_element()
}

fn render_unicode_emoji_cell(
    glyph: &'static str,
    keywords: &'static str,
    id: String,
    highlighted: bool,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let tip = keywords
        .split_whitespace()
        .take(3)
        .collect::<Vec<_>>()
        .join(" · ");
    div()
        .id(SharedString::from(id))
        .role(gpui::Role::Button)
        .aria_label(glyph)
        .w(px(36.))
        .h(px(36.))
        .rounded(px(8.))
        .bg(if highlighted { t.c(t.s3) } else { t.c(t.s2) })
        .when(highlighted, |d| d.border_1().border_color(t.ca(t.accent, 0xAA)))
        .hover(|s| s.bg(t.c(t.s3)))
        .flex()
        .items_center()
        .justify_center()
        .font(crate::theme::rooftop_emoji_font())
        .text_size(crate::theme::fsz(20.))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip_pill(tip, t))
        .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, window, cx| {
            this.apply_picked_emoji(glyph, ev.modifiers().shift, window, cx);
        }))
        .child(glyph)
        .into_any_element()
}

fn section_header(label: String, hint: Option<&str>, t: ThemeTokens) -> Div {
    div()
        .flex()
        .items_center()
        .justify_between()
        .child(
            caps_title(label, t)
                .font_weight(FontWeight::BOLD),
        )
        .when_some(hint, |row, h| {
            row.child(
                div()
                    .text_size(crate::theme::fsz(10.))
                    .text_color(t.c(t.t3))
                    .child(h.to_string()),
            )
        })
}

/// What the search finds: matching server emojis, then Unicode 16.0 results with #1 Enter highlight.
fn found_emojis(
    mut body: Div,
    app: &RooftopApp,
    server_emojis: &[CustomEmoji],
    em_q: &str,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    let matched_custom: Vec<_> = server_emojis
        .iter()
        .filter(|ce| crate::emoji_catalog::matches_custom_emoji_query(&ce.name, em_q))
        .collect();
    let matched_unicode = crate::emoji_catalog::search_unicode_emojis(em_q);

    if !matched_custom.is_empty() {
        let mut cgrid = div().flex().flex_wrap().gap(px(4.));
        for (idx, ce) in matched_custom.iter().enumerate() {
            cgrid = cgrid.child(render_custom_emoji_cell(
                app,
                ce,
                format!("em-q-srv-{}", ce.id),
                idx == 0,
                t,
                cx,
            ));
        }
        body = body
            .child(section_header(
                w.t("EMOJIS DU SERVEUR", "SERVER EMOJIS").to_string(),
                Some(w.t("Entrée ↵", "Enter ↵")),
                t,
            ))
            .child(cgrid);
    }

    if !matched_unicode.is_empty() {
        let mut ugrid = div().flex().flex_wrap().gap(px(4.));
        for (idx, entry) in matched_unicode.iter().take(MAX_SEARCH_RESULTS).enumerate() {
            let is_top_pick = matched_custom.is_empty() && idx == 0;
            ugrid = ugrid.child(render_unicode_emoji_cell(
                entry.glyph.as_str(),
                entry.keywords.as_str(),
                format!("em-q-u-{idx}"),
                is_top_pick,
                t,
                cx,
            ));
        }
        body = body
            .child(section_header(
                w.t("RÉSULTATS", "RESULTS").to_string(),
                matched_custom
                    .is_empty()
                    .then_some(w.t("Entrée ↵", "Enter ↵")),
                t,
            ))
            .child(ugrid);
    }

    if matched_custom.is_empty() && matched_unicode.is_empty() {
        body = body.child(
            div()
                .py_4()
                .text_xs()
                .text_color(t.c(t.t3))
                .child(w.t("Aucun emoji trouvé.", "No emoji found.")),
        );
    }
    body
}

/// Active category view: default `None` shows Server + Frequently Used + Smileys; `Some(i)` shows category `i`.
fn category_emojis(
    mut body: Div,
    app: &RooftopApp,
    server_emojis: &[CustomEmoji],
    is_dm_ctx: bool,
    w: Words,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> Div {
    if let Some(cat_idx) = app.emoji_active_cat
        && let Some(cat) = crate::emoji_catalog::EMOJI_CATEGORIES.get(cat_idx)
    {
        let mut sgrid = div().flex().flex_wrap().gap(px(4.));
        for (idx, entry) in cat.emojis.iter().enumerate() {
            sgrid = sgrid.child(render_unicode_emoji_cell(
                entry.glyph.as_str(),
                entry.keywords.as_str(),
                format!("em-{}-{idx}", cat.id),
                false,
                t,
                cx,
            ));
        }
        return body
            .child(section_header(
                w.t(&cat.fr, &cat.en).to_uppercase(),
                Some(&format!("{}", cat.emojis.len())),
                t,
            ))
            .child(sgrid);
    }

    // Default open view: Server emojis + Frequently used + Smileys (zero extra clicks needed)
    if !server_emojis.is_empty() {
        let mut cgrid = div().flex().flex_wrap().gap(px(4.));
        for ce in server_emojis {
            cgrid = cgrid.child(render_custom_emoji_cell(
                app,
                ce,
                format!("em-srv-{}", ce.id),
                false,
                t,
                cx,
            ));
        }
        body = body
            .child(section_header(
                w.t("EMOJIS DU SERVEUR", "SERVER EMOJIS").to_string(),
                None,
                t,
            ))
            .child(cgrid);
    }

    let frequent = app.frequent_emojis_for_context(16, is_dm_ctx);
    if !frequent.is_empty() {
        let mut rgrid = div().flex().flex_wrap().gap(px(4.));
        for (idx, em) in frequent.into_iter().enumerate() {
            let em_c = em.clone();
            let child_el: AnyElement =
                if let Some(cn) = crate::protocol::custom_emoji_token_name(&em) {
                    if let Some(ce) = server_emojis.iter().find(|c| c.name == cn) {
                        if let Some(im) = app.custom_emoji_image(&ce.file_id) {
                            img(im)
                                .w(crate::theme::fsz(20.)) // design-ok: matches Unicode picker glyph size
                                .h(crate::theme::fsz(20.)) // design-ok: matches Unicode picker glyph size
                                .object_fit(ObjectFit::Contain)
                                .into_any_element()
                        } else {
                            div()
                                .text_size(crate::theme::fsz(10.))
                                .text_color(t.c(t.t3))
                                .child(em.clone())
                                .into_any_element()
                        }
                    } else {
                        div()
                            .font(crate::theme::rooftop_emoji_font())
                            .text_size(crate::theme::fsz(20.))
                            .child(em.clone())
                            .into_any_element()
                    }
                } else {
                    div()
                        .font(crate::theme::rooftop_emoji_font())
                        .text_size(crate::theme::fsz(20.))
                        .child(em.clone())
                        .into_any_element()
                };
            rgrid = rgrid.child(
                div()
                    .id(SharedString::from(format!("em-rec-{idx}")))
                    .role(gpui::Role::Button)
                    .aria_label(em.clone())
                    .w(px(36.))
                    .h(px(36.))
                    .rounded(px(8.))
                    .bg(t.c(t.s2))
                    .hover(|s| s.bg(t.c(t.s3)))
                    .flex()
                    .items_center()
                    .justify_center()
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, window, cx| {
                        this.apply_picked_emoji(&em_c, ev.modifiers().shift, window, cx);
                    }))
                    .child(child_el),
            );
        }
        body = body
            .child(section_header(
                w.t("LES PLUS UTILISÉS", "FREQUENTLY USED").to_string(),
                None,
                t,
            ))
            .child(rgrid);
    }

    if let Some(smileys) = crate::emoji_catalog::EMOJI_CATEGORIES.first() {
        let mut sgrid = div().flex().flex_wrap().gap(px(4.));
        for (idx, entry) in smileys.emojis.iter().enumerate() {
            sgrid = sgrid.child(render_unicode_emoji_cell(
                entry.glyph.as_str(),
                entry.keywords.as_str(),
                format!("em-def-{idx}"),
                false,
                t,
                cx,
            ));
        }
        body = body
            .child(section_header(
                w.t(&smileys.fr, &smileys.en).to_uppercase(),
                None,
                t,
            ))
            .child(sgrid);
    }

    body
}
