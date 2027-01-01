//! One row of a room's or a conversation's thread: a message, one of ours not sent yet, a day or « NOUVEAU ».
use super::*;

// One file per subject (they were here: what was private is pub(super)).
mod events;
mod header;
mod words;
mod embeds;
mod actions;
mod dm_bubble;
mod pending;
pub(super) use self::{
    events::*,
    header::*,
    words::*,
    embeds::{add_link_preview, fit_gif_box_size, parse_gif_url_dims},
    actions::*,
    dm_bubble::*,
    pending::*,
};
pub(in crate::ui) use self::pending::OutboxAnnouncer;

/// One message of the thread (or its wizz, sound or call line), drawn when the list shows it.
pub(super) fn render_chat_line(
    app: &mut RooftopApp,
    c: &ChatCtx,
    m: &UnifiedMsg,
    follows: bool,
    hhmm: String,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let ChatCtx {
        t,
        w,
        a11y_on,
        is_dm,
        dm_bubble_max_w,
        chat_media_max_w,
        ref target_id,
        ref text_channel_id,
        ref my_id_for_rx,
        ref my_aliases,
        allow_broad,
        ref known_mention_names,
        may_delete_others,
        may_edit_mine,
        editing_id,
        flash_id,
        style_view,
        ..
    } = *c;
        // Nudge `.wizzline`, `.soundline`, Call Event, and discreet system event lines.
        if m.wizz || m.sound.is_some() || m.call_event || m.system_event.is_some() {
            if let Some(ref ev) = m.system_event {
                if ev.kind == crate::protocol::SystemEventKind::Pin {
                    return pin_event_line(m, hhmm, t, w, a11y_on, is_dm, ev, target_id, cx);
                }
                return system_event_line(app, m, hhmm, t, w, a11y_on, is_dm, ev);
            }
            if m.wizz {
                return wizz_line(m, hhmm, t, w, a11y_on, is_dm);
            }
            if let Some(ref snd) = m.sound {
                return sound_line(app, m, t, w, a11y_on, is_dm, snd);
            }
            if m.call_event {
                return call_event_line(app, m, t, w, a11y_on, is_dm, text_channel_id, cx);
            }
        }

        let is_tagged = !m.is_mine
            && m.e2ee_unreadable.is_none()
            && crate::ui::line_pings_me_ex(
                &m.text,
                m.reply.as_ref().filter(|r| r.gone != Some(true)).map(|r| r.author.as_str()),
                m.quiet,
                my_id_for_rx.as_deref(),
                my_aliases,
                known_mention_names,
                allow_broad,
            );
        let is_flashed = flash_id == Some(m.id);

        let mid = m.id;
        let ctx_target = text_channel_id.clone();
        let more_target = text_channel_id.clone();
        let rep_name = m.author_name.clone();
        let rep_snip: String = if !m.text.trim().is_empty() {
            m.text.chars().take(80).collect()
        } else {
            m.embeds
                .first()
                .and_then(|e| e.title.as_deref().or(e.description.as_deref()))
                .unwrap_or("")
                .chars()
                .take(80)
                .collect()
        };
        // « @ prévenir » is offered on a room's line written by someone else.
        let rep_ping = (!is_dm && !m.is_mine).then_some(false);

        let mut body_col = if is_dm {
            div().min_w_0().max_w_full().flex().flex_col().gap(px(2.))
        } else {
            div().flex_1().min_w_0().flex().flex_col().gap(px(2.))
        };

        // Author + HH:MM timestamp row on `p.opens` (server rooms keep Discord header; 1-on-1 DMs render subtle meta above the bubble).
        if !follows && !is_dm {
            body_col = add_author_header(app, m, &hhmm, t, w, is_dm, target_id, mid, body_col, cx);
        }

        let mut dm_invite_only = false;

        // Its words being changed: a field in their place, Enter saves, Escape leaves them as they were.
        if editing_id == Some(mid) {
            if let Some(wr) = app.writing_at(&c.at) {
                body_col = body_col.child(message_edit_field(&c.at, wr, t, w, cx));
            }
        } else if let Some(reason) = m.e2ee_unreadable {
            body_col = add_e2ee_unreadable_notice(m, reason, t, w, is_dm, mid, body_col, cx);
        } else if !m.text.is_empty() {
            body_col = add_message_text(
                app,
                m,
                t,
                w,
                is_dm,
                follows,
                text_channel_id,
                my_aliases,
                known_mention_names,
                style_view,
                &c.text_surfaces,
                c.selection_scope,
                chat_media_max_w,
                mid,
                body_col,
                &mut dm_invite_only,
                cx,
            );
        }

        // Grouped attachment-only message (no words to carry the inline mark): show « (modifié) » underneath.
        if follows && m.edited && editing_id != Some(mid) && m.text.is_empty() {
            body_col = body_col.child(
                div()
                    .text_size(crate::theme::fsz(10.5))
                    .text_color(t.ca(t.t3, 0xB0))
                    .child(w.t("(modifié)", "(edited)")),
            );
        }

        // File / Image / Video / Audio Attachments (BOTH Rooms AND DMs!)
        if !m.embeds.is_empty() {
            let default_col = m
                .webhook
                .as_ref()
                .and_then(|wh| wh.color.as_deref())
                .and_then(|s| u32::from_str_radix(s.trim().trim_start_matches('#'), 16).ok())
                .unwrap_or(t.accent);
            // Custom webhook logos replace the generic wireframe icon on primary cards; without one, avoid repeating the head tile icon.
            let has_custom_wh_avatar = m
                .webhook
                .as_ref()
                .and_then(|wh| wh.avatar.as_deref())
                .is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()));
            let updated_at = m.at.max(m.edited_at);
            for (eidx, emb) in m.embeds.iter().enumerate() {
                let hide_icon = m.webhook.is_some() && eidx == 0 && (has_custom_wh_avatar || !follows);
                let thumb_av = app.resolve_webhook_avatar_state(emb.thumbnail.as_deref(), None);
                let author_av = app.resolve_webhook_avatar_state(emb.author_avatar.as_deref(), None);
                body_col = body_col.child(render_webhook_embed_card(
                    mid,
                    eidx,
                    emb,
                    default_col,
                    updated_at,
                    hide_icon,
                    thumb_av,
                    author_av,
                    t,
                ));
            }
        }
        if !m.files.is_empty() {
            body_col = body_col.child(render_file_attachments(
                mid,
                &m.files,
                is_dm,
                text_channel_id,
                chat_media_max_w,
                app,
                t,
                cx,
            ));
        }

        // Reactions row with `.react.mine` active highlight + `+` picker button
        let mut reactions_el: Option<AnyElement> = message_reactions(
            app,
            m,
            t,
            is_dm,
            dm_bubble_max_w,
            target_id,
            my_id_for_rx,
            mid,
            cx,
        );
        if !is_dm
            && let Some(rrow) = reactions_el.take()
        {
            body_col = body_col.child(rrow);
        }

        let persona_accent_hex = (style_view != crate::profiles::ChatStyleView::Sober)
            .then(|| m.persona.as_ref().and_then(|p| p.color.as_deref()).and_then(crate::profiles::parse_hex))
            .flatten();

        let row_group = SharedString::from(format!("{}msg-row-grp-{mid}", c.group_prefix));
        let react_target_id = target_id.clone();
        let hover_scope = format!("{}{}", c.group_prefix, target_id);
        let is_hovered_row = app
            .hovered_msg
            .as_ref()
            .is_some_and(|(k, id)| k == &hover_scope && *id == mid);
        if editing_id == Some(mid) && is_hovered_row {
            app.clear_hovered_msg();
        }
        let should_build_hover_actions = editing_id != Some(mid)
            && app.active_modal.is_none()
            && app.open_menu.is_none()
            && !app.switcher_open
            && is_hovered_row;
        let hover_actions = should_build_hover_actions.then(|| {
            message_hover_actions(
                app,
                m,
                t,
                w,
                is_dm,
                dm_bubble_max_w,
                text_channel_id,
                may_delete_others,
                may_edit_mine,
                editing_id,
                mid,
                more_target,
                rep_name,
                rep_snip,
                rep_ping,
                hover_scope.clone(),
                react_target_id,
                &c.quick_reacts,
                &c.at,
                cx,
            )
        });

        // 1-on-1 DM bubble layout: left/right bubbles inside the centered reading column.
        if is_dm {
            return dm_bubble_row(
                app,
                c,
                m,
                follows,
                hhmm,
                t,
                w,
                a11y_on,
                is_dm,
                dm_bubble_max_w,
                target_id,
                editing_id,
                is_flashed,
                mid,
                ctx_target,
                body_col,
                dm_invite_only,
                reactions_el,
                persona_accent_hex,
                row_group,
                hover_actions,
                cx,
            );
        }

        // Assemble full message container with optional ABOVE-avatar `.replyref` + L-spine (server rooms)
        let mut msg_row = message_row_shell(
            m,
            follows,
            t,
            w,
            a11y_on,
            is_dm,
            is_tagged,
            is_flashed,
            should_build_hover_actions,
            mid,
            ctx_target,
            hover_scope,
            row_group,
            cx,
        );

        if let Some(ref r) = m.reply {
            msg_row = add_reply_reference(app, c, t, w, mid, msg_row, r, cx);
        }

        let inner = message_inner(
            m,
            follows,
            hhmm,
            t,
            body_col,
            persona_accent_hex,
            &c.text_channel_id,
            mid,
            cx,
        );

        let built_row = msg_row
            .child(inner)
            .when(editing_id != Some(mid), |r| r.when_some(hover_actions, |r, bar| r.child(bar)));
        if app.recent_msg_ids.contains(&mid) && editing_id != Some(mid) {
            return div()
                .flex_shrink_0()
                .w_full()
                .relative()
                .child(built_row)
                .with_animation(("msg-in", mid), motion::anim_msg_in(), |el, d| {
                    el.opacity(d).top(px((1.0 - d) * 7.0))
                })
                .into_any_element();
        }
        built_row.into_any_element()
}

