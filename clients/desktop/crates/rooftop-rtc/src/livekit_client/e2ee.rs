//! The encryption of a call, on the desktop. What to answer the server is decided in `rooftop_crypto::voice_call`, the
//! one logic every app runs; here is what only this app can do: put the keys in LiveKit, send, wait.

use std::{
    sync::{
        Arc,
        atomic::{AtomicI32, Ordering},
    },
    time::{Duration, Instant},
};

use livekit::{
    Room,
    e2ee::key_provider::{KeyDerivationAlgorithm, KeyProvider, KeyProviderOptions},
    id::ParticipantIdentity,
};
use rooftop_core::mls::{MlsClientOp, MlsServerMsg, MlsServerOp, VOICE_SFRAME_KEY_RING_SIZE, VOICE_SFRAME_RATCHET_SALT};
use rooftop_crypto::{
    VoiceEpochSnapshot, key_from_b64,
    voice_call::{CallAct, CallEvent, CallStatus, VoiceCall},
};
use tokio::sync::mpsc;

use super::messages::{InternalMediaEvt, MediaEvent};

/// Build a LiveKit per-participant HKDF KeyProvider wire-compatible with `livekit-client` JS.
pub(super) fn build_sframe_key_provider() -> KeyProvider {
    KeyProvider::new(KeyProviderOptions {
        // Every key comes from the group, none is derived from the one before. Looking for derived keys, the decoder ends
        // by putting the key it began with back in place, over the new one that came meanwhile.
        ratchet_window_size: 0,
        ratchet_salt: VOICE_SFRAME_RATCHET_SALT.as_bytes().to_vec(),
        failure_tolerance: -1,
        key_ring_size: VOICE_SFRAME_KEY_RING_SIZE,
        key_derivation_algorithm: KeyDerivationAlgorithm::HKDF,
    })
}

/// Synchronize all active local sender `FrameCryptor`s to `key_index` (called on epoch rotation
/// and immediately whenever a local mic, camera, or screen track finishes publishing).
pub(super) fn sync_local_frame_cryptors(room: &Room, key_index: i32) {
    let local_id = room.local_participant().identity();
    for ((pid, _), fc) in room.e2ee_manager().frame_cryptors() {
        if pid == local_id {
            fc.set_key_index(key_index);
        }
    }
}

/// What the call heard of the server, for the error reports: counts and durations, never an id nor a key.
#[derive(Default)]
struct ServerWord {
    /// Times the connection came back during this call.
    backs: u32,
    /// Since the last of them: when it was, what the server said, and how many times it said where the group stands.
    /// Told and yet « unanswered », it answered a former request of ours; silent, it said nothing, or too late.
    back_at: Option<u64>,
    said: u32,
    states: u32,
    /// When it last said anything, and when new keys were last put in place: an app cut off without knowing it hears
    /// neither, while the others change keys.
    word_at: Option<u64>,
    keys_at: Option<u64>,
}

impl ServerWord {
    fn hear(&mut self, now: u64, event: &CallEvent) {
        match event {
            CallEvent::Back => {
                *self = Self { backs: self.backs + 1, back_at: Some(now), word_at: self.word_at, keys_at: self.keys_at, ..Self::default() }
            },
            CallEvent::Server { op } => {
                self.said += 1;
                self.word_at = Some(now);
                self.states += u32::from(matches!(op.op, MlsServerOp::State { .. }));
            }
            _ => {}
        }
    }

    /// `standing` is where the handshake stood when it went wrong, before the call asked for new keys. The numbers come
    /// after « more: », so that the same reason is not sent again for having other ones.
    fn alert(&self, reason: &str, standing: &str, unread: &str, now: u64) -> String {
        let ago = |at: Option<u64>| at.map_or("never".into(), |at| format!("{}ms", now.saturating_sub(at)));
        let (back, word, keys) = (ago(self.back_at), ago(self.word_at), ago(self.keys_at));
        format!("{reason} more: {standing} back={back} said={} states={} backs={} open={}s word={word} keys={keys} unread={unread}", self.said, self.states, self.backs, now / 1000)
    }
}

