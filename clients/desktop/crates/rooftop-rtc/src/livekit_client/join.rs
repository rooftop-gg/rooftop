//! Joining a room, leaving it, and everything that stops with it.

use livekit::{
    ConnectionState, Room, RoomEvent, RoomOptions,
    e2ee::{E2eeOptions, EncryptionType},
    id::TrackSid,
    options::{AudioEncoding, TrackPublishOptions},
    prelude::{LocalAudioTrack, LocalTrackPublication, TrackSource},
    webrtc::audio_source::{AudioSourceOptions, RtcAudioSource, native::NativeAudioSource},
};
use parking_lot::Mutex;
use rooftop_audio::audio::{AudioEngineHandle, CHANNELS, SAMPLE_RATE, start_mic_pipeline};
use rooftop_core::mls::{VOICE_MLS_SUITE, VoiceE2eeState, token_room, voice_mls_scope};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicI32, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use super::{
    ActiveCall, MediaTask,
    e2ee::{VoiceE2eeEngine, build_sframe_key_provider},
    messages::{InternalMediaEvt, MediaEvent},
    mic::try_publish_mic,
    room::RoomListener,
    subscriptions::sync_all_room_subscriptions,
};
use crate::video::{DecodedVideoFrame, VideoClips, VideoStats};

impl MediaTask {
    /// A new pass for the call we are in, whose room is coming back by itself: only the way to the server was cut, the
    /// voices still pass. Joining afresh would cut them for a second or more. One that does not make it in time is
    /// joined afresh (the app asks again every ten seconds). A different media node URL (mid-call voice region switch)
    /// ALWAYS tears down the previous SFU and joins the new node cleanly.
    fn keeps_coming_back(&self, channel: &str, is_home: bool, livekit_url: &str, token: &str, mls: bool) -> bool {
        let Some(call) = self.active.as_ref().filter(|c| {
            c.channel == channel && c.is_home == is_home && c.livekit_url == livekit_url
        }) else {
            return false;
        };
        if token_room(token).is_some_and(|name| name != call.room.name()) {
            return false;
        }
        let state = call.room.connection_state();
        let since = call.pass_while_away.lock().map(|at| at.elapsed());
        let mut keys = call.e2ee.lock();
        if !room_is_kept(state, since) || (mls && keys.is_none()) {
            return false;
        }
        rooftop_core::diag::log(format!("livekit new pass, the call is kept: {state:?} channel={channel}"));
        if let Some(engine) = keys.as_mut() {
            engine.on_pass_renewed(&call.room);
        }
        drop(keys);
        if state == ConnectionState::Connected {
            let _ = self.evt_tx.send(MediaEvent::Connected { channel: channel.to_string() });
        } else {
            call.pass_while_away.lock().get_or_insert_with(Instant::now);
            call.room.retry_now();
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) async fn join(
        &mut self,
        channel: String,
        is_home: bool,
        livekit_url: String,
        token: String,
        bitrate: Option<u32>,
        e2ee_identity: Option<String>,
        e2ee_origin: Option<String>,
        e2ee_suite: Option<String>,
    ) {
        if self.keeps_coming_back(&channel, is_home, &livekit_url, &token, e2ee_suite.is_some()) {
            return;
        }
        self.stop_mic_test().await;
        // Preserve active-call E2EE requirement across reconnects (including after
        // `RoomDisconnected`) and pin origins that have already advertised voice MLS so a
        // compromised server cannot silently strip `e2eeSuite` mid-call on reconnect.
        let active_e2ee_locked = self.active.as_ref().is_some_and(|call| {
            call.e2ee.lock().as_ref().is_some_and(|e| {
                e.channel() == channel && e.is_home() == is_home && e.is_e2ee_locked()
            })
        });
        let reconnect_e2ee_locked = self
            .last_e2ee_call
            .as_ref()
            .is_some_and(|(ch, ih)| ch == &channel && *ih == is_home);
        let norm_origin = e2ee_origin
            .as_deref()
            .map(|o| o.trim().to_ascii_lowercase())
            .filter(|o| !o.is_empty());
        let origin_e2ee_locked = norm_origin
            .as_deref()
            .is_some_and(|o| self.e2ee_locked_origins.contains(o));
        let prev_e2ee_locked = active_e2ee_locked || reconnect_e2ee_locked || origin_e2ee_locked;
        self.leave_previous().await;
        self.video_stats.clips.forget_all();
        VideoClips::clear_tracks();
        self.audio_shared.recorder.open_call(format!(
            "{is_home} {} {channel}",
            norm_origin.as_deref().unwrap_or_default()
        ));

        let mls_required =
            prev_e2ee_locked || e2ee_suite.as_deref().is_some_and(|s| !s.trim().is_empty());
        if let Some(ref suite) = e2ee_suite {
            if !suite.trim().is_empty() && suite.trim() != VOICE_MLS_SUITE {
                rooftop_core::diag::log(format!(
                    "voice e2ee: server advertised unsupported suite '{suite}'; failing closed"
                ));
                let _ = self.evt_tx.send(MediaEvent::ConnectFailed {
                    channel,
                    error: format!("Unsupported voice E2EE suite: {suite}"),
                });
                return;
            }
        }
        if mls_required {
            self.last_e2ee_call = Some((channel.clone(), is_home));
            if let Some(ref orig) = norm_origin {
                self.e2ee_locked_origins.insert(orig.clone());
            }
        } else {
            self.last_e2ee_call = None;
        }
        if mls_required
            && (e2ee_identity.as_deref().is_none_or(|s| s.trim().is_empty())
                || e2ee_origin.as_deref().is_none_or(|s| s.trim().is_empty()))
        {
            rooftop_core::diag::log("voice e2ee: MLS required by server but identity/origin missing; failing closed");
            let _ = self.evt_tx.send(MediaEvent::ConnectFailed {
                channel,
                error: "Voice E2EE required but identity/origin unavailable".into(),
            });
            return;
        }

        let mut opts = RoomOptions::default();
        // Match Electron (`src/runtime/voice.ts`): NEVER auto-subscribe to unwatched screen
        // video or screen audio; subscribe selectively on Participant/TrackPublished + SetWatchedStreams.
        opts.auto_subscribe = false;
        opts.adaptive_stream = false;
        opts.dynacast = true;
        // Rooftop's LiveKit SFU serves the v0 `/rtc` signaling endpoint; livekit 0.12
        // defaults `single_peer_connection` to `true`, which probes `/rtc/v1`, gets
        // HTTP 404, and falls back to v0, wasting ~300ms+ on every connect/reconnect.
        opts.single_peer_connection = false;

        // Attach the SFrame HKDF KeyProvider before `Room::connect`, but defer sending `MlsClientOp::Join`
        // until `start_call` AFTER `Room::connect` succeeds so failed connects never leave phantom pending
        // KeyPackages on the Delivery Service and `MlsInbound` events can be processed immediately.
        // `group_scope` MUST be derived from the client's own authenticated server origin (never a
        // server-supplied string) so a malicious server cannot replay a Welcome from another origin;
        // participants must connect using the same canonical server URL.
        let e2ee_setup: Option<(String, String, livekit::e2ee::key_provider::KeyProvider)> =
            match (e2ee_identity, e2ee_origin) {
                (Some(id), Some(origin)) if !id.trim().is_empty() && !origin.trim().is_empty() => {
                    let room_name = token_room(&token).unwrap_or_else(|| channel.clone());
                    let scope = voice_mls_scope(&origin, &room_name);
                    let key_provider = build_sframe_key_provider();
                    opts.encryption = Some(E2eeOptions {
                        encryption_type: EncryptionType::Gcm,
                        key_provider: key_provider.clone(),
                    });
                    Some((id, scope, key_provider))
                }
                _ => None,
            };

        // Pre-warm the local mic & DSP pipeline in parallel with `Room::connect` so
        // OS capture + DeepFilterNet3 init overlap with TLS/WS/ICE negotiation and
        // audio frames are ready the instant `publish_track` completes.
        // MicDsp already runs WebRTC APM (HPF + AEC3 coupled to speaker output +
        // NS fallback) -> dual-stage DeepFilterNet3 -> post-denoise MicPostGain
        // leveler, so keep source APM off to avoid double-processing.
        // Use queue_size_ms = 0 (direct 10 ms fast path) so WebRTC encodes frames
        // directly on the hardware mic clock instead of InternalSource's competing
        // 10 ms wall-clock timer (which injected ~8 silence dropouts/s on PipeWire).
        let audio_source = NativeAudioSource::new(
            AudioSourceOptions {
                echo_cancellation: false,
                noise_suppression: false,
                auto_gain_control: false,
            },
            SAMPLE_RATE,
            CHANNELS,
            0,
        );
        let mic_track = LocalAudioTrack::create_audio_track(
            "microphone",
            RtcAudioSource::Native(audio_source.clone()),
        );
        let max_bitrate = bitrate
            .unwrap_or(rooftop_core::protocol::VOICE_BITRATE_DEFAULT)
            .clamp(
                rooftop_core::protocol::VOICE_BITRATE_MIN,
                rooftop_core::protocol::VOICE_BITRATE_MAX,
            ) as u64;
        let pub_opts = TrackPublishOptions {
            source: TrackSource::Microphone,
            audio_encoding: Some(AudioEncoding { max_bitrate }),
            dtx: false,
            red: true,
            ..Default::default()
        };
        let audio_handle = start_mic_pipeline(Some(audio_source), self.audio_shared.clone());

        match Room::connect(&livekit_url, &token, opts).await {
            Ok((room, events)) => self.start_call(
                channel,
                is_home,
                livekit_url,
                room,
                events,
                mic_track,
                pub_opts,
                audio_handle,
                e2ee_setup,
                mls_required,
            ).await,
            Err(err) => {
                audio_handle.stop_async().await;
                let _ = self.evt_tx.send(MediaEvent::E2eeStateChanged {
                    channel: channel.clone(),
                    is_home,
                    state: VoiceE2eeState::default(),
                });
                rooftop_core::diag::log(format!(
                    "livekit connect failed channel={channel} url={livekit_url}: {err}"
                ));
                let _ = self.evt_tx.send(MediaEvent::ConnectFailed {
                    channel,
                    error: format!("{err}"),
                });
            }
        }
    }

    /// Another call was on: it ends first, and its pictures leave the screen.
    async fn leave_previous(&mut self) {
        if let Some(prev) = self.active.take() {
            let prev_local_id = prev.room.local_participant().identity().0;
            let had_screen = prev.screen_sid.is_some() || prev.screen_handle.is_some();
            let had_cam = prev.cam_sid.is_some() || prev.cam_handle.is_some();
            self.audio_shared
                .mic_track_published
                .store(false, Ordering::Release);
            self.audio_shared.stop_soundbox_tx();
            self.audio_shared.set_soundbox_tx_wake(None);
            prev.shutdown(false).await;
            self.audio_shared.clear_mixer();
            if had_screen {
                let _ = self.evt_tx.send(MediaEvent::VideoStopped {
                    peer_id: prev_local_id.clone(),
                    is_local: true,
                });
            }
            if had_cam {
                let _ = self.evt_tx.send(MediaEvent::CamStopped {
                    peer_id: prev_local_id,
                    is_local: true,
                });
            }
        }
    }

    /// The room is open: listen to it, send the microphone, and keep what the call needs.
    #[allow(clippy::too_many_arguments)]
    async fn start_call(
        &mut self,
        channel: String,
        is_home: bool,
        livekit_url: String,
        room: Room,
        events: mpsc::UnboundedReceiver<RoomEvent>,
        mic_track: LocalAudioTrack,
        pub_opts: TrackPublishOptions,
        audio_handle: AudioEngineHandle,
        e2ee_setup: Option<(String, String, livekit::e2ee::key_provider::KeyProvider)>,
        mls_required: bool,
    ) {
        let room = Arc::new(room);
        self.next_call_gen = self.next_call_gen.wrapping_add(1);
        let call_gen = self.next_call_gen;
        let e2ee_key_index = Arc::new(AtomicI32::new(0));
        let e2ee_ready = Arc::new(tokio::sync::Notify::new());
        let e2ee_requested = e2ee_setup.is_some();
        let e2ee_engine: Option<VoiceE2eeEngine> = e2ee_setup.and_then(|(id, scope, key_provider)| {
            match VoiceE2eeEngine::new(
                channel.clone(),
                is_home,
                id,
                scope,
                key_provider,
                e2ee_key_index.clone(),
                e2ee_ready.clone(),
                self.evt_tx.clone(),
                self.int_tx.clone(),
                call_gen,
                mls_required,
                &room,
            ) {
                Ok(engine) => Some(engine),
                Err(err) => {
                    rooftop_core::diag::log(format!("voice e2ee init failed: {err}"));
                    None
                }
            }
        });
        if e2ee_engine.is_none() && (e2ee_requested || mls_required) {
            // Fail closed: NEVER silently disable SFrame frame encryption into plaintext when E2EE
            // was requested/required and the OpenMLS X-Wing engine failed to initialize.
            rooftop_core::diag::log("voice e2ee init failed; aborting voice connection fail-closed");
            let _ = room.close().await;
            audio_handle.stop_async().await;
            let _ = self.evt_tx.send(MediaEvent::E2eeStateChanged {
                channel: channel.clone(),
                is_home,
                state: VoiceE2eeState::default(),
            });
            let _ = self.evt_tx.send(MediaEvent::ConnectFailed {
                channel,
                error: "Échec d'initialisation du chiffrement vocal (E2EE).".into(),
            });
            return;
        }
        let has_e2ee = e2ee_engine.is_some();
        let e2ee_already_ready = e2ee_engine.as_ref().is_some_and(|e| e.is_ready());
        let e2ee_shared = Arc::new(Mutex::new(e2ee_engine));
        rooftop_core::diag::log(format!(
            "livekit connected channel={} remote_peers={}",
            channel,
            room.remote_participants().len()
        ));

        // Dispatch remote microphone/watched subscriptions synchronously on the
        // very first tick after connect, before waiting for `event_task` to poll.
        sync_all_room_subscriptions(
            &room,
            &self.current_watched,
            &self.current_hidden_video,
            &self.audio_shared,
            false,
        );

        let _ = self.evt_tx.send(MediaEvent::Connected {
            channel: channel.clone(),
        });

        let (frame_tx, mut frame_rx) = mpsc::channel::<DecodedVideoFrame>(4);
        let evt_frame = self.evt_tx.clone();
        let frame_forward = tokio::spawn(async move {
            while let Some(frame) = frame_rx.recv().await {
                if frame.is_camera {
                    let _ = evt_frame.send(MediaEvent::CamFrame(frame));
                } else {
                    let _ = evt_frame.send(MediaEvent::VideoFrame(frame));
                }
            }
        });

        let server_muted = Arc::new(AtomicBool::new(false));
        let local_mute_at_ms = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let mic_pub_slot: Arc<Mutex<Option<LocalTrackPublication>>> = Arc::new(Mutex::new(None));
        let mic_publishing = Arc::new(AtomicBool::new(false));
        let watched_shared = Arc::new(Mutex::new(self.current_watched.clone()));
        let hidden_video_shared = Arc::new(Mutex::new(self.current_hidden_video.clone()));
        let watched_resync = Arc::new(tokio::sync::Notify::new());
        let retry_watch_peer: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let viewer_quality = Arc::new(Mutex::new(HashMap::new()));
        let peers_watching_me = Arc::new(Mutex::new(HashSet::<String>::new()));
        // Spawn event_task and subscribe to all existing remote audio tracks
        // IMMEDIATELY before awaiting local mic publish, so receiving remote
        // voices can never be blocked or dropped if mic publication stalls/fails.
        let pass_while_away = Arc::new(Mutex::new(None));
        let listener = RoomListener {
            pass_while_away: pass_while_away.clone(),
            room: room.clone(),
            e2ee: e2ee_shared.clone(),
            e2ee_key_index: e2ee_key_index.clone(),
            e2ee_ready: e2ee_ready.clone(),
            audio_shared: self.audio_shared.clone(),
            video_stats: self.video_stats.clone(),
            emit_gpui_video: self.emit_gpui_video,
            evt_tx: self.evt_tx.clone(),
            int_tx: self.int_tx.clone(),
            call_gen,
            channel: channel.clone(),
            frame_tx,
            server_muted: server_muted.clone(),
            local_mute_at_ms: local_mute_at_ms.clone(),
            mic_pub: mic_pub_slot.clone(),
            mic_publishing: mic_publishing.clone(),
            mic_track: mic_track.clone(),
            pub_opts: pub_opts.clone(),
            watched: watched_shared.clone(),
            hidden_video: hidden_video_shared.clone(),
            watched_resync: watched_resync.clone(),
            retry_watch_peer: retry_watch_peer.clone(),
            viewer_quality: viewer_quality.clone(),
            peers_watching_me: peers_watching_me.clone(),
            peers: HashMap::new(),
            sub_tasks: HashMap::new(),
            peer_video_sids: HashMap::new(),
            mic_retry_task: None,
            sub_retries: HashMap::new(),
            watched_stalls: HashMap::new(),
            track_sub_failed_alerted: false,
            reconnect_times: std::collections::VecDeque::new(),
            last_reconnect_flap_alert: None,
            health: Default::default(),
            unread: Default::default(),
        };
        let event_task = tokio::spawn(listener.run(events));

        // Publish microphone concurrently after event_task is already running so
        // receiving remote voices never waits on or breaks from local publish.
        // Wait briefly for initial MLS epoch keys before publishing mic so frame 0 leaves encrypted
        // (gracefully falls back after 1.5s on older self-hosted servers without MLS Delivery Service).
        let mic_room = room.clone();
        let mic_e2ee_shared = e2ee_shared.clone();
        let mic_pub_slot_c = mic_pub_slot.clone();
        let mic_publishing_c = mic_publishing.clone();
        let mic_audio_shared = self.audio_shared.clone();
        let mic_local_mute_at_ms = local_mute_at_ms.clone();
        let mic_evt_tx = self.evt_tx.clone();
        let mic_int_tx = self.int_tx.clone();
        let mic_pub_task = tokio::spawn(async move {
            if has_e2ee && !e2ee_already_ready {
                let notified = e2ee_ready.notified();
                let ready_now = mic_e2ee_shared
                    .lock()
                    .as_ref()
                    .is_some_and(|e| e.is_ready());
                if !ready_now {
                    let waited = tokio::time::timeout(Duration::from_millis(1500), notified).await;
                    let saw_mls = mic_e2ee_shared
                        .lock()
                        .as_ref()
                        .is_some_and(|e| e.seen_mls_server());
                    let required_mls = mic_e2ee_shared
                        .lock()
                        .as_ref()
                        .is_some_and(|e| e.is_mls_required());
                    if waited.is_err() && !saw_mls && !required_mls {
                        rooftop_core::diag::log("voice e2ee: legacy pre-MLS server did not advertise or answer MLS within 1.5s; switching honestly to TLS / DTLS while MLS keeps listening");
                        if let Some(engine) = mic_e2ee_shared.lock().as_mut() {
                            engine.enter_legacy_fallback_if_unseen(&mic_room);
                        }
                    } else {
                        // Server requires or speaks MLS: NEVER disable SFrame into plaintext even if
                        // the server drops MLS frames — hold mic publish until initial MLS epoch installs
                        // (bounded at 12s; FrameCryptor stays enabled so zero plaintext audio leaves).
                        let deadline = tokio::time::Instant::now() + Duration::from_secs(12);
                        loop {
                            let notified_next = e2ee_ready.notified();
                            let blocked = mic_e2ee_shared
                                .lock()
                                .as_ref()
                                .is_some_and(|e| e.blocks_plaintext_publish());
                            if !blocked {
                                break;
                            }
                            if tokio::time::timeout_at(deadline, notified_next).await.is_err() {
                                rooftop_core::diag::log("voice e2ee: initial MLS epoch still pending after 12s; keeping SFrame enabled while watchdog retries");
                                break;
                            }
                        }
                    }
                }
            }
            let _ = mic_int_tx.send(InternalMediaEvt::E2eeReady { call_gen });
            try_publish_mic(
                mic_room,
                mic_track,
                pub_opts,
                mic_pub_slot_c,
                mic_publishing_c,
                mic_audio_shared,
                mic_local_mute_at_ms,
                mic_evt_tx,
            )
            .await;
        });

        let int_watch = self.int_tx.clone();
        let e2ee_watch_task = tokio::spawn(async move {
            let mut every = tokio::time::interval(Duration::from_secs(2));
            every.tick().await;
            loop {
                every.tick().await;
                if int_watch
                    .send(InternalMediaEvt::E2eeWatchdogTick { call_gen })
                    .is_err()
                {
                    break;
                }
            }
        });

        let (sbx_wake_tx, mut sbx_wake_rx) = mpsc::unbounded_channel::<bool>();
        self.audio_shared.set_soundbox_tx_wake(Some(sbx_wake_tx));
        let int_sbx = self.int_tx.clone();
        let sbx_wake_task = tokio::spawn(async move {
            while let Some(active) = sbx_wake_rx.recv().await {
                let _ = int_sbx.send(InternalMediaEvt::SoundboxTxActive { call_gen, active });
            }
        });

        self.active = Some(ActiveCall {
            pass_while_away,
            call_gen,
            cam_gen: 0,
            screen_gen: 0,
            #[cfg(target_os = "linux")]
            portal_req_gen: 0,
            channel,
            is_home,
            livekit_url,
            room,
            e2ee: e2ee_shared,
            pending_screen: None,
            pending_camera: None,
            pending_watching: None,
            pending_signals: Vec::new(),
            watched: watched_shared,
            hidden_video: hidden_video_shared,
            watched_resync,
            retry_watch_peer,
            viewer_quality,
            peers_watching_me,
            mic_pub: mic_pub_slot,
            server_muted,
            local_mute_at_ms,
            audio: Some(audio_handle),
            event_task,
            remote_tasks: vec![frame_forward, mic_pub_task, sbx_wake_task, e2ee_watch_task],
            screen_handle: None,
            screen_source: None,
            screen_send: None,
            screen_synthetic: false,
            screen_watcher: None,
            screen_watchdog: None,
            screen_sid: None,
            screen_clip_tap: None,
            screen_audio_handle: None,
            screen_audio_sid: None,
            screen_audio_muted: Arc::new(AtomicBool::new(
                self.audio_shared.share_audio_muted.load(Ordering::Relaxed),
            )),
            cam_handle: None,
            cam_source: None,
            cam_watchdog: None,
            cam_sid: None,
        });
    }

    pub(super) async fn leave(&mut self) {
        self.leave_inner(false).await;
    }

    /// Tears down any active call and awaits `room.close()` up to 500 ms before returning,
    /// ensuring WebRTC/CoreAudio streams are stopped before OS process termination.
    pub(super) async fn leave_and_close_sync(&mut self) {
        self.leave_inner(true).await;
    }

    async fn leave_inner(&mut self, await_close: bool) {
        self.last_e2ee_call = None;
        self.audio_shared
            .mic_track_published
            .store(false, Ordering::Release);
        self.audio_shared.stop_soundbox_tx();
        self.audio_shared.set_soundbox_tx_wake(None);
        self.current_watched.clear();
        self.audio_shared.set_watched_streams(HashSet::new());
        self.video_stats.clear_all_peer_screen_frames();
        self.video_stats.clips.forget_all();
        VideoClips::clear_tracks();
        if let Some(prev) = self.active.take() {
            let channel = prev.channel.clone();
            let is_home = prev.is_home;
            prev.shutdown(await_close).await;
            self.audio_shared.clear_mixer();
            let _ = self.evt_tx.send(MediaEvent::E2eeStateChanged {
                channel: channel.clone(),
                is_home,
                state: VoiceE2eeState::default(),
            });
            let _ = self.evt_tx.send(MediaEvent::Disconnected {
                channel,
                room_deleted: false,
            });
        }
        self.audio_shared.recorder.close_call();
    }

    pub(super) async fn room_disconnected(&mut self, call_gen: u64, room_deleted: bool) {
        if self.active.as_ref().map(|c| c.call_gen) == Some(call_gen) {
            self.audio_shared
                .mic_track_published
                .store(false, Ordering::Release);
            self.audio_shared.stop_soundbox_tx();
            self.audio_shared.set_soundbox_tx_wake(None);
            if let Some(prev) = self.active.take() {
                let channel = prev.channel.clone();
                let is_home = prev.is_home;
                if prev.e2ee.lock().as_ref().is_some_and(|e| e.is_e2ee_locked()) {
                    self.last_e2ee_call = Some((channel.clone(), is_home));
                }
                prev.shutdown(false).await;
                self.current_watched.clear();
                self.audio_shared.set_watched_streams(HashSet::new());
                self.video_stats.clear_all_peer_screen_frames();
                self.audio_shared.clear_mixer();
                let _ = self.evt_tx.send(MediaEvent::E2eeStateChanged {
                    channel: channel.clone(),
                    is_home,
                    state: VoiceE2eeState::default(),
                });
                let _ = self.evt_tx.send(MediaEvent::Disconnected {
                    channel,
                    room_deleted,
                });
            }
        }
    }
}

/// Whose id this was, if it is still sent: that one takes the new id.
fn take_new_id(sent: [&mut Option<TrackSid>; 3], previous: &TrackSid, now: &TrackSid) -> bool {
    for id in sent {
        if id.as_ref() == Some(previous) {
            *id = Some(now.clone());
            return true;
        }
    }
    false
}

impl MediaTask {
    /// After a long cut the camera or the share is back under a new id, the one that stops it from now on.
    /// Stopped meanwhile, it must not stay in the room.
    pub(super) async fn track_republished(
        &mut self,
        call_gen: u64,
        previous: TrackSid,
        now: TrackSid,
    ) {
        let Some(call) = self.active.as_mut().filter(|c| c.call_gen == call_gen) else {
            return;
        };
        let sent = [
            &mut call.screen_sid,
            &mut call.screen_audio_sid,
            &mut call.cam_sid,
        ];
        if !take_new_id(sent, &previous, &now) {
            let _ = call.room.local_participant().unpublish_track(&now).await;
        }
    }
}

impl ActiveCall {
    pub(super) async fn shutdown(mut self, await_close: bool) {
        if let Some(wd) = self.screen_watchdog.take() {
            wd.abort();
        }
        if let Some(watcher) = self.screen_watcher.take() {
            watcher.abort();
        }
        self.screen_source = None;
        self.screen_send = None;
        self.screen_synthetic = false;
        if let Some(handle) = self.screen_handle.take() {
            handle.stop_async().await;
        }
        self.screen_sid = None;
        self.screen_clip_tap = None;
        if let Some(handle) = self.screen_audio_handle.take() {
            handle.stop();
        }
        self.screen_audio_sid = None;
        if let Some(wd) = self.cam_watchdog.take() {
            wd.abort();
        }
        self.cam_source = None;
        if let Some(handle) = self.cam_handle.take() {
            handle.stop_async().await;
        }
        self.cam_sid = None;
        if let Some(audio) = self.audio.take() {
            audio.stop_async().await;
        }
        self.event_task.abort();
        for t in self.remote_tasks.drain(..) {
            t.abort();
        }
        // On normal room leave/switch, detach room.close() so a dead session never blocks Join.
        // On app shutdown (`await_close == true`), await room.close() with a tight cap so WebRTC
        // finishes closing before CoreAudio/process teardown runs.
        let room = self.room;
        if await_close {
            let _ = tokio::time::timeout(std::time::Duration::from_millis(500), room.close()).await;
        } else {
            tokio::spawn(async move {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(2), room.close()).await;
            });
        }
    }

