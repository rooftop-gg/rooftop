//! A line's words: the text, its translation, what is inside.
use super::*;
use crate::ui::pieces::moving::moving_img;

/// The words of a line, rich text and mentions, with « (modifié) ».
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn add_message_words(
    app: &RooftopApp,
    m: &UnifiedMsg,
    t: ThemeTokens,
    w: Words,
    is_dm: bool,
    follows: bool,
    my_aliases: &[String],
    known_mention_names: &[String],
    style_view: crate::profiles::ChatStyleView,
    surfaces: &[u32],
    selection_scope: crate::ui::MsgSelectionScope,
    mid: u64,
    mut body_col: gpui::Div,
    clean_text: &String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let collapsed_info = collapse_long_message(&clean_text);
    let is_expanded = app.expanded_long_msgs.contains(&(is_dm, mid));
    let (shown_text, fold_toggle) = match collapsed_info {
        Some((preview, total_lines)) if !is_expanded => (
            preview,
            Some((false, total_lines)),
        ),
        Some((_, total_lines)) => (
            clean_text.clone(),
            Some((true, total_lines)),
        ),
        None => (clean_text.clone(), None),
    };
    let inline_edited = (follows && m.edited).then(|| w.t(" (modifié)", " (edited)"));
    body_col = body_col.child(render_rich_text(
        mid,
        &shown_text,
        my_aliases,
        known_mention_names,
        app.store.font_scale(),
        m.persona.as_ref(),
        surfaces,
        style_view,
        // Keep chosen text frame decorations on grouped continuation messages too (matches iOS & Android).
        true,
        inline_edited,
        is_dm && fold_toggle.is_none(),
        selection_scope,
        !is_dm,
        t,
        app,
        cx,
    ));
    if let Some((expanded_now, total_lines)) = fold_toggle {
        let label = if expanded_now {
            w.t("Réduire", "Show less").to_string()
        } else {
            match app.store.lang {
                crate::i18n::Lang::Fr => format!("Voir plus · {total_lines} lignes"),
                crate::i18n::Lang::En => format!("Show more · {total_lines} lines"),
            }
        };
        let fade_base = if is_dm && m.is_mine {
            dm_mine_bubble_colors(t).0
        } else if is_dm {
            t.s2
        } else {
            t.s1
        };
        let toggle_btn = div()
            .id(SharedString::from(format!("msg-expand-{mid}")))
            .role(gpui::Role::Button)
            .aria_label(label.clone())
            .h(px(26.))
            .px(px(10.))
            .rounded(px(8.))
            .bg(t.c(t.s3))
            .border_1()
            .border_color(t.hairline_strong())
            .hover(|s| s.bg(t.c(t.s4)))
            .transitions(motion::tr_btn)
            .flex()
            .items_center()
            .gap(px(5.))
            .text_size(crate::theme::fsz(11.5))
            .font_weight(FontWeight::SEMIBOLD)
            .text_color(t.c(t.accent_soft))
            .cursor_pointer()
            .on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                toggle_expanded_long_msg(
                    &mut this.expanded_long_msgs,
                    is_dm,
                    mid,
                    expanded_now,
                );
                cx.notify();
            }))
            .child(icon(
                if expanded_now { "chevron-up" } else { "chevron-down" },
                12.,
                t.c(t.accent_soft),
            ))
            .child(label);
        if !expanded_now {
            body_col = body_col.child(
                div()
                    .w_full()
                    .mt(px(-14.))
                    .pt(px(18.))
                    .bg(gpui::linear_gradient(
                        180.,
                        gpui::linear_color_stop(t.ca(fade_base, 0x00), 0.0),
                        gpui::linear_color_stop(t.c(fade_base), 0.65),
                    ))
                    .flex()
                    .items_center()
                    .child(toggle_btn),
            );
        } else {
            body_col = body_col.child(
                div()
                    .mt(px(4.))
                    .flex()
                    .items_center()
                    .child(toggle_btn),
            );
        }
    }
    body_col
}

