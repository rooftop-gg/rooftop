//! What listens to the room as long as the call is on: who is there, what they send, what stops.

mod data;
mod health;
mod tracks;
mod unread;

use livekit::{
    DisconnectReason, Room, RoomEvent,
    options::TrackPublishOptions,
    id::TrackSid,
    prelude::{LocalAudioTrack, LocalTrackPublication, Participant, TrackPublication, TrackSource},
    track::VideoQuality,
};
use parking_lot::Mutex;
use rooftop_audio::audio::AudioShared;
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicI32, Ordering},
    },
};
use tokio::sync::mpsc;

use crate::{
    livekit_client::{
        e2ee::{VoiceE2eeEngine, sync_local_frame_cryptors},
        messages::{InternalMediaEvt, LivePeer, MediaEvent},
        mic::{
            local_can_publish_mic, mute_from_here, mute_to_catch_up, try_publish_mic, wants_silence,
        },
        publish::{HW_PROBE_TELEMETRY_SENT, probe_hardware_video_encoders},
        subscriptions::WatchedStallEntry,
    },
    video::{DecodedVideoFrame, VideoStats},
};
use health::HealthState;
use unread::UnreadTracks;

/// What listens to the room of a call, as long as it is on.
pub(super) struct RoomListener {
    pub(super) room: Arc<Room>,
    pub(super) e2ee: Arc<Mutex<Option<VoiceE2eeEngine>>>,
    pub(super) e2ee_key_index: Arc<AtomicI32>,
    pub(super) e2ee_ready: Arc<tokio::sync::Notify>,
    pub(super) audio_shared: Arc<AudioShared>,
    pub(super) video_stats: Arc<VideoStats>,
    pub(super) emit_gpui_video: bool,
    pub(super) evt_tx: mpsc::UnboundedSender<MediaEvent>,
    pub(super) int_tx: mpsc::UnboundedSender<InternalMediaEvt>,
    pub(super) call_gen: u64,
    pub(super) channel: String,
    pub(super) frame_tx: mpsc::Sender<DecodedVideoFrame>,
    pub(super) server_muted: Arc<AtomicBool>,
    pub(super) local_mute_at_ms: Arc<std::sync::atomic::AtomicU64>,
    pub(super) mic_pub: Arc<Mutex<Option<LocalTrackPublication>>>,
    pub(super) mic_publishing: Arc<AtomicBool>,
    pub(super) mic_track: LocalAudioTrack,
    pub(super) pub_opts: TrackPublishOptions,
    pub(super) watched: Arc<Mutex<HashSet<String>>>,
    pub(super) pass_while_away: Arc<Mutex<Option<std::time::Instant>>>,
    pub(super) hidden_video: Arc<Mutex<(bool, HashSet<String>)>>,
    pub(super) watched_resync: Arc<tokio::sync::Notify>,
    pub(super) retry_watch_peer: Arc<Mutex<Option<String>>>,
    pub(super) viewer_quality: Arc<Mutex<HashMap<String, VideoQuality>>>,
    pub(super) peers_watching_me: Arc<Mutex<HashSet<String>>>,
    pub(super) peers: HashMap<String, LivePeer>,
    pub(super) sub_tasks: HashMap<String, tokio::task::JoinHandle<()>>,
    /// Active video track SID per `(peer_id, is_camera)` so rapid stream switches abort stale
    /// consumers immediately and late `TrackUnsubscribed` events never clear a newer stream.
    pub(super) peer_video_sids: HashMap<(String, bool), String>,
    pub(super) mic_retry_task: Option<tokio::task::JoinHandle<()>>,
    pub(super) sub_retries: HashMap<String, u8>,
    pub(super) watched_stalls: HashMap<String, WatchedStallEntry>,
    pub(super) track_sub_failed_alerted: bool,
    pub(super) reconnect_times: std::collections::VecDeque<std::time::Instant>,
    pub(super) last_reconnect_flap_alert: Option<std::time::Instant>,
    pub(super) health: HealthState,
    pub(super) unread: UnreadTracks,
}

/// What a report calls the cause of a cut: the link that says who is there, or the one the voices go
/// through, ours out or theirs in.
fn cut_cause(said: &str) -> &'static str {
    match said {
        "RR_SIGNAL_DISCONNECTED" => "signal",
        "RR_PUBLISHER_FAILED" => "media_out",
        "RR_SUBSCRIBER_FAILED" => "media_in",
        "RR_SWITCH_CANDIDATE" => "route",
        _ => "unknown",
    }
}

/// As often as the web looks.
const WHO_SPEAKS_EVERY: std::time::Duration = std::time::Duration::from_millis(60);

