//! The room radio.
use crate::ui::*;

impl RooftopApp {
    #[allow(clippy::too_many_arguments)]
    pub fn start_room_radio(
        &mut self,
        channel: String,
        room_name: String,
        url: String,
        preset_id: Option<String>,
        title: Option<String>,
        genre: Option<String>,
        cx: &mut Context<Self>,
    ) {
        let resolved_title =
            crate::radio::clean_radio_title(title.as_deref(), &url, preset_id.as_deref());
        let host_only = self
            .channels
            .iter()
            .find(|c| c.id == channel)
            .and_then(|c| c.radio.as_ref().and_then(|r| r.host_only))
            .unwrap_or_else(|| self.server_info.as_ref().and_then(|i| i.open) == Some(true));
        self.watch_joined.remove(&channel);
        crate::ui::stream_view::forget_peer(&mut self.stream_focus, crate::watch::WATCH_STREAM_KEY);
        self.send_server_raw(ClientMessage::Radio {
            channel: channel.clone(),
            op: "start".to_string(),
            url: Some(url.clone()),
            preset_id: preset_id.clone(),
            title: Some(resolved_title.clone()),
            genre: genre.clone(),
            host_only: None,
        });
        self.sounds.radio.tune(
            &self.rt_handle,
            channel,
            room_name,
            crate::protocol::RadioState {
                url,
                preset_id,
                title: resolved_title,
                genre,
                by: self.display_name(),
                host_only: Some(host_only),
                started_at: std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0),
            },
            true,
        );
        self.watch_picker_room = None;
        self.watch_drawer_open = false;
        cx.notify();
    }

    pub fn tune_room_radio(&mut self, ch: &Channel) {
        if let Some(rs) = ch.radio.clone() {
            self.sounds
                .radio
                .tune(&self.rt_handle, ch.id.clone(), ch.name.clone(), rs, true);
        }
    }

    pub fn stop_room_radio(&mut self, channel: String, cx: &mut Context<Self>) {
        self.watch_drawer_open = false;
        self.sounds.radio.stop_room(&channel);
        self.send_server_raw(ClientMessage::Radio {
            channel,
            op: "stop".to_string(),
            url: None,
            preset_id: None,
            title: None,
            genre: None,
            host_only: None,
        });
        cx.notify();
    }

    pub fn set_radio_volume(&mut self, vol: f32) {
        let clamped = vol.clamp(0.0, 1.0);
        self.store.sounds.radio_volume = clamped;
        self.store.save();
        self.sounds.radio.set_volume(&self.rt_handle, clamped);
    }

    pub fn jump_to_radio_room(&mut self, room_id: &str, cx: &mut Context<Self>) {
        self.leave_settings_if_needed();
        if self.voice_space.is_some()
            && self.voice_channels().iter().any(|c| c.id == room_id)
        {
            self.come_back_to_voice_space();
        }
        let in_voice_here = self.server_voice_here() == Some(room_id);
        self.active_view = ActiveView::Room {
            channel_id: room_id.to_string(),
            read_only: !in_voice_here,
        };
        cx.notify();
    }

    pub(in crate::ui) fn sync_radio_player(&mut self) {
        let in_parked_voice = self.voice_space.is_some()
            && self.active_voice_channel.is_some()
            && !self.active_voice_is_home;
        let use_parked = in_parked_voice
            && self
                .sounds
                .radio
                .snapshot()
                .room_id
                .as_deref()
                .is_none_or(|rid| self.voice_channels().iter().any(|c| c.id == rid));
        let status = if use_parked {
            self.voice_conn_status()
        } else {
            self.conn_status
        };
        if matches!(
            status,
            ConnStatus::Idle | ConnStatus::Offline | ConnStatus::Refused
        ) {
            if self.sounds.radio.is_active() {
                self.sounds.radio.stop_all();
            }
            return;
        }
        if status != ConnStatus::Online {
            return;
        }
        let (channels, vc) = if use_parked {
            (self.voice_channels(), self.active_voice_channel.clone())
        } else {
            (
                self.channels.as_slice(),
                self.server_voice_here().map(str::to_string),
            )
        };
        self.sounds
            .radio
            .sync_rooms(&self.rt_handle, channels, vc.as_deref());
    }
}
