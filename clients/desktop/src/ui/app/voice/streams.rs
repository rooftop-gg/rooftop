//! Streams: big or grid, popped out windows, who watches, quality.
use crate::ui::*;

/// Top `(height, fps)` actually leaving the streamer, parsed from announced layers (`"360p30,720p60,1080p60"`).
pub(in crate::ui) fn live_screen_top_layer_of(share_layers: Option<&str>) -> Option<(u32, u32)> {
    share_layers
        .map(crate::screen_quality::read_layers)
        .and_then(|layers| layers.last().copied())
}

/// Effective source height (physical pixels) used to decide which screen-share resolutions
/// (`480p`..`1440p`) are offered and valid.
///
/// Priority:
/// 1. Live captured raw frame height while actively sharing (once the current share has started).
/// 2. Selected capture target's pixel height (during share start / switch before frame 1 arrives).
/// 3. Tallest connected display on this machine (Settings, Share Picker, Wayland before frame 1).
/// 4. Persisted `store.screen_source_height` only when OS display height is unavailable.
pub(in crate::ui) fn resolve_screen_source_height(
    sharing_screen: bool,
    share_source_confirmed: bool,
    live_capture_height: u32,
    active_target_height: u32,
    display_max_height: u32,
    stored_source_height: u32,
) -> u32 {
    if sharing_screen && share_source_confirmed && live_capture_height > 0 {
        return live_capture_height;
    }
    if active_target_height > 0 {
        return active_target_height;
    }
    if display_max_height > 0 {
        return display_max_height;
    }
    stored_source_height
}

/// Source height used in the Share Picker modal: always considers the user's connected displays
/// and the highlighted capture target, even while switching from an active smaller stream.
pub(in crate::ui) fn picker_screen_source_height_of(
    selected_pixel_height: u32,
    display_max_height: u32,
    stored_source_height: u32,
) -> u32 {
    let best = selected_pixel_height.max(display_max_height);
    if best > 0 { best } else { stored_source_height }
}

/// True when changing size/fps must restart the active share: either the desired `ScreenSend`
/// changed, or the live published top layer differs from the effective requested choice (for
/// example when `screen_fps` was already saved as 60 while the running stream was capped at
/// 1080p30 and hardware encoding is enabled or being explicitly retried).
pub(in crate::ui) fn should_restart_share_for_quality(
    before: crate::screen_quality::ScreenSend,
    after: crate::screen_quality::ScreenSend,
    live_layers: Option<&str>,
    source_height: u32,
    effective_hw: bool,
) -> bool {
    if after != before {
        return true;
    }
    let Some((top_h, top_f)) = live_screen_top_layer_of(live_layers) else {
        return false;
    };
    let expected_h = if source_height > 0 {
        after.choice.size.min(source_height)
    } else {
        after.choice.size
    };
    let expected_f = if effective_hw {
        after.choice.fps
    } else {
        after.choice.fps.min(30)
    };
    top_h != expected_h || top_f != expected_f
}

impl RooftopApp {
    /// How the focused stream is shown right now: only while its picture is there and its call is
    /// the open view.
    pub fn active_stream_mode(&self) -> Option<stream_view::StreamMode> {
        let f = self.stream_focus.as_ref()?;
        if f.peer == crate::watch::WATCH_STREAM_KEY {
            return (self.active_watch_in_open_room().is_some() && !self.is_watch_popped_out())
                .then_some(f.mode);
        }
        let has_video = if let Some(cam_key) = f.peer.strip_prefix("cam:") {
            if cam_key == "self" {
                self.local_cam_frame.is_some()
            } else {
                self.peer_cams.contains_key(cam_key)
            }
        } else {
            self.watched_videos.contains_key(&f.peer)
        };
        if !has_video {
            return None;
        }
        let on_call_view = match &self.active_view {
            ActiveView::Room {
                channel_id,
                read_only,
            } => {
                !*read_only
                    && !self.active_voice_is_home
                    && self.active_voice_channel.as_deref() == Some(channel_id.as_str())
            }
            ActiveView::Dm { with } => {
                self.active_voice_is_home
                    && self.active_voice_channel.as_deref() == Some(with.as_str())
            }
            _ => false,
        };
        on_call_view.then_some(f.mode)
    }

