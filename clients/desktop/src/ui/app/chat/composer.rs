//! Writing: drafts per conversation and thread, sending what is typed, the typing notice.
use crate::ui::*;

impl RooftopApp {
    pub fn typing_names_for(&self, key: &str) -> Vec<String> {
        let now = Instant::now();
        self.typing_peers
            .get(key)
            .map(|m| {
                let mut names: Vec<String> = m
                    .iter()
                    .filter(|(_, exp)| **exp > now)
                    .map(|(n, _)| n.clone())
                    .collect();
                names.sort();
                names
            })
            .unwrap_or_default()
    }

    pub(in crate::ui) fn record_recent_msg(&mut self, id: u64) {
        if self.recent_msg_ids.len() >= 32 {
            self.recent_msg_ids.clear();
        }
        self.recent_msg_ids.insert(id);
    }

    pub(in crate::ui) fn active_view_transition_key(&self) -> String {
        match &self.active_view {
            ActiveView::Door => "door".into(),
            ActiveView::Place => "place".into(),
            ActiveView::Settings => "settings".into(),
            ActiveView::Home => "home".into(),
            ActiveView::Discover => "discover".into(),
            ActiveView::Loot => "loot".into(),
            ActiveView::Room { channel_id, .. } => format!("room:{channel_id}"),
            ActiveView::Dm { with } => format!("dm:{with}"),
        }
    }

    pub(in crate::ui) fn active_thread_draft_key(&self) -> Option<String> {
        match &self.active_view {
            ActiveView::Dm { with } => Some(format!("dm:{with}")),
            ActiveView::Room { channel_id, .. } if self.may_write_room(channel_id) => {
                Some(format!("room:{channel_id}"))
            }
            _ => None,
        }
    }

    pub(in crate::ui) fn persist_chat_drafts(&mut self) {
        if self.store.ephemeral {
            return;
        }
        let capped = crate::store::cap_drafts(&self.chat_drafts);
        if self.store.drafts != capped {
            self.store.drafts = capped;
            self.store.save();
        }
    }

    pub(in crate::ui) fn flush_active_draft(&mut self, cx: &Context<Self>) {
        if let Some(key) = self.active_draft_key.clone().or_else(|| self.active_thread_draft_key()) {
            let txt = self.chat_input.read(cx).as_str().to_string();
            if txt.trim().is_empty() {
                self.chat_drafts.remove(&key);
            } else {
                self.chat_drafts.insert(key, txt);
            }
        }
        self.persist_chat_drafts();
    }

