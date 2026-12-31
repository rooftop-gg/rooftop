//! What the call (LiveKit) says, applied each tick: connection, peers, screen shares, cameras, errors.
use crate::ui::*;

impl RooftopApp {
    /// Strictly whether `(channel, is_home)` is the currently displayed active voice call/room
    /// (used for `E2eeStateChanged` UI updates so a previous call can never paint its shield onto a new call).
    pub(in crate::ui) fn mls_matches_active_ui(&self, channel: &str, is_home: bool) -> bool {
        self.active_voice_is_home == is_home
            && self.active_voice_channel.as_deref() == Some(channel)
    }

    /// Whether `(channel, is_home)` matches the logical voice seat OR a still-live LiveKit call
    /// during a refused/aborted room switch so in-flight MLS commits never diverge.
    pub(in crate::ui) fn mls_matches_voice(&self, channel: &str, is_home: bool) -> bool {
        if self.mls_matches_active_ui(channel, is_home) {
            return true;
        }
        self.livekit_channel.as_deref() == Some(channel)
            && if is_home {
                self.active_voice_is_home
            } else {
                !self.active_voice_is_home || self.voice_space.is_some()
            }
    }

    /// Applies what the call (LiveKit) said since the last tick; true when the main window must redraw.
    pub(in crate::ui) fn drain_media_events(&mut self, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        while let Ok(evt) = self.media_evt_rx.try_recv() {
            let mut evt_dirty = true;
            match evt {
                MediaEvent::Connected { channel } => {
                    if !self.on_media_connected(channel, cx) {
                        continue;
                    }
                }
                MediaEvent::MlsOutbound {
                    channel,
                    is_home,
                    op,
                } => {
                    // Forward MLS ops for both the active voice seat and any still-live LiveKit room
                    // during a refused/aborted switch so SFrame epochs never desync.
                    if self.mls_matches_voice(&channel, is_home) {
                        if is_home {
                            let _ = self.home_cmd_tx.send(HomeCommand::SendMls {
                                with: channel,
                                op,
                            });
                        } else {
                            // `NetCommand::SendMls` routes to `Slot::Voice` inside `rooftop-net`,
                            // reaching the parked voice server even while browsing another space.
                            let _ = self.net_cmd_tx.send(NetCommand::SendMls { channel, op });
                        }
                    }
                    evt_dirty = false;
                }
                MediaEvent::E2eeStateChanged {
                    channel,
                    is_home,
                    state,
                } => {
                    let matches_active = self.mls_matches_active_ui(&channel, is_home);
                    if matches_active
                        || (self.active_voice_channel.is_none()
                            && self.livekit_channel.is_none()
                            && state.status == rooftop_core::mls::VoiceE2eeStatus::Off)
                    {
                        self.voice_e2ee = state;
                        self.sync_video_clip_state();
                    } else {
                        evt_dirty = false;
                    }
                }
                MediaEvent::Reconnecting => {
                    self.livekit_connected = false;
                    self.livekit_channel = None;
                    self.livekit_url = None;
                    // Do NOT clear `self.voice_e2ee` during a transient ICE/signal reconnect:
                    // the LiveKit room and OpenMLS group survive reconnect, so wiping the UI state
                    // would falsely hide the shield and show `TLS / DTLS` until the next ratchet.
                    self.tray_idle_telemetry_sent = false;
                    self.media_reconnecting_since.get_or_insert_with(Instant::now);
                    self.push_voice_state();
                    self.sync_overlay(cx);
                }
                MediaEvent::ConnectFailed { channel, error } => {
                    self.on_media_connect_failed(channel, error, cx)
                }
                MediaEvent::Disconnected {
                    channel,
                    room_deleted,
                } => {
                    if !self.on_media_disconnected(channel, room_deleted, cx) {
                        continue;
                    }
                }
                MediaEvent::PeersChanged(peers) => self.on_media_peers_changed(peers, cx),
                MediaEvent::VideoFrame(frame) => {
                    if frame.is_local {
                        self.video_stats.release_local_preview_slot();
                    }
                    let key = if frame.is_local {
                        "self".to_string()
                    } else {
                        frame.peer_id.clone()
                    };
                    if frame.is_local || self.watching_streams.contains(&key) {
                        if !frame.is_local {
                            self.watching_since.remove(&key);
                        }
                        let next_img = frame.image.clone();
                        if let Some(prev) = self.watched_videos.insert(key.clone(), frame) {
                            self.retired_images.push(prev.image);
                        }
                        if let Some((handle, shared)) = self.stream_popouts.get(&key) {
                            shared.lock().frame = Some(next_img);
                            let _ = handle.update(cx, |_, _, cx| cx.notify());
                            // Main window does not render popped-out streams: skip main repaint.
                            evt_dirty = false;
                        }
                    } else {
                        self.retired_images.push(frame.image);
                        evt_dirty = false;
                    }
                }
                MediaEvent::ScreenStarted {
                    from_portal,
                    portal_restore_token,
                    audio,
                    portal_restore_refused,
                    layers,
                    using_hw,
                } => self.on_screen_started(from_portal, portal_restore_token, audio, portal_restore_refused, layers, using_hw, cx),
                MediaEvent::UploadMeasured { kbps, encoder } => {
                    let enc_changed = self.hw_encoder != encoder;
                    self.hw_encoder = encoder;
                    let significant = self.store.last_upload_kbps == 0
                        || kbps.abs_diff(self.store.last_upload_kbps)
                            >= (self.store.last_upload_kbps / 10).max(250);
                    if kbps > 0 && significant {
                        self.store.last_upload_kbps = kbps;
                        self.store.save();
                    } else if !enc_changed {
                        evt_dirty = false;
                    }
                }
                MediaEvent::ConnStats(stats) => {
                    let changed = self.voice_conn_stats.as_ref() != Some(&stats);
                    self.voice_conn_stats = Some(stats);
                    if !changed {
                        evt_dirty = false;
                    }
                }
                MediaEvent::ScreenEncoderFallback { layers, software } => self.on_screen_encoder_fallback(layers, software),
                MediaEvent::ScreenCancelled => self.on_screen_cancelled(),
                MediaEvent::VideoStopped { peer_id, is_local } => self.on_video_stopped(peer_id, is_local),
                MediaEvent::CamFrame(frame) => self.on_cam_frame(frame),
                MediaEvent::CamStopped { peer_id, is_local } => self.on_cam_stopped(peer_id, is_local, cx),
                MediaEvent::CamPreviewFrame(frame) => {
                    if let Some(prev) = self.cam_preview_frame.replace(frame) {
                        self.retired_images.push(prev.image);
                    }
                }
                MediaEvent::CamPreviewStopped => {
                    self.cam_preview_on = false;
                    if let Some(prev) = self.cam_preview_frame.take() {
                        self.retired_images.push(prev.image);
                    }
                }
                MediaEvent::SoundReceived {
                    from_id,
                    from_name,
                    sound,
                    play_audio,
                } => {
                    self.handle_incoming_call_sound(&from_id, Some(&from_name), sound, play_audio);
                }
                MediaEvent::SignalReceived {
                    from_id,
                    from,
                    topic,
                    payload,
                } => self.on_media_signal(from_id, from, topic, payload),
                MediaEvent::PeerWatching { peer_id, watching } => {
                    if watching.is_empty() {
                        self.stream_viewers.remove(&peer_id);
                    } else {
                        self.stream_viewers.insert(peer_id, watching);
                    }
                }
                MediaEvent::LocalMicMutedByServer => {
                    if !self.audio_shared.muted.swap(true, Ordering::Relaxed) {
                        let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
                        self.play_ui_cue("mute");
                    }
                }
                MediaEvent::HealthAlert { tag, detail } => {
                    evt_dirty = false;
                    if !self.store.ephemeral {
                        self.http.report_error_async(tag, detail.clone());
                        self.send_telemetry(tag, detail);
                    }
                }
                MediaEvent::Error(e) => self.on_media_error(e),
            }
            dirty |= evt_dirty;
        }
        dirty
    }

