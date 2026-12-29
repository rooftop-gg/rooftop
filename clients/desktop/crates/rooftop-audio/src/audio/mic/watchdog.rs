//! Notices a microphone that stays silent while its owner should be heard.

use std::{sync::{Arc, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};

use crate::audio::shared::AudioShared;

/// How long between two searches for another microphone.
const SEARCH_EVERY: Duration = Duration::from_secs(20);

/// Only during a real call, never during the test tone nor the test of the settings.
pub(super) struct SilenceWatchdog {
    device_gen: u32,
    heard: bool,
    loud_ms: u64,
    dead_silence_ms: u64,
    silent_ms: u64,
    searches: u8,
    next_search_at: Instant,
    pub(super) is_searching: Arc<AtomicBool>,
}

impl SilenceWatchdog {
    pub(super) fn new(device_gen: u32) -> Self {
        Self {
            device_gen,
            heard: false,
            loud_ms: 0,
            dead_silence_ms: 0,
            silent_ms: 0,
            searches: 0,
            next_search_at: Instant::now(),
            is_searching: Arc::new(AtomicBool::new(false)),
        }
    }

    /// `elapsed_ms` more went by at these levels, once cleaned and before. True when it is time to look
    /// for another microphone.
    pub(super) fn listen(&mut self, shared: &AudioShared, db: f32, raw_db: f32, elapsed_ms: u64) -> bool {
        if shared.test_tone.load(Ordering::Relaxed) {
            return false;
        }
        let device_gen = shared.input_device_gen.load(Ordering::Relaxed);
        if device_gen != self.device_gen {
            let is_searching = self.is_searching.clone();
            *self = Self { is_searching, ..Self::new(device_gen) };
            shared.clear_mic_suggestion();
        }
        if shared.probe_cooldown_bump.swap(false, Ordering::AcqRel) {
            self.silent_ms = 0;
            self.next_search_at = Instant::now() + SEARCH_EVERY;
        }
        if !shared.is_voice_expected() {
            // Reset on mute, deafen, OR PTT release so short silent PTT taps never accumulate.
            (self.loud_ms, self.dead_silence_ms, self.silent_ms) = (0, 0, 0);
            return false;
        }
        if db > -48.0 || (shared.transmitting.load(Ordering::Relaxed) && db > -62.0) {
            self.dead_silence_ms = 0;
            self.loud_ms = self.loud_ms.saturating_add(elapsed_ms);
            // 180 ms of voice: a single pop is not someone speaking.
            if self.loud_ms >= 180 {
                self.heard = true;
                self.silent_ms = 0;
                // A failure later in the call can still be noticed.
                self.searches = 0;
                shared.clear_mic_suggestion();
            }
            return false;
        }
        self.loud_ms = 0;
        if self.heard {
            // Only a microphone cut by its own switch or unplugged gives a perfect silence (<= -90 dB
            // before any cleaning) for 15 s. Someone who listens is not one.
            if raw_db > -90.0 {
                self.dead_silence_ms = 0;
                return false;
            }
            self.dead_silence_ms = self.dead_silence_ms.saturating_add(elapsed_ms);
            if self.dead_silence_ms < 15_000 {
                return false;
            }
            self.heard = false;
            self.dead_silence_ms = 0;
            self.silent_ms = 0;
        }
        self.silent_ms = self.silent_ms.saturating_add(elapsed_ms);
        let patience_ms = if shared.ptt_mode.load(Ordering::Relaxed) { 2000 } else { 8000 };
        let is_due = self.silent_ms >= patience_ms
            && self.searches < 2
            && Instant::now() >= self.next_search_at
            && shared.suggested_input().is_none()
            && !self.is_searching.swap(true, Ordering::AcqRel);
        if is_due {
            self.searches += 1;
            self.next_search_at = Instant::now() + SEARCH_EVERY;
        }
        is_due
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{recorder::CallRecorder, sounds::SoundPlayer};

    fn call() -> (Arc<AudioShared>, SilenceWatchdog) {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        (shared, SilenceWatchdog::new(0))
    }

    /// After how many ms of this level another microphone is searched for, within 30 s.
    fn searched_after(shared: &AudioShared, dog: &mut SilenceWatchdog, db: f32, raw_db: f32) -> Option<u64> {
        (1..=3000).find(|_| dog.listen(shared, db, raw_db, 10)).map(|n| n * 10)
    }

    #[test]
    fn a_microphone_never_heard_is_searched_for_after_8_seconds() {
        let (shared, mut dog) = call();
        assert_eq!(searched_after(&shared, &mut dog, -80.0, -70.0), Some(8000));
        assert_eq!(searched_after(&shared, &mut dog, -80.0, -70.0), None, "not twice in a row");
    }

    #[test]
    fn holding_the_key_in_silence_searches_after_2_seconds() {
        let (shared, mut dog) = call();
        shared.ptt_mode.store(true, Ordering::Relaxed);
        assert_eq!(searched_after(&shared, &mut dog, -80.0, -70.0), None, "key not held");
        shared.ptt_held.store(true, Ordering::Relaxed);
        assert_eq!(searched_after(&shared, &mut dog, -80.0, -70.0), Some(2000));
    }

    #[test]
    fn someone_who_listens_is_left_alone_until_the_microphone_is_cut() {
        let (shared, mut dog) = call();
        for _ in 0..18 {
            assert!(!dog.listen(&shared, -30.0, -30.0, 10));
        }
        assert_eq!(searched_after(&shared, &mut dog, -100.0, -70.0), None, "a quiet room");
        assert_eq!(searched_after(&shared, &mut dog, -100.0, -100.0), Some(22_990), "15 s dead, then 8 s");
    }

    #[test]
    fn muted_or_deafened_never_counts() {
        let (shared, mut dog) = call();
        shared.muted.store(true, Ordering::Relaxed);
        assert_eq!(searched_after(&shared, &mut dog, -100.0, -100.0), None);
        shared.muted.store(false, Ordering::Relaxed);
        shared.deafened.store(true, Ordering::Relaxed);
        assert_eq!(searched_after(&shared, &mut dog, -100.0, -100.0), None);
    }

    #[test]
    fn another_microphone_starts_afresh() {
        let (shared, mut dog) = call();
        shared.suggest_input(0, &AtomicBool::new(false), "USB Mic", "mic_silent_detected");
        shared.input_device_gen.store(1, Ordering::Release);
        assert!(!dog.listen(&shared, -80.0, -70.0, 10));
        assert!(shared.suggested_input.lock().is_none());
        assert_eq!(searched_after(&shared, &mut dog, -80.0, -70.0), Some(7990));
    }
}
