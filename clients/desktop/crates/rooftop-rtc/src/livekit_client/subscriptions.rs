//! What this computer receives: the voices always, a share only when it is watched.

use livekit::{
    DataPacket, Room,
    id::ParticipantIdentity,
    prelude::{RemoteTrackPublication, TrackSource},
    track::VideoQuality,
};
use parking_lot::Mutex;
use rooftop_audio::audio::AudioShared;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, atomic::Ordering},
};

use super::{
    MediaTask,
    stats::{VideoRxSnapshot, codec_impl_tag},
};

/// Per-watched-peer stall tracker for active screen-share subscription recovery.
#[derive(Debug, Clone)]
pub(super) struct WatchedStallEntry {
    pub(super) since: std::time::Instant,
    pub(super) baseline_frames: u64,
    pub(super) bounces: u8,
    pub(super) last_bounce: Option<std::time::Instant>,
    /// The pictures shown and what had arrived, at the last health check.
    last_check: Option<(u64, VideoRxSnapshot)>,
    /// The first check that found the share frozen after it had played.
    frozen_since: Option<std::time::Instant>,
    /// The pictures shown when it was last asked again.
    frames_at_bounce: u64,
    /// Asked again, and no picture since.
    pub(super) is_relaunched: bool,
    /// The whole pictures its track had received at the last one shown.
    received_at_picture: u64,
    /// The Windows decoder has pictures to work on and may still hand over to the processor by itself.
    is_decoder_trying: bool,
    /// Since when, for it is not waited for longer than `DECODER_TRIAL_MAX`.
    decoder_trial_since: Option<std::time::Instant>,
}

/// What a health check says of a share that should play.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum FreezeStep {
    /// Nothing to do: it plays, it rests, or it is too early to tell.
    Wait,
    Relaunch,
    /// Pictures are back after a relaunch.
    Repaired,
    /// Every relaunch was used and nothing came.
    GaveUp,
}

const STREAM_STALL_FIRST_BOUNCE: std::time::Duration = std::time::Duration::from_secs(4);
const STREAM_STALL_REPEAT_BOUNCE: std::time::Duration = std::time::Duration::from_secs(5);
const STREAM_STALL_MAX_BOUNCES: u8 = 3;
/// A share that never gave a picture is told as lost this long after its last bounce.
const STREAM_LAST_BOUNCE_WAIT: std::time::Duration = std::time::Duration::from_secs(20);
/// How long a share stays frozen, from the first check that sees it, before it is asked again. The
/// checks come every 5 s: in all about 10 s without a picture, then 20 s and 40 s after a relaunch.
const STREAM_FREEZE_WAITS: [std::time::Duration; 3] = [
    std::time::Duration::from_secs(4),
    std::time::Duration::from_secs(14),
    std::time::Duration::from_secs(34),
];
/// Pictures without one out after which the Windows decoder leaves the graphics card (24 in
/// `mf_h264_decoder_impl.cpp`).
const DECODER_TRIES: u64 = 24;
/// A share that sends few pictures may never reach that many: past this, it is asked again all the same.
const DECODER_TRIAL_MAX: std::time::Duration = std::time::Duration::from_secs(10);
/// A share that plays this long after its last relaunch may be asked again as many times.
const STREAM_BOUNCES_FORGOTTEN: std::time::Duration = std::time::Duration::from_secs(300);
/// Less than this in 5 s is what a still screen may send, not pictures that fail to come out.
pub(super) const RX_BLACK_MIN_MEDIA_BYTES: u64 = 4_096;

/// Whether pictures, or enough data to hold some, arrived between two checks. A still screen sends
/// next to nothing, and what it sends is decoded. Packets that only came again do not count: a media
/// server repeats old ones to measure the line, and more so while the screen is still.
pub(super) fn media_arrived(prev: &VideoRxSnapshot, cur: &VideoRxSnapshot) -> bool {
    cur.frames_received > prev.frames_received
        || cur.frames_dropped > prev.frames_dropped
        || cur.new_bytes_since(prev) >= RX_BLACK_MIN_MEDIA_BYTES
}

impl WatchedStallEntry {
    pub(super) fn new(since: std::time::Instant, baseline_frames: u64) -> Self {
        Self {
            since,
            baseline_frames,
            bounces: 0,
            last_bounce: None,
            last_check: None,
            frozen_since: None,
            frames_at_bounce: 0,
            is_relaunched: false,
            received_at_picture: 0,
            is_decoder_trying: false,
            decoder_trial_since: None,
        }
    }

