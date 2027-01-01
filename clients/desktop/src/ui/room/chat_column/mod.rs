//! The text column of a room or a conversation: the lines, the composer under them.
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use super::*;

// One file per subject (they were here: what was private is pub(super)).
mod list;
pub(super) use self::{
    list::*,
};
pub(in crate::ui) use self::list::{jump_to_end_pill, jump_to_end_row};
use crate::ui::pieces::button::icon_button;

/// Three-tier per-conversation cache for the main chat column (`unified` view models, grouped
/// `rows`, and `ChatRow::key` list diff keys) so hover, scroll, and typing frames skip rebuilding
/// and hashing the entire message history on every paint.
#[derive(Default)]
pub(in crate::ui) struct ChatColumnCache {
    unified_fp: u64,
    unified: Option<Rc<Vec<UnifiedMsg>>>,
    rows_fp: u64,
    rows: Option<Rc<Vec<ChatRow>>>,
    msg_index_count: usize,
    fresh_first: Option<(u64, String)>,
    fresh_tag: Option<u64>,
    keys_fp: u64,
    keys: Option<Rc<Vec<(ChatRowKey, u64)>>>,
}

impl ChatColumnCache {
    pub(super) fn clear(&mut self) {
        self.unified_fp = 0;
        self.unified = None;
        self.rows_fp = 0;
        self.rows = None;
        self.msg_index_count = 0;
        self.fresh_first = None;
        self.fresh_tag = None;
        self.keys_fp = 0;
        self.keys = None;
    }
}

fn hash_persona(p: &crate::profiles::MessagePersona, h: &mut DefaultHasher) {
    (&p.id, &p.name, &p.handle, &p.avatar, &p.color).hash(h);
    if let Some(ref st) = p.style {
        (
            true,
            st.font.map(|v| std::mem::discriminant(&v)),
            st.mode.map(|v| std::mem::discriminant(&v)),
            &st.color2,
            st.bold,
            st.italic,
            st.underline,
            st.strike,
            st.frame.map(|v| std::mem::discriminant(&v)),
        )
            .hash(h);
    } else {
        false.hash(h);
    }
}

fn hash_reply(r: &ReplyRef, h: &mut DefaultHasher) {
    (r.id, &r.author, &r.name, &r.text, &r.image, r.gone).hash(h);
}

fn hash_files(files: Option<&Vec<FileRef>>, h: &mut DefaultHasher) {
    match files {
        Some(list) => {
            list.len().hash(h);
            for f in list {
                (
                    &f.id,
                    &f.mime,
                    f.width,
                    f.height,
                    &f.name,
                    f.size,
                    f.spoiler,
                    &f.alt,
                    &f.poster,
                    f.encrypted,
                )
                    .hash(h);
            }
        }
        None => 0usize.hash(h),
    }
}

fn hash_reactions(reactions: Option<&Vec<Reaction>>, h: &mut DefaultHasher) {
    match reactions {
        Some(list) => {
            list.len().hash(h);
            for rx in list {
                (&rx.emoji, &rx.by).hash(h);
            }
        }
        None => 0usize.hash(h),
    }
}

fn hash_system_event(ev: &crate::protocol::SystemEvent, h: &mut DefaultHasher) {
    (
        std::mem::discriminant(&ev.kind),
        &ev.target,
        &ev.actor,
        &ev.reason,
        &ev.to,
    )
        .hash(h);
}

fn hash_played_sound(s: &PlayedSound, h: &mut DefaultHasher) {
    (&s.id, &s.file, &s.name, &s.emoji).hash(h);
}

fn hash_account_identity(app: &RooftopApp, h: &mut DefaultHasher) {
    (
        &app.me,
        &app.home_me,
        app.is_platform_staff,
        &app.store.saved_name,
        std::mem::discriminant(&app.store.lang),
        &app.my_avatar,
        app.local_preset_chosen,
        app.store.avatar_preset,
        app.images.avatar_revision(),
        &app.active_server_url,
        &app.http.front_url,
    )
        .hash(h);
    app.profiles.len().hash(h);
    for p in &app.profiles {
        (&p.id, &p.name, &p.avatar, p.is_default_profile()).hash(h);
    }
}

