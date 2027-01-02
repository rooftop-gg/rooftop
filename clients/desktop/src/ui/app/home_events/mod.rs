//! What the front desk (home WebSocket) says, applied each tick: friends, DMs, calls, spaces, errors.
use crate::ui::*;

// One file per subject (they were here: what was private is pub(super)).
mod people;
mod notes;
mod calls;
mod errors;

impl RooftopApp {
    /// Applies what the front desk (home WebSocket) said since the last tick; true when it said anything.
    pub(in crate::ui) fn drain_home_events(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let mut dirty = false;
        while let Ok(evt) = self.home_evt_rx.try_recv() {
            dirty = true;
            if let HomeEvent::Error(code) = &evt {
                if let Some(text) = self.take_msg_action_refusal(true, code) {
                    self.push_toast(text);
                    continue;
                }
            }
            if let HomeEvent::Welcome { me, .. } = &evt {
                self.images.clear_transient_failures();
                self.clear_incoming_ring();
                // Another account on the front desk: the previous one's words are not its to send.
                let account_changed = self.home_me.as_deref().is_some_and(|before| before != me.as_str());
                if account_changed {
                    self.forget_unsent(cx);
                    self.forget_space_layout();
                    self.friend_online_told.clear();
                    self.friend_voice_toasts.clear();
                    self.friend_voice_last_told = None;
                    self.home_reconnect_quiet_until = None;
                    self.pre_disconnect_online_friends.clear();
                } else if self.home_synced {
                    let now_reconn = Instant::now();
                    for f in &self.friends {
                        if f.online {
                            self.pre_disconnect_online_friends.insert(f.id.clone());
                        }
                    }
                    for fid in self.pre_disconnect_online_friends.drain() {
                        self.friend_online_told.insert(fid, now_reconn);
                    }
                    self.home_reconnect_quiet_until =
                        Some(now_reconn + Duration::from_secs(HOME_RECONNECT_QUIET_SECS));
                }
                self.home_live = true;
                self.finish_reboot_if_active();
                // A new connection forgot whether we are at the computer: said again now.
                self.desk_told = None;
                self.where_told = None;
                self.tell_desk();
            }
            match evt {
                HomeEvent::Welcome { .. } => self.on_home_welcome(evt, cx),
                HomeEvent::SelfState {
                    status,
                    mood,
                    mood_emoji,
                    mood_until,
                    avatar,
                } => self.on_home_self_state(status, mood, mood_emoji, mood_until, avatar, cx),
                HomeEvent::Blocked(list) => {
                    self.on_blocked_list(list);
                }
                HomeEvent::DmPref(dp) => {
                    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
                    if dp.is_empty(now_ms) {
                        self.dm_prefs.remove(&dp.with);
                    } else {
                        self.dm_prefs.insert(dp.with.clone(), dp);
                    }
                }
                HomeEvent::DmE2ee {
                    with,
                    enabled,
                    by,
                    device_id,
                    ts,
                    sig,
                } => {
                    let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
                    if enabled {
                        self.dm_e2ee_local_disabled.remove(&with);
                        self.dm_e2ee_enabled.insert(with.clone());
                        let verified_enable_ts = ts.filter(|&t| {
                            now_ms.abs_diff(t) <= 86_400_000
                                && self.dm_e2ee_scope(&with).is_some_and(|scope| {
                                    match (self.home_e2ee.as_ref(), device_id.as_deref(), sig.as_deref()) {
                                        (Some(mgr), Some(dev), Some(s)) => {
                                            mgr.verify_dm_toggle(&scope, &by, dev, true, t, s)
                                        }
                                        _ => false,
                                    }
                                })
                        });
                        if let Some(mgr) = self.home_e2ee.as_mut() {
                            mgr.pin_dm_e2ee(&with);
                            if let Some(t) = verified_enable_ts {
                                mgr.record_dm_toggle_ts(&with, t);
                            }
                        }
                        if self.home_me.as_deref() == Some(by.as_str()) {
                            self.ensure_dm_e2ee_ready(&with);
                        }
                    } else if self.home_me.as_deref() == Some(by.as_str())
                        && self.dm_e2ee_local_disabled.remove(&with)
                    {
                        self.dm_e2ee_enabled.remove(&with);
                        if let Some(mgr) = self.home_e2ee.as_mut() {
                            mgr.unpin_dm_e2ee(&with);
                            if let Some(t) = ts.filter(|&t| now_ms.abs_diff(t) <= 86_400_000) {
                                mgr.record_dm_toggle_ts(&with, t);
                            }
                        }
                    } else if self.dm_e2ee_enabled.contains(&with) {
                        // Fail-closed anti-downgrade and anti-replay: require a valid Ed25519
                        // participant signature within 24h skew AND strictly newer than the last
                        // accepted toggle timestamp for this conversation.
                        let prev_ts = self
                            .home_e2ee
                            .as_ref()
                            .map(|m| m.last_dm_toggle_ts(&with))
                            .unwrap_or(0);
                        let fresh_ts = ts.is_some_and(|t| {
                            now_ms.abs_diff(t) <= 86_400_000 && t > prev_ts
                        });
                        let verified = fresh_ts
                            && self.dm_e2ee_scope(&with).is_some_and(|scope| {
                                match (self.home_e2ee.as_ref(), device_id.as_deref(), ts, sig.as_deref()) {
                                    (Some(mgr), Some(dev), Some(t), Some(s)) => {
                                        mgr.verify_dm_toggle(&scope, &by, dev, false, t, s)
                                    }
                                    _ => false,
                                }
                            });
                        if verified {
                            self.dm_e2ee_enabled.remove(&with);
                            if let Some(mgr) = self.home_e2ee.as_mut() {
                                mgr.unpin_dm_e2ee(&with);
                                if let Some(t) = ts {
                                    mgr.record_dm_toggle_ts(&with, t);
                                }
                            }
                        } else {
                            let w = Words::new(self.store.lang);
                            self.push_toast(w.t(
                                "Alerte sécurité : tentative non signée ou rejouée de désactiver le chiffrement bloquée.",
                                "Security alert: unsigned or replayed attempt to disable encryption was blocked.",
                            ));
                        }
                    }
                }
                HomeEvent::Profiles { profiles } => self.on_home_profiles(profiles),
                HomeEvent::Privacy { dm_privacy, friend_privacy } => {
                    self.dm_privacy = dm_privacy;
                    self.friend_privacy = friend_privacy;
                }
                HomeEvent::DmRequests(requests) => {
                    let start = requests.iter().find(|r| r.mode.as_deref() == Some("compose")).map(|r| r.from.clone());
                    self.dm_requests = requests;
                    if let Some(id) = start {
                        self.open_dm_request(&id);
                    }
                }
                HomeEvent::Person { role, person } => self.on_home_person(role, person),
                HomeEvent::Gone(id) => self.on_home_gone(id, cx),
                HomeEvent::Group { group, open } => self.on_home_group(group, open),
                HomeEvent::GroupLeft { id, kicked } => self.on_home_group_left(id, kicked, cx),
                HomeEvent::Note { with, note } => self.on_home_note(with, note, cx),
                HomeEvent::Notes { with, notes, more, newer, before, after } => {
                    self.on_home_notes(with, notes, more, newer, before, after);
                }
                HomeEvent::Edited { with, note } => self.on_home_edited(with, note),
                HomeEvent::Unnoted { with, id } => self.on_home_unnoted(with, id),
                HomeEvent::Read { with, unread, up_to } => self.on_home_read(with, unread, up_to),
                HomeEvent::DmSearchResults { with, q, results } => self.on_home_dm_search_results(with, q, results),
                HomeEvent::SearchAllResults {
                    q,
                    scope,
                    sort,
                    words,
                    results,
                } => self.on_home_search_all_results(q, scope, sort, words, results),
                HomeEvent::DmPinned { with, id, on } => self.on_home_dm_pinned(with, id, on),
                HomeEvent::DmPins { with, mut notes } => {
                    for n in &mut notes {
                        if n.e2ee.is_some() {
                            self.decrypt_dm_note(&with, n);
                        }
                    }
                    self.dm_pins.insert(with, notes);
                }
                HomeEvent::Mutuals {
                    profile_banner,
                    person,
                    friends,
                    servers,
                } => {
                    self.dm_mutuals.insert(person, (friends, servers, profile_banner));
                }
                HomeEvent::Reactions {
                    with,
                    note,
                    reactions,
                } => self.on_home_reactions(with, note, reactions),
                HomeEvent::Wizz { with, from } => self.on_home_wizz(with, from),
                HomeEvent::Ring(r) => self.on_home_ring(r),
                HomeEvent::CallMoved(with) => {
                    if self.incoming_ring.as_ref().map(|r| r.with.as_str()) == Some(with.as_str()) {
                        self.incoming_ring = None;
                    }
                    self.dismiss_call_alert(&with);
                    self.call_moved_away(true, Some(with));
                }
                HomeEvent::Unring(with) => {
                    if self.incoming_ring.as_ref().map(|r| r.with.as_str()) == Some(with.as_str()) {
                        self.incoming_ring = None;
                    }
                    self.dismiss_call_alert(&with);
                }
                HomeEvent::MediaPass {
                    with,
                    livekit_url,
                    token,
                    e2ee_suite,
                } => self.on_home_media_pass(with, livekit_url, token, e2ee_suite),
                HomeEvent::Mls { with, op } => {
                    if self.mls_matches_voice(&with, true) {
                        let _ = self.media_cmd_tx.send(MediaCommand::MlsInbound {
                            channel: with,
                            is_home: true,
                            op,
                        });
                    }
                }
                HomeEvent::E2ee(op) => self.on_home_e2ee(op, cx),
                HomeEvent::Sounds(s) => self.on_home_sounds(s),
                HomeEvent::Sound { with, from, sound } => {
                    if self.active_voice_is_home
                        && self.active_voice_channel.as_deref() == Some(with.as_str())
                    {
                        self.handle_incoming_call_sound(&from, None, sound, true);
                    }
                }
                HomeEvent::SoundUi { with, from, sound } => {
                    if self.active_voice_is_home
                        && self.active_voice_channel.as_deref() == Some(with.as_str())
                    {
                        self.handle_incoming_call_sound(&from, None, sound, false);
                    }
                }
                HomeEvent::Staff(staff) => {
                    self.is_platform_staff = staff;
                }
                HomeEvent::SpaceLayout(layout) => self.on_space_layout(layout, false),
                HomeEvent::Spaces { list, space_order, hub_left } => {
                    self.take_spaces(list);
                    let prewarm_urls: Vec<String> = self
                        .spaces
                        .iter()
                        .filter_map(|s| self.space_url(&s.slug))
                        .collect();
                    self.prewarm_space_disk_caches(prewarm_urls);
                    // A server that keeps folders says the order with them (`SpaceLayout`).
                    // A change made here and about to go is the last word.
                    if !self.space_layout_on_account && self.space_layout_due.is_none() && !space_order.is_empty() && self.store.space_order != space_order {
                        self.store.space_order = space_order;
                        self.store.save();
                    }
                    if !hub_left {
                        self.pending_hub_rejoin = false;
                    }
                    // Ignore stale pre-rejoin `hub_left = true` updates while an explicit Hub rejoin is in flight.
                    if !(hub_left && self.pending_hub_rejoin) && self.store.hub_left != hub_left {
                        self.store.hub_left = hub_left;
                        self.store.save();
                        if hub_left {
                            self.evict_hub_if_active();
                        }
                        self.refresh_home_feed();
                    }
                }
                HomeEvent::Inventory(inv) => self.inventory = inv,
                HomeEvent::LootOpened {
                    crate_item,
                    inventory,
                } => {
                    self.inventory = inventory;
                    if self.loot_revealed_crate.as_ref().is_some_and(|c| c.id == crate_item.id)
                        && matches!(self.loot_phase, LootPhase::Shaking | LootPhase::Cracked)
                    {
                        self.loot_revealed_crate = Some(crate_item);
                        self.loot_open_confirmed = true;
                        if self.loot_anim_done {
                            self.loot_phase = LootPhase::Revealed;
                            self.play_ui_cue("join");
                        }
                    }
                }
                HomeEvent::SpaceActivity {
                    base,
                    slug,
                    room_id,
                    unread,
                    mentions,
                } => self.on_home_space_activity(base, slug, room_id, unread, mentions),
                HomeEvent::RoomPref(rp) => {
                    self.store.take_room_pref(rp.room, rp.pinned, rp.notify, rp.until, rp.back);
                    self.store.save();
                }
                HomeEvent::Tagged {
                    base,
                    server,
                    room,
                    room_id,
                    channel: _,
                    message,
                    from,
                    text,
                    reply,
                } => self.on_home_tagged(base, server, room, room_id, message, from, text, reply, cx),
                HomeEvent::Revoked => {
                    self.sign_out(cx);
                    self.push_toast("Session révoquée depuis un autre appareil");
                }
                HomeEvent::ServerReboot { at, seconds, .. } => {
                    self.start_reboot_countdown(at, seconds);
                }
                HomeEvent::Error(e) => {
                    self.maybe_clear_report_submitting(true, &e);
                    self.on_home_error(e, cx);
                }
                HomeEvent::Reported { nonce } => self.on_report_accepted(true, nonce, cx),
                HomeEvent::BlockRefused(nonce) => self.on_block_refused(&nonce),
                HomeEvent::ReportRefused { nonce, code, wait } => {
                    if let Some(code) = self.on_report_refused(true, &nonce, code, wait) {
                        self.on_home_error(code, cx);
                    }
                }
                HomeEvent::Typing { with, from } => self.on_home_typing(with, from),
                HomeEvent::PushPhones { ios, android } => {
                    self.push_phones = (ios, android);
                }
                HomeEvent::PushTested {
                    sent,
                    failed,
                    gone,
                    count,
                    detail,
                } => self.on_home_push_tested(sent, failed, gone, count, detail),
                HomeEvent::CallState {
                    with,
                    people,
                    no_clips,
                    recorders,
                    started_at,
                } => {
                    let empty = people.is_empty();
                    apply_call_started_at(&mut self.home_call_started_at, &with, empty, started_at);
                    if empty {
                        self.home_call_no_clips.remove(&with);
                        self.home_call_recorders.remove(&with);
                    } else {
                        self.home_call_no_clips.insert(with.clone(), no_clips);
                        self.home_call_recorders.insert(with.clone(), recorders);
                    }
                    apply_call_state(&mut self.home_calls, with, people);
                    self.sync_no_clips_peers();
                }
                HomeEvent::Rate(rate) => {
                    self.on_rate(crate::rate::RateLink::Home, rate, window, cx);
                }
                HomeEvent::SayRefused { nonce, code, wait } => {
                    if self.outbox.refuse(&nonce, Some(code.clone()), wait) {
                        self.persist_outbox();
                    }
                    let w = Words::new(self.store.lang);
                    self.push_toast(say_refused_toast(true, &code, wait, w));
                }
                HomeEvent::Disconnected => {
                    self.on_report_connection_lost(true);
                    self.on_home_disconnected();
                }
            }
        }
        dirty
    }

