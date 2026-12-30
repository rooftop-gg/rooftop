//! The bottom of a room's or a conversation's text: the box one writes in, or why one cannot write here.
use super::*;

// One file per subject (they were here: what was private is pub(super)).
mod suggestions;
mod files;
mod media;
mod bars;
pub(super) use self::{
    suggestions::*,
    files::*,
    media::*,
    bars::*,
};
use crate::ui::pieces::button::icon_button;

/// The bottom of the text: the box one writes in with its buttons (or why one cannot write),
/// plus an optional floating autocomplete overlay (`@mention`, `#channel`, `:emoji:`) mounted
/// over the message scroll area so opening suggestions never resizes or shifts the chat list.
pub(super) fn render_composer(
    app: &mut RooftopApp,
    rc: &RoomCtx,
    id_for_wizz: String,
    text_channel_id: String,
    may_write: bool,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> (AnyElement, Option<AnyElement>) {
    let RoomCtx {
        is_dm, target_id, w, in_this_call, t, is_official_dm, show_stage, show_left, stacked_room,
        ..
    } = *rc;
    let typing_key = if is_dm { target_id } else { &text_channel_id };
    let typers = app.typing_names_for(typing_key);
    let typing_line = match typers.len() {
        0 => None,
        1 => Some(format!("{} {}…", typers[0], w.t("écrit", "is typing"))),
        2 => Some(format!(
            "{} {} {} {}…",
            typers[0],
            w.t("et", "and"),
            typers[1],
            w.t("écrivent", "are typing")
        )),
        _ => Some(w.t("Plusieurs personnes écrivent…", "Several people are typing…").to_string()),
    };

    // `@mention`, `#channel`, and `:shortcode:` live autocomplete popup (supports both composer and inline message edit)
    let suggestions_for_edit = app.active_suggestion_input(window, cx).1;
    let (mention_at, mention_candidates) = if may_write {
        app.active_mention_candidates(window, cx)
    } else {
        (None, Vec::new())
    };
    let mention_open = mention_at.is_some() && !mention_candidates.is_empty();
    let (channel_at, channel_candidates) = if may_write && !mention_open {
        app.active_channel_candidates(window, cx)
    } else {
        (None, Vec::new())
    };
    let channel_open = channel_at.is_some() && !channel_candidates.is_empty();
    let (emoji_at, emoji_suggestions) = if may_write && !mention_open && !channel_open {
        app.active_emoji_suggestions(window, cx)
    } else {
        (None, Vec::new())
    };
    let emoji_open = emoji_at.is_some() && !emoji_suggestions.is_empty();
    app.mention_was_open = mention_open || channel_open || emoji_open;
    if app.editing_msg.is_some() {
        let edit_mention_open = suggestions_for_edit && app.mention_was_open;
        let edit_focused = app.msg_edit_input.focus_handle(cx).is_focused(window);
        let win_active = window.is_window_active();
        let font_scale = app.store.font_scale();
        let edit_placeholder = w.t("Modifier le message", "Edit message");
        app.msg_edit_view.update(cx, |view, cx| {
            view.sync(
                edit_placeholder,
                font_scale,
                edit_mention_open,
                edit_focused,
                win_active,
                t.c(t.t1),
                t.c(t.t3),
                t.ca(t.accent, 0x55),
                cx,
            );
        });
    }
    let mention_pick = if mention_open {
        app.mention_index.min(mention_candidates.len() - 1)
    } else if channel_open {
        app.mention_index.min(channel_candidates.len() - 1)
    } else if emoji_open {
        app.mention_index.min(emoji_suggestions.len() - 1)
    } else {
        0
    };

    let wizz_key = if is_dm {
        format!("dm:{target_id}")
    } else {
        format!("room:{target_id}")
    };
    let wizz_cd = app.wizz_cooldown_secs(&wizz_key);
    let dm_wizz_block = if is_dm {
        app.dm_wizz_blocked_reason(&target_id)
    } else {
        None
    };
    let show_sound = (is_dm && !is_official_dm) || in_this_call;
    // In servers, voice Wizz lives directly in the voice dock next to Soundbox (never in text channel composers).
    let show_wizz = !app.is_self_guest() && is_dm && !is_official_dm;
    let wizz_disabled = wizz_cd.is_some() || dm_wizz_block.is_some();
    let wizz_tip: &'static str = match dm_wizz_block {
        Some("offline") => w.t("Hors ligne, impossible d'envoyer un wizz", "Offline, can't send a nudge"),
        Some("busy") => w.t("Ne pas déranger, impossible d'envoyer un wizz", "Do not disturb, can't send a nudge"),
        _ => w.t("Envoyer un wizz", "Send a nudge"),
    };

    let composer_pad_x = if show_stage && !stacked_room {
        px(10.)
    } else {
        px(14.)
    };
    let composer_pad_b = if show_stage && !stacked_room {
        px(10.)
    } else {
        px(12.)
    };

    // Paused here: one reads, neither writes nor talks, until it lifts itself.
    let paused_left = if is_dm { None } else { app.my_pause_left(&target_id) };
    let pending_dm_req = if is_dm {
        app.dm_requests.iter().find(|r| r.from == *target_id && r.mode.as_deref() != Some("compose")).cloned()
    } else {
        None
    };
    let mut suggestion_overlay: Option<AnyElement> = None;
    let composer: AnyElement = if let Some(req) = pending_dm_req {
        dm_request_bar(t, w, composer_pad_x, composer_pad_b, req, cx)
    } else if let Some(left) = paused_left {
        div()
            .px(composer_pad_x)
            .pb(composer_pad_b)
            .pt(px(6.))
            .flex()
            .items_center()
            .gap(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .text_color(t.c(t.t3))
            .child(icon("clock", 13., t.c(t.t3)))
            .child({
                // How long, and until when: « encore 59 min, jusqu'à 00:56 », as on the web.
                let left_ms = left.as_millis() as u64;
                let end = local_date_and_hhmm(crate::ui::now_ms() + left_ms).map(|(_, hm)| hm).unwrap_or_default();
                format!(
                    "{} {}{}.",
                    w.t("Tu es en pause dans ce salon : encore", "You are paused in this room for"),
                    crate::roles::left_words(left_ms, w),
                    if end.is_empty() { String::new() } else { format!("{}{end}", w.t(", jusqu'à ", ", until ")) }
                )
            })
            .into_any_element()
    } else if !may_write {
        div()
            .px(composer_pad_x)
            .pb(composer_pad_b)
            .pt(px(6.))
            .text_size(crate::theme::fsz(12.5))
            .text_color(t.c(t.t3))
            .child(w.t(
                "Ce salon est en lecture seule (annonces).",
                "This room is read-only (announcements).",
            ))
            .into_any_element()
    } else {
        // Floating autocomplete popup (`@mention`, `#channel`, `:emoji:`):
        // mounted as an absolute overlay over the chat list so opening/filtering/closing
        // suggestions NEVER resizes the message list or jumps the inline edit box.
        let popup_box: Option<AnyElement> = if let Some(at_tok) = mention_at {
            Some(
                mention_suggestions_box(
                    app,
                    t,
                    w,
                    mention_candidates,
                    mention_pick,
                    at_tok,
                    suggestions_for_edit,
                    cx,
                )
                .into_any_element(),
            )
        } else if let (true, Some(ch_at_tok)) = (channel_open, channel_at) {
            Some(
                channel_suggestions_box(
                    t,
                    w,
                    channel_candidates,
                    mention_pick,
                    ch_at_tok,
                    suggestions_for_edit,
                    cx,
                )
                .into_any_element(),
            )
        } else if emoji_open {
            let sc_match = emoji_at.unwrap();
            Some(
                emoji_suggestions_box(
                    app,
                    t,
                    w,
                    emoji_suggestions,
                    mention_pick,
                    sc_match,
                    suggestions_for_edit,
                    cx,
                )
                .into_any_element(),
            )
        } else {
            None
        };
        if let Some(pop) = popup_box {
            let overlay = if suggestions_for_edit {
                if let (Some(eb), Some(cb)) = (app.prev_msg_edit_rect, app.prev_chat_list_rect) {
                    let cb_w = f32::from(cb.size.width).max(200.0);
                    let cb_h = f32::from(cb.size.height).max(160.0);
                    let space_above = (f32::from(eb.origin.y - cb.origin.y) - 10.0).max(0.0);
                    let space_below =
                        (f32::from(cb.origin.y + cb.size.height - (eb.origin.y + eb.size.height)) - 30.0)
                            .max(0.0);
                    let open_above = space_above >= 220.0 || space_above >= space_below;
                    let max_h = if open_above { space_above } else { space_below }
                        .clamp(110.0, 320.0);
                    let pop_w = f32::from(eb.size.width)
                        .clamp(260.0, 420.0)
                        .min((cb_w - 16.0).max(200.0));
                    let rel_left = f32::from(eb.origin.x - cb.origin.x)
                        .clamp(8.0, (cb_w - pop_w - 8.0).max(8.0));
                    let mut wrap = div()
                        .id("chat-suggest-overlay")
                        .absolute()
                        .left(px(rel_left))
                        .w(px(pop_w))
                        .max_h(px(max_h))
                        .overflow_y_scroll()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| {
                            cx.stop_propagation();
                        })
                        .child(pop);
                    if open_above {
                        let from_bottom =
                            (f32::from(cb.origin.y + cb.size.height - eb.origin.y) + 6.0)
                                .clamp(4.0, (cb_h - 40.0).max(4.0));
                        wrap = wrap.bottom(px(from_bottom));
                    } else {
                        let from_top =
                            (f32::from(eb.origin.y + eb.size.height - cb.origin.y) + 26.0)
                                .clamp(4.0, (cb_h - 40.0).max(4.0));
                        wrap = wrap.top(px(from_top));
                    }
                    wrap.into_any_element()
                } else {
                    div()
                        .id("chat-suggest-overlay")
                        .absolute()
                        .bottom(px(4.))
                        .left(composer_pad_x)
                        .right(composer_pad_x)
                        .max_h(px(320.))
                        .overflow_y_scroll()
                        .on_mouse_down(MouseButton::Left, |_, _, cx| {
                            cx.stop_propagation();
                        })
                        .child(pop)
                        .into_any_element()
                }
            } else if is_dm && !show_left {
                div()
                    .id("chat-suggest-overlay")
                    .absolute()
                    .bottom(px(4.))
                    .left(composer_pad_x)
                    .right(composer_pad_x)
                    .max_h(px(320.))
                    .overflow_y_scroll()
                    .flex()
                    .justify_center()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                        cx.stop_propagation();
                    })
                    .child(div().w_full().max_w(px(DM_READING_COLUMN_MAX_W)).child(pop))
                    .into_any_element()
            } else {
                div()
                    .id("chat-suggest-overlay")
                    .absolute()
                    .bottom(px(4.))
                    .left(composer_pad_x)
                    .right(composer_pad_x)
                    .max_h(px(320.))
                    .overflow_y_scroll()
                    .on_mouse_down(MouseButton::Left, |_, _, cx| {
                        cx.stop_propagation();
                    })
                    .child(pop)
                    .into_any_element()
            };
            suggestion_overlay = Some(overlay);
        }

        let composer_col = div()
            .relative()
            .w_full()
            .min_w_0()
            .px(composer_pad_x)
            .pb(composer_pad_b)
            .pt(px(4.))
            .flex()
            .flex_col()
            .gap(px(5.));

        let composer_built = composer_col
            // Animated multi-typer `.typingbar` in `--accent-soft` (1:1 `@keyframes typingBounce`)
            .when_some(typing_line, |col, line| composer_typing_bar(app, t, col, line))
            // Electron-ISO `.replybar` with accent left bar & reply icon
            .when_some(app.reply_to.clone(), |col, (_, rname, rtext)| composer_reply_bar(
                app,
                t,
                w,
                rname,
                col,
                rtext,
                cx,
            ))
            // Staged attachments preview strip right above `#say`.
            .when(app.has_active_staged_files(), |col| staged_files_tray(app, t, w, col, window, cx))
            // Composer `#say` box: full-width 2-row SOTA card whenever inline icons would leave < 220px to type.
            .child(composer_say_box(
                app,
                rc,
                id_for_wizz,
                mention_open && !suggestions_for_edit,
                channel_open && !suggestions_for_edit,
                emoji_open && !suggestions_for_edit,
                wizz_cd,
                show_sound,
                show_wizz,
                wizz_disabled,
                wizz_tip,
                window,
                cx,
            ));
        if is_dm && !show_left {
            div()
                .w_full()
                .flex()
                .justify_center()
                .child(div().w_full().max_w(px(DM_READING_COLUMN_MAX_W)).child(composer_built))
                .into_any_element()
        } else {
            composer_built.into_any_element()
        }
    };
    (composer, suggestion_overlay)
}

