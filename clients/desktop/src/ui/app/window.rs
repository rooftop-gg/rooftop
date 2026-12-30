//! The window itself: its size and place, closing it, the tray, the startup cache, how often it refreshes.
use crate::ui::*;

pub(in crate::ui) fn startup_cache_matches_target(
    active_server_url: &str,
    cache_server_url: &str,
) -> bool {
    active_server_url.trim().is_empty()
        || crate::store::same_server_url(active_server_url, cache_server_url)
}

impl RooftopApp {
    /// Notes the window's size and place in the settings, without writing them; true when they changed.
    /// Hidden, minimized or full screen, the last good ones stay.
    pub fn save_window_geometry(&mut self, window: &Window, cx: &App) -> bool {
        // Never shown yet (started hidden), the window is not at its place.
        if self.window_hidden_to_tray || self.settle_when_shown {
            return false;
        }
        window_place::seen(window, cx).is_some_and(|seen| window_place::remember(&mut self.store, &seen))
    }

    /// Writes the window's place once it has rested a second: never during a drag nor the system's animation,
    /// and early enough for a crash or an update to find it on disk.
    pub(in crate::ui) fn save_window_geometry_if_due(&mut self, window: &Window, cx: &App) {
        let rested = self.window_moved_at.is_some_and(|at| at.elapsed() >= Duration::from_secs(1));
        if !rested || !window.is_visible() {
            return;
        }
        self.window_moved_at = None;
        if self.save_window_geometry(window, cx) {
            self.store.save();
        }
    }

    pub fn prepare_clean_quit(&mut self, window: &Window, cx: &App) {
        self.prepare_clean_quit_inner(Some(window), cx);
    }

    /// Windowless quit path (macOS Dock Quit, menu bar Quit, or update restart via `on_app_quit`):
    /// runs the exact same idempotent call/media/tray teardown without needing a live `Window`.
    pub fn prepare_clean_quit_without_window(&mut self, cx: &App) {
        self.prepare_clean_quit_inner(None, cx);
    }

    fn prepare_clean_quit_inner(&mut self, window: Option<&Window>, cx: &App) {
        if self.clean_quit_done {
            return;
        }
        self.clean_quit_done = true;
        crate::crash_guard::note_closing();
        if let Some(window) = window {
            self.save_window_geometry(window, cx);
        }
        self.flush_startup_cache(true);
        self.save_recording_before_exit();
        // A message deleted just before leaving is deleted: its order goes out before the app does.
        if self.settle_delete() {
            std::thread::sleep(Duration::from_millis(200));
        }
        let was_in_voice = self.active_voice_channel.is_some();
        if was_in_voice {
            // Skip playing a fresh hangup cue right as CoreAudio output is about to tear down.
            self.leave_voice_with_cue(false);
        }
        self.stop_mic_test();
        self.stop_cam_preview();
        self.watch_host.shutdown_sync();
        crate::watch::shutdown_all_cdp_browsers_sync();
        self.cleanup_e2ee_temp_files();
        if let Some(window) = window
            && should_clear_unread_badge_on_quit(
                self.last_unread_badge,
                self.store.ephemeral,
                self.audit_scene.is_some(),
            )
        {
            os_shell::clear_unread_badge_sync(window);
            self.last_unread_badge = Some(0);
        }
        os_shell::destroy_system_tray();
        self.store.save();
        // Synchronously wait (bounded) for LiveKit/mic/camera teardown so CoreAudio & WebRTC
        // settle cleanly before process termination (critical on macOS `NSApplication::terminate:`).
        let ack = crate::livekit_client::ShutdownAck::new();
        if self.media_cmd_tx.send(MediaCommand::Shutdown(ack.clone())).is_ok() {
            let _ = ack.wait_timeout(Duration::from_millis(650));
        }
        // Give WS `voice: null` a brief grace window to flush before process exit.
        if was_in_voice {
            std::thread::sleep(Duration::from_millis(60));
        }
        // Mark clean exit once all teardown steps succeeded so normal window close / quit
        // never produces a false `dirty_exit` if the OS exits before `on_app_quit`.
        crate::crash_guard::mark_clean_exit();
    }

