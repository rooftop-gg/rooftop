//! Sending: long texts, GIFs, reactions, polls. What is written leaves by way of `outbox.rs`.
use super::outbox::outbox_file;
use crate::outbox::Draft;
use crate::ui::*;

impl RooftopApp {
    /// « Envoyer en fichier texte »: the words, whole, as `message.txt` in the same send.
    pub fn send_long_as_text_file(&mut self, at: &At, cx: &mut Context<Self>) {
        let Some(input) = self.writing_at(at).map(|wr| wr.input.clone()) else { return };
        let text = input.read(cx).as_str().to_string();
        if self.thread_key_at(at).is_none() || text.trim().is_empty() {
            return;
        }
        let bytes = text.into_bytes();
        let id = self.alloc_staged_ids(1);
        self.stage_file(at, StagedAttachment {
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
        input.update(cx, |s, cx| s.emplace("", cx));
        self.send_chat(at, cx);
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

    /// Sends what is written there, words and files, to whom it is written.
    pub fn send_chat(&mut self, at: &At, cx: &mut Context<Self>) {
        let Some((is_dm, target)) = self.target_at(at) else { return };
        let Some(text) = self.writing_at(at).map(|wr| wr.input.read(cx).as_str().trim().to_string()) else { return };
        let key = self.thread_key_at(at);
        // Files still being read are part of what is sent: Enter never overtakes a picture just pasted.
        let reading: Vec<u64> =
            self.files_adding.iter().filter(|(ticket, of)| Some(of) == key.as_ref() && !self.outbox.reads(*ticket)).map(|(ticket, _)| *ticket).collect();
        let has_staged = self.has_staged_files(at) || !reading.is_empty();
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
        if !has_staged && !is_dm && let Some(next_topic) = parse_topic_command(&text) {
            if let Some(ch) = self.channels.iter().find(|c| c.id == target).cloned()
                && self.may_edit_room(&ch)
            {
                self.send_server_raw(ClientMessage::Topic { channel: ch.id, topic: next_topic });
            }
            self.words_left(at, cx);
            return;
        }
        // `/delete N` (`shared/protocol/messages.ts` parseDeleteCommand): the room text's last N messages, for whoever may
        // manage messages there; the server checks it again.
        if !has_staged && !is_dm && let Some(count) = parse_delete_command(&text) {
            self.run_delete_command(&target, count);
            self.words_left(at, cx);
            return;
        }
        // Nowhere to write it: the draft, the reply and the files stay.
        let dest = if is_dm { Some(target) } else { self.text_channel_for_room(&target) };
        let Some(dest) = dest else { return };
        if has_staged {
            let (link, token) = (self.outbox_link(is_dm), if is_dm { &self.home_upload_token } else { &self.server_upload_token });
            if link.up && token.is_none() {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t("Upload indisponible sur cette session.", "Uploads unavailable on this session."));
                cx.notify();
                return;
            }
        }
        let take_files = self.has_staged_files(at);
        let Some(wr) = self.writing_at_mut(at) else { return };
        let files = if take_files { std::mem::take(&mut wr.staged_files) } else { Vec::new() };
        if has_staged {
            wr.staged_for = None;
        }
        let reply = wr.reply_to.take().map(|(id, _, _)| id);
        let quiet = wr.reply_quiet.take().unwrap_or(false);
        if has_staged {
            let files = files.into_iter().map(outbox_file).collect();
            let (out_text, out_persona) = self.prepare_outgoing_message(&text, is_dm);
            let draft = self.outbox_draft(is_dm, &dest, &out_text, reply, quiet, out_persona);
            self.queue_draft(Draft { files, reading, ..draft });
        } else {
            self.say_words(is_dm, &dest, &text, reply, quiet);
        }
        if matches!(at, At::Dock(_)) {
            self.audio_shared.push_telemetry("feat_dm_bubble", "bubble_send".to_string());
        }
        self.words_left(at, cx);
        self.pin_lines_at(at);
        self.auto_focus_chat = Some(at.clone());
    }

    /// The words written there left: an empty field, and no draft kept.
    fn words_left(&mut self, at: &At, cx: &mut Context<Self>) {
        if let Some(wr) = self.writing_at_mut(at) {
            wr.empty_field(cx);
            wr.forget_suggestions();
            wr.view.update(cx, |v, cx| v.reset_scroll(cx));
        }
        self.forget_draft(at);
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

    /// A GIF picked on the board, to where the board was opened from.
    pub fn send_picked_gif(&mut self, gif_text: &str) {
        let at = self.picker_for.clone();
        let Some((is_dm, target)) = self.target_at(&at) else { return };
        let dest = if is_dm { Some(target) } else { self.text_channel_for_room(&target) };
        let Some(dest) = dest else { return };
        let (_, persona) = self.prepare_outgoing_message("", is_dm);
        // It answers what one was answering; the words begun wait for their own message.
        let (reply, quiet) = self
            .writing_at_mut(&at)
            .map_or((None, None), |wr| (wr.reply_to.take().map(|(id, _, _)| id), wr.reply_quiet.take()));
        self.queue_say(is_dm, &dest, gif_text, reply, quiet.unwrap_or(false), persona);
        if matches!(at, At::Dock(_)) {
            self.pin_lines_at(&at);
        }
        self.audio_shared.push_telemetry("feat_gif", if is_dm { "dm" } else { "room" }.to_string());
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

    pub fn insert_emoji_to_chat(&mut self, at: &At, emoji: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(wr) = self.writing_at(at) else { return };
        wr.input.update(cx, |s, cx| {
            gpui::EntityInputHandler::replace_text_in_range(s, None, emoji, window, cx);
        });
        self.auto_focus_chat = Some(at.clone());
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
        self.open_picker_board_at(&At::Main, tab, None, cx);
    }

    /// The board of GIFs, emoji and sounds, for what is written there.
    pub fn open_picker_board_at(
        &mut self,
        at: &At,
        tab: BoardTab,
        anchor: Option<gpui::Point<gpui::Pixels>>,
        cx: &mut Context<Self>,
    ) {
        self.picker_for = at.clone();
        self.picker_target = self.target_at(at);
        self.soundbox_opened_from_voice = false;
        self.open_picker_board_inner(tab, anchor, cx);
    }

    /// The board is open for a conversation that is no longer the one written to there, or whose bar is not on screen. The
    /// sounds of the call are for the call, whatever is on screen.
    pub(in crate::ui) fn board_left_behind(&self) -> bool {
        match self.active_modal {
            Some(ModalKind::PickerBoard(_)) if self.soundbox_opened_from_voice => false,
            Some(ModalKind::PickerBoard(_)) => {
                self.target_at(&self.picker_for) != self.picker_target || self.react_target.is_none() && !self.has_bar(&self.picker_for)
            }
            _ => false,
        }
    }

    /// The board goes, and forgets for whom it was opened: the next one is not for them. One writes again where it was
    /// opened from.
    pub(in crate::ui) fn close_picker_board(&mut self) {
        if matches!(self.active_modal, Some(ModalKind::PickerBoard(_))) {
            self.active_modal = None;
            if self.react_target.is_none() && !self.soundbox_opened_from_voice {
                self.auto_focus_chat = Some(self.picker_for.clone());
            }
        }
        self.react_target = None;
        self.picker_for = At::Main;
        self.picker_anchor = None;
        self.emoji_active_cat = None;
    }

    /// A GIF of the board is clicked: it leaves, and the board with it.
    pub(in crate::ui) fn pick_gif(&mut self, gif_text: &str, cx: &mut Context<Self>) {
        if !self.board_left_behind() {
            self.send_picked_gif(gif_text);
        }
        self.close_picker_board();
        self.gif_input.update(cx, |s, cx| s.emplace("", cx));
        self.gif_results.clear();
        self.gif_loading = false;
        self.gif_in_flight_seq = self.gif_in_flight_seq.wrapping_add(1);
        cx.notify();
    }

    /// The tab of the board that can be shown: the emoji in place of the GIFs once there are none, also when it was open on them.
    pub(in crate::ui) fn board_tab(&self, tab: BoardTab) -> BoardTab {
        if tab == BoardTab::Gifs && !self.gifs_available() { BoardTab::Emoji } else { tab }
    }

    /// Whether a sound can go from what is written there: to the conversation, or, from a room, to the voice room one talks
    /// in (`maySoundIn` of the site).
    pub(in crate::ui) fn sounds_at(&self, at: &At) -> bool {
        match self.view_at(at) {
            ActiveView::Dm { with } => !self.friends.iter().any(|f| f.id == with && f.official),
            _ => self.active_voice_channel.is_some() && !self.active_voice_is_home && self.may_talk_in_current_voice(),
        }
    }

    /// A button of the bar: opens the board on its tab for what is written there, goes to that tab when the board is open
    /// already, or closes it.
    pub(in crate::ui) fn toggle_board(&mut self, at: &At, tab: BoardTab, point: Point<Pixels>, cx: &mut Context<Self>) {
        let open = match self.active_modal {
            Some(ModalKind::PickerBoard(tab)) if self.picker_for == *at && self.react_target.is_none() && !self.soundbox_opened_from_voice => Some(self.board_tab(tab)),
            _ => None,
        };
        if open == Some(tab) {
            self.close_active_modal(cx);
        } else if open.is_some() {
            self.switch_picker_board_tab(tab, cx);
        } else {
            self.react_target = None;
            // Over its bar, in the same place whichever button opens it (`modals`).
            self.open_picker_board_at(at, tab, Some(point), cx);
        }
        cx.notify();
    }

    /// Switch tabs inside an already-open picker without clearing its anchor nor where it writes. Opened from the call, it
    /// has its sounds alone: no bar would take the rest.
    pub fn switch_picker_board_tab(&mut self, tab: BoardTab, cx: &mut Context<Self>) {
        if self.soundbox_opened_from_voice {
            return;
        }
        self.open_picker_board_inner(tab, self.picker_anchor, cx);
    }

    fn open_picker_board_inner(
        &mut self,
        tab: BoardTab,
        anchor: Option<gpui::Point<gpui::Pixels>>,
        cx: &mut Context<Self>,
    ) {
        let tab = self.board_tab(tab);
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
