//! Sharing the screen: a thread takes the pictures, sends them and shows one's own, until it is stopped.

use livekit::webrtc::{
    video_frame::{I420Buffer, VideoBuffer, VideoFrame, VideoRotation},
    video_source::{VideoResolution, native::NativeVideoSource},
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

#[cfg(target_os = "windows")]
use super::pace::WinTimerResolutionGuard;
#[cfg(target_os = "linux")]
use super::wayland::{WaylandPortalSession, run_linux_wayland_portal_capture};
use super::{
    awake::{KeepAwake, ScreenOff},
    away::{Away, WindowAway, paused_picture, waiting_picture},
    desktop_capture,
    pace::{CaptureBeat, FrameTimer},
    picture::{DecodedVideoFrame, bgra_to_render_image},
    pixels::{fit_aspect_even, i420_to_bgra, packed4_to_scaled_i420, rgba_to_i420},
    stats::{
        CaptureGate, PREVIEW_MODE_OFF, VideoStats, encode_i420_preview_jpeg,
        should_emit_local_preview,
    },
    targets::{is_target_window_alive, is_target_window_minimized},
};

pub const SMOOTH_WIDTH: u32 = 1920;
pub const SMOOTH_HEIGHT: u32 = 1080;
pub const SHARP_WIDTH: u32 = 3840;
pub const SHARP_HEIGHT: u32 = 2160;

pub struct ScreenShareHandle {
    stop: Arc<AtomicBool>,
    capture_gate: Arc<CaptureGate>,
    quit_hook: Arc<parking_lot::Mutex<Option<Box<dyn FnOnce() + Send>>>>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl ScreenShareHandle {
    pub async fn stop_async(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.capture_gate.wake();
        if let Some(quit) = self.quit_hook.lock().take() {
            quit();
        }
        if let Some(join) = self.join.take() {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = join.join();
            })
            .await;
        }
    }
}

impl Drop for ScreenShareHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        self.capture_gate.wake();
        if let Some(quit) = self.quit_hook.lock().take() {
            quit();
        }
    }
}

/// What the screen's video source says it gives: the chosen size, 16:9 (smaller sources send less).
pub fn screen_video_resolution(choice: rooftop_core::screen_quality::Choice) -> VideoResolution {
    VideoResolution {
        width: (choice.size * 16 / 9 + 1) & !1,
        height: choice.size,
    }
}

/// Open the continuous capture of the source chosen in xcap's list (see `desktop_capture`).
fn open_continuous_capture(
    window: Option<&xcap::Window>,
    window_id_fallback: Option<u32>,
    monitor: Option<&xcap::Monitor>,
    max_w: u32,
    max_h: u32,
) -> Option<desktop_capture::ContinuousCapture> {
    use desktop_capture::{ScreenKey, Wanted};
    let wanted = if let Some(win) = window {
        Wanted::Window(win.id().ok()? as u64)
    } else if let Some(wid) = window_id_fallback {
        Wanted::Window(wid as u64)
    } else {
        let mon = monitor?;
        // macOS: ScreenCaptureKit takes the first display, right only with a single screen.
        // Windows and X11: libwebrtc counts screens its own way, they meet on the name (device
        // name, RandR output name).
        if cfg!(target_os = "macos") {
            let screens_on_system = xcap::Monitor::all().map(|l| l.len()).unwrap_or(0);
            Wanted::Screen(ScreenKey::OnlyScreen { screens_on_system })
        } else {
            Wanted::Screen(ScreenKey::Name(mon.name().unwrap_or_default()))
        }
    };
    let opened = desktop_capture::ContinuousCapture::open(&wanted, max_w, max_h);
    rooftop_core::diag::log(format!(
        "desktop capture {:?}: {}",
        wanted,
        opened.as_ref().map_or("unavailable, xcap kept", |c| c.backend)
    ));
    opened
}

