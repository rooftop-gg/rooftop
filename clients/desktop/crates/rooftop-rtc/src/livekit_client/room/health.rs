//! Every five seconds: is anything stuck, a silent microphone, a frozen share, a black screen.

use livekit::{
    ConnectionState,
    id::TrackSid,
    prelude::{LocalTrack, RemoteTrack, TrackSource},
};
use std::{collections::HashMap, sync::atomic::Ordering, time::Duration};

use super::RoomListener;
use crate::livekit_client::{
    messages::MediaEvent,
    stats::{
        AudioTxSnapshot, TxLayer, VideoRxSnapshot, VideoTxSnapshot, audio_tx_snapshot, codec_impl_tag,
        extract_voice_conn_stats, is_hw_codec_impl, perf_dec_health_detail, perf_enc_health_detail,
        perf_lim_bucket, track_rx_snapshot, tx_layers, undecoded_rx_snapshot, video_rx_snapshot, video_tx_snapshot,
    },
    subscriptions::{
        FreezeStep, RX_BLACK_MIN_MEDIA_BYTES, media_arrived, should_subscribe_track,
        spawn_stream_bounce,
    },
    watchdog::has_video_rtp_stream,
};

/// What the last checks saw, to tell what stopped moving.
#[derive(Default)]
pub(crate) struct HealthState {
    ticks: u32,
    prev_audio_tx: Option<(std::time::Instant, AudioTxSnapshot)>,
    prev_video_tx: Option<(std::time::Instant, VideoTxSnapshot)>,
    prev_video_rx: Option<(std::time::Instant, VideoRxSnapshot)>,
    prev_health_audio_tx: Option<AudioTxSnapshot>,
    prev_health_video_rx: Option<VideoRxSnapshot>,
    audio_silent_streak: u8,
    audio_silent_alerted: bool,
    tx_freeze: TxFreeze,
    tx_unanswered: TxUnanswered,
    /// The share that goes out, since when, and the pictures captured at the last check.
    tx_since: Option<(TrackSid, std::time::Instant)>,
    tx_captured: u64,
    /// The last state of the decryption of each person's media, as the media library names it.
    rx_keys: HashMap<String, String>,
    rx_black_streak: u8,
    rx_black_alerted: bool,
    prev_rx_watched: Vec<String>,
}

impl HealthState {
    pub(super) fn key_heard(&mut self, peer: String, state: String) {
        self.rx_keys.insert(peer, state);
    }
}

impl RoomListener {
    pub(super) async fn check_health(&mut self) {
        self.health.ticks = self.health.ticks.wrapping_add(1);
        let emit_perf_log = self.health.ticks % 6 == 0;
        let emit_perf_tel = self.health.ticks % 12 == 0;
        if let Ok(room_stats) = self.room.get_stats().await {
            let now = std::time::Instant::now();
            let conn_stats =
                extract_voice_conn_stats(&room_stats.publisher_stats, &room_stats.subscriber_stats);
            let _ = self.evt_tx.send(MediaEvent::ConnStats(conn_stats));
            // --- Lightweight 5 s reliability health checks ---
            // Run frozen-stream self-healing before black-screen reporting so recovery triggers
            // immediately and black-screen alerts reflect accurate relaunch attempts.
            let cur_audio_tx = self.check_silent_mic(&room_stats.publisher_stats);
            let cur_video_tx = self.check_frozen_share(&room_stats.publisher_stats);
            self.relaunch_frozen_streams(&room_stats.subscriber_stats);
            let cur_video_rx = self.check_black_screen(&room_stats.subscriber_stats);
            self.check_whole_pictures(&room_stats.publisher_stats);

            // --- Nominal perf logs (30 s) & telemetry (60 s) ---
            if emit_perf_log {
                self.log_audio_tx(now, cur_audio_tx);
                self.log_video_tx(now, cur_video_tx, emit_perf_tel);
                self.log_video_rx(now, cur_video_rx, emit_perf_tel);
            }
        }
    }

    fn check_silent_mic(
        &mut self,
        publisher_stats: &[livekit::webrtc::stats::RtcStats],
    ) -> Option<AudioTxSnapshot> {
        // 1. Silent Audio TX (0 outbound audio packets for >= 10 s while unmuted & transmitting)
        let mic_live = !self.audio_shared.mic_blocked()
            && !self.server_muted.load(Ordering::Relaxed)
            && self.audio_shared.transmitting.load(Ordering::Relaxed)
            && self.mic_pub.lock().is_some();
        let cur_audio_tx = audio_tx_snapshot(publisher_stats);
        if mic_live {
            if let Some(snap) = &cur_audio_tx {
                if let Some(prev) = &self.health.prev_health_audio_tx {
                    let dpkts = snap.packets_sent.saturating_sub(prev.packets_sent);
                    if dpkts == 0 {
                        self.health.audio_silent_streak =
                            self.health.audio_silent_streak.saturating_add(1);
                        if self.health.audio_silent_streak >= 2 && !self.health.audio_silent_alerted
                        {
                            self.health.audio_silent_alerted = true;
                            rooftop_core::diag::log("health alert: audio_tx_silent 0pkts/10s");
                            let _ = self.evt_tx.send(MediaEvent::HealthAlert {
                                tag: "audio_mic",
                                detail: "audio_tx_silent: 0pkts/10s".into(),
                            });
                        }
                    } else {
                        self.health.audio_silent_streak = 0;
                    }
                }
            }
            self.health.prev_health_audio_tx = cur_audio_tx.clone();
        } else {
            self.health.audio_silent_streak = 0;
            self.health.prev_health_audio_tx = cur_audio_tx.clone();
        }
        cur_audio_tx
    }

