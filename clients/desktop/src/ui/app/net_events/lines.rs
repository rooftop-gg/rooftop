//! A room's lines: new, said again, edited, read, found, its history, its threads, who is typing.
use super::*;

impl RooftopApp {
    /// A new line in a room: unread counts, then sounds and notifications, then the line added to its room.
    pub(super) fn on_chat_message(&mut self, mut msg: Message, cx: &mut Context<Self>) {
        if !self.in_parked_voice_event && !self.rooms_synced {
            return;
        }
        if msg.e2ee.is_some() {
            if !self.in_parked_voice_event {
                self.decrypt_room_message_mode(&mut msg, true, false);
            } else {
                let w = Words::new(self.store.lang);
                msg.text = w
                    .t("🔒 Message chiffré", "🔒 Encrypted message")
                    .to_string();
                msg.files = None;
            }
        }
        let is_mine = self.me.as_deref() == Some(msg.author.as_str());
        let is_wizz = msg.wizz == Some(true);
        let is_system_event = msg.event.is_some();
        if self.active_view == ActiveView::Home && !is_wizz && !is_system_event && msg.sound.is_none() {
            self.refresh_home_feed();
        }
        let viewing_room_match = !self.in_parked_voice_event
            && match &self.active_view {
                ActiveView::Room { channel_id, .. } => {
                    self.text_channel_for_room(channel_id).as_deref() == Some(msg.channel.as_str())
                }
                _ => false,
            };
        let fullscreen_active = self
            .focused_stream(stream_view::StreamMode::Fullscreen)
            .is_some();
        let text_hidden_for_view = matches!(
            &self.active_view,
            ActiveView::Room { channel_id, .. } if !self.is_text_only_channel(channel_id)
        );
        let viewing_this_text = viewing_room_match
            && !text_hidden_for_view
            && !fullscreen_active;
        let actively_reading = is_actively_viewing_room_chat(
            viewing_room_match,
            text_hidden_for_view,
            fullscreen_active,
            self.last_window_focused,
            self.is_chat_at_bottom(),
        );
        let (voice_room_id, voice_room_title) = {
            let voice_room = self.channels.iter().find(|c| {
                c.id == msg.channel
                    || self.text_channel_for_room(&c.id).as_deref()
                        == Some(msg.channel.as_str())
            });
            (
                voice_room
                    .map(|c| c.id.clone())
                    .unwrap_or_else(|| msg.channel.clone()),
                voice_room
                    .map(|c| c.name.clone())
                    .unwrap_or_else(|| "Rooftop".to_string()),
            )
        };
        let my_voice_ch = if self.in_parked_voice_event {
            self.active_voice_channel.clone()
        } else {
            self.server_voice_here().map(str::to_string)
        };
        let in_this_voice = my_voice_ch.as_deref().is_some_and(|vc| {
            vc == voice_room_id
                || self.text_channel_for_room(vc).as_deref() == Some(msg.channel.as_str())
        });
        let in_this_room = in_this_voice || viewing_room_match;
        let allow_broad = self.server_info.as_ref().and_then(|i| i.open) != Some(true) || in_this_room;
        let my_aliases = self.my_mention_aliases();
        let mut place_names: Vec<String> = self.members.values().map(|m| m.name.clone()).collect();
        place_names.extend(my_aliases.iter().cloned());
        let mentions_me = !is_mine
            && !is_system_event
            && line_pings_me_ex(
                &msg.text,
                msg.reply.as_ref().filter(|r| r.gone != Some(true)).map(|r| r.author.as_str()),
                msg.quiet == Some(true),
                self.me.as_deref(),
                &my_aliases,
                &place_names,
                allow_broad,
            );
        let space_muted = self.is_current_space_muted();
        let room_mode_now = self
            .room_notify_now(&voice_room_id)
            .or_else(|| self.room_notify_now(&msg.channel))
            .unwrap_or_else(|| self.default_room_notify_mode().to_string());
        let room_mode = room_mode_now.as_str();
        // A sound or system event in a room is never counted as unread text or notified.
        let is_sound_line = msg.sound.is_some() || msg.heard.is_some();
        let alert = room_line_alert_in_room(room_mode, mentions_me, in_this_room);
        // Someone blocked: their line stays out of sight, so it is neither counted nor told.
        let from_blocked = self.is_member_blocked(&msg.author);
        if !is_mine && !is_sound_line && !is_system_event && !from_blocked {
            if (!actively_reading || self.is_manual_unread(&msg.channel)) && room_mode != "muted" {
                self.room_fresh_id.entry(msg.channel.clone()).or_insert(msg.id);
                if alert.dot || self.in_private_space() {
                    *self.room_unread.entry(msg.channel.clone()).or_insert(0) += 1;
                }
                if alert.mention {
                    *self.room_mentions.entry(msg.channel.clone()).or_insert(0) += 1;
                }
            }
            // Never double-play message sound on wizz messages, or while the entire server is muted
            // (unread maps stay intact for snooze expiry/unmute).
            if !space_muted && !is_wizz && (alert.mention || alert.chat_cue || alert.desktop) {
                self.notify_room_line(
                    &msg,
                    RoomLineNotice {
                        voice_room_id,
                        voice_room_title,
                        my_aliases,
                        place_names,
                        mentions_me,
                        allow_broad,
                        alert,
                        actively_reading,
                        viewing_this_text,
                    },
                    cx,
                );
            }
        }
        // Parked-voice E2EE messages belong to another space whose `place_e2ee` is not active:
        // acknowledge our own outbox nonce so returning from parked voice never resends a duplicate,
        // and skip appending an undecrypted placeholder to `kept.messages`.
        if self.in_parked_voice_event && msg.e2ee.is_some() {
            if is_mine {
                if let Some(ref nonce) = msg.nonce {
                    if self.outbox.settle(nonce) {
                        self.persist_outbox();
                    }
                }
            }
        } else {
            self.append_room_line(msg, is_mine, actively_reading);
        }
    }

