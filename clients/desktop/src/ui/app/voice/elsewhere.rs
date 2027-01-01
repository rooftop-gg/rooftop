//! My voice in another server than the one I look at: its rooms, its people, going back.
use crate::ui::*;

impl RooftopApp {
    /// Snapshot peers already seated in `channel` right before a mid-call `Welcome` replaces `self.members`.
    pub(in crate::ui) fn remember_voice_peers_before_welcome(&mut self, channel: &str) {
        let mut peers: HashSet<String> = self
            .members
            .values()
            .filter(|m| {
                self.me.as_deref() != Some(m.id.as_str())
                    && m.voice.as_ref().map(|v| v.channel.as_str()) == Some(channel)
            })
            .map(|m| m.id.clone())
            .collect();
        for p in &self.live_peers {
            if self.me.as_deref() != Some(p.id.as_str()) {
                peers.insert(p.id.clone());
            }
        }
        if peers.is_empty() {
            self.voice_reconnect_quiet = None;
        } else {
            self.voice_reconnect_quiet = Some(VoiceReconnectQuiet {
                channel: channel.to_string(),
                peers,
                until: Instant::now() + Duration::from_secs(5),
            });
        }
    }

    /// True (once per peer) when `member_id` is re-announcing a seat they already held before a WS reconnect.
    pub(in crate::ui) fn consume_reconnecting_voice_peer(&mut self, channel: &str, member_id: &str) -> bool {
        let now = Instant::now();
        let Some(quiet) = self.voice_reconnect_quiet.as_mut() else {
            return false;
        };
        if now >= quiet.until {
            self.voice_reconnect_quiet = None;
            return false;
        }
        let suppressed = quiet.consume(channel, member_id, now);
        if quiet.peers.is_empty() {
            self.voice_reconnect_quiet = None;
        }
        suppressed
    }

    /// The server voice room we are in, when it is in the space we look at.
    pub fn server_voice_here(&self) -> Option<&str> {
        if self.active_voice_is_home || self.voice_space.is_some() {
            return None;
        }
        self.active_voice_channel.as_deref()
    }

    /// The rooms of the space where we talk: the kept space's while we look at another one.
    pub fn voice_channels(&self) -> &[Channel] {
        match &self.voice_space {
            Some(v) => &v.channels,
            None => &self.channels,
        }
    }

    /// Live duration label (`MM:SS` or `H:MM:SS`) for our active voice room or DM/group call.
    pub fn active_voice_timer_label(&self) -> Option<String> {
        let active = self.active_voice_channel.as_deref()?;
        let now_ms = crate::format::now_epoch_ms();
        let server_ts = if self.active_voice_is_home {
            self.home_call_started_at.get(active).copied()
        } else {
            self.voice_channels()
                .iter()
                .find(|c| c.id == active)
                .and_then(|c| c.voice_started_at)
        };
        let started =
            crate::format::resolve_voice_timer_start(server_ts, self.voice_started_epoch_ms);
        crate::format::format_voice_timer(started, now_ms)
    }

    /// Live duration label for a server voice channel row/header (`None` when unoccupied).
    pub fn room_voice_timer_label(&self, ch: &Channel, occupant_count: usize) -> Option<String> {
        if ch.kind != "voice" || occupant_count == 0 {
            return None;
        }
        let now_ms = crate::format::now_epoch_ms();
        let is_mine = !self.active_voice_is_home
            && self.voice_space.is_none()
            && self.active_voice_channel.as_deref() == Some(ch.id.as_str());
        let local_ts = if is_mine { self.voice_started_epoch_ms } else { None };
        let started = crate::format::resolve_voice_timer_start(ch.voice_started_at, local_ts);
        crate::format::format_voice_timer(started, now_ms)
    }

    /// Live duration label for an active DM or group call.
    pub fn dm_call_timer_label(&self, conv_id: &str) -> Option<String> {
        let now_ms = crate::format::now_epoch_ms();
        let is_mine = self.active_voice_is_home
            && self.active_voice_channel.as_deref() == Some(conv_id);
        let local_ts = if is_mine { self.voice_started_epoch_ms } else { None };
        let server_ts = self.home_call_started_at.get(conv_id).copied();
        let started = crate::format::resolve_voice_timer_start(server_ts, local_ts);
        crate::format::format_voice_timer(started, now_ms)
    }

    /// True when at least one live voice timer is visible in the current UI and needs 1-second ticks.
    pub fn has_visible_voice_timer(&self) -> bool {
        if self.active_voice_channel.is_some() {
            return true;
        }
        if !self.home_call_started_at.is_empty() {
            return true;
        }
        self.channels.iter().any(|c| {
            c.kind == "voice"
                && c.voice_started_at.is_some()
                && self.members.values().any(|m| {
                    m.voice.as_ref().map(|v| v.channel.as_str()) == Some(c.id.as_str())
                })
        })
    }

    /// The people of the space where we talk.
    pub fn voice_members(&self) -> &HashMap<String, Member> {
        match &self.voice_space {
            Some(v) => &v.members,
            None => &self.members,
        }
    }

    /// How the connection of the space where we talk is doing.
    pub fn voice_conn_status(&self) -> ConnStatus {
        match &self.voice_space {
            Some(v) => v.status.unwrap_or(ConnStatus::Connecting),
            None => self.conn_status,
        }
    }

