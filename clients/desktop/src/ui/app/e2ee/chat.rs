//! Place encrypted private channels, fail-closed E2EE sends/edits, and on-device SQLite FTS5 search.
use std::collections::HashSet;

use rooftop_core::e2ee::{
    E2eeAttachmentDescriptor, E2eeClientOp, E2eeServerOp, channel_mls_scope,
};
use rooftop_core::e2ee_store::{
    E2eeStepOutcome, E2eeUnreadableReason, NativeE2eeManager, NativeSessionInfo,
    PendingOutboundE2ee,
};

use super::{E2eeSendResult, descriptor_to_file_ref, e2ee_unreadable_plain_text};
use crate::ui::*;

/// Return true only when a DM send has neither encrypted attachments nor a pinned E2EE flag.
/// Server-supplied `official` flags never override an already-pinned E2EE conversation.
pub(in crate::ui) fn dm_send_allows_plaintext(has_attachments: bool, is_pinned_e2ee: bool) -> bool {
    !has_attachments && !is_pinned_e2ee
}

impl RooftopApp {
    /// True when the active Place actually needs E2EE (at least one encrypted channel, a locally
    /// pinned encrypted channel for anti-downgrade, an encrypted message, or a sealed outbox item).
    pub(in crate::ui) fn place_needs_e2ee(&self, server_url: &str, me: &str) -> bool {
        if server_url.trim().is_empty() || me.trim().is_empty() {
            return false;
        }
        self.channels.iter().any(|c| c.encrypted == Some(true))
            || self.messages.values().any(|list| list.iter().any(|m| m.e2ee.is_some()))
            || self.outbox.has_sealed_for_place(server_url)
            || NativeE2eeManager::has_pinned_encrypted_channels(server_url, me)
    }

