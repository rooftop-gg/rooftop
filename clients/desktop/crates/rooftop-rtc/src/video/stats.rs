//! What a share says of itself while it runs: sizes, pictures per second, who watches, and when it may rest.

use livekit::webrtc::video_frame::{I420Buffer, VideoBuffer};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use super::pixels::i420_to_bgra;

/// Local self-preview mode for screen share (avoids burning CPU/GPU texture uploads while gaming).
pub const PREVIEW_MODE_OFF: u8 = 0;
/// Rooftop is seen but another window has the focus, a game most often: about 20 pictures a second at most.
pub const PREVIEW_MODE_BACKGROUND: u8 = 1;
pub const PREVIEW_MODE_ACTIVE: u8 = 2;
/// Three pictures of a 60 fps share take 50 ms: a little less, so that the next one is never late. Measured on Windows
/// (Dec. 2026), in % of one core: 29 at 30 pictures a second, about 20 at 20, and hardly less at 15.
const BACKGROUND_PREVIEW_GAP: Duration = Duration::from_millis(45);
/// Large enough for a tile on a second screen, with 44 % fewer pixels to convert and draw than with the focus.
const BACKGROUND_PREVIEW_MAX: (u32, u32) = (960, 540);
/// Max in-flight local self-preview frames waiting for GPUI to drain: keeps 60 fps previews fluid
/// while dropping excess BGRA conversions automatically if the UI lags on a slow GPU/CPU.
pub const MAX_LOCAL_PREVIEW_PENDING: u8 = 2;

/// Zero-CPU sleep gate for screen capture when zero viewers are watching and local preview is off.
pub struct CaptureGate {
    active: AtomicBool,
    wait_lock: parking_lot::Mutex<()>,
    wake_cv: parking_lot::Condvar,
}

