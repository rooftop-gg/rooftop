//! Moderation: members' roles, webhooks, pauses and bans, reports, inspecting an account.
use crate::ui::*;

/// Where the team's page is, on someone's file when it is asked for.
fn team_page(site_url: &str, who: Option<&str>) -> String {
    let base = site_url.trim().trim_end_matches('/');
    let page = format!("{}/admin", if base.is_empty() { "https://rooftop.gg" } else { base });
    let asked = who.and_then(|who| reqwest::Url::parse_with_params(&page, [("user", who)]).ok());
    match asked.as_ref().and_then(|url| url.query()) {
        Some(query) => format!("{page}#{query}"),
        None => page,
    }
}

#[test]
fn the_team_page_opens_on_someones_file() {
    assert_eq!(team_page("https://rooftop.gg", None), "https://rooftop.gg/admin");
    assert_eq!(team_page("https://rooftop.gg/", Some("r-12")), "https://rooftop.gg/admin#user=r-12");
    assert_eq!(team_page("https://rooftop.gg", Some("A&B #1")), "https://rooftop.gg/admin#user=A%26B+%231");
    assert_eq!(team_page("https://chat.example.com/", None), "https://chat.example.com/admin");
    assert_eq!(team_page("https://chat.example.com", Some("r-9")), "https://chat.example.com/admin#user=r-9");
}

impl RooftopApp {
    /// The team's page opens in the browser, on someone's file when it is asked for (an account, or a name).
    pub fn open_team_page(&mut self, who: Option<&str>) {
        if !self.is_platform_staff {
            return;
        }
        crate::os_shell::open_external(&team_page(&self.http.site_url, who));
    }

    /// True only for the primary server owner (`m.admin`). Required for owner-only actions
    /// such as transferring server ownership or deleting the server.
    pub fn is_self_owner(&self) -> bool {
        self.my_member().is_some_and(|m| m.admin)
    }

    /// This client administers the place (owner, platform owner, or system `admin` role):
    /// settings, icon, channels, emojis, webhooks. Destructive delete and ownership transfer
    /// remain strictly on `is_self_owner()`.
    pub fn is_self_admin(&self) -> bool {
        roles::is_place_admin(self.my_member())
    }

    /// Whether the current user may rename `target` on this server (`shared/roles.ts` `canRenameOtherMember`).
    pub fn can_rename_member(&self, target: &Member) -> bool {
        let p_caps = self.place_caps();
        roles::can_rename_other_member(self.my_member(), Some(target), &p_caps, &self.roles)
    }

    /// Whether the current user may set a non-empty personal phrase on `target` (`shared/roles.ts` `canEditOtherMemberMood(..., true)`).
    pub fn can_set_member_mood(&self, target: &Member) -> bool {
        let p_caps = self.place_caps();
        roles::can_edit_other_member_mood(self.my_member(), Some(target), &p_caps, &self.roles, true)
    }

    /// Whether the current user may clear `target`'s personal phrase (`shared/roles.ts` `canEditOtherMemberMood(..., false)`).
    pub fn can_clear_member_mood(&self, target: &Member) -> bool {
        let p_caps = self.place_caps();
        roles::can_edit_other_member_mood(self.my_member(), Some(target), &p_caps, &self.roles, false)
    }

    /// Whether the current user may change `target`'s name or phrase here.
    pub fn can_admin_edit_member(&self, target: &Member) -> bool {
        self.can_rename_member(target)
            || self.can_set_member_mood(target)
            || (self.can_clear_member_mood(target) && self.member_mood(target).is_some())
    }

    pub fn member_mood(&self, m: &Member) -> Option<String> {
        if let Some(mood) = m.mood.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return Some(mood.to_string());
        }
        if self.me.as_deref() == Some(m.id.as_str()) {
            let own = self.store.mood.trim();
            if !own.is_empty() {
                return Some(own.to_string());
            }
        }
        self.friends
            .iter()
            .find(|f| f.name.eq_ignore_ascii_case(&m.name))
            .and_then(|f| f.mood.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    }

    /// The server's settings, on someone's line in « Membres ».
    pub fn open_member_settings(&mut self, member_id: &str, cx: &mut Context<Self>) {
        self.open_server_options(cx);
        self.show_member(member_id, cx);
    }

    /// Opens someone's line in « Membres », their name and phrase ready to be changed.
    pub(in crate::ui) fn show_member(&mut self, member_id: &str, cx: &mut Context<Self>) {
        let Some(m) = self.members.get(member_id).cloned() else {
            return;
        };
        let cur_mood = self.member_mood(&m).unwrap_or_default();
        self.edit_member_name_input
            .update(cx, |s, cx| s.emplace(&m.name, cx));
        self.edit_member_mood_input
            .update(cx, |s, cx| s.emplace(&cur_mood, cx));
        self.server_opt_tab = "members";
        self.server_opt_member = Some(m.id.clone());
        self.server_opt_transfer_armed = false;
        if self.can_rename_member(&m) {
            self.pending_focus = Some(self.edit_member_name_input.focus_handle(cx));
        } else if self.can_set_member_mood(&m) {
            self.pending_focus = Some(self.edit_member_mood_input.focus_handle(cx));
        }
        cx.notify();
    }

