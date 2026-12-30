//! Wizz: when one may be sent, sending it, the shake.
use crate::ui::*;

impl RooftopApp {
    pub fn wizz_cooldown_secs(&self, key: &str) -> Option<u64> {
        let until = self.wizz_cooldowns.get(key)?;
        let now = Instant::now();
        if *until > now {
            Some((until.duration_since(now).as_millis() as u64).div_ceil(1000))
        } else {
            None
        }
    }

    pub fn can_room_wizz(&self, ch_id: &str) -> bool {
        if self.active_voice_is_home || self.active_voice_channel.as_deref() != Some(ch_id) {
            return false;
        }
        if self.is_self_guest() {
            return false;
        }
        if self.room_muted.contains(ch_id) || self.room_deafened.contains(ch_id) {
            return false;
        }
        if let Some(vs) = &self.voice_space {
            if vs.status != Some(ConnStatus::Online) {
                return false;
            }
            let Some(room) = vs.channels.iter().find(|c| c.id == ch_id && c.kind == "voice") else {
                return false;
            };
            if crate::protocol::is_afk_channel(room, vs.info.as_ref()) {
                return false;
            }
            let me_member = vs.me.as_deref().and_then(|id| vs.members.get(id));
            if crate::roles::step_in(Some(room), me_member) == Step::Guest {
                return false;
            }
            if let Some(me_id) = vs.me.as_deref() {
                if let Some(until) = room.pauses.as_ref().and_then(|p| p.get(me_id).copied()) {
                    if until > crate::ui::now_ms() {
                        return false;
                    }
                }
            }
            return crate::roles::can_in(me_member, Some(room), crate::roles::PERM_CONNECT_SPEAK, &vs.roles);
        }
        if self.conn_status != ConnStatus::Online {
            return false;
        }
        let Some(room) = self.channels.iter().find(|c| c.id == ch_id && c.kind == "voice") else {
            return false;
        };
        if self.is_afk_channel(room) || self.my_step(Some(room)) == Step::Guest {
            return false;
        }
        self.may_talk_in_current_voice() && self.my_pause_left(ch_id).is_none()
    }

    /// Whether a wizz may go to this conversation now, and what its button says.
    pub(in crate::ui) fn wizz_state(&self, with: &str, w: Words) -> (&'static str, bool) {
        let blocked = self.dm_wizz_blocked_reason(with);
        let tip = match blocked {
            Some("offline") => w.t("Hors ligne, impossible d'envoyer un wizz", "Offline, can't send a nudge"),
            Some("busy") => w.t("Ne pas déranger, impossible d'envoyer un wizz", "Do not disturb, can't send a nudge"),
            _ => w.t("Envoyer un wizz", "Send a nudge"),
        };
        (tip, blocked.is_none() && self.wizz_cooldown_secs(&format!("dm:{with}")).is_none())
    }

    pub fn dm_wizz_blocked_reason(&self, with: &str) -> Option<&'static str> {
        if let Some(f) = self.friends.iter().find(|x| x.id == with) {
            if !f.online {
                return Some("offline");
            }
            if f.status.as_deref() == Some("busy") {
                return Some("busy");
            }
        }
        None
    }

    pub fn can_dock_wizz(&self) -> bool {
        let Some(ch) = self.active_voice_channel.as_deref() else {
            return false;
        };
        if self.active_voice_is_home {
            self.dm_wizz_blocked_reason(ch).is_none()
        } else {
            self.can_room_wizz(ch)
        }
    }

    pub fn dock_wizz_cooldown_secs(&self) -> Option<u64> {
        let ch = self.active_voice_channel.as_deref()?;
        let key = if self.active_voice_is_home {
            format!("dm:{ch}")
        } else {
            format!("room:{ch}")
        };
        self.wizz_cooldown_secs(&key)
    }

    pub fn trigger_dock_wizz(&mut self) {
        if let Some(ch) = self.active_voice_channel.clone() {
            let is_dm = self.active_voice_is_home;
            self.send_wizz(&ch, is_dm);
        }
    }

    pub fn send_wizz(&mut self, target: &str, is_dm: bool) {
        if self.is_self_guest() {
            return;
        }
        let key = if is_dm {
            format!("dm:{target}")
        } else {
            format!("room:{target}")
        };
        if self.wizz_cooldown_secs(&key).is_some() {
            return;
        }
        let w = Words::new(self.store.lang);
        if is_dm {
            if let Some(reason) = self.dm_wizz_blocked_reason(target) {
                let msg = if reason == "busy" {
                    w.t("Cet ami est en mode Occupé", "This friend is set to Busy")
                } else {
                    w.t("Impossible d'envoyer un wizz hors ligne", "Cannot nudge while offline")
                };
                self.push_toast(msg);
                return;
            }
            let _ = self.home_cmd_tx.send(HomeCommand::Wizz(target.to_string()));
        } else {
            if !self.can_room_wizz(target) {
                self.push_toast(w.t("Rejoins le vocal pour envoyer un wizz", "Join voice to send a nudge"));
                return;
            }
            // A wizz goes to the room we talk in, wherever we look.
            let _ = self.net_cmd_tx.send(NetCommand::OnVoice(Box::new(NetCommand::Wizz {
                channel: target.to_string(),
            })));
        }
        // Exact Electron WIZZ_REST = 10_000ms cooldown per room/DM thread
        self.wizz_cooldowns
            .insert(key, Instant::now() + Duration::from_secs(10));
        self.trigger_wizz_local();
    }

    pub fn trigger_wizz_local(&mut self) {
        if self.store.status == PresenceStatus::Busy || self.is_streamer_mode_active() {
            return;
        }
        let now = Instant::now();
        self.wizz_started = Some(now);
        // Exact Electron 600ms shake curve
        self.wizz_until = Some(now + Duration::from_millis(600));
        self.play_ui_cue_cat("wizz", SoundCategory::Wizz);
    }

    /// Exact 10-step 2D diagonal shake matching `src/style.css:345` `@keyframes wizz` (600ms).
    pub fn wizz_shake_offset(&self) -> (f32, f32) {
        let (Some(start), Some(until)) = (self.wizz_started, self.wizz_until) else {
            return (0.0, 0.0);
        };
        let now = Instant::now();
        if now >= until {
            return (0.0, 0.0);
        }
        let frac = (now.duration_since(start).as_secs_f32() / 0.600).clamp(0.0, 1.0);
        // Keyframes from src/style.css:345: 10% (-6,2), 20% (6,-2), 30% (-5,3), 40% (5,-3),
        // 50% (-3,-3), 60% (3,3), 70% (-4,2), 80% (4,-2), 90% (-2,1), 100% (0,0)
        const STEPS: &[(f32, f32)] = &[
            (0.0, 0.0),
            (-6.0, 2.0),
            (6.0, -2.0),
            (-5.0, 3.0),
            (5.0, -3.0),
            (-3.0, -3.0),
            (3.0, 3.0),
            (-4.0, 2.0),
            (4.0, -2.0),
            (-2.0, 1.0),
            (0.0, 0.0),
        ];
        let idx = ((frac * 10.0).floor() as usize).min(9);
        let t = (frac * 10.0) - idx as f32;
        let (x0, y0) = STEPS[idx];
        let (x1, y1) = STEPS[idx + 1];
        (x0 + (x1 - x0) * t, y0 + (y1 - y0) * t)
    }
}
