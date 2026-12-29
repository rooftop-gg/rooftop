//! What the others publish: asked for, played, and asked for again when it does not come.

use livekit::{
    prelude::{RemoteParticipant, RemoteTrack, RemoteTrackPublication, TrackSid, TrackSource},
    track::{TrackError, VideoQuality},
};
use rooftop_audio::audio::spawn_remote_audio_consumer;
use std::{collections::HashSet, sync::atomic::Ordering};

use super::RoomListener;
use crate::{
    livekit_client::{
        messages::{LivePeer, MediaEvent},
        subscriptions::{
            WatchedStallEntry, should_bounce_stalled_stream, should_subscribe_track,
            spawn_stream_bounce, sync_publication_subscription,
        },
    },
    video::spawn_remote_video_consumer,
};

impl RoomListener {
    /// Someone in the room: named among the others, and what they publish is followed.
    pub(super) fn add_participant(
        &mut self,
        p: &RemoteParticipant,
        w_snap: &HashSet<String>,
        hv_snap: &(bool, HashSet<String>),
    ) {
        let id = p.identity().0;
        let name = if p.name().is_empty() {
            id.clone()
        } else {
            p.name()
        };
        self.peers.insert(
            id.clone(),
            LivePeer {
                id: id.clone(),
                name: name.clone(),
                speaking: false,
                sharing_screen: false,
                has_screen_audio: false,
                cam_on: false,
            },
        );
        self.follow_tracks(p, &id, &name, w_snap, hv_snap, false);
    }

