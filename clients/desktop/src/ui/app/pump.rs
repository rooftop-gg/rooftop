//! Every tick: timers, shortcuts pressed in game, toasts that expire, devices, background results.
use crate::ui::*;

impl RooftopApp {
    pub(in crate::ui) fn pump_events(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        // The search field rested 250 ms: its words are asked.
        dirty |= self.ask_due_msg_search(cx);
        // A line of ours turns from « Envoi… » to « Pas envoyé » when its time is up.
        dirty |= self.track_sends();
        dirty |= self.tick_e2ee_timeouts();

        dirty |= self.pump_watch_frame(cx);
        for old in self
            .retired_images
            .drain(..)
            .chain(self.images.take_retired_images())
        {
            let _ = window.drop_image(old);
        }
        dirty |= self.pump_screen_picker(cx);
        dirty |= self.pump_stream_popouts(cx);
        // A stream clicked once, with no second click: it goes big (or back to the grid).
        dirty |= self.apply_due_stream_click();

        let now = Instant::now();
        // Track window focus: only release PTT on blur if global OS PTT is unavailable,
        // clear active DM/room unread on focus regain, and gate overlay.
        let focused = !self.window_hidden_to_tray && window.is_window_active();
        dirty |= self.track_window_focus(focused, cx);
        // Drain system-wide Mute / Deafen / Overlay shortcut taps captured while unfocused / in-game.
        dirty |= self.drain_shortcut_taps(cx);
        // Lightweight non-blocking OBS / Streamlabs / XSplit check every ~10s for Streamer Mode auto-activation.
        self.probe_streaming_app(now);
        dirty |= self.expire_hotkey_notices(now);
        if self.tick_reboot_countdown() {
            dirty = true;
        }
        // Tick live voice channel and call timers once per second while the window is visible (incl. unfocused 2nd monitor).
        if !self.window_hidden_to_tray && self.has_visible_voice_timer() {
            let now_sec = crate::format::now_epoch_ms() / 1000;
            if now_sec != self.last_voice_timer_sec {
                self.last_voice_timer_sec = now_sec;
                dirty = true;
            }
        }
        // Keep SFU video subscriptions synchronized with tray visibility and open popouts.
        self.sync_hidden_video();
        // Our own share is shown while Rooftop is in sight, in fewer pictures beside a game, and not at all
        // (unless "self" is popped out) under the game, hidden, or on another tab: the game keeps its power.
        self.gate_self_preview(focused, window);
        // Cap remote decoded video rasterization height to what can actually be seen:
        // 0 = skip BGRA entirely (hidden with no popouts), 2160 = single/focused/popout, 720 = multi-grid.
        self.cap_remote_video_height();
        // Sync OS dock/taskbar unread badge count + dynamic system tray when changed.
        // `last_unread_badge` starts as `None` so startup always syncs (including `0`) and clears
        // any stale dock badge left by a crash, update restart, or closed test instance.
        self.sync_unread_badge_and_tray(window);
        // Repaint the status bar once if a cached server switch takes longer than the silent grace window.
        if let Some(since) = self.conn_connecting_since {
            if !self.conn_connecting_grace_elapsed
                && since.elapsed() >= Duration::from_millis(CONNECTING_UI_GRACE_MS)
            {
                self.conn_connecting_grace_elapsed = true;
                dirty = true;
            }
        }
        // The cut lasts: the status bar says so from now on.
        if self.conn_lost_at.is_some() && !self.short_cut() {
            self.conn_lost_at = None;
            dirty = true;
        }
        // Expire transient in-game overlay join/leave banner after 3.2s and chat pills after 5s
        dirty |= self.expire_overlay_notices(now, cx);
        // Repeat incoming ring every 2400ms (matching Electron src/main.ts:8664-8674).
        self.repeat_incoming_ring(now);
        // Repeat outgoing DM/group call tone every 2400ms while waiting for the peer to join.
        self.repeat_outgoing_call_tone(now);
        dirty |= self.expire_live_msg_online_toasts(now);
        // LiveKit HOLD_MS (120 s) automatic MediaPass re-request loop when voice drops or a join stalls.
        dirty |= self.tick_media_reconnect(now, cx);
        dirty |= self.expire_resume_and_cooldowns(now);
        dirty |= self.tick_clip_and_voice_note(cx);
        dirty |= self.tick_clip_again();
        dirty |= self.tick_radio_and_recording(now);

        // Watchdog for startup / pre-install update gate so a stalled network never blocks entry or restart.
        dirty |= self.watch_startup_update_gate(now, cx);

        // Open packed What's New once after an upgrade once the user is settled in the main UI.
        dirty |= self.auto_open_whats_new();

        // Periodic silent auto-update check: 2s initial delay when startup gate was skipped
        // (5s right after updating), then every 2 min (also supersedes older staged/deferred builds).
        self.tick_update_check(now);

        dirty |= self.expire_block(now);
        // Whoever comes into the call while blocked is not heard.
        self.sync_silenced_voices();

        dirty |= self.expire_banners_and_toasts(now);

        // Debounced local-first startup cache persistence (off-thread atomic write every ~2s when dirty).
        self.flush_startup_cache_if_due();
        self.save_window_geometry_if_due(window, cx);

        // Persist any session cookies rotated by background HTTP calls (`get_pass`, `update_account`, devices, reconnects)
        let view_tag = match self.active_view {
            ActiveView::Room { .. } => "room",
            ActiveView::Dm { .. } => "dm",
            ActiveView::Settings => "settings",
            ActiveView::Home | ActiveView::Place => "home",
            ActiveView::Door => "door",
            ActiveView::Discover => "discover",
            ActiveView::Loot => "loot",
        };
        crate::crash_guard::set_context(
            view_tag,
            self.active_voice_channel.is_some(),
            self.sharing_screen,
            !self.watching_streams.is_empty(),
        );
        self.persist_rotated_cookie();

        // OS commands (system tray, single-instance IPC, deep links)
        dirty |= self.drain_os_commands(window, cx);

        // Expire stale typing indicators (> 4s) across multi-typer maps
        dirty |= self.expire_typing_peers(now);

        // Periodic 5-min Auto-Away idle check
        self.tick_auto_away_and_desk(now);

        // Refresh multi-server catch-up (live voice & unread badges on the server rail) every 60s while focused.
        if focused
            && self.home_synced
            && !self.catchup_in_flight
            && self
                .last_catchup_at
                .is_some_and(|at| at.elapsed() >= Duration::from_secs(60))
        {
            self.refresh_home_feed();
        }

        // Talking keeps us out of the place's AFK room, window focused or not.
        self.tell_voice_activity(now);
        self.tell_where();
        // A topic typed for a new room the server never listed is let go.
        self.pending_room_topics.retain(|p| !room_topic_expired(p, now));

        // What comes from outside may change the screen, never whom one is writing to.
        let typing = self.bubble_typed_in(window, cx);

        // Async HTTP results
        dirty |= self.drain_async_results(window, cx);

        self.clear_settings_search_if_asked(cx);

        // Keep Feedback voice capture & voice-room isolation in sync with modal state
        dirty |= self.sync_feedback_voice(cx);

        if self.pump_rate(window, cx) {
            dirty = true;
        }

        // Server WS events (routed synchronously by immutable `conn_id` so stale frames from
        // previous or parked sockets cannot leak across async `Park`/`Unpark`/`Connect` switches).
        dirty |= self.drain_net_events(window, cx);

        // Home WS events
        dirty |= self.drain_home_events(window, cx);
        self.keep_typing(typing, cx);
        self.send_space_layout_if_due(now);

        // LiveKit Media events
        dirty |= self.drain_media_events(cx);

        dirty |= self.sync_overlay_talk_and_rec(cx);
        dirty |= self.tick_soundbox();
        dirty |= self.expire_sound_cues();
        dirty |= self.apply_mic_switch_result();
        dirty |= self.track_mic_suggestion();
        dirty |= self.tell_mic_notice();
        self.report_audio_telemetry();
        dirty |= self.tick_meters(focused);
        self.tick_stream_preview_upload();

        if self.window_hidden_to_tray && self.watch_host.has_live_surface() {
            self.sync_watch_host();
        }

        dirty && !self.window_hidden_to_tray
    }