    /// The name of the space where we talk ("Guild"), for "Guild · Général".
    pub fn voice_space_name(&self) -> String {
        match &self.voice_space {
            Some(v) => v.name(),
            None => self
                .server_info
                .as_ref()
                .map(|i| i.name.clone())
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| crate::store::space_label(&self.active_server_url)),
        }
    }

    /// The server call we are in, wherever we look: its space, its room, how we say it.
    pub fn voice_spot(&self) -> Option<VoiceSpot> {
        if self.active_voice_is_home {
            return None;
        }
        let channel = self.active_voice_channel.clone()?;
        let url = match &self.voice_space {
            Some(v) => v.url.clone(),
            None => self.active_server_url.clone(),
        };
        let room = self.active_voice_label().unwrap_or_else(|| channel.clone());
        Some(VoiceSpot {
            url,
            channel,
            label: format!("{} · {room}", self.voice_space_name()),
        })
    }

    /// Who else is in the server call we are in, by name.
    pub fn voice_mates(&self) -> Vec<Member> {
        if self.active_voice_is_home {
            return Vec::new();
        }
        let Some(ch) = self.active_voice_channel.as_deref() else {
            return Vec::new();
        };
        let me = match &self.voice_space {
            Some(v) => v.me.as_deref(),
            None => self.me.as_deref(),
        };
        let mut mates: Vec<Member> = self
            .voice_members()
            .values()
            .filter(|m| Some(m.id.as_str()) != me)
            .filter(|m| m.voice.as_ref().is_some_and(|v| v.channel == ch))
            .cloned()
            .collect();
        mates.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        mates
    }

    /// Back in the call we left with « Rejoindre », for 8 s: in its space, then its room.
    pub fn switch_back_voice(&mut self) {
        let Some((spot, _)) = self.voice_switch_back.take() else {
            return;
        };
        if crate::store::same_server_url(&spot.url, &self.active_server_url) {
            self.join_voice(&spot.channel);
            return;
        }
        self.join_voice_in(&spot.url, PendingVoice::Id(spot.channel));
    }

    /// The voice room of the space we look at that a pending join means.
    pub(in crate::ui) fn voice_room_for(&self, pending: &PendingVoice) -> Option<String> {
        let voice = || self.channels.iter().filter(|c| c.kind == "voice");
        match pending {
            PendingVoice::Id(id) => voice().find(|c| &c.id == id).map(|c| c.id.clone()),
            PendingVoice::Name(name) => voice()
                .find(|c| c.name.eq_ignore_ascii_case(name))
                .map(|c| c.id.clone()),
        }
    }

    /// Enters a voice room of a space, here or in another space (opened first, then joined once it welcomes us).
    pub fn join_voice_in(&mut self, url: &str, pending: PendingVoice) {
        if crate::store::same_server_url(url, &self.active_server_url) && self.conn_status == ConnStatus::Online {
            if let Some(rid) = self.voice_room_for(&pending) {
                self.join_voice(&rid);
            }
            return;
        }
        self.pending_voice_join = Some(pending);
        self.open_space(url.to_string());
    }

    /// Opens the server and previews a voice room without activating the microphone
    /// (used when clicking a notification body or OS notification, never surprise hot-mic).
    pub fn preview_voice_room_in(&mut self, url: &str, room_name: &str) {
        if crate::store::same_server_url(url, &self.active_server_url) && self.conn_status == ConnStatus::Online {
            if let Some(rid) = self.voice_room_for(&PendingVoice::Name(room_name.to_string())) {
                self.peek_room(&rid);
            }
            return;
        }
        self.pending_voice_join = None;
        self.pending_join_room = Some(room_name.to_string());
        self.open_space(url.to_string());
    }

    /// Back in the space where we talk: its kept connection is the one we look at again, with all it said meanwhile.
    /// If the outgoing viewed server is healthy, keep it warm in `warm_spaces` instead of dropping its socket.
    pub fn come_back_to_voice_space(&mut self) {
        let Some(mut kept) = self.voice_space.take() else {
            return;
        };
        self.save_rooms_scroll();
        self.save_members_scroll();
        if self.rooms_synced {
            if let Some(prev_slug) = self.current_space_slug() {
                let u = self.room_unread.values().copied().fold(0u32, u32::saturating_add);
                let m = self.room_mentions.values().copied().fold(0u32, u32::saturating_add);
                self.snapshot_space_unread(&prev_slug, u, m);
            }
            self.save_current_space_snapshot();
        }
        let parked_outgoing = if self.can_park_active_as_warm() {
            self.park_active_space_as_warm_internal(true);
            true
        } else {
            false
        };
        let target_conn_id = kept.conn_id;
        {
            let mut g = self.server_connect_gen.lock();
            next_server_conn_id(&mut g);
            *self.dispatched_conn_id.lock() = target_conn_id;
            let _ = self.net_cmd_tx.send(NetCommand::Unpark);
        }
        // `kept` holds live unread/mention/read maps kept up to date by `on_parked_event` (Message/Reads/Read),
        // and `swap_with` restores `kept.status` into `self.conn_status`.
        if parked_outgoing {
            self.clear_active_space_view();
        }
        kept.swap_with(self);
        self.finish_activated_space();
        self.restore_rooms_scroll();
        self.restore_members_scroll();
    }

    /// True ONLY when the currently viewed server has a live or connecting socket that was ACTUALLY dispatched
    /// onto `net_cmd_tx` under `active_conn_id` (prevents parking ghost entries while `get_pass` is in flight,
    /// or parking an old socket under a forced-reconnect `conn_id`).
    pub(in crate::ui) fn can_park_active_as_warm(&self) -> bool {
        self.active_conn_id != 0
            && *self.dispatched_conn_id.lock() == self.active_conn_id
            && !self.active_server_url.trim().is_empty()
            && matches!(self.conn_status, ConnStatus::Online | ConnStatus::Connecting)
            && self.server_voice_here().is_none()
    }

    /// Moves the currently viewed server into `warm_spaces`, sends `ParkWarm`, and trims LRU overflow.
    /// `reserve_active_slot`: true when an incoming active view will immediately occupy the view slot.
    pub(in crate::ui) fn park_active_space_as_warm_internal(&mut self, reserve_active_slot: bool) {
        if !self.can_park_active_as_warm() {
            return;
        }
        let mut kept = VoiceSpace::default();
        kept.swap_with(self);
        *self.dispatched_conn_id.lock() = 0;
        let conn_id = kept.conn_id;
        let url = kept.url.clone();
        // Drop any stale duplicate entry for the same URL before appending the newer connection.
        while let Some(pos) = self
            .warm_spaces
            .iter()
            .position(|w| w.conn_id == conn_id || crate::store::same_server_url(&w.url, &url))
        {
            let dup = self.warm_spaces.remove(pos);
            if dup.conn_id != conn_id && dup.conn_id != 0 {
                let _ = self.net_cmd_tx.send(NetCommand::DropWarm { conn_id: dup.conn_id });
            }
        }
        self.warm_spaces.push(kept);
        let _ = self.net_cmd_tx.send(NetCommand::ParkWarm { conn_id });
        self.trim_warm_spaces(reserve_active_slot);
    }

    /// Enforces `WARM_SPACE_POOL_MAX` total connected spaces (`active + voice + warm_spaces`), evicting oldest warm entries first.
    pub(in crate::ui) fn trim_warm_spaces(&mut self, has_active: bool) {
        let fixed = usize::from(has_active) + usize::from(self.voice_space.is_some());
        let max_warm = WARM_SPACE_POOL_MAX.saturating_sub(fixed);
        while self.warm_spaces.len() > max_warm {
            let evicted = self.warm_spaces.remove(0);
            self.flush_warm_space_unread_on_drop(&evicted);
            if let Some(k) = SpaceViewCache::key(&evicted.url) {
                self.warm_stale_urls.remove(&k);
            }
            if evicted.conn_id != 0 {
                let _ = self
                    .net_cmd_tx
                    .send(NetCommand::DropWarm { conn_id: evicted.conn_id });
            }
        }
    }

    fn flush_warm_space_unread_on_drop(&mut self, dropped: &VoiceSpace) {
        if let Some(slug) = self.space_slug_for_url(&dropped.url) {
            let u = dropped.room_unread.values().copied().fold(0u32, u32::saturating_add);
            let m = dropped.room_mentions.values().copied().fold(0u32, u32::saturating_add);
            if dropped.status == Some(ConnStatus::Online) && !dropped.channels.is_empty() {
                self.snapshot_space_unread(&slug, u, m);
            } else if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == slug) {
                entry.unread = entry.unread.max(u);
                entry.mentions = entry.mentions.max(m);
            }
        }
    }

    /// Evicts and closes any warm pooled socket matching `url` (leave, delete, remove, refusal, forced reconnect).
    pub(in crate::ui) fn evict_warm_space_by_url(&mut self, url: &str) {
        if url.trim().is_empty() {
            return;
        }
        if let Some(k) = SpaceViewCache::key(url) {
            self.warm_stale_urls.remove(&k);
        }
        let mut idx = 0;
        while idx < self.warm_spaces.len() {
            if crate::store::same_server_url(&self.warm_spaces[idx].url, url) {
                let dropped = self.warm_spaces.remove(idx);
                if dropped.conn_id != 0 {
                    let _ = self
                        .net_cmd_tx
                        .send(NetCommand::DropWarm { conn_id: dropped.conn_id });
                }
            } else {
                idx += 1;
            }
        }
    }

    /// Drops all warm pooled sockets (sign-out / account switch).
    pub(in crate::ui) fn clear_warm_spaces(&mut self) {
        self.warm_stale_urls.clear();
        if !self.warm_spaces.is_empty() {
            self.warm_spaces.clear();
            let _ = self.net_cmd_tx.send(NetCommand::DropAllWarm);
        }
    }

    /// Shared post-activation reconciliation for both `come_back_to_voice_space` and `activate_warm_space`:
    /// restores filtered cached messages, reconciles E2EE/outbox/profile, checks rules, and executes pending landings.
    fn finish_activated_space(&mut self) {
        self.messages.clear();
        self.room_history_synced.clear();
        self.room_synced_id.clear();
        self.room_synced_at_ms.clear();
        self.room_history_queue.clear();
        self.room_history_pending.clear();
        self.room_has_more.clear();
        self.room_newer.clear();
        let active_key = SpaceViewCache::key(&self.active_server_url);
        let was_stale = active_key
            .as_deref()
            .is_some_and(|k| self.warm_stale_urls.remove(k));
        if let Some(cached) = self.space_cache.get(&self.active_server_url) {
            let valid: HashSet<&str> = self.channels.iter().map(|c| c.id.as_str()).collect();
            self.messages = cached
                .messages
                .into_iter()
                .filter(|(cid, _)| valid.contains(cid.as_str()))
                .collect();
            self.room_has_more = cached
                .room_has_more
                .into_iter()
                .filter(|(cid, _)| valid.contains(cid.as_str()))
                .collect();
            if !was_stale {
                self.room_synced_id = cached
                    .room_synced_id
                    .into_iter()
                    .filter(|(cid, _)| valid.contains(cid.as_str()))
                    .collect();
                self.room_synced_at_ms = cached
                    .room_synced_at_ms
                    .into_iter()
                    .filter(|(cid, _)| valid.contains(cid.as_str()))
                    .collect();
            } else {
                self.room_synced_id.clear();
                self.room_synced_at_ms.clear();
            }
        } else {
            self.room_synced_id.clear();
            self.room_synced_at_ms.clear();
        }
        self.rooms_synced = !self.channels.is_empty();
        if let Some(me) = self.me.clone() {
            let url = self.active_server_url.clone();
            self.init_place_e2ee_if_needed(&url, &me);
            if self.conn_status == ConnStatus::Online && self.rooms_synced {
                let valid_channels: HashSet<String> = self.channels.iter().map(|c| c.id.clone()).collect();
                self.outbox.prune_wrong_owner(false, &url, &me);
                self.outbox.prune_channels(&url, &valid_channels);
                self.outbox_connection_back(false);
                self.persist_outbox();
                self.sync_active_profile_to_server();
            }
        }
        self.selected_role_id = None;
        self.role_drafts.clear();
        self.show_server_rules_if_due();
        if matches!(self.active_view, ActiveView::Room { .. }) {
            self.active_view = ActiveView::Place;
        }
        if self.conn_status == ConnStatus::Online && self.rooms_synced {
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
            if self.pending_voice_join.is_some()
                || self.pending_join_room.is_some()
                || self.pending_open_lobby
            {
                self.land_after_welcome();
            }
            let voice_copy_matches = self
                .pending_first_voice_copy
                .as_deref()
                .is_some_and(|u| crate::store::same_server_url(u, &self.active_server_url));
            if self.pending_space_action.is_some() || voice_copy_matches {
                self.pending_warm_post_actions = true;
            }
        }
    }

    /// Pre-warms a first-party hosted server directly inside `warm_spaces` (startup or rail hover)
    /// so clicking it promotes an already-connected socket with zero "Connecting…" delay.
    pub(in crate::ui) fn prewarm_space(&mut self, server_url: String, evict_if_full: bool) {
        let trimmed = server_url.trim();
        if trimmed.is_empty()
            || self.store.ephemeral
            || self.audit_scene.is_some()
            || self.http.current_cookie().is_none()
            || !self.is_place_server(trimmed)
        {
            return;
        }
        if !self.active_server_url.trim().is_empty()
            && crate::store::same_server_url(&self.active_server_url, trimmed)
        {
            return;
        }
        if self
            .voice_space
            .as_ref()
            .is_some_and(|v| crate::store::same_server_url(&v.url, trimmed))
        {
            return;
        }
        if self
            .warm_spaces
            .iter()
            .any(|w| crate::store::same_server_url(&w.url, trimmed))
        {
            return;
        }
        let fixed = usize::from(!self.active_server_url.trim().is_empty())
            + usize::from(self.voice_space.is_some());
        let max_warm = WARM_SPACE_POOL_MAX.saturating_sub(fixed);
        if max_warm == 0 || (!evict_if_full && self.warm_spaces.len() >= max_warm) {
            return;
        }
        let conn_id = {
            let mut g = self.server_connect_gen.lock();
            next_server_conn_id(&mut g)
        };
        let url = trimmed.to_string();
        let name = self.display_name();
        let mut entry = VoiceSpace::default();
        entry.url = url.clone();
        entry.conn_id = conn_id;
        entry.status = Some(ConnStatus::Connecting);
        self.warm_spaces.push(entry);
        let _ = self.net_cmd_tx.send(NetCommand::Prewarm {
            conn_id,
            server_url: url,
            name,
            password: None,
            invite: None,
            account_pass: None,
            use_account_pass: true,
            local_cookie: None,
        });
        self.trim_warm_spaces(!self.active_server_url.trim().is_empty());
    }

    /// Pre-warms the user's joined hosted servers right after Home `Welcome` so switching between
    /// servers on the rail is instant even on the very first click of a session.
    pub(in crate::ui) fn prewarm_startup_spaces(&mut self) {
        if self.store.ephemeral
            || self.audit_scene.is_some()
            || self.http.current_cookie().is_none()
        {
            return;
        }
        let mut visible: Vec<String> = self
            .spaces
            .iter()
            .filter(|s| !(self.store.hub_left && s.slug == "hub"))
            .map(|s| s.slug.clone())
            .collect();
        if !self.store.hub_left && !visible.iter().any(|s| s == "hub") {
            visible.push("hub".to_string());
        }
        let ordered = crate::store::space_rail_slugs(&crate::store::space_rail(
            &visible,
            &self.store.space_order,
            &self.store.space_folders,
        ));
        for slug in ordered {
            if let Some(url) = self.space_url(&slug) {
                self.prewarm_space(url, false);
            }
        }
    }

    /// Instant zero-reconnect switch to a warm pooled server at `idx`, parking the outgoing space cleanly.
    pub(in crate::ui) fn activate_warm_space(&mut self, idx: usize) {
        if idx >= self.warm_spaces.len() {
            return;
        }
        let mut target = self.warm_spaces.remove(idx);
        let target_conn_id = target.conn_id;
        let prev_server = self.active_server_url.clone();

        if self.rooms_synced {
            if let Some(prev_slug) = self.current_space_slug() {
                let u = self.room_unread.values().copied().fold(0u32, u32::saturating_add);
                let m = self.room_mentions.values().copied().fold(0u32, u32::saturating_add);
                self.snapshot_space_unread(&prev_slug, u, m);
            }
            self.save_current_space_snapshot();
        }

        let mut parked_outgoing = false;
        if self.server_voice_here().is_some() {
            let mut kept = VoiceSpace::default();
            kept.swap_with(self);
            *self.dispatched_conn_id.lock() = 0;
            let _ = self.net_cmd_tx.send(NetCommand::Park);
            self.voice_space = Some(kept);
            self.trim_warm_spaces(true);
            parked_outgoing = true;
        } else if self.can_park_active_as_warm() {
            self.park_active_space_as_warm_internal(true);
            parked_outgoing = true;
        }

        {
            let mut g = self.server_connect_gen.lock();
            next_server_conn_id(&mut g);
            *self.dispatched_conn_id.lock() = target_conn_id;
        }
        self.hub_connect_gen = None;
        self.hub_boot_fallback_gen = self.hub_boot_fallback_gen.wrapping_add(1);

        if !parked_outgoing {
            let _ = self.net_cmd_tx.send(NetCommand::DisconnectView);
            if !prev_server.trim().is_empty() {
                self.outbox.connection_lost(false, &prev_server, Instant::now());
            }
        }
        let _ = self.net_cmd_tx.send(NetCommand::ActivateWarm {
            conn_id: target_conn_id,
        });

        self.clear_active_space_view();
        target.swap_with(self);
        self.conn_lost_at = None;
        if self.conn_status == ConnStatus::Connecting {
            self.conn_connecting_since = Some(Instant::now());
            self.conn_connecting_grace_elapsed = false;
            if self.channels.is_empty() {
                let active_url = self.active_server_url.clone();
                let _ = self.restore_space_snapshot(&active_url);
            }
        } else {
            self.conn_connecting_since = None;
            self.conn_connecting_grace_elapsed = false;
        }
        self.finish_activated_space();
    }

    /// Applies background events from an idle warm pooled server strictly in place, without swapping into
    /// active UI state, hijacking modals/views/sounds, or mutating the viewed space's messages.
    pub(in crate::ui) fn on_warm_event(&mut self, idx: usize, evt: NetEvent, cx: &mut Context<Self>) {
        if idx >= self.warm_spaces.len() {
            return;
        }
        let warm_url = self.warm_spaces[idx].url.clone();
        let warm_conn_id = self.warm_spaces[idx].conn_id;
        let warm_slug = self.space_slug_for_url(&warm_url);
        let warm_name = self.warm_spaces[idx].name();

        match evt {
            NetEvent::Status {
                server_url,
                state,
                detail,
            } => {
                if server_url
                    .as_deref()
                    .is_some_and(|u| !crate::store::same_server_url(u, &warm_url))
                {
                    return;
                }
                if state == ConnStatus::Refused {
                    self.warm_spaces.remove(idx);
                    if let Some(k) = SpaceViewCache::key(&warm_url) {
                        self.warm_stale_urls.remove(&k);
                    }
                    if warm_conn_id != 0 {
                        let _ = self
                            .net_cmd_tx
                            .send(NetCommand::DropWarm { conn_id: warm_conn_id });
                    }
                    self.space_cache.remove(&warm_url);
                    self.remove_space_disk_cache(&warm_url);
                    self.outbox.connection_lost(false, &warm_url, Instant::now());
                    // Handle refusal reason cleanly without hijacking active server modals/navigation (P2 #15).
                    let lower = detail.trim().to_ascii_lowercase();
                    let w = Words::new(self.store.lang);
                    if lower.contains("password") {
                        if self.store.clear_custom_server_password(&warm_url) {
                            self.store.save();
                        }
                    } else if lower == "left" && warm_slug.as_deref() == Some("hub") {
                        self.spaces.retain(|s| s.slug != "hub");
                        if !self.store.hub_left {
                            self.store.hub_left = true;
                            self.store.save();
                        }
                    } else if lower.contains("gone") {
                        self.push_toast(format!(
                            "{warm_name} : {}",
                            w.t("Ce serveur a été supprimé.", "This server has been deleted.")
                        ));
                    } else if lower.contains("banned") {
                        self.push_toast(format!(
                            "{warm_name} : {}",
                            w.t("Tu as été banni de ce serveur.", "You were banned from this server.")
                        ));
                    } else if lower.contains("removed") {
                        let intentional = warm_slug.as_deref().is_some_and(|s| {
                            self.leaving_space_slug.as_deref() == Some(s)
                                || (s == "hub" && self.store.hub_left)
                        });
                        if !intentional {
                            self.push_toast(format!(
                                "{warm_name} : {}",
                                w.t("Tu as été exclu de ce serveur.", "You were kicked from this server.")
                            ));
                        }
                    }
                    cx.notify();
                    return;
                }
                let prev_status = self.warm_spaces[idx].status;
                self.warm_spaces[idx].status = Some(state);
                if state == ConnStatus::Offline || (state != ConnStatus::Online && prev_status == Some(ConnStatus::Online)) {
                    // Mark cached message pages stale so post-reconnect live messages never append across a gap (P1 #5).
                    if let Some(key) = SpaceViewCache::key(&warm_url) {
                        self.warm_stale_urls.insert(key.clone());
                        if let Some((_, snap)) = self.space_cache.entries.get_mut(&key) {
                            snap.saved_at_ms = 0;
                            snap.messages.clear();
                            snap.room_has_more.clear();
                            snap.room_synced_id.clear();
                            snap.room_synced_at_ms.clear();
                        }
                    }
                    self.outbox.connection_lost(false, &warm_url, Instant::now());
                }
            }
            NetEvent::Welcome {
                server_url,
                me,
                info,
                channels,
                categories,
                roles,
                members,
                emojis,
                events,
                upload_token,
                invite,
                staff,
                caps,
            } => {
                if !crate::store::same_server_url(&server_url, &warm_url) {
                    return;
                }
                let valid_channels: HashSet<String> = channels.iter().map(|c| c.id.clone()).collect();
                let icon = info.icon.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
                let name = Some(info.name.trim().to_string()).filter(|s| !s.is_empty());
                let access = info.access.clone();
                {
                    let w = &mut self.warm_spaces[idx];
                    w.status = Some(ConnStatus::Online);
                    w.me = Some(me.clone());
                    w.info = Some(info);
                    w.channels = channels;
                    w.categories = categories;
                    w.roles = roles;
                    w.custom_emojis = emojis;
                    w.server_events = events;
                    w.members = members.into_iter().map(|m| (m.id.clone(), m)).collect();
                    w.upload_token = upload_token;
                    w.invite = invite;
                    w.staff = staff;
                    w.caps = caps;
                    w.room_unread.retain(|k, _| valid_channels.contains(k));
                    w.room_mentions.retain(|k, _| valid_channels.contains(k));
                    w.room_reads.retain(|k, _| valid_channels.contains(k));
                    w.room_fresh_id.retain(|k, _| valid_channels.contains(k));
                }
                if let Some(ref slug) = warm_slug {
                    if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == *slug) {
                        entry.icon = icon;
                        if let Some(n) = name {
                            entry.name = n;
                        }
                        if let Some(acc) = access {
                            entry.access = acc;
                        }
                    }
                }
                self.outbox.prune_wrong_owner(false, &warm_url, &me);
                self.outbox.prune_channels(&warm_url, &valid_channels);
                self.persist_outbox();
                cx.notify();
            }
            NetEvent::Info(info) => {
                let icon = info.icon.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
                let name = Some(info.name.trim().to_string()).filter(|s| !s.is_empty());
                self.warm_spaces[idx].info = Some(info);
                if let Some(ref slug) = warm_slug {
                    if let Some(entry) = self.spaces.iter_mut().find(|s| s.slug == *slug) {
                        entry.icon = icon;
                        if let Some(n) = name {
                            entry.name = n;
                        }
                    }
                }
                cx.notify();
            }
            NetEvent::Numbers {
                online,
                members,
                voice,
            } => {
                if let Some(info) = self.warm_spaces[idx].info.as_mut() {
                    (info.online, info.members, info.voice) = (Some(online), Some(members), Some(voice));
                }
            }
            NetEvent::Invite(inv) => {
                self.warm_spaces[idx].invite = Some(inv);
            }
            NetEvent::Staff(staff) => {
                self.warm_spaces[idx].staff = staff;
            }
            NetEvent::Caps(caps) => {
                self.warm_spaces[idx].caps = Some(caps);
            }
            NetEvent::Categories(cats) => {
                self.warm_spaces[idx].categories = cats;
            }
            NetEvent::Roles { server_url, roles } => {
                if crate::store::same_server_url(&server_url, &warm_url) {
                    self.warm_spaces[idx].roles = roles;
                }
            }
            NetEvent::Emojis(emojis) => {
                self.warm_spaces[idx].custom_emojis = emojis;
            }
            NetEvent::Events(events) => {
                self.warm_spaces[idx].server_events = events;
            }
            NetEvent::EventCalendar { .. } | NetEvent::EventReminder { .. } => {}
            NetEvent::Watch { channel, watch } => {
                if let Some(ch) = self.warm_spaces[idx].channels.iter_mut().find(|c| c.id == channel) {
                    ch.watch = watch;
                }
            }
            NetEvent::Radio { channel, radio } => {
                if let Some(ch) = self.warm_spaces[idx].channels.iter_mut().find(|c| c.id == channel) {
                    ch.radio = radio;
                }
            }
            NetEvent::Channels(ch) => {
                let valid: HashSet<String> = ch.iter().map(|c| c.id.clone()).collect();
                {
                    let w = &mut self.warm_spaces[idx];
                    w.channels = ch;
                    w.room_unread.retain(|k, _| valid.contains(k));
                    w.room_mentions.retain(|k, _| valid.contains(k));
                    w.room_reads.retain(|k, _| valid.contains(k));
                    w.room_fresh_id.retain(|k, _| valid.contains(k));
                }
                if self.outbox.prune_channels(&warm_url, &valid) {
                    self.persist_outbox();
                }
                cx.notify();
            }
            NetEvent::Member(m) => {
                if m.left == Some(true) {
                    self.warm_spaces[idx].members.remove(&m.id);
                } else {
                    self.warm_spaces[idx].members.insert(m.id.clone(), m);
                }
            }
            NetEvent::Reads(reads) => {
                let (u, m) = {
                    let w = &mut self.warm_spaces[idx];
                    w.room_reads.clear();
                    w.room_unread.clear();
                    w.room_mentions.clear();
                    for r in reads {
                        w.room_reads.insert(r.channel.clone(), r.up_to);
                        if r.unread > 0 {
                            w.room_unread.insert(r.channel.clone(), r.unread);
                        }
                        if r.tagged > 0 {
                            w.room_mentions.insert(r.channel.clone(), r.tagged);
                        }
                    }
                    (
                        w.room_unread.values().copied().fold(0u32, u32::saturating_add),
                        w.room_mentions.values().copied().fold(0u32, u32::saturating_add),
                    )
                };
                if let Some(ref slug) = warm_slug {
                    self.snapshot_space_unread(slug, u, m);
                }
                cx.notify();
            }
            NetEvent::Read(mark) => {
                let (u, m) = {
                    let w = &mut self.warm_spaces[idx];
                    w.room_reads.insert(mark.channel.clone(), mark.up_to);
                    if mark.unread > 0 {
                        w.room_unread.insert(mark.channel.clone(), mark.unread);
                    } else {
                        w.room_unread.remove(&mark.channel);
                        w.room_fresh_id.remove(&mark.channel);
                    }
                    if mark.tagged > 0 {
                        w.room_mentions.insert(mark.channel.clone(), mark.tagged);
                    } else {
                        w.room_mentions.remove(&mark.channel);
                    }
                    (
                        w.room_unread.values().copied().fold(0u32, u32::saturating_add),
                        w.room_mentions.values().copied().fold(0u32, u32::saturating_add),
                    )
                };
                if let Some(ref slug) = warm_slug {
                    self.snapshot_space_unread(slug, u, m);
                }
                cx.notify();
            }
            NetEvent::Message(msg) => {
                let is_mine = self.warm_spaces[idx].me.as_deref() == Some(msg.author.as_str());
                if is_mine {
                    if let Some(ref nonce) = msg.nonce {
                        if self.outbox.settle(nonce) {
                            self.persist_outbox();
                        }
                    }
                }
                let is_sound = msg.sound.is_some() || msg.heard.is_some();
                let is_sys = msg.event.is_some();
                // Check blocked against the WARM server's members, never the active server's (P2 #16).
                let from_blocked = self.warm_spaces[idx]
                    .members
                    .get(&msg.author)
                    .is_some_and(|m| crate::ui::app::friends::blocking::blocked_as(&self.blocked_users, m).is_some());
                if !is_mine && !is_sound && !is_sys && !from_blocked {
                    // Resolve parent voice room for linked text channels so notify preference matches (P2 #17).
                    let parent_room_id = self.warm_spaces[idx]
                        .channels
                        .iter()
                        .find(|c| {
                            c.id == msg.channel
                                || c.text_id.as_deref() == Some(msg.channel.as_str())
                        })
                        .map(|c| c.id.clone())
                        .unwrap_or_else(|| msg.channel.clone());
                    let is_open_space = self.warm_spaces[idx]
                        .info
                        .as_ref()
                        .and_then(|i| i.open)
                        == Some(true);
                    let default_mode = if is_open_space { "mentions" } else { "all" };
                    let room_mode = self
                        .room_notify_now(&parent_room_id)
                        .or_else(|| self.room_notify_now(&msg.channel))
                        .unwrap_or_else(|| default_mode.to_string());
                    if room_mode != "muted" {
                        let mut my_aliases = self.my_mention_aliases();
                        if let Some(me_id) = self.warm_spaces[idx].me.as_deref() {
                            if let Some(me_m) = self.warm_spaces[idx].members.get(me_id) {
                                if !me_m.name.trim().is_empty() {
                                    my_aliases.push(me_m.name.clone());
                                }
                            }
                        }
                        let mut place_names: Vec<String> = self.warm_spaces[idx]
                            .members
                            .values()
                            .map(|m| m.name.clone())
                            .collect();
                        place_names.extend(my_aliases.iter().cloned());
                        let mentions_me = msg.e2ee.is_none()
                            && line_pings_me_ex(
                                &msg.text,
                                msg.reply.as_ref().filter(|r| r.gone != Some(true)).map(|r| r.author.as_str()),
                                msg.quiet == Some(true),
                                self.warm_spaces[idx].me.as_deref(),
                                &my_aliases,
                                &place_names,
                                !is_open_space,
                            );
                        let alert = room_line_alert_in_room(&room_mode, mentions_me, false);
                        let (u, m) = {
                            let w = &mut self.warm_spaces[idx];
                            w.room_fresh_id.entry(msg.channel.clone()).or_insert(msg.id);
                            if alert.dot || !is_open_space {
                                *w.room_unread.entry(msg.channel.clone()).or_insert(0) += 1;
                            }
                            if alert.mention {
                                *w.room_mentions.entry(msg.channel.clone()).or_insert(0) += 1;
                            }
                            (
                                w.room_unread.values().copied().fold(0u32, u32::saturating_add),
                                w.room_mentions.values().copied().fold(0u32, u32::saturating_add),
                            )
                        };
                        if let Some(ref slug) = warm_slug {
                            self.snapshot_space_unread(slug, u, m);
                        }
                    }
                }
                // Keep cached plaintext channel pages fresh ONLY when not stale from an offline gap (P1 #5 + P2 #21).
                if msg.e2ee.is_none() {
                    if let Some(key) = SpaceViewCache::key(&warm_url) {
                        if !self.warm_stale_urls.contains(&key) {
                            if let Some((_, snap)) = self.space_cache.entries.get_mut(&key) {
                                if let Some(list) = snap.messages.get_mut(&msg.channel) {
                                    if !list.iter().any(|x| x.id == msg.id) {
                                        list.push(msg.clone());
                                        if list.len() > SPACE_CACHE_MAX_MESSAGES {
                                            let excess = list.len() - SPACE_CACHE_MAX_MESSAGES;
                                            list.drain(..excess);
                                            snap.room_has_more.insert(msg.channel.clone(), true);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                cx.notify();
            }
            NetEvent::Edited { channel, message } => {
                if message.e2ee.is_none() {
                    if let Some(key) = SpaceViewCache::key(&warm_url) {
                        if let Some((_, snap)) = self.space_cache.entries.get_mut(&key) {
                            if let Some(list) = snap.messages.get_mut(&channel) {
                                crate::protocol::apply_edited(list, message);
                            }
                        }
                    }
                }
            }
            NetEvent::Unsaid { channel, message } => {
                if let Some(key) = SpaceViewCache::key(&warm_url) {
                    if let Some((_, snap)) = self.space_cache.entries.get_mut(&key) {
                        if let Some(list) = snap.messages.get_mut(&channel) {
                            list.retain(|x| x.id != message);
                        }
                    }
                }
            }
            NetEvent::Reactions {
                channel,
                message,
                reactions,
            } => {
                if let Some(key) = SpaceViewCache::key(&warm_url) {
                    if let Some((_, snap)) = self.space_cache.entries.get_mut(&key) {
                        if let Some(list) = snap.messages.get_mut(&channel) {
                            if let Some(m) = list.iter_mut().find(|x| x.id == message) {
                                m.reactions = Some(reactions);
                            }
                        }
                    }
                }
            }
            NetEvent::SayRefused { nonce, code, wait } => {
                if self.outbox.refuse(&nonce, Some(code), wait) {
                    self.persist_outbox();
                }
            }
            NetEvent::SayTaken(nonce) => {
                if self.outbox.settle(&nonce) {
                    self.persist_outbox();
                }
            }
            _ => {}
        }
    }

    /// Events from the parked space where we keep a live voice call while browsing another space.
    /// Its state (including unread/mention/read maps) is swapped in for call, message, and read events.
    pub(in crate::ui) fn on_parked_event(&mut self, evt: NetEvent, window: &mut Window, cx: &mut Context<Self>) {
        if self.voice_space.is_none() {
            return;
        }
        // Moved to another room: back in that space, then as usual.
        if matches!(evt, NetEvent::Moved { .. }) {
            self.come_back_to_voice_space();
            self.on_net_event(evt, window, cx);
            return;
        }
        let Some(mut kept) = self.voice_space.take() else {
            return;
        };
        kept.swap_with(self);
        self.in_parked_voice_event = true;
        match evt {
            // That space shut its door on us: the call there is over.
            NetEvent::Status {
                ref server_url,
                state: ConnStatus::Refused,
                ..
            } => {
                // `kept.swap_with(self)` above placed the parked space's URL in `self.active_server_url`.
                if server_url
                    .as_deref()
                    .is_none_or(|url| crate::store::same_server_url(url, &self.active_server_url))
                {
                    let parked_url = self.active_server_url.clone();
                    self.space_cache.remove(&parked_url);
                    self.remove_space_disk_cache(&parked_url);
                    self.on_net_event(evt, window, cx);
                    if self.server_voice_here().is_some() {
                        self.leave_voice_with_cue(false);
                    }
                }
            }
            NetEvent::Welcome {
                server_url,
                me,
                info,
                channels,
                categories,
                roles,
                members,
                emojis,
                events,
                upload_token,
                invite,
                staff,
                caps,
            } => if crate::store::same_server_url(&server_url, &self.active_server_url) {
                self.me = Some(me);
                self.server_info = Some(info);
                self.sync_active_space_icon();
                self.channels = channels;
                self.categories = categories;
                self.roles = roles;
                self.custom_emojis = emojis;
                self.server_events = events;
                if let Some(ch) = self.active_voice_channel.clone().filter(|_| !self.active_voice_is_home) {
                    self.remember_voice_peers_before_welcome(&ch);
                }
                self.members = members.into_iter().map(|m| (m.id.clone(), m)).collect();
                self.sync_no_clips_peers();
                self.server_upload_token = upload_token;
                self.server_invite = invite;
                self.server_is_staff = staff;
                self.server_caps = caps;
                // Flush pending room messages queued for this parked voice server on its reconnect Welcome.
                let valid_channels: HashSet<String> = self.channels.iter().map(|c| c.id.clone()).collect();
                let parked_url = self.active_server_url.clone();
                let parked_owner = self.me.clone().unwrap_or_default();
                self.outbox.prune_wrong_owner(false, &parked_url, &parked_owner);
                self.outbox.prune_channels(&parked_url, &valid_channels);
                self.outbox_connection_back(false);
                self.persist_outbox();
                // Back on that space mid-call: where we are, said again, or the call is over if its room is gone.
                if let Some(ch) = self.active_voice_channel.clone().filter(|_| !self.active_voice_is_home) {
                    if self.channels.iter().any(|c| c.id == ch && c.kind == "voice") {
                        self.push_voice_state();
                    } else {
                        self.leave_voice();
                    }
                }
            }
            NetEvent::Categories(cats) => {
                self.categories = cats;
            }
            NetEvent::Roles { server_url, roles } => {
                if crate::store::same_server_url(&server_url, &self.active_server_url) {
                    self.roles = roles;
                }
            }
            NetEvent::Emojis(emojis) => {
                self.custom_emojis = emojis;
            }
            NetEvent::Events(events) => {
                self.server_events = events;
            }
            NetEvent::EventCalendar { .. } | NetEvent::EventReminder { .. } => {}
            NetEvent::Channels(ch) => {
                self.channels = ch;
                let valid_channels: HashSet<String> = self.channels.iter().map(|c| c.id.clone()).collect();
                if self.outbox.prune_channels(&self.active_server_url, &valid_channels) {
                    self.persist_outbox();
                }
                let voice_room = self
                    .active_voice_channel
                    .clone()
                    .filter(|_| !self.active_voice_is_home);
                if should_leave_voice_on_channels(voice_room.as_deref(), &self.channels) {
                    if let Some(vc) = voice_room.as_deref() {
                        self.leave_deleted_voice_room(vc, true, cx);
                    }
                } else if voice_room.is_some()
                    && !self.may_talk_in_current_voice()
                    && !self.audio_shared.muted.swap(true, Ordering::Relaxed)
                {
                    let _ = self.media_cmd_tx.send(MediaCommand::SetMicMuted(true));
                    self.push_voice_state();
                }
            }
            evt @ (NetEvent::Message(_)
            | NetEvent::Reads(_)
            | NetEvent::Read(_)
            | NetEvent::Status { .. }
            | NetEvent::Info(_)
            | NetEvent::Numbers { .. }
            | NetEvent::Invite(_)
            | NetEvent::Member(_)
            | NetEvent::Watch { .. }
            | NetEvent::Radio { .. }
            | NetEvent::MediaPass { .. }
            | NetEvent::Mls { .. }
            | NetEvent::Reactions { .. }
            | NetEvent::Unsaid { .. }
            | NetEvent::Edited { .. }
            | NetEvent::Wizz { .. }
            | NetEvent::Sound { .. }
            | NetEvent::SoundUi { .. }
            | NetEvent::Staff(_)
            | NetEvent::Caps(_)
            | NetEvent::RoomKicked { .. }
            | NetEvent::Sanction { .. }
            | NetEvent::ServerReboot { .. }
            | NetEvent::RoomMuted(_)
            | NetEvent::RoomUnmuted(_)
            | NetEvent::RoomDeafened(_)
            | NetEvent::RoomUndeafened(_)
            | NetEvent::Paused { .. }
            | NetEvent::SayRefused { .. }
            | NetEvent::SayTaken(_)
            | NetEvent::ServerError { .. }) => self.on_net_event(evt, window, cx),
            _ => {}
        }
        self.in_parked_voice_event = false;
        kept.swap_with(self);
        if self.active_voice_channel.is_some() && !self.active_voice_is_home {
            self.voice_space = Some(kept);
        } else {
            // The call ended there: its kept connection goes.
            let _ = self.net_cmd_tx.send(NetCommand::DropVoice);
        }
        self.sync_watch_host();
    }

    /// True when `url` is the hub or one of its spaces (nom.rooftop.gg), the only servers the app connects to.
    pub(in crate::ui) fn is_place_server(&self, url: &str) -> bool {
        crate::store::is_hub_space(url, &self.place_url.lock())
    }
}