    /// The share owes no picture (paused, hidden, call cut): a freeze is counted again from the start.
    pub(super) fn rest(&mut self) {
        self.last_check = None;
        self.frozen_since = None;
        self.is_decoder_trying = false;
        self.decoder_trial_since = None;
    }

    /// Whether it gave a picture since it is watched, at the last health check.
    pub(super) fn has_played(&self) -> bool {
        self.last_check
            .as_ref()
            .is_some_and(|(frames, _)| *frames > self.baseline_frames)
    }

    /// Whether the Windows MediaFoundation HW decoder is still in its bounded trial window before fallback.
    pub(super) fn is_decoder_trying(&self) -> bool {
        self.is_decoder_trying
    }

    /// One health check of a share that should play. `frames` is what was shown of it since the call
    /// started; `is_readable` is false when its key is missing, which a relaunch would not bring.
    pub(super) fn check_freeze(
        &mut self,
        frames: u64,
        rx: VideoRxSnapshot,
        is_readable: bool,
        now: std::time::Instant,
    ) -> FreezeStep {
        let prev = self.last_check.replace((frames, rx.clone()));
        let is_new_track = rx.frames_received < self.received_at_picture;
        if is_new_track {
            self.received_at_picture = 0;
        }
        if prev.as_ref().is_some_and(|(had, _)| frames > *had) {
            self.received_at_picture = rx.frames_received;
        }
        // It leaves the graphics card after so many pictures without one out. Asked again before, the
        // share would get a new decoder, and the count would start over.
        let tried = rx.frames_received - self.received_at_picture;
        let is_on_trial = codec_impl_tag(&rx.impl_name) == "mediafoundation"
            && (1..=DECODER_TRIES).contains(&tried);
        self.decoder_trial_since = is_on_trial.then(|| self.decoder_trial_since.unwrap_or(now));
        self.is_decoder_trying = self
            .decoder_trial_since
            .is_some_and(|at| now.saturating_duration_since(at) <= DECODER_TRIAL_MAX);
        // Against the pictures of the relaunch, not of the last check: there may be none to compare with,
        // the track being away at that moment. The count goes on from one track to the next.
        if self.is_relaunched && frames > self.frames_at_bounce {
            self.is_relaunched = false;
            self.frozen_since = None;
            return FreezeStep::Repaired;
        }
        // Never a first picture: `should_bounce_stalled_stream` asks for it, only its end is told here.
        if frames <= self.baseline_frames {
            let is_over = self.bounces >= STREAM_STALL_MAX_BOUNCES
                && self.last_bounce.is_some_and(|at| {
                    now.saturating_duration_since(at) >= STREAM_LAST_BOUNCE_WAIT
                });
            return if is_over && std::mem::take(&mut self.is_relaunched) {
                FreezeStep::GaveUp
            } else {
                FreezeStep::Wait
            };
        }
        let Some((prev_frames, prev)) = prev else {
            return FreezeStep::Wait;
        };
        if frames > prev_frames {
            self.frozen_since = None;
            if self.last_bounce.is_some_and(|at| {
                now.saturating_duration_since(at) >= STREAM_BOUNCES_FORGOTTEN
            }) {
                self.bounces = 0;
                self.last_bounce = None;
            }
            return FreezeStep::Wait;
        }
        // After a relaunch a picture is due in any case, even from a still screen.
        // A decoder that has just been replaced has its own time to give a picture.
        let is_decoder_new = !prev.impl_name.is_empty() && prev.impl_name != rx.impl_name;
        let is_frozen = is_readable
            && !self.is_decoder_trying
            && !is_decoder_new
            && rx.frames_decoded <= prev.frames_decoded
            && (self.is_relaunched || media_arrived(&prev, &rx));
        if !is_frozen {
            self.frozen_since = None;
            return FreezeStep::Wait;
        }
        let since = *self.frozen_since.get_or_insert(now);
        let wait = STREAM_FREEZE_WAITS[usize::from(self.bounces).min(STREAM_FREEZE_WAITS.len() - 1)];
        if now.saturating_duration_since(since) < wait {
            return FreezeStep::Wait;
        }
        self.frozen_since = None;
        if self.bounces >= STREAM_STALL_MAX_BOUNCES {
            return if std::mem::take(&mut self.is_relaunched) {
                FreezeStep::GaveUp
            } else {
                FreezeStep::Wait
            };
        }
        self.bounced(now, frames);
        FreezeStep::Relaunch
    }