    fn check_frozen_share(
        &mut self,
        publisher_stats: &[livekit::webrtc::stats::RtcStats],
    ) -> Option<VideoTxSnapshot> {
        // 2. Video / Screen Share TX Freeze (0 FPS for >= 10 s while live with viewers)
        let viewers = self.peers_watching_me.lock().len();
        let share = self.share_sending(viewers);
        let shared_for = self.shared_for();
        let captured_now = self.video_stats.outbound_frames.load(Ordering::Relaxed);
        let captured = captured_now.saturating_sub(std::mem::replace(
            &mut self.health.tx_captured,
            captured_now,
        ));
        let cur_video_tx = video_tx_snapshot(publisher_stats);
        let frames = match &cur_video_tx {
            Some(vtx) => Some(vtx.frames_encoded),
            // The stream is there, and no picture was ever encoded.
            None => has_video_rtp_stream(publisher_stats, true).then_some(0),
        };
        if self.health.tx_freeze.step(share.as_ref(), frames) {
            let detail = match &cur_video_tx {
                Some(vtx) => format!(
                    "0fps/10s codec={} res={}x{} viewers={} sent={} encoder={} lim={}",
                    vtx.codec,
                    vtx.width,
                    vtx.height,
                    viewers_step(viewers),
                    count_step(vtx.frames_encoded),
                    codec_impl_tag(&vtx.impl_name),
                    perf_lim_bucket(vtx.limitation),
                ),
                None => format!(
                    "0fps/10s (no initial frame) viewers={}",
                    viewers_step(viewers)
                ),
            };
            let (active, layers) = share.map_or((0, 0), |s| (s.layers_active, s.layers));
            let detail = format!(
                "{detail} layers={active}/{layers} captured={} shared={}",
                count_step(captured),
                age_step(shared_for),
            );
            rooftop_core::diag::log(format!("health alert: stream_tx_freeze {detail}"));
            let _ = self.evt_tx.send(MediaEvent::HealthAlert {
                tag: "stream_tx_freeze",
                detail,
            });
        }
        cur_video_tx
    }

    /// Viewers ask our encoder for a whole picture, and it goes on without giving one: they see nothing.
    fn check_whole_pictures(&mut self, publisher_stats: &[livekit::webrtc::stats::RtcStats]) {
        let Some(layer) = self.health.tx_unanswered.step(tx_layers(publisher_stats)) else {
            return;
        };
        let detail = format!(
            "no whole picture/10s res={}x{} encoder={} more: asked={} given={}",
            layer.width,
            layer.height,
            codec_impl_tag(&layer.impl_name),
            count_step(layer.plis),
            count_step(layer.key_frames),
        );
        rooftop_core::diag::log(format!("health alert: stream_tx_unanswered {detail}"));
        let _ = self.evt_tx.send(MediaEvent::HealthAlert {
            tag: "stream_tx_unanswered",
            detail,
        });
    }

    /// How long the share of now has been going out.
    fn shared_for(&mut self) -> Duration {
        let sid = self
            .room
            .local_participant()
            .track_publications()
            .into_values()
            .find(|p| p.source() == TrackSource::Screenshare)
            .map(|p| p.sid());
        match (sid, &self.health.tx_since) {
            (Some(sid), Some((known, since))) if sid == *known => since.elapsed(),
            (sid, _) => {
                self.health.tx_since = sid.map(|sid| (sid, std::time::Instant::now()));
                Duration::ZERO
            }
        }
    }

    /// Whether a share watched gave a picture before, and how many times the one asked again the most was.
    fn asked_words(&self) -> String {
        let stalls = || self.watched_stalls.values();
        format!(
            "played={} asked_again={}",
            if stalls().any(|s| s.has_played()) { "yes" } else { "no" },
            stalls().map(|s| s.bounces).max().unwrap_or(0),
        )
    }

    /// The decryption of what is watched: the first trouble found, else « Ok », else nothing known.
    fn watched_keys(&self) -> &str {
        let states = || {
            self.health
                .prev_rx_watched
                .iter()
                .filter_map(|id| self.health.rx_keys.get(id))
        };
        states()
            .find(|s| !is_key_fine(s))
            .or_else(|| states().next())
            .map_or("unknown", String::as_str)
    }