    /// Flushes the leaving thread's draft/reply, restores the destination thread's draft, and updates
    /// `active_draft_key` / `last_view_key`. Calling this immediately after a view switch (such as
    /// growing a floating mini-chat into Messages before starting an edit or reply) prevents the next
    /// render pass's `sync_thread_draft_and_focus` from wiping `editing_msg` or filing `reply_to` into
    /// the previous room's draft.
    pub(in crate::ui) fn commit_thread_view_switch(&mut self, cx: &mut Context<Self>) {
        let next_key = self.active_thread_draft_key();
        if next_key != self.active_draft_key {
            if let Some(prev_key) = self.active_draft_key.take() {
                let prev_txt = self.chat_input.read(cx).as_str().to_string();
                if prev_txt.trim().is_empty() {
                    self.chat_drafts.remove(&prev_key);
                } else {
                    self.chat_drafts.insert(prev_key.clone(), prev_txt);
                }
                if let Some(rep) = self.reply_to.take() {
                    self.reply_drafts.insert(prev_key, (rep, self.reply_quiet.take()));
                } else {
                    self.reply_quiet = None;
                    self.reply_drafts.remove(&prev_key);
                }
                self.persist_chat_drafts();
            } else {
                self.reply_to = None;
                self.reply_quiet = None;
            }
            if let Some(ref nk) = next_key {
                let restored = self.chat_drafts.get(nk).cloned().unwrap_or_default();
                let end = restored.len();
                self.chat_input.update(cx, |s, cx| {
                    s.emplace(&restored, cx);
                    s.move_to(end, cx);
                });
                if let Some((rep, quiet)) = self.reply_drafts.remove(nk) {
                    self.reply_to = Some(rep);
                    self.reply_quiet = quiet;
                }
                self.pin_chat_to_bottom();
                self.auto_focus_chat = true;
            }
            if self.staged_for != next_key {
                self.staged_files.clear();
                self.staged_for = None;
            }
            self.active_draft_key = next_key;
        }
        let view_key = self.active_view_transition_key();
        if view_key != self.last_view_key {
            self.msg_selection = None;
            self.editing_msg = None;
            self.msg_edit_rect.set(None);
            self.prev_msg_edit_rect = None;
            self.msg_edit_lines_bucket = 0;
            self.clear_hovered_msg();
            // The banner belongs to the text just opened (set as it opened); any other goes.
            let now_text = match &self.active_view {
                ActiveView::Room { channel_id, .. } => self.text_channel_for_room(channel_id),
                _ => None,
            };
            if self.new_banner.as_ref().is_some_and(|b| Some(&b.channel) != now_text.as_ref()) {
                self.new_banner = None;
                self.new_jump_pending = false;
            }
            // Clear the red "NOUVEAU / NEW" unread divider for the thread we are leaving.
            if let Some(prev_dm) = self.last_view_key.strip_prefix("dm:") {
                self.room_fresh_id.remove(&format!("dm:{prev_dm}"));
            } else if let Some(prev_room) = self.last_view_key.strip_prefix("room:").map(str::to_string) {
                let still_unread = self.room_has_new(&prev_room)
                    || self.room_mention_count(&prev_room) > 0
                    || self.is_manual_unread(&prev_room);
                if !still_unread {
                    self.room_fresh_id.remove(&prev_room);
                    if let Some(tc) = self.text_channel_for_room(&prev_room) {
                        self.room_fresh_id.remove(&tc);
                    }
                }
                self.clear_manual_unread_for(&prev_room);
            }
            self.last_view_key = view_key;
            self.view_switch_seq = self.view_switch_seq.wrapping_add(1);
            // Older lines asked for the thread left are no matter for this one.
            self.older_asked = None;
            self.older_anchor = None;
            self.recent_msg_ids.clear();
            if matches!(self.active_view, ActiveView::Dm { .. } | ActiveView::Room { .. }) {
                self.pin_chat_to_bottom();
            }
        }
    }

