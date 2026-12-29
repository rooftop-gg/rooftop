// Copyright 2025 LiveKit, Inc.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

//! Reconnect backoff schedule.
//!
//! Rooftop: the pace of our web app (`src/runtime/voice/pace.ts`), not the library's. Waits that grow to 7 s found a
//! media server back after 5 s only 7 s later, and a second cut during a return began with the longest wait. Here:
//! 0.3 s, 0.8 s, 1.5 s, then 2 s for about half a minute, then 4 s, plus up to 1 s of jitter from the second wait on.
//! The episode ends with `RECONNECT_MAX_DURATION`, before the attempts run out.

use std::{
    hash::{BuildHasher, RandomState},
    time::{Duration, SystemTime},
};

/// Maximum number of reconnect attempts before the engine gives up and closes.
pub const RECONNECT_ATTEMPTS: u32 = 40;

/// First wait of the schedule.
pub const RECONNECT_BASE_DELAY: Duration = Duration::from_millis(300);
#[deprecated(
    note = "unused: see `nominal`"
)]
pub const RECONNECT_BACKOFF_MULTIPLIER: u64 = 2;
/// Cap on any single wait, before jitter.
pub const RECONNECT_MAX_DELAY: Duration = Duration::from_secs(4);
/// No new attempt starts once this much time has passed since the episode
/// started, even with attempts left. An attempt already running is not cut short
/// (dropping a half-built session would leak its peer connections), so the
/// episode can end up to one attempt's own timeouts past this limit.
pub const RECONNECT_MAX_DURATION: Duration = Duration::from_secs(60);

/// Maximum jitter added to every wait after the first.
const RECONNECT_JITTER: Duration = Duration::from_secs(1);

/// Un-jittered wait after the given 1-based failed attempt.
pub(super) fn nominal(attempt: u32) -> Duration {
    match attempt {
        0 | 1 => RECONNECT_BASE_DELAY,
        2 => Duration::from_millis(800),
        3 => Duration::from_millis(1500),
        4..=15 => Duration::from_secs(2),
        _ => RECONNECT_MAX_DELAY,
    }
}

/// Wait after the given 1-based failed attempt: `nominal(attempt)` plus, from
/// the second attempt on, jitter in `[0, RECONNECT_JITTER)`. Jitter only has to
/// de-correlate clients, so hashing the clock with a randomly keyed `RandomState`
/// is enough; the clock alone is not, macOS counts it in whole microseconds.
pub(super) fn delay(attempt: u32) -> Duration {
    if attempt <= 1 {
        return nominal(attempt);
    }
    let seed = RandomState::new().hash_one(SystemTime::now());
    nominal(attempt) + Duration::from_millis(seed % RECONNECT_JITTER.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_media_server_that_comes_back_is_found_within_three_seconds() {
        assert_eq!([1, 2, 3, 4, 15].map(|n| nominal(n).as_millis()), [300, 800, 1500, 2000, 2000]);
        // Whatever the moment it comes back, in the first half minute: the longest wait that can still be running.
        let mut since = Duration::ZERO;
        for attempt in 1.. {
            if since > Duration::from_secs(25) {
                break;
            }
            assert!(nominal(attempt) + RECONNECT_JITTER <= Duration::from_secs(3), "attempt {attempt}");
            since += nominal(attempt);
        }
        assert_eq!(nominal(u32::MAX), RECONNECT_MAX_DELAY);
    }

    #[test]
    fn jitter_stays_within_one_second_and_skips_the_first_wait() {
        let mut distinct = std::collections::HashSet::new();
        for _ in 0..1000 {
            assert_eq!(delay(1), nominal(1));
            for attempt in 2..=RECONNECT_ATTEMPTS {
                let d = delay(attempt);
                assert!(d >= nominal(attempt) && d < nominal(attempt) + RECONNECT_JITTER);
                distinct.insert(d - nominal(attempt));
            }
        }
        // Clients must not retry in lockstep: a clock that ticks in whole
        // microseconds (macOS) used to make every jitter 0 ms.
        assert!(distinct.len() > 100, "jitter took only {} distinct values", distinct.len());
    }

    #[test]
    fn the_deadline_ends_the_episode_before_the_attempts_run_out() {
        let floor: Duration = (1..RECONNECT_ATTEMPTS).map(nominal).sum();
        assert!(floor >= RECONNECT_MAX_DURATION, "out of attempts after {floor:?}");
    }
}