    /// Announces a new room line: mention or chat cue, in-app toast, overlay card and desktop notification.
    pub(super) fn notify_room_line(&mut self, msg: &Message, notice: RoomLineNotice, cx: &mut Context<Self>) {
        let RoomLineNotice {
            voice_room_id,
            voice_room_title,
            my_aliases,
            place_names,
            mentions_me,
            allow_broad,
            alert,
            actively_reading,
            viewing_this_text,
        } = notice;
        let room_title = voice_room_title;
        let sender_name = msg_display_name(&msg).to_string();
        let webhook_color = msg.webhook.as_ref().map(|wh| {
            wh.color
                .as_deref()
                .and_then(|s| u32::from_str_radix(s.trim().trim_start_matches('#'), 16).ok())
                .unwrap_or(0x5B6CFA)
        });
        let persona_is_alt = msg.persona.as_ref().is_some_and(|p| p.is_alt());
        let (author_avatar, author_avatar_is_home) = if let Some(wh) = msg.webhook.as_ref() {
            (wh.avatar.clone(), false)
        } else if let Some(pa) = msg
            .persona
            .as_ref()
            .and_then(|p| p.avatar.clone())
            .filter(|s| !s.is_empty())
        {
            (Some(pa), self.home_me.is_some())
        } else if persona_is_alt {
            (None, self.home_me.is_some())
        } else {
            (self.members.get(&msg.author).and_then(|m| m.avatar.clone()), false)
        };
        let w = Words::new(self.store.lang);
        let is_reply_only = mentions_me
            && msg.quiet != Some(true)
            && msg
                .reply
                .as_ref()
                .filter(|r| r.gone != Some(true))
                .is_some_and(|r| self.me.as_deref() == Some(r.author.as_str()))
            && !text_mentions_any(&msg.text, &my_aliases, &place_names, allow_broad);
        let preview = format_msg_notify_body_ex(
            self.store.notify_text,
            &msg.text,
            msg.files.as_deref(),
            msg.sound.as_ref(),
            mentions_me,
            is_reply_only,
            w,
        );
        let notif_space_url = if self.in_parked_voice_event {
            Some(self.active_server_url.clone())
        } else {
            None
        };
        let open_label = Some(w.t("Ouvrir", "Open").to_string());
        if alert.mention {
            let cue_played = if should_play_message_sound(
                &self.store.sounds,
                self.effective_alert_status(),
                SoundCategory::Mention,
                actively_reading,
            ) {
                self.play_ui_cue_cat("mention", SoundCategory::Mention)
            } else {
                false
            };
            if alert.toast && !actively_reading && self.store.notify.mentions {
                self.push_msg_toast(
                    false,
                    voice_room_id.clone(),
                    notif_space_url.clone(),
                    sender_name.clone(),
                    Some(format!("#{room_title}")),
                    author_avatar.clone(),
                    author_avatar_is_home,
                    webhook_color,
                    preview.clone(),
                    true,
                    Some(msg.id),
                );
            }
            if self.livekit_connected
                && !actively_reading
                && self.store.notify.mentions
            {
                self.push_overlay_notif(
                    sender_name.clone(),
                    format!("#{room_title}"),
                    preview.clone(),
                );
                self.sync_overlay(cx);
            }
            if alert.desktop
                && should_fire_desktop_notify(
                    self.store.notify_desktop,
                    &self.store.notify,
                    self.effective_alert_status(),
                    self.last_window_focused,
                    self.store.notify.mentions,
                )
            {
                let avatar_path = self.notif_avatar_path(
                    author_avatar.as_deref(),
                    author_avatar_is_home,
                    notif_space_url.as_deref(),
                    &sender_name,
                );
                self.queue_user_attention(false);
                os_shell::notify_desktop_with_opts(
                    &format!("{} · #{room_title}", sender_name),
                    &preview,
                    Some((false, voice_room_id.clone())),
                    os_shell::DesktopNotifyOpts {
                        urgency: os_shell::DesktopNotifyUrgency::Normal,
                        category: os_shell::DesktopNotifyCategory::Mention,
                        suppress_os_sound: self.store.notify.suppress_os_sound
                            && cue_played,
                        replace_tag: Some(format!("mention:{voice_room_id}")),
                        space_url: notif_space_url,
                        open_label: open_label.clone(),
                        avatar_path,
                        msg_id: Some(msg.id),
                    },
                );
            }
        } else if alert.chat_cue {
            // Short 1.2 s burst cooldown so active room chat feels responsive without spamming.
            let allow_chat_sound = self
                .last_chat_cue_at
                .map(|t| t.elapsed() >= Duration::from_millis(1200))
                .unwrap_or(true);
            let cue_played = if allow_chat_sound
                && should_play_message_sound(
                    &self.store.sounds,
                    self.effective_alert_status(),
                    SoundCategory::RoomChat,
                    actively_reading,
                ) {
                self.last_chat_cue_at = Some(Instant::now());
                self.play_ui_cue_cat("chat", SoundCategory::RoomChat)
            } else {
                false
            };
            if alert.toast && !viewing_this_text && self.store.notify.room_messages {
                self.push_msg_toast(
                    false,
                    voice_room_id.clone(),
                    notif_space_url.clone(),
                    sender_name.clone(),
                    Some(format!("#{room_title}")),
                    author_avatar.clone(),
                    author_avatar_is_home,
                    webhook_color,
                    preview.clone(),
                    false,
                    Some(msg.id),
                );
            }
            if alert.desktop
                && should_fire_desktop_notify(
                    self.store.notify_desktop,
                    &self.store.notify,
                    self.effective_alert_status(),
                    self.last_window_focused,
                    self.store.notify.room_messages,
                )
            {
                let allow_desktop = self
                    .last_room_desktop_at
                    .get(&voice_room_id)
                    .map(|t| t.elapsed() >= Duration::from_millis(2500))
                    .unwrap_or(true);
                if allow_desktop {
                    self.last_room_desktop_at
                        .insert(voice_room_id.clone(), Instant::now());
                    let avatar_path = self.notif_avatar_path(
                        author_avatar.as_deref(),
                        author_avatar_is_home,
                        notif_space_url.as_deref(),
                        &sender_name,
                    );
                    os_shell::notify_desktop_with_opts(
                        &format!("{} · #{room_title}", sender_name),
                        &preview,
                        Some((false, voice_room_id.clone())),
                        os_shell::DesktopNotifyOpts {
                            urgency: os_shell::DesktopNotifyUrgency::Normal,
                            category: os_shell::DesktopNotifyCategory::Message,
                            suppress_os_sound: self.store.notify.suppress_os_sound
                                && cue_played,
                            replace_tag: Some(format!("room:{voice_room_id}")),
                            space_url: notif_space_url,
                            open_label,
                            avatar_path,
                            msg_id: Some(msg.id),
                        },
                    );
                }
            }
        }
    }