/// The box one writes in, with its buttons around: files, emoji, GIF, wizz, sound, send.
pub(super) fn composer_say_box(
    app: &RooftopApp,
    rc: &RoomCtx,
    id_for_wizz: String,
    mention_open: bool,
    channel_open: bool,
    emoji_open: bool,
    wizz_cd: Option<u64>,
    show_sound: bool,
    show_wizz: bool,
    wizz_disabled: bool,
    wizz_tip: &'static str,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let RoomCtx { is_dm, t, w, is_universal_lobby, target_id, live_chat_w, .. } = *rc;
    let composer_focused = app.chat_input.focus_handle(cx).is_focused(window);
    let show_translate = app.translate_available();
    let draft_lang = show_translate
        .then(|| app.active_translate_scope())
        .flatten()
        .and_then(|scope| app.draft_translate_lang_for(&scope));
    let tr_menu_on = app
        .open_menu
        .as_ref()
        .is_some_and(|m| matches!(m.kind, MenuKind::DraftTranslateLang));
    let visible_btns = 4
        + usize::from(show_sound)
        + usize::from(show_wizz)
        + usize::from(show_translate);
    let stacked_composer = composer_should_stack(live_chat_w, visible_btns, 34.0);
    let btn_sz = if stacked_composer { 30.0 } else { 34.0 };
    let ico_sz = if stacked_composer { 16.0 } else { 17.5 };
    let gif_on = matches!(app.active_modal, Some(ModalKind::PickerBoard(BoardTab::Gifs)))
        && app.react_target.is_none();
    let emoji_on = matches!(app.active_modal, Some(ModalKind::PickerBoard(BoardTab::Emoji)))
        && app.react_target.is_none();
    let sound_on = matches!(app.active_modal, Some(ModalKind::PickerBoard(BoardTab::Soundbox)));
    let style_menu_on = app
        .open_menu
        .as_ref()
        .is_some_and(|m| matches!(m.kind, MenuKind::ChatStyle));
    let active_style_now = app.effective_composer_style();
    let active_prof_now = app.active_profile_for_context();
    let style_active = style_menu_on
        || active_style_now.as_ref().is_some_and(|s| s.is_expressive());
    let style_dot_hex = crate::profiles::parse_hex(&active_prof_now.color).unwrap_or(t.accent);
    let style_rect = new_anchor_slot();
    let style_rect_c = style_rect.clone();

    let style_btn = composer_style_button(
        t,
        w,
        btn_sz,
        style_menu_on,
        active_prof_now.clone(),
        style_active,
        style_dot_hex,
        style_rect,
        style_rect_c,
        cx,
    );

    let attach_btn = icon_button("chat-attach-btn", btn_sz, icon("plus", ico_sz, t.c(t.t1)), t.c(t.s3))
        .group("chat-attach-btn")
        .flex_shrink_0()
        .bg(t.c(t.s2))
        .border_1()
        .border_color(t.hairline_strong())
        .rounded(px(8.))
        .active(|s| s.bg(t.c(t.s4)))
        .transitions(motion::tr_btn)
        .tip_button(
            w.t("Joindre un fichier", "Attach a file"),
            t,
        )
        .on_click(cx.listener(|this, _, _, cx| {
            this.attach_file_to_chat(cx);
        }));

    let media_row = composer_media_row(
        app,
        rc,
        id_for_wizz,
        wizz_cd,
        show_sound,
        show_wizz,
        wizz_disabled,
        wizz_tip,
        show_translate,
        draft_lang,
        tr_menu_on,
        btn_sz,
        ico_sz,
        gif_on,
        emoji_on,
        sound_on,
        cx,
    );
    let has_staged_files = app.has_active_staged_files();
    // No Send button: Enter sends, as on the web.

    let placeholder = if has_staged_files {
        w.t(
            "Ajouter un message… (Entrée pour envoyer)",
            "Add a caption… (Enter to send)",
        )
    } else if is_universal_lobby {
        w.t(
            "Pose une question rapide…",
            "Ask a quick question…",
        )
    } else {
        w.write()
    };
    let chat_focused = app.chat_input.focus_handle(cx).is_focused(window);
    let active_mode = active_style_now.as_ref().and_then(|s| s.mode);
    let composer_fg = match active_mode {
        Some(crate::profiles::ChatColorMode::Solid)
        | Some(crate::profiles::ChatColorMode::AltChar)
        | Some(crate::profiles::ChatColorMode::AltWord)
        | Some(crate::profiles::ChatColorMode::Gradient) => t.c(
            crate::profiles::adapt_text_color(Some(&active_prof_now.color), t.is_light, Some(t.input_well)),
        ),
        Some(crate::profiles::ChatColorMode::Pill) => t.c(
            crate::profiles::adapt_bg_surface(Some(&active_prof_now.color), t.is_light).pill_text,
        ),
        _ => t.c(t.t1),
    };
    let composer_style_cfg = active_style_now
        .as_ref()
        .filter(|s| s.is_expressive())
        .map(|style| crate::ui::ComposerStyleConfig {
            style: style.clone(),
            primary_hex: active_prof_now.color.clone(),
            surfaces: vec![t.input_well],
            is_light: t.is_light,
            t2: t.t2,
            t3: t.t3,
            font: style.font.and_then(|f| f.gpui_font(FontWeight::NORMAL, w.lang)),
        });
    app.chat_input_view.update(cx, |view, cx| {
        view.sync(
            placeholder,
            app.store.font_scale(),
            mention_open || channel_open || emoji_open,
            chat_focused,
            window.is_window_active(),
            composer_fg,
            t.c(t.t3),
            t.ca(t.accent, 0x55),
            cx,
        );
        view.sync_style(composer_style_cfg, cx);
    });

    let focus_halo = vec![BoxShadow {
        color: gpui::rgb_to_hsla(t.ca(t.accent, 0x29)).into(),
        offset: point(px(0.), px(0.)),
        blur_radius: px(0.),
        spread_radius: px(2.),
        inset: false,
    }];

    let mut box_div = div()
        .id("say-composer-box")
        .role(gpui::Role::Group)
        .aria_label(w.write())
        .w_full()
        .min_w_0()
        .min_h(px(44.))
        .pt(px(4.))
        .pr(if stacked_composer { px(6.) } else { px(4.) })
        .pb(px(4.))
        .pl(if stacked_composer { px(2.) } else { px(0.) })
        .rounded(px(14.))
        .bg(t.c(t.input_well))
        .border_1()
        .border_color(if composer_focused {
            t.c(t.accent_soft)
        } else {
            t.hairline()
        })
        .when(!composer_focused, |d| {
            d.hover(|s| s.border_color(t.hairline_strong()))
        })
        .when(composer_focused, |d| d.shadow(focus_halo))
        .transitions(motion::tr_card)
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(|this, _, window, cx| {
                this.focus_chat_input(window, cx);
                if this.mention_was_open {
                    cx.notify();
                }
            }),
        )
        .on_mouse_up(
            MouseButton::Left,
            cx.listener(|this, _, window, cx| {
                let txt = this.chat_input.read(cx).as_str();
                if this.mention_was_open || txt.contains('@') || txt.contains('#') || txt.contains(':') {
                    cx.defer_in(window, |this, _, cx| {
                        let may_mention = matches!(this.active_view, ActiveView::Room { .. })
                            || matches!(&this.active_view, ActiveView::Dm { with } if rooftop_net::home::is_group_id(with));
                        let may_channel = matches!(this.active_view, ActiveView::Room { .. });
                        let (has_at, has_hash, has_colon) = {
                            let s = this.chat_input.read(cx);
                            crate::ui::has_active_composer_trigger(
                                s.as_str(),
                                s.caret_byte_offset(),
                                may_mention,
                                may_channel,
                            )
                        };
                        if this.mention_was_open || has_at || has_hash || has_colon {
                            cx.notify();
                        }
                    });
                }
            }),
        )
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(|this, ev: &gpui::MouseDownEvent, window, cx| {
                cx.stop_propagation();
                this.focus_chat_input(window, cx);
                this.open_menu_at(
                    "chat-input-ctx",
                    MenuKind::ChatInput,
                    ev.position,
                    true,
                );
                cx.notify();
            }),
        );
    let vn_btn = icon_button("chat-voice-note", 30., icon("mic", 15.5, t.c(t.t2)), t.c(t.s3))
        .rounded(px(8.))
        .tip_button(w.t("Message vocal", "Voice message"), t)
        .on_click(cx.listener(|this, _, _, cx| {
            this.start_voice_note(cx);
        }));

    let has_text = !app.chat_input.read(cx).as_str().trim().is_empty();
    let can_send_now = has_staged_files || has_text;
    let send_target = target_id.clone();
    let send_btn = crate::ui::pieces::button::sign_button(
        "chat-send-btn",
        crate::ui::pieces::button::Kind::Accent,
        icon("arrow-right", 13.5, crate::ui::pieces::button::on_fill()),
        w.t("Envoyer", "Send"),
        t,
    )
    .flex_shrink_0()
    .h(px(btn_sz))
    .px(px(11.))
    .gap(px(5.))
    .text_size(crate::theme::fsz(12.5))
    .font_weight(FontWeight::BOLD)
    .on_click(cx.listener(move |this, _, _, cx| {
        this.send_active_chat(&send_target, is_dm, cx);
    }));

    if let Some(ref rec) = app.voice_note_rec {
        box_div = voice_note_recording_box(target_id, t, w, is_dm, box_div, rec, cx);
    } else if stacked_composer {
        box_div = box_div
            .flex()
            .flex_col()
            .gap(px(2.))
            .child(div().w_full().min_w_0().child(app.chat_input_view.clone()))
            .child(
                div()
                    .w_full()
                    .pt(px(3.))
                    .pl(px(6.))
                    .pr(px(2.))
                    .border_t_1()
                    .border_color(t.ca(t.border_subtle, 0x99))
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(attach_btn)
                            .child(vn_btn)
                            .child(style_btn),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .child(media_row)
                            .when(can_send_now, |el| el.child(send_btn)),
                    ),
            );
    } else {
        let icon_row = div()
            .flex_shrink_0()
            .flex()
            .items_center()
            .gap(px(4.))
            .child(style_btn)
            .child(media_row)
            .child(vn_btn)
            .when(can_send_now, |el| el.child(send_btn));
        box_div = box_div
            .pl(px(6.))
            .flex()
            .items_end()
            .gap(px(6.))
            .child(attach_btn)
            .child(div().flex_1().min_w_0().child(app.chat_input_view.clone()))
            .child(icon_row);
    }
    // Words over the limit: « 5 546 / 4 000 » and a way to send them whole, never cut without a word.
    let typed_len = app.chat_input.read(cx).as_str().encode_utf16().count();
    if typed_len > crate::protocol::MESSAGE_MAX {
        let long_bar = long_message_bar(t, w, is_dm, typed_len, target_id.clone(), cx);
        div()
            .w_full()
            .flex()
            .flex_col()
            .child(long_bar)
            .child(box_div)
            .into_any_element()
    } else {
        box_div.into_any_element()
    }
}