fn chat_unified_fingerprint(
    app: &RooftopApp,
    rc: &RoomCtx,
    text_channel_id: &str,
    style_view: crate::profiles::ChatStyleView,
) -> u64 {
    let mut h = DefaultHasher::new();
    let RoomCtx { is_dm, target_id, t, current_channel, .. } = *rc;
    (
        is_dm,
        target_id,
        text_channel_id,
        std::mem::discriminant(&style_view),
        t.is_light,
        t.s0,
        t.s1,
        t.s2,
        t.t1,
        t.accent,
    )
        .hash(&mut h);
    (
        current_channel.as_ref().and_then(|c| c.bg.as_deref()),
        app.e2ee_vault_state().map(|v| std::mem::discriminant(&v)),
        app.home_e2ee_failed,
        app.place_e2ee_failed,
        app.home_e2ee.is_some(),
        app.place_e2ee.is_some(),
    )
        .hash(&mut h);
    hash_account_identity(app, &mut h);

    if is_dm {
        let dm_group = app.dm_groups.iter().find(|g| g.id == *target_id);
        let is_official_dm = app.friends.iter().any(|f| f.id == *target_id && f.official);
        is_official_dm.hash(&mut h);
        if let Some(g) = dm_group {
            (true, &g.id, g.people.len()).hash(&mut h);
            for p in &g.people {
                (&p.id, &p.name, &p.avatar, p.rooftop_team).hash(&mut h);
            }
        } else {
            false.hash(&mut h);
        }
        let dm_scope = app.dm_e2ee_scope(target_id);
        let notes = app.dm_notes.get(target_id).map(Vec::as_slice).unwrap_or(&[]);
        notes.len().hash(&mut h);
        let mut seen_senders: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for note in notes {
            (
                note.id,
                &note.from,
                &note.name,
                &note.text,
                note.at,
                note.wizz,
                note.call,
                note.call_duration_sec,
                note.call_missed,
                note.system,
                note.pin,
                note.edited,
            )
                .hash(&mut h);
            if let Some(ref s) = note.sound {
                true.hash(&mut h);
                hash_played_sound(s, &mut h);
            } else if let Some(ref s) = note.heard {
                true.hash(&mut h);
                hash_played_sound(s, &mut h);
            } else {
                false.hash(&mut h);
            }
            if let Some(ref r) = note.reply {
                true.hash(&mut h);
                hash_reply(r, &mut h);
            } else {
                false.hash(&mut h);
            }
            hash_files(note.files.as_ref(), &mut h);
            hash_reactions(note.reactions.as_ref(), &mut h);
            if let Some(ref p) = note.persona {
                true.hash(&mut h);
                hash_persona(p, &mut h);
            } else {
                false.hash(&mut h);
            }
            if let Some(ref env) = note.e2ee {
                let decrypted = dm_scope
                    .as_ref()
                    .is_some_and(|sc| app.e2ee_decrypted_msgs.contains(&format!("{sc}:{}", note.id)));
                let reason = (!decrypted)
                    .then(|| std::mem::discriminant(&app.dm_e2ee_unreadable_reason(target_id, env)));
                (true, decrypted, reason).hash(&mut h);
            } else {
                false.hash(&mut h);
            }
            if seen_senders.insert(note.from.as_str()) {
                if let Some(f) = app.friends.iter().find(|f| f.id == note.from) {
                    (
                        true,
                        &f.name,
                        &f.display_name,
                        &f.avatar,
                        f.official,
                        f.rooftop_team,
                    )
                        .hash(&mut h);
                } else {
                    false.hash(&mut h);
                }
            }
        }
    } else {
        app.is_trusted_rooftop_server().hash(&mut h);
        app.channel_e2ee_failed.contains(text_channel_id).hash(&mut h);
        app.roles.len().hash(&mut h);
        for r in &app.roles {
            (&r.id, &r.name, &r.color, r.position).hash(&mut h);
        }
        let ch_scope = app.channel_e2ee_scope(text_channel_id);
        let msgs = app.messages.get(text_channel_id).map(Vec::as_slice).unwrap_or(&[]);
        msgs.len().hash(&mut h);
        let mut seen_authors: std::collections::HashSet<&str> = std::collections::HashSet::new();
        for msg in msgs {
            let blocked = app.is_member_blocked(&msg.author);
            (
                msg.id,
                &msg.author,
                &msg.name,
                &msg.text,
                msg.at,
                msg.edited,
                msg.wizz,
                msg.quiet,
                msg.sound.is_some(),
                msg.heard.is_some(),
                blocked,
            )
                .hash(&mut h);
            if msg.sound.is_some() || msg.heard.is_some() || blocked {
                continue;
            }
            if let Some(ref ev) = msg.event {
                true.hash(&mut h);
                hash_system_event(ev, &mut h);
            } else {
                false.hash(&mut h);
            }
            if let Some(ref r) = msg.reply {
                true.hash(&mut h);
                hash_reply(r, &mut h);
            } else {
                false.hash(&mut h);
            }
            hash_files(msg.files.as_ref(), &mut h);
            hash_reactions(msg.reactions.as_ref(), &mut h);
            if let Some(ref embeds) = msg.embeds {
                embeds.len().hash(&mut h);
                for eb in embeds {
                    (
                        &eb.title,
                        &eb.description,
                        &eb.url,
                        eb.color,
                        &eb.icon,
                        &eb.thumbnail,
                        &eb.author_avatar,
                        &eb.footer,
                        &eb.timestamp,
                    )
                        .hash(&mut h);
                    if let Some(ref fields) = eb.fields {
                        fields.len().hash(&mut h);
                        for fd in fields {
                            (&fd.name, &fd.value, fd.inline).hash(&mut h);
                        }
                    }
                    if let Some(ref wf) = eb.workflow {
                        (&wf.state, &wf.error, wf.steps.len()).hash(&mut h);
                        for st in &wf.steps {
                            (&st.name, &st.state, st.seconds, &st.info).hash(&mut h);
                        }
                    }
                }
            } else {
                0usize.hash(&mut h);
            }
            if let Some(ref wh) = msg.webhook {
                (true, &wh.id, &wh.color, &wh.avatar).hash(&mut h);
            } else {
                false.hash(&mut h);
            }
            if let Some(ref p) = msg.persona {
                true.hash(&mut h);
                hash_persona(p, &mut h);
            } else {
                false.hash(&mut h);
            }
            if let Some(ref env) = msg.e2ee {
                let decrypted = app.e2ee_decrypted_msgs.contains(&format!("{ch_scope}:{}", msg.id));
                let reason = (!decrypted)
                    .then(|| std::mem::discriminant(&app.channel_e2ee_unreadable_reason(&msg.channel, env)));
                (true, decrypted, reason).hash(&mut h);
            } else {
                false.hash(&mut h);
            }
            if seen_authors.insert(msg.author.as_str()) {
                if let Some(m) = app.members.get(&msg.author) {
                    (
                        true,
                        &m.name,
                        &m.avatar,
                        &m.color,
                        m.admin,
                        m.mod_role,
                        m.is_mod,
                        m.platform_owner,
                        &m.role_ids,
                        m.rooftop_team,
                        m.bot,
                    )
                        .hash(&mut h);
                } else {
                    false.hash(&mut h);
                }
            }
        }
    }
    h.finish()
}

fn chat_rows_fingerprint(
    unified_fp: u64,
    is_dm: bool,
    zone: i32,
    fresh_id: Option<u64>,
    has_older: bool,
    allow_broad: bool,
    aliases_fp: u64,
    known_names_fp: u64,
    pending: &[crate::outbox::Pending],
) -> u64 {
    let mut h = DefaultHasher::new();
    (
        unified_fp,
        is_dm,
        zone,
        fresh_id,
        has_older,
        allow_broad,
        aliases_fp,
        known_names_fp,
        pending.len(),
    )
        .hash(&mut h);
    for one in pending {
        (
            &one.nonce,
            &one.text,
            one.state,
            &one.refusal_code,
            one.refusal_wait,
            one.reading.len(),
            one.files.len(),
        )
            .hash(&mut h);
        for file in &one.files {
            (&file.key, file.thumb.is_some(), file.refused.as_deref()).hash(&mut h);
        }
    }
    h.finish()
}

fn chat_keys_fingerprint(
    app: &RooftopApp,
    rows_fp: u64,
    is_dm: bool,
    text_channel_id: &str,
    editing_id: Option<u64>,
    dm_width_bucket: u16,
    unified: &[UnifiedMsg],
) -> u64 {
    let mut h = DefaultHasher::new();
    (
        rows_fp,
        is_dm,
        editing_id,
        if editing_id.is_some() { app.writing.edit_lines_bucket } else { 0 },
        dm_width_bucket,
    )
        .hash(&mut h);
    // Order-independent hash of expanded long messages belonging to this surface.
    let mut exp_sum: u64 = 0;
    let mut exp_xor: u64 = 0;
    let mut exp_cnt: usize = 0;
    for &(entry_dm, msg_id) in &app.expanded_long_msgs {
        if entry_dm == is_dm {
            exp_cnt += 1;
            exp_sum = exp_sum.wrapping_add(msg_id.wrapping_mul(0x9E37_79B9_7F4A_7C15));
            exp_xor ^= msg_id.rotate_left(13);
        }
    }
    (exp_cnt, exp_sum, exp_xor).hash(&mut h);
    let tr_avail = app.translate_available();
    tr_avail.hash(&mut h);
    if tr_avail {
        app.translate_target_lang().hash(&mut h);
        if !app.translated_msgs.is_empty() || !app.translating_keys.is_empty() {
            for m in unified {
                app.translate_state_hash(is_dm, text_channel_id, m.id, &m.text)
                    .hash(&mut h);
            }
        }
    }
    h.finish()
}

fn bar_pad_x(rc: &RoomCtx) -> f32 {
    if rc.show_stage && !rc.stacked_room { 10. } else { 14. }
}

/// The width of the bar under this text: what its column has, the panels beside it taken off.
fn main_bar_w(app: &RooftopApp, rc: &RoomCtx) -> f32 {
    let members = rc.members_panel_fits && app.store.members_panel && !rc.is_fullscreen_active;
    // The line at the edge of the page, then the people of the server, or the space around a text under its stage.
    let around = if members { 236. } else if rc.stacked_room { 18. } else { 0. };
    let column = rc.dm_chat_avail_w - 1. - around;
    let column = if rc.is_dm && !rc.show_left { column.min(DM_READING_COLUMN_MAX_W) } else { column };
    column - 2. * bar_pad_x(rc)
}