impl CaptureGate {
    pub fn new(active: bool) -> Arc<Self> {
        Arc::new(Self {
            active: AtomicBool::new(active),
            wait_lock: parking_lot::Mutex::new(()),
            wake_cv: parking_lot::Condvar::new(),
        })
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    pub fn set_active(&self, active: bool) -> bool {
        let prev = self.active.swap(active, Ordering::AcqRel);
        if active && !prev {
            let _g = self.wait_lock.lock();
            self.wake_cv.notify_all();
        }
        prev
    }

    pub fn wake(&self) {
        let _g = self.wait_lock.lock();
        self.wake_cv.notify_all();
    }

    pub fn wait_active_timeout(&self, timeout: Duration) {
        if self.is_active() {
            return;
        }
        let mut g = self.wait_lock.lock();
        if !self.is_active() {
            self.wake_cv.wait_for(&mut g, timeout);
        }
    }
}

pub struct VideoStats {
    pub outbound_fps: AtomicU32,
    pub outbound_frames: AtomicU64,
    pub inbound_fps: AtomicU32,
    pub inbound_frames: AtomicU64,
    pub last_width: AtomicU32,
    pub last_height: AtomicU32,
    /// Raw pre-scale pixel height of our active screen share source (0 when not sharing or before frame 1).
    pub source_height: AtomicU32,
    /// The shared window is down in the taskbar: its last picture stays until it comes back.
    pub source_away: AtomicBool,
    pub preview_mode: AtomicU8,
    pub local_preview_pending: AtomicU8,
    /// When the last picture of our own share was made with another window in front.
    background_preview_at: parking_lot::Mutex<Option<Instant>>,
    /// Nobody watches our share: its pictures are only for ourselves.
    pub unwatched: AtomicBool,
    pub capture_gate: Arc<CaptureGate>,
    /// Max decoded remote video height converted for GPUI rendering (0 = skip conversion while hidden).
    pub remote_render_cap: AtomicU32,
    /// Latest 10 s median capture & conversion timings (microseconds) published by `FrameTimer`.
    pub last_cap_p50_us: AtomicU32,
    pub last_conv_p50_us: AtomicU32,
    /// Latest downscaled 320x180 JPEG preview of our own active screen share (for hover previews).
    pub latest_preview_jpeg: parking_lot::Mutex<Option<Vec<u8>>>,
    /// Per-peer decoded remote screen-share frame counter used to detect stalled subscriptions.
    pub peer_screen_frames: parking_lot::Mutex<std::collections::HashMap<String, u64>>,
    /// Zero-transcode encoded video ring buffers for instant clips (disabled by default).
    pub clips: Arc<super::VideoClips>,
}

impl VideoStats {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            outbound_fps: AtomicU32::new(0),
            outbound_frames: AtomicU64::new(0),
            inbound_fps: AtomicU32::new(0),
            inbound_frames: AtomicU64::new(0),
            last_width: AtomicU32::new(0),
            last_height: AtomicU32::new(0),
            source_height: AtomicU32::new(0),
            source_away: AtomicBool::new(false),
            preview_mode: AtomicU8::new(PREVIEW_MODE_ACTIVE),
            local_preview_pending: AtomicU8::new(0),
            background_preview_at: parking_lot::Mutex::new(None),
            unwatched: AtomicBool::new(false),
            capture_gate: CaptureGate::new(true),
            remote_render_cap: AtomicU32::new(2160),
            last_cap_p50_us: AtomicU32::new(0),
            last_conv_p50_us: AtomicU32::new(0),
            latest_preview_jpeg: parking_lot::Mutex::new(None),
            peer_screen_frames: parking_lot::Mutex::new(std::collections::HashMap::new()),
            clips: Arc::new(super::VideoClips::default()),
        })
    }

    pub fn record_peer_screen_frame(&self, peer_id: &str) {
        let mut map = self.peer_screen_frames.lock();
        if let Some(cnt) = map.get_mut(peer_id) {
            *cnt = cnt.saturating_add(1);
        } else {
            map.insert(peer_id.to_string(), 1);
        }
    }

    pub fn peer_screen_frame_count(&self, peer_id: &str) -> u64 {
        self.peer_screen_frames.lock().get(peer_id).copied().unwrap_or(0)
    }

    pub fn clear_peer_screen_frames(&self, peer_id: &str) {
        self.peer_screen_frames.lock().remove(peer_id);
    }

    pub fn clear_all_peer_screen_frames(&self) {
        self.peer_screen_frames.lock().clear();
    }

    pub fn store_preview_jpeg(&self, jpeg: Vec<u8>) {
        if !jpeg.is_empty() && jpeg.len() <= 96 * 1024 {
            *self.latest_preview_jpeg.lock() = Some(jpeg);
        }
    }

    pub fn take_preview_jpeg(&self) -> Option<Vec<u8>> {
        self.latest_preview_jpeg.lock().take()
    }

    pub fn acquire_local_preview_slot(&self) {
        self.local_preview_pending.fetch_add(1, Ordering::AcqRel);
    }

    pub fn release_local_preview_slot(&self) {
        let _ = self.local_preview_pending.fetch_update(
            Ordering::AcqRel,
            Ordering::Acquire,
            |n| Some(n.saturating_sub(1)),
        );
    }

    /// How long the capture may rest: watched by nobody and beside a game, only the pictures our preview shows are
    /// taken. None when each one counts, for a friend or a clip.
    pub(super) fn rest_before_next_preview(&self) -> Option<Duration> {
        if !self.unwatched.load(Ordering::Relaxed)
            || self.preview_mode.load(Ordering::Relaxed) != PREVIEW_MODE_BACKGROUND
            || self.clips.is_on()
        {
            return None;
        }
        let since = self.background_preview_at.lock().map(|at| at.elapsed())?;
        BACKGROUND_PREVIEW_GAP.checked_sub(since).filter(|rest| !rest.is_zero())
    }

    pub fn reset_local_preview_pending(&self) {
        self.local_preview_pending.store(0, Ordering::Release);
    }
}

