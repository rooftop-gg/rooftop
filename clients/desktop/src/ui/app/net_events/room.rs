//! A room's people, rooms, what is watched or played, media passes.
use super::*;

impl RooftopApp {
    /// A member joined, left or changed voice or screen share: cues, overlay notices, and our own mute reconciled.
    pub(in crate::ui) fn on_member(&mut self, m: Member, cx: &mut Context<Self>) {
        if let Some((ref pid, ref desired, ref mut in_flight, _)) = self.pending_role_assign
            && pid == &m.id
        {
            let prev = self.members.get(&m.id);
            let roles_changed = prev.is_none_or(|old| {
                old.role_ids != m.role_ids || old.is_mod != m.is_mod || old.mod_role != m.mod_role
            });
            if roles_changed {
                let mut server_ids = match m.role_ids.as_deref() {
                    Some(ids) if !ids.is_empty() => ids.to_vec(),
                    _ if m.is_mod == Some(true) || m.mod_role == Some(true) => vec!["mod".into()],
                    _ => Vec::new(),
                };
                let mut want_ids = desired.clone();
                server_ids.sort();
                want_ids.sort();
                if server_ids == want_ids {
                    self.pending_role_assign = None;
                } else {
                    *in_flight = in_flight.saturating_sub(1);
                    if *in_flight == 0 {
                        self.pending_role_assign = None;
                    }
                }
            }
        }
        let my_ch = if self.in_parked_voice_event {
            self.active_voice_channel.clone()
        } else {
            self.server_voice_here().map(str::to_string)
        };
        let is_other = self.me.as_deref() != Some(m.id.as_str());
        let prev_ch = self
            .members
            .get(&m.id)
            .and_then(|old| old.voice.as_ref())
            .map(|v| v.channel.clone());
        let next_ch = if m.left == Some(true) {
            None
        } else {
            m.voice.as_ref().map(|v| v.channel.clone())
        };
        let prev_screen = self
            .members
            .get(&m.id)
            .and_then(|old| old.voice.as_ref())
            .and_then(|v| v.screen)
            == Some(true);
        let next_screen = m.left != Some(true)
            && m.voice.as_ref().and_then(|v| v.screen) == Some(true);
        if !self.in_parked_voice_event && prev_screen && (!next_screen || prev_ch != next_ch) {
            if let Some(channel) = prev_ch.as_deref() {
                let key = format!("{channel}:{}", m.id);
                self.stream_preview_inflight.remove(&key);
                if let Some((image, _)) = self.stream_preview_cache.remove(&key) {
                    self.retired_images.push(image);
                }
            }
        }
        if prev_ch != next_ch && self.active_view == ActiveView::Home {
            self.refresh_home_feed();
        }
        if is_other {
            if let Some(ref mc_str) = my_ch {
                let mc = mc_str.as_str();
                let deafened = self.audio_shared.deafened.load(Ordering::Relaxed);
                if prev_ch.as_deref() != Some(mc) && next_ch.as_deref() == Some(mc) {
                    if !self.consume_reconnecting_voice_peer(mc, &m.id) {
                        if !deafened {
                            self.play_ui_cue_cat("join", SoundCategory::Presence);
                        }
                        let w = Words::new(self.store.lang);
                        self.set_overlay_notice(format!(
                            "{} {}",
                            m.name,
                            w.t("a rejoint", "joined")
                        ));
                        self.sync_overlay(cx);
                    }
                } else if prev_ch.as_deref() == Some(mc) && next_ch.as_deref() != Some(mc) {
                    let just_sanctioned = self
                        .recent_sanctioned
                        .get(&m.id)
                        .is_some_and(|at| at.elapsed() < Duration::from_secs(3));
                    if !deafened && !just_sanctioned {
                        self.play_ui_cue_cat("leave", SoundCategory::Presence);
                    }
                    let w = Words::new(self.store.lang);
                    self.set_overlay_notice(format!(
                        "{} {}",
                        m.name,
                        w.t("est parti", "left")
                    ));
                    self.sync_overlay(cx);
                    self.known_live_peers.remove(&m.id);
                    self.live_toasts.retain(|(pid, _, _)| pid != &m.id);
                    if self.watching_streams.contains(&m.id) {
                        self.unwatch_stream(&m.id);
                    }
                }
                if next_ch.as_deref() == Some(mc) && next_screen && !prev_screen {
                    if self.known_live_peers.insert(m.id.clone()) {
                        if !deafened {
                            self.play_ui_cue_cat("shareOn", SoundCategory::Presence);
                        }
                        if !self.watching_streams.contains(&m.id) {
                            self.live_toasts.retain(|(pid, _, _)| pid != &m.id);
                            self.live_toasts.push((
                                m.id.clone(),
                                m.name.clone(),
                                Instant::now() + Duration::from_secs(12),
                            ));
                        }
                    }
                } else if prev_ch.as_deref() == Some(mc) && prev_screen && !next_screen {
                    if self.known_live_peers.remove(&m.id) && !deafened {
                        self.play_ui_cue_cat("shareOff", SoundCategory::Presence);
                    }
                    self.live_toasts.retain(|(pid, _, _)| pid != &m.id);
                    if self.watching_streams.contains(&m.id) {
                        self.unwatch_stream(&m.id);
                    }
                }
            }
        }
        if !self.in_parked_voice_event {
            if let Some((ref sid, ref exp_name, ref exp_mood, at)) = self.member_edit_saving {
                if at.elapsed() >= Duration::from_secs(10) {
                    self.member_edit_saving = None;
                } else if sid == &m.id {
                    let got_mood = m.mood.as_deref().unwrap_or("").trim();
                    if m.name == *exp_name && got_mood == exp_mood.trim() {
                        self.member_edit_saving = None;
                        let w = Words::new(self.store.lang);
                        self.push_toast(
                            w.t("Profil du membre mis à jour.", "Member profile updated.")
                                .to_string(),
                        );
                    }
                }
            }
        }
        if m.left == Some(true) {
            self.members.remove(&m.id);
        } else {
            // Reconcile our own mute state if server presence disagrees with local audio
            // (e.g. a voice state WS update was dropped while LiveKit UDP stayed up).
            if !is_other {
                if let (Some(mc), Some(sv)) = (&my_ch, &m.voice) {
                    if sv.channel == *mc {
                        let local_muted = self.audio_shared.muted.load(Ordering::Relaxed);
                        let recent_toggle = self
                            .last_local_mute_toggle
                            .is_some_and(|t| t.elapsed() < Duration::from_millis(1500));
                        if sv.muted != local_muted && !recent_toggle {
                            if sv.muted && !self.may_talk_in_current_voice() {
                                self.audio_shared.muted.store(true, Ordering::Relaxed);
                                let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
                            } else {
                                self.push_voice_state();
                            }
                        }
                    }
                }
            }
            let self_updated = !is_other;
            self.members.insert(m.id.clone(), m);
            if self_updated && !self.in_parked_voice_event {
                if !self.can_open_server_options()
                    && matches!(self.active_modal, Some(ModalKind::ServerOptions))
                {
                    self.active_modal = None;
                }
            }
        }
        self.sync_no_clips_peers();
    }

