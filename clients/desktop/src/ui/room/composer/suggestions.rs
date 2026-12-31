//! What is suggested while writing: @names, #rooms, emojis.
use super::*;
use crate::ui::pieces::badge::caps_title;

/// The `@mention` suggestions over the box: faces, names, badges, @here and @everyone.
pub(in super::super) fn mention_suggestions_box(
    at: &At,
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    mention_candidates: Vec<crate::ui::MentionCandidate>,
    mention_pick: usize,
    at_tok: (usize, String),
    for_edit: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let mut box_el = div()
        .id("tagbox-popup")
        .w_full()
        .p(px(6.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(
            div()
                .px(px(8.))
                .py(px(4.))
                .mb(px(2.))
                .border_b_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_between()
                .child(
                    caps_title(if at_tok.1.is_empty() { w.t("MENTIONS", "MENTIONS").to_string() } else { format!("{} · @{}", w.t("MENTIONS", "MENTIONS"), at_tok.1) }, t)
                        .font_weight(FontWeight::BOLD),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(w.t("↑↓ · Tab / Entrée", "↑↓ · Tab / Enter")),
                ),
        );
    for (cidx, cand) in mention_candidates.into_iter().enumerate() {
        let c_ins = cand.name.clone();
        let (at_clone, place) = (at_tok.clone(), at.clone());
        let selected = cidx == mention_pick;
        let is_special = cand.special.is_some();
        let leading: AnyElement = if is_special {
            div()
                .flex_shrink_0()
                .w(px(24.))
                .h(px(24.))
                .rounded_full()
                .bg(if t.is_light { rgba(0xD9770624) } else { rgba(0xF59E0B2E) })
                .border_1()
                .border_color(if t.is_light { rgba(0xD9770666) } else { rgba(0xF59E0B66) })
                .flex()
                .items_center()
                .justify_center()
                .text_size(crate::theme::fsz(12.5))
                .font_weight(FontWeight::BOLD)
                .text_color(if t.is_light { rgb(0x92400E) } else { rgb(0xFDE68A) })
                .child("@")
                .into_any_element()
        } else {
            let av = app.resolve_avatar(
                cand.avatar_id.as_deref(),
                cand.avatar_is_home,
                &cand.name,
            );
            render_avatar(av, 24., cand.status, false, false, t.c(t.s2), t).into_any_element()
        };
        let mut row = div()
            .id(SharedString::from(format!("tagcand-{}", cand.name)))
            .role(gpui::Role::Button)
            .aria_label(format!("@{}", cand.name))
            .min_h(px(36.))
            .px(px(8.))
            .py(px(4.))
            .rounded(px(9.))
            .when(selected, |el| {
                el.bg(if is_special {
                    if t.is_light { rgba(0xD977061C) } else { rgba(0xF59E0B22) }
                } else {
                    t.c(t.chosen)
                })
            })
            .hover(|s| s.bg(t.c(t.s3)))
            .flex()
            .items_center()
            .gap(px(9.))
            .cursor_pointer()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.apply_mention_candidate(&place, at_clone.clone(), &c_ins, for_edit, cx);
                    if for_edit {
                        this.focus_edit_field(&place, window, cx);
                    } else {
                        this.focus_chat_input(&place, window, cx);
                    }
                }),
            )
            .child(leading)
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(1.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.))
                            .font_weight(if selected || is_special {
                                FontWeight::SEMIBOLD
                            } else {
                                FontWeight::MEDIUM
                            })
                            .text_color(if is_special {
                                if t.is_light { rgb(0x92400E) } else { rgb(0xFDE68A) }
                            } else {
                                t.c(t.t1)
                            })
                            .truncate()
                            .child(if is_special {
                                format!("@{}", cand.name)
                            } else {
                                cand.name.clone()
                            }),
                    )
                    .when_some(cand.desc, |col, d| {
                        col.child(
                            div()
                                .text_size(crate::theme::fsz(11.))
                                .text_color(t.c(t.t3))
                                .truncate()
                                .child(d),
                        )
                    }),
            );
        if let Some(badge) = cand.badge {
            let (bg_col, bd_col, txt_col) = if cand.badge_is_voice {
                (t.ca(t.green, 0x22), t.ca(t.green, 0x55), t.c(t.green))
            } else {
                (t.ca(t.accent, 0x24), t.ca(t.accent, 0x55), t.c(t.accent_soft))
            };
            row = row.child(
                div()
                    .flex_shrink_0()
                    .px(px(7.))
                    .py(px(2.))
                    .rounded_full()
                    .bg(bg_col)
                    .border_1()
                    .border_color(bd_col)
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(txt_col)
                    .child(badge),
            );
        }
        box_el = box_el.child(row);
    }
    box_el
}

