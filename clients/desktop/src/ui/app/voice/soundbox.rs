//! The soundboard: playing, favourites, entrance sounds, custom sounds, call sounds.
use crate::ui::*;

impl RooftopApp {
    pub fn open_soundbox_from_voice(&mut self, cx: &mut Context<Self>) {
        // For the call, over what is on screen: never for the bubble the last board was opened from.
        self.close_picker_board();
        self.soundbox_opened_from_voice = true;
        self.soundbox_search_input.update(cx, |s, cx| s.emplace("", cx));
        self.active_modal = Some(ModalKind::PickerBoard(BoardTab::Soundbox));
        cx.notify();
    }

    pub fn set_soundbox_volume(&mut self, vol: f32) {
        self.store.sounds.soundbox_volume = vol.clamp(0.0, 1.0);
        self.store.save();
    }

    pub fn stop_soundbox(&mut self) {
        self.sounds.stop_soundbox();
        self.audio_shared.stop_soundbox_tx();
        self.active_soundbox_key = None;
        let my_m = self.me.clone();
        let my_h = self.home_me.clone();
        self.active_sound_cues.retain(|c| {
            my_m.as_deref() != Some(c.member_id.as_str())
                && my_h.as_deref() != Some(c.member_id.as_str())
        });
    }

    pub fn record_active_sound_cue(
        &mut self,
        member_id: String,
        sender_name: String,
        sound: &PlayedSound,
    ) {
        let now = Instant::now();
        let (em, label) = sound.display_parts(self.store.lang == Lang::En);
        self.active_sound_cues
            .retain(|c| c.expires > now && c.member_id != member_id);
        self.active_sound_cues.push(ActiveSoundCue {
            member_id,
            sender_name,
            emoji: em.to_string(),
            label,
            expires: now + Duration::from_millis(3800),
        });
        while self.active_sound_cues.len() > 6 {
            self.active_sound_cues.remove(0);
        }
    }

    pub fn active_sound_for(&self, id: &str, name: Option<&str>) -> Option<&ActiveSoundCue> {
        let now = Instant::now();
        self.active_sound_cues.iter().rev().find(|c| {
            c.expires > now
                && ((!id.is_empty() && c.member_id == id)
                    || name.is_some_and(|n| !n.is_empty() && c.sender_name.eq_ignore_ascii_case(n)))
        })
    }

    pub fn active_sound_feed(&self) -> Vec<&ActiveSoundCue> {
        let now = Instant::now();
        self.active_sound_cues
            .iter()
            .rev()
            .filter(|c| c.expires > now)
            .take(3)
            .collect()
    }

    pub fn is_soundbox_playing(&self) -> bool {
        self.sounds.is_soundbox_playing() || self.audio_shared.is_soundbox_tx_playing()
    }

    pub fn toggle_soundbox_favorite(&mut self, key: &str) {
        self.store.toggle_soundbox_favorite(key);
        self.store.save();
    }

    pub fn set_entrance_sound(&mut self, key: Option<&str>) {
        self.store.set_entrance_sound(key);
        self.store.save();
    }

    pub fn resolve_sound_key(&self, key: &str) -> Option<PlayedSound> {
        let norm = crate::store::normalize_sound_key(key)?;
        if let Some(id) = norm.strip_prefix("box:") {
            let st = crate::sounds::SOUNDBOX_STARTERS.iter().find(|s| s.id == id)?;
            let label = match self.store.lang {
                crate::i18n::Lang::Fr => st.label_fr,
                crate::i18n::Lang::En => st.label_en,
            };
            return Some(PlayedSound {
                id: Some(st.id.to_string()),
                file: None,
                name: label.to_string(),
                emoji: Some(st.emoji.to_string()),
            });
        }
        if let Some(file) = norm.strip_prefix("file:") {
            let cs = self
                .custom_sounds
                .iter()
                .find(|s| s.file.eq_ignore_ascii_case(file))?;
            return Some(PlayedSound {
                id: None,
                file: Some(cs.file.clone()),
                name: cs.name.clone(),
                emoji: cs.emoji.clone(),
            });
        }
        None
    }

    pub fn entrance_sound_label(&self) -> String {
        let w = Words::new(self.store.lang);
        let Some(key) = self.store.entrance_sound.as_deref() else {
            return w.t("Aucun", "None").to_string();
        };
        let Some(snd) = self.resolve_sound_key(key) else {
            return w.t("Aucun", "None").to_string();
        };
        let emoji = snd.emoji.as_deref().unwrap_or("🔊");
        format!("{emoji} {}", snd.name)
    }