    pub fn submit_edit_member(&mut self, member_id: &str, cx: &mut Context<Self>) {
        let Some(m) = self.members.get(member_id).cloned() else {
            self.server_opt_member = None;
            cx.notify();
            return;
        };
        let w = Words::new(self.store.lang);
        let can_rename = self.can_rename_member(&m);
        let can_set_mood = self.can_set_member_mood(&m);
        let can_clear_mood = self.can_clear_member_mood(&m);
        let next_name: String = if can_rename {
            self.edit_member_name_input
                .read(cx)
                .as_str()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(32)
                .collect()
        } else {
            m.name.clone()
        };
        if can_rename && next_name.is_empty() {
            self.push_toast(
                w.t("Le pseudo ne peut pas être vide.", "Name cannot be empty.")
                    .to_string(),
            );
            cx.notify();
            return;
        }
        let cur_mood = self.member_mood(&m).unwrap_or_default();
        let raw_next_mood: String = if can_set_mood {
            self.edit_member_mood_input
                .read(cx)
                .as_str()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(80)
                .collect()
        } else if can_clear_mood {
            // On open Hub, non-empty mood edits are disallowed: only clearing to empty is permitted.
            let typed = self.edit_member_mood_input.read(cx).as_str().trim();
            if typed.is_empty() { String::new() } else { cur_mood.clone() }
        } else {
            cur_mood.clone()
        };
        let mut expected_name = m.name.clone();
        let mut expected_mood = cur_mood.clone();
        let mut changed = false;
        if can_rename && next_name != m.name {
            self.send_server_raw(ClientMessage::Rename {
                name: next_name.clone(),
                member: Some(m.id.clone()),
            });
            expected_name = next_name;
            changed = true;
        }
        let mood_allowed = if raw_next_mood.is_empty() { can_clear_mood } else { can_set_mood };
        if mood_allowed && raw_next_mood != cur_mood {
            self.send_server_raw(ClientMessage::SetMood {
                member: m.id.clone(),
                mood: raw_next_mood.clone(),
            });
            expected_mood = raw_next_mood;
            changed = true;
        }
        self.server_opt_member = None;
        if changed {
            // Wait for server `member` confirmation before showing the success toast (never toast before a possible `forbidden`).
            self.member_edit_saving = Some((m.id.clone(), expected_name, expected_mood, Instant::now()));
        }
        cx.notify();
    }

    /// Its reports and its log, asked when its settings open: then the server sends `reports` and `modlog` as they change
    /// (owner and mods alone).
    pub fn ask_moderation(&mut self, ch_id: &str) {
        self.send_server_raw(ClientMessage::Reports { channel: ch_id.to_string() });
        self.send_server_raw(ClientMessage::Modlog { channel: ch_id.to_string() });
    }

    pub fn ask_webhooks(&mut self, ch_id: &str) {
        self.send_server_raw(ClientMessage::Webhooks { channel: ch_id.to_string() });
    }

