//! What comes back about one's account: signing in, the name, the handle, pairing, a server of one's own, the avatar.
use super::*;

impl RooftopApp {
    pub(crate) fn sync_account_prefs(&self, prefs: crate::account::AccountPrefs) {
        if prefs.is_empty() || self.http.current_cookie().is_none() {
            return;
        }
        let http = self.http.clone();
        let lang = self.read_lang().to_string();
        tokio::spawn(async move {
            let _ = http.update_account_prefs(&prefs, &lang).await;
        });
    }

    pub(crate) fn theme_choice_wire(choice: crate::theme::ThemeChoice) -> &'static str {
        match choice {
            crate::theme::ThemeChoice::Obsidian => "obsidian",
            crate::theme::ThemeChoice::Onyx => "onyx",
            crate::theme::ThemeChoice::Sumi => "sumi",
            crate::theme::ThemeChoice::Ruri => "ruri",
            crate::theme::ThemeChoice::Hinoki => "hinoki",
            crate::theme::ThemeChoice::Paper => "paper",
            crate::theme::ThemeChoice::System => "system",
        }
    }

    pub(crate) fn style_view_wire(view: crate::profiles::ChatStyleView) -> &'static str {
        match view {
            crate::profiles::ChatStyleView::Full => "full",
            crate::profiles::ChatStyleView::Subtle => "subtle",
            crate::profiles::ChatStyleView::Sober => "sober",
        }
    }

    fn apply_synced_account_prefs(
        &mut self,
        prefs: Option<&crate::account::AccountPrefs>,
        window: Option<&mut Window>,
    ) {
        let mut changed = false;
        let mut seed = crate::account::AccountPrefs::default();

        if let Some(raw) = prefs.and_then(|p| p.theme.as_deref()) {
            let next = match raw {
                "onyx" => Some(crate::theme::ThemeChoice::Onyx),
                "sumi" => Some(crate::theme::ThemeChoice::Sumi),
                "ruri" => Some(crate::theme::ThemeChoice::Ruri),
                "hinoki" => Some(crate::theme::ThemeChoice::Hinoki),
                "paper" | "light" => Some(crate::theme::ThemeChoice::Paper),
                "system" => Some(crate::theme::ThemeChoice::System),
                "obsidian" | "dark" => Some(crate::theme::ThemeChoice::Obsidian),
                _ => None,
            };
            if let Some(choice) = next {
                if self.store.theme != choice {
                    self.store.theme = choice;
                    changed = true;
                }
            }
        } else if self.store.theme != crate::theme::ThemeChoice::Obsidian {
            seed.theme = Some(Self::theme_choice_wire(self.store.theme).to_string());
        }

        if let Some(fs) = prefs.and_then(|p| p.font_size) {
            if matches!(fs, 12 | 14 | 16 | 18 | 20) && self.store.font_size != fs {
                self.store.font_size = fs;
                changed = true;
                if let Some(win) = window {
                    win.set_rem_size(px(16.0 * self.store.font_scale()));
                }
            }
        } else if matches!(self.store.font_size, 12 | 16 | 18 | 20) {
            seed.font_size = Some(self.store.font_size);
        }

        if let Some(raw) = prefs.and_then(|p| p.chat_style_view.as_deref()) {
            let next = match raw {
                "full" => Some(crate::profiles::ChatStyleView::Full),
                "subtle" => Some(crate::profiles::ChatStyleView::Subtle),
                "sober" => Some(crate::profiles::ChatStyleView::Sober),
                _ => None,
            };
            if let Some(view) = next {
                if self.store.chat_style_view != view {
                    self.store.chat_style_view = view;
                    self.chat_list_remeasure = true;
                    changed = true;
                }
            }
        } else if self.store.chat_style_view != crate::profiles::ChatStyleView::Full {
            seed.chat_style_view = Some(Self::style_view_wire(self.store.chat_style_view).to_string());
        }

        if let Some(raw) = prefs.and_then(|p| p.ambiance.as_deref()) {
            if self.store.ambiance.kind != rooftop_core::ambiance::AmbianceKind::Custom {
                let next = match raw {
                    "none" => Some(rooftop_core::ambiance::AmbianceKind::None),
                    "nuit" | "night" => Some(rooftop_core::ambiance::AmbianceKind::Nuit),
                    "crepuscule" | "dusk" => Some(rooftop_core::ambiance::AmbianceKind::Crepuscule),
                    "pluie" | "rain" => Some(rooftop_core::ambiance::AmbianceKind::Pluie),
                    "matin" | "morning" => Some(rooftop_core::ambiance::AmbianceKind::Matin),
                    _ => None,
                };
                if let Some(kind) = next {
                    if self.store.ambiance.kind != kind {
                        self.store.ambiance.kind = kind;
                        self.store.ambiance.custom_luma = None;
                        changed = true;
                    }
                }
            }
        } else if !matches!(
            self.store.ambiance.kind,
            rooftop_core::ambiance::AmbianceKind::None | rooftop_core::ambiance::AmbianceKind::Custom
        ) {
            seed.ambiance = Some(self.store.ambiance.kind.telemetry_detail().to_string());
        }

        if let Some(raw) = prefs.and_then(|p| p.accent.as_deref()) {
            let trimmed = raw.trim().to_ascii_lowercase();
            let target = if matches!(trimmed.as_str(), "none" | "auto") {
                Some(None)
            } else {
                rooftop_core::ambiance::AmbianceAccent::from_wire(&trimmed).map(Some)
            };
            if let Some(next_acc) = target {
                if self.store.ambiance.accent != next_acc {
                    self.store.ambiance.accent = next_acc;
                    changed = true;
                }
            }
        } else if let Some(local_acc) = self.store.ambiance.accent {
            seed.accent = Some(local_acc.wire_id().to_string());
        }

        if changed {
            self.store.save();
        }
        if !seed.is_empty() {
            self.sync_account_prefs(seed);
        }
    }

    /// Applies the account found at start: signed in, a handle to choose, or signed out.
    pub(super) fn on_account_loaded(&mut self, info: AccountInfo, window: &mut Window, cx: &mut Context<Self>) {
        if info.signed_in {
            if let Some(e) = info.email {
                if self.store.recent_emails.iter().any(|r| r.eq_ignore_ascii_case(&e)) {
                    self.store.remember_recent_email(&e);
                }
                self.store.saved_email = e;
            }
            self.store.account_cookie = self.http.current_cookie();
            self.apply_synced_account_prefs(info.prefs.as_ref(), Some(window));
            if let Some(n) = info.name.filter(|s| !s.is_empty()) {
                self.store.saved_name = n;
                self.store.save();
                let mut valid_resume_kind: Option<String> = None;
                if let Some((ref r, ref mut started)) = self.resume_pending {
                    if !r.is_valid_for(unix_now_ms(), Some(&self.store.saved_name)) {
                        self.resume_pending = None;
                        self.land_on_messages();
                    } else {
                        *started = Instant::now();
                        if r.kind == "settings" {
                            if let Some(ref tab) = r.settings_tab {
                                self.settings_tab = settings_tab_from_str(tab);
                            }
                        }
                        valid_resume_kind = Some(r.kind.clone());
                    }
                }
                match valid_resume_kind.as_deref() {
                    Some(kind) => self.active_view = view_while_resuming(kind),
                    None if self.active_view == ActiveView::Door => self.land_on_messages(),
                    None => {}
                }
                self.connect_home_and_hub();
                if let Some(raw_link) = self.pending_deep_link.clone() {
                    if matches!(
                        os_shell::resolve_deep_link(&raw_link, &self.http.front_url),
                        Some(os_shell::ResolvedDeepLink::Server { .. })
                    ) {
                        self.pending_deep_link = None;
                        self.handle_deep_link(&raw_link, cx);
                    }
                }
            } else {
                self.store.save();
                self.name_input.update(cx, |s, cx| s.emplace("", cx));
                self.active_view = ActiveView::Door;
                self.door_step = DoorStep::Pseudo;
                if self.window_hidden_to_tray {
                    self.show_from_tray(window, cx);
                }
            }
        } else if self.conn_status == ConnStatus::Idle
            && (matches!(self.active_view, ActiveView::Place | ActiveView::Home)
                || self.hydrated_from_cache)
        {
            self.channels.clear();
            self.categories.clear();
            self.clear_stream_previews();
            self.members.clear();
            self.messages.clear();
            self.friends.clear();
            self.dm_notes.clear();
            self.clear_warm_spaces();
            self.space_cache.clear();
            self.clear_chat_list_lru();
            self.clear_viewer();
            {
                let mut g = self.server_connect_gen.lock();
                next_server_conn_id(&mut g);
                *self.dispatched_conn_id.lock() = 0;
            }
            self.active_conn_id = 0;
            self.hub_connect_gen = None;
            self.active_server_url.clear();
            self.hydrated_from_cache = false;
            self.room_synced_id.clear();
            self.room_synced_at_ms.clear();
            self.dm_synced_id.clear();
            self.dm_synced_at_ms.clear();
            self.rooms_synced = false;
            self.home_synced = false;
            self.friend_online_told.clear();
            self.friend_voice_toasts.clear();
            self.friend_voice_last_told = None;
            self.home_reconnect_quiet_until = None;
            self.pre_disconnect_online_friends.clear();
            self.forget_unsent(cx);
            if !self.store.ephemeral {
                crate::startup_cache::clear();
            }
            if !self
                .store
                .recent_emails
                .iter()
                .any(|r| r.eq_ignore_ascii_case(&self.store.saved_email))
            {
                self.store.saved_email.clear();
                self.store.save();
                self.email_input.update(cx, |s, cx| s.emplace("", cx));
            }
            self.active_view = ActiveView::Door;
            if self.window_hidden_to_tray {
                self.show_from_tray(window, cx);
            }
        }
    }

    /// Moves the sign-in door to the code step, or says why the code was not sent.
    pub(super) fn on_otp_sent(&mut self, signout_epoch: u64, res: Result<u64, String>, cx: &mut Context<Self>) {
        if self.http.current_signout_epoch() != signout_epoch || self.active_view != ActiveView::Door {
            self.door_busy = false;
            return;
        }
        self.door_busy = false;
        let w = Words::new(self.store.lang);
        match res {
            Ok(cooldown_sec) => {
                let was_code = self.door_step == DoorStep::Code;
                let now = Instant::now();
                self.door_otp_cooldown_until = Some(now + Duration::from_secs(cooldown_sec.max(1)));
                self.door_code = Default::default();
                self.otp_input.update(cx, |s, cx| s.emplace("", cx));
                self.door_step = DoorStep::Code;
                self.door_error = None;
                if was_code {
                    self.push_toast(w.t("Nouveau code envoyé par e-mail.", "New code sent by email."));
                }
            }
            Err(err) => {
                if let Some(sec_str) = err.strip_prefix("busy:") {
                    if let Ok(sec) = sec_str.parse::<u64>() {
                        if sec > 0 {
                            self.door_otp_cooldown_until = Some(Instant::now() + Duration::from_secs(sec));
                            let msg = match self.store.lang {
                                Lang::Fr => format!("Patiente {sec} s avant de redemander un code."),
                                Lang::En => crate::i18n::say("Please wait {0}s before requesting a new code.")
                                    .replace("{0}", &sec.to_string()),
                            };
                            self.door_error = Some(msg);
                            return;
                        }
                    }
                }
                self.door_error = Some(match err.as_str() {
                    "disposable" => w
                        .t(
                            "Les adresses jetables ou alias ne sont pas acceptées. Utilise une adresse personnelle (Gmail, Outlook, iCloud, Proton...).",
                            "Disposable or alias email providers are not accepted. Use a personal address (Gmail, Outlook, iCloud, Proton...).",
                        )
                        .to_string(),
                    "no_mx" => w
                        .t(
                            "Ce domaine ne peut pas recevoir d'e-mails. Vérifie l'orthographe de ton adresse.",
                            "This email domain cannot receive mail. Check the spelling of your address.",
                        )
                        .to_string(),
                    "invalid" => w
                        .t(
                            "Cette adresse e-mail n'est pas acceptée. Vérifie-la ou utilise une adresse personnelle (Gmail, Outlook, iCloud, Proton...).",
                            "This email address was not accepted. Check it or use a personal address (Gmail, Outlook, iCloud, Proton...).",
                        )
                        .to_string(),
                    "busy" => w
                        .t(
                            "Trop de tentatives : attends quelques minutes avant de redemander un code.",
                            "Too many attempts: wait a few minutes before requesting a new code.",
                        )
                        .to_string(),
                    _ => w
                        .t(
                            "Impossible d'envoyer le code pour l'instant. Vérifie ta connexion et réessaie.",
                            "Unable to send the code right now. Check your connection and try again.",
                        )
                        .to_string(),
                });
            }
        }
    }

    /// Signs in with the verified code, or says why it failed.
    pub(super) fn on_otp_verified(&mut self, signout_epoch: u64, res: Result<AccountInfo, String>, cx: &mut Context<Self>) {
        // Single-threaded UI-loop guard: a sign_out() that ran after submit_verify_otp
        // bumped signout_epoch synchronously, so ignore any stale Ok or Err result.
        if self.http.current_signout_epoch() != signout_epoch {
            return;
        }
        if matches!(&res, Err(e) if e == "sign_in_cancelled") {
            if self.door_step == DoorStep::Code {
                self.door_busy = false;
            }
            return;
        }
        self.door_busy = false;
        match res {
            Ok(info) => {
                self.forget_unsent(cx);
                self.store.account_cookie = self.http.current_cookie();
                self.apply_synced_account_prefs(info.prefs.as_ref(), None);
                if let Some(e) = info.email.filter(|s| !s.is_empty()) {
                    if self.door_remember_email {
                        self.store.remember_recent_email(&e);
                    }
                    self.store.saved_email = e;
                }
                self.door_active_email.clear();
                self.door_remember_email = false;
                self.door_otp_cooldown_until = None;
                self.door_code = Default::default();
                if let Some(n) = info.name.filter(|s| !s.is_empty()) {
                    self.store.saved_name = n;
                    self.store.save();
                    self.land_on_messages();
                    self.connect_home_and_hub();
                } else {
                    self.store.save();
                    self.name_input.update(cx, |s, cx| s.emplace("", cx));
                    self.door_step = DoorStep::Pseudo;
                }
            }
            Err(e) => {
                let w = Words::new(self.store.lang);
                self.door_code.answered(&e);
                if e == "otp_session_fetch_failed" || e == "missing_session_cookie" {
                    // OTP was already consumed by a 2xx server response: return to
                    // Email step so the user can request a fresh code instead of
                    // hitting `wrong_code` retrying a consumed one.
                    self.otp_input.update(cx, |s, cx| s.emplace("", cx));
                    self.door_code = Default::default();
                    self.door_step = DoorStep::Email;
                    self.door_error = Some(
                        w.t(
                            "Connexion interrompue, demande un nouveau code.",
                            "Connection interrupted, please request a new code.",
                        )
                        .to_string(),
                    );
                } else if e.starts_with("busy:") {
                    self.door_error = Some(
                        w.t(
                            "Trop de tentatives, attends un instant.",
                            "Too many attempts, please wait.",
                        )
                        .to_string(),
                    );
                } else if let Some(left_str) = e.strip_prefix("wrong_code:") {
                    let left = left_str.parse::<u64>().unwrap_or(0);
                    let msg = if left == 1 {
                        w.t("Ce code ne marche pas (1 essai restant).", "This code does not work (1 try left).").to_string()
                    } else if left == 2 {
                        match self.store.lang {
                            Lang::Fr => format!("Ce code ne marche pas ({left} essais restants)."),
                            Lang::En => crate::i18n::say("This code does not work ({0} tries left).")
                                .replace("{0}", &left.to_string()),
                        }
                    } else {
                        w.t("Code incorrect.", "Invalid code.").to_string()
                    };
                    self.door_error = Some(msg);
                } else {
                    self.door_error = Some(match e.as_str() {
                        "expired" => w
                            .t(
                                "Ce code a expiré. Demande un nouveau code.",
                                "This code expired. Request a new code.",
                            )
                            .to_string(),
                        "max_attempts" => w
                            .t(
                                "Trop d'essais pour ce code. Demande un nouveau code.",
                                "Too many tries for this code. Request a new code.",
                            )
                            .to_string(),
                        "wrong_code" => w.t("Code incorrect.", "Invalid code.").to_string(),
                        "busy" => w
                            .t(
                                "Trop de tentatives, attends un instant.",
                                "Too many attempts, please wait.",
                            )
                            .to_string(),
                        _ => w
                            .t("Connexion impossible, réessaie.", "Sign-in failed, please retry.")
                            .to_string(),
                    });
                }
            }
        }
    }

    /// Enters the app once the new account's handle is saved, or says why it was refused.
    pub(super) fn on_pseudo_saved(&mut self, signout_epoch: u64, res: Result<AccountInfo, String>, cx: &mut Context<Self>) {
        if self.http.current_signout_epoch() != signout_epoch {
            return;
        }
        if matches!(&res, Err(e) if e == "auth_changed") {
            if self.door_step == DoorStep::Pseudo {
                let w = Words::new(self.store.lang);
                self.door_busy = false;
                self.door_step = DoorStep::Email;
                self.door_error = Some(
                    w.t(
                        "Session expirée, reconnecte-toi.",
                        "Session expired, please sign in again.",
                    )
                    .to_string(),
                );
            }
            return;
        }
        self.door_busy = false;
        match res {
            Ok(info) => {
                if let Some(n) = info.name {
                    self.store.saved_name = n;
                    self.store.save();
                }
                self.just_signed_up = true;
                self.send_telemetry("ux_signup_complete", "desktop".to_string());
                if self.first_launch_from_link {
                    self.send_telemetry("ux_invite_funnel", "signup".to_string());
                }
                self.land_on_messages();
                self.connect_home_and_hub();
                if let Some(raw_link) = self.pending_deep_link.clone() {
                    if matches!(
                        os_shell::resolve_deep_link(&raw_link, &self.http.front_url),
                        Some(os_shell::ResolvedDeepLink::Server { .. })
                    ) {
                        self.pending_deep_link = None;
                        self.handle_deep_link(&raw_link, cx);
                    }
                }
            }
            Err(e) => {
                let w = Words::new(self.store.lang);
                self.door_error = Some(match e.as_str() {
                    "taken" => w.t("Ce pseudo est déjà pris.", "This handle is already taken.").to_string(),
                    "reserved" => w.t("Ce pseudo est réservé.", "This handle is reserved.").to_string(),
                    "chars" => w.name_rule().to_string(),
                    _ => w.t("Impossible de valider ce pseudo, réessaie.", "Could not save handle, please retry.").to_string(),
                });
            }
        }
    }

    /// Applies a changed @handle everywhere it shows, or says why it was refused.
    pub(super) fn on_account_handle_saved(&mut self, requested: String, old_handle: String, signout_epoch: u64, res: Result<AccountInfo, String>) {
        self.saving_account_handle = false;
        if self.http.current_signout_epoch() != signout_epoch {
            return;
        }
        let w = Words::new(self.store.lang);
        match res {
            Ok(info) => {
                let final_name = info
                    .name
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(requested);
                self.store.saved_name = final_name.clone();
                self.store.save();
                if let Some(me_id) = self.me.clone() {
                    if let Some(m) = self.members.get_mut(&me_id) {
                        m.handle = Some(final_name.clone());
                    }
                }
                let default_follows_handle = match self
                    .profiles
                    .iter()
                    .find(|p| p.id == crate::profiles::DEFAULT_PROFILE_ID)
                {
                    Some(p) => p.name.trim().is_empty() || p.name == old_handle,
                    None => true,
                };
                if default_follows_handle {
                    self.save_profile_patch(
                        crate::profiles::DEFAULT_PROFILE_ID,
                        serde_json::json!({ "name": final_name }),
                    );
                    if self.active_profile_for_server().is_default_profile() {
                        if let Some(me_id) = self.me.clone() {
                            if let Some(m) = self.members.get_mut(&me_id) {
                                m.name = final_name.clone();
                            }
                        }
                        self.send_server_raw(ClientMessage::Rename {
                            name: final_name.clone(),
                            member: None,
                        });
                    }
                }
                let _ = self.home_cmd_tx.send(HomeCommand::RefreshPass);
                self.editing_account_handle = false;
                self.push_toast(w.t("Identifiant @ mis à jour", "@handle updated"));
            }
            Err(e) => {
                let msg = match e.as_str() {
                    "taken" => w.t("Cet @identifiant est déjà pris.", "This @handle is already taken.").to_string(),
                    "reserved" => w.t("Cet @identifiant est réservé.", "This @handle is reserved.").to_string(),
                    "chars" => w.t("3 à 16 lettres, chiffres, _ . -", "3 to 16 letters, digits, _ . -").to_string(),
                    "auth_changed" => w.t("Session expirée, reconnecte-toi.", "Session expired, please sign in again.").to_string(),
                    other => format!(
                        "{}: {other}",
                        w.t("Impossible de modifier l'@identifiant", "Could not update @handle")
                    ),
                };
                self.push_toast(msg);
            }
        }
    }

    /// Shows the agent pairing found by its code, or says it was not found.
    pub(super) fn on_pair_checked(&mut self, res: Result<(String, String, Vec<String>), String>) {
        match res {
            Ok((code, label, mut scopes)) => {
                if !scopes.iter().any(|s| s == "read") {
                    scopes.insert(0, "read".to_string());
                }
                self.pair_allow_servers = scopes.iter().any(|s| s == "servers");
                self.pair_pending = Some((code, label, scopes));
            }
            Err(e) => {
                let w = Words::new(self.store.lang);
                self.push_toast(format!(
                    "{} : {e}",
                    w.t("Code introuvable", "Pairing code not found")
                ));
            }
        }
    }

    /// Applies an uploaded avatar to its profile and leaves its framing; one another choice replaced is let go.
    pub(super) fn on_avatar_uploaded(&mut self, pick: u64, fid: String, profile_id: String, server_base: Option<String>) {
        if pick != self.avatar_pick {
            return;
        }
        let w = Words::new(self.store.lang);
        let online = if server_base.is_some() { self.conn_status == ConnStatus::Online } else { self.home_live };
        let mut tell = self.avatar_crop.is_some();
        if let Some(base) = server_base.as_deref() {
            if !crate::store::same_server_url(&self.active_server_url, base) {
                self.avatar_crop = None;
                self.push_toast(upload_left_behind_text(w));
                return;
            }
        }
        if !online {
            // The picture stays in its frame, ready to go again.
            if let Some(crop) = self.avatar_crop.as_mut() {
                crop.uploading = false;
            }
            self.push_toast(upload_cut_off_text(w));
            return;
        }
        if server_base.is_some() {
            self.send_server_raw(ClientMessage::Avatar { file: Some(fid.clone()) });
            tell = true;
        } else {
            if profile_id == crate::profiles::DEFAULT_PROFILE_ID {
                let _ = self.home_cmd_tx.send(HomeCommand::Avatar(Some(fid.clone())));
            }
            let _ = self.home_cmd_tx.send(HomeCommand::ProfileSave(serde_json::json!({ "id": profile_id, "avatar": fid })));
        }
        if tell {
            self.push_toast(w.t("Avatar mis à jour", "Avatar updated"));
        }
        if profile_id == crate::profiles::DEFAULT_PROFILE_ID {
            self.my_avatar = Some(fid.clone());
            self.local_preset_chosen = false;
        }
        if let Some(p) = self.profiles.iter_mut().find(|p| p.id == profile_id) {
            p.avatar = Some(fid.clone());
        }
        if self.active_profile_for_server().id == profile_id {
            self.sync_active_profile_to_server();
        }
        self.avatar_crop = None;
        let _ = self.resolve_avatar(Some(&fid), self.home_upload_token.is_some(), &self.display_name());
    }

    /// Opens the framing of a picked image, or says why it could not load.
    pub(super) fn on_avatar_crop_loaded(&mut self, target: AvatarCropTarget, res: Result<crate::assets::AvatarCropPreview, String>, cx: &mut Context<Self>) {
        match res {
            Ok(preview) => {
                if let AvatarCropTarget::ServerBanner { ref base } = target {
                    if !crate::store::same_server_url(base, &self.active_server_url) || !self.place_caps().manage_server {
                        let w = Words::new(self.store.lang);
                        self.push_toast(w.t("Recadrage annulé, serveur ou droits modifiés.", "Crop canceled, server or permissions changed."));
                        return;
                    }
                }
                if let AvatarCropTarget::ServerIcon { ref base } = target {
                    if !crate::store::same_server_url(base, &self.active_server_url) || !self.is_self_admin() {
                        let w = Words::new(self.store.lang);
                        self.push_toast(w.t(
                            "Serveur changé pendant le choix du logo : action annulée.",
                            "Switched server while picking icon: canceled.",
                        ));
                        return;
                    }
                }
                // Invalidate any earlier in-flight server icon upload only once a new crop actually loads.
                self.server_icon_upload_gen = self.server_icon_upload_gen.wrapping_add(1);
                let of_server = !matches!(target, AvatarCropTarget::Profile | AvatarCropTarget::ProfileBanner);
                if of_server {
                    // From the space's menu, the settings open around it; already open, what is typed there stays.
                    if !matches!(self.active_modal, Some(ModalKind::ServerOptions)) {
                        self.open_server_options(cx);
                    }
                    self.server_opt_tab = "overview";
                }
                self.avatar_crop = Some(AvatarCropState {
                    target,
                    src_w: preview.src_w,
                    src_h: preview.src_h,
                    preview: preview.preview,
                    source_bytes: preview.source_bytes,
                    zoom: 1.0,
                    pan_x: 0.0,
                    pan_y: 0.0,
                    drag_start: None,
                    uploading: false,
                });
                if !of_server {
                    if self.active_view != ActiveView::Settings || self.settings_tab != SettingsTab::Profile {
                        self.open_settings(SettingsTab::Profile);
                    }
                    self.profile_panel = true;
                }
            }
            Err(err) => self.push_toast(err),
        }
    }

    /// Opens a self-hosted server found at the address typed, or says none was found.
    pub(in crate::ui) fn on_self_host_checked(
        &mut self,
        signout_epoch: u64,
        req_gen: u64,
        base: String,
        invite: Option<String>,
        admin: Option<String>,
        probe: Option<crate::account::SelfHostProbe>,
        cx: &mut Context<Self>,
    ) {
        if self.http.current_signout_epoch() != signout_epoch
            || self.first_launch_req_gen != req_gen
        {
            return;
        }
        self.selfhost_checking = false;
        let w = Words::new(self.store.lang);
        if let Some(info) = probe {
            let existing = self.store.custom_server_by_url(&base).cloned();
            let existing_password = existing.as_ref().and_then(|s| s.password.clone());
            let existing_cookie = existing.as_ref().and_then(|s| s.account_cookie.clone());
            let existing_name = existing.as_ref().and_then(|s| s.account_name.clone());
            let need_server_pw = info.password && existing_password.is_none();
            let need_account = existing_cookie.is_none();
            if need_server_pw || need_account {
                let mode = PendingSelfHost::default_mode(&info.auth, admin.is_some());
                self.selfhost_pending_password = Some(PendingSelfHost {
                    base,
                    name: info.name,
                    icon: info.icon,
                    invite,
                    admin,
                    auth: info.auth,
                    require_server_password: need_server_pw,
                    require_account: need_account,
                    mode,
                    otp_sent: false,
                    busy: false,
                    pending_cookie: None,
                });
                self.prime_selfhost_inputs(need_account, cx);
                self.add_server_error = None;
                cx.notify();
                return;
            }
            self.finish_add_custom_server(
                base,
                info.name,
                info.icon,
                invite,
                admin,
                existing_password,
                existing_cookie,
                existing_name,
                None,
                cx,
            );
        } else if self.adding_server() {
            self.say_add_server_error(
                AddServerPart::Join,
                w.t("Aucun serveur Rooftop détecté à cette adresse.", "No Rooftop server found at that address."),
                cx,
            );
        }
    }

    pub(in crate::ui) fn on_self_host_otp_sent(
        &mut self,
        signout_epoch: u64,
        req_gen: u64,
        res: Result<u64, String>,
        cx: &mut Context<Self>,
    ) {
        if self.http.current_signout_epoch() != signout_epoch || self.first_launch_req_gen != req_gen {
            return;
        }
        let w = Words::new(self.store.lang);
        let Some(pending) = self.selfhost_pending_password.as_mut() else {
            return;
        };
        pending.busy = false;
        match res {
            Ok(_) => {
                pending.otp_sent = true;
                self.add_server_error = None;
                self.selfhost_otp_input.update(cx, |s, cx| s.emplace("", cx));
                self.pending_focus = Some(self.selfhost_otp_input.focus_handle(cx));
            }
            Err(code) => {
                self.add_server_error = Some((AddServerPart::Join, selfhost_auth_error_text(&code, false, w)));
            }
        }
        cx.notify();
    }

    pub(in crate::ui) fn on_self_host_authed(
        &mut self,
        signout_epoch: u64,
        req_gen: u64,
        res: Result<rooftop_net::account::SelfHostAuthOutcome, String>,
        cx: &mut Context<Self>,
    ) {
        if self.http.current_signout_epoch() != signout_epoch || self.first_launch_req_gen != req_gen {
            return;
        }
        let w = Words::new(self.store.lang);
        let Some(pending) = self.selfhost_pending_password.clone() else {
            return;
        };
        let password_mode = matches!(
            pending.mode,
            SelfHostAuthMode::PasswordSignIn | SelfHostAuthMode::PasswordSignUp
        );
        match res {
            Ok(outcome) if outcome.pass.is_some() => {
                let server_pw = if pending.require_server_password {
                    Some(self.selfhost_password_input.read(cx).as_str().to_string())
                } else {
                    self.store
                        .custom_server_by_url(&pending.base)
                        .and_then(|s| s.password.clone())
                };
                self.finish_add_custom_server(
                    pending.base,
                    pending.name,
                    pending.icon,
                    pending.invite,
                    pending.admin,
                    server_pw,
                    Some(outcome.cookie),
                    outcome.name,
                    outcome.pass,
                    cx,
                );
            }
            Ok(outcome) => {
                if let Some(p) = self.selfhost_pending_password.as_mut() {
                    p.busy = false;
                    p.pending_cookie = Some(outcome.cookie);
                }
                let err_code = outcome.handle_error.unwrap_or_else(|| "handle_required".to_string());
                self.add_server_error = Some((AddServerPart::Join, selfhost_auth_error_text(&err_code, password_mode, w)));
                self.pending_focus = Some(self.selfhost_handle_input.focus_handle(cx));
                cx.notify();
            }
            Err(code) => {
                if let Some(p) = self.selfhost_pending_password.as_mut() {
                    p.busy = false;
                }
                self.add_server_error = Some((AddServerPart::Join, selfhost_auth_error_text(&code, password_mode, w)));
                cx.notify();
            }
        }
    }
}

