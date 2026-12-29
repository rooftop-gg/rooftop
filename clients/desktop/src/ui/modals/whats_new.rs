//! What's new: live multi-locale release notes from `dl.rooftop.gg/notes.json`, grouped by day.

use gpui::{Context, Div, FontWeight, HighlightStyle, SharedString, StyledText, div, prelude::*, px};

use crate::{
    assets::icon,
    i18n::Words,
    theme::ThemeTokens,
    updater::{ReleaseLangNotes, RemoteReleaseNote, UpdateStatus},
    ui::{RooftopApp, motion},
};
use crate::ui::pieces::modal::modal_card;
use crate::ui::pieces::button::{Kind, icon_button, text_button};

fn pick_lang_block<'a>(rn: &'a RemoteReleaseNote, is_fr: bool, extra_code: Option<&str>) -> &'a ReleaseLangNotes {
    if is_fr {
        return &rn.fr;
    }
    if let Some(code) = extra_code {
        if let Some(block) = rn.i18n.get(code) {
            if !block.new.is_empty() || !block.better.is_empty() || !block.fixed.is_empty() {
                return block;
            }
        }
        if code == "es-419" {
            if let Some(block) = rn.i18n.get("es") {
                if !block.new.is_empty() || !block.better.is_empty() || !block.fixed.is_empty() {
                    return block;
                }
            }
        }
    }
    &rn.en
}

fn format_release_date(iso: &str, is_fr: bool) -> String {
    let mut parts = iso.trim().split('-');
    let (Some(y), Some(m), Some(d), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return iso.to_string();
    };
    if y.len() != 4 || !y.chars().all(|c| c.is_ascii_digit()) {
        return iso.to_string();
    }
    let Ok(month) = m.parse::<usize>() else {
        return iso.to_string();
    };
    let Ok(day) = d.parse::<u32>() else {
        return iso.to_string();
    };
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return iso.to_string();
    }
    if is_fr {
        const FR_MONTHS: [&str; 12] = [
            "janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc.",
        ];
        return format!("{day} {} {y}", FR_MONTHS[month - 1]);
    }
    match crate::i18n::extra() {
        Some("es" | "es-419") => {
            const ES_MONTHS: [&str; 12] = [
                "ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic",
            ];
            format!("{day} {} {y}", ES_MONTHS[month - 1])
        }
        Some("pt" | "pt-PT") => {
            const PT_MONTHS: [&str; 12] = [
                "jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez",
            ];
            format!("{day} {} {y}", PT_MONTHS[month - 1])
        }
        Some("de") => {
            const DE_MONTHS: [&str; 12] = [
                "Jan.", "Feb.", "März", "Apr.", "Mai", "Juni", "Juli", "Aug.", "Sep.", "Okt.", "Nov.", "Dez.",
            ];
            format!("{day}. {} {y}", DE_MONTHS[month - 1])
        }
        Some("ja") => format!("{y}年{month}月{day}日"),
        Some("zh-CN" | "zh-TW") => format!("{y}年{month}月{day}日"),
        Some("ar") => {
            const AR_MONTHS: [&str; 12] = [
                "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
                "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
            ];
            format!("{day} {} {y}", AR_MONTHS[month - 1])
        }
        _ => {
            const EN_MONTHS: [&str; 12] = [
                "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
            ];
            format!("{} {day}, {y}", EN_MONTHS[month - 1])
        }
    }
}

/// A version's notes, resolved to the reader's language.
struct MergedNote {
    version: String,
    date: String,
    title: Option<String>,
    new_items: Vec<String>,
    better_items: Vec<String>,
    fixed_items: Vec<String>,
}

/// Consecutive same-day patches grouped into one readable daily card.
struct DayReleaseCard {
    date: String,
    newest_version: String,
    oldest_version: String,
    titles: Vec<String>,
    new_items: Vec<String>,
    better_items: Vec<String>,
    fixed_items: Vec<String>,
}

/// Which card holds the newest changes already included in `running` (`shared/notes.ts` `currentBlock`).
fn current_card(running: u32, cards: &[DayReleaseCard]) -> Option<usize> {
    let number = |v: &str| crate::updater::parse_semver(v).0;
    cards.iter().position(|c| number(&c.oldest_version) <= running)
}

fn push_unique(dst: &mut Vec<String>, items: &[String]) {
    for line in items {
        if !dst.iter().any(|existing| existing == line) {
            dst.push(line.clone());
        }
    }
}

