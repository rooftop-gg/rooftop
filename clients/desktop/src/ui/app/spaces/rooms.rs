//! Rooms: peeking, opening, the tabs, creating, the topic, giving ownership.
use crate::ui::*;

impl RooftopApp {
    /// A room's text: the text channel itself, else the voice room's own (named like it), never the place's
    /// first. None for a room that no longer exists or has no text, so nothing is ever sent to a stand-in.
    pub fn text_channel_for_room(&self, room_id: &str) -> Option<String> {
        room_text_in(&self.channels, room_id)
    }

    /// The room's own text only (named like it), never the place's first one that a room without it reads.
    pub fn own_text_of_room(&self, room_id: &str) -> Option<String> {
        own_text_in(&self.channels, room_id)
    }

    /// The text over a voice room's stream, the one written to from there: the room's own, linked by its
    /// `text_id` (`text_channel_for_room`); a text room is its own. None: no line, no field.
    pub fn stream_text_channel(&self, room_id: &str) -> Option<String> {
        self.text_channel_for_room(room_id)
    }

    /// Requests the latest history page for `room_id`'s paired text channel when it has not been
    /// synced since entering/unparking the current space (avoids infinite skeleton loaders).
    pub fn ensure_room_history(&mut self, room_id: &str) {
        let Some(text_ch) = self.text_channel_for_room(room_id) else {
            return;
        };
        let now = Instant::now();
        if !should_fetch_room_history(
            self.conn_status == ConnStatus::Online,
            &text_ch,
            &self.room_history_synced,
            self.room_history_pending.get(&text_ch).copied(),
            now,
        ) {
            return;
        }
        if self.is_scope_translate_on(false, &text_ch) {
            self.backfill_scope_translations(false, &text_ch);
        }
        if self.sync_room_history(&text_ch) {
            if self.room_history_pending.len() >= 64 {
                self.room_history_pending
                    .retain(|_, at| now.saturating_duration_since(*at) < ROOM_HISTORY_PENDING_TTL);
            }
            self.room_history_pending.insert(text_ch, now);
        }
    }

    pub fn peek_room(&mut self, channel_id: &str) {
        self.peek_room_view(channel_id, true);
    }

    pub(in crate::ui) fn peek_room_view(&mut self, channel_id: &str, fetch_history: bool) {
        self.pending_cached_landing = false;
        if self.server_voice_here() == Some(channel_id) {
            self.open_active_voice_room_view(fetch_history);
            return;
        }
        self.leave_settings_if_needed();
        self.active_view = ActiveView::Room {
            channel_id: channel_id.to_string(),
            read_only: true,
        };
        self.left_tab = LeftTab::Rooms;
        self.last_room = Some(channel_id.to_string());
        self.store
            .room_last_visited
            .insert(channel_id.to_string(), unix_now_ms());
        self.store.save();
        self.mark_startup_cache_dirty();
        let restored_up = self.restore_or_pin_room_chat_scroll(channel_id);
        if restored_up {
            self.clear_room_unread_in_place(channel_id);
        } else {
            self.clear_room_unread(channel_id);
        }
        if let Some(text_ch) = self.text_channel_for_room(channel_id) {
            if self.is_scope_translate_on(false, &text_ch) {
                self.backfill_scope_translations(false, &text_ch);
            }
            self.ensure_channel_e2ee_synced(&text_ch);
            if fetch_history {
                self.sync_room_history(&text_ch);
            }
        }
    }

    /// The Salons tab: back to the room last looked at (the voice room first, else the lobby).
    pub fn show_rooms_tab(&mut self) {
        self.left_tab = LeftTab::Rooms;
        if matches!(self.active_view, ActiveView::Room { .. }) {
            return;
        }
        let target = self
            .last_room
            .clone()
            .filter(|id| self.channels.iter().any(|c| &c.id == id))
            .or_else(|| {
                (!self.active_voice_is_home)
                    .then(|| self.active_voice_channel.clone())
                    .flatten()
                    .filter(|id| self.channels.iter().any(|c| &c.id == id))
            })
            .or_else(|| self.lobby_room_id());
        if let Some(id) = target {
            self.peek_room(&id);
        }
    }

    /// The Amis tab: back to the conversation last opened, if any.
    pub fn show_friends_tab(&mut self) {
        self.left_tab = LeftTab::Friends;
        if matches!(self.active_view, ActiveView::Dm { .. }) {
            return;
        }
        if let Some(with) = self.last_dm.clone().filter(|id| self.friends.iter().any(|f| &f.id == id)) {
            self.open_dm(&with);
        }
    }

    /// Where Rooftop opens, on the web and the phone too: Messages, no conversation open.
    pub(in crate::ui) fn land_on_messages(&mut self) {
        self.left_tab = LeftTab::Friends;
        self.active_view = ActiveView::Place;
    }

