//! The share in the room: its picture, its sound, and what happens when one of them fails.

use livekit::{
    options::{AudioEncoding, TrackPublishOptions},
    prelude::{LocalAudioTrack, LocalTrack, TrackSource},
    webrtc::{
        audio_source::{AudioSourceOptions, RtcAudioSource, native::NativeAudioSource},
        video_source::native::NativeVideoSource,
    },
};
use rooftop_audio::audio::{
    AudioShared, SAMPLE_RATE, ScreenAudioTarget, start_screen_audio_capture,
};
use rooftop_core::screen_quality::{self, ScreenSend};
use std::sync::{Arc, atomic::Ordering};
use tokio::sync::mpsc;

use super::{
    ActiveCall, MediaTask,
    messages::{InternalMediaEvt, MediaEvent},
    publish::{
        HwVideoCaps, PublishedScreen, ScreenHwPlan, ask_ahead, hardware_ready_for_screen, plan_after_failure, probe_hardware_video_encoders,
        publish_screen_track_with_fallback, screen_hw_plan, set_screen_hw_plan,
    },
    stats::perf_enc_init_detail,
    watchdog::{
        screen_hw_fallback_detail, screen_hw_reason_detail, spawn_screen_hw_watchdog, spawn_screen_watcher,
        take_encoder_refusal,
    },
};
use crate::video::{OWN, TrackTapGuard, VideoStats, screen_video_resolution, start_screen_capture};

const SCREEN_AUDIO_CHANNELS: u32 = 2;

/// Stereo (2-channel) 48 kHz direct fast-path `NativeAudioSource` for desktop/window screen audio.
/// Shared by both initial publish and mid-share `SetScreenAudio` hot-swap so channel counts can
/// never diverge and trigger silent `InvalidState` rejection on stereo capture frames.
fn create_screen_audio_source() -> NativeAudioSource {
    NativeAudioSource::new(
        AudioSourceOptions {
            echo_cancellation: false,
            noise_suppression: false,
            auto_gain_control: false,
        },
        SAMPLE_RATE,
        SCREEN_AUDIO_CHANNELS,
        0,
    )
}

