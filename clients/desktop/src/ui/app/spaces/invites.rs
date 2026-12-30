//! Invite links: building, sending and opening them; previews of links in messages.
use crate::ui::*;

impl RooftopApp {
    pub fn place_slug(&self) -> Option<String> {
        let srv = url::Url::parse(&self.active_server_url).ok()?;
        let front = url::Url::parse(&self.http.front_url).ok()?;
        let shost = srv.host_str()?.to_ascii_lowercase();
        let fhost = front.host_str()?.to_ascii_lowercase();
        let domain = fhost.strip_prefix("new.").unwrap_or(&fhost);
        let suffix = format!(".{domain}");
        let sub = shost.strip_suffix(&suffix)?;
        if !sub.is_empty() && !sub.contains('.') {
            Some(sub.to_string())
        } else {
            None
        }
    }

    pub fn server_invite_url(&self) -> String {
        let key = self.server_invite.as_deref().filter(|s| !s.is_empty());
        if let Some(place) = self.place_slug() {
            let site = self.http.site_url.trim_end_matches('/');
            match key {
                Some(k) => format!("{site}/i/{place}#{k}"),
                None => format!("{site}/i/{place}"),
            }
        } else {
            let base = self.active_server_url.trim_end_matches('/');
            let lang = self.store.lang.code();
            match key {
                Some(k) => format!("{base}/join?lang={lang}#i={k}"),
                None => format!("{base}/join?lang={lang}"),
            }
        }
    }

    /// `roomLink(room)`:
    /// emits `https://rooftop.gg/i/<place>#i=<serverKey>&r=<roomId>[&rk=<roomKey>]`.
    pub fn room_invite_url(&self, ch_id: &str) -> String {
        let base_link = self.server_invite_url();
        let rk = self
            .channels
            .iter()
            .find(|c| c.id == ch_id && c.access.as_deref().map_or(c.closed == Some(true), |mode| mode == "key"))
            .and_then(|c| c.invite_code.as_deref())
            .filter(|s| !s.is_empty())
            .map(|k| format!("&rk={k}"))
            .unwrap_or_default();
        if let Some((before, hash)) = base_link.split_once('#') {
            if hash.contains('=') {
                format!("{before}#{hash}&r={ch_id}{rk}")
            } else {
                format!("{before}#i={hash}&r={ch_id}{rk}")
            }
        } else {
            format!("{base_link}#r={ch_id}{rk}")
        }
    }