fn selfhost_auth_error_text(code: &str, password_mode: bool, w: Words) -> String {
    match code {
        "exists" => w.t("Un compte existe déjà avec cet e-mail. Connecte-toi.", "An account already exists with this email. Sign in instead.").to_string(),
        "bad_credentials" | "invalid_credentials" | "wrong_password" => w.t("E-mail ou mot de passe incorrect.", "Incorrect email or password.").to_string(),
        "wrong" if password_mode => w.t("E-mail ou mot de passe incorrect.", "Incorrect email or password.").to_string(),
        "weak_password" => w.t("Mot de passe : 8 caractères minimum.", "Password must be at least 8 characters.").to_string(),
        "method_disabled" => w.t("Cette méthode de connexion est désactivée sur ce serveur.", "This sign-in method is disabled on this server.").to_string(),
        "wrong" | "invalid_otp" | "expired" => w.t("Code invalide ou expiré.", "Invalid or expired code.").to_string(),
        "taken" => w.t("Ce pseudo est déjà pris sur ce serveur.", "That handle is already taken on this server.").to_string(),
        "reserved" => w.t("Ce pseudo est réservé.", "That handle is reserved.").to_string(),
        "handle_required" => w.t("Choisis un pseudo (3 à 16 caractères) pour ce serveur.", "Choose a handle (3 to 16 characters) for this server.").to_string(),
        "busy" | "slow" | "rate_limit" => w.t("Trop de tentatives. Réessaie dans un moment.", "Too many attempts. Try again shortly.").to_string(),
        "mail_off" | "no_mail" => w.t("Le serveur n'a pas de SMTP configuré : utilise le mot de passe.", "This server has no SMTP configured: use password sign-in.").to_string(),
        "not_supported" => w.t("Ce serveur ne gère pas les comptes locaux.", "This server does not have local accounts enabled.").to_string(),
        _ => w.t("Connexion impossible sur ce serveur.", "Could not sign in to this server.").to_string(),
    }
}

#[cfg(test)]
mod selfhost_auth_error_tests {
    use super::*;

    #[test]
    fn wrong_error_distinguishes_password_from_otp() {
        let en = Words::new(crate::i18n::Lang::En);
        assert_eq!(selfhost_auth_error_text("wrong", true, en), "Incorrect email or password.");
        assert_eq!(selfhost_auth_error_text("wrong_password", true, en), "Incorrect email or password.");
        assert_eq!(selfhost_auth_error_text("wrong", false, en), "Invalid or expired code.");
    }
}