fn group_notes_by_day(merged: &[MergedNote]) -> Vec<DayReleaseCard> {
    let mut cards: Vec<DayReleaseCard> = Vec::new();
    for rel in merged {
        if rel.new_items.is_empty() && rel.better_items.is_empty() && rel.fixed_items.is_empty() {
            continue;
        }
        if let Some(last) = cards.last_mut().filter(|c| !rel.date.is_empty() && c.date == rel.date) {
            last.oldest_version = rel.version.clone();
            if let Some(title) = &rel.title
                && !last.titles.iter().any(|t| t == title)
            {
                last.titles.push(title.clone());
            }
            push_unique(&mut last.new_items, &rel.new_items);
            push_unique(&mut last.better_items, &rel.better_items);
            push_unique(&mut last.fixed_items, &rel.fixed_items);
        } else {
            let mut card = DayReleaseCard {
                date: rel.date.clone(),
                newest_version: rel.version.clone(),
                oldest_version: rel.version.clone(),
                titles: rel.title.clone().into_iter().collect(),
                new_items: Vec::new(),
                better_items: Vec::new(),
                fixed_items: Vec::new(),
            };
            push_unique(&mut card.new_items, &rel.new_items);
            push_unique(&mut card.better_items, &rel.better_items);
            push_unique(&mut card.fixed_items, &rel.fixed_items);
            cards.push(card);
        }
    }
    cards
}

/// Maximum version allowed in the What's New timeline: either the running version, or a ready/downloading update.
fn max_visible_version(running: u32, status: &UpdateStatus) -> u32 {
    let incoming = match status {
        UpdateStatus::Ready { version, .. }
        | UpdateStatus::Downloading { version, .. }
        | UpdateStatus::Installing { version } => crate::updater::parse_semver(version).0,
        UpdateStatus::Deferred { manifest } => manifest.major,
        _ => 0,
    };
    running.max(incoming)
}

