//! A server connection: its status, its welcome, where one lands after it.
use super::*;

impl RooftopApp {
    /// The connection to the space changed state: refusal toasts, reconnect cues, room history asked again.
    pub(in crate::ui) fn on_status(&mut self, server_url: Option<String>, state: ConnStatus, detail: String) {
        if let Some(ref url) = server_url
            && !self.matches_expected_server(url)
        {
            return;
        }
        let prev = self.conn_status;
        self.conn_status = state;
        match state {
            ConnStatus::Offline | ConnStatus::Connecting => {
                if prev == ConnStatus::Online {
                    self.conn_lost_at = Some(Instant::now());
                }
            }
            _ => self.conn_lost_at = None,
        }
        if state == ConnStatus::Online {
            self.carry_photo();
        }
        if state == ConnStatus::Connecting {
            if prev != ConnStatus::Connecting || self.conn_connecting_since.is_none() {
                self.conn_connecting_since = Some(Instant::now());
                self.conn_connecting_grace_elapsed = false;
            }
        } else {
            self.conn_connecting_since = None;
            self.conn_connecting_grace_elapsed = false;
        }
        if state != ConnStatus::Online {
            self.pending_role_assign = None;
            self.room_cfg_saving = None;
            self.member_edit_saving = None;
            let lost_url = server_url.as_deref().unwrap_or(&self.active_server_url).to_string();
            self.outbox.connection_lost(false, &lost_url, Instant::now());
            // A page of older lines asked now may never come: asked again near the top once back.
            self.older_asked = None;
            self.older_anchor = None;
        }
        if state == ConnStatus::Refused {
            if !self.in_parked_voice_event {
                self.pending_hub_rejoin = false;
            }
            let w = Words::new(self.store.lang);
            let trimmed = detail.trim();
            let lower = trimmed.to_ascii_lowercase();
            if lower.contains("gone") {
                if self.server_voice_here().is_some() {
                    self.leave_voice_with_cue(false);
                }
                if !self.in_parked_voice_event {
                    self.active_modal = None;
                }
                self.push_toast(w.t(
                    "Ce serveur a été supprimé.",
                    "This server has been deleted.",
                ));
            } else if lower.contains("banned") {
                if self.server_voice_here().is_some() {
                    self.leave_voice_with_cue(false);
                }
                self.play_sanction_cue("ban");
                self.push_toast(w.t(
                    "Tu as été banni de ce serveur.",
                    "You were banned from this server.",
                ));
            } else if lower == "left" {
                if self.server_voice_here().is_some() {
                    self.leave_voice_with_cue(false);
                }
                let refused_slug = server_url
                    .as_deref()
                    .and_then(|u| crate::store::space_slug(&self.http.front_url, u))
                    .or_else(|| self.current_space_slug());
                if refused_slug.as_deref() == Some("hub") {
                    self.spaces.retain(|s| s.slug != "hub");
                    if !self.store.hub_left {
                        self.store.hub_left = true;
                        self.store.save();
                    }
                }
                if !self.in_parked_voice_event {
                    let viewing_space =
                        matches!(self.active_view, ActiveView::Place | ActiveView::Room { .. });
                    self.disconnect_viewed_space();
                    if viewing_space {
                        self.go_home();
                    }
                    return;
                }
            } else if lower.contains("removed") {
                if self.server_voice_here().is_some() {
                    self.leave_voice_with_cue(false);
                }
                let refused_slug = server_url
                    .as_deref()
                    .and_then(|u| crate::store::space_slug(&self.http.front_url, u))
                    .or_else(|| self.current_space_slug());
                let intentional_leave = refused_slug.as_deref().is_some_and(|s| {
                    self.leaving_space_slug.as_deref() == Some(s)
                        || (s == "hub" && self.store.hub_left)
                });
                if !intentional_leave {
                    self.play_sanction_cue("kick");
                    self.push_toast(w.t(
                        "Tu as été exclu de ce serveur.",
                        "You were kicked from this server.",
                    ));
                } else if !self.in_parked_voice_event {
                    let viewing_space =
                        matches!(self.active_view, ActiveView::Place | ActiveView::Room { .. });
                    self.disconnect_viewed_space();
                    if viewing_space {
                        self.go_home();
                    }
                    return;
                }
            } else if lower.contains("password") {
                let refused_url = server_url
                    .as_deref()
                    .unwrap_or(&self.active_server_url)
                    .to_string();
                self.pending_selfhost_added_url = None;
                let custom = self.store.custom_server_by_url(&refused_url).cloned();
                if self.store.clear_custom_server_password(&refused_url) {
                    self.store.save();
                }
                self.push_toast(w.t(
                    "Mot de passe incorrect pour ce serveur.",
                    "Incorrect password for this server.",
                ));
                if !self.in_parked_voice_event {
                    if let Some(cs) = custom {
                        let preserved_admin = self
                            .pending_selfhost_admin
                            .as_ref()
                            .filter(|(u, _)| crate::store::same_server_url(u, &cs.url))
                            .map(|(_, k)| k.clone());
                        let need_account = cs.account_cookie.is_none();
                        let auth = rooftop_net::account::SelfHostAuthMethods::default();
                        let mode = PendingSelfHost::default_mode(&auth, preserved_admin.is_some());
                        self.selfhost_pending_password = Some(PendingSelfHost {
                            base: cs.url,
                            name: cs.name,
                            icon: cs.icon,
                            invite: cs.invite,
                            admin: preserved_admin,
                            auth,
                            require_server_password: true,
                            require_account: need_account,
                            mode,
                            otp_sent: false,
                            busy: false,
                            pending_cookie: None,
                        });
                        self.add_server_error = Some((
                            AddServerPart::Join,
                            w.t(
                                "Mot de passe incorrect pour ce serveur.",
                                "Incorrect password for this server.",
                            )
                            .to_string(),
                        ));
                        self.active_modal = Some(ModalKind::AddSpace);
                    }
                }
            } else if lower.contains("identity") {
                let refused_url = server_url
                    .as_deref()
                    .unwrap_or(&self.active_server_url)
                    .to_string();
                let custom = (!self.is_place_server(&refused_url))
                    .then(|| self.store.custom_server_by_url(&refused_url).cloned())
                    .flatten();
                if let Some(cs) = custom {
                    self.pending_selfhost_added_url = None;
                    if self.store.clear_custom_server_account(&refused_url) {
                        self.store.save();
                    }
                    self.push_toast(w.t(
                        "Connecte-toi à ton compte local sur ce serveur.",
                        "Sign in to your local account on this server.",
                    ));
                    if !self.in_parked_voice_event {
                        let preserved_admin = self
                            .pending_selfhost_admin
                            .as_ref()
                            .filter(|(u, _)| crate::store::same_server_url(u, &cs.url))
                            .map(|(_, k)| k.clone());
                        let auth = rooftop_net::account::SelfHostAuthMethods::default();
                        let mode = PendingSelfHost::default_mode(&auth, preserved_admin.is_some());
                        self.selfhost_pending_password = Some(PendingSelfHost {
                            base: cs.url,
                            name: cs.name,
                            icon: cs.icon,
                            invite: cs.invite,
                            admin: preserved_admin,
                            auth,
                            require_server_password: false,
                            require_account: true,
                            mode,
                            otp_sent: false,
                            busy: false,
                            pending_cookie: None,
                        });
                        self.add_server_error = Some((
                            AddServerPart::Join,
                            w.t(
                                "Connecte-toi à ton compte local sur ce serveur.",
                                "Sign in to your local account on this server.",
                            )
                            .to_string(),
                        ));
                        self.active_modal = Some(ModalKind::AddSpace);
                    }
                } else {
                    self.push_toast(w.t(
                        "Session expirée : reconnecte-toi.",
                        "Session expired: sign in again.",
                    ));
                }
            } else if lower.contains("name") {
                self.push_toast(w.t(
                    "Ce pseudo est déjà utilisé sur ce serveur.",
                    "This username is already taken on this server.",
                ));
            } else if lower.contains("invite") {
                self.push_toast(w.t(
                    "Ce serveur nécessite un lien d'invitation.",
                    "This server requires an invite link.",
                ));
            } else if !trimmed.is_empty() {
                self.push_toast(format!(
                    "{} : {trimmed}",
                    w.t("Connexion refusée", "Connection refused")
                ));
            } else {
                self.push_toast(w.t(
                    "Connexion refusée par le serveur.",
                    "Connection refused by server.",
                ));
            }
            // Never keep cached/stale space content visible once the server rejects access.
            // Parked voice-space refusals are evicted directly in `on_parked_event` (where `self.messages`
            // still belongs to the viewed space, so we must not call `clear_active_space_view` here).
            if !self.in_parked_voice_event {
                let refused_url = self.active_server_url.clone();
                self.space_cache.remove(&refused_url);
                self.remove_space_disk_cache(&refused_url);
                self.clear_active_space_view();
            }
        }
        if matches!(state, ConnStatus::Offline | ConnStatus::Connecting)
            && prev == ConnStatus::Online
        {
            self.room_history_pending.clear();
            self.room_history_queue.clear();
            if let Some((ch, id)) = self.around_in_flight.take() {
                if self.pending_jump_msg.is_none() {
                    self.pending_jump_msg = Some((ch, id));
                }
                self.jump_to = None;
            }
            if let Some(r) = self.reboot_notice.as_mut() {
                r.reconnecting = true;
            }
        } else if state == ConnStatus::Online && prev != ConnStatus::Online {
            if let ActiveView::Room { channel_id, .. } = self.active_view.clone() {
                self.ensure_room_history(&channel_id);
            }
        }
        let reboot_done = if state == ConnStatus::Online {
            self.finish_reboot_if_active()
        } else {
            false
        };
        if self.server_voice_here().is_some() {
            if matches!(state, ConnStatus::Offline | ConnStatus::Connecting)
                && prev == ConnStatus::Online
            {
                self.was_offline_in_voice = true;
                // When LiveKit media stays live across a decoupled server restart, keep signaling reconnects silent.
                if self.reboot_notice.is_none() && !self.livekit_connected {
                    self.play_ui_cue("cut");
                }
            } else if state == ConnStatus::Online && self.was_offline_in_voice {
                self.was_offline_in_voice = false;
                if !reboot_done && !self.livekit_connected {
                    self.play_ui_cue("back");
                }
            }
        }
    }