/// Canonical single-row renderer shared by both the main Messages/Room `gpui::list` and floating DM dock windows.
pub(super) fn render_row_content(
    app: &mut RooftopApp,
    c: &ChatCtx,
    row: &ChatRow,
    first: bool,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    let (t, w) = (c.t, c.w);
    let narrow = matches!(c.at, At::Dock(_));
    match row {
        ChatRow::Older => div()
            .id("chat-load-older")
            .role(gpui::Role::Button)
            .aria_label(w.t("Charger plus anciens", "Load older"))
            .flex_shrink_0()
            .self_center()
            .mb_2()
            .text_size(crate::theme::fsz(11.))
            .text_color(t.c(t.t3))
            .child(w.t("Messages plus anciens…", "Older messages…"))
            .into_any_element(),
        ChatRow::Day(day) => div()
            .flex_shrink_0()
            .w_full()
            .when(first && narrow, |d| d.mt_0().mb(px(4.)))
            .when(!(first && narrow), |d| d.my(if narrow { px(6.) } else { px(12.) }))
            .flex()
            .items_center()
            .justify_center()
            .child(
                div()
                    .id(SharedString::from(format!("{}chat-day-{day}", c.group_prefix)))
                    .role(gpui::Role::Label)
                    .aria_label(format_day_divider(*day, w))
                    .px(if narrow { px(10.) } else { px(12.) })
                    .py(if narrow { px(2.) } else { px(3.) })
                    .rounded_full()
                    .bg(t.c(t.s2))
                    .border_1()
                    .border_color(t.c(t.border_subtle))
                    .text_size(crate::theme::fsz(if narrow { 11. } else { 11.5 }))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(t.c(t.t2))
                    .child(format_day_divider(*day, w)),
            )
            .into_any_element(),
        ChatRow::Fresh => div()
            .flex_shrink_0()
            .w_full()
            .my(px(8.))
            .flex()
            .items_center()
            .gap_2()
            .child(div().flex_1().h(px(2.)).bg(t.c(t.red)))
            .child(
                div()
                    .id("chat-fresh")
                    .role(gpui::Role::Label)
                    .aria_label(w.t("NOUVEAU", "NEW"))
                    .text_size(crate::theme::fsz(10.5))
                    .font_weight(FontWeight::BOLD)
                    .text_color(t.c(t.red_hi))
                    .child(w.t("NOUVEAU", "NEW")),
            )
            .child(div().flex_1().h(px(2.)).bg(t.c(t.red)))
            .into_any_element(),
        ChatRow::Line { ix, follows, hhmm } => {
            let unified = c.unified.clone();
            let going = app.unsaying.as_ref().is_some_and(|u| u.is_dm == c.is_dm && u.id == unified[*ix].id);
            let line = render_chat_line(app, c, &unified[*ix], *follows, hhmm.clone(), cx);
            if going { div().flex_shrink_0().w_full().opacity(0.35).child(line).into_any_element() } else { line }
        }
        ChatRow::Pending(pi) => {
            let my_av = if c.is_dm {
                let prof = app.active_profile_for(true);
                app.profile_avatar_state(&prof)
            } else {
                crate::assets::ResolvedAvatar::Empty
            };
            let head = if c.is_dm { None } else { pending_head(app, &c.pending, *pi, &c.unified, t) };
            render_pending_line(&c.pending[*pi], head, c.is_dm, c.dm_bubble_max_w, c.chat_media_max_w, my_av, t, w, cx)
        }
    }
}

