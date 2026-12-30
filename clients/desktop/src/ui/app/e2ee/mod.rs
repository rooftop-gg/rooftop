//! Native Desktop post-quantum E2EE messaging (`mls-xwing-dm-v1`), zero-knowledge Account Key Vault,
//! client-side AES-256-GCM attachments, and SQLite FTS5 on-device search integration.

use rooftop_core::e2ee::{
    E2eeAttachmentDescriptor, E2eeClientOp, E2eeServerOp, canonical_dm_conv_key, dm_mls_scope,
};
use rooftop_core::e2ee_store::{
    E2eeStepOutcome, E2eeUnreadableReason, KT_BLOCKED, KtAlertCode, NativeE2eeManager,
    NativeSessionInfo, NativeVaultState, kt_device_platforms_from_reason,
};

pub(in crate::ui) mod chat;
mod ui_actions;

use crate::ui::*;

const MAX_ATTACHMENT_DESCRIPTORS: usize = 4_000;

/// Explicit non-ambiguous E2EE send/edit routing result so protected messages can never silently downgrade to plaintext.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::ui) enum E2eeSendResult {
    /// Target is unencrypted / has no E2EE requirement -> caller may send plaintext.
    PlaintextAllowed,
    /// Handled (queued or sent encrypted through E2EE manager).
    Handled,
    /// Protected target failed closed -> caller MUST NOT fall back to plaintext.
    Failed,
}

fn kt_alert_text(code: KtAlertCode, reason: &str, w: Words) -> String {
    match code {
        KtAlertCode::NewDevice => {
            let base = w.t(
                "Un nouvel appareil s'est connecté à ton compte. Si ce n'est pas toi, vérifie tes appareils.",
                "A new device signed in to your account. If it wasn't you, check your devices.",
            );
            let platforms = kt_device_platforms_from_reason(reason);
            if platforms.is_empty() {
                base.into()
            } else {
                format!("{base} ({})", platforms.join(", "))
            }
        }
        KtAlertCode::Mismatch => w
            .t(
                "Alerte Key Transparency : incohérence détectée sur le journal des clés !",
                "Key Transparency alert: key log mismatch detected!",
            )
            .into(),
        KtAlertCode::ProofRefused => w
            .t(
                "Les clés de chiffrement n'ont pas pu être vérifiées.",
                "Encryption keys could not be verified.",
            )
            .into(),
    }
}

/// Place servers register an independent per-origin device key on first visit; when a Home
/// account store is active, Home is the single account sign-in authority so Place `NewDevice`
/// notices never spam duplicate "signed in to your account" toasts. Tamper alerts (`Mismatch`,
/// `ProofRefused`) always surface on both Home and Place.
pub(super) fn should_toast_kt_alert(code: KtAlertCode, is_place: bool, has_home_e2ee: bool) -> bool {
    !(code == KtAlertCode::NewDevice && is_place && has_home_e2ee)
}

#[cfg(test)]
mod kt_alert_policy_tests {
    use super::*;

    #[test]
    fn place_new_device_suppressed_when_home_exists_but_tamper_alerts_stay_loud() {
        assert!(!should_toast_kt_alert(KtAlertCode::NewDevice, true, true));
        assert!(should_toast_kt_alert(KtAlertCode::NewDevice, false, true));
        assert!(should_toast_kt_alert(KtAlertCode::NewDevice, true, false));
        assert!(should_toast_kt_alert(KtAlertCode::Mismatch, true, true));
        assert!(should_toast_kt_alert(KtAlertCode::ProofRefused, true, true));
    }

    #[test]
    fn home_new_device_text_names_platform_without_leaking_device_id() {
        let msg = kt_alert_text(
            KtAlertCode::NewDevice,
            "new device on this account (web-594a0b5f50ca96c40ca22164)",
            Words::new(crate::i18n::Lang::Fr),
        );
        assert!(msg.contains("(Web)"));
        assert!(!msg.contains("594a0b5f"));
    }
}

/// Why an encrypted message did not leave, in the language read.
pub(super) fn blocked_send_text(reason: String, w: Words) -> String {
    if reason == KT_BLOCKED {
        return w
            .t(
                "Envoi bloqué : vérification Key Transparency échouée.",
                "Send blocked: Key Transparency verification failed.",
            )
            .into();
    }
    reason
}