    /// Adds a new line to its room's list, keeps the open chat at the bottom, and marks it read when we look at it.
    pub(super) fn append_room_line(&mut self, msg: Message, is_mine: bool, actively_reading: bool) {
        let active_room_text = if self.in_parked_voice_event {
            None
        } else {
            match &self.active_view {
                ActiveView::Room { channel_id, .. } => self.text_channel_for_room(channel_id),
                _ => None,
            }
        };
        // Our own line written while away from the present: back to it, where the line is.
        if !self.in_parked_voice_event && is_mine && self.room_newer.contains(&msg.channel) {
            self.go_to_present(&msg.channel.clone());
        }
        if !self.in_parked_voice_event
            && active_room_text.as_deref() == Some(msg.channel.as_str())
            && !self.room_newer.contains(&msg.channel)
            && (is_mine || self.is_chat_at_bottom())
        {
            self.pin_chat_to_bottom();
        }
        if is_mine && let Some(nonce) = msg.nonce.as_deref() {
            if self.outbox.settle(nonce) {
                self.persist_outbox();
            }
        }
        let list = self.messages.entry(msg.channel.clone()).or_default();
        // Away from the present, a new line waits on the server, under « Aller au présent ».
        let away = self.room_newer.contains(&msg.channel);
        // Our send said again: the server answers with the message it already wrote.
        if !away && !list.iter().any(|m| m.id == msg.id) {
            self.record_recent_msg(msg.id);
            let channel = msg.channel.clone();
            let tr_candidate = (!is_mine
                && msg.e2ee.is_none()
                && msg.wizz.is_none()
                && msg.sound.is_none()
                && msg.heard.is_none()
                && !msg.text.trim().is_empty())
            .then(|| (msg.id, msg.text.clone()));
            let pushed_id = msg.id;
            self.messages.entry(msg.channel.clone()).or_default().push(msg);
            if self.room_history_synced.contains(&channel) {
                let prev = self.room_synced_id.get(&channel).copied().unwrap_or(0);
                self.room_synced_id.insert(channel.clone(), prev.max(pushed_id));
                self.room_synced_at_ms.insert(channel.clone(), unix_now_ms());
            }
            self.mark_startup_cache_dirty();
            if let Some((mid, mtxt)) = tr_candidate {
                if self.is_scope_translate_on(false, &channel) {
                    self.request_translate_message(false, &channel, mid, mtxt, false);
                }
            }
            // Written where we look, at the live bottom of a focused window: read at once, unless manually marked unread.
            if actively_reading && !is_mine && !self.is_manual_unread(&channel) {
                self.mark_channel_read(&channel);
            }
        }
    }

