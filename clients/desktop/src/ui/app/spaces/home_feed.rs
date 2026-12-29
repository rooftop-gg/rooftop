//! Multi-server Home Catch-up (« Rattrapage »): fetch across all joined spaces, filter, and jump to any channel or live voice room.
use crate::ui::*;

impl RooftopApp {
    /// Fetch the multi-server Catch-up summary (`GET {front}/api/home/catchup`, fallback to active server).
    pub fn refresh_home_feed(&mut self) {
        if self.catchup_in_flight {
            self.catchup_dirty = true;
            return;
        }
        let has_account = self.http.current_cookie().is_some() && !self.http.front_url.trim().is_empty();
        let requested_server = self.home_feed_server_filter.clone();
        let fallback_slug = self.current_space_slug();
        let allow_fallback = requested_server.is_none()
            || fallback_slug.as_deref() == requested_server.as_deref();
        let fallback_token = if allow_fallback {
            self.server_upload_token.clone()
        } else {
            None
        };
        if !has_account && fallback_token.is_none() {
            return;
        }
        self.catchup_in_flight = true;
        self.catchup_dirty = false;
        let epoch = self.catchup_gen;
        let base = self.active_server_url.clone();
        let http = self.http.clone();
        let tx = self.async_tx.clone();
        self.rt_handle.spawn(async move {
            let res = http
                .fetch_catchup(&base, fallback_token.as_deref(), requested_server.as_deref())
                .await
                .map_err(|e| e.to_string());
            let _ = tx.send(AsyncResult::CatchupLoaded {
                epoch,
                requested_server,
                fallback_slug,
                res,
            });
        });
    }

    /// Ordered list of joined/known servers `(slug, display_name, icon)` for the Home Catch-up server filter pills.
    pub fn home_feed_servers(&self) -> Vec<(String, String, Option<String>)> {
        let mut by_slug: HashMap<String, (String, Option<String>)> = HashMap::new();
        let mut visible_slugs: Vec<String> = Vec::new();
        for sv in &self.catchup_servers {
            if by_slug.contains_key(&sv.slug) {
                continue;
            }
            visible_slugs.push(sv.slug.clone());
            by_slug.insert(sv.slug.clone(), (sv.name.clone(), sv.icon.clone()));
        }
        for sp in &self.spaces {
            if self.space_url(&sp.slug).is_none() || by_slug.contains_key(&sp.slug) {
                continue;
            }
            visible_slugs.push(sp.slug.clone());
            by_slug.insert(sp.slug.clone(), (sp.name.clone(), sp.icon.clone()));
        }
        let ordered = crate::store::space_rail_slugs(&crate::store::space_rail(
            &visible_slugs,
            &self.store.space_order,
            &self.store.space_folders,
        ));
        let cur_slug = self.current_space_slug();
        ordered
            .into_iter()
            .filter_map(|slug| {
                let (name, icon) = by_slug.get(&slug)?;
                let resolved_name = if cur_slug.as_deref() == Some(slug.as_str()) {
                    self.server_info
                        .as_ref()
                        .map(|i| i.name.clone())
                        .filter(|n| !n.trim().is_empty())
                        .unwrap_or_else(|| name.clone())
                } else {
                    name.clone()
                };
                Some((slug, resolved_name, icon.clone()))
            })
            .collect()
    }

    /// Filter the Home Catch-up list to a specific server (`Some(slug)`) or all servers (`None`) and refresh.
    pub fn select_home_feed_server(&mut self, slug: Option<String>) {
        self.home_feed_server_filter = slug;
        if self.home_feed_server_filter.is_some() {
            self.catchup_filter_open = false;
        }
        self.refresh_home_feed();
    }

    pub(in crate::ui) fn toggle_catchup_hidden_server(&mut self, slug: &str) {
        if slug.is_empty() {
            return;
        }
        if let Some(pos) = self.store.catchup_hidden_servers.iter().position(|s| s == slug) {
            self.store.catchup_hidden_servers.remove(pos);
        } else {
            self.store.catchup_hidden_servers.push(slug.to_string());
            self.store.catchup_hidden_servers.sort();
            self.store.catchup_hidden_servers.dedup();
        }
        self.store.save();
    }

    pub(in crate::ui) fn clear_catchup_hidden_servers(&mut self) {
        if self.store.catchup_hidden_servers.is_empty() {
            return;
        }
        self.store.catchup_hidden_servers.clear();
        self.catchup_filter_open = false;
        self.store.save();
    }

    /// Resolve whether `server_slug` targets the currently connected server or requires switching to `Some(url)`.
    fn resolve_catchup_target(&self, server_slug: &str) -> (bool, Option<String>) {
        if server_slug.is_empty() || self.current_space_slug().as_deref() == Some(server_slug) {
            return (true, None);
        }
        if let Some(url) = self.space_url(server_slug) {
            let is_current = crate::store::same_server_url(&self.active_server_url, &url);
            return (is_current, Some(url));
        }
        (!self.active_server_url.trim().is_empty(), None)
    }

    /// Open any text or voice channel referenced in Home Catch-up in read-only chat view, switching server first if needed.
    pub fn open_feed_post_room(&mut self, server_slug: &str, channel_id: &str) {
        self.send_telemetry("ux_feed_action", "open_room".to_string());
        match self.resolve_catchup_target(server_slug) {
            (true, _) => self.peek_room(channel_id),
            (false, Some(url)) => {
                self.open_space(url);
                if self.rooms_synced && self.channels.iter().any(|c| c.id == channel_id) {
                    self.peek_room(channel_id);
                } else {
                    self.pending_join_room = Some(channel_id.to_string());
                }
            }
            (false, None) => {}
        }
    }

    /// Join a live voice room directly from a Home Catch-up row, switching server first if needed.
    pub fn join_catchup_voice(&mut self, server_slug: &str, channel_id: &str) {
        self.send_telemetry("ux_feed_action", "join_voice".to_string());
        match self.resolve_catchup_target(server_slug) {
            (true, _) => self.join_voice(channel_id),
            (false, Some(url)) => {
                self.open_space(url);
                if self.rooms_synced
                    && self
                        .channels
                        .iter()
                        .any(|c| c.id == channel_id && c.kind == "voice")
                {
                    self.join_voice(channel_id);
                } else {
                    self.pending_voice_join = Some(PendingVoice::Id(channel_id.to_string()));
                }
            }
            (false, None) => {}
        }
    }
}
