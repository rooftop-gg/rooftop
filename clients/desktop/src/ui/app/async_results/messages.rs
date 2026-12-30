//! What comes back about what is written and sent: GIFs, invitations, translations, files, icons, clips.
use super::*;

impl RooftopApp {
    /// Shows the GIFs found for the current search and keeps the trending ones.
    pub(super) fn on_gifs_loaded(&mut self, req_seq: u64, query: String, lang: String, list: Vec<Gif>, cx: &mut Context<Self>) {
        if query.is_empty() && !list.is_empty() {
            self.trending_gifs_cache = Some((lang, Instant::now(), list.clone()));
        }
        if req_seq == self.gif_in_flight_seq {
            self.gif_loading = false;
            let current_q = self.gif_input.read(cx).as_str().trim().to_string();
            if query == current_q {
                self.gif_results = list;
            }
        }
    }

    /// Fills an invite card with the server it leads to.
    pub(super) fn on_invite_server_info_loaded(&mut self, key: String, info: Option<ServerInfo>) {
        if let Some(entry) = self.invite_server_infos.get_mut(&key) {
            let has_some = info.is_some();
            if has_some {
                entry.info = info;
                self.chat_list_remeasure = true;
            }
            entry.fetched_at = Instant::now();
            entry.in_flight = false;
        }
    }

    /// Puts the translated draft in the composer, or says why it was not translated.
    pub(super) fn on_draft_translated(&mut self, seq: u64, scope: String, source_text: String, res: Result<crate::account::TranslateReply, String>, cx: &mut Context<Self>) {
        let Some(at) = self.at_translating(seq) else { return };
        let here = self.thread_key_at(&at);
        let w = Words::new(self.store.lang);
        let Some(wr) = self.writing_at_mut(&at) else { return };
        wr.translating = None;
        match res {
            Ok(reply) => {
                if here.as_deref() != Some(scope.as_str()) || wr.input.read(cx).as_str() != source_text {
                    return;
                }
                if reply.same_language {
                    self.push_toast(w.t(
                        "Déjà dans cette langue.",
                        "Already in that language.",
                    ));
                } else {
                    wr.set_field(&reply.text, cx);
                }
            }
            Err(err) => {
                if err == "quota_burst" {
                    self.push_toast(w.t(
                        "Trop de traductions en peu de temps, réessaie dans quelques secondes.",
                        "Too many translations at once, try again in a few seconds.",
                    ));
                } else if err == "quota_user" {
                    self.push_toast(w.t(
                        "Limite quotidienne de traduction atteinte.",
                        "Daily translation limit reached.",
                    ));
                } else if err == "quota_global" {
                    self.push_toast(w.t(
                        "Traduction temporairement indisponible aujourd'hui.",
                        "Translation is temporarily unavailable today.",
                    ));
                } else {
                    self.push_toast(w.t(
                        "Traduction indisponible pour le moment.",
                        "Translation is unavailable right now.",
                    ));
                }
            }
        }
    }

