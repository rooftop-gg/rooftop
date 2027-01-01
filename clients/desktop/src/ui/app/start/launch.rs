//! What happens at launch: audio settings, an update left half done, the cache, the first connection, the event pump.
use super::*;

impl RooftopApp {
    /// Copies the stored audio, hotkey and device settings into the state shared with the audio and hotkey threads.
    pub(super) fn sync_audio_shared_with_store(audio_shared: &AudioShared, store: &AppStateStore) {
        audio_shared.muted.store(store.mic_muted, Ordering::Relaxed);
        audio_shared.auto_sensitivity.store(store.auto_sensitivity, Ordering::Relaxed);
        audio_shared.gate_db_x10.store((store.mic_gate_db * 10.0) as i32, Ordering::Relaxed);
        audio_shared.ai_suppression_db_x10.store((store.ai_suppression_db.clamp(15.0, 100.0) * 10.0) as u32, Ordering::Relaxed);
        audio_shared.keyboard_filter.store(store.keyboard_filter, Ordering::Relaxed);
        audio_shared.gate_hold_ms.store(store.gate_hold_ms.clamp(150, 800), Ordering::Relaxed);
        audio_shared.ptt_release_ms.store(store.ptt_release_ms.min(crate::store::PTT_RELEASE_MS_MAX), Ordering::Relaxed);
        audio_shared.mic_gain_pct.store(store.mic_gain_pct.clamp(50, 200), Ordering::Relaxed);
        audio_shared.master_volume_pct.store((store.voices_volume * 100.0) as u32, Ordering::Relaxed);
        audio_shared.ai_noise_suppression.store(store.noise_mode == NoiseMode::Ai, Ordering::Relaxed);
        audio_shared.std_noise_suppression.store(store.noise_mode == NoiseMode::Browser, Ordering::Relaxed);
        audio_shared.echo_cancel.store(store.echo_cancel, Ordering::Relaxed);
        audio_shared.auto_gain.store(store.auto_gain, Ordering::Relaxed);
        audio_shared.hw_video_encode.store(store.hw_video_encode, Ordering::Relaxed);
        audio_shared.av1_encode.store(store.av1_encode, Ordering::Relaxed);
        audio_shared.ptt_mode.store(store.input_mode == InputMode::Ptt, Ordering::Relaxed);
        audio_shared.ptt_cue_enabled.store(store.sounds.enabled && store.sounds.ui, Ordering::Relaxed);
        audio_shared.ptt_cue_volume_pct.store((store.sounds.volume * 100.0) as u32, Ordering::Relaxed);
        *audio_shared.ptt_key.lock() = store.ptt_key.clone();
        *audio_shared.ptm_key.lock() = store.ptm_key.clone().unwrap_or_default();
        *audio_shared.mute_hotkey.lock() = crate::ptt::canonical_chord_name(&store.mute_hotkey);
        *audio_shared.deafen_hotkey.lock() = crate::ptt::canonical_chord_name(&store.deafen_hotkey);
        *audio_shared.overlay_hotkey.lock() = crate::ptt::canonical_chord_name(
            store.overlay_hotkey.as_deref().unwrap_or(""),
        );
        *audio_shared.clip_hotkey.lock() = store
            .clip_hotkey
            .as_deref()
            .map(crate::ptt::canonical_chord_name)
            .unwrap_or_default();
        os_shell::set_streamer_mode(store.streamer_mode);
        audio_shared.hotkey_window_focused.store(true, Ordering::Relaxed);
        audio_shared.hotkey_capturing.store(false, Ordering::Relaxed);
        *audio_shared.selected_input.lock() = store.input_device.clone();
        {
            let mut selected = audio_shared.selected_output.lock();
            if *selected != store.output_device {
                *selected = store.output_device.clone();
                audio_shared.output_device_gen.fetch_add(1, Ordering::Relaxed);
                audio_shared.wake_output();
            }
        }
        for (pid, lp) in &store.peer_listen {
            audio_shared.set_peer_listen(pid, lp.clone());
        }
    }