    /// Removes a single space's cached snapshot from disk (on refusal, leave, or eviction).
    pub(in crate::ui) fn remove_space_disk_cache(&self, url: &str) {
        if self.store.ephemeral || self.audit_scene.is_some() || url.trim().is_empty() {
            return;
        }
        if let Some(cookie) = self.store.account_cookie.as_deref() {
            crate::startup_cache::remove_space(cookie, url);
        }
    }

    /// Rehydrate the last-known real account snapshot (Home + optional active Space) on frame 1
    /// so startup is never blank and cached conversations/servers are immediately readable offline.
    pub(in crate::ui) fn apply_startup_cache(
        &mut self,
        home: crate::startup_cache::HomeCache,
        space: Option<crate::startup_cache::SpaceDiskCache>,
    ) {
        let has_home_data = !home.friends.is_empty()
            || !home.dm_groups.is_empty()
            || !home.spaces.is_empty()
            || !home.dm_notes.is_empty();
        let has_space_data = space.as_ref().is_some_and(|s| !s.channels.is_empty());
        if !has_home_data && !has_space_data {
            return;
        }
        self.hydrated_from_cache = true;
        if self.home_me.is_none() {
            self.home_me = home.home_me;
        }
        if self.my_avatar.is_none() {
            self.my_avatar = home.my_avatar;
        }
        if !home.spaces.is_empty() {
            self.spaces = home.spaces;
        }
        self.friends = home.friends;
        self.dm_groups = home.dm_groups;
        self.dm_notes = home.dm_notes;
        self.dm_has_more = home.dm_has_more;
        self.dm_synced_id = home.dm_synced_id;
        self.dm_synced_at_ms = home.dm_synced_at_ms;
        self.last_dm = home.last_dm;
        if let Some(me) = self.home_me.clone() {
            self.init_home_e2ee_offline(&me);
        }
        if self.resume_pending.is_some() {
            self.left_tab = if home.left_tab == "friends" {
                LeftTab::Friends
            } else {
                LeftTab::Rooms
            };
        } else if matches!(self.active_view, ActiveView::Place) {
            // Rooftop opens on Messages: a conversation left open comes back, a room does not.
            if let Some(with) = startup_cache_open_dm(&home.active_kind, self.last_dm.as_deref()) {
                self.active_view = ActiveView::Dm { with };
                self.pin_chat_to_bottom();
            }
        }

        let Some(space) = space else {
            return;
        };
        if space.channels.is_empty() {
            return;
        }
        // When an update restart is resuming a different server (`active_server_url` already set by
        // `restore_update_resume`), never paint another server's cached rooms/members over that target space.
        if !startup_cache_matches_target(&self.active_server_url, &space.server_url) {
            return;
        }
        if self.store.hub_left
            && crate::store::space_slug(&self.http.front_url, &space.server_url).as_deref()
                == Some("hub")
        {
            return;
        }
        if self.active_server_url.trim().is_empty() && !space.server_url.trim().is_empty() {
            self.active_server_url = space.server_url.clone();
        }
        let space_url = space.server_url.clone();
        let snap = CachedSpace::from_disk(space);
        let pri = snap
            .last_room
            .as_deref()
            .and_then(|rid| room_text_in(&snap.channels, rid))
            .or_else(|| snap.last_room.clone());
        if !space_url.trim().is_empty() {
            self.space_cache.insert(&space_url, snap.clone(), pri.as_deref());
        }
        self.apply_cached_space_snapshot(snap, &space_url);
    }

    pub(in crate::ui) fn apply_cached_space_snapshot(&mut self, snap: CachedSpace, space_url: &str) {
        self.me = snap.me;
        self.server_info = snap.info;
        self.channels = snap.channels;
        self.categories = snap.categories;
        self.roles = snap.roles;
        self.custom_emojis = snap.custom_emojis;
        self.server_events = snap.server_events;
        self.members = snap.members;
        self.last_room = snap.last_room;
        self.messages = snap.messages;
        self.room_has_more = snap.room_has_more;
        self.room_synced_id = snap.room_synced_id;
        self.room_synced_at_ms = snap.room_synced_at_ms;
        self.room_unread = snap.room_unread;
        self.room_mentions = snap.room_mentions;
        self.room_fresh_id = snap.room_fresh_id;
        self.room_reads = snap.room_reads;
        if let Some(me) = self.me.clone() {
            let target_url = if !space_url.trim().is_empty() {
                space_url.to_string()
            } else {
                self.active_server_url.clone()
            };
            if !target_url.trim().is_empty() {
                self.init_place_e2ee_offline_if_needed(&target_url, &me);
                self.pin_encrypted_channels_from_list();
            }
        }
    }