    /// The stream watched large in this mode, if any.
    pub fn focused_stream(&self, mode: stream_view::StreamMode) -> Option<&str> {
        if self.active_stream_mode() == Some(mode) {
            self.stream_focus.as_ref().map(|f| f.peer.as_str())
        } else {
            None
        }
    }

    /// A stream's fullscreen button, or its double click.
    pub fn toggle_stream_mode(&mut self, peer_id: &str, mode: stream_view::StreamMode) {
        self.stream_click_due = None;
        self.stream_focus = stream_view::toggle(&self.stream_focus, peer_id, mode);
    }

    /// « Mettre en grand » / « Revenir à la grille »: a stream goes big, or back to the grid.
    /// `streams`: how many streams the call shows.
    pub fn click_stream(&mut self, peer_id: &str, streams: usize) {
        self.stream_click_due = None;
        self.stream_focus = stream_view::click_stream(&self.stream_focus, peer_id, streams, peer_id == "self");
    }

    /// A click on a stream's picture: the same, once no second click came to put it in fullscreen.
    pub fn click_stream_picture(&mut self, peer_id: &str, streams: usize, clicks: usize) {
        if clicks >= 2 {
            self.toggle_stream_mode(peer_id, stream_view::StreamMode::Fullscreen);
            return;
        }
        let next = stream_view::click_stream(&self.stream_focus, peer_id, streams, peer_id == "self");
        self.stream_click_due = (next != self.stream_focus).then(|| (next, Instant::now() + Duration::from_millis(250)));
    }

    pub fn watch_stream(&mut self, peer_id: &str) {
        if peer_id != "self" && self.active_voice_channel.is_none() {
            return;
        }
        let remote_count = self
            .watching_streams
            .iter()
            .filter(|id| id.as_str() != "self")
            .count();
        if peer_id != "self"
            && !self.watching_streams.contains(peer_id)
            && remote_count >= stream_view::MAX_WATCHED_STREAMS
        {
            if let Some(drop_id) = self
                .watching_streams
                .iter()
                .find(|id| id.as_str() != "self" && !self.stream_popouts.contains_key(id.as_str()))
                .or_else(|| self.watching_streams.iter().find(|id| id.as_str() != "self"))
                .cloned()
            {
                self.watching_streams.remove(&drop_id);
                self.watching_since.remove(&drop_id);
                self.mark_popout_closed(&drop_id);
                if let Some(prev) = self.watched_videos.remove(&drop_id) {
                    self.retired_images.push(prev.image);
                }
            }
        }
        self.watching_streams.insert(peer_id.to_string());
        if peer_id != "self" {
            self.watching_since.insert(peer_id.to_string(), Instant::now());
        }
        self.live_toasts.retain(|(pid, _, _)| pid != peer_id);
        let remote_watched: HashSet<String> = self
            .watching_streams
            .iter()
            .filter(|id| id.as_str() != "self")
            .cloned()
            .collect();
        let _ = self
            .media_cmd_tx
            .send(MediaCommand::SetWatchedStreams(remote_watched));
        self.broadcast_watching_streams();
        self.play_ui_cue("tick");
    }

    /// Force an immediate SFU unsubscribe/re-subscribe bounce + `"watch"` wake-up for a stalled stream.
    pub fn retry_watch_stream(&mut self, peer_id: &str) {
        if peer_id == "self" || self.active_voice_channel.is_none() {
            return;
        }
        self.watching_streams.insert(peer_id.to_string());
        self.watching_since.insert(peer_id.to_string(), Instant::now());
        if let Some(prev) = self.watched_videos.remove(peer_id) {
            self.retired_images.push(prev.image);
        }
        let _ = self
            .media_cmd_tx
            .send(MediaCommand::RetryWatchStream(peer_id.to_string()));
        self.broadcast_watching_streams();
        self.play_ui_cue("tick");
    }

    /// The peer still says it shares its screen in our voice room (its share may be restarting).
    pub(in crate::ui) fn announces_screen(&self, peer_id: &str) -> bool {
        self.voice_members().get(peer_id).and_then(|m| m.voice.as_ref()).is_some_and(|v| {
            v.screen == Some(true) && Some(v.channel.as_str()) == self.active_voice_channel.as_deref()
        })
    }

