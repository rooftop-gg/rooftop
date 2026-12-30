//! Updates: when to look for one, when to say it, when to install it.
use super::*;

/// startup / pre-install update gate phase.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum StartupUpdateGate {
    /// Gate is inactive; the normal Rooftop UI is shown.
    #[default]
    Done,
    /// Checking the update feed immediately on launch (bounded timeout).
    Checking,
    /// Downloading the latest packed release before entering / restarting the app.
    Downloading,
    /// Verifying the manifest is still the absolute latest before spawning the installer.
    Verifying,
    /// Installer launched; waiting for clean exit and relaunch.
    Installing,
}

/// Origin of a manifest check, controlling timeout, voice deferral, and auto-install behavior.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateCheckKind {
    Background,
    Manual,
    Startup,
    PreInstall,
    PostCall,
}

impl UpdateCheckKind {
    pub(super) fn is_manual(self) -> bool {
        matches!(self, Self::Manual | Self::PreInstall)
    }

    pub(super) fn timeout(self) -> Duration {
        match self {
            Self::Startup => Duration::from_millis(3_500),
            Self::PreInstall => Duration::from_secs(3),
            Self::Background | Self::Manual | Self::PostCall => Duration::from_secs(15),
        }
    }
}

pub(super) const MAX_UPDATE_RECHECK_HOPS: u8 = 2;

pub(super) const UPDATE_MANIFEST_FRESH_WINDOW: Duration = Duration::from_secs(10);

pub(super) const UPDATE_TOAST_DISMISS_COOLDOWN: Duration = Duration::from_secs(900);

pub(super) const STARTUP_GATE_WATCHDOG: Duration = Duration::from_secs(4);

/// Returns true if `manifest_version` is strictly newer than both the running binary AND any
/// already-staged (`Ready`) or `Deferred` release so the client jumps straight to the latest
/// version in a single restart (e.g. 12 -> 17 instead of 12 -> 13 -> 17).
pub(super) fn should_skip_auto_failed_update(
    failed_version: Option<&str>,
    manifest_version: &str,
    manual: bool,
) -> bool {
    if manual {
        return false;
    }
    failed_version.is_some_and(|v| updater::parse_semver(manifest_version) <= updater::parse_semver(v))
}

pub(super) fn should_supersede_update(status: &UpdateStatus, manifest_version: &str) -> bool {
    let incoming = updater::parse_semver(manifest_version);
    let running = updater::parse_semver(crate::version::pkg_version());
    if incoming <= running {
        return false;
    }
    match status {
        UpdateStatus::Ready { version, .. } => incoming > updater::parse_semver(version),
        UpdateStatus::Deferred { manifest } => incoming > updater::parse_semver(&manifest.version),
        _ => true,
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn should_run_startup_update_gate(
    ephemeral: bool,
    has_scene: bool,
    start_minimized: bool,
    auto_join_voice: bool,
    just_updated: bool,
    is_debug_build: bool,
    skip_env: bool,
    force_env: bool,
) -> bool {
    if ephemeral || has_scene || start_minimized || auto_join_voice || skip_env {
        return false;
    }
    if force_env {
        return true;
    }
    if is_debug_build || just_updated {
        return false;
    }
    true
}

pub(super) fn should_enter_checking_status(kind: UpdateCheckKind, status: &UpdateStatus) -> bool {
    match kind {
        UpdateCheckKind::Manual => !matches!(status, UpdateStatus::Ready { .. } | UpdateStatus::Deferred { .. }),
        UpdateCheckKind::Startup => !matches!(
            status,
            UpdateStatus::Ready { .. } | UpdateStatus::Deferred { .. } | UpdateStatus::Failed(_)
        ),
        _ => false,
    }
}

pub(super) fn should_recheck_before_install(
    since_last_ok: Option<Duration>,
    saw_newer_live_in_voice: bool,
    recheck_hops: u8,
) -> bool {
    if recheck_hops >= MAX_UPDATE_RECHECK_HOPS {
        return false;
    }
    if saw_newer_live_in_voice {
        return true;
    }
    match since_last_ok {
        None => true,
        Some(elapsed) => elapsed >= UPDATE_MANIFEST_FRESH_WINDOW,
    }
}

/// What someone reads of a failed download, never the words of the error: the connection when it is the cause,
/// else nothing more than « update failed ».
pub(super) fn said_of_update_failure(err: &str, w: Words) -> String {
    if crate::ws::is_transient_network_error(err) {
        w.t("Pas de réponse du serveur : vérifie ta connexion.", "No server response: check your connection.").to_string()
    } else {
        String::new()
    }
}

/// A file gone once is a release replaced meanwhile, and the next check settles it: only a second time is worth a report.
pub(super) fn should_report_update_failure(err: &str, gone: bool, gone_before: bool) -> bool {
    !crate::ws::is_transient_network_error(err) && (!gone || gone_before)
}

pub(super) fn should_show_update_toast(
    not_on_door: bool,
    seen_version: Option<&str>,
    version: &str,
    since_dismissed: Option<Duration>,
) -> bool {
    if !not_on_door || seen_version == Some(version) {
        return false;
    }
    !since_dismissed.is_some_and(|d| d < UPDATE_TOAST_DISMISS_COOLDOWN)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn should_auto_open_whats_new(
    pending: bool,
    ephemeral: bool,
    has_scene: bool,
    gate: StartupUpdateGate,
    view: &ActiveView,
    has_modal: bool,
    has_resume_pending: bool,
    in_voice: bool,
) -> bool {
    pending
        && !ephemeral
        && !has_scene
        && gate == StartupUpdateGate::Done
        && *view != ActiveView::Door
        && !has_modal
        && !has_resume_pending
        && !in_voice
}