    /// Asks the message search once the search field has rested; true when asked.
    fn ask_due_msg_search(&mut self, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        if self.msg_search_due.is_some_and(|due| Instant::now() >= due) {
            self.msg_search_due = None;
            self.ask_msg_search(None, cx);
            dirty = true;
        }
        dirty
    }

    /// Sends what is due; true when one of our lines changed.
    fn track_sends(&mut self) -> bool {
        self.pump_outbox()
    }

    /// Hands the watched screen's new frame to its popout, or to the main window; true when the main window shows it.
    fn pump_watch_frame(&mut self, cx: &mut Context<Self>) -> bool {
        let mut dirty = self.drain_watch_player_audio();
        if self.watch_host.pump_frame(&mut self.retired_images) {
            if let Some((handle, shared)) = self.stream_popouts.get(crate::watch::WATCH_STREAM_KEY) {
                let next_img = self.watch_host.current_frame().map(|f| f.image);
                shared.lock().frame = next_img;
                let _ = handle.update(cx, |_, _, cx| cx.notify());
            } else {
                dirty = true;
            }
        }
        dirty
    }

    /// Makes a stream clicked once (no second click) big, or back to the grid, once the click delay is up; true when it did.
    fn apply_due_stream_click(&mut self) -> bool {
        let mut dirty = false;
        if self.stream_click_due.as_ref().is_some_and(|(_, due)| Instant::now() >= *due) {
            if let Some((next, _)) = self.stream_click_due.take() {
                // Not if the stream stopped in the meantime.
                if next.as_ref().is_none_or(|f| {
                    f.peer == crate::watch::WATCH_STREAM_KEY
                        || self.watching_streams.contains(&f.peer)
                }) {
                    self.stream_focus = next;
                    dirty = true;
                }
            }
        }
        dirty
    }

    /// Follows the window gaining or losing focus (push-to-talk, unread, attention, overlay); true when it changed.
    fn track_window_focus(&mut self, focused: bool, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        if focused != self.last_window_focused {
            self.last_window_focused = focused;
            self.audio_shared
                .hotkey_window_focused
                .store(focused, Ordering::Relaxed);
            if !focused {
                if !self.audio_shared.global_ptt_available.load(Ordering::Relaxed) {
                    self.audio_shared.ptt_held.store(false, Ordering::Relaxed);
                }
            } else {
                self.pending_user_attention = None;
                self.pending_cancel_attention = true;
                self.clear_active_unread();
                // Back in front: what came into the open private message windows meanwhile is seen now.
                self.dm_dock_back_in_front();
                self.outbox.again();
            }
            if self.store.overlay.enabled && self.livekit_connected {
                self.sync_overlay(cx);
            }
            dirty = true;
        }
        dirty
    }

    /// Applies the Mute, Deafen, Overlay and clip shortcut taps pressed outside the window; true when any came.
    fn drain_shortcut_taps(&mut self, cx: &mut Context<Self>) -> bool {
        use crate::ptt::VoiceToggleAction::{Deafen, Mute, SaveClip, ToggleOverlay};
        let mut dirty = false;
        for action in [Mute, Deafen, ToggleOverlay, SaveClip] {
            let shared = &self.audio_shared;
            let pending = match action {
                Mute => &shared.pending_hotkey_mute,
                Deafen => &shared.pending_hotkey_deafen,
                ToggleOverlay => &shared.pending_hotkey_overlay,
                SaveClip => &shared.pending_hotkey_clip,
            };
            let taps = pending.swap(0, Ordering::Relaxed);
            for _ in 0..taps {
                let key = match action {
                    Mute => self.store.mute_hotkey.clone(),
                    Deafen => self.store.deafen_hotkey.clone(),
                    ToggleOverlay => self.store.overlay_hotkey.clone().unwrap_or_default(),
                    SaveClip => self.store.clip_hotkey.clone().unwrap_or_default(),
                };
                self.trigger_voice_hotkey(action, format!("global-key:{key}"), cx);
            }
            if taps > 0 && matches!(action, Mute | Deafen) && self.overlay_window.is_some() {
                self.sync_overlay(cx);
            }
            dirty |= taps > 0;
        }
        dirty
    }

    /// Checks in the background, every 10 seconds, whether a streaming app runs (Streamer Mode auto).
    fn probe_streaming_app(&mut self, now: Instant) {
        if self.store.streamer_mode_auto
            && !self.streamer_probe_in_flight
            && self.last_streamer_probe.elapsed() >= Duration::from_secs(10)
        {
            self.last_streamer_probe = now;
            self.streamer_probe_in_flight = true;
            let tx = self.async_tx.clone();
            tokio::task::spawn_blocking(move || {
                let detected = os_shell::detect_streaming_app();
                let _ = tx.send(AsyncResult::StreamerAppDetected(detected));
            });
        }
    }

    /// Clears the shortcut flash and notice once their time is up; true when one went.
    fn expire_hotkey_notices(&mut self, now: Instant) -> bool {
        let mut dirty = false;
        dirty |= self.hotkey_flash.take_if(|(_, exp)| *exp <= now).is_some();
        dirty |= self.hotkey_notice.take_if(|(_, _, exp)| *exp <= now).is_some();
        dirty
    }

    /// Whether our own share is the small floating picture, as on the home or in the settings.
    fn floats_own_share(&self) -> bool {
        self.active_pip_source().is_some_and(|(key, _, _, is_screen, is_local, _)| {
            is_screen && is_local && self.in_app_pip.should_show(self.is_viewing_active_voice_stage(), Some(&key))
        })
    }