    pub fn unwatch_stream(&mut self, peer_id: &str) {
        self.watching_streams.remove(peer_id);
        self.watching_since.remove(peer_id);
        self.mark_popout_closed(peer_id);
        stream_view::forget_peer(&mut self.stream_focus, peer_id);
        if let Some(prev) = self.watched_videos.remove(peer_id) {
            self.retired_images.push(prev.image);
        }
        let remote_watched: HashSet<String> = self
            .watching_streams
            .iter()
            .filter(|id| id.as_str() != "self")
            .cloned()
            .collect();
        let _ = self
            .media_cmd_tx
            .send(MediaCommand::SetWatchedStreams(remote_watched));
        self.broadcast_watching_streams();
    }

    pub(in crate::ui) fn collect_popout_displays(cx: &App) -> Vec<PopoutDisplayInfo> {
        cx.displays()
            .into_iter()
            .enumerate()
            .map(|(index, d)| {
                let h: f32 = d.bounds().size.height.into();
                PopoutDisplayInfo {
                    index,
                    height: h.round().max(0.0) as u32,
                }
            })
            .collect()
    }

    pub(in crate::ui) fn build_popout_snapshot(&self, peer_key: &str, display_idx: usize, displays: Vec<PopoutDisplayInfo>) -> PopoutSnapshot {
        if peer_key == crate::watch::WATCH_STREAM_KEY {
            let fr = self.watch_host.current_frame();
            let title = self
                .active_watch_in_open_room()
                .map(|(_, ws)| ws.title.clone())
                .unwrap_or_else(|| "Watch Together".to_string());
            let qual_label = fr
                .as_ref()
                .map(|f| {
                    if f.fps > 0 {
                        format!("{}p{}", f.height, f.fps)
                    } else {
                        format!("{}p", f.height)
                    }
                })
                .unwrap_or_default();
            return PopoutSnapshot {
                peer_key: crate::watch::WATCH_STREAM_KEY.to_string(),
                peer_name: title,
                share_label: "Watch Together".to_string(),
                frame: fr.map(|f| f.image),
                qual_label,
                has_audio: true,
                audio_muted: self.watch_muted
                    || self.audio_shared.deafened.load(Ordering::Relaxed),
                audio_volume: self.watch_volume_pct as f32 / 100.0,
                audio_volume_max: 1.0,
                always_on_top: false,
                is_local: false,
                display_idx,
                displays,
                is_en: self.store.lang == Lang::En,
                closed: false,
                font_scale: self.store.font_scale(),
            };
        }
        let is_local = peer_key == "self" || self.me.as_deref() == Some(peer_key);
        let lookup_key = if is_local { "self" } else { peer_key };
        let frame_entry = self.watched_videos.get(lookup_key);
        let peer_name = if is_local {
            self.display_name()
        } else {
            frame_entry
                .map(|f| f.peer_name.clone())
                .filter(|s| !s.is_empty())
                .or_else(|| self.members.get(lookup_key).map(|m| m.name.clone()))
                .or_else(|| {
                    self.live_peers
                        .iter()
                        .find(|p| p.id == lookup_key)
                        .map(|p| p.name.clone())
                })
                .unwrap_or_else(|| lookup_key.to_string())
        };
        let lp = self.audio_shared.get_peer_listen(lookup_key);
        let has_audio = if is_local {
            self.share_has_sound()
        } else {
            self.live_peers
                .iter()
                .any(|p| p.id == lookup_key && p.has_screen_audio)
        };
        let audio_muted = if is_local {
            self.audio_shared.share_audio_muted.load(Ordering::Relaxed)
        } else {
            lp.screen_muted
        };
        let qual_label = if let Some(fr) = frame_entry {
            let fps_val = if is_local {
                self.video_stats.outbound_fps.load(Ordering::Relaxed)
            } else {
                self.video_stats.inbound_fps.load(Ordering::Relaxed).max(fr.fps)
            };
            if fr.height > 0 && fps_val > 0 {
                format!("{}p{}", fr.height, fps_val)
            } else if fr.height > 0 {
                format!("{}p", fr.height)
            } else {
                String::new()
            }
        } else {
            String::new()
        };
        PopoutSnapshot {
            peer_key: lookup_key.to_string(),
            peer_name,
            share_label: if is_local { self.share_label.clone() } else { String::new() },
            frame: frame_entry.map(|f| f.image.clone()),
            qual_label,
            has_audio,
            audio_muted,
            audio_volume: if is_local { 1.0 } else { lp.screen_volume },
            audio_volume_max: 2.0,
            always_on_top: false,
            is_local,
            display_idx,
            displays,
            is_en: self.store.lang == Lang::En,
            closed: false,
            font_scale: self.store.font_scale(),
        }
    }