/// Drain pending Win32 messages on the screen-capture thread so Windows Graphics Capture's
/// `GraphicsCaptureItem::Closed` callback is dispatched promptly when the target window exits.
#[cfg(target_os = "windows")]
fn pump_win32_thread_messages() {
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, TranslateMessage,
    };
    unsafe {
        let mut msg = MSG::default();
        for _ in 0..16 {
            if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                break;
            }
            let _ = TranslateMessage(&msg);
            let _ = DispatchMessageW(&msg);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn start_screen_capture(
    source: NativeVideoSource,
    peer_id: String,
    peer_name: String,
    target_id: Option<u32>,
    is_window: bool,
    #[cfg(target_os = "linux")] portal_session: Option<WaylandPortalSession>,
    #[cfg(not(target_os = "linux"))] _portal_session: Option<()>,
    choice: rooftop_core::screen_quality::Choice,
    has_hw_encoder: bool,
    synthetic: bool,
    emit_preview: bool,
    stats: Arc<VideoStats>,
    preview_tx: mpsc::UnboundedSender<DecodedVideoFrame>,
    err_tx: Option<mpsc::UnboundedSender<String>>,
) -> ScreenShareHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = stop.clone();
    let capture_gate_handle = stats.capture_gate.clone();
    let quit_hook: Arc<parking_lot::Mutex<Option<Box<dyn FnOnce() + Send>>>> =
        Arc::new(parking_lot::Mutex::new(None));
    let quit_hook_thread = quit_hook.clone();
    #[cfg(target_os = "linux")]
    let rt_handle = tokio::runtime::Handle::try_current().ok();

    // The chosen size bounds the height; the width only stops very wide sources (32:9).
    let (max_w, max_h, base_fps) = (choice.size * 32 / 9, choice.size, choice.fps);
    // The synthetic test picture: 4K above 1080p, else 1080p.
    let sharp = choice.size > SMOOTH_HEIGHT;
    // Cap capture to 30 fps when no GPU hardware video encoder is available so CPU isn't wasted.
    let target_fps = if has_hw_encoder {
        base_fps
    } else {
        base_fps.min(30)
    };

    let join = std::thread::Builder::new()
        .name("rooftop-screen-capture".to_string())
        .spawn(move || {
            #[cfg(target_os = "linux")]
            if !synthetic {
                if let Some(portal) = portal_session {
                    run_linux_wayland_portal_capture(
                        rt_handle,
                        portal,
                        source,
                        peer_id,
                        peer_name,
                        max_w,
                        max_h,
                        target_fps,
                        emit_preview,
                        stop_flag,
                        quit_hook_thread,
                        stats,
                        preview_tx,
                        err_tx,
                    );
                    return;
                }
            }
            let _ = quit_hook_thread;
            let selected_window = if !synthetic && is_window {
                xcap::Window::all().ok().and_then(|list| {
                    list.into_iter()
                        .find(|w| target_id.map(|id| w.id().ok() == Some(id)).unwrap_or(false))
                })
            } else {
                None
            };
            let mut selected_monitor = if !synthetic && !is_window && selected_window.is_none() {
                resolve_xcap_monitor(target_id)
            } else {
                None
            };
            let watched_window_id: Option<u32> = if !synthetic && is_window {
                selected_window
                    .as_ref()
                    .and_then(|w| w.id().ok())
                    .or(target_id)
            } else {
                None
            };

            if !synthetic
                && selected_window.is_none()
                && watched_window_id.is_none()
                && selected_monitor.is_none()
            {
                if let Some(tx) = err_tx {
                    let _ = tx.send(
                        "Impossible de capturer l'écran (vérifie les permissions OS)".to_string(),
                    );
                }
                return;
            }

            // Continuous capture (Windows Graphics Capture, ScreenCaptureKit, X11 damage) when
            // the system has it; xcap's repeated screenshots otherwise, and as soon as it fails
            // before its first picture.
            let starts_away = watched_window_id.is_some_and(is_target_window_minimized);
            let mut continuous = if !synthetic && desktop_capture::SUPPORTED && !starts_away {
                open_continuous_capture(
                    selected_window.as_ref(),
                    watched_window_id,
                    selected_monitor.as_ref(),
                    max_w,
                    max_h,
                )
            } else {
                None
            };
            if !synthetic
                && !starts_away
                && continuous.is_none()
                && selected_window.is_none()
                && selected_monitor.is_none()
            {
                if let Some(tx) = err_tx {
                    let _ = tx.send(
                        "Impossible de capturer la fenêtre (elle est peut-être fermée)".to_string(),
                    );
                }
                return;
            }
            let mut continuous_frames: u64 = 0;
            let mut continuous_waiting_since: Option<Instant> = None;
            let mut monitor_recovery = MonitorCaptureRecovery::new();
            let mut last_alive_check = Instant::now();
            let mut away = WindowAway::default();
            let _awake = KeepAwake::acquire();
            let mut screen_off = ScreenOff::default();
            let mut was_continuous = false;
            // The last picture sent, to keep in view while the window is down or the Mac's screen is off.
            let mut last_picture: Option<I420Buffer> = None;
            let mut right_screen_checked = Instant::now();
            let mut right_screen_height: u32 = 0;
            let mut screen_asked_at = Instant::now();
            let mut way_checked = Instant::now();
            stats.source_away.store(false, Ordering::Relaxed);

            stats.reset_local_preview_pending();
            #[cfg(target_os = "windows")]
            let _win_timer_guard = WinTimerResolutionGuard::acquire();
            let started = Instant::now();
            let mut beat = CaptureBeat::new(target_fps, started);
            let mut fps_window_start = Instant::now();
            let mut fps_window_frames: u32 = 0;
            let mut last_hover_jpeg = Instant::now() - Duration::from_secs(14);
            let mut frame_idx: u64 = 0;
            let mut consec_errs: u32 = 0;
            let (synth_w, synth_h) = if sharp {
                (SHARP_WIDTH, SHARP_HEIGHT)
            } else {
                (SMOOTH_WIDTH, SMOOTH_HEIGHT)
            };
            let mut synth_rgba = if synthetic {
                vec![0u8; (synth_w * synth_h * 4) as usize]
            } else {
                Vec::new()
            };
            let mut scratch_scaled: Vec<u8> = Vec::new();
            let mut timer = FrameTimer::new(if synthetic {
                "synthetic"
            } else {
                continuous.as_ref().map_or("xcap", |c| c.backend)
            });

            while !stop_flag.load(Ordering::Relaxed) {
                #[cfg(target_os = "windows")]
                pump_win32_thread_messages();
                if let Some(wid) = watched_window_id {
                    let check_interval = if cfg!(target_os = "macos") {
                        Duration::from_millis(750)
                    } else {
                        Duration::from_millis(250)
                    };
                    if last_alive_check.elapsed() >= check_interval {
                        last_alive_check = Instant::now();
                        if !is_target_window_alive(wid) {
                            rooftop_core::diag::log(format!(
                                "screen capture stopping: target window {wid} closed"
                            ));
                            if let Some(tx) = err_tx {
                                let _ = tx.send("Partage terminé (fenêtre fermée)".to_string());
                            }
                            break;
                        }
                    }
                }
                if !synthetic {
                    let now = Instant::now();
                    let off = screen_off.is_off(now);
                    match away.step(off || watched_window_id.is_some_and(is_target_window_minimized), now) {
                        Away::Here | Away::Down => {}
                        Away::Left => {
                            let why = if off { "the screen is off" } else { "the window is minimized" };
                            rooftop_core::diag::log(format!("screen capture waiting: {why}"));
                            was_continuous = continuous.is_some();
                            stats.source_away.store(true, Ordering::Relaxed);
                            continuous = None;
                            continuous_waiting_since = None;
                            consec_errs = 0;
                            last_picture = Some(last_picture.as_ref().map_or_else(waiting_picture, paused_picture));
                        }
                        Away::Back => {
                            rooftop_core::diag::log("screen capture resuming: what is shared is back");
                            // A screen read by screenshots, before it went off, has no capture to wait for.
                            if watched_window_id.is_none() && !was_continuous {
                                away.settled();
                            }
                            stats.source_away.store(false, Ordering::Relaxed);
                            continuous_frames = 0;
                            beat.restart(Instant::now());
                        }
                    }
                }
                // A game that takes its screen for itself, or gives it back, needs another capture.
                if way_checked.elapsed() >= WAY_CHECK_EVERY {
                    way_checked = Instant::now();
                    if !away.is_down() && continuous.as_ref().is_some_and(|c| !c.is_right_way()) {
                        rooftop_core::diag::log(format!(
                            "desktop capture {}: the screen changed hands, opening again",
                            continuous.as_ref().map_or("", |c| c.backend)
                        ));
                        // Closed first: a screen is not given twice.
                        continuous = None;
                        continuous_waiting_since = None;
                        continuous_frames = 0;
                        away.reopen(way_checked);
                    }
                }
                // Zero-CPU/GPU capture pause when 0 viewers are subscribed AND local preview is off,
                // waking once every 15 s to refresh a single lightweight hover-preview JPEG.
                let need_idle_hover_jpeg = last_hover_jpeg.elapsed() >= Duration::from_secs(15);
                if !synthetic
                    && !need_idle_hover_jpeg
                    && !stats.capture_gate.is_active()
                    && stats.preview_mode.load(Ordering::Relaxed) == PREVIEW_MODE_OFF
                {
                    stats.outbound_fps.store(0, Ordering::Relaxed);
                    fps_window_start = Instant::now();
                    fps_window_frames = 0;
                    stats.capture_gate.wait_active_timeout(Duration::from_millis(120));
                    beat.restart(Instant::now());
                    continue;
                }
                if !synthetic && !away.is_down() && let Some(rest) = stats.rest_before_next_preview() {
                    std::thread::sleep(rest);
                    beat.restart(Instant::now());
                }
                let tick_start = Instant::now();
                let mut captured: Option<I420Buffer> = None;

                let mut convert_started = None;
                let mut permanent_close = false;
                let mut raw_source_height: u32 = 0;
                if away.is_down() {
                    stats.outbound_fps.store(0, Ordering::Relaxed);
                    fps_window_start = tick_start;
                    fps_window_frames = 0;
                    if !away.picture_due(tick_start) {
                        std::thread::sleep(Duration::from_millis(60));
                        beat.restart(Instant::now());
                        continue;
                    }
                    captured = last_picture.take();
                } else if continuous.is_none() && away.coming_back(tick_start) && desktop_capture::SUPPORTED {
                    if away.ask_again(tick_start) {
                        continuous = open_continuous_capture(
                            selected_window.as_ref(),
                            watched_window_id,
                            selected_monitor.as_ref(),
                            max_w,
                            max_h,
                        );
                        timer = FrameTimer::new(continuous.as_ref().map_or("xcap", |c| c.backend));
                    }
                    if continuous.is_none() {
                        std::thread::sleep(Duration::from_millis(60));
                        beat.restart(Instant::now());
                    }
                    continue;
                } else if let Some(ref mut cap) = continuous {
                    match cap.grab() {
                        desktop_capture::Grab::Frame {
                            i420,
                            source_height,
                            capture,
                            convert,
                        } => {
                            continuous_frames += 1;
                            continuous_waiting_since = None;
                            // A game in exclusive fullscreen can take its screen out of the
                            // capturer's list, which then gives the next screen instead.
                            let wrong_screen = !is_window
                                && (source_height != right_screen_height
                                    || right_screen_checked.elapsed() >= RIGHT_SCREEN_CHECK_EVERY)
                                && !cap.is_on_wanted_screen();
                            if wrong_screen {
                                rooftop_core::diag::log(format!(
                                    "desktop capture {}: no longer on the chosen screen",
                                    cap.backend
                                ));
                                right_screen_height = 0;
                                continuous = None;
                                continuous_frames = 0;
                                away.reopen(tick_start);
                                continue;
                            } else {
                                if !is_window
                                    && (source_height != right_screen_height
                                        || right_screen_checked.elapsed() >= RIGHT_SCREEN_CHECK_EVERY)
                                {
                                    right_screen_checked = Instant::now();
                                    right_screen_height = source_height;
                                }
                                monitor_recovery.on_frame();
                                away.settled();
                                timer.record(capture, convert);
                                consec_errs = 0;
                                raw_source_height = source_height;
                                captured = Some(i420);
                            }
                        }
                        desktop_capture::Grab::Temporary => {
                            // A window behind another, or the first picture not there yet: wait,
                            // without counting it as a failure, up to 10 s.
                            let since = *continuous_waiting_since.get_or_insert_with(Instant::now);
                            if since.elapsed() < Duration::from_secs(10) {
                                std::thread::sleep(beat.interval());
                                continue;
                            }
                        }
                        desktop_capture::Grab::Permanent => {
                            // It went away between two looks: the next turn waits for it.
                            if watched_window_id.is_some_and(is_target_window_minimized)
                                || screen_off.is_off_now()
                            {
                                continue;
                            }
                            if away.coming_back(tick_start) {
                                continuous = None;
                                continue;
                            }
                            if continuous_frames > 0 {
                                permanent_close = true;
                            }
                        }
                    }
                    if permanent_close {
                        let backend = cap.backend;
                        match monitor_recovery
                            .on_permanent_close(is_window, selected_monitor.is_some())
                        {
                            PermanentCloseAction::StopWindowClosed => {
                                rooftop_core::diag::log(format!(
                                    "desktop capture {backend} reported permanent close (is_window=true)"
                                ));
                                if let Some(tx) = err_tx {
                                    let _ = tx.send("Partage terminé (fenêtre fermée)".to_string());
                                }
                                break;
                            }
                            PermanentCloseAction::ReopenContinuous => {
                                rooftop_core::diag::log(format!(
                                    "desktop capture {backend} ended on monitor after {frame_idx} frames; reopening"
                                ));
                                drop(continuous.take());
                                std::thread::sleep(Duration::from_millis(150));
                                if stop_flag.load(Ordering::Relaxed) {
                                    break;
                                }
                                continuous = open_continuous_capture(
                                    None,
                                    None,
                                    selected_monitor.as_ref(),
                                    max_w,
                                    max_h,
                                );
                                continuous_waiting_since = None;
                                if let Some(ref reopened) = continuous {
                                    timer = FrameTimer::new(reopened.backend);
                                } else {
                                    rooftop_core::diag::log(format!(
                                        "desktop capture {backend} reopen failed on monitor; falling back to xcap"
                                    ));
                                    timer = FrameTimer::new("xcap");
                                }
                                beat.restart(Instant::now());
                                continue;
                            }
                            PermanentCloseAction::FallbackToXcap => {
                                rooftop_core::diag::log(format!(
                                    "desktop capture {backend} ended repeatedly on monitor after {frame_idx} frames; falling back to xcap"
                                ));
                                continuous = None;
                                continuous_waiting_since = None;
                                timer = FrameTimer::new("xcap");
                                beat.restart(Instant::now());
                                continue;
                            }
                            PermanentCloseAction::StopMonitorFailed => {
                                rooftop_core::diag::log(format!(
                                    "desktop capture {backend} reported permanent close (is_window=false, no fallback)"
                                ));
                                if let Some(tx) = err_tx {
                                    let _ = tx.send(format!(
                                        "Partage d'écran interrompu (backend={backend}, frames={frame_idx})"
                                    ));
                                }
                                break;
                            }
                        }
                    }
                    if captured.is_none() && continuous_frames == 0 {
                        rooftop_core::diag::log(format!(
                            "desktop capture {} gave no picture, back to xcap",
                            cap.backend
                        ));
                        continuous = None;
                        timer = FrameTimer::new("xcap");
                        continue;
                    }
                } else if cfg!(target_os = "windows")
                    && !synthetic
                    && selected_monitor.is_some()
                    && screen_asked_at.elapsed() >= SCREEN_ASK_AGAIN_EVERY
                {
                    // On screenshots because the capturer did not offer the chosen screen: it may
                    // again once the game has left it.
                    screen_asked_at = Instant::now();
                    continuous = open_continuous_capture(None, None, selected_monitor.as_ref(), max_w, max_h);
                    if let Some(ref opened) = continuous {
                        continuous_frames = 0;
                        continuous_waiting_since = None;
                        timer = FrameTimer::new(opened.backend);
                    }
                    continue;
                } else if let Some(ref win) = selected_window {
                    if let Ok(img) = win.capture_image() {
                        let w = img.width();
                        let h = img.height();
                        convert_started = Some(Instant::now());
                        if w > 0 && h > 0 {
                            raw_source_height = h;
                            captured = packed4_to_scaled_i420(
                                img.as_raw(),
                                w * 4,
                                w,
                                h,
                                max_w,
                                max_h,
                                false,
                                &mut scratch_scaled,
                            );
                        }
                    }
                } else if let Some(ref mon) = selected_monitor {
                    if let Ok(img) = mon.capture_image() {
                        let w = img.width();
                        let h = img.height();
                        convert_started = Some(Instant::now());
                        if w > 0 && h > 0 {
                            raw_source_height = h;
                            captured = packed4_to_scaled_i420(
                                img.as_raw(),
                                w * 4,
                                w,
                                h,
                                max_w,
                                max_h,
                                false,
                                &mut scratch_scaled,
                            );
                        }
                    }
                }

                let mut i420 = if synthetic {
                    raw_source_height = synth_h;
                    render_synthetic_1080p_frame(
                        &mut synth_rgba,
                        synth_w,
                        synth_h,
                        frame_idx,
                    );
                    rgba_to_i420(&synth_rgba, synth_w, synth_h)
                } else if let Some(buf) = captured {
                    consec_errs = 0;
                    if continuous.is_some() {
                        // Already timed by the continuous capture.
                    } else if let Some(conv) = convert_started {
                        timer.record(conv - tick_start, conv.elapsed());
                    }
                    buf
                } else {
                    consec_errs += 1;
                    let is_win_target = selected_window.is_some();
                    // Transient Windows UAC prompts, display mode switches, or monitor wakes can
                    // invalidate an xcap HMONITOR briefly: refresh the handle before giving up.
                    if !is_win_target && (consec_errs == 30 || consec_errs == 90) {
                        if let Some(refreshed) = resolve_xcap_monitor(target_id) {
                            selected_monitor = Some(refreshed);
                        }
                    }
                    if consec_errs >= capture_error_budget(is_win_target) {
                        if let Some(tx) = err_tx {
                            let backend = continuous.as_ref().map_or("xcap", |c| c.backend);
                            let _ = tx.send(capture_interrupted_message(
                                backend,
                                is_win_target,
                                frame_idx,
                            ));
                        }
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(33));
                    continue;
                };

                let w = i420.width();
                let h = i420.height();
                stats.last_width.store(w, Ordering::Relaxed);
                stats.last_height.store(h, Ordering::Relaxed);
                if raw_source_height > 0 {
                    stats.source_height.store(raw_source_height, Ordering::Relaxed);
                }
                if !synthetic && last_hover_jpeg.elapsed() >= Duration::from_secs(12) {
                    last_hover_jpeg = Instant::now();
                    if let Some(jpeg) = encode_i420_preview_jpeg(&mut i420) {
                        stats.store_preview_jpeg(jpeg);
                    }
                }

                // When it was taken: the time its conversion took varies, and would shake the picture.
                let ts_us = tick_start.duration_since(started).as_micros() as i64;
                if stats.clips.wants_thumbnail(super::OWN) {
                    let (tw, th) = super::pixels::fit_aspect_even(w, h, 320, 180);
                    stats.clips.maybe_push_thumbnail(super::OWN, i420.scale(tw as i32, th as i32));
                }
                let mut vf = VideoFrame {
                    rotation: VideoRotation::VideoRotation0,
                    timestamp_us: ts_us,
                    buffer: i420,
                    frame_metadata: None,
                };
                source.capture_frame(&vf);

                frame_idx += 1;
                fps_window_frames += 1;
                stats.outbound_frames.fetch_add(1, Ordering::Relaxed);

                let window_elapsed = fps_window_start.elapsed();
                if window_elapsed >= Duration::from_secs(1) {
                    let measured_fps =
                        ((fps_window_frames as f64) / window_elapsed.as_secs_f64()).round() as u32;
                    stats.outbound_fps.store(measured_fps, Ordering::Relaxed);
                    fps_window_start = Instant::now();
                    fps_window_frames = 0;
                    if let Some(line) = timer.report_with_stats(measured_fps, w, h, &stats) {
                        rooftop_core::diag::log(line);
                    }
                }

                if let Some((pmw, pmh)) = should_emit_local_preview(emit_preview, &stats) {
                    let (pw_t, ph_t) = fit_aspect_even(w, h, pmw, pmh);
                    let (pw, ph, bgra) = if pw_t != w || ph_t != h {
                        i420_to_bgra(&vf.buffer.scale(pw_t as i32, ph_t as i32))
                    } else {
                        i420_to_bgra(&vf.buffer)
                    };
                    if let Some(image) = bgra_to_render_image(pw, ph, bgra) {
                        stats.acquire_local_preview_slot();
                        if preview_tx
                            .send(DecodedVideoFrame {
                                peer_id: peer_id.clone(),
                                peer_name: peer_name.clone(),
                                height: h,
                                fps: stats.outbound_fps.load(Ordering::Relaxed),
                                image,
                                is_local: true,
                                is_camera: false,
                            })
                            .is_err()
                        {
                            stats.release_local_preview_slot();
                        }
                    }
                }

                if watched_window_id.is_some() || cfg!(target_os = "macos") {
                    last_picture = Some(vf.buffer);
                }

                std::thread::sleep(beat.wait(Instant::now()));
            }
            stats.source_away.store(false, Ordering::Relaxed);
            stats.outbound_fps.store(0, Ordering::Relaxed);
            stats.source_height.store(0, Ordering::Relaxed);
            stats.reset_local_preview_pending();
        })
        .ok();

    ScreenShareHandle {
        stop,
        capture_gate: capture_gate_handle,
        quit_hook,
        join,
    }
}

