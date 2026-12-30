//! Who is shown speaking: whoever is heard, measured on the very sound that arrives.
//!
//! The media server has a list of its own, but it only counts what is above -35 dBFS for 40 % of a
//! 400 ms window: a voice cleaned of the noise behind it was often under that, heard by all and never
//! lit, and the others lit 0.4 to 2.4 s late.

use std::time::{Duration, Instant};

/// Same as the web's. The sender's own gate already sends silence between two sentences, so this only
/// has to tell a quiet voice from nothing.
const SPEAKING_DB: f32 = -50.0;
/// Lit this long after the last loud moment, so that a sentence does not flicker.
const SPEAKING_HOLD: Duration = Duration::from_millis(320);

#[derive(Default)]
pub(crate) struct Speaking {
    last_loud: Option<Instant>,
}

impl Speaking {
    /// A piece of someone's voice as it arrived, before any volume chosen for them.
    pub(crate) fn hear(&mut self, samples: &[i16], now: Instant) {
        if samples.is_empty() {
            return;
        }
        let power = samples.iter().map(|&s| (f64::from(s) / 32768.0).powi(2)).sum::<f64>() / samples.len() as f64;
        if power > 10f64.powf(f64::from(SPEAKING_DB) / 10.0) {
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
    fn a_quiet_voice_is_lit_at_once_and_what_is_not_heard_is_not() {
        let start = Instant::now();
        let mut speaking = Speaking::default();
        assert!(!speaking.is_on(start), "nothing heard yet");
        for db in [-100.0, -60.0] {
            speaking.hear(&tone(db), start);
            assert!(!speaking.is_on(start), "{db} dBFS is not a voice");
        }
        speaking.hear(&[], start);
        assert!(!speaking.is_on(start));
        speaking.hear(&tone(-45.0), start);
        assert!(speaking.is_on(start), "a voice under the media server's -35 dBFS");
    }

    #[test]
    fn it_stays_lit_between_two_words_and_goes_off_after_the_sentence() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut speaking = Speaking::default();
        speaking.hear(&tone(-30.0), start);
        speaking.hear(&tone(-100.0), at(200));
        assert!(speaking.is_on(at(300)));
        assert!(!speaking.is_on(at(330)));
    }
}