/// The writing style button of the box, with the dot of the style in use.
pub(super) fn composer_style_button(
    t: ThemeTokens,
    w: Words,
    btn_sz: f32,
    style_menu_on: bool,
    active_prof_now: crate::profiles::Profile,
    style_active: bool,
    style_dot_hex: u32,
    style_rect: crate::ui::menu::AnchorBoundsSlot,
    style_rect_c: crate::ui::menu::AnchorBoundsSlot,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    div()
        .id("chat-style-btn")
        .group("chat-style-btn")
        .relative()
        .flex_shrink_0()
        .w(px(btn_sz))
        .h(px(btn_sz))
        .rounded(px(8.))
        .when(style_menu_on, |b| b.bg(t.c(t.s4)))
        .when(!style_menu_on && style_active, |b| b.bg(t.ca(style_dot_hex, 0x24)))
        .hover(|s| s.bg(t.c(t.s3)))
        .active(|s| s.bg(t.c(t.s4)))
        .transitions(motion::tr_btn)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .tip_button(w.t("Style d'écriture", "Writing style"), t)
        .child(track_anchor_bounds(style_rect))
        .on_mouse_down(
            MouseButton::Left,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_from(
                    "chat-style",
                    MenuKind::ChatStyle,
                    style_rect_c.get(),
                    ev.position,
                    true,
                );
                cx.notify();
            }),
        )
        .child(
            div()
                .text_size(crate::theme::fsz(13.))
                .font_weight(FontWeight::BOLD)
                .text_color(if style_active {
                    t.c(crate::profiles::adapt_text_color(Some(&active_prof_now.color), t.is_light, Some(t.input_well)))
                } else {
                    t.c(t.t2)
                })
                .child("Aa"),
        )
        .when(style_active, |b| {
            b.child(
                div()
                    .absolute()
                    .top(px(4.))
                    .right(px(4.))
                    .w(px(6.))
                    .h(px(6.))
                    .rounded_full()
                    .bg(t.c(style_dot_hex)),
            )
        })
}

