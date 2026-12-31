//! Joining and leaving voice, calls in DMs, my voice state, mute and deafen.
use crate::rate::{CallKind, EndedCall};
use crate::ui::*;

impl RooftopApp {
    pub(in crate::ui) fn dismiss_call_alert(&mut self, with: &str) {
        os_shell::dismiss_desktop_notifications(&[format!("call:{with}")]);
        self.pending_user_attention = None;
        self.pending_cancel_attention = true;
    }

    pub(in crate::ui) fn clear_incoming_ring(&mut self) {
        if let Some(r) = self.incoming_ring.take() {
            self.dismiss_call_alert(&r.with);
        }
    }

    pub fn join_voice(&mut self, channel_id: &str) {
        self.join_voice_with_cue(channel_id, "enter");
    }

    /// Joins a voice room one clicked, leaving the one we are in.
    pub fn request_join_voice(&mut self, channel_id: &str) {
        if !self.channels.iter().any(|c| c.id == channel_id && c.kind == "voice") {
            return;
        }
        self.join_voice(channel_id);
    }

    pub fn join_voice_with_cue(&mut self, channel_id: &str, cue: &str) {
        if self
            .channels
            .iter()
            .any(|c| c.id == channel_id && c.kind != "voice")
        {
            return;
        }
        self.dismiss_search_for_voice();
        self.leave_settings_if_needed();
        self.left_tab = LeftTab::Rooms;
        self.rejoin_prompt = None;
        // Idempotent: clicking an already-active voice room simply brings its view forward without
        // resetting watched streams, re-sending voice join, or replaying the enter cue.
        // If LiveKit is currently disconnected/reconnecting, heal from `livekit_channel` or request a fresh pass.
        if self.server_voice_here() == Some(channel_id) {
            self.active_view = ActiveView::Room {
                channel_id: channel_id.to_string(),
                read_only: false,
            };
            self.auto_focus_chat = Some(At::Main);
            let restored_up = self.restore_or_pin_room_chat_scroll(channel_id);
            if restored_up {
                self.clear_room_unread_in_place(channel_id);
            } else {
                self.clear_room_unread(channel_id);
            }
            self.ensure_room_history(channel_id);
            if !self.livekit_connected {
                if self.livekit_channel.as_deref() == Some(channel_id) {
                    self.livekit_connected = true;
                } else {
                    self.send_voice_state(false);
                    self.request_voice_media(channel_id);
                }
            }
            return;
        }
        self.end_recording_with_call();
        self.note_call_ended();
        // The call we leave by joining this one, offered back for 8 s (no « Es-tu sûr ? »).
        self.voice_switch_back = self
            .voice_spot()
            .filter(|prev| prev.channel != channel_id)
            .map(|prev| (prev, Instant::now() + Duration::from_secs(8)));
        // One call at a time: the call in another space ends before this one starts.
        let keep_preview = self.pending_preview_watch.take().filter(|(srv, ch, _, at)| {
            crate::store::same_server_url(srv, &self.active_server_url)
                && ch == channel_id
                && at.elapsed() <= Duration::from_secs(20)
        });
        if self.voice_space.is_some() {
            self.leave_voice_with_cue(false);
        }
        self.pending_preview_watch = keep_preview;
        // One call at a time: leaving an active DM call before entering a server voice room.
        if self.active_voice_is_home && self.active_voice_channel.is_some() {
            let _ = self.home_cmd_tx.send(HomeCommand::Voice {
                with: None,
                muted: false,
                deafened: false,
                cam: false,
                screen: false,
                layers: None,
                no_clips: false,
                recording: false,
                resume: false,
            });
            self.audio_shared.stop_soundbox_tx();
            self.sounds.stop_soundbox();
            self.active_soundbox_key = None;
            self.last_calling_tick = None;
            let _ = self.media_cmd_tx.send(MediaCommand::Leave);
            self.clear_own_video();
            self.livekit_connected = false;
            self.livekit_channel = None;
            self.livekit_url = None;
            self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
        } else if !self.active_voice_is_home
            && self.active_voice_channel.is_some()
            && self.active_voice_channel.as_deref() != Some(channel_id)
        {
            // Switching between two voice rooms on the same server: tear down the previous
            // LiveKit room cleanly right away so a quick switch back cannot falsely see stale
            // `livekit_channel == Some(prev)` and skip the fresh MediaPass (reconnect loop bug).
            self.audio_shared.stop_soundbox_tx();
            self.sounds.stop_soundbox();
            self.active_soundbox_key = None;
            let _ = self.media_cmd_tx.send(MediaCommand::Leave);
            self.clear_own_video();
            self.livekit_connected = false;
            self.livekit_channel = None;
            self.livekit_url = None;
            self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
        } else if !self.active_voice_is_home
            && self.active_voice_channel.as_deref() != Some(channel_id)
        {
            self.livekit_connected = false;
            self.livekit_channel = None;
            self.livekit_url = None;
            self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
        }
        self.pending_resume_cam = false;
        self.pending_resume_watch.clear();
        self.pending_resume_focus = None;
        self.active_voice_is_home = false;
        if self.active_voice_channel.as_deref() != Some(channel_id) {
            self.start_call_counts();
            if self
                .invite_funnel_voice
                .as_deref()
                .is_some_and(|expected| crate::store::same_server_url(expected, &self.active_server_url))
            {
                self.invite_funnel_voice = None;
                self.send_telemetry("ux_invite_funnel", "joined_voice".to_string());
            }
            self.voice_started_epoch_ms = Some(crate::format::now_epoch_ms());
            self.voice_reconnect_quiet = None;
            self.pending_entrance_sound_channel = Some(channel_id.to_string());
        }
        self.active_voice_channel = Some(channel_id.to_string());
        // Muted by a mod, paused there, or room configured as mute-on-join (Music / Watch room).
        let mute_on_join = self
            .channels
            .iter()
            .any(|c| c.id == channel_id && c.mute_on_join == Some(true));
        let is_srv_deaf = self.room_deafened.contains(channel_id);
        self.audio_shared.server_deafened.store(is_srv_deaf, Ordering::Relaxed);
        if is_srv_deaf || self.room_muted.contains(channel_id) || self.my_pause_left(channel_id).is_some() || mute_on_join {
            let was_muted = self.audio_shared.muted.swap(true, Ordering::Relaxed);
            let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
            if mute_on_join && !was_muted {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Salon écoute : micro coupé à l'entrée (réactive-le quand tu veux).",
                    "Listening room: mic muted on join (unmute anytime).",
                ));
            }
        }
        crate::diag::log(format!("voice join room={channel_id} muted={}", self.audio_shared.muted.load(Ordering::Relaxed)));
        self.watching_streams.clear();
        self.watching_since.clear();
        self.mark_all_popouts_closed();
        self.stream_viewers.clear();
        for (_, prev) in self.watched_videos.drain() {
            self.retired_images.push(prev.image);
        }
        self.stream_focus = None;
        self.stage_tile_weights.clear();
        self.stage_row_weights.clear();
        self.stage_split_drag = None;
        self.live_toasts.clear();
        self.known_live_peers.clear();
        let _ = self
            .media_cmd_tx
            .send(MediaCommand::SetWatchedStreams(HashSet::new()));
        self.audio_shared.clear_mic_suggestion();
        self.audio_shared.dismissed_inputs.lock().clear();
        self.last_mic_suggestion = None;
        self.mic_switch_undo = None;
        self.active_sound_cues.clear();
        self.active_view = ActiveView::Room {
            channel_id: channel_id.to_string(),
            read_only: false,
        };
        self.record_recent_room(channel_id);
        self.auto_focus_chat = Some(At::Main);
        let restored_up = self.restore_or_pin_room_chat_scroll(channel_id);
        if restored_up {
            self.clear_room_unread_in_place(channel_id);
        } else {
            self.clear_room_unread(channel_id);
        }
        if let Some(text_ch) = self.text_channel_for_room(channel_id) {
            if self.is_scope_translate_on(false, &text_ch) {
                self.backfill_scope_translations(false, &text_ch);
            }
            self.send_room_history(text_ch, None);
        }
        if !self.may_talk_in_room(channel_id) {
            self.audio_shared.muted.store(true, Ordering::Relaxed);
            let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
            if self.cam_on {
                self.stop_camera();
            }
            if self.sharing_screen {
                self.stop_screen_share();
            }
        }
        self.media_reconnecting_since = None;
        self.media_next_retry_at = if self.livekit_connected {
            None
        } else {
            Some(Instant::now() + Duration::from_secs(3))
        };
        self.media_retry_attempts = 0;
        self.pending_media_request = false;
        self.media_seat_reclaim_tried = false;
        self.send_voice_state(true);
        self.sync_video_clip_state();
        self.play_ui_cue(cue);
        if self.livekit_connected && self.livekit_channel.as_deref() == Some(channel_id) {
            self.maybe_play_entrance_sound(channel_id);
        }
        // « Ton salon habituel », offered back on the home when nobody talks.
        if let Some(spot) = self.voice_spot() {
            self.store.usual_room = Some(crate::store::UsualRoom {
                url: spot.url,
                channel: spot.channel,
                label: spot.label,
            });
            self.store.save();
        }
    }

    pub fn start_dm_call(&mut self, with: &str) {
        self.leave_settings_if_needed();
        self.rejoin_prompt = None;
        if self.active_voice_is_home && self.active_voice_channel.as_deref() == Some(with) {
            self.active_view = ActiveView::Dm { with: with.to_string() };
            self.switch_dm_info_scroll(with);
            let conv = self.chat_conv_key(true, with);
            self.restore_or_pin_chat_scroll(&conv);
            if !self.livekit_connected {
                if self.livekit_channel.as_deref() == Some(with) {
                    self.livekit_connected = true;
                    let _ = self.media_cmd_tx.send(MediaCommand::SyncE2eeState);
                } else {
                    self.request_voice_media(with);
                }
            }
            return;
        }
        self.end_recording_with_call();
        self.note_call_ended();
        // One call at a time: leaving any active server voice room before entering a DM/group call.
        if !self.active_voice_is_home && self.active_voice_channel.is_some() {
            let _ = self.net_cmd_tx.send(NetCommand::Voice(None));
            self.drop_voice_space();
            let _ = self.media_cmd_tx.send(MediaCommand::Leave);
            self.clear_own_video();
            self.livekit_connected = false;
            self.livekit_channel = None;
            self.livekit_url = None;
            self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
        } else if self.active_voice_is_home && self.active_voice_channel.as_deref() != Some(with) {
            let keeping_live = self.livekit_channel.as_deref() == Some(with);
            self.livekit_connected = keeping_live;
            if keeping_live {
                let _ = self.media_cmd_tx.send(MediaCommand::SyncE2eeState);
            } else {
                // The last call goes silent now, not once the next one is open.
                let _ = self.media_cmd_tx.send(MediaCommand::Leave);
                self.clear_own_video();
                self.livekit_channel = None;
                self.livekit_url = None;
                self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
            }
        }
        self.pending_resume_cam = false;
        self.pending_resume_watch.clear();
        self.pending_resume_focus = None;
        self.active_voice_is_home = true;
        // A server's deafen stops at its room. The mic stays as it is, like the browser: who cut it is not kept.
        self.audio_shared.server_deafened.store(false, Ordering::Relaxed);
        if self.active_voice_channel.as_deref() != Some(with) {
            self.start_call_counts();
            self.voice_started_epoch_ms = Some(crate::format::now_epoch_ms());
        }
        self.active_voice_channel = Some(with.to_string());
        self.count_call();
        crate::diag::log(format!("voice join dm={with} muted={}", self.audio_shared.muted.load(Ordering::Relaxed)));
        self.watching_streams.clear();
        self.watching_since.clear();
        self.mark_all_popouts_closed();
        self.stream_viewers.clear();
        for (_, prev) in self.watched_videos.drain() {
            self.retired_images.push(prev.image);
        }
        self.stream_focus = None;
        self.stage_tile_weights.clear();
        self.stage_row_weights.clear();
        self.stage_split_drag = None;
        self.live_toasts.clear();
        self.known_live_peers.clear();
        let _ = self
            .media_cmd_tx
            .send(MediaCommand::SetWatchedStreams(HashSet::new()));
        self.audio_shared.clear_mic_suggestion();
        self.audio_shared.dismissed_inputs.lock().clear();
        self.last_mic_suggestion = None;
        self.mic_switch_undo = None;
        self.active_sound_cues.clear();
        self.active_view = ActiveView::Dm { with: with.to_string() };
        self.switch_dm_info_scroll(with);
        let conv = self.chat_conv_key(true, with);
        self.restore_or_pin_chat_scroll(&conv);
        self.send_dm_history(with.to_string(), None);
        let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(with.to_string()));
        let _ = self.home_cmd_tx.send(HomeCommand::Voice {
            with: Some(with.to_string()),
            muted: self.audio_shared.muted.load(Ordering::Relaxed),
            deafened: self.audio_shared.deafened.load(Ordering::Relaxed),
            cam: false,
            screen: self.sharing_screen,
            layers: self.sharing_screen.then(|| self.share_layers.clone()).flatten(),
            no_clips: !self.store.allow_voice_in_clips,
            recording: self.recorder.is_recording(),
            resume: false,
        });
        self.media_reconnecting_since = None;
        self.media_next_retry_at = if self.livekit_connected {
            None
        } else {
            Some(Instant::now() + Duration::from_secs(3))
        };
        self.media_retry_attempts = 0;
        self.pending_media_request = false;
        self.media_seat_reclaim_tried = false;
        self.last_calling_tick = Some(Instant::now());
        self.sync_video_clip_state();
        self.play_ui_cue("calling");
    }

    /// Our screen share and camera ended with the call they were in: said before the next call is told what we show.
    pub(in crate::ui) fn clear_own_video(&mut self) {
        self.sharing_screen = false;
        self.active_share_source_height = 0;
        self.share_source_confirmed = false;
        self.share_label.clear();
        self.share_target_id = None;
        self.share_use_portal = false;
        self.portal_pick_pending = false;
        self.pending_share_label = None;
        self.cam_on = false;
        self.unpin_cam("self");
        if let Some(prev) = self.local_cam_frame.take() {
            self.retired_images.push(prev.image);
        }
    }

    pub fn accept_dm_call(&mut self, with: &str) {
        self.incoming_ring = None;
        self.dismiss_call_alert(with);
        self.start_dm_call(with);
    }

    pub fn decline_dm_call(&mut self, with: &str) {
        self.incoming_ring = None;
        self.dismiss_call_alert(with);
        let _ = self.home_cmd_tx.send(HomeCommand::DeclineCall(with.to_string()));
    }

    pub fn ring_dm_call(&mut self, with: &str) {
        let _ = self.home_cmd_tx.send(HomeCommand::RingCall {
            with: with.to_string(),
            target: None,
        });
    }

    fn start_call_counts(&mut self) {
        self.voice_started_at = Some(Instant::now());
        self.call_counts = Default::default();
    }

    /// Our call's sound goes through, or who is in it changed.
    pub(in crate::ui) fn count_call(&mut self) {
        // The people of the call before are still there until the next one connects.
        if self.livekit_connected && self.livekit_channel == self.active_voice_channel {
            self.call_counts.is_connected = true;
            self.call_counts.people_max = self.call_counts.people_max.max(self.live_peers.len() + 1);
        }
    }

    /// The call we are in, as it is now.
    pub(in crate::ui) fn call_so_far(&self) -> Option<EndedCall> {
        let (channel, since) = (self.active_voice_channel.as_deref()?, self.voice_started_at?);
        Some(EndedCall {
            room: self.active_voice_label(),
            kind: match self.active_voice_is_home {
                true if is_group_id(channel) => CallKind::Group,
                true => CallKind::Private,
                false => CallKind::Room,
            },
            lasted: since.elapsed(),
            counts: self.call_counts,
            is_muted: self.audio_shared.muted.load(Ordering::Relaxed),
            errors: crate::diag::errors_since(since, Instant::now()),
        })
    }

    /// Kept for the card, whatever ends the call: hanging up, or going to another one.
    fn note_call_ended(&mut self) {
        if let Some(call) = self.call_so_far() {
            self.last_call = Some(call);
        }
        self.voice_started_at = None;
    }

    pub fn leave_voice(&mut self) {
        self.leave_voice_with_cue(true);
    }

    /// Like the browser: a recording ends with its call, saved. Said while the call is still ours: its name, its
    /// people, and the room told that nobody records any more are those of the call we leave.
    pub(in crate::ui) fn end_recording_with_call(&mut self) {
        self.stop_recording();
        self.recording_peers.clear();
    }

    pub(in crate::ui) fn leave_voice_with_cue(&mut self, cue: bool) {
        self.end_recording_with_call();
        self.note_call_ended();
        self.voice_started_epoch_ms = None;
        let was_home = self.active_voice_is_home;
        let was_elsewhere = self.voice_space.is_some();
        let was_in = self.active_voice_channel.take().is_some();
        self.pending_preview_watch = None;
        self.pending_entrance_sound_channel = None;
        self.voice_conn_stats = None;
        self.audio_shared.server_deafened.store(false, Ordering::Relaxed);
        self.watch_joined.clear();
        crate::ui::stream_view::forget_peer(&mut self.stream_focus, crate::watch::WATCH_STREAM_KEY);
        let mut save_store = false;
        {
            let mut sel = self.audio_shared.selected_input.lock();
            let cur_gen = self.audio_shared.input_device_gen.load(Ordering::Acquire);
            *self.audio_shared.pending_suggestion_switch.lock() = None;
            if let Some((res_gen, Ok((confirmed, _prev)))) =
                self.audio_shared.mic_switch_result.lock().take()
            {
                if res_gen == cur_gen {
                    self.store.input_device = confirmed;
                    save_store = true;
                }
            }
            *sel = self.store.input_device.clone();
            self.audio_shared
                .input_device_gen
                .fetch_add(1, Ordering::Release);
        }
        if save_store {
            self.store.save();
        }
        *self.audio_shared.active_mic_name.lock() = None;
        self.audio_shared.clear_mic_suggestion();
        self.audio_shared.dismissed_inputs.lock().clear();
        self.last_mic_suggestion = None;
        self.mic_switch_undo = None;
        self.active_sound_cues.clear();
        self.sharing_screen = false;
        self.share_label.clear();
        self.share_target_id = None;
        self.share_use_portal = false;
        self.portal_pick_pending = false;
        self.pending_share_label = None;
        self.watching_streams.clear();
        self.watching_since.clear();
        self.mark_all_popouts_closed();
        self.stream_viewers.clear();
        for (_, prev) in self.watched_videos.drain() {
            self.retired_images.push(prev.image);
        }
        self.stream_focus = None;
        self.stage_tile_weights.clear();
        self.stage_row_weights.clear();
        self.stage_split_drag = None;
        self.live_toasts.clear();
        self.known_live_peers.clear();
        self.audio_shared.stop_soundbox_tx();
        self.sounds.stop_soundbox();
        self.active_soundbox_key = None;
        self.last_calling_tick = None;
        self.was_offline_in_voice = false;
        self.voice_reconnect_quiet = None;
        let _ = self
            .media_cmd_tx
            .send(MediaCommand::SetWatchedStreams(HashSet::new()));
        self.cam_on = false;
        self.pinned_cam_peers.clear();
        if let Some(prev) = self.local_cam_frame.take() {
            self.retired_images.push(prev.image);
        }
        for (_, prev) in self.peer_cams.drain() {
            self.retired_images.push(prev.image);
        }
        self.livekit_connected = false;
        self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
        self.pending_resume_cam = false;
        self.pending_resume_watch.clear();
        self.pending_resume_focus = None;
        self.livekit_channel = None;
        self.livekit_url = None;
        self.media_reconnecting_since = None;
        self.media_next_retry_at = None;
        self.media_retry_attempts = 0;
        self.pending_media_request = false;
        self.media_seat_reclaim_tried = false;
        self.active_voice_is_home = false;
        self.sync_video_clip_state();
        if was_home {
            let _ = self.home_cmd_tx.send(HomeCommand::Voice {
                with: None,
                muted: false,
                deafened: false,
                cam: false,
                screen: false,
                layers: None,
                no_clips: false,
                recording: false,
                resume: false,
            });
        } else {
            // To the kept connection when the call is in another space than the one we look at.
            let _ = self.net_cmd_tx.send(NetCommand::Voice(None));
            self.drop_voice_space();
        }
        let _ = self.media_cmd_tx.send(MediaCommand::Leave);
        // Re-check fresh manifest once the call ends so Deferred updates never fetch a stale build
        // and any already-staged Ready update supersedes straight to the latest release.
        if matches!(
            self.update_status,
            UpdateStatus::Deferred { .. } | UpdateStatus::Ready { .. }
        ) {
            self.check_for_updates_mode(UpdateCheckKind::PostCall);
        }
        if was_in {
            if cue {
                self.play_ui_cue(if was_home { "hangup" } else { "out" });
            }
            // Stay inside persistent room in out-of-voice mode instead of returning to Hall.
            // (The room on screen is another space's when the call was elsewhere: it stays as it is.
            //  A room missing from `self.channels` was deleted, so never leave its view/composer active.)
            let viewing_same_space = !was_elsewhere && !self.in_parked_voice_event;
            let (next_view, clear_last) = resolve_view_after_leave_voice(
                self.active_view.clone(),
                &self.channels,
                viewing_same_space,
            );
            if clear_last {
                self.last_room = None;
            }
            self.active_view = next_view;
        }
    }

    /// Exit voice cleanly when the active voice room disappeared (deleted/expired).
    /// Resets `active_view` to Home if the displayed view pointed at the deleted room,
    /// without touching another space's view when handling a parked `voice_space`.
    pub(in crate::ui) fn leave_deleted_voice_room(
        &mut self,
        channel: &str,
        notify_toast: bool,
        cx: &mut Context<Self>,
    ) {
        let was_home = self.active_voice_is_home;
        let in_viewed_space = !was_home && self.voice_space.is_none() && !self.in_parked_voice_event;
        if !was_home {
            let url = self
                .voice_space
                .as_ref()
                .map(|v| v.url.clone())
                .unwrap_or_else(|| self.active_server_url.clone());
            self.clear_stale_usual_room(&url, channel);
        }
        self.leave_voice_with_cue(false);
        if in_viewed_space
            && matches!(
                &self.active_view,
                ActiveView::Room { channel_id, .. } if channel_id == channel
            )
        {
            self.last_room = None;
            let (next_view, next_room) =
                resolve_view_after_channel_deleted(&[], &self.channels, channel);
            if let Some(next_id) = next_room {
                self.peek_room(&next_id);
            } else {
                self.active_view = next_view;
            }
        }
        self.play_ui_cue(if was_home { "hangup" } else { "cut" });
        if notify_toast && !was_home {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Ce salon a été supprimé", "This room was deleted"));
        }
        self.sync_overlay(cx);
    }

    pub(in crate::ui) fn request_voice_media(&mut self, channel: &str) {
        self.pending_media_request = true;
        if self.active_voice_is_home {
            let _ = self
                .home_cmd_tx
                .send(HomeCommand::RequestMedia(channel.to_string()));
        } else {
            let _ = self.net_cmd_tx.send(NetCommand::RequestMedia);
        }
    }

    pub(in crate::ui) fn clear_stale_usual_room(&mut self, server_url: &str, channel_id: &str) {
        let same_space = self.store.usual_room.as_ref().is_some_and(|u| {
            u.channel == channel_id
                && u.url
                    .trim_end_matches('/')
                    .eq_ignore_ascii_case(server_url.trim_end_matches('/'))
        });
        if same_space {
            self.store.usual_room = None;
            self.store.save();
        }
    }

    /// Where we are and how we sound, said again (a mute, a camera, a reconnect): never takes the call
    /// back from another device of ours that holds it now.
    pub(in crate::ui) fn push_voice_state(&self) {
        self.send_voice_state(false);
    }

    /// Where we are and how we sound. Only walking in (`entering`) takes the call from another device of ours.
    pub(in crate::ui) fn send_voice_state(&self, entering: bool) {
        if let Some(ch) = &self.active_voice_channel {
            let muted = self.audio_shared.mic_blocked();
            let deafened = self.audio_shared.deafened.load(Ordering::Relaxed);
            if self.active_voice_is_home {
                let _ = self.home_cmd_tx.send(HomeCommand::Voice {
                    with: Some(ch.clone()),
                    muted,
                    deafened,
                    cam: self.cam_on,
                    screen: self.sharing_screen,
                    layers: self.sharing_screen.then(|| self.share_layers.clone()).flatten(),
                    no_clips: !self.store.allow_voice_in_clips,
                    recording: self.recorder.is_recording(),
                    resume: !entering,
                });
            } else {
                let state = VoiceState {
                    channel: ch.clone(),
                    muted,
                    deafened,
                    server_deafened: None,
                    listen: None,
                    cam: Some(self.cam_on),
                    screen: Some(self.sharing_screen),
                    layers: self.sharing_screen.then(|| self.share_layers.clone()).flatten(),
                    reconnecting: if self.media_reconnecting_since.is_some() {
                        Some(true)
                    } else {
                        None
                    },
                    no_clips: if !self.store.allow_voice_in_clips {
                        Some(true)
                    } else {
                        None
                    },
                    recording: if self.recorder.is_recording() {
                        Some(true)
                    } else {
                        None
                    },
                };
                let _ = self.net_cmd_tx.send(if entering {
                    NetCommand::Voice(Some(state))
                } else {
                    NetCommand::VoiceAgain(state)
                });
            }
        }
    }

    /// Our call went on on another device of ours (`call_moved`, `moved`): the server already moved it, so this
    /// device only lets go of it, says why in words, and offers to take it back here (Electron `callMovedAway`).
    pub(in crate::ui) fn call_moved_away(&mut self, home: bool, target: Option<String>) {
        let Some(ch) = self.active_voice_channel.clone() else { return };
        if self.active_voice_is_home != home || target.as_deref().is_some_and(|t| t != ch) {
            return;
        }
        self.leave_voice_with_cue(false);
        self.play_ui_cue("cut");
        self.call_moved = Some((home, ch, Instant::now() + Duration::from_secs(12)));
    }

    /// The call that went on on another device of ours, taken back here.
    pub fn take_call_back(&mut self) {
        let Some((home, ch, _)) = self.call_moved.take() else { return };
        if home {
            self.start_dm_call(&ch);
        } else {
            self.join_voice(&ch);
        }
    }

    /// Accept the 1-click Rejoin voice prompt offered after an update restart.
    pub fn accept_rejoin_prompt(&mut self) {
        let Some((home, target_id, _, _)) = self.rejoin_prompt.take() else { return };
        if home {
            self.start_dm_call(&target_id);
        } else {
            self.join_voice(&target_id);
        }
    }

    /// A mic / deafen change, in the diagnostics log and in the short list the feedback header carries.
    pub(in crate::ui) fn note_mic_change(&mut self, what: String) {
        crate::diag::log(&what);
        if self.mic_changes.len() >= 8 {
            self.mic_changes.pop_front();
        }
        self.mic_changes
            .push_back(format!("{} {what}", chrono::Local::now().format("%H:%M:%S")));
    }

    pub fn toggle_mute(&mut self) {
        if self.feedback_voice.is_some() {
            self.voice_toggle_via = None;
            return;
        }
        let via = self.voice_toggle_via.take().unwrap_or_else(|| "click".to_string());
        let cur_muted = self.audio_shared.muted.load(Ordering::Relaxed);
        let cur_deaf = self.audio_shared.deafened.load(Ordering::Relaxed);
        let next = if cur_deaf { false } else { !cur_muted };
        if !next && !self.may_talk_in_current_voice() {
            let w = Words::new(self.store.lang);
            let mod_muted = self.active_voice_channel.as_deref().is_some_and(|ch| {
                self.room_muted.contains(ch) || self.room_deafened.contains(ch)
            });
            self.push_toast(if mod_muted {
                w.t("Micro coupé par un modérateur", "Mic muted by a moderator")
            } else {
                w.t(
                    "Tu es en écoute uniquement dans ce salon.",
                    "You are listening-only in this room.",
                )
            });
            return;
        }
        self.audio_shared.muted.store(next, Ordering::Relaxed);
        self.store.mic_muted = next;
        self.store.save();
        self.last_local_mute_toggle = Some(Instant::now());
        // Parity with web (`src/runtime/voice.ts`): unmuting while deafened also un-deafens.
        if !next && cur_deaf {
            self.audio_shared.deafened.store(false, Ordering::Relaxed);
            self.muted_before_deafen = false;
            let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
        }
        let eff_muted = next || self.audio_shared.deafened.load(Ordering::Relaxed);
        let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(eff_muted));
        self.note_mic_change(format!("mic {} via={via}", if next { "muted" } else { "unmuted" }));
        self.push_voice_state();
        self.play_ui_cue(if next { "mute" } else { "unmute" });
    }

    pub fn toggle_deafen(&mut self) {
        if self.feedback_voice.is_some() {
            self.voice_toggle_via = None;
            return;
        }
        let via = self.voice_toggle_via.take().unwrap_or_else(|| "click".to_string());
        let next = !self.audio_shared.deafened.load(Ordering::Relaxed);
        self.audio_shared.deafened.store(next, Ordering::Relaxed);
        if next {
            // Turning deafen ON: remember whether mic was already muted and force mic muted.
            self.muted_before_deafen = self.audio_shared.muted.load(Ordering::Relaxed);
            self.audio_shared.muted.store(true, Ordering::Relaxed);
        } else {
            // Turning deafen OFF: restore mic if it wasn't muted before deafening (and talking is allowed).
            let restore_muted = self.muted_before_deafen || !self.may_talk_in_current_voice();
            self.muted_before_deafen = false;
            self.audio_shared.muted.store(restore_muted, Ordering::Relaxed);
        }
        self.last_local_mute_toggle = Some(Instant::now());
        let eff_muted = next || self.audio_shared.muted.load(Ordering::Relaxed);
        let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(eff_muted));
        let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
        self.note_mic_change(format!(
            "sound {} via={via} mic_muted={eff_muted}",
            if next { "deafened" } else { "undeafened" }
        ));
        self.push_voice_state();
        self.play_ui_cue(if next { "deafen" } else { "undeafen" });
    }
}
