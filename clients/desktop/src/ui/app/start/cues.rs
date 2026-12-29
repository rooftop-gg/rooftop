//! One's name, toasts, the sounds of the interface, streamer mode, muting all alerts.
use super::*;

impl RooftopApp {
    pub fn display_name(&self) -> String {
        if let Some(me_id) = &self.me {
            if let Some(m) = self.members.get(me_id) {
                return m.name.clone();
            }
        }
        if !self.store.saved_name.is_empty() {
            return self.store.saved_name.clone();
        }
        Words::new(self.store.lang).t("Invité", "Guest").to_string()
    }

    pub fn account_handle(&self) -> String {
        if !self.store.saved_name.trim().is_empty() {
            return self.store.saved_name.clone();
        }
        if let Some(me_id) = &self.me {
            if let Some(h) = self
                .members
                .get(me_id)
                .and_then(|m| m.handle.as_deref())
                .filter(|s| !s.trim().is_empty())
            {
                return h.to_string();
            }
        }
        self.display_name()
    }

    pub fn push_toast(&mut self, text: impl Into<String>) {
        let txt = text.into();
        let (tone, icon_name) = toast::infer_toast_meta(&txt);
        self.push_toast_card(tone, icon_name, txt, None);
    }

    pub fn push_toast_card(
        &mut self,
        tone: toast::ToastTone,
        icon_name: &'static str,
        title: impl Into<String>,
        subtitle: Option<String>,
    ) {
        let title = title.into();
        let expires = Instant::now() + Duration::from_millis(4500);
        // Said already and still on screen (each try of a lost connection): it stays, it does not pile up.
        if let Some(same) = self.toasts.iter_mut().find(|card| card.act.is_none() && card.title == title && card.subtitle == subtitle) {
            same.expires = expires;
            return;
        }
        self.toast_seq = self.toast_seq.wrapping_add(1);
        self.toasts.push(toast::AppToast {
            id: self.toast_seq,
            tone,
            icon_name,
            title,
            subtitle,
            expires,
            act: None,
        });
        if self.toasts.len() > 4 {
            self.toasts.remove(0);
        }
    }

    pub fn cue_category(cue: &str) -> SoundCategory {
        if cue.starts_with("box/") {
            return SoundCategory::Soundbox;
        }
        match cue {
            "join" | "leave" | "enter" | "out" | "moved" | "shareOn" | "shareOff" | "shareSwitch" => {
                SoundCategory::Presence
            }
            "message" => SoundCategory::Dm,
            "chat" => SoundCategory::RoomChat,
            "mention" => SoundCategory::Mention,
            "wizz" => SoundCategory::Wizz,
            "online" => SoundCategory::Online,
            "ring" | "calling" | "hangup" | "cut" | "back" | "kick" | "ban" => SoundCategory::System,
            _ => SoundCategory::Ui,
        }
    }

    pub fn is_streamer_mode_active(&self) -> bool {
        self.store.streamer_mode
            || (self.store.streamer_mode_auto
                && self.streamer_auto_detected
                && !self.streamer_manual_override)
    }

    pub fn set_streamer_mode(&mut self, active: bool) {
        self.store.streamer_mode = active;
        if active {
            self.streamer_manual_override = false;
        } else if self.streamer_auto_detected {
            self.streamer_manual_override = true;
        }
        os_shell::set_streamer_mode(self.is_streamer_mode_active());
        self.store.save();
    }

    pub fn set_streamer_mode_auto(&mut self, auto: bool) {
        self.store.streamer_mode_auto = auto;
        if auto {
            self.streamer_manual_override = false;
            self.last_streamer_probe = Instant::now() - Duration::from_secs(10);
        }
        os_shell::set_streamer_mode(self.is_streamer_mode_active());
        self.store.save();
    }

    pub fn disable_streamer_mode(&mut self) {
        self.store.streamer_mode = false;
        if self.streamer_auto_detected {
            self.streamer_manual_override = true;
        }
        os_shell::set_streamer_mode(self.is_streamer_mode_active());
        self.store.save();
    }

    pub fn is_notify_globally_muted(&self) -> bool {
        self.store.is_notify_globally_muted(now_ms())
    }

    pub fn effective_alert_status(&self) -> PresenceStatus {
        if self.store.status == PresenceStatus::Busy || self.is_notify_globally_muted() {
            PresenceStatus::Busy
        } else {
            self.store.status
        }
    }

    pub fn set_global_notify_mute(&mut self, duration_ms: Option<u64>, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let detail = match duration_ms {
            None => "off",
            Some(u64::MAX) => "forever",
            Some(d) if d <= 15 * 60_000 => "15m",
            Some(d) if d <= 3_600_000 => "1h",
            Some(d) if d <= 2 * 3_600_000 => "2h",
            Some(_) => "8h",
        };
        self.store.notify_muted_until = match duration_ms {
            None => None,
            Some(u64::MAX) => Some(u64::MAX),
            Some(d) => Some(now_ms().saturating_add(d)),
        };
        self.store.save();
        self.send_telemetry("feat_notify_mute", detail.to_string());
        self.sync_overlay(cx);
        if let Some(rem) = self.store.notify_mute_remaining_label(now_ms(), self.store.lang == Lang::En) {
            let msg = if self.store.lang == Lang::En {
                format!("Notifications muted ({rem})")
            } else {
                format!("Notifications coupées ({rem})")
            };
            self.push_toast(msg);
        } else {
            self.push_toast(w.t("Notifications réactivées", "Notifications unmuted"));
        }
    }

    pub fn play_ui_cue(&self, cue: &str) -> bool {
        self.play_ui_cue_cat(cue, Self::cue_category(cue))
    }

    pub fn play_ui_cue_cat(&self, cue: &str, cat: SoundCategory) -> bool {
        if self.is_streamer_mode_active() {
            return false;
        }
        if !self.store.sounds.enabled || self.store.sounds.volume <= 0.001 {
            return false;
        }
        // Match Electron: self-actions still play in Busy/muted mode; only social/incoming/presence alerts stay quiet.
        let is_self_cue = matches!(
            cue,
            "mute"
                | "unmute"
                | "deafen"
                | "undeafen"
                | "enter"
                | "out"
                | "moved"
                | "hangup"
                | "cut"
                | "back"
                | "kick"
                | "ban"
                | "calling"
                | "pttOn"
                | "pttOff"
                | "shareSwitch"
                | "tick"
        );
        if (self.effective_alert_status() == PresenceStatus::Busy || self.feedback_voice.is_some())
            && !is_self_cue
        {
            return false;
        }
        if !sound_category_enabled(&self.store.sounds, cat) {
            return false;
        }
        self.sounds.play_cue(cue, self.store.sounds.volume);
        true
    }

    /// Play the sniper (`kick`) or bomb (`ban`) cue with a 1.5s same-kind dedupe guard so global bans
    /// never double-stack when the admin is also sitting in the target's voice call.
    pub fn play_sanction_cue(&mut self, kind: &str) -> bool {
        let cue: &'static str = if kind == "ban" { "ban" } else { "kick" };
        let now = Instant::now();
        if let Some((prev, at)) = self.last_sanction_cue {
            if prev == cue && now.duration_since(at) < Duration::from_millis(1500) {
                return false;
            }
        }
        self.last_sanction_cue = Some((cue, now));
        self.play_ui_cue(cue)
    }
}