#[allow(clippy::too_many_arguments)]
async fn publish_screen_share(
    call: &mut ActiveCall,
    next_screen_gen: &mut u64,
    target_id: Option<u32>,
    is_window: bool,
    #[cfg(target_os = "linux")] portal_session: Option<crate::video::WaylandPortalSession>,
    #[cfg(not(target_os = "linux"))] portal_session: Option<()>,
    send: ScreenSend,
    synthetic: bool,
    audio: Option<ScreenAudioTarget>,
    emit_gpui_video: bool,
    audio_shared: &Arc<AudioShared>,
    video_stats: &Arc<VideoStats>,
    int_tx: &mpsc::UnboundedSender<InternalMediaEvt>,
    evt_tx: &mpsc::UnboundedSender<MediaEvent>,
) {
    let from_portal = portal_session.is_some();
    #[cfg(target_os = "linux")]
    let portal_restore_token = portal_session.as_ref().and_then(|p| p.restore_token.clone());
    // A whole screen chosen in the system's picker: everything the computer plays, except Rooftop.
    #[cfg(target_os = "linux")]
    let audio = crate::share_source::portal_sound(
        portal_session.as_ref().is_some_and(|p| p.is_monitor),
        audio,
    );
    // A whole screen at 30 fps prioritizes text sharpness (`MaintainResolution`), whereas any 60 fps
    // share (whether explicitly picked or default 1080p60) keeps framerate priority via `degradation`
    // across all OSes so WebRTC never silently halves a 60 fps stream down to 30 fps.
    #[cfg(target_os = "linux")]
    let send = ScreenSend {
        motion: send.motion && (send.fps_picked || !portal_session.as_ref().is_some_and(|p| p.is_monitor)),
        ..send
    };
    #[cfg(not(target_os = "linux"))]
    let portal_restore_token: Option<String> = None;
    #[cfg(target_os = "linux")]
    let portal_restore_refused = portal_session.as_ref().is_some_and(|p| {
        crate::share_source::portal_restore_refused(
            p.restore_requested,
            p.answered_after,
            p.restore_token.is_some(),
        )
    });
    #[cfg(not(target_os = "linux"))]
    let portal_restore_refused = false;
    if let Some(wd) = call.screen_watchdog.take() {
        wd.abort();
    }
    if let Some(watcher) = call.screen_watcher.take() {
        watcher.abort();
    }
    call.screen_source = None;
    call.screen_send = None;
    call.screen_synthetic = false;
    if let Some(prev) = call.screen_handle.take() {
        prev.stop_async().await;
    }
    video_stats.source_height.store(0, Ordering::Relaxed);
    if let Some(sid) = call.screen_sid.take() {
        let _ = call.room.local_participant().unpublish_track(&sid).await;
    }
    call.screen_clip_tap = None;
    if let Some(prev) = call.screen_audio_handle.take() {
        prev.stop();
    }
    if let Some(sid) = call.screen_audio_sid.take() {
        let _ = call.room.local_participant().unpublish_track(&sid).await;
    }

    let video_source = NativeVideoSource::new(screen_video_resolution(send.choice), true);
    let hw_caps = tokio::task::spawn_blocking(probe_hardware_video_encoders)
        .await
        .unwrap_or(HwVideoCaps {
            has_hw_h264: false,
            has_hw_av1: false,
        });
    let plan = if audio_shared.hw_video_encode.load(Ordering::Relaxed) {
        screen_hw_plan()
    } else {
        ScreenHwPlan::Software
    };
    // An older refusal is not about this share.
    let _ = take_encoder_refusal();
    let av1_opt_in = audio_shared.av1_encode.load(Ordering::Relaxed);
    let pub_res = publish_screen_track_with_fallback(
        &call.room,
        &video_source,
        send,
        plan,
        av1_opt_in,
        hw_caps,
    )
    .await;

    match pub_res {
        Ok(PublishedScreen { track: pub_track, using_hw, codec: published_codec, layers, refused }) => {
            let backend = if using_hw { "Hardware" } else { "Software" };
            rooftop_core::diag::log(format!(
                "livekit screen published sid={} codec={published_codec} backend={backend}",
                pub_track.sid()
            ));
            call.screen_sid = Some(pub_track.sid());
            call.screen_source = Some(video_source.clone());
            call.screen_send = Some(send);
            call.screen_synthetic = synthetic;
            let local_id = call.room.local_participant().identity().0;
            let local_name = call.room.local_participant().name();
            let (preview_tx, mut preview_rx) = mpsc::unbounded_channel();
            let (scr_err_tx, mut scr_err_rx) = mpsc::unbounded_channel();
            let evt_prev = evt_tx.clone();
            let vstats_prev = video_stats.clone();
            let fwd = tokio::spawn(async move {
                while let Some(frame) = preview_rx.recv().await {
                    if evt_prev.send(MediaEvent::VideoFrame(frame)).is_err() {
                        vstats_prev.release_local_preview_slot();
                    }
                }
            });
            *next_screen_gen = next_screen_gen.wrapping_add(1);
            call.screen_gen = *next_screen_gen;
            let scr_call_gen = call.call_gen;
            let scr_gen = call.screen_gen;
            let int_scr_err = int_tx.clone();
            let err_fwd = tokio::spawn(async move {
                if let Some(msg) = scr_err_rx.recv().await {
                    let _ = int_scr_err.send(InternalMediaEvt::ScreenFailed {
                        call_gen: scr_call_gen,
                        screen_gen: scr_gen,
                        msg,
                    });
                }
            });
            call.remote_tasks.push(fwd);
            call.remote_tasks.push(err_fwd);
            let start_outbound_frames = video_stats.outbound_frames.load(Ordering::Relaxed);
            video_stats.capture_gate.set_active(true);
            video_stats.unwatched.store(false, Ordering::Relaxed);
            call.screen_handle = Some(start_screen_capture(
                video_source,
                local_id,
                if local_name.is_empty() {
                    "Mon écran".to_string()
                } else {
                    local_name
                },
                target_id,
                is_window,
                portal_session,
                send.choice,
                using_hw,
                synthetic,
                emit_gpui_video,
                video_stats.clone(),
                preview_tx,
                Some(scr_err_tx.clone()),
            ));
            if !synthetic {
                if let Some(LocalTrack::Video(local_video_track)) = pub_track.track() {
                    call.screen_clip_tap = Some(TrackTapGuard::new(
                        local_video_track.rtc_track().id(),
                        OWN.to_string(),
                        video_stats.clips.clone(),
                    ));
                    call.screen_watcher = Some(spawn_screen_watcher(
                        local_video_track,
                        video_stats.clone(),
                        call.peers_watching_me.clone(),
                        audio_shared.clone(),
                    ));
                }
                if using_hw {
                    call.screen_watchdog = Some(spawn_screen_hw_watchdog(
                        call.room.clone(),
                        pub_track.clone(),
                        published_codec,
                        layers.len(),
                        scr_call_gen,
                        scr_gen,
                        start_outbound_frames,
                        video_stats.clone(),
                        int_tx.clone(),
                    ));
                }
            }

            // Publish stereo desktop audio loopback alongside video screen share.
            // Use queue_size_ms = 0 (direct 10 ms fast path): capture already delivers exact 480-sample
            // 10 ms frames driven by the audio clock, avoiding InternalSource's 10 ms wall-clock timer
            // injecting silence dropouts on PipeWire/ALSA jitter.
            // « Sans son »: no audio track at all, so viewers show no sound control for this share.
            let sent_audio = if synthetic { None } else { audio.clone() };
            if let (false, Some(audio_target)) = (synthetic, audio) {
                let sa_src = create_screen_audio_source();
                let sa_track = LocalAudioTrack::create_audio_track(
                    "screen-audio",
                    RtcAudioSource::Native(sa_src.clone()),
                );
                let sa_opts = TrackPublishOptions {
                    source: TrackSource::ScreenshareAudio,
                    audio_encoding: Some(AudioEncoding {
                        max_bitrate: 128_000,
                    }),
                    dtx: false,
                    red: true,
                    ..Default::default()
                };
                match call
                    .room
                    .local_participant()
                    .publish_track(LocalTrack::Audio(sa_track), sa_opts)
                    .await
                {
                    Ok(pub_sa) => {
                        call.screen_audio_sid = Some(pub_sa.sid());
                        call.screen_audio_muted.store(
                            audio_shared.share_audio_muted.load(Ordering::Relaxed),
                            Ordering::Relaxed,
                        );
                        // The window's sound lost: say so, the picture goes on.
                        let (lost_tx, mut lost_rx) = mpsc::unbounded_channel::<String>();
                        let evt_lost = evt_tx.clone();
                        call.remote_tasks.push(tokio::spawn(async move {
                            if let Some(msg) = lost_rx.recv().await {
                                let _ = evt_lost.send(MediaEvent::Error(msg));
                            }
                        }));
                        call.screen_audio_handle = Some(start_screen_audio_capture(
                            sa_src,
                            audio_target,
                            call.screen_audio_muted.clone(),
                            audio_shared.clone(),
                            Some(scr_err_tx.clone()),
                            Some(lost_tx),
                        ));
                    }
                    Err(err) => {
                        rooftop_core::diag::log(format!("livekit screen audio publish failed err={err}"));
                        let _ = evt_tx.send(MediaEvent::Error(format!(
                            "Échec publication son du partage : {err}"
                        )));
                    }
                }
            }
            if !synthetic {
                let top = layers.last().copied();
                let detail = perf_enc_init_detail(
                    published_codec,
                    using_hw,
                    layers.len(),
                    top.map(|l| l.height).unwrap_or(send.choice.size),
                    top.map(|l| l.fps).unwrap_or(send.choice.fps),
                );
                audio_shared.push_telemetry("perf_stream_enc_init", detail);
                if let Some(why) = &refused {
                    audio_shared.push_telemetry("perf_stream_hw_reason", screen_hw_reason_detail(Some(why)));
                }
            }
            let _ = evt_tx.send(MediaEvent::ScreenStarted {
                from_portal,
                portal_restore_token,
                audio: sent_audio,
                portal_restore_refused,
                layers: screen_quality::announce(&layers),
                using_hw,
            });
        }
        Err((published_codec, using_hw, err)) => {
            let backend = if using_hw { "Hardware" } else { "Software" };
            rooftop_core::diag::log(format!(
                "livekit screen publish failed codec={published_codec} backend={backend} err={err}"
            ));
            #[cfg(target_os = "linux")]
            if let Some(p) = portal_session {
                tokio::spawn(async move {
                    let _ = p.session.close().await;
                });
            }
            let _ = evt_tx.send(MediaEvent::ScreenCancelled);
            let _ = evt_tx.send(MediaEvent::Error(format!(
                "Échec partage d'écran ({published_codec}/{backend}) : {err}"
            )));
            let local_id = call.room.local_participant().identity().0;
            let _ = evt_tx.send(MediaEvent::VideoStopped {
                peer_id: local_id,
                is_local: true,
            });
        }
    }
}

