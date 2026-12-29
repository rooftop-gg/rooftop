//! Reading the hidden screen thirty times a second, and typing and clicking in it.

use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

use parking_lot::Mutex;

use super::inline::{SURFACE_FAILED, SURFACE_READY};
use crate::watch::surface::{WatchInputEvent, WatchSurfaceFrame};

struct X11KeyMap {
    table: std::collections::HashMap<u32, (u8, bool)>,
    shift_kc: Option<u8>,
    ctrl_kc: Option<u8>,
    alt_kc: Option<u8>,
}

impl X11KeyMap {
    fn build(conn: &impl x11rb::connection::Connection) -> Self {
        use x11rb::protocol::xproto::ConnectionExt as _;
        let setup = conn.setup();
        let min_kc = setup.min_keycode;
        let max_kc = setup.max_keycode;
        let count = max_kc.saturating_sub(min_kc).saturating_add(1);
        let mut table = std::collections::HashMap::new();
        if let Ok(cookie) = conn.get_keyboard_mapping(min_kc, count) {
            if let Ok(reply) = cookie.reply() {
                let per = reply.keysyms_per_keycode as usize;
                if per > 0 {
                    for (idx, chunk) in reply.keysyms.chunks_exact(per).enumerate() {
                        let kc = min_kc.saturating_add(idx as u8);
                        for (col, &sym) in chunk.iter().take(2).enumerate() {
                            if sym != 0 {
                                table.entry(sym).or_insert((kc, col == 1));
                            }
                        }
                    }
                }
            }
        }
        let shift_kc = table
            .get(&0xFFE1)
            .or_else(|| table.get(&0xFFE2))
            .map(|&(k, _)| k);
        let ctrl_kc = table
            .get(&0xFFE3)
            .or_else(|| table.get(&0xFFE4))
            .map(|&(k, _)| k);
        let alt_kc = table
            .get(&0xFFE9)
            .or_else(|| table.get(&0xFFEA))
            .map(|&(k, _)| k);
        Self {
            table,
            shift_kc,
            ctrl_kc,
            alt_kc,
        }
    }

    fn resolve(&self, key: &str, text: Option<&str>) -> Option<(u8, bool)> {
        let sym: u32 = match key {
            "Enter" => 0xFF0D,
            "Backspace" => 0xFF08,
            "Delete" => 0xFFFF,
            "Escape" => 0xFF1B,
            "Tab" => 0xFF09,
            "ArrowLeft" => 0xFF51,
            "ArrowUp" => 0xFF52,
            "ArrowRight" => 0xFF53,
            "ArrowDown" => 0xFF54,
            " " | "Space" => 0x0020,
            other => {
                let src = text.filter(|t| t.len() == 1).unwrap_or(other);
                let mut chars = src.chars();
                let ch = chars.next()?;
                if chars.next().is_some() {
                    return None;
                }
                let cp = ch as u32;
                if (0x20..=0x7E).contains(&cp) {
                    cp
                } else {
                    return None;
                }
            }
        };
        self.table.get(&sym).copied()
    }
}

/// How long the hidden screen may give no picture at all before the player is called failed.
const NO_PICTURE_LIMIT: Duration = Duration::from_secs(7);