    /// Our share as it goes out now; `None` when nothing is shared.
    fn share_sending(&self, viewers: usize) -> Option<ShareSending> {
        let publication = self
            .room
            .local_participant()
            .track_publications()
            .into_values()
            .find(|p| p.source() == TrackSource::Screenshare)?;
        let layers = match publication.track() {
            Some(LocalTrack::Video(track)) => track.publishing_layers(),
            _ => Vec::new(),
        };
        Some(ShareSending {
            connected: self.room.connection_state() == ConnectionState::Connected,
            capturing: self.video_stats.capture_gate.is_active(),
            muted: publication.is_muted(),
            viewers,
            layers: layers.len(),
            layers_active: layers.iter().filter(|l| l.active).count(),
        })
    }

    /// Whether a share watched owes a picture: connected, visible (or pinned in keep_peers),
    /// still asked for, subscribed, and not paused by its owner — matching `relaunch_frozen_streams`.
    fn is_watched_share_due(&self) -> bool {
        let is_connected = self.room.connection_state() == ConnectionState::Connected;
        let (is_hidden, keep_peers) = self.hidden_video.lock().clone();
        self.room.remote_participants().values().any(|rp| {
            let pid = &rp.identity().0;
            self.health.prev_rx_watched.contains(pid)
                && rp.track_publications().values().any(|p| {
                    p.source() == TrackSource::Screenshare
                        && should_watch_share_owe_picture(
                            is_connected,
                            is_hidden,
                            keep_peers.contains(pid),
                            p.is_desired(),
                            p.is_subscribed(),
                            p.is_muted(),
                        )
                })
        })
    }

    fn is_any_watched_decoder_trying(&self) -> bool {
        self.health.prev_rx_watched.iter().any(|pid| {
            self.watched_stalls
                .get(pid)
                .is_some_and(|entry| entry.is_decoder_trying())
        })
    }

    fn check_black_screen(
        &mut self,
        subscriber_stats: &[livekit::webrtc::stats::RtcStats],
    ) -> Option<VideoRxSnapshot> {
        // 3. Video RX Black Screen (0 decoded frames for >= 10 s while watching)
        let mut cur_watched: Vec<String> = self.watched.lock().iter().cloned().collect();
        cur_watched.sort();
        if cur_watched != self.health.prev_rx_watched {
            self.health.prev_rx_watched = cur_watched;
            self.health.rx_black_streak = 0;
            self.health.rx_black_alerted = false;
            self.health.prev_health_video_rx = None;
        }
        let cur_video_rx = video_rx_snapshot(subscriber_stats);
        if !self.health.prev_rx_watched.is_empty() {
            let is_due = self.is_watched_share_due();
            let decoder_trying = is_due && self.is_any_watched_decoder_trying();
            if let Some(vrx) = cur_video_rx.as_ref().filter(|_| is_due && !decoder_trying) {
                if let Some(prev) = &self.health.prev_health_video_rx {
                    if vrx.frames_decoded < prev.frames_decoded {
                        self.health.rx_black_streak = 0;
                        self.health.rx_black_alerted = false;
                    } else if should_report_rx_black(prev, vrx) {
                        self.health.rx_black_streak =
                            self.health.rx_black_streak.saturating_add(1);
                        if self.health.rx_black_streak >= 2 && !self.health.rx_black_alerted {
                            self.health.rx_black_alerted = true;
                            let detail = format!(
                                "0dec/10s streams={} codec={} res={}x{} {} {}",
                                vrx.streams,
                                vrx.codec,
                                vrx.width,
                                vrx.height,
                                rx_flow_words(prev, vrx, self.watched_keys()),
                                self.asked_words(),
                            );
                            rooftop_core::diag::log(format!(
                                "health alert: stream_rx_black {detail}"
                            ));
                            let _ = self.evt_tx.send(MediaEvent::HealthAlert {
                                tag: "stream_rx_black",
                                detail,
                            });
                        }
                    } else {
                        self.health.rx_black_streak = 0;
                    }
                }
                self.health.prev_health_video_rx = Some(vrx.clone());
            } else if is_due && !decoder_trying && has_video_rtp_stream(subscriber_stats, false) {
                self.health.prev_health_video_rx = None;
                self.health.rx_black_streak = self.health.rx_black_streak.saturating_add(1);
                if self.health.rx_black_streak >= 2 && !self.health.rx_black_alerted {
                    self.health.rx_black_alerted = true;
                    let got = undecoded_rx_snapshot(subscriber_stats).unwrap_or_default();
                    let detail = format!(
                        "0dec/10s (no initial frame) codec={} {} {}",
                        got.codec,
                        rx_flow_words(&VideoRxSnapshot::default(), &got, self.watched_keys()),
                        self.asked_words(),
                    );
                    rooftop_core::diag::log(format!("health alert: stream_rx_black {detail}"));
                    let _ = self.evt_tx.send(MediaEvent::HealthAlert {
                        tag: "stream_rx_black",
                        detail,
                    });
                }
            } else {
                self.health.rx_black_streak = 0;
                // A frozen share just asked again is the same black screen, already reported.
                self.health.rx_black_alerted &=
                    self.watched_stalls.values().any(|s| s.is_relaunched);
                self.health.prev_health_video_rx = None;
            }
        }
        cur_video_rx
    }

