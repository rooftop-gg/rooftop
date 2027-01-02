//! Friends and groups as they change: oneself, profiles, a person, a group, who types, where friends are.
use super::*;

impl RooftopApp {
    /// Applies our status, mood and avatar as set on another device.
    pub(super) fn on_home_self_state(&mut self, status: Option<String>, mood: Option<String>, mood_emoji: Option<String>, mood_until: Option<u64>, avatar: Option<Option<String>>, cx: &mut Context<Self>) {
        if let Some(st) = status {
            self.store.status = PresenceStatus::from_str(&st);
            self.sync_self_presence_to_members();
        }
        self.store.mood = mood.unwrap_or_default();
        self.store.mood_emoji = mood_emoji.unwrap_or_default();
        self.store.mood_until = mood_until;
        if let Some(av) = avatar {
            self.my_avatar = av;
            self.carry_photo();
        }
        let mo_val = self.store.mood.clone();
        let me_val = self.store.mood_emoji.clone();
        self.mood_input.update(cx, |s, cx| s.emplace(&mo_val, cx));
        self.mood_emoji_input.update(cx, |s, cx| s.emplace(&me_val, cx));
        self.store.save();
    }

    /// Applies our profiles and the default one's banner color.
    pub(super) fn on_home_profiles(&mut self, profiles: Vec<crate::profiles::Profile>) {
        self.profiles = profiles;
        if let Some(def) = self.profiles.iter().find(|p| p.is_default_profile()) {
            if let Some(code) = crate::profiles::parse_hex(&def.color) {
                let next_banner = crate::theme::BannerAmbiance(code);
                if self.store.banner != next_banner {
                    self.store.banner = next_banner;
                    self.store.save();
                }
            }
        }
        self.sync_active_profile_to_server();
    }

