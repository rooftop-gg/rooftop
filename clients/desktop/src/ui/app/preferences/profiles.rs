//! My profiles per server, writing styles, banner, preset avatars, my handle.
use crate::ui::*;

impl RooftopApp {
    pub fn active_profile_for(&self, _in_dm: bool) -> crate::profiles::Profile {
        self.profiles
            .iter()
            .find(|p| p.is_default_profile())
            .or_else(|| self.profiles.first())
            .cloned()
            .unwrap_or_else(|| {
                crate::profiles::Profile::fallback_default(
                    self.display_name(),
                    self.my_avatar.clone(),
                    (!self.store.mood.trim().is_empty()).then(|| self.store.mood.clone()),
                    self.store.banner.code(),
                )
            })
    }

    pub fn active_profile_for_server(&self) -> crate::profiles::Profile {
        self.active_profile_for(false)
    }

    pub fn active_profile_for_context(&self) -> crate::profiles::Profile {
        self.active_profile_for(matches!(self.active_view, ActiveView::Dm { .. }))
    }

    pub fn editing_profile(&self) -> crate::profiles::Profile {
        self.active_profile_for(false)
    }

    pub fn load_editing_profile_inputs(&mut self, _id: &str, cx: &mut Context<Self>) {
        let p = self.editing_profile();
        let name = p.name.clone();
        let mood = p.mood.clone().unwrap_or_default();
        if !self.editing_display_name {
            self.prof_alt_name_input.update(cx, |s, cx| s.emplace(&name, cx));
        }
        self.prof_alt_mood_input.update(cx, |s, cx| s.emplace(&mood, cx));
    }

    pub fn profile_avatar_state(&self, p: &crate::profiles::Profile) -> crate::assets::ResolvedAvatar {
        if let Some(av) = p.avatar.as_deref().filter(|s| !s.is_empty()) {
            return self.resolve_avatar_state(Some(av), None, true, &p.name);
        }
        if p.is_default_profile() && self.profiles.is_empty() {
            return self.account_avatar_state();
        }
        self.images
            .avatar_for_name(&p.name)
            .map(crate::assets::ResolvedAvatar::Image)
            .unwrap_or(crate::assets::ResolvedAvatar::Empty)
    }

    pub fn profile_avatar_image(&self, p: &crate::profiles::Profile) -> Option<Arc<gpui::RenderImage>> {
        self.profile_avatar_state(p).into_image()
    }

    pub fn sync_active_profile_to_server(&self) {
        if self.me.is_none() || self.home_me.is_none() {
            return;
        }
        let active = self.active_profile_for_server();
        let _ = self.net_cmd_tx.send(NetCommand::SetProfile {
            name: Some(active.name),
            avatar: Some(None),
            // Mood is owned canonically by Home for signed-in accounts; never stamp a local per-server shadow row.
            mood: None,
            color: Some(Some(active.color)),
        });
    }

    pub fn save_profile_patch(&mut self, _id: &str, mut patch: serde_json::Value) {
        let id = crate::profiles::DEFAULT_PROFILE_ID;
        if let Some(obj) = patch.as_object_mut() {
            obj.insert("id".into(), serde_json::Value::String(id.to_string()));
        }
        // A removal or a direct replacement supersedes every outstanding upload.
        if patch.get("profileBanner").is_some() {
            self.next_banner_pick();
        }
        // Optimistic local update so toggles & swatches respond immediately before server echo.
        if self.profiles.is_empty() {
            self.profiles = vec![self.active_profile_for(false)];
        }
        if let Some(p) = self.profiles.iter_mut().find(|p| p.id == id) {
            if let Some(name) = patch.get("name").and_then(|v| v.as_str()) {
                if !name.trim().is_empty() {
                    p.name = name.trim().to_string();
                }
            }
            if let Some(v) = patch.get("profileBanner") {
                p.profile_banner = v.as_str().map(String::from);
            }
            if let Some(v) = patch.get("avatar") {
                p.avatar = v.as_str().map(String::from);
            }
            if let Some(v) = patch.get("mood") {
                p.mood = v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
            }
            if let Some(v) = patch.get("color").and_then(|v| v.as_str()).and_then(crate::profiles::clean_hex_str) {
                p.color = v.clone();
                if let Some(code) = crate::profiles::parse_hex(&v) {
                    self.store.banner = crate::theme::BannerAmbiance(code);
                    self.store.save();
                }
            }
            if let Some(v) = patch.get("style") {
                p.style = if v.is_null() {
                    None
                } else {
                    serde_json::from_value::<crate::profiles::ChatStyle>(v.clone())
                        .ok()
                        .and_then(|s| s.cleaned())
                };
            }
        }
        let _ = self.home_cmd_tx.send(HomeCommand::ProfileSave(patch));
        self.sync_active_profile_to_server();
    }