/// Row `ix` of the thread, called by the list for the rows it shows.
pub(super) fn render_chat_row(app: &mut RooftopApp, c: &ChatCtx, ix: usize, cx: &mut Context<RooftopApp>) -> AnyElement {
    let row = match c.rows.get(ix) {
        Some(r) => render_row_content(app, c, r, ix == 0, cx),
        None => div().into_any_element(),
    };
    // The list lays each row out alone: the margins of the old scroll box are on the rows. Not on
    // the list itself, whose pixel offsets would then disagree with its end.
    let content = if c.is_dm {
        div()
            .w_full()
            .flex()
            .justify_center()
            .child(
                div()
                    .w_full()
                    .max_w(px(DM_READING_COLUMN_MAX_W))
                    .flex()
                    .flex_col()
                    .child(row),
            )
            .into_any_element()
    } else {
        row
    };
    div()
        .w_full()
        .px_3()
        .when(ix == 0, |d| d.pt_2())
        .when(ix + 1 == c.rows.len(), |d| d.pb_4())
        .flex()
        .flex_col()
        .child(content)
        .into_any_element()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ReplySnipPart {
    Plain(String),
    Mention {
        raw: String,
        target: String,
        is_me: bool,
        is_broad: bool,
    },
}

/// Resolves the non-spoiler image file id to show as a reply thumbnail: prefers server-provided
/// `ReplyRef.image`, falling back to the original message in the loaded thread when available.
/// Resolves the reply quote snippet text, falling back to the locally decrypted original message
/// when the server could only supply an encrypted placeholder (`🔒`) or empty text.
pub(super) fn resolve_reply_text<'a>(r: &'a ReplyRef, unified: &'a [UnifiedMsg]) -> &'a str {
    let trimmed = r.text.trim();
    if !trimmed.is_empty() && trimmed != "🔒" {
        return r.text.as_str();
    }
    if let Some(orig) = unified.iter().find(|m| m.id == r.id)
        && orig.e2ee_unreadable.is_none()
        && !orig.text.trim().is_empty()
    {
        return orig.text.as_str();
    }
    r.text.as_str()
}

/// O(1) variant of `resolve_reply_text` backed by a pre-indexed map of readable message texts
/// (`msg.id -> &msg.text`) so computing row keys for a full thread stays O(N) instead of O(N^2).
pub(super) fn resolve_reply_text_indexed<'a>(
    r: &'a ReplyRef,
    readable_texts: &std::collections::HashMap<u64, &'a str>,
) -> &'a str {
    let trimmed = r.text.trim();
    if !trimmed.is_empty() && trimmed != "🔒" {
        return r.text.as_str();
    }
    if let Some(&orig_text) = readable_texts.get(&r.id) {
        return orig_text;
    }
    r.text.as_str()
}

