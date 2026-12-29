//! What reaches us and cannot be read, track by track.
//!
//! The media library speaks only when the reading of a track changes. When the last thing someone sent before going
//! quiet came just ahead of its key, nothing follows to say that the key is good now: they would pass for unreadable
//! as long as they are quiet. So what failed is unreadable only while more of it arrives.

use livekit::{
    Room,
    prelude::{RemoteTrackPublication, TrackSource},
    webrtc::{native::frame_cryptor::EncryptionState, stats::RtcStats},
};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

use super::RoomListener;

/// Nothing more of it for this long: quiet, not unreadable. Shorter than what the call waits before it acts (4 s).
const QUIET: Duration = Duration::from_secs(2);

struct Unread {
    who: String,
    /// For the error reports: what kind of track, and what the media library said of it.
    what: &'static str,
    why: &'static str,
    /// All that had arrived of it at the first look, then at the last one.
    first: Option<u64>,
    bytes: u64,
    arrived_at: Instant,
    quiet: bool,
}

/// By track id. Each answer is about a person: who, and whether all that arrives of them can be read.
#[derive(Default)]
pub(crate) struct UnreadTracks(BTreeMap<String, Unread>);

impl UnreadTracks {
    pub(super) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn of(&self, who: &str) -> (String, bool) {
        (who.to_string(), !self.0.values().any(|t| t.who == who && !t.quiet))
    }

    fn failed(&mut self, who: &str, sid: &str, what: &'static str, why: &'static str, now: Instant) -> (String, bool) {
        let fresh = Unread { who: who.into(), what, why, first: None, bytes: 0, arrived_at: now, quiet: false };
        let track = self.0.entry(sid.into()).or_insert(fresh);
        track.why = why;
        track.arrived_at = now;
        track.quiet = false;
        self.of(who)
    }

    /// It can be read again, or it is no more.
    fn over(&mut self, who: &str, sid: &str) -> (String, bool) {
        self.0.remove(sid);
        self.of(who)
    }

    /// `bytes` is all that ever arrived of this track. Answers when that changes what is known of the person.
    fn arrived(&mut self, sid: &str, bytes: u64, now: Instant) -> Option<(String, bool)> {
        let track = self.0.get_mut(sid)?;
        let was = track.quiet;
        if track.first.is_some() && bytes > track.bytes {
            track.arrived_at = now;
            track.quiet = false;
        } else if now.duration_since(track.arrived_at) >= QUIET {
            track.quiet = true;
        }
        track.first.get_or_insert(bytes);
        track.bytes = bytes;
        let (who, changed) = (track.who.clone(), track.quiet != was);
        changed.then(|| self.of(&who))
    }

    /// For the error reports: « mic:missing:4120b », what arrived of each since it was first looked at. No id.
    fn words(&self) -> String {
        let tracks: Vec<String> = self
            .0
            .values()
            .filter(|t| !t.quiet)
            .take(3)
            .map(|t| format!("{}:{}:{}b", t.what, t.why, t.bytes.saturating_sub(t.first.unwrap_or(t.bytes))))
            .collect();
        if tracks.is_empty() { "none".into() } else { tracks.join(",") }
    }
}

fn kind(source: TrackSource) -> &'static str {
    match source {
        TrackSource::Microphone => "mic",
        TrackSource::Camera => "cam",
        TrackSource::Screenshare => "screen",
        TrackSource::ScreenshareAudio => "screen_audio",
        _ => "other",
    }
}

fn find(room: &Room, who: &str, sid: &str) -> Option<RemoteTrackPublication> {
    let person = room.remote_participants().into_iter().find(|(id, _)| id.0 == who)?.1;
    person.track_publications().into_iter().find(|(id, _)| id.to_string() == sid).map(|(_, publication)| publication)
}

impl RoomListener {
    /// The media library says that the reading of a track changed.
    pub(super) fn reading_changed(&mut self, who: String, sid: String, state: EncryptionState) {
        let why = match state {
            EncryptionState::Ok | EncryptionState::KeyRatcheted => None,
            EncryptionState::MissingKey => Some("missing"),
            EncryptionState::DecryptionFailed => Some("failed"),
            _ => return,
        };
        let told = match (why, find(&self.room, &who, &sid)) {
            (Some(why), Some(publication)) => self.unread.failed(&who, &sid, kind(publication.source()), why, Instant::now()),
            _ => self.unread.over(&who, &sid),
        };
        self.tell_heard(told);
    }

    /// Of what could not be read, does more arrive?
    pub(super) async fn look_at_unread(&mut self) {
        let tracks: Vec<(String, String)> = self.unread.0.iter().map(|(sid, t)| (t.who.clone(), sid.clone())).collect();
        for (who, sid) in tracks {
            let told = match find(&self.room, &who, &sid).and_then(|publication| publication.track()) {
                None => Some(self.unread.over(&who, &sid)),
                Some(track) => match track.get_stats().await {
                    Ok(stats) => self.unread.arrived(&sid, received(&stats), Instant::now()),
                    Err(_) => None,
                },
            };
            if let Some(told) = told {
                self.tell_heard(told);
            }
        }
        self.say_unread();
    }

    fn tell_heard(&self, (who, ok): (String, bool)) {
        self.say_unread();
        if let Some(engine) = self.e2ee.lock().as_mut() {
            engine.heard(&self.room, who, ok);
        }
    }