    pub fn popout_stream(
        &mut self,
        peer_key: &str,
        display_idx: Option<usize>,
        start_fullscreen: bool,
        cx: &mut Context<Self>,
    ) {
        let key = if peer_key == "self" || self.me.as_deref() == Some(peer_key) {
            "self".to_string()
        } else {
            peer_key.to_string()
        };
        if key != "self"
            && key != crate::watch::WATCH_STREAM_KEY
            && !self.watching_streams.contains(&key)
        {
            self.watch_stream(&key);
        }
        stream_view::forget_peer(&mut self.stream_focus, &key);

        let os_displays = cx.displays();
        let avoid_idx = self
            .main_display_id
            .and_then(|mid| os_displays.iter().position(|d| d.id() == mid))
            .or_else(|| {
                let primary_id = cx.primary_display().map(|d| d.id());
                os_displays.iter().position(|d| Some(d.id()) == primary_id)
            });
        let chosen_idx = display_idx
            .unwrap_or_else(|| stream_view::pick_popout_display_idx(os_displays.len(), avoid_idx));

        let prev_on_top = if let Some((old_handle, old_state)) = self.stream_popouts.remove(&key) {
            let mut st = old_state.lock();
            let was_on_top = st.always_on_top;
            st.closed = true;
            drop(st);
            let _ = old_handle.update(cx, |_, _, cx| cx.notify());
            was_on_top
        } else {
            false
        };

        let displays = Self::collect_popout_displays(cx);
        let mut snap = self.build_popout_snapshot(&key, chosen_idx, displays);
        snap.always_on_top = prev_on_top;
        let shared = Arc::new(Mutex::new(snap));
        let cmd_tx = self.popout_cmd_tx.clone();
        if let Some(handle) =
            open_stream_popout_window(shared.clone(), cmd_tx, chosen_idx, start_fullscreen, cx)
        {
            self.stream_popouts.insert(key, (handle, shared));
            self.popout_meta_sync_at = Instant::now();
            self.sync_hidden_video();
        }
    }

    pub fn redock_stream(&mut self, peer_key: &str, cx: &mut Context<Self>) {
        if let Some((handle, state)) = self.stream_popouts.remove(peer_key) {
            state.lock().closed = true;
            let _ = handle.update(cx, |_, _, cx| cx.notify());
            self.sync_hidden_video();
        }
    }

    pub(in crate::ui) fn mark_popout_closed(&mut self, peer_key: &str) {
        if let Some((_, state)) = self.stream_popouts.get(peer_key) {
            state.lock().closed = true;
            if let Some(past) = Instant::now().checked_sub(Duration::from_secs(1)) {
                self.popout_meta_sync_at = past;
            }
        }
    }

    pub(in crate::ui) fn mark_all_popouts_closed(&mut self) {
        if !self.stream_popouts.is_empty() {
            for (_, state) in self.stream_popouts.values() {
                state.lock().closed = true;
            }
            if let Some(past) = Instant::now().checked_sub(Duration::from_secs(1)) {
                self.popout_meta_sync_at = past;
            }
        }
    }