pub(super) fn render_whats_new(app: &mut RooftopApp, max_w: f32, t: ThemeTokens, cx: &mut Context<RooftopApp>) -> impl IntoElement {
    let w = Words::new(app.store.lang);
    let is_fr = matches!(app.store.lang, crate::i18n::Lang::Fr);
    let filter = app.whats_new_filter;
    let running = crate::version::app_version();
    let max_ver = max_visible_version(running, &app.update_status);

    let filter_pill = |id: &'static str, kind: Option<&'static str>, label: &'static str, dot_col: Option<u32>| {
        let on = filter == kind;
        div()
            .id(id)
            .h(px(26.))
            .px(px(10.))
            .rounded_full()
            .bg(if on { t.ca(t.accent, 0x38) } else { t.c(t.s2) })
            .border_1()
            .border_color(if on { t.ca(t.accent, 0x85) } else { t.hairline() })
            .hover(|s| s.border_color(t.hairline_strong()))
            .flex()
            .items_center()
            .gap(px(5.))
            .text_size(crate::theme::fsz(12.))
            .font_weight(if on { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
            .text_color(if on { t.c(t.t1) } else { t.c(t.t2) })
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                this.whats_new_filter = kind;
                cx.notify();
            }))
            .when_some(dot_col, |el, col| {
                el.child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(col)))
            })
            .child(label)
    };

    let mut scroll_list = div()
        .id("wn-scroll")
        .flex_1()
        .min_h_0()
        .overflow_y_scroll()
        .px_4()
        .py_3()
        .flex()
        .flex_col()
        .gap_3();

    let merged = merged_notes(app, is_fr, max_ver);

    // When the user jumped across multiple releases (e.g. 3306 -> 3508), show one packed summary card
    // at the top merging every intermediate change included in the running version.
    if let Some(prev_ver) = app.upgraded_from_version {
        let entries: Vec<crate::updater::ReleaseSummaryEntry> = merged
            .iter()
            .filter_map(|rel| {
                let v = crate::updater::parse_semver(&rel.version).0;
                (v > 0).then(|| crate::updater::ReleaseSummaryEntry {
                    version: v,
                    new_items: rel.new_items.clone(),
                    better_items: rel.better_items.clone(),
                    fixed_items: rel.fixed_items.clone(),
                })
            })
            .collect();
        if let Some(packed) = crate::updater::build_packed_summary(&entries, prev_ver, running) {
            let show_new = (filter.is_none() || filter == Some("new")) && !packed.new_items.is_empty();
            let show_better = (filter.is_none() || filter == Some("better")) && !packed.better_items.is_empty();
            let show_fixed = (filter.is_none() || filter == Some("fixed")) && !packed.fixed_items.is_empty();
            if show_new || show_better || show_fixed {
                let count_label = w
                    .t("{0} mises à jour regroupées", "{0} updates packed")
                    .replace("{0}", &packed.release_count.to_string());
                let mut summary_card = div()
                    .p_3()
                    .rounded(px(12.))
                    .bg(t.ca(t.accent, 0x16))
                    .border_1()
                    .border_color(t.ca(t.accent, 0x72))
                    .flex()
                    .flex_col()
                    .gap(px(8.))
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .gap_2()
                            .child(
                                div()
                                    .flex()
                                    .items_center()
                                    .gap(px(7.))
                                    .child(icon("sparkles", 14., t.c(t.accent_soft)))
                                    .child(
                                        div()
                                            .text_size(crate::theme::fsz(13.))
                                            .font_weight(FontWeight::BOLD)
                                            .text_color(t.c(t.t1))
                                            .child(count_label),
                                    ),
                            )
                            .child(
                                div()
                                    .px(px(8.))
                                    .py(px(2.))
                                    .rounded(px(6.))
                                    .bg(t.c(t.s2))
                                    .border_1()
                                    .border_color(t.hairline_strong())
                                    .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                                    .text_size(crate::theme::fsz(11.))
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_color(t.c(t.t2))
                                    .child(format!("{} → {}", packed.from, packed.to)),
                            ),
                    );
                if show_new {
                    summary_card = add_group(summary_card, w.t("Nouveautés", "New"), t.green, &packed.new_items, is_fr, t);
                }
                if show_better {
                    summary_card = add_group(summary_card, w.t("Améliorations", "Improved"), t.accent_soft, &packed.better_items, is_fr, t);
                }
                if show_fixed {
                    summary_card = add_group(summary_card, w.t("Correctifs", "Fixed"), t.amber, &packed.fixed_items, is_fr, t);
                }
                scroll_list = scroll_list.child(summary_card);
            }
        }
    }

    let grouped = group_notes_by_day(&merged);
    let current = current_card(running, &grouped);
    let mut rendered_cards = 0usize;

    for (at, rel) in grouped.iter().enumerate() {
        let new_items = &rel.new_items;
        let better_items = &rel.better_items;
        let fixed_items = &rel.fixed_items;

        let show_new = (filter.is_none() || filter == Some("new")) && !new_items.is_empty();
        let show_better = (filter.is_none() || filter == Some("better")) && !better_items.is_empty();
        let show_fixed = (filter.is_none() || filter == Some("fixed")) && !fixed_items.is_empty();
        if !show_new && !show_better && !show_fixed {
            continue;
        }
        rendered_cards += 1;

        let is_current = current == Some(at);
        let is_upcoming = running > 0 && crate::updater::parse_semver(&rel.oldest_version).0 > running;
        let ver_badge = if rel.newest_version == rel.oldest_version {
            format!("Rooftop {}", rel.newest_version)
        } else {
            format!("Rooftop {} → {}", rel.oldest_version, rel.newest_version)
        };
        let mut card = div()
            .p_3()
            .rounded(px(12.))
            .bg(t.c(t.s2))
            .border_1()
            .border_color(if is_current { t.ca(t.accent, 0x66) } else { t.hairline() })
            .flex()
            .flex_col()
            .gap(px(8.))
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_2()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(7.))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(13.5))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t.c(t.t1))
                                    .child(format_release_date(&rel.date, is_fr)),
                            )
                            .when(is_current, |row| row.child(current_badge(w, t)))
                            .when(!is_current && is_upcoming, |row| row.child(upcoming_badge(w, t))),
                    )
                    .child(
                        div()
                            .px(px(8.))
                            .py(px(2.))
                            .rounded(px(6.))
                            .bg(t.c(t.s3))
                            .border_1()
                            .border_color(t.hairline_strong())
                            .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                            .text_size(crate::theme::fsz(11.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(t.t2))
                            .child(ver_badge),
                    ),
            );

        if let Some(title) = rel.titles.first() {
            card = card.child(
                div()
                    .text_size(crate::theme::fsz(13.5))
                    .line_height(crate::theme::fsz(19.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t1))
                    .child(title.clone()),
            );
        }

        if show_new {
            card = add_group(card, w.t("Nouveautés", "New"), t.green, new_items, is_fr, t);
        }
        if show_better {
            card = add_group(card, w.t("Améliorations", "Improved"), t.accent_soft, better_items, is_fr, t);
        }
        if show_fixed {
            card = add_group(card, w.t("Correctifs", "Fixed"), t.amber, fixed_items, is_fr, t);
        }

        scroll_list = scroll_list.child(card);
    }

    if rendered_cards == 0 {
        let empty_msg = if !grouped.is_empty() {
            w.t("Aucun changement dans cette catégorie.", "No changes in this category.")
        } else if !app.release_notes_fetched {
            w.t("Chargement des nouveautés…", "Loading release notes…")
        } else {
            w.t(
                "Impossible de charger les nouveautés hors ligne.",
                "Couldn't load release notes offline.",
            )
        };
        let mut empty = div()
            .py_6()
            .px_4()
            .flex()
            .flex_col()
            .items_center()
            .gap_3()
            .child(
                div()
                    .text_size(crate::theme::fsz(13.))
                    .text_color(t.c(t.t3))
                    .text_center()
                    .child(empty_msg),
            );
        if grouped.is_empty() && app.release_notes_fetched {
            empty = empty.child(
                text_button("wn-retry", Kind::Soft, w.t("Réessayer", "Retry"), t).on_click(cx.listener(
                    |this, _, _, cx| {
                        this.release_notes_fetched = false;
                        this.release_notes_failed = false;
                        this.fetch_release_notes();
                        cx.notify();
                    },
                )),
            );
        }
        scroll_list = scroll_list.child(empty);
    }

    let site_url = if is_fr {
        "https://rooftop.gg/changelog?lang=fr"
    } else {
        "https://rooftop.gg/changelog?lang=en"
    };

    modal_card(580., max_w, t)
        .h(px(520.))
        .child(
            div()
                .px_4()
                .py_3()
                .border_b_1()
                .border_color(t.hairline())
                .flex()
                .flex_col()
                .gap_2()
                .child(
                    div()
                        .flex()
                        .items_center()
                        .justify_between()
                        .gap_2()
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(icon("sparkles", 16., t.c(t.accent_soft)))
                                .child(
                                    div()
                                        .text_size(crate::theme::fsz(15.))
                                        .font_weight(FontWeight::BOLD)
                                        .text_color(t.c(t.t1))
                                        .child(w.whats_new()),
                                ),
                        )
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .gap_2()
                                .child(
                                    text_button(
                                        "wn-site",
                                        Kind::Quiet,
                                        w.t("Toutes les notes", "All releases"),
                                        t,
                                    )
                                    .h(px(28.))
                                    .px(px(10.))
                                    .text_size(crate::theme::fsz(12.))
                                    .on_click(move |_, _, _| {
                                        crate::os_shell::open_external(site_url);
                                    }),
                                )
                                .child(
                                    icon_button("wn-close-x", 28., icon("x", 15., t.c(t.t2)), t.c(t.s2))
                                        .role(gpui::Role::Button)
                                        .aria_label(w.t("Fermer", "Close"))
                                        .rounded(px(8.))
                                        .on_click(cx.listener(|this, _, _, cx| {
                                            this.active_modal = None;
                                            cx.notify();
                                        })),
                                ),
                        ),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.))
                        .text_color(t.c(t.t3))
                        .child(w.t(
                            "Les nouveautés, améliorations et correctifs de Rooftop, regroupés par journée.",
                            "What's new, improved, and fixed in Rooftop, grouped by day.",
                        )),
                )
                .child(
                    div()
                        .flex()
                        .flex_wrap()
                        .items_center()
                        .gap(px(6.))
                        .child(filter_pill("wn-f-all", None, w.t("Tout", "All"), None))
                        .child(filter_pill("wn-f-new", Some("new"), w.t("Nouveautés", "New"), Some(t.green)))
                        .child(filter_pill("wn-f-better", Some("better"), w.t("Améliorations", "Improved"), Some(t.accent_soft)))
                        .child(filter_pill("wn-f-fixed", Some("fixed"), w.t("Correctifs", "Fixed"), Some(t.amber))),
                ),
        )
        .child(scroll_list)
        .child(
            div()
                .px_4()
                .py_3()
                .border_t_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_between()
                .child(
                    div()
                        .font(crate::theme::rooftop_mono_font(gpui::FontWeight::NORMAL))
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(t.c(t.t3))
                        .child(format!("Rooftop {running}")),
                )
                .child(
                    text_button("wn-close", Kind::Primary, w.t("Compris", "Got it"), t)
                        .px_4()
                        .transitions(motion::tr_btn)
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.active_modal = None;
                            cx.notify();
                        })),
                ),
        )
}