    /// Turns our own screen-share preview on only while it can be seen.
    fn gate_self_preview(&mut self, focused: bool, window: &Window) {
        let preview_mode = if !self.sharing_screen || !self.watching_streams.contains("self") {
            PREVIEW_MODE_OFF
        } else if self.stream_popouts.contains_key("self") {
            PREVIEW_MODE_ACTIVE
        } else {
            let in_view = !self.window_hidden_to_tray
                && (matches!(self.active_view, ActiveView::Room { .. } | ActiveView::Dm { .. })
                    || self.floats_own_share());
            let in_sight = window.is_visible() && (focused || !os_shell::under_window_in_front(window));
            own_preview_mode(in_view, focused, in_sight, self.watched_videos.contains_key("self"))
        };
        let prev_preview_mode = self
            .video_stats
            .preview_mode
            .swap(preview_mode, Ordering::Relaxed);
        if preview_mode != PREVIEW_MODE_OFF && prev_preview_mode == PREVIEW_MODE_OFF {
            self.video_stats.capture_gate.set_active(true);
        }
    }

    /// Caps the height others' video is decoded at to what can be seen.
    fn cap_remote_video_height(&mut self) {
        let remote_watched_count = self
            .watching_streams
            .iter()
            .filter(|id| id.as_str() != "self")
            .count();
        let remote_render_cap: u32 = if self.window_hidden_to_tray && self.stream_popouts.is_empty()
        {
            0
        } else if !self.stream_popouts.is_empty()
            || self.stream_focus.is_some()
            || remote_watched_count <= 1
        {
            2160
        } else {
            720
        };
        self.video_stats
            .remote_render_cap
            .store(remote_render_cap, Ordering::Relaxed);
    }

    /// Updates the dock or taskbar unread badge, the attention request and the tray menu.
    fn sync_unread_badge_and_tray(&mut self, window: &mut Window) {
        if !self.store.ephemeral && self.audit_scene.is_none() {
            let badge = if self.store.notify_badges {
                self.total_unread_count()
            } else {
                0
            };
            if should_sync_unread_badge(self.last_unread_badge, badge) {
                self.last_unread_badge = Some(badge);
                os_shell::set_unread_badge(badge, window);
            }
            if std::mem::take(&mut self.pending_cancel_attention) {
                os_shell::cancel_user_attention(window);
            }
            if let Some(critical) = self.pending_user_attention.take() {
                if !self.window_hidden_to_tray && !window.is_window_active() {
                    os_shell::request_user_attention(critical, window);
                }
            }
            let tray_snap = TraySnapshot {
                status: self.store.status,
                in_voice: self.active_voice_channel.is_some(),
                muted: self.audio_shared.muted.load(Ordering::Relaxed),
                unread: badge,
                room_name: self.active_voice_label(),
                is_en: self.store.lang == Lang::En,
            };
            if self.last_tray_snap.as_ref() != Some(&tray_snap) {
                self.last_tray_snap = Some(tray_snap.clone());
                self.pending_tray_snap = Some(tray_snap);
            }
        }
    }

    /// Clears the overlay's join/leave banner and chat pills once their time is up; true when one went.
    fn expire_overlay_notices(&mut self, now: Instant, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        let mut ov_expired = false;
        if self.overlay_notice.as_ref().is_some_and(|(_, exp)| *exp <= now) {
            self.overlay_notice = None;
            ov_expired = true;
        }
        if crate::overlay::prune_overlay_notifs(&mut self.overlay_notifs, now) {
            ov_expired = true;
        }
        if ov_expired {
            self.sync_overlay(cx);
            dirty = true;
        }
        if let Some(until) = self.store.notify_muted_until {
            if until != u64::MAX && until <= now_ms() {
                self.store.notify_muted_until = None;
                self.store.save();
                self.sync_overlay(cx);
                dirty = true;
            }
        }
        dirty
    }

    /// Rings again every 2.4 seconds while a call comes in.
    fn repeat_incoming_ring(&mut self, now: Instant) {
        if self.incoming_ring.is_some() && self.effective_alert_status() != PresenceStatus::Busy {
            let should_ring = self
                .last_ring_tick
                .map(|t| now.duration_since(t) >= Duration::from_millis(2400))
                .unwrap_or(true);
            if should_ring {
                self.last_ring_tick = Some(now);
                self.play_ui_cue_cat("ring", SoundCategory::System);
            }
        }
    }

    /// Plays the calling tone again every 2.4 seconds while our DM or group call waits for someone.
    fn repeat_outgoing_call_tone(&mut self, now: Instant) {
        if self.active_voice_is_home
            && self.active_voice_channel.is_some()
            && self.live_peers.is_empty()
        {
            let should_call = self
                .last_calling_tick
                .map(|t| now.duration_since(t) >= Duration::from_millis(2400))
                .unwrap_or(false);
            if should_call {
                self.last_calling_tick = Some(now);
                self.play_ui_cue_cat("calling", SoundCategory::System);
            }
        } else {
            self.last_calling_tick = None;
        }
    }

    /// Clears the live-stream, message and came-online toasts whose time is up; true when one went.
    fn expire_live_msg_online_toasts(&mut self, now: Instant) -> bool {
        let mut dirty = false;
        dirty |= keep_only(&mut self.live_toasts, |(_, _, exp)| *exp > now);
        dirty |= keep_only(&mut self.msg_toasts, |m| m.expires > now);
        dirty |= self.dm_dock_tip.take_if(|tip| tip.2 <= now).is_some();
        dirty |= keep_only(&mut self.online_toasts, |o| o.expires > now);
        dirty |= keep_only(&mut self.friend_voice_toasts, |o| o.expires > now);
        dirty
    }

    /// Asks for a fresh call pass while the call's media is down, and leaves the call after 120 seconds; true when the window must redraw.
    fn tick_media_reconnect(&mut self, now: Instant, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        if let Some(ch) = self.active_voice_channel.clone() {
            if !self.livekit_connected && self.livekit_channel.as_deref() == Some(ch.as_str()) {
                self.livekit_connected = true;
                self.media_reconnecting_since = None;
                self.media_next_retry_at = None;
                self.media_retry_attempts = 0;
                dirty = true;
            } else if !self.livekit_connected
                && self.media_reconnecting_since.is_none()
                && self.media_next_retry_at.is_some_and(|at| now >= at)
            {
                self.media_reconnecting_since = Some(now);
            }
        }
        if let (Some(ch), Some(since)) = (
            self.active_voice_channel.clone(),
            self.media_reconnecting_since,
        ) {
            if self.livekit_connected {
                self.media_reconnecting_since = None;
                self.media_next_retry_at = None;
                self.media_retry_attempts = 0;
            } else if now.duration_since(since) >= Duration::from_secs(120) {
                let w = Words::new(self.store.lang);
                self.leave_voice_with_cue(false);
                self.play_ui_cue("cut");
                self.push_toast(w.t(
                    "Connexion vocale perdue",
                    "Voice connection lost",
                ));
                dirty = true;
            } else if self.media_next_retry_at.is_some_and(|at| now >= at) {
                if !self.active_voice_is_home
                    && !self.voice_channels().is_empty()
                    && should_leave_voice_on_channels(Some(ch.as_str()), self.voice_channels())
                {
                    self.leave_deleted_voice_room(&ch, true, cx);
                    dirty = true;
                } else {
                    let can_request = self.active_voice_is_home || self.voice_conn_status() == ConnStatus::Online;
                    if can_request {
                        eprintln!(
                            "[rooftop-native] requesting fresh MediaPass (home={} ch={} attempt={})",
                            self.active_voice_is_home,
                            ch,
                            self.media_retry_attempts + 1
                        );
                        self.request_voice_media(&ch);
                        self.media_retry_attempts = self.media_retry_attempts.saturating_add(1);
                    }
                    let retry_delay = if !can_request {
                        Duration::from_millis(350)
                    } else {
                        match self.media_retry_attempts {
                            0 | 1 => Duration::from_secs(1),
                            2 => Duration::from_secs(2),
                            3 => Duration::from_secs(4),
                            _ => Duration::from_secs(6),
                        }
                    };
                    self.media_next_retry_at = Some(now + retry_delay);
                    dirty = true;
                }
            }
        }
        dirty
    }