/// A hidden screen goes away with its browser. When that browser quits at once and the next one is
/// tried, a new screen comes back under the same number: follow it, or the player stays black.
#[allow(clippy::too_many_arguments)]
pub(super) fn run_x11_capture_and_input_loop(
    display: u32,
    expected_w: u32,
    expected_h: u32,
    alive: Arc<std::sync::atomic::AtomicBool>,
    stop_flag: Arc<std::sync::atomic::AtomicBool>,
    status: Arc<std::sync::atomic::AtomicU8>,
    latest_frame: Arc<Mutex<Option<WatchSurfaceFrame>>>,
    bridge_connected: Arc<AtomicUsize>,
    input_rx: std::sync::mpsc::Receiver<WatchInputEvent>,
) {
    let mut seq: u64 = 0;
    let mut last_picture = Instant::now();
    while capture_one_screen(
        display,
        expected_w,
        expected_h,
        &alive,
        &stop_flag,
        &status,
        &latest_frame,
        &bridge_connected,
        &input_rx,
        &mut seq,
        &mut last_picture,
    ) {
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// Follows the hidden screen until it goes away (`true`) or the player has ended (`false`).
#[allow(clippy::too_many_arguments)]
fn capture_one_screen(
    display: u32,
    expected_w: u32,
    expected_h: u32,
    alive: &std::sync::atomic::AtomicBool,
    stop_flag: &std::sync::atomic::AtomicBool,
    status: &std::sync::atomic::AtomicU8,
    latest_frame: &Mutex<Option<WatchSurfaceFrame>>,
    bridge_connected: &AtomicUsize,
    input_rx: &std::sync::mpsc::Receiver<WatchInputEvent>,
    seq: &mut u64,
    last_picture: &mut Instant,
) -> bool {
    use x11rb::connection::Connection as _;
    use x11rb::protocol::xproto::{
        BUTTON_PRESS_EVENT, BUTTON_RELEASE_EVENT, ConnectionExt as _, ImageFormat, KEY_PRESS_EVENT,
        KEY_RELEASE_EVENT, MOTION_NOTIFY_EVENT,
    };
    use x11rb::protocol::xtest;

    let disp_str = format!(":{display}");
    let sock_path = format!("/tmp/.X11-unix/X{display}");
    let connect_deadline = *last_picture + NO_PICTURE_LIMIT;
    let conn_pair = loop {
        if stop_flag.load(Ordering::Acquire) || !alive.load(Ordering::Acquire) {
            return false;
        }
        if Instant::now() >= connect_deadline {
            break None;
        }
        if Path::new(&sock_path).exists() {
            if let Ok(pair) = x11rb::connect(Some(&disp_str)) {
                break Some(pair);
            }
        }
        std::thread::sleep(Duration::from_millis(40));
    };

    let Some((conn, screen_num)) = conn_pair else {
        if !stop_flag.load(Ordering::Acquire) {
            rooftop_core::diag::log(format!("inline watch: no picture from {disp_str} for 7 s"));
            status.store(SURFACE_FAILED, Ordering::Release);
        }
        return false;
    };

    let Some(screen) = conn.setup().roots.get(screen_num) else {
        status.store(SURFACE_FAILED, Ordering::Release);
        return false;
    };
    let root = screen.root;
    let width = screen.width_in_pixels.min(expected_w as u16);
    let height = screen.height_in_pixels.min(expected_h as u16);
    let expected_bytes = (width as usize) * (height as usize) * 4;
    let has_xtest = xtest::get_version(&conn, 2, 2)
        .ok()
        .and_then(|c| c.reply().ok())
        .is_some();
    let keymap = X11KeyMap::build(&conn);

    let dispatch_input = |ev: WatchInputEvent| {
        if !has_xtest {
            return;
        }
        let fake = |kind: u8, detail: u8, x: i16, y: i16| {
            let _ = xtest::fake_input(&conn, kind, detail, x11rb::CURRENT_TIME, root, x, y, 0);
        };
        let button_number = |button: &str| match button {
            "middle" => 2u8,
            "right" => 3u8,
            _ => 1u8,
        };
        let clamp_xy = |x: f32, y: f32| -> (i16, i16) {
            let xi = x.round().clamp(0.0, (width.saturating_sub(1)) as f32) as i16;
            let yi = y.round().clamp(0.0, (height.saturating_sub(1)) as f32) as i16;
            (xi, yi)
        };
        match ev {
            WatchInputEvent::MouseMove { x, y } => {
                let (xi, yi) = clamp_xy(x, y);
                fake(MOTION_NOTIFY_EVENT, 0, xi, yi);
            }
            WatchInputEvent::MouseDown { x, y, button, .. } => {
                let (xi, yi) = clamp_xy(x, y);
                let btn = button_number(button);
                fake(MOTION_NOTIFY_EVENT, 0, xi, yi);
                fake(BUTTON_PRESS_EVENT, btn, 0, 0);
            }
            WatchInputEvent::MouseUp { x, y, button, .. } => {
                let (xi, yi) = clamp_xy(x, y);
                let btn = button_number(button);
                fake(MOTION_NOTIFY_EVENT, 0, xi, yi);
                fake(BUTTON_RELEASE_EVENT, btn, 0, 0);
            }
            WatchInputEvent::MouseWheel {
                x,
                y,
                delta_x,
                delta_y,
            } => {
                let (xi, yi) = clamp_xy(x, y);
                fake(MOTION_NOTIFY_EVENT, 0, xi, yi);
                let steps_y = ((delta_y.abs() / 48.0).round() as usize).clamp(1, 5);
                if delta_y.abs() >= 1.0 {
                    let btn = if delta_y < 0.0 { 4u8 } else { 5u8 };
                    for _ in 0..steps_y {
                        fake(BUTTON_PRESS_EVENT, btn, 0, 0);
                        fake(BUTTON_RELEASE_EVENT, btn, 0, 0);
                    }
                } else if delta_x.abs() >= 1.0 {
                    let btn = if delta_x < 0.0 { 6u8 } else { 7u8 };
                    fake(BUTTON_PRESS_EVENT, btn, 0, 0);
                    fake(BUTTON_RELEASE_EVENT, btn, 0, 0);
                }
            }
            WatchInputEvent::KeyDown {
                key,
                text,
                modifiers,
            } => {
                if let Some((kc, needs_shift)) = keymap.resolve(&key, text.as_deref()) {
                    let use_shift = needs_shift || (modifiers & 8 != 0);
                    let use_ctrl = modifiers & 2 != 0;
                    let use_alt = modifiers & 1 != 0;
                    if use_ctrl {
                        if let Some(c) = keymap.ctrl_kc {
                            fake(KEY_PRESS_EVENT, c, 0, 0);
                        }
                    }
                    if use_alt {
                        if let Some(a) = keymap.alt_kc {
                            fake(KEY_PRESS_EVENT, a, 0, 0);
                        }
                    }
                    if use_shift {
                        if let Some(s) = keymap.shift_kc {
                            fake(KEY_PRESS_EVENT, s, 0, 0);
                        }
                    }
                    fake(KEY_PRESS_EVENT, kc, 0, 0);
                    if use_shift {
                        if let Some(s) = keymap.shift_kc {
                            fake(KEY_RELEASE_EVENT, s, 0, 0);
                        }
                    }
                    if use_alt {
                        if let Some(a) = keymap.alt_kc {
                            fake(KEY_RELEASE_EVENT, a, 0, 0);
                        }
                    }
                    if use_ctrl {
                        if let Some(c) = keymap.ctrl_kc {
                            fake(KEY_RELEASE_EVENT, c, 0, 0);
                        }
                    }
                }
            }
            WatchInputEvent::KeyUp { key, .. } => {
                if let Some((kc, _)) = keymap.resolve(&key, None) {
                    fake(KEY_RELEASE_EVENT, kc, 0, 0);
                }
            }
            WatchInputEvent::Resize { .. } | WatchInputEvent::Stop => {}
        }
    };

    let frame_interval = Duration::from_millis(33);
    let mut prev_raw: Vec<u8> = Vec::new();
    let mut fps_win_start = Instant::now();
    let mut fps_win_frames: u32 = 0;
    let mut measured_fps: u32 = 30;
    let mut emitted_first = false;
    let started_at = Instant::now();

    while !stop_flag.load(Ordering::Acquire) && alive.load(Ordering::Acquire) {
        let tick_start = Instant::now();

        // Drain any queued input events immediately before capturing next frame.
        let mut had_input = false;
        while let Ok(ev) = input_rx.try_recv() {
            if matches!(ev, WatchInputEvent::Stop) {
                return false;
            }
            dispatch_input(ev);
            had_input = true;
        }
        if had_input {
            let _ = conn.flush();
        }

        match conn.get_image(ImageFormat::Z_PIXMAP, root, 0, 0, width, height, !0) {
            Ok(cookie) => match cookie.reply() {
                Ok(mut reply) => {
                    *last_picture = Instant::now();
                    if reply.depth >= 24 && reply.data.len() == expected_bytes {
                        if !emitted_first {
                            let ready_pixels = bridge_connected.load(Ordering::Relaxed) > 0
                                || started_at.elapsed() >= Duration::from_millis(1800)
                                || reply.data.iter().step_by(64).any(|&b| b > 16);
                            if !ready_pixels {
                                std::thread::sleep(Duration::from_millis(40));
                                continue;
                            }
                        }
                        if !emitted_first || reply.data != prev_raw {
                            prev_raw.clear();
                            prev_raw.extend_from_slice(&reply.data);
                            for px in reply.data.chunks_exact_mut(4) {
                                px[3] = 255;
                            }
                            if let Some(image) = rooftop_rtc::video::bgra_to_render_image(
                                width as u32,
                                height as u32,
                                reply.data,
                            ) {
                                *seq = seq.wrapping_add(1);
                                fps_win_frames += 1;
                                let win_elapsed = fps_win_start.elapsed();
                                if win_elapsed >= Duration::from_secs(1) {
                                    measured_fps = ((fps_win_frames as f64
                                        / win_elapsed.as_secs_f64())
                                    .round()
                                        as u32)
                                        .clamp(1, 60);
                                    fps_win_frames = 0;
                                    fps_win_start = Instant::now();
                                }
                                *latest_frame.lock() = Some(WatchSurfaceFrame {
                                    image,
                                    width: width as u32,
                                    height: height as u32,
                                    fps: measured_fps,
                                    seq: *seq,
                                });
                                if !emitted_first {
                                    emitted_first = true;
                                    status.store(SURFACE_READY, Ordering::Release);
                                }
                            }
                        }
                    }
                }
                Err(_) => return true,
            },
            Err(_) => return true,
        }

        // Pace to ~30 fps while waking immediately on any incoming mouse/key event (<2 ms input latency).
        loop {
            let elapsed = tick_start.elapsed();
            if elapsed >= frame_interval {
                break;
            }
            let rem = frame_interval - elapsed;
            match input_rx.recv_timeout(rem) {
                Ok(WatchInputEvent::Stop) => return false,
                Ok(ev) => {
                    dispatch_input(ev);
                    let _ = conn.flush();
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => break,
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return false,
            }
        }
    }
    false
}