/// Beside the newest release card already included in the running version.
fn current_badge(w: Words, t: ThemeTokens) -> Div {
    div()
        .px(px(7.))
        .py(px(2.))
        .rounded_full()
        .bg(t.ca(t.green, 0x26))
        .border_1()
        .border_color(t.ca(t.green, 0x66))
        .text_size(crate::theme::fsz(10.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.green))
        .child(w.t("Actuelle", "Latest"))
}

/// Beside a release included in an incoming ready/downloading update.
fn upcoming_badge(w: Words, t: ThemeTokens) -> Div {
    div()
        .px(px(7.))
        .py(px(2.))
        .rounded_full()
        .bg(t.ca(t.accent, 0x26))
        .border_1()
        .border_color(t.ca(t.accent, 0x66))
        .text_size(crate::theme::fsz(10.5))
        .font_weight(FontWeight::SEMIBOLD)
        .text_color(t.c(t.accent_soft))
        .child(w.t("À venir", "Upcoming"))
}

fn bullet_styled_text(line: &str, is_fr: bool, t: ThemeTokens) -> StyledText {
    let prefix = "• ";
    if let Some(colon) = line.find(':') {
        let head = line[..colon].trim();
        let rest = line[colon + 1..].trim();
        if !head.is_empty()
            && !rest.is_empty()
            && head.chars().count() <= 44
            && !head.contains('.')
            && !head.contains('!')
            && !head.contains('?')
        {
            let sep = if is_fr { " : " } else { ": " };
            let full = format!("{prefix}{head}{sep}{rest}");
            let start = prefix.len();
            let end = start + head.len() + sep.trim_end().len();
            return StyledText::new(SharedString::from(full)).with_highlights(vec![(
                start..end,
                HighlightStyle {
                    font_weight: Some(FontWeight::SEMIBOLD),
                    color: Some(gpui::rgb_to_hsla(t.c(t.t1))),
                    ..Default::default()
                },
            )]);
        }
    }
    StyledText::new(SharedString::from(format!("{prefix}{line}")))
}

