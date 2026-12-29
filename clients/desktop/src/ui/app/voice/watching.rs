//! Watching together: the picker, the shared page, the mouse and keys sent to it.
use crate::ui::*;

/// A key as the shared page names it, and its held keys: Alt 1, Ctrl 2, Cmd or Windows 4, Shift 8.
fn watch_key(stroke: &gpui::Keystroke) -> (String, i32) {
    let mods = (if stroke.modifiers.alt { 1 } else { 0 })
        | (if stroke.modifiers.control { 2 } else { 0 })
        | (if stroke.modifiers.platform { 4 } else { 0 })
        | (if stroke.modifiers.shift { 8 } else { 0 });
    let key = match stroke.key.as_str() {
        "enter" => "Enter".to_string(),
        "backspace" => "Backspace".to_string(),
        "delete" => "Delete".to_string(),
        "escape" => "Escape".to_string(),
        "tab" => "Tab".to_string(),
        "space" => " ".to_string(),
        "left" => "ArrowLeft".to_string(),
        "right" => "ArrowRight".to_string(),
        "up" => "ArrowUp".to_string(),
        "down" => "ArrowDown".to_string(),
        other => other.to_string(),
    };
    (key, mods)
}

impl RooftopApp {
    pub fn toggle_watch_picker(&mut self, ch_id: &str, cx: &mut Context<Self>) {
        let Some(ch) = self.channels.iter().find(|c| c.id == ch_id).cloned() else {
            return;
        };
        if ch.watch.is_some() || ch.radio.is_some() {
            // Active Watch/Radio session: toggle unified Radio/Watch drawer instead of accidentally stopping playback
            // (the explicit "Stop" button inside the card ends the session for the room).
            let opening = !self.watch_drawer_open;
            self.watch_drawer_open = opening;
            if opening {
                self.watch_launcher_radio = ch.watch.is_none();
                self.pending_focus = Some(self.watch_url_input.focus_handle(cx));
            }
        } else if self.watch_picker_room.as_deref() == Some(ch_id) {
            self.watch_picker_room = None;
        } else {
            self.watch_picker_room = Some(ch_id.to_string());
            self.pending_focus = Some(self.watch_url_input.focus_handle(cx));
        }
        cx.notify();
    }

    pub fn active_watch_in_open_room(&self) -> Option<(&Channel, &crate::protocol::WatchState)> {
        let rid = match &self.active_view {
            ActiveView::Room { channel_id, .. } => channel_id.as_str(),
            _ => return None,
        };
        let ch = self.channels.iter().find(|c| c.id == rid)?;
        let ws = ch.watch.as_ref()?;
        if !self.watch_joined.contains(&ch.id) {
            return None;
        }
        Some((ch, ws))
    }

    pub fn is_watch_popped_out(&self) -> bool {
        self.stream_popouts
            .contains_key(crate::watch::WATCH_STREAM_KEY)
    }

    pub fn is_watch_stage_visible(&self, ch: &Channel) -> bool {
        ch.watch.is_some()
            && self.watch_joined.contains(&ch.id)
            && !self.is_watch_popped_out()
    }

    pub fn set_watch_volume(&mut self, pct: u8) {
        self.watch_volume_pct = pct.min(100);
        if self.watch_volume_pct > 0 {
            self.watch_muted = false;
        }
    }

    pub fn toggle_watch_mute(&mut self) {
        if self.watch_muted || self.watch_volume_pct == 0 {
            self.watch_muted = false;
            if self.watch_volume_pct == 0 {
                self.watch_volume_pct = 80;
            }
        } else {
            self.watch_muted = true;
        }
    }

    pub fn toggle_watch_twitch_chat(&mut self) {
        self.watch_twitch_chat_open = !self.watch_twitch_chat_open;
    }

    pub fn trigger_watch_resync(&mut self) {
        self.watch_resync_nonce = self.watch_resync_nonce.wrapping_add(1);
    }

    pub(in crate::ui) fn map_watch_point(&self, pos: gpui::Point<gpui::Pixels>) -> Option<(f32, f32)> {
        let bounds = self.watch_stage_rect.get()?;
        let fr = self.watch_host.current_frame()?;
        let lx = f32::from(pos.x) - f32::from(bounds.origin.x);
        let ly = f32::from(pos.y) - f32::from(bounds.origin.y);
        crate::watch::map_tile_point_to_viewport(
            lx,
            ly,
            f32::from(bounds.size.width),
            f32::from(bounds.size.height),
            fr.width,
            fr.height,
        )
    }

    pub fn forward_watch_mouse_move(&mut self, pos: gpui::Point<gpui::Pixels>) {
        if self
            .watch_last_move_at
            .is_some_and(|t| t.elapsed() < Duration::from_millis(32))
        {
            return;
        }
        if let Some((x, y)) = self.map_watch_point(pos) {
            self.watch_last_move_at = Some(Instant::now());
            self.watch_last_cdp_pos = (x, y);
            self.watch_host
                .send_input(crate::watch::WatchInputEvent::MouseMove { x, y });
        }
    }