pub(super) fn resolve_reply_image_id<'a>(
    r: &'a ReplyRef,
    unified: &'a [UnifiedMsg],
) -> Option<&'a str> {
    if let Some(id) = r.image.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        return Some(id);
    }
    unified.iter().find(|m| m.id == r.id).and_then(|orig| {
        orig.files
            .iter()
            .find(|f| f.mime.starts_with("image/") && f.spoiler != Some(true) && !f.id.is_empty())
            .map(|f| f.id.as_str())
    })
}

/// Splits a reply snippet into plain text and `@mention` runs so mentions inside reply quotes stay
/// visually distinct and clickable without breaking the surrounding jump-to-message click target.
pub(super) fn split_reply_mentions(
    snippet: &str,
    my_aliases: &[String],
    known_names: &[String],
) -> Vec<ReplySnipPart> {
    let mut parts = Vec::new();
    let mut plain_start = 0usize;
    let mut i = 0usize;
    let matches_me = |tok: &str| {
        my_aliases
            .iter()
            .any(|a| !a.trim().is_empty() && crate::ui::mentions_word_eq(tok, a))
    };
    while i < snippet.len() {
        let rest = &snippet[i..];
        let prev = snippet[..i].chars().next_back();
        if rest.starts_with('@') && prev.map(|c| !is_mention_word_char(c)).unwrap_or(true) {
            let after_at = &snippet[i + 1..];
            let matched_len = known_names
                .iter()
                .filter_map(|name| match_known_mention_end(after_at, name))
                .max()
                .or_else(|| {
                    my_aliases
                        .iter()
                        .filter(|a| !a.trim().is_empty())
                        .filter_map(|a| match_known_mention_end(after_at, a))
                        .max()
                })
                .or_else(|| {
                    let tok_len = after_at
                        .find(char::is_whitespace)
                        .unwrap_or(after_at.len());
                    let clean = after_at[..tok_len]
                        .trim_end_matches([',', '.', '!', '?', ':', ';', ')', ']', '"', '\'']);
                    crate::ui::broad_mention_kind(clean).map(|_| clean.len())
                });
            if let Some(len) = matched_len {
                if i > plain_start {
                    parts.push(ReplySnipPart::Plain(snippet[plain_start..i].to_string()));
                }
                let end = i + 1 + len;
                let target = snippet[i + 1..end].to_string();
                let is_broad = crate::ui::broad_mention_kind(&target).is_some();
                let is_me = is_broad || matches_me(&target);
                parts.push(ReplySnipPart::Mention {
                    raw: snippet[i..end].to_string(),
                    target,
                    is_me,
                    is_broad,
                });
                i = end;
                plain_start = end;
                continue;
            }
        }
        let ch = rest.chars().next().unwrap();
        i += ch.len_utf8();
    }
    if plain_start < snippet.len() {
        parts.push(ReplySnipPart::Plain(snippet[plain_start..].to_string()));
    }
    parts
}