    fn say_unread(&self) {
        if let Some(engine) = self.e2ee.lock().as_mut() {
            engine.unread = self.unread.words();
        }
    }
}

fn received(stats: &[RtcStats]) -> u64 {
    stats.iter().map(|one| if let RtcStats::InboundRtp(i) = one { i.inbound.bytes_received } else { 0 }).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rooftop_core::mls::{MlsClientOp, MlsPendingPeer, MlsServerMsg, MlsServerOp};
    use rooftop_crypto::voice_call::{CallAct, CallEvent, CallStep, VoiceCall};

    fn say(call: &mut VoiceCall, at: u64, event: CallEvent) -> Vec<CallAct> {
        let CallStep { mut acts, .. } = call.feed(at, event);
        let keys: Vec<u64> = acts.iter().filter_map(|a| if let CallAct::Keys { seq, .. } = a { Some(*seq) } else { None }).collect();
        for seq in keys {
            acts.extend(call.feed(at, CallEvent::Installed { seq, ok: true }).acts);
        }
        acts
    }

    fn key_package(acts: &[CallAct]) -> String {
        acts.iter()
            .find_map(|a| if let CallAct::Send { op: MlsClientOp::Join { key_package, .. } } = a { Some(key_package.clone()) } else { None })
            .expect("a request")
    }

    /// Alice and Bob in a call, both with the same keys.
    fn alice_with_bob() -> VoiceCall {
        let open = |id| VoiceCall::new(id, "rooftop-voice-v1:4:test:room", true).unwrap();
        let (mut alice, mut bob) = (open("alice"), open("bob"));
        let theirs = key_package(&say(&mut bob, 0, CallEvent::Start));
        say(&mut alice, 0, CallEvent::Start);
        let state = MlsServerOp::State {
            suite: String::new(),
            epoch: 0,
            committer: "alice".into(),
            in_group: vec!["alice".into()],
            pending: vec![MlsPendingPeer { id: "bob".into(), key_package: theirs }],
            pending_removes: vec![],
            legacy_peers: vec![],
            reset: None,
        };
        for op in [state, MlsServerOp::CommitAck { epoch: 1 }] {
            say(&mut alice, 10, CallEvent::Server { op: MlsServerMsg { ask: None, op } });
        }
        assert_eq!(alice.snapshot().unwrap().members.len(), 2);
        alice
    }

    /// A word of Bob cannot be read at 1 s, then `bytes(ms)` is all that has arrived of him. What Alice's call does of it
    /// in the 20 s that follow, looked at each second as the app does.
    fn after_a_failed_word(bytes: impl Fn(u64) -> u64) -> Vec<CallAct> {
        let mut alice = alice_with_bob();
        let mut unread = UnreadTracks::default();
        let start = Instant::now();
        let (id, ok) = unread.failed("bob", "TR_mic", "mic", "missing", start + Duration::from_millis(1_000));
        let mut acts = say(&mut alice, 1_000, CallEvent::Heard { id, ok });
        for at in (1_500..21_000).step_by(1_000) {
            if let Some((id, ok)) = unread.arrived("TR_mic", bytes(at), start + Duration::from_millis(at)) {
                acts.extend(say(&mut alice, at, CallEvent::Heard { id, ok }));
            }
            acts.extend(say(&mut alice, at, CallEvent::Tick));
        }
        acts
    }

    fn asks_again(acts: &[CallAct]) -> bool {
        acts.iter().any(|a| matches!(a, CallAct::Note { reason, .. } if reason == "mls_unreadable"))
            && acts.iter().any(|a| matches!(a, CallAct::Send { op: MlsClientOp::Rekey { .. } }))
    }

    #[test]
    fn someone_who_goes_quiet_on_a_word_that_came_before_its_key_is_not_unreadable() {
        let acts = after_a_failed_word(|_| 4_000);
        assert!(acts.is_empty(), "nothing arrives, nothing to repair: {acts:?}");
    }

    #[test]
    fn a_voice_that_goes_on_arriving_unreadable_still_makes_the_call_take_its_keys_again() {
        assert!(asks_again(&after_a_failed_word(|at| at * 6)));
        // Quiet for ten seconds, then talking again, still on a key we do not have.
        assert!(asks_again(&after_a_failed_word(|at| 4_000 + at.saturating_sub(11_000) * 6)));
    }

    #[test]
    fn one_track_that_reads_well_does_not_hide_another_that_does_not() {
        let now = Instant::now();
        let mut unread = UnreadTracks::default();
        assert_eq!(unread.failed("bob", "TR_mic", "mic", "failed", now), ("bob".into(), false));
        assert_eq!(unread.failed("bob", "TR_screen", "screen", "missing", now), ("bob".into(), false));
        assert_eq!(unread.arrived("TR_mic", 100, now), None);
        assert_eq!(unread.arrived("TR_mic", 900, now), None);
        assert_eq!(unread.words(), "mic:failed:800b,screen:missing:0b");
        assert_eq!(unread.over("bob", "TR_mic"), ("bob".into(), false));
        assert_eq!(unread.over("bob", "TR_screen"), ("bob".into(), true));
        assert!(unread.is_empty());
    }
}