    /// Takes the one-shot resume snapshot an update restart left behind and applies it when still valid.
    pub(super) fn restore_update_resume(&mut self, cfg: &UiLaunchConfig) {
        if !self.store.ephemeral && cfg.scene.is_none() && !cfg.auto_connect {
            if let Some(res) = self.store.pending_resume.take() {
                self.store.save();
                let acct = if self.store.saved_name.trim().is_empty() {
                    None
                } else {
                    Some(self.store.saved_name.as_str())
                };
                if res.is_valid_for(unix_now_ms(), acct) {
                    let mut res = res;
                    res.forget_foreign_server_with_custom(&cfg.place_url, &self.store.custom_servers);
                    let resumed_drafts = res.merged_drafts();
                    if !resumed_drafts.is_empty() {
                        for (k, d) in resumed_drafts {
                            self.chat_drafts.insert(k, d);
                        }
                        self.store.drafts = crate::store::cap_drafts(&self.chat_drafts);
                        self.store.save();
                    }
                    if let Some(ref srv) = res.server_url {
                        if !srv.trim().is_empty() {
                            self.active_server_url = srv.clone();
                        }
                    }
                    self.resume_pending = Some((res, Instant::now()));
                    // Back from an update: where one was comes back, not Messages.
                    if self.active_view == ActiveView::Place {
                        self.active_view = ActiveView::Home;
                        self.left_tab = LeftTab::Rooms;
                    }
                }
            }
        }
    }

    /// Paints the signed-in account's cached server rail, friends, groups, rooms and messages before the network answers.
    pub(super) fn hydrate_from_startup_cache(&mut self, cfg: &UiLaunchConfig) {
        if !self.store.ephemeral
            && cfg.scene.is_none()
            && !cfg.auto_connect
            && matches!(self.active_view, ActiveView::Place | ActiveView::Home)
        {
            if let Some(cookie) = self.store.account_cookie.as_deref() {
                let now_ms = unix_now_ms();
                let home = crate::startup_cache::load_home(cookie, now_ms);
                let target_url = if !self.active_server_url.trim().is_empty() {
                    Some(self.active_server_url.clone())
                } else {
                    home.as_ref()
                        .and_then(|h| h.last_server_url.clone())
                        .filter(|u| !u.trim().is_empty())
                        .or_else(|| (!cfg.place_url.trim().is_empty()).then(|| cfg.place_url.clone()))
                };
                let space = target_url
                    .as_deref()
                    .and_then(|url| crate::startup_cache::load_space(cookie, url, now_ms));
                if let Some(home_cache) = home {
                    self.apply_startup_cache(home_cache, space);
                } else if let Some(space_cache) = space {
                    self.apply_startup_cache(crate::startup_cache::HomeCache::default(), Some(space_cache));
                }
            }
        }
    }

    /// Rehydrates the signed-in account's persistent encrypted optimistic outbox (`outbox/disk.rs`) on startup
    /// so offline-queued messages appear immediately before WebSockets connect.
    pub(super) fn hydrate_outbox(&mut self, cfg: &UiLaunchConfig) {
        if !self.store.ephemeral && cfg.scene.is_none() {
            if let Some(me) = self.home_me.clone() {
                self.open_outbox(&me);
            }
        }
    }