    /// Forgets a stale resume, and the invite cooldowns, wizz cooldowns and reply flash whose time is up; true when the window must redraw.
    fn expire_resume_and_cooldowns(&mut self, now: Instant) -> bool {
        let mut dirty = false;
        if let Some((_, started)) = &self.resume_pending {
            if now.duration_since(*started) >= Duration::from_secs(25) {
                self.resume_pending = None;
            }
        }
        let before_inv_cd = self.invited_cooldowns.len();
        self.invited_cooldowns.retain(|_, exp| *exp > now);
        if self.invited_cooldowns.len() != before_inv_cd {
            dirty = true;
        }
        // Expire wizz cooldowns and reply flash highlights.
        let before_cd = self.wizz_cooldowns.len();
        self.wizz_cooldowns.retain(|_, exp| *exp > now);
        if self.wizz_cooldowns.len() != before_cd || !self.wizz_cooldowns.is_empty() {
            dirty = true;
        }
        if let Some((_, exp)) = self.jump_flash_msg {
            if now >= exp {
                self.jump_flash_msg = None;
                dirty = true;
            }
        }
        dirty
    }

    /// Follows a playing audio clip and a voice note being recorded, sending the note at its length limit; true when the window must redraw.
    pub(in crate::ui) fn tick_clip_and_voice_note(&mut self, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        let clip_playing = self.sounds.is_clip_playing();
        if clip_playing {
            self.last_clip_playing = true;
            dirty = true;
        } else if self.last_clip_playing {
            self.last_clip_playing = false;
            dirty = true;
        }
        // Even with nothing drawn (a hidden window), it stops as its conversation is left.
        self.leave_voice_note_if_moved(cx);
        if let Some(note) = &self.voice_note_rec {
            dirty = true;
            if note.rec.elapsed_secs() >= crate::voice_note::VOICE_NOTE_MAX_SECS {
                self.send_voice_note(cx);
            }
        }
        dirty
    }

    /// Follows the radio, the peers who record and our own recording's reminder; true when the window must redraw.
    fn tick_radio_and_recording(&mut self, now: Instant) -> bool {
        let mut dirty = false;
        let radio_snap = self.sounds.radio.snapshot();
        let radio_changed = match (&self.last_radio_snap, radio_snap.room_id.is_some()) {
            (None, false) => false,
            (Some(prev), _) => prev != &radio_snap,
            (None, true) => true,
        };
        if radio_changed {
            self.last_radio_snap = if radio_snap.room_id.is_some() {
                Some(radio_snap)
            } else {
                None
            };
            dirty = true;
        }
        if self.recording_peers.expire(now) {
            dirty = true;
        }
        if self.recorder.is_recording()
            && now.duration_since(self.last_rec_announce) >= crate::recorder::REC_ANNOUNCE_EVERY
        {
            self.announce_recording(true);
        }
        dirty
    }

    /// Opens the app, or launches the staged build, when the update check at start stalls; true when it did.
    fn watch_startup_update_gate(&mut self, now: Instant, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        if self.audit_scene.is_none()
            && self
                .startup_update_started_at
                .is_some_and(|t| now.saturating_duration_since(t) >= STARTUP_GATE_WATCHDOG)
        {
            match self.startup_update_gate {
                StartupUpdateGate::Checking => {
                    crate::diag::log("startup update check watchdog elapsed; opening app");
                    self.dismiss_startup_update_gate();
                    dirty = true;
                }
                StartupUpdateGate::Verifying => {
                    crate::diag::log("pre-install update check watchdog elapsed; launching staged build");
                    self.update_auto_install = false;
                    self.launch_staged_update_now(cx);
                    dirty = true;
                }
                StartupUpdateGate::Done
                | StartupUpdateGate::Downloading
                | StartupUpdateGate::Installing => {}
            }
        }
        dirty
    }

    /// Opens What's New once after an upgrade, only when real new desktop notes exist.
    fn auto_open_whats_new(&mut self) -> bool {
        if !should_auto_open_whats_new(
            self.pending_whats_new_after_update,
            self.store.ephemeral,
            self.audit_scene.is_some(),
            self.startup_update_gate,
            &self.active_view,
            self.active_modal.is_some(),
            self.resume_pending.is_some(),
            self.active_voice_channel.is_some(),
        ) {
            return false;
        }
        if self.has_unread_whats_new() {
            self.pending_whats_new_after_update = false;
            self.open_whats_new();
            return true;
        }
        if self.release_notes_fetched {
            self.pending_whats_new_after_update = false;
            let app_ver = crate::version::app_version();
            if app_ver > 0 && self.store.last_seen_version < app_ver {
                self.store.last_seen_version = app_ver;
                self.store.save();
            }
        }
        false
    }

    /// Checks for updates in the background, shortly after start and then every 2 minutes.
    fn tick_update_check(&mut self, now: Instant) {
        if !self.store.ephemeral
            && self.audit_scene.is_none()
            && self.startup_update_gate == StartupUpdateGate::Done
        {
            let initial_delay = if self.just_updated_from_restart {
                Duration::from_secs(5)
            } else {
                Duration::from_secs(2)
            };
            let should_check = match self.last_update_check {
                None => self.startup_instant.elapsed() >= initial_delay,
                Some(last) => now.duration_since(last) >= Duration::from_secs(120),
            };
            if should_check {
                self.check_for_updates(false);
            }
        }
    }