/// Under a line's words: « Traduction… », the translation, or the button to ask for it.
pub(in super::super) fn add_translation_state(
    app: &RooftopApp,
    m: &UnifiedMsg,
    t: ThemeTokens,
    w: Words,
    is_dm: bool,
    text_channel_id: &String,
    mid: u64,
    mut body_col: gpui::Div,
    tr_avail: bool,
    tr_key: &String,
    tr_in_flight: bool,
    tr_entry: Option<crate::ui::TranslatedMsgEntry>,
    clean_text: &String,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    if tr_in_flight {
        body_col = body_col.child(
            div()
                .mt(px(3.))
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.))
                .text_color(t.c(t.t3))
                .child(icon("globe", 11., t.c(t.t3)))
                .child(w.t("Traduction…", "Translating…")),
        );
    } else if let Some(ref tr) = tr_entry
        && !tr.same_language
    {
        let tr_toggle_key = tr_key.clone();
        if !tr.show_original {
            body_col = body_col.child(
                div()
                    .mt(px(5.))
                    .pl(px(9.))
                    .py(px(4.))
                    .border_l_2()
                    .border_color(t.ca(t.accent, 0xAA))
                    .rounded_r(px(6.))
                    .bg(t.ca(t.s3, 0x55))
                    .flex()
                    .flex_col()
                    .gap(px(3.))
                    .child(
                        div()
                            .text_size(crate::theme::fsz(13.5))
                            .text_color(t.c(t.t1))
                            .child(tr.text.clone()),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(5.))
                            .text_size(crate::theme::fsz(10.5))
                            .text_color(t.c(t.t3))
                            .child(icon("globe", 10.5, t.c(t.t3)))
                            .child(w.t("Traduit", "Translated"))
                            .child("·")
                            .child(
                                div()
                                    .id(SharedString::from(format!("msg-tr-toggle-{mid}")))
                                    .text_color(t.c(t.accent_soft))
                                    .cursor_pointer()
                                    .hover(|s| s.underline().text_color(t.c(t.t1)))
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        cx.stop_propagation();
                                        this.toggle_msg_original(&tr_toggle_key);
                                        cx.notify();
                                    }))
                                    .child(w.t("Masquer", "Hide")),
                            ),
                    ),
            );
        } else {
            body_col = body_col.child(
                div()
                    .mt(px(3.))
                    .flex()
                    .items_center()
                    .gap(px(5.))
                    .text_size(crate::theme::fsz(11.))
                    .text_color(t.c(t.t3))
                    .child(icon("globe", 11., t.c(t.t3)))
                    .child(
                        div()
                            .id(SharedString::from(format!("msg-tr-toggle-{mid}")))
                            .text_color(t.c(t.accent_soft))
                            .cursor_pointer()
                            .hover(|s| s.underline().text_color(t.c(t.t1)))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.toggle_msg_original(&tr_toggle_key);
                                cx.notify();
                            }))
                            .child(w.t("Afficher la traduction", "Show translation")),
                    ),
            );
        }
    }
    let _ = (app, m, is_dm, text_channel_id, tr_avail, clean_text);
    body_col
}

