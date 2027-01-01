//! Devices and voice preferences: mic, speakers, push to talk, hotkeys, volumes.
use crate::ui::*;

impl RooftopApp {
    pub fn start_mic_test(&mut self) {
        self.mic_test_active = true;
        let _ = self.media_cmd_tx.send(MediaCommand::StartMicTest);
    }

    pub fn stop_mic_test(&mut self) {
        self.mic_test_active = false;
        self.audio_shared.hear_self.store(false, Ordering::Relaxed);
        let _ = self.media_cmd_tx.send(MediaCommand::StopMicTest);
    }

    pub fn refresh_audio_devices(&mut self) {
        let (ins, outs) = list_audio_devices();
        self.input_devices = ins;
        self.output_devices = outs;
    }

    pub fn send_telemetry(&self, event: &'static str, detail: String) {
        let http = self.http.clone();
        self.rt_handle.spawn(async move {
            http.send_telemetry(event, &detail).await;
        });
    }

    pub(in crate::ui) fn apply_input_device(&mut self, name: String) {
        self.store.input_device = name.clone();
        {
            let mut sel = self.audio_shared.selected_input.lock();
            *self.audio_shared.pending_suggestion_switch.lock() = None;
            *self.audio_shared.mic_switch_result.lock() = None;
            *sel = name;
            self.audio_shared
                .input_device_gen
                .fetch_add(1, Ordering::Release);
        }
        self.audio_shared.clear_mic_suggestion();
        self.last_mic_suggestion = None;
        self.mic_switch_undo = None;
        self.store.save();
    }

    pub fn select_input_device(&mut self, name: String) {
        if self.store.input_device != name {
            let from_cat = if let Some(active) = self.audio_shared.active_mic_name.lock().clone() {
                crate::audio::classify_mic_label(&active)
            } else if self.store.input_device.is_empty() {
                "default"
            } else {
                "saved"
            };
            let to_cat = if name.is_empty() {
                "default"
            } else {
                crate::audio::classify_mic_label(&name)
            };
            self.send_telemetry("mic_manual_switch", format!("{from_cat}_to_{to_cat}"));
        }
        self.apply_input_device(name);
    }

    pub fn accept_mic_suggestion(&mut self) {
        let Some(name) = self.audio_shared.take_suggested_input() else {
            return;
        };
        // Non-blocking: hand off to the mic capture thread and wait for actual stream.play()
        // confirmation before persisting store.input_device or showing the "Switched mic" toast.
        let from_cat = if let Some(active) = self.audio_shared.active_mic_name.lock().clone() {
            crate::audio::classify_mic_label(&active)
        } else if self.store.input_device.is_empty() {
            "default"
        } else {
            "saved"
        };
        let prev_input = self.store.input_device.clone();
        self.last_mic_suggestion = None;
        self.mic_switch_undo = None;
        {
            let mut sel = self.audio_shared.selected_input.lock();
            let next_gen = self
                .audio_shared
                .input_device_gen
                .fetch_add(1, Ordering::Release)
                .wrapping_add(1);
            *self.audio_shared.pending_suggestion_switch.lock() =
                Some((next_gen, name.clone(), prev_input, from_cat));
            *sel = name;
        }
    }

    pub fn dismiss_mic_suggestion(&mut self) {
        let Some(name) = self.audio_shared.suggested_input() else {
            return;
        };
        let to_cat = crate::audio::classify_mic_label(&name);
        self.audio_shared.dismiss_suggested_input(&name);
        self.last_mic_suggestion = None;
        self.send_telemetry("mic_suggestion_dismissed", to_cat.to_string());
    }

    pub fn undo_mic_switch(&mut self) {
        let Some((prev_input, switched_to, _)) = self.mic_switch_undo.take() else {
            return;
        };
        // Dismiss the undone mic and bump probe cooldown so the silent-mic watchdog does not
        // immediately re-suggest it, then restore the previous input silently (no extra switch event).
        self.audio_shared.dismiss_suggested_input(&switched_to);
        self.apply_input_device(prev_input);
    }

    pub fn select_output_device(&mut self, name: String) {
        self.store.output_device = name.clone();
        *self.audio_shared.selected_output.lock() = name;
        self.audio_shared
            .output_device_gen
            .fetch_add(1, Ordering::Release);
        self.audio_shared.wake_output();
        self.store.save();
        // Play a crisp confirmation cue after the speaker thread reopens on the chosen output
        // so the user knows immediately whether sound reaches their headset.
        let vol = self.store.sounds.volume.clamp(0.55, 1.0);
        self.sounds.play_cue_after("tick", vol, 220);
    }