fn render_reply_thumb(
    app: &mut RooftopApp,
    is_dm: bool,
    file_id: &str,
    size_px: f32,
    t: ThemeTokens,
) -> AnyElement {
    let url = app.attachment_file_url(is_dm, file_id);
    app.fetch_chat_picture(url.clone());
    let loaded = app.images.get_remote_chat(&url);
    div()
        .flex_shrink_0()
        .w(px(size_px))
        .h(px(size_px))
        .rounded(px(4.))
        .overflow_hidden()
        .bg(t.c(t.s3))
        .border_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_center()
        .child(if let Some(im) = loaded {
            gpui::img(im)
                .size_full()
                .object_fit(gpui::ObjectFit::Cover)
                .into_any_element()
        } else {
            icon("image", (size_px - 7.).max(10.), t.c(t.t3)).into_any_element()
        })
        .into_any_element()
}

#[allow(clippy::too_many_arguments)]
fn render_reply_snippet(
    mid: u64,
    snip: &str,
    gone: bool,
    font_px: f32,
    my_aliases: &[String],
    known_names: &[String],
    t: ThemeTokens,
    w: Words,
    cx: &mut Context<RooftopApp>,
) -> AnyElement {
    if gone {
        return div()
            .flex_1()
            .min_w_0()
            .truncate()
            .text_size(crate::theme::fsz(font_px))
            .text_color(t.c(t.t3))
            .child(w.t("Message supprimé", "Deleted message").to_string())
            .into_any_element();
    }
    let parts = split_reply_mentions(snip, my_aliases, known_names);
    if !parts.iter().any(|p| matches!(p, ReplySnipPart::Mention { .. })) {
        return div()
            .flex_1()
            .min_w_0()
            .truncate()
            .text_size(crate::theme::fsz(font_px))
            .text_color(t.c(t.t3))
            .child(snip.to_string())
            .into_any_element();
    }
    let mut row = div()
        .flex_1()
        .min_w_0()
        .overflow_hidden()
        .flex()
        .items_center()
        .text_size(crate::theme::fsz(font_px))
        .text_color(t.c(t.t3));
    for (pi, part) in parts.into_iter().enumerate() {
        match part {
            ReplySnipPart::Plain(txt) => {
                row = row.child(
                    div()
                        .min_w_0()
                        .truncate()
                        .child(txt),
                );
            }
            ReplySnipPart::Mention {
                raw,
                target,
                is_me,
                is_broad,
            } => {
                let (bg_col, hover_bg, fg_col) = if is_me {
                    if t.is_light {
                        (rgba(0xD977062E), rgba(0xD9770648), rgb(0x92400E))
                    } else {
                        (rgba(0xF59E0B3D), rgba(0xF59E0B61), rgb(0xFDE68A))
                    }
                } else if t.is_light {
                    (rgba(0x5B4AE824), rgba(0x5B4AE840), rgb(0x4A38D8))
                } else {
                    (rgba(0x6554FA38), rgba(0x6554FA6B), rgb(0xC7BFFF))
                };
                let pill = div()
                    .id(SharedString::from(format!("repref-at-{mid}-{pi}")))
                    .flex_shrink_0()
                    .px(px(4.))
                    .rounded(px(4.))
                    .bg(bg_col)
                    .text_color(fg_col)
                    .font_weight(if is_me {
                        FontWeight::BOLD
                    } else {
                        FontWeight::SEMIBOLD
                    })
                    .when(!is_broad, |el| {
                        let target_click = target.clone();
                        el.cursor_pointer()
                            .hover(move |s| s.bg(hover_bg))
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(move |this, _: &gpui::MouseDownEvent, _, cx| {
                                    cx.stop_propagation();
                                    this.open_mention_target(&target_click, cx);
                                    cx.notify();
                                }),
                            )
                            .on_mouse_up(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                    })
                    .child(raw);
                row = row.child(pill);
            }
        }
    }
    row.into_any_element()
}