/// The text column of a room or a conversation: its heads, its lines and the composer.
pub(super) fn render_chat_column(
    app: &mut RooftopApp,
    rc: &RoomCtx,
    id_for_wizz: String,
    title_for_empty: String,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> Option<gpui::Div> {
    let RoomCtx {
        t, w, a11y_on, is_dm, target_id, is_text_only_room, is_fullscreen_active, show_left,
        stacked_room, flush_space, live_chat_w, current_channel, ..
    } = *rc;
    let text_channel_id = if is_dm {
        target_id.clone()
    } else {
        app.text_channel_for_room(&target_id)
            .unwrap_or_else(|| target_id.clone())
    };
    let my_id_for_rx = if is_dm {
        app.home_me.clone()
    } else {
        app.me.clone()
    };
    let (aliases_fp, my_aliases) = app.my_mention_aliases_cached();
    let allow_broad = is_dm || app.is_broad_mention_allowed(&target_id);
    // A room line tells me as an @mention does: it tags my name/alias, @here/@everyone (when allowed),
    // or answers me with « @ prévenir » on.
    let my_id = if is_dm { app.home_me.clone() } else { app.me.clone() };
    let pings_me = |m: &UnifiedMsg, known: &[String]| {
        !m.is_mine
            && crate::ui::line_pings_me_ex(
                &m.text,
                m.reply.as_ref().filter(|r| r.gone != Some(true)).map(|r| r.author.as_str()),
                m.quiet,
                my_id.as_deref(),
                &my_aliases,
                known,
                allow_broad,
            )
    };
    let fresh_key = if is_dm {
        format!("dm:{target_id}")
    } else {
        text_channel_id.clone()
    };
    let fresh_id = if is_dm {
        app.dm_fresh_id.get(target_id).copied()
    } else {
        app.room_fresh_id.get(&fresh_key).copied()
    };
    // What was new when this text came on screen: its first line (and time), and the first that tags me.
    let mut fresh_first: Option<(u64, String)> = None;
    let mut fresh_tag: Option<u64> = None;
    let flash_id = flashed_line(app, &At::Main);

    let channel_policy = crate::profiles::ChatStyleView::from_opt_str(
        current_channel.as_ref().and_then(|c| c.style_policy.as_deref()),
    );
    let style_view = crate::profiles::effective_style_view(app.store.chat_style_view, channel_policy);

    // Tier 1: cached unified chronological message list (NO .take(60) truncation!).
    let unified_fp = chat_unified_fingerprint(app, rc, &text_channel_id, style_view);
    let unified: Rc<Vec<UnifiedMsg>> = if app.chat_column_cache.unified_fp == unified_fp
        && let Some(ref cached) = app.chat_column_cache.unified
    {
        Rc::clone(cached)
    } else {
        let built = Rc::new(chat_unified_messages(app, rc, &text_channel_id, style_view));
        app.chat_column_cache.unified_fp = unified_fp;
        app.chat_column_cache.unified = Some(Rc::clone(&built));
        app.chat_column_cache.rows = None;
        app.chat_column_cache.keys = None;
        built
    };

    let (known_names_fp, known_mention_names) =
        app.known_mention_names_cached(unified.iter().map(|m| m.author_name.as_str()));

    // Someone else's message: deleted from here by who leads the room (`server/place/messages/chat.ts` `unsay`).
    let may_delete_others = !is_dm && app.may_delete_others_msg(current_channel.as_ref());
    // One's own words are changed where one may still write (`readonly` refuses an edit).
    let may_edit_mine = is_dm || app.may_write_room(&target_id);
    let editing_id = app
        .writing.editing
        .as_ref()
        .filter(|e| e.is_dm == is_dm && e.target == text_channel_id)
        .map(|e| e.id);
    let can_write = is_dm || app.may_write_room(&target_id);

    // Load older button for BOTH DMs and Rooms
    let has_older = if is_dm {
        app.dm_has_more.get(target_id).copied().unwrap_or(false)
    } else {
        app.room_has_more
            .get(&text_channel_id)
            .copied()
            .unwrap_or(false)
    };
    let first_id = unified.first().map(|m| m.id);


    let is_offline = if is_dm {
        !app.home_live
    } else {
        matches!(
            app.conn_status,
            crate::net::ConnStatus::Offline | crate::net::ConnStatus::Refused
        )
    };
    let waiting_history = app.audit_scene.is_none()
        && !is_offline
        && if is_dm {
            !app.dm_history_synced.contains(target_id)
        } else {
            !app.room_history_synced.contains(&text_channel_id)
        };

    // Our words not written yet (`outbox.rs`), under the lines.
    let pending_key = if is_dm { target_id.clone() } else { text_channel_id.clone() };
    let pending = app.pending_of(is_dm, &pending_key);
    let pending_said = app.outbox_announcer.update(&pending, w).filter(|_| a11y_on);

    let msg_scroll: AnyElement = if unified.is_empty() {
        empty_chat_list(
            app,
            rc,
            title_for_empty,
            can_write,
            waiting_history,
            is_offline,
            &pending,
            window,
            cx,
        )
    } else {
        // Tier 2: cached row grouping & unread divider markers (`rows`, `chat_msg_indices`).
        let zone = chrono::Local::now().offset().local_minus_utc();
        let rows_fp = chat_rows_fingerprint(
            unified_fp,
            is_dm,
            zone,
            fresh_id,
            has_older,
            allow_broad,
            aliases_fp,
            known_names_fp,
            &pending,
        );
        let rows: Rc<Vec<ChatRow>> = if app.chat_column_cache.rows_fp == rows_fp
            && app.chat_msg_indices.len() == app.chat_column_cache.msg_index_count
            && let Some(ref cached_rows) = app.chat_column_cache.rows
        {
            fresh_first = app.chat_column_cache.fresh_first.clone();
            fresh_tag = app.chat_column_cache.fresh_tag;
            Rc::clone(cached_rows)
        } else {
            let mut fresh_painted = false;
            let built_rows = Rc::new(chat_rows(
                app,
                is_dm,
                zone,
                &pings_me,
                fresh_id,
                &mut fresh_painted,
                &mut fresh_first,
                &mut fresh_tag,
                &unified,
                &known_mention_names,
                has_older,
                &pending,
            ));
            app.chat_column_cache.rows_fp = rows_fp;
            app.chat_column_cache.rows = Some(Rc::clone(&built_rows));
            app.chat_column_cache.msg_index_count = app.chat_msg_indices.len();
            app.chat_column_cache.fresh_first = fresh_first.clone();
            app.chat_column_cache.fresh_tag = fresh_tag;
            app.chat_column_cache.keys = None;
            built_rows
        };

        // Tier 3: cached list diff keys so `sync_chat_list` hits O(1) `Rc::ptr_eq` on hover/scroll frames.
        let keys_fp = chat_keys_fingerprint(
            app,
            rows_fp,
            is_dm,
            &text_channel_id,
            editing_id,
            rc.dm_width_bucket,
            &unified,
        );
        let keys: Rc<Vec<(ChatRowKey, u64)>> = if app.chat_column_cache.keys_fp == keys_fp
            && let Some(ref cached_keys) = app.chat_column_cache.keys
        {
            Rc::clone(cached_keys)
        } else {
            let mut readable_reply_texts: std::collections::HashMap<u64, &str> =
                std::collections::HashMap::with_capacity(unified.len());
            for m in unified.iter() {
                if m.e2ee_unreadable.is_none() && !m.text.trim().is_empty() {
                    readable_reply_texts.insert(m.id, m.text.as_str());
                }
            }
            let last = rows.len() - 1;
            let built_keys = Rc::new(
                rows.iter()
                    .enumerate()
                    .map(|(ix, r)| {
                        let tr_hash = match r {
                            ChatRow::Line { ix: mix, .. } => {
                                let m = &unified[*mix];
                                app.translate_state_hash(is_dm, &text_channel_id, m.id, &m.text)
                            }
                            _ => 0,
                        };
                        r.key(
                            &unified,
                            &readable_reply_texts,
                            &pending,
                            editing_id,
                            app.writing.edit_lines_bucket,
                            &app.expanded_long_msgs,
                            is_dm,
                            rc.dm_width_bucket,
                            ix == 0,
                            ix == last,
                            tr_hash,
                        )
                    })
                    .collect(),
            );
            app.chat_column_cache.keys_fp = keys_fp;
            app.chat_column_cache.keys = Some(Rc::clone(&built_keys));
            built_keys
        };

        chat_row_list(
            app,
            rc,
            &text_channel_id,
            my_id_for_rx,
            my_aliases,
            allow_broad,
            &fresh_first,
            flash_id,
            style_view,
            &unified,
            known_mention_names,
            may_delete_others,
            may_edit_mine,
            editing_id,
            can_write,
            has_older,
            first_id,
            pending_key,
            pending,
            rows,
            keys,
            window,
            cx,
        )
    };

    // « 40 nouveaux depuis 18:02 » · « @ 1 » · ✓, over the lines until Escape.
    let new_bar = chat_new_bar(app, is_dm, t, &text_channel_id, fresh_first, fresh_tag, cx);

    let dist_from_bottom = app.chat_distance_from_bottom();
    let unread_n: u32 = if is_dm {
        app.friends
            .iter()
            .find(|f| f.id == *target_id)
            .map(|f| f.unread)
            .unwrap_or(0)
    } else if text_channel_id != *target_id {
        app.room_unread.get(target_id).copied().unwrap_or(0)
            + app.room_unread.get(&text_channel_id).copied().unwrap_or(0)
    } else {
        app.room_unread.get(target_id).copied().unwrap_or(0)
    };
    let away = !is_dm && app.room_newer.contains(&text_channel_id);
    // A message from someone else, arrived while this conversation is open, read aloud once.
    let announce_key = if is_dm { target_id } else { &text_channel_id };
    let announced = app
        .chat_announcer
        .update(
            is_dm,
            announce_key,
            unified.last().map(|m| (m.id, m.is_mine)),
            || unified.last().map(|m| spoken_line(m, is_dm, w)).unwrap_or_default(),
        )
        .cloned()
        .filter(|_| a11y_on);
    // ---- Composer OR Read-only bar ----
    let may_write = is_dm || app.may_write_room(&target_id);
    let composer_ctx = ComposerCtx {
        at: At::Main,
        is_dm,
        target_id: target_id.clone(),
        text_channel_id: text_channel_id.clone(),
        id_for_wizz,
        w,
        t,
        is_universal_lobby: rc.is_universal_lobby,
        show_sound: app.sounds_at(&At::Main),
        // In servers, voice Wizz lives directly in the voice dock next to Soundbox (never in text channel composers).
        show_wizz: !app.is_self_guest() && is_dm && !rc.is_official_dm,
        bar_w: main_bar_w(app, rc),
        pad_x: px(bar_pad_x(rc)),
        pad_b: px(if rc.show_stage && !rc.stacked_room { 10. } else { 12. }),
        centred: is_dm && !show_left,
        to: None,
    };
    let (composer, suggestion_overlay) = render_composer(
        app,
        &composer_ctx,
        may_write,
        window,
        cx,
    );

    let suggestion_overlay = if app.overlays().suppresses_background_hover() {
        None
    } else {
        suggestion_overlay
    };

    let chat_scroll_view = render_chat_scroll_view(
        t,
        w,
        &text_channel_id,
        msg_scroll,
        new_bar,
        dist_from_bottom,
        unread_n,
        away,
        [announced, pending_said],
        suggestion_overlay,
        cx,
    );

    let show_drop_overlay = may_write && app.is_file_drag_active(&At::Main, cx);
    let drag_count = app.file_drag_count;

    let text_head_el: Option<AnyElement> = (is_text_only_room && !is_fullscreen_active).then(|| text_room_head(
        app,
        rc,
        cx,
    ));

    let flush_sheet = flush_space || is_fullscreen_active;
    let room_bg_rgb = (!is_dm)
        .then(|| current_channel.as_ref().and_then(|c| c.bg.as_deref()))
        .flatten()
        .map(|hex| crate::profiles::adapt_bg_surface(Some(hex), t.is_light).bg);
    let room_banner_el: Option<AnyElement> = (!is_dm && !is_fullscreen_active)
        .then(|| {
            current_channel.as_ref().and_then(|c| {
                let has_banner = c.banner.as_deref().is_some_and(|s| !s.trim().is_empty());
                has_banner.then(|| {
                    let im = app.resolve_room_banner(c);
                    super::room_head::room_banner_strip("room-banner-strip", im, t)
                })
            })
        })
        .flatten();
    let rtl = crate::i18n::is_rtl(app.store.lang);
    let mut sheet = div()
        .relative()
        .h_full()
        .rounded(if flush_sheet { px(0.) } else { px(14.) })
        .bg(if t.ambiance.active {
            t.shell_chat_bg()
        } else {
            room_bg_rgb.map(rgb).unwrap_or_else(|| t.c(t.s1))
        })
        .when(flush_sheet && show_left && !rtl, |el| el.border_l_1().border_color(t.hairline()))
        .when(flush_sheet && show_left && rtl, |el| el.border_r_1().border_color(t.hairline()))
        .when(!flush_sheet, |el| {
            el.border_1().border_color(if show_drop_overlay {
                t.c(t.accent)
            } else {
                t.hairline()
            })
        })
        .flex()
        .flex_col()
        .overflow_hidden()
        .children(text_head_el)
        .children(room_banner_el)
        .child(chat_scroll_view)
        .child(div().relative().w_full().flex_none().child(track_bar_top(app.bar_top.clone())).child(composer))
        .when(show_drop_overlay, |el| {
            el.child(render_chat_drop_overlay(drag_count, w, t))
        });

    if show_left && !stacked_room {
        sheet = sheet.flex_shrink_0().w(px(live_chat_w));
    } else {
        sheet = sheet.flex_1().min_w_0().min_h_0();
    }
    Some(sheet)
}

/// Measures how far up the bar goes; drawn again when it changed, for what stands above it.
fn track_bar_top(slot: std::rc::Rc<std::cell::Cell<f32>>) -> impl IntoElement {
    gpui::canvas(
        move |bounds, window, _| {
            let top = f32::from(window.viewport_size().height - bounds.top());
            if (slot.replace(top) - top).abs() > 0.5 {
                window.request_animation_frame();
            }
        },
        |_, _, _, _| {},
    )
    .absolute()
    .inset_0()
}

/// Builds the unified DM message view models for both the main Messages view and floating DM dock
/// windows so both surfaces share 100% identical author resolution, persona styles, fonts, and E2EE state.
pub(super) fn dm_unified_messages(
    app: &RooftopApp,
    target_id: &str,
    t: ThemeTokens,
    style_view: crate::profiles::ChatStyleView,
    drawn: Option<std::ops::Range<usize>>,
) -> Vec<UnifiedMsg> {
    let surfaces = room_text_surfaces(t, true, &None);
    let dm_group = app.dm_groups.iter().find(|g| g.id == target_id);
    let is_official_dm = app.friends.iter().any(|f| f.id == target_id && f.official);
    let notes_slice: &[crate::home::DirectNote] = app
        .dm_notes
        .get(target_id)
        .map(|n| match drawn {
            Some(drawn) => &n[drawn],
            None => n.as_slice(),
        })
        .unwrap_or(&[]);
    let dm_scope = app.dm_e2ee_scope(target_id);
    notes_slice
        .iter()
        .map(|note| {
            let e2ee_unreadable = note.e2ee.as_ref().and_then(|env| {
                let decrypted = dm_scope
                    .as_ref()
                    .is_some_and(|sc| app.e2ee_decrypted_msgs.contains(&format!("{sc}:{}", note.id)));
                (!decrypted).then(|| app.dm_e2ee_unreadable_reason(target_id, env))
            });
            let is_mine = app.home_me.as_deref() == Some(note.from.as_str());
            let persona = note.persona.clone();
            let sender_friend = app.friends.iter().find(|f| f.id == note.from);
            let sender_group_member = dm_group
                .and_then(|g| g.people.iter().find(|p| p.id == note.from));
            let is_official = !is_mine
                && persona.as_ref().is_none_or(|p| p.shown_name().is_none())
                && (sender_friend.is_some_and(|f| f.official)
                    || note.from == "sys-support"
                    || (is_official_dm && note.from == target_id));
            let real_dm_name = if is_mine {
                Some(app.display_name())
            } else {
                sender_friend
                    .map(|f| crate::ui::friend_shown_name(f).to_string())
                    .or_else(|| sender_group_member.map(|gm| gm.name.clone()))
            };
            let is_alt_persona = persona.as_ref().is_some_and(|p| {
                let pname = p.name.trim();
                let handle_diff = p
                    .handle
                    .as_deref()
                    .is_some_and(|h| !h.trim().is_empty() && !h.eq_ignore_ascii_case(pname));
                let name_diff = !pname.is_empty()
                    && real_dm_name
                        .as_deref()
                        .is_some_and(|rn| !rn.trim().is_empty() && !rn.eq_ignore_ascii_case(pname));
                handle_diff || name_diff
            });
            let is_rooftop_team = !is_official
                && !is_alt_persona
                && ((is_mine && app.is_platform_staff)
                    || sender_friend.is_some_and(|f| f.rooftop_team)
                    || sender_group_member.is_some_and(|gm| gm.rooftop_team));
            let resolved_name = persona
                .as_ref()
                .and_then(|p| p.shown_name())
                .or_else(|| Some(note.name.as_str()).filter(|name| !name.trim().is_empty()))
                .map(str::to_string)
                .unwrap_or_else(|| app.home_person_name(&note.from));
            let persona_is_alt = persona.as_ref().is_some_and(|p| p.is_alt());
            let av = if is_official {
                crate::assets::ResolvedAvatar::Empty
            } else if let Some(pa) = persona
                .as_ref()
                .and_then(|p| p.avatar.as_deref())
                .filter(|s| !s.is_empty())
            {
                app.resolve_avatar_state(Some(pa), None, true, &resolved_name)
            } else if persona_is_alt {
                // RP alt with no explicit avatar keeps its own deterministic portrait and never
                // leaks the real account's avatar behind the alt's name.
                app.resolve_avatar_state(None, None, true, &resolved_name)
            } else if is_mine {
                app.account_avatar_state()
            } else {
                let rf = sender_friend
                    .and_then(|f| f.avatar.as_deref())
                    .or_else(|| sender_group_member.and_then(|gm| gm.avatar.as_deref()));
                app.resolve_avatar_state(rf, None, true, &resolved_name)
            };
            let author_color = if style_view != crate::profiles::ChatStyleView::Sober {
                if let Some(col) = persona.as_ref().and_then(|p| p.color.as_deref()) {
                    t.c(crate::profiles::readable_on(Some(col), t.is_light, &surfaces))
                } else {
                    t.c(t.t1)
                }
            } else {
                t.c(t.t1)
            };
            let note_from = note.from.clone();
            UnifiedMsg {
                id: note.id,
                author_id: note.from.clone(),
                author_name: resolved_name,
                author_color,
                avatar: av,
                is_official,
                is_rooftop_team,
                is_bot: false,
                text: note.text.clone(),
                at: note.at,
                is_mine,
                wizz: note.wizz == Some(true),
                call_event: note.call == Some(true),
                call_duration_sec: note.call_duration_sec,
                call_missed: note.call_missed == Some(true),
                sound: note.sound.clone().or_else(|| note.heard.clone()),
                system_event: if note.system == Some(true) {
                    Some(crate::protocol::SystemEvent {
                        kind: if note.pin == Some(true) {
                            crate::protocol::SystemEventKind::Pin
                        } else {
                            crate::protocol::SystemEventKind::Unknown
                        },
                        target: String::new(),
                        actor: Some(note_from),
                        reason: None,
                        to: None,
                    })
                } else {
                    None
                },
                reply: note.reply.clone(),
                quiet: false,
                files: note.files.clone().unwrap_or_default(),
                reactions: note.reactions.clone().unwrap_or_default(),
                embeds: Vec::new(),
                webhook: None,
                edited: note.edited.is_some(),
                edited_at: note.edited.unwrap_or(0),
                persona,
                encrypted: note.e2ee.is_some(),
                e2ee_unreadable,
            }
        })
        .collect()
}

/// The line lit there for a moment, once jumped to.
fn flashed_line(app: &RooftopApp, at: &At) -> Option<u64> {
    app.jump_flash_msg.filter(|(_, exp)| app.jump_flash_at == *at && *exp > std::time::Instant::now()).map(|(id, _)| id)
}

/// Stable GPUI element prefix for a floating DM dock window slot (shared between the dock container's
/// hover guard and every message row rendered inside it so hovering a message never clears its own toolbar).
pub(in crate::ui) fn dm_dock_group_prefix(slot: usize) -> &'static str {
    match slot {
        0 => "dk0-",
        1 => "dk1-",
        _ => "dkx-",
    }
}