    /// The rail's Messages: reopen the last DM if valid, otherwise stay on the
    /// Messages empty state (never fall back to opening a server room).
    pub fn open_messages(&mut self) {
        self.leave_settings_if_needed();
        self.show_friends_tab();
        if !matches!(self.active_view, ActiveView::Dm { .. }) {
            self.detach_chat_scroll_for_navigation();
            self.active_view = ActiveView::Place;
        }
    }

    pub fn open_active_voice_room(&mut self) {
        self.open_active_voice_room_view(true);
    }

    pub(in crate::ui) fn open_active_voice_room_view(&mut self, fetch_history: bool) {
        if let Some(ch_id) = self.active_voice_channel.clone() {
            self.dismiss_search_for_voice();
            self.in_app_pip.reset();
            self.leave_settings_if_needed();
            // A call in another space than the one on screen: that space comes back first.
            if !self.active_voice_is_home && self.voice_space.is_some() {
                self.come_back_to_voice_space();
            }
            if self.active_voice_is_home {
                self.left_tab = LeftTab::Friends;
                self.last_dm = Some(ch_id.clone());
                self.active_view = ActiveView::Dm { with: ch_id.clone() };
                self.switch_dm_info_scroll(&ch_id);
                let conv = self.chat_conv_key(true, &ch_id);
                self.restore_or_pin_chat_scroll(&conv);
            } else {
                self.active_view = ActiveView::Room {
                    channel_id: ch_id.clone(),
                    read_only: false,
                };
                self.left_tab = LeftTab::Rooms;
                self.last_room = Some(ch_id.clone());
                let restored_up = self.restore_or_pin_room_chat_scroll(&ch_id);
                if restored_up {
                    self.clear_room_unread_in_place(&ch_id);
                } else {
                    self.clear_room_unread(&ch_id);
                }
                if fetch_history {
                    self.ensure_room_history(&ch_id);
                }
            }
        }
    }

    /// True when the user is currently looking at the voice/DM stage where they are connected.
    pub fn is_viewing_active_voice_stage(&self) -> bool {
        let Some(ch_id) = self.active_voice_channel.as_deref() else {
            return false;
        };
        if self.active_voice_is_home {
            matches!(&self.active_view, ActiveView::Dm { with } if with == ch_id)
        } else {
            self.voice_space.is_none()
                && matches!(&self.active_view, ActiveView::Room { channel_id, .. } if channel_id == ch_id)
        }
    }

    /// The column beside the rail can be hidden beside an open room or conversation only: elsewhere it is what one
    /// chooses from.
    pub(in crate::ui) fn column_foldable(&self) -> bool {
        matches!(
            (&self.active_view, self.left_tab),
            (ActiveView::Room { .. }, LeftTab::Rooms) | (ActiveView::Dm { .. }, LeftTab::Friends)
        ) && self.active_stream_mode() != Some(crate::ui::stream_view::StreamMode::Fullscreen)
    }

    pub(in crate::ui) fn column_folded(&self) -> bool {
        self.store.column_hidden && self.column_foldable()
    }

    pub(in crate::ui) fn can_transfer_owner_to(&self, member_id: &str) -> bool {
        self.place_caps().transfer_server
            && self.me.as_deref() != Some(member_id)
            && self.members.get(member_id).is_some_and(|m| {
                !m.admin
                    && m.bot != Some(true)
                    && m.left != Some(true)
                    && m.banned != Some(true)
                    && m.player == Some(true)
            })
    }

    /// « Transférer la propriété » from someone's menu: their line in the settings, where it is confirmed.
    pub fn request_transfer_owner(&mut self, member_id: &str, cx: &mut Context<Self>) {
        if !self.can_transfer_owner_to(member_id) {
            return;
        }
        self.open_member_settings(member_id, cx);
        self.server_opt_transfer_armed = true;
    }

    pub fn confirm_transfer_owner(&mut self, member_id: &str, cx: &mut Context<Self>) {
        self.server_opt_transfer_armed = false;
        self.server_opt_member = None;
        cx.notify();
        if !self.can_transfer_owner_to(member_id) {
            return;
        }
        self.send_server_raw(ClientMessage::Moderate {
            op: "transfer".into(),
            member: member_id.to_string(),
            note: None,
        });
    }

    pub fn open_create_room(&mut self, cx: &mut Context<Self>) {
        if self.is_self_guest() {
            return;
        }
        self.show_room_window(RoomDraft::default(), "", cx);
    }

    /// « Nouveau salon », always on what is given: a name, a topic or a choice left in a cancelled one never comes back.
    pub(super) fn show_room_window(&mut self, draft: RoomDraft, name: &str, cx: &mut Context<Self>) {
        self.room_draft = draft;
        self.room_name_input.update(cx, |s, cx| s.emplace(name, cx));
        self.room_topic_input.update(cx, |s, cx| s.emplace("", cx));
        self.active_modal = Some(ModalKind::CreateRoom);
        self.pending_focus = Some(self.room_name_input.focus_handle(cx));
        cx.notify();
    }

    pub fn open_create_room_kind(&mut self, text_only: bool, cx: &mut Context<Self>) {
        self.open_create_room_in_category(None, text_only, cx);
    }