fn render_synthetic_1080p_frame(buf: &mut [u8], w: u32, h: u32, frame_idx: u64) {
    let bar_x = ((frame_idx * 16) % (w as u64)) as u32;
    let bar_w = 180u32;
    let stride = (w * 4) as usize;
    let mut row = vec![0u8; stride];
    for x in 0..w {
        let off = (x * 4) as usize;
        let in_bar = (x >= bar_x && x < bar_x + bar_w)
            || (bar_x + bar_w > w && x < (bar_x + bar_w) - w);
        if in_bar {
            // Rooftop Indigo #6554FA -> RGBA
            row[off] = 0x65;
            row[off + 1] = 0x54;
            row[off + 2] = 0xfa;
            row[off + 3] = 0xff;
        } else {
            let grad = ((x * 20) / w) as u8;
            row[off] = 0x0a + grad / 2;
            row[off + 1] = 0x0a + grad / 2;
            row[off + 2] = 0x0e + grad;
            row[off + 3] = 0xff;
        }
    }
    for y in 0..h as usize {
        let start = y * stride;
        buf[start..start + stride].copy_from_slice(&row);
    }

    let stripe_y = ((frame_idx * 6) % (h as u64 - 16)) as usize;
    for y in stripe_y..stripe_y + 12 {
        let start = y * stride;
        for x in 0..w as usize {
            let off = start + x * 4;
            buf[off] = 0x34;
            buf[off + 1] = 0xe5;
            buf[off + 2] = 0x8c;
            buf[off + 3] = 0xff;
        }
    }
}