/// Hover scope key matching the `hover_key` emitted by `chat_line` inside a floating DM dock window.
pub(in crate::ui) fn dm_dock_hover_scope(slot: usize, target_id: &str) -> String {
    format!("{}{}", dm_dock_group_prefix(slot), target_id)
}

/// Renders a floating DM dock window's message thread using the exact same `build_chat_rows` +
/// `render_row_content` pipeline as the main Messages view (day dividers, 7-minute grouping,
/// custom fonts, persona styles, markdown, code blocks, GIFs, reactions, replies, inline edit,
/// E2EE notices, invites, embeds, pending outbox).
pub(in crate::ui) fn render_dm_dock_thread(
    app: &mut RooftopApp,
    target_id: &str,
    slot: usize,
    bubble_max_w: f32,
    a11y_on: bool,
    t: ThemeTokens,
    cx: &mut Context<RooftopApp>,
) -> gpui::Div {
    let w = Words::new(app.store.lang);
    let style_view = crate::profiles::effective_style_view(
        app.store.chat_style_view,
        crate::profiles::ChatStyleView::Full,
    );
    let unified = Rc::new(dm_unified_messages(app, target_id, t, style_view, Some(app.dm_dock_drawn(target_id))));
    let (_, known_mention_names) =
        app.known_mention_names_cached(unified.iter().map(|m| m.author_name.as_str()));
    let (_, my_aliases) = app.my_mention_aliases_cached();
    let pending = if app.dm_dock_is_away(target_id) { Vec::new() } else { app.pending_of(true, target_id) };
    let media_max_w = (bubble_max_w - 24.0).max(180.0);
    let group_prefix = dm_dock_group_prefix(slot);
    let at = At::Dock(target_id.to_string());
    let zone = chrono::Local::now().offset().local_minus_utc();
    let mut fresh_painted = false;
    let mut fresh_first = None;
    let mut fresh_tag = None;
    let rows = Rc::new(build_chat_rows(
        app,
        true,
        zone,
        None,
        None,
        &mut fresh_painted,
        &mut fresh_first,
        &mut fresh_tag,
        &unified,
        &known_mention_names,
        false,
        &pending,
        false,
    ));
    let ctx = ChatCtx {
        t,
        w,
        a11y_on,
        is_dm: true,
        dm_bubble_max_w: bubble_max_w,
        chat_media_max_w: media_max_w,
        target_id: target_id.to_string(),
        text_channel_id: target_id.to_string(),
        my_id_for_rx: app.home_me.clone(),
        my_aliases,
        allow_broad: true,
        known_mention_names,
        may_delete_others: false,
        may_edit_mine: true,
        editing_id: app.writing_at(&at).and_then(|wr| wr.editing.as_ref()).map(|e| e.id),
        flash_id: flashed_line(app, &at),
        unified,
        rows: rows.clone(),
        pending,
        style_view,
        text_surfaces: Rc::new(room_text_surfaces(t, true, &None)),
        quick_reacts: app.frequent_emojis_for_context(3, true),
        selection_scope: crate::ui::MsgSelectionScope::DmDock(crate::ui::dm_dock_scope_id(target_id)),
        group_prefix,
        at,
    };

    let mut stack = div()
        .relative()
        .children(app.dm_dock_up.get(target_id).map(|up| up.track_lines()))
        .w_full()
        .min_w_0()
        .flex_shrink_0()
        .flex()
        .flex_col()
        .gap(px(2.));
    for (ix, row) in rows.iter().enumerate() {
        let el = render_row_content(app, &ctx, row, ix == 0, cx);
        let held = match row {
            ChatRow::Line { ix, .. } => app.dm_dock_up.get(target_id).and_then(|up| up.track_line(ctx.unified[*ix].id)),
            _ => None,
        };
        stack = stack.child(match held {
            Some(held) => div().relative().flex_shrink_0().w_full().flex().flex_col().child(el).child(held).into_any_element(),
            None => el,
        });
    }
    stack
}