    /// A share that played and froze while its data still comes is asked again, the picture alone:
    /// its sound is another track. Each share is judged by its own track.
    fn relaunch_frozen_streams(&mut self, subscriber_stats: &[livekit::webrtc::stats::RtcStats]) {
        let now = std::time::Instant::now();
        let is_connected = self.room.connection_state() == ConnectionState::Connected;
        let watched = self.watched.lock().clone();
        let (is_hidden, keep_peers) = self.hidden_video.lock().clone();
        for p in self.room.remote_participants().into_values() {
            let id = p.identity().0;
            let Some(entry) = self.watched_stalls.get_mut(&id) else {
                continue;
            };
            let is_due = is_connected
                && should_subscribe_track(
                    TrackSource::Screenshare,
                    watched.contains(&id),
                    is_hidden,
                    keep_peers.contains(&id),
                    false,
                    false,
                );
            // A share started again quickly is there twice for a moment: the one played is the one judged.
            let playing = self.peer_video_sids.get(&(id.clone(), false));
            let share = p.track_publications().into_values().find(|s| {
                is_due
                    && s.source() == TrackSource::Screenshare
                    && !s.is_muted()
                    && playing.is_none_or(|sid| *sid == s.sid().to_string())
            });
            let Some((share, RemoteTrack::Video(track))) =
                share.and_then(|s| s.track().map(|t| (s, t)))
            else {
                entry.rest();
                continue;
            };
            // Asked for, and nothing of it has come yet: no line in the stats.
            let rx = track_rx_snapshot(subscriber_stats, &track.rtc_track().id()).unwrap_or_default();
            let key = self.health.rx_keys.get(&id).map_or("unknown", String::as_str);
            let about = format!(
                "codec={} decoder={} key={key}",
                rx.codec,
                codec_impl_tag(&rx.impl_name)
            );
            let frames = self.video_stats.peer_screen_frame_count(&id);
            let had_played = entry.has_played();
            let is_readable = key == "unknown" || is_key_fine(key);
            let step = entry.check_freeze(frames, rx, is_readable, now);
            let tries = entry.bounces;
            let outcome = match step {
                FreezeStep::Wait => continue,
                FreezeStep::Relaunch => {
                    let sid = share.sid().to_string();
                    if let Some(h) = self.sub_tasks.remove(&sid) {
                        h.abort();
                    }
                    rooftop_core::diag::log(format!(
                        "livekit frozen stream relaunch peer={id} sid={sid} bounce={tries} {about}"
                    ));
                    spawn_stream_bounce(
                        self.room.clone(),
                        share,
                        id,
                        self.watched.clone(),
                        self.hidden_video.clone(),
                        self.audio_shared.clone(),
                        self.viewer_quality.clone(),
                    );
                    continue;
                }
                // Slow to start, and nobody was told of a black screen.
                FreezeStep::Repaired if !had_played && !self.health.rx_black_alerted => continue,
                FreezeStep::Repaired => {
                    // Another freeze of the same share is reported again.
                    self.health.rx_black_streak = 0;
                    self.health.rx_black_alerted = false;
                    "repaired"
                }
                FreezeStep::GaveUp => "still_frozen",
            };
            let played = if had_played { "yes" } else { "no" };
            let detail = format!("{outcome} played={played} asked_again={tries} {about}");
            rooftop_core::diag::log(format!("health alert: stream_rx_relaunch {detail}"));
            let _ = self.evt_tx.send(MediaEvent::HealthAlert {
                tag: "stream_rx_relaunch",
                detail,
            });
        }
    }

    fn log_audio_tx(&mut self, now: std::time::Instant, cur_audio_tx: Option<AudioTxSnapshot>) {
        if let Some(snap) = cur_audio_tx {
            if let Some((prev_at, prev)) = &self.health.prev_audio_tx {
                let dt = now.duration_since(*prev_at).as_secs_f64();
                let dbytes = snap.bytes_sent.saturating_sub(prev.bytes_sent);
                let dpkts = snap.packets_sent.saturating_sub(prev.packets_sent);
                if dt >= 1.0 && dpkts > 0 {
                    let kbps = (dbytes as f64 * 8.0) / (dt * 1000.0);
                    rooftop_core::diag::log(format!(
                        "audio tx health {:.0}s kbps={:.1} pkts={} codec='{}'",
                        dt, kbps, dpkts, snap.codec
                    ));
                }
            }
            self.health.prev_audio_tx = Some((now, snap));
        }
    }

