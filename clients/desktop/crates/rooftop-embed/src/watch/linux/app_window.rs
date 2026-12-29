//! The player in a browser window of its own, when there is no hidden screen.

use std::{
    sync::{Arc, atomic::Ordering},
    time::Duration,
};

use parking_lot::Mutex;

use super::{
    process::{ChildKillHandle, spawn_supervised_linux_command},
    profile::{ProfileDirGuard, prepare_watch_app_profile_dir},
};
use crate::watch::external_window::find_chromium_binaries;

/// Supervised non-CDP chromeless `--app` browser window on Linux.
/// Zero `--remote-debugging-port` and zero `--headless` (`navigator.webdriver === false`),
/// while preserving full Rooftop lifecycle ownership (clean stop on leave/quit/crash).
pub struct ManagedLinuxPlayer {
    alive: Arc<std::sync::atomic::AtomicBool>,
    kill_handle: Arc<Mutex<Option<Arc<ChildKillHandle>>>>,
    stop_tx: Option<tokio::sync::oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
}

impl ManagedLinuxPlayer {
    pub fn start(rt: &tokio::runtime::Handle, url: &str) -> Option<Self> {
        // Avoid spawning GUI browser windows in headless CI/test environments without a display.
        if std::env::var_os("DISPLAY").is_none() && std::env::var_os("WAYLAND_DISPLAY").is_none() {
            return None;
        }
        let bins = find_chromium_binaries();
        if bins.is_empty() {
            return None;
        }
        let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let kill_handle = Arc::new(Mutex::new(None));
        let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();
        let alive_bg = alive.clone();
        let kill_bg = kill_handle.clone();
        let url_owned = url.to_string();
        let task = rt.spawn(async move {
            run_supervised_app_window(bins, url_owned, alive_bg, kill_bg, stop_rx).await;
        });
        Some(Self {
            alive,
            kill_handle,
            stop_tx: Some(stop_tx),
            task: Some(task),
        })
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    pub fn stop(mut self, rt: &tokio::runtime::Handle) {
        self.alive.store(false, Ordering::Release);
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        let kill_slot = self.kill_handle.clone();
        if let Some(handle) = self.task.take() {
            let abort = handle.abort_handle();
            rt.spawn(async move {
                if tokio::time::timeout(Duration::from_millis(800), handle)
                    .await
                    .is_err()
                {
                    abort.abort();
                    if let Some(kh) = kill_slot.lock().take() {
                        kh.terminate_immediate_on_drop();
                    }
                }
            });
        }
    }

    pub fn stop_sync(mut self) {
        self.alive.store(false, Ordering::Release);
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.task.take() {
            handle.abort();
        }
        if let Some(kh) = self.kill_handle.lock().take() {
            kh.terminate_sync(Duration::from_millis(200));
        }
    }
}

impl Drop for ManagedLinuxPlayer {
    fn drop(&mut self) {
        self.alive.store(false, Ordering::Release);
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.task.take() {
            handle.abort();
            if let Some(kh) = self.kill_handle.lock().take() {
                kh.terminate_immediate_on_drop();
            }
        }
    }
}

async fn run_supervised_app_window(
    bins: Vec<String>,
    url: String,
    alive: Arc<std::sync::atomic::AtomicBool>,
    kill_slot: Arc<Mutex<Option<Arc<ChildKillHandle>>>>,
    mut stop_rx: tokio::sync::oneshot::Receiver<()>,
) {
    let mut spawned: Option<(tokio::process::Child, Arc<ChildKillHandle>, ProfileDirGuard)> = None;
    let app_arg = format!("--app={url}");
    for bin in &bins {
        let profile_guard = prepare_watch_app_profile_dir(bin);
        let user_data_arg = format!("--user-data-dir={}", profile_guard.path.display());
        let args: [&str; 14] = [
            &app_arg,
            &user_data_arg,
            "--autoplay-policy=no-user-gesture-required",
            "--disable-features=Translate",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-mode",
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-sync",
            "--ozone-platform-hint=auto",
            "--enable-features=WaylandFractionalScaleV1",
            "--window-size=1120,650",
        ];
        match spawn_supervised_linux_command(bin, &args) {
            Ok((mut child, kh)) => {
                *kill_slot.lock() = Some(kh.clone());
                // Probe briefly so a broken first browser wrapper that exits immediately
                // falls through to the next installed browser candidate.
                let early = tokio::select! {
                    status = child.wait() => Some(status),
                    _ = &mut stop_rx => {
                        kh.terminate_async(&mut child).await;
                        let _ = kill_slot.lock().take();
                        alive.store(false, Ordering::Release);
                        return;
                    }
                    _ = tokio::time::sleep(Duration::from_millis(450)) => None,
                };
                if let Some(status) = early {
                    kh.mark_reaped_and_unregister();
                    let _ = kill_slot.lock().take();
                    if status.ok().is_some_and(|s| s.success()) {
                        // Clean handoff or immediate user close; do not spawn a duplicate window.
                        alive.store(false, Ordering::Release);
                        return;
                    }
                    rooftop_core::diag::log(format!(
                        "watch app browser exited early ({bin}); trying next candidate"
                    ));
                    continue;
                }
                spawned = Some((child, kh, profile_guard));
                break;
            }
            Err(err) => {
                rooftop_core::diag::log(format!("watch app browser spawn failed ({bin}): {err}"));
            }
        }
    }
    let Some((mut child, kh, _profile_guard)) = spawned else {
        alive.store(false, Ordering::Release);
        return;
    };
    let stderr_drain = child.stderr.take().map(|stderr| {
        tokio::spawn(async move {
            use tokio::io::AsyncReadExt;
            let mut reader = stderr;
            let mut buf = [0u8; 1024];
            while let Ok(n) = reader.read(&mut buf).await {
                if n == 0 {
                    break;
                }
            }
        })
    });

    tokio::select! {
        _ = child.wait() => {
            kh.mark_reaped_and_unregister();
        }
        _ = &mut stop_rx => {
            kh.terminate_async(&mut child).await;
        }
    }
    if let Some(t) = stderr_drain {
        t.abort();
    }
    let _ = kill_slot.lock().take();
    alive.store(false, Ordering::Release);
}
