//! Acting on a message: deleting, editing, reporting.
use crate::ui::*;

impl RooftopApp {
    /// Deletes a message for everyone: it leaves the screen when the server says `unsaid` / `unnoted`.
    pub fn delete_message(&mut self, is_dm: bool, target: &str, msg_id: u64) {
        if is_dm {
            let _ = self.home_cmd_tx.send(HomeCommand::Unsay {
                with: target.to_string(),
                note: msg_id,
            });
        } else {
            let _ = self.net_cmd_tx.send(NetCommand::SendRaw(ClientMessage::Unsay { message: msg_id }));
        }
        self.msg_action_pending = Some((MsgAction::Delete, is_dm, target.to_string(), msg_id, Instant::now()));
    }

    /// Deletes a message for everyone, once the time to change one's mind is up.
    pub fn delete_with_undo(&mut self, is_dm: bool, target: String, msg_id: u64) {
        if self.unsaying.as_ref().is_some_and(|u| u.id == msg_id && u.is_dm == is_dm) {
            return;
        }
        self.settle_delete();
        let until = Instant::now() + UNDO_DELETE;
        self.unsaying = Some(Unsaying { is_dm, target, id: msg_id, until });
        let title = Words::new(self.store.lang).t("Message supprimé", "Deleted message").to_string();
        self.push_toast_card(toast::ToastTone::Info, "trash-2", title, None);
        if let Some(card) = self.toasts.last_mut() {
            card.expires = until;
            card.act = Some(toast::ToastAct::UndoDelete(msg_id));
        }
    }

    /// The message deleted a moment ago stays.
    pub fn undo_delete(&mut self) {
        self.unsaying = None;
        self.toasts.retain(|card| !matches!(card.act, Some(toast::ToastAct::UndoDelete(_))));
    }

    /// Sends the deletion that was waiting: its time is up, or one leaves this place.
    pub(in crate::ui) fn settle_delete(&mut self) -> bool {
        let Some(gone) = self.unsaying.take() else { return false };
        self.toasts.retain(|card| !matches!(card.act, Some(toast::ToastAct::UndoDelete(_))));
        self.delete_message(gone.is_dm, &gone.target, gone.id);
        true
    }

    /// Its words become a field in their place, holding them as they are, among the lines shown there.
    pub fn start_msg_edit(&mut self, at: &At, is_dm: bool, target: String, id: u64, text: &str, cx: &mut Context<Self>) {
        self.clear_hovered_msg();
        self.recent_msg_ids.remove(&id);
        let Some(wr) = self.writing_at_mut(at) else { return };
        wr.editing = Some(EditingMsg { is_dm, target, id });
        wr.edit_lines_bucket = msg_edit_height_bucket(text);
        wr.forget_suggestions();
        wr.mention_was_open = false;
        let end = text.len();
        wr.edit_input.update(cx, |s, cx| {
            s.emplace(text, cx);
            s.move_to(end, cx);
        });
        wr.edit_view.update(cx, |v, cx| v.reset_scroll(cx));
        let fh = wr.edit_input.focus_handle(cx);
        self.pending_focus = Some(fh);
    }

    /// Up in an empty composer: one's last line of what is on screen, rewritten; false when there is none to take.
    pub fn edit_last_own_line(&mut self, at: &At, cx: &mut Context<Self>) -> bool {
        let free = self
            .writing_at(at)
            .is_some_and(|wr| wr.input.read(cx).as_str().is_empty() && wr.staged_files.is_empty() && wr.editing.is_none());
        if !free {
            return false;
        }
        let found = match self.view_at(at) {
            ActiveView::Dm { with } => {
                let me = self.home_me.clone();
                self.dm_notes.get(&with).and_then(|notes| {
                    notes
                        .iter()
                        .rev()
                        .find(|n| me.as_deref() == Some(n.from.as_str()) && n.wizz.is_none() && n.sound.is_none() && n.heard.is_none() && n.call.is_none() && !n.text.is_empty())
                        .map(|n| (true, with.clone(), n.id, n.text.clone()))
                })
            }
            ActiveView::Room { channel_id, .. } if self.may_write_room(&channel_id) => {
                let me = self.me.clone();
                let text = self.text_channel_for_room(&channel_id).unwrap_or(channel_id);
                self.messages.get(&text).and_then(|lines| {
                    lines
                        .iter()
                        .rev()
                        .find(|m| me.as_deref() == Some(m.author.as_str()) && m.wizz.is_none() && m.sound.is_none() && m.heard.is_none() && !m.text.is_empty())
                        .map(|m| (false, text.clone(), m.id, m.text.clone()))
                })
            }
            _ => None,
        };
        let Some((is_dm, target, id, text)) = found else {
            return false;
        };
        self.start_msg_edit(at, is_dm, target, id, &text, cx);
        cx.notify();
        true
    }