    fn log_video_tx(
        &mut self,
        now: std::time::Instant,
        cur_video_tx: Option<VideoTxSnapshot>,
        emit_perf_tel: bool,
    ) {
        if let Some(vtx) = cur_video_tx {
            if let Some((prev_at, prev)) = &self.health.prev_video_tx {
                let dt = now.duration_since(*prev_at).as_secs_f64();
                let dfrm = vtx.frames_encoded.saturating_sub(prev.frames_encoded);
                let dbytes = vtx.bytes_sent.saturating_sub(prev.bytes_sent);
                let denc = (vtx.total_encode_time - prev.total_encode_time).max(0.0);
                if dt >= 5.0 && dfrm > 0 {
                    let fps = dfrm as f64 / dt;
                    let kbps = (dbytes as f64 * 8.0) / (dt * 1000.0);
                    let enc_ms = (denc * 1000.0) / dfrm as f64;
                    let hw = is_hw_codec_impl(&vtx.impl_name, vtx.power_efficient);
                    let cap_ms =
                        self.video_stats.last_cap_p50_us.load(Ordering::Relaxed) as f64 / 1000.0;
                    let cvt_ms =
                        self.video_stats.last_conv_p50_us.load(Ordering::Relaxed) as f64 / 1000.0;
                    let paused = !self.video_stats.capture_gate.is_active();
                    let lim = perf_lim_bucket(vtx.limitation);
                    rooftop_core::diag::log(format!(
                        "perf video tx {:.0}s codec={} impl='{}' hw={} res={}x{} fps={:.1} kbps={:.0} enc_ms={:.2} lim={} res_chg={} cap_p50={:.1}ms cvt_p50={:.1}ms paused={}",
                        dt,
                        vtx.codec,
                        vtx.impl_name,
                        hw,
                        vtx.width,
                        vtx.height,
                        fps,
                        kbps,
                        enc_ms,
                        lim,
                        vtx.res_changes,
                        cap_ms,
                        cvt_ms,
                        paused
                    ));
                    if emit_perf_tel && !paused && dfrm >= 30 {
                        self.audio_shared.push_telemetry(
                            "perf_stream_enc_health",
                            perf_enc_health_detail(hw, fps, vtx.limitation, cap_ms + cvt_ms),
                        );
                    }
                }
            }
            self.health.prev_video_tx = Some((now, vtx));
        } else {
            self.health.prev_video_tx = None;
        }
    }

    fn log_video_rx(
        &mut self,
        now: std::time::Instant,
        cur_video_rx: Option<VideoRxSnapshot>,
        emit_perf_tel: bool,
    ) {
        if let Some(vrx) = cur_video_rx {
            if let Some((prev_at, prev)) = &self.health.prev_video_rx {
                let dt = now.duration_since(*prev_at).as_secs_f64();
                let ddec = vrx.frames_decoded.saturating_sub(prev.frames_decoded);
                let ddrop = vrx.frames_dropped.saturating_sub(prev.frames_dropped);
                let dbytes = vrx.bytes_received.saturating_sub(prev.bytes_received);
                let dtime = (vrx.total_decode_time - prev.total_decode_time).max(0.0);
                let dfreeze = vrx.freezes.saturating_sub(prev.freezes);
                if dt >= 5.0 && ddec > 0 {
                    let fps = ddec as f64 / dt;
                    let kbps = (dbytes as f64 * 8.0) / (dt * 1000.0);
                    let dec_ms = (dtime * 1000.0) / ddec as f64;
                    let hw = is_hw_codec_impl(&vrx.impl_name, false);
                    let drop_pct = (ddrop as f64 * 100.0) / (ddec + ddrop).max(1) as f64;
                    let render_cap = self.video_stats.remote_render_cap.load(Ordering::Relaxed);
                    rooftop_core::diag::log(format!(
                        "perf video rx {:.0}s streams={} codec={} impl='{}' hw={} res={}x{} fps={:.1} kbps={:.0} dec_ms={:.2} drop={}/{}({:.1}%) freezes={} render_cap={}",
                        dt,
                        vrx.streams,
                        vrx.codec,
                        vrx.impl_name,
                        hw,
                        vrx.width,
                        vrx.height,
                        fps,
                        kbps,
                        dec_ms,
                        ddrop,
                        ddec + ddrop,
                        drop_pct,
                        dfreeze,
                        render_cap
                    ));
                    if emit_perf_tel && ddec >= 30 {
                        self.audio_shared.push_telemetry(
                            "perf_stream_dec_health",
                            perf_dec_health_detail(&vrx.codec, hw, fps, ddrop, ddec),
                        );
                    }
                }
            }
            self.health.prev_video_rx = Some((now, vrx));
        } else {
            self.health.prev_video_rx = None;
        }
    }
}

// What a report says beside its first words comes in a few steps only: the server tells two reports
// apart by their words (`appErrorDedupKey`), and an exact number would make each one new.
fn count_step(n: u64) -> &'static str {
    match n {
        0 => "0",
        1..=99 => "1_99",
        _ => "100+",
    }
}

fn viewers_step(n: usize) -> &'static str {
    match n {
        0 => "0",
        1 => "1",
        2..=4 => "2_4",
        _ => "5+",
    }
}

fn bytes_step(n: u64) -> &'static str {
    match n {
        0 => "0",
        1..RX_BLACK_MIN_MEDIA_BYTES => "lt4k",
        _ => "4k+",
    }
}