    /// The server left a few seconds ago, most likely for an update: nothing to show yet.
    pub(in crate::ui) fn short_cut(&self) -> bool {
        self.conn_lost_at.is_some_and(|at| at.elapsed() < Duration::from_secs(crate::ui::SHORT_CUT_SECS))
    }

    /// The space greets us on (re)connecting: its whole state taken in, then the room to land on opened.
    pub(in crate::ui) fn on_welcome(
        &mut self,
        server_url: String,
        me: String,
        info: ServerInfo,
        channels: Vec<Channel>,
        categories: Vec<Category>,
        roles: Vec<crate::protocol::Role>,
        members: Vec<Member>,
        emojis: Vec<CustomEmoji>,
        events: Vec<crate::protocol::ServerEvent>,
        upload_token: Option<String>,
        invite: Option<String>,
        staff: bool,
        caps: Option<crate::protocol::PlaceCapabilities>,
        cx: &mut Context<Self>,
    ) {
        // Drop late Welcome frames emitted by a previous server connection before it aborted,
        // so a rapid A -> B -> C switch can never bind B's state or snapshot to C's URL.
        if !self.matches_expected_server(&server_url) {
            return;
        }
        if crate::store::space_slug(&self.http.front_url, &server_url).as_deref() == Some("hub") {
            self.pending_hub_rejoin = false;
        }
        if self.active_server_url.trim().is_empty() {
            self.active_server_url = server_url.clone();
        }
        self.hub_connect_gen = None;
        self.conn_connecting_since = None;
        self.conn_connecting_grace_elapsed = false;
        let me_for_e2ee = me.clone();
        let e2ee_server_url = self.active_server_url.clone();
        self.me = Some(me);
        self.server_is_staff = staff;
        self.server_caps = caps;
        self.room_cfg_saving = None;
        self.member_edit_saving = None;
        self.finish_reboot_if_active();
        let welcome_name = info.name.clone();
        self.server_info = Some(info);
        self.sync_active_space_icon();
        let mut claimed_selfhost_owner = false;
        if self
            .pending_selfhost_admin
            .as_ref()
            .is_some_and(|(u, _)| crate::store::same_server_url(u, &self.active_server_url))
        {
            self.pending_selfhost_admin = None;
            claimed_selfhost_owner = true;
        }
        if self
            .pending_selfhost_added_url
            .as_deref()
            .is_some_and(|u| crate::store::same_server_url(u, &self.active_server_url))
        {
            self.pending_selfhost_added_url = None;
            let w = Words::new(self.store.lang);
            let shown = if welcome_name.trim().is_empty() {
                crate::store::custom_server_host(&self.active_server_url)
            } else {
                welcome_name
            };
            self.push_toast(format!("{}: {shown}", w.t("Serveur ajouté", "Server added")));
        }
        let prev_channels = std::mem::replace(&mut self.channels, channels);
        self.init_place_e2ee_if_needed(&e2ee_server_url, &me_for_e2ee);
        self.pin_encrypted_channels_from_list();
        self.ask_moved_pins(&prev_channels);
        self.categories = categories;
        self.roles = roles;
        self.custom_emojis = emojis;
        self.server_events = events;
        self.rooms_synced = true;
        // Resend offline-queued messages AFTER `init_place_e2ee` and `self.channels` are populated:
        // encrypted-channel entries enqueue inside `NativeE2eeManager::pending_sends` (returning
        // `E2eeSendResult::Handled`) and flush automatically once async MLS keys arrive.
        let valid_channels: HashSet<String> = self.channels.iter().map(|c| c.id.clone()).collect();
        let active_url = self.active_server_url.clone();
        let me_owner = self.me.clone().unwrap_or_default();
        self.outbox.prune_wrong_owner(false, &active_url, &me_owner);
        self.outbox.prune_channels(&active_url, &valid_channels);
        self.server_upload_token = upload_token;
        self.outbox_connection_back(false);
        self.persist_outbox();
        if self.store.account_cookie.is_none() {
            self.open_outbox("guest");
        }
        self.server_invite = invite;
        if self.server_upload_token.is_some() {
            self.refresh_home_feed();
        }
        // Snapshot current voice peers before replacing `self.members` so a server restart
        // without pre-hydrated seats never spams false "joined" cues as peers reconnect.
        let back_in_call = self.server_voice_here().map(str::to_string);
        if let Some(ref ch) = back_in_call {
            self.remember_voice_peers_before_welcome(ch);
        }
        if !self.in_parked_voice_event {
            self.clear_stream_previews();
        }
        self.members.clear();
        for m in members {
            self.members.insert(m.id.clone(), m);
        }
        self.flush_pending_server_scrolls();
        self.reconcile_members_from_friends();
        self.sync_no_clips_peers();
        self.sync_active_profile_to_server();
        // Reconnect invalidates prior per-channel history sync flags so the next server History
        // response replaces any stale/deleted messages instead of merging them back on top.
        for msgs in self.messages.values() {
            for m in msgs {
                self.recent_msg_ids.remove(&m.id);
            }
        }
        self.room_history_synced.clear();
        // An "after" cursor cannot recover edits to older ids missed while offline.
        // Keep cached rows on screen, but reconcile each room on its first visit.
        self.room_synced_at_ms.clear();
        self.room_history_queue.clear();
        self.room_history_pending.clear();
        self.run_pending_space_action(cx);
        if claimed_selfhost_owner && self.can_manage_hosting() {
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Propriété récupérée ! Configure ton serveur.",
                "Ownership claimed! Configure your server.",
            ));
            self.open_server_options(cx);
        }
        self.reconcile_room_after_welcome();
        self.mark_startup_cache_dirty();
        self.show_server_rules_if_due();
        // Back on the server mid-call (its connection dropped, or it restarted): where we are, said again.
        // As `resume`, it never takes the call back from another device of ours that holds it now.
        if let Some(ch) = &back_in_call {
            if self.channels.iter().any(|c| &c.id == ch && c.kind == "voice") {
                self.push_voice_state();
                let _ = self.media_cmd_tx.send(MediaCommand::MlsSignalingReconnected {
                    channel: ch.clone(),
                    is_home: false,
                });
            } else {
                self.leave_voice();
            }
        }
        let unlock_key = self
            .pending_room_key
            .as_ref()
            .is_some_and(|(u, _, _)| crate::store::same_server_url(u, &self.active_server_url))
            .then(|| self.pending_room_key.take())
            .flatten();
        if let Some((_, rid, rk)) = unlock_key {
            self.pending_join_room = Some(rid.clone());
            self.send_server_raw(ClientMessage::RoomUnlock {
                channel: rid,
                key: rk,
            });
        }
        self.land_after_welcome();
        self.auto_join_or_stage_audit_scene(back_in_call.as_deref(), cx);
    }

    /// Opens the server settings or icon picker asked for before connecting, when still fresh and still wanted.
    pub(in crate::ui) fn run_pending_space_action(&mut self, cx: &mut Context<Self>) {
        if let Some((slug, action, at)) = self.pending_space_action.clone() {
            let fresh = Instant::now().saturating_duration_since(at)
                <= std::time::Duration::from_secs(30);
            let in_space_view = matches!(self.active_view, ActiveView::Place | ActiveView::Room { .. });
            if !fresh {
                self.pending_space_action = None;
                if in_space_view {
                    let w = Words::new(self.store.lang);
                    self.push_toast(w.t(
                        "Connexion trop lente : rouvre les paramètres du serveur.",
                        "Connection timed out: reopen server settings.",
                    ));
                }
            } else if !in_space_view {
                self.pending_space_action = None;
            } else if self.current_space_slug().as_deref() == Some(slug.as_str()) {
                self.pending_space_action = None;
                match action {
                    PendingSpaceAction::PickIcon => {
                        if self.place_caps().manage_server {
                            self.upload_server_icon(cx);
                        }
                    }
                    PendingSpaceAction::Settings => {
                        if self.can_open_server_options() {
                            self.open_server_options(cx);
                        }
                    }
                    PendingSpaceAction::Delete => {
                        if self.can_delete_server() {
                            self.open_server_options(cx);
                            self.server_opt_state = Some("delete-armed");
                        }
                    }
                }
            }
        }
        if matches!(self.active_modal, Some(ModalKind::ServerOptions))
            && self.place_caps().view_audit_log
        {
            self.send_server_raw(ClientMessage::Modlog {
                channel: String::new(),
            });
        }
    }

    /// Checks the room opened from the cache before the welcome: peeked again, its history asked, or left if deleted.
    pub(super) fn reconcile_room_after_welcome(&mut self) {
        // Reconcile a room that was pre-opened from the startup or in-memory space cache:
        // run full `peek_room` for a cached server switch (history + read mark + visit timestamp),
        // or fetch authoritative live history otherwise, falling back to lobby/Home if deleted.
        let cached_landing = std::mem::take(&mut self.pending_cached_landing);
        if let ActiveView::Room { channel_id, .. } = self.active_view.clone() {
            if self.channels.iter().any(|c| c.id == channel_id) {
                if cached_landing {
                    self.peek_room(&channel_id);
                } else if let Some(text_ch) = self.text_channel_for_room(&channel_id) {
                    self.sync_room_history(&text_ch);
                }
            } else if let Some(lobby) = self.lobby_room_id() {
                self.peek_room(&lobby);
            } else {
                self.last_room = None;
                self.active_view = ActiveView::Home;
            }
        }
    }

    /// Opens the room a voice join, deep link, resume, lobby or space landing was waiting for, then clears the landing.
    pub(in crate::ui) fn land_after_welcome(&mut self) {
        if let Some(pending) = self.pending_voice_join.take() {
            if let Some(rid) = self.voice_room_for(&pending) {
                self.join_voice(&rid);
            }
        } else if let Some(rid) = self.pending_join_room.take() {
            let target_id = self
                .channels
                .iter()
                .find(|c| (c.kind == "voice" || c.kind == "text") && c.id == rid)
                .or_else(|| {
                    self.channels.iter().find(|c| {
                        c.kind == "voice"
                            && self.text_channel_for_room(&c.id).as_deref() == Some(rid.as_str())
                    })
                })
                .or_else(|| {
                    self.channels
                        .iter()
                        .find(|c| c.kind == "voice" && c.name.eq_ignore_ascii_case(&rid))
                })
                .or_else(|| {
                    self.channels
                        .iter()
                        .find(|c| c.kind == "text" && c.name.eq_ignore_ascii_case(&rid))
                })
                .map(|c| c.id.clone());
            let jump_msg = self
                .pending_jump_msg
                .take()
                .filter(|(r, _)| r == &rid || target_id.as_deref() == Some(r.as_str()))
                .map(|(_, id)| id);
            if let Some(target_id) = target_id {
                // Deep links, notifications, and invite launches open the room in read-only preview (never surprise hot-mic).
                if let Some(mid) = jump_msg.filter(|&id| id > 0) {
                    self.open_message(&target_id, mid);
                } else {
                    self.peek_room(&target_id);
                }
            }
        } else if let Some((rid, mid)) = self.pending_jump_msg.take() {
            let target_id = self
                .channels
                .iter()
                .find(|c| (c.kind == "voice" || c.kind == "text") && c.id == rid)
                .or_else(|| {
                    self.channels.iter().find(|c| {
                        c.kind == "voice"
                            && self.text_channel_for_room(&c.id).as_deref() == Some(rid.as_str())
                    })
                })
                .map(|c| c.id.clone());
            if let Some(target_id) = target_id {
                if mid > 0 {
                    self.open_message(&target_id, mid);
                } else {
                    self.peek_room(&target_id);
                }
            }
        } else if self.resume_pending.is_some() {
            self.pending_space_landing = false;
            self.pending_open_lobby = false;
            self.apply_resume_for_server();
        } else if std::mem::take(&mut self.pending_open_lobby) {
            self.pending_space_landing = false;
            if let Some(lobby) = self.find_lobby_room_id().or_else(|| self.lobby_room_id()) {
                self.peek_room(&lobby);
            }
        } else if std::mem::take(&mut self.pending_space_landing)
            && matches!(self.active_view, ActiveView::Place)
            && self.left_tab == LeftTab::Rooms
        {
            if let Some(first_text) = self.standalone_text_channels().first().cloned() {
                self.peek_room(&first_text.id);
            } else if let Some(lobby) = self.lobby_room_id() {
                self.peek_room(&lobby);
            }
        }
        self.pending_space_landing = false;
    }

    /// Joins the first voice room when auto-join is on, and sets up the screen an audit scene captures.
    pub(super) fn auto_join_or_stage_audit_scene(&mut self, back_in_call: Option<&str>, cx: &mut Context<Self>) {
        let run_voice_copy = self
            .pending_first_voice_copy
            .as_deref()
            .is_some_and(|u| crate::store::same_server_url(u, &self.active_server_url));
        if run_voice_copy {
            self.pending_first_voice_copy = None;
            if back_in_call.is_none() {
                self.join_first_voice_and_copy_link(cx);
            }
        }
        if self.auto_join_voice {
            if let Some(vc) = self.channels.iter().find(|c| c.kind == "voice").cloned()
                && back_in_call.is_none()
            {
                self.join_voice(&vc.id);
            }
            if let Some(sc) = self.audit_scene.as_deref() {
                match sc {
                    "settings-profile" => {
                        self.active_view = ActiveView::Settings;
                        self.scroll_settings_to(SettingsTab::Profile);
                    }
                    "settings-audio" => {
                        self.active_view = ActiveView::Settings;
                        self.scroll_settings_to(SettingsTab::AudioVideo);
                    }
                    "settings-notifications" => {
                        self.active_view = ActiveView::Settings;
                        self.scroll_settings_to(SettingsTab::Notifications);
                    }
                    "settings-appearance" => {
                        self.active_view = ActiveView::Settings;
                        self.scroll_settings_to(SettingsTab::Appearance);
                    }
                    "settings-agent" => {
                        self.active_view = ActiveView::Settings;
                        self.scroll_settings_to(SettingsTab::Agent);
                    }
                    "settings-account" => {
                        self.active_view = ActiveView::Settings;
                        self.scroll_settings_to(SettingsTab::Account);
                    }
                    "status-popover" => {
                        self.open_menu_at("status", menu::MenuKind::Status, point(px(14.), px(676.)), true);
                    }
                    "home" => {
                        self.active_view = ActiveView::Home;
                    }
                    _ => {}
                }
            }
        } else if self.audit_scene.as_deref() == Some("room-peek") {
            if let Some(vc) = self.channels.iter().find(|c| c.kind == "voice").cloned() {
                self.peek_room(&vc.id);
            }
        } else if self.audit_scene.as_deref() == Some("modal-space") {
            self.open_server_options(cx);
        } else if self.audit_scene.as_deref() == Some("feedback") {
            self.retire_feedback_shots();
            let make_shot = |r: u8, g: u8, b: u8| {
                let img = image::RgbaImage::from_fn(320, 180, |x, y| {
                    let vx = ((x as f32 / 320.0) * 60.0) as u8;
                    let vy = ((y as f32 / 180.0) * 40.0) as u8;
                    image::Rgba([r.saturating_add(vx), g.saturating_add(vy), b, 255])
                });
                os_shell::encode_feedback_image(image::DynamicImage::ImageRgba8(img)).ok()
            };
            if let Some((d, im)) = make_shot(24, 24, 52) {
                self.push_feedback_shot(d, im, true);
            }
            if let Some((d, im)) = make_shot(42, 28, 72) {
                self.push_feedback_shot(d, im, false);
            }
            self.feedback_input.update(cx, |s, cx| {
                s.emplace("La capture auto et l'ajout manuel fonctionnent !", cx)
            });
            self.active_modal = Some(ModalKind::Feedback);
        } else if self.audit_scene.as_deref() == Some("toasts") {
            let w = Words::new(self.store.lang);
            self.push_toast_card(
                toast::ToastTone::Success,
                "check",
                w.t("Avis envoyé", "Feedback sent"),
                Some(w.t("Merci, on le lit.", "Thank you, we read every one.").to_string()),
            );
            self.push_toast_card(
                toast::ToastTone::Warn,
                "monitor",
                w.t("Capture d'écran impossible", "Screenshot unavailable"),
                Some(w.t("Ajoute une image ou colle-la avec Ctrl+V.", "Add an image file or paste one with Ctrl+V.").to_string()),
            );
            self.online_toast_seq = self.online_toast_seq.wrapping_add(1);
            self.online_toasts.push(OnlineToast {
                id: self.online_toast_seq,
                friend_id: "audit-friend".into(),
                name: "Heri".into(),
                avatar_id: None,
                status: "online".into(),
                invited: false,
                expires: Instant::now() + Duration::from_secs(60),
            });
            self.update_toast = Some(("883.0.0".into(), Instant::now() + Duration::from_secs(60)));
            self.mic_switch_undo = Some((
                "Default".into(),
                "Shure MV7".into(),
                Instant::now() + Duration::from_secs(60),
            ));
        }
    }
}
