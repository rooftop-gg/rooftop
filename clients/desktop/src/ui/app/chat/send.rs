//! Sending: long texts, GIFs, reactions, polls. What is written leaves by way of `outbox.rs`.
use super::outbox::outbox_file;
use crate::outbox::Draft;
use crate::ui::*;

impl RooftopApp {
    /// « Envoyer en fichier texte »: the words, whole, as `message.txt` in the same send.
    pub fn send_long_as_text_file(&mut self, target: &str, is_dm: bool, cx: &mut Context<Self>) {
        let text = self.chat_input.read(cx).as_str().to_string();
        let Some(key) = self.active_thread_draft_key() else { return };
        if text.trim().is_empty() {
            return;
        }
        if self.staged_for.as_deref() != Some(key.as_str()) {
            self.staged_files.clear();
        }
        let bytes = text.into_bytes();
        let id = self.alloc_staged_ids(1);
        self.staged_files.push(StagedAttachment {
            id,
            name: "message.txt".to_string(),
            mime: "text/plain",
            size: bytes.len() as u64,
            bytes: Arc::new(bytes),
            disk_path: None,
            is_image: false,
            is_video: false,
            thumb: None,
            width: 0,
            height: 0,
            duration_sec: None,
            spoiler: false,
            alt: None,
            hd: false,
            orig_bytes: None,
            orig_name: None,
            orig_mime: None,
            orig_size: 0,
        });
        self.staged_for = Some(key);
        self.chat_input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        self.send_active_chat(target, is_dm, cx);
    }

    /// `/delete N` in a room's text: sent when one may manage its messages, else said in a toast.
    pub(in crate::ui) fn run_delete_command(&mut self, room: &str, count: u32) {
        let w = Words::new(self.store.lang);
        let text_ch = self
            .text_channel_for_room(room)
            .and_then(|id| self.channels.iter().find(|c| c.id == id).cloned());
        if count == 0 {
            self.push_toast(w.t(
                "Écris /delete suivi d’un nombre de 1 à 100.",
                "Type /delete and a number from 1 to 100.",
            ));
        } else if let Some(ch) = text_ch.filter(|ch| self.may_purge_in_room(ch)) {
            self.send_server_raw(ClientMessage::Purge { channel: ch.id, count });
        } else {
            self.push_toast(w.t(
                "Tu ne peux pas effacer de messages ici.",
                "You cannot delete messages here.",
            ));
        }
    }

