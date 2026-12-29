//! A wizz, a ring, a call pass, custom sounds.
use super::*;

impl RooftopApp {
    /// Shakes the window for a received wizz, with a desktop notice.
    pub(super) fn on_home_wizz(&mut self, with: String, from: String) {
        if self.effective_alert_status() != PresenceStatus::Busy
            && !self.is_streamer_mode_active()
            && !self.is_dm_muted(&with)
        {
            self.trigger_wizz_local();
            if should_fire_desktop_notify(
                self.store.notify_desktop,
                &self.store.notify,
                self.effective_alert_status(),
                self.last_window_focused,
                self.store.notify.calls,
            ) {
                let w = Words::new(self.store.lang);
                let (who, who_av) =
                    wizz_sender(&self.friends, &self.dm_groups, &with, &from, w.t("Ami", "Friend"));
                let body = w.t("t'a envoyé un wizz", "sent you a nudge");
                let wizz_sound_on = self.store.sounds.enabled && self.store.sounds.wizz;
                let avatar_path = self.notif_avatar_path(who_av.as_deref(), true, None, &who);
                self.queue_user_attention(false);
                os_shell::notify_desktop_with_opts(
                    &who,
                    &body,
                    Some((true, with.clone())),
                    os_shell::DesktopNotifyOpts {
                        urgency: os_shell::DesktopNotifyUrgency::Normal,
                        category: os_shell::DesktopNotifyCategory::Message,
                        suppress_os_sound: self.store.notify.suppress_os_sound
                            && wizz_sound_on,
                        replace_tag: Some(format!("wizz:{with}")),
                        space_url: None,
                        open_label: Some(w.t("Ouvrir", "Open").to_string()),
                        avatar_path,
                        msg_id: None,
                    },
                );
            }
        }
    }

    /// Rings for an incoming call, with a desktop notice.
    pub(super) fn on_home_ring(&mut self, mut r: IncomingRing) {
        if r.from_name.is_empty() {
            let unknown = Words::new(self.store.lang).t("Ami", "Friend");
            r.from_name = IncomingRing::from_wire(
                &serde_json::json!({ "with": r.with, "from": r.from }),
                &self.friends,
                unknown,
            )
            .from_name;
        }
        if self.effective_alert_status() != PresenceStatus::Busy {
            self.last_ring_tick = Some(Instant::now());
            let cue_played = self.play_ui_cue_cat("ring", SoundCategory::System);
            if should_fire_desktop_notify(
                self.store.notify_desktop,
                &self.store.notify,
                self.effective_alert_status(),
                self.last_window_focused,
                self.store.notify.calls,
            ) {
                let w = Words::new(self.store.lang);
                let caller_av = self
                    .friends
                    .iter()
                    .find(|f| f.id == r.from || f.id == r.with)
                    .and_then(|f| f.avatar.clone());
                let avatar_path =
                    self.notif_avatar_path(caller_av.as_deref(), true, None, &r.from_name);
                self.queue_user_attention(true);
                os_shell::notify_desktop_with_opts(
                    &r.from_name,
                    w.t("t'appelle sur Rooftop", "is calling you on Rooftop"),
                    Some((true, r.with.clone())),
                    os_shell::DesktopNotifyOpts {
                        urgency: os_shell::DesktopNotifyUrgency::Critical,
                        category: os_shell::DesktopNotifyCategory::Call,
                        suppress_os_sound: self.store.notify.suppress_os_sound
                            && cue_played,
                        replace_tag: Some(format!("call:{}", r.with)),
                        space_url: None,
                        open_label: Some(w.t("Ouvrir", "Open").to_string()),
                        avatar_path,
                        msg_id: None,
                    },
                );
            }
            self.incoming_ring = Some(r);
        }
    }

    /// Joins our DM call's media with the pass the front desk gave.
    pub(super) fn on_home_media_pass(
        &mut self,
        with: String,
        livekit_url: String,
        token: String,
        e2ee_suite: Option<String>,
    ) {
        if self.active_voice_is_home
            && self.active_voice_channel.as_deref() == Some(with.as_str())
        {
            self.pending_media_request = false;
            if should_keep_live_media_call(
                self.livekit_connected,
                self.livekit_channel.as_deref(),
                self.livekit_url.as_deref(),
                &with,
                &livekit_url,
            ) {
                crate::diag::log(format!(
                    "livekit keeping active DM call on WS reconnect with={with}"
                ));
                self.media_next_retry_at = None;
                let _ = self.media_cmd_tx.send(MediaCommand::MlsPassRenewed {
                    channel: with,
                    is_home: true,
                });
                return;
            }
            self.livekit_connected = false;
            self.livekit_channel = None;
            self.livekit_url = Some(livekit_url.clone());
            self.media_next_retry_at = Some(Instant::now() + Duration::from_secs(10));
            let _ = self.media_cmd_tx.send(MediaCommand::Join {
                channel: with,
                is_home: true,
                livekit_url,
                token,
                bitrate: None,
                e2ee_identity: self.home_me.clone(),
                e2ee_origin: Some(self.http.front_url.clone()),
                e2ee_suite,
            });
        }
    }

    /// Applies our custom sounds and confirms one just added.
    pub(super) fn on_home_sounds(&mut self, s: Vec<CustomSound>) {
        let confirmed = self
            .pending_sound_add
            .as_ref()
            .is_some_and(|(fid, _)| s.iter().any(|one| one.file == *fid));
        if confirmed {
            self.pending_sound_add = None;
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Son ajouté à ta Soundbox.", "Sound added to your Soundbox."));
        }
        self.custom_sounds = s;
        self.prefetch_custom_sounds();
    }
}
