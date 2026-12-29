//! Notices a speaker that keeps failing, and says it once.

use std::{collections::VecDeque, sync::atomic::Ordering, time::{Duration, Instant}};

use crate::audio::shared::AudioShared;

const OUTPUT_OUTAGE_THRESHOLD: Duration = Duration::from_millis(3000);
const OUTPUT_FLAP_WINDOW: Duration = Duration::from_secs(60);
const OUTPUT_FLAP_THRESHOLD: usize = 3;
const OUTPUT_ALERT_COOLDOWN: Duration = Duration::from_secs(60);
const OUTPUT_XRUN_WINDOW: Duration = Duration::from_secs(10);
const OUTPUT_XRUN_THRESHOLD: usize = 25;

#[derive(Debug, Default)]
pub(super) struct OutputHealthTracker {
    outage_since: Option<Instant>,
    outage_reported: bool,
    last_outage_reason: String,
    error_reopens: VecDeque<Instant>,
    last_flap_alert: Option<Instant>,
    xrun_times: VecDeque<Instant>,
    last_xrun_alert: Option<Instant>,
}

impl OutputHealthTracker {
    /// Sound goes through, or another speaker was chosen: the outage is over.
    pub(super) fn on_healthy(&mut self) {
        self.outage_since = None;
        self.outage_reported = false;
        self.last_outage_reason.clear();
    }

    pub(super) fn is_out(&self) -> bool {
        self.outage_since.is_some()
    }

    pub(super) fn check_outage(&mut self, now: Instant) -> Option<(&'static str, String)> {
        let since = self.outage_since?;
        if !self.outage_reported && now.saturating_duration_since(since) >= OUTPUT_OUTAGE_THRESHOLD
        {
            self.outage_reported = true;
            let ms = now.saturating_duration_since(since).as_millis();
            let reason = if self.last_outage_reason.is_empty() {
                "unknown"
            } else {
                self.last_outage_reason.as_str()
            };
            return Some(("output_open_failed", format!("outage {ms}ms: {reason}")));
        }
        None
    }

    pub(super) fn record_open_failure(
        &mut self,
        now: Instant,
        reason: impl Into<String>,
    ) -> Option<(&'static str, String)> {
        self.outage_since.get_or_insert(now);
        self.last_outage_reason = reason.into();
        self.check_outage(now)
    }

    pub(super) fn record_error_reopen(&mut self, now: Instant, reason: &str) -> Vec<(&'static str, String)> {
        let mut alerts = Vec::new();
        self.outage_since.get_or_insert(now);
        self.last_outage_reason = reason.to_string();
        self.error_reopens.push_back(now);
        while let Some(&front) = self.error_reopens.front() {
            if now.saturating_duration_since(front) > OUTPUT_FLAP_WINDOW {
                self.error_reopens.pop_front();
            } else {
                break;
            }
        }
        if self.error_reopens.len() >= OUTPUT_FLAP_THRESHOLD
            && self
                .last_flap_alert
                .is_none_or(|t| now.saturating_duration_since(t) >= OUTPUT_ALERT_COOLDOWN)
        {
            self.last_flap_alert = Some(now);
            alerts.push((
                "output_flapping",
                format!(
                    "flapping: {}/60s (last={reason})",
                    self.error_reopens.len()
                ),
            ));
        }
        if let Some(outage_alert) = self.check_outage(now) {
            alerts.push(outage_alert);
        }
        alerts
    }

    pub(super) fn record_xrun(&mut self, now: Instant) -> Option<(&'static str, String)> {
        self.xrun_times.push_back(now);
        while let Some(&front) = self.xrun_times.front() {
            if now.saturating_duration_since(front) > OUTPUT_XRUN_WINDOW {
                self.xrun_times.pop_front();
            } else {
                break;
            }
        }
        if self.xrun_times.len() >= OUTPUT_XRUN_THRESHOLD
            && self
                .last_xrun_alert
                .is_none_or(|t| now.saturating_duration_since(t) >= OUTPUT_ALERT_COOLDOWN)
        {
            self.last_xrun_alert = Some(now);
            return Some((
                "audio_underrun_burst",
                format!("xrun_burst: {}/10s", self.xrun_times.len()),
            ));
        }
        None
    }
}

/// Writes in the log, every 30 s, how well the voices of friends are played.
pub(super) struct PlayoutLog {
    last: Instant,
    frames_recv: u64,
}

impl PlayoutLog {
    pub(super) fn new(shared: &AudioShared) -> Self {
        Self { last: Instant::now(), frames_recv: shared.frames_recv.load(Ordering::Relaxed) }
    }

