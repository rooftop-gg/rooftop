//! What comes back about updates, desktop notifications and what was missed.
use super::*;

impl RooftopApp {
    /// Installs a downloaded update now, or offers it with a toast and a desktop notice.
    pub(super) fn on_update_ready(&mut self, version: String, artifact_path: std::path::PathBuf, cx: &mut Context<Self>) {
        self.update_file_gone = false;
        if matches!(self.update_status, UpdateStatus::Installing { .. }) {
            // Already restarting to apply an update.
        } else {
            if let Some((_, old_path)) = self.staged_fallback_update.take() {
                if old_path != artifact_path {
                    let _ = std::fs::remove_file(old_path);
                }
            }
            self.update_newer_live_major = None;
            self.update_status = UpdateStatus::Ready {
                version: version.clone(),
                artifact_path,
            };
            if self.update_auto_install
                && (self.active_voice_channel.is_none() || self.update_confirmed_leave_voice)
            {
                if should_recheck_before_install(
                    self.last_manifest_ok_at.map(|t| t.elapsed()),
                    false,
                    self.update_recheck_hops,
                ) {
                    self.startup_update_gate = StartupUpdateGate::Verifying;
                    self.startup_update_started_at = Some(Instant::now());
                    self.check_for_updates_mode(UpdateCheckKind::PreInstall);
                } else {
                    self.launch_staged_update_now(cx);
                }
            } else {
                // Never leave the overlay stuck if the user joined a call without confirming leave.
                if self.startup_update_gate != StartupUpdateGate::Done {
                    self.clear_startup_gate();
                }
                let short = updater::short_ver(&version).to_string();
                self.fetch_release_notes();
                if should_show_update_toast(
                    self.active_view != ActiveView::Door,
                    self.update_toast_seen_version.as_deref(),
                    &version,
                    self.update_toast_dismissed_at.map(|t| t.elapsed()),
                ) {
                    self.update_toast_seen_version = Some(version.clone());
                    self.update_toast =
                        Some((version.clone(), Instant::now() + Duration::from_secs(20)));
                }
                if !self.last_window_focused
                    && self.store.notify_desktop
                    && self.effective_alert_status() != PresenceStatus::Busy
                    && self.notified_update_version.as_deref() != Some(version.as_str())
                {
                    self.notified_update_version = Some(version);
                    let w = Words::new(self.store.lang);
                    os_shell::notify_desktop(
                        &format!("Rooftop {short}"),
                        w.t(
                            "Prête à installer : ouvre Rooftop pour voir les nouveautés.",
                            "Ready to install: open Rooftop to see what's new.",
                        ),
                    );
                }
            }
        }
    }

    /// Reports a failed update download and falls back to the build already staged.
    pub(super) fn on_update_failed(&mut self, err: String, gone: bool) {
        crate::diag::log(format!("update download failed: {err}"));
        let gone_before = self.update_file_gone;
        self.update_file_gone |= gone;
        if !self.store.ephemeral && should_report_update_failure(&err, gone, gone_before) {
            self.http
                .report_error_async("updater", format!("download: {err}"));
        }
        let said = said_of_update_failure(&err, Words::new(self.store.lang));
        let was_gate = self.startup_update_gate != StartupUpdateGate::Done;
        self.clear_startup_gate();
        if !matches!(self.update_status, UpdateStatus::Installing { .. }) {
            if let Some((old_ver, old_path)) = self.staged_fallback_update.take() {
                if old_path.exists() {
                    self.update_status = UpdateStatus::Ready {
                        version: old_ver,
                        artifact_path: old_path,
                    };
                    if was_gate {
                        let w = Words::new(self.store.lang);
                        self.push_toast(w.t(
                            "Nouvelle version indisponible ; la version précédente reste prête.",
                            "Latest update failed to download; the previous version is still ready.",
                        ));
                    }
                } else {
                    self.update_status = UpdateStatus::Failed(said);
                }
            } else {
                self.update_status = UpdateStatus::Failed(said);
            }
        }
    }