/// How often a running capture is asked whether it still shows the chosen screen (and at once when
/// its height changes).
const RIGHT_SCREEN_CHECK_EVERY: Duration = Duration::from_millis(250);
/// How often a screen shared by screenshots tries the continuous capture again.
const SCREEN_ASK_AGAIN_EVERY: Duration = Duration::from_secs(10);
/// How often a running capture is asked whether it still is the way to see its source.
const WAY_CHECK_EVERY: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PermanentCloseAction {
    StopWindowClosed,
    ReopenContinuous,
    FallbackToXcap,
    StopMonitorFailed,
}

/// Recovery policy when a continuous monitor capture (e.g. Windows WGC) reports
/// a permanent session end (display mode switch, UAC secure desktop, monitor wake,
/// GPU reset) while the monitor share itself should stay alive.
struct MonitorCaptureRecovery {
    consecutive_reopens: u32,
}

impl MonitorCaptureRecovery {
    const MAX_REOPENS: u32 = 3;

    fn new() -> Self {
        Self {
            consecutive_reopens: 0,
        }
    }

    fn on_frame(&mut self) {
        self.consecutive_reopens = 0;
    }

    fn on_permanent_close(
        &mut self,
        is_window: bool,
        has_xcap_fallback: bool,
    ) -> PermanentCloseAction {
        if is_window {
            return PermanentCloseAction::StopWindowClosed;
        }
        if self.consecutive_reopens < Self::MAX_REOPENS {
            self.consecutive_reopens += 1;
            return PermanentCloseAction::ReopenContinuous;
        }
        if has_xcap_fallback {
            PermanentCloseAction::FallbackToXcap
        } else {
            PermanentCloseAction::StopMonitorFailed
        }
    }
}