    /// Checks that the update installed before the last quit really took, and notes an upgrade for What's New.
    pub(super) fn check_previous_update_install(&mut self, cfg: &UiLaunchConfig) {
        if !self.store.ephemeral && cfg.scene.is_none() {
            let current = crate::version::pkg_version();
            let is_en = self.store.lang == crate::i18n::Lang::En;
            let format_fail_msg = |ver: &str| {
                let short_target = updater::short_ver(ver);
                let short_cur = updater::short_ver(current);
                if is_en {
                    format!(
                        "Update {short_target} could not be installed (still on {short_cur}). Retry or download from rooftop.gg."
                    )
                } else {
                    format!(
                        "La mise à jour {short_target} n'a pas pu s'installer (toujours en {short_cur}). Réessaie ou télécharge sur rooftop.gg."
                    )
                }
            };
            let mut just_updated = false;
            if let Some(target) = self.store.pending_update_target.take() {
                let install_err = updater::consume_post_quit_install_error();
                if updater::parse_semver(current) < updater::parse_semver(&target) {
                    let detail = match install_err {
                        Some(reason) => format!(
                            "post_quit_install_failed: target={target} current={current} ({reason})"
                        ),
                        None => format!(
                            "post_quit_install_failed: target={target} current={current} (installer said nothing)"
                        ),
                    };
                    crate::diag::log(format!("updater {detail}"));
                    self.http.report_error_async("updater", detail);
                    self.send_telemetry("updater_install_failed", "post_quit".into());
                    let msg = format_fail_msg(&target);
                    self.store.update_failed_version = Some(target);
                    self.update_status = UpdateStatus::Failed(msg.clone());
                    self.push_toast(msg);
                } else {
                    just_updated = true;
                    if self
                        .store
                        .update_failed_version
                        .as_deref()
                        .is_some_and(|v| updater::parse_semver(current) >= updater::parse_semver(v))
                    {
                        self.store.update_failed_version = None;
                    }
                }
                self.store.save();
            } else if let Some(failed) = self.store.update_failed_version.clone() {
                if updater::parse_semver(current) >= updater::parse_semver(&failed) {
                    self.store.update_failed_version = None;
                    self.store.save();
                } else {
                    self.update_status = UpdateStatus::Failed(format_fail_msg(&failed));
                }
            }
            self.just_updated_from_restart = just_updated;

            // Load cached release notes immediately and prefetch fresh notes.json so What's New
            // never flashes ancient fallback notes and only auto-opens when real new desktop notes exist.
            self.remote_release_notes = updater::load_cached_release_notes(std::env::consts::OS);
            self.fetch_release_notes();

            // Track upgrades for one-shot packed What's New (never interrupt brand-new installs).
            let app_ver = crate::version::app_version();
            if app_ver > 0 {
                let prev_seen = self.store.last_seen_version;
                if !self.store.had_valid_state_on_load || prev_seen == 0 {
                    self.store.last_seen_version = app_ver;
                    self.store.save();
                    if just_updated {
                        self.pending_whats_new_after_update = true;
                    }
                } else if prev_seen < app_ver {
                    self.upgraded_from_version = Some(prev_seen);
                    self.pending_whats_new_after_update = true;
                }
            }
        }
    }

    /// Starts the update check that holds the window at launch, when this launch calls for one.
    pub(super) fn maybe_start_startup_update_gate(&mut self, cfg: &UiLaunchConfig) {
        let skip_startup_env = std::env::var("ROOFTOP_SKIP_STARTUP_UPDATE")
            .is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
        let force_startup_env = std::env::var("ROOFTOP_FORCE_STARTUP_UPDATE")
            .is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
        if should_run_startup_update_gate(
            self.store.ephemeral,
            cfg.scene.is_some(),
            cfg.start_minimized,
            cfg.auto_join_voice,
            self.just_updated_from_restart,
            cfg!(debug_assertions),
            skip_startup_env,
            force_startup_env,
        ) {
            self.startup_update_gate = StartupUpdateGate::Checking;
            self.startup_update_started_at = Some(Instant::now());
            self.update_auto_install = true;
            self.update_recheck_hops = 0;
            self.check_for_updates_mode(UpdateCheckKind::Startup);
        }
    }

