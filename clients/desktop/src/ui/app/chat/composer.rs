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
            ActiveView::Room { channel_id, .. } => format!(
                "room:{}:{channel_id}",
                super::scroll::normalize_server_scroll_key(&self.active_server_url)
            ),
            ActiveView::Dm { with } => format!("dm:{with}"),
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

    /// What is being written everywhere joins the drafts kept: the thread on screen, and each bubble.
    pub(in crate::ui) fn drafts_now(&self, cx: &App) -> HashMap<String, String> {
        let mut drafts = self.chat_drafts.clone();
        let main = self.active_draft_key.clone().or_else(|| self.thread_key_at(&At::Main));
        let bubbles = self.dock_writing.iter().map(|(id, wr)| (format!("dm:{id}"), wr));
        for (key, wr) in main.map(|key| (key, &self.writing)).into_iter().chain(bubbles) {
            let text = wr.input.read(cx).as_str();
            if text.trim().is_empty() {
                drafts.remove(&key);
            } else {
                drafts.insert(key, text.to_string());
            }
        }
        drafts
    }

    pub(in crate::ui) fn flush_active_draft(&mut self, cx: &Context<Self>) {
        self.chat_drafts = self.drafts_now(cx);
        self.persist_chat_drafts();
    }

    /// What was written in a thread one leaves waits for it: its words and the reply it answers.
    pub(in crate::ui) fn keep_draft(&mut self, key: String, text: String, reply: Option<(u64, String, String)>, quiet: Option<bool>) {
        if text.trim().is_empty() {
            self.chat_drafts.remove(&key);
        } else {
            self.chat_drafts.insert(key.clone(), text);
        }
        match reply {
            Some(line) => self.reply_drafts.insert(key, (line, quiet)),
            None => self.reply_drafts.remove(&key),
        };
        self.persist_chat_drafts();
    }

    /// The words sent are no draft any more.
    pub(in crate::ui) fn forget_draft(&mut self, at: &At) {
        let key = match at {
            At::Main => self.active_draft_key.clone(),
            At::Dock(id) => Some(format!("dm:{id}")),
        };
        if key.is_some_and(|k| self.chat_drafts.remove(&k).is_some()) {
            self.persist_chat_drafts();
        }
    }

    /// Flushes the leaving thread's draft/reply, restores the destination thread's, and updates `active_draft_key` /
    /// `last_view_key`. A conversation that had a bubble comes with all that was being written in it: words, reply,
    /// files, the message being changed; the bubble goes.
    pub(in crate::ui) fn commit_thread_view_switch(&mut self, cx: &mut Context<Self>) {
        self.leave_voice_note_if_moved(cx);
        if self.board_left_behind() {
            self.close_picker_board();
        }
        let next_key = self.thread_key_at(&At::Main);
        let mut carried = None;
        if next_key != self.active_draft_key {
            if let Some(prev_key) = self.active_draft_key.take() {
                let text = self.writing.input.read(cx).as_str().to_string();
                let (reply, quiet) = (self.writing.reply_to.take(), self.writing.reply_quiet.take());
                self.keep_draft(prev_key, text, reply, quiet);
            } else {
                self.writing.reply_to = None;
                self.writing.reply_quiet = None;
            }
            self.writing.translating = None;
            if self.writing.staged_for != next_key {
                self.writing.clear_staged();
            }
            if let Some(ref nk) = next_key {
                if let ActiveView::Dm { with } = self.active_view.clone() {
                    carried = self.dm_dock_take(&with, cx);
                }
                let restored = match &carried {
                    Some(wr) => wr.input.read(cx).as_str().to_string(),
                    None => self.chat_drafts.get(nk).cloned().unwrap_or_default(),
                };
                self.writing.set_field(&restored, cx);
                if let Some((rep, quiet)) = self.reply_drafts.remove(nk) {
                    self.writing.reply_to = Some(rep);
                    self.writing.reply_quiet = quiet;
                }
                if let Some(wr) = carried.as_mut() {
                    self.writing.reply_to = wr.reply_to.take();
                    self.writing.reply_quiet = wr.reply_quiet.take();
                    self.writing.staged_files = std::mem::take(&mut wr.staged_files);
                    self.writing.staged_open = wr.staged_open.take();
                    self.writing.staged_for = wr.staged_for.take();
                    self.writing.translating = wr.translating.take();
                }
                self.auto_focus_chat = Some(At::Main);
            }
            self.active_draft_key = next_key;
        }
        let view_key = self.active_view_transition_key();
        if view_key != self.last_view_key {
            self.chat_glide.cancel();
            self.settings_smooth_scroll.cancel();
            self.reset_all_scrollbar_interactions();
            self.msg_selection = None;
            self.writing.forget_edit();
            if let Some((wr, edit)) = carried.as_mut().and_then(|wr| wr.editing.take().map(|edit| (wr, edit))) {
                let words = wr.edit_input.read(cx).as_str().to_string();
                self.start_msg_edit(&At::Main, edit.is_dm, edit.target, edit.id, &words, cx);
            }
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
            } else if let Some(prev_room_rest) = self.last_view_key.strip_prefix("room:") {
                let prev_room = prev_room_rest
                    .rsplit_once(':')
                    .map(|(_, ch)| ch)
                    .unwrap_or(prev_room_rest)
                    .to_string();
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
            self.touched = At::Main;
            self.view_switch_seq = self.view_switch_seq.wrapping_add(1);
            // Older lines asked for the thread left are no matter for this one.
            self.older_asked = None;
            self.older_anchor = None;
            self.recent_msg_ids.clear();
            // Single-writer viewport transition: preserve outgoing scroll safely and restore or
            // pin the destination thread without ever clobbering an active jump or saved scroll-up.
            match self.active_view.clone() {
                ActiveView::Dm { with } => {
                    self.switch_dm_info_scroll(&with);
                    let conv = self.chat_conv_key(true, &with);
                    let jump_active = self.has_active_jump_for(&with);
                    let restoring_this = self
                        .chat_scroll_restore
                        .as_ref()
                        .is_some_and(|r| r.conv == conv);
                    if !jump_active && !restoring_this {
                        self.restore_or_pin_chat_scroll(&conv);
                    }
                }
                ActiveView::Room { channel_id, .. } => {
                    let conv = self.room_chat_conv_key(&channel_id);
                    let text_ch = self
                        .text_channel_for_room(&channel_id)
                        .unwrap_or_else(|| channel_id.clone());
                    let jump_active = self.has_active_jump_for(&text_ch)
                        || self.has_active_jump_for(&channel_id);
                    let restoring_this = self
                        .chat_scroll_restore
                        .as_ref()
                        .is_some_and(|r| r.conv == conv);
                    if !jump_active && !restoring_this && !self.new_jump_pending {
                        self.restore_or_pin_chat_scroll(&conv);
                    }
                }
                _ => {
                    self.detach_chat_scroll_for_navigation();
                }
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
        // Folded or closed before it took the keyboard: it does not take it when it opens again.
        if self.auto_focus_chat.as_ref().is_some_and(|at| !self.is_shown(at)) {
            self.auto_focus_chat = None;
        }
        if let Some(fh) = self.pending_focus.take() {
            window.focus(&fh, cx);
        } else if let Some(input) = self
            .auto_focus_chat
            .as_ref()
            .filter(|at| overlays.type_anywhere_to_chat() && self.thread_key_at(at).is_some())
            .and_then(|at| self.writing_at(at))
            .map(|wr| wr.input.clone())
        {
            self.auto_focus_chat = None;
            window.focus(&input.focus_handle(cx), cx);
        } else if window.focused(cx).is_none() || self.is_folded_field_focused(window, cx) {
            window.focus(&self.root_focus, cx);
        }
        // Whatever put the composer in front (a click through, a view change after a call), the keys go
        // back to the window on top: never half a sentence in the feedback and the rest in the chat.
        let chat_focused = self
            .focused_at(window, cx)
            .and_then(|at| self.writing_at(&at))
            .is_some_and(|wr| wr.input.focus_handle(cx).is_focused(window));
        if let Some(back) = overlays.reclaim(chat_focused) {
            let fh = match back {
                focus_gate::Reclaim::FeedbackText => self.feedback_input.focus_handle(cx),
                focus_gate::Reclaim::RateText => self.rate_input.focus_handle(cx),
                focus_gate::Reclaim::Root => self.root_focus.clone(),
            };
            window.focus(&fh, cx);
        }
        let mut scroll_animating = false;
        let viewing_chat = matches!(self.active_view, ActiveView::Room { .. } | ActiveView::Dm { .. });
        if viewing_chat {
            if self.chat_pinned_bottom && self.writing.editing.is_none() {
                self.chat_glide.cancel();
                // ListAlignment::Bottom already stays tail-anchored when `logical_scroll_top` is
                // at/past the last item; only resnap if an external layout delta drifted off bottom.
                let item_count = self.chat_list.item_count();
                if item_count > 0
                    && self.chat_list.logical_scroll_top().item_ix < item_count
                    && self.chat_px_below() > 1.0
                {
                    self.chat_list.scroll_to_reveal_item(item_count - 1);
                }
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
        } else {
            self.chat_glide.cancel();
        }
        if self.active_view == ActiveView::Settings {
            scroll_animating |= self.settings_smooth_scroll.step(&self.settings_scroll);
        } else {
            self.settings_smooth_scroll.cancel();
        }
        scroll_animating |= self.dm_dock_follow();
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
                menu::MenuKind::TranslateLang | menu::MenuKind::DraftTranslateLang(_)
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
                        menu::MenuKind::DraftTranslateLang(at) => {
                            if let Some(scope) = self.thread_key_at(&at) {
                                self.set_draft_translate_lang(&scope, Some(first.code));
                            }
                            self.close_menu();
                            self.request_translate_draft(&at, Some(first.code), cx);
                        }
                        _ => {}
                    }
                    cx.notify();
                }
                return;
            }
        }

        // Exact focused inline input dispatch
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

        // What is written leaves from its own bar: Enter in any other field sends nothing.
        let Some(at) = self.focused_at(window, cx) else { return };
        if self.describing_a_file(&at, window, cx) {
            self.focus_chat_input(&at, window, cx);
            cx.notify();
            return;
        }
        if self.writing_at(&at).is_some_and(|wr| wr.is_editing_focused(window, cx)) {
            if self.complete_chat_mention(&at, window, cx) {
                return;
            }
            self.save_msg_edit(&at, cx);
            cx.notify();
            return;
        }
        if self.writing_at(&at).is_some_and(|wr| wr.input.focus_handle(cx).is_focused(window))
            && !self.complete_chat_mention(&at, window, cx)
        {
            self.send_from_bar(&at, cx);
        }
    }

    /// Enter in the bar there, or with no field focused and files waiting in it.
    pub(in crate::ui) fn send_from_bar(&mut self, at: &At, cx: &mut Context<Self>) {
        if self.target_at(at).is_some_and(|(is_dm, room)| is_dm || self.may_send_in(&room)) {
            self.send_chat(at, cx);
        }
    }

    pub fn notify_typing(&mut self, at: &At) {
        let now = Instant::now();
        let Some(wr) = self.writing_at_mut(at) else { return };
        if wr.last_typing_sent.is_some_and(|prev| now.duration_since(prev) < Duration::from_millis(2500)) {
            return;
        }
        wr.last_typing_sent = Some(now);
        match self.view_at(at) {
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