    /// What someone publishes: asked for or not, and played at once when it is already there.
    pub(super) fn follow_tracks(
        &mut self,
        p: &RemoteParticipant,
        id: &str,
        name: &str,
        w_snap: &HashSet<String>,
        hv_snap: &(bool, HashSet<String>),
        force: bool,
    ) {
        let mut sharing_screen = false;
        let mut has_screen_audio = false;
        let mut cam_on = false;
        let pubs: Vec<_> = p.track_publications().into_values().collect();
        for pub_track in pubs {
            match pub_track.source() {
                TrackSource::Screenshare => sharing_screen = true,
                TrackSource::ScreenshareAudio => has_screen_audio = true,
                TrackSource::Camera => cam_on = true,
                _ => {}
            }
            sync_publication_subscription(
                &pub_track,
                id,
                w_snap,
                hv_snap,
                &self.audio_shared,
                force,
            );
            if let Some(track) = pub_track.track() {
                self.attach_track(track, &pub_track, id.to_string(), name.to_string(), false);
            }
        }
        if let Some(peer) = self.peers.get_mut(id) {
            peer.sharing_screen = sharing_screen;
            peer.has_screen_audio = has_screen_audio;
            peer.cam_on = cam_on;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn attach_track(
        &mut self,
        track: RemoteTrack,
        publication: &RemoteTrackPublication,
        peer_id: String,
        peer_name: String,
        replace_existing: bool,
    ) {
        let sid = publication.sid().to_string();
        if !replace_existing && self.sub_tasks.get(&sid).is_some_and(|h| !h.is_finished()) {
            return;
        }
        if let Some(prev) = self.sub_tasks.remove(&sid) {
            prev.abort();
        }
        match track {
            RemoteTrack::Audio(audio_track) => {
                let is_screen_aud = publication.source() == TrackSource::ScreenshareAudio;
                rooftop_core::diag::log(format!(
                    "livekit audio subscribed peer={peer_id} sid={sid} screen={is_screen_aud}"
                ));
                let handle = spawn_remote_audio_consumer(
                    peer_id,
                    audio_track.rtc_track(),
                    self.audio_shared.clone(),
                    is_screen_aud,
                );
                self.sub_tasks.insert(sid, handle);
            }
            RemoteTrack::Video(video_track) => {
                let is_cam = publication.source() == TrackSource::Camera;
                // Always request the top simulcast layer immediately on subscribe (both camera and
                // screenshare) so viewers never start stuck on a blurry low/medium layer before touching
                // the quality picker. A screen asked again keeps the quality picked.
                let chosen = self.viewer_quality.lock().get(&peer_id).copied();
                publication.set_video_quality(chosen.filter(|_| !is_cam).unwrap_or(VideoQuality::High));
                rooftop_core::diag::log(format!(
                    "livekit video subscribed peer={peer_id} sid={sid} source={:?}",
                    publication.source()
                ));
                if let Some(peer) = self.peers.get_mut(&peer_id) {
                    if is_cam {
                        peer.cam_on = true;
                    } else {
                        peer.sharing_screen = true;
                    }
                    self.peers_changed();
                }
                // Abort any previous consumer task for this peer's same video kind (e.g. rapid
                // stream switch publishing a new track SID before the old SID unsubscribes) so
                // stale frames never overwrite the newly published stream.
                if let Some(old_sid) = self.peer_video_sids.insert((peer_id.clone(), is_cam), sid.clone()) {
                    if old_sid != sid {
                        if let Some(prev) = self.sub_tasks.remove(&old_sid) {
                            prev.abort();
                        }
                    }
                }
                let handle = spawn_remote_video_consumer(
                    peer_id,
                    peer_name,
                    video_track.rtc_track(),
                    is_cam,
                    self.emit_gpui_video,
                    self.video_stats.clone(),
                    self.frame_tx.clone(),
                );
                self.sub_tasks.insert(sid, handle);
            }
        }
    }

    pub(super) fn participant_connected(&mut self, p: RemoteParticipant) {
        let w_snap = self.watched.lock().clone();
        let hv_snap = self.hidden_video.lock().clone();
        self.add_participant(&p, &w_snap, &hv_snap);
        self.peers_changed();
    }

    pub(super) fn participant_disconnected(&mut self, p: RemoteParticipant) {
        let id = p.identity().0;
        self.peers.remove(&id);
        self.peer_video_sids.remove(&(id.clone(), false));
        self.peer_video_sids.remove(&(id.clone(), true));
        self.watched_stalls.remove(&id);
        self.video_stats.clear_peer_screen_frames(&id);
        self.peers_watching_me.lock().remove(&id);
        self.audio_shared.remove_peer(&id);
        let _ = self.evt_tx.send(MediaEvent::VideoStopped {
            peer_id: id.clone(),
            is_local: false,
        });
        let _ = self.evt_tx.send(MediaEvent::CamStopped {
            peer_id: id,
            is_local: false,
        });
        self.peers_changed();
    }

    pub(super) fn track_published(
        &mut self,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant,
    ) {
        let peer_id = participant.identity().0;
        let peer_name = if participant.name().is_empty() {
            peer_id.clone()
        } else {
            participant.name()
        };
        let w_snap = self.watched.lock().clone();
        let hv_snap = self.hidden_video.lock().clone();
        if publication.source() == TrackSource::Screenshare {
            self.watched_stalls.remove(&peer_id);
            self.sub_retries.remove(&publication.sid().to_string());
        }
        sync_publication_subscription(
            &publication,
            &peer_id,
            &w_snap,
            &hv_snap,
            &self.audio_shared,
            false,
        );
        if let Some(track) = publication.track() {
            self.attach_track(track, &publication, peer_id.clone(), peer_name, false);
        }
        if let Some(peer) = self.peers.get_mut(&peer_id) {
            let mut changed = false;
            match publication.source() {
                TrackSource::Screenshare => {
                    peer.sharing_screen = true;
                    changed = true;
                }
                TrackSource::ScreenshareAudio => {
                    peer.has_screen_audio = true;
                    changed = true;
                }
                TrackSource::Camera => {
                    peer.cam_on = true;
                    changed = true;
                }
                _ => {}
            }
            if changed {
                self.peers_changed();
            }
        }
    }

    pub(super) fn track_unpublished(
        &mut self,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant,
    ) {
        let sid = publication.sid().to_string();
        self.sub_retries.remove(&sid);
        if let Some(h) = self.sub_tasks.remove(&sid) {
            h.abort();
        }
        let peer_id = participant.identity().0;
        match publication.source() {
            TrackSource::Screenshare => {
                // Only clear active screen state if this unpublished SID is still the peer's
                // current screenshare track (a rapid restart may have already published a newer SID).
                let is_current = self
                    .peer_video_sids
                    .get(&(peer_id.clone(), false))
                    .is_none_or(|cur| cur == &sid);
                if is_current {
                    self.peer_video_sids.remove(&(peer_id.clone(), false));
                    self.watched_stalls.remove(&peer_id);
                    self.video_stats.clear_peer_screen_frames(&peer_id);
                    self.viewer_quality.lock().remove(&peer_id);
                    if let Some(peer) = self.peers.get_mut(&peer_id) {
                        peer.sharing_screen = false;
                        self.peers_changed();
                    }
                    let _ = self.evt_tx.send(MediaEvent::VideoStopped {
                        peer_id,
                        is_local: false,
                    });
                }
            }
            TrackSource::ScreenshareAudio => {
                self.audio_shared.remove_peer_screen_audio(&peer_id);
                if let Some(peer) = self.peers.get_mut(&peer_id) {
                    peer.has_screen_audio = false;
                    self.peers_changed();
                }
            }
            TrackSource::Camera => {
                let is_current = self
                    .peer_video_sids
                    .get(&(peer_id.clone(), true))
                    .is_none_or(|cur| cur == &sid);
                if is_current {
                    self.peer_video_sids.remove(&(peer_id.clone(), true));
                    if let Some(peer) = self.peers.get_mut(&peer_id) {
                        peer.cam_on = false;
                        self.peers_changed();
                    }
                    let _ = self.evt_tx.send(MediaEvent::CamStopped {
                        peer_id,
                        is_local: false,
                    });
                }
            }
            TrackSource::Microphone => {
                self.audio_shared.remove_peer_mic(&peer_id);
            }
            _ => {}
        }
    }

    pub(super) fn track_subscribed(
        &mut self,
        track: RemoteTrack,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant,
    ) {
        let peer_id = participant.identity().0;
        let peer_name = if participant.name().is_empty() {
            peer_id.clone()
        } else {
            participant.name()
        };
        self.sub_retries.remove(&publication.sid().to_string());
        self.attach_track(track, &publication, peer_id, peer_name, true);
    }

    pub(super) fn track_unsubscribed(
        &mut self,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant,
    ) {
        let sid = publication.sid().to_string();
        if let Some(h) = self.sub_tasks.remove(&sid) {
            h.abort();
        }
        let peer_id = participant.identity().0;
        match publication.source() {
            TrackSource::Microphone => {
                self.audio_shared.remove_peer_mic(&peer_id);
            }
            TrackSource::ScreenshareAudio => {
                self.audio_shared.remove_peer_screen_audio(&peer_id);
            }
            TrackSource::Camera => {
                let is_current = self
                    .peer_video_sids
                    .get(&(peer_id.clone(), true))
                    .is_none_or(|cur| cur == &sid);
                if is_current {
                    self.peer_video_sids.remove(&(peer_id.clone(), true));
                    let _ = self.evt_tx.send(MediaEvent::CamStopped {
                        peer_id,
                        is_local: false,
                    });
                }
            }
            TrackSource::Screenshare => {
                // Keep `peer.sharing_screen = true` on unsubscribe (user clicked
                // "Stop watching"); `TrackUnpublished` clears it when the peer stops.
                let is_current = self
                    .peer_video_sids
                    .get(&(peer_id.clone(), false))
                    .is_none_or(|cur| cur == &sid);
                if is_current {
                    self.peer_video_sids.remove(&(peer_id.clone(), false));
                    let _ = self.evt_tx.send(MediaEvent::VideoStopped {
                        peer_id,
                        is_local: false,
                    });
                }
            }
            _ => {}
        }
    }

    pub(super) fn track_subscription_failed(
        &mut self,
        participant: RemoteParticipant,
        error: TrackError,
        track_sid: TrackSid,
    ) {
        let peer_id = participant.identity().0;
        eprintln!(
            "[rooftop-native] livekit TrackSubscriptionFailed peer={} sid={} err={error}",
            peer_id, track_sid
        );
        rooftop_core::diag::log(format!(
            "livekit TrackSubscriptionFailed peer={peer_id} sid={track_sid} err={error}"
        ));
        if !self.track_sub_failed_alerted {
            self.track_sub_failed_alerted = true;
            let _ = self.evt_tx.send(MediaEvent::HealthAlert {
                tag: "livekit_media",
                detail: format!("track_sub_failed: {error}"),
            });
        }
        let w_snap = self.watched.lock().clone();
        let hv_snap = self.hidden_video.lock().clone();
        let audio_retry = self.audio_shared.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            if let Some(pub_track) = participant.track_publications().get(&track_sid) {
                sync_publication_subscription(
                    pub_track,
                    &peer_id,
                    &w_snap,
                    &hv_snap,
                    &audio_retry,
                    true,
                );
            }
        });
    }