    /// The camera stops, and its picture leaves the room.
    pub(super) async fn stop_camera(&mut self) {
        if let Some(wd) = self.cam_watchdog.take() {
            wd.abort();
        }
        self.cam_source = None;
        if let Some(prev) = self.cam_handle.take() {
            prev.stop_async().await;
        }
        if let Some(sid) = self.cam_sid.take() {
            let _ = self.room.local_participant().unpublish_track(&sid).await;
            super::publish::free_idle_encoders();
        }
    }

    /// The share stops, picture and sound, and leaves the room.
    pub(super) async fn stop_screen(&mut self, video_stats: &VideoStats) {
        if let Some(wd) = self.screen_watchdog.take() {
            wd.abort();
        }
        if let Some(watcher) = self.screen_watcher.take() {
            watcher.abort();
        }
        self.screen_source = None;
        self.screen_send = None;
        self.screen_synthetic = false;
        video_stats.capture_gate.set_active(true);
        if let Some(prev) = self.screen_handle.take() {
            prev.stop_async().await;
        }
        video_stats.source_height.store(0, Ordering::Relaxed);
        if let Some(sid) = self.screen_sid.take() {
            let _ = self.room.local_participant().unpublish_track(&sid).await;
            super::publish::free_idle_encoders();
        }
        self.screen_clip_tap = None;
        if let Some(prev) = self.screen_audio_handle.take() {
            prev.stop();
        }
        if let Some(sid) = self.screen_audio_sid.take() {
            let _ = self.room.local_participant().unpublish_track(&sid).await;
        }
    }
}