    /// Send an Electron-formatted channel or server invite in a DM (`Viens dans <room>, sur <server> : <url>`).
    pub fn send_room_invite_dm(&mut self, friend_id: &str, room_id: Option<&str>) {
        let server_name = self
            .server_info
            .as_ref()
            .map(|i| i.name.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Rooftop");
        let text = if let Some(cid) = room_id {
            let url = self.room_invite_url(cid);
            let room_name = self
                .channels
                .iter()
                .find(|c| c.id == cid)
                .map(|c| c.name.as_str())
                .unwrap_or("Vocal");
            match self.store.lang {
                Lang::Fr => format!("Viens dans {room_name}, sur {server_name} : {url}"),
                Lang::En => format!("Come to {room_name}, on {server_name}: {url}"),
            }
        } else {
            let url = self.server_invite_url();
            match self.store.lang {
                Lang::Fr => format!("Viens sur {server_name} : {url}"),
                Lang::En => format!("Come to {server_name}: {url}"),
            }
        };
        self.queue_say(true, friend_id, &text, None, false, None);
        self.invited_cooldowns.insert(
            friend_id.to_string(),
            Instant::now() + Duration::from_millis(2200),
        );
        self.play_ui_cue("tick");
    }

    pub fn is_friend_recently_invited(&self, friend_id: &str) -> bool {
        self.invited_cooldowns
            .get(friend_id)
            .is_some_and(|exp| *exp > Instant::now())
    }

    pub fn handle_deep_link(&mut self, raw: &str, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let Some(resolved) = os_shell::resolve_deep_link(raw, &self.http.front_url) else {
            return;
        };
        match resolved {
            os_shell::ResolvedDeepLink::Friend(pseudo) => {
                self.first_launch_from_link = true;
                self.send_telemetry("ux_invite_funnel", "opened".to_string());
                // Wait until Home WS is both connected and synced (`HomeEvent::Welcome` replays it)
                // so cold-start or mid-reconnect links never fire onto a disconnected socket or
                // miss existing friends/requests.
                if !self.home_synced || !self.home_live {
                    self.pending_deep_link = Some(raw.to_string());
                    if self.store.account_cookie.is_none() {
                        self.push_toast(w.t(
                            "Connecte-toi pour ajouter cet ami.",
                            "Sign in to add this friend.",
                        ));
                    } else {
                        self.push_toast(w.t(
                            "Connexion en cours… Ouverture du profil dès que prêt.",
                            "Connecting… Opening profile as soon as ready.",
                        ));
                    }
                    cx.notify();
                    return;
                }
                self.open_friend_link(&pseudo, false, cx);
            }
            os_shell::ResolvedDeepLink::Server {
                base,
                invite,
                admin,
                room,
                room_key,
            } => {
                if !self.is_place_server(&base) {
                    self.open_selfhost_deep_link(base, invite, admin, room, room_key, cx);
                    return;
                }
                if invite.is_some()
                    || room.is_some()
                    || !crate::store::same_server_url(&base, &self.place_url.lock())
                {
                    self.first_launch_from_link = true;
                    self.invite_funnel_server = Some(base.clone());
                    self.invite_funnel_voice = Some(base.clone());
                    self.send_telemetry("ux_invite_funnel", "opened".to_string());
                }
                if self.active_view == ActiveView::Door && self.store.account_cookie.is_none() {
                    self.active_server_url = base.clone();
                    if let (Some(rid), Some(rk)) = (&room, &room_key) {
                        self.pending_room_key = Some((base.clone(), rid.clone(), rk.clone()));
                    }
                    self.pending_join_room = room;
                    self.push_toast(w.t(
                        "Connecte-toi pour rejoindre ce salon.",
                        "Sign in to join this server.",
                    ));
                    cx.notify();
                    return;
                }
                // A parked call already has a connection. No new Welcome will arrive to open this link.
                if room.is_some() && self.voice_space.as_ref().is_some_and(|s| crate::store::same_server_url(&s.url, &base)) {
                    self.come_back_to_voice_space();
                }
                let same_server = self.conn_status == ConnStatus::Online
                    && self
                        .active_server_url
                        .trim_end_matches('/')
                        .eq_ignore_ascii_case(base.trim_end_matches('/'));
                if same_server {
                    if let Some(rid) = room {
                        if self.channels.iter().any(|c| c.id == rid && matches!(c.kind.as_str(), "voice" | "text")) {
                            if self.server_voice_here() == Some(rid.as_str()) {
                                self.open_active_voice_room();
                            } else {
                                // Deep links always open in read-only preview (never surprise hot-mic on launch).
                                self.peek_room(&rid);
                            }
                        } else if let Some(rk) = room_key {
                            self.pending_join_room = Some(rid.clone());
                            self.send_server_raw(ClientMessage::RoomUnlock {
                                channel: rid,
                                key: rk,
                            });
                        } else {
                            self.push_toast(w.t("Ce salon n'existe plus", "This room no longer exists"));
                        }
                    } else {
                        self.active_view = ActiveView::Place;
                    }
                } else {
                    if let (Some(rid), Some(rk)) = (&room, &room_key) {
                        self.pending_room_key = Some((base.clone(), rid.clone(), rk.clone()));
                    }
                    self.pending_join_room = room;
                    self.active_view = ActiveView::Place;
                    let name = self.display_name();
                    self.connect_server_with_invite(base, name, invite, None);
                    self.push_toast(w.t("Connexion au salon…", "Joining room…"));
                }
            }
        }
        cx.notify();
    }

    /// Resolve a friend profile link once Home WS is live & synced.
    ///
    /// External OS deep links (`direct_from_card == false`) NEVER auto-accept an incoming friend
    /// request or auto-send a friend request to a stranger without user confirmation (prevents
    /// link-click CSRF): they open own profile, open an existing friend's DM, or open the Friends
    /// sidebar pre-filled so the user explicitly confirms. Clicking an explicit in-app "Add" or
    /// "Accept" card (`direct_from_card == true`) performs the labelled action directly.
    pub fn open_friend_link(&mut self, pseudo: &str, direct_from_card: bool, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let needle = pseudo.trim().to_lowercase();
        if needle.is_empty() {
            return;
        }
        let my_handle = self.account_handle();
        if !my_handle.is_empty() && my_handle.to_lowercase() == needle {
            self.open_settings(SettingsTab::Profile);
            return;
        }
        if let Some(friend) = self
            .friends
            .iter()
            .find(|f| f.name.to_lowercase() == needle)
            .cloned()
        {
            self.open_dm(&friend.id);
            return;
        }
        if let Some(ask) = self
            .friend_asks
            .iter()
            .find(|f| f.name.to_lowercase() == needle)
            .cloned()
        {
            if direct_from_card {
                self.accept_friend(&ask.id);
                self.push_toast(format!(
                    "{} @{}",
                    w.t("Demande acceptée :", "Request accepted:"),
                    ask.name
                ));
            } else {
                self.leave_settings_if_needed();
                self.left_tab = LeftTab::Friends;
                self.push_toast(format!(
                    "{} @{}",
                    w.t("Demande d'ami en attente :", "Pending friend request:"),
                    ask.name
                ));
            }
            return;
        }
        if self
            .friend_asked
            .iter()
            .any(|f| f.name.to_lowercase() == needle)
        {
            self.push_toast(format!(
                "{} @{pseudo}",
                w.t("Demande déjà envoyée à", "Request already sent to")
            ));
            return;
        }
        if direct_from_card {
            self.add_friend_by_name(pseudo);
        } else {
            self.leave_settings_if_needed();
            self.left_tab = LeftTab::Friends;
            self.add_friend_open = true;
            let p = pseudo.to_string();
            self.friend_add_input.update(cx, |s, cx| {
                s.emplace(&p, cx);
                s.select_document(cx);
            });
            self.pending_focus = Some(self.friend_add_input.focus_handle(cx));
        }
    }

    pub fn copy_room_invite_link(&mut self, cx: &mut Context<Self>) {
        let (link, detail) = if let Some(ch) = self.server_voice_here().map(str::to_string) {
            (self.room_invite_url(&ch), "copied_room")
        } else {
            (self.server_invite_url(), "copied_server")
        };
        cx.write_to_clipboard(ClipboardItem::new_string(link));
        self.send_telemetry("ux_invite_funnel", detail.to_string());
        self.play_ui_cue("tick");
        self.push_toast(Words::new(self.store.lang).copied());
    }

    /// Origin to use for server-side auxiliary helpers (`/api/preview`, `/api/gifs`).
    /// Routes to the active standalone self-hosted server when viewing one (or when running
    /// self-host-only without a Rooftop cloud account) so self-hosted URLs and searches never
    /// leak to `front_url`.
    pub(in crate::ui) fn active_service_origin(&self) -> String {
        let active = self.active_server_url.trim().trim_end_matches('/');
        let on_cloud_home = matches!(self.active_view, ActiveView::Home | ActiveView::Dm { .. })
            && self.store.account_cookie.is_some();
        if !active.is_empty() && !self.is_place_server(active) && !on_cloud_home {
            active.to_string()
        } else {
            self.http.front_url.clone()
        }
    }

    /// Whether the server a GIF search goes to has any to offer: without, no GIF button nor tab, in a room or a conversation.
    /// The front did not answer: a server of its own speaks for it. Nobody did: no button that would find nothing.
    pub(in crate::ui) fn gifs_available(&self) -> bool {
        let here = self.server_info.as_ref().map(|i| i.gifs);
        if self.active_service_origin() != self.http.front_url {
            return here.unwrap_or(false);
        }
        let of_the_front = crate::store::same_server_url(&self.active_server_url, &self.http.front_url)
            || self.is_place_server(&self.active_server_url);
        self.front_gifs_available.or(here.filter(|_| of_the_front)).unwrap_or(false)
    }

    pub fn ensure_link_preview(&mut self, url: String) {
        if let Some(existing) = self.link_previews.get(&url) {
            if existing.is_some() {
                return;
            }
            let retry_ready = self
                .link_preview_failed_at
                .get(&url)
                .is_some_and(|at| at.elapsed() >= Duration::from_secs(30));
            if !retry_ready {
                return;
            }
        }
        self.link_preview_failed_at.remove(&url);
        self.link_previews.insert(url.clone(), None);
        let http = self.http.clone();
        let service_origin = self.active_service_origin();
        let tx = self.async_tx.clone();
        tokio::spawn(async move {
            let preview = http.link_preview_on(&service_origin, &url).await.ok().flatten();
            let _ = tx.send(AsyncResult::LinkPreviewLoaded { url, preview });
        });
    }

    /// True only when `base` belongs to the active server or Rooftop's own hosted front/spaces domain.
    /// Prevents unsolicited requests (and IP/read-timing leaks) to attacker-chosen third-party hosts.
    pub fn is_trusted_invite_base(&self, base: &str) -> bool {
        let trimmed = base.trim().trim_end_matches('/');
        if trimmed.is_empty() || !crate::assets::is_safe_remote_media_url(trimmed) {
            return false;
        }
        crate::store::same_server_url(trimmed, &self.active_server_url)
            || crate::store::same_server_url(trimmed, &self.http.front_url)
            || crate::store::space_slug(&self.http.front_url, trimmed).is_some()
    }

    pub fn ensure_invite_server_info(&mut self, base: &str) {
        let trimmed = base.trim().trim_end_matches('/');
        if !self.is_trusted_invite_base(trimmed) {
            return;
        }
        let key = trimmed.to_ascii_lowercase();
        let now = Instant::now();
        if let Some(entry) = self.invite_server_infos.get(&key) {
            if entry.in_flight {
                return;
            }
            let ttl = if entry.info.is_some() {
                std::time::Duration::from_secs(300)
            } else {
                // Retry transient failures after a cooldown instead of sticking on `None` forever.
                std::time::Duration::from_secs(30)
            };
            if now.saturating_duration_since(entry.fetched_at) < ttl {
                return;
            }
        } else if self.invite_server_infos.len() >= 64 {
            // Evict only the oldest settled entry older than 15s to prevent per-frame thrashing.
            let evict = self
                .invite_server_infos
                .iter()
                .filter(|(_, e)| !e.in_flight && now.saturating_duration_since(e.fetched_at) >= std::time::Duration::from_secs(15))
                .min_by_key(|(_, e)| e.fetched_at)
                .map(|(k, _)| k.clone());
            match evict {
                Some(old_key) => {
                    self.invite_server_infos.remove(&old_key);
                }
                None => return,
            }
        }
        let prev_info = self.invite_server_infos.get(&key).and_then(|e| e.info.clone());
        self.invite_server_infos.insert(
            key.clone(),
            InviteInfoCacheEntry {
                info: prev_info,
                fetched_at: now,
                in_flight: true,
            },
        );
        let http = self.http.clone();
        let tx = self.async_tx.clone();
        let url = trimmed.to_string();
        self.rt_handle.spawn(async move {
            let info = http.fetch_invite_server_info(&url).await;
            let _ = tx.send(AsyncResult::InviteServerInfoLoaded { key, info });
        });
    }
}