    pub(super) fn resync_watched(&mut self) {
        // User explicitly watched/switched/retried streams or unhid video:
        // reset any exhausted subscription retries and immediately
        // attach/re-request every desired remote track so switching
        // channels never stalls on "Connecting to stream...".
        self.sub_retries.clear();
        let retry_target = self.retry_watch_peer.lock().take();
        let w_snap = self.watched.lock().clone();
        let hv_snap = self.hidden_video.lock().clone();
        let deafened = self.audio_shared.deafened.load(Ordering::Relaxed);
        let now = std::time::Instant::now();
        self.watched_stalls.retain(|pid, _| w_snap.contains(pid));
        if let Some(ref target) = retry_target {
            self.watched_stalls.remove(target);
        }
        for pid in &w_snap {
            self.watched_stalls
                .entry(pid.clone())
                .or_insert_with(|| {
                    WatchedStallEntry::new(now, self.video_stats.peer_screen_frame_count(pid))
                });
        }
        for (_, p) in self.room.remote_participants() {
            let id = p.identity().0;
            let name = if p.name().is_empty() {
                id.clone()
            } else {
                p.name()
            };
            let scr_muted = self.audio_shared.get_peer_listen(&id).screen_muted;
            for (_, pub_track) in p.track_publications() {
                let src = pub_track.source();
                let should_audit = matches!(
                    src,
                    TrackSource::Microphone
                        | TrackSource::Screenshare
                        | TrackSource::ScreenshareAudio
                ) && should_subscribe_track(
                    src,
                    w_snap.contains(&id),
                    hv_snap.0,
                    hv_snap.1.contains(&id),
                    deafened,
                    scr_muted,
                );
                if !should_audit {
                    continue;
                }
                if src == TrackSource::Screenshare && retry_target.as_deref() == Some(id.as_str()) {
                    let sid = pub_track.sid().to_string();
                    if let Some(h) = self.sub_tasks.remove(&sid) {
                        h.abort();
                    }
                    rooftop_core::diag::log(format!(
                        "livekit manual retry bounce peer={id} sid={sid}"
                    ));
                    spawn_stream_bounce(
                        self.room.clone(),
                        pub_track.clone(),
                        id.clone(),
                        self.watched.clone(),
                        self.hidden_video.clone(),
                        self.audio_shared.clone(),
                        self.viewer_quality.clone(),
                    );
                    continue;
                }
                if let Some(track) = pub_track.track() {
                    self.attach_track(track, &pub_track, id.clone(), name.clone(), false);
                } else {
                    pub_track.set_subscribed(true);
                }
            }
        }
    }

