//! Connecting: the account, the home and a server, switching servers with their cached view, a server's reboot.
use crate::ui::*;

impl RooftopApp {
    pub(in crate::ui) fn bootstrap_account_session(&self) {
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        let start_epoch = http.current_auth_epoch();
        tokio::spawn(async move {
            let mut backoff_secs: u64 = 1;
            let mut consecutive_fails: u32 = 0;
            loop {
                if http.current_cookie().is_none() || http.current_auth_epoch() != start_epoch {
                    return;
                }
                match http.get_account(&lang).await {
                    Ok(info) => {
                        crate::diag::log(format!(
                            "account bootstrap ok signed_in={} name={:?}",
                            info.signed_in, info.name
                        ));
                        let _ = tx.send(AsyncResult::AccountLoaded(info));
                        return;
                    }
                    Err(err) => {
                        crate::diag::log(format!(
                            "account bootstrap failed err='{err:#}' retry={backoff_secs}s"
                        ));
                        consecutive_fails = consecutive_fails.saturating_add(1);
                        if consecutive_fails == 2 {
                            http.report_error_async(
                                "account_bootstrap",
                                format!("err={err:#}"),
                            );
                        }
                        if http.current_cookie().is_none() || http.current_auth_epoch() != start_epoch {
                            return;
                        }
                        tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
                        backoff_secs = (backoff_secs * 2).min(15);
                    }
                }
            }
        });
    }

    pub(in crate::ui) fn connect_home_and_hub(&mut self) {
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let home_tx = self.home_cmd_tx.clone();
        let fallback_server = self.place_url.lock().clone();
        let place_url = self.place_url.clone();
        let async_tx = self.async_tx.clone();
        let account = self.account_tx();
        let active_is_hub = !self.active_server_url.trim().is_empty()
            && crate::store::space_slug(&self.http.front_url, &self.active_server_url).as_deref()
                == Some("hub");
        let resumed_target = (!self.active_server_url.trim().is_empty()
            && (!active_is_hub || self.resume_pending.is_some()))
            .then(|| self.active_server_url.clone());
        let hub_fallback_gen = if resumed_target.is_none() && !self.store.hub_left {
            self.hub_boot_fallback_gen = self.hub_boot_fallback_gen.wrapping_add(1);
            Some(self.hub_boot_fallback_gen)
        } else {
            self.hub_boot_fallback_gen = self.hub_boot_fallback_gen.wrapping_add(1);
            None
        };

        tokio::spawn(async move {
            let front = http.front_url.clone();
            // Fetch the home session pass and discover the main hub URL in parallel to shave
            // one full sequential HTTP round-trip off every cold launch.
            let (home_pass_res, front_info_res) =
                tokio::join!(http.get_pass(&front, &lang), http.front_info());
            let hub = match front_info_res {
                Ok(fi) => {
                    let _ = async_tx.send(AsyncResult::FrontServices { translate: fi.translate, gifs: fi.gifs });
                    fi.main.unwrap_or(fallback_server)
                }
                Err(err) => {
                    crate::diag::log(format!(
                        "connect_home_and_hub: front_info failed ({err:#}); using fallback {fallback_server}"
                    ));
                    // Autonomous bounded backoff retry so a transient cold-boot timeout never leaves
                    // translation/GIF capabilities off even when Home stays connected without reconnecting.
                    let retry_http = http.clone();
                    let retry_tx = async_tx.clone();
                    tokio::spawn(async move {
                        for delay_secs in [5u64, 15, 45] {
                            tokio::time::sleep(Duration::from_secs(delay_secs)).await;
                            if let Ok(fi) = retry_http.front_info().await {
                                let _ = retry_tx.send(AsyncResult::FrontServices {
                                    translate: fi.translate,
                                    gifs: fi.gifs,
                                });
                                return;
                            }
                        }
                    });
                    fallback_server
                }
            };
            // Store the authoritative hub URL BEFORE connecting Home so `on_home_welcome` always sees it,
            // and wait briefly for `welcome.hub_left` before auto-connecting to Hub so leaving on another device sticks.
            *place_url.lock() = hub;
            let home_pass = match home_pass_res {
                Ok(p) => Some(p),
                Err(err) => {
                    crate::diag::log(format!(
                        "connect_home_and_hub: initial home get_pass failed ({err:#}); home task will retry"
                    ));
                    None
                }
            };
            if !account.still_signed_in() {
                return;
            }
            let _ = home_tx.send(HomeCommand::Connect {
                front_url: front,
                pass: home_pass,
            });
            // Bounded fallback: if Home WS is down/unreachable while Hub is reachable, still connect Hub after 3 s.
            if let Some(fallback_gen) = hub_fallback_gen {
                tokio::time::sleep(Duration::from_secs(3)).await;
                let _ = async_tx.send(AsyncResult::HubBootFallback(fallback_gen));
            }
        });
        // An update restart (or a link opened at the door) already put us on a server: that one is
        // connected directly without spawning a competing hub handshake first.
        if let Some(ours) = resumed_target {
            let name = self.display_name();
            self.connect_server(ours, name, None);
        }
    }