    /// Applies everything the front desk says on connecting: account, friends, groups, sounds, preferences, profiles.
    fn on_home_welcome(&mut self, welcome: HomeEvent, cx: &mut Context<Self>) {
        let HomeEvent::Welcome {
            me,
            friends,
            asks,
            asked,
            blocked,
            groups,
            upload_token,
            sounds,
            status,
            mood,
            mood_emoji,
            mood_until,
            avatar,
            room_prefs,
            dm_prefs,
            dm_e2ee,
            onboarded_at,
            push_phones,
            staff,
            spaces,
            space_order,
            space_layout,
            hub_left,
            profiles,
            dm_privacy,
            friend_privacy,
            dm_requests,
            inventory,
        } = welcome
        else {
            return;
        };
        self.dm_privacy = dm_privacy;
        self.friend_privacy = friend_privacy;
        self.dm_requests = dm_requests;
        self.inventory = inventory;
        if self.first_launch_checked_for.as_deref() != Some(me.as_str()) {
            self.first_launch_checked_for = Some(me.clone());
            self.first_launch_checked = false;
        }
        if onboarded_at.is_some()
            && (!self.store.home_onboarded || !self.store.first_launch_choice_seen)
        {
            self.store.home_onboarded = true;
            self.store.first_launch_choice_seen = true;
            self.store.save();
        }
        self.take_spaces(spaces);
        self.space_layout_on_account = space_layout.is_some();
        if let Some(layout) = space_layout {
            self.on_space_layout(layout, true);
        } else if self.space_layout_due.is_some() {
            // A change made here is about to go: it is the last word.
        } else if !space_order.is_empty() {
            if self.store.space_order != space_order {
                self.store.space_order = space_order;
                self.store.save();
            }
        } else if !self.store.space_order.is_empty() {
            // Migrate existing desktop custom space rail order to the hub so mobile & web match immediately.
            let _ = self
                .home_cmd_tx
                .send(HomeCommand::SpaceOrder(self.store.space_order.clone()));
        }
        if !hub_left {
            self.pending_hub_rejoin = false;
        }
        if !(hub_left && self.pending_hub_rejoin) && self.store.hub_left != hub_left {
            self.store.hub_left = hub_left;
            self.store.save();
        }
        self.hub_boot_fallback_gen = self.hub_boot_fallback_gen.wrapping_add(1);
        self.ensure_front_services();
        self.dm_dock_welcome(&me, cx);
        if self.home_me.as_deref().is_some_and(|before| before != me) {
            self.clear_e2ee_session_caches();
        }
        let me_for_e2ee = me.clone();
        self.home_me = Some(me);
        self.init_home_e2ee(&me_for_e2ee);
        self.is_platform_staff = staff;
        self.my_avatar = avatar;
        self.push_phones = push_phones;
        self.profiles = profiles;
        self.composer_style_override = None;
        if !self.profiles.is_empty() {
            // Persisted one-time migration: carry a pre-existing local banner color into the
            // synced default profile once per device so offline devices never revert a later reset.
            if let Some(def) = self.profiles.iter().find(|p| p.is_default_profile()).cloned() {
                let default_hex = crate::theme::BannerAmbiance::default().code();
                if !self.store.banner_migrated
                    && def.color.eq_ignore_ascii_case(&default_hex)
                    && self.store.banner != crate::theme::BannerAmbiance::default()
                {
                    self.store.banner_migrated = true;
                    self.save_profile_patch(
                        crate::profiles::DEFAULT_PROFILE_ID,
                        serde_json::json!({ "color": self.store.banner.code() }),
                    );
                } else {
                    self.store.banner_migrated = true;
                    if let Some(code) = crate::profiles::parse_hex(&def.color) {
                        self.store.banner = crate::theme::BannerAmbiance(code);
                    }
                }
            }
        }
        self.load_editing_profile_inputs(crate::profiles::DEFAULT_PROFILE_ID, cx);
        // Back on the front desk mid-call with a friend: where we are, said again (`voice.again`).
        if self.active_voice_is_home {
            if let Some(ch) = self.active_voice_channel.clone() {
                self.push_voice_state();
                let _ = self.media_cmd_tx.send(MediaCommand::MlsSignalingReconnected {
                    channel: ch,
                    is_home: true,
                });
            }
        }
        self.friends = friends;
        self.dm_groups = groups;
        self.home_synced = true;
        // Client-pinned E2EE anti-downgrade: UNION server `dm_e2ee` with locally persisted pins so
        // a compromised server omitting `dmE2ee` on `Welcome` can NEVER downgrade encrypted DMs.
        let mut merged_e2ee: HashSet<String> = self
            .home_e2ee
            .as_ref()
            .map(|mgr| mgr.pinned_dm_e2ee().iter().cloned().collect())
            .unwrap_or_default();
        for target in dm_e2ee {
            merged_e2ee.insert(target.clone());
            if let Some(mgr) = self.home_e2ee.as_mut() {
                mgr.pin_dm_e2ee(&target);
            }
        }
        self.dm_e2ee_enabled = merged_e2ee;
        // Resend offline-queued DM outbox entries AFTER `init_home_e2ee` and `self.friends` are
        // populated so E2EE routing queues them cleanly in `NativeE2eeManager` instead of failing closed.
        if let Some(me) = self.home_me.clone() {
            self.outbox.prune_wrong_owner(true, "", &me);
            self.open_outbox(&me);
        }
        self.outbox_connection_back(true);
        self.persist_outbox();
        self.friend_asks = asks;
        self.friend_asked = asked;
        self.on_blocked_list(blocked);
        self.dm_prefs.clear();
        let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
        for dp in dm_prefs {
            if !dp.is_empty(now_ms) {
                self.dm_prefs.insert(dp.with.clone(), dp);
            }
        }
        self.home_upload_token = upload_token;
        self.custom_sounds = sounds;
        self.prefetch_custom_sounds();
        if let Some(st) = status {
            self.store.status = PresenceStatus::from_str(&st);
        }
        self.reconcile_members_from_friends();
        self.store.mood = mood.unwrap_or_default();
        self.store.mood_emoji = mood_emoji.unwrap_or_default();
        self.store.mood_until = mood_until;
        let mo_val = self.store.mood.clone();
        let me_val = self.store.mood_emoji.clone();
        self.mood_input.update(cx, |s, cx| s.emplace(&mo_val, cx));
        self.mood_emoji_input.update(cx, |s, cx| s.emplace(&me_val, cx));
        // Only wipe local favorites on Welcome when the server explicitly speaks `pinned`
        // (server/home/home.ts always returns boolean `pinned` on every RoomPref row, or `[]` when none).
        if !room_prefs.iter().any(|rp| rp.pinned.is_none()) {
            self.store.pinned_rooms.clear();
        }
        for rp in room_prefs {
            self.store.take_room_pref(rp.room, rp.pinned, rp.notify, rp.until, rp.back);
        }
        self.store.save();
        self.sync_active_profile_to_server();
        // Eagerly prefetch canonical avatars for self, friends and requests.
        let _ = self.my_avatar_image();
        for p in self.friends.iter().chain(self.friend_asks.iter()).chain(self.friend_asked.iter()) {
            let _ = self.resolve_avatar(p.avatar.as_deref(), true, &p.name);
        }
        // Reconnect invalidates prior DM sync flags so the next Notes response replaces
        // any messages deleted while disconnected instead of merging stale cached rows back in.
        for notes in self.dm_notes.values() {
            for n in notes {
                self.recent_msg_ids.remove(&n.id);
            }
        }
        self.dm_history_synced.clear();
        self.dm_notes_queue.clear();
        // If a DM thread was already selected before Home WS finished connecting (e.g. from startup cache
        // or after a reconnect), refresh it if the friend still exists or fall back cleanly.
        if let ActiveView::Dm { with } = self.active_view.clone() {
            if self.friends.iter().any(|f| f.id == with)
                || self.dm_requests.iter().any(|r| r.from == with)
                || self.dm_groups.iter().any(|g| g.id == with)
            {
                self.sync_dm_history(&with);
                self.ensure_dm_e2ee_synced(&with);
                let _ = self.home_cmd_tx.send(HomeCommand::MarkRead(with.clone()));
                let _ = self.home_cmd_tx.send(HomeCommand::DmPins(with));
            } else {
                self.last_dm = None;
                self.left_tab = LeftTab::Friends;
                self.active_view = ActiveView::Place;
            }
        }
        self.mark_startup_cache_dirty();
        if self.resume_pending.is_some() {
            self.apply_resume_for_home();
        }
        if let Some(raw_link) = self.pending_deep_link.take() {
            self.handle_deep_link(&raw_link, cx);
        }
        if self.store.hub_left && !self.pending_hub_rejoin {
            self.evict_hub_if_active();
        } else if !self.store.hub_left
            && (self.active_server_url.trim().is_empty()
                || (self.conn_status == ConnStatus::Idle && !self.rooms_synced))
        {
            let hub = if !self.active_server_url.trim().is_empty() {
                self.active_server_url.clone()
            } else {
                self.place_url.lock().clone()
            };
            if !hub.trim().is_empty() {
                let name = self.display_name();
                self.connect_server(hub, name, None);
            }
        }
        self.prewarm_startup_spaces();
        self.refresh_home_feed();
        self.maybe_open_first_launch_choice(onboarded_at.is_some(), cx);
    }

}

/// Who a wizz notification names, and their avatar. A 1:1 wizz comes as `{ t: 'wizz', with }` with no `from`
/// (server/home/home.ts `wizz`): the one who shook is the conversation itself. Never an empty name, which the
/// desktop notification would show as « Rooftop ».
fn wizz_sender(
    friends: &[FriendPerson],
    groups: &[DmGroup],
    with: &str,
    from: &str,
    unknown: &str,
) -> (String, Option<String>) {
    let sender = if from.is_empty() { with } else { from };
    if let Some(f) = friends.iter().find(|f| f.id == sender) {
        return (f.name.clone(), f.avatar.clone());
    }
    if let Some(m) = groups
        .iter()
        .find(|g| g.id == with)
        .and_then(|g| g.people.iter().find(|p| p.id == sender))
    {
        return (m.name.clone(), m.avatar.clone());
    }
    (unknown.to_string(), None)
}

#[cfg(test)]
mod wizz_tests;
