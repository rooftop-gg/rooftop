//! Updates: checking, the gate at startup, downloading, installing, what's new.
use crate::ui::*;

impl RooftopApp {
    pub fn is_update_sure_active(&self) -> bool {
        self.update_sure_until
            .is_some_and(|until| Instant::now() < until)
    }

    pub fn has_unread_whats_new(&self) -> bool {
        let app_ver = crate::version::app_version();
        app_ver > 0
            && updater::has_unseen_notes_for_app(
                &self.remote_release_notes,
                self.store.last_seen_version,
                app_ver,
            )
    }

    pub fn open_whats_new(&mut self) {
        self.active_modal = Some(ModalKind::WhatsNew);
        self.fetch_release_notes();
        let app_ver = crate::version::app_version();
        if app_ver > 0 && self.store.last_seen_version < app_ver {
            self.store.last_seen_version = app_ver;
            self.store.save();
        }
    }

    pub fn refresh_devices_and_updates(&mut self) {
        let http = self.http.clone();
        let lang = self.store.lang.code().to_string();
        let tx = self.account_tx();
        tokio::spawn(async move {
            if let Ok(list) = http.list_devices(&lang).await {
                let _ = tx.send(AsyncResult::DevicesLoaded(list));
            }
        });
        if !matches!(
            self.update_status,
            UpdateStatus::Checking
                | UpdateStatus::Downloading { .. }
                | UpdateStatus::Installing { .. }
        ) {
            self.check_for_updates(false);
        }
    }

    pub fn check_for_updates(&mut self, manual: bool) {
        self.check_for_updates_mode(if manual {
            UpdateCheckKind::Manual
        } else {
            UpdateCheckKind::Background
        });
    }