    pub fn preview_entrance_sound(&self) {
        let Some(key) = self.store.entrance_sound.as_deref() else {
            return;
        };
        let Some(snd) = self.resolve_sound_key(key) else {
            return;
        };
        self.play_soundbox_local(&snd, None);
    }

    pub fn maybe_play_entrance_sound(&mut self, channel_id: &str) {
        if self.pending_entrance_sound_channel.as_deref() != Some(channel_id) {
            return;
        }
        self.pending_entrance_sound_channel = None;
        if self.active_voice_is_home || self.active_voice_channel.as_deref() != Some(channel_id) {
            return;
        }
        let Some(key) = self.store.entrance_sound.clone() else {
            return;
        };
        let is_afk = self
            .channels
            .iter()
            .any(|c| c.id == channel_id && crate::protocol::is_afk_room(&c.name));
        let mute_on_join = self
            .channels
            .iter()
            .any(|c| c.id == channel_id && c.mute_on_join == Some(true));
        if is_afk
            || mute_on_join
            || self.room_muted.contains(channel_id)
            || self.my_pause_left(channel_id).is_some()
            || !self.may_talk_in_current_voice()
        {
            return;
        }
        let now = Instant::now();
        if !crate::store::entrance_sound_cooldown_ready(
            self.last_entrance_sound_at,
            now,
            crate::store::ENTRANCE_SOUND_COOLDOWN_MS,
        ) {
            return;
        }
        let Some(snd) = self.resolve_sound_key(&key) else {
            return;
        };
        self.last_entrance_sound_at = Some(now);
        let prev_from_voice = self.soundbox_opened_from_voice;
        self.soundbox_opened_from_voice = true;
        self.trigger_soundbox(snd);
        self.soundbox_opened_from_voice = prev_from_voice;
    }

    /// True when clicking a Soundbox tile right now broadcasts live to the active voice call.
    pub fn soundbox_will_cast_to_voice(&self) -> bool {
        let Some(vc) = self.active_voice_channel.as_deref() else {
            return false;
        };
        if self.soundbox_opened_from_voice {
            return true;
        }
        match &self.view_at(&self.picker_for) {
            ActiveView::Dm { with } => self.active_voice_is_home && vc == with.as_str(),
            _ => true,
        }
    }

