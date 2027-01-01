//! The rhythm of the pictures: how long each takes, and how many are kept.

use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

use super::stats::VideoStats;

/// Time spent on each sent picture, written to the log every 10 s: median and worst 5 % of the
/// capture (taking the picture from the system) and of the conversion (scale + colours to I420),
/// next to the pictures per second sent. The bench of action 1: same game, 2 minutes, before/after.
pub struct FrameTimer {
    what: &'static str,
    capture_us: Vec<u32>,
    convert_us: Vec<u32>,
    window_start: Instant,
}

/// Median and worst 5 % of `samples`, in microseconds (`(0, 0)` when empty).
pub fn median_and_p95(samples: &mut [u32]) -> (u32, u32) {
    if samples.is_empty() {
        return (0, 0);
    }
    samples.sort_unstable();
    let n = samples.len();
    let median = samples[(n - 1) / 2];
    let p95 = samples[((n * 95).div_ceil(100)).saturating_sub(1).min(n - 1)];
    (median, p95)
}

impl FrameTimer {
    pub const WINDOW: Duration = Duration::from_secs(10);

    pub fn new(what: &'static str) -> Self {
        Self {
            what,
            capture_us: Vec::with_capacity(720),
            convert_us: Vec::with_capacity(720),
            window_start: Instant::now(),
        }
    }

    /// One picture sent: how long its capture and its conversion took.
    pub fn record(&mut self, capture: Duration, convert: Duration) {
        self.capture_us.push(capture.as_micros().min(u32::MAX as u128) as u32);
        self.convert_us.push(convert.as_micros().min(u32::MAX as u128) as u32);
    }

    /// The line to log once the window is over (and a new window starts), else `None`.
    #[cfg(test)]
    pub fn report(&mut self, sent_fps: u32, width: u32, height: u32) -> Option<String> {
        self.report_inner(sent_fps, width, height, None)
    }

    /// Same as `report`, also publishing median capture & convert microseconds to `VideoStats`.
    pub fn report_with_stats(
        &mut self,
        sent_fps: u32,
        width: u32,
        height: u32,
        stats: &VideoStats,
    ) -> Option<String> {
        self.report_inner(sent_fps, width, height, Some(stats))
    }

    fn report_inner(
        &mut self,
        sent_fps: u32,
        width: u32,
        height: u32,
        stats: Option<&VideoStats>,
    ) -> Option<String> {
        let elapsed = self.window_start.elapsed();
        if elapsed < Self::WINDOW {
            return None;
        }
        let frames = self.capture_us.len();
        let (cap_med, cap_p95) = median_and_p95(&mut self.capture_us);
        let (conv_med, conv_p95) = median_and_p95(&mut self.convert_us);
        if let Some(s) = stats {
            s.last_cap_p50_us.store(cap_med, Ordering::Relaxed);
            s.last_conv_p50_us.store(conv_med, Ordering::Relaxed);
        }
        self.capture_us.clear();
        self.convert_us.clear();
        self.window_start = Instant::now();
        Some(format!(
            "capture-bench {} {}x{} sent={}fps frames={} capture med={:.1}ms p95={:.1}ms convert med={:.1}ms p95={:.1}ms",
            self.what,
            width,
            height,
            sent_fps,
            frames,
            cap_med as f64 / 1000.0,
            cap_p95 as f64 / 1000.0,
            conv_med as f64 / 1000.0,
            conv_p95 as f64 / 1000.0,
        ))
    }
}

/// The beat of a capture that asks for its pictures (Windows, macOS, X11).
///
/// A picture that took too long does not move the beat: the next one starts at once and the following
/// are on time again. Starting the beat over after each late picture lost 2 to 5 pictures per second
/// under a game that slows the capture now and then. Late by more than a beat, it is not caught up.
#[derive(Debug)]
pub(super) struct CaptureBeat {
    interval: Duration,
    next: Instant,
}

impl CaptureBeat {
    pub(super) fn new(target_fps: u32, now: Instant) -> Self {
        let interval = Duration::from_micros(1_000_000 / target_fps.max(1) as u64);
        Self { interval, next: now + interval }
    }

    pub(super) fn interval(&self) -> Duration {
        self.interval
    }

    /// Starts over, after a pause.
    pub(super) fn restart(&mut self, now: Instant) {
        self.next = now + self.interval;
    }

    /// How long to wait before the next picture, once one is sent.
    pub(super) fn wait(&mut self, now: Instant) -> Duration {
        let wait = self.next.saturating_duration_since(now);
        self.next = (self.next + self.interval).max(now);
        wait
    }
}

