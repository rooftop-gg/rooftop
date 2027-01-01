//! The calls: one task that joins a room, sends the voice, the screen and the camera, and plays the others.

mod camera;
mod data;
mod e2ee;
mod join;
mod messages;
mod mic;
mod publish;
mod room;
mod screen;
mod stats;
mod subscriptions;
mod watchdog;
/// The media library's pace of return: it is not a member of this workspace, so nothing else would run its tests.
#[cfg(test)]
#[cfg_attr(test, allow(dead_code))]
#[path = "../../../../patches/livekit/src/rtc_engine/reconnect_strategy.rs"]
mod reconnect_strategy;

pub use messages::{LivePeer, MediaCommand, MediaEvent, ShutdownAck};
pub use publish::reset_hw_screen_encode_fallback;
pub use stats::{VoiceConnStats, extract_voice_conn_stats};

use livekit::{
    Room,
    prelude::{LocalTrackPublication, TrackSid},
    track::VideoQuality,
    webrtc::video_source::native::NativeVideoSource,
};
use parking_lot::Mutex;
use rooftop_audio::audio::{AudioEngineHandle, AudioShared, ScreenAudioTarget};
use rooftop_core::{screen_quality::ScreenSend, store::CamQuality};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc,
        atomic::AtomicBool,
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use crate::video::{CameraHandle, ScreenShareHandle, TrackTapGuard, VideoStats};
use messages::InternalMediaEvt;

struct PendingScreenShare {
    target_id: Option<u32>,
    is_window: bool,
    use_portal: bool,
    send: ScreenSend,
    synthetic: bool,
    audio: Option<ScreenAudioTarget>,
    portal_restore_token: Option<String>,
    queued_at: Instant,
}

struct PendingCamera {
    device: String,
    quality: CamQuality,
    mirror: bool,
    bg_blur: Arc<AtomicBool>,
    queued_at: Instant,
}

const DEFERRED_E2EE_MEDIA_TTL: Duration = Duration::from_secs(12);

/// A call that is on: its room, what is sent into it, and the tasks that keep it going.
struct ActiveCall {
    call_gen: u64,
    cam_gen: u64,
    screen_gen: u64,
    #[cfg(target_os = "linux")]
    portal_req_gen: u64,
    channel: String,
    is_home: bool,
    livekit_url: String,
    room: Arc<Room>,
    /// When a new pass first came since the server is back, the room still on its way (`keeps_coming_back`).
    pass_while_away: Arc<Mutex<Option<Instant>>>,
    e2ee: Arc<Mutex<Option<e2ee::VoiceE2eeEngine>>>,
    pending_screen: Option<PendingScreenShare>,
    pending_camera: Option<PendingCamera>,
    /// Latest `"watch"` peer list deferred until voice E2EE keys are installed (replayed once ready, never stale duplicates).
    pending_watching: Option<Vec<String>>,
    /// Deferred topic-deduplicated room signals (e.g. recording notice) queued until voice E2EE keys are installed.
    pending_signals: Vec<(String, serde_json::Value)>,
    watched: Arc<Mutex<HashSet<String>>>,
    hidden_video: Arc<Mutex<(bool, HashSet<String>)>>,
    watched_resync: Arc<tokio::sync::Notify>,
    retry_watch_peer: Arc<Mutex<Option<String>>>,
    /// The quality chosen for someone's screen, asked for again each time the screen is.
    viewer_quality: Arc<Mutex<HashMap<String, VideoQuality>>>,
    peers_watching_me: Arc<Mutex<HashSet<String>>>,
    mic_pub: Arc<Mutex<Option<LocalTrackPublication>>>,
    server_muted: Arc<AtomicBool>,
    local_mute_at_ms: Arc<std::sync::atomic::AtomicU64>,
    audio: Option<AudioEngineHandle>,
    event_task: tokio::task::JoinHandle<()>,
    remote_tasks: Vec<tokio::task::JoinHandle<()>>,
    screen_handle: Option<ScreenShareHandle>,
    screen_source: Option<NativeVideoSource>,
    screen_send: Option<ScreenSend>,
    screen_synthetic: bool,
    screen_watcher: Option<tokio::task::JoinHandle<()>>,
    screen_watchdog: Option<tokio::task::JoinHandle<()>>,
    screen_sid: Option<TrackSid>,
    screen_clip_tap: Option<TrackTapGuard>,
    screen_audio_handle: Option<AudioEngineHandle>,
    screen_audio_sid: Option<TrackSid>,
    screen_audio_muted: Arc<AtomicBool>,
    cam_handle: Option<CameraHandle>,
    cam_source: Option<NativeVideoSource>,
    cam_watchdog: Option<tokio::task::JoinHandle<()>>,
    cam_sid: Option<TrackSid>,
}