    pub(in crate::ui) fn sync_thread_draft_and_focus(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.active_view == ActiveView::Door {
            if self.last_door_step != Some(self.door_step) {
                self.last_door_step = Some(self.door_step);
                if self.active_modal.is_none() {
                    let fh = match self.door_step {
                        DoorStep::Email => self.email_input.focus_handle(cx),
                        DoorStep::Code => self.otp_input.focus_handle(cx),
                        DoorStep::Pseudo => self.name_input.focus_handle(cx),
                    };
                    self.pending_focus = Some(fh);
                }
            }
        } else {
            self.last_door_step = None;
        }
        self.commit_thread_view_switch(cx);
        let modal_open = self.active_modal.is_some();
        if modal_open && !self.last_modal_open {
            self.modal_open_seq = self.modal_open_seq.wrapping_add(1);
        } else if !modal_open && self.last_modal_open {
            // Its name field is gone: the keys go back to the app.
            if self.pending_focus.is_none() && self.room_name_input.focus_handle(cx).is_focused(window) {
                self.pending_focus = Some(self.root_focus.clone());
            }
        }
        // However it was left, nothing of what it showed stays behind.
        if !self.viewer_open() && !self.viewing.files.is_empty() {
            self.clear_viewer();
        }
        self.last_modal_open = modal_open;
        let overlays = self.overlays();
        if let Some(fh) = self.pending_focus.take() {
            window.focus(&fh, cx);
        } else if self.auto_focus_chat
            && overlays.type_anywhere_to_chat()
            && self.active_thread_draft_key().is_some()
        {
            self.auto_focus_chat = false;
            window.focus(&self.chat_input.focus_handle(cx), cx);
        } else if window.focused(cx).is_none() {
            window.focus(&self.root_focus, cx);
        }
        // Whatever put the composer in front (a click through, a view change after a call), the keys go
        // back to the window on top: never half a sentence in the feedback and the rest in the chat.
        let chat_focused = self.chat_input.focus_handle(cx).is_focused(window);
        if let Some(back) = overlays.reclaim(chat_focused) {
            let fh = match back {
                focus_gate::Reclaim::FeedbackText => self.feedback_input.focus_handle(cx),
                focus_gate::Reclaim::RateText => self.rate_input.focus_handle(cx),
                focus_gate::Reclaim::Root => self.root_focus.clone(),
            };
            window.focus(&fh, cx);
        }
        let mut scroll_animating = false;
        if self.chat_pinned_bottom && self.editing_msg.is_none() {
            self.chat_glide.cancel();
            self.chat_list.scroll_to_end();
        } else if !self.chat_pinned_bottom {
            let prev_below = self.chat_px_below();
            let stepped = self.chat_glide.step(&self.chat_list, self.chat_px_above(), prev_below);
            scroll_animating |= stepped;
            let next_below = self.chat_px_below();
            if stepped && next_below < prev_below && next_below <= 24.0 {
                self.chat_pinned_bottom = true;
                self.on_chat_pinned_changed(false);
            }
        }
        scroll_animating |= self.settings_smooth_scroll.step(&self.settings_scroll);
        // Keep pinned floating minichat windows snapped to the latest bottom across layout growth
        // (new replies, history load, embeds, invite cards) without fighting manual scroll-up.
        for dock_id in &self.dm_dock.open {
            if !self.dm_dock_pinned.contains(dock_id) {
                continue;
            }
            if let Some(s) = self.dm_dock_scrolls.get(dock_id) {
                let max_y = f32::from(s.max_offset().y).max(0.0);
                let cur_top = (-f32::from(s.offset().y)).max(0.0);
                let prev_max = self.dm_dock_scroll_max.insert(dock_id.clone(), max_y);
                let grew = prev_max.is_none_or(|p| (max_y - p).abs() > 0.5);
                if grew || (max_y - cur_top) > 1.0 {
                    s.scroll_to_bottom();
                    if grew {
                        scroll_animating = true;
                    }
                }
            }
        }
        if scroll_animating {
            let ent = cx.entity().downgrade();
            window.on_next_frame(move |_, cx| {
                let _ = ent.update(cx, |_, cx| cx.notify());
            });
        }
    }