/// The bar of a bubble's window: the one of Messages, narrow.
#[allow(clippy::too_many_arguments)]
pub(in crate::ui) fn render_dock_composer(
    app: &mut RooftopApp,
    id: &str,
    name: &str,
    is_official: bool,
    width: f32,
    w: Words,
    t: ThemeTokens,
    window: &mut Window,
    cx: &mut Context<RooftopApp>,
) -> (AnyElement, Option<AnyElement>) {
    let cc = ComposerCtx {
        at: At::Dock(id.to_string()),
        is_dm: true,
        target_id: id.to_string(),
        text_channel_id: id.to_string(),
        id_for_wizz: id.to_string(),
        w,
        t,
        is_universal_lobby: false,
        show_sound: app.sounds_at(&At::Dock(id.to_string())),
        show_wizz: !app.is_self_guest() && !is_official,
        // The border of its window and the space around the bar.
        bar_w: width - 2. - 16.,
        pad_x: px(8.),
        pad_b: px(8.),
        centred: false,
        to: Some(name.to_string()),
    };
    render_composer(app, &cc, true, window, cx)
}

/// The lines of this room or conversation in the order they were written, notes and call events among them.
pub(super) fn chat_unified_messages(
    app: &RooftopApp,
    rc: &RoomCtx,
    text_channel_id: &str,
    style_view: crate::profiles::ChatStyleView,
) -> Vec<UnifiedMsg> {
    let RoomCtx { is_dm, target_id, t, current_channel, .. } = *rc;
    if is_dm {
        return dm_unified_messages(app, target_id, t, style_view, None);
    }
    let surfaces = room_text_surfaces(t, false, current_channel);
    let trusted_rooftop_server = app.is_trusted_rooftop_server();
    let msgs = app.messages.get(text_channel_id).map(Vec::as_slice).unwrap_or(&[]);
    let ch_scope = app.channel_e2ee_scope(text_channel_id);
    // A sound played in the room leaves no line in its chat (the server no longer writes one).
    msgs.iter()
        .filter(|msg| msg.sound.is_none() && msg.heard.is_none() && !app.is_member_blocked(&msg.author))
        .map(|msg| {
            let e2ee_unreadable = msg.e2ee.as_ref().and_then(|env| {
                let decrypted = app.e2ee_decrypted_msgs.contains(&format!("{ch_scope}:{}", msg.id));
                (!decrypted).then(|| app.channel_e2ee_unreadable_reason(&msg.channel, env))
            });
            let is_mine = app.me.as_deref() == Some(msg.author.as_str());
            let m_opt = app.members.get(&msg.author);
            let (resolved_name, av) = room_line_author(app, msg);
            let persona = msg.persona.clone();
            // Author color: explicit persona/member color when not sober, else rank color, else --t1.
            let rank_color = m_opt.and_then(|m| {
                let disp = crate::roles::member_display_role(Some(m), &app.roles);
                if disp.is_custom_or_staff || disp.id == "guest" {
                    Some(t.c(if t.is_light {
                        crate::profiles::readable_on(Some(&disp.color_hex), true, &surfaces)
                    } else {
                        disp.color_rgb
                    }))
                } else {
                    None
                }
            });
            let author_color = if style_view != crate::profiles::ChatStyleView::Sober {
                if let Some(col) = persona
                    .as_ref()
                    .and_then(|p| p.color.as_deref())
                    .or_else(|| m_opt.and_then(|m| m.color.as_deref()))
                {
                    t.c(crate::profiles::readable_on(Some(col), t.is_light, &surfaces))
                } else {
                    rank_color.unwrap_or_else(|| t.c(t.t1))
                }
            } else {
                rank_color.unwrap_or_else(|| t.c(t.t1))
            };
            let is_alt_persona = persona.as_ref().is_some_and(|p| {
                let pname = p.name.trim();
                let handle_diff = p
                    .handle
                    .as_deref()
                    .is_some_and(|h| !h.trim().is_empty() && !h.eq_ignore_ascii_case(pname));
                let member_diff = !pname.is_empty()
                    && m_opt.is_some_and(|m| !m.name.eq_ignore_ascii_case(pname));
                handle_diff || member_diff
            });
            let is_rooftop_team = !is_alt_persona
                && trusted_rooftop_server
                && m_opt.is_some_and(|m| m.rooftop_team == Some(true));
            let is_bot = !is_alt_persona
                && msg.webhook.is_none()
                && m_opt.is_some_and(|m| m.bot == Some(true));
            UnifiedMsg {
                id: msg.id,
                author_id: msg.author.clone(),
                author_name: resolved_name,
                author_color,
                avatar: av,
                is_official: false,
                is_rooftop_team,
                is_bot,
                text: msg.text.clone(),
                at: msg.at,
                is_mine,
                wizz: msg.wizz == Some(true),
                call_event: false,
                call_duration_sec: None,
                call_missed: false,
                sound: msg.sound.clone().or_else(|| msg.heard.clone()),
                system_event: msg.event.clone(),
                reply: msg.reply.clone(),
                quiet: msg.quiet == Some(true),
                files: msg.files.clone().unwrap_or_default(),
                reactions: msg.reactions.clone().unwrap_or_default(),
                embeds: msg.embeds.clone().unwrap_or_default(),
                webhook: msg.webhook.clone(),
                edited: msg.edited.is_some(),
                edited_at: msg.edited.unwrap_or(0),
                persona,
                encrypted: msg.e2ee.is_some(),
                e2ee_unreadable,
            }
        })
        .collect()
}

