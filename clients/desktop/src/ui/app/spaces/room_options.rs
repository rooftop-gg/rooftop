//! A room's settings (saving, picture, deleting it) and the server's options.
use crate::ui::*;

impl RooftopApp {
    pub fn open_room_settings(&mut self, ch_id: &str, cx: &mut Context<Self>) {
        let Some(ch) = self.channels.iter().find(|c| c.id == ch_id).cloned() else {
            return;
        };
        let topic = ch.topic.clone().unwrap_or_default();
        self.room_cfg_name_input.update(cx, |s, cx| s.emplace(&ch.name, cx));
        self.room_cfg_topic_input.update(cx, |s, cx| s.emplace(&topic, cx));
        self.room_cfg_delete_armed = false;
        self.room_cfg_ban_armed = None;
        self.room_cfg_transfer_armed = None;
        self.room_cfg_report_pausing = None;
        self.webhook_secret_reveal = None;
        self.webhook_delete_armed = None;
        self.room_cfg_unfolded.clear();
        self.room_cfg_scroll = gpui::ScrollHandle::new();
        self.room_cfg_goto_moderation = false;
        // The page shows them all: each is asked for as it opens, by whoever may read it.
        let caps = self.channel_caps(&ch);
        if caps.moderate {
            self.ask_moderation(&ch.id);
        }
        if caps.manage_webhooks {
            self.ask_webhooks(&ch.id);
        }
        self.active_modal = Some(ModalKind::RoomSettings { channel: ch.id });
        cx.notify();
    }

    pub fn unfold_room_setting(&mut self, what: &str, cx: &mut Context<Self>) {
        if !self.room_cfg_unfolded.remove(what) {
            self.room_cfg_unfolded.insert(what.to_string());
        }
        cx.notify();
    }

    /// « Enregistrer »: sends the new name and the new topic, each only if permitted and changed,
    /// then waits for the server's `channels` broadcast before showing the confirmation toast.
    pub fn save_room_settings(&mut self, ch_id: &str, cx: &mut Context<Self>) {
        let Some(ch) = self.channels.iter().find(|c| c.id == ch_id).cloned() else {
            return;
        };
        let caps = self.channel_caps(&ch);
        if !caps.edit && !caps.rename {
            return;
        }
        let name = self.room_cfg_name_input.read(cx).as_str().trim().to_string();
        let topic = self.room_cfg_topic_input.read(cx).as_str().trim().to_string();
        let cur_topic = ch.topic.as_deref().unwrap_or("").trim().to_string();
        let mut expected_name = ch.name.clone();
        let mut expected_topic = cur_topic.clone();
        let mut changed = false;
        if caps.rename && !name.is_empty() && name != ch.name {
            self.send_server_raw(ClientMessage::Channel {
                op: "rename".into(),
                id: Some(ch.id.clone()),
                name: Some(name.clone()),
                kind: None,
                ephemeral: None,
                tag: None,
                readonly: None,
                no_invite: None,
                closed: None,
                mute_on_join: None,
                mic_locked: None,
                mod_kick_only: None,
                ids: None,
                category_id: None,
            });
            expected_name = name;
            changed = true;
        }
        if caps.edit && topic != cur_topic {
            self.send_server_raw(ClientMessage::Topic { channel: ch.id.clone(), topic: topic.clone() });
            expected_topic = topic;
            changed = true;
        }
        if changed {
            self.room_cfg_saving = Some((ch.id, expected_name, expected_topic, Instant::now()));
        }
        cx.notify();
    }

    /// « Repasser en salon normal »: turns off whatever old switch is still on (stage, announcements, closed
    /// invitations, ephemeral), with the messages the server already knows.
    pub fn reset_room_to_normal(&mut self, ch_id: &str, cx: &mut Context<Self>) {
        let Some(ch) = self.channels.iter().find(|c| c.id == ch_id).cloned() else {
            return;
        };
        if !self.may_edit_room(&ch) {
            return;
        }
        let readonly = (ch.readonly == Some(true)).then_some(false);
        let no_invite = (ch.no_invite == Some(true)).then_some(false);
        if readonly.is_some() || no_invite.is_some() {
            self.send_server_raw(ClientMessage::Roomcfg {
                channel: ch.id.clone(),
                closed: None,
                grant: None,
                revoke: None,
                rotate_key: None,
                readonly,
                no_invite,
                mute_on_join: None,
                mic_locked: None,
                mod_kick_only: None,
                bitrate: None,
                pin: None,
                unpin: None,
                image: None,
                bg: None,
                banner: None,
            });
        }
        cx.notify();
    }