    pub(super) fn audit_subscriptions(&mut self, is_fast_tick: bool) {
        let w_snap = self.watched.lock().clone();
        let hv_snap = self.hidden_video.lock().clone();
        let deafened = self.audio_shared.deafened.load(Ordering::Relaxed);
        let now = std::time::Instant::now();
        self.watched_stalls.retain(|pid, _| w_snap.contains(pid));
        for pid in &w_snap {
            self.watched_stalls
                .entry(pid.clone())
                .or_insert_with(|| {
                    WatchedStallEntry::new(now, self.video_stats.peer_screen_frame_count(pid))
                });
        }
        for (_, p) in self.room.remote_participants() {
            let id = p.identity().0;
            let name = if p.name().is_empty() {
                id.clone()
            } else {
                p.name()
            };
            let scr_muted = self.audio_shared.get_peer_listen(&id).screen_muted;
            for (_, pub_track) in p.track_publications() {
                let src = pub_track.source();
                let should_audit = matches!(
                    src,
                    TrackSource::Microphone
                        | TrackSource::Screenshare
                        | TrackSource::ScreenshareAudio
                ) && should_subscribe_track(
                    src,
                    w_snap.contains(&id),
                    hv_snap.0,
                    hv_snap.1.contains(&id),
                    deafened,
                    scr_muted,
                );
                if !should_audit {
                    if matches!(
                        src,
                        TrackSource::Screenshare | TrackSource::ScreenshareAudio
                    ) {
                        self.sub_retries.remove(&pub_track.sid().to_string());
                    }
                    continue;
                }
                if let Some(track) = pub_track.track() {
                    self.sub_retries.remove(&pub_track.sid().to_string());
                    let sid = pub_track.sid().to_string();
                    if src == TrackSource::Screenshare && !pub_track.is_muted() {
                        let cur_frames = self.video_stats.peer_screen_frame_count(&id);
                        if let Some(entry) = self.watched_stalls.get_mut(&id) {
                            if should_bounce_stalled_stream(entry, cur_frames, now) {
                                entry.bounced(now, cur_frames);
                                if let Some(h) = self.sub_tasks.remove(&sid) {
                                    h.abort();
                                }
                                rooftop_core::diag::log(format!(
                                    "livekit watched stream stall recovery peer={id} sid={sid} bounce={}",
                                    entry.bounces
                                ));
                                spawn_stream_bounce(
                                    self.room.clone(),
                                    pub_track.clone(),
                                    id.clone(),
                                    self.watched.clone(),
                                    self.hidden_video.clone(),
                                    self.audio_shared.clone(),
                                    self.viewer_quality.clone(),
                                );
                                continue;
                            }
                        }
                    }
                    self.attach_track(track, &pub_track, id.clone(), name.clone(), false);
                } else if !is_fast_tick || src != TrackSource::Screenshare {
                    let sid = pub_track.sid().to_string();
                    let tries = self.sub_retries.entry(sid.clone()).or_insert(0);
                    if *tries < 8 {
                        *tries += 1;
                        eprintln!(
                            "[rooftop-native] retrying unsubscribed track peer={id} sid={sid} source={src:?} attempt={}",
                            *tries
                        );
                        rooftop_core::diag::log(format!(
                            "livekit sub_audit retry peer={id} sid={sid} source={src:?} attempt={}",
                            *tries
                        ));
                        if src == TrackSource::Screenshare && *tries % 2 == 0 {
                            spawn_stream_bounce(
                                self.room.clone(),
                                pub_track.clone(),
                                id.clone(),
                                self.watched.clone(),
                                self.hidden_video.clone(),
                                self.audio_shared.clone(),
                                self.viewer_quality.clone(),
                            );
                        } else {
                            pub_track.set_subscribed(true);
                        }
                    }
                }
            }
        }
    }
}