pub(super) struct VoiceE2eeEngine {
    channel: String,
    is_home: bool,
    call: VoiceCall,
    opened: Instant,
    word: ServerWord,
    /// What cannot be read right now, for the error reports: kinds and sizes, never an id.
    pub(super) unread: String,
    mls_required: bool,
    status: CallStatus,
    key_provider: KeyProvider,
    key_index: Arc<AtomicI32>,
    ready_notify: Arc<tokio::sync::Notify>,
    evt_tx: mpsc::UnboundedSender<MediaEvent>,
    int_tx: mpsc::UnboundedSender<InternalMediaEvt>,
    call_gen: u64,
    /// Comes back when the call asked to be woken.
    wake: Option<tokio::task::JoinHandle<()>>,
}

impl Drop for VoiceE2eeEngine {
    fn drop(&mut self) {
        if let Some(wake) = self.wake.take() {
            wake.abort();
        }
    }
}

impl VoiceE2eeEngine {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn new(
        channel: String,
        is_home: bool,
        identity: String,
        scope: String,
        key_provider: KeyProvider,
        key_index: Arc<AtomicI32>,
        ready_notify: Arc<tokio::sync::Notify>,
        evt_tx: mpsc::UnboundedSender<MediaEvent>,
        int_tx: mpsc::UnboundedSender<InternalMediaEvt>,
        call_gen: u64,
        mls_required: bool,
        room: &Room,
    ) -> Result<Self, String> {
        let call = VoiceCall::new(&identity, &scope, mls_required).map_err(|e| e.to_string())?;
        let mut engine = Self {
            channel,
            is_home,
            call,
            opened: Instant::now(),
            word: ServerWord::default(),
            unread: "none".into(),
            mls_required,
            status: CallStatus::default(),
            key_provider,
            key_index,
            ready_notify,
            evt_tx,
            int_tx,
            call_gen,
            wake: None,
        };
        engine.feed(Some(room), CallEvent::Start);
        Ok(engine)
    }

    pub(super) fn is_ready(&self) -> bool {
        self.status.ready || self.status.clear
    }

    /// The server had 1.5 s to speak of encryption and did not: an older one, the call goes on in clear and says so.
    pub(super) fn enter_legacy_fallback_if_unseen(&mut self, room: &Room) {
        self.feed(Some(room), CallEvent::NoAnswer);
    }

    pub(super) fn is_mls_required(&self) -> bool {
        self.mls_required
    }

    pub(super) fn channel(&self) -> &str {
        &self.channel
    }

    pub(super) fn is_home(&self) -> bool {
        self.is_home
    }

    pub(super) fn is_e2ee_locked(&self) -> bool {
        self.status.locked || self.mls_required
    }

    /// Before the first keys, on a server that encrypts: nothing may leave yet.
    pub(super) fn blocks_plaintext_publish(&self) -> bool {
        !self.status.may_send
    }

    pub(super) fn seen_mls_server(&self) -> bool {
        self.status.seen
    }

    pub(super) fn is_degraded(&self) -> bool {
        self.status.degraded
    }

    /// Says again where the call stands (used when returning to a still-live call after an aborted switch).
    pub(super) fn replay_state(&self) {
        let _ = self.evt_tx.send(MediaEvent::E2eeStateChanged {
            channel: self.channel.clone(),
            is_home: self.is_home,
            state: self.status.state.clone(),
        });
    }

    /// The connection to the server is back while the call went on, and our seat said again.
    pub(super) fn on_signaling_reconnected(&mut self, room: &Room) {
        self.feed(Some(room), CallEvent::Back);
    }

    /// The server gave a new pass for the call that goes on.
    pub(super) fn on_pass_renewed(&mut self, room: &Room) {
        self.feed(Some(room), CallEvent::Again);
    }

    pub(super) fn tick(&mut self, room: &Room) {
        self.feed(Some(room), CallEvent::Tick);
    }

    pub(super) fn handle_server_op(&mut self, room: &Room, op: MlsServerMsg) {
        self.feed(Some(room), CallEvent::Server { op });
    }

    pub(super) fn set_live_peers(&mut self, room: &Room, peer_ids: impl IntoIterator<Item = String>) {
        self.feed(Some(room), CallEvent::Peers { ids: peer_ids.into_iter().collect() });
    }

    /// Whether what someone sends can be read, each time it changes.
    pub(super) fn heard(&mut self, room: &Room, id: String, ok: bool) {
        self.feed(Some(room), CallEvent::Heard { id, ok });
    }

