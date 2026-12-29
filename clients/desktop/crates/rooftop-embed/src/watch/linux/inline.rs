//! The player drawn inside the app: a browser in a hidden screen (Xvfb) of its own.

use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

use parking_lot::Mutex;

use super::{
    process::{ChildKillHandle, spawn_supervised_xvfb_browser},
    profile::{ProfileDirGuard, prepare_watch_profile_dir},
    x11::run_x11_capture_and_input_loop,
};
use crate::watch::{
    external_window::find_chromium_binaries,
    surface::{WatchInputEvent, WatchSurfaceFrame, WatchSurfaceStatus},
};

pub fn find_xvfb_binary() -> Option<String> {
    if let Ok(v) = std::env::var("ROOFTOP_WATCH_NO_XVFB") {
        let low = v.trim().to_ascii_lowercase();
        if low == "1" || low == "true" || low == "yes" {
            return None;
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join("Xvfb");
            if p.is_file() {
                return Some(p.to_string_lossy().into_owned());
            }
        }
    }
    for fixed in ["/usr/bin/Xvfb", "/usr/local/bin/Xvfb"] {
        if Path::new(fixed).is_file() {
            return Some(fixed.to_string());
        }
    }
    None
}

pub fn can_use_linux_inline_surface() -> bool {
    find_xvfb_binary().is_some() && !find_chromium_binaries().is_empty()
}

pub(super) fn pick_free_x_display() -> Option<u32> {
    let base = 70 + (std::process::id() % 40);
    for offset in 0..70u32 {
        let d = 70 + ((base - 70 + offset) % 70);
        let lock = format!("/tmp/.X{d}-lock");
        let sock = format!("/tmp/.X11-unix/X{d}");
        if !Path::new(&lock).exists() && !Path::new(&sock).exists() {
            return Some(d);
        }
    }
    None
}

/// True inline Linux Watch Together surface: runs real non-CDP, non-headless Chromium/Brave
/// inside a private hidden `Xvfb` display under one supervised process group, captures BGRA
/// frames directly with pure-Rust `x11rb`, and forwards mouse/scroll/keyboard events via XTest.
pub struct ManagedLinuxInlineSurface {
    alive: Arc<std::sync::atomic::AtomicBool>,
    status: Arc<std::sync::atomic::AtomicU8>,
    latest_frame: Arc<Mutex<Option<WatchSurfaceFrame>>>,
    input_tx: std::sync::mpsc::SyncSender<WatchInputEvent>,
    kill_handle: Arc<Mutex<Option<Arc<ChildKillHandle>>>>,
    stop_flag: Arc<std::sync::atomic::AtomicBool>,
    stop_tx: Option<tokio::sync::oneshot::Sender<()>>,
    task: Option<tokio::task::JoinHandle<()>>,
    capture_thread: Option<std::thread::JoinHandle<()>>,
}

const SURFACE_STARTING: u8 = 1;

pub(super) const SURFACE_READY: u8 = 2;

pub(super) const SURFACE_FAILED: u8 = 3;