/// Who wrote a line of a room, as its chat shows them: the profile used (persona) first, then the name the line
/// carries, then the member. Its name and its resolved 3-state picture (never flashing a wrong default while loading).
pub(super) fn room_line_author(app: &RooftopApp, msg: &crate::protocol::Message) -> (String, crate::assets::ResolvedAvatar) {
    let is_mine = app.me.as_deref() == Some(msg.author.as_str());
    let m_opt = app.members.get(&msg.author);
    let persona = msg.persona.as_ref();
    let name = persona
        .and_then(|p| p.shown_name())
        .or_else(|| Some(msg.name.as_str()).filter(|name| !name.trim().is_empty()))
        .map(str::to_string)
        .or_else(|| is_mine.then(|| app.display_name()))
        .or_else(|| m_opt.map(|m| m.name.clone()))
        .unwrap_or_else(|| "?".to_string());
    let persona_is_alt = persona.is_some_and(|p| p.is_alt());
    let avatar = if let Some(wh) = msg.webhook.as_ref() {
        app.resolve_webhook_avatar_state(wh.avatar.as_deref(), None)
    } else if let Some(pa) = persona
        .and_then(|p| p.avatar.as_deref())
        .filter(|s| !s.is_empty())
    {
        app.resolve_avatar_state(Some(pa), None, app.home_me.is_some(), &name)
    } else if persona_is_alt {
        // RP alt with no explicit avatar keeps its own deterministic portrait and never
        // exposes the real account behind the alt in shared rooms.
        app.resolve_avatar_state(None, None, app.home_me.is_some(), &name)
    } else if is_mine {
        app.account_avatar_state()
    } else {
        app.resolve_avatar_state(m_opt.and_then(|m| m.avatar.as_deref()), None, false, &name)
    };
    (name, avatar)
}