    /// A line was taken back: removed from its room, the open thread and the translation caches.
    pub(in crate::ui) fn on_unsaid(&mut self, channel: String, message: u64) {
        self.forget_e2ee_message(false, &channel, message);
        if let Some(list) = self.messages.get_mut(&channel) {
            crate::protocol::apply_unsaid(list, message);
        }
        if let Some((_, pins)) = self.pins_open.as_mut().filter(|(room, _)| *room == channel) {
            crate::protocol::apply_unsaid(pins, message);
        }
        let tr_key = Self::translate_msg_key(false, &channel, message);
        self.translated_msgs.remove(&tr_key);
        self.remove_persisted_translation(&tr_key);
        self.translating_keys.remove(&tr_key);
        self.forget_msg_line(false, &channel, message);
        self.mark_startup_cache_dirty();
    }

    /// A line was edited: replaced in its room and the open thread, and translated again when needed.
    pub(in crate::ui) fn on_edited(&mut self, channel: String, mut message: Message) {
        if message.e2ee.is_some() {
            self.decrypt_room_message_mode(&mut message, true, true);
        }
        let is_e2ee = message.e2ee.is_some();
        let id = message.id;
        let is_mine = self.me.as_deref() == Some(message.author.as_str());
        let edited_text = message.text.clone();
        // Search results can outlive the page containing this line.
        if !self.in_parked_voice_event {
            if let Some((base, _, hits)) = &mut self.inbox_mentions
                && *base == self.active_server_url
            {
                crate::protocol::apply_edited(hits, message.clone());
            }
            if self.msg_search_mode == MsgSearchScopeMode::Current
                && let Some(found) = &mut self.msg_search_found
                && found.messages.iter().any(|m| m.channel == channel && m.id == id)
            {
                crate::protocol::apply_edited(&mut found.messages, message.clone());
            }
        }
        if let Some((_, pins)) = self.pins_open.as_mut().filter(|(room, _)| *room == channel) {
            crate::protocol::apply_edited(pins, message.clone());
        }
        if let Some(list) = self.messages.get_mut(&channel) {
            crate::protocol::apply_edited(list, message);
        }
        let tr_key = Self::translate_msg_key(false, &channel, id);
        self.translated_msgs.remove(&tr_key);
        self.remove_persisted_translation(&tr_key);
        self.translating_keys.remove(&tr_key);
        if !is_mine && !is_e2ee && self.is_scope_translate_on(false, &channel) {
            self.request_translate_message(false, &channel, id, edited_text, false);
        }
        self.settle_msg_action(id);
        self.mark_startup_cache_dirty();
    }