    /// Retries `/api/info` once Home reconnects if startup discovery failed transiently, so
    /// translation and GIF capabilities never stay stuck off for the rest of the session.
    pub(in crate::ui) fn ensure_front_services(&mut self) {
        if self.front_gifs_available.is_some() {
            return;
        }
        if self
            .front_info_fetching_at
            .is_some_and(|at| at.elapsed() < Duration::from_secs(5))
        {
            return;
        }
        self.front_info_fetching_at = Some(Instant::now());
        let http = self.http.clone();
        let async_tx = self.async_tx.clone();
        tokio::spawn(async move {
            if let Ok(fi) = http.front_info().await {
                let _ = async_tx.send(AsyncResult::FrontServices {
                    translate: fi.translate,
                    gifs: fi.gifs,
                });
            }
        });
    }

    pub fn connect_server(&mut self, server_url: String, name: String, account_pass: Option<String>) {
        self.connect_server_with_options(server_url, name, None, None, None, account_pass, false);
    }

    /// Explicit user-initiated rejoin to the shared hub (`rejoin: true` one-shot on `hello`).
    pub(in crate::ui) fn connect_server_rejoin(&mut self, server_url: String, name: String) {
        self.pending_hub_rejoin = true;
        self.connect_server_with_options(server_url, name, None, None, None, None, true);
    }

    pub fn connect_server_with_invite(
        &mut self,
        server_url: String,
        name: String,
        invite: Option<String>,
        account_pass: Option<String>,
    ) {
        let is_hub = crate::store::space_slug(&self.http.front_url, &server_url).as_deref() == Some("hub");
        if is_hub {
            self.pending_hub_rejoin = true;
            if self.store.hub_left {
                self.store.hub_left = false;
                self.store.save();
            }
        }
        self.connect_server_with_options(server_url, name, invite, None, None, account_pass, is_hub);
    }

    pub(in crate::ui) fn matches_expected_server(&self, url: &str) -> bool {
        if !self.active_server_url.trim().is_empty() {
            return crate::store::same_server_url(url, &self.active_server_url);
        }
        // Only when `active_server_url` is empty (cold launch or after sign-out/re-login) and
        // `connect_home_and_hub` is the active pending handshake, accept its resolved `place_url`.
        let hub_url = self.place_url.lock().clone();
        !self.in_parked_voice_event
            && self.hub_connect_gen == Some(*self.server_connect_gen.lock())
            && !hub_url.trim().is_empty()
            && crate::store::same_server_url(url, &hub_url)
    }

    pub(in crate::ui) fn save_current_space_snapshot(&mut self) {
        if !self.rooms_synced || self.channels.is_empty() || self.active_server_url.trim().is_empty() {
            return;
        }
        let now_ms = unix_now_ms();
        let pri = self
            .last_room
            .as_deref()
            .and_then(|r| self.text_channel_for_room(r))
            .or_else(|| self.last_room.clone());
        let snap = CachedSpace {
            me: self.me.clone(),
            saved_at_ms: now_ms,
            info: self.server_info.clone(),
            channels: self.channels.clone(),
            categories: self.categories.clone(),
            roles: self.roles.clone(),
            custom_emojis: self.custom_emojis.clone(),
            server_events: self.server_events.clone(),
            members: self.members.clone(),
            last_room: self.last_room.clone(),
            messages: self.messages.clone(),
            room_has_more: self.room_has_more.clone(),
            room_synced_id: self.room_synced_id.clone(),
            room_synced_at_ms: self.room_synced_at_ms.clone(),
            room_unread: self.room_unread.clone(),
            room_mentions: self.room_mentions.clone(),
            room_fresh_id: self.room_fresh_id.clone(),
            room_reads: self.room_reads.clone(),
        };
        let url = self.active_server_url.clone();
        self.space_cache.insert(&url, snap, pri.as_deref());
        // Persist the outgoing space to v2 disk cache off the UI thread so cold restarts and
        // offline server switches always have the latest state even before the periodic flush runs.
        if !self.store.ephemeral && self.audit_scene.is_none() {
            if let Some(cookie) = self.store.account_cookie.as_deref() {
                if let Some(mut disk) = self.build_space_disk_cache(cookie, now_ms) {
                    let cache_gen = crate::startup_cache::current_generation();
                    self.rt_handle.spawn_blocking(move || {
                        disk.save_if_generation(cache_gen);
                    });
                }
            }
        }
    }