    /// It is being asked again.
    pub(super) fn bounced(&mut self, now: std::time::Instant, frames: u64) {
        self.bounces += 1;
        self.last_bounce = Some(now);
        self.frames_at_bounce = frames;
        self.is_relaunched = true;
        self.is_decoder_trying = false;
        self.decoder_trial_since = None;
    }
}

pub(super) fn should_bounce_stalled_stream(
    entry: &WatchedStallEntry,
    cur_frames: u64,
    now: std::time::Instant,
) -> bool {
    if cur_frames > entry.baseline_frames
        || entry.bounces >= STREAM_STALL_MAX_BOUNCES
        || entry.is_decoder_trying
    {
        return false;
    }
    match entry.last_bounce {
        None => now.saturating_duration_since(entry.since) >= STREAM_STALL_FIRST_BOUNCE,
        Some(prev) => now.saturating_duration_since(prev) >= STREAM_STALL_REPEAT_BOUNCE,
    }
}

/// Bounce a stalled remote screenshare subscription (`false` -> 150 ms -> `true` + the quality chosen)
/// and re-send the reliable `"watch"` data packet so a sleeping streamer's `capture_gate` wakes up.
pub(super) fn spawn_stream_bounce(
    room: Arc<Room>,
    pub_track: RemoteTrackPublication,
    peer_id: String,
    watched_ref: Arc<Mutex<HashSet<String>>>,
    hidden_video_ref: Arc<Mutex<(bool, HashSet<String>)>>,
    audio_ref: Arc<AudioShared>,
    viewer_quality: Arc<Mutex<HashMap<String, VideoQuality>>>,
) {
    pub_track.set_subscribed(false);
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(150)).await;
        let w_snap = watched_ref.lock().clone();
        let hv_snap = hidden_video_ref.lock().clone();
        let deafened = audio_ref.deafened.load(Ordering::Relaxed);
        let scr_muted = audio_ref.get_peer_listen(&peer_id).screen_muted;
        if should_subscribe_track(
            pub_track.source(),
            w_snap.contains(&peer_id),
            hv_snap.0,
            hv_snap.1.contains(&peer_id),
            deafened,
            scr_muted,
        ) {
            pub_track.set_subscribed(true);
            if pub_track.source() == TrackSource::Screenshare {
                let chosen = viewer_quality.lock().get(&peer_id).copied();
                pub_track.set_video_quality(chosen.unwrap_or(VideoQuality::High));
            }
            let watching: Vec<String> = w_snap.into_iter().collect();
            if let Ok(payload) = serde_json::to_vec(&serde_json::json!({ "watching": watching })) {
                let _ = room
                    .local_participant()
                    .publish_data(DataPacket {
                        payload,
                        topic: Some("watch".to_string()),
                        reliable: true,
                        destination_identities: Vec::new(),
                    })
                    .await;
            }
        }
    });
}

pub(super) fn should_subscribe_track(
    source: TrackSource,
    watched: bool,
    window_hidden: bool,
    keep_peer: bool,
    deafened: bool,
    screen_muted: bool,
) -> bool {
    match source {
        TrackSource::Screenshare => watched && (!window_hidden || keep_peer),
        TrackSource::ScreenshareAudio => watched && !deafened && !screen_muted,
        TrackSource::Camera => !window_hidden || keep_peer,
        _ => true,
    }
}

pub(super) fn sync_publication_subscription(
    pub_track: &RemoteTrackPublication,
    peer_id: &str,
    watched: &HashSet<String>,
    hidden_video: &(bool, HashSet<String>),
    audio_shared: &AudioShared,
    force: bool,
) {
    let (window_hidden, keep_peers) = hidden_video;
    let deafened = audio_shared.deafened.load(Ordering::Relaxed);
    let scr_muted = audio_shared.get_peer_listen(peer_id).screen_muted;
    let want = should_subscribe_track(
        pub_track.source(),
        watched.contains(peer_id),
        *window_hidden,
        keep_peers.contains(peer_id),
        deafened,
        scr_muted,
    );
    if force || pub_track.is_desired() != want || (want && pub_track.track().is_none()) {
        pub_track.set_subscribed(want);
    }
}

