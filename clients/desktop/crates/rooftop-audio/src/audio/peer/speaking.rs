//! Who is shown speaking: whoever is heard, measured on the very sound that arrives.
//!
//! The media server has a list of its own, but it only counts what is above -35 dBFS for 40 % of a
//! 400 ms window: a voice cleaned of the noise behind it was often under that, heard by all and never
//! lit, and the others lit 0.4 to 2.4 s late.

use std::time::{Duration, Instant};

/// Same as the web's. The sender's own gate already sends silence between two sentences, so this only
/// has to tell a quiet voice from nothing.
const SPEAKING_DB: f32 = -50.0;
/// Pieces of 10 ms this loud, one after the other, before it lights: a click or a key is shorter.
const LOUD_IN_A_ROW: u8 = 3;
/// Lit this long after the last loud moment, so that a sentence does not flicker.
const SPEAKING_HOLD: Duration = Duration::from_millis(320);

#[derive(Default)]
pub(crate) struct Speaking {
    loud_in_a_row: u8,
    last_loud: Option<Instant>,
}

/// Whether a piece of someone's voice, as it arrived and before any volume chosen for them, is loud
/// enough to be a voice. Apart from `Speaking`, so that it is worked out without holding the mixer.
pub(crate) fn is_loud(samples: &[i16]) -> bool {
    let power = samples.iter().map(|&s| (f64::from(s) / 32768.0).powi(2)).sum::<f64>();
    power > 10f64.powf(f64::from(SPEAKING_DB) / 10.0) * samples.len() as f64
}

impl Speaking {
    /// The next 10 ms of someone's voice, loud or not (`is_loud`).
    pub(crate) fn hear(&mut self, loud: bool, now: Instant) {
        self.loud_in_a_row = if loud { self.loud_in_a_row.saturating_add(1) } else { 0 };
        if self.loud_in_a_row >= LOUD_IN_A_ROW {
            self.last_loud = Some(now);
        }
    }

    pub(crate) fn is_on(&self, now: Instant) -> bool {
        self.last_loud.is_some_and(|at| now.saturating_duration_since(at) < SPEAKING_HOLD)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(db: f32) -> Vec<i16> {
        let peak = 10f32.powf(db / 20.0) * std::f32::consts::SQRT_2 * 32767.0;
        (0..480).map(|i| ((i as f32 * 0.05).sin() * peak) as i16).collect()
    }

    #[test]
    fn a_voice_under_the_media_servers_level_is_loud_and_what_is_not_heard_is_not() {
        for db in [-100.0, -60.0] {
            assert!(!is_loud(&tone(db)), "{db} dBFS is not a voice");
        }
        assert!(!is_loud(&[]));
        assert!(is_loud(&tone(-45.0)), "a voice under the media server's -35 dBFS");
    }

    #[test]
    fn a_voice_lights_in_30_ms_and_a_click_does_not() {
        let start = Instant::now();
        let mut speaking = Speaking::default();
        assert!(!speaking.is_on(start), "nothing heard yet");
        // Clicks of 20 ms, however many.
        for loud in [true, true, false, true, true, false, true, true] {
            speaking.hear(loud, start);
            assert!(!speaking.is_on(start));
        }
        speaking.hear(true, start);
        assert!(speaking.is_on(start));
    }

    #[test]
    fn it_stays_lit_between_two_words_and_goes_off_after_the_sentence() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut speaking = Speaking::default();
        for _ in 0..3 {
            speaking.hear(true, start);
        }
        speaking.hear(false, at(200));
        assert!(speaking.is_on(at(300)));
        assert!(!speaking.is_on(at(330)));
    }
}