impl MediaTask {
    /// Asks the graphics card for its encoders ahead: the answer is there when the picture leaves.
    pub(super) fn prepare_screen_share(&self, send: ScreenSend) {
        if self.active.is_none() || !self.audio_shared.hw_video_encode.load(Ordering::Relaxed) {
            return;
        }
        let av1_opt_in = self.audio_shared.av1_encode.load(Ordering::Relaxed);
        ask_ahead(async move {
            if let Ok(caps) = tokio::task::spawn_blocking(probe_hardware_video_encoders).await {
                hardware_ready_for_screen(send, screen_hw_plan(), av1_opt_in, caps).await;
            }
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn start_screen_share(
        &mut self,
        target_id: Option<u32>,
        is_window: bool,
        use_portal: bool,
        send: ScreenSend,
        synthetic: bool,
        audio: Option<ScreenAudioTarget>,
        portal_restore_token: Option<String>,
    ) {
        if use_portal && !synthetic {
            self.prepare_screen_share(send);
        }
        if let Some(call) = self.active.as_mut() {
            #[cfg(target_os = "linux")]
            if !synthetic && use_portal {
                let call_gen = call.call_gen;
                call.portal_req_gen = call.portal_req_gen.wrapping_add(1);
                let req_gen = call.portal_req_gen;
                let int_portal = self.int_tx.clone();
                tokio::spawn(async move {
                    let result =
                        crate::video::open_wayland_screencast_portal(portal_restore_token).await;
                    let _ = int_portal.send(InternalMediaEvt::PortalReady {
                        call_gen,
                        req_gen,
                        send,
                        synthetic,
                        audio,
                        result,
                    });
                });
                return;
            }
            #[cfg(target_os = "linux")]
            {
                call.portal_req_gen = call.portal_req_gen.wrapping_add(1);
            }
            #[cfg(not(target_os = "linux"))]
            let _ = (use_portal, &portal_restore_token);
            publish_screen_share(
                call,
                &mut self.next_screen_gen,
                target_id,
                is_window,
                None,
                send,
                synthetic,
                audio,
                self.emit_gpui_video,
                &self.audio_shared,
                &self.video_stats,
                &self.int_tx,
                &self.evt_tx,
            )
            .await;
        } else {
            let _ = self.evt_tx.send(MediaEvent::ScreenCancelled);
            let _ = self.evt_tx.send(MediaEvent::Error(
                "Rejoins d'abord un salon vocal pour partager ton écran".to_string(),
            ));
        }
    }

    pub(super) async fn stop_screen_share(&mut self) {
        if let Some(call) = self.active.as_mut() {
            self.next_screen_gen = self.next_screen_gen.wrapping_add(1);
            call.screen_gen = self.next_screen_gen;
            #[cfg(target_os = "linux")]
            {
                call.portal_req_gen = call.portal_req_gen.wrapping_add(1);
            }
            call.stop_screen(&self.video_stats).await;
            let local_id = call.room.local_participant().identity().0;
            let _ = self.evt_tx.send(MediaEvent::VideoStopped {
                peer_id: local_id,
                is_local: true,
            });
        }
    }

    pub(super) async fn set_screen_audio(&mut self, audio: Option<ScreenAudioTarget>) {
        if let Some(call) = self.active.as_mut() {
            if call.screen_sid.is_some() {
                if let Some(prev) = call.screen_audio_handle.take() {
                    prev.stop();
                }
                if let Some(sid) = call.screen_audio_sid.take() {
                    let _ = call.room.local_participant().unpublish_track(&sid).await;
                }
                if let Some(audio_target) = audio {
                    let sa_src = create_screen_audio_source();
                    let sa_track = LocalAudioTrack::create_audio_track(
                        "screen-audio",
                        RtcAudioSource::Native(sa_src.clone()),
                    );
                    let sa_opts = TrackPublishOptions {
                        source: TrackSource::ScreenshareAudio,
                        audio_encoding: Some(AudioEncoding {
                            max_bitrate: 128_000,
                        }),
                        dtx: false,
                        red: true,
                        ..Default::default()
                    };
                    match call
                        .room
                        .local_participant()
                        .publish_track(LocalTrack::Audio(sa_track), sa_opts)
                        .await
                    {
                        Ok(sa_pub) => {
                            call.screen_audio_sid = Some(sa_pub.sid());
                            call.screen_audio_muted.store(
                                self.audio_shared.share_audio_muted.load(Ordering::Relaxed),
                                Ordering::Relaxed,
                            );
                            let (lost_tx, mut lost_rx) = mpsc::unbounded_channel::<String>();
                            let evt_lost = self.evt_tx.clone();
                            call.remote_tasks.push(tokio::spawn(async move {
                                if let Some(msg) = lost_rx.recv().await {
                                    let _ = evt_lost.send(MediaEvent::Error(msg));
                                }
                            }));
                            let scr_call_gen = call.call_gen;
                            let scr_gen = call.screen_gen;
                            let (scr_err_tx, mut scr_err_rx) = mpsc::unbounded_channel::<String>();
                            let int_scr_err = self.int_tx.clone();
                            call.remote_tasks.push(tokio::spawn(async move {
                                if let Some(msg) = scr_err_rx.recv().await {
                                    let _ = int_scr_err.send(InternalMediaEvt::ScreenFailed {
                                        call_gen: scr_call_gen,
                                        screen_gen: scr_gen,
                                        msg,
                                    });
                                }
                            }));
                            call.screen_audio_handle = Some(start_screen_audio_capture(
                                sa_src,
                                audio_target,
                                call.screen_audio_muted.clone(),
                                self.audio_shared.clone(),
                                Some(scr_err_tx),
                                Some(lost_tx),
                            ));
                            rooftop_core::diag::log(format!(
                                "livekit screen audio hot-swapped sid={}",
                                sa_pub.sid()
                            ));
                        }
                        Err(err) => {
                            rooftop_core::diag::log(format!(
                                "livekit screen audio hot-swap publish failed: {err}"
                            ));
                            let _ = self.evt_tx.send(MediaEvent::Error(format!(
                                "Échec changement son du partage : {err}"
                            )));
                        }
                    }
                } else {
                    rooftop_core::diag::log("livekit screen audio hot-swapped to off");
                }
            }
        }
    }

    pub(super) async fn screen_failed(&mut self, call_gen: u64, screen_gen: u64, msg: String) {
        if let Some(call) = self
            .active
            .as_mut()
            .filter(|c| c.call_gen == call_gen && c.screen_gen == screen_gen)
        {
            if !msg.is_empty() {
                let _ = self.evt_tx.send(MediaEvent::Error(msg));
            }
            call.stop_screen(&self.video_stats).await;
            let local_id = call.room.local_participant().identity().0;
            let _ = self.evt_tx.send(MediaEvent::VideoStopped {
                peer_id: local_id,
                is_local: true,
            });
        }
    }

    /// The system's picker answered: share what was chosen, or say nothing was.
    #[cfg(target_os = "linux")]
    pub(super) async fn portal_ready(
        &mut self,
        call_gen: u64,
        req_gen: u64,
        send: ScreenSend,
        synthetic: bool,
        audio: Option<ScreenAudioTarget>,
        result: Result<crate::video::WaylandPortalSession, Option<String>>,
    ) {
        let is_current = self
            .active
            .as_ref()
            .is_some_and(|c| c.call_gen == call_gen && c.portal_req_gen == req_gen);
        match result {
            Ok(portal_session) => {
                if is_current {
                    if let Some(call) = self.active.as_mut() {
                        publish_screen_share(
                            call,
                            &mut self.next_screen_gen,
                            None,
                            false,
                            Some(portal_session),
                            send,
                            synthetic,
                            audio,
                            self.emit_gpui_video,
                            &self.audio_shared,
                            &self.video_stats,
                            &self.int_tx,
                            &self.evt_tx,
                        )
                        .await;
                    }
                } else {
                    tokio::spawn(async move {
                        let _ = portal_session.session.close().await;
                    });
                }
            }
            Err(None) => {
                if is_current {
                    let _ = self.evt_tx.send(MediaEvent::ScreenCancelled);
                }
            }
            Err(Some(msg)) => {
                if is_current {
                    let _ = self.evt_tx.send(MediaEvent::ScreenCancelled);
                    let _ = self.evt_tx.send(MediaEvent::Error(msg));
                }
            }
        }
    }

    /// The graphics card's encoder gives nothing: the share goes on with one layer on it, then,
    /// if that gives nothing either, encoded by the processor.
    pub(super) async fn screen_encoder_fallback(
        &mut self,
        call_gen: u64,
        screen_gen: u64,
        from_codec: &'static str,
        from_layers: usize,
        refusal: Option<String>,
    ) {
        if let Some(call) = self
            .active
            .as_mut()
            .filter(|c| c.call_gen == call_gen && c.screen_gen == screen_gen)
        {
            if let (Some(video_source), Some(send)) = (call.screen_source.clone(), call.screen_send)
            {
                let synthetic = call.screen_synthetic;
                if let Some(wd) = call.screen_watchdog.take() {
                    wd.abort();
                }
                if let Some(watcher) = call.screen_watcher.take() {
                    watcher.abort();
                }
                self.video_stats.capture_gate.set_active(true);
                let plan = plan_after_failure(from_codec, from_layers);
                set_screen_hw_plan(plan);
                if let Some(sid) = call.screen_sid.take() {
                    let _ = call.room.local_participant().unpublish_track(&sid).await;
                }
                let hw_caps = tokio::task::spawn_blocking(probe_hardware_video_encoders)
                    .await
                    .unwrap_or(HwVideoCaps { has_hw_h264: false, has_hw_av1: false });
                let start_outbound_frames = self.video_stats.outbound_frames.load(Ordering::Relaxed);
                match publish_screen_track_with_fallback(
                    &call.room,
                    &video_source,
                    send,
                    plan,
                    false,
                    hw_caps,
                )
                .await
                {
                    Ok(PublishedScreen { track: pub_track, using_hw, codec: to_codec, layers, .. }) => {
                        call.screen_sid = Some(pub_track.sid());
                        rooftop_core::diag::log(format!(
                            "livekit screen fallback succeeded from=HW-{from_codec} ({from_layers} layers) to={}-{to_codec} ({} layers) sid={}",
                            if using_hw { "HW" } else { "SW" },
                            layers.len(),
                            pub_track.sid()
                        ));
                        if !synthetic {
                            if let Some(LocalTrack::Video(local_video_track)) = pub_track.track() {
                                call.screen_clip_tap = Some(TrackTapGuard::new(
                                    local_video_track.rtc_track().id(),
                                    OWN.to_string(),
                                    self.video_stats.clips.clone(),
                                ));
                                call.screen_watcher = Some(spawn_screen_watcher(
                                    local_video_track,
                                    self.video_stats.clone(),
                                    call.peers_watching_me.clone(),
                                    self.audio_shared.clone(),
                                ));
                            }
                        }
                        if !synthetic && using_hw {
                            call.screen_watchdog = Some(spawn_screen_hw_watchdog(
                                call.room.clone(),
                                pub_track.clone(),
                                to_codec,
                                layers.len(),
                                call_gen,
                                screen_gen,
                                start_outbound_frames,
                                self.video_stats.clone(),
                                self.int_tx.clone(),
                            ));
                        }
                        if !synthetic {
                            let top = layers.last().copied();
                            let enc_detail = perf_enc_init_detail(
                                to_codec,
                                using_hw,
                                layers.len(),
                                top.map(|l| l.height).unwrap_or(send.choice.size),
                                top.map(|l| l.fps).unwrap_or(send.choice.fps),
                            );
                            self.audio_shared
                                .push_telemetry("perf_stream_enc_init", enc_detail);
                            self.audio_shared.push_telemetry(
                                "perf_stream_hw_fallback",
                                screen_hw_fallback_detail(from_codec, to_codec, using_hw),
                            );
                            self.audio_shared.push_telemetry(
                                "perf_stream_hw_reason",
                                screen_hw_reason_detail(refusal.as_deref()),
                            );
                        }
                        let _ = self.evt_tx.send(MediaEvent::ScreenEncoderFallback {
                            layers: screen_quality::announce(&layers),
                            software: !using_hw,
                        });
                    }
                    Err((to_codec, _, err)) => {
                        rooftop_core::diag::log(format!(
                            "livekit screen SW fallback failed codec={to_codec} err={err}"
                        ));
                        self.next_screen_gen = self.next_screen_gen.wrapping_add(1);
                        call.screen_gen = self.next_screen_gen;
                        call.screen_source = None;
                        call.screen_send = None;
                        call.screen_synthetic = false;
                        if let Some(prev) = call.screen_handle.take() {
                            prev.stop_async().await;
                        }
                        if let Some(prev) = call.screen_audio_handle.take() {
                            prev.stop();
                        }
                        if let Some(sid) = call.screen_audio_sid.take() {
                            let _ = call.room.local_participant().unpublish_track(&sid).await;
                        }
                        let _ = self.evt_tx.send(MediaEvent::Error(format!(
                            "Échec partage d'écran ({to_codec}/Software) : {err}"
                        )));
                        let local_id = call.room.local_participant().identity().0;
                        let _ = self.evt_tx.send(MediaEvent::VideoStopped {
                            peer_id: local_id,
                            is_local: true,
                        });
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
    fn screen_audio_source_accepts_stereo_frames_without_invalid_state() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let src = create_screen_audio_source();
            assert_eq!(src.num_channels(), 2, "screen audio source must be stereo");
            let pcm = vec![1200i16; (SAMPLE_RATE as usize / 100) * 2];
            let af = livekit::webrtc::prelude::AudioFrame {
                data: std::borrow::Cow::Borrowed(&pcm),
                sample_rate: SAMPLE_RATE,
                num_channels: 2,
                samples_per_channel: SAMPLE_RATE / 100,
            };
            src.capture_frame(&af)
                .await
                .expect("stereo screen audio frame must not fail with InvalidState");
        });
    }
}