    pub(in crate::ui) fn clear_active_space_view(&mut self) {
        self.me = None;
        self.last_room = None;
        self.pending_cached_landing = false;
        if matches!(self.active_view, ActiveView::Room { .. }) {
            self.active_view = ActiveView::Place;
        }
        self.channels.clear();
        self.categories.clear();
        self.roles.clear();
        self.selected_role_id = None;
        self.role_drafts.clear();
        self.pending_role_assign = None;
        self.custom_emojis.clear();
        self.server_events.clear();
        self.events_calendar_urls = None;
        self.clear_stream_previews();
        self.members.clear();
        self.messages.clear();
        self.rooms_synced = false;
        self.room_history_synced.clear();
        self.room_synced_id.clear();
        self.room_synced_at_ms.clear();
        self.room_history_queue.clear();
        self.room_history_pending.clear();
        self.room_has_more.clear();
        self.room_newer.clear();
        self.server_info = None;
        // The next address is set before its welcome: the token of the server we leave must not go there.
        self.server_upload_token = None;
        self.server_invite = None;
        self.server_is_staff = false;
        self.server_caps = None;
        self.reset_hosting_panel();
        self.room_cfg_saving = None;
        self.member_edit_saving = None;
        self.room_unread.clear();
        self.room_mentions.clear();
        self.room_fresh_id.clear();
        self.room_reads.clear();
        self.manual_unread_channel = None;
    }

    pub(in crate::ui) fn restore_space_snapshot(&mut self, url: &str) -> bool {
        if let Some(snap) = self.space_cache.get(url) {
            if !snap.channels.is_empty() {
                self.apply_cached_space_snapshot(snap, url);
                return true;
            }
        }
        // Off-UI-thread disk cache fallback: never block the GPUI frame reading/parsing disk cache on tap.
        if !self.store.ephemeral && self.audit_scene.is_none() {
            if let Some(cookie) = self.store.account_cookie.clone() {
                let target_url = url.to_string();
                let conn_id = self.active_conn_id;
                let tx = self.account_tx();
                self.rt_handle.spawn_blocking(move || {
                    if !tx.still_signed_in() {
                        return;
                    }
                    if let Some(disk) = crate::startup_cache::load_space(&cookie, &target_url, unix_now_ms()) {
                        if !disk.channels.is_empty() {
                            let snap = CachedSpace::from_disk(disk);
                            let _ = tx.send(AsyncResult::SpaceDiskCacheLoaded {
                                url: target_url,
                                conn_id,
                                snap: Box::new(snap),
                            });
                        }
                    }
                });
            }
        }
        false
    }

    /// Background-prewarms up to 6 recent spaces from disk into RAM `space_cache` so server switches
    /// hit RAM on Frame 0 with zero UI-thread disk I/O.
    pub(in crate::ui) fn prewarm_space_disk_caches(&mut self, urls: Vec<String>) {
        if self.store.ephemeral || self.audit_scene.is_some() {
            return;
        }
        let Some(cookie) = self.store.account_cookie.clone() else {
            return;
        };
        let missing: Vec<String> = urls
            .into_iter()
            .filter(|u| !u.trim().is_empty() && self.space_cache.get(u).is_none())
            .take(6)
            .collect();
        if missing.is_empty() {
            return;
        }
        let tx = self.account_tx();
        self.rt_handle.spawn_blocking(move || {
            let now_ms = unix_now_ms();
            for url in missing {
                if !tx.still_signed_in() {
                    break;
                }
                if let Some(disk) = crate::startup_cache::load_space(&cookie, &url, now_ms) {
                    if !disk.channels.is_empty() {
                        let snap = CachedSpace::from_disk(disk);
                        let _ = tx.send(AsyncResult::SpaceDiskCacheLoaded {
                            url,
                            conn_id: 0,
                            snap: Box::new(snap),
                        });
                    }
                }
            }
        });
    }