    pub(in crate::ui) fn mark_startup_cache_dirty(&mut self) {
        if !self.store.ephemeral && self.audit_scene.is_none() {
            self.startup_cache_dirty = true;
        }
    }

    pub(in crate::ui) fn build_home_cache(
        &self,
        cookie: &str,
        now_ms: u64,
    ) -> Option<crate::startup_cache::HomeCache> {
        if !self.home_synced && !self.hydrated_from_cache {
            return None;
        }
        let mut cache = crate::startup_cache::HomeCache {
            version: crate::startup_cache::CACHE_VERSION,
            saved_at_ms: now_ms,
            account_fingerprint: crate::startup_cache::account_fingerprint(cookie),
            home_me: self.home_me.clone(),
            my_avatar: self.my_avatar.clone(),
            left_tab: match self.left_tab {
                LeftTab::Rooms => "rooms".to_string(),
                LeftTab::Friends => "friends".to_string(),
            },
            active_kind: match self.active_view {
                ActiveView::Dm { .. } => "dm".to_string(),
                ActiveView::Room { .. } => "room".to_string(),
                ActiveView::Home => "home".to_string(),
                _ => "place".to_string(),
            },
            last_server_url: (!self.active_server_url.trim().is_empty())
                .then(|| self.active_server_url.clone()),
            last_dm: self.last_dm.clone(),
            spaces: self.spaces.clone(),
            friends: self.friends.clone(),
            dm_groups: self.dm_groups.clone(),
            dm_notes: self.dm_notes.clone(),
            dm_has_more: self.dm_has_more.clone(),
            dm_synced_id: self.dm_synced_id.clone(),
            dm_synced_at_ms: self.dm_synced_at_ms.clone(),
        };
        cache.sanitize();
        Some(cache)
    }

    pub(in crate::ui) fn build_space_disk_cache(
        &self,
        cookie: &str,
        now_ms: u64,
    ) -> Option<crate::startup_cache::SpaceDiskCache> {
        if !self.rooms_synced
            || self.channels.is_empty()
            || self.active_server_url.trim().is_empty()
        {
            return None;
        }
        let mut cache = crate::startup_cache::SpaceDiskCache {
            version: crate::startup_cache::CACHE_VERSION,
            saved_at_ms: now_ms,
            account_fingerprint: crate::startup_cache::account_fingerprint(cookie),
            server_url: self.active_server_url.clone(),
            me: self.me.clone(),
            info: self.server_info.clone(),
            channels: self.channels.clone(),
            categories: self.categories.clone(),
            roles: self.roles.clone(),
            custom_emojis: self.custom_emojis.clone(),
            members: self.members.values().cloned().collect(),
            last_room: self.last_room.clone(),
            messages: self.messages.clone(),
            room_has_more: self.room_has_more.clone(),
            room_synced_id: self.room_synced_id.clone(),
            room_synced_at_ms: self.room_synced_at_ms.clone(),
            room_reads: self.room_reads.clone(),
        };
        cache.sanitize();
        Some(cache)
    }