pub(super) fn sync_all_room_subscriptions(
    room: &Room,
    watched: &HashSet<String>,
    hidden_video: &(bool, HashSet<String>),
    audio_shared: &AudioShared,
    force: bool,
) {
    for (_, p) in room.remote_participants() {
        let peer_id = p.identity().0;
        for (_, pub_track) in p.track_publications() {
            sync_publication_subscription(
                &pub_track,
                &peer_id,
                watched,
                hidden_video,
                audio_shared,
                force,
            );
        }
    }
}

impl MediaTask {
    pub(super) fn set_watched_streams(&mut self, watched: HashSet<String>) {
        self.current_watched = watched.clone();
        self.audio_shared.set_watched_streams(watched.clone());
        if let Some(call) = self.active.as_ref() {
            *call.watched.lock() = watched.clone();
            let hv_snap = call.hidden_video.lock().clone();
            sync_all_room_subscriptions(&call.room, &watched, &hv_snap, &self.audio_shared, false);
            call.watched_resync.notify_one();
        }
    }

    pub(super) fn retry_watch_stream(&mut self, peer_id: String) {
        self.current_watched.insert(peer_id.clone());
        self.audio_shared
            .set_watched_streams(self.current_watched.clone());
        if let Some(call) = self.active.as_ref() {
            call.watched.lock().insert(peer_id.clone());
            *call.retry_watch_peer.lock() = Some(peer_id);
            call.watched_resync.notify_one();
        }
    }

    pub(super) fn set_hidden_video(&mut self, hidden: bool, keep_peers: HashSet<String>) {
        self.current_hidden_video = (hidden, keep_peers);
        if let Some(call) = self.active.as_ref() {
            *call.hidden_video.lock() = self.current_hidden_video.clone();
            let w_snap = call.watched.lock().clone();
            sync_all_room_subscriptions(
                &call.room,
                &w_snap,
                &self.current_hidden_video,
                &self.audio_shared,
                false,
            );
            call.watched_resync.notify_one();
        }
    }

    pub(super) fn sync_listen_prefs(&self) {
        if let Some(call) = self.active.as_ref() {
            call.screen_audio_muted.store(
                self.audio_shared.share_audio_muted.load(Ordering::Relaxed),
                Ordering::Relaxed,
            );
            let w_snap = call.watched.lock().clone();
            let hv_snap = call.hidden_video.lock().clone();
            sync_all_room_subscriptions(&call.room, &w_snap, &hv_snap, &self.audio_shared, false);
        }
    }