    pub fn test_output_sound(&mut self) {
        let vol = self.store.voices_volume.clamp(0.5, 1.0);
        self.sounds.play_cue("join", vol);
    }

    pub fn set_input_mode(&mut self, mode: InputMode) {
        self.store.input_mode = mode;
        self.audio_shared
            .ptt_mode
            .store(mode == InputMode::Ptt, Ordering::Relaxed);
        if mode == InputMode::Ptt {
            self.audio_shared.ptm_held.store(false, Ordering::Relaxed);
        } else {
            self.audio_shared.ptt_held.store(false, Ordering::Relaxed);
        }
        self.store.save();
    }

    pub fn set_ptt_release_ms(&mut self, ms: u32) {
        let clamped = ms.min(crate::store::PTT_RELEASE_MS_MAX);
        self.store.ptt_release_ms = clamped;
        self.audio_shared
            .ptt_release_ms
            .store(clamped, Ordering::Relaxed);
        self.store.save();
    }

    pub fn ptm_key_name(&self) -> Option<String> {
        self.store
            .ptm_key
            .as_deref()
            .map(crate::ptt::canonical_ptt_name)
            .filter(|s| !s.is_empty())
    }

    pub fn bind_ptm_key(&mut self, key: Option<String>) -> bool {
        let Some(raw) = key.filter(|s| !s.trim().is_empty()) else {
            self.store.ptm_key = None;
            self.audio_shared.ptm_key.lock().clear();
            self.audio_shared.ptm_held.store(false, Ordering::Relaxed);
            self.store.save();
            return true;
        };
        let norm = crate::ptt::canonical_ptt_name(&raw);
        if norm.is_empty() || crate::ptt::parse_ptt_binding(&norm).is_none() {
            return false;
        }
        self.store.ptm_key = Some(norm.clone());
        *self.audio_shared.ptm_key.lock() = norm.clone();
        self.audio_shared.ptm_held.store(false, Ordering::Relaxed);
        let mut cleared_conflict = false;
        if crate::ptt::canonical_chord_name(&self.store.mute_hotkey) == norm {
            self.store.mute_hotkey.clear();
            self.audio_shared.mute_hotkey.lock().clear();
            cleared_conflict = true;
        }
        if crate::ptt::canonical_chord_name(&self.store.deafen_hotkey) == norm {
            self.store.deafen_hotkey.clear();
            self.audio_shared.deafen_hotkey.lock().clear();
            cleared_conflict = true;
        }
        if crate::ptt::canonical_chord_name(self.store.overlay_hotkey.as_deref().unwrap_or(""))
            == norm
        {
            self.store.overlay_hotkey = None;
            self.audio_shared.overlay_hotkey.lock().clear();
            cleared_conflict = true;
        }
        if crate::ptt::canonical_chord_name(self.store.clip_hotkey.as_deref().unwrap_or(""))
            == norm
        {
            self.store.clip_hotkey = None;
            self.audio_shared.clip_hotkey.lock().clear();
            cleared_conflict = true;
        }
        self.store.save();
        let w = Words::new(self.store.lang);
        let label = crate::ptt::format_hotkey_label(&norm, self.store.lang == Lang::En);
        let msg = if cleared_conflict {
            format!(
                "{} : {} ({})",
                w.t("Touche Push-to-Mute", "Push-to-Mute key"),
                label,
                w.t("raccourci en conflit retiré", "conflicting shortcut cleared")
            )
        } else {
            format!("{} : {}", w.t("Touche Push-to-Mute", "Push-to-Mute key"), label)
        };
        self.push_toast(msg);
        true
    }

    pub fn is_afk_channel(&self, ch: &crate::protocol::Channel) -> bool {
        crate::protocol::is_afk_channel(ch, self.server_info.as_ref())
    }

    pub fn set_noise_mode(&mut self, mode: NoiseMode) {
        self.store.noise_mode = mode;
        self.audio_shared
            .ai_noise_suppression
            .store(mode == NoiseMode::Ai, Ordering::Relaxed);
        self.audio_shared
            .std_noise_suppression
            .store(mode == NoiseMode::Browser, Ordering::Relaxed);
        self.store.save();
    }

    pub fn set_echo_cancel(&mut self, on: bool) {
        self.store.echo_cancel = on;
        self.audio_shared.echo_cancel.store(on, Ordering::Relaxed);
        self.store.save();
    }

    pub fn set_auto_gain(&mut self, on: bool) {
        self.store.auto_gain = on;
        self.audio_shared.auto_gain.store(on, Ordering::Relaxed);
        self.store.save();
    }