/// Arrival-time phase-locked pacer for push-driven video streams (Wayland PipeWire).
///
/// Records each frame's arrival BEFORE YUV conversion (4-7 ms) so 60 Hz / 30 Hz sources never drop
/// alternating frames (fixing the 60 -> 30 fps and 30 -> 15 fps frame-halving bug), while cleanly
/// capping 144-240 Hz monitors to `target_fps` with zero upward drift.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Clone)]
pub(super) struct WaylandFramePacer {
    interval: Duration,
    tolerance: Duration,
    last_accepted_at: Option<Instant>,
}

#[cfg(any(target_os = "linux", test))]
impl WaylandFramePacer {
    pub(super) fn new(target_fps: u32) -> Self {
        let interval = Duration::from_micros(1_000_000 / target_fps.max(1) as u64);
        let tolerance = (interval / 4).min(Duration::from_millis(4));
        Self {
            interval,
            tolerance,
            last_accepted_at: None,
        }
    }

    pub(super) fn should_accept(&mut self, arrival: Instant) -> bool {
        let Some(prev) = self.last_accepted_at else {
            self.last_accepted_at = Some(arrival);
            return true;
        };
        if arrival.saturating_duration_since(prev) + self.tolerance < self.interval {
            return false;
        }
        let next = prev + self.interval;
        self.last_accepted_at = Some(if arrival > next + self.tolerance {
            arrival
        } else {
            next
        });
        true
    }

    pub(super) fn reset(&mut self) {
        self.last_accepted_at = None;
    }
}

/// Raises Windows' multimedia timer resolution to 1 ms for the duration of screen capture so
/// `std::thread::sleep` does not quantize 16.67 ms (60 fps) waits to 31.25 ms (32 fps).
#[cfg(target_os = "windows")]
pub(super) struct WinTimerResolutionGuard(bool);

#[cfg(target_os = "windows")]
impl WinTimerResolutionGuard {
    pub(super) fn acquire() -> Self {
        #[link(name = "winmm")]
        unsafe extern "system" {
            fn timeBeginPeriod(uPeriod: u32) -> u32;
        }
        Self(unsafe { timeBeginPeriod(1) == 0 })
    }
}