    /// The panel of a room's pins, open while they change: asked again, not counted as opened. Closed with its room.
    pub(super) fn ask_moved_pins(&mut self, before: &[Channel]) {
        if self.in_parked_voice_event || !self.pins_panel_open() {
            return;
        }
        let Some((room, _)) = self.pins_open.as_ref() else { return };
        if !self.channels.iter().any(|c| c.id == *room) {
            self.close_menu();
            return;
        }
        let pins_in = |list: &[Channel]| list.iter().find(|c| c.id == *room).and_then(|c| c.pins.clone()).unwrap_or_default();
        if pins_in(before) != pins_in(&self.channels) {
            let channel = room.clone();
            self.send_server_raw(ClientMessage::Pins { channel, shown: None });
        }
    }

    /// The room list changed: topic toasts, and whatever pointed at a deleted room (view, voice, usual room) let go.
    pub(in crate::ui) fn on_channels(&mut self, ch: Vec<Channel>, cx: &mut Context<Self>) {
        self.rooms_synced = true;
        self.mark_startup_cache_dirty();
        let prev_channels = std::mem::replace(&mut self.channels, ch);
        let valid_channels: HashSet<String> = self.channels.iter().map(|c| c.id.clone()).collect();
        if self.outbox.prune_channels(&self.active_server_url, &valid_channels) {
            self.persist_outbox();
        }
        if let Some(me) = self.me.clone() {
            let url = self.active_server_url.clone();
            self.init_place_e2ee_if_needed(&url, &me);
        }
        self.pin_encrypted_channels_from_list();
        self.ask_moved_pins(&prev_channels);
        if !self.in_parked_voice_event {
            if let Some((ref rid, ref exp_name, ref exp_topic, at)) = self.room_cfg_saving {
                if at.elapsed() >= Duration::from_secs(10) {
                    self.room_cfg_saving = None;
                } else if let Some(saved) = self.channels.iter().find(|c| &c.id == rid) {
                    let got_topic = saved.topic.as_deref().unwrap_or("").trim();
                    if saved.name == *exp_name && got_topic == exp_topic.trim() {
                        self.room_cfg_saving = None;
                        let w = Words::new(self.store.lang);
                        self.push_toast(w.t("Salon enregistré.", "Room saved."));
                    }
                } else {
                    self.room_cfg_saving = None;
                }
            }
        }
        self.send_pending_room_topics();
        let viewing_room_id = match &self.active_view {
            ActiveView::Room { channel_id, .. } => Some(channel_id.clone()),
            _ => None,
        };
        let voice_room_id = self.server_voice_here().map(str::to_string);
        let mut topic_toasts: Vec<String> = Vec::new();
        for next in &self.channels {
            if next.kind != "voice" {
                continue;
            }
            let in_voice = voice_room_id.as_deref() == Some(next.id.as_str());
            let viewing = viewing_room_id.as_deref() == Some(next.id.as_str());
            if !in_voice && !viewing {
                continue;
            }
            let Some(old) = prev_channels.iter().find(|c| c.id == next.id) else {
                continue;
            };
            let old_topic = old.topic.as_deref().unwrap_or("").trim();
            let next_topic = next.topic.as_deref().unwrap_or("").trim();
            if old_topic == next_topic {
                continue;
            }
            let msg = if next_topic.is_empty() {
                match self.store.lang {
                    Lang::Fr => format!("Sujet de {} effacé", next.name),
                    Lang::En => format!("Topic of {} cleared", next.name),
                }
            } else {
                let short = truncate_chars(next_topic, 80);
                match self.store.lang {
                    Lang::Fr => format!("Sujet de {} : {}", next.name, short),
                    Lang::En => format!("Topic of {}: {}", next.name, short),
                }
            };
            topic_toasts.push(msg);
        }
        for toast in topic_toasts {
            self.push_toast(toast);
        }
        // A room that was just deleted must not stay on screen or in voice: its chat would fall back
        // to another room's text and LiveKit would keep retrying a deleted room until the server replies `bad`.
        let viewing_deleted = viewing_room_id
            .as_deref()
            .is_some_and(|id| !self.channels.iter().any(|c| c.id == id));
        if self
            .last_room
            .as_deref()
            .is_some_and(|id| !self.channels.iter().any(|c| c.id == id))
        {
            self.last_room = None;
        }
        if matches!(&self.settings_prev_view, Some(ActiveView::Room { channel_id, .. }) if !self.channels.iter().any(|c| c.id == *channel_id)) {
            self.settings_prev_view = None;
        }
        let stale_usual = self
            .store
            .usual_room
            .as_ref()
            .filter(|u| {
                u.url
                    .trim_end_matches('/')
                    .eq_ignore_ascii_case(self.active_server_url.trim_end_matches('/'))
                    && !self
                        .channels
                        .iter()
                        .any(|c| c.id == u.channel && c.kind == "voice")
            })
            .map(|u| u.channel.clone());
        if let Some(usual_ch) = stale_usual {
            let url = self.active_server_url.clone();
            self.clear_stale_usual_room(&url, &usual_ch);
        }
        if self.voice_switch_back.as_ref().is_some_and(|(spot, _)| {
            spot.url
                .trim_end_matches('/')
                .eq_ignore_ascii_case(self.active_server_url.trim_end_matches('/'))
                && !self
                    .channels
                    .iter()
                    .any(|c| c.id == spot.channel && c.kind == "voice")
        }) {
            self.voice_switch_back = None;
        }
        let voice_deleted = should_leave_voice_on_channels(voice_room_id.as_deref(), &self.channels);
        if voice_deleted {
            if let Some(vc) = voice_room_id.as_deref() {
                self.leave_deleted_voice_room(vc, !viewing_deleted, cx);
            }
        }
        if viewing_deleted {
            let deleted_id = viewing_room_id.as_deref().unwrap_or("");
            let (next_view, next_room) =
                resolve_view_after_channel_deleted(&prev_channels, &self.channels, deleted_id);
            if let Some(next_id) = next_room {
                self.peek_room(&next_id);
            } else {
                self.active_view = next_view;
            }
            self.push_toast(Words::new(self.store.lang).t(
                "Ce salon a été supprimé",
                "This room was deleted",
            ));
        }
        if self.server_voice_here().is_some()
            && !self.may_talk_in_current_voice()
        {
            if !self.audio_shared.muted.swap(true, Ordering::Relaxed) {
                let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
                self.push_voice_state();
            }
            if self.cam_on {
                self.stop_camera();
            }
            if self.sharing_screen {
                self.stop_screen_share();
            }
        }
    }