    pub fn set_hotkey_capture(&mut self, target: Option<HotkeyCapture>) {
        self.hotkey_capture = target;
        self.hotkey_capture_pending_mod = None;
        self.audio_shared
            .hotkey_capturing
            .store(target.is_some(), Ordering::Relaxed);
    }

    pub fn bind_ptt_key(&mut self, key: String) -> bool {
        let norm = crate::ptt::canonical_ptt_name(&key);
        if norm.is_empty() || crate::ptt::parse_ptt_binding(&norm).is_none() {
            return false;
        }
        self.store.ptt_key = norm.clone();
        *self.audio_shared.ptt_key.lock() = norm.clone();
        // Never leave a Mute or Deafen shortcut colliding with the active Push-to-Talk key.
        let mut cleared_conflict = false;
        if crate::ptt::canonical_chord_name(&self.store.mute_hotkey) == norm {
            self.store.mute_hotkey.clear();
            self.audio_shared.mute_hotkey.lock().clear();
            cleared_conflict = true;
        }
        if crate::ptt::canonical_chord_name(&self.store.deafen_hotkey) == norm {
            self.store.deafen_hotkey.clear();
            self.audio_shared.deafen_hotkey.lock().clear();
            cleared_conflict = true;
        }
        if crate::ptt::canonical_chord_name(self.store.overlay_hotkey.as_deref().unwrap_or(""))
            == norm
        {
            self.store.overlay_hotkey = None;
            self.audio_shared.overlay_hotkey.lock().clear();
            cleared_conflict = true;
        }
        if crate::ptt::canonical_chord_name(self.store.clip_hotkey.as_deref().unwrap_or(""))
            == norm
        {
            self.store.clip_hotkey = None;
            self.audio_shared.clip_hotkey.lock().clear();
            cleared_conflict = true;
        }
        self.store.save();
        let w = Words::new(self.store.lang);
        let label = crate::ptt::format_hotkey_label(&norm, self.store.lang == Lang::En);
        let msg = if cleared_conflict {
            format!(
                "{} : {} ({})",
                w.t("Touche Push-to-Talk", "Push-to-Talk key"),
                label,
                w.t("raccourci en conflit retiré", "conflicting shortcut cleared")
            )
        } else {
            format!("{} : {}", w.t("Touche Push-to-Talk", "Push-to-Talk key"), label)
        };
        self.push_toast(msg);
        true
    }

    pub fn bind_voice_hotkey(
        &mut self,
        action: crate::ptt::VoiceToggleAction,
        new_key: Option<&str>,
    ) -> bool {
        if let Some(raw) = new_key
            && crate::ptt::canonical_chord_name(raw).is_empty()
        {
            return false;
        }
        // The key held in this mode: to talk, or to mute.
        let ptt_mode = self.store.input_mode == InputMode::Ptt;
        let held_key = if ptt_mode {
            Some(self.ptt_key_name())
        } else {
            self.ptm_key_name()
        };
        let w = Words::new(self.store.lang);
        match crate::ptt::rebind_voice_hotkey(
            &self.store.mute_hotkey,
            &self.store.deafen_hotkey,
            self.store.overlay_hotkey.as_deref().unwrap_or(""),
            self.store.clip_hotkey.as_deref().unwrap_or(""),
            action,
            new_key,
            held_key.as_deref(),
        ) {
            crate::ptt::RebindOutcome::TakenByPtt => {
                self.hotkey_notice = Some((
                    action,
                    if ptt_mode {
                        w.t("Déjà ta touche pour parler.", "Already your talk key.")
                    } else {
                        w.t("Déjà ta touche Push-to-Mute.", "Already your Push-to-Mute key.")
                    }
                    .to_string(),
                    Instant::now() + Duration::from_secs(4),
                ));
            }
            crate::ptt::RebindOutcome::Updated {
                mute,
                deafen,
                overlay,
                clip,
            } => {
                self.store.mute_hotkey = mute.clone();
                self.store.deafen_hotkey = deafen.clone();
                self.store.overlay_hotkey = (!overlay.is_empty()).then_some(overlay.clone());
                self.store.clip_hotkey = (!clip.is_empty()).then_some(clip.clone());
                *self.audio_shared.mute_hotkey.lock() = mute;
                *self.audio_shared.deafen_hotkey.lock() = deafen;
                *self.audio_shared.overlay_hotkey.lock() = overlay;
                *self.audio_shared.clip_hotkey.lock() = clip;
                self.store.save();
                self.hotkey_notice = None;
            }
            crate::ptt::RebindOutcome::Moved {
                mute,
                deafen,
                overlay,
                clip,
                stolen_from,
            } => {
                self.store.mute_hotkey = mute.clone();
                self.store.deafen_hotkey = deafen.clone();
                self.store.overlay_hotkey = (!overlay.is_empty()).then_some(overlay.clone());
                self.store.clip_hotkey = (!clip.is_empty()).then_some(clip.clone());
                *self.audio_shared.mute_hotkey.lock() = mute;
                *self.audio_shared.deafen_hotkey.lock() = deafen;
                *self.audio_shared.overlay_hotkey.lock() = overlay;
                *self.audio_shared.clip_hotkey.lock() = clip;
                self.store.save();
                let target_label = match action {
                    crate::ptt::VoiceToggleAction::Mute => {
                        w.t("Couper ou rétablir le micro", "Mute or unmute the mic")
                    }
                    crate::ptt::VoiceToggleAction::Deafen => {
                        w.t("Activer ou couper la sourdine", "Deafen or undeafen")
                    }
                    crate::ptt::VoiceToggleAction::ToggleOverlay => {
                        w.t("Afficher ou masquer l'overlay", "Show or hide overlay")
                    }
                    crate::ptt::VoiceToggleAction::SaveClip => {
                        w.t("Sauvegarder un clip instantané", "Save an instant clip")
                    }
                };
                let notice = if self.store.lang == Lang::En {
                    format!("Key moved to “{target_label}”.")
                } else {
                    format!("Touche déplacée vers « {target_label} ».")
                };
                self.hotkey_notice =
                    Some((stolen_from, notice, Instant::now() + Duration::from_secs(5)));
            }
        }
        true
    }

