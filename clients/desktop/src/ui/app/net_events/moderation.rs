//! Moderation and errors: moved, kicked, sanctioned, muted, deafened, paused, a webhook secret, a refusal.
use super::*;

impl RooftopApp {
    /// A mod or the AFK timer moved us to another voice room.
    pub(super) fn on_moved(&mut self, ch: String, afk: bool) {
        if self.voice_space.is_none() {
            self.join_voice_with_cue(&ch, "moved");
            if afk {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Déplacé vers le salon AFK après inactivité",
                    "Moved to AFK channel due to inactivity",
                ));
            }
        }
    }

    /// Kicked or banned from a room: out of its voice, out of its view when banned, with a cue and a toast.
    pub(super) fn on_room_kicked(&mut self, channel: String, banned: bool) {
        if self.server_voice_here() == Some(channel.as_str())
        {
            self.leave_voice_with_cue(false);
        }
        if banned
            && matches!(&self.active_view, ActiveView::Room { channel_id, .. } if channel_id == &channel)
        {
            self.last_room = None;
            self.active_view = ActiveView::Place;
        }
        self.play_sanction_cue(if banned { "ban" } else { "kick" });
        let w = Words::new(self.store.lang);
        self.push_toast(if banned {
            w.t("Banni du salon", "Banned from room")
        } else {
            w.t("Retiré du salon", "Kicked from room")
        });
    }

    /// A member was sanctioned: their sounds cut, and the cue played for its author or anyone in the same voice room.
    pub(super) fn on_sanction(&mut self, kind: String, channel: Option<String>, member: String, actor: Option<String>) {
        let now = Instant::now();
        self.sounds.stop_soundbox_from(&member);
        {
            let mut cutoffs = self.soundbox_sanction_cutoff.lock();
            cutoffs.retain(|_, at| now.duration_since(*at) < Duration::from_secs(60));
            cutoffs.insert(member.clone(), now);
        }
        self.active_sound_cues.retain(|c| c.member_id != member);
        self.recent_sanctioned
            .retain(|_, at| now.duration_since(*at) < Duration::from_secs(3));
        self.recent_sanctioned.insert(member, now);
        let my_voice_ch = if self.in_parked_voice_event {
            self.active_voice_channel.as_deref()
        } else {
            self.server_voice_here()
        };
        let is_actor = actor
            .as_deref()
            .is_some_and(|a| self.me.as_deref() == Some(a));
        let in_same_voice = channel
            .as_deref()
            .is_some_and(|ch| my_voice_ch == Some(ch))
            && !self.audio_shared.deafened.load(Ordering::Relaxed);
        if is_actor || in_same_voice {
            self.play_sanction_cue(&kind);
        }
    }

    /// A mod muted us in a room: the mic goes off when we are in it.
    pub(super) fn on_room_muted(&mut self, ch: String) {
        // Told again on coming back (reconnected, or walking in): the mic goes off only in that room.
        let here = self.server_voice_here() == Some(ch.as_str());
        self.room_muted.insert(ch);
        if here {
            self.stop_soundbox();
            self.audio_shared.muted.store(true, Ordering::Relaxed);
            let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
            self.note_mic_change("mic muted by a moderator".to_string());
            self.play_ui_cue("mute");
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Micro coupé par un modo", "Mic muted by a mod"));
        }
    }

    /// A mod lifted our mute in a room: the mic comes back on when nothing else keeps it off.
    pub(super) fn on_room_unmuted(&mut self, ch: String) {
        let here = self.server_voice_here() == Some(ch.as_str());
        self.room_muted.remove(&ch);
        if here
            && !self.store.mic_muted
            && !self.room_deafened.contains(&ch)
            && !self.audio_shared.deafened.load(Ordering::Relaxed)
            && self.may_talk_in_current_voice()
        {
            self.audio_shared.muted.store(false, Ordering::Relaxed);
            self.last_local_mute_toggle = Some(Instant::now());
            let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(false));
            self.note_mic_change("mic unmuted by a moderator".to_string());
            self.play_ui_cue("unmute");
        }
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Tu peux rallumer ton micro", "You may turn your mic back on"));
    }

    /// A mod server-deafened us in a room: mic and sound off when we are in it.
    pub(super) fn on_room_deafened(&mut self, ch: String) {
        let here = self.server_voice_here() == Some(ch.as_str());
        self.room_deafened.insert(ch);
        if here {
            self.stop_soundbox();
            self.audio_shared.muted.store(true, Ordering::Relaxed);
            self.audio_shared.server_deafened.store(true, Ordering::Relaxed);
            let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
            self.note_mic_change("server-deafened by a moderator".to_string());
            self.play_ui_cue("mute");
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Son coupé par un modo (sourd serveur)",
                "Server-deafened by a mod",
            ));
        }
    }

    /// A mod lifted our server deafen in a room.
    pub(super) fn on_room_undeafened(&mut self, ch: String) {
        let here = self.server_voice_here() == Some(ch.as_str());
        self.room_deafened.remove(&ch);
        if here {
            self.audio_shared.server_deafened.store(false, Ordering::Relaxed);
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Un modo a rétabli ton son",
                "A mod lifted your server deafen",
            ));
        }
    }

    /// Paused in a room until a given time, or the pause lifted.
    pub(super) fn on_paused(&mut self, channel: String, until: Option<u64>) {
        let w = Words::new(self.store.lang);
        match until {
            Some(until) => {
                self.paused_until.insert(channel.clone(), until);
                if self.server_voice_here() == Some(channel.as_str()) {
                    self.stop_soundbox();
                    self.audio_shared.muted.store(true, Ordering::Relaxed);
                    let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
                }
                self.play_ui_cue("mute");
                self.push_toast(w.t("Tu es en pause dans ce salon", "You are paused in this room"));
            }
            None => {
                self.paused_until.remove(&channel);
                self.push_toast(w.t("Ta pause est levée", "Your pause is lifted"));
            }
        }
    }

    /// A webhook's secret URL, shown once; the create form is cleared unless it was a rotation.
    pub(super) fn on_webhook_secret(
        &mut self,
        channel: String,
        id: String,
        url: String,
        github_url: String,
        rotated: bool,
        cx: &mut Context<Self>,
    ) {
        if !rotated {
            self.webhook_name_input.update(cx, |s, cx| s.emplace("", cx));
            self.webhook_gh_secret_input.update(cx, |s, cx| s.emplace("", cx));
            self.room_cfg_unfolded.remove("hook");
        }
        self.webhook_secret_reveal = Some(WebhookSecretReveal {
            channel,
            id,
            url,
            github_url,
            rotated,
        });
    }

    /// Any other server refusal: voice errors handled first (leave, reclaim the seat), then the error shown in a toast.
    pub(super) fn on_server_error(&mut self, e: String, cx: &mut Context<Self>) {
        if matches!(e.as_str(), "forbidden" | "name_taken" | "bad" | "slow_down") {
            self.room_cfg_saving = None;
            self.member_edit_saving = None;
            self.forget_room_topics();
        }
        let w = Words::new(self.store.lang);
        if e == "bad" {
            let voice_here = self.server_voice_here().map(str::to_string);
            let action = classify_voice_bad_error(
                voice_here.as_deref(),
                &self.channels,
                self.pending_media_request,
                self.media_seat_reclaim_tried,
                self.livekit_connected,
            );
            if voice_here.is_some() {
                self.pending_media_request = false;
            }
            match action {
                VoiceBadErrorAction::LeaveDeletedRoom => {
                    if let Some(vc) = voice_here.as_deref() {
                        self.leave_deleted_voice_room(vc, true, cx);
                    }
                    return;
                }
                VoiceBadErrorAction::ReclaimSeat => {
                    self.media_seat_reclaim_tried = true;
                    self.push_voice_state();
                    return;
                }
                VoiceBadErrorAction::LeaveLostReconnect => {
                    self.leave_voice_with_cue(false);
                    self.play_ui_cue("cut");
                    self.sync_overlay(cx);
                    self.push_toast(w.t("Connexion vocale perdue", "Voice connection lost"));
                    return;
                }
                VoiceBadErrorAction::ShowError => {}
            }
        }
        if should_leave_voice_on_server_error(
            &e,
            self.server_voice_here().is_some(),
            self.livekit_connected,
        ) {
            self.leave_voice_with_cue(false);
            self.play_ui_cue("cut");
            self.sync_overlay(cx);
        }
        match server_error_text(&e, w) {
            Some(text) => self.push_toast(text),
            None => {
                crate::diag::log(format!("server error code={e}"));
                self.push_toast(server_error_fallback(w));
            }
        }
    }
}