    /// Shows a chat message's translation, or pauses auto-translation on quota.
    pub(super) fn on_message_translated(
        &mut self,
        key: String,
        source_text: String,
        target: String,
        manual: bool,
        is_e2ee: bool,
        res: Result<crate::account::TranslateReply, String>,
    ) {
        let still_current = self
            .translating_keys
            .get(&key)
            .is_some_and(|(t, src)| t == &target && src == &source_text);
        if !still_current {
            return;
        }
        self.translating_keys.remove(&key);
        let w = Words::new(self.store.lang);
        match res {
            Ok(reply) => {
                self.translate_failed_auto
                    .remove(&(key.clone(), target.clone(), source_text.clone()));
                if self.translated_msgs.len() >= crate::translate::TRANSLATE_CACHE_MAX_ENTRIES {
                    if let Some(drop_key) = self.translated_msgs.keys().next().cloned() {
                        self.translated_msgs.remove(&drop_key);
                    }
                }
                if reply.same_language && manual {
                    self.push_toast(w.t(
                        "Déjà dans ta langue.",
                        "Already in your language.",
                    ));
                }
                self.translated_msgs.insert(
                    key.clone(),
                    TranslatedMsgEntry {
                        source_text: source_text.clone(),
                        target: target.clone(),
                        text: reply.text.clone(),
                        same_language: reply.same_language,
                        show_original: false,
                        is_e2ee,
                    },
                );
                if !is_e2ee {
                    self.upsert_persisted_translation(
                        key,
                        source_text,
                        target,
                        reply.text,
                        reply.same_language,
                        false,
                    );
                }
                self.chat_list_remeasure = true;
                if self.chat_pinned_bottom {
                    self.chat_list.scroll_to_end();
                }
            }
            Err(err) => {
                let is_quota = err == "quota_user" || err == "quota_global" || err == "quota_burst";
                if !manual && !is_quota {
                    if self.translate_failed_auto.len() >= 256 {
                        self.translate_failed_auto.clear();
                    }
                    self.translate_failed_auto
                        .insert((key, target, source_text));
                }
                if is_quota {
                    let pause_secs = if err == "quota_burst" { 15 } else { 60 };
                    self.translate_auto_paused_until =
                        Some(Instant::now() + Duration::from_secs(pause_secs));
                    let should_toast = self
                        .translate_quota_toast_at
                        .is_none_or(|at| at.elapsed() >= Duration::from_secs(30));
                    if should_toast {
                        self.translate_quota_toast_at = Some(Instant::now());
                        if err == "quota_burst" {
                            self.push_toast(w.t(
                                "Trop de traductions en peu de temps, réessaie dans quelques secondes.",
                                "Too many translations at once, try again in a few seconds.",
                            ));
                        } else if err == "quota_user" {
                            self.push_toast(w.t(
                                "Limite quotidienne de traduction atteinte.",
                                "Daily translation limit reached.",
                            ));
                        } else {
                            self.push_toast(w.t(
                                "Traduction temporairement indisponible aujourd'hui.",
                                "Translation is temporarily unavailable today.",
                            ));
                        }
                    }
                } else if manual {
                    self.push_toast(w.t(
                        "Traduction impossible pour le moment.",
                        "Translation unavailable right now.",
                    ));
                }
            }
        }
    }

    /// Adds the picked or dropped files to what is written in the thread they were added in, wherever it is by now (on
    /// screen or in its bubble), with a toast for those skipped. That thread left: they go nowhere.
    pub(super) fn on_files_staged(&mut self, target_key: String, ticket: u64, batch: StagedBatch, window: &Window, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        self.files_adding.retain(|(one, _)| *one != ticket);
        // Sent before they were read: they are that message's, not the next one's.
        if self.outbox.reads(ticket) {
            if batch.skipped_too_big > 0 {
                self.push_toast(w.t("Fichier trop lourd (25 Mo max).", "File too large (25 MB max)."));
            } else if batch.truncated > 0 {
                self.push_toast(w.t("10 fichiers maximum par message.", "Up to 10 files per message."));
            } else if batch.skipped_empty > 0 {
                self.push_toast(w.t("Fichier vide ignoré.", "Empty file skipped."));
            }
            self.join_files_read(ticket, batch.items);
            cx.notify();
            return;
        }
        if let Some(at) = self.at_for_thread(&target_key) {
            let mut held = if self.has_staged_files(&at) { self.writing_at(&at).map_or(0, |wr| wr.staged_files.len()) } else { 0 };
            let mut extra_truncated = batch.truncated;
            let mut added = 0usize;
            for item in batch.items {
                if held < MAX_STAGED_FILES {
                    self.stage_file(&at, item);
                    held += 1;
                    added += 1;
                } else {
                    extra_truncated += 1;
                }
            }
            // Read long after they were picked: the keyboard comes only when nobody types, or the end of a sentence
            // would leave for somebody else.
            if added > 0 && self.overlays().type_anywhere_to_chat() && !self.is_any_text_input_focused(window, cx) {
                self.auto_focus_chat = Some(at);
            }
            if batch.skipped_too_big > 0 {
                self.push_toast(w.t(
                    "Fichier trop lourd (25 Mo max).",
                    "File too large (25 MB max).",
                ));
            } else if extra_truncated > 0 {
                self.push_toast(w.t(
                    "10 fichiers maximum par message.",
                    "Up to 10 files per message.",
                ));
            } else if added == 0 && batch.skipped_dirs > 0 {
                self.push_toast(w.t(
                    "Dépose un fichier (pas un dossier).",
                    "Drop a file (not a folder).",
                ));
            } else if added == 0 && batch.skipped_empty > 0 {
                self.push_toast(w.t(
                    "Fichier vide ignoré.",
                    "Empty file skipped.",
                ));
            }
        }
    }