    #[allow(clippy::too_many_arguments)]
    pub fn connect_server_with_options(
        &mut self,
        server_url: String,
        name: String,
        invite: Option<String>,
        admin: Option<String>,
        password: Option<String>,
        account_pass: Option<String>,
        rejoin: bool,
    ) {
        if crate::store::space_slug(&self.http.front_url, &server_url).as_deref() != Some("hub") {
            self.pending_hub_rejoin = false;
        }
        let switching_server = !self
            .active_server_url
            .trim_end_matches('/')
            .eq_ignore_ascii_case(server_url.trim_end_matches('/'));
        let force_reconnect = invite.is_some() || admin.is_some() || password.is_some() || rejoin;
        if switching_server {
            // Said to the server it is about, before we leave it.
            self.settle_delete();
        }
        if switching_server
            && !force_reconnect
            && self
                .voice_space
                .as_ref()
                .is_some_and(|v| crate::store::same_server_url(&v.url, &server_url))
        {
            self.come_back_to_voice_space();
            return;
        }
        if switching_server && !force_reconnect {
            if let Some(warm_idx) = self.warm_spaces.iter().position(|w| {
                crate::store::same_server_url(&w.url, &server_url)
                    && w.status != Some(ConnStatus::Refused)
            }) {
                self.activate_warm_space(warm_idx);
                return;
            }
        }
        // Forced reconnect or duplicate target in warm pool: evict any stale warm socket for this URL first.
        self.evict_warm_space_by_url(&server_url);
        let connect_gen = {
            let mut g = self.server_connect_gen.lock();
            next_server_conn_id(&mut g)
        };
        self.hub_connect_gen = None;
        self.hub_boot_fallback_gen = self.hub_boot_fallback_gen.wrapping_add(1);
        let mut parked_outgoing = false;
        if switching_server {
            let prev_server = self.active_server_url.clone();
            if self.rooms_synced {
                if let Some(prev_slug) = self.current_space_slug() {
                    let u = self.room_unread.values().copied().fold(0u32, u32::saturating_add);
                    let m = self.room_mentions.values().copied().fold(0u32, u32::saturating_add);
                    self.snapshot_space_unread(&prev_slug, u, m);
                }
                self.save_current_space_snapshot();
            }
            if self.server_voice_here().is_some() {
                // Looking at another space never hangs up: this one's connection is kept for the call.
                let mut kept = VoiceSpace::default();
                kept.swap_with(self);
                *self.dispatched_conn_id.lock() = 0;
                let _ = self.net_cmd_tx.send(NetCommand::Park);
                self.voice_space = Some(kept);
                self.trim_warm_spaces(true);
                parked_outgoing = true;
            } else if self.can_park_active_as_warm() {
                // Keep recently visited server warm in the foreground pool for instant return switches.
                self.park_active_space_as_warm_internal(true);
                parked_outgoing = true;
            }
            self.clear_active_space_view();
            // Never drop room outbox on server switch: what waits stays with its `Pending::place` and holds its
            // clock until we return (parked voice and warm servers stay connected and settle over their live sockets).
            if !parked_outgoing && !prev_server.trim().is_empty() {
                self.outbox.connection_lost(false, &prev_server, Instant::now());
            }
        }
        self.active_server_url = server_url.clone();
        self.active_conn_id = connect_gen;
        if switching_server {
            let _ = self.restore_space_snapshot(&server_url);
        }
        if self.store.saved_name != name {
            self.store.saved_name = name.clone();
            self.store.save();
        }
        let use_account_pass = self.is_place_server(&server_url);
        let saved_custom = (!use_account_pass)
            .then(|| self.store.custom_server_by_url(&server_url).cloned())
            .flatten();
        let invite = invite.or_else(|| saved_custom.as_ref().and_then(|s| s.invite.clone()));
        let password = password.or_else(|| saved_custom.as_ref().and_then(|s| s.password.clone()));
        let local_cookie = saved_custom.as_ref().and_then(|s| s.account_cookie.clone());
        if use_account_pass && account_pass.is_none() && self.http.current_cookie().is_some() {
            if switching_server && !parked_outgoing {
                // Abort only the old viewed socket immediately (`net.rs` executes commands on one
                // FIFO channel, so any prior `Park`/`ParkWarm`/`DropVoice` is already ordered ahead of this;
                // `voice` and `warm_pool` stay untouched, with no `Idle` flash).
                *self.dispatched_conn_id.lock() = 0;
                let _ = self.net_cmd_tx.send(NetCommand::DisconnectView);
            } else if !switching_server {
                // Forced reconnect on the same server while `get_pass` is in flight: never allow the old socket
                // to be parked under the new `connect_gen` before `Connect` actually dispatches.
                *self.dispatched_conn_id.lock() = 0;
            }
            if switching_server || self.conn_status != ConnStatus::Online {
                self.conn_status = ConnStatus::Connecting;
                self.conn_connecting_since = Some(Instant::now());
                self.conn_connecting_grace_elapsed = false;
            }
            let http = self.http.clone();
            let lang = self.store.lang.code().to_string();
            let net_tx = self.net_cmd_tx.clone();
            let gen_counter = self.server_connect_gen.clone();
            let dispatched = self.dispatched_conn_id.clone();
            tokio::spawn(async move {
                let pass = match http.get_pass(&server_url, &lang).await {
                    Ok(p) => Some(p),
                    Err(err) => {
                        crate::diag::log(format!(
                            "connect_server: initial get_pass failed for {server_url} ({err:#}); net loop will retry"
                        ));
                        None
                    }
                };
                let g = gen_counter.lock();
                if *g != connect_gen {
                    return;
                }
                *dispatched.lock() = connect_gen;
                let _ = net_tx.send(NetCommand::Connect {
                    conn_id: connect_gen,
                    server_url,
                    name,
                    password,
                    invite,
                    admin,
                    account_pass: pass,
                    use_account_pass: true,
                    local_cookie: None,
                    rejoin,
                });
            });
        } else {
            if switching_server && !parked_outgoing {
                *self.dispatched_conn_id.lock() = 0;
                let _ = self.net_cmd_tx.send(NetCommand::DisconnectView);
            }
            if switching_server || self.conn_status != ConnStatus::Online {
                self.conn_status = ConnStatus::Connecting;
                self.conn_connecting_since = Some(Instant::now());
                self.conn_connecting_grace_elapsed = false;
            }
            let g = self.server_connect_gen.lock();
            if *g == connect_gen {
                *self.dispatched_conn_id.lock() = connect_gen;
                let _ = self.net_cmd_tx.send(NetCommand::Connect {
                    conn_id: connect_gen,
                    server_url,
                    name,
                    password,
                    invite,
                    admin,
                    account_pass: if use_account_pass || local_cookie.is_some() { account_pass } else { None },
                    use_account_pass,
                    local_cookie: if use_account_pass { None } else { local_cookie },
                    rejoin,
                });
            }
        }
    }