pub(in crate::ui) fn e2ee_unreadable_plain_text(
    reason: E2eeUnreadableReason,
    w: Words,
) -> &'static str {
    match reason {
        E2eeUnreadableReason::Syncing => w.t(
            "🔒 Synchronisation des clés en cours…",
            "🔒 Syncing encryption keys…",
        ),
        E2eeUnreadableReason::PreJoinVaultLocked => w.t(
            "🔒 Message chiffré avant l'ajout de cet appareil (déverrouille le coffre dans Paramètres > Compte).",
            "🔒 Encrypted before this device joined (unlock key vault in Settings > Account).",
        ),
        E2eeUnreadableReason::PreJoinNoKey => w.t(
            "🔒 Message chiffré avant l'ajout de cet appareil.",
            "🔒 Encrypted before this device joined.",
        ),
        E2eeUnreadableReason::WaitingForPeerInvite => w.t(
            "🔒 En attente d'une clé d'un autre appareil ou membre en ligne.",
            "🔒 Waiting for a key from another online device or member.",
        ),
        E2eeUnreadableReason::StoreUnavailable => w.t(
            "🔒 Coffre chiffré local indisponible (redémarre l'app).",
            "🔒 Local encrypted key store unavailable (restart the app).",
        ),
    }
}

pub(super) fn descriptor_to_file_ref(desc: &E2eeAttachmentDescriptor) -> crate::protocol::FileRef {
    crate::protocol::FileRef {
        id: desc.id.clone(),
        name: Some(desc.name.clone()),
        mime: desc.mime.clone(),
        size: Some(desc.size),
        width: desc.width.unwrap_or(0),
        height: desc.height.unwrap_or(0),
        poster: None,
        spoiler: desc.spoiler,
        alt: desc.alt.clone(),
        encrypted: Some(true),
    }
}

impl RooftopApp {
    /// Offline-safe initialization of the Home E2EE manager: opens the local SQLite key store,
    /// restores locally pinned E2EE DM scopes, and decrypts cached DM notes without sending WS ops.
    pub(in crate::ui) fn init_home_e2ee_offline(&mut self, me: &str) {
        if me.trim().is_empty() {
            return;
        }
        self.open_home_e2ee_inner(me, false);
    }

    /// Initialize (or re-bind on reconnect/account switch) the Home E2EE manager + Key Vault.
    pub(in crate::ui) fn init_home_e2ee(&mut self, me: &str) {
        if !self.open_home_e2ee_inner(me, true) {
            return;
        }
        if let Some(mgr) = self.home_e2ee.as_mut() {
            let ops = mgr.on_connected();
            self.send_home_e2ee_ops(ops);
        }
    }

