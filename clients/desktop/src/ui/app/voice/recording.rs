//! Recording a call, and the clips of its sound.
use crate::ui::*;

impl RooftopApp {
    /// True when the user is currently looking at the voice room or DM call being recorded.
    pub fn is_viewing_active_voice_room(&self) -> bool {
        let Some(ref ch) = self.active_voice_channel else {
            return false;
        };
        match &self.active_view {
            ActiveView::Room { channel_id, .. } => !self.active_voice_is_home && channel_id == ch,
            ActiveView::Dm { with } => self.active_voice_is_home && with == ch,
            _ => false,
        }
    }

    pub fn start_recording(&mut self) {
        let ch_id = self.active_voice_channel.clone();
        let ch_name = ch_id.as_deref().map(|id| {
            if self.active_voice_is_home {
                self.friends
                    .iter()
                    .find(|f| f.id == id || f.name == id)
                    .map(|f| f.name.clone())
                    .unwrap_or_else(|| self.dm_name(id))
            } else {
                self.voice_channels()
                    .iter()
                    .find(|c| c.id == id)
                    .map(|c| c.name.clone())
                    .unwrap_or_else(|| id.to_string())
            }
        });
        let is_dm = self.active_voice_is_home;
        // The server of the call, which may not be the one on screen.
        let origin_server = self.voice_spot().map(|spot| spot.url).filter(|url| !url.trim().is_empty());
        self.recorder
            .start_recording_in_room(origin_server, ch_id, ch_name, is_dm);
        let ctx = if self.active_voice_is_home {
            "dm"
        } else {
            "room"
        };
        self.audio_shared
            .push_telemetry("feat_recording", ctx.to_string());
        self.announce_recording(true);
        self.push_voice_state();
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Enregistrement démarré", "Recording started"));
    }

    /// Tells the call (natives and browsers alike) that we record, or stopped.
    pub(in crate::ui) fn announce_recording(&mut self, on: bool) {
        let _ = self.media_cmd_tx.send(MediaCommand::SendSignal {
            topic: crate::recorder::REC_TOPIC.into(),
            payload: crate::recorder::rec_signal_payload(on, &self.display_name()),
        });
        self.last_rec_announce = Instant::now();
    }

    pub(in crate::ui) fn recording_title(&self) -> String {
        let w = Words::new(self.store.lang);
        if let Some(ref ch_id) = self.active_voice_channel {
            if !self.active_voice_is_home {
                if let Some(ch) = self.voice_channels().iter().find(|c| c.id == *ch_id) {
                    return format!("{} #{}", w.t("Réunion", "Meeting"), ch.name);
                }
            }
        }
        format!("{} {}", w.t("Enregistrement", "Recording"), self.display_name())
    }

    pub fn stop_recording(&mut self) {
        if !self.recorder.is_recording() {
            return;
        }
        let w = Words::new(self.store.lang);
        let title = self.recording_title();
        // Instant O(1) swap off the audio buffer; Ogg/Opus encoding & disk I/O run on a background
        // thread so stopping a long recording NEVER freezes the UI.
        let session = self.recorder.take_session_for_save();
        self.announce_recording(false);
        self.push_voice_state();
        if session.chunks_48k.is_empty() {
            return;
        }
        self.push_toast(w.t("Compression et sauvegarde de l'enregistrement…", "Compressing and saving recording…"));
        let tx = self.async_tx.clone();
        let account_gen = self.account_gen.load(Ordering::Relaxed);
        crate::recorder::spawn_save_session(title, session, move |clip| {
            let _ = tx.send(AsyncResult::ClipSaved {
                account_gen,
                clip,
                is_instant: false,
            });
        });
    }

