//! Private messages: new, all of them, edited, removed, read, searched, pinned, reacted to, tagged.
use super::*;

impl RooftopApp {
    /// Adds a new DM line, with its unread count, sound, toast and desktop notice.
    pub(in crate::ui) fn on_home_note(&mut self, with: String, mut note: DirectNote, cx: &mut Context<Self>) {
        if note.e2ee.is_some() {
            self.decrypt_dm_note_mode(&with, &mut note, true, false);
        }
        let is_mine = self.home_me.as_deref() == Some(note.from.as_str());
        let is_wizz = note.wizz == Some(true);
        let is_call_log = note.call == Some(true);
        let is_call_heard = note.heard.is_some();
        let is_system = note.system == Some(true);
        let viewing_dm = matches!(&self.active_view, ActiveView::Dm { with: w_id } if w_id == &with);
        // Its small window open counts as reading it, as Messages does.
        let in_dock = self.dm_dock.is_open(&with);
        let actively_reading_dm = is_actively_viewing_dm(
            viewing_dm,
            self.last_window_focused,
            self.is_chat_at_bottom(),
        ) || (in_dock && self.last_window_focused && self.dm_dock_loaded.contains(&with));
        if is_mine && in_dock {
            self.dm_dock_pinned.insert(with.clone());
        }
        if (is_mine || self.dm_dock_pinned.contains(&with))
            && let Some(scroll) = self.dm_dock_scrolls.get(&with)
        {
            scroll.scroll_to_bottom();
        }
        if is_system {
            if actively_reading_dm {
                let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(with.clone()));
            }
        } else if !is_mine && (is_call_log || is_call_heard) {
            if actively_reading_dm {
                let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(with.clone()));
            }
        } else if !is_mine {
            if !actively_reading_dm {
                if let Some(f) = self.friends.iter_mut().find(|x| x.id == with) {
                    f.unread += 1;
                }
                if let Some(g) = self.dm_groups.iter_mut().find(|x| x.id == with) {
                    g.unread += 1;
                }
                self.room_fresh_id.entry(format!("dm:{with}")).or_insert(note.id);
            } else {
                let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(with.clone()));
            }
            // Play an incoming DM soundboard clip live when actively viewing the thread
            //.
            let dm_muted = self.is_dm_muted(&with);
            let played_dm_sound = if !is_wizz
                && !dm_muted
                && viewing_dm
                && self.effective_alert_status() != PresenceStatus::Busy
            {
                if let Some(ref snd) = note.sound {
                    self.play_soundbox_local(snd, Some(note.from.as_str()));
                    true
                } else {
                    false
                }
            } else {
                false
            };
            // Never double-play message sound or raw "Wizz !" OS notification on wizz or muted DM notes.
            if !is_wizz && !dm_muted && !played_dm_sound {
                let w = Words::new(self.store.lang);
                let (sender_name, avatar_id) =
                    self.resolve_dm_sender(&with, &note.from, &note.name, note.persona.as_ref());
                let preview = format_msg_notify_body(
                    self.store.notify_text,
                    &note.text,
                    note.files.as_deref(),
                    note.sound.as_ref(),
                    false,
                    w,
                );
                let allow_dm_sound = self
                    .last_dm_cue_at
                    .map(|t| t.elapsed() >= Duration::from_millis(1200))
                    .unwrap_or(true);
                let cue_played = if allow_dm_sound
                    && should_play_message_sound(
                        &self.store.sounds,
                        self.effective_alert_status(),
                        SoundCategory::Dm,
                        actively_reading_dm,
                    ) {
                    self.last_dm_cue_at = Some(Instant::now());
                    self.play_ui_cue_cat("message", SoundCategory::Dm)
                } else {
                    false
                };
                if !actively_reading_dm && self.store.notify.dm {
                    // In the app, the conversation's bubble says it (`dm_dock.rs`): one signal, not a card as well.
                    let quiet = self.effective_alert_status() == PresenceStatus::Busy
                        || self.is_streamer_mode_active()
                        || !self.store.notify.in_app_toasts;
                    let tip = if is_group_id(&with) { format!("{sender_name} : {preview}") } else { preview.clone() };
                    // Open in Messages already, it needs no bubble, even with the app in the background.
                    // Someone blocked says nothing here, not even in a group we share.
                    let blocked_author = self.blocked_users.iter().any(|b| b.id == note.from);
                    if !viewing_dm && !blocked_author {
                        self.dm_dock_arrive(&with, tip, quiet);
                    }
                    if self.livekit_connected {
                        let dm_label = Words::new(self.store.lang)
                            .t("MP", "DM")
                            .to_string();
                        self.push_overlay_notif(
                            sender_name.clone(),
                            dm_label,
                            preview.clone(),
                        );
                        self.sync_overlay(cx);
                    }
                }
                if should_fire_desktop_notify(
                    self.store.notify_desktop,
                    &self.store.notify,
                    self.effective_alert_status(),
                    self.last_window_focused,
                    self.store.notify.dm,
                ) {
                    let avatar_path = self.notif_avatar_path(
                        avatar_id.as_deref(),
                        true,
                        None,
                        &sender_name,
                    );
                    self.queue_user_attention(false);
                    os_shell::notify_desktop_with_opts(
                        &sender_name,
                        &preview,
                        Some((true, with.clone())),
                        os_shell::DesktopNotifyOpts {
                            urgency: os_shell::DesktopNotifyUrgency::Normal,
                            category: os_shell::DesktopNotifyCategory::Message,
                            suppress_os_sound: self.store.notify.suppress_os_sound
                                && cue_played,
                            replace_tag: Some(format!("dm:{with}")),
                            space_url: None,
                            open_label: Some(w.t("Ouvrir", "Open").to_string()),
                            avatar_path,
                            msg_id: Some(note.id),
                        },
                    );
                }
            }
        }
        if viewing_dm && (is_mine || self.is_chat_at_bottom()) {
            self.pin_chat_to_bottom();
        }
        if is_mine && let Some(nonce) = note.nonce.as_deref() {
            if self.outbox.settle(nonce) {
                self.persist_outbox();
            }
        }
        let list = self.dm_notes.entry(with.clone()).or_default();
        if !list.iter().any(|n| n.id == note.id) {
            self.record_recent_msg(note.id);
            let tr_candidate = (!is_mine
                && note.e2ee.is_none()
                && note.wizz.is_none()
                && note.sound.is_none()
                && note.heard.is_none()
                && note.call.is_none()
                && !note.text.trim().is_empty())
            .then(|| (note.id, note.text.clone()));
            let pushed_id = note.id;
            self.dm_notes.entry(with.clone()).or_default().push(note);
            if self.dm_history_synced.contains(&with) {
                let prev = self.dm_synced_id.get(&with).copied().unwrap_or(0);
                self.dm_synced_id.insert(with.clone(), prev.max(pushed_id));
                self.dm_synced_at_ms.insert(with.clone(), unix_now_ms());
            }
            self.mark_startup_cache_dirty();
            if let Some((nid, ntxt)) = tr_candidate {
                if self.is_scope_translate_on(true, &with) {
                    self.request_translate_message(true, &with, nid, ntxt, false);
                }
            }
        }
    }

    /// Applies a page of DM history: appends delta on `after`, replaces stale cache on fresh `open`,
    /// or prepends on `older`.
    pub(in crate::ui) fn on_home_notes(
        &mut self,
        with: String,
        mut notes: Vec<DirectNote>,
        more: bool,
        newer: bool,
        before: Option<u64>,
        after: Option<u64>,
    ) {
        for n in &mut notes {
            if n.e2ee.is_some() {
                self.decrypt_dm_note(&with, n);
            }
        }
        let req = Self::resolve_history_req(
            &mut self.dm_notes_queue,
            &with,
            before,
            after,
            notes.iter().map(|n| n.id),
        );
        self.dm_dock_loaded.insert(with.clone());
        if self.dm_dock.is_open(&with)
            && self.dm_dock_pinned.contains(&with)
            && let Some(scroll) = self.dm_dock_scrolls.get(&with)
        {
            self.dm_dock_scroll_max.remove(&with);
            scroll.scroll_to_bottom();
        }
        match req {
            RoomHistoryReq::Delta(after_id) => {
                if newer {
                    // >50 DM notes arrived while away: jump cleanly to the latest page in one fresh fetch
                    // while keeping cached notes painted on screen.
                    self.send_dm_history(with, None);
                    return;
                }
                // Preserve existing `dm_has_more` (server returns `more: true` on `after`).
                self.dm_history_synced.insert(with.clone());
                let was_at_bottom = self.is_chat_at_bottom();
                let entry = self.dm_notes.entry(with.clone()).or_default();
                let was_empty = entry.is_empty();
                let mut changed = false;
                for n in notes {
                    if n.id > after_id {
                        if let Some(pos) = entry.iter().position(|x| x.id == n.id) {
                            entry[pos] = n;
                        } else {
                            entry.push(n);
                        }
                        changed = true;
                    }
                }
                if changed {
                    entry.sort_by_key(|n| n.id);
                }
                let new_watermark = entry.last().map(|n| n.id).unwrap_or(after_id).max(after_id);
                self.dm_synced_id.insert(with.clone(), new_watermark);
                self.dm_synced_at_ms.insert(with.clone(), unix_now_ms());
                let conv = self.chat_conv_key(true, &with);
                if self.is_viewing_dm(&with)
                    && (was_empty || was_at_bottom)
                    && !self.has_active_jump_for(&with)
                    && !self.has_saved_scroll_up_for(&conv)
                {
                    self.pin_chat_to_bottom();
                }
            }
            RoomHistoryReq::Fresh => {
                self.dm_has_more.insert(with.clone(), more);
                let first_live_sync = self.dm_history_synced.insert(with.clone());
                let was_at_bottom = self.is_chat_at_bottom();
                let entry = self.dm_notes.entry(with.clone()).or_default();
                let was_empty = entry.is_empty();
                let max_hist_id = notes.iter().map(|n| n.id).max().unwrap_or(0);
                let live_tail: Vec<_> = if first_live_sync && self.home_synced && !was_empty {
                    entry
                        .iter()
                        .filter(|n| n.id > max_hist_id && self.recent_msg_ids.contains(&n.id))
                        .cloned()
                        .collect()
                } else {
                    Vec::new()
                };
                let mut next = notes;
                for tail in live_tail {
                    if !next.iter().any(|n| n.id == tail.id) {
                        next.push(tail);
                    }
                }
                next.sort_by_key(|n| n.id);
                let latest_id = next.last().map(|n| n.id);
                *entry = next;
                if let Some(id) = latest_id {
                    self.dm_synced_id.insert(with.clone(), id);
                } else {
                    self.dm_synced_id.remove(&with);
                }
                self.dm_synced_at_ms.insert(with.clone(), unix_now_ms());
                let conv = self.chat_conv_key(true, &with);
                if self.is_viewing_dm(&with)
                    && (was_empty || was_at_bottom)
                    && !self.has_active_jump_for(&with)
                    && !self.has_saved_scroll_up_for(&conv)
                {
                    self.pin_chat_to_bottom();
                }
            }
            RoomHistoryReq::Older(cursor) => {
                // Drop stale older replies whose cursor no longer matches the current oldest note
                // (e.g. after a fresh OpenThread replaced the window with a newer page) to prevent holes.
                if self.dm_notes.get(&with).and_then(|v| v.first()).map(|n| n.id) != Some(cursor) {
                    return;
                }
                self.dm_has_more.insert(with.clone(), more);
                let entry = self.dm_notes.entry(with.clone()).or_default();
                if entry.is_empty() {
                    *entry = notes;
                    entry.sort_by_key(|n| n.id);
                    self.pin_chat_to_bottom();
                } else {
                    let existing_ids: HashSet<u64> = entry.iter().map(|n| n.id).collect();
                    let mut merged: Vec<_> = notes
                        .into_iter()
                        .filter(|n| !existing_ids.contains(&n.id))
                        .collect();
                    merged.append(entry);
                    merged.sort_by_key(|n| n.id);
                    *entry = merged;
                }
            }
        }
        self.mark_startup_cache_dirty();
        if self.is_scope_translate_on(true, &with) {
            self.backfill_scope_translations(true, &with);
        }
    }

    /// Applies an edited DM line and translates it again.
    pub(in crate::ui) fn on_home_edited(&mut self, with: String, mut note: DirectNote) {
        if note.e2ee.is_some() {
            self.decrypt_dm_note_mode(&with, &mut note, true, true);
        }
        let is_e2ee = note.e2ee.is_some();
        let id = note.id;
        let is_mine = self.home_me.as_deref() == Some(note.from.as_str());
        let edited_text = note.text.clone();
        if let Some(pins) = self.dm_pins.get_mut(&with) {
            crate::protocol::apply_edited(pins, note.clone());
        }
        if let Some(list) = self.dm_notes.get_mut(&with) {
            crate::protocol::apply_edited(list, note);
        }
        let tr_key = Self::translate_msg_key(true, &with, id);
        self.translated_msgs.remove(&tr_key);
        self.remove_persisted_translation(&tr_key);
        self.translating_keys.remove(&tr_key);
        if !is_mine && !is_e2ee && self.is_scope_translate_on(true, &with) {
            self.request_translate_message(true, &with, id, edited_text, false);
        }
        self.settle_msg_action(id);
        self.mark_startup_cache_dirty();
    }

    /// Removes a deleted DM line.
    pub(in crate::ui) fn on_home_unnoted(&mut self, with: String, id: u64) {
        self.forget_e2ee_message(true, &with, id);
        if let Some(list) = self.dm_notes.get_mut(&with) {
            crate::protocol::apply_unsaid(list, id);
        }
        if let Some(pins) = self.dm_pins.get_mut(&with) {
            pins.retain(|n| n.id != id);
        }
        let tr_key = Self::translate_msg_key(true, &with, id);
        self.translated_msgs.remove(&tr_key);
        self.remove_persisted_translation(&tr_key);
        self.translating_keys.remove(&tr_key);
        self.forget_msg_line(true, &with, id);
        self.mark_startup_cache_dirty();
    }

    /// Applies a DM's unread count and first unread line.
    pub(super) fn on_home_read(&mut self, with: String, unread: Option<u32>, up_to: Option<u64>) {
        if let Some(f) = self.friends.iter_mut().find(|x| x.id == with) {
            f.unread = unread.unwrap_or(0);
        }
        if unread.unwrap_or(0) == 0 {
            self.dm_fresh_id.remove(&with);
        } else if let Some(u) = up_to {
            if let Some(first_unread) = self
                .dm_notes
                .get(&with)
                .and_then(|list| list.iter().find(|n| n.id > u))
                .map(|n| n.id)
            {
                self.dm_fresh_id.insert(with, first_unread);
            }
        }
    }

    /// Shows the DM search results for the words still asked.
    pub(super) fn on_home_dm_search_results(&mut self, with: String, q: String, results: Vec<DirectNote>) {
        let expected_q: String = self.msg_search_asked.trim().chars().take(200).collect();
        if self.msg_search_mode == MsgSearchScopeMode::Current
            && matches!(&self.active_view, ActiveView::Dm { with: cur } if cur == &with)
            && q == expected_q
        {
            let words: Vec<String> = q
                .split_whitespace()
                .filter(|tok| !tok.contains(':'))
                .map(|s| s.trim_matches('"').to_string())
                .filter(|s| !s.is_empty())
                .collect();
            let server_messages: Vec<crate::protocol::Message> = results
                .into_iter()
                .map(|mut n| {
                    if n.e2ee.is_some() {
                        self.decrypt_dm_note(&with, &mut n);
                    }
                    let name = if !n.name.is_empty() { n.name } else { self.home_person_name(&n.from) };
                    crate::protocol::Message {
                        id: n.id,
                        channel: format!("dm:{with}"),
                        author: n.from,
                        name,
                        text: n.text,
                        at: n.at,
                        files: n.files,
                        reactions: n.reactions,
                        reply: n.reply,
                        quiet: None,
                        wizz: n.wizz,
                        sound: n.sound,
                        heard: n.heard,
                        event: None,
                        embeds: None,
                        webhook: None,
                        edited: n.edited,
                        nonce: n.nonce,
                        persona: n.persona,
                        e2ee: n.e2ee,
                    }
                })
                .collect();
            let oldest_first = matches!(self.msg_search_sort, crate::protocol::SearchSort::Oldest);
            let local_hits = self.local_fts_search_dm(Some(&with), &q, oldest_first);
            let messages = Self::merge_local_and_server_search(server_messages, local_hits, oldest_first);
            self.msg_search_origins.clear();
            self.msg_search_found = Some(MsgSearchFound {
                messages,
                more: false,
                words,
            });
        }
    }

    /// Shows unified cross-DM / cross-server search results for the active global search.
    pub(in crate::ui) fn on_home_search_all_results(
        &mut self,
        q: String,
        scope: crate::home::GlobalSearchScope,
        sort: String,
        words: Vec<String>,
        results: Vec<crate::home::GlobalSearchHit>,
    ) {
        let expected_q: String = self.msg_search_asked.trim().chars().take(200).collect();
        let expected_scope = match self.msg_search_mode {
            MsgSearchScopeMode::AllDms => Some(crate::home::GlobalSearchScope::Dms),
            MsgSearchScopeMode::Everywhere => Some(crate::home::GlobalSearchScope::All),
            MsgSearchScopeMode::Current => None,
        };
        let expected_sort = match self.msg_search_sort {
            crate::protocol::SearchSort::Oldest => "oldest",
            crate::protocol::SearchSort::Newest => "newest",
        };
        if expected_scope != Some(scope) || q != expected_q || sort != expected_sort {
            return;
        }
        let mut origins = HashMap::new();
        let mut server_messages: Vec<crate::protocol::Message> = Vec::with_capacity(results.len());
        for hit in results {
            let is_dm = hit.kind == "dm" || hit.kind == "group";
            let channel_key = if is_dm {
                format!("dm:{}", hit.with)
            } else {
                let slug = hit.server_slug.as_deref().unwrap_or("");
                let same_server = hit
                    .server_url
                    .as_deref()
                    .is_some_and(|u| crate::store::same_server_url(u, &self.active_server_url));
                if same_server || slug.is_empty() {
                    hit.with.clone()
                } else {
                    format!("space:{slug}:{}", hit.with)
                }
            };
            origins.insert(
                (channel_key.clone(), hit.id),
                MsgSearchOrigin {
                    server_name: hit.server_name,
                    server_url: hit.server_url,
                    chat_name: hit.chat_name,
                    parent_channel_id: hit.parent_channel_id,
                    target_channel: hit.with,
                },
            );
            let name = if !hit.name.is_empty() {
                hit.name
            } else {
                self.home_person_name(&hit.from)
            };
            server_messages.push(crate::protocol::Message {
                id: hit.id,
                channel: channel_key,
                author: hit.from,
                name,
                text: hit.text,
                at: hit.at,
                files: hit.files,
                reactions: None,
                reply: None,
                quiet: None,
                wizz: None,
                sound: None,
                heard: None,
                event: None,
                embeds: hit.embeds,
                webhook: None,
                edited: None,
                nonce: None,
                persona: None,
                e2ee: None,
            });
        }
        let oldest_first = matches!(self.msg_search_sort, crate::protocol::SearchSort::Oldest);
        let mut local_hits = self.local_fts_search_dm(None, &q, oldest_first);
        if scope == crate::home::GlobalSearchScope::All {
            local_hits.extend(self.local_fts_search_place(&q, oldest_first));
        }
        let messages = Self::merge_local_and_server_search(server_messages, local_hits, oldest_first);
        self.msg_search_origins = origins;
        self.msg_search_found = Some(MsgSearchFound {
            messages,
            more: false,
            words,
        });
    }

    /// Pins or unpins a DM line.
    pub(super) fn on_home_dm_pinned(&mut self, with: String, id: u64, on: bool) {
        let mut updated_note = None;
        if let Some(list) = self.dm_notes.get_mut(&with) {
            if let Some(n) = list.iter_mut().find(|x| x.id == id) {
                n.pinned = on.then_some(true);
                updated_note = Some(n.clone());
            }
        }
        let pins = self.dm_pins.entry(with.clone()).or_default();
        if on {
            if !pins.iter().any(|n| n.id == id) {
                if let Some(note) = updated_note {
                    pins.insert(0, note);
                } else {
                    let _ = self.home_cmd_tx.send(HomeCommand::DmPins(with));
                }
            }
        } else {
            pins.retain(|n| n.id != id);
        }
    }

    /// Updates a DM line's reactions.
    pub(super) fn on_home_reactions(&mut self, with: String, note: u64, reactions: Vec<crate::protocol::Reaction>) {
        if let Some(list) = self.dm_notes.get_mut(&with) {
            if let Some(n) = list.iter_mut().find(|x| x.id == note) {
                n.reactions = Some(reactions);
            }
        }
    }

    /// Announces a mention or reply in a space we are not looking at.
    pub(super) fn on_home_tagged(&mut self, base: String, server: String, room: String, room_id: String, message: u64, from: String, text: String, reply: bool, cx: &mut Context<Self>) {
        let on_active = self.conn_status == ConnStatus::Online
            && crate::store::same_server_url(&base, &self.active_server_url);
        let on_parked = self
            .voice_space
            .as_ref()
            .is_some_and(|v| crate::store::same_server_url(&base, &v.url));
        let tagged_slug = crate::store::space_slug(&self.http.front_url, &base);
        let muted = tagged_slug
            .as_deref()
            .is_some_and(|slug| self.is_space_muted(slug))
            || self.room_notify_now(&room_id).as_deref() == Some("muted");
        if !on_active && !on_parked && !muted && self.is_place_server(&base) {
            let w = Words::new(self.store.lang);
            let preview = if !self.store.notify_text {
                if reply {
                    w.t("t'a répondu", "replied to you").to_string()
                } else {
                    w.t("t'a mentionné", "mentioned you").to_string()
                }
            } else if !text.trim().is_empty() {
                truncate_chars(text.trim(), 140)
            } else {
                w.t("a envoyé une image", "sent an image").to_string()
            };
            let cue_played = if should_play_message_sound(
                &self.store.sounds,
                self.effective_alert_status(),
                SoundCategory::Mention,
                false,
            ) {
                self.play_ui_cue_cat("mention", SoundCategory::Mention)
            } else {
                false
            };
            let ctx_label = if server.trim().is_empty() {
                format!("#{room}")
            } else {
                format!("#{room} · {server}")
            };
            if self.store.notify.mentions {
                self.push_msg_toast(
                    false,
                    room_id.clone(),
                    Some(base.clone()),
                    from.clone(),
                    Some(ctx_label.clone()),
                    None,
                    false,
                    None,
                    preview.clone(),
                    true,
                    (message > 0).then_some(message),
                );
                if self.livekit_connected {
                    self.push_overlay_notif(
                        from.clone(),
                        ctx_label.clone(),
                        preview.clone(),
                    );
                    self.sync_overlay(cx);
                }
            }
            if should_fire_desktop_notify(
                self.store.notify_desktop,
                &self.store.notify,
                self.effective_alert_status(),
                self.last_window_focused,
                self.store.notify.mentions,
            ) {
                let avatar_path = self.notif_avatar_path(None, true, None, &from);
                self.queue_user_attention(false);
                os_shell::notify_desktop_with_opts(
                    &format!("{from} · {ctx_label}"),
                    &preview,
                    Some((false, room_id.clone())),
                    os_shell::DesktopNotifyOpts {
                        urgency: os_shell::DesktopNotifyUrgency::Normal,
                        category: os_shell::DesktopNotifyCategory::Mention,
                        suppress_os_sound: self.store.notify.suppress_os_sound
                            && cue_played,
                        replace_tag: Some(format!("mention:{room_id}")),
                        space_url: Some(base),
                        open_label: Some(w.t("Ouvrir", "Open").to_string()),
                        avatar_path,
                        msg_id: (message > 0).then_some(message),
                    },
                );
            }
        }
    }
}