/// New, improved or fixed: its badge, then its lines.
fn add_group(mut c: Div, badge: &str, col: u32, items: &[String], is_fr: bool, t: ThemeTokens) -> Div {
    c = c.child(
        div()
            .flex()
            .flex_col()
            .gap(px(4.))
            .child(
                div()
                    .self_start()
                    .px(px(7.))
                    .py(px(2.))
                    .rounded_full()
                    .bg(t.ca(col, 0x24))
                    .border_1()
                    .border_color(t.ca(col, 0x55))
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .child(div().w(px(6.)).h(px(6.)).rounded_full().bg(t.c(col)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(10.5))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(t.c(col))
                            .child(badge.to_string()),
                    ),
            )
            .children(items.iter().map(|line| {
                div()
                    .pl(px(4.))
                    .text_size(crate::theme::fsz(12.5))
                    .line_height(crate::theme::fsz(18.))
                    .text_color(t.c(t.t2))
                    .child(bullet_styled_text(line, is_fr, t))
            })),
    );
    c
}

/// The notes fetched from `dl.rooftop.gg/notes.json` (or disk cache), filtered to `<= max_ver` and resolved to the active locale.
fn merged_notes(app: &RooftopApp, is_fr: bool, max_ver: u32) -> Vec<MergedNote> {
    let extra_code = crate::i18n::extra();
    let mut merged: Vec<MergedNote> = Vec::new();
    let mut seen_vers: std::collections::HashSet<String> = std::collections::HashSet::new();
    for rn in &app.remote_release_notes {
        let ver_num = crate::updater::parse_semver(&rn.version).0;
        if max_ver > 0 && ver_num > max_ver {
            continue;
        }
        if seen_vers.insert(rn.version.clone()) {
            let lang_block = pick_lang_block(rn, is_fr, extra_code);
            if lang_block.new.is_empty() && lang_block.better.is_empty() && lang_block.fixed.is_empty() {
                continue;
            }
            merged.push(MergedNote {
                version: rn.version.clone(),
                date: rn.date.clone(),
                title: lang_block.title.as_deref().filter(|s| !s.trim().is_empty()).map(str::to_string),
                new_items: lang_block.new.clone(),
                better_items: lang_block.better.clone(),
                fixed_items: lang_block.fixed.clone(),
            });
        }
    }
    merged
}