fn age_step(age: Duration) -> &'static str {
    match age.as_secs() {
        0..60 => "lt1m",
        60..600 => "1_10m",
        _ => "10m+",
    }
}

/// What arrives of a black screen. Data without a whole picture: the key, or pictures cut on their
/// way. Pictures and none decoded: the decoder. No data: the one who shares, or the media server.
/// Packets lost and few sent again: the network. Whole pictures asked for (`pli`) and none that
/// comes: the one who shares, or the media server. What follows « more: » changes from one time to the
/// next for the same cause, and does not make another report: `new` is the data that did not come
/// twice, `got` the whole pictures since the start.
fn rx_flow_words(prev: &VideoRxSnapshot, cur: &VideoRxSnapshot, key: &str) -> String {
    let step = |of: fn(&VideoRxSnapshot) -> u64| count_step(of(cur).saturating_sub(of(prev)));
    format!(
        "data={} frames={} dropped={} decoder={} key={key} more: new={} got={} lost={} resent={} nack={} pli={} keyframes={} pkts={} disc={}",
        bytes_step(cur.bytes_received.saturating_sub(prev.bytes_received)),
        step(|s| s.frames_received),
        step(|s| s.frames_dropped),
        codec_impl_tag(&cur.impl_name),
        bytes_step(cur.new_bytes_since(prev)),
        count_step(cur.frames_received),
        step(|s| s.packets_lost),
        step(|s| s.packets_resent),
        step(|s| s.nacks),
        step(|s| s.plis),
        // Since the start: none is decoded during a black screen.
        count_step(cur.key_frames_decoded),
        step(|s| s.packets_received),
        step(|s| s.packets_discarded),
    )
}

/// Single source of truth for whether a watched screenshare currently owes decoded frames.
/// Matches `relaunch_frozen_streams`: minimized/hidden windows (unless pinned in `keep_peers`)
/// and disconnected rooms never owe frames, preventing false `stream_rx_black` alerts.
fn should_watch_share_owe_picture(
    is_connected: bool,
    is_hidden: bool,
    is_keep_peer: bool,
    is_desired: bool,
    is_subscribed: bool,
    is_muted: bool,
) -> bool {
    is_connected
        && should_subscribe_track(TrackSource::Screenshare, true, is_hidden, is_keep_peer, false, false)
        && is_desired
        && is_subscribed
        && !is_muted
}

/// The state of a key, as the media library names it, lets pictures through.
fn is_key_fine(state: &str) -> bool {
    matches!(state, "Ok" | "New" | "KeyRatcheted")
}

/// Our share, as a check of its health finds it.
#[derive(Debug, Clone, Copy)]
struct ShareSending {
    connected: bool,
    capturing: bool,
    muted: bool,
    viewers: usize,
    layers: usize,
    layers_active: usize,
}

impl ShareSending {
    /// Pictures are due. A viewer whose window is hidden still says it watches, while the media
    /// server switches every layer off: nothing goes out, and nothing is frozen.
    fn pictures_due(&self) -> bool {
        self.connected
            && self.capturing
            && !self.muted
            && self.viewers > 0
            && self.layers_active > 0
    }
}

/// How long the share has given no picture while some were due.
#[derive(Default)]
struct TxFreeze {
    prev_frames: Option<u64>,
    streak: u8,
    alerted: bool,
}

impl TxFreeze {
    /// One check, every 5 s: true when a freeze is to be reported, once per share.
    /// `frames` is what was encoded since the share started, `None` without any outgoing stream.
    fn step(&mut self, share: Option<&ShareSending>, frames: Option<u64>) -> bool {
        let Some(share) = share else {
            *self = Self::default();
            return false;
        };
        let Some(frames) = frames.filter(|_| share.pictures_due()) else {
            self.prev_frames = None;
            self.streak = 0;
            return false;
        };
        match self.prev_frames.replace(frames) {
            // A new share started between two checks.
            Some(prev) if frames < prev => {
                self.streak = 0;
                self.alerted = false;
            }
            Some(prev) if frames == prev => self.streak = self.streak.saturating_add(1),
            _ => self.streak = 0,
        }
        let report = self.streak >= 2 && !self.alerted;
        self.alerted |= report;
        report
    }
}

/// The layers that go out, and for how many checks in a row each left a request for a whole picture unanswered.
#[derive(Default)]
struct TxUnanswered {
    layers: Vec<(TxLayer, u8)>,
}

impl TxUnanswered {
    /// One check, every 5 s: the layer to report, once per layer until it answers again.
    fn step(&mut self, now: Vec<TxLayer>) -> Option<TxLayer> {
        let before = std::mem::take(&mut self.layers);
        let mut found = None;
        for layer in now {
            let streak = match before.iter().find(|(l, _)| l.ssrc == layer.ssrc) {
                Some((prev, _)) if layer.key_frames != prev.key_frames => 0,
                // Asked again, and pictures went out that did not answer.
                Some((prev, n)) if layer.plis > prev.plis && layer.frames > prev.frames => n.saturating_add(1),
                // Nobody asks any more: they left, or they were answered between two checks.
                Some((_, n)) if *n < 2 => 0,
                Some((_, n)) => *n,
                None => 0,
            };
            if streak == 2 && before.iter().any(|(l, n)| l.ssrc == layer.ssrc && *n < 2) {
                found.get_or_insert_with(|| layer.clone());
            }
            self.layers.push((layer, streak));
        }
        found
    }
}