    /// Where we stopped reading every text room: applied, and the room on screen marked read.
    pub(super) fn on_reads(&mut self, reads: Vec<crate::protocol::ChannelRead>) {
        if !self.in_parked_voice_event && !self.rooms_synced {
            return;
        }
        self.room_reads.clear();
        for mark in reads {
            self.apply_channel_read(mark, true);
        }
        // The text on screen now is read as soon as its lines are here (never when handling a parked space or folded chat).
        if !self.in_parked_voice_event && self.last_window_focused {
            if let ActiveView::Room { channel_id, .. } = &self.active_view {
                let room = channel_id.clone();
                if self.can_auto_mark_room_read(&room) {
                    self.clear_room_unread_in_place(&room);
                }
            }
        }
        if !self.in_parked_voice_event {
            if let Some(slug) = self.current_space_slug() {
                if let Some((u, m)) = self.live_space_unread(&slug) {
                    self.snapshot_space_unread(&slug, u, m);
                }
            }
        }
    }

    /// Search results for the search still asked: a first page, or the next page appended.
    pub(super) fn on_found(
        &mut self,
        q: String,
        mut messages: Vec<Message>,
        more: bool,
        words: Vec<String>,
        before: Option<u64>,
        sort: Option<crate::protocol::SearchSort>,
        cx: &mut Context<Self>,
    ) {
        let effective_sort = sort.unwrap_or(crate::protocol::SearchSort::Newest);
        if self.inbox_open && self.inbox_tab == InboxTab::Mentions && before.is_none()
            && effective_sort == crate::protocol::SearchSort::Newest
            && let Some((base, asked, hits)) = &mut self.inbox_mentions
            && *base == self.active_server_url && *asked == q
        {
            hits.clone_from(&messages);
            cx.notify();
        }
        if self.msg_search_mode != MsgSearchScopeMode::Current
            || q != self.msg_search_asked
            || effective_sort != self.msg_search_sort
        {
            return;
        }
        for m in &mut messages {
            if m.e2ee.is_some() {
                self.decrypt_room_message(m);
            }
        }
        let oldest_first = matches!(effective_sort, crate::protocol::SearchSort::Oldest);
        match (&mut self.msg_search_found, before) {
            (Some(found), Some(_)) => {
                let mut existing: HashSet<(String, u64)> = found
                    .messages
                    .iter()
                    .map(|m| (m.channel.clone(), m.id))
                    .collect();
                for m in messages {
                    if existing.insert((m.channel.clone(), m.id)) {
                        found.messages.push(m);
                    }
                }
                if oldest_first {
                    found.messages.sort_by_key(|m| (m.at, m.id));
                } else {
                    found
                        .messages
                        .sort_by_key(|m| (std::cmp::Reverse(m.at), std::cmp::Reverse(m.id)));
                }
                found.more = more;
            }
            _ => {
                let local_hits = self.local_fts_search_place(&q, oldest_first);
                let merged = Self::merge_local_and_server_search(messages, local_hits, oldest_first);
                self.msg_search_origins.clear();
                self.msg_search_found = Some(MsgSearchFound {
                    messages: merged,
                    more,
                    words,
                });
            }
        }
        cx.notify();
    }