    pub fn forward_watch_mouse_down(
        &mut self,
        pos: gpui::Point<gpui::Pixels>,
        btn: MouseButton,
        click_count: usize,
    ) {
        let button = match btn {
            MouseButton::Left => "left",
            MouseButton::Right => "right",
            MouseButton::Middle => "middle",
            _ => return,
        };
        if let Some((x, y)) = self.map_watch_point(pos) {
            if btn == MouseButton::Left {
                self.watch_left_pressed = true;
            }
            self.watch_last_cdp_pos = (x, y);
            self.watch_host
                .send_input(crate::watch::WatchInputEvent::MouseDown {
                    x,
                    y,
                    button,
                    click_count: click_count.max(1) as i32,
                });
        }
    }

    pub fn forward_watch_mouse_up(
        &mut self,
        pos: gpui::Point<gpui::Pixels>,
        btn: MouseButton,
        click_count: usize,
        from_out: bool,
    ) {
        let button = match btn {
            MouseButton::Left => "left",
            MouseButton::Right => "right",
            MouseButton::Middle => "middle",
            _ => return,
        };
        if btn == MouseButton::Left {
            if from_out && !self.watch_left_pressed {
                return;
            }
            self.watch_left_pressed = false;
        }
        let (x, y) = self.map_watch_point(pos).unwrap_or(self.watch_last_cdp_pos);
        self.watch_last_cdp_pos = (x, y);
        self.watch_host
            .send_input(crate::watch::WatchInputEvent::MouseUp {
                x,
                y,
                button,
                click_count: click_count.max(1) as i32,
            });
    }

    pub fn forward_watch_scroll(
        &mut self,
        pos: gpui::Point<gpui::Pixels>,
        delta_x: f32,
        delta_y: f32,
    ) {
        if let Some((x, y)) = self.map_watch_point(pos) {
            self.watch_host
                .send_input(crate::watch::WatchInputEvent::MouseWheel {
                    x,
                    y,
                    delta_x,
                    delta_y,
                });
        }
    }

    pub fn forward_watch_key_down(&mut self, ev: &KeyDownEvent) {
        let (key, mods) = watch_key(&ev.keystroke);
        let text = ev
            .keystroke
            .key_char
            .clone()
            .filter(|t| !t.is_empty() && mods & (2 | 4) == 0);
        self.watch_host
            .send_input(crate::watch::WatchInputEvent::KeyDown {
                key,
                text,
                modifiers: mods,
            });
    }

    pub fn forward_watch_key_up(&mut self, ev: &gpui::KeyUpEvent) {
        let (key, mods) = watch_key(&ev.keystroke);
        self.watch_host
            .send_input(crate::watch::WatchInputEvent::KeyUp {
                key,
                modifiers: mods,
            });
    }

    pub(in crate::ui) fn build_watch_snapshot(&self, visible_room_id: Option<&str>) -> crate::watch::BridgeSnapshot {
        self.build_watch_snapshot_for(visible_room_id, false)
    }

    pub(in crate::ui) fn build_watch_snapshot_for(
        &self,
        room_id: Option<&str>,
        in_parked_voice: bool,
    ) -> crate::watch::BridgeSnapshot {
        let Some(rid) = room_id else {
            return crate::watch::BridgeSnapshot::default();
        };
        let channels = if in_parked_voice {
            self.voice_channels()
        } else {
            self.channels.as_slice()
        };
        let Some(ch) = channels.iter().find(|c| c.id == rid) else {
            return crate::watch::BridgeSnapshot::default();
        };
        let Some(ws) = ch.watch.clone() else {
            return crate::watch::BridgeSnapshot::default();
        };
        if !self.watch_joined.contains(&ch.id) {
            return crate::watch::BridgeSnapshot::default();
        }
        let other_stream_fs = self
            .focused_stream(stream_view::StreamMode::Fullscreen)
            .is_some_and(|p| p != crate::watch::WATCH_STREAM_KEY);
        let popped = self.is_watch_popped_out();
        // Seated in a call kept on another server, the player plays on: its window stays hidden
        // (`sync_watch_host` covers it), like the Radio.
        let visible = popped || (!self.window_hidden_to_tray && !other_stream_fs);
        let can_lead = if in_parked_voice {
            false
        } else {
            self.can_manage_room(ch)
        };
        let info = if in_parked_voice {
            self.voice_space.as_ref().and_then(|v| v.info.as_ref())
        } else {
            self.server_info.as_ref()
        };
        let host_only = ws
            .host_only
            .unwrap_or_else(|| info.and_then(|i| i.open) == Some(true));
        let deafened = self.audio_shared.deafened.load(Ordering::Relaxed);
        crate::watch::BridgeSnapshot {
            channel: ch.id.clone(),
            room_name: ch.name.clone(),
            watch: Some(ws),
            can_control: !host_only || can_lead,
            visible,
            volume_pct: self.watch_volume_pct,
            muted: self.watch_muted || deafened,
            twitch_chat_open: self.watch_twitch_chat_open,
            resync_nonce: self.watch_resync_nonce,
        }
    }