    /// A room's shared watch started, changed or ended.
    pub(super) fn on_watch(&mut self, channel: String, watch: Option<crate::protocol::WatchState>) {
        if let Some(ch) = self.channels.iter_mut().find(|c| c.id == channel) {
            let started_new = ch.watch.is_none() && watch.is_some();
            ch.watch = watch;
            if ch.watch.is_none() {
                self.watch_joined.remove(&channel);
            }
            if started_new && self.watch_picker_room.as_deref() == Some(channel.as_str()) {
                self.watch_picker_room = None;
            }
            if ch.watch.is_none() && ch.radio.is_none() {
                self.watch_drawer_open = false;
            }
        }
    }

    /// A room's radio started, changed or ended.
    pub(super) fn on_radio(&mut self, channel: String, radio: Option<crate::protocol::RadioState>) {
        if let Some(ch) = self.channels.iter_mut().find(|c| c.id == channel) {
            let started_new = ch.radio.is_none() && radio.is_some();
            ch.radio = radio;
            if started_new && self.watch_picker_room.as_deref() == Some(channel.as_str()) {
                self.watch_picker_room = None;
            }
            if ch.watch.is_none() && ch.radio.is_none() {
                self.watch_drawer_open = false;
            }
        }
        self.sync_radio_player();
    }

