//! Searching messages: anchored window-level popover with viewport clamping, backdrop occlusion,
//! contextual filter autocomplete, sort toggle, and keyboard navigation.
use super::*;
use crate::ui::{LeftTab, MsgSearchScopeMode};
use crate::ui::pieces::button::icon_button;

const SEARCH_CARD_W: f32 = 440.0;
const SEARCH_MARGIN: f32 = 12.0;
const SEARCH_TOP_FALLBACK: f32 = 54.0;
const SEARCH_MAX_H: f32 = 560.0;

/// Compute `(left, top, width, max_height)` for the message search popover in window coordinates.
/// Anchors directly beneath the header's search button (right-aligned to it) when visible, or
/// top-centered when triggered from `Ctrl+K` / a view without a header search button, while
/// always clamping cleanly inside the viewport on narrow and short windows.
pub(in crate::ui) fn compute_msg_search_frame(
    anchor: Option<Bounds<Pixels>>,
    vp_w: f32,
    vp_h: f32,
) -> (f32, f32, f32, f32) {
    let width = SEARCH_CARD_W.min((vp_w - 2.0 * SEARCH_MARGIN).max(260.0));
    let max_left = (vp_w - width - SEARCH_MARGIN).max(SEARCH_MARGIN);
    let (raw_left, raw_top) = if let Some(rect) = anchor {
        let right_x: f32 = rect.right().into();
        let bottom_y: f32 = rect.bottom().into();
        (right_x - width, bottom_y + 6.0)
    } else {
        ((vp_w - width) * 0.5, SEARCH_TOP_FALLBACK)
    };
    let left = raw_left.clamp(SEARCH_MARGIN, max_left).round();
    let max_top = (vp_h - 180.0).max(46.0);
    let top = raw_top.clamp(46.0, max_top).round();
    let max_h = (vp_h - top - 16.0).clamp(160.0, SEARCH_MAX_H).floor();
    (left, top, width.floor(), max_h)
}