/// Returns true when 0 decoded frames over a 5 s interval indicates a genuine stuck/undecodable
/// video stream rather than a static screen share where the sender emitted no new video frames.
fn should_report_rx_black(prev: &VideoRxSnapshot, cur: &VideoRxSnapshot) -> bool {
    let ddec = cur.frames_decoded.saturating_sub(prev.frames_decoded);
    if ddec > 0 {
        return false;
    }
    if cur.frames_decoded == 0 {
        return true;
    }
    media_arrived(prev, cur)
}

#[cfg(test)]
mod tests {
    use super::*;

    const WATCHED: ShareSending = ShareSending {
        connected: true,
        capturing: true,
        muted: false,
        viewers: 1,
        layers: 3,
        layers_active: 1,
    };

    #[test]
    fn a_report_says_what_helps_in_steps() {
        let start = VideoRxSnapshot {
            key_frames_decoded: 2,
            packets_lost: 10,
            ..Default::default()
        };
        let black = VideoRxSnapshot {
            bytes_received: 180_000,
            packets_received: 240,
            packets_discarded: 5,
            packets_lost: 40,
            packets_resent: 3,
            nacks: 140,
            plis: 9,
            ..start.clone()
        };
        let words = rx_flow_words(&start, &black, "MissingKey");
        assert_eq!(
            words,
            "data=4k+ frames=0 dropped=0 decoder=none key=MissingKey more: new=4k+ got=0 lost=1_99 resent=1_99 nack=100+ pli=1_99 keyframes=1_99 pkts=100+ disc=1_99"
        );
        let alike = VideoRxSnapshot {
            bytes_received: 912_345,
            packets_lost: 61,
            impl_name: "unknown".into(),
            ..black.clone()
        };
        assert_eq!(
            words,
            rx_flow_words(&start, &alike, "MissingKey"),
            "two alike are one"
        );
        let undecoded = VideoRxSnapshot {
            frames_received: 40,
            ..black
        };
        assert_ne!(
            words,
            rx_flow_words(&start, &undecoded, "MissingKey"),
            "two causes are two"
        );
        assert_eq!(
            [0, 1, 99, 100, 5021].map(count_step),
            ["0", "1_99", "1_99", "100+", "100+"]
        );
        assert_eq!([0, 1, 3, 9].map(viewers_step), ["0", "1", "2_4", "5+"]);
        assert_eq!(
            [59, 60, 600].map(|s| age_step(Duration::from_secs(s))),
            ["lt1m", "1_10m", "10m+"]
        );
        assert_eq!(
            codec_impl_tag("SimulcastEncoderAdapter (MediaFoundation H264 HW Encoder)"),
            "mediafoundation"
        );
        assert_eq!(codec_impl_tag("Some Vendor Thing 12.4"), "other");
        assert_eq!(codec_impl_tag("MediaFoundation H264 HW Decoder"), "mediafoundation");
        assert_eq!(codec_impl_tag("MediaFoundation H264 SW Decoder"), "mediafoundation_cpu");
    }

    #[test]
    fn a_frozen_share_is_reported_once_after_two_checks() {
        let mut freeze = TxFreeze::default();
        let seen: Vec<bool> = [300, 300, 300, 300]
            .map(|frames| freeze.step(Some(&WATCHED), Some(frames)))
            .to_vec();
        assert_eq!(seen, [false, false, true, false]);
        // Never a first picture: reported as well.
        let mut never = TxFreeze::default();
        assert_eq!(
            [0, 0, 0].map(|n| never.step(Some(&WATCHED), Some(n))),
            [false, false, true]
        );
        // Another share, frozen too, is reported again.
        assert!(!freeze.step(None, None));
        assert_eq!(
            [5, 5, 5].map(|n| freeze.step(Some(&WATCHED), Some(n))),
            [false, false, true]
        );
    }

    #[test]
    fn a_whole_picture_asked_for_and_never_given_is_reported_once() {
        let layer = |frames, plis, key_frames| {
            vec![TxLayer { ssrc: 7, frames, plis, key_frames, ..Default::default() }]
        };
        let run = |checks: &[(u64, u64, u64)]| {
            let mut seen = TxUnanswered::default();
            checks.iter().map(|&(f, p, k)| seen.step(layer(f, p, k)).is_some()).collect::<Vec<_>>()
        };
        // The encoder goes on, asked every 3 s, and gives none.
        assert_eq!(
            run(&[(300, 0, 1), (600, 2, 1), (900, 4, 1), (1200, 5, 1), (1500, 7, 1)]),
            [false, false, true, false, false]
        );
        // It answers each time, or a moment after the check.
        assert_eq!(run(&[(300, 0, 1), (600, 2, 2), (900, 4, 4)]), [false; 3]);
        assert_eq!(run(&[(300, 0, 1), (600, 1, 1), (900, 1, 2), (1200, 2, 2), (1500, 2, 3)]), [false; 5]);
        // A still screen gives no picture at all: nothing ignored the request.
        assert_eq!(run(&[(300, 0, 1), (300, 2, 1), (300, 4, 1), (300, 6, 1)]), [false; 4]);
        // Answered, then ignored again: another report.
        assert_eq!(
            run(&[(300, 0, 1), (600, 2, 1), (900, 4, 1), (1200, 5, 2), (1500, 6, 2), (1800, 7, 2)]),
            [false, false, true, false, false, true]
        );
    }