    pub fn open_create_room_in_category(&mut self, category_id: Option<String>, text_only: bool, cx: &mut Context<Self>) {
        if self.is_self_guest() {
            return;
        }
        let kind = if text_only && self.can_create_text_channel() { RoomKind::Text } else { RoomKind::Voice };
        self.show_room_window(RoomDraft { kind, category: category_id, ..RoomDraft::default() }, "", cx);
    }

    /// What a room is called when one types nothing.
    pub(in crate::ui) fn default_room_name(&self) -> String {
        quick_voice_room_name(&self.display_name(), self.store.lang == Lang::Fr)
    }

    /// One-click room starter from the Home feed (reuses an empty room of the same name or creates a new one).
    pub fn create_quick_room(&mut self, name: &str, topic: Option<&str>, cx: &mut Context<Self>) {
        if self.is_self_guest() {
            return;
        }
        let trimmed = name.trim();
        if trimmed.is_empty() {
            self.open_create_room(cx);
            return;
        }
        self.audio_shared
            .push_telemetry("feat_quick_launch", "starter".to_string());
        if let Some(existing) = self
            .voice_channels()
            .into_iter()
            .find(|c| c.name.eq_ignore_ascii_case(trimmed))
        {
            let id = existing.id.clone();
            self.join_voice(&id);
            cx.notify();
            return;
        }
        self.remember_room_topic(trimmed, false, topic.unwrap_or(""));
        let _ = self.net_cmd_tx.send(NetCommand::CreateRoom {
            ephemeral: false,
            name: trimmed.to_string(),
            closed: false,
            text_only: false,
            category_id: None,
        });
        cx.notify();
    }

    pub fn submit_create_room(&mut self, cx: &mut Context<Self>) {
        if self.active_modal != Some(ModalKind::CreateRoom) {
            return;
        }
        let name = self.room_name_input.read(cx).as_str().trim().to_string();
        let draft = self.room_draft.clone();
        if draft.kind == RoomKind::Category {
            if name.is_empty() {
                return;
            }
            match draft.renaming {
                Some(id) => self.rename_category(id, name),
                None => self.create_category(name),
            }
            self.active_modal = None;
            cx.notify();
            return;
        }
        let name = if name.is_empty() { self.default_room_name() } else { name };
        let topic = self.room_topic_input.read(cx).as_str().trim().to_string();
        let text_only = draft.kind == RoomKind::Text && self.can_create_text_channel();
        // One deleted meanwhile holds nothing.
        let category_id = draft.category.filter(|id| self.categories.iter().any(|c| &c.id == id));
        if text_only {
            self.send_telemetry("feat_text_channel_create", "modal".to_string());
        }
        self.remember_room_topic(&name, text_only, &topic);
        let _ = self.net_cmd_tx.send(if draft.encrypted && text_only {
            NetCommand::CreateEncryptedChannel { name, category_id }
        } else {
            NetCommand::CreateRoom { ephemeral: false, name, closed: false, text_only, category_id }
        });
        self.active_modal = None;
        cx.notify();
    }

    /// Keeps a topic typed for a room about to be created on the place we look at, with the rooms there now, so it is
    /// sent once the server lists the new room (`send_pending_room_topics`).
    fn remember_room_topic(&mut self, name: &str, text_only: bool, topic: &str) {
        let topic = topic.trim();
        if topic.is_empty() {
            return;
        }
        self.pending_room_topics.push(PendingRoomTopic {
            conn_id: self.active_conn_id,
            name: crate::protocol::clean_name(name),
            kind: if text_only { "text" } else { "voice" },
            topic: topic.to_string(),
            known_ids: self.channels.iter().map(|c| c.id.clone()).collect(),
            at: Instant::now(),
        });
    }

    /// The place we look at listed its rooms: a room just created here gets the topic typed for it, on this same
    /// connection; a topic that waited 30 s is let go.
    pub(in crate::ui) fn send_pending_room_topics(&mut self) {
        let now = Instant::now();
        for pending in std::mem::take(&mut self.pending_room_topics) {
            match room_topic_step(&pending, self.active_conn_id, &self.channels, now) {
                RoomTopicStep::Send(channel) => {
                    let _ = self.net_cmd_tx.send(NetCommand::SetTopic { channel, topic: pending.topic });
                }
                RoomTopicStep::Wait => self.pending_room_topics.push(pending),
                RoomTopicStep::Forget => {}
            }
        }
    }

    /// The server refused something here: the room asked for may not come, and a later one of the same name is not it.
    pub(in crate::ui) fn forget_room_topics(&mut self) {
        let here = self.active_conn_id;
        self.pending_room_topics.retain(|p| p.conn_id != here);
    }

    pub fn save_room_topic(&mut self, ch_id: &str, cx: &mut Context<Self>) {
        let topic = self.topic_edit_input.read(cx).as_str().trim().to_string();
        let _ = self.net_cmd_tx.send(NetCommand::SetTopic {
            channel: ch_id.to_string(),
            topic,
        });
        self.editing_topic = false;
    }
}
