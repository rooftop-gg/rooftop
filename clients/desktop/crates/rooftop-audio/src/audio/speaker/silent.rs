//! A speaker that opens and then plays nothing, such as a USB interface that stopped answering: another one plays
//! while it rests.

use std::time::{Duration, Instant};

/// It is opened again twice before it is left alone.
const STALLS: u32 = 3;
const REST: Duration = Duration::from_secs(60);
const LONGEST_REST: Duration = Duration::from_secs(600);

#[derive(Debug, Default)]
pub(super) struct SilentSpeaker {
    name: String,
    rest: Duration,
    until: Option<Instant>,
}

impl SilentSpeaker {
    /// `name` stopped for the `stalls`th time in a row: does it rest from now on? One more stop is enough for one that
    /// comes back from its rest, which is then twice as long.
    pub(super) fn stalled(&mut self, name: &str, stalls: u32, now: Instant) -> bool {
        let again = self.name == name;
        if !again && stalls < STALLS {
            return false;
        }
        self.rest = if again { (self.rest * 2).min(LONGEST_REST) } else { REST };
        self.name = name.to_string();
        self.until = Some(now + self.rest);
        true
    }

    pub(super) fn rests(&self, name: &str, now: Instant) -> bool {
        self.name == name && self.until.is_some_and(|until| now < until)
    }

    /// Unplugged while it rests: it is as good as new once it is back.
    pub(super) fn forget_unplugged(&mut self, now: Instant, is_plugged: impl FnOnce(&str) -> bool) {
        if self.until.is_some_and(|until| now < until) && !is_plugged(&self.name) {
            *self = Self::default();
        }
    }

    /// It plays again, for good.
    pub(super) fn plays(&mut self, name: &str) {
        if self.name == name {
            *self = Self::default();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_speaker_that_stays_silent_leaves_its_place_and_comes_back_later() {
        let (mut silent, now) = (SilentSpeaker::default(), Instant::now());
        assert!(!silent.stalled("USB", 1, now) && !silent.stalled("USB", 2, now));
        assert!(!silent.rests("USB", now));
        assert!(silent.stalled("USB", 3, now));
        assert!(silent.rests("USB", now) && !silent.rests("Laptop", now));

        // Tried again after a minute, still silent: it does not cut the other one three times.
        let later = now + REST;
        assert!(!silent.rests("USB", later));
        assert!(silent.stalled("USB", 1, later));
        assert!(silent.rests("USB", later + REST) && !silent.rests("USB", later + REST * 2));

        silent.forget_unplugged(later, |_| true);
        assert!(silent.rests("USB", later));
        silent.forget_unplugged(later, |name| name != "USB");
        assert!(!silent.rests("USB", later) && !silent.stalled("USB", 1, later));
        assert!(silent.stalled("USB", 3, later));

        // It plays: what happened before no longer counts.
        silent.plays("Laptop");
        assert!(silent.stalled("USB", 1, later));
        silent.plays("USB");
        assert!(!silent.rests("USB", later) && !silent.stalled("USB", 1, later));
    }
}