    /// Shows whether the system took the test desktop notification.
    pub(super) fn on_desktop_notif_tested(&mut self, res: Result<(), String>) {
        let w = Words::new(self.store.lang);
        self.desktop_notif_test_busy = false;
        match res {
            Ok(()) => {
                let msg = w
                    .t(
                        "Envoyée au système avec succès.",
                        "Delivered to your OS successfully.",
                    )
                    .to_string();
                self.desktop_notif_test_verdict = Some((true, msg));
                self.push_toast(w.t(
                    "Notification système envoyée",
                    "System notification sent",
                ));
            }
            Err(err) => {
                let msg = format!(
                    "{} ({err})",
                    w.t("Refusée par le système", "Blocked by your OS")
                );
                self.desktop_notif_test_verdict = Some((false, msg));
                self.push_toast(w.t(
                    "Notification système bloquée par l'OS",
                    "System notification blocked by OS",
                ));
            }
        }
    }

    /// Stores multi-server Home Catch-up rows (`GET /api/home/catchup`) and records the first load.
    pub(super) fn on_catchup_loaded(
        &mut self,
        epoch: u64,
        requested_server: Option<String>,
        fallback_slug: Option<String>,
        res: Result<(HomeCatchupResponse, bool), String>,
    ) {
        if epoch != self.catchup_gen {
            return;
        }
        self.catchup_in_flight = false;
        self.last_catchup_at = Some(Instant::now());
        match res {
            Ok((resp, from_fallback)) => {
                self.catchup_error = false;
                let fresh_servers = resp.servers.clone();
                if let (false, Some(slug)) = (from_fallback, requested_server.as_deref()) {
                    self.catchup_items.retain(|it| it.server_slug != slug);
                    self.catchup_items.extend(resp.items);
                    super::super::super::home_catchup::sort_catchup_items(&mut self.catchup_items);
                    self.catchup_servers = resp.servers;
                } else if from_fallback && (self.catchup_servers.len() > 1 || !self.catchup_items.is_empty()) {
                    let mut fallback_slugs: HashSet<String> = resp
                        .servers
                        .iter()
                        .map(|s| s.slug.clone())
                        .chain(resp.items.iter().map(|it| it.server_slug.clone()))
                        .collect();
                    if let Some(orig) = fallback_slug {
                        fallback_slugs.insert(orig);
                    }
                    self.catchup_items.retain(|it| !fallback_slugs.contains(&it.server_slug));
                    self.catchup_items.extend(resp.items);
                    super::super::super::home_catchup::sort_catchup_items(&mut self.catchup_items);
                    self.catchup_items.truncate(40);
                    for sv in resp.servers {
                        if let Some(existing) = self.catchup_servers.iter_mut().find(|s| s.slug == sv.slug) {
                            *existing = sv;
                        } else {
                            self.catchup_servers.push(sv);
                        }
                    }
                } else {
                    self.catchup_items = resp.items;
                    self.catchup_servers = resp.servers;
                }
                self.sync_spaces_from_catchup(&fresh_servers);
                if self.active_view == ActiveView::Home {
                    self.store.feed_last_seen = unix_now_ms();
                    self.store.save();
                }
                if !self.feed_loaded_once {
                    self.feed_loaded_once = true;
                    let has_human_friends = self
                        .friends
                        .iter()
                        .any(|f| !f.official && !f.id.starts_with("sys-"));
                    let mode = if self.catchup_items.is_empty() && !has_human_friends {
                        "j0"
                    } else {
                        "normal"
                    };
                    self.send_telemetry("ux_feed_loaded", mode.to_string());
                }
            }
            Err(_) => {
                self.catchup_error = true;
            }
        }
        if self.catchup_dirty {
            self.catchup_dirty = false;
            self.refresh_home_feed();
        }
    }
}