    pub fn send_server_raw(&self, msg: ClientMessage) {
        let _ = self.net_cmd_tx.send(NetCommand::SendRaw(msg));
    }

    pub fn start_reboot_countdown(&mut self, server_at: u64, seconds: u32) {
        if self
            .reboot_notice
            .as_ref()
            .is_some_and(|r| r.server_at.abs_diff(server_at) < 4_000)
        {
            return;
        }
        let secs = seconds.clamp(1, 60);
        self.reboot_notice = Some(RebootCountdownState {
            server_at,
            deadline: Instant::now() + Duration::from_secs(secs as u64),
            total_secs: secs,
            reconnecting: false,
        });
    }

    pub(in crate::ui) fn tick_reboot_countdown(&mut self) -> bool {
        let now = Instant::now();
        let Some(r) = self.reboot_notice.as_mut() else {
            return false;
        };
        if now > r.deadline + Duration::from_secs(45) {
            self.reboot_notice = None;
            return true;
        }
        let rem = r.deadline.saturating_duration_since(now);
        if rem.is_zero() {
            r.reconnecting = true;
            return true;
        }
        true
    }

    pub(in crate::ui) fn finish_reboot_if_active(&mut self) -> bool {
        let now = Instant::now();
        let Some(r) = self.reboot_notice.as_ref() else {
            return false;
        };
        if !r.reconnecting && now + Duration::from_secs(2) < r.deadline {
            return false;
        }
        self.reboot_notice = None;
        let w = Words::new(self.store.lang);
        self.push_toast(w.t(
            "Serveur Rooftop de retour en ligne !",
            "Rooftop server is back online!",
        ));
        true
    }
}
