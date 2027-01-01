//! Lets the speaker rest when nothing plays: an open stream, silent as it is, keeps a core awake, the sound card on
//! and the computer from going to sleep.

use std::time::{Duration, Instant};

/// How long nothing must play before the speaker rests. Longer than the gap between two sounds of a conversation, so
/// that it does not stop and start between them.
const REST_AFTER: Duration = Duration::from_secs(10);

/// What to do with the stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Turn {
    Rest,
    Play,
}

#[derive(Default)]
pub(crate) struct SpeakerRest {
    quiet_since: Option<Instant>,
    is_resting: bool,
}

impl SpeakerRest {
    /// What the stream must do now, when that changes. `wanted`: something plays or is about to.
    pub(crate) fn turn(&mut self, wanted: bool, now: Instant) -> Option<Turn> {
        if wanted {
            self.quiet_since = None;
            return std::mem::take(&mut self.is_resting).then_some(Turn::Play);
        }
        let quiet_since = *self.quiet_since.get_or_insert(now);
        if self.is_resting || now.saturating_duration_since(quiet_since) < REST_AFTER {
            return None;
        }
        self.is_resting = true;
        Some(Turn::Rest)
    }

    pub(crate) fn is_resting(&self) -> bool {
        self.is_resting
    }

    /// The driver did not stop: the stream goes on, and is asked again after as long.
    pub(crate) fn refused(&mut self) {
        *self = Self::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_speaker_rests_after_ten_quiet_seconds_and_plays_at_the_first_sound() {
        let (mut rest, t0) = (SpeakerRest::default(), Instant::now());
        let at = |s: u64| t0 + Duration::from_secs(s);
        assert_eq!(rest.turn(false, at(0)), None);
        assert_eq!(rest.turn(false, at(9)), None, "not between two messages");
        assert_eq!(rest.turn(false, at(10)), Some(Turn::Rest));
        assert_eq!(rest.turn(false, at(11)), None, "said once");
        assert!(rest.is_resting());
        assert_eq!(rest.turn(true, at(60)), Some(Turn::Play), "at once");
        assert!(!rest.is_resting());
        assert_eq!(rest.turn(true, at(61)), None);
        assert_eq!(rest.turn(false, at(62)), None, "the ten seconds start again");
        assert_eq!(rest.turn(false, at(71)), None);
        assert_eq!(rest.turn(false, at(72)), Some(Turn::Rest));
    }

    #[test]
    fn a_sound_starts_the_ten_seconds_again() {
        let (mut rest, t0) = (SpeakerRest::default(), Instant::now());
        for s in 0..60 {
            assert_eq!(rest.turn(s % 9 == 0, t0 + Duration::from_secs(s)), None, "{s}");
        }
    }

    #[test]
    fn a_driver_that_does_not_stop_is_asked_again_later() {
        let (mut rest, t0) = (SpeakerRest::default(), Instant::now());
        let at = |s: u64| t0 + Duration::from_secs(s);
        rest.turn(false, at(0));
        assert_eq!(rest.turn(false, at(10)), Some(Turn::Rest));
        rest.refused();
        assert!(!rest.is_resting());
        assert_eq!(rest.turn(false, at(11)), None);
        assert_eq!(rest.turn(false, at(21)), Some(Turn::Rest));
    }

    /// `cargo test -p rooftop-audio on_a_real_speaker -- --ignored --nocapture`. Opens the real one, and plays zeros.
    #[test]
    #[ignore = "needs a sound card"]
    fn on_a_real_speaker_it_stops_and_starts_again_at_once() {
        use crate::{audio::{AudioShared, start_global_output}, recorder::CallRecorder, sounds::SoundPlayer};
        use std::{sync::atomic::Ordering, thread::sleep};
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        let blocks_asked = |during: Duration| {
            shared.max_callback_frames.store(0, Ordering::Relaxed);
            sleep(during);
            shared.max_callback_frames.load(Ordering::Relaxed) > 0
        };
        let _speaker = start_global_output(shared.clone());
        sleep(Duration::from_secs(2));
        assert!(blocks_asked(Duration::from_millis(500)), "it opened");
        sleep(REST_AFTER);
        for turn in 0..3 {
            assert!(!blocks_asked(Duration::from_secs(6)), "{turn}: at rest, and not taken for a stall");
            let asked = Instant::now();
            shared.sounds.play_soundbox_pcm(&[0; 480], 1.0);
            while shared.sounds.is_soundbox_playing() && asked.elapsed() < Duration::from_secs(3) {
                sleep(Duration::from_millis(1));
            }
            let took = asked.elapsed();
            eprintln!("turn {turn}: 10 ms of sound went out {} ms after it was asked", took.as_millis());
            assert!(took < Duration::from_millis(150), "{took:?}");
            sleep(REST_AFTER + Duration::from_millis(500));
        }
    }
}
