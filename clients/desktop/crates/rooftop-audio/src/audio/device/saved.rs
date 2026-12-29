//! A device chosen by hand that fails: the system's one is used instead, until it works again.

use std::time::{Duration, Instant};

#[derive(Debug)]
pub(in crate::audio) struct SavedDevice {
    given_up: bool,
    retry_secs: u64,
    retry_after: Option<Instant>,
}

impl Default for SavedDevice {
    fn default() -> Self {
        Self { given_up: false, retry_secs: 10, retry_after: None }
    }
}

impl SavedDevice {
    /// Is the system's device used instead of the chosen one?
    pub(in crate::audio) fn is_given_up(&self) -> bool {
        self.given_up
    }

    /// It is not plugged in: use it again as soon as it is back.
    pub(in crate::audio) fn missing(&mut self) {
        *self = Self { given_up: true, ..Self::default() };
    }

    /// It is there and does not work: leave it alone for 10 s, then twice as long each time, up to a minute.
    pub(in crate::audio) fn broken(&mut self, now: Instant) {
        self.given_up = true;
        self.retry_after = Some(now + Duration::from_secs(self.retry_secs));
        self.retry_secs = (self.retry_secs * 2).min(60);
    }

    /// Asked every 2 s while the system's device is used: is it time to go back?
    pub(in crate::audio) fn should_return(&mut self, now: Instant, present: bool) -> bool {
        if !self.given_up {
            return false;
        }
        if !present {
            // Unplugged, or its driver is being installed again: the wait no longer applies.
            self.missing();
            return false;
        }
        if self.retry_after.is_none_or(|until| now >= until) {
            self.given_up = false;
            return true;
        }
        false
    }
}