fn resolve_xcap_monitor(target_id: Option<u32>) -> Option<xcap::Monitor> {
    xcap::Monitor::all().ok().and_then(|mut list| {
        if let Some(tid) = target_id {
            if let Some(pos) = list.iter().position(|m| m.id().ok() == Some(tid)) {
                return Some(list.remove(pos));
            }
        }
        list.iter()
            .position(|m| m.is_primary().unwrap_or(false))
            .map(|idx| list.remove(idx))
            .or_else(|| list.into_iter().next())
    })
}

/// Consecutive failed grab budget (~33 ms/tick): windows stop quickly (~1 s) when closed, while
/// monitors tolerate ~5 s of transient display switches, UAC prompts, or monitor wakes.
fn capture_error_budget(is_window: bool) -> u32 {
    if is_window { 30 } else { 150 }
}

fn capture_interrupted_message(backend: &str, is_window: bool, frames: u64) -> String {
    let target = if is_window { "window" } else { "monitor" };
    let why = if is_window {
        "fenêtre fermée ou permission refusée"
    } else {
        "écran indisponible ou permission refusée"
    };
    format!("Partage d'écran interrompu ({why}; backend={backend}, target={target}, frames={frames})")
}

#[cfg(test)]
mod tests {
    use super::{
        MonitorCaptureRecovery, PermanentCloseAction, capture_error_budget,
        capture_interrupted_message,
    };