/// Longer than several tries of the room to come back (five seconds apart at most), shorter than the app's next pass.
const COMING_BACK: Duration = Duration::from_secs(9);

/// `since`: how long ago a first pass came while the room was coming back.
fn room_is_kept(state: ConnectionState, since: Option<Duration>) -> bool {
    match state {
        ConnectionState::Connected => true,
        ConnectionState::Reconnecting => since.is_none_or(|past| past < COMING_BACK),
        ConnectionState::Disconnected => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(name: &str) -> TrackSid {
        format!("TR_{name}").try_into().unwrap()
    }

    #[test]
    fn what_is_sent_takes_its_new_id_after_a_long_cut() {
        let (mut share, mut sound, mut cam) = (Some(id("share")), Some(id("sound")), None);
        assert!(take_new_id([&mut share, &mut sound, &mut cam], &id("sound"), &id("sound2")));
        assert_eq!((share, sound, cam), (Some(id("share")), Some(id("sound2")), None));
    }

    #[test]
    fn a_share_stopped_during_the_cut_is_nobodys() {
        let (mut share, mut sound, mut cam) = (None, None, Some(id("cam")));
        assert!(!take_new_id([&mut share, &mut sound, &mut cam], &id("share"), &id("share2")));
        assert_eq!((share, sound, cam), (None, None, Some(id("cam"))));
    }

    /// Another call opens: the clip buffer lets the last one go. The same call come back keeps it.
    #[test]
    fn a_clip_never_holds_two_calls() {
        use super::super::{messages::MediaCommand, spawn_media_task};
        use rooftop_audio::{audio::AudioShared, recorder::CallRecorder, sounds::SoundPlayer};
        let recorder = CallRecorder::new(true, 30);
        let shared = AudioShared::new(true, SoundPlayer::new(), recorder.clone());
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        rt.block_on(async {
            let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
            let (evt_tx, mut evt_rx) = mpsc::unbounded_channel();
            spawn_media_task(shared, VideoStats::new(), false, cmd_rx, evt_tx);
            let mut held_after = Vec::new();
            for (channel, is_home, origin, left_before) in [
                ("raid", false, "https://a.example", false),
                ("raid", false, "https://a.example", false),
                ("raid", false, "https://a.example", true),
                ("lya", true, "https://front.example", false),
                ("bob", true, "https://front.example", false),
                ("raid", false, "https://b.example", false),
            ] {
                recorder.push_mixed_blocks(&[], &[0.5; 480]);
                if left_before {
                    let _ = cmd_tx.send(MediaCommand::Leave);
                }
                // An unknown lock on the call: refused before any network or microphone.
                let _ = cmd_tx.send(MediaCommand::Join {
                    channel: channel.into(),
                    is_home,
                    livekit_url: String::new(),
                    token: String::new(),
                    bitrate: None,
                    e2ee_identity: None,
                    e2ee_origin: Some(origin.into()),
                    e2ee_suite: Some("unknown".into()),
                });
                while !matches!(evt_rx.recv().await, Some(MediaEvent::ConnectFailed { .. })) {}
                held_after.push(recorder.snapshot_instant_clip().len());
            }
            assert_eq!(held_after, [0, 480, 0, 0, 0, 0]);
        });
    }

    #[test]
    fn a_new_pass_does_not_cut_a_call_that_is_coming_back() {
        assert!(room_is_kept(ConnectionState::Connected, None));
        assert!(room_is_kept(ConnectionState::Reconnecting, None));
        assert!(room_is_kept(ConnectionState::Reconnecting, Some(Duration::from_secs(5))));
        assert!(!room_is_kept(ConnectionState::Reconnecting, Some(Duration::from_secs(10))), "it does not make it");
        assert!(!room_is_kept(ConnectionState::Disconnected, None));
    }

    #[test]
    fn shutdown_command_acknowledges_cleanly_for_bounded_quit() {
        use super::super::{messages::{MediaCommand, ShutdownAck}, spawn_media_task};
        use rooftop_audio::{audio::AudioShared, recorder::CallRecorder, sounds::SoundPlayer};
        let shared = AudioShared::new(true, SoundPlayer::new(), CallRecorder::new(false, 10));
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let (cmd_tx, cmd_rx) = mpsc::unbounded_channel();
        let (evt_tx, _evt_rx) = mpsc::unbounded_channel();
        let _guard = rt.enter();
        spawn_media_task(shared, VideoStats::new(), false, cmd_rx, evt_tx);
        let ack = ShutdownAck::new();
        assert!(cmd_tx.send(MediaCommand::Shutdown(ack.clone())).is_ok());
        assert!(
            ack.wait_timeout(std::time::Duration::from_secs(2)),
            "MediaCommand::Shutdown must synchronously acknowledge teardown before process exit"
        );
    }
}