/// What the calls keep from one command to the next.
struct MediaTask {
    audio_shared: Arc<AudioShared>,
    video_stats: Arc<VideoStats>,
    emit_gpui_video: bool,
    evt_tx: mpsc::UnboundedSender<MediaEvent>,
    int_tx: mpsc::UnboundedSender<InternalMediaEvt>,
    active: Option<ActiveCall>,
    mic_test: Option<AudioEngineHandle>,
    cam_preview: Option<CameraHandle>,
    next_call_gen: u64,
    next_cam_gen: u64,
    next_screen_gen: u64,
    current_watched: HashSet<String>,
    current_hidden_video: (bool, HashSet<String>),
    /// Preserve active-call E2EE requirement across reconnects (including after
    /// `RoomDisconnected`) and pin origins that have negotiated or advertised voice MLS.
    last_e2ee_call: Option<(String, bool)>,
    e2ee_locked_origins: HashSet<String>,
}

pub fn spawn_media_task(
    audio_shared: Arc<AudioShared>,
    video_stats: Arc<VideoStats>,
    emit_gpui_video: bool,
    cmd_rx: mpsc::UnboundedReceiver<MediaCommand>,
    evt_tx: mpsc::UnboundedSender<MediaEvent>,
) -> tokio::task::JoinHandle<()> {
    // Keep WebRTC's adaptive NetEq jitter buffer enabled (never force 0 ms playout delay)
    // so remote voices stay smooth and never crackle or drop syllables on network jitter.

    tokio::spawn(async move {
        video_stats.clips.attach_global_tap();
        let (int_tx, int_rx) = mpsc::unbounded_channel::<InternalMediaEvt>();
        let task = MediaTask {
            audio_shared,
            video_stats,
            emit_gpui_video,
            evt_tx,
            int_tx,
            active: None,
            mic_test: None,
            cam_preview: None,
            next_call_gen: 0,
            next_cam_gen: 0,
            next_screen_gen: 0,
            current_watched: HashSet::new(),
            current_hidden_video: (false, HashSet::new()),
            last_e2ee_call: None,
            e2ee_locked_origins: HashSet::new(),
        };
        task.run(cmd_rx, int_rx).await;
    })
}

impl MediaTask {
    async fn run(
        mut self,
        mut cmd_rx: mpsc::UnboundedReceiver<MediaCommand>,
        mut int_rx: mpsc::UnboundedReceiver<InternalMediaEvt>,
    ) {
        loop {
            let cmd = tokio::select! {
                Some(ev) = int_rx.recv() => {
                    self.on_event(ev).await;
                    continue;
                }
                c = cmd_rx.recv() => match c {
                    Some(c) => c,
                    None => break,
                }
            };
            self.on_command(cmd).await;
        }

        if let Some(h) = self.cam_preview.take() {
            h.stop_async().await;
        }
        if let Some(h) = self.mic_test.take() {
            h.stop_async().await;
        }
        if let Some(prev) = self.active.take() {
            prev.shutdown(true).await;
        }
    }

    /// What the call's own tasks say: a room gone, a camera or a share that failed.
    async fn on_event(&mut self, ev: InternalMediaEvt) {
        match ev {
            InternalMediaEvt::RoomDisconnected {
                call_gen,
                room_deleted,
            } => self.room_disconnected(call_gen, room_deleted).await,
            InternalMediaEvt::E2eeReady { call_gen } => {
                if self.active.as_ref().is_some_and(|c| c.call_gen == call_gen) {
                    self.flush_deferred_e2ee_media().await;
                }
            }
            InternalMediaEvt::E2eeWatchdogTick { call_gen } => {
                if let Some(call) = self.active.as_ref().filter(|c| c.call_gen == call_gen) {
                    if let Some(engine) = call.e2ee.lock().as_mut() {
                        engine.tick(&call.room);
                    }
                }
                if self.active.as_ref().is_some_and(|c| c.call_gen == call_gen) {
                    self.flush_deferred_e2ee_media().await;
                }
            }
            InternalMediaEvt::SoundboxTxActive { call_gen, active } => {
                self.soundbox_tx_active(call_gen, active)
            }
            InternalMediaEvt::TrackRepublished {
                call_gen,
                previous,
                now,
            } => self.track_republished(call_gen, previous, now).await,
            InternalMediaEvt::CamFailed {
                call_gen,
                cam_gen,
                msg,
            } => self.cam_failed(call_gen, cam_gen, msg).await,
            InternalMediaEvt::CamPublished {
                call_gen,
                cam_gen,
                pub_track,
                used_hw,
                codec_label,
            } => {
                self.cam_published(call_gen, cam_gen, pub_track, used_hw, codec_label)
                    .await
            }
            InternalMediaEvt::CamEncoderFallback { call_gen, cam_gen } => {
                self.cam_encoder_fallback(call_gen, cam_gen).await
            }
            InternalMediaEvt::ScreenEncoderFallback {
                call_gen,
                screen_gen,
                from_codec,
                from_layers,
                refusal,
            } => {
                self.screen_encoder_fallback(call_gen, screen_gen, from_codec, from_layers, refusal)
                    .await
            }
            InternalMediaEvt::ScreenFailed {
                call_gen,
                screen_gen,
                msg,
            } => self.screen_failed(call_gen, screen_gen, msg).await,
            #[cfg(target_os = "linux")]
            InternalMediaEvt::PortalReady {
                call_gen,
                req_gen,
                send,
                synthetic,
                audio,
                result,
            } => {
                self.portal_ready(call_gen, req_gen, send, synthetic, audio, result)
                    .await
            }
        }
    }