    pub(super) fn set_viewer_quality(&self, peer_id: String, quality: String) {
        if let Some(call) = self.active.as_ref() {
            // `screen_quality::viewer_ask`: the held layer's rank; « auto » takes the best.
            let vq = match quality.as_str() {
                "low" => VideoQuality::Low,
                "medium" => VideoQuality::Medium,
                _ => VideoQuality::High,
            };
            call.viewer_quality.lock().insert(peer_id.clone(), vq);
            let pid = ParticipantIdentity(peer_id);
            if let Some(p) = call.room.remote_participants().get(&pid) {
                for (_, pub_track) in p.track_publications() {
                    if pub_track.source() == TrackSource::Screenshare {
                        pub_track.set_video_quality(vq);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn hidden_window_pauses_video_tracks_but_keeps_audio_and_popouts() {
        // Visible window: watched screen & cam subscribed.
        assert!(should_subscribe_track(TrackSource::Screenshare, true, false, false, false, false));
        assert!(!should_subscribe_track(TrackSource::Screenshare, false, false, false, false, false));
        assert!(should_subscribe_track(TrackSource::Camera, false, false, false, false, false));

        // Hidden to tray: remote screen & cam video unsubscribed unless popped out.
        assert!(!should_subscribe_track(TrackSource::Screenshare, true, true, false, false, false));
        assert!(should_subscribe_track(TrackSource::Screenshare, true, true, true, false, false));
        assert!(!should_subscribe_track(TrackSource::Camera, false, true, false, false, false));
        assert!(should_subscribe_track(TrackSource::Camera, false, true, true, false, false));

        // Hidden to tray: microphone & watched screen audio STAY subscribed!
        assert!(should_subscribe_track(TrackSource::Microphone, false, true, false, false, false));
        assert!(should_subscribe_track(TrackSource::ScreenshareAudio, true, true, false, false, false));
        assert!(!should_subscribe_track(TrackSource::ScreenshareAudio, true, true, false, true, false));
        assert!(!should_subscribe_track(TrackSource::ScreenshareAudio, true, true, false, false, true));
    }

#[test]
    fn watched_stream_stall_recovery_bounces_with_backoff_and_stops_on_frame_or_cap() {
        let t0 = std::time::Instant::now();
        let mut entry = WatchedStallEntry::new(t0, 10);
        // Too early (< 4 s) -> wait.
        assert!(!should_bounce_stalled_stream(&entry, 10, t0 + std::time::Duration::from_secs(3)));
        // At 4 s with 0 new frames -> bounce #1.
        assert!(should_bounce_stalled_stream(&entry, 10, t0 + std::time::Duration::from_secs(4)));
        entry.bounces = 1;
        entry.last_bounce = Some(t0 + std::time::Duration::from_secs(4));
        // Cooldown (< 5 s after bounce #1) -> wait.
        assert!(!should_bounce_stalled_stream(&entry, 10, t0 + std::time::Duration::from_secs(8)));
        // 5 s later with still 0 new frames -> bounce #2.
        assert!(should_bounce_stalled_stream(&entry, 10, t0 + std::time::Duration::from_secs(9)));
        // Once any new frame arrives -> never bounce.
        assert!(!should_bounce_stalled_stream(&entry, 11, t0 + std::time::Duration::from_secs(9)));
        // Once max bounces (3) reached -> stop bouncing automatically.
        entry.bounces = STREAM_STALL_MAX_BOUNCES;
        assert!(!should_bounce_stalled_stream(&entry, 10, t0 + std::time::Duration::from_secs(30)));
    }

    /// One share, checked every 5 s as in a call.
    struct Checked {
        entry: WatchedStallEntry,
        now: std::time::Instant,
        frames: u64,
        rx: VideoRxSnapshot,
    }

    impl Checked {
        /// A share that has just played for two checks.
        fn playing() -> Self {
            let now = std::time::Instant::now();
            let mut share = Self {
                entry: WatchedStallEntry::new(now, 0),
                now,
                frames: 0,
                rx: VideoRxSnapshot::default(),
            };
            assert_eq!([share.plays(), share.plays()], [FreezeStep::Wait; 2]);
            share
        }

        fn check(&mut self, is_readable: bool) -> FreezeStep {
            self.now += std::time::Duration::from_secs(5);
            self.entry.check_freeze(self.frames, self.rx.clone(), is_readable, self.now)
        }

        fn plays(&mut self) -> FreezeStep {
            self.frames += 150;
            self.rx.frames_received += 150;
            self.rx.frames_decoded += 150;
            self.rx.bytes_received += 900_000;
            self.check(true)
        }

        /// As in the reports: data comes, no whole picture.
        fn frozen(&mut self) -> FreezeStep {
            self.rx.bytes_received += 900_000;
            self.check(true)
        }

        fn still(&mut self) -> FreezeStep {
            self.rx.bytes_received += 512;
            self.check(true)
        }

        /// A still screen while the media server repeats old packets to measure the line.
        fn still_while_measured(&mut self) -> FreezeStep {
            self.rx.bytes_received += 16_384;
            self.rx.bytes_resent += 16_384;
            self.rx.packets_received += 120;
            self.rx.packets_resent += 120;
            self.check(true)
        }
    }

    /// At which checks a frozen share is asked again, over ten minutes.
    fn relaunches(share: &mut Checked, mut check: impl FnMut(&mut Checked) -> FreezeStep) -> Vec<(u32, FreezeStep)> {
        (1..=120).map(|n| (n * 5, check(share))).filter(|(_, step)| *step != FreezeStep::Wait).collect()
    }

    #[test]
    fn a_share_that_freezes_while_watched_is_asked_again_less_and_less_then_left() {
        let mut share = Checked::playing();
        assert_eq!(
            relaunches(&mut share, Checked::frozen),
            [
                (10, FreezeStep::Relaunch),
                (30, FreezeStep::Relaunch),
                (70, FreezeStep::Relaunch),
                (110, FreezeStep::GaveUp),
            ]
        );
    }

    #[test]
    fn a_relaunch_that_brings_the_picture_back_says_so_once() {
        let mut share = Checked::playing();
        assert_eq!([share.frozen(), share.frozen()], [FreezeStep::Wait, FreezeStep::Relaunch]);
        // The new subscription counts from zero, and a still screen sends one picture only.
        share.rx = VideoRxSnapshot { frames_received: 1, frames_decoded: 1, bytes_received: 90_000, ..Default::default() };
        share.frames += 1;
        assert_eq!(share.check(true), FreezeStep::Repaired);
        assert_eq!(share.still(), FreezeStep::Wait);
        // Frozen again soon after: the longer wait holds, nothing starts over.
        assert_eq!(relaunches(&mut share, Checked::frozen)[0], (20, FreezeStep::Relaunch));
    }

    #[test]
    fn a_picture_back_before_any_check_to_compare_with_counts_as_repaired() {
        let mut share = Checked::playing();
        assert_eq!([share.frozen(), share.frozen()], [FreezeStep::Wait, FreezeStep::Relaunch]);
        // A check falls while the new track is not there yet, then its only picture comes: a still screen.
        share.entry.rest();
        share.rx = VideoRxSnapshot { frames_received: 1, frames_decoded: 1, bytes_received: 90_000, ..Default::default() };
        share.frames += 1;
        assert_eq!(share.check(true), FreezeStep::Repaired);
        assert_eq!(relaunches(&mut share, Checked::still), []);
    }

    #[test]
    fn a_windows_decoder_going_over_to_the_processor_is_left_to_it() {
        // Whole pictures come, slowly, and none gets out: the decoder counts them.
        let feed = |share: &mut Checked, pictures: u64| {
            share.rx.frames_received += pictures;
            share.rx.bytes_received += 90_000;
            share.check(true)
        };
        let mut share = Checked::playing();
        share.rx.impl_name = "MediaFoundation H264 HW Decoder".into();
        share.plays();
        let trying = [feed(&mut share, 8), feed(&mut share, 8), feed(&mut share, 8)];
        assert_eq!(trying, [FreezeStep::Wait; 3]);
        // The processor takes over: two checks more for its first picture.
        share.rx.impl_name = "MediaFoundation H264 SW Decoder".into();
        assert_eq!([feed(&mut share, 8), feed(&mut share, 8)], [FreezeStep::Wait; 2]);
        assert_eq!(feed(&mut share, 8), FreezeStep::Relaunch);

        // It never takes over: asked again all the same.
        let mut share = Checked::playing();
        share.rx.impl_name = "MediaFoundation H264 HW Decoder".into();
        share.plays();
        assert_eq!([feed(&mut share, 100), feed(&mut share, 100)], [FreezeStep::Wait, FreezeStep::Relaunch]);

        // The same before a first picture, for the other rule.
        let mut share = Checked::playing();
        share.entry = WatchedStallEntry::new(share.now, share.frames);
        share.rx = VideoRxSnapshot { impl_name: "MediaFoundation H264 HW Decoder".into(), ..Default::default() };
        feed(&mut share, 10);
        assert!(!should_bounce_stalled_stream(&share.entry, share.frames, share.now));
        feed(&mut share, 100);
        assert!(should_bounce_stalled_stream(&share.entry, share.frames, share.now));

        // One picture went in, none came out, and the screen hardly moves: it is not waited for without end.
        let mut share = Checked::playing();
        share.entry = WatchedStallEntry::new(share.now, share.frames);
        share.rx = VideoRxSnapshot { impl_name: "MediaFoundation H264 HW Decoder".into(), ..Default::default() };
        feed(&mut share, 1);
        assert!(!should_bounce_stalled_stream(&share.entry, share.frames, share.now));
        for _ in 0..3 {
            share.still();
        }
        assert!(should_bounce_stalled_stream(&share.entry, share.frames, share.now));
    }

    #[test]
    fn a_share_that_played_long_enough_may_be_asked_again_as_many_times() {
        let mut share = Checked::playing();
        relaunches(&mut share, Checked::frozen);
        assert_eq!(share.entry.bounces, STREAM_STALL_MAX_BOUNCES);
        share.plays();
        assert_eq!(relaunches(&mut share, Checked::frozen)[0], (10, FreezeStep::Relaunch));
    }

    #[test]
    fn a_share_that_is_not_broken_is_never_asked_again() {
        assert_eq!(relaunches(&mut Checked::playing(), Checked::still), [], "a still screen");
        assert_eq!(relaunches(&mut Checked::playing(), Checked::still_while_measured), [], "a still one, line measured");
        assert_eq!(relaunches(&mut Checked::playing(), Checked::plays), [], "one that plays");
        // A picture now and then, never two empty checks with data.
        let mut n = 0;
        let slow = |share: &mut Checked| {
            n += 1;
            if n % 2 == 0 { share.plays() } else { share.frozen() }
        };
        assert_eq!(relaunches(&mut Checked::playing(), slow), [], "a slow one");
        // Asking again brings no key. Once it is there, the count starts from then.
        let mut share = Checked::playing();
        let no_key = |share: &mut Checked| {
            share.rx.bytes_received += 900_000;
            share.check(false)
        };
        assert_eq!(relaunches(&mut share, no_key), [], "a missing key");
        assert_eq!([share.frozen(), share.frozen()], [FreezeStep::Wait, FreezeStep::Relaunch]);
        // Paused or hidden between two checks: counted again from the start.
        let mut share = Checked::playing();
        share.frozen();
        share.entry.rest();
        assert_eq!([share.frozen(), share.frozen(), share.frozen()], [FreezeStep::Wait, FreezeStep::Wait, FreezeStep::Relaunch]);
        // Never a first picture: the other rule asks for it.
        let mut share = Checked::playing();
        share.entry = WatchedStallEntry::new(share.now, share.frames);
        assert_eq!(relaunches(&mut share, Checked::frozen), []);
    }

    #[test]
    fn a_share_black_from_the_start_is_told_as_lost_once_its_bounces_are_used() {
        let mut share = Checked::playing();
        share.entry = WatchedStallEntry::new(share.now, share.frames);
        let watch = |share: &mut Checked| {
            let step = share.frozen();
            if should_bounce_stalled_stream(&share.entry, share.frames, share.now) {
                share.entry.bounced(share.now, share.frames);
            }
            assert!(!share.entry.has_played());
            step
        };
        // Bounced at 5, 10 and 15 s.
        assert_eq!(relaunches(&mut share, watch), [(35, FreezeStep::GaveUp)]);
        assert_eq!(share.entry.bounces, STREAM_STALL_MAX_BOUNCES);

        // The picture was there before this watch and the window was hidden since: the first-picture
        // rule no longer looks at it, this one does.
        let mut share = Checked::playing();
        share.entry.rest();
        share.rx = VideoRxSnapshot::default();
        assert!(!should_bounce_stalled_stream(&share.entry, share.frames, share.now));
        let first = [share.frozen(), share.frozen(), share.frozen()];
        assert_eq!(first, [FreezeStep::Wait, FreezeStep::Wait, FreezeStep::Relaunch]);
    }

    #[test]
    fn windows_mediafoundation_decoder_remembers_hw_failure_across_bounces() {
        let mf_cpp = include_str!("../../../../patches/webrtc-sys/src/mf/mf_h264_decoder_impl.cpp");
        assert!(
            mf_cpp.contains("g_mf_hw_decode_disabled.store(true"),
            "HW MFT fallback must persist across stream bounces so relaunch does not reopen a broken HW decoder"
        );
        assert!(
            mf_cpp.contains("!g_mf_hw_decode_disabled.load("),
            "Configure() must skip broken HW MFT once fallback has triggered"
        );
        assert!(
            mf_cpp.contains("DecodeInternal(input_image, false)"),
            "HW->SW fallback on a keyframe must decode that keyframe immediately on the CPU MFT"
        );
        assert!(
            mf_cpp.contains("inputs_since_last_output_ >= 2 && stall_ms >= 3000"),
            "slow 1440p keyframe stalls must trigger HW->SW fallback within 3s after 2 unanswered inputs"
        );
        assert!(
            mf_cpp.contains("kMaxConsecutiveSwResets = 1"),
            "SW MFT must escalate to OpenH264 after 1 reset instead of 9s+ black screens"
        );
    }
}
