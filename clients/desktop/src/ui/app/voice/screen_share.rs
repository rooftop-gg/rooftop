//! Sharing my screen: the picker, its sound, starting and stopping.
use crate::ui::*;

impl RooftopApp {
    pub(in crate::ui) fn ensure_voice_media_ready(&mut self, not_in_voice_fr: &'static str, not_in_voice_en: &'static str) -> bool {
        let w = Words::new(self.store.lang);
        match resolve_voice_media_ready(
            self.active_voice_channel.as_deref(),
            &mut self.livekit_connected,
            self.livekit_channel.as_deref(),
        ) {
            VoiceMediaReady::Ready => true,
            VoiceMediaReady::NotInVoice => {
                self.push_toast(w.t(not_in_voice_fr, not_in_voice_en));
                false
            }
            VoiceMediaReady::Connecting => {
                if let Some(ch) = self.active_voice_channel.clone() {
                    self.request_voice_media(&ch);
                    self.media_next_retry_at = Some(Instant::now() + Duration::from_secs(2));
                }
                self.push_toast(w.t(
                    "Connexion vocale en cours, réessaie dans une seconde…",
                    "Voice connecting, try again in a second…",
                ));
                false
            }
        }
    }

    pub fn open_screen_picker(&mut self) {
        if !self.ensure_voice_media_ready(
            "Entre dans un salon vocal pour partager l'écran",
            "Join a voice room first to share your screen",
        ) {
            return;
        }
        if !self.may_talk_in_current_voice() {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Partage d'écran désactivé en mode écoute.",
                "Screen sharing is disabled in listen-only mode.",
            ));
            return;
        }
        // On Linux Wayland, NEVER block the user with a sound modal before picking the video source:
        // when starting a new share, open the OS ScreenCast picker directly FIRST, then bind/choose
        // the window's PipeWire audio stream once video is live.
        // The system's picker is the only one there (to start or to switch): the sound follows on the tile.
        if crate::video::is_wayland_session() {
            let label = Words::new(self.store.lang)
                .t("Écran partagé", "Shared screen")
                .to_string();
            self.start_screen_share_portal_video_first(label, false);
            return;
        }
        let _ = self.media_cmd_tx.send(MediaCommand::PrepareScreenShare(self.screen_send()));
        self.set_capture_targets(list_capture_targets());
        self.screen_picker_tab = share_source::default_tab(&self.capture_targets);
        self.screen_picker_sel = None;
        self.screen_picker_reset_search = true;
        self.screen_picker_refreshed_at = Instant::now();
        self.active_modal = Some(ModalKind::ScreenPicker);
    }

    pub(in crate::ui) fn set_capture_targets(&mut self, targets: Vec<CaptureTarget>) {
        let max_mon = targets
            .iter()
            .filter(|t| !t.is_window)
            .map(|t| t.pixel_height.max(t.height))
            .max()
            .unwrap_or(0);
        if max_mon > 0 {
            self.display_max_height = max_mon;
        }
        for old in std::mem::replace(&mut self.capture_targets, targets) {
            if let Some(img) = old.thumbnail {
                self.retired_images.push(img);
            }
        }
    }

    /// Keeps the share window's thumbnails moving: a fresh capture every 1.5 s, off the UI thread.
    pub(in crate::ui) fn pump_screen_picker(&mut self, cx: &mut Context<Self>) -> bool {
        if self.screen_picker_reset_search {
            self.screen_picker_reset_search = false;
            self.screen_picker_search_input.update(cx, |s, cx| s.emplace("", cx));
        }
        if self.active_modal != Some(ModalKind::ScreenPicker) || crate::video::is_wayland_session() {
            self.screen_picker_refresh = None;
            return false;
        }
        if let Some(rx) = &self.screen_picker_refresh {
            return match rx.try_recv() {
                Ok(targets) => {
                    self.screen_picker_refresh = None;
                    self.screen_picker_refreshed_at = Instant::now();
                    self.set_capture_targets(targets);
                    true
                }
                Err(std::sync::mpsc::TryRecvError::Empty) => false,
                Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                    self.screen_picker_refresh = None;
                    self.screen_picker_refreshed_at = Instant::now();
                    false
                }
            };
        }
        if self.screen_picker_refreshed_at.elapsed() >= Duration::from_millis(1500) {
            let (tx, rx) = std::sync::mpsc::channel();
            if std::thread::Builder::new()
                .name("rooftop-share-thumbs".into())
                .spawn(move || {
                    let _ = tx.send(list_capture_targets());
                })
                .is_ok()
            {
                self.screen_picker_refresh = Some(rx);
            } else {
                self.screen_picker_refreshed_at = Instant::now();
            }
        }
        false
    }

    /// Shares a source of the share window with the sound chosen there, and remembers it for
    /// « Repartager ».
    pub fn share_capture_target(&mut self, target: &CaptureTarget) {
        let window_ok = share_source::window_sound_blocker(Some(target)).is_none();
        let sound = share_source::effective_sound(self.store.share_sound, window_ok);
        let audio = share_source::audio_target(sound, target.is_window, target.pid);
        self.store.last_share = Some(LastShare {
            name: target.name.clone(),
            is_window: target.is_window,
            id: Some(target.id),
            app_name: target.app_name.clone(),
            portal: false,
            sound_app: None,
        });
        self.share_motion = target.is_game;
        let src_h = target.pixel_height.max(target.height);
        self.active_share_source_height = src_h;
        self.share_source_confirmed = false;
        if src_h > 0 {
            self.store.screen_source_height = src_h;
        }
        self.store.save();
        self.start_screen_share_inner(
            Some(target.id),
            target.is_window,
            false,
            target.name.clone(),
            audio,
            None,
        );
    }

    /// Shares the main screen (no picker), with the whole computer's sound only when chosen: a
    /// screen has no window sound, so « Cette fenêtre seulement » shares it without sound.
    pub fn start_screen_share_target(
        &mut self,
        target_id: Option<u32>,
        is_window: bool,
        label: String,
    ) {
        let audio = share_source::audio_target(self.store.share_sound, is_window, None);
        self.share_motion = false;
        self.active_share_source_height = crate::video::target_pixel_height(target_id, is_window);
        self.share_source_confirmed = false;
        self.start_screen_share_inner(target_id, is_window, false, label, audio, None);
    }

    /// Refresh active non-Rooftop desktop audio playback applications (Linux PipeWire).
    pub fn refresh_pipewire_audio_apps(&mut self) {
        self.pipewire_audio_apps = crate::audio::list_pipewire_audio_apps();
    }

    /// Linux: the little menu of the share's sound (apps playing, whole computer, no sound), from the tile.
    pub fn open_share_sound_menu(&mut self, rect: Option<Bounds<Pixels>>, fallback: Point<Pixels>) {
        self.refresh_pipewire_audio_apps();
        self.open_menu_from("share-sound", menu::MenuKind::ShareSound, rect, fallback, false);
    }

    /// Linux Wayland: the sound guessed for what the system picker will show (see
    /// `share_source::guess_share_sound`). Returns `(initial_target, ask_on_the_tile)`.
    pub(in crate::ui) fn resolve_wayland_initial_audio(&self, kept_app: Option<&str>) -> (Option<ScreenAudioTarget>, bool) {
        let guess = share_source::guess_share_sound(kept_app, &self.pipewire_audio_apps);
        let ask = guess.is_none();
        (guess, ask)
    }

    /// Wayland video-first flow: open the OS ScreenCast picker immediately, then apply or prompt for
    /// per-app PipeWire audio once video starts.
    pub fn start_screen_share_portal_video_first(&mut self, label: String, reshare: bool) {
        self.refresh_pipewire_audio_apps();
        let kept_app = reshare
            .then(|| self.store.last_share.as_ref().and_then(|l| l.sound_app.clone()))
            .flatten();
        let (audio, prompt_after) = self.resolve_wayland_initial_audio(kept_app.as_deref());
        self.pending_share_sound_ask = prompt_after;
        // A game guessed by its sound moves; anything else is taken as text until said otherwise.
        self.share_motion = matches!(&audio, Some(ScreenAudioTarget::NamedApp { name, .. })
            if self.pipewire_audio_apps.iter().any(|a| a.is_game && a.name.eq_ignore_ascii_case(name)));
        let token = if reshare {
            self.store.portal_restore_token.clone()
        } else {
            self.active_share_source_height = 0;
            self.share_source_confirmed = false;
            None
        };
        self.start_screen_share_inner(None, false, true, label, audio, token);
    }

    /// « Repartager <nom> » under the share button, where it works (see `share_source::reshare_offer`).
    pub fn reshare_name(&self) -> Option<String> {
        share_source::reshare_offer(
            self.store.last_share.as_ref(),
            crate::video::is_wayland_session(),
            self.store.portal_restore_token.is_some(),
            self.store.portal_restore_misses,
        )
    }

    /// One click: the last share again — through the portal's token on Wayland, else the same
    /// window or screen if it is still open (the share window opens when it is not).
    pub fn reshare_last(&mut self) {
        let Some(name) = self.reshare_name() else { return };
        if crate::video::is_wayland_session() {
            self.pending_reshare = true;
            self.start_screen_share_portal_video_first(name, true);
            return;
        }
        let targets = list_capture_targets();
        let found = self
            .store
            .last_share
            .as_ref()
            .and_then(|last| share_source::find_last_share(&targets, last))
            .cloned();
        match found {
            Some(target) => self.share_capture_target(&target),
            None => {
                let msg = if self.store.lang == Lang::En {
                    format!("{name} is no longer open.")
                } else {
                    format!("{name} n'est plus ouvert.")
                };
                self.push_toast(msg);
                self.open_screen_picker();
            }
        }
    }

    /// What the sound line of one's own tile says (« Quel son ? » while nothing could be guessed).
    pub fn share_audio_badge_label(&self) -> String {
        share_source::sound_label(
            self.share_audio.as_ref(),
            self.share_sound_ask,
            &self.share_label,
            self.store.lang == Lang::En,
        )
    }

    /// Hot-swap the active stream's audio source without interrupting video capture or reopening the portal.
    pub fn set_live_screen_audio(
        &mut self,
        sound: ShareSound,
        target: Option<ScreenAudioTarget>,
    ) {
        self.store.share_sound = sound;
        // Kept with the Wayland share, so « Repartager » brings this sound back first.
        if self.share_use_portal {
            let en = self.store.lang == Lang::En;
            if let Some(last) = self.store.last_share.as_mut().filter(|l| l.portal) {
                last.sound_app = match &target {
                    Some(ScreenAudioTarget::NamedApp { name, .. }) => Some(name.clone()),
                    _ => None,
                };
                last.name = share_source::portal_share_name(target.as_ref(), en);
            }
        }
        self.store.save();
        self.share_sound_ask = false;
        if self.sharing_screen {
            self.share_audio = target.clone();
            self.audio_shared
                .share_audio_muted
                .store(false, Ordering::Relaxed);
            let _ = self
                .media_cmd_tx
                .send(MediaCommand::SetScreenAudio(target));
            self.play_ui_cue("tick");
        }
    }

    pub(in crate::ui) fn start_screen_share_inner(
        &mut self,
        target_id: Option<u32>,
        is_window: bool,
        use_portal: bool,
        label: String,
        audio: Option<ScreenAudioTarget>,
        portal_restore_token: Option<String>,
    ) {
        if !self.ensure_voice_media_ready(
            "Entre dans un salon vocal pour partager l'écran",
            "Join a voice room first to share your screen",
        ) {
            return;
        }
        if !self.may_talk_in_current_voice() {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Partage d'écran désactivé en mode écoute.",
                "Screen sharing is disabled in listen-only mode.",
            ));
            return;
        }
        // A share keeps the recommendation it starts with; a later measure only shows as a note.
        if !self.sharing_screen {
            self.share_sent_with = Some(self.fresh_recommendation());
            let ctx = if self.active_voice_is_home {
                "dm"
            } else {
                "room"
            };
            self.audio_shared
                .push_telemetry("feat_screen_share", ctx.to_string());
        }
        if use_portal && !self.synthetic_screen {
            if self.portal_pick_pending {
                return;
            }
            self.portal_pick_pending = true;
            self.pending_share_label = Some(label);
            self.pending_share_audio = audio.clone();
            let send = self.screen_send();
            if self.sharing_screen && self.share_source_confirmed && self.active_share_source_height == 0 {
                let live_h = self.video_stats.source_height.load(Ordering::Relaxed);
                if live_h > 0 {
                    self.active_share_source_height = live_h;
                }
            }
            self.share_source_confirmed = false;
            let _ = self.media_cmd_tx.send(MediaCommand::StartScreenShare {
                target_id: None,
                is_window: false,
                use_portal: true,
                send,
                synthetic: false,
                audio,
                portal_restore_token,
            });
            return;
        }
        let switching = self.sharing_screen;
        let send = self.screen_send();
        self.sharing_screen = true;
        self.share_source_confirmed = false;
        self.share_label = label;
        self.share_target_id = Some((target_id, is_window));
        self.share_use_portal = false;
        self.share_audio = audio.clone();
        self.watching_streams.insert("self".to_string());
        let _ = self.media_cmd_tx.send(MediaCommand::StartScreenShare {
            target_id,
            is_window,
            use_portal: false,
            send,
            synthetic: self.synthetic_screen,
            audio,
            portal_restore_token: None,
        });
        self.push_voice_state();
        self.play_ui_cue(if switching { "shareSwitch" } else { "shareOn" });
    }

    pub fn stop_screen_share(&mut self) {
        let live_h = self.video_stats.source_height.swap(0, Ordering::Relaxed);
        if live_h > 0 && self.store.screen_source_height != live_h {
            self.store.screen_source_height = live_h;
            self.store.save();
        }
        self.share_layers = None;
        self.share_sent_with = None;
        self.sharing_screen = false;
        self.active_share_source_height = 0;
        self.share_source_confirmed = false;
        self.share_label.clear();
        self.share_target_id = None;
        self.share_use_portal = false;
        self.portal_pick_pending = false;
        self.pending_quality_restart = false;
        self.pending_share_label = None;
        self.pending_share_audio = None;
        self.share_audio = None;
        self.pending_share_sound_ask = false;
        self.share_sound_ask = false;
        self.watching_streams.remove("self");
        self.mark_popout_closed("self");
        stream_view::forget_peer(&mut self.stream_focus, "self");
        if let Some(prev) = self.watched_videos.remove("self") {
            self.retired_images.push(prev.image);
        }
        let _ = self.media_cmd_tx.send(MediaCommand::StopScreenShare);
        self.push_voice_state();
        self.play_ui_cue("shareOff");
    }
}