    pub fn save_editing_profile_name(&mut self, cx: &mut Context<Self>) {
        let raw_name = self
            .prof_alt_name_input
            .read(cx)
            .as_str()
            .trim()
            .chars()
            .take(crate::profiles::PROFILE_NAME_MAX)
            .collect::<String>();
        let w = Words::new(self.store.lang);
        if raw_name.is_empty() {
            self.push_toast(w.t("Le nom ne peut pas être vide.", "Name cannot be empty."));
            return;
        }
        self.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::json!({ "name": raw_name }));
        self.editing_display_name = false;
        self.push_toast(w.t("Pseudo affiché mis à jour", "Display name updated"));
    }

    pub fn save_editing_profile_fields(&mut self, cx: &mut Context<Self>) {
        let mood = self
            .prof_alt_mood_input
            .read(cx)
            .as_str()
            .trim()
            .chars()
            .take(crate::profiles::PROFILE_MOOD_MAX)
            .collect::<String>();
        let mut obj = serde_json::Map::new();
        obj.insert("mood".into(), if mood.is_empty() { serde_json::Value::Null } else { mood.clone().into() });
        self.store.mood = mood.clone();
        self.store.save();
        self.mood_input.update(cx, |s, cx| s.emplace(&mood, cx));
        self.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::Value::Object(obj));
        self.push_toast(Words::new(self.store.lang).t("Profil enregistré", "Profile saved"));
    }

    pub fn effective_composer_style(&self) -> Option<crate::profiles::ChatStyle> {
        match &self.composer_style_override {
            Some(ov) => ov.clone(),
            None => self.active_profile_for_context().style,
        }
    }

    /// Non-destructive pause/resume: hides outgoing writing style without erasing saved colors, signs, or font.
    pub(in crate::ui) fn toggle_pause_writing_style(&mut self) {
        let profile = self.active_profile_for_context();
        let mut st = self.effective_composer_style().unwrap_or_default();
        st.paused = if st.paused == Some(true) { None } else { Some(true) };
        let next = st.cleaned();
        self.composer_style_override = None;
        let val = next
            .as_ref()
            .and_then(|s| serde_json::to_value(s).ok())
            .unwrap_or(serde_json::Value::Null);
        self.save_profile_patch(&profile.id, serde_json::json!({ "style": val }));
    }

    pub fn update_composer_style(&mut self, f: impl FnOnce(&mut crate::profiles::ChatStyle)) {
        let mut st = self.effective_composer_style().unwrap_or_default();
        f(&mut st);
        self.composer_style_override = Some(st.cleaned());
    }

    pub fn prepare_outgoing_message(&self, raw_text: &str, in_dm: bool) -> (String, Option<crate::profiles::MessagePersona>) {
        let real_handle = self.account_handle();
        let active = self.active_profile_for(in_dm);
        let style_ov = match &self.composer_style_override {
            Some(Some(s)) => Some(Some(s)),
            Some(None) => Some(None),
            None => None,
        };
        let persona = crate::profiles::persona_from_profile(&active, &real_handle, style_ov);
        let customized = (!active.name.is_empty() && active.name != real_handle)
            || persona.style.is_some()
            || persona.color.as_deref() != Some(&crate::theme::BannerAmbiance::default().code());
        if customized {
            (raw_text.to_string(), Some(persona))
        } else {
            (raw_text.to_string(), None)
        }
    }

    /// Shows a card colour on the card while the mouse is over it; leaving puts back the kept one.
    pub fn preview_banner(&mut self, amb: crate::theme::BannerAmbiance, hovered: bool) {
        if hovered {
            self.banner_preview = Some(amb);
        } else if self.banner_preview == Some(amb) {
            self.banner_preview = None;
        }
    }

    /// Keeps a card colour on this device and syncs it to the user's profile.
    pub fn keep_banner(&mut self, amb: crate::theme::BannerAmbiance) {
        self.store.banner = amb;
        self.store.save();
        self.banner_preview = None;
        self.banner_drag = None;
        self.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::json!({ "color": amb.code() }));
    }

    /// Ends a drag on the rainbow bar: the colour under the mouse is kept, saved once.
    pub fn end_banner_drag(&mut self) {
        if let Some(amb) = self.banner_drag.take() {
            self.keep_banner(amb);
        }
    }

    /// Pick one of the built-in avatars and sync it to the user's profile (Home / server).
    pub fn pick_preset_avatar(&mut self, idx: usize, cx: &mut Context<Self>) {
        let token_ref = format!("preset:{idx}");
        self.store.avatar_preset = idx;
        self.local_preset_chosen = true;
        self.avatar_pick += 1;
        let pick = self.avatar_pick;
        self.my_avatar = Some(token_ref.clone());
        self.store.save();
        self.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::json!({ "avatar": token_ref }));
        cx.notify();

        // An account keeps the choice itself; a server without one is given the picture.
        if self.home_upload_token.is_some() {
            return;
        }
        let Some(token) = self.server_upload_token.clone() else { return };
        let base = self.active_server_url.clone();
        let bytes = self.images.preset_bytes(idx).to_vec();
        let http = self.http.clone();
        let tx = self.account_tx();
        tokio::spawn(async move {
            if let Ok(fref) = http
                .upload_file(&base, false, &token, bytes, &format!("avatar-{idx}.webp"), "image/webp", 256, 256)
                .await
            {
                let fid = fref.id.clone();
                let _ = tx.send(AsyncResult::AvatarUploaded {
                    pick,
                    fid,
                    profile_id: crate::profiles::DEFAULT_PROFILE_ID.to_string(),
                    server_base: Some(base),
                });
            }
        });
    }

    /// Takes one's picture off: the one that goes with the name comes back.
    pub fn remove_avatar(&mut self, cx: &mut Context<Self>) {
        self.avatar_pick += 1;
        self.my_avatar = None;
        self.local_preset_chosen = false;
        let _ = self.home_cmd_tx.send(HomeCommand::Avatar(None));
        if self.home_upload_token.is_none() {
            self.send_server_raw(ClientMessage::Avatar { file: None });
        }
        self.save_profile_patch(crate::profiles::DEFAULT_PROFILE_ID, serde_json::json!({ "avatar": serde_json::Value::Null }));
        cx.notify();
    }

    pub fn save_account_handle(&mut self, cx: &mut Context<Self>) {
        if self.saving_account_handle {
            return;
        }
        let name = self
            .name_input
            .read(cx)
            .as_str()
            .trim()
            .trim_start_matches('@')
            .to_string();
        if name.len() < 3 {
            self.push_toast(Words::new(self.store.lang).t("3 caractères minimum.", "At least 3 characters."));
            return;
        }
        let old_handle = self.account_handle();
        if name == old_handle {
            self.editing_account_handle = false;
            return;
        }
        self.saving_account_handle = true;
        let signout_epoch = self.http.current_signout_epoch();
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.async_tx.clone();
        let name_c = name.clone();
        tokio::spawn(async move {
            let res = http
                .update_account(Some(&name_c), None, &lang)
                .await
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::AccountHandleSaved {
                requested: name_c,
                old_handle,
                signout_epoch,
                res,
            });
        });
    }
}