    pub fn flush_startup_cache(&mut self, sync: bool) {
        self.startup_cache_dirty = false;
        if self.store.ephemeral || self.audit_scene.is_some() {
            return;
        }
        let Some(cookie) = self.store.account_cookie.as_deref() else {
            return;
        };
        if !self.rooms_synced && !self.home_synced {
            return;
        }
        let now_ms = unix_now_ms();
        let mut home_cache = self.build_home_cache(cookie, now_ms);
        let mut space_cache = self.build_space_disk_cache(cookie, now_ms);
        if home_cache.is_none() && space_cache.is_none() {
            return;
        }
        self.last_cache_save = Instant::now();
        if sync {
            if let Some(ref mut hc) = home_cache {
                hc.save_sync();
            }
            if let Some(ref mut sc) = space_cache {
                sc.save_sync();
            }
        } else {
            let cache_gen = crate::startup_cache::current_generation();
            // Write off the UI thread so periodic saves never cause frame drops, while guarding
            // against racing a concurrent sign-out `clear()`.
            self.rt_handle.spawn_blocking(move || {
                if let Some(mut hc) = home_cache {
                    hc.save_if_generation(cache_gen);
                }
                if let Some(mut sc) = space_cache {
                    sc.save_if_generation(cache_gen);
                }
            });
        }
    }

    /// What the cross does now, from the drawn button and from the system's own (Windows caption, macOS, Alt+F4).
    pub fn close_step_now(&self) -> CloseStep {
        close_step(
            self.store.close_action,
            matches!(self.update_status, UpdateStatus::Installing { .. }),
            self.store.ephemeral || self.audit_scene.is_some(),
        )
    }

    pub fn apply_close_action(&mut self, action: CloseAction) {
        self.store.close_action = action;
        self.store.save();
    }

    pub fn should_minimize_to_tray(&self) -> bool {
        self.store.minimize_to_tray
            && !self.store.ephemeral
            && self.audit_scene.is_none()
            && self.active_view != ActiveView::Door
            && os_shell::tray_is_available()
    }

    pub(in crate::ui) fn pump_interval_ms(&self) -> u64 {
        let has_video = !self.watched_videos.is_empty()
            || !self.peer_cams.is_empty()
            || self.local_cam_frame.is_some()
            || self.cam_preview_frame.is_some()
            || self.watch_host.has_live_surface()
            || self.inline_video_embed_url.is_some()
            || self.reboot_notice.is_some()
            || self.wizz_until.is_some();
        // From the press on a room to the press on leave: a call that is coming back needs its messages at once.
        let active_session = self.active_voice_channel.is_some()
            || self.recorder.is_recording()
            || self.msg_search_due.is_some()
            || self.active_view == ActiveView::Settings;
        compute_pump_interval_ms(
            !self.stream_popouts.is_empty(),
            self.window_hidden_to_tray,
            self.overlay_window.is_some(),
            has_video,
            self.last_window_focused,
            active_session,
        )
    }

    pub(in crate::ui) fn sync_hidden_video(&mut self) {
        let hidden = self.window_hidden_to_tray;
        let keep_peers: HashSet<String> = self
            .stream_popouts
            .keys()
            .filter(|k| k.as_str() != "self")
            .cloned()
            .collect();
        if self.last_hidden_video.0 != hidden || self.last_hidden_video.1 != keep_peers {
            self.last_hidden_video = (hidden, keep_peers.clone());
            if hidden
                && self.livekit_connected
                && !self.tray_idle_telemetry_sent
                && (!self.watched_videos.is_empty() || !self.peer_cams.is_empty())
            {
                self.tray_idle_telemetry_sent = true;
                self.audio_shared
                    .push_telemetry("perf_ui_idle_mode", "tray_paused".to_string());
            }
            let _ = self.media_cmd_tx.send(MediaCommand::SetHiddenVideo {
                hidden,
                keep_peers,
            });
        }
    }

    pub fn hide_to_tray(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.save_window_geometry(window, cx);
        self.flush_startup_cache(false);
        self.stop_mic_test();
        self.stop_cam_preview();
        self.set_hotkey_capture(None);
        self.window_hidden_to_tray = true;
        self.last_window_focused = false;
        self.audio_shared
            .hotkey_window_focused
            .store(false, Ordering::Relaxed);
        if !self.store.tray_hide_notice_seen {
            self.store.tray_hide_notice_seen = true;
            self.store.save();
            if self.store.notify_desktop {
                let w = Words::new(self.store.lang);
                os_shell::notify_desktop(w.tray_bg_notice_title(), w.tray_bg_notice_body());
            }
        } else {
            self.store.save();
        }
        window.set_visible(false);
        self.sync_hidden_video();
        self.sync_watch_host();
        self.sync_overlay(cx);
    }