    /// Before the process exits: write a running recording to disk now and wait for any save
    /// still in progress. `take_session_for_save` empties the buffer, so a Stop that raced
    /// this one finds nothing and nothing is saved twice.
    pub(in crate::ui) fn save_recording_before_exit(&mut self) {
        if self.recorder.is_recording() {
            let title = self.recording_title();
            let session = self.recorder.take_session_for_save();
            self.announce_recording(false);
            if let Some(clip) = crate::recorder::write_session_wav_emergency(&title, session) {
                self.store.clips.push(clip);
            }
        }
        crate::recorder::wait_for_saves(Duration::from_secs(30));
        // The app is closing: keep only finished saves from the queue so they stay in the library.
        while let Ok(res) = self.async_rx.try_recv() {
            if let AsyncResult::ClipSaved { clip: Some(clip), .. } = res {
                self.store.clips.push(clip);
                crate::store::enforce_clips_storage_cap(
                    &mut self.store.clips,
                    crate::store::MAX_CLIPS_STORAGE_BYTES,
                );
            }
        }
    }

    pub fn save_instant_clip(&mut self) {
        let w = Words::new(self.store.lang);
        let title = format!("Clip {}s", self.store.clip_duration_secs);
        let samples = self.recorder.snapshot_instant_clip();
        if samples.is_empty() {
            self.push_toast(w.t("Buffer audio vide pour le moment", "Audio buffer is empty for now"));
            return;
        }
        let tx = self.async_tx.clone();
        let account_gen = self.account_gen.load(Ordering::Relaxed);
        tokio::task::spawn_blocking(move || {
            let clip = crate::recorder::write_instant_clip_opus(&title, samples);
            let _ = tx.send(AsyncResult::ClipSaved {
                account_gen,
                clip,
                is_instant: true,
            });
        });
    }

    /// A copy of a clip among the downloads, under its title.
    pub fn download_clip(&mut self, id: &str) {
        let Some(clip) = self.store.clips.iter().find(|c| c.id == id).cloned() else { return };
        let (tx, lang) = (self.async_tx.clone(), self.store.lang);
        tokio::task::spawn_blocking(move || {
            let w = Words::new(lang);
            let ext = std::path::Path::new(&clip.path).extension().and_then(|e| e.to_str()).unwrap_or("ogg");
            let saved = std::fs::read(&clip.path)
                .map_err(|_| ())
                .and_then(|bytes| crate::os_shell::save_file_to_downloads(&format!("{}.{ext}", clip.title), &bytes));
            let _ = tx.send(AsyncResult::Toast(match saved {
                Ok(path) => {
                    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    format!("{} · {name}", w.t("Fichier enregistré", "File saved"))
                }
                Err(()) => w.t("Fichier introuvable sur ce PC.", "File not found on this computer.").to_string(),
            }));
        });
    }

    pub fn delete_clip(&mut self, id: &str) {
        if let Some(pos) = self.store.clips.iter().position(|c| c.id == id) {
            let removed = self.store.clips.remove(pos);
            let clip_key = format!("local-clip:{}", removed.path);
            if self.sounds.clip_snapshot().active_url.as_deref() == Some(clip_key.as_str()) {
                self.sounds.clip_stop();
            }
            let _ = std::fs::remove_file(&removed.path);
            for beside in [removed.text_path, removed.segments_path].into_iter().flatten() {
                let _ = std::fs::remove_file(beside);
            }
            self.store.save();
        }
    }

    pub fn set_clip_config(&mut self, enabled: bool, secs: u64) {
        self.store.clip_buffer_enabled = enabled;
        self.store.clip_duration_secs = secs;
        self.recorder.set_clip_config(enabled, secs);
        self.store.save();
    }

    pub fn set_allow_voice_in_clips(&mut self, allow: bool) {
        self.store.allow_voice_in_clips = allow;
        self.store.save();
        if self.active_voice_channel.is_some() {
            self.push_voice_state();
        }
    }

    pub fn sync_no_clips_peers(&self) {
        let mut excluded = HashSet::new();
        if self.active_voice_is_home {
            if let Some(ch) = self.active_voice_channel.as_deref() {
                if let Some(list) = self.home_call_no_clips.get(ch) {
                    excluded.extend(list.iter().cloned());
                }
            }
        } else {
            // Those of the call: looking at another server never forgets who refused.
            for m in self.voice_members().values() {
                if m.left == Some(true) {
                    continue;
                }
                if m.voice.as_ref().and_then(|v| v.no_clips) == Some(true) {
                    excluded.insert(m.id.clone());
                }
            }
        }
        self.video_stats.clips.set_excluded(excluded.clone());
        self.recorder.set_no_clips_peers(excluded);
    }
}