    pub fn trigger_voice_hotkey(
        &mut self,
        action: crate::ptt::VoiceToggleAction,
        via: String,
        cx: &mut Context<Self>,
    ) {
        self.voice_toggle_via = Some(via);
        match action {
            crate::ptt::VoiceToggleAction::Mute => self.toggle_mute(),
            crate::ptt::VoiceToggleAction::Deafen => self.toggle_deafen(),
            crate::ptt::VoiceToggleAction::ToggleOverlay => {
                self.store.overlay.enabled = !self.store.overlay.enabled;
                self.store.save();
                self.sync_overlay(cx);
            }
            crate::ptt::VoiceToggleAction::SaveClip => self.clip_now(cx),
        }
        self.hotkey_flash = Some((action, Instant::now() + Duration::from_millis(400)));
    }

    pub fn handle_in_window_hotkey(
        &mut self,
        chord_str: &str,
        text_focused: bool,
        cx: &mut Context<Self>,
    ) -> bool {
        let canonical = crate::ptt::canonical_chord_name(chord_str);
        if canonical.is_empty() {
            return false;
        }
        let Some(chord) = crate::ptt::parse_hotkey_chord(&canonical) else {
            return false;
        };
        let mute = crate::ptt::canonical_chord_name(&self.store.mute_hotkey);
        let deafen = crate::ptt::canonical_chord_name(&self.store.deafen_hotkey);
        let overlay = crate::ptt::canonical_chord_name(
            self.store.overlay_hotkey.as_deref().unwrap_or(""),
        );
        let clip = crate::ptt::canonical_chord_name(
            self.store.clip_hotkey.as_deref().unwrap_or(""),
        );
        let matched = if !mute.is_empty() && canonical == mute {
            Some(crate::ptt::VoiceToggleAction::Mute)
        } else if !deafen.is_empty() && canonical == deafen {
            Some(crate::ptt::VoiceToggleAction::Deafen)
        } else if !overlay.is_empty() && canonical == overlay {
            Some(crate::ptt::VoiceToggleAction::ToggleOverlay)
        } else if !clip.is_empty() && canonical == clip {
            Some(crate::ptt::VoiceToggleAction::SaveClip)
        } else if mute.is_empty()
            && (canonical == "ctrl+shift+m" || canonical == "meta+shift+m")
            && deafen != canonical
            && overlay != canonical
            && clip != canonical
        {
            Some(crate::ptt::VoiceToggleAction::Mute)
        } else if deafen.is_empty()
            && (canonical == "ctrl+shift+d" || canonical == "meta+shift+d")
            && mute != canonical
            && overlay != canonical
            && clip != canonical
        {
            Some(crate::ptt::VoiceToggleAction::Deafen)
        } else {
            None
        };
        let Some(action) = matched else {
            return false;
        };
        if text_focused && crate::ptt::chord_writes_text(chord) {
            return false;
        }
        self.trigger_voice_hotkey(action, format!("key:{canonical}"), cx);
        true
    }