    fn feed(&mut self, room: Option<&Room>, event: CallEvent) {
        let mut next_event = Some(event);
        let mut next = None;
        while let Some(event) = next_event.take() {
            let now = self.opened.elapsed().as_millis() as u64;
            self.word.hear(now, &event);
            let standing = self.call.report();
            let held = self.call.snapshot().map(|s| s.epoch);
            let step = self.call.feed(now, event);
            next = step.next;
            for act in step.acts {
                if let CallAct::Keys { seq, snapshot, departed, shred_b64 } = act {
                    let done = self.install_keys(room, &snapshot, &departed, shred_b64.as_deref());
                    if let Err(err) = &done {
                        rooftop_core::diag::log(format!("voice e2ee key install failed (failing closed): {err}"));
                    }
                    // The same keys put in place again are not new ones.
                    if done.is_ok() && held != Some(snapshot.epoch) {
                        self.word.keys_at = Some(now);
                    }
                    next_event = Some(CallEvent::Installed { seq, ok: done.is_ok() });
                } else {
                    self.obey(room, act, &standing, now);
                }
            }
        }
        if let Some(wake) = self.wake.take() {
            wake.abort();
        }
        if let Some(ms) = next {
            let (int_tx, call_gen) = (self.int_tx.clone(), self.call_gen);
            self.wake = Some(tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(ms)).await;
                let _ = int_tx.send(InternalMediaEvt::E2eeWatchdogTick { call_gen });
            }));
        }
    }

    fn obey(&mut self, room: Option<&Room>, act: CallAct, standing: &str, now: u64) {
        match act {
            CallAct::Send { op } => self.send_mls(op),
            CallAct::Encrypt { on } => {
                if let Some(room) = room {
                    room.e2ee_manager().set_enabled(on);
                }
            }
            CallAct::Status { status } => {
                self.status = status;
                if self.status.ready || self.status.clear || self.status.degraded {
                    self.ready_notify.notify_waiters();
                }
                self.replay_state();
            }
            CallAct::Note { reason, detail } => {
                rooftop_core::diag::log(format!("voice e2ee: {reason} {detail} ({})", self.call.report()));
                // The call repairs itself, and yet should never have to: worth a report.
                if matches!(reason.as_str(), "mls_unreadable" | "mls_back_unanswered" | "mls_commit_refused" | "mls_op_error_exhausted" | "mls_scope_mismatch") {
                    let detail = self.word.alert(&reason, standing, &self.unread, now);
                    let _ = self.evt_tx.send(MediaEvent::HealthAlert { tag: "voice_keys", detail });
                }
            }
            CallAct::Keys { .. } => {}
        }
    }

    fn install_keys(
        &self,
        room: Option<&Room>,
        snap: &VoiceEpochSnapshot,
        departed: &[String],
        shred_b64: Option<&str>,
    ) -> Result<(), String> {
        let key_index = i32::from(snap.key_index) % VOICE_SFRAME_KEY_RING_SIZE;
        let mut decoded = Vec::with_capacity(snap.sender_keys.len());
        for entry in &snap.sender_keys {
            let raw = entry.key_bytes().map_err(|e| format!("invalid sender key for {}: {e}", entry.identity))?;
            decoded.push((ParticipantIdentity(entry.identity.clone()), raw.to_vec()));
        }
        let shred_bytes = match shred_b64 {
            Some(shred) => Some(key_from_b64(shred).map_err(|e| e.to_string())?.to_vec()),
            None => None,
        };
        let shred_key: Option<Vec<u8>> = shred_bytes.or_else(|| {
            rooftop_crypto::vault::generate_amk().ok().map(|b| b.to_vec())
        });
        if let Some(ref shred) = shred_key {
            for id in departed {
                let pid = ParticipantIdentity(id.clone());
                for slot in 0..VOICE_SFRAME_KEY_RING_SIZE {
                    self.key_provider.set_key(&pid, slot, shred.clone());
                }
            }
        }
        // Keep only the current epoch slot and the immediately preceding slot (for in-flight packets),
        // shredding all older ring slots for remaining members so media forward secrecy advances on each epoch.
        let prev_slot = (key_index + VOICE_SFRAME_KEY_RING_SIZE - 1) % VOICE_SFRAME_KEY_RING_SIZE;
        for (pid, key) in decoded {
            if let Some(ref shred) = shred_key {
                for slot in 0..VOICE_SFRAME_KEY_RING_SIZE {
                    if slot != key_index && slot != prev_slot {
                        self.key_provider.set_key(&pid, slot, shred.clone());
                    }
                }
            }
            self.key_provider.set_key(&pid, key_index, key);
        }
        self.key_index.store(key_index, Ordering::Release);
        if let Some(r) = room {
            sync_local_frame_cryptors(r, key_index);
            r.e2ee_manager().set_enabled(true);
        }
        Ok(())
    }

    fn send_mls(&self, op: MlsClientOp) {
        let _ = self.evt_tx.send(MediaEvent::MlsOutbound {
            channel: self.channel.clone(),
            is_home: self.is_home,
            op,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::{CallAct, CallEvent, MlsServerMsg, MlsServerOp, ServerWord, VoiceCall, build_sframe_key_provider};

    /// What someone says on a key we do not hold yet is refused, and the key comes while it is being refused: it must stay.
    /// A decoder that puts the key it began with back in place leaves them unheard until the next change of keys.
    #[test]
    fn a_key_that_comes_while_the_old_one_fails_is_kept() {
        let (old, new) = (vec![1u8; 32], vec![2u8; 32]);
        let theirs = build_sframe_key_provider();
        theirs.set_key(&"peer".into(), 2, new.clone());
        let said = theirs.data_packet_cryptor().encrypt("peer", 2, b"hello").unwrap();
        let mut lost = 0;
        for round in 0..200u64 {
            let ours = build_sframe_key_provider();
            ours.set_key(&"peer".into(), 2, old.clone());
            let ear = ours.data_packet_cryptor();
            std::thread::scope(|scope| {
                scope.spawn(|| for _ in 0..20 { let _ = ear.decrypt("peer", &said); });
                std::thread::sleep(std::time::Duration::from_micros(round * 5));
                ours.set_key(&"peer".into(), 2, new.clone());
            });
            lost += u32::from(ear.decrypt("peer", &said).is_err());
        }
        assert_eq!(lost, 0, "the new key was lost {lost} times out of 200");
    }

    /// Alone in a call that already holds its keys, then the connection drops and comes back at 60 s, at a server that
    /// says nothing, or answers a `former` request. What the alert 3 s later tells.
    fn alert_after_a_return(former: bool) -> String {
        let state = |ask| CallEvent::Server {
            op: MlsServerMsg {
                ask: Some(ask),
                op: MlsServerOp::State {
                    suite: String::new(),
                    epoch: 0,
                    committer: "alice-account".into(),
                    in_group: vec!["alice-account".into()],
                    pending: vec![],
                    pending_removes: vec![],
                    legacy_peers: vec![],
                    reset: None,
                },
            },
        };
        let mut call = VoiceCall::new("alice-account", "rooftop-voice-v1:4:test:room", true).unwrap();
        let mut word = ServerWord::default();
        let mut alert = None;
        let mut feed = |now: u64, event: CallEvent| {
            word.hear(now, &event);
            let standing = call.report();
            let mut asked = None;
            for act in call.feed(now, event).acts {
                match act {
                    CallAct::Send { op: rooftop_core::mls::MlsClientOp::Join { ask, .. } } => asked = ask,
                    CallAct::Keys { seq, .. } => drop(call.feed(now, CallEvent::Installed { seq, ok: true })),
                    CallAct::Note { reason, .. } if reason == "mls_back_unanswered" => alert = Some(word.alert(&reason, &standing, "none", now)),
                    _ => {}
                }
            }
            asked
        };
        let ask = feed(0, CallEvent::Start).unwrap();
        feed(10, state(ask));
        feed(60_000, CallEvent::Back);
        if former {
            feed(60_100, state(ask - 1));
        }
        feed(63_020, CallEvent::Tick);
        alert.expect("an alert")
    }

    #[test]
    fn the_alert_says_whether_the_server_was_silent_or_answered_something_else() {
        let silent = alert_after_a_return(false);
        assert_eq!(silent, "mls_back_unanswered more: seen=yes committer=yes rekeys=0 group=1 pending=0 back=3020ms said=0 states=0 backs=1 open=63s word=63010ms keys=never unread=none");
        let former = alert_after_a_return(true);
        assert!(former.contains(" said=1 states=1 ") && !former.contains("alice"), "{former}");
    }
}