/// The `#channel` suggestions over the box.
pub(in super::super) fn channel_suggestions_box(
    at: &At,
    t: ThemeTokens,
    w: Words,
    channel_candidates: Vec<crate::ui::ChannelCandidate>,
    mention_pick: usize,
    ch_at_tok: (usize, String),
    for_edit: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let mut box_el = div()
        .id("channelbox-popup")
        .w_full()
        .p(px(6.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(
            div()
                .px(px(8.))
                .py(px(4.))
                .mb(px(2.))
                .border_b_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_between()
                .child(
                    caps_title(if ch_at_tok.1.is_empty() { w.t("SALONS", "CHANNELS").to_string() } else { format!("{} · #{}", w.t("SALONS", "CHANNELS"), ch_at_tok.1) }, t)
                        .font_weight(FontWeight::BOLD),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(w.t("↑↓ · Tab / Entrée", "↑↓ · Tab / Enter")),
                ),
        );
    for (cidx, cand) in channel_candidates.into_iter().enumerate() {
        let selected = cidx == mention_pick;
        let (at_clone, place) = (ch_at_tok.clone(), at.clone());
        let slug = cand.slug.clone();
        let row = div()
            .id(SharedString::from(format!("chcand-{cidx}-{}", cand.id)))
            .role(gpui::Role::Button)
            .aria_label(format!("#{}", cand.name))
            .min_h(px(32.))
            .px(px(8.))
            .py(px(4.))
            .rounded(px(9.))
            .when(selected, |el| el.bg(t.c(t.chosen)))
            .hover(|s| s.bg(t.c(t.s3)))
            .flex()
            .items_center()
            .gap(px(9.))
            .cursor_pointer()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.apply_channel_candidate(&place, at_clone.clone(), &slug, for_edit, cx);
                    if for_edit {
                        this.focus_edit_field(&place, window, cx);
                    } else {
                        this.focus_chat_input(&place, window, cx);
                    }
                }),
            )
            .child(
                div()
                    .w(px(22.))
                    .h(px(22.))
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(icon(
                        if cand.is_voice { "volume-2" } else { "hash" },
                        14.,
                        if selected { t.c(t.t1) } else { t.c(t.t3) },
                    )),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .text_size(crate::theme::fsz(13.))
                    .font_weight(if selected { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                    .text_color(t.c(t.t1))
                    .truncate()
                    .child(cand.name),
            );
        box_el = box_el.child(row);
    }
    box_el
}

/// The `:shortcode:` emoji suggestions over the box.
pub(in super::super) fn emoji_suggestions_box(
    at: &At,
    app: &RooftopApp,
    t: ThemeTokens,
    w: Words,
    emoji_suggestions: Vec<crate::emoji_shortcodes::EmojiSuggestion>,
    mention_pick: usize,
    sc_match: crate::emoji_shortcodes::ShortcodeMatch,
    for_edit: bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let mut box_el = div()
        .id("emojibox-popup")
        .w_full()
        .p(px(6.))
        .rounded(px(14.))
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .shadow(t.floating_shadow())
        .flex()
        .flex_col()
        .gap(px(2.))
        .child(
            div()
                .px(px(8.))
                .py(px(4.))
                .mb(px(2.))
                .border_b_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_between()
                .child(
                    caps_title(format!(":{}", sc_match.query), t)
                        .font_weight(FontWeight::BOLD),
                )
                .child(
                    div()
                        .text_size(crate::theme::fsz(10.5))
                        .text_color(t.c(t.t3))
                        .child(w.t("↑↓ · Tab / Entrée", "↑↓ · Tab / Enter")),
                ),
        );
    for (eidx, sugg) in emoji_suggestions.into_iter().enumerate() {
        let selected = eidx == mention_pick;
        let (m_clone, place) = (sc_match.clone(), at.clone());
        let sugg_clone = sugg.clone();
        let (leading, label, is_custom): (AnyElement, String, bool) = match &sugg {
            crate::emoji_shortcodes::EmojiSuggestion::Custom { code, emoji, .. } => {
                let im = app.custom_emoji_image(&emoji.file_id);
                let el = div()
                    .w(px(22.))
                    .h(px(22.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .child(if let Some(im) = im {
                        img(im)
                            .w(px(crate::theme::glyph::EMOJI_SUGGEST))
                            .h(px(crate::theme::glyph::EMOJI_SUGGEST))
                            .object_fit(ObjectFit::Contain)
                            .into_any_element()
                    } else {
                        div()
                            .w(px(crate::theme::glyph::EMOJI_SUGGEST))
                            .h(px(crate::theme::glyph::EMOJI_SUGGEST))
                            .rounded(px(4.))
                            .bg(t.c(t.s3))
                            .into_any_element()
                    })
                    .into_any_element();
                (el, format!(":{code}:"), true)
            }
            crate::emoji_shortcodes::EmojiSuggestion::Unicode { code, glyph, .. } => (
                div()
                    .w(px(22.))
                    .h(px(22.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(crate::theme::fsz(16.))
                    .child(*glyph)
                    .into_any_element(),
                format!(":{code}:"),
                false,
            ),
        };
        let mut row = div()
            .id(SharedString::from(format!("emcand-{eidx}-{}", sugg.code())))
            .role(gpui::Role::Button)
            .aria_label(format!(":{}:", sugg.code()))
            .min_h(px(32.))
            .px(px(8.))
            .py(px(4.))
            .rounded(px(9.))
            .when(selected, |el| el.bg(t.c(t.chosen)))
            .hover(|s| s.bg(t.c(t.s3)))
            .flex()
            .items_center()
            .gap(px(9.))
            .cursor_pointer()
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.apply_emoji_suggestion_choice(&place, m_clone.clone(), &sugg_clone, for_edit, cx);
                    if for_edit {
                        this.focus_edit_field(&place, window, cx);
                    } else {
                        this.focus_chat_input(&place, window, cx);
                    }
                }),
            )
            .child(leading)
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .text_size(crate::theme::fsz(13.))
                    .font_weight(if selected { FontWeight::SEMIBOLD } else { FontWeight::MEDIUM })
                    .text_color(t.c(t.t1))
                    .truncate()
                    .child(label),
            );
        if is_custom {
            row = row.child(
                div()
                    .flex_shrink_0()
                    .px(px(7.))
                    .py(px(2.))
                    .rounded_full()
                    .bg(t.ca(t.accent, 0x24))
                    .border_1()
                    .border_color(t.ca(t.accent, 0x55))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.accent_soft))
                    .child(w.t("Serveur", "Server")),
            );
        }
        box_el = box_el.child(row);
    }
    box_el
}