/// A room's line beside its face, or under the one before when grouped.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn message_inner(
    m: &UnifiedMsg,
    follows: bool,
    hhmm: String,
    t: ThemeTokens,
    body_col: gpui::Div,
    persona_accent_hex: Option<u32>,
    channel_id: &str,
    mid: u64,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    if follows {
        div()
            .w_full()
            .min_w_0()
            .flex()
            .items_start()
            .gap(px(10.))
            .child(
                div()
                    .flex_shrink_0()
                    .w(px(36.))
                    .pt(px(2.))
                    .flex()
                    .justify_end()
                    .text_size(crate::theme::fsz(10.5))
                    .text_color(t.ca(t.t3, 0x48))
                    .child(if m.at > 0 { hhmm } else { String::new() }),
            )
            .child(body_col)
    } else {
        let av_slot: AnyElement = if let Some(wh) = &m.webhook {
            let col = wh
                .color
                .as_deref()
                .and_then(|s| u32::from_str_radix(s.trim().trim_start_matches('#'), 16).ok())
                .unwrap_or(t.accent);
            let av_icon = m
                .embeds
                .first()
                .and_then(|e| e.icon.as_deref().and_then(safe_webhook_icon))
                .unwrap_or_else(|| {
                    if m.embeds.first().and_then(|e| e.workflow.as_ref()).is_some() {
                        "rocket"
                    } else {
                        "zap"
                    }
                });
            div()
                .flex_shrink_0()
                .mt(px(2.))
                .child(Avatar::webhook(m.avatar.clone(), col, av_icon, 36.).render(t))
                .into_any_element()
        } else if m.is_official {
            div()
                .flex_shrink_0()
                .mt(px(2.))
                .child(Avatar::official(36.).render(t))
                .into_any_element()
        } else {
            let av_author_l = m.author_id.clone();
            let av_chan_l = channel_id.to_string();
            let av_author_r = m.author_id.clone();
            let av_chan_r = channel_id.to_string();
            let border_col = persona_accent_hex
                .map(|hex| t.ca(hex, 0xB8))
                .unwrap_or_else(|| rgba(0xFFFFFF1E));
            div()
                .id(SharedString::from(format!("msg-av-{mid}")))
                .role(gpui::Role::Image)
                .aria_label(m.author_name.clone())
                .flex_shrink_0()
                .mt(px(2.))
                .cursor_pointer()
                .on_click(cx.listener(move |this, ev: &gpui::ClickEvent, _, cx| {
                    cx.stop_propagation();
                    if !av_author_l.is_empty() {
                        this.open_menu_at(
                            format!("member-{av_author_l}"),
                            MenuKind::Member {
                                member_id: av_author_l.clone(),
                                channel_id: av_chan_l.clone(),
                            },
                            ev.position(),
                            false,
                        );
                        cx.notify();
                    }
                }))
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                        cx.stop_propagation();
                        if !av_author_r.is_empty() {
                            this.open_menu_at(
                                format!("member-{av_author_r}"),
                                MenuKind::Member {
                                    member_id: av_author_r.clone(),
                                    channel_id: av_chan_r.clone(),
                                },
                                ev.position,
                                false,
                            );
                            cx.notify();
                        }
                    }),
                )
                .child(
                    Avatar::user(m.avatar.clone(), 36.)
                        .border(2., border_col)
                        .render(t),
                )
                .into_any_element()
        };
        div()
            .w_full()
            .min_w_0()
            .flex()
            .items_start()
            .gap(px(10.))
            .child(av_slot)
            .child(body_col)
    }
}

/// Honest inline notice for an encrypted message that cannot be decrypted on this device yet
/// (pre-join history, locked key vault, offline peer invite, or active sync), with a direct
/// button to unlock the Key Vault when applicable.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn add_e2ee_unreadable_notice(
    m: &UnifiedMsg,
    reason: rooftop_core::e2ee_store::E2eeUnreadableReason,
    t: ThemeTokens,
    w: Words,
    is_dm: bool,
    mid: u64,
    body_col: gpui::Div,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    use rooftop_core::e2ee_store::E2eeUnreadableReason;

    let (ico_name, label, show_unlock) = match reason {
        E2eeUnreadableReason::Syncing => (
            "refresh-cw",
            w.t("Synchronisation des clés en cours…", "Syncing encryption keys…"),
            false,
        ),
        E2eeUnreadableReason::PreJoinVaultLocked => (
            "lock",
            w.t(
                "Envoyé depuis un autre appareil avant l'ajout de celui-ci. Déverrouille ton coffre pour lire l'historique.",
                "Sent from another device before this one was added. Unlock your key vault to read older messages.",
            ),
            true,
        ),
        E2eeUnreadableReason::PreJoinNoKey => (
            "lock",
            w.t(
                "Envoyé depuis un autre appareil avant l'ajout de celui-ci (clé d'historique absente du coffre).",
                "Sent from another device before this one was added (history key not in vault).",
            ),
            false,
        ),
        E2eeUnreadableReason::WaitingForPeerInvite => (
            "clock",
            w.t(
                "En attente d'une clé d'un autre appareil ou membre en ligne.",
                "Waiting for a key from another online device or member.",
            ),
            false,
        ),
        E2eeUnreadableReason::StoreUnavailable => (
            "lock",
            w.t(
                "Coffre chiffré local indisponible (redémarre l'app).",
                "Local encrypted key store unavailable (restart the app).",
            ),
            false,
        ),
    };

    let text_col = if is_dm && m.is_mine {
        t.c(t.t2)
    } else {
        t.c(t.t3)
    };
    let ico_col = match reason {
        E2eeUnreadableReason::PreJoinVaultLocked => t.c(t.amber),
        E2eeUnreadableReason::Syncing => t.c(t.accent_soft),
        _ => text_col,
    };

    let mut row = div()
        .min_w_0()
        .flex()
        .flex_wrap()
        .items_center()
        .gap_x(px(7.))
        .gap_y(px(5.))
        .child(
            div()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(6.))
                .child(div().flex_shrink_0().child(icon(ico_name, 12.5, ico_col)))
                .child(
                    div()
                        .min_w_0()
                        .text_size(crate::theme::fsz(12.5))
                        .line_height(crate::theme::fsz(17.))
                        .text_color(text_col)
                        .child(label),
                ),
        );

    if show_unlock {
        let unlock_label = w.t("Déverrouiller le coffre", "Unlock key vault");
        row = row.child(
            div()
                .id(SharedString::from(format!("e2ee-unlock-vault-{mid}")))
                .role(gpui::Role::Button)
                .aria_label(unlock_label)
                .flex_shrink_0()
                .h(px(24.))
                .px(px(9.))
                .rounded(px(7.))
                .bg(t.ca(t.accent, 0x22))
                .border_1()
                .border_color(t.ca(t.accent, 0x55))
                .hover(|s| s.bg(t.ca(t.accent, 0x36)))
                .transitions(motion::tr_btn)
                .flex()
                .items_center()
                .gap(px(5.))
                .text_size(crate::theme::fsz(11.5))
                .font_weight(FontWeight::SEMIBOLD)
                .text_color(t.c(t.accent_soft))
                .cursor_pointer()
                .on_click(cx.listener(|this, _, _, cx| {
                    cx.stop_propagation();
                    this.open_settings(crate::ui::SettingsTab::Account);
                    cx.notify();
                }))
                .child(icon("shield", 11., t.c(t.accent_soft)))
                .child(unlock_label),
        );
    }

    body_col.child(row)
}