#[cfg(target_os = "windows")]
impl Drop for WinTimerResolutionGuard {
    fn drop(&mut self) {
        if self.0 {
            #[link(name = "winmm")]
            unsafe extern "system" {
                fn timeEndPeriod(uPeriod: u32) -> u32;
            }
            unsafe {
                let _ = timeEndPeriod(1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_timer_reports_median_and_worst_five_percent_every_window() {
        let mut v: Vec<u32> = (1..=100).collect();
        assert_eq!(median_and_p95(&mut v), (50, 95));
        let mut one = vec![7];
        assert_eq!(median_and_p95(&mut one), (7, 7));
        assert_eq!(median_and_p95(&mut []), (0, 0));

        let mut timer = FrameTimer::new("test");
        for ms in 1..=20u64 {
            timer.record(Duration::from_millis(ms), Duration::from_micros(500));
        }
        assert!(timer.report(60, 1920, 1080).is_none(), "nothing before 10 s");
        timer.window_start = Instant::now() - FrameTimer::WINDOW;
        let line = timer.report(58, 1920, 1080).expect("window over");
        assert!(line.contains("test 1920x1080 sent=58fps frames=20"), "{line}");
        assert!(line.contains("capture med=10.0ms p95=19.0ms"), "{line}");
        assert!(line.contains("convert med=0.5ms p95=0.5ms"), "{line}");
        assert!(timer.capture_us.is_empty(), "a new window starts");
    }

    /// Pictures per second when each takes the time `cost` gives, in microseconds.
    fn beat_fps(cost: impl Fn(u64) -> u64) -> f64 {
        let start = Instant::now();
        let (mut now, mut beat) = (start, CaptureBeat::new(60, start));
        for i in 0..600 {
            now += Duration::from_micros(cost(i));
            now += beat.wait(now);
        }
        600.0 / (now - start).as_secs_f64()
    }

    #[test]
    fn a_late_picture_does_not_slow_the_next_ones() {
        let near = |got: f64, want: f64| assert!((got - want).abs() < 0.5, "{got} instead of {want}");
        near(beat_fps(|_| 5_000), 60.0);
        near(beat_fps(|i| if i % 2 == 0 { 20_000 } else { 9_000 }), 60.0);
        near(beat_fps(|i| if i % 10 == 0 { 30_000 } else { 9_000 }), 60.0);
        // Never faster than asked, and as fast as it can when each one is too long.
        near(beat_fps(|_| 20_000), 50.0);
        let t = Instant::now();
        let mut beat = CaptureBeat::new(60, t);
        let after = t + Duration::from_secs(2);
        assert_eq!(beat.wait(after), Duration::ZERO);
        assert_eq!(beat.wait(after), Duration::ZERO);
        assert!(beat.wait(after) >= Duration::from_millis(16), "no burst after a long stop");
    }

    #[test]
    fn wayland_frame_pacer_keeps_full_60fps_and_30fps_and_caps_144hz() {
        let base = Instant::now();

        // 60 Hz monitor delivering every 16.67 ms (with slight vblank jitter) at 60 fps target:
        // must accept all 60 frames in 1 s even when conversion takes 5+ ms afterward.
        let mut p60 = WaylandFramePacer::new(60);
        let mut accepted_60 = 0u32;
        for i in 0..60u64 {
            let jitter_us = if i % 2 == 1 { 600 } else { 0 };
            let t = base + Duration::from_micros(i * 16_667 - jitter_us);
            if p60.should_accept(t) {
                accepted_60 += 1;
            }
        }
        assert_eq!(accepted_60, 60, "60 Hz source at 60 fps target must not halve to 30 fps");

        // 30 Hz source at 30 fps target: must accept all 30 frames (previously halved to 15 fps!).
        let mut p30 = WaylandFramePacer::new(30);
        let mut accepted_30 = 0u32;
        for i in 0..30u64 {
            let t = base + Duration::from_micros(i * 33_333);
            if p30.should_accept(t) {
                accepted_30 += 1;
            }
        }
        assert_eq!(accepted_30, 30, "30 Hz source at 30 fps target must not halve to 15 fps");

        // 144 Hz monitor at 60 fps target: must cap cleanly to ~60 fps (59..=61).
        let mut p144 = WaylandFramePacer::new(60);
        let mut accepted_144 = 0u32;
        for i in 0..144u64 {
            let t = base + Duration::from_micros(i * 6_944);
            if p144.should_accept(t) {
                accepted_144 += 1;
            }
        }
        assert!(
            (59..=61).contains(&accepted_144),
            "144 Hz source at 60 fps target should emit ~60 fps, got {accepted_144}"
        );

        // Idle gap -> immediate accept without catch-up burst.
        let after_idle = base + Duration::from_secs(2);
        assert!(p144.should_accept(after_idle));
        assert!(!p144.should_accept(after_idle + Duration::from_millis(5)));

        // Reset clears pacing history so the next frame after renegotiation is accepted immediately.
        p144.reset();
        assert!(p144.should_accept(after_idle + Duration::from_millis(5)));
    }

    #[test]
    fn capture_beat_and_wayland_pacer_sustain_120fps_and_cap_240hz() {
        // CaptureBeat at 120 fps sustains 120 fps with fast captures and recovers after occasional late frames.
        let start = Instant::now();
        let (mut now, mut beat) = (start, CaptureBeat::new(120, start));
        for i in 0..600u64 {
            now += Duration::from_micros(if i % 20 == 0 { 11_000 } else { 3_000 });
            now += beat.wait(now);
        }
        let fps = 600.0 / (now - start).as_secs_f64();
        assert!((fps - 120.0).abs() < 1.0, "expected ~120 fps from CaptureBeat, got {fps}");

        // WaylandFramePacer at 120 fps accepts all 120 frames from a 120 Hz monitor without halving to 60 fps.
        let base = Instant::now();
        let mut p120 = WaylandFramePacer::new(120);
        let mut accepted_120 = 0u32;
        for i in 0..120u64 {
            let jitter_us = if i % 2 == 1 { 300 } else { 0 };
            let t = base + Duration::from_micros(i * 8_333 - jitter_us);
            if p120.should_accept(t) {
                accepted_120 += 1;
            }
        }
        assert_eq!(accepted_120, 120, "120 Hz monitor at 120 fps target must not halve to 60 fps");

        // 240 Hz monitor at 120 fps target caps cleanly to ~120 fps (118..=122).
        let mut p240 = WaylandFramePacer::new(120);
        let mut accepted_240 = 0u32;
        for i in 0..240u64 {
            let t = base + Duration::from_micros(i * 4_167);
            if p240.should_accept(t) {
                accepted_240 += 1;
            }
        }
        assert!(
            (118..=122).contains(&accepted_240),
            "240 Hz source at 120 fps target should emit ~120 fps, got {accepted_240}"
        );
    }
}
