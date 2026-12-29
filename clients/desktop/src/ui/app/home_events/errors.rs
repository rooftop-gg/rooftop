//! A refusal, a push notification tested, the connection lost.
use super::*;

impl RooftopApp {
    /// Applies an error from the front desk: closes a stale dialog, retries or leaves the call, says why.
    pub(super) fn on_home_error(&mut self, e: String, cx: &mut Context<Self>) {
        if e == "bad" && self.active_voice_is_home && self.pending_media_request {
            self.pending_media_request = false;
            if !self.media_seat_reclaim_tried {
                self.media_seat_reclaim_tried = true;
                self.push_voice_state();
                return;
            } else if !self.livekit_connected {
                self.leave_voice_with_cue(false);
                self.play_ui_cue("cut");
                self.sync_overlay(cx);
                let w = Words::new(self.store.lang);
                self.push_toast(w.t("Connexion vocale perdue", "Voice connection lost"));
                return;
            }
        }
        if should_leave_voice_on_home_error(
            &e,
            self.active_voice_is_home && self.active_voice_channel.is_some(),
            self.livekit_connected,
        ) {
            self.leave_voice_with_cue(false);
            self.play_ui_cue("cut");
            self.sync_overlay(cx);
        }
        let w = Words::new(self.store.lang);
        if e == "sound_limit" {
            self.pending_sound_add = None;
            self.push_toast(match self.store.lang {
                Lang::Fr => format!(
                    "Limite atteinte ({SOUNDS_MAX} sons perso max) : retire un son pour en ajouter un autre."
                ),
                Lang::En => format!(
                    "Limit reached ({SOUNDS_MAX} custom sounds max): remove one to add another."
                ),
            });
            return;
        }
        let pending_fresh = self
            .pending_sound_add
            .as_ref()
            .is_some_and(|(_, at)| at.elapsed() < Duration::from_secs(10));
        if !pending_fresh {
            self.pending_sound_add = None;
        }
        if pending_fresh && e == "bad" {
            self.pending_sound_add = None;
            self.push_toast(w.t(
                "Impossible d'enregistrer ce son dans ta Soundbox.",
                "Could not save this sound to your Soundbox.",
            ));
            return;
        }
        match home_error_text(&e, w) {
            Some(text) => self.push_toast(text),
            None => {
                crate::diag::log(format!("home error: {e}"));
                self.push_toast(server_error_fallback(w));
            }
        }
    }

    /// Shows how the test push to our phones went.
    pub(super) fn on_home_push_tested(&mut self, sent: u32, failed: u32, gone: u32, count: u32, detail: Option<String>) {
        self.push_test_busy = false;
        let w = Words::new(self.store.lang);
        let (ok, msg) = if count == 0 {
            (
                false,
                w.t(
                    "Aucun téléphone enregistré sur ce compte.",
                    "No phone registered on this account.",
                )
                .to_string(),
            )
        } else if sent > 0 && failed == 0 {
            (
                true,
                if sent == 1 {
                    w.t(
                        "Notification de test envoyée à ton téléphone.",
                        "Test notification sent to your phone.",
                    )
                    .to_string()
                } else {
                    format!(
                        "{sent} {}",
                        w.t(
                            "notifications de test envoyées.",
                            "test notifications sent."
                        )
                    )
                },
            )
        } else if sent > 0 {
            (
                true,
                format!(
                    "{sent} {}, {failed} {}",
                    w.t("envoyée(s)", "sent"),
                    w.t("en échec", "failed")
                ),
            )
        } else if gone > 0 && failed == 0 {
            (
                false,
                w.t(
                    "Token expiré : rouvre Rooftop sur ton téléphone.",
                    "Token expired: reopen Rooftop on your phone.",
                )
                .to_string(),
            )
        } else {
            let base = w.t(
                "Échec de l'envoi sur le téléphone.",
                "Failed to deliver push to phone.",
            );
            (
                false,
                match detail.as_deref().filter(|s| !s.is_empty()) {
                    Some(d) => format!("{base} ({d})"),
                    None => base.to_string(),
                },
            )
        };
        self.push_test_verdict = Some((ok, msg.clone()));
        self.push_toast(msg);
    }

    /// Notes the front desk went away: calls, rings and staff rights wait for the next connection.
    pub(super) fn on_home_disconnected(&mut self) {
        self.dm_mutuals_asked = None;
        self.dm_notes_queue.clear();
        self.clear_incoming_ring();
        if self.home_synced && self.pre_disconnect_online_friends.is_empty() {
            self.pre_disconnect_online_friends = self
                .friends
                .iter()
                .filter(|f| f.online)
                .map(|f| f.id.clone())
                .collect();
        }
        self.home_live = false;
        if let Some(r) = self.reboot_notice.as_mut() {
            r.reconnecting = true;
        }
        self.pending_sound_add = None;
        // Calls are said again on the next welcome (server/home/home.ts replays them): none kept stale meanwhile.
        self.home_calls.clear();
        self.home_call_no_clips.clear();
        self.home_call_recorders.clear();
        self.home_call_started_at.clear();
        self.outbox.connection_lost(true, "", Instant::now());
        self.is_platform_staff = false;
    }
}