/// The head of a room with no voice: its face, name, topic and the members button.
pub(super) fn text_room_head(app: &RooftopApp, rc: &RoomCtx, cx: &mut Context<RooftopApp>) -> AnyElement {
    let RoomCtx {
        target_id, topic_opt, t, title, w, members_panel_fits, current_channel, live_chat_w, ..
    } = *rc;
    let rid_cfg = target_id.clone();
    let show_mem_btn = members_panel_fits;
    // The room head's own buttons, in the size of this one.
    let narrow = live_chat_w < 460.0;
    let can_invite = current_channel.as_ref().is_none_or(|c| c.no_invite != Some(true) || app.can_manage_room(c));
    let can_manage = current_channel.as_ref().is_some_and(|c| {
        let caps = app.channel_caps(c);
        caps.edit || caps.moderate || caps.manage_access || caps.manage_webhooks
    });
    let is_fav = app.is_room_pinned(target_id);
    let search_open = app.msg_search_open;
    let pins_open = app.pins_menu_target() == Some((false, target_id.as_str()));
    let flat = |el: gpui::Stateful<gpui::Div>, plain: bool| {
        el.h(px(28.)).rounded(px(7.)).when(plain, |el| el.w(px(28.)).border_0().bg(gpui::transparent_black()))
    };
    let invite_btn = can_invite.then(|| flat(room_invite_button(t, w, target_id, title, narrow, cx), false));
    let translate_btn = app
        .translate_available()
        .then(|| app.text_channel_for_room(target_id))
        .flatten()
        .map(|tr_ch| {
            let tr_on = app.is_scope_translate_on(false, &tr_ch);
            flat(room_translate_button(app, t, w, tr_ch, cx), !tr_on).w(px(28.))
        });
    let fav_btn = flat(room_favorite_button(t, w, is_fav, target_id.clone(), cx), !is_fav).w(px(28.));
    let notify_open = matches!(&app.open_menu, Some(m) if matches!(&m.kind, MenuKind::RoomNotify(id) if id == target_id));
    let notify_highlight = app.default_room_notify_mode() == "mentions"
        && app.room_notify_now(target_id).as_deref() == Some("all");
    let notify_btn = flat(
        room_notify_button(app, t, w, target_id.clone(), cx),
        !notify_open && !notify_highlight,
    )
    .w(px(28.));
    let search_btn = flat(room_search_button(t, w, search_open, app.search_btn_rect.clone(), cx), !search_open).w(px(28.));
    let pins_btn = flat(room_pins_button(t, w, pins_open, target_id.clone(), app.pins_btn_rect.clone(), cx), !pins_open).w(px(28.));
    let cfg_pill = can_manage && !narrow;
    let cfg_btn = flat(room_settings_button(t, w, cfg_pill, rid_cfg, cx), !cfg_pill);
    let mem_open = app.store.members_panel;
    let topic_str = topic_opt.clone().filter(|s| !s.is_empty());
    let head_room_img = current_channel.as_ref().and_then(|c| app.resolve_room_image_with_tone(c));
    let is_e2ee_chan = current_channel
        .as_ref()
        .is_some_and(|c| c.encrypted == Some(true));
    let chan_e2ee_info = if is_e2ee_chan {
        app.channel_e2ee_session_info(target_id)
    } else {
        None
    };
    div()
        .id("text-chan-head")
        .role(gpui::Role::Group)
        .aria_label(title.clone())
        .flex_shrink_0()
        .h(px(48.))
        .px(px(16.))
        .border_b_1()
        .border_color(t.hairline())
        .flex()
        .items_center()
        .justify_between()
        .gap(px(12.))
        .child(
            div()
                .flex_1()
                .min_w_0()
                .flex()
                .items_center()
                .gap(px(8.))
                .child(icon(
                    if is_e2ee_chan { "lock" } else { "hash" },
                    crate::theme::glyph::CHANNEL_TYPE,
                    if is_e2ee_chan { t.c(t.green) } else { t.c(t.t3) },
                ))
                .child(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(5.))
                        .min_w_0()
                        .when_some(head_room_img, |row, (im, tone)| {
                            let plate = crate::ui::icon_contrast_plate(tone, t);
                            row.child(
                                div()
                                    .flex_shrink_0()
                                    .w(crate::theme::fsz(crate::theme::glyph::CHANNEL_HEADER_ICON))
                                    .h(crate::theme::fsz(crate::theme::glyph::CHANNEL_HEADER_ICON))
                                    .rounded(px(4.))
                                    .overflow_hidden()
                                    .when_some(plate, |el, bg_hex| el.bg(rgb(bg_hex)).p(px(1.5)))
                                    .child(img(im).size_full().object_fit(ObjectFit::Contain)),
                            )
                        })
                        .child(
                            div()
                                .flex_shrink_0()
                                .text_size(crate::theme::fsz(15.))
                                .font_weight(FontWeight::BOLD)
                                .text_color(t.c(t.t1))
                                .child(title.clone()),
                        ),
                )
                .when(is_e2ee_chan, |row| {
                    let vault_locked = matches!(
                        app.e2ee_vault_state(),
                        Some(rooftop_core::e2ee_store::NativeVaultState::Locked)
                    );
                    let vault_sync_failed = app
                        .home_e2ee
                        .as_ref()
                        .is_some_and(|m| m.vault_init_failed());
                    let home_broken = app.home_e2ee_failed || vault_sync_failed;
                    let is_offline = app.conn_status != crate::ui::ConnStatus::Online;
                    let place_missing_online = app.place_e2ee_failed
                        || (app.place_e2ee.is_none()
                            && app.conn_status == crate::ui::ConnStatus::Online
                            && app.rooms_synced);
                    let chan_sync_failed = app.channel_e2ee_failed.contains(target_id.as_str());
                    let code_for_click = chan_e2ee_info.as_ref().map(|i| i.safety_code.clone());
                    let chan_id_for_click = target_id.clone();
                    let syncing_msg = w
                        .t("Synchronisation des clés E2EE…", "Syncing E2EE keys…")
                        .to_string();
                    let offline_msg = w
                        .t(
                            "Hors ligne — la synchronisation E2EE reprendra dès la reconnexion.",
                            "Offline — E2EE sync will resume once reconnected.",
                        )
                        .to_string();
                    let broken_msg = w
                        .t(
                            "Coffre E2EE local indisponible — ouvre Réglages → Compte pour réparer.",
                            "Local E2EE store unavailable — open Settings → Account to recover.",
                        )
                        .to_string();
                    let place_unavail_msg = w
                        .t(
                            "Chiffrement E2EE indisponible sur ce serveur pour le moment.",
                            "E2EE encryption is currently unavailable on this server.",
                        )
                        .to_string();
                    let is_ready = chan_e2ee_info.is_some();
                    let (badge_col, badge_label, tip) = if is_ready {
                        let info = chan_e2ee_info.as_ref().unwrap();
                        let suite_lbl = if info.suite == rooftop_core::e2ee::DM_MLS_SUITE {
                            "MLS X-Wing"
                        } else {
                            info.suite.as_str()
                        };
                        (
                            t.green,
                            "E2EE",
                            format!(
                                "{} ({suite_lbl}) · E{} · {} — {}",
                                w.t("Chiffrement de bout en bout", "End-to-end encrypted"),
                                info.epoch,
                                info.safety_code,
                                w.t("Cliquer pour copier le code", "Click to copy safety code"),
                            ),
                        )
                    } else if vault_locked {
                        (
                            t.amber,
                            w.t("E2EE · verrouillé", "E2EE · locked"),
                            w.t(
                                "Coffre de clés verrouillé — Cliquer pour déverrouiller dans Réglages → Compte",
                                "Key vault locked — Click to unlock in Settings → Account",
                            )
                            .to_string(),
                        )
                    } else if home_broken {
                        (
                            t.red,
                            w.t("E2EE · échec", "E2EE · failed"),
                            broken_msg.clone(),
                        )
                    } else if place_missing_online {
                        (
                            t.red,
                            w.t("E2EE · indisponible", "E2EE · unavailable"),
                            place_unavail_msg.clone(),
                        )
                    } else if is_offline {
                        (
                            t.t3,
                            w.t("E2EE · hors ligne", "E2EE · offline"),
                            offline_msg.clone(),
                        )
                    } else if chan_sync_failed {
                        (
                            t.red,
                            w.t("E2EE · échec", "E2EE · failed"),
                            w.t(
                                "Échec de synchronisation E2EE — Cliquer pour réessayer",
                                "E2EE key sync failed — Click to retry",
                            )
                            .to_string(),
                        )
                    } else {
                        (
                            t.amber,
                            w.t("E2EE · synchro…", "E2EE · syncing…"),
                            w.t(
                                "Salon privé chiffré de bout en bout — Cliquer pour synchroniser les clés",
                                "End-to-end encrypted private channel — Click to sync keys",
                            )
                            .to_string(),
                        )
                    };
                    row.child(
                        div()
                            .id("text-chan-e2ee-badge")
                            .flex_shrink_0()
                            .px(px(7.))
                            .py(px(2.))
                            .rounded(px(6.))
                            .bg(t.ca(badge_col, 0x22))
                            .border_1()
                            .border_color(t.ca(badge_col, 0x55))
                            .flex()
                            .items_center()
                            .gap(px(4.))
                            .cursor_pointer()
                            .tooltip(tooltip_pill(tip, t))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if let Some(ref code) = code_for_click {
                                    this.copy_e2ee_safety_code(code, cx);
                                } else if vault_locked || home_broken {
                                    this.open_settings(crate::ui::SettingsTab::Account);
                                    if home_broken {
                                        this.push_toast(broken_msg.clone());
                                    }
                                    cx.notify();
                                } else if place_missing_online {
                                    this.push_toast(place_unavail_msg.clone());
                                    cx.notify();
                                } else if is_offline {
                                    this.push_toast(offline_msg.clone());
                                    cx.notify();
                                } else {
                                    this.ensure_channel_e2ee_synced(&chan_id_for_click);
                                    this.push_toast(syncing_msg.clone());
                                    cx.notify();
                                }
                            }))
                            .child(icon("shield", 11., t.c(badge_col)))
                            .child(
                                div()
                                    .text_size(crate::theme::fsz(10.5))
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(t.c(badge_col))
                                    .child(badge_label),
                            ),
                    )
                })
                .when_some(topic_str, |row, topic| {
                    row.child(div().w(px(1.)).h(px(16.)).mx(px(4.)).bg(t.hairline()))
                        .child(
                            div()
                                .flex_1()
                                .min_w_0()
                                .truncate()
                                .text_size(crate::theme::fsz(12.5))
                                .text_color(t.c(t.t3))
                                .child(topic),
                        )
                }),
        )
        .child(
            div()
                .flex_shrink_0()
                .flex()
                .items_center()
                .gap(px(4.))
                .children(invite_btn)
                .children(translate_btn)
                .child(fav_btn)
                .child(notify_btn)
                .child(search_btn)
                .child(pins_btn)
                .child(cfg_btn)
                .when(show_mem_btn, |row| {
                    row.child(
                        icon_button("text-chan-members", 28., icon("users", 15., if mem_open { t.c(t.t1) } else { t.c(t.t3) }), t.c(t.s2))
                            .role(gpui::Role::Button)
                            .aria_label(w.t("Membres", "Members"))
                            .when(mem_open, |el| el.bg(t.c(t.s2)))
                            .tooltip(tooltip_pill(
                                if mem_open {
                                    w.t("Masquer les membres", "Hide members")
                                } else {
                                    w.t("Afficher les membres", "Show members")
                                }
                                .to_string(),
                                t,
                            ))
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.store.members_panel = !this.store.members_panel;
                                this.store.save();
                                cx.notify();
                            })),
                    )
                }),
        )
        .into_any_element()
}