    pub fn handle_submit_input(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(modal) = self.active_modal.clone() {
            match modal {
                ModalKind::AddSpace | ModalKind::FirstLaunchChoice => {
                    if self.space_name_input.focus_handle(cx).is_focused(window) {
                        self.submit_create_space(cx);
                    } else if self.space_invite_input.focus_handle(cx).is_focused(window) {
                        self.submit_join_space(cx);
                    } else if self.selfhost_password_input.focus_handle(cx).is_focused(window)
                        || self.selfhost_email_input.focus_handle(cx).is_focused(window)
                        || self.selfhost_account_pw_input.focus_handle(cx).is_focused(window)
                        || self.selfhost_otp_input.focus_handle(cx).is_focused(window)
                        || self.selfhost_handle_input.focus_handle(cx).is_focused(window)
                    {
                        self.submit_selfhost_password(cx);
                    }
                }
                ModalKind::CreateRoom => self.submit_create_room(cx),
                ModalKind::SpaceFolder { .. } => {
                    self.submit_space_folder_settings(cx);
                }
                ModalKind::PickerBoard(BoardTab::Gifs) => {
                    self.search_gifs(cx);
                }
                ModalKind::PickerBoard(BoardTab::Emoji) => {
                    if self.emoji_search_input.focus_handle(cx).is_focused(window) {
                        self.pick_first_matching_emoji(window, cx);
                    }
                }
                ModalKind::Feedback => {
                    self.submit_feedback(cx);
                }
                ModalKind::RoomSettings { channel, .. } => {
                    if self.room_cfg_name_input.focus_handle(cx).is_focused(window)
                        || self.room_cfg_topic_input.focus_handle(cx).is_focused(window)
                    {
                        self.save_room_settings(&channel, cx);
                    }
                }
                ModalKind::ServerOptions => {
                    let typing = [&self.edit_member_name_input, &self.edit_member_mood_input].iter().any(|i| i.focus_handle(cx).is_focused(window));
                    if let Some(member_id) = self.server_opt_member.clone().filter(|_| typing) {
                        self.submit_edit_member(&member_id, cx);
                        return;
                    }
                    if self.ban_note_input.focus_handle(cx).is_focused(window) {
                        if let Some(member_id) = self.editing_ban_note_member.take() {
                            let note = self.ban_note_input.read(cx).as_str().trim().to_string();
                            self.send_server_raw(ClientMessage::Moderate {
                                op: "ban-note".into(),
                                member: member_id,
                                note: Some(note),
                            });
                            cx.notify();
                        }
                    }
                }
                _ => {}
            }
            return;
        }

        if self.active_view == ActiveView::Door {
            match self.door_step {
                DoorStep::Email => self.submit_email_otp(cx),
                DoorStep::Code => self.submit_verify_otp(cx),
                DoorStep::Pseudo => self.submit_choose_pseudo(cx),
            }
            return;
        }

        if self.dm_dock_send_focused(window, cx) {
            cx.notify();
            return;
        }
        if self.stream_say_input.focus_handle(cx).is_focused(window) {
            self.send_stream_text(cx);
            return;
        }
        if self.rate_card.is_some() && self.rate_input.focus_handle(cx).is_focused(window) {
            self.rate_send(cx);
            cx.notify();
            return;
        }
        // Enter in the switcher takes its first choice; in the search, the first result.
        if self.switcher_open && self.switcher_input.focus_handle(cx).is_focused(window) {
            if let Some(first) = self.switcher_choices(cx).into_iter().next() {
                self.take_switch_choice(first, cx);
            }
            cx.notify();
            return;
        }
        if self.msg_search_open && self.msg_search_input.focus_handle(cx).is_focused(window) {
            self.submit_msg_search(cx);
            cx.notify();
            return;
        }

        // The Status menu's mood field first
        if self.open_menu.is_some() && self.mood_input.focus_handle(cx).is_focused(window) {
            self.save_mood(cx);
            self.close_menu();
            cx.notify();
            return;
        }
        if let Some(kind) = self.open_menu.as_ref().map(|m| m.kind.clone()) {
            if matches!(
                kind,
                menu::MenuKind::TranslateLang | menu::MenuKind::DraftTranslateLang
            ) && self
                .translate_lang_search_input
                .focus_handle(cx)
                .is_focused(window)
            {
                let query = self.translate_lang_search_input.read(cx).as_str().to_string();
                if let Some(first) = crate::translate::filter_translate_langs(&query).into_iter().next() {
                    match kind {
                        menu::MenuKind::TranslateLang => {
                            self.set_translate_target(Some(first.code.to_string()));
                            self.close_menu();
                        }
                        menu::MenuKind::DraftTranslateLang => {
                            if let Some(scope) = self.active_translate_scope() {
                                self.set_draft_translate_lang(&scope, Some(first.code));
                            }
                            self.close_menu();
                            self.request_translate_draft(Some(first.code), cx);
                        }
                        _ => {}
                    }
                    cx.notify();
                }
                return;
            }
        }

        // Exact focused inline input dispatch
        if self.describing_a_file(window, cx) {
            self.focus_chat_input(window, cx);
            cx.notify();
            return;
        }
        if self.mood_input.focus_handle(cx).is_focused(window) {
            self.save_mood(cx);
            cx.notify();
            return;
        }
        if self.name_input.focus_handle(cx).is_focused(window) {
            self.save_account_handle(cx);
            cx.notify();
            return;
        }
        if self.prof_alt_name_input.focus_handle(cx).is_focused(window) {
            self.save_editing_profile_name(cx);
            cx.notify();
            return;
        }
        if self.prof_alt_mood_input.focus_handle(cx).is_focused(window) {
            self.save_editing_profile_fields(cx);
            cx.notify();
            return;
        }
        if self.device_rename_input.focus_handle(cx).is_focused(window) {
            self.submit_rename_device(cx);
            return;
        }
        if self.pair_code_input.focus_handle(cx).is_focused(window) {
            self.check_agent_pair_code(cx);
            return;
        }
        if self.group_renaming.is_some() && self.group_rename_input.focus_handle(cx).is_focused(window) {
            self.commit_group_rename(cx);
            return;
        }
        if self.friend_add_input.focus_handle(cx).is_focused(window) {
            self.submit_add_friend(cx);
            cx.notify();
            return;
        }
        if self.active_view == ActiveView::Discover
            && self.directory_input.focus_handle(cx).is_focused(window)
        {
            self.load_directory(cx);
            return;
        }
        if self.editing_msg.is_some() && self.msg_edit_input.focus_handle(cx).is_focused(window) {
            if self.complete_chat_mention(window, cx) {
                return;
            }
            self.save_msg_edit(cx);
            cx.notify();
            return;
        }
        if self.watch_url_input.focus_handle(cx).is_focused(window) {
            if let ActiveView::Room { channel_id, .. } = self.active_view.clone() {
                let raw = self.watch_url_input.read(cx).as_str().trim().to_string();
                self.submit_watch_input(channel_id, raw, true, true, cx);
                cx.notify();
                return;
            }
        }
        if self.topic_edit_input.focus_handle(cx).is_focused(window) {
            if let ActiveView::Room { channel_id, .. } = self.active_view.clone() {
                self.save_room_topic(&channel_id, cx);
                cx.notify();
                return;
            }
        }
        if self.hall_friend_search_input.focus_handle(cx).is_focused(window)
            || self.soundbox_search_input.focus_handle(cx).is_focused(window)
            || self.emoji_search_input.focus_handle(cx).is_focused(window)
        {
            return;
        }

        if self.chat_input.focus_handle(cx).is_focused(window)
            && self.complete_chat_mention(window, cx)
        {
            return;
        }

        match self.active_view.clone() {
            ActiveView::Room { channel_id, .. } if self.may_send_in(&channel_id) => {
                self.send_active_chat(&channel_id, false, cx);
            }
            ActiveView::Dm { with } => {
                self.send_active_chat(&with, true, cx);
            }
            _ => {}
        }
    }

    pub fn notify_typing(&mut self) {
        let now = Instant::now();
        if let Some(prev) = self.last_typing_sent {
            if now.duration_since(prev) < Duration::from_millis(2500) {
                return;
            }
        }
        self.last_typing_sent = Some(now);
        match self.active_view.clone() {
            ActiveView::Dm { with } => {
                let _ = self.home_cmd_tx.send(HomeCommand::Typing(with));
            }
            ActiveView::Room { channel_id, .. } => {
                if let Some(text_ch) = self.text_channel_for_room(&channel_id) {
                    let _ = self.net_cmd_tx.send(NetCommand::SendRaw(ClientMessage::Typing {
                        channel: text_ch,
                    }));
                }
            }
            _ => {}
        }
    }
}