    pub fn mic_tooltip_label(&self, muted: bool) -> String {
        let w = Words::new(self.store.lang);
        let base = if muted {
            w.t("Réactiver le micro", "Unmute microphone")
        } else {
            w.t("Couper le micro", "Mute microphone")
        };
        let key = crate::ptt::format_hotkey_label(&self.store.mute_hotkey, self.store.lang == Lang::En);
        if key.is_empty() {
            base.to_string()
        } else {
            format!("{base} ({key})")
        }
    }

    pub fn deafen_tooltip_label(&self, deafened: bool) -> String {
        let w = Words::new(self.store.lang);
        let base = if deafened {
            w.t("Réactiver le son", "Undeafen")
        } else {
            w.t("Couper le son", "Deafen")
        };
        let key =
            crate::ptt::format_hotkey_label(&self.store.deafen_hotkey, self.store.lang == Lang::En);
        if key.is_empty() {
            base.to_string()
        } else {
            format!("{base} ({key})")
        }
    }

    pub fn set_auto_sensitivity(&mut self, on: bool) {
        self.store.auto_sensitivity = on;
        self.audio_shared
            .auto_sensitivity
            .store(on, Ordering::Relaxed);
        self.store.save();
    }

    pub fn set_mic_gate(&mut self, db: f32) {
        self.store.mic_gate_db = db.clamp(-70.0, -20.0);
        self.audio_shared
            .gate_db_x10
            .store((self.store.mic_gate_db * 10.0) as i32, Ordering::Relaxed);
        self.store.save();
    }

    pub fn set_mic_gain_pct(&mut self, pct: u32) {
        self.store.mic_gain_pct = pct.clamp(50, 200);
        self.audio_shared
            .mic_gain_pct
            .store(self.store.mic_gain_pct, Ordering::Relaxed);
        self.store.save();
    }

    pub fn set_voices_volume(&mut self, vol: f32) {
        self.store.voices_volume = vol.clamp(0.0, 1.5);
        self.audio_shared
            .master_volume_pct
            .store((self.store.voices_volume * 100.0) as u32, Ordering::Relaxed);
        self.store.save();
    }

    pub fn sync_ptt_cues(&self) {
        self.audio_shared.ptt_cue_enabled.store(
            self.store.sounds.enabled && self.store.sounds.ui,
            Ordering::Relaxed,
        );
        self.audio_shared.ptt_cue_volume_pct.store(
            (self.store.sounds.volume * 100.0) as u32,
            Ordering::Relaxed,
        );
    }

    pub fn set_sound_volume(&mut self, vol: f32) {
        self.store.sounds.volume = vol.clamp(0.0, 1.0);
        self.sync_ptt_cues();
        self.store.save();
    }

    pub fn set_peer_volume(&mut self, peer_id: &str, volume: f32) {
        let mut prefs = self.audio_shared.get_peer_listen(peer_id);
        prefs.volume = volume.clamp(0.0, 2.0);
        self.audio_shared.set_peer_listen(peer_id, prefs.clone());
        self.store.peer_listen.insert(peer_id.to_string(), prefs);
        self.store.save();
    }

    pub fn set_peer_screen_volume(&mut self, peer_id: &str, volume: f32) {
        let mut prefs = self.audio_shared.get_peer_listen(peer_id);
        prefs.screen_volume = volume.clamp(0.0, 2.0);
        self.audio_shared.set_peer_listen(peer_id, prefs.clone());
        self.store.peer_listen.insert(peer_id.to_string(), prefs);
        self.store.save();
    }

    pub fn toggle_peer_screen_mute(&mut self, peer_id: &str) {
        let mut prefs = self.audio_shared.get_peer_listen(peer_id);
        prefs.screen_muted = !prefs.screen_muted;
        self.audio_shared.set_peer_listen(peer_id, prefs.clone());
        self.store.peer_listen.insert(peer_id.to_string(), prefs);
        self.store.save();
        let _ = self.media_cmd_tx.send(MediaCommand::SyncListenPrefs);
    }

    pub fn toggle_peer_mute(&mut self, peer_id: &str) {
        let mut prefs: ListenPrefs = self.audio_shared.get_peer_listen(peer_id);
        prefs.muted = !prefs.muted;
        self.audio_shared.set_peer_listen(peer_id, prefs.clone());
        self.store.peer_listen.insert(peer_id.to_string(), prefs);
        self.store.save();
    }

    pub fn ptt_key_name(&self) -> String {
        let norm = crate::ptt::canonical_ptt_name(&self.store.ptt_key);
        if norm.is_empty() {
            "space".to_string()
        } else {
            norm
        }
    }
}