/// Window-level message search popover (`overlay_layer::z::POPOVER`): click-outside occluding
/// backdrop, anchored panel, search field with clear/close buttons, scope badge, contextual
/// filter suggestions, sort toggle, and scrollable highlighted results.
pub fn render_msg_search(
    app: &RooftopApp,
    t: ThemeTokens,
    window: &Window,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    use crate::protocol::SearchSort;

    let w = Words::new(app.store.lang);
    let is_fr = app.store.lang == crate::i18n::Lang::Fr;
    let searched = app.msg_search_view();
    let is_dm = matches!(searched, ActiveView::Dm { .. });
    let is_room_or_space = matches!(searched, ActiveView::Room { .. })
        || (app.left_tab != LeftTab::Friends && !app.active_server_url.trim().is_empty());
    let is_dm_only_scope = (is_dm && app.msg_search_mode == MsgSearchScopeMode::Current)
        || app.msg_search_mode == MsgSearchScopeMode::AllDms;
    let typed = app.msg_search_input.read(cx).as_str().to_string();
    let vp = window.viewport_size();
    let anchor_rect = if app.msg_search_at == At::Main && matches!(searched, ActiveView::Room { .. } | ActiveView::Dm { .. }) {
        app.prev_search_btn_rect.or_else(|| app.search_btn_rect.get())
    } else {
        None
    };
    let (left, top, width, max_h) = compute_msg_search_frame(
        anchor_rect,
        f32::from(vp.width),
        f32::from(vp.height),
    );

    let current_scope_label = match &searched {
        ActiveView::Dm { with } => format!("@ {}", app.dm_name(with)),
        _ => app
            .server_info
            .as_ref()
            .map(|i| i.name.clone())
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| "Rooftop".to_string()),
    };

    let filters: &[&'static str] = match (is_fr, is_dm_only_scope) {
        (true, true) => &["de:", "mentions:", "avec:image", "avec:vidéo", "avec:fichier", "épinglé:oui"],
        (true, false) => &["de:", "dans:", "mentions:", "avec:image", "avec:vidéo", "avec:fichier", "épinglé:oui"],
        (false, true) => &["from:", "mentions:", "has:image", "has:video", "has:file", "pinned:true"],
        (false, false) => &["from:", "in:", "mentions:", "has:image", "has:video", "has:file", "pinned:true"],
    };
    let mut chips = div().flex().flex_wrap().gap(px(5.));
    for (i, filter) in filters.iter().enumerate() {
        let filter = *filter;
        chips = chips.child(
            div()
                .id(("msg-search-chip", i))
                .h(px(23.))
                .px(px(8.))
                .rounded_full()
                .border_1()
                .border_color(t.hairline())
                .bg(t.c(t.s3))
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.t2))
                .hover(|s| s.text_color(t.c(t.t1)).border_color(t.hairline_strong()))
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.add_msg_search_filter(filter, cx);
                        cx.notify();
                    }),
                )
                .child(filter),
        );
    }

    let suggestions = app.msg_search_suggestions(&typed, is_fr);
    let has_suggest = suggestions.is_some();
    let hide_chips = suggestions.as_ref().is_some_and(|s| s.hide_chips);
    let suggest_box = suggestions.map(|sug| {
        let sel = app.msg_search_sel.min(sug.items.len().saturating_sub(1));
        let r_start = sug.replace_start;
        let r_end = sug.replace_end;
        let mut box_el = div()
            .id("msg-search-suggest")
            .role(gpui::Role::ListBox)
            .aria_label(sug.heading)
            .flex_shrink_0()
            .flex()
            .flex_col()
            .gap(px(2.))
            .p(px(4.))
            .rounded(px(8.))
            .bg(t.c(t.input_well))
            .border_1()
            .border_color(t.hairline())
            .max_h(px(220.))
            .overflow_x_hidden()
            .overflow_y_scroll()
            .child(
                div()
                    .px(px(8.))
                    .py(px(3.))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t3))
                    .child(sug.heading),
            );
        for (i, item) in sug.items.into_iter().enumerate() {
            let insert = item.insert;
            let active = i == sel;
            let mut row = div()
                .id(("msg-search-suggest-item", i))
                .role(gpui::Role::ListBoxOption)
                .aria_label(item.label.clone())
                .aria_selected(active)
                .flex()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .px(px(8.))
                .py(px(6.))
                .rounded(px(6.))
                .when(active, |d| d.bg(t.c(t.s3)))
                .hover(|s| s.bg(t.c(t.s3)))
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.apply_msg_search_suggestion(r_start, r_end, &insert, cx);
                        cx.notify();
                    }),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(13.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t1))
                        .child(item.label),
                );
            if let Some(hint) = item.hint {
                row = row.child(
                    div()
                        .min_w_0()
                        .truncate()
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(t.c(t.t3))
                        .child(hint),
                );
            }
            box_el = box_el.child(row);
        }
        box_el
    });

    // Results header with Sort toggle (Newest / Oldest — Plus récent / Plus ancien).
    let sort_header = if !app.msg_search_asked.is_empty() {
        let count_label = if let Some(found) = &app.msg_search_found {
            let n = found.messages.len();
            if n > 0 {
                let plus = if found.more { "+" } else { "" };
                let word = if is_fr {
                    if n > 1 { "résultats" } else { "résultat" }
                } else if n > 1 {
                    "results"
                } else {
                    "result"
                };
                format!("{n}{plus} {word}")
            } else {
                w.t("Résultats", "Results").to_string()
            }
        } else {
            w.t("Recherche…", "Searching…").to_string()
        };
        let make_sort_btn = |id: &'static str, mode: SearchSort, label: &'static str| {
            let active = app.msg_search_sort == mode;
            div()
                .id(id)
                .h(px(22.))
                .px(px(8.))
                .rounded(px(6.))
                .flex()
                .items_center()
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .when(active, |el| el.bg(t.c(t.s3)))
                .text_color(if active { t.c(t.t1) } else { t.c(t.t3) })
                .hover(|s| s.text_color(t.c(t.t1)))
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.set_msg_search_sort(mode, cx);
                    }),
                )
                .child(label)
        };
        Some(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .justify_between()
                .gap(px(8.))
                .pb(px(5.))
                .border_b_1()
                .border_color(t.hairline())
                .child(
                    div()
                        .text_size(crate::theme::fsz(12.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child(count_label),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(2.))
                        .p(px(2.))
                        .rounded(px(8.))
                        .bg(t.c(t.input_well))
                        .border_1()
                        .border_color(t.hairline())
                        .child(make_sort_btn(
                            "msg-search-sort-newest",
                            SearchSort::Newest,
                            w.t("Plus récent", "Newest"),
                        ))
                        .child(make_sort_btn(
                            "msg-search-sort-oldest",
                            SearchSort::Oldest,
                            w.t("Plus ancien", "Oldest"),
                        )),
                ),
        )
    } else {
        None
    };

    let room_name = |channel: &str| -> String {
        app.channels
            .iter()
            .find(|c| c.kind == "voice" && app.text_channel_for_room(&c.id).as_deref() == Some(channel))
            .or_else(|| app.channels.iter().find(|c| c.id == channel))
            .map(|c| c.name.clone())
            .unwrap_or_default()
    };

    let results_list = app.msg_search_found.as_ref().map(|found| {
        let mut list = div()
            .id("msg-search-list")
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap(px(3.))
            .overflow_y_scroll();
        let sel = app
            .msg_search_sel
            .min(found.messages.len().saturating_sub(1));
        for (idx, m) in found.messages.iter().enumerate() {
            let (channel, id) = (m.channel.clone(), m.id);
            let when = local_date_and_hhmm(m.at)
                .map(|(date, hhmm)| format!("{} {hhmm}", format_day_divider(date, w)))
                .unwrap_or_default();
            let lit = HighlightStyle {
                background_color: Some(gpui::rgb_to_hsla(t.ca(t.accent, 0x66))),
                ..Default::default()
            };
            let origin = app.msg_search_origins.get(&(channel.clone(), id));
            let where_label = if let Some(dm_id) = m.channel.strip_prefix("dm:") {
                let dm_title = origin
                    .map(|o| o.chat_name.clone())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| app.dm_name(dm_id));
                format!("@ {dm_title}")
            } else if let Some(orig) = origin {
                if let Some(sname) = orig.server_name.as_deref().filter(|s| !s.trim().is_empty()) {
                    format!("{sname} · # {}", orig.chat_name)
                } else {
                    format!("# {}", orig.chat_name)
                }
            } else {
                format!("# {}", room_name(&m.channel))
            };
            let file_names: Vec<String> = m
                .files
                .as_ref()
                .map(|files| {
                    files
                        .iter()
                        .filter_map(|f| f.name.as_deref().map(str::trim).filter(|n| !n.is_empty()).map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let body_text = if !m.text.is_empty() {
                m.text.clone()
            } else if !file_names.is_empty() {
                String::new()
            } else if let Some(embed) = m.embeds.as_ref().and_then(|es| es.first()) {
                embed
                    .title
                    .as_deref()
                    .or(embed.description.as_deref())
                    .unwrap_or("")
                    .to_string()
            } else {
                String::new()
            };
            let highlights: Vec<(Range<usize>, HighlightStyle)> =
                crate::search::search_hits(&body_text, &found.words, true)
                    .into_iter()
                    .map(|r| (r, lit))
                    .collect();
            let selected = !has_suggest && idx == sel;
            let mut row_el = div()
                .id(("msg-search-row", idx))
                .flex_shrink_0()
                .flex()
                .flex_col()
                .gap(px(3.))
                .px(px(9.))
                .py(px(7.))
                .rounded(px(8.))
                .bg(if selected { t.c(t.s3) } else { t.c(t.s1) })
                .border_1()
                .border_color(if selected { t.hairline_strong() } else { t.hairline() })
                .hover(|s| s.bg(t.c(t.s3)))
                .cursor_pointer()
                .on_mouse_down(
                    MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.open_msg_search_result(&channel, id);
                        cx.notify();
                    }),
                )
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(6.))
                        .min_w_0()
                        .text_size(crate::theme::fsz(11.5))
                        .text_color(t.c(t.t3))
                        .child(
                            div()
                                .flex_shrink_0()
                                .font_weight(FontWeight::SEMIBOLD)
                                .text_color(t.c(t.t1))
                                .child(m.name.clone()),
                        )
                        .child(div().min_w_0().truncate().child(where_label))
                        .child(div().flex_shrink_0().ml_auto().child(when)),
                );
            if !body_text.is_empty() {
                row_el = row_el.child(
                    div()
                        .text_size(crate::theme::fsz(13.5))
                        .text_color(t.c(t.t1))
                        .child(StyledText::new(SharedString::from(body_text)).with_highlights(highlights)),
                );
            }
            if !file_names.is_empty() {
                let mut pills = div().flex().flex_wrap().gap(px(4.)).pt(px(2.));
                for fname in file_names.into_iter().take(3) {
                    let f_hl: Vec<(Range<usize>, HighlightStyle)> =
                        crate::search::search_hits(&fname, &found.words, true)
                            .into_iter()
                            .map(|r| (r, lit))
                            .collect();
                    pills = pills.child(
                        div()
                            .max_w_full()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .px(px(6.))
                            .py(px(2.))
                            .rounded(px(6.))
                            .bg(t.c(t.s2))
                            .border_1()
                            .border_color(t.hairline())
                            .text_size(crate::theme::fsz(11.5))
                            .text_color(t.c(t.t2))
                            .child(icon("paperclip", 11., t.c(t.t3)))
                            .child(
                                div()
                                    .min_w_0()
                                    .truncate()
                                    .child(StyledText::new(SharedString::from(fname)).with_highlights(f_hl)),
                            ),
                    );
                }
                row_el = row_el.child(pills);
            }
            list = list.child(row_el);
        }
        if found.messages.is_empty() {
            list = list.child(
                div()
                    .py(px(18.))
                    .px(px(12.))
                    .flex()
                    .flex_col()
                    .items_center()
                    .gap(px(6.))
                    .child(icon("search", 20., t.c(t.t3)))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.))
                            .text_color(t.c(t.t3))
                            .child(w.t("Rien trouvé", "Nothing found")),
                    ),
            );
        }
        if found.more {
            let last = found.messages.last().map(|m| m.id);
            list = list.child(
                div()
                    .id("msg-search-more")
                    .self_center()
                    .mt(px(4.))
                    .px(px(10.))
                    .py(px(5.))
                    .rounded(px(8.))
                    .bg(t.c(t.s3))
                    .border_1()
                    .border_color(t.hairline())
                    .text_size(crate::theme::fsz(12.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t2))
                    .hover(|s| s.text_color(t.c(t.t1)).border_color(t.hairline_strong()))
                    .cursor_pointer()
                    .on_mouse_down(
                        MouseButton::Left,
                        cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.ask_msg_search(last, cx);
                        }),
                    )
                    .child(w.t("Plus de résultats", "More results")),
            );
        }
        list
    });

    let input_row = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(6.))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .h(px(34.))
                .pl(px(9.))
                .pr(px(4.))
                .rounded(px(8.))
                .bg(t.c(t.input_well))
                .border_1()
                .border_color(t.hairline_strong())
                .flex()
                .items_center()
                .gap(px(6.))
                .child(icon("search", 14., t.c(t.t3)))
                .child(
                    styled_text_input(
                        "msg-search-field",
                        app.msg_search_input.downgrade(),
                        w.t(
                            "Chercher… \"mot exact\" de:Liam dans:Lobby",
                            "Search… \"exact words\" from:Liam in:Lobby",
                        ),
                        t.c(t.input_well),
                        t.c(t.input_well),
                        t.c(t.t1),
                        t.c(t.t3),
                    )
                    .flex_1()
                    .min_w_0()
                    .h(px(30.))
                    .py(px(6.))
                    .px(px(2.))
                    .text_size(crate::theme::fsz(13.5)),
                )
                .when(!typed.is_empty(), |row| {
                    row.child(
                        icon_button("msg-search-clear", 24., icon("x", 12., t.c(t.t3)), t.c(t.s3))
                            .rounded(px(6.))
                            .tip_button(w.t("Effacer la recherche", "Clear search"), t)
                            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                            .on_click(cx.listener(|this, _, _, cx| {
                                cx.stop_propagation();
                                this.clear_msg_search_query(cx);
                            })),
                    )
                }),
        )
        .child(
            icon_button("msg-search-close", 28., icon("x", 14., t.c(t.t2)), t.c(t.s3))
                .rounded(px(8.))
                .tip_button(w.t("Fermer", "Close"), t)
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.close_msg_search();
                    cx.notify();
                })),
        );

    let make_scope_pill = |id: &'static str, mode: MsgSearchScopeMode, ic: &'static str, label: String| {
        let active = app.msg_search_mode == mode;
        div()
            .id(id)
            .role(gpui::Role::Button)
            .aria_label(label.clone())
            .aria_selected(active)
            .min_w_0()
            .flex()
            .items_center()
            .gap(px(5.))
            .px(px(8.))
            .py(px(3.))
            .rounded(px(6.))
            .bg(if active { t.c(t.s3) } else { t.c(t.s1) })
            .border_1()
            .border_color(if active { t.hairline_strong() } else { t.hairline() })
            .text_size(crate::theme::fsz(11.))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(if active { t.c(t.t1) } else { t.c(t.t3) })
            .hover(|s| s.text_color(t.c(t.t1)).border_color(t.hairline_strong()))
            .cursor_pointer()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.set_msg_search_mode(mode, cx);
                }),
            )
            .child(icon(ic, 11., if active { t.c(t.t1) } else { t.c(t.t3) }))
            .child(div().min_w_0().truncate().child(label))
    };

    let mut scope_row = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .flex_wrap()
        .gap(px(5.));
    if is_dm {
        scope_row = scope_row
            .child(make_scope_pill(
                "msg-search-scope-current",
                MsgSearchScopeMode::Current,
                "message-square",
                current_scope_label,
            ))
            .child(make_scope_pill(
                "msg-search-scope-all-dms",
                MsgSearchScopeMode::AllDms,
                "users",
                w.t("Tous les MPs", "All DMs").to_string(),
            ))
            .child(make_scope_pill(
                "msg-search-scope-everywhere",
                MsgSearchScopeMode::Everywhere,
                "globe",
                w.t("Partout", "Everywhere").to_string(),
            ));
    } else if is_room_or_space {
        scope_row = scope_row
            .child(make_scope_pill(
                "msg-search-scope-current",
                MsgSearchScopeMode::Current,
                "hash",
                current_scope_label,
            ))
            .child(make_scope_pill(
                "msg-search-scope-everywhere",
                MsgSearchScopeMode::Everywhere,
                "globe",
                w.t("Partout", "Everywhere").to_string(),
            ));
    } else {
        scope_row = scope_row
            .child(make_scope_pill(
                "msg-search-scope-everywhere",
                MsgSearchScopeMode::Everywhere,
                "globe",
                w.t("Partout", "Everywhere").to_string(),
            ))
            .child(make_scope_pill(
                "msg-search-scope-all-dms",
                MsgSearchScopeMode::AllDms,
                "users",
                w.t("Tous les MPs", "All DMs").to_string(),
            ));
    }

    let seq = app.msg_search_open_seq;
    let card = div()
        .id("msg-search")
        .role(gpui::Role::Dialog)
        .aria_label(w.t("Rechercher (Ctrl+F)", "Search (Ctrl+F)"))
        .occlude()
        .absolute()
        .left(px(left))
        .top(px(top))
        .w(px(width))
        .max_h(px(max_h))
        .p(px(10.))
        .overflow_hidden()
        .flex()
        .flex_col()
        .gap(px(8.))
        .rounded(px(12.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
        .on_mouse_down(MouseButton::Right, |_, _, cx| cx.stop_propagation())
        .child(input_row)
        .child(scope_row)
        .when(!hide_chips || suggest_box.is_none(), |el| {
            el.child(div().flex_shrink_0().child(chips))
        })
        .when_some(suggest_box, |el, box_el| el.child(box_el))
        .when_some(sort_header, |el, header| el.child(header))
        .when_some(results_list, |el, list| el.child(list))
        .child(crate::ui::menu::track_overlay_cutout(
            app.overlay_cutouts.clone(),
            12.0,
        ))
        .with_animation(("msg-search-in", seq), motion::anim_menu_in(), move |el, d| {
            el.opacity(d).top(px(top - 5.0 * (1.0 - d)))
        });

    div()
        .id("msg-search-backdrop")
        .absolute()
        .inset_0()
        .occlude()
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.close_msg_search();
                cx.notify();
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(|this, _, _, cx| {
                cx.stop_propagation();
                this.close_msg_search();
                cx.notify();
            }),
        )
        .child(card)
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::compute_msg_search_frame;
    use gpui::{Bounds, point, px, size};

    #[test]
    fn anchored_search_right_aligns_below_header_button_inside_viewport() {
        let btn = Bounds {
            origin: point(px(980.), px(52.)),
            size: size(px(28.), px(28.)),
        };
        let (left, top, w, max_h) = compute_msg_search_frame(Some(btn), 1280.0, 800.0);
        assert_eq!(w, 440.0);
        assert_eq!(left, 980.0 + 28.0 - 440.0);
        assert_eq!(top, 52.0 + 28.0 + 6.0);
        assert!(left >= 12.0 && left + w <= 1280.0 - 12.0);
        assert!(top + max_h <= 800.0 - 16.0);
    }

    #[test]
    fn narrow_and_short_windows_clamp_search_completely_inside_viewport() {
        let btn = Bounds {
            origin: point(px(340.), px(50.)),
            size: size(px(28.), px(28.)),
        };
        let (left, top, w, max_h) = compute_msg_search_frame(Some(btn), 400.0, 420.0);
        assert!(left >= 12.0, "left clipped: {left}");
        assert!(left + w <= 400.0 - 12.0 + 0.5, "right clipped: {left} + {w}");
        assert!(top >= 46.0);
        assert!(top + max_h <= 420.0 - 16.0 + 0.5, "bottom clipped: {top} + {max_h}");
    }

    #[test]
    fn unanchored_search_centers_near_top_without_covering_topbar() {
        let (left, top, w, max_h) = compute_msg_search_frame(None, 1280.0, 800.0);
        assert_eq!(w, 440.0);
        assert_eq!(left, 420.0);
        assert!(top >= 54.0);
        assert!(top + max_h <= 800.0 - 16.0);
    }
}