/// A line's text: a GIF, big emoji, or its words with their translation, invites and link preview.
#[allow(clippy::too_many_arguments)]
pub(in super::super) fn add_message_text(
    app: &mut RooftopApp,
    m: &UnifiedMsg,
    t: ThemeTokens,
    w: Words,
    is_dm: bool,
    follows: bool,
    text_channel_id: &String,
    my_aliases: &[String],
    known_mention_names: &[String],
    style_view: crate::profiles::ChatStyleView,
    surfaces: &[u32],
    selection_scope: crate::ui::MsgSelectionScope,
    chat_media_max_w: f32,
    mid: u64,
    mut body_col: gpui::Div,
    dm_invite_only: &mut bool,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    if let Some(gif_url) = line_gif(&m.text, m.encrypted) {
        if parse_gif_url_dims(&gif_url).is_some() {
            app.fetch_remote_image(gif_url.clone());
        } else {
            app.fetch_remote_image_for_chat(gif_url.clone());
        }
        let max_gif_w = if chat_media_max_w.is_finite() && chat_media_max_w > 0.0 {
            chat_media_max_w.clamp(120.0, 300.0)
        } else {
            300.0
        };
        if let Some(im) = app.images.get_remote(&gif_url) {
            let lb = gif_url.clone();
            let sz = im.size(0);
            let (src_w, src_h) = if sz.width.0 > 0 && sz.height.0 > 0 {
                (sz.width.0 as f32, sz.height.0 as f32)
            } else {
                parse_gif_url_dims(&gif_url).unwrap_or((300.0, 200.0))
            };
            let (disp_w, disp_h) = fit_gif_box_size(src_w, src_h, max_gif_w, 240.0);
            body_col = body_col.child(
                div()
                    .id(SharedString::from(format!("gif-{mid}")))
                    .mt(px(3.))
                    .flex_shrink_0()
                    .w(px(disp_w))
                    .h(px(disp_h))
                    .rounded(px(10.))
                    .overflow_hidden()
                    .cursor_pointer()
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.open_picture(lb.clone(), cx);
                    }))
                    .child(
                        moving_img(SharedString::from(format!("gif-img-{mid}")), im)
                            .size_full()
                            .rounded(px(10.))
                            .object_fit(ObjectFit::Contain),
                    ),
            );
        } else if app.images.remote_failed(&gif_url) {
            let open_u = gif_url.clone();
            body_col = body_col.child(
                div()
                    .id(SharedString::from(format!("gif-failed-{mid}")))
                    .mt(px(2.))
                    .text_size(crate::theme::fsz(13.))
                    .text_color(t.c(t.accent_soft))
                    .cursor_pointer()
                    .hover(|s| s.underline())
                    .on_click(move |_, _, _| {
                        crate::os_shell::open_external(&open_u);
                    })
                    .child(gif_url),
            );
        } else {
            let (src_w, src_h) = parse_gif_url_dims(&gif_url).unwrap_or((240.0, 160.0));
            let (disp_w, disp_h) = fit_gif_box_size(src_w, src_h, max_gif_w, 240.0);
            let skel = div()
                .id(SharedString::from(format!("gif-loading-{mid}")))
                .mt(px(3.))
                .flex_shrink_0()
                .w(px(disp_w))
                .h(px(disp_h))
                .rounded(px(10.))
                .bg(t.c(t.s2))
                .border_1()
                .border_color(t.hairline())
                .flex()
                .items_center()
                .justify_center()
                .child(
                    div()
                        .px(px(8.))
                        .py(px(3.))
                        .rounded(px(6.))
                        .bg(t.c(t.s3))
                        .text_size(crate::theme::fsz(11.))
                        .font_weight(FontWeight::SEMIBOLD)
                        .text_color(t.c(t.t3))
                        .child("GIF"),
                );
            let skel_el: AnyElement = if app.last_window_focused {
                skel.with_animation(
                    SharedString::from(format!("gif-skel-pulse-{mid}")),
                    motion::anim_live_pulse(),
                    |el, p| el.opacity(motion::pulse_wave(p, 0.56, 0.94)),
                )
                .into_any_element()
            } else {
                skel.opacity(0.75).into_any_element()
            };
            body_col = body_col.child(skel_el);
        }
    } else if is_jumbo_emoji(&m.text) {
        body_col = body_col.child(
            div()
                .py(px(2.))
                .text_size(crate::theme::fsz(36.))
                .child(m.text.trim().to_string()),
        );
    } else {
        let tr_avail = app.translate_available();
        let tr_key = RooftopApp::translate_msg_key(is_dm, text_channel_id, mid);
        let tr_target = app.translate_target_lang();
        let tr_in_flight = tr_avail
            && app
                .translating_keys
                .get(&tr_key)
                .is_some_and(|(tg, src)| tg == tr_target && src == &m.text);
        let tr_entry = tr_avail
            .then(|| {
                app.translated_msgs
                    .get(&tr_key)
                    .filter(|e| e.source_text == m.text && e.target == tr_target)
                    .cloned()
            })
            .flatten();
        let LineCards { text: clean_text, invites, preview } =
            line_cards(&m.text, m.encrypted, &app.http.front_url);
        if !clean_text.is_empty() {
            body_col = add_message_words(
                app,
                m,
                t,
                w,
                is_dm,
                follows,
                my_aliases,
                known_mention_names,
                style_view,
                surfaces,
                selection_scope,
                mid,
                body_col,
                &clean_text,
                cx,
            );
        }
        body_col = add_translation_state(
            app,
            m,
            t,
            w,
            is_dm,
            text_channel_id,
            mid,
            body_col,
            tr_avail,
            &tr_key,
            tr_in_flight,
            tr_entry,
            &clean_text,
            cx,
        );
        if is_dm
            && clean_text.trim().is_empty()
            && !invites.is_empty()
            && m.files.is_empty()
        {
            *dm_invite_only = true;
        }
        for (inv_idx, inv) in invites.iter().enumerate() {
            body_col = body_col.child(render_invite_card(
                app,
                inv,
                mid,
                inv_idx,
                is_dm,
                chat_media_max_w,
                t,
                cx,
            ));
        }

        // Rich link preview for BOTH DMs and Rooms (respects `<url>` suppression and skips Rooftop invites)
        if let Some(u) = preview {
            body_col = add_link_preview(app, t, w, mid, body_col, u, chat_media_max_w, cx);
        }
    }
    body_col
}