    pub(super) fn write_every_30s(&mut self, shared: &AudioShared) {
        if self.last.elapsed() < Duration::from_secs(30) {
            return;
        }
        let seen = std::mem::replace(self, Self::new(shared));
        let recv = self.frames_recv.saturating_sub(seen.frames_recv);
        let underruns = shared.peer_underrun_events.swap(0, Ordering::Relaxed);
        let underrun_frames = shared.peer_underrun_samples.swap(0, Ordering::Relaxed);
        let trims = shared.peer_trim_events.swap(0, Ordering::Relaxed);
        let trim_frames = shared.peer_trim_samples.swap(0, Ordering::Relaxed);
        let min = shared.peer_min_buf_frames.swap(usize::MAX, Ordering::Relaxed);
        let max = shared.peer_max_buf_frames.swap(0, Ordering::Relaxed);
        let mic_lim_hits = shared.mic_limiter_hits.swap(0, Ordering::Relaxed);
        if recv == 0 && underruns == 0 && trims == 0 && mic_lim_hits == 0 {
            return;
        }
        let ms = |frames: f64| frames / 48.0;
        rooftop_core::diag::log(format!(
            "speaker playout health 30s recv={recv} cb_max={} buf_ms={:.1}..{:.1} underruns={underruns}({:.1}ms) trims={trims}({:.1}ms) mic_lim_hits={mic_lim_hits}",
            shared.max_callback_frames.load(Ordering::Relaxed),
            if min == usize::MAX { 0.0 } else { ms(min as f64) },
            ms(max as f64),
            ms(underrun_frames as f64),
            ms(trim_frames as f64),
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_health_single_transient_error_recovers_with_zero_alerts() {
        let mut tracker = OutputHealthTracker::default();
        let t0 = Instant::now();

        // Single transient cpal_stream error -> 0 alerts
        let alerts = tracker.record_error_reopen(t0, "cpal_stream: device invalidated");
        assert!(alerts.is_empty(), "single transient error must not alert");

        // Still < 3000 ms during reconnect -> 0 alerts
        assert!(tracker
            .record_open_failure(t0 + Duration::from_millis(250), "default_config")
            .is_none());

        // Stream opens and produces first audio callback at 500 ms -> clears outage
        tracker.on_healthy();
        assert!(tracker
            .check_outage(t0 + Duration::from_secs(5))
            .is_none());
    }

    #[test]
    fn output_health_sustained_failure_fires_output_open_failed_once() {
        let mut tracker = OutputHealthTracker::default();
        let t0 = Instant::now();

        assert!(tracker
            .record_open_failure(t0, "default_config")
            .is_none());
        assert!(tracker
            .record_open_failure(t0 + Duration::from_millis(2999), "default_config")
            .is_none());

        // At >= 3000 ms -> fires output_open_failed ONCE
        let alert = tracker.record_open_failure(t0 + Duration::from_millis(3000), "default_config");
        assert!(matches!(
            alert,
            Some(("output_open_failed", ref d)) if d.contains("default_config")
        ));

        // Subsequent retries during same outage do not re-fire
        assert!(tracker
            .record_open_failure(t0 + Duration::from_millis(5000), "default_config")
            .is_none());

        // After recovery, a fresh sustained outage can fire again
        tracker.on_healthy();
        let t1 = t0 + Duration::from_secs(10);
        assert!(tracker.record_open_failure(t1, "play: busy").is_none());
        let alert2 = tracker.check_outage(t1 + Duration::from_millis(3100));
        assert!(matches!(
            alert2,
            Some(("output_open_failed", ref d)) if d.contains("play: busy")
        ));
    }

    #[test]
    fn output_health_flapping_three_reopens_in_60s_fires_alert() {
        let mut tracker = OutputHealthTracker::default();
        let t0 = Instant::now();

        // Reopen #1, recovers in 500 ms -> 0 alerts
        assert!(tracker
            .record_error_reopen(t0, "cpal_stream: lost")
            .is_empty());
        tracker.on_healthy();

        // Reopen #2 at 15 s, recovers in 500 ms -> 0 alerts
        assert!(tracker
            .record_error_reopen(t0 + Duration::from_secs(15), "cpal_stream: lost")
            .is_empty());
        tracker.on_healthy();

        // Reopen #3 at 30 s -> fires flapping alert!
        let alerts = tracker.record_error_reopen(
            t0 + Duration::from_secs(30),
            "cpal_stream: invalidated",
        );
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].0, "output_flapping");
        assert_eq!(
            alerts[0].1,
            "flapping: 3/60s (last=cpal_stream: invalidated)"
        );
        tracker.on_healthy();

        // Reopen #4 at 40 s -> suppressed by 60 s alert cooldown
        assert!(tracker
            .record_error_reopen(t0 + Duration::from_secs(40), "cpal_stream: lost")
            .is_empty());
        tracker.on_healthy();

        // Manual device switch never counts as an error reopen
        tracker.on_healthy();
        assert_eq!(tracker.error_reopens.len(), 4);
    }

    #[test]
    fn output_health_xrun_burst_fires_at_25_and_ignores_5() {
        let mut tracker = OutputHealthTracker::default();
        let t0 = Instant::now();

        // 5 xruns in 10 s -> 0 alerts
        for i in 0..5 {
            assert!(tracker
                .record_xrun(t0 + Duration::from_millis(i * 100))
                .is_none());
        }

        // Advance past 10 s window so the 5 old xruns are pruned
        let t1 = t0 + Duration::from_secs(15);
        for i in 0..24 {
            assert!(tracker
                .record_xrun(t1 + Duration::from_millis(i * 100))
                .is_none());
        }
        // 25th xrun within 10 s -> fires audio_underrun_burst
        let alert = tracker.record_xrun(t1 + Duration::from_millis(2400));
        assert_eq!(
            alert,
            Some(("audio_underrun_burst", "xrun_burst: 25/10s".to_string()))
        );

        // 26th xrun immediately after -> suppressed by 60 s cooldown
        assert!(tracker
            .record_xrun(t1 + Duration::from_millis(2500))
            .is_none());
    }
}