    pub(in crate::ui) fn pump_stream_popouts(&mut self, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        while let Ok(cmd) = self.popout_cmd_rx.try_recv() {
            dirty = true;
            match cmd {
                PopoutCommand::Redock(key) | PopoutCommand::Closed(key) => {
                    if let Some((handle, state)) = self.stream_popouts.remove(&key) {
                        state.lock().closed = true;
                        let _ = handle.update(cx, |_, _, cx| cx.notify());
                    }
                }
                PopoutCommand::ToggleMute(key) => {
                    if key == crate::watch::WATCH_STREAM_KEY {
                        self.toggle_watch_mute();
                    } else if key == "self" {
                        self.toggle_share_audio_mute();
                    } else {
                        self.toggle_peer_screen_mute(&key);
                    }
                }
                PopoutCommand::SetVolume { peer_key, volume } => {
                    if peer_key == crate::watch::WATCH_STREAM_KEY {
                        self.set_watch_volume((volume * 100.0).round().clamp(0.0, 100.0) as u8);
                    } else if peer_key != "self" {
                        self.set_peer_screen_volume(&peer_key, volume);
                    }
                }
                PopoutCommand::MoveToDisplay {
                    peer_key,
                    display_idx,
                    fullscreen,
                } => {
                    self.popout_stream(&peer_key, Some(display_idx), fullscreen, cx);
                }
            }
        }
        if self.stream_popouts.is_empty() {
            return dirty;
        }
        let now = Instant::now();
        let sync_meta = dirty || now.duration_since(self.popout_meta_sync_at) >= Duration::from_millis(500);
        if !sync_meta {
            return dirty;
        }
        self.popout_meta_sync_at = now;
        let displays = Self::collect_popout_displays(cx);
        let mut dead: Vec<String> = Vec::new();
        let keys: Vec<String> = self.stream_popouts.keys().cloned().collect();
        for key in keys {
            let still_live = if key == crate::watch::WATCH_STREAM_KEY {
                self.active_watch_in_open_room().is_some()
            } else if key == "self" {
                self.sharing_screen && self.watching_streams.contains("self")
            } else {
                self.watching_streams.contains(&key)
            };
            let Some((handle, shared)) = self.stream_popouts.get(&key) else {
                continue;
            };
            let current_disp = shared.lock().display_idx;
            let already_closed = shared.lock().closed;
            if !still_live || already_closed {
                shared.lock().closed = true;
                let _ = handle.update(cx, |_, _, cx| cx.notify());
                dead.push(key);
                dirty = true;
                continue;
            }
            let next_snap = self.build_popout_snapshot(&key, current_disp, displays.clone());
            let changed = {
                let mut guard = shared.lock();
                let frame_diff = match (&guard.frame, &next_snap.frame) {
                    (Some(a), Some(b)) => !Arc::ptr_eq(a, b),
                    (None, None) => false,
                    _ => true,
                };
                let meta_diff = guard.meta_differs(&next_snap);
                if frame_diff || meta_diff {
                    let keep_on_top = guard.always_on_top;
                    *guard = next_snap;
                    guard.always_on_top = keep_on_top;
                    true
                } else {
                    false
                }
            };
            if changed && handle.update(cx, |_, _, cx| cx.notify()).is_err() {
                dead.push(key);
                dirty = true;
            }
        }
        for key in dead {
            self.stream_popouts.remove(&key);
        }
        dirty
    }

    pub(in crate::ui) fn broadcast_watching_streams(&self) {
        if !self.livekit_connected {
            return;
        }
        let list: Vec<String> = self
            .watching_streams
            .iter()
            .filter(|id| id.as_str() != "self")
            .cloned()
            .collect();
        let _ = self
            .media_cmd_tx
            .send(MediaCommand::BroadcastWatching(list));
    }

    pub fn viewers_for_stream(&self, stream_key: &str) -> Vec<(String, String, Option<String>)> {
        let mut out: Vec<(String, String, Option<String>)> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();

        if stream_key != "self" && self.watching_streams.contains(stream_key) {
            let my_id = if self.active_voice_is_home {
                self.home_me.clone().or_else(|| self.me.clone())
            } else {
                self.me.clone().or_else(|| self.home_me.clone())
            }
            .unwrap_or_else(|| "self".to_string());
            let my_avatar = self.my_avatar.clone().or_else(|| {
                self.me
                    .as_ref()
                    .and_then(|id| self.members.get(id))
                    .and_then(|m| m.avatar.clone())
            });
            seen.insert(my_id.clone());
            out.push((my_id, self.display_name(), my_avatar));
        }

        let mut peer_ids: Vec<&String> = self
            .stream_viewers
            .iter()
            .filter_map(|(viewer_id, watching)| {
                let matches = if stream_key == "self" {
                    watching.iter().any(|w| {
                        self.me.as_deref() == Some(w.as_str())
                            || self.home_me.as_deref() == Some(w.as_str())
                    })
                } else {
                    watching.iter().any(|w| w == stream_key)
                };
                if matches { Some(viewer_id) } else { None }
            })
            .collect();
        peer_ids.sort();

        for viewer_id in peer_ids {
            if !seen.insert(viewer_id.clone()) {
                continue;
            }
            let m_opt = self.members.get(viewer_id);
            let f_opt = self.friends.iter().find(|f| f.id == *viewer_id);
            let p_opt = self.live_peers.iter().find(|p| p.id == *viewer_id);
            let name = m_opt
                .map(|m| m.name.clone())
                .or_else(|| f_opt.map(|f| f.name.clone()))
                .or_else(|| p_opt.map(|p| p.name.clone()))
                .unwrap_or_else(|| "?".to_string());
            let avatar = m_opt
                .and_then(|m| m.avatar.clone())
                .or_else(|| f_opt.and_then(|f| f.avatar.clone()));
            out.push((viewer_id.clone(), name, avatar));
        }

        out
    }

