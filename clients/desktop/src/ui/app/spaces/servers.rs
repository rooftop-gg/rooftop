//! Servers: the rail and its icons, opening, adding, joining, leaving, their links.
use crate::ui::*;

impl RooftopApp {
    /// Resolves and caches a space's custom icon image from `<spaceBase>/files/<icon>`.
    pub fn space_icon_id(&self, slug: &str, icon_id: Option<&str>) -> Option<String> {
        let from_entry = icon_id.map(str::trim).filter(|s| !s.is_empty());
        let from_active = (self.current_space_slug().as_deref() == Some(slug))
            .then(|| self.server_info.as_ref().and_then(|i| i.icon.as_deref()))
            .flatten()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let from_parked = self
            .voice_space
            .as_ref()
            .filter(|v| self.space_slug_for_url(&v.url).as_deref() == Some(slug))
            .and_then(|v| v.info.as_ref())
            .and_then(|i| i.icon.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let from_warm = self
            .warm_spaces
            .iter()
            .find(|w| self.space_slug_for_url(&w.url).as_deref() == Some(slug))
            .and_then(|w| w.info.as_ref())
            .and_then(|i| i.icon.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty());
        from_entry
            .or(from_active)
            .or(from_parked)
            .or(from_warm)
            .filter(|s| s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
            .map(str::to_string)
    }

    pub fn resolve_space_icon(&self, slug: &str, icon_id: Option<&str>) -> Option<Arc<gpui::RenderImage>> {
        let img_id = self.space_icon_id(slug, icon_id)?;
        let base = self.space_url(slug)?;
        let url = format!("{}/files/{img_id}", base.trim_end_matches('/'));
        self.remote_picture(url, true)
    }

    pub(in crate::ui) fn sync_active_space_icon(&mut self) {
        let Some(slug) = self.current_space_slug() else {
            return;
        };
        let (icon, banner, name, access) = match self.server_info.as_ref() {
            Some(i) => (
                i.icon.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                i.banner.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                Some(i.name.trim().to_string()).filter(|s| !s.is_empty()),
                i.access.clone(),
            ),
            None => (None, None, None, None),
        };
        if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == slug) {
            entry.icon = icon.clone();
            entry.banner = banner.clone();
            if let Some(ref n) = name {
                entry.name = n.clone();
            }
            if let Some(acc) = access {
                entry.access = acc;
            }
        }
        if crate::store::is_custom_space_slug(&slug) {
            if let Some(cs) = self.store.custom_servers.iter_mut().find(|s| s.slug() == slug) {
                let mut dirty = false;
                if let Some(ref n) = name {
                    if cs.name != *n {
                        cs.name = n.clone();
                        dirty = true;
                    }
                }
                if cs.icon != icon {
                    cs.icon = icon;
                    dirty = true;
                }
                if cs.banner != banner {
                    cs.banner = banner;
                    dirty = true;
                }
                if dirty {
                    self.store.save();
                }
            }
        }
        let key = self.active_server_url.trim().trim_end_matches('/').to_ascii_lowercase();
        if let Some(info) = self.server_info.clone() {
            if let Some(entry) = self.invite_server_infos.get_mut(&key) {
                entry.info = Some(info);
                entry.fetched_at = Instant::now();
                entry.in_flight = false;
            }
        }
    }

    /// Live authoritative `(unread, mentions)` when a space is currently connected (synced) or parked for voice.
    pub fn live_space_unread(&self, slug: &str) -> Option<(u32, u32)> {
        if self.rooms_synced && self.current_space_slug().as_deref() == Some(slug) {
            let u = self.room_unread.values().copied().fold(0u32, u32::saturating_add);
            let m = self.room_mentions.values().copied().fold(0u32, u32::saturating_add);
            return Some((u, m));
        }
        if let Some(parked) = self.voice_space.as_ref() {
            // `on_parked_event` forwards Message/Reads/Read into `parked` while its socket stays live (and server skips space_activity while connected).
            if parked.status == Some(ConnStatus::Online)
                && !parked.channels.is_empty()
                && self.space_slug_for_url(&parked.url).as_deref() == Some(slug)
            {
                let u = parked.room_unread.values().copied().fold(0u32, u32::saturating_add);
                let m = parked.room_mentions.values().copied().fold(0u32, u32::saturating_add);
                return Some((u, m));
            }
        }
        if let Some(warm) = self.warm_spaces.iter().find(|w| {
            w.status == Some(ConnStatus::Online)
                && !w.channels.is_empty()
                && self.space_slug_for_url(&w.url).as_deref() == Some(slug)
        }) {
            let u = warm.room_unread.values().copied().fold(0u32, u32::saturating_add);
            let m = warm.room_mentions.values().copied().fold(0u32, u32::saturating_add);
            return Some((u, m));
        }
        None
    }

    pub(in crate::ui) fn snapshot_space_unread(&mut self, slug: &str, unread: u32, mentions: u32) {
        if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == slug) {
            entry.unread = unread;
            entry.mentions = mentions;
        }
    }

