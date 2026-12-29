//! One person's side of an encrypted call: what to answer the server, which keys to install, when to ask again.
//!
//! Every app runs this one. It was written four times before, once per app, and each had its own way of falling silent.
//! It has no clock, no network and no media: it is fed what happens with the time it is (`feed`), and answers what to do
//! (`CallAct`). A test can therefore play a whole call in no time, cuts and restarts included:
//! `src/runtime/crypto/voice-mls-chaos.test.ts` plays thousands of them, against the real server code.

use std::collections::{BTreeMap, BTreeSet};

use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
use serde::{Deserialize, Serialize};

use crate::voice_wire::{
    MlsClientOp, MlsServerMsg, MlsServerOp, VoiceE2eeState, VoiceE2eeStatus, VoiceE2eeWarning,
};
use crate::{CryptoError, PendingKeyPackage, StagedVoiceCommit, VOICE_MLS_SUITE_ID, VoiceEpochSnapshot, VoiceMlsSession};

/// Without an answer to our commit after this, we ask to be let in afresh.
const IN_FLIGHT_MS: u64 = 5_000;
/// Without a way into the group after this, we ask again.
const WELCOME_MS: u64 = 10_000;
const WELCOME_RETRIES: u8 = 2;
/// Asked less than this ago: what we just heard may have left before our request arrived, its answer is on its way.
const ANSWER_MS: u64 = 3_000;
/// The app was given keys and does not say they are in place.
const INSTALL_MS: u64 = 5_000;
/// A call that lost its keys never gives up: four tries close together, then one a minute.
const RECOVERY_MS: u64 = 15_000;
const RECOVERY_SLOW_MS: u64 = 60_000;
const RECOVERY_FAST_TRIES: u32 = 4;
/// The keys change this often even when nobody comes or goes.
const RATCHET_MS: u64 = 5 * 60_000;
/// A server that never spoke of encryption is asked again after these, in case our first words were lost.
const PROBES_MS: [u64; 2] = [5_000, 10_000];
const OP_ERROR_RETRIES: u8 = 2;
/// A voice arrives and stays unreadable: after this, our keys are put in place again.
const UNREAD_MS: u64 = 4_000;
/// Still unreadable, and not only one voice among many: the keys we hold are not the others'. We ask to be let in afresh.
const UNREAD_ASK_MS: u64 = 9_000;
/// Then less and less often: the fault may be on the other side.
const UNREAD_AGAIN_MS: [u64; 4] = [0, 20_000, 60_000, 5 * 60_000];

/// What happens to a call.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "on", rename_all = "snake_case")]
pub enum CallEvent {
    /// The call opens.
    Start,
    /// The server said something.
    Server { op: MlsServerMsg },
    /// Time passed: `CallStep::next` says when to come back.
    Tick,
    /// The connection to the server is back, and our seat said again. What we asked before it dropped may be lost.
    Back,
    /// The same call goes on under a new pass: say again only what never left.
    Again,
    /// Start over, whatever we hold.
    Resync,
    /// The last message could not leave: the connection is down.
    SendFailed,
    /// The keys of `CallAct::Keys` are in place, or could not be.
    Installed { seq: u64, ok: bool },
    /// Who the media server says is in the room.
    Peers { ids: Vec<String> },
    /// Someone's voice or picture reaches us, and the media layer can read it, or cannot. Said when it changes.
    Heard { id: String, ok: bool },
    /// The app waited for the server to speak of encryption, and it did not: an old one, the call goes on without.
    NoAnswer,
}