    /// Clears the call, update, rejoin, toast, save, server-settings and mic-undo notices and ends the wizz shake once their time is up; true when the window must redraw.
    fn expire_banners_and_toasts(&mut self, now: Instant) -> bool {
        let mut dirty = false;
        dirty |= self.call_moved.take_if(|(_, _, until)| *until <= now).is_some();
        dirty |= self.voice_switch_back.take_if(|(_, until)| *until <= now).is_some();
        dirty |= self.rejoin_prompt.take_if(|(_, _, _, until)| *until <= now).is_some();
        dirty |= self.update_toast.take_if(|(_, until)| *until <= now).is_some();
        dirty |= self.update_sure_until.take_if(|until| *until <= now).is_some();
        if self.unsaying.as_ref().is_some_and(|u| u.until <= now) {
            self.settle_delete();
            dirty = true;
        }
        dirty |= keep_only(&mut self.toasts, |t| t.expires > now);
        let expire_viewer_save = match &self.viewer_save {
            Some(ViewerSaveState::Saved { at, .. } | ViewerSaveState::Failed { at }) => {
                now.saturating_duration_since(*at) >= std::time::Duration::from_secs(4)
            }
            _ => false,
        };
        if expire_viewer_save {
            self.viewer_save = None;
            dirty = true;
        }
        if let Some((_, _, at)) = self.pending_space_action {
            let elapsed = now.saturating_duration_since(at);
            let left_space_view = elapsed >= std::time::Duration::from_millis(500)
                && !matches!(self.active_view, ActiveView::Place | ActiveView::Room { .. });
            if elapsed > std::time::Duration::from_secs(30) {
                self.pending_space_action = None;
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Connexion trop lente : rouvre les paramètres du serveur.",
                    "Connection timed out: reopen server settings.",
                ));
                dirty = true;
            } else if left_space_view {
                self.pending_space_action = None;
            }
        }
        dirty |= self.mic_switch_undo.take_if(|(_, _, exp)| *exp <= now).is_some();
        // Retire a stale frozen frame if a stream restart/quality-switch produced 0 replacement
        // frames for >= 8 s so the pending Retry UI takes over cleanly (and exits fullscreen).
        let stalled_frozen: Vec<String> = self
            .watching_since
            .iter()
            .filter(|(pid, at)| {
                self.watched_videos.contains_key(*pid)
                    && now.saturating_duration_since(**at) >= Duration::from_secs(8)
            })
            .map(|(pid, _)| pid.clone())
            .collect();
        for pid in stalled_frozen {
            if let Some(prev) = self.watched_videos.remove(&pid) {
                self.retired_images.push(prev.image);
                dirty = true;
            }
        }
        // Trigger a single repaint once a pending stream crosses the 8 s stall UI threshold so
        // the Retry button appears immediately even without pointer motion.
        if self.watching_since.iter().any(|(pid, at)| {
            !self.watched_videos.contains_key(pid)
                && matches!(now.saturating_duration_since(*at).as_millis(), 8_000..=8_600)
        }) {
            dirty = true;
        }
        if let Some(until) = self.wizz_until {
            if now < until {
                dirty = true;
            } else {
                self.wizz_until = None;
                self.wizz_started = None;
                dirty = true;
            }
        }
        dirty
    }

    /// Writes the startup cache when it changed and 2 seconds passed since the last write.
    fn flush_startup_cache_if_due(&mut self) {
        if self.startup_cache_dirty && self.last_cache_save.elapsed() >= Duration::from_secs(2) {
            self.flush_startup_cache(false);
        }
    }

    /// Saves the session cookie when a background call rotated it.
    fn persist_rotated_cookie(&mut self) {
        if let Some(updated_cookie) = self.http.take_updated_cookie() {
            self.store.account_cookie = updated_cookie;
            self.store.save();
            self.mark_startup_cache_dirty();
        }
    }

    /// Applies the tray, single-instance and deep-link commands from the system; true when any came.
    fn drain_os_commands(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        while let Ok(cmd) = self.os_cmd_rx.try_recv() {
            dirty = true;
            match cmd {
                OsCommand::Focus => {
                    self.show_from_tray(window, cx);
                }
                OsCommand::DeepLink(url) => {
                    self.show_from_tray(window, cx);
                    self.handle_deep_link(&url, cx);
                }
                OsCommand::OpenNotifTarget {
                    is_dm,
                    target_id,
                    space_url,
                    msg_id,
                } => {
                    self.show_from_tray(window, cx);
                    self.open_msg_toast_target(is_dm, &target_id, space_url.as_deref(), msg_id);
                }
                OsCommand::SetStatus(st) => {
                    self.set_presence_status(st);
                    // Force tray radio/check items to re-sync even when clicking the already-selected status.
                    self.last_tray_snap = None;
                }
                OsCommand::ToggleMute => {
                    self.voice_toggle_via = Some("tray".to_string());
                    self.toggle_mute();
                }
                OsCommand::LeaveVoice => {
                    self.leave_voice();
                }
                OsCommand::Quit => {
                    self.request_quit(window, cx);
                }
            }
        }
        dirty
    }

    /// Forgets who stopped typing more than 4 seconds ago; true when someone went.
    fn expire_typing_peers(&mut self, now: Instant) -> bool {
        let mut dirty = false;
        let mut typing_changed = false;
        self.typing_peers.retain(|_, map| {
            let b = map.len();
            map.retain(|_, exp| *exp > now);
            if map.len() != b {
                typing_changed = true;
            }
            !map.is_empty()
        });
        if typing_changed {
            dirty = true;
        }
        dirty
    }

    /// Checks for auto-away every 5 seconds and tells the front desk whether we are at the computer every 15.
    fn tick_auto_away_and_desk(&mut self, now: Instant) {
        if self.last_idle_check.elapsed() >= Duration::from_secs(5) {
            self.last_idle_check = now;
            self.check_auto_away();
        }
        if self.last_desk_check.elapsed() >= Duration::from_secs(15) {
            self.last_desk_check = now;
            self.tell_desk();
        }
    }

    /// Tells the front desk which place and voice room we are in, when it changes: it says it to the friends who are
    /// there too (`tellFriends` on the web). In voice, the call's place, whichever is on screen.
    fn tell_where(&mut self) {
        if !self.home_live {
            return;
        }
        let talking = !self.active_voice_is_home && self.active_voice_channel.is_some();
        let (url, live, channels, info) = match self.voice_space.as_ref().filter(|_| talking) {
            Some(kept) => (&kept.url, kept.status == Some(ConnStatus::Online), &kept.channels, kept.info.as_ref()),
            None => (&self.active_server_url, self.conn_status == ConnStatus::Online, &self.channels, self.server_info.as_ref()),
        };
        let base = Some(url.trim_end_matches('/')).filter(|u| live && !u.is_empty());
        let room = self.active_voice_channel.as_deref().filter(|_| talking && base.is_some());
        let afk = channels
            .iter()
            .find(|c| Some(c.id.as_str()) == room)
            .is_some_and(|c| crate::protocol::is_afk_channel(c, info));
        if self.where_told.as_ref().is_some_and(|(b, r, a)| b.as_deref() == base && r.as_deref() == room && *a == afk) {
            return;
        }
        let said = (base.map(str::to_string), room.map(str::to_string), afk);
        let _ = self.home_cmd_tx.send(HomeCommand::Where {
            base: said.0.clone(),
            room: said.1.clone(),
            afk: afk.then_some(true),
        });
        self.where_told = Some(said);
    }

    /// Tells the place we talk in that we are talking, at most every 20 seconds (`voice_activity_due`), so its AFK
    /// sweep never moves someone who speaks without touching their mic. This pump keeps ticking while the window is
    /// unfocused, minimized or hidden to the tray.
    fn tell_voice_activity(&mut self, now: Instant) {
        let shared = &self.audio_shared;
        if self.active_voice_channel.is_none() || self.active_voice_is_home || !shared.is_live_call_active() {
            self.voice_activity_sent_at = None;
            return;
        }
        // Our own mic says we speak (the gate open or push-to-talk held), and nothing silences it.
        let talking = shared.transmitting.load(Ordering::Relaxed)
            && !shared.muted.load(Ordering::Relaxed)
            && !shared.is_deafened();
        if talking && crate::protocol::voice_activity_due(self.voice_activity_sent_at, now) {
            self.voice_activity_sent_at = Some(now);
            // To the connection of the place the call is in, even while another place is on screen.
            let _ = self
                .net_cmd_tx
                .send(NetCommand::OnVoice(Box::new(NetCommand::SendRaw(ClientMessage::VoiceActivity))));
        }
    }

    /// Empties the settings search when asked to.
    fn clear_settings_search_if_asked(&mut self, cx: &mut Context<Self>) {
        if self.settings_search_needs_clear {
            self.settings_search_needs_clear = false;
            self.settings_search_input.update(cx, |s, cx| s.emplace("", cx));
        }
    }

    /// Keeps the feedback voice capture and the voice room in step with the feedback dialog; true when the window must redraw.
    fn sync_feedback_voice(&mut self, cx: &mut Context<Self>) -> bool {
        let mut dirty = self.feedback_words_changed.swap(false, Ordering::AcqRel) && self.follow_feedback_words(cx);
        if self.active_modal != Some(ModalKind::Feedback) && !self.feedback_capturing {
            if self.feedback_voice.is_some() {
                self.stop_feedback_voice();
            }
            if self.feedback_prev_voice_state.is_some() {
                self.restore_voice_room_after_feedback();
            }
        } else if let Some(handle) = &self.feedback_voice {
            if !handle.active.load(Ordering::Relaxed) {
                let was_shared = self.feedback_voice_using_shared_tap;
                self.stop_feedback_voice_capture();
                if was_shared && !self.feedback_voice_fallback_attempted {
                    self.feedback_voice_fallback_attempted = true;
                    self.start_feedback_voice_inner(false, cx);
                } else {
                    self.restore_voice_room_after_feedback();
                    let w = Words::new(self.store.lang);
                    self.feedback_voice_error = Some(
                        w.t(
                            "Capture micro interrompue : clique sur le micro pour relancer ou écris ton retour.",
                            "Microphone capture stopped: click the mic to retry or type your feedback.",
                        )
                        .to_string(),
                    );
                }
                dirty = true;
            } else {
                dirty = true;
            }
        }
        dirty
    }

    /// Applies what the servers said since the last tick, each to the space it belongs to; true when any applied.
    fn drain_net_events(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        while let Ok(evt) = self.net_evt_rx.try_recv() {
            let (route, inner) = match evt {
                NetEvent::From { conn_id, event } => {
                    let parked_id = self.voice_space.as_ref().map(|v| v.conn_id);
                    let warm_ids: Vec<u64> = self.warm_spaces.iter().map(|w| w.conn_id).collect();
                    (
                        route_net_event_with_warm(conn_id, self.active_conn_id, parked_id, &warm_ids),
                        *event,
                    )
                }
                NetEvent::Status {
                    server_url: None,
                    state: ConnStatus::Idle,
                    detail,
                } => {
                    let route = if self.active_conn_id == 0
                        && self.voice_space.is_none()
                        && self.warm_spaces.is_empty()
                    {
                        NetEventRoute::Active
                    } else {
                        NetEventRoute::Drop
                    };
                    (
                        route,
                        NetEvent::Status {
                            server_url: None,
                            state: ConnStatus::Idle,
                            detail,
                        },
                    )
                }
                other => (NetEventRoute::Active, other),
            };
            match route {
                NetEventRoute::Drop => continue,
                NetEventRoute::Parked => {
                    dirty = true;
                    self.on_parked_event(inner, window, cx);
                }
                NetEventRoute::Warm(idx) => {
                    dirty = true;
                    self.on_warm_event(idx, inner, cx);
                }
                NetEventRoute::Active => {
                    dirty = true;
                    if let NetEvent::ServerError { code, .. } = &inner {
                        if let Some(text) = self.take_msg_action_refusal(false, code) {
                            self.push_toast(text);
                            continue;
                        }
                    }
                    self.on_net_event(inner, window, cx);
                }
            }
        }
        if std::mem::take(&mut self.pending_warm_post_actions)
            && self.conn_status == ConnStatus::Online
            && self.rooms_synced
        {
            dirty = true;
            self.run_pending_space_action(cx);
            let run_voice_copy = self
                .pending_first_voice_copy
                .as_deref()
                .is_some_and(|u| crate::store::same_server_url(u, &self.active_server_url));
            if run_voice_copy {
                self.pending_first_voice_copy = None;
                if self.server_voice_here().is_none() {
                    self.join_first_voice_and_copy_link(cx);
                }
            }
        }
        dirty
    }

    /// Updates the overlay when we start or stop talking or recording; true when talking changed.
    fn sync_overlay_talk_and_rec(&mut self, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        let cur_tx = self.audio_shared.transmitting.load(Ordering::Relaxed);
        if cur_tx != self.last_transmitting {
            self.last_transmitting = cur_tx;
            if self.overlay_window.is_some() {
                self.sync_overlay(cx);
            }
            dirty = true;
        }
        if self.overlay_window.is_some()
            && self.overlay_state.lock().recording != self.recorder.is_recording()
        {
            self.sync_overlay(cx);
        }
        dirty
    }

    /// Follows the soundbox starting or stopping and its pressed pad timing out; true when it changed.
    fn tick_soundbox(&mut self) -> bool {
        let mut dirty = false;
        let cur_sbx = self.is_soundbox_playing();
        if cur_sbx != self.last_soundbox_playing {
            self.last_soundbox_playing = cur_sbx;
            if !cur_sbx {
                self.active_soundbox_key = None;
            }
            dirty = true;
        } else if self
            .active_soundbox_key
            .as_ref()
            .is_some_and(|(_, exp)| Instant::now() >= *exp)
        {
            self.active_soundbox_key = None;
            dirty = true;
        }
        dirty
    }

    /// Forgets the sound cues done playing; true when one went.
    fn expire_sound_cues(&mut self) -> bool {
        let mut dirty = false;
        if !self.active_sound_cues.is_empty() {
            let now = Instant::now();
            let before = self.active_sound_cues.len();
            self.active_sound_cues.retain(|c| c.expires > now);
            if self.active_sound_cues.len() != before {
                dirty = true;
            }
        }
        dirty
    }

    /// Applies the result of a microphone switch, with an undo; true when one came.
    fn apply_mic_switch_result(&mut self) -> bool {
        let mut dirty = false;
        let switch_res = self.audio_shared.mic_switch_result.lock().take();
        if let Some((res_gen, res)) = switch_res {
            let cur_gen = self.audio_shared.input_device_gen.load(Ordering::Acquire);
            if res_gen == cur_gen {
                let w = Words::new(self.store.lang);
                match res {
                    Ok((name, prev_input)) => {
                        self.store.input_device = name.clone();
                        self.store.save();
                        self.mic_switch_undo =
                            Some((prev_input, name, Instant::now() + Duration::from_secs(10)));
                    }
                    Err(_) => {
                        self.push_toast(w.mic_switch_failed());
                    }
                }
                dirty = true;
            }
        }
        dirty
    }

    /// Follows the microphone suggested to the user; true when it changed.
    fn track_mic_suggestion(&mut self) -> bool {
        let mut dirty = false;
        let cur_sug = self.audio_shared.suggested_input();
        if cur_sug != self.last_mic_suggestion {
            self.last_mic_suggestion = cur_sug;
            dirty = true;
        }
        dirty
    }

    /// Says that another microphone is used, or that none sends anything; true when it did.
    fn tell_mic_notice(&mut self) -> bool {
        let Some(notice) = self.audio_shared.take_mic_notice() else {
            return false;
        };
        let w = Words::new(self.store.lang);
        match notice {
            MicNotice::Replaced(name) => self.push_toast_card(
                toast::ToastTone::Info,
                "mic",
                w.t("Micro basculé", "Microphone switched"),
                Some(w.mic_switched_toast(&name)),
            ),
            MicNotice::Unheard => self.push_toast_card(
                toast::ToastTone::Warn,
                "mic",
                w.mic_unheard(),
                Some(w.t("Choisis-en un autre dans les options du micro.", "Pick another one in the microphone options.").to_string()),
            ),
        }
        // Long enough to be read by someone who is looking at a game.
        if let Some(card) = self.toasts.last_mut() {
            card.expires = Instant::now() + Duration::from_secs(12);
        }
        true
    }

    /// Reports audio device failures (an incident at most 3 times) and sends the audio telemetry.
    fn report_audio_telemetry(&mut self) {
        for (ev, detail) in self.audio_shared.drain_telemetry() {
            let is_non_benign_mic_fail = ev == "mic_open_failed"
                && !matches!(
                    detail.as_str(),
                    "missing" | "denied" | "busy" | "audio_service"
                );
            let is_non_benign_out_fail = matches!(
                ev,
                "output_open_failed"
                    | "output_stream_error"
                    | "output_flapping"
                    | "audio_underrun_burst"
            )
                && !detail.contains("0x80070424")
                && !detail.contains("-2147023836")
                && !detail.contains("0x88890010")
                && !detail.contains("-2004287472")
                && !detail.contains("0x88890004")
                && !detail.contains("-2004287484")
                && !detail.contains("0x8889000A")
                && !detail.contains("0x8889000a")
                && !detail.contains("-2004287478")
                && !detail.contains("No audio output device");
            let is_mic_flapping = ev == "mic_flapping";
            let in_call = self.active_voice_channel.is_some();

            if !self.store.ephemeral {
                if is_non_benign_mic_fail {
                    self.http
                        .report_error_async("audio_mic", self.audio_shared.describe_mic_failure(&detail));
                } else if is_mic_flapping {
                    self.http.report_error_async(
                        "audio_mic",
                        format!("mic_flapping in_call={in_call}: {detail}"),
                    );
                } else if is_non_benign_out_fail {
                    self.http.report_error_async(
                        "audio_output",
                        format!("{ev} in_call={in_call}: {detail}"),
                    );
                }

                // `mic_silent_detected` is a healthy self-healing suggestion (tracked in Admin Audio telemetry)
                // and should not auto-open a bug feedback entry.
                if (is_non_benign_mic_fail || is_mic_flapping || is_non_benign_out_fail)
                    && self.audio_incidents_sent < 3
                {
                    let dedup_key = format!(
                        "{ev}:{}",
                        detail.chars().take(80).collect::<String>()
                    );
                    let ttl = Duration::from_secs(30 * 60);
                    let fresh = self
                        .audio_incident_dedup
                        .get(&dedup_key)
                        .is_none_or(|at| at.elapsed() >= ttl);
                    if fresh {
                        self.audio_incident_dedup.insert(dedup_key, Instant::now());
                        self.audio_incidents_sent += 1;
                        let diagnostics = self.build_diagnostics_snapshot();
                        let http = self.http.clone();
                        let kind = ev.to_string();
                        let det = if is_non_benign_out_fail || is_mic_flapping {
                            format!("in_call={in_call}: {detail}")
                        } else {
                            detail.clone()
                        };
                        let ver = crate::version::app_version().to_string();
                        self.rt_handle.spawn(async move {
                            if let Err(e) = http
                                .send_audio_incident(&kind, &det, &ver, &diagnostics)
                                .await
                            {
                                crate::diag::log(format!("audio-incident send failed: {e}"));
                            }
                        });
                    }
                }
            }
            // The counts take the reason alone, one word: what follows it is for the report.
            let counted = if ev == "mic_open_failed" {
                detail.split(' ').next().unwrap_or_default().to_string()
            } else {
                detail
            };
            self.send_telemetry(ev, counted);
        }
    }

    /// Keeps the wizz shake, settings level meter and recording metrics redrawing, and measures the call's upload every 5 seconds; true when the window must redraw.
    fn tick_meters(&mut self, focused: bool) -> bool {
        let mut dirty = false;
        if self.wizz_until.is_some() {
            dirty = true;
        }
        if self.active_view == ActiveView::Settings
            && self.last_meter_tick.elapsed() >= Duration::from_millis(120)
        {
            self.last_meter_tick = Instant::now();
            dirty = true;
        }
        // The call's upload, every few seconds when visible or sharing (or until first measured):
        // avoids background WebRTC get_stats & disk churn while gaming in the tray.
        if self.livekit_connected
            && (focused || self.sharing_screen || self.store.last_upload_kbps == 0)
            && self.last_upload_ask.elapsed() >= Duration::from_secs(5)
        {
            self.last_upload_ask = Instant::now();
            let _ = self.media_cmd_tx.send(MediaCommand::MeasureUpload);
        }
        if self.recorder.is_recording()
            && self.last_metrics_tick.elapsed() >= Duration::from_secs(1)
        {
            self.last_metrics_tick = Instant::now();
            dirty = true;
        }
        if self.active_view == ActiveView::Door && self.door_step == DoorStep::Code {
            let now = Instant::now();
            let mut door_tick = false;
            if let Some(until) = self.door_otp_cooldown_until {
                if until <= now {
                    self.door_otp_cooldown_until = None;
                    dirty = true;
                } else {
                    door_tick = true;
                }
            }
            if door_tick && self.last_metrics_tick.elapsed() >= Duration::from_secs(1) {
                self.last_metrics_tick = now;
                dirty = true;
            }
        }
        dirty
    }

    fn tick_stream_preview_upload(&mut self) {
        if !self.sharing_screen
            || self.active_voice_is_home
            || !self
                .last_stream_preview_upload
                .map(|t| t.elapsed() >= Duration::from_secs(12))
                .unwrap_or(true)
        {
            return;
        }
        let target = call_upload_target(
            self.voice_space.as_ref().map(|v| (v.url.as_str(), v.upload_token.as_deref())),
            (&self.active_server_url, self.server_upload_token.as_deref()),
        );
        let (Some(ch_id), Some((base, tok))) = (self.active_voice_channel.clone(), target) else {
            return;
        };
        let Some(jpeg) = self.video_stats.take_preview_jpeg() else {
            return;
        };
        self.last_stream_preview_upload = Some(Instant::now());
        let url = format!("{base}/api/stream-preview/{ch_id}");
        self.rt_handle.spawn(async move {
            if let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_secs(4))
                .build()
            {
                let _ = client
                    .post(&url)
                    .header("authorization", format!("Bearer {tok}"))
                    .header("content-type", "image/jpeg")
                    .body(jpeg)
                    .send()
                    .await;
            }
        });
    }

    pub(in crate::ui) fn clear_stream_previews(&mut self) {
        self.hovered_live_preview = None;
        self.hovered_live_preview_card = false;
        self.hovered_live_preview_seq = self.hovered_live_preview_seq.wrapping_add(1);
        self.stream_preview_inflight.clear();
        self.retired_images.extend(self.stream_preview_cache.drain().map(|(_, (image, _))| image));
    }

    pub(in crate::ui) fn request_stream_preview(&mut self, channel_id: &str, member_id: &str) {
        let is_me = self.me.as_deref() == Some(member_id);
        if (is_me && self.watched_videos.contains_key("self"))
            || self.watched_videos.contains_key(member_id)
        {
            return;
        }
        let key = format!("{channel_id}:{member_id}");
        if self
            .stream_preview_cache
            .get(&key)
            .is_some_and(|(_, at)| at.elapsed() < Duration::from_secs(10))
        {
            return;
        }
        // An expired picture must disappear even if the refresh fails or is refused.
        if let Some((old, _)) = self.stream_preview_cache.remove(&key) {
            self.retired_images.push(old);
        }
        let Some(tok) = self.server_upload_token.clone() else { return };
        let base = self.active_server_url.trim_end_matches('/').to_string();
        if base.is_empty() || self.stream_preview_inflight.contains_key(&key) {
            return;
        }
        // Each new hover has its own sequence, including after a stop and immediate restart.
        let request = self.hovered_live_preview_seq;
        self.stream_preview_inflight.insert(key.clone(), request);
        let url = format!("{base}/api/stream-preview/{channel_id}/{member_id}");
        let tx = self.async_tx.clone();
        self.rt_handle.spawn(async move {
            let decoded = async {
                let client = reqwest::Client::builder()
                    .timeout(Duration::from_secs(3))
                    .build()
                    .ok()?;
                let resp = client
                    .get(&url)
                    .header("authorization", format!("Bearer {tok}"))
                    .send()
                    .await
                    .ok()?;
                if !resp.status().is_success() {
                    return None;
                }
                let bytes = resp.bytes().await.ok()?;
                let dyn_img = image::load_from_memory(&bytes).ok()?;
                let rgba = dyn_img.to_rgba8();
                let (w, h) = rgba.dimensions();
                if w == 0 || h == 0 {
                    return None;
                }
                let mut bgra = rgba.into_raw();
                for px in bgra.chunks_exact_mut(4) {
                    px.swap(0, 2);
                }
                crate::video::bgra_to_render_image(w, h, bgra)
            }
            .await;
            let _ = tx.send(AsyncResult::StreamPreviewLoaded {
                key,
                request,
                image: decoded,
            });
        });
    }
}