    pub fn check_for_updates_mode(&mut self, kind: UpdateCheckKind) {
        if matches!(self.update_status, UpdateStatus::Installing { .. }) {
            return;
        }
        if matches!(self.update_status, UpdateStatus::Downloading { .. }) {
            return;
        }
        if self.update_check_in_flight
            && matches!(kind, UpdateCheckKind::Background | UpdateCheckKind::PostCall)
        {
            return;
        }
        if kind.is_manual() && self.store.update_failed_version.take().is_some() {
            self.store.save();
        }
        if should_enter_checking_status(kind, &self.update_status) {
            self.update_status = UpdateStatus::Checking;
        }
        self.update_check_seq = self.update_check_seq.wrapping_add(1);
        let seq = self.update_check_seq;
        self.update_check_in_flight = true;
        self.last_update_check = Some(Instant::now());
        let client = self.http.updater_client.clone();
        let url = self.http.updates_url.clone();
        let tx = self.async_tx.clone();
        let timeout = kind.timeout();
        self.rt_handle.spawn(async move {
            let res = updater::check_manifest_with_timeout(&client, &url, timeout)
                .await
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::UpdateManifestChecked { kind, seq, res });
        });
    }

    pub fn dismiss_startup_update_gate(&mut self) {
        if matches!(self.startup_update_gate, StartupUpdateGate::Installing) {
            return;
        }
        self.startup_update_gate = StartupUpdateGate::Done;
        self.startup_update_started_at = None;
        self.update_auto_install = false;
        self.update_confirmed_leave_voice = false;
        if matches!(self.update_status, UpdateStatus::Checking) {
            self.update_status = UpdateStatus::Idle;
        }
    }

    pub(in crate::ui) fn clear_startup_gate(&mut self) {
        self.startup_update_gate = StartupUpdateGate::Done;
        self.startup_update_started_at = None;
        self.update_auto_install = false;
        self.update_confirmed_leave_voice = false;
    }

    pub(in crate::ui) fn enter_startup_gate(&mut self, gate: StartupUpdateGate, auto_install: bool) {
        self.startup_update_gate = gate;
        self.startup_update_started_at = Some(Instant::now());
        self.update_auto_install = auto_install;
    }

    pub(in crate::ui) fn handle_update_manifest_checked(
        &mut self,
        kind: UpdateCheckKind,
        seq: u64,
        res: Result<UpdateManifest, String>,
        cx: &mut Context<Self>,
    ) {
        if seq != self.update_check_seq {
            return;
        }
        self.update_check_in_flight = false;
        if matches!(self.update_status, UpdateStatus::Installing { .. }) {
            return;
        }
        let manual = kind.is_manual();
        let in_voice = self.active_voice_channel.is_some();
        let manifest = match res {
            Ok(m) => m,
            Err(err) => {
                self.update_check_fail_streak = self.update_check_fail_streak.saturating_add(1);
                crate::diag::log(format!("update check failed (kind={kind:?}): {err}"));
                if !self.store.ephemeral && !crate::ws::is_transient_network_error(&err) {
                    self.http.report_error_async("updater", format!("check(kind={kind:?}): {err}"));
                }
                let surface_failed = |this: &mut Self| {
                    let msg = Words::new(this.store.lang)
                        .t("Vérification indisponible", "Update check unavailable")
                        .to_string();
                    if !matches!(this.update_status, UpdateStatus::Ready { .. } | UpdateStatus::Installing { .. }) {
                        this.update_status = UpdateStatus::Failed(msg);
                    }
                };
                match kind {
                    UpdateCheckKind::Startup => {
                        self.clear_startup_gate();
                        if self.update_check_fail_streak >= 3 {
                            surface_failed(self);
                        } else if matches!(self.update_status, UpdateStatus::Checking) {
                            self.update_status = UpdateStatus::Idle;
                        }
                    }
                    UpdateCheckKind::PreInstall if self.startup_update_gate != StartupUpdateGate::Done => {
                        self.launch_staged_update_now(cx);
                    }
                    UpdateCheckKind::Manual => {
                        let msg = Words::new(self.store.lang)
                            .t("Vérification indisponible", "Update check unavailable")
                            .to_string();
                        if matches!(self.update_status, UpdateStatus::Ready { .. }) {
                            self.push_toast(msg);
                        } else {
                            self.update_status = UpdateStatus::Failed(msg);
                        }
                    }
                    _ => {
                        if self.update_check_fail_streak >= 3 {
                            surface_failed(self);
                        }
                    }
                }
                return;
            }
        };

        self.update_check_fail_streak = 0;
        self.last_manifest_ok_at = Some(Instant::now());
        if should_skip_auto_failed_update(self.store.update_failed_version.as_deref(), &manifest.version, manual) {
            if kind == UpdateCheckKind::Startup {
                self.clear_startup_gate();
            }
            return;
        }

        if should_supersede_update(&self.update_status, &manifest.version) {
            if self.store.update_failed_version.take().is_some() {
                self.store.save();
            }
            let staged_ready = match self.update_status.clone() {
                UpdateStatus::Ready { version, artifact_path } => Some((version, artifact_path)),
                _ => None,
            };
            match kind {
                UpdateCheckKind::Startup if self.startup_update_gate != StartupUpdateGate::Done => {
                    self.enter_startup_gate(StartupUpdateGate::Downloading, true);
                    self.fetch_release_notes();
                    self.start_update_download(manifest);
                }
                UpdateCheckKind::PreInstall if self.startup_update_gate != StartupUpdateGate::Done => {
                    if self.update_recheck_hops >= MAX_UPDATE_RECHECK_HOPS {
                        self.launch_staged_update_now(cx);
                        return;
                    }
                    if let Some((old_ver, old_path)) = staged_ready {
                        crate::diag::log(format!(
                            "updater packing pre-install {old_ver} -> {} (hop {})",
                            manifest.version,
                            self.update_recheck_hops + 1
                        ));
                        self.staged_fallback_update = Some((old_ver, old_path));
                    }
                    self.update_recheck_hops += 1;
                    self.enter_startup_gate(StartupUpdateGate::Downloading, true);
                    self.fetch_release_notes();
                    self.start_update_download(manifest);
                }
                _ if in_voice && kind != UpdateCheckKind::Manual => {
                    self.update_auto_install = false;
                    if staged_ready.is_some() {
                        self.update_newer_live_major = Some(manifest.major);
                    } else {
                        self.update_status = UpdateStatus::Deferred { manifest };
                    }
                }
                _ => {
                    if let Some((old_ver, old_path)) = staged_ready {
                        crate::diag::log(format!("updater superseding staged {old_ver} -> {}", manifest.version));
                        self.staged_fallback_update = Some((old_ver, old_path));
                    }
                    self.update_newer_live_major = None;
                    self.start_update_download(manifest);
                }
            }
            return;
        }

        if kind == UpdateCheckKind::PreInstall {
            self.update_newer_live_major = None;
            if self.startup_update_gate != StartupUpdateGate::Done {
                self.launch_staged_update_now(cx);
            }
            return;
        }
        if (!in_voice || kind == UpdateCheckKind::Manual)
            && let UpdateStatus::Deferred { manifest: deferred } = self.update_status.clone()
        {
            self.update_newer_live_major = None;
            self.start_update_download(deferred);
            return;
        }
        if kind == UpdateCheckKind::Startup {
            self.clear_startup_gate();
        }
        if !matches!(self.update_status, UpdateStatus::Ready { .. } | UpdateStatus::Deferred { .. }) {
            self.update_status = UpdateStatus::Current(manifest.version);
        }
    }

    pub fn start_update_download(&mut self, manifest: UpdateManifest) {
        self.update_status = UpdateStatus::Downloading {
            version: manifest.version.clone(),
            percent: 0,
        };
        let client = self.http.updater_client.clone();
        let url = self.http.updates_url.clone();
        let tx = self.async_tx.clone();
        self.rt_handle.spawn(async move {
            let tx_prog = tx.clone();
            match updater::download_and_verify(&client, &url, &manifest, move |version, percent| {
                let _ = tx_prog.send(AsyncResult::UpdateProgress {
                    version: version.to_string(),
                    percent,
                });
            })
            .await
            {
                Ok((version, artifact_path)) => {
                    let _ = tx.send(AsyncResult::UpdateReady {
                        version,
                        artifact_path,
                    });
                }
                Err(e) => {
                    let _ = tx.send(AsyncResult::UpdateFailed {
                        gone: e.is::<updater::UpdateFileGone>(),
                        // The whole chain: its top alone (« read download chunk ») hides why it was cut.
                        err: format!("{e:#}"),
                    });
                }
            }
        });
    }

    /// `pressUpdate()` ():
    /// If currently in a voice room or DM call, requires a second click within 5s ("End the call?").
    pub fn press_install_update(&mut self, cx: &mut Context<Self>) {
        if self.active_voice_channel.is_some() && !self.is_update_sure_active() {
            self.update_sure_until = Some(Instant::now() + Duration::from_secs(5));
            cx.notify();
            return;
        }
        self.update_sure_until = None;
        self.update_toast = None;
        self.update_confirmed_leave_voice = true;
        self.install_pending_update(cx);
    }

    pub fn install_pending_update(&mut self, cx: &mut Context<Self>) {
        let UpdateStatus::Ready { artifact_path, .. } = self.update_status.clone() else {
            return;
        };
        if !artifact_path.exists() {
            crate::diag::log(format!(
                "update artifact missing at {}, re-downloading latest release",
                artifact_path.display()
            ));
            self.update_status = UpdateStatus::Idle;
            self.update_toast = None;
            self.update_toast_seen_version = None;
            self.store.pending_resume = None;
            self.startup_update_gate = StartupUpdateGate::Checking;
            self.startup_update_started_at = Some(Instant::now());
            self.update_auto_install = true;
            self.update_recheck_hops = 0;
            self.check_for_updates_mode(UpdateCheckKind::Startup);
            cx.notify();
            return;
        }
        // If our last fresh manifest confirmation is older than 10s (or a newer build shipped while
        // in voice), do a fast 3s freshness check before restarting so the user always lands on the
        // newest release in a single restart (never 1 -> 2 -> 3).
        if should_recheck_before_install(
            self.last_manifest_ok_at.map(|t| t.elapsed()),
            self.update_newer_live_major.is_some(),
            self.update_recheck_hops,
        ) {
            self.startup_update_gate = StartupUpdateGate::Verifying;
            self.startup_update_started_at = Some(Instant::now());
            self.update_auto_install = true;
            self.update_recheck_hops = 0;
            self.check_for_updates_mode(UpdateCheckKind::PreInstall);
            cx.notify();
            return;
        }
        self.launch_staged_update_now(cx);
    }

    pub(in crate::ui) fn launch_staged_update_now(&mut self, cx: &mut Context<Self>) {
        if let UpdateStatus::Ready {
            version,
            artifact_path,
        } = self.update_status.clone()
        {
            if !artifact_path.exists() {
                self.update_status = UpdateStatus::Idle;
                self.startup_update_gate = StartupUpdateGate::Done;
                self.update_auto_install = false;
                self.check_for_updates(true);
                cx.notify();
                return;
            }
            // Lock out duplicate clicks immediately while GPUI drains `cx.quit()`.
            self.startup_update_gate = StartupUpdateGate::Installing;
            self.startup_update_started_at = Some(Instant::now());
            self.update_auto_install = false;
            self.update_confirmed_leave_voice = false;
            self.update_status = UpdateStatus::Installing {
                version: version.clone(),
            };
            cx.notify();
            // Capture where the user was BEFORE leaving voice and BEFORE launching the new process,
            // and do NOT re-save the store after `install_and_relaunch` succeeds so we never overwrite
            // the new process once it consumes `pending_resume`.
            let resume = self.capture_resume_state(cx);
            self.flush_startup_cache(true);
            self.save_recording_before_exit();
            self.store.pending_resume = resume;
            self.store.pending_update_target = Some(version.clone());
            self.store.save();
            // Clear the dirty-exit sentinel BEFORE spawning the replacement installer so Windows
            // silent NSIS termination never races `on_app_quit` and triggers a false `dirty_exit`.
            crate::crash_guard::mark_clean_exit();
            match updater::install_and_relaunch(&artifact_path, crate::version::pkg_version()) {
                Ok(()) => {
                    // Prevent the dying process from writing `state.json` again during teardown
                    // and clobbering the newly launched version consuming `pending_resume`.
                    self.store.ephemeral = true;
                    self.leave_voice_with_cue(false);
                    self.stop_mic_test();
                    self.stop_cam_preview();
                    self.watch_host.shutdown_sync();
                    crate::watch::shutdown_all_cdp_browsers_sync();
                    if let Some(handle) = self.overlay_window.take() {
                        let _ = handle.update(cx, |_, window, _| window.remove_window());
                    }
                    os_shell::destroy_system_tray();
                    cx.quit();
                }
                Err(e) => {
                    crate::crash_guard::restore_session_sentinel();
                    crate::recorder::clear_shutdown_request();
                    if !self.store.ephemeral {
                        self.http
                            .report_error_async("updater", format!("install: {e:#}"));
                    }
                    self.startup_update_gate = StartupUpdateGate::Done;
                    self.startup_update_started_at = None;
                    self.update_status = UpdateStatus::Ready {
                        version,
                        artifact_path,
                    };
                    self.store.pending_resume = None;
                    self.store.pending_update_target = None;
                    self.store.save();
                    let w = Words::new(self.store.lang);
                    self.push_toast(w.t("Installation impossible", "Install failed"));
                    cx.notify();
                }
            }
        }
    }

    pub fn fetch_release_notes(&self) {
        let client = self.http.client.clone();
        let url = self.http.updates_url.clone();
        let tx = self.async_tx.clone();
        self.rt_handle.spawn(async move {
            let res = updater::fetch_release_notes(&client, &url)
                .await
                .map_err(|e| format!("{e:#}"));
            let _ = tx.send(AsyncResult::ReleaseNotesLoaded(res));
        });
    }
}