impl ManagedLinuxInlineSurface {
    pub fn start(
        rt: &tokio::runtime::Handle,
        embed_url: &str,
        bridge_connected: Arc<AtomicUsize>,
    ) -> Option<Self> {
        // Avoid spawning real browser processes during headless CI/unit tests without a desktop session.
        if std::env::var_os("DISPLAY").is_none() && std::env::var_os("WAYLAND_DISPLAY").is_none() {
            return None;
        }
        let xvfb_bin = find_xvfb_binary()?;
        let bins = find_chromium_binaries();
        if bins.is_empty() {
            return None;
        }
        let display = pick_free_x_display()?;
        let width = 1280u32;
        let height = 720u32;

        let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let status = Arc::new(std::sync::atomic::AtomicU8::new(SURFACE_STARTING));
        let latest_frame = Arc::new(Mutex::new(None));
        let kill_handle = Arc::new(Mutex::new(None));
        let stop_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (input_tx, input_rx) = std::sync::mpsc::sync_channel::<WatchInputEvent>(128);
        let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();

        let alive_bg = alive.clone();
        let status_bg = status.clone();
        let kill_bg = kill_handle.clone();
        let stop_bg = stop_flag.clone();
        let url_owned = embed_url.to_string();
        let task = rt.spawn(async move {
            run_supervised_xvfb_browser_task(
                xvfb_bin, display, width, height, bins, url_owned, alive_bg, status_bg, kill_bg,
                stop_bg, stop_rx,
            )
            .await;
        });

        let alive_cap = alive.clone();
        let status_cap = status.clone();
        let frame_cap = latest_frame.clone();
        let stop_cap = stop_flag.clone();
        let capture_thread = std::thread::Builder::new()
            .name("rooftop-watch-x11".to_string())
            .spawn(move || {
                run_x11_capture_and_input_loop(
                    display,
                    width,
                    height,
                    alive_cap,
                    stop_cap,
                    status_cap,
                    frame_cap,
                    bridge_connected,
                    input_rx,
                );
            })
            .ok();

        Some(Self {
            alive,
            status,
            latest_frame,
            input_tx,
            kill_handle,
            stop_flag,
            stop_tx: Some(stop_tx),
            task: Some(task),
            capture_thread,
        })
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    pub fn status(&self) -> WatchSurfaceStatus {
        match self.status.load(Ordering::Acquire) {
            SURFACE_STARTING => WatchSurfaceStatus::Starting,
            SURFACE_READY => WatchSurfaceStatus::Ready,
            SURFACE_FAILED => WatchSurfaceStatus::Failed,
            _ => WatchSurfaceStatus::Idle,
        }
    }

    pub fn latest_frame(&self) -> Option<WatchSurfaceFrame> {
        self.latest_frame.lock().clone()
    }

    pub fn send_input(&self, ev: WatchInputEvent) {
        let _ = self.input_tx.try_send(ev);
    }

    pub fn stop(mut self, rt: &tokio::runtime::Handle) {
        self.stop_flag.store(true, Ordering::Release);
        self.alive.store(false, Ordering::Release);
        let _ = self.input_tx.try_send(WatchInputEvent::Stop);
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
        let _ = self.capture_thread.take();
    }

    pub fn stop_sync(mut self) {
        self.stop_flag.store(true, Ordering::Release);
        self.alive.store(false, Ordering::Release);
        let _ = self.input_tx.try_send(WatchInputEvent::Stop);
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
        if let Some(handle) = self.task.take() {
            handle.abort();
        }
        if let Some(kh) = self.kill_handle.lock().take() {
            kh.terminate_sync(Duration::from_millis(200));
        }
        if let Some(th) = self.capture_thread.take() {
            let _ = th.join();
        }
    }
}

impl Drop for ManagedLinuxInlineSurface {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
        self.alive.store(false, Ordering::Release);
        let _ = self.input_tx.try_send(WatchInputEvent::Stop);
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

#[allow(clippy::too_many_arguments)]
async fn run_supervised_xvfb_browser_task(
    xvfb_bin: String,
    display: u32,
    width: u32,
    height: u32,
    bins: Vec<String>,
    embed_url: String,
    alive: Arc<std::sync::atomic::AtomicBool>,
    status: Arc<std::sync::atomic::AtomicU8>,
    kill_slot: Arc<Mutex<Option<Arc<ChildKillHandle>>>>,
    stop_flag: Arc<std::sync::atomic::AtomicBool>,
    mut stop_rx: tokio::sync::oneshot::Receiver<()>,
) {
    let mut spawned: Option<(tokio::process::Child, Arc<ChildKillHandle>, ProfileDirGuard)> = None;
    let app_arg = format!("--app={embed_url}");
    let size_arg = format!("--window-size={width},{height}");
    for bin in &bins {
        let profile_guard = prepare_watch_profile_dir(bin, "watch-inline-");
        let user_data_arg = format!("--user-data-dir={}", profile_guard.path.display());
        let args: [&str; 18] = [
            &app_arg,
            &user_data_arg,
            "--ozone-platform=x11",
            "--kiosk",
            "--window-position=0,0",
            &size_arg,
            "--autoplay-policy=no-user-gesture-required",
            "--disable-features=Translate",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-mode",
            "--disable-background-timer-throttling",
            "--disable-backgrounding-occluded-windows",
            "--disable-renderer-backgrounding",
            "--disable-sync",
            "--disable-infobars",
            "--disable-session-crashed-bubble",
            "--disable-notifications",
        ];
        match spawn_supervised_xvfb_browser(&xvfb_bin, display, width, height, bin, &args) {
            Ok((mut child, kh)) => {
                *kill_slot.lock() = Some(kh.clone());
                let early = tokio::select! {
                    st = child.wait() => Some(st),
                    _ = &mut stop_rx => {
                        kh.terminate_async(&mut child).await;
                        let _ = kill_slot.lock().take();
                        alive.store(false, Ordering::Release);
                        return;
                    }
                    _ = tokio::time::sleep(Duration::from_millis(650)) => None,
                };
                if let Some(_early_st) = early {
                    kh.mark_reaped_and_unregister();
                    let _ = kill_slot.lock().take();
                    rooftop_core::diag::log(format!(
                        "inline watch xvfb browser exited early ({bin}); trying next candidate"
                    ));
                    continue;
                }
                spawned = Some((child, kh, profile_guard));
                break;
            }
            Err(err) => {
                rooftop_core::diag::log(format!(
                    "inline watch xvfb browser spawn failed ({bin}): {err}"
                ));
            }
        }
    }
    let Some((mut child, kh, _profile_guard)) = spawned else {
        if !stop_flag.load(Ordering::Acquire) {
            status.store(SURFACE_FAILED, Ordering::Release);
        }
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
            if !stop_flag.load(Ordering::Acquire)
                && status.load(Ordering::Acquire) != SURFACE_READY
            {
                status.store(SURFACE_FAILED, Ordering::Release);
            }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::watch::linux::LINUX_SUPERVISOR_TEST_LOCK;

    #[test]
    fn xvfb_inline_supervisor_connects_captures_x11_frame_and_cleans_up() {
        let _guard = LINUX_SUPERVISOR_TEST_LOCK.lock();
        let Some(xvfb_bin) = find_xvfb_binary() else {
            return;
        };
        let disp = pick_free_x_display().expect("free X display");
        let rt = tokio::runtime::Runtime::new().unwrap();
        let _rt_guard = rt.enter();

        let (mut child, kh) = rt.block_on(async {
            spawn_supervised_xvfb_browser(&xvfb_bin, disp, 320, 180, "/bin/sh", &["-c", "sleep 30"])
                .expect("spawn supervised xvfb")
        });

        let disp_str = format!(":{disp}");
        let sock_path = format!("/tmp/.X11-unix/X{disp}");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
        let mut captured_ok = false;
        while std::time::Instant::now() < deadline {
            if std::path::Path::new(&sock_path).exists() {
                if let Ok((conn, screen_num)) = x11rb::connect(Some(&disp_str)) {
                    use x11rb::connection::Connection as _;
                    use x11rb::protocol::xproto::{ConnectionExt as _, ImageFormat};
                    let screen = &conn.setup().roots[screen_num];
                    assert_eq!(screen.width_in_pixels, 320);
                    assert_eq!(screen.height_in_pixels, 180);
                    let reply = conn
                        .get_image(ImageFormat::Z_PIXMAP, screen.root, 0, 0, 320, 180, !0)
                        .unwrap()
                        .reply()
                        .unwrap();
                    assert_eq!(reply.data.len(), 320 * 180 * 4);
                    let mut bgra = reply.data;
                    for px in bgra.chunks_exact_mut(4) {
                        px[3] = 255;
                    }
                    assert!(rooftop_rtc::video::bgra_to_render_image(320, 180, bgra).is_some());
                    captured_ok = true;
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        assert!(
            captured_ok,
            "expected x11rb capture from supervised Xvfb :{disp}"
        );

        kh.terminate_sync(std::time::Duration::from_millis(800));
        let _ = rt.block_on(tokio::time::timeout(
            std::time::Duration::from_secs(2),
            child.wait(),
        ));
        let clean_deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
        while std::time::Instant::now() < clean_deadline
            && std::path::Path::new(&sock_path).exists()
        {
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        assert!(
            !std::path::Path::new(&sock_path).exists(),
            "Xvfb socket {sock_path} should be cleaned up on terminate_sync"
        );
    }

    /// The first browser quits 0.4 s after its screen opened: the picture must come from the second one's screen.
    #[test]
    fn the_picture_follows_the_next_browser_when_the_first_quits_at_once() {
        let _guard = LINUX_SUPERVISOR_TEST_LOCK.lock();
        let Some(xvfb_bin) = find_xvfb_binary() else {
            return;
        };
        let display = pick_free_x_display().expect("free X display");
        let dir = std::env::temp_dir().join(format!("rooftop-next-browser-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let second_runs = dir.join("second-runs");
        let script = |name: &str, body: String| {
            use std::os::unix::fs::PermissionsExt;
            let path = dir.join(name);
            std::fs::write(&path, format!("#!/bin/sh\n{body}\n")).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
            path.to_string_lossy().into_owned()
        };
        let bins = vec![
            script("rooftop-test-quits", "sleep 0.4; exit 1".to_string()),
            script(
                "rooftop-test-stays",
                format!("touch '{}'; sleep 30", second_runs.display()),
            ),
        ];

        let rt = tokio::runtime::Runtime::new().unwrap();
        let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let status = Arc::new(std::sync::atomic::AtomicU8::new(SURFACE_STARTING));
        let stop_flag = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let latest_frame = Arc::new(Mutex::new(None));
        let kill_handle = Arc::new(Mutex::new(None));
        let connected = Arc::new(AtomicUsize::new(0));
        let (_input_tx, input_rx) = std::sync::mpsc::sync_channel::<WatchInputEvent>(8);
        let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();
        let task = rt.spawn(run_supervised_xvfb_browser_task(
            xvfb_bin,
            display,
            320,
            180,
            bins.clone(),
            "http://127.0.0.1:9/".to_string(),
            alive.clone(),
            status.clone(),
            kill_handle,
            stop_flag.clone(),
            stop_rx,
        ));
        let capture = {
            let (alive, stop_flag, status) = (alive.clone(), stop_flag.clone(), status.clone());
            let (latest_frame, connected) = (latest_frame.clone(), connected.clone());
            std::thread::spawn(move || {
                run_x11_capture_and_input_loop(
                    display,
                    320,
                    180,
                    alive,
                    stop_flag,
                    status,
                    latest_frame,
                    connected,
                    input_rx,
                )
            })
        };

        let until = |ok: &dyn Fn() -> bool| {
            let end = std::time::Instant::now() + Duration::from_secs(5);
            while !ok() && std::time::Instant::now() < end {
                std::thread::sleep(Duration::from_millis(20));
            }
            ok()
        };
        let second_ran = until(&|| second_runs.exists());
        // From here the page counts as open: the next picture read is shown.
        connected.store(1, Ordering::Release);
        let shown = until(&|| status.load(Ordering::Acquire) == SURFACE_READY);
        let has_frame = latest_frame.lock().is_some();

        stop_flag.store(true, Ordering::Release);
        let _ = stop_tx.send(());
        let _ = rt.block_on(async { tokio::time::timeout(Duration::from_secs(3), task).await });
        let _ = capture.join();
        let _ = std::fs::remove_dir_all(&dir);
        for bin in &bins {
            let left = prepare_watch_profile_dir(bin, "watch-inline-").path.clone();
            let _ = std::fs::remove_dir_all(left);
        }

        assert!(second_ran, "the second browser was started");
        assert!(shown && has_frame, "the second browser's screen is shown");
    }
}