/// Where an upload of the call goes: the address and the token of one same server, the one kept for the call, else
/// the one shown. Nothing when that server gave no token: another server's is never sent to it.
fn call_upload_target(kept: Option<(&str, Option<&str>)>, shown: (&str, Option<&str>)) -> Option<(String, String)> {
    let (url, token) = kept.unwrap_or(shown);
    let base = url.trim_end_matches('/');
    let token = token.filter(|_| !base.is_empty())?;
    Some((base.to_string(), token.to_string()))
}

/// Takes out of `list` what `keep` refuses; true when something went.
fn keep_only<T>(list: &mut Vec<T>, keep: impl FnMut(&T) -> bool) -> bool {
    let before = list.len();
    list.retain(keep);
    list.len() != before
}

/// The pictures of our own share made for the main window. Beside a game, on another screen, one still sees what
/// friends see, in fewer pictures; a game over Rooftop has all the power: none but the first one, or the share has
/// no tile and no button to stop it.
fn own_preview_mode(in_view: bool, focused: bool, in_sight: bool, has_picture: bool) -> u8 {
    if !in_view {
        PREVIEW_MODE_OFF
    } else if focused || !has_picture {
        PREVIEW_MODE_ACTIVE
    } else if in_sight {
        PREVIEW_MODE_BACKGROUND
    } else {
        PREVIEW_MODE_OFF
    }
}