    /// Updates a friend or friend request, and announces who came online, joined voice, asked or accepted.
    pub(super) fn on_home_person(&mut self, role: String, person: FriendPerson) {
        let _ = self.resolve_avatar(person.avatar.as_deref(), true, &person.name);
        let mut came_online: Option<(String, String, Option<String>, String)> = None;
        let mut went_offline_id: Option<String> = None;
        let mut left_voice_id: Option<String> = None;
        let mut joined_voice: Option<(
            String,
            String,
            Option<String>,
            bool,
            Option<String>,
            Option<String>,
            Option<String>,
        )> = None;
        let mut friend_voice_changed = false;
        let mut new_ask_name: Option<String> = None;
        let mut accepted_name: Option<String> = None;
        if role == "friend" {
            self.dm_requests.retain(|r| r.from != person.id);
        }
        let friend_for_sync = (role == "friend").then(|| person.clone());
        {
            if role == "friend" {
                self.friend_asks.retain(|p| p.id != person.id);
                if self.friend_asked.iter().any(|p| p.id == person.id) {
                    self.friend_asked.retain(|p| p.id != person.id);
                    accepted_name = Some(person.name.clone());
                }
            }
            let target_vec = match role.as_str() {
                "ask" => &mut self.friend_asks,
                "asked" => &mut self.friend_asked,
                _ => &mut self.friends,
            };
            if let Some(existing) = target_vec.iter_mut().find(|p| p.id == person.id) {
                if role == "friend" {
                    if !existing.online && person.online {
                        came_online = Some((
                            person.id.clone(),
                            person.name.clone(),
                            person.avatar.clone(),
                            person.status.clone().unwrap_or_else(|| "online".to_string()),
                        ));
                    } else if existing.online && !person.online {
                        went_offline_id = Some(person.id.clone());
                    }
                    if existing.room != person.room || existing.base != person.base {
                        friend_voice_changed = true;
                        let prev_r = existing.room.clone();
                        let next_r = person.room.clone();
                        if next_r.as_deref().is_some_and(|r| !r.trim().is_empty()) {
                            let shown = crate::ui::friend_shown_name(&person).to_string();
                            joined_voice = Some((
                                person.id.clone(),
                                shown,
                                person.avatar.clone(),
                                person.official,
                                prev_r,
                                next_r,
                                person.base.clone(),
                            ));
                        } else if prev_r.as_deref().is_some_and(|r| !r.trim().is_empty()) {
                            left_voice_id = Some(person.id.clone());
                        }
                    }
                }
                *existing = person;
            } else {
                if role == "ask" {
                    new_ask_name = Some(person.name.clone());
                }
                target_vec.push(person);
            }
        }
        if let Some(ref f) = friend_for_sync {
            self.sync_friend_presence_to_members(f);
        }
        if let Some(off_id) = went_offline_id {
            self.online_toasts.retain(|o| o.friend_id != off_id);
            self.friend_voice_toasts.retain(|o| o.friend_id != off_id);
        }
        if let Some(lv_id) = left_voice_id {
            self.friend_voice_toasts.retain(|o| o.friend_id != lv_id);
        }
        if friend_voice_changed {
            self.refresh_home_feed();
        }
        let w = Words::new(self.store.lang);
        if let Some((fid, name, avatar_id, is_official, prev_room, next_room, base)) = joined_voice {
            let now_v = Instant::now();
            let space_url = base
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| self.place_url.lock().clone());
            if should_announce_friend_voice(
                self.store.notify.friend_voice,
                self.effective_alert_status(),
                self.active_view == ActiveView::Door,
                self.active_voice_channel.is_some(),
                is_official,
                self.is_dm_muted(&fid),
                prev_room.as_deref(),
                next_room.as_deref(),
                Some(space_url.as_str()),
                now_v,
                self.friend_voice_last_told,
                self.home_reconnect_quiet_until,
            ) {
                if let Some(room_name) = next_room.map(|r| r.trim().to_string()).filter(|r| !r.is_empty()) {
                    self.friend_voice_last_told = Some(now_v);
                    self.send_telemetry("feat_friend_voice_notify", "shown".to_string());
                    let body = format!("{} · {room_name}", w.t("Est en vocal", "In voice"));
                    if self.store.notify.in_app_toasts {
                        self.friend_voice_toasts.clear();
                        self.friend_voice_toast_seq = self.friend_voice_toast_seq.wrapping_add(1);
                        self.friend_voice_toasts.push(FriendVoiceToast {
                            id: self.friend_voice_toast_seq,
                            friend_id: fid.clone(),
                            name: name.clone(),
                            avatar_id: avatar_id.clone(),
                            room_name: room_name.clone(),
                            space_url: space_url.clone(),
                            expires: now_v + Duration::from_secs(10),
                        });
                    }
                    if should_fire_desktop_notify(
                        self.store.notify_desktop,
                        &self.store.notify,
                        self.effective_alert_status(),
                        self.last_window_focused,
                        self.store.notify.friend_voice,
                    ) {
                        let avatar_path =
                            self.notif_avatar_path(avatar_id.as_deref(), true, None, &name);
                        os_shell::notify_desktop_with_opts(
                            &name,
                            &body,
                            Some((false, format!("voice:{room_name}"))),
                            os_shell::DesktopNotifyOpts {
                                urgency: os_shell::DesktopNotifyUrgency::Normal,
                                category: os_shell::DesktopNotifyCategory::Friend,
                                suppress_os_sound: self.store.notify.suppress_os_sound,
                                replace_tag: Some(format!("friendvoice:{fid}")),
                                space_url: Some(space_url),
                                open_label: Some(w.t("Voir le salon", "View room").to_string()),
                                avatar_path,
                        msg_id: None,
                            },
                        );
                    }
                }
            }
        }
        if let Some((fid, name, avatar_id, status)) = came_online {
            let now_on = Instant::now();
            if should_announce_friend_online(
                now_on,
                self.friend_online_told.get(&fid).copied(),
                self.home_reconnect_quiet_until,
                Duration::from_secs(60),
            )
                && self.active_view != ActiveView::Door
                && self.effective_alert_status() != PresenceStatus::Busy
            {
                self.friend_online_told.insert(fid.clone(), now_on);
                let allow_on = self
                    .last_online_cue_at
                    .map(|t| t.elapsed() >= Duration::from_secs(4))
                    .unwrap_or(true);
                let cue_played = if allow_on {
                    self.last_online_cue_at = Some(now_on);
                    self.play_ui_cue_cat("online", SoundCategory::Online)
                } else {
                    false
                };
                if self.store.notify.in_app_toasts && self.store.notify.friends {
                    // Toast card: replace older for same friend, cap 2, 6500ms.
                    self.online_toasts.retain(|o| o.friend_id != fid);
                    while self.online_toasts.len() >= 2 {
                        self.online_toasts.remove(0);
                    }
                    self.online_toast_seq = self.online_toast_seq.wrapping_add(1);
                    let already_invited = self.is_friend_recently_invited(&fid);
                    self.online_toasts.push(OnlineToast {
                        id: self.online_toast_seq,
                        friend_id: fid.clone(),
                        name: name.clone(),
                        avatar_id,
                        status,
                        invited: already_invited,
                        expires: now_on + Duration::from_millis(6500),
                    });
                }
                if should_fire_desktop_notify(
                    self.store.notify_desktop,
                    &self.store.notify,
                    self.effective_alert_status(),
                    self.last_window_focused,
                    self.store.notify.friends,
                ) {
                    let f_av = self
                        .friends
                        .iter()
                        .find(|f| f.id == fid)
                        .and_then(|f| f.avatar.clone());
                    let avatar_path =
                        self.notif_avatar_path(f_av.as_deref(), true, None, &name);
                    os_shell::notify_desktop_with_opts(
                        &name,
                        w.t("Vient de se connecter", "Just came online"),
                        Some((true, fid.clone())),
                        os_shell::DesktopNotifyOpts {
                            urgency: os_shell::DesktopNotifyUrgency::Normal,
                            category: os_shell::DesktopNotifyCategory::Friend,
                            suppress_os_sound: self.store.notify.suppress_os_sound
                                && cue_played,
                            replace_tag: Some(format!("online:{fid}")),
                            space_url: None,
                            open_label: Some(w.t("Ouvrir", "Open").to_string()),
                            avatar_path,
                        msg_id: None,
                        },
                    );
                }
            }
        }
        if let Some(name) = new_ask_name {
            let cue_played = self.play_ui_cue_cat("message", SoundCategory::Dm);
            if should_fire_desktop_notify(
                self.store.notify_desktop,
                &self.store.notify,
                self.effective_alert_status(),
                self.last_window_focused,
                self.store.notify.friend_requests,
            ) {
                let avatar_path = self.notif_avatar_path(None, true, None, &name);
                self.queue_user_attention(false);
                os_shell::notify_desktop_with_opts(
                    &name,
                    w.t("veut t'ajouter en ami", "sent a friend request"),
                    Some((true, String::new())),
                    os_shell::DesktopNotifyOpts {
                        urgency: os_shell::DesktopNotifyUrgency::Normal,
                        category: os_shell::DesktopNotifyCategory::Friend,
                        suppress_os_sound: self.store.notify.suppress_os_sound
                            && cue_played,
                        replace_tag: Some(format!("friend-ask:{name}")),
                        space_url: None,
                        open_label: Some(w.t("Ouvrir", "Open").to_string()),
                        avatar_path,
                        msg_id: None,
                    },
                );
            }
        }
        if let Some(name) = accepted_name {
            let cue_played = self.play_ui_cue_cat("message", SoundCategory::Dm);
            if should_fire_desktop_notify(
                self.store.notify_desktop,
                &self.store.notify,
                self.effective_alert_status(),
                self.last_window_focused,
                self.store.notify.friend_requests,
            ) {
                let avatar_path = self.notif_avatar_path(None, true, None, &name);
                self.queue_user_attention(false);
                let accepted_target = self
                    .friends
                    .iter()
                    .find(|f| f.name.eq_ignore_ascii_case(&name))
                    .map(|f| (true, f.id.clone()))
                    .unwrap_or_else(|| (true, String::new()));
                os_shell::notify_desktop_with_opts(
                    &name,
                    w.t("a accepté ta demande d'ami", "accepted your friend request"),
                    Some(accepted_target),
                    os_shell::DesktopNotifyOpts {
                        urgency: os_shell::DesktopNotifyUrgency::Normal,
                        category: os_shell::DesktopNotifyCategory::Friend,
                        suppress_os_sound: self.store.notify.suppress_os_sound
                            && cue_played,
                        replace_tag: Some(format!("friend-ok:{name}")),
                        space_url: None,
                        open_label: Some(w.t("Ouvrir", "Open").to_string()),
                        avatar_path,
                        msg_id: None,
                    },
                );
            }
        }
    }

    /// Drops a friend no longer one, closing their conversation and call.
    pub(super) fn on_home_gone(&mut self, id: String, cx: &mut Context<Self>) {
        self.dm_requests.retain(|r| r.from != id || r.mode.as_deref() == Some("history"));
        self.friends.retain(|p| p.id != id);
        self.friend_asks.retain(|p| p.id != id);
        self.friend_asked.retain(|p| p.id != id);
        self.online_toasts.retain(|o| o.friend_id != id);
        self.friend_voice_toasts.retain(|o| o.friend_id != id);
        // Preserve client-side `dm_e2ee_enabled` pin & persisted watermark: an unsigned
        // server `gone` event MUST NOT clear E2EE anti-downgrade pins.
        self.dm_e2ee_local_disabled.remove(&id);
        if self.last_dm.as_deref() == Some(id.as_str()) {
            self.last_dm = None;
        }
        if matches!(&self.active_view, ActiveView::Dm { with } if with == &id) {
            self.left_tab = LeftTab::Friends;
            self.active_view = ActiveView::Place;
        }
        if self.active_voice_is_home
            && self.active_voice_channel.as_deref() == Some(id.as_str())
        {
            self.leave_voice_with_cue(false);
            self.play_ui_cue("cut");
            self.sync_overlay(cx);
        }
        self.mark_startup_cache_dirty();
    }

    /// Adds or updates a group DM, opening it when asked.
    pub(super) fn on_home_group(&mut self, group: DmGroup, open: bool) {
        let gid = group.id.clone();
        if let Some(slot) = self.dm_groups.iter_mut().find(|g| g.id == gid) {
            *slot = group;
        } else {
            self.dm_groups.push(group);
        }
        if open {
            self.open_dm(&gid);
        }
    }

    /// Drops a group DM we left or were removed from, closing its conversation and call.
    pub(super) fn on_home_group_left(&mut self, id: String, kicked: bool, cx: &mut Context<Self>) {
        self.dm_groups.retain(|g| g.id != id);
        self.dm_notes.remove(&id);
        // Preserve client-side `dm_e2ee_enabled` pin & persisted watermark on `group_left`.
        self.dm_e2ee_local_disabled.remove(&id);
        self.home_calls.remove(&id);
        self.home_call_no_clips.remove(&id);
        self.home_call_recorders.remove(&id);
        self.home_call_started_at.remove(&id);
        if self.group_renaming.as_deref() == Some(id.as_str()) {
            self.group_renaming = None;
        }
        if self.last_dm.as_deref() == Some(id.as_str()) {
            self.last_dm = None;
        }
        if matches!(&self.active_view, ActiveView::Dm { with } if with == &id) {
            self.left_tab = LeftTab::Friends;
            self.active_view = ActiveView::Place;
        }
        if self.active_voice_is_home
            && self.active_voice_channel.as_deref() == Some(id.as_str())
        {
            self.leave_voice_with_cue(false);
            self.play_ui_cue("cut");
            self.sync_overlay(cx);
        }
        if kicked {
            let w = Words::new(self.store.lang);
            self.push_toast(
                w.t("Tu as été retiré du groupe.", "You were removed from the group.")
                    .to_string(),
            );
        }
    }

    /// Updates another space's unread and mention counts.
    pub(super) fn on_home_space_activity(&mut self, base: String, slug: String, room_id: String, unread: u32, mentions: u32) {
        let in_space_view = matches!(self.active_view, ActiveView::Room { .. } | ActiveView::Place)
            && self.left_tab == LeftTab::Rooms;
        let on_active = self.conn_status == ConnStatus::Online
            && in_space_view
            && crate::store::same_server_url(&base, &self.active_server_url);
        // Keep background space counts in memory even while server-muted so rail badges recover
        // immediately on unmute or timed snooze expiry (`rail.rs` hides them while muted).
        let muted = !room_id.is_empty() && self.room_notify_now(&room_id).as_deref() == Some("muted");
        // Keep the active space entry intact here: `render_space_rail` hides its pill while active,
        // `live_space_unread` supplies live counts, and `server/home/home.ts` + `mark_all_rooms_read` sync it.
        if !on_active && !muted {
            if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == slug) {
                entry.unread = unread;
                entry.mentions = mentions;
            }
            if let Some(sv) = self.catchup_servers.iter_mut().find(|s| s.slug == slug) {
                sv.unread = unread;
                sv.mentions = mentions;
            }
            if self.active_view == ActiveView::Home {
                self.refresh_home_feed();
            }
        }
    }

    /// Shows who is typing in a DM for 4 seconds.
    pub(super) fn on_home_typing(&mut self, with: String, from: String) {
        if self.home_me.as_deref() != Some(from.as_str()) {
            let who = self.home_person_name(&from);
            self.typing_peers
                .entry(with)
                .or_default()
                .insert(who, Instant::now() + Duration::from_secs(4));
        }
    }
}