    fn open_home_e2ee_inner(&mut self, me: &str, allow_ws_ops: bool) -> bool {
        self.cleanup_stale_e2ee_temp_dirs_if_any();
        let origin = self.http.front_url.clone();
        let same = self
            .home_e2ee
            .as_ref()
            .is_some_and(|m| m.origin() == origin && m.owner_id() == me);
        if !same {
            if let Some(mut prev) = self.home_e2ee.take() {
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
                        "Envoi chiffré annulé suite au changement de session.",
                        "Encrypted send cancelled due to session change.",
                    ));
                }
            }
            match NativeE2eeManager::open(&origin, me, true) {
                Ok(mgr) => {
                    for target in mgr.pinned_dm_e2ee() {
                        self.dm_e2ee_enabled.insert(target.clone());
                    }
                    self.home_e2ee = Some(mgr);
                    self.home_e2ee_failed = false;
                    self.redecrypt_all_dm_notes_with_ops(allow_ws_ops);
                }
                Err(err) => {
                    crate::diag::log(format!("home e2ee init failed: {err}"));
                    self.home_e2ee = None;
                    self.home_e2ee_failed = true;
                    if allow_ws_ops {
                        let w = Words::new(self.store.lang);
                        self.push_toast(w.t(
                            "Impossible d'ouvrir le coffre E2EE local (redémarre l'app).",
                            "Could not open local E2EE key store (restart the app).",
                        ));
                    }
                    return false;
                }
            }
        } else if !allow_ws_ops {
            if let Some(mgr) = self.home_e2ee.as_ref() {
                for target in mgr.pinned_dm_e2ee() {
                    self.dm_e2ee_enabled.insert(target.clone());
                }
            }
            self.redecrypt_all_dm_notes_with_ops(false);
        }
        true
    }


    /// Expire stalled in-flight E2EE key fetches/commits so pending sends receive terminal feedback.
    /// Returns `true` when any toast, outbound retry, or UI state changed so the pump triggers a repaint.
    pub(in crate::ui) fn tick_e2ee_timeouts(&mut self) -> bool {
        let mut changed = false;
        if let Some(mgr) = self.home_e2ee.as_mut() {
            let out = mgr.tick_timeouts();
            if !out.outbound_ops.is_empty()
                || !out.blocked_errors.is_empty()
                || !out.ready_sends.is_empty()
                || out.state_changed
            {
                changed = true;
                self.dispatch_home_e2ee_outcome(out);
            }
        }
        if self.tick_place_e2ee_timeouts() {
            changed = true;
        }
        changed
    }

    /// Clear in-memory decrypted E2EE caches & session temp files on account switch without deleting persisted keys.
    pub(in crate::ui) fn clear_e2ee_session_caches(&mut self) {
        self.e2ee_gen = self.e2ee_gen.wrapping_add(1);
        self.e2ee_attachments.clear();
        self.e2ee_attachment_order.clear();
        self.e2ee_decrypted_msgs.clear();
        self.e2ee_recovery_reveal = false;
        for path in self.e2ee_temp_files.drain(..) {
            let _ = std::fs::remove_file(&path);
        }
        if let Some(dir) = self.e2ee_temp_dir.take() {
            let _ = std::fs::remove_dir_all(&dir);
        }
        self.clear_e2ee_media_and_temp_caches();
    }

    /// Wipe all persisted E2EE keys, MLS sessions, FTS5 local indexes (Home + all visited Place servers),
    /// and temporary decrypted files on sign-out.
    pub(in crate::ui) fn wipe_e2ee_on_logout(&mut self) {
        self.home_e2ee_failed = false;
        self.place_e2ee_failed = false;
        self.channel_e2ee_failed.clear();
        self.dm_e2ee_enabled.clear();
        self.dm_e2ee_local_disabled.clear();
        if let Some(mgr) = self.home_e2ee.take() {
            mgr.wipe_on_logout();
        }
        if let Some(mgr) = self.place_e2ee.take() {
            mgr.wipe_on_logout();
        }
        NativeE2eeManager::wipe_all_persisted();
        self.clear_e2ee_session_caches();
    }
    pub(in crate::ui) fn send_home_e2ee_ops(&self, ops: Vec<E2eeClientOp>) {
        for op in ops {
            let _ = self.home_cmd_tx.send(HomeCommand::SendE2ee(op));
        }
    }

    pub fn dm_e2ee_scope(&self, with: &str) -> Option<String> {
        let me = self.home_me.as_deref()?;
        if with.is_empty() || me.is_empty() {
            return None;
        }
        let origin = self
            .home_e2ee
            .as_ref()
            .map(|m| m.origin())
            .unwrap_or(self.http.front_url.as_str());
        Some(dm_mls_scope(origin, &canonical_dm_conv_key(me, with)))
    }

    pub fn is_official_dm_target(&self, with: &str) -> bool {
        self.friends
            .iter()
            .find(|f| f.id == with)
            .is_some_and(|f| f.official)
    }

    pub fn can_enable_dm_e2ee(&self, with: &str) -> bool {
        !with.is_empty() && !self.is_official_dm_target(with) && self.home_me.is_some()
    }

    pub fn is_dm_e2ee_enabled(&self, with: &str) -> bool {
        // An already-pinned E2EE DM always overrides the server-controlled `official` flag.
        !with.is_empty() && self.home_me.is_some() && self.dm_e2ee_enabled.contains(with)
    }

    pub fn ensure_dm_e2ee_ready(&mut self, with: &str) {
        let Some(scope) = self.dm_e2ee_scope(with) else { return };
        if let Some(mgr) = self.home_e2ee.as_mut() {
            if let Some(op) = mgr.request_device_sync(&scope, with) {
                self.send_home_e2ee_ops(vec![op]);
            }
        }
    }

    pub fn set_dm_e2ee(&mut self, with: &str, enabled: bool, cx: &mut Context<Self>) {
        if !self.can_enable_dm_e2ee(with) {
            return;
        }
        let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
        let signed = self
            .dm_e2ee_scope(with)
            .and_then(|scope| self.home_e2ee.as_ref()?.sign_dm_toggle(&scope, enabled, now_ms).ok());
        if enabled {
            self.dm_e2ee_local_disabled.remove(with);
            self.dm_e2ee_enabled.insert(with.to_string());
            if let Some(mgr) = self.home_e2ee.as_mut() {
                mgr.pin_dm_e2ee(with);
                mgr.record_dm_toggle_ts(with, now_ms);
            }
        } else {
            self.dm_e2ee_local_disabled.insert(with.to_string());
            self.dm_e2ee_enabled.remove(with);
            if let Some(mgr) = self.home_e2ee.as_mut() {
                mgr.unpin_dm_e2ee(with);
                mgr.record_dm_toggle_ts(with, now_ms);
            }
        }
        let (device_id, ts, sig) = match signed {
            Some((dev, sig)) => (Some(dev), Some(now_ms), Some(sig)),
            None => (None, None, None),
        };
        let _ = self.home_cmd_tx.send(HomeCommand::SetDmE2ee {
            with: with.to_string(),
            enabled,
            device_id,
            ts,
            sig,
        });
        if enabled {
            self.ensure_dm_e2ee_ready(with);
        }
        cx.notify();
    }

    pub fn dm_e2ee_session_info(&self, with: &str) -> Option<NativeSessionInfo> {
        let scope = self.dm_e2ee_scope(with)?;
        self.home_e2ee.as_ref()?.session_info(&scope)
    }

    pub fn dm_kt_status(&self, with: &str) -> Option<rooftop_core::e2ee_store::NativeKtStatus> {
        if with.is_empty() {
            return None;
        }
        let mgr = self.home_e2ee.as_ref()?;
        let scope = self.dm_e2ee_scope(with);
        let leaves_ok = scope
            .as_deref()
            .is_none_or(|sc| mgr.scope_leaves_kt_verified(sc));
        if with.starts_with("g:") {
            let grp = self.dm_groups.iter().find(|g| g.id == with)?;
            let me = self.home_me.as_deref().unwrap_or("");
            let peers: Vec<&str> = grp
                .people
                .iter()
                .map(|p| p.id.as_str())
                .filter(|id| *id != me)
                .collect();
            if peers.is_empty() {
                return None;
            }
            let mut max_tree = 0u64;
            let mut dev_total = 0usize;
            let mut all_cons = true;
            let mut verified_count = 0usize;
            for peer in &peers {
                if let Some(st) = mgr.kt_status(peer) {
                    if st.mismatch.is_some() || !st.verified {
                        return Some(st.clone());
                    }
                    verified_count += 1;
                    max_tree = max_tree.max(st.tree_size);
                    dev_total += st.device_count;
                    all_cons &= st.consistency_verified;
                }
            }
            if !leaves_ok {
                return Some(rooftop_core::e2ee_store::NativeKtStatus {
                    verified: false,
                    tree_size: max_tree,
                    consistency_verified: false,
                    device_count: dev_total,
                    mismatch: Some("MLS group contains a leaf not verified in Key Transparency".into()),
                });
            }
            return (verified_count == peers.len()).then_some(rooftop_core::e2ee_store::NativeKtStatus {
                verified: true,
                tree_size: max_tree,
                consistency_verified: all_cons,
                device_count: dev_total,
                mismatch: None,
            });
        }
        let mut st = mgr.kt_status(with).cloned()?;
        if st.verified && !leaves_ok {
            st.verified = false;
            st.mismatch = Some("MLS group contains a leaf not verified in Key Transparency".into());
        }
        Some(st)
    }

    pub fn e2ee_vault_state(&self) -> Option<NativeVaultState> {
        self.home_e2ee.as_ref().map(|m| m.vault_state())
    }

    pub fn e2ee_recovery_key_string(&self) -> Option<String> {
        self.home_e2ee
            .as_ref()
            .and_then(|m| m.recovery_key().map(str::to_string))
    }

    pub fn ensure_dm_e2ee_synced(&mut self, with: &str) {
        let Some(scope) = self.dm_e2ee_scope(with) else { return };
        if let Some(mgr) = self.home_e2ee.as_mut() {
            if let Some(op) = mgr.request_sync(&scope, with) {
                self.send_home_e2ee_ops(vec![op]);
            }
        }
    }

    /// Process an inbound `HomeEvent::E2ee` Delivery Service operation.
    pub(in crate::ui) fn on_home_e2ee(&mut self, op: E2eeServerOp, cx: &mut Context<Self>) {
        let Some(mgr) = self.home_e2ee.as_mut() else { return };
        let outcome = mgr.handle_server_op(op);
        let state_changed = outcome.state_changed;
        self.dispatch_home_e2ee_outcome(outcome);
        if state_changed {
            self.redecrypt_all_dm_notes();
            cx.notify();
        }
    }

    pub(super) fn dispatch_home_e2ee_outcome(&mut self, outcome: E2eeStepOutcome) {
        self.send_home_e2ee_ops(outcome.outbound_ops);
        for ready in outcome.ready_sends {
            if let Some(note_id) = ready.edit_msg_id {
                let _ = self.home_cmd_tx.send(HomeCommand::EditEncrypted {
                    with: ready.target,
                    note: note_id,
                    e2ee: ready.envelope,
                });
            } else {
                let files = if ready.file_ids.is_empty() {
                    None
                } else {
                    Some(ready.file_ids)
                };
                let _ = self.home_cmd_tx.send(HomeCommand::SayEncrypted {
                    to: ready.target,
                    e2ee: ready.envelope,
                    files,
                    reply: ready.reply,
                    nonce: ready.nonce,
                    persona: None,
                });
            }
        }
        for legacy in outcome.legacy_fallbacks {
            if let Some(note_id) = legacy.edit_msg_id {
                let _ = self.home_cmd_tx.send(HomeCommand::Edit {
                    with: legacy.target,
                    note: note_id,
                    text: legacy.text,
                });
            } else {
                let files = if legacy.file_ids.is_empty() {
                    None
                } else {
                    Some(legacy.file_ids)
                };
                let _ = self.home_cmd_tx.send(HomeCommand::Say {
                    to: legacy.target,
                    text: legacy.text,
                    files,
                    file_meta: None,
                    reply: legacy.reply,
                    sound: None,
                    call: None,
                    streamed: None,
                    nonce: legacy.nonce,
                    persona: legacy.persona,
                });
            }
        }
        for (_target, nonce, err) in outcome.blocked_errors {
            if let Some(n) = nonce {
                if self.outbox.refuse(&n, Some("e2ee_required".into()), None) {
                    self.persist_outbox();
                }
            }
            self.push_toast(blocked_send_text(err, Words::new(self.store.lang)));
        }
        self.tell_kt_alerts_scoped(outcome.kt_alerts, false);
    }

    /// Says what a Key Transparency alert is about, never which account or device: those stay out of the log too.
    pub(super) fn tell_kt_alerts_scoped(
        &mut self,
        alerts: Vec<(String, KtAlertCode, String)>,
        is_place: bool,
    ) {
        let has_home = self.home_e2ee.is_some();
        let mut shown: Vec<KtAlertCode> = Vec::new();
        for (_owner, code, reason) in alerts {
            if !should_toast_kt_alert(code, is_place, has_home) {
                crate::diag::log("e2ee/kt place notice: NewDevice");
                continue;
            }
            if shown.contains(&code) {
                continue;
            }
            shown.push(code);
            crate::diag::log(format!("e2ee/kt alert: {code:?}"));
            let text = kt_alert_text(code, &reason, Words::new(self.store.lang));
            self.push_toast(text);
        }
    }

    pub(in crate::ui) fn attachment_descriptor_key(&self, is_dm: bool, file_id: &str) -> String {
        let origin = if is_dm {
            self.home_e2ee
                .as_ref()
                .map(|m| m.origin())
                .unwrap_or(self.http.front_url.as_str())
        } else {
            self.active_server_url.as_str()
        };
        format!("{}|{file_id}", origin.trim().to_ascii_lowercase())
    }

    pub(in crate::ui) fn record_attachment_descriptors(&mut self, is_dm: bool, descriptors: &[E2eeAttachmentDescriptor]) {
        if descriptors.is_empty() {
            return;
        }
        for d in descriptors {
            let key = self.attachment_descriptor_key(is_dm, &d.id);
            let is_new = !self.e2ee_attachments.contains_key(&key);
            self.e2ee_attachments.insert(key.clone(), d.clone());
            self.clear_decrypted_attachment_failure(is_dm, &d.id);
            if is_new {
                self.e2ee_attachment_order.push_back(key);
            }
            while self.e2ee_attachments.len() > MAX_ATTACHMENT_DESCRIPTORS {
                if let Some(oldest) = self.e2ee_attachment_order.pop_front() {
                    self.e2ee_attachments.remove(&oldest);
                } else {
                    break;
                }
            }
        }
    }

    /// Classify an undecrypted DM/group note's E2EE status for honest UI rendering.
    pub(in crate::ui) fn dm_e2ee_unreadable_reason(
        &self,
        with: &str,
        env: &rooftop_core::e2ee::EncryptedMessageEnvelope,
    ) -> E2eeUnreadableReason {
        if self.home_e2ee_failed {
            return E2eeUnreadableReason::StoreUnavailable;
        }
        let Some(scope) = self.dm_e2ee_scope(with) else {
            return E2eeUnreadableReason::Syncing;
        };
        let Some(mgr) = self.home_e2ee.as_ref() else {
            return E2eeUnreadableReason::Syncing;
        };
        mgr.classify_unreadable(&scope, env.epoch)
    }

    /// Decrypt an incoming DM/Group `DirectNote` in place (historical/cached mode).
    pub(in crate::ui) fn decrypt_dm_note(&mut self, with: &str, note: &mut DirectNote) {
        let is_edit = note.edited.is_some();
        self.decrypt_dm_note_mode(with, note, false, is_edit);
    }

    /// Decrypt an incoming DM/Group `DirectNote` with explicit live-revocation & edit-swap checks.
    pub(in crate::ui) fn decrypt_dm_note_mode(
        &mut self,
        with: &str,
        note: &mut DirectNote,
        is_live: bool,
        is_edit: bool,
    ) {
        self.decrypt_dm_note_inner(with, note, is_live, is_edit, self.home_live);
    }

    fn decrypt_dm_note_inner(
        &mut self,
        with: &str,
        note: &mut DirectNote,
        is_live: bool,
        is_edit: bool,
        send_ops: bool,
    ) {
        let Some(env) = note.e2ee.clone() else {
            // Block live plaintext injection into an active E2EE DM/Group conversation.
            if is_live
                && note.system != Some(true)
                && note.call != Some(true)
                && self.is_dm_e2ee_enabled(with)
            {
                let w = Words::new(self.store.lang);
                note.text = w
                    .t(
                        "Message non chiffré bloqué dans cette conversation chiffrée.",
                        "Unencrypted message blocked in this encrypted conversation.",
                    )
                    .to_string();
                note.files = None;
            }
            return;
        };
        let Some(scope) = self.dm_e2ee_scope(with) else { return };
        let w = Words::new(self.store.lang);
        let Some(mgr) = self.home_e2ee.as_mut() else {
            let reason = if self.home_e2ee_failed {
                E2eeUnreadableReason::StoreUnavailable
            } else {
                E2eeUnreadableReason::Syncing
            };
            note.text = e2ee_unreadable_plain_text(reason, w).to_string();
            note.files = None;
            return;
        };
        let (dec, sync_op) = mgr.decrypt_envelope_with_mode(
            &scope,
            with,
            &note.from,
            &env,
            note.id,
            &note.name,
            note.at,
            is_live,
            is_edit,
        );
        let unreadable_reason = dec
            .is_none()
            .then(|| mgr.classify_unreadable(&scope, env.epoch));
        if send_ops {
            if let Some(op) = sync_op {
                self.send_home_e2ee_ops(vec![op]);
            }
        }
        if let Some(parsed) = dec {
            self.e2ee_decrypted_msgs.insert(format!("{scope}:{}", note.id));
            note.persona = parsed.appearance.map(|a| a.into_persona());
            note.text = parsed.text;
            if !parsed.attachments.is_empty() {
                self.record_attachment_descriptors(true, &parsed.attachments);
                note.files = Some(
                    parsed
                        .attachments
                        .iter()
                        .map(descriptor_to_file_ref)
                        .collect(),
                );
            } else {
                note.files = None;
            }
        } else {
            let reason = unreadable_reason.unwrap_or(E2eeUnreadableReason::Syncing);
            note.text = e2ee_unreadable_plain_text(reason, w).to_string();
            note.files = None;
        }
    }

    pub(super) fn redecrypt_all_dm_notes(&mut self) {
        self.redecrypt_all_dm_notes_with_ops(self.home_live);
    }

    fn redecrypt_all_dm_notes_with_ops(&mut self, send_ops: bool) {
        let keys: Vec<String> = self.dm_notes.keys().cloned().collect();
        for with in keys {
            let scope = self.dm_e2ee_scope(&with);
            let mut list = std::mem::take(self.dm_notes.entry(with.clone()).or_default());
            for note in &mut list {
                if note.e2ee.is_some() {
                    let already_plain = !note.text.is_empty() || note.files.is_some();
                    if already_plain {
                        if let Some(ref sc) = scope {
                            if self.e2ee_decrypted_msgs.contains(&format!("{sc}:{}", note.id)) {
                                continue;
                            }
                        }
                    }
                    let is_edit = note.edited.is_some();
                    self.decrypt_dm_note_inner(&with, note, false, is_edit, send_ops);
                }
            }
            self.dm_notes.insert(with.clone(), list);
            if let Some(mut pins) = self.dm_pins.remove(&with) {
                // Never skipped as already read: that says the line of the conversation was, not this copy of it.
                for note in &mut pins {
                    let is_edit = note.edited.is_some();
                    self.decrypt_dm_note_inner(&with, note, false, is_edit, send_ops);
                }
                self.dm_pins.insert(with, pins);
            }
        }
    }

    pub(in crate::ui) fn forget_e2ee_message(&mut self, is_dm: bool, target: &str, msg_id: u64) {
        if is_dm {
            if let Some(scope) = self.dm_e2ee_scope(target) {
                if let Some(mgr) = self.home_e2ee.as_mut() {
                    mgr.forget_message(&scope, msg_id);
                }
            }
        } else {
            let scope = self.channel_e2ee_scope(target);
            if let Some(mgr) = self.place_e2ee.as_mut() {
                mgr.forget_message(&scope, msg_id);
            }
        }
    }

    /// Query the on-device SQLite FTS5 index for a DM conversation (or all DMs when `with` is `None`)
    /// and convert hits into `Message` rows.
    pub(in crate::ui) fn local_fts_search_dm(
        &self,
        with: Option<&str>,
        q: &str,
        oldest_first: bool,
    ) -> Vec<Message> {
        let Some(mgr) = self.home_e2ee.as_ref() else {
            return Vec::new();
        };
        let hits = mgr.search.search(with, q, oldest_first, 50);
        hits.into_iter()
            .map(|h| {
                let name = if !h.name.is_empty() { h.name } else { self.home_person_name(&h.author) };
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
                    channel: format!("dm:{}", h.target),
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

    /// Merge on-device decrypted FTS5 results with server search results, deduplicating by `(channel, id)`.
    pub(in crate::ui) fn merge_local_and_server_search(
        server: Vec<Message>,
        local: Vec<Message>,
        oldest_first: bool,
    ) -> Vec<Message> {
        if local.is_empty() {
            return server;
        }
        let mut seen: std::collections::HashSet<(String, u64)> =
            std::collections::HashSet::with_capacity(server.len() + local.len());
        let mut combined = Vec::with_capacity(server.len() + local.len());
        for m in local.into_iter().chain(server.into_iter()) {
            if seen.insert((m.channel.clone(), m.id)) {
                combined.push(m);
            }
        }
        if oldest_first {
            combined.sort_by_key(|m| (m.at, m.id));
        } else {
            combined.sort_by_key(|m| (std::cmp::Reverse(m.at), std::cmp::Reverse(m.id)));
        }
        combined
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blocked_send_is_said_in_the_language_read() {
        let said = |lang| blocked_send_text(KT_BLOCKED.to_string(), Words::new(lang));
        assert_eq!(said(Lang::Fr), "Envoi bloqué : vérification Key Transparency échouée.");
        assert_eq!(said(Lang::En), "Send blocked: Key Transparency verification failed.");
    }
}