pub(super) fn should_emit_local_preview(
    emit_preview: bool,
    stats: &VideoStats,
) -> Option<(u32, u32)> {
    if !emit_preview {
        return None;
    }
    // Skip conversion when GPUI already has queued self-preview frames waiting to be painted.
    let full = stats.local_preview_pending.load(Ordering::Acquire) >= MAX_LOCAL_PREVIEW_PENDING;
    match stats.preview_mode.load(Ordering::Relaxed) {
        PREVIEW_MODE_ACTIVE => (!full).then_some((1280, 720)),
        PREVIEW_MODE_BACKGROUND => {
            let now = Instant::now();
            let mut last = stats.background_preview_at.lock();
            if last.is_some_and(|at| now.duration_since(at) < BACKGROUND_PREVIEW_GAP) {
                return None;
            }
            // A skipped picture takes its turn too: otherwise the capture would stop resting just when the UI lags.
            *last = Some(now);
            (!full).then_some(BACKGROUND_PREVIEW_MAX)
        }
        _ => None,
    }
}

/// Downscale an I420 frame into a lightweight 320x180 JPEG thumbnail for sidebar hover previews.
pub fn encode_i420_preview_jpeg(i420: &mut I420Buffer) -> Option<Vec<u8>> {
    let sw = i420.width();
    let sh = i420.height();
    if sw == 0 || sh == 0 {
        return None;
    }
    let scale = (320.0 / sw as f64).min(180.0 / sh as f64).min(1.0);
    let tw = ((sw as f64 * scale).round() as u32).max(2) & !1;
    let th = ((sh as f64 * scale).round() as u32).max(2) & !1;
    let small = if tw == sw && th == sh {
        None
    } else {
        Some(i420.scale(tw as i32, th as i32))
    };
    let src = small.as_ref().unwrap_or(i420);
    let (bw, bh, bgra) = i420_to_bgra(src);
    let mut rgb = Vec::with_capacity((bw * bh * 3) as usize);
    for px in bgra.chunks_exact(4) {
        rgb.push(px[2]);
        rgb.push(px[1]);
        rgb.push(px[0]);
    }
    let mut out = Vec::with_capacity(16 * 1024);
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 68);
    enc.encode(&rgb, bw, bh, image::ExtendedColorType::Rgb8).ok()?;
    (out.len() <= 96 * 1024).then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn capture_gate_pauses_and_wakes_immediately_on_activate_or_stop() {
        let gate = CaptureGate::new(true);
        assert!(gate.is_active());
        gate.set_active(false);
        assert!(!gate.is_active());

        let gate_waker = gate.clone();
        let t0 = Instant::now();
        let wake_thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(25));
            gate_waker.set_active(true);
        });
        gate.wait_active_timeout(Duration::from_secs(2));
        let elapsed = t0.elapsed();
        wake_thread.join().unwrap();
        assert!(gate.is_active());
        assert!(
            elapsed < Duration::from_millis(500),
            "gate must wake promptly when activated (took {elapsed:?})"
        );

        gate.set_active(false);
        let gate_stop = gate.clone();
        let t1 = Instant::now();
        let stop_thread = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            gate_stop.wake();
        });
        gate.wait_active_timeout(Duration::from_secs(2));
        let wake_elapsed = t1.elapsed();
        stop_thread.join().unwrap();
        assert!(!gate.is_active());
        assert!(
            wake_elapsed < Duration::from_millis(500),
            "gate must wake promptly on explicit stop wake (took {wake_elapsed:?})"
        );
    }

    /// Dec. 2026: beside a game and watched by nobody, 60 pictures a second were captured to show 20.
    #[test]
    fn the_capture_rests_only_when_its_pictures_are_for_oneself() {
        let stats = VideoStats::new();
        stats.preview_mode.store(PREVIEW_MODE_BACKGROUND, Ordering::Relaxed);
        stats.unwatched.store(true, Ordering::Relaxed);
        assert!(stats.rest_before_next_preview().is_none(), "the first picture is taken at once");
        assert!(should_emit_local_preview(true, &stats).is_some());
        assert!(stats.rest_before_next_preview().is_some_and(|rest| rest <= BACKGROUND_PREVIEW_GAP));

        stats.unwatched.store(false, Ordering::Relaxed);
        assert!(stats.rest_before_next_preview().is_none(), "a friend watches");
        stats.unwatched.store(true, Ordering::Relaxed);
        stats.clips.set_on(true);
        assert!(stats.rest_before_next_preview().is_none(), "a clip keeps each one");
        stats.clips.set_on(false);
        stats.preview_mode.store(PREVIEW_MODE_ACTIVE, Ordering::Relaxed);
        assert!(stats.rest_before_next_preview().is_none(), "Rooftop has the focus");
    }

    /// A UI that lags drops pictures: the capture must not go back to its full rate then.
    #[test]
    fn the_capture_still_rests_when_the_ui_lags() {
        let stats = VideoStats::new();
        stats.preview_mode.store(PREVIEW_MODE_BACKGROUND, Ordering::Relaxed);
        stats.unwatched.store(true, Ordering::Relaxed);
        for _ in 0..MAX_LOCAL_PREVIEW_PENDING {
            stats.acquire_local_preview_slot();
        }
        for turn in 0..3 {
            assert!(should_emit_local_preview(true, &stats).is_none(), "turn {turn}: the UI has not caught up");
            assert!(stats.rest_before_next_preview().is_some(), "turn {turn}: the capture rests all the same");
            std::thread::sleep(BACKGROUND_PREVIEW_GAP);
        }
        stats.release_local_preview_slot();
        assert_eq!(should_emit_local_preview(true, &stats), Some(BACKGROUND_PREVIEW_MAX), "caught up, it goes on");
    }

    #[test]
    fn local_preview_is_off_or_slower_behind_another_window() {
        let stats = VideoStats::new();
        stats.preview_mode.store(PREVIEW_MODE_OFF, Ordering::Relaxed);
        assert!(should_emit_local_preview(true, &stats).is_none());
        stats
            .preview_mode
            .store(PREVIEW_MODE_BACKGROUND, Ordering::Relaxed);
        assert_eq!(should_emit_local_preview(true, &stats), Some(BACKGROUND_PREVIEW_MAX));
        assert!(should_emit_local_preview(true, &stats).is_none(), "the next one waits its turn");
        std::thread::sleep(BACKGROUND_PREVIEW_GAP);
        assert_eq!(should_emit_local_preview(true, &stats), Some(BACKGROUND_PREVIEW_MAX));
        stats
            .preview_mode
            .store(PREVIEW_MODE_ACTIVE, Ordering::Relaxed);
        assert_eq!(should_emit_local_preview(true, &stats), Some((1280, 720)));
        assert!(should_emit_local_preview(false, &stats).is_none());
    }

    #[test]
    fn local_preview_streams_without_15fps_cap_and_respects_backpressure() {
        let stats = VideoStats::new();
        stats
            .preview_mode
            .store(PREVIEW_MODE_ACTIVE, Ordering::Relaxed);
        // Back-to-back 60 fps frames are all accepted while GPUI drains them.
        for _ in 0..10 {
            assert_eq!(should_emit_local_preview(true, &stats), Some((1280, 720)));
            stats.acquire_local_preview_slot();
            stats.release_local_preview_slot();
        }
        // When GPUI stalls, queue stays bounded to MAX_LOCAL_PREVIEW_PENDING.
        for _ in 0..MAX_LOCAL_PREVIEW_PENDING {
            assert_eq!(should_emit_local_preview(true, &stats), Some((1280, 720)));
            stats.acquire_local_preview_slot();
        }
        assert!(should_emit_local_preview(true, &stats).is_none());
        stats.release_local_preview_slot();
        assert_eq!(should_emit_local_preview(true, &stats), Some((1280, 720)));
        // Releasing past 0 saturates cleanly and reset clears any pending count.
        stats.reset_local_preview_pending();
        stats.release_local_preview_slot();
        assert_eq!(stats.local_preview_pending.load(Ordering::Acquire), 0);
    }
}