    pub fn upload_room_picture(&mut self, channel_id: String) {
        let Some(ch) = self.channels.iter().find(|c| c.id == channel_id) else {
            return;
        };
        if !self.may_edit_room_image(ch) {
            return;
        }
        let w = Words::new(self.store.lang);
        let Some(token) = self.server_upload_token.clone() else {
            self.push_toast(w.t(
                "Upload indisponible sur ce serveur.",
                "Upload unavailable on this server.",
            ));
            return;
        };
        let lang = self.store.lang;
        let base = self.active_server_url.clone();
        let http = self.http.clone();
        let tx = self.account_tx();
        let rt_handle = self.rt_handle.clone();
        std::thread::spawn(move || {
            let Some(path) = os_shell::pick_image_file() else {
                return;
            };
            let Ok(bytes) = std::fs::read(&path) else {
                return;
            };
            let fname = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "room.png".into());
            let mime = os_shell::guess_mime(&fname);
            let (bytes, fname, mime) =
                match crate::assets::normalize_image_for_upload(bytes, fname, mime) {
                    Ok(norm) => norm,
                    Err(e) => {
                        crate::diag::log(format!("room photo normalize failed: {e}"));
                        let w = Words::new(lang);
                        let _ = tx.send(AsyncResult::Toast(
                            w.t(
                                "Format d'image non pris en charge.",
                                "Unsupported image format.",
                            )
                            .to_string(),
                        ));
                        return;
                    }
                };
            rt_handle.spawn(async move {
                let w = Words::new(lang);
                match http
                    .upload_file(&base, false, &token, bytes, &fname, mime, 512, 512)
                    .await
                {
                    Ok(fref) => {
                        let msg = ClientMessage::Roomcfg {
                            channel: channel_id,
                            closed: None,
                            grant: None,
                            revoke: None,
                            rotate_key: None,
                            readonly: None,
                            no_invite: None,
                            mute_on_join: None,
                            mic_locked: None,
            mod_kick_only: None,
                            bitrate: None,
                            pin: None,
                            unpin: None,
                            image: Some(Some(fref.id)),
                            bg: None,
                            banner: None,
                        };
                        let _ = tx.send(AsyncResult::ServerFileReady {
                            server_base: base,
                            msg: Box::new(msg),
                            done: w.t("Image du salon mise à jour", "Room picture updated").to_string(),
                        });
                    }
                    Err(e) => {
                        let raw = format!("{e:#}");
                        crate::diag::log(format!("room photo upload failed: {raw}"));
                        let _ = tx.send(AsyncResult::Toast(
                            friendly_upload_error(&raw, w).to_string(),
                        ));
                    }
                }
            });
        });
    }

    pub fn remove_room_picture(&mut self, channel_id: &str) {
        let Some(ch) = self.channels.iter().find(|c| c.id == channel_id) else {
            return;
        };
        if !self.may_edit_room_image(ch) {
            return;
        }
        self.send_server_raw(ClientMessage::Roomcfg {
            channel: channel_id.to_string(),
            closed: None,
            grant: None,
            revoke: None,
            rotate_key: None,
            readonly: None,
            no_invite: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            bitrate: None,
            pin: None,
            unpin: None,
            image: Some(None),
            bg: None,
            banner: None,
        });
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Image du salon retirée", "Room picture removed"));
    }

    pub fn upload_room_banner(&mut self, channel_id: String) {
        let Some(ch) = self.channels.iter().find(|c| c.id == channel_id) else {
            return;
        };
        if !self.may_edit_room(ch) {
            return;
        }
        let server_base = self.active_server_url.clone();
        self.pick_and_upload_banner(move |file_id| AsyncResult::RoomBannerUploaded { server_base, channel_id, file_id });
    }

    /// A banner picked on this computer and sent to the server (1600 x 400 at most); `done` says what it is for.
    pub(in crate::ui) fn pick_and_upload_banner(&mut self, done: impl FnOnce(String) -> AsyncResult + Send + 'static) {
        let w = Words::new(self.store.lang);
        let Some(token) = self.server_upload_token.clone() else {
            self.push_toast(w.t(
                "Upload indisponible sur ce serveur.",
                "Upload unavailable on this server.",
            ));
            return;
        };
        let lang = self.store.lang;
        let base = self.active_server_url.clone();
        let http = self.http.clone();
        let tx = self.account_tx();
        let rt_handle = self.rt_handle.clone();
        std::thread::spawn(move || {
            let Some(path) = os_shell::pick_image_file() else {
                return;
            };
            let bytes = match std::fs::read(&path) {
                Ok(b) => b,
                Err(e) => {
                    crate::diag::log(format!("banner read failed: {e}"));
                    let w = Words::new(lang);
                    let _ = tx.send(AsyncResult::Toast(
                        w.t(
                            "Impossible de lire ce fichier image.",
                            "Could not read this image file.",
                        )
                        .to_string(),
                    ));
                    return;
                }
            };
            let fname = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "banner.png".into());
            let mime = os_shell::guess_mime(&fname);
            let (bytes, fname, mime) =
                match crate::assets::normalize_image_for_upload(bytes, fname, mime) {
                    Ok(norm) => norm,
                    Err(e) => {
                        crate::diag::log(format!("banner normalize failed: {e}"));
                        let w = Words::new(lang);
                        let _ = tx.send(AsyncResult::Toast(
                            w.t(
                                "Image non reconnue : PNG, JPG, GIF ou WebP.",
                                "Unrecognized image: PNG, JPG, GIF, or WebP.",
                            )
                            .to_string(),
                        ));
                        return;
                    }
                };
            rt_handle.spawn(async move {
                let w = Words::new(lang);
                match http
                    .upload_file(&base, false, &token, bytes, &fname, mime, 1600, 400)
                    .await
                {
                    Ok(fref) => {
                        let _ = tx.send(done(fref.id));
                    }
                    Err(e) => {
                        let raw = format!("{e:#}");
                        crate::diag::log(format!("banner upload failed: {raw}"));
                        let _ = tx.send(AsyncResult::Toast(
                            friendly_upload_error(&raw, w).to_string(),
                        ));
                    }
                }
            });
        });
    }

    pub fn remove_room_banner(&mut self, channel_id: &str) {
        let Some(ch) = self.channels.iter().find(|c| c.id == channel_id) else {
            return;
        };
        if !self.may_edit_room(ch) {
            return;
        }
        self.send_server_raw(ClientMessage::Roomcfg {
            channel: channel_id.to_string(),
            closed: None,
            grant: None,
            revoke: None,
            rotate_key: None,
            readonly: None,
            no_invite: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            bitrate: None,
            pin: None,
            unpin: None,
            image: None,
            bg: None,
            banner: Some(None),
        });
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Bannière du salon retirée", "Room banner removed"));
    }

    pub fn set_room_bg(&mut self, channel_id: &str, hex: Option<String>) {
        let Some(ch) = self.channels.iter().find(|c| c.id == channel_id) else {
            return;
        };
        if !self.may_edit_room(ch) {
            return;
        }
        self.send_server_raw(ClientMessage::Roomcfg {
            channel: channel_id.to_string(),
            closed: None,
            grant: None,
            revoke: None,
            rotate_key: None,
            readonly: None,
            no_invite: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            bitrate: None,
            pin: None,
            unpin: None,
            image: None,
            bg: Some(hex),
            banner: None,
        });
    }

    /// Delete a channel immediately (voice and text channels are independent).
    pub fn delete_room_now(&mut self, ch_id: &str) {
        self.send_server_raw(ClientMessage::Channel {
            op: "delete".into(),
            id: Some(ch_id.to_string()),
            name: None,
            kind: None,
            ephemeral: None,
            tag: None,
            readonly: None,
            no_invite: None,
            closed: None,
            mute_on_join: None,
            mic_locked: None,
            mod_kick_only: None,
            ids: None,
            category_id: None,
        });
    }

    /// « Supprimer ce salon », twice: the first click arms it, the second deletes the room and closes the window.
    pub fn delete_room_from_settings(&mut self, ch_id: &str, cx: &mut Context<Self>) {
        if !self.room_cfg_delete_armed {
            self.room_cfg_delete_armed = true;
            cx.notify();
            return;
        }
        self.room_cfg_delete_armed = false;
        self.delete_room_now(ch_id);
        self.close_active_modal(cx);
    }

    pub fn server_audit_log_key(&self) -> String {
        format!("server:{}", self.active_server_url.trim_end_matches('/'))
    }

    /// The server's settings as the server says them now.
    fn server_fields_now(&self) -> ServerFields {
        let info = self.server_info.as_ref();
        ServerFields {
            name: info.map(|i| i.name.trim().to_string()).unwrap_or_default(),
            about: info.and_then(|i| i.about.as_deref()).unwrap_or("").trim().to_string(),
            site: info.and_then(|i| i.site.clone()).unwrap_or_default(),
            rules: info.and_then(|i| i.rules.clone()).unwrap_or_default(),
            private: info.is_some_and(|i| i.access.as_deref().map_or(i.invitation == Some(true), |a| a == "private")),
        }
    }

    /// The server said its settings again: what these settings sent and it now says is saved, and becomes
    /// where this window starts from (taking it back afterwards is a change too).
    pub(in crate::ui) fn settle_server_save(&mut self) {
        let Some(saving) = self.server_opt_saving.clone() else { return };
        let now = self.server_fields_now();
        if settle_saved(&mut self.server_opt_opened, &saving, &now) {
            self.server_opt_saving = None;
        }
    }

    pub fn open_server_options(&mut self, cx: &mut Context<Self>) {
        let info = self.server_info.clone();
        let cur_name = info.as_ref().map(|i| i.name.clone()).unwrap_or_default();
        let cur_about = info.as_ref().and_then(|i| i.about.clone()).unwrap_or_default();
        let cur_private = info.as_ref().is_some_and(|i| {
            i.access
                .as_deref()
                .map_or(i.invitation == Some(true), |a| a == "private")
        });
        self.server_name_input.update(cx, |s, cx| s.emplace(&cur_name, cx));
        self.server_about_input.update(cx, |s, cx| s.emplace(&cur_about, cx));
        let cur_site = info.as_ref().and_then(|i| i.site.clone()).unwrap_or_default();
        let cur_rules = info.as_ref().and_then(|i| i.rules.clone()).unwrap_or_default().join("\n");
        self.server_site_input.update(cx, |s, cx| s.emplace(&cur_site, cx));
        self.server_rules_input.update(cx, |s, cx| s.emplace(&cur_rules, cx));
        self.server_opt_private = cur_private;
        self.server_opt_saving = None;
        self.server_opt_opened = ServerFields {
            name: cur_name.trim().to_string(),
            about: cur_about.trim().to_string(),
            site: cur_site.clone(),
            rules: info.as_ref().and_then(|i| i.rules.clone()).unwrap_or_default(),
            private: cur_private,
        };
        self.server_opt_state = None;
        self.server_opt_tab = "";
        self.server_opt_member = None;
        self.server_opt_transfer_armed = false;
        self.server_member_search_input.update(cx, |s, cx| s.emplace("", cx));
        self.hosting_account_search_input.update(cx, |s, cx| s.emplace("", cx));
        self.hosting_panel.delete_armed_id = None;
        self.hosting_panel.smtp_show_pass = false;
        self.hosting_panel.notice = None;
        self.role_drafts.clear();
        self.roles_matrix_scroll_x.set_offset(point(px(0.), px(0.)));
        self.roles_matrix_head_scroll_x.set_offset(point(px(0.), px(0.)));
        self.leave_server_crop();
        self.server_audit_filter = "all";
        if self.place_caps().view_audit_log {
            self.send_server_raw(ClientMessage::Modlog {
                channel: String::new(),
            });
        }
        if self.can_manage_hosting() {
            self.load_hosting_snapshot(false, cx);
        }
        self.active_modal = Some(ModalKind::ServerOptions);
        cx.notify();
    }

    pub fn save_server_settings(&mut self, cx: &mut Context<Self>) {
        if !self.place_caps().manage_server {
            return;
        }
        let w = Words::new(self.store.lang);
        let name = self.server_name_input.read(cx).as_str().trim().to_string();
        if name.is_empty() {
            self.push_toast(w.t(
                "Choisis un nom pour le serveur.",
                "Enter a name for the server.",
            ));
            cx.notify();
            return;
        }
        let about = self.server_about_input.read(cx).as_str().trim().to_string();
        let opened = self.server_opt_opened.clone();
        // An address left as it was is not checked again: only a site one types is.
        let typed_site = self.server_site_input.read(cx).as_str().trim().to_string();
        let site = if typed_site == opened.site {
            typed_site
        } else {
            let Some(site) = crate::ui::server_card::clean_site(&typed_site) else {
                self.push_toast(w.t("Cette adresse de site ne marche pas.", "This site address does not work."));
                cx.notify();
                return;
            };
            site
        };
        let rules = crate::ui::server_card::clean_rules(self.server_rules_input.read(cx).as_str());
        let now = self.server_fields_now();
        let typed = ServerFields { name, about, site, rules, private: self.server_opt_private };
        // Saved once the server says it back (`settle_server_save`): refused (too fast, or else), a new click sends it again.
        self.server_opt_saving = Some(typed.clone());
        let ServerPatch { name: name_diff, about: about_diff, site: site_diff, rules: rules_diff, private } = server_patch(&opened, typed, &now);
        let access_diff = private.map(|p| if p { "private".to_string() } else { "public".to_string() });
        if name_diff.is_none() && about_diff.is_none() && site_diff.is_none() && rules_diff.is_none() && access_diff.is_none() {
            return;
        }
        self.send_server_raw(ClientMessage::Server {
            name: name_diff,
            icon: None,
            about: about_diff,
            new_invite: None,
            remove: None,
            access: access_diff,
            tags: None,
            banner: None,
            site: site_diff,
            rules: rules_diff,
        });
        self.push_toast(w.t("Serveur mis à jour", "Server updated"));
        cx.notify();
    }

    /// The server's banner, picked on this computer: sent once uploaded, if this is still its admin's server.
    pub fn upload_server_banner(&mut self) {
        if !self.place_caps().manage_server {
            return;
        }
        self.start_image_crop_picker(AvatarCropTarget::ServerBanner { base: self.active_server_url.clone() });
    }

    pub fn remove_server_banner(&mut self, cx: &mut Context<Self>) {
        if !self.place_caps().manage_server {
            return;
        }
        self.send_server_raw(ClientMessage::Server {
            name: None,
            icon: None,
            about: None,
            new_invite: None,
            remove: None,
            access: None,
            tags: None,
            banner: Some(None),
            site: None,
            rules: None,
        });
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Bannière du serveur retirée", "Server banner removed"));
        cx.notify();
    }

    /// True when the current user owns this hosted server and may permanently delete it.
    pub fn can_delete_server(&self) -> bool {
        self.is_place_server(&self.active_server_url)
            && self.place_caps().delete_server
            && self.server_info.as_ref().is_some_and(|info| {
                info.open != Some(true)
                    && info.removable.unwrap_or(info.invitation == Some(true))
            })
    }

    /// Permanently delete this server after a 2-click armed confirmation.
    pub fn delete_server_from_options(&mut self, cx: &mut Context<Self>) {
        if !self.can_delete_server() {
            return;
        }
        if self.server_opt_state != Some("delete-armed") {
            self.server_opt_state = Some("delete-armed");
            cx.notify();
            return;
        }
        if !matches!(self.conn_status, crate::net::ConnStatus::Online) {
            self.server_opt_state = None;
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Serveur hors ligne : réessaie une fois reconnecté.", "Server offline: retry once reconnected."));
            cx.notify();
            return;
        }
        self.server_opt_state = None;
        self.send_server_raw(ClientMessage::Server {
            name: None,
            icon: None,
            about: None,
            new_invite: None,
            remove: Some(true),
            access: None,
            tags: None,
            banner: None,
            site: None,
            rules: None,
        });
        self.close_active_modal(cx);
    }

    /// A new invitation link, after a second click (Electron `sureAct`): the old one stops working.
    pub fn reset_server_link(&mut self, cx: &mut Context<Self>) {
        if self.server_opt_state != Some("link-armed") {
            self.server_opt_state = Some("link-armed");
        } else {
            self.send_server_raw(ClientMessage::Server {
                name: None,
                icon: None,
                about: None,
                new_invite: Some(true),
                remove: None,
                access: None,
                tags: None,
                banner: None,
                site: None,
                rules: None,
            });
            self.server_opt_state = Some("link");
        }
        cx.notify();
    }
}