    /// The share in progress carries sound (not « Sans son »).
    pub fn share_has_sound(&self) -> bool {
        self.share_audio.is_some()
    }

    pub fn toggle_share_audio_mute(&mut self) {
        let next = !self.audio_shared.share_audio_muted.load(Ordering::Relaxed);
        self.audio_shared
            .share_audio_muted
            .store(next, Ordering::Relaxed);
        let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
        self.play_ui_cue("tick");
    }

    /// The layers someone's screen goes out in, as they announced them (smallest first); none from
    /// an older app or a call that does not relay them.
    pub fn peer_screen_layers(&self, peer_id: &str) -> Vec<(u32, u32)> {
        self.members
            .get(peer_id)
            .and_then(|m| m.voice.as_ref())
            .and_then(|v| v.layers.as_deref())
            .map(crate::screen_quality::read_layers)
            .unwrap_or_default()
    }

    /// The viewer holds one layer by its label (« 720p60 »), or « auto ».
    pub fn set_viewer_stream_quality(&mut self, peer_id: &str, quality: &str) {
        self.viewer_stream_quality
            .insert(peer_id.to_string(), quality.to_string());
        let layers = self.peer_screen_layers(peer_id);
        let height = quality.split('p').next().and_then(|h| h.parse().ok()).unwrap_or(0);
        let ask = if quality == "auto" { "auto" } else { crate::screen_quality::viewer_ask(&layers, height) };
        let _ = self.media_cmd_tx.send(MediaCommand::SetViewerQuality {
            peer_id: peer_id.to_string(),
            quality: ask.to_string(),
        });
        self.play_ui_cue("tick");
    }

    /// Refreshes the tallest OS monitor height in physical pixels (non-capturing, fast).
    pub fn refresh_display_max_height(&mut self) {
        let max_h = crate::video::max_monitor_pixel_height();
        if max_h > 0 {
            self.display_max_height = max_h;
        }
    }

    /// Tallest display detected on this machine in physical pixels (`0` if unavailable).
    pub(in crate::ui) fn detected_display_height(&self) -> u32 {
        self.display_max_height.max(self.window_display_height)
    }

    /// Effective source height in physical pixels for offered/chosen screen share resolutions.
    pub(in crate::ui) fn effective_screen_source_height(&self) -> u32 {
        resolve_screen_source_height(
            self.sharing_screen,
            self.share_source_confirmed,
            self.video_stats.source_height.load(Ordering::Relaxed),
            self.active_share_source_height,
            self.detected_display_height(),
            self.store.screen_source_height,
        )
    }

    /// Source height used in the Share Picker modal for its Quality chips.
    pub(in crate::ui) fn picker_screen_source_height(&self, selected: Option<&CaptureTarget>) -> u32 {
        let sel_h = selected.map_or(0, |t| t.pixel_height.max(t.height));
        picker_screen_source_height_of(sel_h, self.detected_display_height(), self.store.screen_source_height)
    }

    /// How one's screen goes out now: the picked size and frame rate (or the recommended one).
    pub fn screen_choice(&self) -> crate::screen_quality::Choice {
        crate::screen_quality::chosen(
            self.store.screen_size,
            self.store.screen_fps,
            self.effective_screen_source_height(),
            self.recommended_screen(),
        )
    }

    /// « Recommandé »: what the upload last measured on a call and the encoder hold
    /// (`screen_quality::recommend`). While sharing, the one it went out with.
    pub fn recommended_screen(&self) -> crate::screen_quality::Choice {
        if let (true, Some(sent)) = (self.sharing_screen, self.share_sent_with) {
            return sent;
        }
        self.fresh_recommendation()
    }

    /// What the latest measure recommends, sharing or not.
    pub fn fresh_recommendation(&self) -> crate::screen_quality::Choice {
        crate::screen_quality::recommend(self.store.last_upload_kbps, self.hw_encoder, self.effective_screen_source_height())
    }