    #[test]
    fn a_share_that_owes_no_picture_is_not_frozen() {
        for resting in [
            // The only viewer hid its window: it still says it watches, every layer is off.
            ShareSending {
                layers_active: 0,
                ..WATCHED
            },
            ShareSending {
                connected: false,
                ..WATCHED
            },
            ShareSending {
                muted: true,
                ..WATCHED
            },
            ShareSending {
                capturing: false,
                ..WATCHED
            },
            ShareSending {
                viewers: 0,
                ..WATCHED
            },
        ] {
            let mut freeze = TxFreeze::default();
            assert!(!freeze.step(Some(&WATCHED), Some(300)));
            assert!(!freeze.step(Some(&WATCHED), Some(300)));
            for _ in 0..5 {
                assert!(!freeze.step(Some(&resting), Some(300)), "{resting:?}");
            }
            // Back: counted again from the start, not from before the rest.
            assert_eq!(
                [300, 300, 300].map(|n| freeze.step(Some(&WATCHED), Some(n))),
                [false, false, true],
                "{resting:?}"
            );
        }
    }

    #[test]
    fn rx_black_ignores_static_screen_shares_and_flags_stuck_or_undecodable_streams() {
        let base = VideoRxSnapshot {
            streams: 1,
            bytes_received: 500_000,
            frames_received: 300,
            frames_decoded: 300,
            frames_dropped: 0,
            ..Default::default()
        };
        // Static screen share: already decoded frames, 0 new frames and only tiny keepalive bytes -> NOT black.
        let static_screen = VideoRxSnapshot {
            bytes_received: base.bytes_received + 512,
            ..base.clone()
        };
        assert!(!should_report_rx_black(&base, &static_screen));

        // The same while the media server repeats old packets to measure the line -> NOT black.
        let measured = VideoRxSnapshot {
            bytes_received: base.bytes_received + 16_384,
            bytes_resent: base.bytes_resent + 16_384,
            packets_received: base.packets_received + 120,
            packets_resent: base.packets_resent + 120,
            ..base.clone()
        };
        assert!(!should_report_rx_black(&base, &measured));

        // Stuck decoder: new frames arrived without decoding -> black screen!
        let stuck_decoder = VideoRxSnapshot {
            frames_received: base.frames_received + 10,
            bytes_received: base.bytes_received + 2_000,
            ..base.clone()
        };
        assert!(should_report_rx_black(&base, &stuck_decoder));

        // Dropped frames with 0 decoded -> black screen!
        let dropping = VideoRxSnapshot {
            frames_dropped: base.frames_dropped + 5,
            ..base.clone()
        };
        assert!(should_report_rx_black(&base, &dropping));

        // Undecryptable / corrupt media stream: substantial bytes arriving with 0 decoded -> black screen!
        let undecodable_bytes = VideoRxSnapshot {
            bytes_received: base.bytes_received + 16_384,
            ..base.clone()
        };
        assert!(should_report_rx_black(&base, &undecodable_bytes));

        // Active playback advancing -> NOT black.
        let playing = VideoRxSnapshot {
            frames_received: base.frames_received + 60,
            frames_decoded: base.frames_decoded + 60,
            bytes_received: base.bytes_received + 200_000,
            ..base.clone()
        };
        assert!(!should_report_rx_black(&base, &playing));

        // Startup black screen (0 total frames decoded) -> ALWAYS black!
        let zero = VideoRxSnapshot::default();
        assert!(should_report_rx_black(&zero, &zero));
    }

    #[test]
    fn watched_share_does_not_owe_picture_when_hidden_or_disconnected() {
        assert!(should_watch_share_owe_picture(true, false, false, true, true, false));
        // Minimized / hidden window without keep_peer -> must not report black screen!
        assert!(!should_watch_share_owe_picture(true, true, false, true, true, false));
        // Hidden window WITH explicit keep_peer (PiP / active watch override) -> still owes picture.
        assert!(should_watch_share_owe_picture(true, true, true, true, true, false));
        // Disconnected room or muted/unsubscribed track -> never owes picture.
        assert!(!should_watch_share_owe_picture(false, false, false, true, true, false));
        assert!(!should_watch_share_owe_picture(true, false, false, true, true, true));
        assert!(!should_watch_share_owe_picture(true, false, false, false, true, false));
    }
}