/// How a room line is marked: only a line that pings me (my name, @everyone, a reply to
/// me) gets a faint tint and a thin 2 px bar, on that line alone. A writing style colours the text,
/// never the line (a writing style must not wrap every message in a thick coloured bar).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct RowMark {
    pub bg: u32,
    pub hover_bg: u32,
    pub bar_w: f32,
    pub bar: u32,
}

pub(crate) fn room_row_mark(pings_me: bool, is_light: bool) -> Option<RowMark> {
    pings_me.then(|| {
        if is_light {
            RowMark { bg: 0xD9770610, hover_bg: 0xD977061C, bar_w: 2., bar: 0xD97706FF }
        } else {
            RowMark { bg: 0xF59E0B0F, hover_bg: 0xF59E0B1A, bar_w: 2., bar: 0xF59E0BFF }
        }
    })
}

/// The row of a room's line: its hover, flash and mention mark, and its menus on a right click.
pub(super) fn message_row_shell(
    m: &UnifiedMsg,
    follows: bool,
    t: ThemeTokens,
    w: Words,
    a11y_on: bool,
    is_dm: bool,
    is_tagged: bool,
    is_flashed: bool,
    is_hovered_row: bool,
    mid: u64,
    ctx_target: String,
    hover_scope: String,
    row_group: SharedString,
    cx: &mut Context<RooftopApp>,
) -> gpui::Stateful<gpui::Div> {
    let mark = room_row_mark(is_tagged, t.is_light);
    let hover_bg = if let Some(mk) = mark {
        rgba(mk.hover_bg)
    } else {
        t.ca(t.s2, 0xB0)
    };
    let a11y_scope = hover_scope.clone();
    let a11y_target = ctx_target.clone();
    div()
        .id(SharedString::from(format!("msg-row-{mid}")))
        .role(gpui::Role::ListItem)
        .when(a11y_on, |el| el.aria_label(spoken_line(m, is_dm, w)))
        .group(row_group.clone())
        .relative()
        .flex_shrink_0()
        .w_full()
        .min_w_0()
        .px(px(8.))
        .pt(if follows { px(3.) } else { px(5.) })
        .pb(if !m.reactions.is_empty() {
            px(6.)
        } else if follows {
            px(3.)
        } else {
            px(5.)
        })
        .mt(if follows { px(0.) } else { px(8.) })
        .when(mark.is_none(), |d| d.rounded(px(8.)))
        .when(mark.is_some(), |d| d.rounded_r(px(6.)))
        .bg(if is_flashed {
            t.ca(t.accent, 0x26)
        } else if is_hovered_row {
            hover_bg
        } else if let Some(mk) = mark {
            rgba(mk.bg)
        } else {
            rgba(0)
        })
        .when_some(mark, |d, mk| d.border_l(px(mk.bar_w)).border_color(rgba(mk.bar)))
        .on_hover(cx.listener(move |this, hovered: &bool, _, cx| {
            this.set_msg_row_hovered(hover_scope.clone(), mid, *hovered, cx);
        }))
        .on_a11y_action(gpui::accesskit::Action::Click, {
            let entity = cx.entity().downgrade();
            move |_, _, cx| {
                let scope = a11y_scope.clone();
                let _ = entity.update(cx, |this, cx| {
                    this.activate_msg_actions_a11y(scope, mid, cx);
                });
            }
        })
        .on_a11y_action(gpui::accesskit::Action::ShowContextMenu, {
            let entity = cx.entity().downgrade();
            move |_, window, cx| {
                let vp = window.viewport_size();
                let pos = gpui::point(vp.width * 0.5, vp.height * 0.5);
                let target = a11y_target.clone();
                let _ = entity.update(cx, |this, cx| {
                    this.open_menu_at(
                        format!("msg-{mid}"),
                        MenuKind::Message {
                            is_dm,
                            target,
                            msg_id: mid,
                            file_id: None,
                        },
                        pos,
                        false,
                    );
                    cx.notify();
                });
            }
        })
        .on_mouse_down(
            MouseButton::Right,
            cx.listener(move |this, ev: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                this.open_menu_at(
                    format!("msg-{mid}"),
                    MenuKind::Message {
                        is_dm,
                        target: ctx_target.clone(),
                        msg_id: mid,
                        file_id: None,
                    },
                    ev.position,
                    false,
                );
                cx.notify();
            }),
        )
        .flex()
        .flex_col()
        .gap(px(2.))
}

#[cfg(test)]
mod row_mark_tests;
