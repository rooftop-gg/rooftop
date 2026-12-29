//! The microphone in the room: published once allowed, silent when muted.

use livekit::{
    Room,
    options::TrackPublishOptions,
    prelude::{LocalAudioTrack, LocalTrack, LocalTrackPublication},
};
use parking_lot::Mutex;
use rooftop_audio::audio::{AudioShared, start_mic_pipeline};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tokio::sync::mpsc;

use super::{MediaTask, messages::MediaEvent};

pub(super) fn local_can_publish_mic(room: &Room) -> bool {
    room.local_participant()
        .permission()
        .map(|p| p.can_publish)
        .unwrap_or(true)
}

fn is_mic_publish_not_allowed(err_msg: &str) -> bool {
    let lower = err_msg.to_ascii_lowercase();
    lower.contains("not_allowed") || lower.contains("no permission to publish")
}

/// The person wants to be silent, and no clip from the Soundbox goes out on the microphone's track.
pub(super) fn wants_silence(audio: &AudioShared) -> bool {
    (audio.mic_blocked() || audio.deafened.load(Ordering::Relaxed)) && !audio.is_soundbox_tx_playing()
}

/// Muted from here: the time is kept, so the room's answer is not taken for a moderator's mute.
pub(super) fn mute_from_here(
    pub_track: &LocalTrackPublication,
    local_mute_at_ms: &std::sync::atomic::AtomicU64,
) {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    local_mute_at_ms.store(now_ms, Ordering::Release);
    pub_track.mute();
}

/// After a long cut the microphone is in the room again as it was before it: what must change when
/// the person pressed the button meanwhile (`Some(true)`: mute). A moderator's mute stays.
pub(super) fn mute_to_catch_up(silence: bool, muted: bool, server_muted: bool) -> Option<bool> {
    match (silence, muted) {
        (true, false) => Some(true),
        (false, true) if !server_muted => Some(false),
        _ => None,
    }
}

pub(super) async fn try_publish_mic(
    room: Arc<Room>,
    mic_track: LocalAudioTrack,
    pub_opts: TrackPublishOptions,
    mic_pub_slot: Arc<Mutex<Option<LocalTrackPublication>>>,
    mic_publishing: Arc<AtomicBool>,
    audio_pub: Arc<AudioShared>,
    local_mute_pub: Arc<std::sync::atomic::AtomicU64>,
    evt_pub: mpsc::UnboundedSender<MediaEvent>,
) {
    if mic_pub_slot.lock().is_some() {
        return;
    }
    if mic_publishing
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    struct PublishingGuard(Arc<AtomicBool>);
    impl Drop for PublishingGuard {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }
    let _guard = PublishingGuard(mic_publishing);

    for attempt in 0..2 {
        if mic_pub_slot.lock().is_some() {
            return;
        }
        if !local_can_publish_mic(&room) {
            rooftop_core::diag::log("livekit mic publish deferred (can_publish=false)".to_string());
            return;
        }
        match room
            .local_participant()
            .publish_track(LocalTrack::Audio(mic_track.clone()), pub_opts.clone())
            .await
        {
            Ok(pub_track) => {
                let want_muted = wants_silence(&audio_pub);
                if want_muted {
                    mute_from_here(&pub_track, &local_mute_pub);
                }
                *mic_pub_slot.lock() = Some(pub_track);
                audio_pub.mic_track_published.store(true, Ordering::Release);
                rooftop_core::diag::log(format!("livekit mic published muted={want_muted}"));
                return;
            }
            Err(err) => {
                let err_str = err.to_string();
                if is_mic_publish_not_allowed(&err_str) {
                    if attempt == 0 && local_can_publish_mic(&room) {
                        continue;
                    }
                    rooftop_core::diag::log(format!(
                        "livekit mic publish deferred (server NOT_ALLOWED): {err_str}"
                    ));
                    return;
                }
                rooftop_core::diag::log(format!("mic publish failed: {err_str}"));
                let _ = evt_pub.send(MediaEvent::Error(format!(
                    "Échec publication micro : {err_str}"
                )));
                return;
            }
        }
    }
}

impl MediaTask {
    pub(super) fn start_mic_test(&mut self) {
        if self.active.is_none() && self.mic_test.is_none() {
            self.mic_test = Some(start_mic_pipeline(None, self.audio_shared.clone()));
        }
    }

    pub(super) async fn stop_mic_test(&mut self) {
        if let Some(h) = self.mic_test.take() {
            h.stop_async().await;
        }
    }