/// Every colour a line's words can sit on in this room or conversation: the theme's surfaces, the
/// room's own tint, hover, mention veil and DM bubbles (`chat_text_surfaces`).
pub(crate) fn room_text_surfaces(t: ThemeTokens, is_dm: bool, room: &Option<crate::protocol::Channel>) -> Vec<u32> {
    let room_bg = (!is_dm)
        .then(|| room.as_ref().and_then(|c| c.bg.as_deref()))
        .flatten()
        .map(|hex| crate::profiles::adapt_bg_surface(Some(hex), t.is_light).bg);
    crate::profiles::chat_text_surfaces(&t, room_bg)
}

impl RooftopApp {
    /// The name and face a room's line is shown with (the panel of pins, in `menu::pins`, shows them the same).
    pub(in crate::ui) fn room_line_face(&self, msg: &crate::protocol::Message) -> (String, crate::assets::ResolvedAvatar) {
        room_line_author(self, msg)
    }

    /// « Aujourd'hui 11:20 », « 3 janv. 2026 18:02 »: when a pinned line was said.
    pub(in crate::ui) fn pinned_when(at: u64, w: Words) -> String {
        local_date_and_hhmm(at)
            .map(|(d, hhmm)| format!("{} {hhmm}", format_day_divider_for(d, chrono::Local::now().date_naive(), w)))
            .unwrap_or_default()
    }
}