    /// Applies the call's media connecting: mic, shares and streams resumed; false when the connection is stale and dropped.
    fn on_media_connected(&mut self, channel: String, cx: &mut Context<Self>) -> bool {
        // Ignore stale in-flight LiveKit connections if we already left or moved rooms.
        if self.active_voice_channel.as_deref() != Some(channel.as_str()) {
            if self.active_voice_channel.is_none() {
                self.livekit_connected = false;
                self.livekit_channel = None;
                self.livekit_url = None;
                let _ = self.media_cmd_tx.send(MediaCommand::Leave);
            }
            return false;
        }
        let was_reconnecting = self.media_reconnecting_since.is_some();
        // The first connection may be slow enough to count as a new try.
        self.call_counts.reconnections += (was_reconnecting && self.call_counts.is_connected) as u32;
        let connected_ch = channel.clone();
        self.livekit_connected = true;
        self.livekit_channel = Some(channel);
        self.count_call();
        self.media_reconnecting_since = None;
        self.media_next_retry_at = None;
        self.media_retry_attempts = 0;
        self.pending_media_request = false;
        self.media_seat_reclaim_tried = false;
        let eff_muted = self.audio_shared.muted.load(Ordering::Relaxed)
            || self.audio_shared.deafened.load(Ordering::Relaxed);
        let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(eff_muted));
        let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
        let remote_watched: HashSet<String> = self
            .watching_streams
            .iter()
            .filter(|id| id.as_str() != "self")
            .cloned()
            .collect();
        if !remote_watched.is_empty() {
            let now = Instant::now();
            for pid in &remote_watched {
                if !self.watched_videos.contains_key(pid) {
                    self.watching_since.entry(pid.clone()).or_insert(now);
                }
            }
            let _ = self
                .media_cmd_tx
                .send(MediaCommand::SetWatchedStreams(remote_watched));
        }
        self.broadcast_watching_streams();
        if was_reconnecting {
            self.push_voice_state();
            self.play_ui_cue_cat("back", SoundCategory::System);
        } else {
            self.maybe_play_entrance_sound(&connected_ch);
        }
        if self.auto_share_screen && !self.sharing_screen {
            self.auto_share_screen = false;
            self.start_screen_share_target(None, false, "Mon écran".to_string());
        }
        if self.pending_resume_cam {
            self.pending_resume_cam = false;
            if !self.cam_on && self.may_talk_in_current_voice() {
                self.start_camera();
            }
        }
        if !self.pending_resume_watch.is_empty() {
            let watch_ids = std::mem::take(&mut self.pending_resume_watch);
            let focus = self.pending_resume_focus.take();
            let active_ch = self.active_voice_channel.clone();
            for pid in watch_ids {
                let peer_is_live = if self.active_voice_is_home {
                    self.live_peers.iter().any(|p| p.id == pid)
                } else {
                    self.members.get(&pid).is_some_and(|m| {
                        m.voice.as_ref().is_some_and(|v| {
                            v.screen == Some(true)
                                && Some(v.channel.as_str()) == active_ch.as_deref()
                        })
                    })
                };
                if peer_is_live {
                    self.watch_stream(&pid);
                }
            }
            if let Some((peer, mode)) = focus {
                if self.watching_streams.contains(&peer) {
                    self.stream_focus = Some(stream_view::StreamFocus {
                        peer,
                        mode,
                        from_big: false,
                    });
                }
            }
        }
        if let Some((target_srv, target_ch, target_peer, created_at)) = self.pending_preview_watch.take() {
            if created_at.elapsed() <= Duration::from_secs(20)
                && crate::store::same_server_url(&target_srv, &self.active_server_url)
                && self.server_voice_here() == Some(target_ch.as_str())
            {
                self.watch_stream(&target_peer);
            }
        }
        self.sync_overlay(cx);
        true
    }

    /// Schedules another try after the call's media failed to connect.
    fn on_media_connect_failed(&mut self, channel: String, error: String, cx: &mut Context<Self>) {
        // Ignore stale `ConnectFailed` from a superseded/aborted join while another call is still live.
        if should_skip_media_teardown(
            self.livekit_connected,
            self.livekit_channel.as_deref(),
            &channel,
        ) {
            return;
        }
        if self.active_voice_channel.is_none() {
            self.pending_preview_watch = None;
        }
        self.livekit_connected = false;
        self.livekit_channel = None;
        self.livekit_url = None;
        self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
        self.sync_video_clip_state();
        self.tray_idle_telemetry_sent = false;
        self.pending_media_request = false;
        if !self.store.ephemeral && self.media_retry_attempts >= 1 {
            self.http
                .report_error_async("livekit_connect", format!("err={error}"));
        }
        if self.active_voice_channel.is_some() {
            let first_fail = self.media_reconnecting_since.is_none();
            self.media_reconnecting_since.get_or_insert_with(Instant::now);
            let fail_delay = if self.media_retry_attempts == 0 {
                Duration::from_millis(500)
            } else {
                Duration::from_secs(1)
            };
            self.media_next_retry_at = Some(Instant::now() + fail_delay);
            if first_fail {
                let w = Words::new(self.store.lang);
                self.push_toast(format!(
                    "{}…",
                    w.t("Connexion vocale instable, reconnexion", "Voice unstable, reconnecting")
                ));
            }
            self.push_voice_state();
        } else {
            self.push_toast(format!("LiveKit : {error}"));
        }
        self.sync_overlay(cx);
    }

    /// Clears the call's media state after a disconnect and leaves or holds the call; false when another call is already live.
    fn on_media_disconnected(&mut self, channel: String, room_deleted: bool, cx: &mut Context<Self>) -> bool {
        let action = classify_media_disconnect(
            self.active_voice_channel.as_deref(),
            &channel,
            room_deleted,
        );
        // Only skip tearing down media UI state when LiveKit is already connected to
        // a DIFFERENT channel; while switching rooms (before the new room connects),
        // the old room's `Disconnected` must still clear old peers, cams, and shares.
        if should_skip_media_teardown(
            self.livekit_connected,
            self.livekit_channel.as_deref(),
            &channel,
        ) {
            return false;
        }
        self.livekit_connected = false;
        self.livekit_channel = None;
        self.livekit_url = None;
        self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
        self.sync_video_clip_state();
        if self
            .pending_preview_watch
            .as_ref()
            .is_some_and(|(_, ch, _, _)| ch == &channel)
            || self.active_voice_channel.is_none()
        {
            self.pending_preview_watch = None;
        }
        self.tray_idle_telemetry_sent = false;
        self.live_peers.clear();
        self.clear_own_video();
        self.watching_streams.clear();
        self.watching_since.clear();
        self.mark_all_popouts_closed();
        self.stream_viewers.clear();
        self.stream_focus = None;
        self.stage_tile_weights.clear();
        self.stage_row_weights.clear();
        self.stage_split_drag = None;
        self.live_toasts.clear();
        self.known_live_peers.clear();
        self.recording_peers.clear();
        self.pinned_cam_peers.clear();
        for (_, prev) in self.watched_videos.drain() {
            self.retired_images.push(prev.image);
        }
        for (_, prev) in self.peer_cams.drain() {
            self.retired_images.push(prev.image);
        }
        match action {
            MediaDisconnectAction::IgnoreStale => {}
            MediaDisconnectAction::LeaveDeletedRoom => {
                self.leave_deleted_voice_room(&channel, true, cx);
            }
            MediaDisconnectAction::HoldAndReconnect => {
                // Unexpected drop while still logically in a voice call -> hold & re-request MediaPass (HOLD_MS = 120s).
                if self.active_voice_channel.is_some() {
                    self.media_reconnecting_since.get_or_insert_with(Instant::now);
                    self.media_next_retry_at = Some(Instant::now() + Duration::from_millis(200));
                    self.push_voice_state();
                }
            }
        }
        self.sync_overlay(cx);
        true
    }

    /// Applies who is in the call, announcing joins, leaves and screen shares.
    fn on_media_peers_changed(&mut self, peers: Vec<LivePeer>, cx: &mut Context<Self>) {
        let deafened = self.audio_shared.deafened.load(Ordering::Relaxed);
        let old_peer_ids: HashSet<String> =
            self.live_peers.iter().map(|p| p.id.clone()).collect();
        let new_peer_ids: HashSet<&str> =
            peers.iter().map(|p| p.id.as_str()).collect();
        self.stream_viewers
            .retain(|pid, _| new_peer_ids.contains(pid.as_str()));
        let has_new_peer = peers.iter().any(|p| !old_peer_ids.contains(&p.id));
        self.recording_peers
            .retain_present(|id| new_peer_ids.contains(id));
        // Newcomers learn right away that we record.
        if has_new_peer && self.recorder.is_recording() {
            self.announce_recording(true);
        }
        // In DM/group calls, detect peer join/leave from LiveKit peers directly.
        if self.active_voice_is_home && self.active_voice_channel.is_some() {
            let old_ids: HashSet<&str> =
                self.live_peers.iter().map(|p| p.id.as_str()).collect();
            let new_ids: HashSet<&str> =
                peers.iter().map(|p| p.id.as_str()).collect();
            let joined_name = peers
                .iter()
                .find(|p| !old_ids.contains(p.id.as_str()))
                .map(|p| p.name.clone());
            let left_name = self
                .live_peers
                .iter()
                .find(|p| !new_ids.contains(p.id.as_str()))
                .map(|p| p.name.clone());
            if let Some(name) = joined_name {
                if !deafened {
                    self.play_ui_cue_cat("join", SoundCategory::Presence);
                }
                let w = Words::new(self.store.lang);
                self.set_overlay_notice(format!("{name} {}", w.t("a rejoint", "joined")));
            } else if let Some(name) = left_name {
                if !deafened {
                    self.play_ui_cue_cat("leave", SoundCategory::Presence);
                }
                let w = Words::new(self.store.lang);
                self.set_overlay_notice(format!("{name} {}", w.t("est parti", "left")));
            }
        }
        // Detect screen-share start/stop across BOTH DM calls AND server rooms via LiveKit ground truth!
        let now_live: HashSet<String> = peers
            .iter()
            .filter(|p| p.sharing_screen)
            .map(|p| p.id.clone())
            .collect();
        for p in &peers {
            if p.sharing_screen && self.known_live_peers.insert(p.id.clone()) {
                if !deafened {
                    self.play_ui_cue_cat("shareOn", SoundCategory::Presence);
                }
                if !self.watching_streams.contains(&p.id) {
                    self.live_toasts.retain(|(pid, _, _)| pid != &p.id);
                    self.live_toasts.push((
                        p.id.clone(),
                        p.name.clone(),
                        Instant::now() + Duration::from_secs(12),
                    ));
                }
            }
        }
        let stopped: Vec<String> = self
            .known_live_peers
            .iter()
            .filter(|id| !now_live.contains(*id) && !self.announces_screen(id))
            .cloned()
            .collect();
        for sid in stopped {
            self.known_live_peers.remove(&sid);
            self.live_toasts.retain(|(pid, _, _)| pid != &sid);
            if !deafened {
                self.play_ui_cue_cat("shareOff", SoundCategory::Presence);
            }
            if self.watching_streams.contains(&sid) {
                self.unwatch_stream(&sid);
            }
        }
        self.live_peers = peers;
        self.count_call();
        if has_new_peer
            && self.watching_streams.iter().any(|id| id.as_str() != "self")
        {
            self.broadcast_watching_streams();
        }
        self.sync_overlay(cx);
    }

    /// Applies our screen share starting, with its sound and reshare link.
    #[allow(clippy::too_many_arguments)]
    fn on_screen_started(&mut self, from_portal: bool, portal_restore_token: Option<String>, audio: Option<ScreenAudioTarget>, portal_restore_refused: bool, layers: String, using_hw: bool, cx: &mut Context<Self>) {
        self.portal_pick_pending = false;
        self.share_source_confirmed = true;
        let was_hw = self.hw_encoder;
        self.hw_encoder = using_hw;
        self.share_layers = Some(layers);
        if was_hw && !using_hw && self.screen_choice().fps > 30 && self.store.hw_video_encode {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Encodeur matériel indisponible : partage limité à 30 images/s.",
                "Hardware encoder unavailable: share capped at 30 fps.",
            ));
        }
        if from_portal {
            let switching = self.sharing_screen;
            self.sharing_screen = true;
            if let Some(lbl) = self.pending_share_label.take() {
                self.share_label = lbl;
            }
            self.pending_share_audio = None;
            let same_sound = switching && self.share_audio == audio;
            self.share_audio = audio;
            // The token is single use: keep the new one, or forget a spent one.
            self.store.portal_restore_token = portal_restore_token;
            let en = self.store.lang == Lang::En;
            self.store.last_share = self.store.portal_restore_token.as_ref().map(|_| LastShare {
                name: share_source::portal_share_name(self.share_audio.as_ref(), en),
                portal: true,
                sound_app: match &self.share_audio {
                    Some(ScreenAudioTarget::NamedApp { name, .. }) => Some(name.clone()),
                    _ => None,
                },
                ..LastShare::default()
            });
            let was_reshare = self.pending_reshare;
            self.pending_reshare = false;
            let (misses, dropped) = if was_reshare {
                share_source::reshare_misses_after(self.store.portal_restore_misses, portal_restore_refused)
            } else {
                (self.store.portal_restore_misses, false)
            };
            self.store.portal_restore_misses = misses;
            if was_reshare {
                crate::diag::log(format!("reshare: restored={} misses={misses}", !portal_restore_refused));
            }
            if dropped {
                // Twice in a row the system asked again: the link goes, said once.
                self.push_toast(if en {
                    "Your system asks again each time: « Reshare » is removed."
                } else {
                    "Ton système redemande à chaque fois : « Repartager » est retiré."
                });
            }
            self.store.save();
            self.share_target_id = None;
            self.share_use_portal = true;
            self.watching_streams.insert("self".to_string());
            self.push_voice_state();
            self.sync_overlay(cx);
            self.play_ui_cue(if switching { "shareSwitch" } else { "shareOn" });
            // No sound guessed: the picture is live and silent, the tile asks « Quel son ? ».
            self.share_sound_ask =
                std::mem::take(&mut self.pending_share_sound_ask) && self.share_audio.is_none();
            if self.share_sound_ask {
                self.refresh_pipewire_audio_apps();
            } else if let (false, Some(ScreenAudioTarget::NamedApp { name, .. })) =
                (same_sound, &self.share_audio)
            {
                let msg = if self.store.lang == Lang::En {
                    format!("Sharing audio from {name}")
                } else {
                    format!("Son du partage : {name}")
                };
                self.push_toast(msg);
            }
            if std::mem::take(&mut self.pending_quality_restart) {
                self.apply_quality_to_share();
            }
        } else {
            self.pending_share_label = None;
            self.pending_share_audio = None;
            self.pending_share_sound_ask = false;
            // Viewers learn the layers it really goes out in.
            self.push_voice_state();
        }
    }

    /// Says our screen share moved to software encoding.
    fn on_screen_encoder_fallback(&mut self, layers: String, software: bool) {
        self.share_layers = Some(layers);
        if self.sharing_screen {
            self.push_voice_state();
        }
        // The graphics card still encodes, at the size and frame rate asked for: nothing to say.
        if !software {
            return;
        }
        self.hw_encoder = false;
        self.push_toast(if self.store.lang == Lang::En {
            "Hardware encoder failed: switched to software encoding."
        } else {
            "Encodeur matériel indisponible : bascule en encodage logiciel."
        });
    }

    /// Forgets a screen share whose picker was closed.
    fn on_screen_cancelled(&mut self) {
        // A « Repartager » that ends in the picker, closed: the system asked again.
        if std::mem::take(&mut self.pending_reshare) {
            let (misses, dropped) = share_source::reshare_misses_after(self.store.portal_restore_misses, true);
            self.store.portal_restore_misses = misses;
            self.store.save();
            crate::diag::log(format!("reshare: picker closed, misses={misses}"));
            if dropped {
                self.push_toast(if self.store.lang == Lang::En {
                    "Your system asks again each time: « Reshare » is removed."
                } else {
                    "Ton système redemande à chaque fois : « Repartager » est retiré."
                });
            }
        }
        self.portal_pick_pending = false;
        self.pending_quality_restart = false;
        if self.sharing_screen {
            // Cancelled switch/restart while an older share is still live: restore live frame height ownership.
            self.share_source_confirmed = true;
        } else {
            self.active_share_source_height = 0;
            self.share_source_confirmed = false;
        }
        self.pending_share_label = None;
        self.pending_share_audio = None;
        self.pending_share_sound_ask = false;
    }

    /// Clears a screen share that stopped, ours or a peer's.
    fn on_video_stopped(&mut self, peer_id: String, is_local: bool) {
        if is_local {
            let was_sharing = self.sharing_screen;
            self.sharing_screen = false;
            self.active_share_source_height = 0;
            self.share_source_confirmed = false;
            self.video_stats.source_height.store(0, Ordering::Relaxed);
            self.video_stats.reset_local_preview_pending();
            self.share_label.clear();
            self.share_target_id = None;
            self.share_use_portal = false;
            self.portal_pick_pending = false;
            self.pending_quality_restart = false;
            self.pending_share_label = None;
            self.pending_share_audio = None;
            self.share_audio = None;
            self.pending_share_sound_ask = false;
            self.share_sound_ask = false;
            self.watching_streams.remove("self");
            self.mark_popout_closed("self");
            stream_view::forget_peer(&mut self.stream_focus, "self");
            if let Some(prev) = self.watched_videos.remove("self") {
                self.retired_images.push(prev.image);
            }
            if was_sharing {
                self.push_voice_state();
            }
        } else if !self.announces_screen(&peer_id) {
            self.mark_popout_closed(&peer_id);
            stream_view::forget_peer(&mut self.stream_focus, &peer_id);
            if let Some(prev) = self.watched_videos.remove(&peer_id) {
                self.retired_images.push(prev.image);
            }
            if self.watching_streams.contains(&peer_id) {
                self.watching_since.insert(peer_id, Instant::now());
            }
        } else if self.watching_streams.contains(&peer_id) {
            // Streamer restarted or switched quality: arm stall timer so a stuck restart still
            // surfaces the Retry button after 8 s if no replacement frame arrives.
            self.watching_since.insert(peer_id, Instant::now());
        }
        // Still announced: the streamer restarts its share (a new quality), the last
        // picture and the full view stay until the new one comes.
    }

    /// Keeps a camera's newest frame, ours or a peer's.
    fn on_cam_frame(&mut self, frame: DecodedVideoFrame) {
        if frame.is_local {
            if let Some(prev) = self.local_cam_frame.replace(frame) {
                self.retired_images.push(prev.image);
            }
        } else {
            let pid = frame.peer_id.clone();
            if let Some(prev) = self.peer_cams.insert(pid, frame) {
                self.retired_images.push(prev.image);
            }
        }
    }

    /// Clears a camera that stopped, ours or a peer's.
    fn on_cam_stopped(&mut self, peer_id: String, is_local: bool, cx: &mut Context<Self>) {
        if is_local {
            self.cam_on = false;
            self.unpin_cam("self");
            if let Some(prev) = self.local_cam_frame.take() {
                self.retired_images.push(prev.image);
            }
            self.push_voice_state();
            self.sync_overlay(cx);
        } else {
            self.unpin_cam(&peer_id);
            if let Some(prev) = self.peer_cams.remove(&peer_id) {
                self.retired_images.push(prev.image);
            }
        }
    }

    /// Announces a peer starting to record the call.
    fn on_media_signal(&mut self, from_id: String, from: String, topic: String, payload: serde_json::Value) {
        if topic == crate::recorder::REC_TOPIC {
            if let Some((on, name)) = crate::recorder::parse_rec_signal(&payload) {
                let name = name.unwrap_or(from);
                if self
                    .recording_peers
                    .on_signal(&from_id, &name, on, Instant::now())
                {
                    let w = Words::new(self.store.lang);
                    self.push_toast(format!(
                        "{name} {}",
                        w.t("enregistre la session", "is recording the session")
                    ));
                }
            }
        }
    }

    /// Reports a call media error worth fixing and shows it.
    fn on_media_error(&mut self, e: String) {
        let noise = e.contains("Rejoins d'abord un salon vocal")
            || e.contains("Partage terminé (fenêtre fermée)")
            || (e.contains("target=window") && e.contains("Partage d'écran interrompu"))
            || e.contains("NOT_ALLOWED")
            || e.contains("no permission to publish");
        if !self.store.ephemeral && !noise {
            let tag = if e.contains("Échec partage d'écran")
                || e.contains("Échec changement son du partage")
                || e.contains("Échec publication son du partage")
            {
                Some("stream_publish")
            } else if e.contains("Flux PipeWire interrompu")
                || e.contains("Erreur capture Wayland")
                || e.contains("Flux vidéo Wayland interrompu")
                || e.contains("Portail Wayland indisponible")
                || e.contains("Partage d'écran interrompu")
                || e.contains("Impossible de capturer l'écran")
                || e.contains("outils PipeWire")
            {
                Some("stream_capture")
            } else if e.contains("Échec publication")
                || e.contains("LiveKit")
                || e.contains("Échec caméra")
            {
                Some("livekit_media")
            } else {
                None
            };
            if let Some(tag) = tag {
                self.http.report_error_async(tag, e.clone());
            }
        }
        if e.contains("outils PipeWire") {
            let w = Words::new(self.store.lang);
            return self.push_toast(w.t(
                "Le partage continue sans son : installe les outils PipeWire (paquet pipewire-bin, pipewire-audio ou pipewire-utils).",
                "The share goes on without sound: install the PipeWire tools (package pipewire-bin, pipewire-audio or pipewire-utils).",
            ).to_string());
        }
        self.push_toast(e);
    }
}