    pub fn cancel_msg_edit(&mut self, at: &At) {
        let Some(wr) = self.writing_at_mut(at) else { return };
        wr.forget_edit();
        wr.forget_suggestions();
        wr.mention_was_open = false;
        self.auto_focus_chat = Some(at.clone());
    }

    /// Enter in the field: the new words go to the server; the same words change nothing; no words at all (and no
    /// file) ask to delete the message instead.
    pub fn save_msg_edit(&mut self, at: &At, cx: &mut Context<Self>) {
        let Some((e, text)) = self
            .writing_at(at)
            .and_then(|wr| Some((wr.editing.clone()?, wr.edit_input.read(cx).as_str().trim().to_string())))
        else {
            return;
        };
        if text.encode_utf16().count() > crate::protocol::MESSAGE_MAX {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Message trop long (4 000 caractères max).",
                "Message too long (4,000 characters max).",
            ));
            cx.notify();
            return;
        }
        // A message from before the encryption can only be rewritten in clear: not while the conversation is encrypted,
        // nor while that is not sure (no connection). The words stay in the field.
        let kept_open = e.is_dm
            && !text.is_empty()
            && (!self.home_live || self.is_dm_e2ee_enabled(&e.target))
            && self
                .dm_notes
                .get(&e.target)
                .and_then(|l| l.iter().find(|n| n.id == e.id))
                .is_some_and(|n| n.e2ee.is_none() && n.text.trim() != text);
        if kept_open {
            let w = Words::new(self.store.lang);
            self.push_toast(if self.home_live {
                w.t(
                    "Ce message date d’avant le chiffrement : il ne peut plus être modifié tant qu’il est activé.",
                    "This message is from before encryption: it can’t be edited while encryption is on.",
                )
            } else {
                w.t("Hors-ligne : action non envoyée, reconnexion en cours…", "Offline: action not sent, reconnecting…")
            });
            cx.notify();
            return;
        }
        self.cancel_msg_edit(at);
        let line = if e.is_dm {
            self.dm_notes
                .get(&e.target)
                .and_then(|l| l.iter().find(|n| n.id == e.id))
                .map(|n| (n.text.clone(), n.files.as_ref().is_some_and(|f| !f.is_empty())))
        } else {
            self.messages
                .get(&e.target)
                .and_then(|l| l.iter().find(|m| m.id == e.id))
                .map(|m| (m.text.clone(), m.files.as_ref().is_some_and(|f| !f.is_empty())))
        };
        let Some((before, has_files)) = line else { return };
        if text.is_empty() && !has_files {
            self.delete_with_undo(e.is_dm, e.target, e.id);
            return;
        }
        if text == before.trim() {
            return;
        }
        let target = e.target;
        match self.send_e2ee_edit(e.is_dm, &target, e.id, &text) {
            crate::ui::app::e2ee::E2eeSendResult::Handled => {
                self.msg_action_pending = Some((MsgAction::Edit, e.is_dm, target, e.id, Instant::now()));
            }
            crate::ui::app::e2ee::E2eeSendResult::Failed => {
                // Fail-closed: toast already shown by send_e2ee_edit; never fall back to plaintext Edit.
            }
            crate::ui::app::e2ee::E2eeSendResult::PlaintextAllowed => {
                if e.is_dm {
                    let _ = self.home_cmd_tx.send(HomeCommand::Edit {
                        with: target.clone(),
                        note: e.id,
                        text,
                    });
                } else {
                    self.send_server_raw(ClientMessage::Edit { message: e.id, text });
                }
                self.msg_action_pending = Some((MsgAction::Edit, e.is_dm, target, e.id, Instant::now()));
            }
        }
    }

    /// The server answered about this message: a refusal that follows is no longer about it.
    pub(in crate::ui) fn settle_msg_action(&mut self, msg_id: u64) {
        if self.msg_action_pending.as_ref().is_some_and(|(_, _, _, id, _)| *id == msg_id) {
            self.msg_action_pending = None;
        }
    }

    /// A message gone for good: nothing on screen keeps pointing at it.
    pub(in crate::ui) fn forget_msg_line(&mut self, is_dm: bool, target: &str, msg_id: u64) {
        for at in self.places() {
            let edited = self.writing_at(&at).and_then(|wr| wr.editing.as_ref());
            if edited.is_some_and(|e| e.is_dm == is_dm && e.target == target && e.id == msg_id) {
                self.cancel_msg_edit(&at);
            }
        }
        // Numbers start again in each conversation: only a reply written to this one answered it.
        for at in self.places() {
            let here = self.target_at(&at).is_some_and(|(dm, id)| {
                dm == is_dm && if dm { id == target } else { self.text_channel_for_room(&id).as_deref() == Some(target) }
            });
            if here && let Some(wr) = self.writing_at_mut(&at) {
                wr.reply_to.take_if(|(id, _, _)| *id == msg_id);
            }
        }
        if self
            .msg_selection
            .as_ref()
            .is_some_and(|s| s.anchor_msg_id == msg_id || s.focus_msg_id == msg_id)
        {
            self.msg_selection = None;
        }
        if self.unsaying.as_ref().is_some_and(|u| u.is_dm == is_dm && u.target == target && u.id == msg_id) {
            self.undo_delete();
        }
        self.settle_msg_action(msg_id);
    }

    /// A refusal right after an edit or a deletion, in words about the message (not the bare code).
    pub(in crate::ui) fn take_msg_action_refusal(&mut self, is_dm: bool, code: &str) -> Option<&'static str> {
        let (action, action_is_dm, _, _, at) = self.msg_action_pending.as_ref()?;
        if at.elapsed() > Duration::from_secs(10) {
            self.msg_action_pending = None;
            return None;
        }
        if *action_is_dm != is_dm {
            return None;
        }
        let text = msg_action_refusal_text(*action, code, Words::new(self.store.lang))?;
        let (action, action_is_dm, target, msg_id, _) = self.msg_action_pending.take()?;
        // If the server says a message we tried to delete no longer exists, evict that stale row locally too.
        if action == MsgAction::Delete && code == "bad" {
            self.recent_msg_ids.remove(&msg_id);
            if action_is_dm {
                self.on_home_unnoted(target, msg_id);
            } else {
                self.on_unsaid(target, msg_id);
            }
        }
        Some(text)
    }

    /// The window that asks why, about someone or about one message of theirs.
    pub fn open_report(&mut self, who: &str, name: &str, message: Option<(bool, u64)>, cx: &mut Context<Self>) {
        self.report_submitting = false;
        self.report_submit_is_home = None;
        self.report_submit_nonce = None;
        self.report_submit_gen = self.report_submit_gen.wrapping_add(1);
        self.report_detail_input.update(cx, |s, cx| s.emplace("", cx));
        if message.is_none() {
            self.pending_focus = Some(self.report_detail_input.focus_handle(cx));
        }
        self.active_modal = Some(ModalKind::Report {
            account_id: who.to_string(),
            target_name: name.to_string(),
            message,
            reason: "spam".to_string(),
        });
    }

    pub fn submit_report(
        &mut self,
        author_id: &str,
        message: Option<(bool, u64)>,
        reason: &str,
        detail: Option<String>,
        cx: &mut Context<Self>,
    ) {
        if self.report_submitting {
            return;
        }
        let detail = detail.filter(|s| !s.trim().is_empty());
        // A private message is the front desk's, wherever one reads it (a bubble over a room too); a person is of this
        // server, or of the front desk, whatever is on screen.
        let message_id = message.map(|(_, id)| id);
        let is_home = match message {
            Some((is_dm, _)) => is_dm,
            None => !self.members.contains_key(author_id),
        };
        let online = if is_home {
            self.home_live
        } else {
            matches!(self.conn_status, crate::net::ConnStatus::Online)
        };
        if !online {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Hors-ligne : impossible d'envoyer le signalement.",
                "Offline: could not send the report.",
            ));
            return;
        }
        self.report_submit_gen = self.report_submit_gen.wrapping_add(1);
        let submit_seq = self.report_submit_gen;
        let nonce = format!("rep-{submit_seq}");
        let sent = if is_home {
            self.home_cmd_tx
                .send(HomeCommand::Report {
                    // Who it is about, not the conversation: a group is nobody to the server.
                    with: author_id.to_string(),
                    note: message_id,
                    why: reason.to_string(),
                    detail,
                    nonce: Some(nonce.clone()),
                })
                .is_ok()
        } else {
            // From a room, it reaches that room's owner and mods.
            let channel = match &self.active_view {
                ActiveView::Room { channel_id, .. } => Some(channel_id.clone()),
                _ => None,
            };
            self.net_cmd_tx
                .send(NetCommand::SendRaw(ClientMessage::Report {
                    why: reason.to_string(),
                    message: message_id,
                    member: Some(author_id.to_string()),
                    channel,
                    detail,
                    nonce: Some(nonce.clone()),
                }))
                .is_ok()
        };
        if !sent {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Hors-ligne : impossible d'envoyer le signalement.",
                "Offline: could not send the report.",
            ));
            return;
        }
        // Keep the modal and typed detail intact until the matching `nonce` is acknowledged (`reported`),
        // refused (`ReportRefused`), disconnects, or the 8 s timeout fires (never claiming false success).
        self.report_submitting = true;
        self.report_submit_is_home = Some(is_home);
        self.report_submit_nonce = Some(nonce);
        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_secs(8))
                .await;
            let _ = this.update(cx, |app, cx| {
                if app.report_submitting && app.report_submit_gen == submit_seq {
                    let w = Words::new(app.store.lang);
                    app.report_submitting = false;
                    app.report_submit_is_home = None;
                    app.report_submit_nonce = None;
                    app.report_submit_gen = app.report_submit_gen.wrapping_add(1);
                    app.push_toast(w.t(
                        "Aucune réponse du serveur : vérifie ta connexion.",
                        "No server response: check your connection.",
                    ));
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub fn on_report_accepted(&mut self, is_home: bool, nonce: Option<String>, cx: &mut Context<Self>) {
        if !self.report_submitting || self.report_submit_is_home != Some(is_home) {
            return;
        }
        if let Some(ref got) = nonce {
            if self.report_submit_nonce.as_deref() != Some(got.as_str()) {
                return;
            }
        }
        let w = Words::new(self.store.lang);
        self.report_submitting = false;
        self.report_submit_is_home = None;
        self.report_submit_nonce = None;
        self.report_submit_gen = self.report_submit_gen.wrapping_add(1);
        self.report_detail_input.update(cx, |s, cx| s.emplace("", cx));
        if matches!(self.active_modal, Some(ModalKind::Report { .. })) {
            self.active_modal = None;
        }
        self.push_toast(w.t(
            "Signalement envoyé à la modération",
            "Report sent to moderation",
        ));
    }

    /// Handles a nonce-correlated refusal. Returns `Some(code)` when the caller should still display
    /// its connection-specific error toast (`on_home_error` / `on_server_error`), or `None` when ignored
    /// or already toasted (e.g. `slow_down` with explicit `wait`).
    pub fn on_report_refused(
        &mut self,
        is_home: bool,
        nonce: &str,
        code: String,
        wait: Option<u32>,
    ) -> Option<String> {
        if !self.report_submitting
            || self.report_submit_is_home != Some(is_home)
            || self.report_submit_nonce.as_deref() != Some(nonce)
        {
            return None;
        }
        self.report_submitting = false;
        self.report_submit_is_home = None;
        self.report_submit_nonce = None;
        self.report_submit_gen = self.report_submit_gen.wrapping_add(1);
        if code == "slow_down" {
            if let Some(secs) = wait.filter(|&s| s > 0) {
                self.push_toast(match self.store.lang {
                    crate::i18n::Lang::Fr => format!("Trop vite : attends {secs} s."),
                    crate::i18n::Lang::En => format!("Too fast: wait {secs} s."),
                });
                return None;
            }
        }
        // Said here: a plain « bad » could be taken for the answer to something else (a call, a sound).
        if code == "bad" {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Signalement refusé, il n’est pas parti.", "Report refused, it was not sent."));
            return None;
        }
        Some(code)
    }

    pub fn maybe_clear_report_submitting(&mut self, is_home: bool, code: &str) {
        if !self.report_submitting || self.report_submit_is_home != Some(is_home) {
            return;
        }
        // Only local transport failures or the report-exclusive `detail_required` legacy code (without nonce)
        // unblock here; every server refusal from an updated server arrives via `on_report_refused(nonce)`.
        if code == "detail_required"
            || code.starts_with("Home WS :")
            || code.starts_with("Hors-ligne")
        {
            self.report_submitting = false;
            self.report_submit_is_home = None;
            self.report_submit_nonce = None;
            self.report_submit_gen = self.report_submit_gen.wrapping_add(1);
        }
    }

    pub fn on_report_connection_lost(&mut self, is_home: bool) {
        if self.report_submitting && self.report_submit_is_home == Some(is_home) {
            let w = Words::new(self.store.lang);
            self.report_submitting = false;
            self.report_submit_is_home = None;
            self.report_submit_nonce = None;
            self.report_submit_gen = self.report_submit_gen.wrapping_add(1);
            self.push_toast(w.t(
                "Connexion interrompue : réessaie une fois reconnecté.",
                "Connection interrupted: try again once reconnected.",
            ));
        }
    }
}