    pub fn send_active_chat(&mut self, target: &str, is_dm: bool, cx: &mut Context<Self>) {
        let text = self.chat_input.read(cx).as_str().trim().to_string();
        let key = self.active_thread_draft_key();
        // Files still being read are part of what is sent: Enter never overtakes a picture just pasted.
        let reading: Vec<u64> =
            self.files_adding.iter().filter(|(ticket, of)| Some(of) == key.as_ref() && !self.outbox.reads(*ticket)).map(|(ticket, _)| *ticket).collect();
        let has_staged = self.has_active_staged_files() || !reading.is_empty();
        if text.is_empty() && !has_staged {
            return;
        }
        // Too long to go as words: the bar over the field says so, and the field keeps every word.
        if text.encode_utf16().count() > crate::protocol::MESSAGE_MAX {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Trop long : envoie-le en fichier texte.",
                "Too long: send it as a text file.",
            ));
            cx.notify();
            return;
        }
        // Parity with web: `/topic` slash command in rooms.
        if !has_staged && !is_dm {
            if let Some(next_topic) = parse_topic_command(&text) {
                if let Some(ch) = self.channels.iter().find(|c| c.id == target).cloned() {
                    if self.may_edit_room(&ch) {
                        self.send_server_raw(ClientMessage::Topic {
                            channel: ch.id,
                            topic: next_topic,
                        });
                    }
                }
                self.chat_input.update(cx, |s, cx| {
                    s.emplace("", cx);
                    s.move_to(0, cx);
                });
                if let Some(ref k) = self.active_draft_key {
                    if self.chat_drafts.remove(k).is_some() {
                        self.persist_chat_drafts();
                    }
                }
                self.mention_index = 0;
                self.mention_dismissed_at = None;
                self.channel_dismissed_at = None;
                self.emoji_dismissed_at = None;
                cx.notify();
                return;
            }
        }
        // `/delete N` (`shared/protocol/messages.ts` parseDeleteCommand): the room text's last N messages, for whoever may
        // manage messages there; the server checks it again.
        if !has_staged && !is_dm {
            if let Some(count) = parse_delete_command(&text) {
                self.run_delete_command(target, count);
                self.chat_input.update(cx, |s, cx| {
                    s.emplace("", cx);
                    s.move_to(0, cx);
                });
                if let Some(ref k) = self.active_draft_key {
                    if self.chat_drafts.remove(k).is_some() {
                        self.persist_chat_drafts();
                    }
                }
                cx.notify();
                return;
            }
        }
        let (out_text, out_persona) = self.prepare_outgoing_message(&text, is_dm);
        if has_staged {
            // Nowhere to write it: the draft and the files stay.
            let dest = if is_dm { Some(target.to_string()) } else { self.text_channel_for_room(target) };
            let Some(dest) = dest else { return };
            let (link, token) = (self.outbox_link(is_dm), if is_dm { &self.home_upload_token } else { &self.server_upload_token });
            if link.up && token.is_none() {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t("Upload indisponible sur cette session.", "Uploads unavailable on this session."));
                cx.notify();
                return;
            }
            let files = if self.has_active_staged_files() { std::mem::take(&mut self.staged_files) } else { Vec::new() };
            let files = files.into_iter().map(outbox_file).collect();
            self.staged_for = None;
            let reply = self.reply_to.take().map(|(id, _, _)| id);
            let quiet = self.reply_quiet.take().unwrap_or(false);
            let draft = self.outbox_draft(is_dm, &dest, &out_text, reply, quiet, out_persona);
            self.queue_draft(Draft { files, reading, ..draft });
            self.chat_input.update(cx, |s, cx| {
                s.emplace("", cx);
                s.move_to(0, cx);
            });
            if let Some(ref k) = self.active_draft_key
                && self.chat_drafts.remove(k).is_some()
            {
                self.persist_chat_drafts();
            }
            self.pin_chat_to_bottom();
            self.auto_focus_chat = true;
            cx.notify();
            return;
        }
        // Nowhere to write it: the words stay in the field.
        let dest = if is_dm { Some(target.to_string()) } else { self.text_channel_for_room(target) };
        let Some(dest) = dest else { return };
        let reply_id = self.reply_to.take().map(|(id, _, _)| id);
        let quiet = self.reply_quiet.take().unwrap_or(false);
        self.say_words(is_dm, &dest, &text, reply_id, quiet);
        self.chat_input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        if let Some(ref k) = self.active_draft_key {
            if self.chat_drafts.remove(k).is_some() {
                self.persist_chat_drafts();
            }
        }
        self.pin_chat_to_bottom();
        self.auto_focus_chat = true;
        cx.notify();
    }

    /// Words to a room's text or a conversation named by the caller, as the composer sends them: no longer than a
    /// message may be, with the profile used (persona), by way of the outbox. False: too long, nothing sent.
    pub fn say_words(&mut self, is_dm: bool, dest: &str, text: &str, reply: Option<u64>, quiet: bool) -> bool {
        if text.encode_utf16().count() > crate::protocol::MESSAGE_MAX {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Trop long : envoie-le en fichier texte.", "Too long: send it as a text file."));
            return false;
        }
        let (out_text, out_persona) = self.prepare_outgoing_message(text, is_dm);
        self.queue_say(is_dm, dest, &out_text, reply, quiet, out_persona);
        true
    }

    /// The field over a fullscreen stream: its words go to the room's own text (the one shown over the picture), by
    /// the composer's way, never with the composer's files or reply.
    pub fn send_stream_text(&mut self, cx: &mut Context<Self>) {
        let ActiveView::Room { channel_id, .. } = self.active_view.clone() else { return };
        let Some(dest) = self.stream_text_channel(&channel_id) else { return };
        if !self.may_send_in(&channel_id) || !self.may_send_in(&dest) {
            return;
        }
        let text = self.stream_say_input.read(cx).as_str().trim().to_string();
        if text.is_empty() || !self.say_words(false, &dest, &text, None, false) {
            cx.notify();
            return;
        }
        self.stream_say_input.update(cx, |s, cx| {
            s.emplace("", cx);
            s.move_to(0, cx);
        });
        cx.notify();
    }

    pub fn send_gif_to_active_chat(&mut self, gif_text: &str) {
        if let Some(dock_id) = self.dm_dock_emoji_target.clone() {
            let (_, persona) = self.prepare_outgoing_message("", true);
            self.queue_say(true, &dock_id, gif_text, None, false, persona);
            self.dm_dock_pinned.insert(dock_id.clone());
            if let Some(s) = self.dm_dock_scrolls.get(&dock_id) {
                s.scroll_to_bottom();
            }
            self.audio_shared
                .push_telemetry("feat_gif", "dm".to_string());
            return;
        }
        let in_dm = matches!(self.active_view, ActiveView::Dm { .. });
        let (_, persona) = self.prepare_outgoing_message("", in_dm);
        match self.active_view.clone() {
            ActiveView::Room { channel_id, .. } => {
                if let Some(text_ch) = self.text_channel_for_room(&channel_id) {
                    self.queue_say(false, &text_ch, gif_text, None, false, persona);
                    self.audio_shared
                        .push_telemetry("feat_gif", "room".to_string());
                }
            }
            ActiveView::Dm { with } => {
                self.queue_say(true, &with, gif_text, None, false, persona);
                self.audio_shared
                    .push_telemetry("feat_gif", "dm".to_string());
            }
            _ => {}
        }
    }

    /// Words for a room's text or a conversation, by way of the outbox: shown « Envoi… » until the server writes them,
    /// sent again when the connection comes back (`outbox.rs`).
    pub fn queue_say(
        &mut self,
        is_dm: bool,
        target: &str,
        text: &str,
        reply: Option<u64>,
        quiet: bool,
        persona: Option<crate::profiles::MessagePersona>,
    ) {
        self.queue_say_with_files(is_dm, target, text, Vec::new(), reply, quiet, persona);
    }

    /// Route a `NetCommand` to the currently viewed server, or to the parked voice server when dispatching a parked event.
    pub(in crate::ui) fn send_net_cmd_for_current(&self, cmd: NetCommand) {
        let routed = if self.in_parked_voice_event {
            NetCommand::OnVoice(Box::new(cmd))
        } else {
            cmd
        };
        let _ = self.net_cmd_tx.send(routed);
    }

    pub fn insert_emoji_to_chat(&mut self, emoji: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.chat_input.update(cx, |s, cx| {
            gpui::EntityInputHandler::replace_text_in_range(s, None, emoji, window, cx);
        });
        self.auto_focus_chat = true;
    }

    pub fn react_room(&self, msg_id: u64, emoji: &str) {
        let _ = self.net_cmd_tx.send(NetCommand::React {
            message: msg_id,
            emoji: emoji.to_string(),
        });
    }

    pub fn react_dm(&self, with: &str, note_id: u64, emoji: &str) {
        let _ = self.home_cmd_tx.send(HomeCommand::React {
            with: with.to_string(),
            note: note_id,
            emoji: emoji.to_string(),
        });
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn open_picker_board(&mut self, tab: BoardTab, cx: &mut Context<Self>) {
        self.open_picker_board_at(tab, None, cx);
    }

    pub fn open_picker_board_at(
        &mut self,
        tab: BoardTab,
        anchor: Option<gpui::Point<gpui::Pixels>>,
        cx: &mut Context<Self>,
    ) {
        self.dm_dock_emoji_target = None;
        self.open_picker_board_inner(tab, anchor, cx);
    }

    /// Switch tabs inside an already-open picker without clearing its anchor or minichat target.
    pub fn switch_picker_board_tab(&mut self, tab: BoardTab, cx: &mut Context<Self>) {
        self.open_picker_board_inner(tab, self.picker_anchor, cx);
    }

    fn open_picker_board_inner(
        &mut self,
        tab: BoardTab,
        anchor: Option<gpui::Point<gpui::Pixels>>,
        cx: &mut Context<Self>,
    ) {
        const TRENDING_GIFS_CACHE_TTL: Duration = Duration::from_secs(600);
        let was_picker = matches!(self.active_modal, Some(ModalKind::PickerBoard(_)));
        let was_gifs = matches!(self.active_modal, Some(ModalKind::PickerBoard(BoardTab::Gifs)));
        if !was_picker {
            self.soundbox_opened_from_voice = false;
            self.modal_open_seq = self.modal_open_seq.wrapping_add(1);
        }
        self.picker_anchor = anchor;
        self.active_modal = Some(ModalKind::PickerBoard(tab));
        if tab == BoardTab::Soundbox {
            self.soundbox_search_input.update(cx, |s, cx| s.emplace("", cx));
        } else if tab == BoardTab::Emoji {
            self.emoji_active_cat = None;
            self.emoji_search_input.update(cx, |s, cx| s.emplace("", cx));
            self.pending_focus = Some(self.emoji_search_input.focus_handle(cx));
        } else if tab == BoardTab::Gifs {
            if !was_gifs {
                self.gif_input.update(cx, |s, cx| s.emplace("", cx));
                self.gif_results.clear();
                self.gif_loading = false;
            }
            self.pending_focus = Some(self.gif_input.focus_handle(cx));
            let q = self.gif_input.read(cx).as_str().trim().to_string();
            if q.is_empty() {
                let cache_key = format!("{}|{}", self.active_service_origin(), self.store.lang.code());
                if let Some((cached_key, fetched_at, cached)) = &self.trending_gifs_cache
                    && cached_key == &cache_key
                    && fetched_at.elapsed() < TRENDING_GIFS_CACHE_TTL
                    && !cached.is_empty()
                {
                    self.gif_results = cached.clone();
                    self.gif_loading = false;
                } else if !self.gif_loading {
                    self.search_gifs(cx);
                }
            } else if self.gif_results.is_empty() && !self.gif_loading {
                self.search_gifs(cx);
            }
        }
        // BoardTab::Emoji renders local Unicode + cached custom emojis instantaneously (zero network wait).
        cx.notify();
    }

    pub fn search_gifs(&mut self, cx: &mut Context<Self>) {
        const TRENDING_GIFS_CACHE_TTL: Duration = Duration::from_secs(600);
        // Cancel any pending debounce timer and advance the in-flight request generation.
        self.gif_search_seq = self.gif_search_seq.wrapping_add(1);
        self.gif_in_flight_seq = self.gif_in_flight_seq.wrapping_add(1);
        let req_seq = self.gif_in_flight_seq;
        let q = self.gif_input.read(cx).as_str().trim().to_string();
        let lang = self.store.lang.code().to_string();
        let service_origin = self.active_service_origin();
        let cache_key = format!("{service_origin}|{lang}");
        if q.is_empty()
            && let Some((cached_key, fetched_at, cached)) = &self.trending_gifs_cache
            && cached_key == &cache_key
            && fetched_at.elapsed() < TRENDING_GIFS_CACHE_TTL
            && !cached.is_empty()
        {
            self.gif_results = cached.clone();
            self.gif_loading = false;
            cx.notify();
            return;
        }
        self.gif_loading = true;
        cx.notify();
        let http = self.http.clone();
        let tx = self.async_tx.clone();
        tokio::spawn(async move {
            match http.search_gifs_on(&service_origin, &q, &lang).await {
                Ok(list) => {
                    let _ = tx.send(AsyncResult::GifsLoaded {
                        req_seq,
                        query: q,
                        lang: cache_key,
                        list,
                    });
                }
                Err(_) => {
                    let _ = tx.send(AsyncResult::GifsFailed { req_seq });
                }
            }
        });
    }
}