    /// What the app asks.
    async fn on_command(&mut self, cmd: MediaCommand) {
        match cmd {
            MediaCommand::StartMicTest => self.start_mic_test(),
            MediaCommand::StopMicTest => self.stop_mic_test().await,
            MediaCommand::Join {
                channel,
                is_home,
                livekit_url,
                token,
                bitrate,
                e2ee_identity,
                e2ee_origin,
                e2ee_suite,
            } => {
                self.join(
                    channel,
                    is_home,
                    livekit_url,
                    token,
                    bitrate,
                    e2ee_identity,
                    e2ee_origin,
                    e2ee_suite,
                )
                .await
            }
            MediaCommand::MlsInbound { channel, is_home, op } => {
                let matched = if let Some(call) = self
                    .active
                    .as_ref()
                    .filter(|c| c.channel == channel && c.is_home == is_home)
                {
                    if let Some(engine) = call.e2ee.lock().as_mut() {
                        engine.handle_server_op(&call.room, op);
                    }
                    true
                } else {
                    false
                };
                if matched {
                    self.flush_deferred_e2ee_media().await;
                }
            }
            MediaCommand::MlsSignalingReconnected { channel, is_home } => {
                if let Some(call) = self
                    .active
                    .as_ref()
                    .filter(|c| c.channel == channel && c.is_home == is_home)
                {
                    // The server is back once more: the call has all its time again to come back by itself.
                    *call.pass_while_away.lock() = None;
                    if let Some(engine) = call.e2ee.lock().as_mut() {
                        engine.on_signaling_reconnected(&call.room);
                    }
                }
            }
            MediaCommand::MlsPassRenewed { channel, is_home } => {
                if let Some(call) = self
                    .active
                    .as_ref()
                    .filter(|c| c.channel == channel && c.is_home == is_home)
                {
                    if let Some(engine) = call.e2ee.lock().as_mut() {
                        engine.on_pass_renewed(&call.room);
                    }
                }
            }
            MediaCommand::SyncE2eeState => {
                if let Some(call) = self.active.as_ref() {
                    if let Some(engine) = call.e2ee.lock().as_ref() {
                        engine.replay_state();
                    }
                }
            }
            MediaCommand::Leave => self.leave().await,
            MediaCommand::Shutdown(ack) => {
                self.stop_mic_test().await;
                self.stop_cam_preview().await;
                self.leave_and_close_sync().await;
                ack.signal();
            }
            MediaCommand::SetMicMuted(muted) => self.set_mic_muted(muted),
            MediaCommand::StartScreenShare {
                target_id,
                is_window,
                use_portal,
                send,
                synthetic,
                audio,
                portal_restore_token,
            } => {
                if self.e2ee_blocks_plaintext_publish() {
                    if let Some(call) = self.active.as_mut() {
                        call.pending_screen = Some(PendingScreenShare {
                            target_id,
                            is_window,
                            use_portal,
                            send,
                            synthetic,
                            audio,
                            portal_restore_token,
                            queued_at: Instant::now(),
                        });
                    }
                    return;
                }
                self.start_screen_share(
                    target_id,
                    is_window,
                    use_portal,
                    send,
                    synthetic,
                    audio,
                    portal_restore_token,
                )
                .await
            }
            MediaCommand::PrepareScreenShare(send) => self.prepare_screen_share(send),
            MediaCommand::StopScreenShare => {
                if let Some(call) = self.active.as_mut() {
                    call.pending_screen = None;
                }
                self.stop_screen_share().await
            }
            MediaCommand::SetScreenAudio(audio) => self.set_screen_audio(audio).await,
            MediaCommand::SetWatchedStreams(watched) => self.set_watched_streams(watched),
            MediaCommand::RetryWatchStream(peer_id) => self.retry_watch_stream(peer_id),
            MediaCommand::SetHiddenVideo { hidden, keep_peers } => {
                self.set_hidden_video(hidden, keep_peers)
            }
            MediaCommand::MeasureUpload => self.measure_upload(),
            MediaCommand::SyncListenPrefs => self.sync_listen_prefs(),
            MediaCommand::SetViewerQuality { peer_id, quality } => {
                self.set_viewer_quality(peer_id, quality)
            }
            MediaCommand::StartCamera {
                device,
                quality,
                mirror,
                bg_blur,
            } => {
                if self.e2ee_blocks_plaintext_publish() {
                    if let Some(call) = self.active.as_mut() {
                        call.pending_camera = Some(PendingCamera {
                            device,
                            quality,
                            mirror,
                            bg_blur,
                            queued_at: Instant::now(),
                        });
                    }
                    return;
                }
                self.start_camera(device, quality, mirror, bg_blur).await
            }
            MediaCommand::StopCamera => {
                if let Some(call) = self.active.as_mut() {
                    call.pending_camera = None;
                }
                self.stop_camera().await
            }
            MediaCommand::StartCamPreview {
                device,
                quality,
                mirror,
                bg_blur,
            } => {
                self.start_cam_preview(device, quality, mirror, bg_blur)
                    .await
            }
            MediaCommand::StopCamPreview => self.stop_cam_preview().await,
            MediaCommand::SendSound { sound, ui_only } => self.send_sound(sound, ui_only),
            MediaCommand::SendSignal { topic, payload } => self.send_signal(topic, payload),
            MediaCommand::BroadcastWatching(watching) => self.broadcast_watching(watching),
        }
    }