    /// A page of a room's history: merged with the lines already here, or a page around a linked message.
    pub(in crate::ui) fn on_history(
        &mut self,
        channel: String,
        mut messages: Vec<Message>,
        more: bool,
        newer: bool,
        around: Option<u64>,
        after: Option<u64>,
        before: Option<u64>,
        cx: &mut Context<Self>,
    ) {
        // Ignore stale in-flight History responses from a space we just switched away from.
        if !self.rooms_synced || !self.channels.iter().any(|c| c.id == channel) {
            self.room_history_pending.remove(&channel);
            return;
        }
        for m in &mut messages {
            if m.e2ee.is_some() {
                self.decrypt_room_message(m);
            }
        }
        // A page around a message (a link to it): it alone, away from the present until « Aller au présent ».
        // Handled before touching `room_history_queue` so it never consumes a pending `before`/fresh entry.
        if let Some(id) = around {
            if self.around_in_flight.as_ref().is_some_and(|(c, j)| c == &channel && *j == id) {
                self.around_in_flight = None;
            }
            self.room_history_pending.remove(&channel);
            let found = messages.iter().any(|m| m.id == id);
            if found || !messages.is_empty() {
                self.room_has_more.insert(channel.clone(), more);
                self.room_history_synced.insert(channel.clone());
                let mut page = messages;
                page.sort_by_key(|m| m.id);
                let latest_id = page.last().map(|m| m.id);
                self.messages.insert(channel.clone(), page);
                self.set_room_newer(&channel, newer);
                if !newer {
                    if let Some(lid) = latest_id {
                        self.room_synced_id.insert(channel.clone(), lid);
                    }
                    self.room_synced_at_ms.insert(channel.clone(), unix_now_ms());
                } else {
                    self.room_synced_id.remove(&channel);
                    self.room_synced_at_ms.remove(&channel);
                }
                if found {
                    self.chat_pinned_bottom = false;
                }
            } else {
                // Target deleted/missing: keep any previously loaded rows, or reload latest page if empty.
                if self.messages.get(&channel).is_none_or(Vec::is_empty) {
                    self.send_room_history(channel.clone(), None);
                }
            }
            if !found && self.jump_to.as_ref().is_some_and(|(c, j)| c == &channel && *j == id) {
                self.jump_to = None;
                self.chat_jump_settle = None;
                self.push_toast(Words::new(self.store.lang).t("Ce message n’existe plus", "This message no longer exists"));
            }
            cx.notify();
            return;
        }
        // Paging forward from an `around` jump (`load_newer_messages`): keep `room_has_more` intact
        // (server hardcodes `more: true` on `after`) and merge newer messages toward the present.
        if after.is_some() && self.room_newer.contains(&channel) {
            self.set_room_newer(&channel, newer);
            let entry = self.messages.entry(channel.clone()).or_default();
            if entry.is_empty() {
                *entry = messages;
                entry.sort_by_key(|m| m.id);
                self.pin_chat_to_bottom();
            } else {
                let existing_ids: HashSet<u64> = entry.iter().map(|m| m.id).collect();
                let mut merged: Vec<_> = messages
                    .into_iter()
                    .filter(|m| !existing_ids.contains(&m.id))
                    .collect();
                merged.append(entry);
                merged.sort_by_key(|m| m.id);
                *entry = merged;
            }
            if !newer {
                self.room_history_synced.insert(channel.clone());
                if let Some(lid) = self.messages.get(&channel).and_then(|v| v.last()).map(|m| m.id) {
                    self.room_synced_id.insert(channel.clone(), lid);
                }
                self.room_synced_at_ms.insert(channel.clone(), unix_now_ms());
            }
        } else {
            let req = Self::resolve_history_req(
                &mut self.room_history_queue,
                &channel,
                before,
                after,
                messages.iter().map(|m| m.id),
            );
            match req {
                RoomHistoryReq::Delta(after_id) => {
                    if newer {
                        // More than one page (>50 msgs) arrived while away: jump cleanly to the
                        // latest page in a single fresh fetch while keeping cached rows painted.
                        self.send_room_history(channel, None);
                        return;
                    }
                    // Preserve existing `room_has_more` (server hardcodes `more: true` on `after`).
                    self.room_history_pending.remove(&channel);
                    self.room_history_synced.insert(channel.clone());
                    self.set_room_newer(&channel, false);
                    let was_at_bottom = self.is_chat_at_bottom();
                    let entry = self.messages.entry(channel.clone()).or_default();
                    let was_empty = entry.is_empty();
                    let mut changed = false;
                    for m in messages {
                        if m.id > after_id {
                            if let Some(pos) = entry.iter().position(|x| x.id == m.id) {
                                entry[pos] = m;
                            } else {
                                entry.push(m);
                            }
                            changed = true;
                        }
                    }
                    if changed {
                        entry.sort_by_key(|m| m.id);
                    }
                    let new_watermark = entry.last().map(|m| m.id).unwrap_or(after_id).max(after_id);
                    self.room_synced_id.insert(channel.clone(), new_watermark);
                    self.room_synced_at_ms.insert(channel.clone(), unix_now_ms());
                    let conv = self.chat_conv_key(false, &channel);
                    if self.is_viewing_room_text(&channel)
                        && (was_empty || was_at_bottom)
                        && !self.new_jump_pending
                        && !self.has_active_jump_for(&channel)
                        && !self.has_saved_scroll_up_for(&conv)
                    {
                        self.pin_chat_to_bottom();
                    }
                }
                RoomHistoryReq::Fresh => {
                    // Never let an in-flight latest-page reply overwrite an active in-flight `around` jump request.
                    if self
                        .around_in_flight
                        .as_ref()
                        .is_some_and(|(c, id)| c == &channel && !messages.iter().any(|m| m.id == *id))
                    {
                        self.room_history_pending.remove(&channel);
                        return;
                    }
                    self.room_has_more.insert(channel.clone(), more);
                    self.room_history_pending.remove(&channel);
                    let first_live_sync = self.room_history_synced.insert(channel.clone());
                    // Replace any stale cached snapshot or previous page with the authoritative live page,
                    // preserving only brand-new messages streamed after this connection's Welcome (`id > max_hist`).
                    let was_at_bottom = self.is_chat_at_bottom();
                    let entry = self.messages.entry(channel.clone()).or_default();
                    let was_empty = entry.is_empty();
                    let max_hist_id = messages.iter().map(|m| m.id).max().unwrap_or(0);
                    let live_tail: Vec<_> = if first_live_sync && self.rooms_synced && !was_empty {
                        entry
                            .iter()
                            .filter(|m| m.id > max_hist_id && self.recent_msg_ids.contains(&m.id))
                            .cloned()
                            .collect()
                    } else {
                        Vec::new()
                    };
                    let mut next = messages;
                    for tail in live_tail {
                        if !next.iter().any(|m| m.id == tail.id) {
                            next.push(tail);
                        }
                    }
                    next.sort_by_key(|m| m.id);
                    let latest_id = next.last().map(|m| m.id);
                    *entry = next;
                    self.set_room_newer(&channel, false);
                    if let Some(id) = latest_id {
                        self.room_synced_id.insert(channel.clone(), id);
                    } else {
                        self.room_synced_id.remove(&channel);
                    }
                    self.room_synced_at_ms.insert(channel.clone(), unix_now_ms());
                    let conv = self.chat_conv_key(false, &channel);
                    if self.is_viewing_room_text(&channel)
                        && (was_empty || was_at_bottom)
                        && !self.new_jump_pending
                        && !self.has_active_jump_for(&channel)
                        && !self.has_saved_scroll_up_for(&conv)
                    {
                        self.pin_chat_to_bottom();
                    }
                }
                RoomHistoryReq::Older(cursor) => {
                    // For `before` pagination, drop stale replies whose cursor no longer matches the current
                    // oldest message (e.g. after a fresh History/around replaced the window) to prevent holes.
                    if self.messages.get(&channel).and_then(|v| v.first()).map(|m| m.id) != Some(cursor) {
                        return;
                    }
                    self.room_has_more.insert(channel.clone(), more);
                    let entry = self.messages.entry(channel.clone()).or_default();
                    if entry.is_empty() {
                        *entry = messages;
                        entry.sort_by_key(|m| m.id);
                        self.pin_chat_to_bottom();
                    } else {
                        let existing_ids: HashSet<u64> = entry.iter().map(|m| m.id).collect();
                        let mut merged: Vec<_> = messages
                            .into_iter()
                            .filter(|m| !existing_ids.contains(&m.id))
                            .collect();
                        merged.append(entry);
                        merged.sort_by_key(|m| m.id);
                        *entry = merged;
                    }
                }
            }
        }
        self.mark_startup_cache_dirty();
        if self.is_scope_translate_on(false, &channel) {
            self.backfill_scope_translations(false, &channel);
        }
        if let ActiveView::Room { channel_id: room, .. } = self.active_view.clone() {
            let is_room_ch = room.as_str() == channel.as_str()
                || self.text_channel_for_room(&room).as_deref() == Some(channel.as_str());
            if is_room_ch && !self.room_newer.contains(&channel) && self.can_auto_mark_room_read(&room) {
                self.mark_channel_read(&channel);
            }
        }
    }

    /// A wizz in our voice room: the window shakes and a toast always says who sent it.
    pub(super) fn on_wizz(&mut self, channel: String, from: String) {
        if self.server_voice_here() == Some(channel.as_str())
            && self.effective_alert_status() != PresenceStatus::Busy
            && !self.is_streamer_mode_active()
        {
            self.trigger_wizz_local();
            if self.me.as_deref() != Some(from.as_str()) {
                let name = self
                    .members
                    .get(&from)
                    .map(|m| m.name.clone())
                    .unwrap_or_else(|| "?".to_string());
                let w = Words::new(self.store.lang);
                self.push_toast(format!("{name} {}", w.t("a envoyé un wizz", "sent a nudge")));
            }
        }
    }

    /// A member is typing in a room: shown for four seconds.
    pub(super) fn on_typing(&mut self, channel: String, member: String) {
        if self.me.as_deref() != Some(member.as_str()) {
            let who = self
                .members
                .get(&member)
                .map(|m| m.name.clone())
                .unwrap_or_else(|| "?".to_string());
            self.typing_peers
                .entry(channel)
                .or_default()
                .insert(who, Instant::now() + Duration::from_secs(4));
        }
    }
}
