//! Full-pane public server directory (`ActiveView::Discover`), Rooftop's IRC `/list`.

use gpui::{Context, FontWeight, ObjectFit, SharedString, div, img, prelude::*, px, rgb};
use rooftop_net::account::PublicPlace;

use crate::{
    assets::{brand_svg, icon},
    i18n::Words,
    theme::ThemeTokens,
    ui::{
        DiscoverSort, RooftopApp, discover_filter_and_sort,
        menu::{MenuKind, new_anchor_slot, track_anchor_bounds},
        pieces::button::{Kind, button, icon_button, on_fill, sign_button, text_button},
        sidebar::{hub_gradient, space_initial_of, space_tint_of},
        styled_text_input,
    },
};

// The three literal tags are the whole grammar. Offsets for GPUI are UTF-8 bytes.
fn description_runs(raw: &str) -> (String, Vec<(std::ops::Range<usize>, &str)>) {
    let mut text = String::new();
    let mut runs = Vec::new();
    for (i, piece) in raw.split('[').enumerate() {
        if i == 0 {
            text.push_str(piece);
            continue;
        }
        if let Some((tag, rest)) = piece.split_once(':')
            && matches!(tag, "accent" | "green" | "gold")
            && let Some((label, tail)) = rest.split_once(']')
            && !label.is_empty()
        {
            let start = text.len();
            text.push_str(label);
            runs.push((start..text.len(), tag));
            text.push_str(tail);
        } else {
            text.push('[');
            text.push_str(piece);
        }
    }
    (text, runs)
}

pub(super) fn directory_description(raw: &str, t: ThemeTokens) -> gpui::StyledText {
    let (text, runs) = description_runs(raw);
    gpui::StyledText::new(SharedString::from(text)).with_highlights(runs.into_iter().map(|(range, tag)| {
        let color = match tag {
            "green" => t.green,
            "gold" => t.amber,
            _ => t.accent_soft,
        };
        (range, gpui::HighlightStyle { color: Some(gpui::rgb_to_hsla(t.c(color))), ..Default::default() })
    }))
}

#[test]
fn directory_highlights_only_known_labels() {
    let (text, spans) = description_runs("🌐 [green:Été ★] [css:x] [gold:]");
    assert_eq!(text, "🌐 Été ★ [css:x] [gold:]");
    assert_eq!(spans.len(), 1);
    assert_eq!(&text[spans[0].0.clone()], "Été ★");
}