/// What the app has to do, in this order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "act", rename_all = "snake_case")]
pub enum CallAct {
    Send { op: MlsClientOp },
    /// Put these keys in place, then say `CallEvent::Installed`. `departed` left the group: every slot of theirs is
    /// overwritten with `shred_b64`, so that nothing sent under their old keys can be heard again.
    Keys {
        seq: u64,
        snapshot: VoiceEpochSnapshot,
        departed: Vec<String>,
        shred_b64: Option<String>,
    },
    /// Encrypt what leaves, or not (only for a server that never spoke of encryption). A call starts encrypted.
    Encrypt { on: bool },
    Status { status: CallStatus },
    /// For the app's log and its error reports.
    Note { reason: String, detail: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CallStatus {
    pub state: VoiceE2eeState,
    /// We hold the group's current keys.
    pub ready: bool,
    /// Keys were in place at least once: this call never goes back to clear sound.
    pub locked: bool,
    /// The server never spoke of encryption: the call is in clear.
    pub clear: bool,
    /// The server spoke of encryption.
    pub seen: bool,
    /// The keys were lost: we ask for new ones, now and then, until they come.
    pub degraded: bool,
    /// The microphone and the camera may open.
    pub may_send: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CallStep {
    pub acts: Vec<CallAct>,
    /// Come back with `CallEvent::Tick` in this many milliseconds.
    pub next: Option<u64>,
}

struct InFlight {
    target: u64,
    since: u64,
    adds: BTreeMap<String, String>,
    removes: BTreeSet<String>,
}

struct Install {
    seq: u64,
    until: u64,
    snapshot: VoiceEpochSnapshot,
}

pub struct VoiceCall {
    identity: String,
    scope: String,
    /// The server announced encryption when it gave the pass: its silence is never taken for an old server's.
    required: bool,
    started: bool,
    session: Option<VoiceMlsSession>,
    now: u64,
    acts: Vec<CallAct>,

    committer: String,
    legacy_peers: Vec<String>,
    group_size: usize,
    seen: bool,
    locked: bool,
    clear: bool,
    degraded: bool,

    /// The number of our last request. It starts anywhere: a former self has other numbers.
    ask: u64,
    asked_at: Option<u64>,
    last_rekey_at: Option<u64>,
    /// A request of ours never left.
    ask_dropped: bool,
    rekeys: u32,

    pending_adds: BTreeMap<String, String>,
    pending_removes: BTreeSet<String>,
    in_flight: Option<InFlight>,
    /// The server gave its whole list since our commit left: what that commit carried is in it, if still wanted.
    queue_told: bool,
    /// The commit in flight left on a connection since dropped: its answer comes at our return, or never.
    answer_lost: bool,
    /// Someone else's commit, come while ours was in flight.
    deferred: Option<(u64, String, String)>,
    /// Commits refused in a row.
    conflicts: u32,

    merged_epoch: Option<u64>,
    snapshot: Option<VoiceEpochSnapshot>,
    install: Option<Install>,
    seq: u64,
    /// Who the app holds keys of.
    holding: BTreeSet<String>,
    live: BTreeSet<String>,
    live_known: bool,

    welcome_at: Option<u64>,
    recovery_at: Option<u64>,
    probe_at: Option<u64>,
    conflict_at: Option<u64>,
    ratchet_at: Option<u64>,
    /// Back in the call: by then the server has said where the group stands, or it no longer knows us.
    word_at: Option<u64>,
    /// Whose media reaches us and cannot be read, since when.
    unread: BTreeMap<String, u64>,
    /// Our keys were put in place again for them, in vain so far.
    unread_retried: bool,
    unread_asked_at: Option<u64>,
    unread_asks: usize,
    welcome_retries: u8,
    reject_retries: u8,
    op_errors: u8,
    recoveries: u32,
    probes: usize,

    status: CallStatus,
}

impl VoiceCall {
    pub fn new(identity: &str, scope: &str, required: bool) -> Result<Self, CryptoError> {
        let session = VoiceMlsSession::new(identity, scope)?;
        let start = session.random_shred_key()?;
        let ask = start[..5].iter().fold(0u64, |n, b| (n << 8) | u64::from(*b));
        Ok(Self {
            identity: identity.to_string(),
            scope: scope.to_string(),
            required,
            started: false,
            session: Some(session),
            now: 0,
            acts: Vec::new(),
            committer: String::new(),
            legacy_peers: Vec::new(),
            group_size: 0,
            seen: false,
            locked: false,
            clear: false,
            degraded: false,
            ask,
            asked_at: None,
            last_rekey_at: None,
            ask_dropped: false,
            rekeys: 0,
            pending_adds: BTreeMap::new(),
            pending_removes: BTreeSet::new(),
            in_flight: None,
            queue_told: false,
            answer_lost: false,
            deferred: None,
            conflicts: 0,
            merged_epoch: None,
            snapshot: None,
            install: None,
            seq: 0,
            holding: BTreeSet::new(),
            live: BTreeSet::from([identity.to_string()]),
            live_known: false,
            welcome_at: None,
            recovery_at: None,
            probe_at: None,
            conflict_at: None,
            ratchet_at: None,
            word_at: None,
            unread: BTreeMap::new(),
            unread_retried: false,
            unread_asked_at: None,
            unread_asks: 0,
            welcome_retries: 0,
            reject_retries: 0,
            op_errors: 0,
            recoveries: 0,
            probes: 0,
            status: CallStatus::default(),
        })
    }

    /// `now_ms` only has to go forward: any clock does.
    pub fn feed(&mut self, now_ms: u64, event: CallEvent) -> CallStep {
        self.now = self.now.max(now_ms);
        match event {
            CallEvent::Start => self.start(),
            _ if !self.started => {}
            CallEvent::Server { op } => self.server(op),
            CallEvent::Tick => self.tick(),
            CallEvent::Back => self.back(),
            CallEvent::Again => {
                if self.ask_dropped || self.snapshot.is_none() {
                    self.resync();
                } else {
                    self.flush();
                }
            }
            CallEvent::Resync => self.resync(),
            CallEvent::SendFailed => self.send_failed(),
            CallEvent::Installed { seq, ok } => self.installed(seq, ok),
            CallEvent::Peers { ids } => {
                self.live = ids.into_iter().collect();
                self.live.insert(self.identity.clone());
                self.live_known = true;
                let live = &self.live;
                self.unread.retain(|id, _| live.contains(id));
            }
            CallEvent::Heard { id, ok } => self.heard(id, ok),
            CallEvent::NoAnswer => self.no_answer(),
        }
        self.say_status();
        CallStep { acts: std::mem::take(&mut self.acts), next: self.next() }
    }

    pub fn status(&self) -> &CallStatus {
        &self.status
    }

    pub fn snapshot(&self) -> Option<&VoiceEpochSnapshot> {
        self.snapshot.as_ref()
    }

    /// Where the handshake stands, for an error report: coarse sizes, never an id nor a key.
    pub fn report(&self) -> String {
        let size = |n: usize| match n {
            0 | 1 => n.to_string(),
            2..=4 => "2-4".into(),
            5..=9 => "5-9".into(),
            _ => "10+".into(),
        };
        let yes = |is: bool| if is { "yes" } else { "no" };
        format!(
            "seen={} committer={} rekeys={} group={} pending={}",
            yes(self.seen),
            yes(self.committer == self.identity),
            self.rekeys,
            size(self.group_size),
            size(self.pending_adds.len()),
        )
    }

    // ---- what happens

    fn start(&mut self) {
        if self.started {
            return;
        }
        self.started = true;
        self.ratchet_at = Some(self.now + RATCHET_MS);
        self.arm_welcome();
        self.request(false);
    }

    fn back(&mut self) {
        self.answer_lost = self.in_flight.is_some();
        if self.clear && !self.seen {
            // Nothing says this server knows encryption: the call goes on in clear, and we ask once more.
            self.probes = 0;
            self.probe();
        } else if self.snapshot.is_none() || self.ask_dropped {
            self.resync();
        } else {
            // It says where the group stands to whoever comes back. Silent, it no longer knows us: it crashed, and the
            // others make a new group without us while all looks well here.
            self.word_at = Some(self.now + ANSWER_MS);
        }
    }

    fn resync(&mut self) {
        self.leave_clear();
        self.degraded = false;
        self.forget_retries();
        self.rekey();
    }

    fn send_failed(&mut self) {
        if self.in_flight.is_some() {
            // The server never saw it. At our return it says who still waits, and we commit again.
            self.drop_in_flight(true);
            self.unstage();
        } else {
            self.ask_dropped = true;
            self.asked_at = None;
        }
    }

    fn no_answer(&mut self) {
        if self.seen || self.locked || self.required || self.clear {
            return;
        }
        self.welcome_at = None;
        self.go_clear();
    }

    fn probe(&mut self) {
        self.probe_at = None;
        if !self.clear || self.seen {
            return;
        }
        if self.session.is_none() && self.fresh_session().is_err() {
            return;
        }
        self.request(false);
        self.probe_at = PROBES_MS.get(self.probes).map(|wait| self.now + wait);
    }

    fn tick(&mut self) {
        let now = self.now;
        let due = |at: Option<u64>| at.is_some_and(|t| t <= now);
        if self.install.as_ref().is_some_and(|i| i.until <= now) {
            self.install = None;
            self.lose_keys("sframe_key_install_timeout", "");
        }
        if self.in_flight.as_ref().is_some_and(|f| f.since + IN_FLIGHT_MS <= now) {
            // The server may have taken it or not: only it knows.
            self.note("mls_commit_ack_timeout", "");
            self.rekey();
        }
        if due(self.conflict_at) {
            self.conflict_at = None;
            self.flush();
        }
        if due(self.welcome_at) {
            self.welcome_at = None;
            if !self.clear && !self.degraded && !self.active() {
                if (self.seen || self.required) && self.welcome_retries < WELCOME_RETRIES {
                    self.welcome_retries += 1;
                    self.rekey();
                } else {
                    self.lose_keys("mls_welcome_timeout", "");
                }
            }
        }
        if due(self.recovery_at) {
            self.recovery_at = None;
            if self.degraded {
                self.degraded = false;
                self.welcome_retries = 0;
                self.reject_retries = 0;
                self.rekey();
            }
        }
        if due(self.word_at) {
            self.note("mls_back_unanswered", "");
            self.resync();
        }
        if due(self.unread_at()) {
            self.read_again();
        }
        if due(self.probe_at) {
            self.probes += 1;
            self.probe();
        }
        if due(self.ratchet_at) {
            self.ratchet_at = Some(now + RATCHET_MS);
            self.ratchet();
        }
    }

    fn next(&self) -> Option<u64> {
        [
            self.install.as_ref().map(|i| i.until),
            self.in_flight.as_ref().map(|f| f.since + IN_FLIGHT_MS),
            self.conflict_at,
            self.welcome_at,
            self.recovery_at,
            self.probe_at,
            self.word_at,
            self.unread_at(),
            self.ratchet_at,
        ]
        .into_iter()
        .flatten()
        .min()
        .map(|at| at.saturating_sub(self.now))
    }

    // ---- what the server says

    fn server(&mut self, msg: MlsServerMsg) {
        // Said before the server read our last request: it is about the session we have since left.
        if msg.ask.is_some_and(|ask| ask != self.ask) {
            return;
        }
        let op = msg.op;
        if let MlsServerOp::State { in_group, .. } = &op {
            self.group_size = in_group.len();
            self.word_at = None;
        }
        if self.clear || self.degraded {
            // The server was slow, or our way in was lost: it speaks, so we may be let in after all.
            if !matches!(op, MlsServerOp::State { .. } | MlsServerOp::Welcome { .. }) {
                return;
            }
            self.leave_clear();
            self.degraded = false;
            self.forget_retries();
            if let MlsServerOp::State { committer, legacy_peers, .. } = &op {
                if self.session.is_none() || (*committer != self.identity && !self.active()) {
                    self.seen = true;
                    self.committer = committer.clone();
                    self.legacy_peers = legacy_peers.clone();
                    self.rekey();
                    return;
                }
            } else if self.session.is_none() {
                self.rekey();
                return;
            }
        }
        if self.session.is_none() {
            return;
        }
        let welcome = matches!(op, MlsServerOp::Welcome { .. });
        let matters = !matches!(
            op,
            MlsServerOp::Pending { .. } | MlsServerOp::Left { .. } | MlsServerOp::Rejected { .. } | MlsServerOp::LegacyPeers { .. }
        );
        let Err(err) = self.obey(op) else { return };
        self.drop_in_flight(true);
        self.deferred = None;
        self.note("mls_op_failed", &err.to_string());
        if matches!(err, CryptoError::GroupScopeMismatch) {
            // The others came in through another address of this server: asking again at once changes nothing.
            self.lose_keys("mls_scope_mismatch", "");
            return;
        }
        // Made for a key we replaced a moment ago (a server that does not say `ask`): the right one follows.
        if welcome && self.last_rekey_at.is_some_and(|at| self.now - at < ANSWER_MS) {
            return;
        }
        if matters {
            if self.op_errors < OP_ERROR_RETRIES {
                self.op_errors += 1;
                self.rekey();
            } else {
                self.lose_keys("mls_op_error_exhausted", "");
            }
        }
    }

    fn obey(&mut self, op: MlsServerOp) -> Result<(), CryptoError> {
        match op {
            MlsServerOp::State { epoch, committer, in_group, pending, pending_removes, legacy_peers, reset, .. } => {
                self.seen = true;
                self.committer = committer;
                self.legacy_peers = legacy_peers;
                let mine = self.committer == self.identity;
                let inside = in_group.contains(&self.identity);
                // Our commit went through and we were just told so, or it was lost with the connection: no answer comes.
                if self.in_flight.is_some() && (self.answer_lost || !mine) {
                    self.drop_in_flight(false);
                    self.unstage();
                }
                if reset == Some(true) {
                    if !mine {
                        self.rekey();
                        return Ok(());
                    }
                    if self.active() || self.has_staged() {
                        self.fresh_session()?;
                    }
                } else if self.active() && self.in_flight.is_none() && (!inside || self.is_past(epoch)) {
                    // Taken out while away, or commits went by without us.
                    self.rekey();
                    return Ok(());
                }
                // The server's whole list: what is no longer in it was done or given up, and would be refused, in a loop.
                self.pending_adds = pending
                    .into_iter()
                    .filter(|p| p.id != self.identity && !p.key_package.is_empty())
                    .map(|p| (p.id, p.key_package))
                    .collect();
                self.pending_removes = pending_removes.into_iter().filter(|id| *id != self.identity).collect();
                self.queue_told = true;
                if inside && !self.active() && epoch > 0 {
                    // The group exists and we lost our way into it: one of our own would leave us alone in it, unheard.
                    if self.asked_at.is_none_or(|at| self.now - at >= ANSWER_MS) {
                        self.rekey();
                        return Ok(());
                    }
                    self.wait_welcome();
                } else if inside && !self.active() && mine {
                    let snapshot = self.open()?.create_group()?;
                    self.apply(snapshot)?;
                } else {
                    self.wait_welcome();
                }
                self.flush();
            }
            MlsServerOp::Pending { id, key_package } => {
                if id != self.identity && !key_package.is_empty() {
                    self.pending_adds.insert(id, key_package);
                    self.flush();
                }
            }
            MlsServerOp::Left { id } => {
                if id != self.identity {
                    self.pending_adds.remove(&id);
                    self.pending_removes.insert(id);
                    self.flush();
                }
            }
            MlsServerOp::CommitAck { epoch } => {
                // Only the answer to the commit we wait for: a late one can never confirm another.
                if self.in_flight.as_ref().is_none_or(|f| f.target != epoch) {
                    if self.is_past(epoch) || self.in_flight.as_ref().is_some_and(|f| epoch > f.target) {
                        self.rekey();
                    }
                    return Ok(());
                }
                if let Some(done) = self.in_flight.take() {
                    // Who was just added may have been announced again meanwhile: adding them twice is refused.
                    // Who was just removed too: whoever leaves from now on is named after this answer.
                    self.pending_adds.retain(|id, kp| done.adds.get(id) != Some(kp));
                    self.pending_removes.retain(|id| !done.removes.contains(id));
                }
                self.conflicts = 0;
                self.deferred = None;
                if self.has_staged() {
                    let snapshot = self.open()?.commit_confirmed()?;
                    self.apply(snapshot)?;
                }
                self.flush();
            }
            MlsServerOp::CasConflict { epoch } => {
                self.drop_in_flight(true);
                self.unstage();
                if let Some((epoch, commit, from)) = self.deferred.take() {
                    return self.obey(MlsServerOp::Commit { epoch, commit, from });
                }
                if self.is_past(epoch) {
                    self.rekey();
                } else {
                    self.commit_again();
                }
            }
            MlsServerOp::Commit { epoch, commit, from } => {
                // Waiting for our way in: the others go on without us meanwhile, and the Welcome will be of that epoch.
                if !self.active() || !self.is_past(epoch) {
                    return Ok(());
                }
                if self.in_flight.is_some() || self.has_staged() {
                    if from != self.identity {
                        self.deferred = Some((epoch, commit, from));
                    }
                    return Ok(());
                }
                if from == self.identity {
                    // Ours went through after we gave up on it, and one cannot read one's own commit.
                    self.rekey();
                    return Ok(());
                }
                let snapshot = self.open()?.process_commit(&commit)?;
                self.apply(snapshot)?;
                self.flush();
            }
            MlsServerOp::Welcome { welcome, .. } => {
                // Only our own key opens it: good even when it comes before the `state`.
                if self.active() {
                    return Ok(());
                }
                self.seen = true;
                self.drop_in_flight(false);
                self.deferred = None;
                let snapshot = self.open()?.join_from_welcome(&welcome)?;
                self.apply(snapshot)?;
                self.flush();
            }
            MlsServerOp::Rejected { reason } => {
                self.note("mls_key_package_rejected", &reason);
                if self.reject_retries < 1 {
                    self.reject_retries += 1;
                    self.rekey();
                } else {
                    self.lose_keys("mls_rejected_exhausted", "");
                }
            }
            MlsServerOp::LegacyPeers { legacy_peers } => self.legacy_peers = legacy_peers,
        }
        Ok(())
    }

    // ---- asking

    fn request(&mut self, again: bool) {
        self.word_at = None;
        let Some(key_package) = self.session.as_ref().map(|s| s.key_package_b64().to_string()) else { return };
        self.ask += 1;
        let ask = Some(self.ask);
        let suite = VOICE_MLS_SUITE_ID.to_string();
        self.asked_at = Some(self.now);
        self.ask_dropped = false;
        self.rekeys += u32::from(again);
        self.send(if again {
            MlsClientOp::Rekey { suite, key_package, ask }
        } else {
            MlsClientOp::Join { suite, key_package, ask }
        });
    }

    /// Leave the group we hold, if any, and ask to be let in afresh.
    fn rekey(&mut self) {
        if self.clear || self.degraded {
            return;
        }
        self.last_rekey_at = Some(self.now);
        if let Err(err) = self.fresh_session() {
            self.lose_keys("mls_rekey_failed", &err.to_string());
            return;
        }
        self.arm_welcome();
        self.request(true);
    }

    fn fresh_session(&mut self) -> Result<(), CryptoError> {
        self.install = None;
        self.merged_epoch = None;
        self.snapshot = None;
        self.conflicts = 0;
        self.conflict_at = None;
        self.drop_in_flight(false);
        self.deferred = None;
        self.pending_adds.clear();
        self.pending_removes.clear();
        self.session = None;
        self.session = Some(VoiceMlsSession::new(&self.identity, &self.scope)?);
        Ok(())
    }

    /// No keys, for now. Never silent about it, and never for good.
    fn lose_keys(&mut self, reason: &str, detail: &str) {
        self.note(reason, detail);
        self.welcome_at = None;
        self.install = None;
        self.merged_epoch = None;
        self.snapshot = None;
        self.conflict_at = None;
        self.drop_in_flight(false);
        self.deferred = None;
        self.pending_adds.clear();
        self.pending_removes.clear();
        self.session = None;
        if self.seen || self.locked || self.required {
            self.leave_clear();
            self.degraded = true;
            let wait = if self.recoveries < RECOVERY_FAST_TRIES { RECOVERY_MS } else { RECOVERY_SLOW_MS };
            self.recoveries += 1;
            self.recovery_at = Some(self.now + wait);
        } else {
            self.degraded = false;
            self.go_clear();
        }
    }

    // ---- the group

    fn apply(&mut self, snapshot: VoiceEpochSnapshot) -> Result<(), CryptoError> {
        self.welcome_at = None;
        self.recovery_at = None;
        self.leave_clear();
        self.degraded = false;
        self.forget_retries();
        self.op_errors = 0;
        self.merged_epoch = Some(snapshot.epoch);
        let members: BTreeSet<String> = snapshot.members.iter().cloned().collect();
        let departed: Vec<String> = self.holding.difference(&members).cloned().collect();
        let shred_b64 = if departed.is_empty() { None } else { Some(B64.encode(self.open()?.random_shred_key()?)) };
        self.holding = members;
        self.seq += 1;
        // New keys: what could not be read has its chance again.
        self.unread.values_mut().for_each(|since| *since = self.now);
        self.unread_retried = false;
        self.install = Some(Install { seq: self.seq, until: self.now + INSTALL_MS, snapshot: snapshot.clone() });
        self.acts.push(CallAct::Keys { seq: self.seq, snapshot, departed, shred_b64 });
        Ok(())
    }

    fn heard(&mut self, id: String, ok: bool) {
        if ok || id == self.identity {
            self.unread.remove(&id);
            self.unread_retried &= !self.unread.is_empty();
        } else {
            self.unread.entry(id).or_insert(self.now);
        }
    }

    /// Those of the group we cannot read, and since when. One who is not in it has no keys to be read with.
    fn unread_since(&self) -> Option<(usize, u64)> {
        let members = &self.snapshot.as_ref()?.members;
        let since: Vec<u64> = self.unread.iter().filter(|(id, _)| members.contains(id)).map(|(_, at)| *at).collect();
        Some((since.len(), *since.iter().min()?))
    }

    /// When to do something about the voices we cannot read.
    fn unread_at(&self) -> Option<u64> {
        if !self.active() || self.clear || self.degraded || self.install.is_some() {
            return None;
        }
        let (count, since) = self.unread_since()?;
        if !self.unread_retried {
            return Some(since + UNREAD_MS);
        }
        // One voice among many: the others read it or not, but the keys we hold are the right ones.
        if count * 2 < self.snapshot.as_ref()?.members.len() - 1 {
            return None;
        }
        let wait = UNREAD_AGAIN_MS[self.unread_asks.min(UNREAD_AGAIN_MS.len() - 1)];
        Some((since + UNREAD_ASK_MS).max(self.unread_asked_at.map_or(0, |at| at + wait)))
    }

    /// Whatever the reason, known or not: a call where one hears nobody never stays so.
    fn read_again(&mut self) {
        if !self.unread_retried {
            self.unread_retried = true;
            if let Some(snapshot) = self.snapshot.clone() {
                self.seq += 1;
                self.install = Some(Install { seq: self.seq, until: self.now + INSTALL_MS, snapshot: snapshot.clone() });
                self.acts.push(CallAct::Keys { seq: self.seq, snapshot, departed: vec![], shred_b64: None });
            }
            return;
        }
        if self.unread_asked_at.is_some_and(|at| self.now - at > 2 * UNREAD_AGAIN_MS[3]) {
            self.unread_asks = 0;
        }
        self.unread_asks += 1;
        self.unread_asked_at = Some(self.now);
        self.note("mls_unreadable", "");
        self.resync();
    }

    fn installed(&mut self, seq: u64, ok: bool) {
        if self.install.as_ref().is_none_or(|i| i.seq != seq) {
            return;
        }
        let Some(done) = self.install.take() else { return };
        if ok {
            self.snapshot = Some(done.snapshot);
            self.locked = true;
        } else {
            self.lose_keys("sframe_key_install_failed", "");
        }
    }

    /// Our turn to let in and take out everyone the server named.
    fn flush(&mut self) {
        if !self.may_commit() || (self.pending_adds.is_empty() && self.pending_removes.is_empty()) {
            return;
        }
        self.queue_told = false;
        let adds = std::mem::take(&mut self.pending_adds);
        let removes = std::mem::take(&mut self.pending_removes);
        let peers: Vec<PendingKeyPackage> =
            adds.iter().map(|(id, kp)| PendingKeyPackage { id: id.clone(), key_package: kp.clone() }).collect();
        let gone: Vec<String> = removes.iter().cloned().collect();
        let staged = self.open().and_then(|s| s.stage_sync_members(&peers, &gone));
        match staged {
            Ok(result) => {
                let mut adds = adds;
                for id in &result.rejected_ids {
                    adds.remove(id);
                }
                match result.commit {
                    Some(commit) => self.commit(commit, adds, removes),
                    None if !result.rejected_ids.is_empty() => {
                        self.send(MlsClientOp::Reject { rejected: result.rejected_ids });
                    }
                    None => {}
                }
            }
            Err(err) => {
                self.unstage();
                self.pending_adds = adds;
                self.pending_removes = removes;
                self.note("mls_stage_commit_failed", &err.to_string());
            }
        }
    }

    fn ratchet(&mut self) {
        if !self.may_commit() {
            return;
        }
        if !self.pending_adds.is_empty() || !self.pending_removes.is_empty() {
            self.flush();
            return;
        }
        if self.snapshot.as_ref().is_none_or(|s| s.members.len() < 2) {
            return;
        }
        match self.open().and_then(VoiceMlsSession::stage_self_update) {
            Ok(commit) => self.commit(commit, BTreeMap::new(), BTreeSet::new()),
            Err(err) => {
                self.unstage();
                self.note("mls_pcs_ratchet_failed", &err.to_string());
            }
        }
    }

    fn commit(&mut self, staged: StagedVoiceCommit, adds: BTreeMap<String, String>, removes: BTreeSet<String>) {
        self.queue_told = false;
        self.answer_lost = false;
        self.in_flight = Some(InFlight { target: staged.expected_epoch + 1, since: self.now, adds, removes });
        self.send(MlsClientOp::Commit {
            epoch: staged.expected_epoch,
            commit: staged.commit_b64,
            welcome: staged.welcome_b64,
            added: staged.added,
            removed: staged.removed,
            rejected: staged.rejected_ids,
        });
    }

    /// Our commit was refused. At once the first times, then slower and slower; refused again and again, we start afresh.
    fn commit_again(&mut self) {
        self.conflicts += 1;
        match self.conflicts {
            0..=3 => self.flush(),
            4..=8 => self.conflict_at = Some(self.now + 100 * u64::from(self.conflicts)),
            _ => {
                self.note("mls_commit_refused", "");
                self.rekey();
            }
        }
    }

    fn drop_in_flight(&mut self, wanted: bool) {
        let Some(lost) = self.in_flight.take() else { return };
        if wanted && !self.queue_told {
            for (id, kp) in lost.adds {
                self.pending_adds.entry(id).or_insert(kp);
            }
            self.pending_removes.extend(lost.removes);
        }
    }

    fn unstage(&mut self) {
        if self.has_staged()
            && let Some(session) = self.session.as_mut()
        {
            let _ = session.clear_pending_commit();
        }
    }

    // ---- small things

    fn open(&mut self) -> Result<&mut VoiceMlsSession, CryptoError> {
        self.session.as_mut().ok_or(CryptoError::NoGroup)
    }

    fn active(&self) -> bool {
        self.session.as_ref().is_some_and(VoiceMlsSession::is_active)
    }

    fn has_staged(&self) -> bool {
        self.session.as_ref().is_some_and(VoiceMlsSession::has_pending_commit)
    }

    fn may_commit(&self) -> bool {
        !self.clear && !self.degraded && self.in_flight.is_none() && self.committer == self.identity && self.active()
    }

    /// Whether the group is further than what we hold. Holding nothing, it is not.
    fn is_past(&self, epoch: u64) -> bool {
        self.merged_epoch.is_some_and(|known| epoch > known)
    }

    /// A `state` said again does not push back the moment we ask again: a stalled committer would keep us at the door.
    fn wait_welcome(&mut self) {
        if self.welcome_at.is_none() {
            self.arm_welcome();
        }
    }

    fn arm_welcome(&mut self) {
        self.welcome_at = if self.active() { None } else { Some(self.now + WELCOME_MS) };
    }

    fn forget_retries(&mut self) {
        self.recovery_at = None;
        self.probe_at = None;
        self.welcome_retries = 0;
        self.reject_retries = 0;
        self.recoveries = 0;
    }

    fn go_clear(&mut self) {
        if !self.clear {
            self.clear = true;
            self.probes = 0;
            self.probe_at = Some(self.now + PROBES_MS[0]);
            self.acts.push(CallAct::Encrypt { on: false });
        }
    }

    fn leave_clear(&mut self) {
        if self.clear {
            self.clear = false;
            self.acts.push(CallAct::Encrypt { on: true });
        }
    }

    fn send(&mut self, op: MlsClientOp) {
        self.acts.push(CallAct::Send { op });
    }

    fn note(&mut self, reason: &str, detail: &str) {
        self.acts.push(CallAct::Note { reason: reason.into(), detail: detail.into() });
    }

    fn say_status(&mut self) {
        if !self.started {
            return;
        }
        let status = CallStatus {
            state: self.state(),
            ready: self.snapshot.is_some(),
            locked: self.locked,
            clear: self.clear,
            seen: self.seen,
            degraded: self.degraded,
            may_send: self.locked || self.clear || (!self.required && !self.seen),
        };
        if status != self.status {
            self.status = status.clone();
            self.acts.push(CallAct::Status { status });
        }
    }

    fn state(&self) -> VoiceE2eeState {
        let suite = Some(VOICE_MLS_SUITE_ID.to_string());
        let legacy_peers = self.legacy_peers.clone();
        let Some(snap) = &self.snapshot else {
            let (status, suite, warning_reason) = if self.degraded {
                (VoiceE2eeStatus::Warning, suite, Some(VoiceE2eeWarning::DowngradeBlocked))
            } else if self.clear {
                (VoiceE2eeStatus::Off, None, None)
            } else {
                (VoiceE2eeStatus::Negotiating, suite, None)
            };
            return VoiceE2eeState { status, suite, legacy_peers, warning_reason, ..Default::default() };
        };
        // Someone the media server lets speak without being in the group, or someone in the group it does not show:
        // neither goes unsaid. Never let server-controlled `legacy_peers` exempt a non-MLS participant from unverified_peers.
        let leaving = |id: &String| {
            self.pending_removes.contains(id) || self.in_flight.as_ref().is_some_and(|f| f.removes.contains(id))
        };
        let mut unverified: BTreeSet<String> =
            self.live.iter().filter(|id| !snap.members.contains(id)).cloned().collect();
        if self.live_known {
            unverified.extend(
                snap.members.iter().filter(|id| **id != self.identity && !self.live.contains(*id) && !leaving(id)).cloned(),
            );
        }
        let (status, warning_reason) = if !unverified.is_empty() {
            (VoiceE2eeStatus::Warning, Some(VoiceE2eeWarning::GhostPeer))
        } else if self.locked && !legacy_peers.is_empty() {
            (VoiceE2eeStatus::Warning, Some(VoiceE2eeWarning::LegacyMixed))
        } else {
            (VoiceE2eeStatus::Active, None)
        };
        VoiceE2eeState {
            status,
            suite,
            epoch: snap.epoch,
            privacy_code: snap.privacy_code.clone(),
            verified_members: snap.members.clone(),
            unverified_peers: unverified.into_iter().collect(),
            legacy_peers,
            warning_reason,
        }
    }
}

/// The same thing as text, for the apps that are not in Rust: `event` is a `CallEvent`, the answer a `CallStep`.
pub fn feed_json(call: &mut VoiceCall, now_ms: u64, event: &str) -> Result<CallStep, String> {
    let event: CallEvent = serde_json::from_str(event).map_err(|err| format!("invalid call event: {err}"))?;
    Ok(call.feed(now_ms, event))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::voice_wire::MlsPendingPeer;

    const SCOPE: &str = "rooftop-voice-v1:4:test:room";

    fn sent(step: &CallStep) -> Vec<&MlsClientOp> {
        step.acts.iter().filter_map(|a| if let CallAct::Send { op } = a { Some(op) } else { None }).collect()
    }

    fn asked(step: &CallStep) -> (String, u64) {
        match sent(step)[..] {
            [MlsClientOp::Join { key_package, ask: Some(ask), .. } | MlsClientOp::Rekey { key_package, ask: Some(ask), .. }] => {
                (key_package.clone(), *ask)
            }
            ref other => panic!("one request expected, got {other:?}"),
        }
    }

    fn state(epoch: u64, committer: &str, in_group: &[&str], pending: &[(&str, &str)]) -> MlsServerOp {
        MlsServerOp::State {
            suite: VOICE_MLS_SUITE_ID.into(),
            epoch,
            committer: committer.into(),
            in_group: in_group.iter().map(|s| s.to_string()).collect(),
            pending: pending.iter().map(|(id, kp)| MlsPendingPeer { id: id.to_string(), key_package: kp.to_string() }).collect(),
            pending_removes: vec![],
            legacy_peers: vec![],
            reset: None,
        }
    }

    /// Feeds, and puts the keys in place as an app does.
    fn say(call: &mut VoiceCall, at: u64, event: CallEvent) -> CallStep {
        let mut step = call.feed(at, event);
        let keys: Vec<u64> =
            step.acts.iter().filter_map(|a| if let CallAct::Keys { seq, .. } = a { Some(*seq) } else { None }).collect();
        for seq in keys {
            let more = call.feed(at, CallEvent::Installed { seq, ok: true });
            step.acts.extend(more.acts);
            step.next = more.next;
        }
        step
    }

    fn hear(call: &mut VoiceCall, at: u64, op: MlsServerOp) -> CallStep {
        say(call, at, CallEvent::Server { op: MlsServerMsg { ask: None, op } })
    }

    fn open(id: &str, required: bool) -> (VoiceCall, String, u64) {
        let mut call = VoiceCall::new(id, SCOPE, required).unwrap();
        let (kp, ask) = asked(&say(&mut call, 0, CallEvent::Start));
        (call, kp, ask)
    }

    /// Alice opens the group and lets Bob in: both hold the same keys.
    fn pair() -> (VoiceCall, VoiceCall) {
        let (mut alice, _, _) = open("alice", true);
        let (mut bob, kp, _) = open("bob", true);
        hear(&mut alice, 10, state(0, "alice", &["alice"], &[]));
        let step = hear(&mut alice, 20, MlsServerOp::Pending { id: "bob".into(), key_package: kp });
        let [MlsClientOp::Commit { welcome: Some(welcome), epoch: 0, .. }] = sent(&step)[..] else { panic!("no commit") };
        hear(&mut bob, 30, MlsServerOp::Welcome { epoch: 1, welcome: welcome.clone(), from: "alice".into() });
        hear(&mut alice, 30, MlsServerOp::CommitAck { epoch: 1 });
        (alice, bob)
    }

    #[test]
    fn two_people_end_up_with_the_same_keys() {
        let (alice, bob) = pair();
        assert_eq!(alice.snapshot().unwrap().sender_keys, bob.snapshot().unwrap().sender_keys);
        assert!(alice.status().may_send && bob.status().ready);
        assert_eq!(alice.status().state.status, VoiceE2eeStatus::Active);
    }

    #[test]
    fn named_committer_of_a_group_it_is_not_in_it_never_opens_one_of_its_own() {
        let (mut call, _, _) = open("bob", true);
        let soon = hear(&mut call, 100, state(4, "bob", &["alice", "bob"], &[]));
        assert!(call.snapshot().is_none() && sent(&soon).is_empty(), "its request has just left: it waits for the answer");
        let later = hear(&mut call, 4_000, state(4, "bob", &["alice", "bob"], &[]));
        assert!(matches!(sent(&later)[..], [MlsClientOp::Rekey { .. }]) && call.snapshot().is_none());
    }

    #[test]
    fn what_answers_a_former_request_is_ignored() {
        let (mut call, _, ask) = open("bob", true);
        let step = call.feed(5, CallEvent::Server { op: MlsServerMsg { ask: Some(ask - 1), op: state(0, "bob", &["bob"], &[]) } });
        assert!(step.acts.is_empty() && !call.status().seen);
        say(&mut call, 6, CallEvent::Server { op: MlsServerMsg { ask: Some(ask), op: state(0, "bob", &["bob"], &[]) } });
        assert!(call.status().ready);
    }

    #[test]
    fn refused_again_and_again_it_starts_afresh_instead_of_going_round() {
        let (mut call, _, _) = open("alice", true);
        let (_, kp, _) = open("bob", true);
        hear(&mut call, 10, state(0, "alice", &["alice"], &[("bob", &kp)]));
        let mut at = 20;
        for _ in 0..40 {
            let step = hear(&mut call, at, MlsServerOp::CasConflict { epoch: 0 });
            if sent(&step).iter().any(|op| matches!(op, MlsClientOp::Rekey { .. })) {
                assert!(at < 6_000);
                return;
            }
            at += step.next.filter(|wait| *wait < 1_000).unwrap_or(0);
            say(&mut call, at, CallEvent::Tick);
            at += 20;
        }
        panic!("still refused after 40 tries");
    }

    #[test]
    fn a_commit_whose_answer_was_lost_with_the_connection_is_not_waited_for() {
        let (mut alice, mut bob) = pair();
        let (_, kp, _) = open("carol", true);
        hear(&mut alice, 100, MlsServerOp::Pending { id: "carol".into(), key_package: kp.clone() });
        say(&mut alice, 200, CallEvent::Back);
        let step = hear(&mut alice, 210, state(1, "alice", &["alice", "bob"], &[("carol", &kp)]));
        let [MlsClientOp::Commit { commit, epoch: 1, .. }] = sent(&step)[..] else { panic!("carol is still at the door") };
        hear(&mut bob, 220, MlsServerOp::Commit { epoch: 2, commit: commit.clone(), from: "alice".into() });
        hear(&mut alice, 220, MlsServerOp::CommitAck { epoch: 2 });
        assert_eq!(alice.snapshot().unwrap().sender_keys, bob.snapshot().unwrap().sender_keys);
        assert_eq!(bob.snapshot().unwrap().members, ["alice", "bob", "carol"]);
    }

    #[test]
    fn back_at_a_server_that_forgot_the_group_one_asks_to_be_let_in_again() {
        let (mut alice, _) = pair();
        let step = say(&mut alice, 200, CallEvent::Back);
        assert!(sent(&step).is_empty(), "it may well be where we left it");
        say(&mut alice, 1_000, CallEvent::Tick);
        let step = say(&mut alice, 3_300, CallEvent::Tick);
        assert!(matches!(sent(&step)[..], [MlsClientOp::Rekey { .. }]));

        let (mut alice, _) = pair();
        say(&mut alice, 200, CallEvent::Back);
        hear(&mut alice, 250, state(1, "alice", &["alice", "bob"], &[]));
        assert!(sent(&say(&mut alice, 9_000, CallEvent::Tick)).is_empty(), "told where it stands, one goes on");
    }

    #[test]
    fn voices_that_stay_unreadable_make_one_ask_for_new_keys() {
        let (mut alice, _) = pair();
        let bad = || CallEvent::Heard { id: "bob".into(), ok: false };
        say(&mut alice, 1_000, bad());
        // A moment at each change of keys: nothing to do.
        say(&mut alice, 2_000, CallEvent::Heard { id: "bob".into(), ok: true });
        assert!(say(&mut alice, 12_000, CallEvent::Tick).acts.is_empty());

        say(&mut alice, 20_000, bad());
        let step = say(&mut alice, 24_000, CallEvent::Tick);
        assert!(matches!(step.acts[..], [CallAct::Keys { .. }]), "first the keys we hold, put in place again: {:?}", step.acts);
        let step = say(&mut alice, 29_000, CallEvent::Tick);
        assert!(matches!(sent(&step)[..], [MlsClientOp::Rekey { .. }]), "then new ones");
    }

    #[test]
    fn unreadable_for_ever_one_asks_less_and_less() {
        let (mut alice, _) = pair();
        let mut asked = 0;
        let mut at = 1_000;
        while at < 3_600_000 {
            // The server lets her back in each time, alone with a Bob nobody can read.
            let step = say(&mut alice, at, CallEvent::Heard { id: "bob".into(), ok: false });
            let step = if step.acts.is_empty() { say(&mut alice, at, CallEvent::Tick) } else { step };
            if sent(&step).iter().any(|op| matches!(op, MlsClientOp::Rekey { .. })) {
                asked += i32::from(step.acts.iter().any(|a| matches!(a, CallAct::Note { reason, .. } if reason == "mls_unreadable")));
                let (_, kp, _) = open("bob", true);
                hear(&mut alice, at + 10, state(0, "alice", &["alice"], &[]));
                hear(&mut alice, at + 20, MlsServerOp::Pending { id: "bob".into(), key_package: kp });
                hear(&mut alice, at + 30, MlsServerOp::CommitAck { epoch: 1 });
            }
            at += 1_000;
        }
        assert!((3..=16).contains(&asked), "asked {asked} times in an hour");
    }

    #[test]
    fn one_voice_among_many_does_not_put_everyone_out() {
        let (mut alice, mut bob) = pair();
        let mut at = 100;
        for name in ["carol", "dave"] {
            let (_, kp, _) = open(name, true);
            let step = hear(&mut alice, at, MlsServerOp::Pending { id: name.into(), key_package: kp });
            let [MlsClientOp::Commit { epoch, commit, .. }] = sent(&step)[..] else { panic!("{name} is still at the door") };
            hear(&mut bob, at + 10, MlsServerOp::Commit { epoch: epoch + 1, commit: commit.clone(), from: "alice".into() });
            hear(&mut alice, at + 10, MlsServerOp::CommitAck { epoch: epoch + 1 });
            at += 100;
        }
        say(&mut bob, 1_000, CallEvent::Heard { id: "carol".into(), ok: false });
        for at in (1_000..120_000).step_by(1_000) {
            assert!(sent(&say(&mut bob, at, CallEvent::Tick)).is_empty(), "at {at}");
        }
    }

    #[test]
    fn nothing_of_who_left_can_be_heard_again() {
        let (mut alice, _) = pair();
        hear(&mut alice, 100, MlsServerOp::Left { id: "bob".into() });
        let step = hear(&mut alice, 110, MlsServerOp::CommitAck { epoch: 2 });
        let gone = step.acts.iter().find_map(|a| match a {
            CallAct::Keys { departed, shred_b64, .. } => Some((departed.clone(), shred_b64.clone())),
            _ => None,
        });
        let (departed, shred) = gone.unwrap();
        assert_eq!(departed, ["bob"]);
        assert!(crate::key_from_b64(&shred.unwrap()).is_ok());
    }

    #[test]
    fn a_server_that_never_spoke_of_encryption_leaves_the_call_in_clear_until_it_does() {
        let (mut call, _, _) = open("alice", false);
        assert!(call.status().may_send);
        let step = say(&mut call, 1_500, CallEvent::NoAnswer);
        assert!(step.acts.contains(&CallAct::Encrypt { on: false }) && call.status().clear);
        let step = say(&mut call, 6_500, CallEvent::Tick);
        assert!(matches!(sent(&step)[..], [MlsClientOp::Join { .. }]), "asked once more");
        let step = hear(&mut call, 6_600, state(0, "alice", &["alice"], &[]));
        assert!(step.acts.contains(&CallAct::Encrypt { on: true }) && call.status().locked && !call.status().clear);
    }

    #[test]
    fn a_server_that_encrypts_never_puts_the_call_in_clear_and_is_asked_for_ever() {
        let (mut call, _, _) = open("alice", true);
        say(&mut call, 1_500, CallEvent::NoAnswer);
        assert!(!call.status().clear && !call.status().may_send);
        let (mut at, mut asked) = (1_500, 0);
        let mut lasts = 0;
        while at < 3_600_000 {
            let step = say(&mut call, at, CallEvent::Tick);
            if !sent(&step).is_empty() {
                asked += 1;
                lasts = at;
            }
            assert!(!call.status().clear && !step.acts.contains(&CallAct::Encrypt { on: false }));
            at += step.next.expect("always something to come back for").max(1);
        }
        assert!(asked > 60 && lasts > 3_400_000, "asked {asked} times, last at {lasts}");
    }

    #[test]
    fn as_text_it_is_what_the_other_apps_read() {
        let mut call = VoiceCall::new("alice", SCOPE, false).unwrap();
        let step = serde_json::to_value(feed_json(&mut call, 0, r#"{"on":"start"}"#).unwrap()).unwrap();
        assert_eq!(step["acts"][0]["act"], "send");
        assert_eq!(step["acts"][0]["op"]["op"], "join");
        assert!(step["acts"][0]["op"]["ask"].is_u64() && step["next"] == 10_000);
        assert_eq!(step["acts"][1]["status"]["state"]["status"], "negotiating");
        let told = r#"{"on":"server","op":{"t":"mls","channel":"c","op":"state","suite":"mls-xwing-sframe-v1","epoch":0,"committer":"alice","inGroup":["alice"],"pending":[],"pendingRemoves":[],"legacyPeers":[]}}"#;
        let step = serde_json::to_value(feed_json(&mut call, 5, told).unwrap()).unwrap();
        assert_eq!(step["acts"][0]["act"], "keys");
        assert_eq!(step["acts"][0]["snapshot"]["key_index"], 0);
        assert!(feed_json(&mut call, 6, r#"{"on":"nonsense"}"#).is_err());
    }

    #[test]
    fn signaling_server_cannot_hide_ghost_peer_by_tagging_it_as_legacy() {
        let (mut alice, _) = pair();
        say(&mut alice, 200, CallEvent::Peers { ids: vec!["bob".into(), "ghost".into()] });
        hear(&mut alice, 210, MlsServerOp::LegacyPeers { legacy_peers: vec!["ghost".into()] });
        assert!(
            alice.status().state.unverified_peers.iter().any(|p| p == "ghost"),
            "live non-MLS peer must remain in unverified_peers even when tagged in legacy_peers: {:?}",
            alice.status().state.unverified_peers
        );
    }
}