    pub(super) fn set_mic_muted(&self, muted: bool) {
        if let Some(call) = self.active.as_ref() {
            if let Some(pub_track) = call.mic_pub.lock().as_ref() {
                if muted || self.audio_shared.mic_blocked() || self.audio_shared.is_deafened() {
                    // While a Soundbox clip is streaming post-DSP, keep the SFU track unmuted
                    // (MicDsp already zeroes 100% of physical mic samples); SoundboxTxActive(false)
                    // re-mutes the SFU track the instant the clip ends.
                    if !self.audio_shared.is_soundbox_tx_playing() {
                        mute_from_here(pub_track, &call.local_mute_at_ms);
                    }
                } else {
                    pub_track.unmute();
                }
            }
        }
    }

    /// A clip from the Soundbox starts or ends on the microphone's track.
    pub(super) fn soundbox_tx_active(&self, call_gen: u64, sbx_on: bool) {
        if let Some(call) = self.active.as_ref().filter(|c| c.call_gen == call_gen) {
            if let Some(pub_track) = call.mic_pub.lock().as_ref() {
                if sbx_on {
                    // Never unmute a server/moderator-muted track for Soundbox!
                    if call.server_muted.load(Ordering::Acquire) {
                        self.audio_shared.stop_soundbox_tx();
                        pub_track.mute();
                    } else {
                        pub_track.unmute();
                    }
                } else if self.audio_shared.mic_blocked()
                    || self.audio_shared.deafened.load(Ordering::Relaxed)
                    || call.server_muted.load(Ordering::Acquire)
                {
                    mute_from_here(pub_track, &call.local_mute_at_ms);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::livekit_client::stats::{AudioTxSnapshot, audio_tx_snapshot};
    use livekit::webrtc::audio_source::{AudioSourceOptions, native::NativeAudioSource};
    use rooftop_audio::audio::{CHANNELS, SAMPLE_RATE};

#[test]
    fn the_button_pressed_during_a_long_cut_counts_once_back() {
        assert_eq!(mute_to_catch_up(true, false, false), Some(true));
        assert_eq!(mute_to_catch_up(false, true, false), Some(false));
        assert_eq!(mute_to_catch_up(false, true, true), None, "a moderator's mute stays");
        assert_eq!(mute_to_catch_up(true, true, false), None);
        assert_eq!(mute_to_catch_up(false, false, false), None);
    }

#[test]
    fn mic_publish_permission_rejection_is_detected() {
        assert!(is_mic_publish_not_allowed(
            "engine: internal error: track microphone rejected by the server: NOT_ALLOWED:"
        ));
        assert!(is_mic_publish_not_allowed("no permission to publish track"));
        assert!(!is_mic_publish_not_allowed("publish time out"));
        assert!(!is_mic_publish_not_allowed("engine: room disconnected"));
    }

#[test]
    fn net_loopback_empirical_opus_wire_bitrate_probe_with_and_without_sdp_maxaveragebitrate() {
        use livekit::webrtc::media_stream_track::MediaStreamTrack;
        use livekit::webrtc::peer_connection::{AnswerOptions, OfferOptions};
        use livekit::webrtc::peer_connection_factory::native::PeerConnectionFactoryExt;
        use livekit::webrtc::peer_connection_factory::{PeerConnectionFactory, RtcConfiguration};
        use livekit::webrtc::rtp_parameters::RtpEncodingParameters;
        use livekit::webrtc::rtp_transceiver::{RtpTransceiverDirection, RtpTransceiverInit};
        use livekit::webrtc::session_description::SessionDescription;

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            for &munge_fmtp in &[false, true] {
                let pcf = PeerConnectionFactory::default();
                let pc_tx = pcf.create_peer_connection(RtcConfiguration::default()).unwrap();
                let pc_rx = pcf.create_peer_connection(RtcConfiguration::default()).unwrap();

                let handle = tokio::runtime::Handle::current();
                let pc_rx_ice = pc_rx.clone();
                let h_tx = handle.clone();
                pc_tx.on_ice_candidate(Some(Box::new(move |cand| {
                    let rx = pc_rx_ice.clone();
                    h_tx.spawn(async move {
                        let _ = rx.add_ice_candidate(cand).await;
                    });
                })));
                let pc_tx_ice = pc_tx.clone();
                let h_rx = handle.clone();
                pc_rx.on_ice_candidate(Some(Box::new(move |cand| {
                    let tx = pc_tx_ice.clone();
                    h_rx.spawn(async move {
                        let _ = tx.add_ice_candidate(cand).await;
                    });
                })));

                let src = NativeAudioSource::new(
                    AudioSourceOptions {
                        echo_cancellation: false,
                        noise_suppression: false,
                        auto_gain_control: false,
                    },
                    SAMPLE_RATE,
                    CHANNELS,
                    0,
                );
                let track = pcf.create_audio_track("mic-probe", src.clone());
                let init = RtpTransceiverInit {
                    direction: RtpTransceiverDirection::SendOnly,
                    stream_ids: vec![],
                    send_encodings: vec![RtpEncodingParameters {
                        max_bitrate: Some(96_000),
                        ..Default::default()
                    }],
                };
                pc_tx
                    .add_transceiver(MediaStreamTrack::Audio(track), init)
                    .unwrap();

                let offer = pc_tx.create_offer(OfferOptions::default()).await.unwrap();
                pc_tx.set_local_description(offer.clone()).await.unwrap();
                pc_rx.set_remote_description(offer).await.unwrap();
                let mut answer = pc_rx.create_answer(AnswerOptions::default()).await.unwrap();
                pc_rx.set_local_description(answer.clone()).await.unwrap();
                if munge_fmtp {
                    let sdp = answer
                        .to_string()
                        .replace("useinbandfec=1", "useinbandfec=1;maxaveragebitrate=96000");
                    answer = SessionDescription::parse(&sdp, answer.sdp_type()).unwrap();
                }
                pc_tx.set_remote_description(answer).await.unwrap();

                // Pump 1.5 s of broadband speech-like signal at 10 ms pacing.
                let mut rng: u32 = 0x1337_BEEF;
                let mut lp = 0.0f32;
                let mut start_snap: Option<AudioTxSnapshot> = None;
                for frame_idx in 0..150usize {
                    let mut pcm = vec![0i16; SAMPLE_RATE as usize / 100];
                    for (i, s) in pcm.iter_mut().enumerate() {
                        rng = rng.wrapping_mul(1664525).wrapping_add(1013904223);
                        let w = ((rng >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
                        lp += 0.35 * (w - lp);
                        let t = (frame_idx * 480 + i) as f32 / SAMPLE_RATE as f32;
                        let tone = (2.0 * std::f32::consts::PI * 220.0 * t).sin() * 0.25
                            + (2.0 * std::f32::consts::PI * 880.0 * t).sin() * 0.15
                            + lp * 0.25;
                        *s = (tone.clamp(-1.0, 1.0) * 28_000.0) as i16;
                    }
                    let af = livekit::webrtc::prelude::AudioFrame {
                        data: std::borrow::Cow::Borrowed(&pcm),
                        sample_rate: SAMPLE_RATE,
                        num_channels: CHANNELS,
                        samples_per_channel: SAMPLE_RATE / 100,
                    };
                    let _ = src.capture_frame(&af).await;
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    if frame_idx == 50 {
                        if let Ok(stats) = pc_tx.get_stats().await {
                            start_snap = audio_tx_snapshot(&stats);
                        }
                    }
                }
                let end_snap = pc_tx
                    .get_stats()
                    .await
                    .ok()
                    .and_then(|s| audio_tx_snapshot(&s));
                let (a, b) = (
                    start_snap.expect("mid-run outbound audio stats"),
                    end_snap.expect("end-of-run outbound audio stats"),
                );
                let dbytes = b.bytes_sent.saturating_sub(a.bytes_sent);
                let dpkts = b.packets_sent.saturating_sub(a.packets_sent);
                let kbps = (dbytes as f64 * 8.0) / 1000.0; // over 1.0 s window (frames 50..150)
                eprintln!(
                    "[probe] Opus wire bitrate (munge_maxaveragebitrate={munge_fmtp}): {kbps:.1} kbps ({dpkts} pkts) codec='{}'",
                    b.codec
                );
                assert!(dpkts >= 30, "expected >= 30 RTP packets in 1 s window (got {dpkts})");
                assert!(
                    kbps >= 60.0,
                    "Opus with RtpEncodingParameters.max_bitrate=96_000 must encode above 32 kbps default (munge={munge_fmtp}, got {kbps:.1} kbps)"
                );
                pc_tx.on_ice_candidate(None);
                pc_rx.on_ice_candidate(None);
                pc_tx.close();
                pc_rx.close();
            }
        });
    }

#[test]
    fn net_loopback_synthetic_adm_resumes_playout_after_peer_connection_teardown() {
        use futures_util::StreamExt;
        use livekit::webrtc::audio_stream::native::NativeAudioStream;
        use livekit::webrtc::media_stream_track::MediaStreamTrack;
        use livekit::webrtc::peer_connection::{AnswerOptions, OfferOptions};
        use livekit::webrtc::peer_connection_factory::native::PeerConnectionFactoryExt;
        use livekit::webrtc::peer_connection_factory::{PeerConnectionFactory, RtcConfiguration};
        use livekit::webrtc::rtp_transceiver::{RtpTransceiverDirection, RtpTransceiverInit};

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            // One shared PeerConnectionFactory mirrors LiveKit's process-wide LK_RUNTIME
            // singleton across consecutive room joins / PeerConnection lifecycles.
            let pcf = PeerConnectionFactory::default();
            for round in 1..=2usize {
                let pc_tx = pcf.create_peer_connection(RtcConfiguration::default()).unwrap();
                let pc_rx = pcf.create_peer_connection(RtcConfiguration::default()).unwrap();

                let handle = tokio::runtime::Handle::current();
                let pc_rx_ice = pc_rx.clone();
                let h_tx = handle.clone();
                pc_tx.on_ice_candidate(Some(Box::new(move |cand| {
                    let rx = pc_rx_ice.clone();
                    h_tx.spawn(async move {
                        let _ = rx.add_ice_candidate(cand).await;
                    });
                })));
                let pc_tx_ice = pc_tx.clone();
                let h_rx = handle.clone();
                pc_rx.on_ice_candidate(Some(Box::new(move |cand| {
                    let tx = pc_tx_ice.clone();
                    h_rx.spawn(async move {
                        let _ = tx.add_ice_candidate(cand).await;
                    });
                })));

                let rx_frames = Arc::new(std::sync::atomic::AtomicUsize::new(0));
                let rx_peak = Arc::new(std::sync::atomic::AtomicI16::new(0));
                let stream_task = Arc::new(Mutex::new(None::<tokio::task::JoinHandle<()>>));
                let rx_frames_cb = rx_frames.clone();
                let rx_peak_cb = rx_peak.clone();
                let stream_task_cb = stream_task.clone();
                let h_track = handle.clone();
                pc_rx.on_track(Some(Box::new(move |ev| {
                    if let MediaStreamTrack::Audio(track) = ev.track {
                        let frames = rx_frames_cb.clone();
                        let peak = rx_peak_cb.clone();
                        let mut st = NativeAudioStream::new(track, SAMPLE_RATE as i32, 1);
                        let task = h_track.spawn(async move {
                            while let Some(frame) = st.next().await {
                                frames.fetch_add(1, Ordering::Relaxed);
                                let mut p = 0i16;
                                for &s in frame.data.iter() {
                                    let a = s.saturating_abs();
                                    if a > p {
                                        p = a;
                                    }
                                }
                                let _ = peak.fetch_max(p, Ordering::Relaxed);
                            }
                        });
                        *stream_task_cb.lock() = Some(task);
                    }
                })));

                let src = NativeAudioSource::new(
                    AudioSourceOptions {
                        echo_cancellation: false,
                        noise_suppression: false,
                        auto_gain_control: false,
                    },
                    SAMPLE_RATE,
                    CHANNELS,
                    0,
                );
                let track = pcf.create_audio_track(&format!("mic-round-{round}"), src.clone());
                let init = RtpTransceiverInit {
                    direction: RtpTransceiverDirection::SendOnly,
                    stream_ids: vec![],
                    send_encodings: vec![],
                };
                pc_tx
                    .add_transceiver(MediaStreamTrack::Audio(track), init)
                    .unwrap();

                let offer = pc_tx.create_offer(OfferOptions::default()).await.unwrap();
                pc_tx.set_local_description(offer.clone()).await.unwrap();
                pc_rx.set_remote_description(offer).await.unwrap();
                let answer = pc_rx.create_answer(AnswerOptions::default()).await.unwrap();
                pc_rx.set_local_description(answer.clone()).await.unwrap();
                pc_tx.set_remote_description(answer).await.unwrap();

                for frame_idx in 0..120usize {
                    let mut pcm = vec![0i16; SAMPLE_RATE as usize / 100];
                    for (i, s) in pcm.iter_mut().enumerate() {
                        let t = (frame_idx * 480 + i) as f32 / SAMPLE_RATE as f32;
                        *s = ((2.0 * std::f32::consts::PI * 440.0 * t).sin() * 12_000.0) as i16;
                    }
                    let af = livekit::webrtc::prelude::AudioFrame {
                        data: std::borrow::Cow::Borrowed(&pcm),
                        sample_rate: SAMPLE_RATE,
                        num_channels: CHANNELS,
                        samples_per_channel: SAMPLE_RATE / 100,
                    };
                    let _ = src.capture_frame(&af).await;
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }

                let got_frames = rx_frames.load(Ordering::Relaxed);
                let got_peak = rx_peak.load(Ordering::Relaxed);

                if let Some(task) = stream_task.lock().take() {
                    task.abort();
                }
                pc_rx.on_track(None);
                pc_tx.on_ice_candidate(None);
                pc_rx.on_ice_candidate(None);
                pc_tx.close();
                pc_rx.close();
                drop(pc_tx);
                drop(pc_rx);
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;

                assert!(
                    got_frames >= 20,
                    "round {round}: expected >=20 decoded remote audio frames from SyntheticAudioDevice pump, got {got_frames}"
                );
                assert!(
                    got_peak >= 500,
                    "round {round}: expected non-silent decoded tone (peak >= 500), got {got_peak}"
                );
            }
        });
    }
}