/// Periodic safety check: if any remote microphone or watched screen
/// track is still unsubscribed after SDP negotiation (e.g. race with
/// local publish or late SetWatchedStreams), re-request subscription.
/// Check every 400 ms right after connect/reconnect, then relax to 2 s.
struct SubAudit {
    fast_ticks: u8,
    every: tokio::time::Interval,
}

impl SubAudit {
    async fn fast() -> Self {
        let mut every = tokio::time::interval(std::time::Duration::from_millis(400));
        every.tick().await;
        Self {
            fast_ticks: 4,
            every,
        }
    }

    /// One more check: true while they are still close together.
    async fn step(&mut self) -> bool {
        let is_fast_tick = self.fast_ticks > 0;
        if self.fast_ticks > 0 {
            self.fast_ticks -= 1;
            if self.fast_ticks == 0 {
                self.every = tokio::time::interval(std::time::Duration::from_secs(2));
                self.every.tick().await;
            }
        }
        is_fast_tick
    }
}

impl RoomListener {
    pub(super) async fn run(mut self, mut events: mpsc::UnboundedReceiver<RoomEvent>) {
        {
            let w_snap = self.watched.lock().clone();
            let hv_snap = self.hidden_video.lock().clone();
            for (_, p) in self.room.remote_participants() {
                self.add_participant(&p, &w_snap, &hv_snap);
            }
        }
        self.peers_changed();

        let mut sub_audit = SubAudit::fast().await;
        let mut health_check = tokio::time::interval(std::time::Duration::from_secs(5));
        health_check.tick().await;
        let mut unread_look = tokio::time::interval(std::time::Duration::from_secs(1));
        unread_look.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut who_speaks = tokio::time::interval(WHO_SPEAKS_EVERY);
        who_speaks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        self.tell_the_encoders_once();

        loop {
            let ev = tokio::select! {
                _ = health_check.tick() => {
                    self.check_health().await;
                    continue;
                }
                _ = unread_look.tick(), if !self.unread.is_empty() => {
                    self.look_at_unread().await;
                    continue;
                }
                _ = who_speaks.tick(), if !self.peers.is_empty() => {
                    self.look_who_speaks();
                    continue;
                }
                _ = self.watched_resync.notified() => {
                    self.resync_watched();
                    continue;
                }
                _ = sub_audit.every.tick() => {
                    let is_fast_tick = sub_audit.step().await;
                    self.audit_subscriptions(is_fast_tick);
                    continue;
                }
                ev = events.recv() => match ev {
                    Some(ev) => ev,
                    None => break,
                }
            };
            match ev {
                RoomEvent::ParticipantConnected(p) => self.participant_connected(p),
                RoomEvent::TrackPublished {
                    publication,
                    participant,
                } => self.track_published(publication, participant),
                RoomEvent::TrackUnpublished {
                    publication,
                    participant,
                } => self.track_unpublished(publication, participant),
                RoomEvent::ParticipantDisconnected(p) => self.participant_disconnected(p),
                RoomEvent::TrackSubscribed {
                    track,
                    publication,
                    participant,
                } => self.track_subscribed(track, publication, participant),
                RoomEvent::TrackSubscriptionFailed {
                    participant,
                    error,
                    track_sid,
                } => self.track_subscription_failed(participant, error, track_sid),
                RoomEvent::TrackUnsubscribed {
                    publication,
                    participant,
                    ..
                } => self.track_unsubscribed(publication, participant),
                RoomEvent::DataReceived {
                    payload,
                    topic,
                    participant,
                    ..
                } => self.data_received(payload, topic, participant),
                RoomEvent::TrackMuted {
                    participant,
                    publication,
                } => self.track_muted(participant, publication),
                RoomEvent::TrackUnmuted {
                    participant,
                    publication,
                } => self.track_unmuted(participant, publication),
                RoomEvent::Reconnecting => self.reconnecting(),
                RoomEvent::Reconnected => self.reconnected(&mut sub_audit).await,
                RoomEvent::LocalTrackPublished { .. } => {
                    sync_local_frame_cryptors(&self.room, self.e2ee_key_index.load(Ordering::Acquire));
                }
                RoomEvent::LocalTrackUnpublished { publication, .. } => {
                    self.local_track_unpublished(publication)
                }
                RoomEvent::LocalTrackRepublished {
                    previous_sid,
                    publication,
                    ..
                } => {
                    sync_local_frame_cryptors(&self.room, self.e2ee_key_index.load(Ordering::Acquire));
                    self.local_track_republished(previous_sid, publication);
                }
                RoomEvent::E2eeStateChanged { participant, track_sid, state } => {
                    self.health.key_heard(participant.identity().0, format!("{state:?}"));
                    rooftop_core::diag::log(format!(
                        "voice e2ee frame_cryptor peer={} state={:?}",
                        participant.identity().0,
                        state
                    ));
                    self.reading_changed(participant.identity().0, track_sid.to_string(), state);
                }
                RoomEvent::ParticipantPermissionChanged {
                    participant,
                    permission,
                } => self.permission_changed(
                    participant,
                    permission.as_ref().map(|p| p.can_publish).unwrap_or(false),
                ),
                RoomEvent::Disconnected { reason } => {
                    self.disconnected(reason);
                    break;
                }
                _ => {}
            }
        }
        if let Some(h) = self.mic_retry_task.take() {
            h.abort();
        }
        for (_, h) in self.sub_tasks {
            h.abort();
        }
    }