    pub fn create_room_webhook(&mut self, ch_id: &str, cx: &mut Context<Self>) {
        const COLORS: [&str; 8] = [
            "#5B6CFA", "#22C55E", "#F59E0B", "#EF4444", "#06B6D4", "#A855F7", "#EC4899", "#64748B",
        ];
        let name = self.webhook_name_input.read(cx).as_str().trim().to_string();
        if name.is_empty() {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t("Donne un nom au webhook.", "Give the webhook a name."));
            return;
        }
        let gh = self.webhook_gh_secret_input.read(cx).as_str().trim().to_string();
        if !gh.is_empty() && (gh.len() < 8 || gh.len() > 128) {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Le secret GitHub doit faire entre 8 et 128 caractères.",
                "GitHub secret must be between 8 and 128 characters.",
            ));
            return;
        }
        let color = COLORS[self.webhook_color_idx % COLORS.len()].to_string();
        self.send_server_raw(ClientMessage::WebhookCreate {
            channel: ch_id.to_string(),
            name,
            color: Some(color),
            avatar: None,
            github_secret: (!gh.is_empty()).then_some(gh),
        });
        cx.notify();
    }

    pub fn toggle_room_webhook(&mut self, ch_id: &str, id: &str, enabled: bool) {
        self.send_server_raw(ClientMessage::WebhookUpdate {
            channel: ch_id.to_string(),
            id: id.to_string(),
            name: None,
            color: None,
            avatar: None,
            enabled: Some(enabled),
            github_secret: None,
        });
    }

    pub fn upload_webhook_avatar(&mut self, channel_id: String, hook_id: String) {
        let Some(ch) = self.channels.iter().find(|c| c.id == channel_id) else {
            return;
        };
        if !self.owns_room(ch) {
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
        let server_base = base.clone();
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
                    crate::diag::log(format!("webhook logo read failed: {e}"));
                    let w = Words::new(lang);
                    let _ = tx.send(AsyncResult::Toast(
                        w.t(
                            "Impossible de lire cette image.",
                            "Could not read this image.",
                        )
                        .to_string(),
                    ));
                    return;
                }
            };
            let fname = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "webhook-logo.png".into());
            let mime = os_shell::guess_mime(&fname);
            let (bytes, fname, mime) =
                match crate::assets::normalize_image_for_upload(bytes, fname, mime) {
                    Ok(norm) => norm,
                    Err(e) => {
                        crate::diag::log(format!("webhook logo normalize failed: {e}"));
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
                        let _ = tx.send(AsyncResult::WebhookAvatarUploaded {
                            server_base,
                            channel_id,
                            hook_id,
                            file_id: fref.id,
                        });
                    }
                    Err(e) => {
                        let raw = format!("{e:#}");
                        crate::diag::log(format!("webhook logo upload failed: {raw}"));
                        let _ = tx.send(AsyncResult::Toast(
                            friendly_upload_error(&raw, w).to_string(),
                        ));
                    }
                }
            });
        });
    }

    pub fn remove_webhook_avatar(&mut self, ch_id: &str, id: &str) {
        let w = Words::new(self.store.lang);
        if self
            .net_cmd_tx
            .send(NetCommand::SendRaw(ClientMessage::WebhookUpdate {
                channel: ch_id.to_string(),
                id: id.to_string(),
                name: None,
                color: None,
                avatar: Some(None),
                enabled: None,
                github_secret: None,
            }))
            .is_ok()
        {
            self.push_toast(w.t("Logo du webhook retiré.", "Webhook logo removed."));
        } else {
            self.push_toast(w.t(
                "Connexion serveur indisponible.",
                "Server connection unavailable.",
            ));
        }
    }

    pub fn rotate_room_webhook(&mut self, ch_id: &str, id: &str) {
        self.send_server_raw(ClientMessage::WebhookRotate {
            channel: ch_id.to_string(),
            id: id.to_string(),
        });
    }

    pub fn test_room_webhook(&mut self, ch_id: &str, id: &str) {
        self.send_server_raw(ClientMessage::WebhookTest {
            channel: ch_id.to_string(),
            id: id.to_string(),
        });
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Carte de test envoyée dans le salon.", "Test card sent to the room."));
    }

    pub fn delete_room_webhook(&mut self, ch_id: &str, id: &str) {
        self.webhook_delete_armed = None;
        if self.webhook_secret_reveal.as_ref().is_some_and(|s| s.id == id) {
            self.webhook_secret_reveal = None;
        }
        self.send_server_raw(ClientMessage::WebhookDelete {
            channel: ch_id.to_string(),
            id: id.to_string(),
        });
    }

    /// « Mettre en pause »: 10 min, 1 h, 1 day or 1 week; they read but neither write nor talk there.
    pub fn pause_member(&mut self, ch_id: &str, member: &str, minutes: u32) {
        self.send_server_raw(ClientMessage::Room {
            op: "pause".into(),
            channel: ch_id.to_string(),
            member: member.to_string(),
            minutes: Some(minutes),
            reason: None,
            purge: None,
        });
    }

    /// « Bannir du salon », and with `purge` their messages of the last 24 hours go too.
    pub fn ban_from_room(&mut self, ch_id: &str, member: &str, purge: bool) {
        self.send_server_raw(ClientMessage::Room {
            op: "ban".into(),
            channel: ch_id.to_string(),
            member: member.to_string(),
            minutes: None,
            reason: None,
            purge: purge.then_some(true),
        });
    }

    /// What the owner or a mod does with a report: `delete`, `pause` (with its length) or `dismiss`.
    pub fn act_on_report(&mut self, id: u64, act: &str, minutes: Option<u32>) {
        self.room_cfg_report_pausing = None;
        // The server sends the list and the log again, as they are now, to all who lead the room.
        self.send_server_raw(ClientMessage::ReportAct { id, act: act.to_string(), minutes });
    }

    /// Until when someone is paused in a room (ms), as its owner and mods see it.
    pub fn pause_of(&self, ch: &Channel, member: &str) -> Option<u64> {
        ch.pauses.as_ref().and_then(|p| p.get(member).copied()).filter(|until| *until > now_ms())
    }
}