    /// Opens the first connection: the launch address or link (server, room, friend), else the signed-in account.
    pub(super) fn connect_at_launch(&mut self, cfg: &UiLaunchConfig, init_name: String) {
        if cfg.auto_connect {
            let resolved_start = os_shell::resolve_deep_link(&cfg.server_url, &self.http.front_url);
            if matches!(
                resolved_start,
                Some(os_shell::ResolvedDeepLink::Friend(_))
            ) || matches!(
                resolved_start,
                Some(os_shell::ResolvedDeepLink::Server { ref base, ref invite, ref room, .. })
                    if invite.is_some() || room.is_some() || !crate::store::same_server_url(base, &cfg.place_url)
            ) {
                self.first_launch_from_link = true;
            }
            let is_deep_link = resolved_start.is_some();
            if is_deep_link && self.store.account_cookie.is_some() {
                // Cold launch from a `rooftop://` link while signed in: authenticate account & Home WS first,
                // then dispatch the deep link (server/room/friend) with a valid session pass.
                self.pending_deep_link = Some(cfg.server_url.clone());
                self.bootstrap_account_session();
            } else if let Some(os_shell::ResolvedDeepLink::Server {
                base,
                invite,
                admin: _,
                room,
                room_key,
            }) = os_shell::resolve_deep_link(&cfg.server_url, &self.http.front_url)
            {
                if self.is_place_server(&base) {
                    if let (Some(rid), Some(rk)) = (&room, &room_key) {
                        self.pending_room_key = Some((base.clone(), rid.clone(), rk.clone()));
                    }
                    self.pending_join_room = room;
                    self.connect_server_with_invite(base, init_name, invite, None);
                } else {
                    // Self-hosted `rooftop://` link on cold launch without Rooftop cloud account:
                    // keep `place_url` untouched and defer to `open_selfhost_deep_link` in `start/mod.rs`.
                    self.pending_deep_link = Some(cfg.server_url.clone());
                }
            } else if let Some(os_shell::ResolvedDeepLink::Friend(_)) =
                os_shell::resolve_deep_link(&cfg.server_url, &self.http.front_url)
            {
                self.pending_deep_link = Some(cfg.server_url.clone());
            } else {
                self.connect_server(cfg.server_url.clone(), init_name, None);
            }
        } else if self.store.account_cookie.is_some() {
            self.bootstrap_account_session();
        } else if let Some(target_custom) = self
            .store
            .custom_server_by_url(&self.active_server_url)
            .cloned()
            .or_else(|| self.store.custom_servers.first().cloned())
        {
            self.left_tab = LeftTab::Rooms;
            self.pending_space_landing = true;
            let display = target_custom
                .account_name
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| init_name.clone());
            self.connect_server_with_options(
                target_custom.url.clone(),
                display,
                target_custom.invite.clone(),
                None,
                target_custom.password.clone(),
                None,
                false,
            );
        }
    }

    /// Puts the window in the fixed state that an automated visual audit scene asks for.
    pub(super) fn apply_audit_scene(&mut self, scene: &str) {
        match scene {
            "startup-update-checking" => {
                self.startup_update_gate = StartupUpdateGate::Checking;
                self.startup_update_started_at = Some(Instant::now() - Duration::from_secs(2));
                self.update_status = UpdateStatus::Checking;
            }
            "startup-update-downloading" => {
                self.startup_update_gate = StartupUpdateGate::Downloading;
                self.startup_update_started_at = Some(Instant::now() - Duration::from_secs(2));
                let target = crate::version::app_version().saturating_add(12);
                self.update_status = UpdateStatus::Downloading {
                    version: format!("{target}.0.0"),
                    percent: 64,
                };
                self.remote_release_notes = (1..=4)
                    .map(|i| updater::RemoteReleaseNote {
                        version: crate::version::app_version().saturating_add(i * 3).to_string(),
                        date: "2026-12-17".into(),
                        ..Default::default()
                    })
                    .collect();
            }
            "startup-update-installing" => {
                self.startup_update_gate = StartupUpdateGate::Installing;
                self.startup_update_started_at = Some(Instant::now() - Duration::from_secs(2));
                self.update_status = UpdateStatus::Installing {
                    version: format!("{}.0.0", crate::version::app_version().saturating_add(12)),
                };
            }
            "update-ready-bar" => {
                self.update_status = UpdateStatus::Ready {
                    version: format!("{}.0.0", crate::version::app_version().saturating_add(12)),
                    artifact_path: std::path::PathBuf::from("/tmp/rooftop-audit.AppImage"),
                };
            }
            "status-popover" => {
                self.open_menu = Some(menu::OpenMenu::new(
                    "status".into(),
                    menu::MenuKind::Status,
                    menu::MenuAnchor::Point(point(px(14.), px(676.))),
                    true,
                ));
            }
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
            "modal-board" => {
                self.picker_target = self.target_at(&At::Main);
                self.active_modal = Some(ModalKind::PickerBoard(BoardTab::Soundbox));
            }
            "loading-skeleton" => {
                self.active_view = ActiveView::Place;
                self.channels.clear();
                self.friends.clear();
                self.rooms_synced = false;
                self.home_synced = false;
                self.left_tab = LeftTab::Rooms;
            }
            "loading-skeleton-friends" => {
                self.active_view = ActiveView::Place;
                self.channels.clear();
                self.friends.clear();
                self.rooms_synced = false;
                self.home_synced = false;
                self.left_tab = LeftTab::Friends;
            }
            "home" => {
                self.active_view = ActiveView::Home;
            }
            "onboarding-choice" => {
                self.add_server_error = None;
                self.active_modal = Some(ModalKind::FirstLaunchChoice);
            }
            _ => {}
        }
    }

    /// Starts the background loop that wakes the window to pump events, update the tray and place the web views.
    pub(super) fn spawn_event_pump(window: &mut Window, cx: &mut Context<Self>) {
        let handle = cx.entity().downgrade();
        cx.spawn_in(window, async move |_, cx| {
            let mut next_ms = 33u64;
            let mut watch_wv = crate::watch::WatchWebViewController::default();
            let mut video_wv = crate::watch::WatchWebViewController::default();
            loop {
                cx.background_executor()
                    .timer(Duration::from_millis(next_ms))
                    .await;
                let res = cx.update(|window, cx| {
                    if let Some(entity) = handle.upgrade() {
                        Some(entity.update(cx, |this, cx| {
                            if this.pump_events(window, cx) {
                                cx.notify();
                            }
                            let tray_snap = this.pending_tray_snap.take();
                            let video_desired = this.desired_video_webview();
                            let video_asks = this.take_video_page_asks();
                            let watch_desired = this.desired_watch_webview();
                            let watch_parent = if watch_desired.is_some()
                                || video_desired.is_some()
                            {
                                crate::watch::WatchParentHandle::from_window(window)
                            } else {
                                None
                            };
                            (
                                this.pump_interval_ms(),
                                tray_snap,
                                watch_parent,
                                watch_desired,
                                video_desired,
                                video_asks,
                            )
                        }))
                    } else {
                        None
                    }
                });
                match res {
                    Ok(Some((
                        ms,
                        tray_snap,
                        watch_parent,
                        watch_desired,
                        video_desired,
                        video_asks,
                    ))) => {
                        next_ms = ms;
                        #[cfg(debug_assertions)]
                        if crate::ui::test_drive::active() {
                            let _ = cx.update(|window, cx| {
                                if let Some(entity) = handle.upgrade() {
                                    crate::ui::test_drive::serve(&entity, window, cx);
                                }
                            });
                        }
                        // Run OS/COM main-thread side effects AFTER releasing GPUI's AppCell borrow
                        // so nested Win32 message pumps (WebView2 `wait_with_pump`, `Shell_NotifyIconW`)
                        // can never re-enter `AppCell::borrow_mut()` and panic or freeze the app.
                        if let Some(snap) = tray_snap {
                            os_shell::update_system_tray(snap);
                        }
                        let watch_failed = watch_wv.apply(watch_parent, watch_desired.as_ref());
                        let video_failed = video_wv.apply(watch_parent, video_desired.as_ref());
                        for ask in &video_asks {
                            video_wv.run_in_page(ask);
                        }
                        let video_said = video_wv.take_page_words();
                        let video_media_err = video_wv.take_media_error();
                        let video_fs_req = video_wv.take_fullscreen_request();
                        let dismiss_req = watch_wv.take_dismiss_request()
                            || video_wv.take_dismiss_request();
                        if watch_failed
                            || video_failed
                            || video_media_err
                            || video_fs_req
                            || !video_said.is_empty()
                            || dismiss_req
                        {
                            let _ = cx.update(|window, cx| {
                                if let Some(entity) = handle.upgrade() {
                                    entity.update(cx, |this, cx| {
                                        if watch_failed {
                                            this.watch_host.mark_embed_failed();
                                        }
                                        if video_failed {
                                            this.mark_video_embed_failed();
                                        } else if video_media_err {
                                            this.mark_video_media_failed();
                                        } else if video_fs_req {
                                            this.toggle_inline_video_fullscreen(window, cx);
                                        }
                                        this.hear_video_page(video_said, window, cx);
                                        if dismiss_req {
                                            this.dismiss_webview_popovers();
                                        }
                                        cx.notify();
                                    });
                                }
                            });
                        }
                    }
                    Ok(None) => break,
                    Err(err) => {
                        if is_transient_app_borrow_error(&err) {
                            // AppCell was transiently borrowed by an outer callback or OS modal loop.
                            // Never terminate the event pump permanently: retry on the next tick.
                            next_ms = next_ms.max(16);
                            continue;
                        }
                        break;
                    }
                }
            }
        })
        .detach();
    }
}