#[cfg(test)]
mod tests {
    use super::{
        PREVIEW_MODE_ACTIVE, PREVIEW_MODE_BACKGROUND, PREVIEW_MODE_OFF, call_upload_target, own_preview_mode,
    };

    /// Dec. 2026: a game took the focus before the first picture, and one's own share had no tile to stop it from.
    #[test]
    fn ones_own_share_gets_its_first_picture_without_the_focus() {
        assert_eq!(own_preview_mode(true, false, false, false), PREVIEW_MODE_ACTIVE, "no picture yet");
        assert_eq!(own_preview_mode(true, false, false, true), PREVIEW_MODE_OFF, "a game over it: the picture stays");
        assert_eq!(own_preview_mode(true, true, true, true), PREVIEW_MODE_ACTIVE);
        assert_eq!(own_preview_mode(false, true, true, false), PREVIEW_MODE_OFF, "another page, or down by the clock");
    }

    /// Dec. 2026: Rooftop on a second screen, one's own share stood still as soon as the game was clicked.
    #[test]
    fn ones_own_share_goes_on_beside_a_game() {
        assert_eq!(own_preview_mode(true, false, true, true), PREVIEW_MODE_BACKGROUND);
    }

    #[test]
    fn a_call_upload_never_takes_the_token_of_the_server_shown() {
        let shown = ("https://b.example/", Some("token-b"));
        let to = |base: &str, token: &str| Some((base.to_string(), token.to_string()));
        assert_eq!(call_upload_target(None, shown), to("https://b.example", "token-b"));
        assert_eq!(call_upload_target(Some(("https://a.example/", Some("token-a"))), shown), to("https://a.example", "token-a"));
        assert_eq!(call_upload_target(Some(("https://a.example", None)), shown), None);
        assert_eq!(call_upload_target(None, ("", Some("token-b"))), None);
        assert_eq!(call_upload_target(None, ("https://b.example", None)), None);
    }
}