    /// Shows the window as it was, maximized included.
    pub(in crate::ui) fn reveal_window(&mut self, window: &mut Window, cx: &App) {
        if std::mem::take(&mut self.settle_when_shown) {
            window.set_visible(true);
            // Hours may have passed: another scale, or a screen turned on since.
            window_place::Settle::now(&self.store, cx).apply(window, cx);
            return;
        }
        #[cfg(windows)]
        os_shell::show_window_as_it_was(window, cx);
        #[cfg(not(windows))]
        window.set_visible(true);
    }

    pub fn show_from_tray(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.window_hidden_to_tray = false;
        self.sync_hidden_video();
        self.reveal_window(window, cx);
        cx.activate(true);
        window.activate();
        cx.notify();
    }

    pub fn handle_window_close(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.close_step_now() {
            CloseStep::Minimize => window.minimize_window(),
            CloseStep::Quit => self.request_quit(window, cx),
        }
    }

    pub fn handle_window_minimize(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.should_minimize_to_tray() {
            self.hide_to_tray(window, cx);
        } else {
            window.minimize_window();
        }
    }

    pub fn apply_launch_at_startup(&mut self, enabled: bool) {
        self.store.launch_at_startup = enabled;
        self.store.startup_prompt_seen = true;
        if !self.store.ephemeral {
            let _ = crate::autostart::set_enabled_with_options(enabled, self.store.start_minimized);
        }
        self.store.save();
    }

    pub fn apply_start_minimized(&mut self, minimized: bool) {
        self.store.start_minimized = minimized;
        if self.store.launch_at_startup && !self.store.ephemeral {
            let _ = crate::autostart::set_enabled_with_options(true, minimized);
        }
        self.store.save();
    }

    pub fn apply_minimize_to_tray(&mut self, enabled: bool) {
        self.store.minimize_to_tray = enabled;
        self.store.save();
    }
}

/// Computes the background event-pump wake interval in milliseconds.
/// Keeps video/popouts at 60 Hz (16 ms) and active voice/settings/search at 30 Hz (33 ms),
/// while stepping idle focused chat down to ~16 Hz (60 ms) since GPUI dispatches keyboard,
/// mouse, and async notifications directly without polling. In a call, never slower than that, behind a game or in the
/// tray: the keys of whoever comes and goes pass by here, and until they are in place the others are not heard.
pub(in crate::ui) fn compute_pump_interval_ms(
    has_popouts: bool,
    hidden_to_tray: bool,
    has_overlay: bool,
    has_video: bool,
    focused: bool,
    active_session: bool,
) -> u64 {
    if has_popouts {
        return 16;
    }
    if hidden_to_tray {
        return if has_overlay || active_session { 60 } else { 250 };
    }
    if has_video {
        16
    } else if focused && active_session {
        33
    } else if focused || has_overlay || active_session {
        60
    } else {
        120
    }
}

#[cfg(test)]
mod pump_interval_tests {
    use super::compute_pump_interval_ms;

    #[test]
    fn pump_interval_steps_down_when_idle_and_stays_fast_for_video_and_active_voice() {
        assert_eq!(compute_pump_interval_ms(true, false, false, false, true, false), 16);
        assert_eq!(compute_pump_interval_ms(false, false, false, true, true, false), 16);
        assert_eq!(compute_pump_interval_ms(false, false, false, false, true, true), 33);
        assert_eq!(compute_pump_interval_ms(false, false, false, false, true, false), 60);
        assert_eq!(compute_pump_interval_ms(false, false, false, false, false, false), 120);
        assert_eq!(compute_pump_interval_ms(false, false, true, false, false, false), 60);
        assert_eq!(compute_pump_interval_ms(false, true, false, false, false, false), 250);
        assert_eq!(compute_pump_interval_ms(false, true, true, false, false, false), 60);
        assert_eq!(compute_pump_interval_ms(false, false, false, false, false, true), 60, "in a call behind a game");
        assert_eq!(compute_pump_interval_ms(false, true, false, false, false, true), 60, "in a call from the tray");
    }
}