    #[test]
    fn monitor_capture_budget_and_message_are_truthful() {
        assert_eq!(capture_error_budget(true), 30);
        assert_eq!(capture_error_budget(false), 150);
        let mon = capture_interrupted_message("xcap", false, 42);
        assert!(mon.contains("target=monitor"));
        assert!(mon.contains("écran indisponible"));
        assert!(!mon.contains("fenêtre fermée"));
        let win = capture_interrupted_message("xcap", true, 42);
        assert!(win.contains("target=window"));
        assert!(win.contains("fenêtre fermée"));
    }

    #[test]
    fn window_permanent_close_stops_cleanly() {
        let mut r = MonitorCaptureRecovery::new();
        assert_eq!(
            r.on_permanent_close(true, true),
            PermanentCloseAction::StopWindowClosed
        );
    }

    #[test]
    fn monitor_permanent_close_reopens_up_to_budget_then_falls_back_to_xcap() {
        let mut r = MonitorCaptureRecovery::new();
        for _ in 0..MonitorCaptureRecovery::MAX_REOPENS {
            assert_eq!(
                r.on_permanent_close(false, true),
                PermanentCloseAction::ReopenContinuous
            );
        }
        assert_eq!(
            r.on_permanent_close(false, true),
            PermanentCloseAction::FallbackToXcap
        );
        assert_eq!(
            r.on_permanent_close(false, false),
            PermanentCloseAction::StopMonitorFailed
        );
    }

    #[test]
    fn good_frame_resets_monitor_reopen_budget() {
        let mut r = MonitorCaptureRecovery::new();
        assert_eq!(
            r.on_permanent_close(false, true),
            PermanentCloseAction::ReopenContinuous
        );
        assert_eq!(
            r.on_permanent_close(false, true),
            PermanentCloseAction::ReopenContinuous
        );
        r.on_frame();
        for _ in 0..MonitorCaptureRecovery::MAX_REOPENS {
            assert_eq!(
                r.on_permanent_close(false, true),
                PermanentCloseAction::ReopenContinuous
            );
        }
        assert_eq!(
            r.on_permanent_close(false, true),
            PermanentCloseAction::FallbackToXcap
        );
    }
}