    fn peers_changed(&self) {
        if let Some(engine) = self.e2ee.lock().as_mut() {
            engine.set_live_peers(&self.room, self.peers.keys().cloned());
        }
        self.show_peers();
    }

    fn show_peers(&self) {
        let _ = self.evt_tx.send(MediaEvent::PeersChanged(
            self.peers.values().cloned().collect(),
        ));
    }

    /// Once for the app: which encoders this computer has.
    fn tell_the_encoders_once(&self) {
        if !HW_PROBE_TELEMETRY_SENT.swap(true, Ordering::AcqRel) {
            let audio_probe = self.audio_shared.clone();
            tokio::spawn(async move {
                if let Ok(caps) = tokio::task::spawn_blocking(probe_hardware_video_encoders).await {
                    let detail = match (caps.has_hw_h264, caps.has_hw_av1) {
                        (true, true) => "h264hw_av1hw",
                        (true, false) => "h264hw_av1no",
                        (false, _) => "h264sw_av1no",
                    };
                    audio_probe.push_telemetry("perf_hw_probe", detail.to_string());
                }
            });
        }
    }

    /// Lights whoever is heard, from the sound that arrives and not from the media server's list.
    fn look_who_speaks(&mut self) {
        let heard = self.audio_shared.who_is_speaking();
        let mut changed = false;
        for peer in self.peers.values_mut() {
            let speaking = heard.contains(&peer.id);
            changed |= speaking != peer.speaking;
            peer.speaking = speaking;
        }
        if changed {
            self.show_peers();
        }
    }

    fn track_muted(&mut self, participant: Participant, publication: TrackPublication) {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let recent_local_mute =
            now_ms.saturating_sub(self.local_mute_at_ms.load(Ordering::Acquire)) < 750;
        if matches!(participant, Participant::Local(_))
            && publication.source() == TrackSource::Microphone
            && !recent_local_mute
            && ((!self.audio_shared.mic_blocked()
                && !self.audio_shared.deafened.load(Ordering::Relaxed))
                || self.audio_shared.is_soundbox_tx_playing())
        {
            self.server_muted.store(true, Ordering::Release);
            self.audio_shared.stop_soundbox_tx();
            rooftop_core::diag::log(format!(
                "livekit local mic track muted by server channel={}",
                self.channel
            ));
            let _ = self.evt_tx.send(MediaEvent::LocalMicMutedByServer);
        }
    }

    fn track_unmuted(&mut self, participant: Participant, publication: TrackPublication) {
        if matches!(participant, Participant::Local(_))
            && publication.source() == TrackSource::Microphone
        {
            self.server_muted.store(false, Ordering::Release);
        }
    }

    fn local_track_unpublished(&mut self, publication: LocalTrackPublication) {
        if publication.source() == TrackSource::Microphone {
            *self.mic_pub.lock() = None;
            self.audio_shared
                .mic_track_published
                .store(false, Ordering::Release);
        }
    }

    /// After a long cut the library itself puts back what this computer sends, under new ids: the
    /// microphone is kept here, the camera and the share by the call.
    fn local_track_republished(&self, previous: TrackSid, publication: LocalTrackPublication) {
        rooftop_core::diag::log(format!(
            "livekit {:?} back after the cut sid={previous} -> {}",
            publication.source(),
            publication.sid()
        ));
        if publication.source() != TrackSource::Microphone {
            let _ = self.int_tx.send(InternalMediaEvt::TrackRepublished {
                call_gen: self.call_gen,
                previous,
                now: publication.sid(),
            });
            return;
        }
        // Held to the end, so the button pressed at this very moment comes after.
        let mut mic_pub = self.mic_pub.lock();
        match mute_to_catch_up(
            wants_silence(&self.audio_shared),
            publication.is_muted(),
            self.server_muted.load(Ordering::Acquire),
        ) {
            Some(true) => mute_from_here(&publication, &self.local_mute_at_ms),
            Some(false) => publication.unmute(),
            None => {}
        }
        *mic_pub = Some(publication);
        self.audio_shared
            .mic_track_published
            .store(true, Ordering::Release);
    }

    fn permission_changed(&mut self, participant: Participant, can_publish: bool) {
        if matches!(participant, Participant::Local(_)) {
            if can_publish && self.mic_pub.lock().is_none() {
                self.retry_mic();
            }
        }
    }