    /// Eagerly prefetch & decode the user's custom Soundbox WAVs so casting to WebRTC has 0 ms HTTP latency.
    pub fn prefetch_custom_sounds(&self) {
        let mut missing: Vec<(String, String)> = Vec::new();
        for cs in self.custom_sounds.iter().take(32) {
            if cs.file.len() == 32 && cs.file.bytes().all(|b| b.is_ascii_hexdigit()) {
                let cache_key = format!("file:{}", cs.file);
                if self.sounds.get_cached_pcm(&cache_key).is_none() {
                    missing.push((cs.file.clone(), cache_key));
                }
            }
        }
        if missing.is_empty() {
            return;
        }
        let front = self.http.front_url.trim_end_matches('/').to_string();
        let client = self.http.client.clone();
        let sounds = self.sounds.clone();
        tokio::spawn(async move {
            for (file, cache_key) in missing {
                if sounds.get_cached_pcm(&cache_key).is_some() {
                    continue;
                }
                let url = format!("{front}/home/files/{file}");
                match client.get(&url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        if let Ok(bytes) = resp.bytes().await {
                            if sounds.decode_and_cache_bytes(&cache_key, &bytes, "wav").is_none() {
                                crate::diag::log(format!("soundbox prefetch decode failed {url}"));
                            }
                        }
                    }
                    Ok(resp) => crate::diag::log(format!(
                        "soundbox prefetch HTTP {} for {url}",
                        resp.status()
                    )),
                    Err(err) => crate::diag::log(format!("soundbox prefetch error {url}: {err}")),
                }
            }
        });
    }

    pub fn play_soundbox_local(&self, sound: &PlayedSound, sender: Option<&str>) {
        if self.audio_shared.deafened.load(Ordering::Relaxed) {
            return;
        }
        let started_at = Instant::now();
        if let Some(s) = sender {
            if self
                .soundbox_sanction_cutoff
                .lock()
                .get(s)
                .is_some_and(|at| started_at.duration_since(*at) < Duration::from_secs(3))
            {
                return;
            }
        }
        let vol = self.store.sounds.soundbox_volume;
        if let Some(id) = &sound.id {
            self.sounds
                .play_soundbox_cue_from(sender, &format!("box/{id}"), vol);
        } else if let Some(file) = &sound.file {
            if file.len() == 32 && file.bytes().all(|b| b.is_ascii_hexdigit()) {
                let cache_key = format!("file:{file}");
                if let Some(pcm) = self.sounds.get_cached_pcm(&cache_key) {
                    self.sounds.play_soundbox_pcm_from(sender, &pcm, vol);
                    return;
                }
                // Custom Soundbox WAVs live on the home front desk at `/home/files/{id}` (1:1 src/runtime/home.ts).
                let url = format!("{}/home/files/{file}", self.http.front_url.trim_end_matches('/'));
                let client = self.http.client.clone();
                let sounds = self.sounds.clone();
                let audio_shared = self.audio_shared.clone();
                let sanction_cutoff = self.soundbox_sanction_cutoff.clone();
                let sender_owned = sender.map(str::to_string);
                tokio::spawn(async move {
                    match client.get(&url).send().await {
                        Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                            Ok(bytes) => {
                                if let Some(pcm) = sounds.decode_and_cache_bytes(&cache_key, &bytes, "wav") {
                                    let blocked = sender_owned.as_deref().is_some_and(|s| {
                                        sanction_cutoff
                                            .lock()
                                            .get(s)
                                            .is_some_and(|at| *at >= started_at)
                                    });
                                    if !blocked && !audio_shared.deafened.load(Ordering::Relaxed) {
                                        sounds.play_soundbox_pcm_from(
                                            sender_owned.as_deref(),
                                            &pcm,
                                            vol,
                                        );
                                    }
                                } else {
                                    crate::diag::log(format!("soundbox decode failed for {url}"));
                                }
                            }
                            Err(err) => crate::diag::log(format!("soundbox read failed ({url}): {err}")),
                        },
                        Ok(resp) => crate::diag::log(format!(
                            "soundbox fetch failed ({url}): HTTP {}",
                            resp.status()
                        )),
                        Err(err) => crate::diag::log(format!("soundbox fetch error ({url}): {err}")),
                    }
                });
            }
        }
    }

    /// Unified receiver for live call soundboard events arriving from LiveKit DataChannel,
    /// server WS relay, or home WS relay, with 1000 ms per-sender deduplication.
    /// When `play_audio` is `false` (`sound_ui`), audio is already playing live over WebRTC.
    pub fn handle_incoming_call_sound(
        &mut self,
        from_id: &str,
        from_name: Option<&str>,
        sound: PlayedSound,
        play_audio: bool,
    ) {
        if !from_id.is_empty()
            && (self.me.as_deref() == Some(from_id) || self.home_me.as_deref() == Some(from_id))
        {
            return;
        }
        let muted_peer = if !from_id.is_empty() {
            self.audio_shared.get_peer_listen(from_id).muted
                || self
                    .live_peers
                    .iter()
                    .find(|p| p.id == from_id)
                    .is_some_and(|p| self.audio_shared.get_peer_listen(&p.id).muted)
        } else if let Some(name) = from_name {
            self.live_peers
                .iter()
                .find(|p| p.name.eq_ignore_ascii_case(name))
                .is_some_and(|p| self.audio_shared.get_peer_listen(&p.id).muted)
        } else {
            false
        };
        if muted_peer {
            return;
        }
        let sender_key = if !from_id.is_empty() {
            from_id
        } else {
            from_name.unwrap_or("unknown")
        };
        let sound_key = sound
            .id
            .as_deref()
            .map(|id| format!("box:{id}"))
            .or_else(|| sound.file.as_deref().map(|f| format!("file:{f}")))
            .unwrap_or_default();
        let dedup_key = format!("{sender_key}:{sound_key}");
        let now = Instant::now();
        if let Some(prev) = self.sound_heard_at.get(&dedup_key) {
            if now.duration_since(*prev) < Duration::from_millis(450) {
                return;
            }
        }
        if self.sound_heard_at.len() > 200 {
            self.sound_heard_at
                .retain(|_, at| now.duration_since(*at) < Duration::from_secs(5));
        }
        self.sound_heard_at.insert(dedup_key, now);
        crate::diag::log(format!(
            "soundbox rx from={from_id} play_audio={play_audio} id={:?} file={:?}",
            sound.id, sound.file
        ));
        let display = from_name
            .filter(|n| !n.is_empty())
            .map(|n| n.to_string())
            .or_else(|| self.members.get(from_id).map(|m| m.name.clone()))
            .or_else(|| {
                self.friends
                    .iter()
                    .find(|f| f.id == from_id)
                    .map(|f| f.name.clone())
            })
            .or_else(|| {
                self.live_peers
                    .iter()
                    .find(|p| p.id == from_id)
                    .map(|p| p.name.clone())
            })
            .unwrap_or_else(|| if from_id.is_empty() { String::new() } else { self.home_person_name(from_id) });
        let (em, label) = sound.display_parts(self.store.lang == Lang::En);
        let resolved_id = if !from_id.is_empty() {
            from_id.to_string()
        } else {
            self.members
                .values()
                .find(|m| m.name.eq_ignore_ascii_case(&display))
                .map(|m| m.id.clone())
                .or_else(|| {
                    self.live_peers
                        .iter()
                        .find(|p| p.name.eq_ignore_ascii_case(&display))
                        .map(|p| p.id.clone())
                })
                .unwrap_or_else(|| display.clone())
        };
        if self
            .soundbox_sanction_cutoff
            .lock()
            .get(&resolved_id)
            .is_some_and(|at| now.duration_since(*at) < Duration::from_secs(3))
        {
            return;
        }
        if play_audio {
            self.play_soundbox_local(&sound, Some(resolved_id.as_str()));
        }
        self.record_active_sound_cue(resolved_id, display.clone(), &sound);
        // In a room the sound and the halo on the seat say it all; a call with a friend still names it.
        if self.active_voice_is_home {
            self.push_toast(format!("{display} : {em} {label}"));
        }
    }

    pub fn trigger_soundbox(&mut self, sound: PlayedSound) {
        if !self.soundbox_opened_from_voice && self.board_left_behind() {
            self.close_picker_board();
            return;
        }
        let sound = sound.canonical();
        let now = Instant::now();
        let cast_to_voice = self.soundbox_will_cast_to_voice();
        // `shared/soundbox.ts` `ROOM_SOUND_EVERY` (500 ms) in calls, `SOUND_EVERY` (1000 ms) in DM chat.
        let min_gap = Duration::from_millis(if cast_to_voice { 500 } else { 1000 });
        if self
            .last_soundbox_trigger
            .is_some_and(|prev| now.duration_since(prev) < min_gap)
        {
            return;
        }

        let tile_key = sound
            .id
            .as_deref()
            .map(|id| format!("id:{id}"))
            .or_else(|| sound.file.as_deref().map(|f| format!("file:{f}")));

        if cast_to_voice {
            let Some(vc) = self.active_voice_channel.clone() else {
                return;
            };
            if !self.may_talk_in_current_voice() {
                let w = Words::new(self.store.lang);
                self.push_toast(w.t(
                    "Tu es en écoute uniquement dans ce salon.",
                    "You are listening-only in this room.",
                ));
                return;
            }
            self.last_soundbox_trigger = Some(now);
            self.active_soundbox_key = tile_key.map(|k| (k, now + Duration::from_secs(12)));
            let self_cue_id = if self.active_voice_is_home {
                self.home_me.clone().or_else(|| self.me.clone())
            } else {
                self.me.clone().or_else(|| self.home_me.clone())
            }
            .unwrap_or_else(|| "me".into());
            self.record_active_sound_cue(self_cue_id, self.display_name(), &sound);

            let sbx_vol = self.store.sounds.soundbox_volume;

            // Resolve decoded 48 kHz PCM synchronously if embedded starter or already prefetched.
            let sync_pcm = if let Some(ref id) = sound.id {
                self.sounds.pcm_for_cue(&format!("box/{id}"))
            } else if let Some(ref file) = sound.file {
                if file.len() == 32 && file.bytes().all(|b| b.is_ascii_hexdigit()) {
                    self.sounds.get_cached_pcm(&format!("file:{file}"))
                } else {
                    None
                }
            } else {
                None
            };

            if let Some(pcm) = sync_pcm {
                if !self.audio_shared.deafened.load(Ordering::Relaxed) {
                    self.sounds.play_soundbox_pcm(&pcm, sbx_vol);
                }
                crate::diag::log(format!(
                    "soundbox tx room={vc} home={} lk={} id={:?} file={:?}",
                    self.active_voice_is_home, self.livekit_connected, sound.id, sound.file
                ));
                if self.livekit_connected {
                    let _ = self.media_cmd_tx.send(MediaCommand::SendSound {
                        sound: sound.clone(),
                        ui_only: false,
                    });
                }
                if self.active_voice_is_home {
                    let _ = self.home_cmd_tx.send(HomeCommand::Say {
                        to: vc,
                        text: String::new(),
                        files: None,
                        file_meta: None,
                        reply: None,
                        sound: Some(sound),
                        call: Some(self.livekit_connected),
                        streamed: Some(false),
                        nonce: None,
                        persona: None,
                    });
                } else {
                    let _ = self.net_cmd_tx.send(NetCommand::OnVoice(Box::new(NetCommand::PlaySound {
                        channel: vc,
                        sound,
                        streamed: false,
                    })));
                }
                return;
            }

            // Custom sound not yet in cache: fetch once, decode, play locally, and relay to peers.
            if let Some(ref file) = sound.file {
                if file.len() == 32 && file.bytes().all(|b| b.is_ascii_hexdigit()) {
                    let cache_key = format!("file:{file}");
                    let url = format!("{}/home/files/{file}", self.http.front_url.trim_end_matches('/'));
                    let client = self.http.client.clone();
                    let sounds = self.sounds.clone();
                    let audio_shared = self.audio_shared.clone();
                    let media_cmd_tx = self.media_cmd_tx.clone();
                    let net_cmd_tx = self.net_cmd_tx.clone();
                    let home_cmd_tx = self.home_cmd_tx.clone();
                    let async_tx = self.account_tx();
                    let is_home = self.active_voice_is_home;
                    let livekit_connected = self.livekit_connected;
                    let lang = self.store.lang;
                    let sound_c = sound.clone();
                    tokio::spawn(async move {
                        let w = Words::new(lang);
                        match client.get(&url).send().await {
                            Ok(resp) if resp.status().is_success() => match resp.bytes().await {
                                Ok(bytes) => {
                                    if let Some(pcm) = sounds.decode_and_cache_bytes(&cache_key, &bytes, "wav") {
                                        if !async_tx.still_signed_in() {
                                            return;
                                        }
                                        if !audio_shared.deafened.load(Ordering::Relaxed) {
                                            sounds.play_soundbox_pcm(&pcm, sbx_vol);
                                        }
                                        crate::diag::log(format!(
                                            "soundbox tx async room={vc} home={is_home} lk={livekit_connected} file={:?}",
                                            sound_c.file
                                        ));
                                        if livekit_connected {
                                            let _ = media_cmd_tx.send(MediaCommand::SendSound {
                                                sound: sound_c.clone(),
                                                ui_only: false,
                                            });
                                        }
                                        if is_home {
                                            let _ = home_cmd_tx.send(HomeCommand::Say {
                                                to: vc,
                                                text: String::new(),
                                                files: None,
                                                file_meta: None,
                                                reply: None,
                                                sound: Some(sound_c),
                                                call: Some(livekit_connected),
                                                streamed: Some(false),
                                                nonce: None,
                                                persona: None,
                                            });
                                        } else {
                                            let _ = net_cmd_tx.send(NetCommand::OnVoice(Box::new(NetCommand::PlaySound {
                                                channel: vc,
                                                sound: sound_c,
                                                streamed: false,
                                            })));
                                        }
                                    } else {
                                        crate::diag::log(format!("soundbox async decode failed {url}"));
                                        let _ = async_tx.send(AsyncResult::Toast(
                                            w.t("Impossible de décoder ce son.", "Could not decode this sound.")
                                                .to_string(),
                                        ));
                                    }
                                }
                                Err(err) => {
                                    crate::diag::log(format!("soundbox async read error {url}: {err}"));
                                    let _ = async_tx.send(AsyncResult::Toast(
                                        w.t("Impossible de charger ce son.", "Could not load this sound.")
                                            .to_string(),
                                    ));
                                }
                            },
                            Ok(resp) => {
                                crate::diag::log(format!(
                                    "soundbox async fetch HTTP {} for {url}",
                                    resp.status()
                                ));
                                let _ = async_tx.send(AsyncResult::Toast(
                                    w.t("Son introuvable sur le serveur.", "Sound not found on server.")
                                        .to_string(),
                                ));
                            }
                            Err(err) => {
                                crate::diag::log(format!("soundbox async fetch error {url}: {err}"));
                                let _ = async_tx.send(AsyncResult::Toast(
                                    w.t("Impossible de charger ce son.", "Could not load this sound.")
                                        .to_string(),
                                ));
                            }
                        }
                    });
                }
            }
            return;
        }

        // Not casting to voice: picked for a conversation, send as a DM sound note + play locally. Picked for a call that
        // ended meanwhile, it goes to nobody.
        self.last_soundbox_trigger = Some(now);
        self.active_soundbox_key = tile_key.map(|k| (k, now + Duration::from_secs(12)));
        self.play_soundbox_local(&sound, None);
        if !self.soundbox_opened_from_voice
            && let ActiveView::Dm { with } = self.view_at(&self.picker_for)
        {
            let _ = self.home_cmd_tx.send(HomeCommand::Say {
                to: with,
                text: String::new(),
                files: None,
                file_meta: None,
                reply: None,
                sound: Some(sound),
                call: Some(false),
                streamed: None,
                nonce: None,
                persona: None,
            });
        }
    }
}