fn place_picture(app: &RooftopApp, p: &PublicPlace) -> gpui::Div {
    let tile = div()
        .flex_none()
        .w(px(40.))
        .h(px(40.))
        .rounded(px(10.))
        .overflow_hidden()
        .flex()
        .items_center()
        .justify_center();
    let im = p
        .icon
        .as_deref()
        .filter(|i| !i.is_empty() && i.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        .and_then(|i| app.remote_picture(format!("{}/files/{i}", p.address.trim_end_matches('/')), true));
    match im {
        Some(im) => tile.child(img(im).size_full().object_fit(ObjectFit::Cover)),
        None if p.slug == "hub" => tile.bg(hub_gradient()).child(brand_svg("rooftop-r-glyph", 32., 32.)),
        None => {
            let (from, to) = space_tint_of(&p.name);
            tile.bg(gpui::linear_gradient(
                145.,
                gpui::linear_color_stop(rgb(from), 0.0),
                gpui::linear_color_stop(rgb(to), 1.0),
            ))
            .text_sm()
            .font_weight(FontWeight::BOLD)
            .text_color(rgb(0xFFFFFF)) // design-ok: white on a filled tile, on every theme
            .child(space_initial_of(&p.name))
        }
    }
}

pub fn render_discover(
    app: &RooftopApp,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::AnyElement {
    let w = Words::new(app.store.lang);
    let query = app.directory_input.read(cx).as_str().trim().to_string();
    let active_sort = app.directory.sort;
    let active_tag = app.directory.tag.clone();

    let known = app.directory.places.as_deref().unwrap_or_default();
    let filtered = discover_filter_and_sort(known, &query, active_sort, active_tag.as_deref());
    let waiting = app.directory.places.is_none() && !app.directory.failed;

    let servers_word = if filtered.total_servers == 1 {
        w.t("serveur public", "public server")
    } else {
        w.t("serveurs publics", "public servers")
    };
    let mut summary_parts = vec![format!("{} {servers_word}", filtered.total_servers)];
    if filtered.total_online > 0 {
        summary_parts.push(format!("{} {}", filtered.total_online, w.t("en ligne", "online")));
    }
    if filtered.total_voice > 0 {
        summary_parts.push(format!("{} {}", filtered.total_voice, w.t("en vocal", "in voice")));
    }
    let summary_text = if waiting {
        w.t("Chargement…", "Loading…").to_string()
    } else {
        summary_parts.join(" · ")
    };

    let header = div()
        .w_full()
        .flex()
        .flex_wrap()
        .items_center()
        .justify_between()
        .gap(px(12.))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(4.))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .child(
                            div()
                                .text_size(crate::theme::fsz(24.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(w.t("Découvrir", "Discover")),
                        ),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(13.))
                        .text_color(t.c(t.t2))
                        .child(summary_text),
                ),
        )
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(
                    sign_button("discover-refresh", Kind::Soft, icon("refresh-cw", 14., t.c(t.t2)), w.t("Actualiser", "Refresh"), t)
                        .h(px(34.))
                        .px(px(12.))
                        .gap(px(6.))
                        .text_size(crate::theme::fsz(12.5))
                        .on_click(cx.listener(|this, _, _, cx| this.load_directory(cx))),
                )
                .child(
                    sign_button("discover-create", Kind::Accent, icon("plus", 14., on_fill()), w.t("Créer un serveur", "Create a server"), t)
                        .h(px(34.))
                        .px(px(14.))
                        .gap(px(6.))
                        .text_size(crate::theme::fsz(12.5))
                        .on_click(cx.listener(|this, _, _, cx| this.open_add_space_modal(cx))),
                ),
        );

    let sort_pill = |id: &'static str, sort: DiscoverSort, label: String| {
        let on = active_sort == sort;
        text_button(id, if on { Kind::Accent } else { Kind::Soft }, label, t)
            .aria_selected(on)
            .h(px(32.))
            .px(px(12.))
            .text_size(crate::theme::fsz(12.5))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.directory.sort = sort;
                cx.notify();
            }))
    };

    let voice_label = if filtered.total_voice > 0 {
        format!("{} ({})", w.t("En vocal", "In voice"), filtered.total_voice)
    } else {
        w.t("En vocal", "In voice").to_string()
    };

    let search_bar = div()
        .flex_1()
        .min_w(px(220.))
        .h(px(36.))
        .px(px(12.))
        .rounded(px(10.))
        .bg(t.c(t.input_well))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .gap(px(8.))
        .child(icon("search", 15., t.c(t.t3)))
        .child(
            styled_text_input(
                "discover-search",
                app.directory_input.downgrade(),
                w.t("Rechercher un serveur", "Search servers"),
                gpui::rgba(0),
                gpui::rgba(0),
                t.c(t.t1),
                t.c(t.t3),
            )
            .text_size(crate::theme::fsz(13.))
            .px(px(0.))
            .flex_1(),
        )
        .when(!query.is_empty(), |el| {
            el.child(
                icon_button("discover-search-clear", 22., icon("x", 13., t.c(t.t3)), t.c(t.s3))
                    .role(gpui::Role::Button)
                    .aria_label(w.t("Effacer les filtres", "Clear filters"))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.directory_input.update(cx, |s, cx| s.emplace("", cx));
                        this.load_directory(cx);
                    })),
            )
        });

    let toolbar = div()
        .w_full()
        .flex()
        .flex_wrap()
        .items_center()
        .gap(px(10.))
        .child(search_bar)
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(sort_pill("discover-sort-active", DiscoverSort::Active, w.t("Actifs", "Active").to_string()))
                .child(sort_pill("discover-sort-voice", DiscoverSort::Voice, voice_label))
                .child(sort_pill("discover-sort-popular", DiscoverSort::Popular, w.t("Populaires", "Popular").to_string())),
        );

    let tags_row = (!filtered.tags.is_empty()).then(|| {
        let mut row = div().w_full().flex().flex_wrap().items_center().gap(px(6.));
        let all_on = active_tag.is_none();
        row = row.child(
            div()
                .id("discover-tag-all")
                .role(gpui::Role::Button)
                .aria_selected(all_on)
                .h(px(26.))
                .px(px(10.))
                .rounded_full()
                .bg(if all_on { t.ca(t.accent, 0x2E) } else { t.c(t.s2) })
                .border_1()
                .border_color(if all_on { t.c(t.accent) } else { t.hairline() })
                .cursor_pointer()
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(if all_on { t.c(t.accent_soft) } else { t.c(t.t2) })
                .on_click(cx.listener(|this, _, _, cx| {
                    this.directory.tag = None;
                    cx.notify();
                }))
                .child(w.t("Tous les tags", "All tags")),
        );
        for tag in &filtered.tags {
            let on = active_tag.as_deref().is_some_and(|a| a.eq_ignore_ascii_case(tag));
            let tag_val = tag.clone();
            row = row.child(
                div()
                    .id(SharedString::from(format!("discover-tag-{}", tag.to_lowercase())))
                    .role(gpui::Role::Button)
                    .aria_selected(on)
                    .h(px(26.))
                    .px(px(10.))
                    .rounded_full()
                    .bg(if on { t.ca(t.accent, 0x2E) } else { t.c(t.s2) })
                    .border_1()
                    .border_color(if on { t.c(t.accent) } else { t.hairline() })
                    .hover(move |s| s.bg(if on { t.ca(t.accent, 0x3A) } else { t.c(t.s3) }))
                    .cursor_pointer()
                    .flex()
                    .items_center()
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(if on { t.c(t.accent_soft) } else { t.c(t.t2) })
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let same = this
                            .directory
                            .tag
                            .as_deref()
                            .is_some_and(|a| a.eq_ignore_ascii_case(&tag_val));
                        this.directory.tag = if same { None } else { Some(tag_val.clone()) };
                        cx.notify();
                    }))
                    .child(format!("#{tag}")),
            );
        }
        row
    });

    let join_lbl = w.t("Rejoindre", "Join");
    let open_lbl = w.t("Ouvrir", "Open");
    let mut list = div()
        .id("discover-list")
        .w_full()
        .rounded(px(12.))
        .border_1()
        .border_color(t.hairline())
        .bg(t.c(t.s1))
        .overflow_hidden()
        .flex()
        .flex_col();

    for (idx, p) in filtered.rows.iter().enumerate() {
        let joined = app.is_in_space(&p.slug);
        let cta = if joined { open_lbl } else { join_lbl };
        let is_hub = p.slug == "hub";
        let address = p.address.clone();
        let slug = p.slug.clone();
        let about = p.about.as_deref().map(str::trim).filter(|s| !s.is_empty());

        let mut meta_badges = div().flex().items_center().gap(px(6.)).min_w_0();
        meta_badges = meta_badges.child(
            div()
                .text_size(crate::theme::fsz(14.))
                .line_height(crate::theme::fsz(18.))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t1))
                .truncate()
                .child(p.name.clone()),
        );
        if is_hub {
            meta_badges = meta_badges.child(
                div()
                    .flex_none()
                    .px(px(6.))
                    .py(px(1.))
                    .rounded(px(6.))
                    .bg(t.ca(t.accent, 0x26))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.accent_soft))
                    .child(w.t("Officiel", "Official")),
            );
        }
        for tag in p.tags.iter().take(3) {
            let clean = tag.trim();
            if clean.is_empty() {
                continue;
            }
            meta_badges = meta_badges.child(
                div()
                    .flex_none()
                    .px(px(6.))
                    .py(px(1.))
                    .rounded(px(6.))
                    .bg(t.c(t.s2))
                    .text_size(crate::theme::fsz(10.5))
                    .text_color(t.c(t.t3))
                    .child(format!("#{clean}")),
            );
        }

        let mut stats = div().flex_none().flex().items_center().gap(px(14.));
        if p.voice > 0 {
            stats = stats.child(
                div()
                    .px(px(8.))
                    .py(px(3.))
                    .rounded_full()
                    .bg(t.ca(t.green, 0x22))
                    .border_1()
                    .border_color(t.ca(t.green, 0x55))
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(crate::theme::fsz(11.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.green))
                    .child(icon("volume-2", 12., t.c(t.green)))
                    .child(format!("{} {}", p.voice, w.t("en vocal", "in voice"))),
            );
        }
        if p.members > 0 || p.online > 0 {
            stats = stats
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .text_size(crate::theme::fsz(12.))
                        .text_color(if p.online > 0 { t.c(t.t2) } else { t.c(t.t3) })
                        .child(
                            div()
                                .w(px(6.))
                                .h(px(6.))
                                .rounded_full()
                                .bg(if p.online > 0 { t.c(t.green) } else { t.c(t.t3) }),
                        )
                        .child(format!("{} {}", p.online, w.t("en ligne", "online"))),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.))
                        .text_color(t.c(t.t3))
                        .child(format!(
                            "{} {}",
                            p.members,
                            if p.members == 1 {
                                w.t("membre", "member")
                            } else {
                                w.t("membres", "members")
                            }
                        )),
                );
        }

        let action_btn = text_button(
            SharedString::from(format!("discover-place-{slug}")),
            if joined { Kind::Soft } else { Kind::Accent },
            cta,
            t,
        )
        .aria_label(format!("{cta} : {}", p.name))
        .flex_none()
        .h(px(32.))
        .min_w(px(88.))
        .px(px(14.))
        .text_size(crate::theme::fsz(12.5))
        .on_click(cx.listener(move |this, _, _, cx| {
            if is_hub {
                this.open_official_server(cx);
            } else {
                this.open_directory_place(address.clone(), cx);
            }
        }));

        let more_btn = app.can_leave_space(&slug).then(|| {
            let (slug, name) = (slug.clone(), p.name.clone());
            let at = new_anchor_slot();
            button(SharedString::from(format!("discover-more-{slug}")), Kind::Quiet, format!("{} : {name}", w.t("Plus", "More")), t)
                .relative()
                .flex_none()
                .size(px(32.))
                .px(px(0.))
                .mx(px(-6.))
                .border_1()
                .border_color(t.hairline())
                .child(track_anchor_bounds(at.clone()))
                .child(icon("more", 16., t.c(t.t2)))
                .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                    let kind = MenuKind::DiscoverPlace { slug: slug.clone(), name: name.clone() };
                    this.open_menu_from(format!("discover-more-{slug}"), kind, at.get(), ev.position(), false);
                    cx.notify();
                }))
        });

        list = list.child(
            div()
                .id(SharedString::from(format!("discover-row-{slug}")))
                .w_full()
                .min_h(px(64.))
                .px(px(16.))
                .py(px(10.))
                .when(idx > 0, |el| el.border_t_1().border_color(t.hairline()))
                .hover(move |s| s.bg(t.c(t.s2)))
                .flex()
                .items_center()
                .gap(px(14.))
                .child(place_picture(app, p))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .flex()
                        .flex_col()
                        .gap(px(2.))
                        .child(meta_badges)
                        .when_some(about, |el, desc| {
                            el.child(
                                div()
                                    .text_size(crate::theme::fsz(12.5))
                                    .line_height(crate::theme::fsz(16.))
                                    .text_color(t.c(t.t2))
                                    .truncate()
                                    .child(directory_description(desc, t)),
                            )
                        }),
                )
                .child(stats)
                .child(action_btn)
                .children(more_btn),
        );
    }

    if app.directory.failed && filtered.rows.is_empty() {
        list = list.child(
            div()
                .px(px(18.))
                .py(px(28.))
                .flex()
                .items_center()
                .justify_center()
                .gap(px(10.))
                .text_size(crate::theme::fsz(13.))
                .text_color(t.c(t.t2))
                .child(w.t("La liste ne s'est pas chargée.", "The list did not load."))
                .child(
                    text_button("discover-retry", Kind::Soft, w.t("Réessayer", "Retry"), t)
                        .text_size(crate::theme::fsz(12.5))
                        .on_click(cx.listener(|this, _, _, cx| this.load_directory(cx))),
                ),
        );
    } else if waiting {
        list = list.child(
            div()
                .px(px(18.))
                .py(px(36.))
                .text_center()
                .text_size(crate::theme::fsz(13.))
                .text_color(t.c(t.t3))
                .child(w.t("Chargement…", "Loading…")),
        );
    } else if filtered.rows.is_empty() {
        let has_filters = !query.is_empty() || active_sort != DiscoverSort::Active || active_tag.is_some();
        let msg = if active_sort == DiscoverSort::Voice && query.is_empty() && active_tag.is_none() {
            w.t("Aucun serveur en vocal pour l'instant.", "No server currently in voice.")
        } else {
            w.t("Aucun serveur public trouvé.", "No public server found.")
        };
        list = list.child(
            div()
                .px(px(18.))
                .py(px(36.))
                .flex()
                .flex_col()
                .items_center()
                .gap(px(10.))
                .child(div().text_size(crate::theme::fsz(13.)).text_color(t.c(t.t3)).child(msg))
                .when(has_filters, |el| {
                    el.child(
                        text_button("discover-clear-filters", Kind::Soft, w.t("Effacer les filtres", "Clear filters"), t)
                            .text_size(crate::theme::fsz(12.5))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.directory.sort = DiscoverSort::Active;
                                this.directory.tag = None;
                                this.directory_input.update(cx, |s, cx| s.emplace("", cx));
                                this.load_directory(cx);
                            })),
                    )
                }),
        );
    }

    let scroller = div()
        .id("discover-scroll")
        .track_scroll(&app.discover_scroll)
        .size_full()
        .overflow_y_scroll()
        .bg(t.shell_chat_bg())
        .child(
            div()
                .w_full()
                .max_w(px(980.))
                .mx_auto()
                .px(px(28.))
                .py(px(24.))
                .pb(px(96.))
                .flex()
                .flex_col()
                .gap(px(16.))
                .child(header)
                .child(toolbar)
                .children(tags_row)
                .child(list),
        );

    div()
        .relative()
        .flex_1()
        .min_w_0()
        .min_h_0()
        .size_full()
        .child(scroller)
        .child(crate::ui::scrollbar::overlay_scrollbar_always(
            "discover-page",
            app.discover_scroll.clone(),
            t,
            app,
            cx.entity().downgrade(),
        ))
        .into_any_element()
}