#[cfg(test)]
mod tests {
    use super::*;

    fn note(version: &str, date: &str) -> MergedNote {
        MergedNote {
            version: version.into(),
            date: date.into(),
            title: None,
            new_items: vec![version.into()],
            better_items: Vec::new(),
            fixed_items: Vec::new(),
        }
    }

    #[test]
    fn latest_badge_marks_the_newest_card_included_in_running_version() {
        let cards = group_notes_by_day(&[
            note("3300", "2026-12-24"),
            note("2874", "2026-12-22"),
            note("2845", "2026-12-22"),
            note("2836", "2026-12-21"),
        ]);
        assert_eq!(cards.len(), 3);
        assert_eq!(current_card(3300, &cards), Some(0));
        assert_eq!(current_card(3393, &cards), Some(0));
        assert_eq!(current_card(3295, &cards), Some(1));
        assert_eq!(current_card(2850, &cards), Some(1));
        assert_eq!(current_card(10, &cards), None);
        assert_eq!(current_card(3393, &[]), None);
    }

    #[test]
    fn grouped_cards_never_empty_or_duplicate() {
        let empty = MergedNote {
            version: "3393".into(),
            date: "2026-12-25".into(),
            title: None,
            new_items: Vec::new(),
            better_items: Vec::new(),
            fixed_items: Vec::new(),
        };
        let a = MergedNote {
            version: "3306".into(),
            date: "2026-12-24".into(),
            title: None,
            new_items: vec!["Voice rooms open in one click.".into()],
            better_items: vec!["Single account page.".into()],
            fixed_items: Vec::new(),
        };
        let b = MergedNote {
            version: "3305".into(),
            date: "2026-12-24".into(),
            title: None,
            new_items: vec!["Voice rooms open in one click.".into()],
            better_items: Vec::new(),
            fixed_items: vec!["Reconnect works after sleep.".into()],
        };
        let cards = group_notes_by_day(&[empty, a, b]);
        assert_eq!(cards.len(), 1, "empty releases must never produce a blank card");
        assert_eq!(cards[0].newest_version, "3306");
        assert_eq!(cards[0].oldest_version, "3305");
        assert_eq!(cards[0].new_items.len(), 1, "same-day duplicate bullets must collapse");
        assert_eq!(current_card(3393, &cards), Some(0));
    }

    #[test]
    fn picks_i18n_locale_with_es419_fallback_and_proper_french_months() {
        let mut rn = RemoteReleaseNote {
            version: "3510".into(),
            date: "2026-12-25".into(),
            fr: ReleaseLangNotes { new: vec!["Français".into()], ..Default::default() },
            en: ReleaseLangNotes { new: vec!["English".into()], ..Default::default() },
            ..Default::default()
        };
        rn.i18n.insert("es".into(), ReleaseLangNotes { new: vec!["Español".into()], ..Default::default() });
        rn.i18n.insert("ja".into(), ReleaseLangNotes { new: vec!["日本語".into()], ..Default::default() });

        assert_eq!(pick_lang_block(&rn, true, None).new, vec!["Français"]);
        assert_eq!(pick_lang_block(&rn, false, Some("ja")).new, vec!["日本語"]);
        assert_eq!(pick_lang_block(&rn, false, Some("es-419")).new, vec!["Español"]);
        assert_eq!(pick_lang_block(&rn, false, Some("de")).new, vec!["English"]);
        assert_eq!(format_release_date("2026-02-05", true), "5 févr. 2026");
        assert_eq!(format_release_date("2026-08-12", true), "12 août 2026");
        assert_eq!(format_release_date("2026-12-25", true), "25 déc. 2026");
    }

    #[test]
    fn max_visible_version_caps_unreleased_notes_unless_update_ready() {
        assert_eq!(max_visible_version(3508, &UpdateStatus::Idle), 3508);
        assert_eq!(
            max_visible_version(
                3508,
                &UpdateStatus::Ready {
                    version: "3520.0.0".into(),
                    artifact_path: std::path::PathBuf::from("/tmp/x"),
                }
            ),
            3520
        );
    }
}