    /// Reconcile non-active/non-parked space unread & mention counts from freshly fetched Catch-up summaries only.
    pub(in crate::ui) fn sync_spaces_from_catchup(&mut self, fresh_servers: &[crate::account::CatchupServerSummary]) {
        for sv in fresh_servers {
            if self.live_space_unread(&sv.slug).is_some() {
                continue;
            }
            if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == sv.slug) {
                entry.unread = sv.unread;
                entry.mentions = sv.mentions;
            }
        }
    }

    /// Live voice participant count and sample display names for a server on the far-left rail.
    /// Uses live members for active/parked spaces, and combines Catch-up + real-time friend voice presence for others.
    pub fn space_live_voice_info(&self, slug: &str) -> (u32, Vec<String>) {
        if self.rooms_synced && self.current_space_slug().as_deref() == Some(slug) {
            let mut names: Vec<String> = self
                .members
                .values()
                .filter(|m| {
                    m.banned != Some(true)
                        && m.left != Some(true)
                        && m.voice.as_ref().is_some_and(|v| {
                            !self
                                .channels
                                .iter()
                                .any(|c| c.id == v.channel && crate::protocol::is_afk_room(&c.name))
                        })
                })
                .map(|m| m.name.clone())
                .collect();
            names.sort_by_key(|n| n.to_lowercase());
            return (names.len() as u32, names);
        }
        if let Some(parked) = self.voice_space.as_ref() {
            if parked.status == Some(ConnStatus::Online)
                && self.space_slug_for_url(&parked.url).as_deref() == Some(slug)
            {
                let mut names: Vec<String> = parked
                    .members
                    .values()
                    .filter(|m| {
                        m.banned != Some(true)
                            && m.left != Some(true)
                            && m.voice.as_ref().is_some_and(|v| {
                                !parked
                                    .channels
                                    .iter()
                                    .any(|c| c.id == v.channel && crate::protocol::is_afk_room(&c.name))
                            })
                    })
                    .map(|m| m.name.clone())
                    .collect();
                names.sort_by_key(|n| n.to_lowercase());
                return (names.len() as u32, names);
            }
        }
        let catchup_count = self
            .catchup_servers
            .iter()
            .find(|s| s.slug == slug)
            .map(|s| s.live_count)
            .unwrap_or(0);
        let mut names: Vec<String> = Vec::new();
        for it in &self.catchup_items {
            if it.server_slug == slug && it.live_count > 0 {
                for m in &it.live_members {
                    if !names.iter().any(|n| n.eq_ignore_ascii_case(&m.name)) {
                        names.push(m.name.clone());
                    }
                }
            }
        }
        for f in &self.friends {
            if f.room.is_some()
                && f.base
                    .as_deref()
                    .and_then(|b| crate::store::space_slug(&self.http.front_url, b))
                    .as_deref()
                    == Some(slug)
                && !names.iter().any(|n| n.eq_ignore_ascii_case(&f.name))
            {
                names.push(f.name.clone());
            }
        }
        (catchup_count.max(names.len() as u32), names)
    }

    /// True when currently connected to a private/non-open space (e.g. a private guild).
    pub fn in_private_space(&self) -> bool {
        self.server_info.as_ref().is_some_and(|i| i.open != Some(true))
    }

    /// A space's address, from its hosted slug or bookmarked self-hosted `ext:` slug.
    pub fn space_url(&self, slug: &str) -> Option<String> {
        if let Some(cs) = self.store.custom_server_by_slug(slug) {
            return Some(cs.url.clone());
        }
        crate::store::space_base(&self.http.front_url, slug)
    }

    /// Resolves any server URL (hosted space or bookmarked self-hosted server) to its rail slug.
    pub fn space_slug_for_url(&self, url: &str) -> Option<String> {
        crate::store::space_slug(&self.http.front_url, url)
            .or_else(|| self.store.custom_server_by_url(url).map(|s| s.slug()))
    }

    /// Returns the bookmarked self-hosted server entry for a rail slug, if any.
    pub fn custom_server_by_slug(&self, slug: &str) -> Option<&crate::store::SavedCustomServer> {
        self.store.custom_server_by_slug(slug)
    }

    /// The rail slug of the space we look at (`hub`, `guild`, or `ext:<hash>`).
    pub fn current_space_slug(&self) -> Option<String> {
        self.space_slug_for_url(&self.active_server_url)
    }

    /// The rail slug of the space where we talk, when we talk in one.
    pub fn voice_space_slug(&self) -> Option<String> {
        self.voice_spot()
            .and_then(|spot| self.space_slug_for_url(&spot.url))
    }

    /// Looks at another space: the call, if any, goes on (its connection is kept). Its lobby opens once it answers.
    pub fn open_space(&mut self, url: String) {
        self.open_space_inner(url, false);
    }

    /// Explicitly rejoins the shared official Rooftop hub after the user previously left it.
    pub fn open_space_rejoin(&mut self, url: String) {
        if crate::store::space_slug(&self.http.front_url, &url).as_deref() == Some("hub") {
            self.pending_hub_rejoin = true;
            if self.store.hub_left {
                self.store.hub_left = false;
                self.store.save();
            }
        }
        self.open_space_inner(url, true);
    }

    fn open_space_inner(&mut self, url: String, rejoin: bool) {
        if !self
            .pending_room_key
            .as_ref()
            .is_some_and(|(u, _, _)| crate::store::same_server_url(u, &url))
        {
            self.pending_room_key = None;
        }
        if !self
            .pending_first_voice_copy
            .as_deref()
            .is_some_and(|u| crate::store::same_server_url(u, &url))
        {
            self.pending_first_voice_copy = None;
        }
        self.pending_space_action = None;
        // These settings are the server's one leaves.
        if matches!(self.active_modal, Some(ModalKind::ServerOptions)) {
            self.active_modal = None;
        }
        self.inline_video_embed_url = None;
        self.inline_video_embed_view = None;
        self.inline_video_embed_rect.set(None);
        self.leave_settings_if_needed();
        self.left_tab = LeftTab::Rooms;
        // Refused, the connection is not tried again by itself (`net.rs`): the click is a new try.
        if crate::store::same_server_url(&url, &self.active_server_url) && self.conn_status != ConnStatus::Refused {
            if !matches!(self.active_view, ActiveView::Room { .. }) {
                let target = self
                    .last_room
                    .clone()
                    .filter(|id| self.channels.iter().any(|c| &c.id == id))
                    .or_else(|| self.standalone_text_channels().first().map(|c| c.id.clone()))
                    .or_else(|| self.lobby_room_id());
                if let Some(rid) = target {
                    self.peek_room(&rid);
                } else {
                    self.active_view = ActiveView::Place;
                }
            }
            return;
        }
        self.send_telemetry("feat_space_switch", "sidebar".to_string());
        self.detach_chat_scroll_for_navigation();
        self.save_rooms_scroll();
        self.save_members_scroll();
        self.reset_msg_search_for_navigation(true);
        self.pending_space_landing = true;
        self.active_view = ActiveView::Place;
        let name = self.display_name();
        if rejoin {
            self.connect_server_rejoin(url, name);
        } else {
            self.connect_server(url, name, None);
        }
        self.restore_rooms_scroll();
        self.restore_members_scroll();
        // If `connect_server` unparked an already-synced space, call `peek_room` directly.
        // If it restored an in-memory snapshot while reconnecting, land on the room visually on
        // frame 0 without touching unread counts yet; existing `NetEvent::Welcome` (which sends
        // `NetCommand::History` for any pre-opened `ActiveView::Room` or falls back to lobby/Home
        // if deleted) and `NetEvent::Reads` (which marks the visible room read) reconcile live state.
        if (self.rooms_synced || !self.channels.is_empty()) && matches!(self.active_view, ActiveView::Place) {
            let target = if self.pending_open_lobby {
                self.find_lobby_room_id().or_else(|| self.lobby_room_id())
            } else if self.pending_space_landing {
                self.last_room
                    .clone()
                    .filter(|id| self.channels.iter().any(|c| &c.id == id))
                    .or_else(|| self.standalone_text_channels().first().map(|c| c.id.clone()))
                    .or_else(|| self.lobby_room_id())
            } else {
                None
            };
            if let Some(rid) = target {
                self.pending_open_lobby = false;
                self.pending_space_landing = false;
                if self.rooms_synced {
                    self.peek_room(&rid);
                } else {
                    self.pending_cached_landing = true;
                    self.active_view = ActiveView::Room {
                        channel_id: rid.clone(),
                        read_only: true,
                    };
                    self.last_room = Some(rid.clone());
                    self.restore_or_pin_room_chat_scroll(&rid);
                }
            } else if self.rooms_synced {
                self.pending_open_lobby = false;
                self.pending_space_landing = false;
            }
        }
    }

    /// The house in the top bar: the home of faces.
    pub fn go_home(&mut self) {
        self.detach_chat_scroll_for_navigation();
        self.inline_video_embed_url = None;
        self.inline_video_embed_view = None;
        self.inline_video_embed_rect.set(None);
        self.leave_settings_if_needed();
        self.close_menu();
        self.close_msg_search();
        self.pending_cached_landing = false;
        self.active_view = ActiveView::Home;
        self.mark_startup_cache_dirty();
        self.refresh_home_feed();
    }

    /// Opens the full-pane Discover (`/list`) public server directory (directly above Crates in the rail).
    pub fn open_discover(&mut self, cx: &mut Context<Self>) {
        self.detach_chat_scroll_for_navigation();
        self.inline_video_embed_url = None;
        self.inline_video_embed_view = None;
        self.inline_video_embed_rect.set(None);
        self.leave_settings_if_needed();
        self.close_menu();
        self.close_msg_search();
        if matches!(self.active_modal, Some(ModalKind::AddSpace | ModalKind::FirstLaunchChoice)) {
            self.active_modal = None;
        }
        self.pending_cached_landing = false;
        let entering = self.active_view != ActiveView::Discover;
        self.active_view = ActiveView::Discover;
        if entering {
            let handle = self.discover_scroll.clone();
            self.set_scroll_handle_programmatic("discover-page", &handle, 0.0);
            if self.directory.places.is_none() {
                self.directory.places = self.directory.known.clone();
            }
            self.send_telemetry("feat_discover", "discover_open".to_string());
        }
        self.load_directory(cx);
    }

    /// Opens the Loot & Inventory tab (right under Discover in the left rail).
    pub fn open_loot(&mut self) {
        self.detach_chat_scroll_for_navigation();
        self.inline_video_embed_url = None;
        self.inline_video_embed_view = None;
        self.inline_video_embed_rect.set(None);
        self.leave_settings_if_needed();
        self.close_menu();
        self.close_msg_search();
        self.pending_cached_landing = false;
        let entering = self.active_view != ActiveView::Loot;
        self.active_view = ActiveView::Loot;
        let _ = self.home_cmd_tx.send(HomeCommand::InventoryRefresh);
        if entering {
            let handle = self.loot_scroll.clone();
            self.set_scroll_handle_programmatic("loot-page", &handle, 0.0);
            self.send_telemetry("feat_loot", "loot_open".to_string());
        }
    }

    pub fn start_open_loot_crate(
        &mut self,
        crate_item: crate::home::LootCrate,
        cx: &mut Context<Self>,
    ) {
        if matches!(self.loot_phase, LootPhase::Shaking | LootPhase::Cracked) {
            return;
        }
        let w = Words::new(self.store.lang);
        if !self.home_live || self.home_cmd_tx.send(HomeCommand::LootOpen(crate_item.id.clone())).is_err() {
            self.push_toast(w.t(
                "Hors ligne : reconnecte-toi pour ouvrir ton coffre.",
                "Offline: reconnect to open your lootbox.",
            ));
            cx.notify();
            return;
        }
        self.loot_open_seq = self.loot_open_seq.wrapping_add(1);
        let seq = self.loot_open_seq;
        self.loot_revealed_crate = Some(crate_item);
        self.loot_open_confirmed = false;
        self.loot_anim_done = false;
        self.loot_phase = LootPhase::Shaking;
        let handle = self.loot_scroll.clone();
        self.set_scroll_handle_programmatic("loot-page", &handle, 0.0);
        self.play_ui_cue("online");
        cx.notify();

        cx.spawn(async move |this, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(550))
                .await;
            let _ = this.update(cx, |app, cx| {
                if app.loot_open_seq == seq && app.loot_phase == LootPhase::Shaking {
                    app.loot_phase = LootPhase::Cracked;
                    cx.notify();
                }
            });
            cx.background_executor()
                .timer(Duration::from_millis(650))
                .await;
            let _ = this.update(cx, |app, cx| {
                if app.loot_open_seq == seq && app.loot_phase == LootPhase::Cracked {
                    app.loot_anim_done = true;
                    if app.loot_open_confirmed {
                        app.loot_phase = LootPhase::Revealed;
                        app.play_ui_cue("join");
                    }
                    cx.notify();
                }
            });
            cx.background_executor()
                .timer(Duration::from_millis(5500))
                .await;
            let _ = this.update(cx, |app, cx| {
                if app.loot_open_seq == seq
                    && matches!(app.loot_phase, LootPhase::Shaking | LootPhase::Cracked)
                    && !app.loot_open_confirmed
                {
                    let already_opened = app.loot_revealed_crate.as_ref().and_then(|c| {
                        app.inventory
                            .crates
                            .iter()
                            .find(|it| it.id == c.id && it.opened_at.is_some())
                            .cloned()
                    });
                    if let Some(opened_crate) = already_opened {
                        app.loot_revealed_crate = Some(opened_crate);
                        app.loot_open_confirmed = true;
                        app.loot_phase = LootPhase::Revealed;
                        app.play_ui_cue("join");
                    } else {
                        let w = Words::new(app.store.lang);
                        app.loot_phase = LootPhase::Idle;
                        app.loot_revealed_crate = None;
                        app.loot_anim_done = false;
                        app.push_toast(w.t(
                            "Impossible d'ouvrir le coffre pour le moment. Réessaie.",
                            "Could not open this lootbox right now. Please try again.",
                        ));
                    }
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub fn toggle_badge_equipped(&mut self, badge: &str, equipped: bool, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        if !self.home_live
            || self
                .home_cmd_tx
                .send(HomeCommand::BadgeEquip {
                    badge: badge.to_string(),
                    equipped,
                })
                .is_err()
        {
            self.push_toast(w.t(
                "Hors ligne : impossible de mettre à jour ton badge.",
                "Offline: could not update your badge right now.",
            ));
            cx.notify();
            return;
        }
        if let Some(owned) = self.inventory.badges.iter_mut().find(|b| b.id == badge) {
            owned.equipped = equipped;
        }
        cx.notify();
    }

    /// Full-window or modal GPUI layers that cover the viewport and must hide any OS-hosted
    /// WebView (Windows WebView2 / macOS WKWebView).
    pub(in crate::ui) fn has_blocking_webview_overlay(&self, allow_video_viewer_modal: bool) -> bool {
        let blocking_modal = self.active_modal.is_some()
            && !(allow_video_viewer_modal && self.viewing_kind() == Some(ViewKind::Video));
        self.window_hidden_to_tray
            || blocking_modal
            || self.in_dev_menu_open
            || self.out_dev_menu_open
            || self.cam_dev_menu_open
            || self.avatar_crop.is_some()
            || self.switcher_open
            || self.rate_card.is_some()
            || self.startup_update_gate != StartupUpdateGate::Done
    }

    /// True when a floating GPUI popover/menu is open and should dismiss if the user clicks the
    /// live Windows WebView2 surface outside its cutout.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(in crate::ui) fn has_dismissible_webview_popover(&self) -> bool {
        self.inbox_open || self.open_menu.is_some()
    }

    /// Floating GPUI overlay rects in stage-local logical coordinates for Windows `SetWindowRgn`.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(in crate::ui) fn webview_cutouts_for_stage(
        &self,
        stage: gpui::Bounds<gpui::Pixels>,
    ) -> Vec<crate::watch::WebViewCutout> {
        let entries = self.overlay_cutouts.borrow();
        menu::compute_stage_cutouts(stage, &entries)
    }

    /// Closes open floating GPUI popovers/menus after a click on the Windows WebView2 surface
    /// outside their cutouts.
    pub fn dismiss_webview_popovers(&mut self) -> bool {
        let mut changed = false;
        if self.inbox_open {
            self.inbox_open = false;
            changed = true;
        }
        if self.open_menu.is_some() {
            self.close_menu();
            changed = true;
        }
        changed
    }

    /// Watch Together WebView state with active Windows floating-overlay cutouts attached.
    pub fn desired_watch_webview(&self) -> Option<crate::watch::WatchWebViewDesired> {
        let desired = self.watch_host.desired_webview_cloned();
        #[cfg(target_os = "windows")]
        let desired = desired.map(|mut d| {
            if d.visible {
                if let Some(stage) = self.watch_stage_rect.get() {
                    d.cutouts = self.webview_cutouts_for_stage(stage);
                }
                d.dismiss_on_click = self.has_dismissible_webview_popover();
            }
            d
        });
        desired
    }

    /// The link to a space: the full invitation of the one we look at; the plain link of a public one elsewhere.
    /// A private space elsewhere has no link to give until we open it (its key comes with its welcome).
    pub fn copy_space_link(&mut self, slug: &str, cx: &mut Context<Self>) {
        let w = Words::new(self.store.lang);
        let link = if self.current_space_slug().as_deref() == Some(slug) {
            Some(self.server_invite_url())
        } else if let Some(cs) = self.store.custom_server_by_slug(slug) {
            let base = cs.url.trim_end_matches('/');
            let lang = self.store.lang.code();
            Some(match cs.invite.as_deref().filter(|s| !s.is_empty()) {
                Some(k) => format!("{base}/join?lang={lang}#i={k}"),
                None => format!("{base}/join?lang={lang}"),
            })
        } else if self.spaces.iter().any(|e| e.slug == slug && !e.is_public()) {
            None
        } else {
            Some(format!("{}/i/{slug}", self.http.site_url.trim_end_matches('/')))
        };
        match link {
            Some(link) => {
                cx.write_to_clipboard(ClipboardItem::new_string(link));
                self.send_telemetry("ux_invite_funnel", "copied_server".to_string());
                self.play_ui_cue("tick");
                self.push_toast(w.copied());
            }
            None => self.push_toast(w.t(
                "Ouvre ce serveur privé pour copier son lien.",
                "Open this private server to copy its link.",
            )),
        }
    }

    /// Off one's list: a Récent goes from the list; one's own space is left for good (whoever leads it cannot).
    pub fn open_space_settings(&mut self, slug: &str, pick_icon: bool, cx: &mut Context<Self>) {
        let action = if pick_icon {
            PendingSpaceAction::PickIcon
        } else {
            PendingSpaceAction::Settings
        };
        self.open_space_action(slug, action, cx);
    }

    pub fn open_space_delete(&mut self, slug: &str, cx: &mut Context<Self>) {
        self.open_space_action(slug, PendingSpaceAction::Delete, cx);
    }

    fn open_space_action(&mut self, slug: &str, action: PendingSpaceAction, cx: &mut Context<Self>) {
        if self.current_space_slug().as_deref() == Some(slug) && self.rooms_synced {
            match action {
                PendingSpaceAction::PickIcon => self.upload_server_icon(cx),
                PendingSpaceAction::Settings => self.open_server_options(cx),
                PendingSpaceAction::Delete => {
                    self.open_server_options(cx);
                    if self.can_delete_server() {
                        self.server_opt_state = Some("delete-armed");
                        cx.notify();
                    }
                }
            }
            return;
        }
        let Some(url) = self.space_url(slug) else {
            return;
        };
        self.open_space(url);
        if self.current_space_slug().as_deref() == Some(slug) && self.rooms_synced {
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
        } else {
            self.pending_space_action = Some((slug.to_string(), action, Instant::now()));
        }
        cx.notify();
    }

    /// Disconnects the currently viewed space socket and clears its in-memory view without affecting a parked voice call.
    pub(in crate::ui) fn disconnect_viewed_space(&mut self) {
        {
            let mut g = self.server_connect_gen.lock();
            next_server_conn_id(&mut g);
            *self.dispatched_conn_id.lock() = 0;
        }
        self.active_conn_id = 0;
        self.hub_connect_gen = None;
        let prev = std::mem::take(&mut self.active_server_url);
        if !prev.trim().is_empty() {
            self.space_cache.remove(&prev);
            self.remove_space_disk_cache(&prev);
        }
        let _ = self.net_cmd_tx.send(NetCommand::DisconnectView);
        self.conn_status = ConnStatus::Idle;
        self.clear_active_space_view();
    }

    /// Cleanly drops any active, warm, or cached Hub session once Home reports that this account left Hub.
    pub(in crate::ui) fn evict_hub_if_active(&mut self) {
        let hub_url = self.space_url("hub").unwrap_or_else(|| self.place_url.lock().clone());
        if !hub_url.trim().is_empty() {
            self.evict_warm_space_by_url(&hub_url);
            self.space_cache.remove(&hub_url);
            self.remove_space_disk_cache(&hub_url);
        }
        if self.voice_space_slug().as_deref() == Some("hub") {
            self.leave_voice_with_cue(false);
        }
        let viewing_or_hydrated_hub = self.current_space_slug().as_deref() == Some("hub")
            || (self.active_server_url.trim().is_empty()
                && self.hydrated_from_cache
                && (!self.channels.is_empty() || !self.messages.is_empty()));
        if viewing_or_hydrated_hub {
            let viewing_hub = matches!(self.active_view, ActiveView::Place | ActiveView::Room { .. });
            self.disconnect_viewed_space();
            self.mark_startup_cache_dirty();
            if viewing_hub {
                self.go_home();
            }
        }
    }

    /// Removes a bookmarked standalone self-hosted server locally (zero calls to rooftop.gg).
    pub fn remove_custom_server(&mut self, slug: &str) {
        let Some(removed) = self.store.remove_custom_server_by_slug(slug) else {
            return;
        };
        if let Some(cookie) = removed.account_cookie.clone() {
            let (http, url, lang) = (self.http.clone(), removed.url.clone(), self.store.lang.code().to_string());
            self.rt_handle.spawn(async move {
                http.selfhost_sign_out(&url, &cookie, &lang).await;
            });
        }
        if self.voice_space_slug().as_deref() == Some(slug) {
            self.leave_voice();
        }
        let viewing_this = self.current_space_slug().as_deref() == Some(slug)
            || crate::store::same_server_url(&self.active_server_url, &removed.url);
        if viewing_this {
            let in_space = matches!(self.active_view, ActiveView::Place | ActiveView::Room { .. });
            self.disconnect_viewed_space();
            if in_space {
                if self.has_rooftop_account() {
                    self.go_home();
                } else if let Some(next_custom) = self.store.custom_servers.first().cloned() {
                    self.open_space(next_custom.url);
                } else {
                    self.active_view = ActiveView::Door;
                    self.door_step = DoorStep::Email;
                }
            }
        }
        self.evict_warm_space_by_url(&removed.url);
        self.space_cache.remove(&removed.url);
        self.remove_space_disk_cache(&removed.url);
        self.store.space_order.retain(|s| s != slug);
        for f in &mut self.store.space_folders {
            f.slugs.retain(|s| s != slug);
        }
        self.store.space_folders.retain(|f| !f.slugs.is_empty());
        self.store.save();
        let w = Words::new(self.store.lang);
        self.push_toast(w.t("Serveur retiré.", "Server removed."));
    }

    /// Us in one of our spaces: as it shows now, or as we last saw it.
    fn my_member_in(&self, slug: &str) -> Option<&Member> {
        if self.current_space_slug().as_deref() == Some(slug) {
            return self.my_member();
        }
        let url = self.space_url(slug)?;
        if let Some(kept) = self.voice_space.iter().chain(&self.warm_spaces).find(|s| crate::store::same_server_url(&s.url, &url)) {
            return kept.members.get(kept.me.as_deref()?);
        }
        let (_, seen) = self.space_cache.entries.get(&SpaceViewCache::key(&url)?)?;
        seen.members.get(seen.me.as_deref()?)
    }

    /// Whether we are in this space of Rooftop: the shared one until we leave it, the others when they are on our list
    /// or let us in (a public one entered from « Découvrir » is on no list).
    pub fn is_in_space(&self, slug: &str) -> bool {
        self.spaces.iter().any(|s| s.slug == slug)
            || if slug == "hub" { !self.store.hub_left } else { self.my_member_in(slug).is_some() }
    }

    /// Anyone signed in may leave a space they are in, its admins and mods included: all but its owner.
    pub fn can_leave_space(&self, slug: &str) -> bool {
        self.has_rooftop_account()
            && self.is_in_space(slug)
            && !self.spaces.iter().any(|s| s.slug == slug && s.owner == Some(true))
            && !roles::owns(None, self.my_member_in(slug))
    }

    /// Whether leaving this space takes a role away from us (admin or mod).
    pub(in crate::ui) fn has_role_in_space(&self, slug: &str) -> bool {
        roles::leads(None, self.my_member_in(slug))
    }

    /// Asks before leaving a space.
    pub fn ask_leave_space(&mut self, slug: &str, name: &str) {
        self.modal_open_seq = self.modal_open_seq.wrapping_add(1);
        self.active_modal = Some(ModalKind::LeaveSpace { slug: slug.to_string(), name: name.to_string() });
    }

    /// Our list as the account now has it. A server gone from it was left from another device: the connection kept to it is
    /// closed, for it would come back by itself and join again. The one we look at or talk in stays.
    pub(in crate::ui) fn take_spaces(&mut self, list: Vec<SpaceEntry>) {
        let before = std::mem::replace(&mut self.spaces, list);
        for SpaceEntry { slug, .. } in before {
            // The shared one says it apart (`hub_left`).
            if slug == "hub" || self.spaces.iter().any(|s| s.slug == slug) || self.voice_space_slug().as_ref() == Some(&slug) {
                continue;
            }
            let current = self.current_space_slug().as_ref() == Some(&slug);
            if current && !matches!(self.active_view, ActiveView::Home | ActiveView::Discover | ActiveView::Dm { .. } | ActiveView::Loot) {
                continue;
            }
            self.forget_space(&slug);
            if current {
                self.disconnect_viewed_space();
            }
        }
    }

    /// Closes the connection kept to a space, and drops what was kept of it.
    pub(in crate::ui) fn forget_space(&mut self, slug: &str) {
        if let Some(url) = self.space_url(slug) {
            self.evict_warm_space_by_url(&url);
            self.space_cache.remove(&url);
            self.remove_space_disk_cache(&url);
        }
    }

    pub fn leave_space(&mut self, slug: &str) {
        if !self.can_leave_space(slug) {
            return;
        }
        let Some(base) = self.space_url(slug) else {
            return;
        };
        // Leaving the space where we talk ends the call there first.
        if self.voice_space_slug().as_deref() == Some(slug) {
            self.leave_voice();
        }
        self.leaving_space_slug = Some(slug.to_string());
        let http = self.http.clone();
        let auth_epoch = http.current_auth_epoch();
        let tx = self.async_tx.clone();
        let lang = self.store.lang.code().to_string();
        let slug = slug.to_string();
        tokio::spawn(async move {
            let res = http.leave_place(&base, &lang).await.map_err(|e| format!("{e}"));
            let _ = tx.send(AsyncResult::SpaceLeft { slug, auth_epoch, res });
        });
    }

    /// The kept connection of the call is let go, once leaving the call is queued on it.
    pub(in crate::ui) fn drop_voice_space(&mut self) {
        if let Some(kept) = self.voice_space.take() {
            if let Some(slug) = self.space_slug_for_url(&kept.url) {
                let u = kept.room_unread.values().copied().fold(0u32, u32::saturating_add);
                let m = kept.room_mentions.values().copied().fold(0u32, u32::saturating_add);
                if kept.status == Some(ConnStatus::Online) && !kept.channels.is_empty() {
                    self.snapshot_space_unread(&slug, u, m);
                } else if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == slug) {
                    entry.unread = entry.unread.max(u);
                    entry.mentions = entry.mentions.max(m);
                }
                // Who was live there was seen with us in the call: forgotten until the catch-up says it again.
                for sv in self.catchup_servers.iter_mut().filter(|sv| sv.slug == slug) {
                    sv.live_count = 0;
                }
                for it in self.catchup_items.iter_mut().filter(|it| it.server_slug == slug) {
                    it.live_count = 0;
                    it.live_members.clear();
                }
                self.refresh_home_feed();
            }
            let _ = self.net_cmd_tx.send(NetCommand::DropVoice);
        }
    }

    pub fn open_add_space_modal(&mut self, cx: &mut Context<Self>) {
        self.reset_add_server(cx);
        self.active_modal = Some(ModalKind::AddSpace);
        if !self.has_rooftop_account() {
            self.pending_focus = Some(self.space_invite_input.focus_handle(cx));
        }
        cx.notify();
    }

    pub fn submit_create_space(&mut self, cx: &mut Context<Self>) {
        if self.space_creating || !self.has_rooftop_account() {
            return;
        }
        let from_onboarding = matches!(self.active_modal, Some(ModalKind::FirstLaunchChoice));
        let w = Words::new(self.store.lang);
        let name = self.space_name_input.read(cx).as_str().trim().to_string();
        if name.is_empty() {
            self.pending_focus = Some(self.space_name_input.focus_handle(cx));
            self.say_add_server_error(
                AddServerPart::Create,
                w.t("Choisis un nom pour ton serveur.", "Enter a name for your server."),
                cx,
            );
            return;
        }
        self.add_server_error = None;
        self.space_creating = true;
        let private = self.space_private;
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let signout_epoch = self.http.current_signout_epoch();
        let req_gen = self.first_launch_req_gen;
        let tx = self.async_tx.clone();
        cx.notify();
        tokio::spawn(async move {
            let res = http.create_place(&name, private, &lang).await.map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::SpaceCreated {
                signout_epoch,
                req_gen,
                from_onboarding,
                quick_voice: false,
                name,
                res,
            });
        });
    }

    /// Single-gesture first-session voice launcher: opens a server one already leads (unless a
    /// new one was asked for) or creates a private room in 1 click, joins voice, and copies its direct Web invite link.
    pub fn launch_quick_voice_room(&mut self, from_onboarding: bool, always_new: bool, cx: &mut Context<Self>) {
        if self.space_creating || !self.has_rooftop_account() {
            return;
        }
        self.send_telemetry("ux_onboarding_choice", "quick_voice".to_string());
        if !always_new {
            let hub_url = self.place_url.lock().clone();
            let hub_slug = crate::store::space_slug(&self.http.front_url, &hub_url);
            if let Some(owned_url) = self
                .spaces
                .iter()
                .find(|s| {
                    s.owner == Some(true)
                        && !s.slug.is_empty()
                        && s.slug != "hub"
                        && hub_slug.as_deref() != Some(s.slug.as_str())
                })
                .and_then(|s| crate::store::space_base(&self.http.front_url, &s.slug))
            {
                if crate::store::same_server_url(&owned_url, &self.active_server_url)
                    && self.conn_status != ConnStatus::Refused
                    && !self.channels.is_empty()
                {
                    self.join_first_voice_and_copy_link(cx);
                } else {
                    self.pending_first_voice_copy = Some(owned_url.clone());
                    self.open_space(owned_url);
                }
                cx.notify();
                return;
            }
        }
        self.add_server_error = None;
        self.space_creating = true;
        let name = crate::ui::quick_voice_room_name(&self.display_name(), self.store.lang == Lang::Fr);
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let signout_epoch = self.http.current_signout_epoch();
        let req_gen = self.first_launch_req_gen;
        let tx = self.async_tx.clone();
        cx.notify();
        tokio::spawn(async move {
            let res = http.create_place(&name, true, &lang).await.map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::SpaceCreated {
                signout_epoch,
                req_gen,
                from_onboarding,
                quick_voice: true,
                name,
                res,
            });
        });
    }

    /// Joins the first non-AFK voice channel of the active space and copies its direct Web invite link.
    pub(in crate::ui) fn join_first_voice_and_copy_link(&mut self, cx: &mut Context<Self>) {
        if let Some(vc) = self
            .channels
            .iter()
            .find(|c| c.kind == "voice" && !self.is_afk_channel(c))
            .cloned()
        {
            self.join_voice(&vc.id);
            let link = self.room_invite_url(&vc.id);
            if !link.is_empty() {
                cx.write_to_clipboard(gpui::ClipboardItem::new_string(link));
                self.send_telemetry("ux_invite_funnel", "copied_room".to_string());
            }
            let w = Words::new(self.store.lang);
            self.push_toast(w.t(
                "Lien copié : envoie-le à un ami pour parler sur le Web.",
                "Link copied: send it to a friend to talk on the Web.",
            ));
            self.send_telemetry("ux_onboarding_choice", "quick_voice_ready".to_string());
        }
    }

    /// Joins with what was pasted: an invitation to a server of Rooftop, else the address of one run elsewhere.
    pub fn submit_join_space(&mut self, cx: &mut Context<Self>) {
        if self.space_creating {
            return;
        }
        let w = Words::new(self.store.lang);
        let raw = self.space_invite_input.read(cx).as_str().trim().to_string();
        if raw.is_empty() {
            self.pending_focus = Some(self.space_invite_input.focus_handle(cx));
            self.say_add_server_error(
                AddServerPart::Join,
                w.t("Colle un lien d'invitation pour rejoindre.", "Paste an invite link to join."),
                cx,
            );
            return;
        }
        let link = if raw.contains("://") { raw.clone() } else { format!("https://{raw}") };
        let on_rooftop = matches!(
            os_shell::resolve_deep_link(&link, &self.http.front_url),
            Some(os_shell::ResolvedDeepLink::Friend(_))
        ) || matches!(
            os_shell::resolve_deep_link(&link, &self.http.front_url),
            Some(os_shell::ResolvedDeepLink::Server { ref base, .. }) if self.is_place_server(base)
        );
        if !on_rooftop {
            self.find_own_server(&raw, cx);
            return;
        }
        if !self.has_rooftop_account() {
            self.pending_focus = Some(self.space_invite_input.focus_handle(cx));
            self.say_add_server_error(
                AddServerPart::Join,
                w.t(
                    "Connecte-toi sur rooftop.gg pour rejoindre ce serveur, ou saisis l'adresse d'un serveur auto-hébergé.",
                    "Sign in to rooftop.gg to join this hosted server, or enter a self-hosted server URL.",
                ),
                cx,
            );
            return;
        }
        self.space_invite_input.update(cx, |s, cx| s.emplace("", cx));
        self.leave_add_server("joined", cx);
        self.handle_deep_link(&link, cx);
    }
}