    /// Release any `place_e2ee` bound to a different server when switching onto a plain server.
    fn close_place_e2ee_if_other_server(&mut self, server_url: &str, me: &str) {
        let same = self
            .place_e2ee
            .as_ref()
            .is_some_and(|m| crate::store::same_server_url(m.origin(), server_url) && m.owner_id() == me);
        if same {
            return;
        }
        if let Some(mut prev) = self.place_e2ee.take() {
            let pending = prev.pending_send_count();
            let mut refused_any = false;
            for nonce in prev.drain_pending_nonces() {
                refused_any |= self.outbox.refuse(&nonce, None, None);
            }
            if refused_any {
                self.persist_outbox();
            }
            if pending > 0 {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Envoi chiffré annulé suite au changement de serveur.",
                    "Encrypted send cancelled due to server switch.",
                ));
            }
        }
        self.place_e2ee_failed = false;
        self.channel_e2ee_failed.clear();
    }

    /// Offline-safe initialization of the Place E2EE manager: opens the local SQLite key store
    /// only when the Place has encrypted channels or local pins, and clears stale stores otherwise.
    pub(in crate::ui) fn init_place_e2ee_offline_if_needed(&mut self, server_url: &str, me: &str) {
        if server_url.trim().is_empty() || me.trim().is_empty() {
            return;
        }
        if !self.place_needs_e2ee(server_url, me) {
            self.close_place_e2ee_if_other_server(server_url, me);
            return;
        }
        self.open_place_e2ee_inner(server_url, me, false);
    }

    /// Initialize Place E2EE lazily on connect/channel update: skips plain servers with zero
    /// encrypted channels and zero local pins so they never publish spurious KT device entries.
    pub(in crate::ui) fn init_place_e2ee_if_needed(&mut self, server_url: &str, me: &str) {
        if server_url.trim().is_empty() || me.trim().is_empty() {
            return;
        }
        if !self.place_needs_e2ee(server_url, me) {
            self.close_place_e2ee_if_other_server(server_url, me);
            return;
        }
        self.init_place_e2ee(server_url, me);
    }

    /// Initialize (or re-bind on space switch/reconnect) the Place E2EE manager for encrypted channels.
    pub(in crate::ui) fn init_place_e2ee(&mut self, server_url: &str, me: &str) {
        if !self.open_place_e2ee_inner(server_url, me, true) {
            return;
        }
        if let Some(mgr) = self.place_e2ee.as_mut() {
            let ops = mgr.on_connected();
            self.send_place_e2ee_ops(ops);
        }
    }

    fn open_place_e2ee_inner(&mut self, server_url: &str, me: &str, allow_ws_ops: bool) -> bool {
        let same = self
            .place_e2ee
            .as_ref()
            .is_some_and(|m| crate::store::same_server_url(m.origin(), server_url) && m.owner_id() == me);
        if !same {
            if let Some(mut prev) = self.place_e2ee.take() {
                let pending = prev.pending_send_count();
                let mut refused_any = false;
                for nonce in prev.drain_pending_nonces() {
                    refused_any |= self.outbox.refuse(&nonce, None, None);
                }
                if refused_any {
                    self.persist_outbox();
                }
                if pending > 0 {
                    let w = Words::new(self.store.lang);
                    self.push_toast(w.t(
                        "Envoi chiffré annulé suite au changement de serveur.",
                        "Encrypted send cancelled due to server switch.",
                    ));
                }
            }
            self.channel_e2ee_failed.clear();
            match NativeE2eeManager::open(server_url, me, false) {
                Ok(mgr) => {
                    self.place_e2ee = Some(mgr);
                    self.place_e2ee_failed = false;
                    self.redecrypt_all_room_messages_with_ops(allow_ws_ops);
                }
                Err(err) => {
                    crate::diag::log(format!("place e2ee init failed: {err}"));
                    self.place_e2ee = None;
                    self.place_e2ee_failed = true;
                    if allow_ws_ops {
                        let w = Words::new(self.store.lang);
                        self.push_toast(w.t(
                            "Impossible d'ouvrir le coffre E2EE de ce serveur (redémarre l'app).",
                            "Could not open local E2EE key store for this server (restart the app).",
                        ));
                    }
                    return false;
                }
            }
        } else if !allow_ws_ops {
            self.redecrypt_all_room_messages_with_ops(false);
        }
        true
    }


    pub(super) fn tick_place_e2ee_timeouts(&mut self) -> bool {
        if self.place_e2ee_matches_active() {
            if let Some(mgr) = self.place_e2ee.as_mut() {
                let out = mgr.tick_timeouts();
                if !out.outbound_ops.is_empty()
                    || !out.blocked_errors.is_empty()
                    || !out.ready_sends.is_empty()
                    || out.state_changed
                {
                    self.dispatch_place_e2ee_outcome(out);
                    return true;
                }
            }
        }
        false
    }
    pub(in crate::ui) fn send_place_e2ee_ops(&self, ops: Vec<E2eeClientOp>) {
        for op in ops {
            let _ = self.net_cmd_tx.send(NetCommand::SendE2ee(op));
        }
    }

    pub(in crate::ui) fn place_e2ee_matches_active(&self) -> bool {
        self.place_e2ee.as_ref().is_some_and(|m| {
            crate::store::same_server_url(m.origin(), &self.active_server_url)
        })
    }

    pub fn channel_e2ee_scope(&self, channel_id: &str) -> String {
        channel_mls_scope(&self.active_server_url, channel_id)
    }

    pub fn is_channel_encrypted(&self, channel_id: &str) -> bool {
        if self
            .channels
            .iter()
            .any(|c| c.id == channel_id && c.encrypted == Some(true))
        {
            return true;
        }
        self.place_e2ee_matches_active()
            && self
                .place_e2ee
                .as_ref()
                .is_some_and(|mgr| mgr.is_pinned_encrypted_channel(channel_id))
    }

    pub(in crate::ui) fn pin_encrypted_channels_from_list(&mut self) {
        if !self.place_e2ee_matches_active() {
            return;
        }
        let ids: Vec<String> = self
            .channels
            .iter()
            .filter(|c| c.encrypted == Some(true))
            .map(|c| c.id.clone())
            .collect();
        if let Some(mgr) = self.place_e2ee.as_mut() {
            for id in ids {
                mgr.pin_encrypted_channel(&id);
            }
        }
    }

    pub fn channel_e2ee_session_info(&self, channel_id: &str) -> Option<NativeSessionInfo> {
        if !self.is_channel_encrypted(channel_id) || !self.place_e2ee_matches_active() {
            return None;
        }
        let scope = self.channel_e2ee_scope(channel_id);
        self.place_e2ee.as_ref()?.session_info(&scope)
    }

    pub fn ensure_channel_e2ee_synced(&mut self, channel_id: &str) {
        if !self.is_channel_encrypted(channel_id) {
            return;
        }
        if !self.place_e2ee_matches_active() {
            if let Some(me) = self.me.clone() {
                let url = self.active_server_url.clone();
                self.init_place_e2ee(&url, &me);
            }
        }
        if !self.place_e2ee_matches_active() {
            return;
        }
        self.channel_e2ee_failed.remove(channel_id);
        let scope = self.channel_e2ee_scope(channel_id);
        if let Some(mgr) = self.place_e2ee.as_mut() {
            if let Some(op) = mgr.request_sync(&scope, channel_id) {
                self.send_place_e2ee_ops(vec![op]);
            }
        }
    }

    /// Process an inbound `NetEvent::E2ee` Delivery Service operation for encrypted Place channels.
    pub(in crate::ui) fn on_place_e2ee(&mut self, op: E2eeServerOp, cx: &mut Context<Self>) {
        if !self.place_e2ee_matches_active() {
            if let Some(me) = self.me.clone() {
                let url = self.active_server_url.clone();
                self.init_place_e2ee(&url, &me);
            }
        }
        if !self.place_e2ee_matches_active() {
            return;
        }
        let failed_chan = match &op {
            E2eeServerOp::E2eeError {
                scope: Some(scope), ..
            } => scope.rsplit(':').next().map(str::to_string),
            _ => None,
        };
        let Some(mgr) = self.place_e2ee.as_mut() else { return };
        let outcome = mgr.handle_server_op(op);
        let state_changed = outcome.state_changed;
        self.dispatch_place_e2ee_outcome(outcome);
        if let Some(ch) = failed_chan {
            if self.channel_e2ee_session_info(&ch).is_none() {
                self.channel_e2ee_failed.insert(ch);
            }
        }
        if state_changed {
            let resolved: Vec<String> = self
                .channel_e2ee_failed
                .iter()
                .filter(|ch| self.channel_e2ee_session_info(ch).is_some())
                .cloned()
                .collect();
            for ch in resolved {
                self.channel_e2ee_failed.remove(&ch);
            }
            self.redecrypt_all_room_messages();
            cx.notify();
        }
    }

    fn dispatch_place_e2ee_outcome(&mut self, outcome: E2eeStepOutcome) {
        self.send_place_e2ee_ops(outcome.outbound_ops);
        for ready in outcome.ready_sends {
            self.channel_e2ee_failed.remove(&ready.target);
            if let Some(msg_id) = ready.edit_msg_id {
                let _ = self.net_cmd_tx.send(NetCommand::EditEncrypted {
                    message: msg_id,
                    e2ee: ready.envelope,
                });
            } else {
                let files = if ready.file_ids.is_empty() {
                    None
                } else {
                    Some(ready.file_ids)
                };
                let _ = self.net_cmd_tx.send(NetCommand::SayEncrypted {
                    channel: ready.target,
                    e2ee: ready.envelope,
                    files,
                    reply: ready.reply,
                    nonce: ready.nonce,
                    quiet: ready.quiet,
                    persona: None,
                });
            }
        }
        for legacy in outcome.legacy_fallbacks {
            if let Some(msg_id) = legacy.edit_msg_id {
                self.send_server_raw(ClientMessage::Edit {
                    message: msg_id,
                    text: legacy.text,
                });
            } else {
                let files = if legacy.file_ids.is_empty() {
                    None
                } else {
                    Some(legacy.file_ids)
                };
                let _ = self.net_cmd_tx.send(NetCommand::Say {
                    channel: legacy.target,
                    text: legacy.text,
                    files,
                    file_meta: None,
                    reply: legacy.reply,
                    nonce: legacy.nonce,
                    quiet: legacy.quiet,
                    persona: legacy.persona,
                });
            }
        }
        for (target, nonce, err) in outcome.blocked_errors {
            if !target.is_empty() && self.channel_e2ee_session_info(&target).is_none() {
                self.channel_e2ee_failed.insert(target);
            }
            if let Some(n) = nonce {
                if self.outbox.refuse(&n, Some("e2ee_required".into()), None) {
                    self.persist_outbox();
                }
            }
            self.push_toast(super::blocked_send_text(err, Words::new(self.store.lang)));
        }
        self.tell_kt_alerts_scoped(outcome.kt_alerts, true);
    }

    /// Classify an undecrypted Place channel message's E2EE status for honest UI rendering.
    pub(in crate::ui) fn channel_e2ee_unreadable_reason(
        &self,
        channel_id: &str,
        env: &rooftop_core::e2ee::EncryptedMessageEnvelope,
    ) -> E2eeUnreadableReason {
        if self.place_e2ee_failed {
            return E2eeUnreadableReason::StoreUnavailable;
        }
        let Some(mgr) = self
            .place_e2ee_matches_active()
            .then(|| self.place_e2ee.as_ref())
            .flatten()
        else {
            return E2eeUnreadableReason::Syncing;
        };
        let scope = self.channel_e2ee_scope(channel_id);
        mgr.classify_unreadable(&scope, env.epoch)
    }

    /// Decrypt an incoming Place channel `Message` in place (historical/cached mode).
    pub(in crate::ui) fn decrypt_room_message(&mut self, msg: &mut Message) {
        let is_edit = msg.edited.is_some();
        self.decrypt_room_message_mode(msg, false, is_edit);
    }

    /// Decrypt an incoming Place channel `Message` with explicit live-revocation & edit-swap checks.
    pub(in crate::ui) fn decrypt_room_message_mode(
        &mut self,
        msg: &mut Message,
        is_live: bool,
        is_edit: bool,
    ) {
        let send_ops = self.conn_status == ConnStatus::Online && self.rooms_synced;
        self.decrypt_room_message_inner(msg, is_live, is_edit, send_ops);
    }

    fn decrypt_room_message_inner(
        &mut self,
        msg: &mut Message,
        is_live: bool,
        is_edit: bool,
        send_ops: bool,
    ) {
        let Some(env) = msg.e2ee.clone() else {
            // Reject server-injected plaintext messages inside an encrypted private channel.
            if msg.event.is_none() && self.is_channel_encrypted(&msg.channel) {
                let w = Words::new(self.store.lang);
                msg.text = w
                    .t(
                        "Message non chiffré bloqué dans ce salon chiffré.",
                        "Unencrypted message blocked in this encrypted channel.",
                    )
                    .to_string();
                msg.files = None;
            }
            return;
        };
        let scope = self.channel_e2ee_scope(&msg.channel);
        let w = Words::new(self.store.lang);
        let Some(mgr) = self
            .place_e2ee_matches_active()
            .then(|| self.place_e2ee.as_mut())
            .flatten()
        else {
            let reason = if self.place_e2ee_failed {
                E2eeUnreadableReason::StoreUnavailable
            } else {
                E2eeUnreadableReason::Syncing
            };
            msg.text = e2ee_unreadable_plain_text(reason, w).to_string();
            msg.files = None;
            return;
        };
        let (dec, sync_op) = mgr.decrypt_envelope_with_mode(
            &scope,
            &msg.channel,
            &msg.author,
            &env,
            msg.id,
            &msg.name,
            msg.at,
            is_live,
            is_edit,
        );
        let unreadable_reason = dec
            .is_none()
            .then(|| mgr.classify_unreadable(&scope, env.epoch));
        if send_ops {
            if let Some(op) = sync_op {
                self.send_place_e2ee_ops(vec![op]);
            }
        }
        if let Some(parsed) = dec {
            self.e2ee_decrypted_msgs.insert(format!("{scope}:{}", msg.id));
            msg.persona = parsed.appearance.map(|a| a.into_persona());
            msg.text = parsed.text;
            if !parsed.attachments.is_empty() {
                self.record_attachment_descriptors(false, &parsed.attachments);
                msg.files = Some(
                    parsed
                        .attachments
                        .iter()
                        .map(descriptor_to_file_ref)
                        .collect(),
                );
            } else {
                msg.files = None;
            }
        } else {
            let reason = unreadable_reason.unwrap_or(E2eeUnreadableReason::Syncing);
            msg.text = e2ee_unreadable_plain_text(reason, w).to_string();
            msg.files = None;
        }
    }

    fn redecrypt_all_room_messages(&mut self) {
        let send_ops = self.conn_status == ConnStatus::Online && self.rooms_synced;
        self.redecrypt_all_room_messages_with_ops(send_ops);
    }

    fn redecrypt_all_room_messages_with_ops(&mut self, send_ops: bool) {
        let keys: Vec<String> = self.messages.keys().cloned().collect();
        for ch in keys {
            let scope = self.channel_e2ee_scope(&ch);
            let mut list = std::mem::take(self.messages.entry(ch.clone()).or_default());
            for msg in &mut list {
                if msg.e2ee.is_some() {
                    let already_plain = !msg.text.is_empty() || msg.files.is_some();
                    if already_plain
                        && self.e2ee_decrypted_msgs.contains(&format!("{scope}:{}", msg.id))
                    {
                        continue;
                    }
                    let is_edit = msg.edited.is_some();
                    self.decrypt_room_message_inner(msg, false, is_edit, send_ops);
                }
            }
            self.messages.insert(ch, list);
        }
        if let Some((room, mut pins)) = self.pins_open.take() {
            for msg in &mut pins {
                let is_edit = msg.edited.is_some();
                self.decrypt_room_message_inner(msg, false, is_edit, send_ops);
            }
            self.pins_open = Some((room, pins));
        }
    }

    pub(in crate::ui) fn send_dm_e2ee_say(
        &mut self,
        with: &str,
        text: &str,
        attachments: Vec<E2eeAttachmentDescriptor>,
        file_ids: Vec<String>,
        reply: Option<u64>,
        nonce: Option<String>,
        persona: Option<crate::profiles::MessagePersona>,
    ) -> E2eeSendResult {
        // Already-pinned E2EE conversations always override the server-controlled `official` flag.
        // Standard DMs are cloud-synced by default; only encrypt when the conversation explicitly
        // opted in (or when encrypted attachment descriptors were already uploaded for this send).
        if dm_send_allows_plaintext(!attachments.is_empty(), self.is_dm_e2ee_enabled(with)) {
            return E2eeSendResult::PlaintextAllowed;
        }
        if self.home_e2ee_failed {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Envoi bloqué : le coffre local E2EE n'a pas pu être chargé (aucune donnée envoyée en clair).",
                "Send blocked: local E2EE key store failed to load (nothing sent in plaintext).",
            ));
            return E2eeSendResult::Failed;
        }
        let Some(scope) = self.dm_e2ee_scope(with) else {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Envoi bloqué : session E2EE indisponible (aucune donnée envoyée en clair).",
                "Send blocked: E2EE session unavailable (nothing sent in plaintext).",
            ));
            return E2eeSendResult::Failed;
        };
        if !attachments.is_empty() {
            self.record_attachment_descriptors(true, &attachments);
        }
        let Some(mgr) = self.home_e2ee.as_mut() else {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Envoi bloqué : session E2EE indisponible (aucune donnée envoyée en clair).",
                "Send blocked: E2EE session unavailable (nothing sent in plaintext).",
            ));
            return E2eeSendResult::Failed;
        };
        if nonce.as_deref().is_some_and(|n| mgr.has_pending_nonce(n)) {
            return E2eeSendResult::Handled;
        }
        let outcome = mgr.enqueue_outbound(PendingOutboundE2ee {
            scope,
            target: with.to_string(),
            text: text.to_string(),
            attachments,
            file_ids,
            reply,
            quiet: false,
            nonce,
            persona,
            edit_msg_id: None,
            require_e2ee: true,
        });
        self.dispatch_home_e2ee_outcome(outcome);
        E2eeSendResult::Handled
    }

    /// Route an outgoing message in an encrypted Place channel strictly through Post-Quantum E2EE (never downgrades).
    pub(in crate::ui) fn send_channel_e2ee_say(
        &mut self,
        channel: &str,
        text: &str,
        attachments: Vec<E2eeAttachmentDescriptor>,
        file_ids: Vec<String>,
        reply: Option<u64>,
        quiet: bool,
        nonce: Option<String>,
        persona: Option<crate::profiles::MessagePersona>,
    ) -> E2eeSendResult {
        if !self.is_channel_encrypted(channel) {
            return E2eeSendResult::PlaintextAllowed;
        }
        let w = Words::new(self.store.lang);
        if !attachments.is_empty() {
            self.record_attachment_descriptors(false, &attachments);
        }
        let scope = self.channel_e2ee_scope(channel);
        let Some(mgr) = self
            .place_e2ee_matches_active()
            .then(|| self.place_e2ee.as_mut())
            .flatten()
        else {
            self.push_toast(w.t(
                "Chiffrement E2EE non initialisé pour ce salon privé.",
                "E2EE encryption not initialized for this private channel.",
            ));
            return E2eeSendResult::Failed;
        };
        if nonce.as_deref().is_some_and(|n| mgr.has_pending_nonce(n)) {
            return E2eeSendResult::Handled;
        }
        let outcome = mgr.enqueue_outbound(PendingOutboundE2ee {
            scope,
            target: channel.to_string(),
            text: text.to_string(),
            attachments,
            file_ids,
            reply,
            quiet,
            nonce,
            persona,
            edit_msg_id: None,
            require_e2ee: true,
        });
        self.dispatch_place_e2ee_outcome(outcome);
        E2eeSendResult::Handled
    }

    /// Route an edit of an E2EE DM or encrypted Place channel message through Post-Quantum E2EE.
    /// Returns `PlaintextAllowed` ONLY for legacy unencrypted messages; returns `Failed` (fail-closed)
    /// when an E2EE message cannot be encrypted so plaintext `Edit` never runs.
    pub(in crate::ui) fn send_e2ee_edit(
        &mut self,
        is_dm: bool,
        target: &str,
        msg_id: u64,
        new_text: &str,
    ) -> E2eeSendResult {
        let w = Words::new(self.store.lang);
        if is_dm {
            let original = self
                .dm_notes
                .get(target)
                .and_then(|l| l.iter().find(|n| n.id == msg_id))
                .filter(|n| n.e2ee.is_some());
            if original.is_none() {
                return E2eeSendResult::PlaintextAllowed;
            }
            let Some(scope) = self.dm_e2ee_scope(target) else {
                self.push_toast(w.t(
                    "Modification bloquée : session E2EE indisponible.",
                    "Edit blocked: E2EE session unavailable.",
                ));
                return E2eeSendResult::Failed;
            };
            if !self.e2ee_decrypted_msgs.contains(&format!("{scope}:{msg_id}")) {
                self.push_toast(w.t(
                    "Attends le déchiffrement du message avant de le modifier.",
                    "Wait for the message to decrypt before editing it.",
                ));
                return E2eeSendResult::Failed;
            }
            let Some(mgr) = self.home_e2ee.as_mut() else {
                self.push_toast(w.t(
                    "Modification bloquée : session E2EE indisponible.",
                    "Edit blocked: E2EE session unavailable.",
                ));
                return E2eeSendResult::Failed;
            };
            let preserved = mgr.preserved_attachments(&scope, msg_id);
            let outcome = mgr.enqueue_outbound(PendingOutboundE2ee {
                scope,
                target: target.to_string(),
                text: new_text.to_string(),
                attachments: preserved,
                file_ids: Vec::new(),
                reply: None,
                quiet: false,
                nonce: None,
                persona: original.and_then(|line| line.persona.clone()),
                edit_msg_id: Some(msg_id),
                require_e2ee: true,
            });
            self.dispatch_home_e2ee_outcome(outcome);
            E2eeSendResult::Handled
        } else {
            // Only messages that actually carry an `e2ee` envelope require E2EE re-encryption;
            // legacy plaintext messages stay editable normally.
            let original = self
                .messages
                .get(target)
                .and_then(|l| l.iter().find(|m| m.id == msg_id))
                .filter(|m| m.e2ee.is_some());
            if original.is_none() {
                return E2eeSendResult::PlaintextAllowed;
            }
            let scope = self.channel_e2ee_scope(target);
            if !self.e2ee_decrypted_msgs.contains(&format!("{scope}:{msg_id}")) {
                self.push_toast(w.t(
                    "Attends le déchiffrement du message avant de le modifier.",
                    "Wait for the message to decrypt before editing it.",
                ));
                return E2eeSendResult::Failed;
            }
            let Some(mgr) = self
                .place_e2ee_matches_active()
                .then(|| self.place_e2ee.as_mut())
                .flatten()
            else {
                self.push_toast(w.t(
                    "Modification bloquée : clés E2EE du salon indisponibles.",
                    "Edit blocked: encrypted channel keys unavailable.",
                ));
                return E2eeSendResult::Failed;
            };
            let preserved = mgr.preserved_attachments(&scope, msg_id);
            let outcome = mgr.enqueue_outbound(PendingOutboundE2ee {
                scope,
                target: target.to_string(),
                text: new_text.to_string(),
                attachments: preserved,
                file_ids: Vec::new(),
                reply: None,
                quiet: false,
                nonce: None,
                persona: original.and_then(|line| line.persona.clone()),
                edit_msg_id: Some(msg_id),
                require_e2ee: true,
            });
            self.dispatch_place_e2ee_outcome(outcome);
            E2eeSendResult::Handled
        }
    }

    /// Query the on-device SQLite FTS5 index for encrypted Place channels on the active server only.
    pub(in crate::ui) fn local_fts_search_place(
        &self,
        q: &str,
        oldest_first: bool,
    ) -> Vec<Message> {
        if !self.place_e2ee_matches_active() {
            return Vec::new();
        }
        let Some(mgr) = self.place_e2ee.as_ref() else {
            return Vec::new();
        };
        let allowed_channels: HashSet<&str> = self
            .channels
            .iter()
            .filter(|c| c.encrypted == Some(true))
            .map(|c| c.id.as_str())
            .collect();
        let hits = mgr.search.search(None, q, oldest_first, 50);
        hits.into_iter()
            .filter(|h| allowed_channels.contains(h.target.as_str()))
            .map(|h| {
                let name = if !h.name.is_empty() {
                    h.name
                } else {
                    self.members
                        .get(&h.author)
                        .map(|m| m.name.clone())
                        .unwrap_or_else(|| "?".to_string())
                };
                let files: Vec<crate::protocol::FileRef> =
                    rooftop_core::e2ee_search::display_attachment_names(&h.attachment_names)
                        .into_iter()
                        .map(|fname| crate::protocol::FileRef {
                            id: String::new(),
                            mime: "application/octet-stream".into(),
                            width: 0,
                            height: 0,
                            name: Some(fname),
                            size: None,
                            spoiler: None,
                            alt: None,
                            poster: None,
                            encrypted: Some(true),
                        })
                        .collect();
                Message {
                    id: h.msg_id,
                    channel: h.target,
                    author: h.author,
                    name,
                    text: h.text,
                    at: h.at,
                    files: (!files.is_empty()).then_some(files),
                    reactions: None,
                    reply: None,
                    quiet: None,
                    wizz: None,
                    sound: None,
                    heard: None,
                    event: None,
                    embeds: None,
                    webhook: None,
                    edited: None,
                    nonce: None,
                    persona: None,
                    e2ee: None,
                }
            })
            .collect()
    }
}