    /// The media pass for our voice room: LiveKit joined with it, unless the call is already live there.
    pub(super) fn on_media_pass(
        &mut self,
        channel: String,
        livekit_url: String,
        token: String,
        e2ee_suite: Option<String>,
    ) {
        if self.server_voice_here() == Some(channel.as_str())
        {
            self.pending_media_request = false;
            // Match Web (`src/runtime/voice/media.ts`): if LiveKit UDP is already healthy on
            // this exact channel AND the exact same media node URL, NEVER tear down the call on a
            // signaling WS reconnect (doing so killed active screen shares). When the server
            // migrates the room to a different regional SFU URL, fall through and reconnect cleanly.
            if should_keep_live_media_call(
                self.livekit_connected,
                self.livekit_channel.as_deref(),
                self.livekit_url.as_deref(),
                &channel,
                &livekit_url,
            ) {
                crate::diag::log(format!(
                    "livekit keeping active call on WS reconnect channel={channel}"
                ));
                self.media_next_retry_at = None;
                let _ = self.media_cmd_tx.send(MediaCommand::MlsPassRenewed {
                    channel,
                    is_home: false,
                });
                return;
            }
            if self.livekit_connected
                && self.livekit_channel.as_deref() == Some(channel.as_str())
                && self.livekit_url.as_deref() != Some(livekit_url.as_str())
            {
                crate::diag::log(format!(
                    "livekit migrating active call channel={channel} to regional node"
                ));
                self.voice_e2ee = rooftop_core::mls::VoiceE2eeState::default();
            }
            self.livekit_connected = false;
            self.livekit_channel = None;
            self.livekit_url = Some(livekit_url.clone());
            self.tray_idle_telemetry_sent = false;
            self.media_next_retry_at = Some(Instant::now() + Duration::from_secs(10));
            let ch_bitrate = self
                .channels
                .iter()
                .find(|c| c.id == channel)
                .and_then(|c| c.bitrate);
            let _ = self.media_cmd_tx.send(MediaCommand::Join {
                channel,
                is_home: false,
                livekit_url,
                token,
                bitrate: ch_bitrate,
                // When dispatched via `on_parked_voice_event`, `ParkedVoice::swap_with` has already
                // swapped `self.me` and `self.active_server_url` to the parked voice server.
                e2ee_identity: self.me.clone(),
                e2ee_origin: Some(self.active_server_url.clone()),
                e2ee_suite,
            });
        }
    }
}