    fn e2ee_blocks_plaintext_publish(&self) -> bool {
        self.active.as_ref().is_some_and(|call| {
            call.e2ee
                .lock()
                .as_ref()
                .is_some_and(|engine| engine.blocks_plaintext_publish())
        })
    }

    async fn flush_deferred_e2ee_media(&mut self) {
        if self.e2ee_blocks_plaintext_publish() {
            let e2ee_degraded = self.active.as_ref().is_some_and(|call| {
                call.e2ee
                    .lock()
                    .as_ref()
                    .is_some_and(|engine| engine.is_degraded())
            });
            let (drop_screen, drop_cam, local_id) = match self.active.as_mut() {
                Some(call) => {
                    let ds = call
                        .pending_screen
                        .as_ref()
                        .is_some_and(|s| e2ee_degraded || s.queued_at.elapsed() >= DEFERRED_E2EE_MEDIA_TTL);
                    let dc = call
                        .pending_camera
                        .as_ref()
                        .is_some_and(|c| e2ee_degraded || c.queued_at.elapsed() >= DEFERRED_E2EE_MEDIA_TTL);
                    if ds {
                        call.pending_screen = None;
                    }
                    if dc {
                        call.pending_camera = None;
                    }
                    if e2ee_degraded {
                        call.pending_watching = None;
                        call.pending_signals.clear();
                    }
                    (ds, dc, call.room.local_participant().identity().0)
                }
                None => return,
            };
            if drop_screen {
                rooftop_core::diag::log("voice e2ee: cancelling deferred screen share after pre-lock E2EE wait timeout");
                let _ = self.evt_tx.send(MediaEvent::ScreenCancelled);
            }
            if drop_cam {
                rooftop_core::diag::log("voice e2ee: cancelling deferred camera after pre-lock E2EE wait timeout");
                let _ = self.evt_tx.send(MediaEvent::CamStopped {
                    peer_id: local_id,
                    is_local: true,
                });
            }
            return;
        }
        let (pending_screen, pending_camera, pending_watching, pending_signals) = match self.active.as_mut() {
            Some(call) => (
                call.pending_screen.take(),
                call.pending_camera.take(),
                call.pending_watching.take(),
                std::mem::take(&mut call.pending_signals),
            ),
            None => return,
        };
        if let Some(watching) = pending_watching {
            self.broadcast_watching(watching);
        }
        for (topic, payload) in pending_signals {
            self.send_signal(topic, payload);
        }
        if let Some(s) = pending_screen {
            self.start_screen_share(
                s.target_id,
                s.is_window,
                s.use_portal,
                s.send,
                s.synthetic,
                s.audio,
                s.portal_restore_token,
            )
            .await;
        }
        if let Some(c) = pending_camera {
            self.start_camera(c.device, c.quality, c.mirror, c.bg_blur)
                .await;
        }
    }
}