    /// Applies an uploaded server icon if still on that server, and closes or reopens the dialogs.
    pub(super) fn on_server_icon_uploaded(&mut self, upload_gen: u64, base: String, fid: String, cx: &mut Context<Self>) {
        if upload_gen != self.server_icon_upload_gen {
            return;
        }
        let w = Words::new(self.store.lang);
        let same_server = crate::store::same_server_url(&base, &self.active_server_url);
        let same_crop = self.avatar_crop.as_ref().is_some_and(|c| {
            matches!(&c.target, AvatarCropTarget::ServerIcon { base: cur } if crate::store::same_server_url(cur, &base))
        });
        if same_server && self.conn_status != ConnStatus::Online {
            self.on_server_icon_upload_failed(upload_gen, upload_cut_off_text(w).to_string());
            return;
        }
        if same_server && self.is_self_admin() {
            self.send_server_raw(ClientMessage::Server {
                name: None,
                icon: Some(Some(fid)),
                about: None,
                new_invite: None,
                remove: None,
                access: None,
                tags: None,
                banner: None,
                site: None,
                rules: None,
            });
            // Wait for authoritative `NetEvent::Info` broadcast to update local `server_info.icon`.
            self.push_toast(w.t("Logo du serveur mis à jour", "Server icon updated"));
        } else {
            self.push_toast(w.t(
                "Le logo n'a pas été appliqué (serveur changé ou droits modifiés).",
                "Server icon was not applied (server changed or permissions updated).",
            ));
        }
        if same_crop {
            // The settings stay open, back on « Général ».
            self.avatar_crop = None;
            cx.notify();
        }
    }

    /// Says why the server icon upload failed and lets the crop dialog retry.
    pub(super) fn on_server_icon_upload_failed(&mut self, upload_gen: u64, msg: String) {
        if upload_gen != self.server_icon_upload_gen {
            return;
        }
        if let Some(c) = self.avatar_crop.as_mut() {
            if matches!(c.target, AvatarCropTarget::ServerIcon { .. }) {
                c.uploading = false;
            }
        }
        self.push_toast(msg);
    }

    /// Keeps a saved recording within the storage cap and shows it in the library.
    pub(super) fn on_clip_saved(&mut self, clip: Option<crate::store::SavedClip>, is_instant: bool, same_account: bool) {
        let w = Words::new(self.store.lang);
        if let Some(c) = clip {
            self.store.clips.push(c);
            let pruned = crate::store::enforce_clips_storage_cap(
                &mut self.store.clips,
                crate::store::MAX_CLIPS_STORAGE_BYTES,
            );
            self.store.save();
            // Ended by signing out: kept on this computer, not opened over the next account.
            if !same_account {
                return;
            }
            if pruned > 0 {
                self.push_toast(format!(
                    "{} {} ({})",
                    pruned,
                    w.t("ancien(s) enregistrement(s) Opus purgé(s)", "older Opus recording(s) pruned"),
                    w.t("plafond 512 Mo", "512 MB cap")
                ));
            } else if is_instant {
                self.push_toast(w.t("Clip instantané sauvegardé (Opus)", "Instant clip saved (Opus)"));
            }
            if !is_instant {
                self.active_modal = Some(ModalKind::ClipsLibrary);
            }
        } else {
            self.push_toast(w.t(
                "Impossible de sauvegarder l'enregistrement.",
                "Could not save recording.",
            ));
        }
    }

    /// Plays a loaded audio file, or says it could not be read.
    pub(super) fn on_audio_clip_loaded(&mut self, url: String, load_gen: u64, result: Result<crate::sounds::DecodedClip, String>) {
        let is_err = result.is_err();
        if self.sounds.clip_finish_load(&url, load_gen, result, true) && is_err {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Impossible de lire ce fichier audio",
                "Could not play this audio file",
            ));
        }
    }
}