/// A server's settings as an admin sees them: when opened, as typed, as the server says them now.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ServerFields {
    pub name: String,
    pub about: String,
    pub site: String,
    pub rules: Vec<String>,
    pub private: bool,
}

/// What the settings send.
#[derive(Debug, Default, PartialEq)]
pub struct ServerPatch {
    pub name: Option<String>,
    pub about: Option<String>,
    pub site: Option<String>,
    pub rules: Option<Vec<String>>,
    pub private: Option<bool>,
}

/// Only what this admin changed since opening the settings, and that the server does not already say:
/// another admin may have changed the rest meanwhile, and it stays as they left it (`draft.touched` on the web).
pub fn server_patch(opened: &ServerFields, typed: ServerFields, now: &ServerFields) -> ServerPatch {
    fn changed<T: PartialEq>(opened: &T, typed: T, now: &T) -> Option<T> {
        (typed != *opened && typed != *now).then_some(typed)
    }
    ServerPatch {
        name: changed(&opened.name, typed.name, &now.name),
        about: changed(&opened.about, typed.about, &now.about),
        site: changed(&opened.site, typed.site, &now.site),
        rules: changed(&opened.rules, typed.rules, &now.rules),
        private: changed(&opened.private, typed.private, &now.private),
    }
}

/// Each field the server now says as it was sent is saved; true once all of them are.
pub fn settle_saved(opened: &mut ServerFields, saving: &ServerFields, now: &ServerFields) -> bool {
    fn one<T: PartialEq + Clone>(opened: &mut T, saving: &T, now: &T) -> bool {
        if saving == now {
            *opened = saving.clone();
        }
        opened == saving
    }
    let name = one(&mut opened.name, &saving.name, &now.name);
    let about = one(&mut opened.about, &saving.about, &now.about);
    let site = one(&mut opened.site, &saving.site, &now.site);
    let rules = one(&mut opened.rules, &saving.rules, &now.rules);
    let private = one(&mut opened.private, &saving.private, &now.private);
    name && about && site && rules && private
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_admin_sends_only_what_they_changed_not_what_another_changed_meanwhile() {
        let opened = ServerFields { name: "Squad".into(), about: "Avant".into(), ..Default::default() };
        // Another admin wrote a new sentence while this one renamed the server.
        let now = ServerFields { about: "Écrit par Léa".into(), ..opened.clone() };
        let typed = ServerFields { name: "Squad FR".into(), ..opened.clone() };
        assert_eq!(server_patch(&opened, typed, &now), ServerPatch { name: Some("Squad FR".into()), ..Default::default() });
        // Nothing changed: nothing sent.
        assert_eq!(server_patch(&opened, opened.clone(), &now), ServerPatch::default());
        // Saved, then taken back in the same window: the way back is sent (the window starts from what it saved).
        let saved = ServerFields { name: "Squad FR".into(), ..opened.clone() };
        let after = ServerFields { name: "Squad FR".into(), ..now.clone() };
        assert_eq!(server_patch(&saved, opened.clone(), &after), ServerPatch { name: Some("Squad".into()), ..Default::default() });
    }
}