    pub fn open_watch_synced_window(&mut self, ch_id: &str) {
        let snap = self.build_watch_snapshot(Some(ch_id));
        if snap.watch.is_none() {
            return;
        }
        if !self.watch_host.open_external_window(&self.rt_handle, &self.net_cmd_tx, snap) {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Impossible d'ouvrir la fenêtre vidéo.", "Could not open video window."));
        }
    }

    pub(in crate::ui) fn drain_watch_player_audio(&mut self) -> bool {
        let Some((vol, muted)) = self.watch_host.take_player_audio() else {
            return false;
        };
        let next_vol = vol.min(100);
        let deafened = self.audio_shared.deafened.load(Ordering::Relaxed);
        let next_muted = if deafened { self.watch_muted } else { muted };
        if self.watch_volume_pct == next_vol && self.watch_muted == next_muted {
            return false;
        }
        self.watch_volume_pct = next_vol;
        self.watch_muted = next_muted;
        true
    }

    pub(in crate::ui) fn sync_watch_host(&mut self) {
        self.drain_watch_player_audio();
        let visible_room = match &self.active_view {
            ActiveView::Room { channel_id, .. } => Some(channel_id.as_str()),
            _ => None,
        };
        // If a user opted into Watch while peeking a room they are NOT in voice in,
        // drop that opt-in when switching to a different room (or if the room's watch
        // ended), but keep it alive while navigating to non-room views (DMs, Settings,
        // Home, Spaces) or browsing another server while seated in a parked voice space.
        let voice_here = self.server_voice_here().map(str::to_string);
        let parked_voice = if self.voice_space.is_some() && !self.active_voice_is_home {
            self.active_voice_channel.clone()
        } else {
            None
        };
        let popped = self.is_watch_popped_out();
        if !popped {
            let channels = &self.channels;
            let voice_channels = self.voice_space.as_ref().map(|v| v.channels.as_slice());
            self.watch_joined.retain(|cid| {
                if parked_voice.as_deref() == Some(cid.as_str()) {
                    return voice_channels
                        .is_some_and(|vc| vc.iter().any(|ch| ch.id == cid.as_str() && ch.watch.is_some()));
                }
                let has_watch = channels
                    .iter()
                    .any(|ch| ch.id == cid.as_str() && ch.watch.is_some());
                if !has_watch {
                    return false;
                }
                if visible_room.is_some()
                    && visible_room != Some(cid.as_str())
                    && voice_here.as_deref() != Some(cid.as_str())
                {
                    return false;
                }
                true
            });
        }
        let has_joined_watch = |rid: &str| {
            self.watch_joined.contains(rid)
                && self
                    .channels
                    .iter()
                    .any(|ch| ch.id == rid && ch.watch.is_some())
        };
        let has_parked_watch = |rid: &str| {
            self.watch_joined.contains(rid)
                && self
                    .voice_space
                    .as_ref()
                    .is_some_and(|v| v.channels.iter().any(|ch| ch.id == rid && ch.watch.is_some()))
        };
        let (target_watch_room, target_in_parked_voice) =
            if let Some(rid) = visible_room.filter(|rid| has_joined_watch(rid)) {
                (Some(rid), false)
            } else if let Some(rid) = voice_here.as_deref().filter(|rid| has_joined_watch(rid)) {
                (Some(rid), false)
            } else if let Some(rid) = parked_voice.as_deref().filter(|rid| has_parked_watch(rid)) {
                (Some(rid), true)
            } else if visible_room.is_none() {
                let rid = self
                    .channels
                    .iter()
                    .find(|ch| ch.watch.is_some() && self.watch_joined.contains(&ch.id))
                    .map(|ch| ch.id.as_str());
                (rid, false)
            } else {
                (None, false)
            };
        let snap = self.build_watch_snapshot_for(target_watch_room, target_in_parked_voice);
        let viewing_watch_room =
            !target_in_parked_voice && visible_room.is_some() && visible_room == target_watch_room;
        let watch_fs = self.focused_stream(stream_view::StreamMode::Fullscreen)
            == Some(crate::watch::WATCH_STREAM_KEY);
        let other_stream_fs = self
            .focused_stream(stream_view::StreamMode::Fullscreen)
            .is_some_and(|p| p != crate::watch::WATCH_STREAM_KEY);
        let other_stream_big = self
            .focused_stream(stream_view::StreamMode::Big)
            .is_some_and(|p| p != crate::watch::WATCH_STREAM_KEY);
        #[cfg(target_os = "windows")]
        let popover_hides_watch = false;
        #[cfg(not(target_os = "windows"))]
        let popover_hides_watch =
            self.open_menu.is_some() || self.inbox_open || self.incoming_ring.is_some();
        let overlay_covering = !viewing_watch_room
            || self.has_blocking_webview_overlay(false)
            || popover_hides_watch
            || self.pins_panel_open()
            || self.msg_search_open
            || other_stream_fs
            || other_stream_big;
        let bounds = self.watch_stage_rect.get();
        let high_res = watch_fs || self.is_watch_popped_out();
        self.watch_host.sync(
            &self.rt_handle,
            &self.net_cmd_tx,
            snap,
            bounds,
            overlay_covering,
            high_res,
        );
        self.sync_radio_player();
    }
}