    /// While sharing: the smaller size the upload holds better than what goes out, if any.
    pub fn screen_tighter(&self) -> Option<crate::screen_quality::Choice> {
        if !self.sharing_screen {
            return None;
        }
        crate::screen_quality::tighter(self.screen_choice(), self.store.last_upload_kbps, self.hw_encoder, self.effective_screen_source_height())
    }

    pub(in crate::ui) fn screen_send(&self) -> crate::screen_quality::ScreenSend {
        let fps_picked = crate::screen_quality::fps_choices().contains(&self.store.screen_fps);
        crate::screen_quality::ScreenSend {
            choice: self.screen_choice(),
            motion: crate::screen_quality::send_motion(if fps_picked { self.store.screen_fps } else { 0 }, self.share_motion),
            fps_picked,
        }
    }

    pub(in crate::ui) fn live_screen_top_layer(&self) -> Option<(u32, u32)> {
        live_screen_top_layer_of(self.share_layers.as_deref())
    }

    /// The streamer picks a size or a frame rate (kept), and a running share goes out with it.
    pub fn set_publisher_screen_choice(&mut self, size: Option<u32>, fps: Option<u32>) {
        // Reject 60 fps BEFORE persisting to store when hardware encoding is explicitly disabled,
        // so future shares are never stuck with a rejected 60 fps preference.
        let mut applied_fps = fps;
        let asking_60 = fps.is_some_and(|f| f > 30);
        if asking_60 && !self.store.hw_video_encode {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "60 images/s nécessite l'encodage vidéo matériel (Réglages › Audio & vidéo).",
                "60 fps requires hardware video encoding (Settings › Audio & video).",
            ));
            applied_fps = None;
            if size.is_none() {
                return;
            }
        }
        // A frame rate picked also says what goes first (sharp text or smooth motion): it counts too.
        let before = self.screen_send();
        if let Some(size) = size {
            self.store.screen_size = size;
        }
        if let Some(fps) = applied_fps {
            self.store.screen_fps = fps;
        }
        self.store.save();
        if !self.sharing_screen {
            return;
        }
        let retry_hw = asking_60 && self.store.hw_video_encode && !self.hw_encoder;
        if !should_restart_share_for_quality(
            before,
            self.screen_send(),
            self.share_layers.as_deref(),
            self.effective_screen_source_height(),
            self.hw_encoder || retry_hw,
        ) {
            return;
        }
        let will_restart_now = !matches!(
            share_source::quality_restart(
                self.share_use_portal,
                self.store.portal_restore_token.is_some(),
                self.store.portal_restore_misses,
            ),
            share_source::QualityRestart::NextShare
        );
        if retry_hw && will_restart_now {
            // Only clear the process-wide HW fallback latch when this explicit 60 fps click
            // actually restarts the share now, and mark `hw_encoder = true` so `on_screen_started`
            // toasts once if the GPU genuinely still cannot hardware-encode.
            crate::livekit_client::reset_hw_screen_encode_fallback();
            self.hw_encoder = true;
        }
        self.apply_quality_to_share();
    }

    /// The running share goes out again in the chosen size and frame rate, from the same source.
    pub(in crate::ui) fn apply_quality_to_share(&mut self) {
        let label = self.share_label.clone();
        let audio = self.share_audio.clone();
        match share_source::quality_restart(
            self.share_use_portal,
            self.store.portal_restore_token.is_some(),
            self.store.portal_restore_misses,
        ) {
            share_source::QualityRestart::SameSource => {
                let (tid, is_win) = self.share_target_id.unwrap_or((None, false));
                self.start_screen_share_inner(tid, is_win, false, label, audio, None);
            }
            // Wayland: the portal's token reopens the same screen or window without its picker,
            // with the same sound; the old picture goes on until the new one is ready.
            share_source::QualityRestart::PortalToken => {
                if self.portal_pick_pending {
                    self.pending_quality_restart = true;
                    return;
                }
                self.pending_reshare = true;
                self.pending_share_sound_ask = false;
                let token = self.store.portal_restore_token.clone();
                self.start_screen_share_inner(None, false, true, label, audio, token);
            }
            share_source::QualityRestart::NextShare => {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Qualité enregistrée pour le prochain partage",
                    "Quality saved for next share",
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::screen_quality::{Choice, ScreenSend};

    #[test]
    fn switching_to_1080p60_restarts_when_live_stream_is_stuck_at_1080p30() {
        let send_60 = ScreenSend {
            choice: Choice { size: 1080, fps: 60 },
            motion: true,
            fps_picked: true,
        };
        let send_30 = ScreenSend {
            choice: Choice { size: 1080, fps: 30 },
            motion: false,
            fps_picked: true,
        };
        // Normal transition 30 -> 60 restarts.
        assert!(should_restart_share_for_quality(send_30, send_60, Some("360p30,720p30,1080p30"), 1080, true));
        // Previously saved 60 fps, active stream capped at 1080p30: explicit 60 fps retry (`effective_hw=true`) MUST restart.
        assert!(should_restart_share_for_quality(send_60, send_60, Some("1080p30"), 1080, true));
        // While running in software mode (`effective_hw=false`), re-clicking the same size does NOT trigger a pointless blink restart.
        assert!(!should_restart_share_for_quality(send_60, send_60, Some("1080p30"), 1080, false));
        // Already running at 1080p60 with matching choice -> no redundant restart.
        assert!(!should_restart_share_for_quality(send_60, send_60, Some("360p30,720p60,1080p60"), 1080, true));
        // Source is 720p, requested 1080p60, running 720p60 -> matches capped source height, no redundant restart.
        assert!(!should_restart_share_for_quality(send_60, send_60, Some("360p30,720p60"), 720, true));
        // Source is 720p, requested 1080p60, running 720p30 -> fps mismatch when HW enabled, MUST restart.
        assert!(should_restart_share_for_quality(send_60, send_60, Some("720p30"), 720, true));
        assert_eq!(live_screen_top_layer_of(Some("360p30,720p60,1080p60")), Some((1080, 60)));
        assert_eq!(live_screen_top_layer_of(Some("1080p30")), Some((1080, 30)));
        assert_eq!(live_screen_top_layer_of(None), None);
    }

    #[test]
    fn fresh_install_on_1440p_or_4k_monitor_offers_1440p_before_first_share() {
        // Brand-new desktop install (`stored = 0`, not sharing yet) on a 1440p/4K display.
        let h_1440 = resolve_screen_source_height(false, false, 0, 0, 1440, 0);
        assert_eq!(h_1440, 1440);
        assert_eq!(crate::screen_quality::offered_sizes(h_1440), vec![480, 720, 1080, 1440]);
        let rec = crate::screen_quality::recommend(0, true, h_1440);
        assert_eq!(
            crate::screen_quality::chosen(1440, 60, h_1440, rec),
            Choice { size: 1440, fps: 60 },
            "picking 1440p before first share must stick on a 1440p display"
        );

        // Brand-new install on a 1080p-only monitor still hides 1440p (no fake upscaling).
        let h_1080 = resolve_screen_source_height(false, false, 0, 0, 1080, 0);
        assert_eq!(h_1080, 1080);
        assert_eq!(crate::screen_quality::offered_sizes(h_1080), vec![480, 720, 1080]);

        // Sharing a smaller 900p window once then stopping must NOT hide 1440p on a 1440p display.
        assert_eq!(resolve_screen_source_height(false, false, 0, 0, 1440, 900), 1440);

        // While actively sharing a 1080p monitor on a 1440p+1080p dual setup, live height wins.
        assert_eq!(resolve_screen_source_height(true, true, 1080, 1080, 1440, 1440), 1080);

        // Switching from an active 1080p share to a 1440p monitor (`confirmed = false`): ignores stale 1080p capture frame.
        assert_eq!(resolve_screen_source_height(true, false, 1080, 1440, 1440, 1080), 1440);

        // Wayland portal share (`active_target_height = 0`): uses live PipeWire frame height once confirmed.
        assert_eq!(resolve_screen_source_height(true, true, 2160, 0, 0, 0), 2160);
        assert_eq!(resolve_screen_source_height(true, true, 1080, 0, 1440, 0), 1080);

        // Share Picker stays 1440p-capable on a 1440p monitor even if a 900p window is highlighted first.
        assert_eq!(picker_screen_source_height_of(900, 1440, 0), 1440);
        assert_eq!(picker_screen_source_height_of(1440, 0, 0), 1440);
        assert_eq!(picker_screen_source_height_of(1080, 1080, 0), 1080);
    }
}