    /// The microphone could not go out before: try again (awaiting the first MLS epoch if still negotiating).
    fn retry_mic(&mut self) {
        if let Some(prev) = self.mic_retry_task.take() {
            prev.abort();
        }
        let e2ee = self.e2ee.clone();
        let e2ee_ready = self.e2ee_ready.clone();
        let room = self.room.clone();
        let mic_track = self.mic_track.clone();
        let pub_opts = self.pub_opts.clone();
        let mic_pub = self.mic_pub.clone();
        let mic_publishing = self.mic_publishing.clone();
        let audio_shared = self.audio_shared.clone();
        let local_mute_at_ms = self.local_mute_at_ms.clone();
        let evt_tx = self.evt_tx.clone();
        self.mic_retry_task = Some(tokio::spawn(async move {
            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(12);
            loop {
                let notified = e2ee_ready.notified();
                let blocked = e2ee
                    .lock()
                    .as_ref()
                    .is_some_and(|eng| eng.blocks_plaintext_publish());
                if !blocked {
                    break;
                }
                if tokio::time::timeout_at(deadline, notified).await.is_err() {
                    rooftop_core::diag::log("voice e2ee: retry_mic initial MLS epoch still pending after 12s; keeping SFrame enabled while watchdog retries");
                    break;
                }
            }
            try_publish_mic(
                room,
                mic_track,
                pub_opts,
                mic_pub,
                mic_publishing,
                audio_shared,
                local_mute_at_ms,
                evt_tx,
            )
            .await;
        }));
    }

    fn reconnecting(&mut self) {
        let cause = cut_cause(self.room.reconnect_cause());
        rooftop_core::diag::log(format!("livekit reconnecting channel={} cause={cause}", self.channel));
        // Each cut has its own time to come back.
        *self.pass_while_away.lock() = None;
        let now = std::time::Instant::now();
        self.reconnect_times.push_back(now);
        while let Some(&front) = self.reconnect_times.front() {
            if now.saturating_duration_since(front) > std::time::Duration::from_secs(60) {
                self.reconnect_times.pop_front();
            } else {
                break;
            }
        }
        if self.reconnect_times.len() >= 3
            && self.last_reconnect_flap_alert.is_none_or(|t| {
                now.saturating_duration_since(t) >= std::time::Duration::from_secs(60)
            })
        {
            self.last_reconnect_flap_alert = Some(now);
            // The network of the user, the media server or its signalling: the last cut tells which one.
            let detail = format!("flapping: {}/60s cause={cause}", self.reconnect_times.len());
            rooftop_core::diag::log(format!("health alert: livekit_flapping {detail}"));
            let _ = self.evt_tx.send(MediaEvent::HealthAlert {
                tag: "livekit_flapping",
                detail,
            });
        }
        let _ = self.evt_tx.send(MediaEvent::Reconnecting);
    }

    async fn reconnected(&mut self, sub_audit: &mut SubAudit) {
        rooftop_core::diag::log(format!(
            "livekit reconnected channel={} remote_peers={}",
            self.channel,
            self.room.remote_participants().len()
        ));
        self.sub_retries.clear();
        self.watched_stalls.clear();
        *sub_audit = SubAudit::fast().await;
        if self.mic_pub.lock().is_none() && local_can_publish_mic(&self.room) {
            self.retry_mic();
        }
        let w_snap = self.watched.lock().clone();
        let hv_snap = self.hidden_video.lock().clone();
        let mut seen_ids: HashSet<String> = HashSet::new();
        for (_, p) in self.room.remote_participants() {
            let id = p.identity().0;
            seen_ids.insert(id.clone());
            let name = if p.name().is_empty() {
                id.clone()
            } else {
                p.name()
            };
            self.peers.entry(id.clone()).or_insert_with(|| LivePeer {
                id: id.clone(),
                name: name.clone(),
                speaking: false,
                sharing_screen: false,
                has_screen_audio: false,
                cam_on: false,
            });
            self.follow_tracks(&p, &id, &name, &w_snap, &hv_snap, true);
            if let Some(peer) = self.peers.get_mut(&id) {
                peer.name = name;
            }
        }
        self.peers.retain(|id, _| seen_ids.contains(id));
        self.peers_changed();
        let _ = self.evt_tx.send(MediaEvent::Connected {
            channel: self.channel.clone(),
        });
    }

    fn disconnected(&self, reason: DisconnectReason) {
        rooftop_core::diag::log(format!(
            "livekit disconnected channel={} reason={reason:?}",
            self.channel
        ));
        let room_deleted = matches!(reason, DisconnectReason::RoomDeleted);
        let _ = self.int_tx.send(InternalMediaEvt::RoomDisconnected {
            call_gen: self.call_gen,
            room_deleted,
        });
    }
}
