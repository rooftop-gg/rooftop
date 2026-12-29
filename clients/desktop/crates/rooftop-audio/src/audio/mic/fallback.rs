//! Falls back to the default microphone when the chosen one fails, and goes back to it.

use std::{collections::VecDeque, time::{Duration, Instant}};

use crate::audio::device::saved::SavedDevice;

const MIC_SAVED_FALLBACK_AFTER_FAILS: u32 = 2;
pub(super) const MIC_DEFAULT_FALLBACK_AFTER_FAILS: u32 = 3;
const FAILED_FALLBACK_TTL: Duration = Duration::from_secs(30);

#[derive(Debug, Default)]
pub(super) struct MicFallbackState {
    pub(super) saved: SavedDevice,
    saved_fails: u32,
    pub(super) default_fails: u32,
    /// Name of an OS default mic that failed repeatedly and forced fallback to another physical mic;
    /// prevents the 2 s default-follow check from tearing down the working fallback mic every 2 s.
    broken_default_name: Option<String>,
    /// Auto-fallback candidate mics that recently failed to open (with expiry TTL so a transient
    /// OS audio service restart never permanently blacklists a healthy backup mic).
    failed_fallbacks: Vec<(String, Instant)>,
}

impl MicFallbackState {
    pub(super) fn on_open_success(&mut self, opened_saved: bool) {
        self.saved_fails = 0;
        self.default_fails = 0;
        self.failed_fallbacks.clear();
        if opened_saved {
            *self = Self::default();
        }
    }

    pub(super) fn on_fallback_open_failure(&mut self, name: &str, now: Instant) {
        self.prune_failed_fallbacks(now);
        if name.is_empty() {
            return;
        }
        if let Some((_, at)) = self.failed_fallbacks.iter_mut().find(|(n, _)| n == name) {
            *at = now;
            return;
        }
        if self.failed_fallbacks.len() >= 16 {
            self.failed_fallbacks.remove(0);
        }
        self.failed_fallbacks.push((name.to_string(), now));
    }

    pub(super) fn active_failed_fallbacks(&mut self, now: Instant) -> Vec<String> {
        self.prune_failed_fallbacks(now);
        self.failed_fallbacks.iter().map(|(n, _)| n.clone()).collect()
    }

    fn prune_failed_fallbacks(&mut self, now: Instant) {
        self.failed_fallbacks
            .retain(|(_, at)| now.saturating_duration_since(*at) < FAILED_FALLBACK_TTL);
    }

    pub(super) fn on_broken_default_fallback(&mut self, broken_name: String) {
        self.broken_default_name = (!broken_name.is_empty()).then_some(broken_name);
    }

    /// Returns true if the 2 s default-follow poll should switch to `cur_def` (given that
    /// `cur_def` is non-empty, differs from the active `label`, and its config query succeeded).
    pub(super) fn should_follow_default_switch(&mut self, cur_def: &str, label: &str, config_ok: bool) -> bool {
        if !config_ok || cur_def.is_empty() || cur_def == label {
            return false;
        }
        if self.broken_default_name.as_deref() == Some(cur_def) {
            return false;
        }
        self.broken_default_name = None;
        true
    }

    pub(super) fn on_saved_missing(&mut self) {
        self.saved_fails = 0;
        self.saved.missing();
    }

    /// Record a failed stream open. Returns `true` when the saved device crossed the failure
    /// threshold and immediately switched into OS-default fallback mode.
    pub(super) fn on_open_failure(&mut self, now: Instant, opened_saved: bool) -> bool {
        if !opened_saved {
            self.default_fails = self.default_fails.saturating_add(1);
            return false;
        }
        self.saved_fails += 1;
        if self.saved_fails < MIC_SAVED_FALLBACK_AFTER_FAILS {
            return false;
        }
        self.saved_fails = 0;
        self.saved.broken(now);
        true
    }
}

/// Inputs that opened and then never sent a single block (a mixer's empty headset jack, a game
/// controller, a dead default source), by name, or by PipeWire node where `""` stands for the system
/// default. They are set aside, and the next opening goes to another one instead of the same silent
/// one again and again.
#[derive(Debug, Default)]
pub(crate) struct SilentInputs {
    aside: Vec<String>,
    /// Silent openings of the ones not set aside yet.
    openings: Vec<(String, u32)>,
    /// All of them went silent once already, and had their second round.
    is_second_round: bool,
    /// The slow rounds after that one: how many were planned, and when the next one is due.
    slow_rounds: usize,
    next_round_at: Option<Instant>,
    /// The ones set aside before the slow round under way.
    before_round: Vec<String>,
    /// The ones that sent sound since the choice being served was made.
    known: Vec<String>,
}

/// How long the microphones are left alone once every one is silent: a computer that wakes up, a
/// Bluetooth headset or a slow driver can take that long. The last one repeats.
pub(super) const SLOW_ROUNDS: [Duration; 3] =
    [Duration::from_secs(15), Duration::from_secs(30), Duration::from_secs(60)];

impl SilentInputs {
    /// It opened and sent nothing. True when that makes `allowed` times: it is set aside.
    pub(crate) fn record(&mut self, name: &str, allowed: u32) -> bool {
        if self.is_silent(name) {
            return true;
        }
        let before = self.openings.iter().find(|(n, _)| n == name).map_or(0, |(_, count)| *count);
        self.openings.retain(|(n, _)| n != name);
        if before + 1 < allowed {
            self.openings.push((name.to_string(), before + 1));
            return false;
        }
        self.aside.push(name.to_string());
        true
    }

    pub(crate) fn is_silent(&self, name: &str) -> bool {
        self.aside.iter().any(|n| n == name)
    }

    pub(super) fn is_empty(&self) -> bool {
        self.aside.is_empty()
    }

    pub(super) fn names(&self) -> &[String] {
        &self.aside
    }

    /// It sends sound. The others stay set aside.
    pub(crate) fn heard(&mut self, name: &str) {
        self.forget(name);
        let (aside, mut known) = (std::mem::take(&mut self.aside), std::mem::take(&mut self.known));
        if !known.iter().any(|n| n == name) {
            known.push(name.to_string());
        }
        *self = Self { aside, known, ..Self::default() };
    }

    pub(crate) fn was_heard(&self, name: &str) -> bool {
        self.known.iter().any(|n| n == name)
    }

    /// It can be tried again.
    pub(super) fn forget(&mut self, name: &str) {
        self.aside.retain(|n| n != name);
        self.openings.retain(|(n, _)| n != name);
        self.before_round.retain(|n| n != name);
    }

    /// One that was unplugged can be tried again once it is back. `default` stands for the system's
    /// choice, which is not always in the list.
    pub(crate) fn keep_present<'a>(&mut self, present: impl IntoIterator<Item = &'a str>, default: &str) {
        let present: Vec<&str> = present.into_iter().collect();
        for names in [&mut self.aside, &mut self.before_round] {
            names.retain(|n| n == default || present.contains(&n.as_str()));
        }
    }

    /// All of them are set aside: true when they get their second round, right away.
    pub(super) fn try_all_again(&mut self) -> bool {
        if std::mem::replace(&mut self.is_second_round, true) {
            return false;
        }
        self.aside.clear();
        true
    }

    /// When the next slow round is due, planned from `now` when it was not yet.
    pub(super) fn next_round_at(&mut self, now: Instant, delays: &[Duration; 3]) -> Instant {
        self.before_round.clear();
        *self.next_round_at.get_or_insert_with(|| {
            let delay = delays[self.slow_rounds.min(delays.len() - 1)];
            self.slow_rounds += 1;
            now + delay
        })
    }

    pub(super) fn start_slow_round(&mut self) {
        self.before_round = std::mem::take(&mut self.aside);
        self.openings.clear();
        self.next_round_at = None;
    }

    /// The user mutes: the ones the slow round did not reach stay set aside.
    pub(super) fn stop_slow_round(&mut self) {
        for name in std::mem::take(&mut self.before_round) {
            if !self.is_silent(&name) {
                self.aside.push(name);
            }
        }
    }

    /// The user unmutes: the next rounds come quickly again.
    pub(super) fn hurry(&mut self) {
        self.slow_rounds = 0;
    }

    /// Another input to open when `target` already proved silent: the first candidate that has
    /// not. `None` when `target` never went silent, or when every input did.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub(crate) fn replacement<'a>(
        &self,
        target: &str,
        candidates: impl IntoIterator<Item = &'a str>,
    ) -> Option<&'a str> {
        if !self.is_silent(target) {
            return None;
        }
        candidates
            .into_iter()
            .find(|c| !c.is_empty() && *c != target && !self.is_silent(c))
    }
}

const MIC_FLAP_WINDOW: Duration = Duration::from_secs(60);
const MIC_FLAP_THRESHOLD: usize = 3;
const MIC_FLAP_COOLDOWN: Duration = Duration::from_secs(60);

#[derive(Debug, Default)]
pub(crate) struct MicFlapTracker {
    reopens: VecDeque<Instant>,
    last_alert: Option<Instant>,
}

impl MicFlapTracker {
    pub(crate) fn record(&mut self, now: Instant) -> Option<(&'static str, String)> {
        self.reopens.push_back(now);
        while let Some(&front) = self.reopens.front() {
            if now.saturating_duration_since(front) > MIC_FLAP_WINDOW {
                self.reopens.pop_front();
            } else {
                break;
            }
        }
        if self.reopens.len() >= MIC_FLAP_THRESHOLD
            && self
                .last_alert
                .is_none_or(|t| now.saturating_duration_since(t) >= MIC_FLAP_COOLDOWN)
        {
            self.last_alert = Some(now);
            return Some((
                "mic_flapping",
                format!("flapping: {}/60s", self.reopens.len()),
            ));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_silent_input_is_replaced_by_the_next_one_that_has_not_been_silent() {
        let mut silent = SilentInputs::default();
        let nodes = ["alsa_input.headset", "alsa_input.xlr", "alsa_input.webcam"];

        // Nothing silent yet: the chosen input (here the system default) is kept.
        assert_eq!(silent.replacement("", nodes), None);

        // The default opened and sent nothing: the first other input is tried.
        silent.record("", 1);
        assert_eq!(silent.replacement("", nodes), Some("alsa_input.headset"));

        // That one is the same dead jack: the next is tried, never the silent ones again.
        silent.record("alsa_input.headset", 1);
        assert_eq!(silent.replacement("", nodes), Some("alsa_input.xlr"));
        assert_eq!(silent.replacement("alsa_input.headset", nodes), Some("alsa_input.xlr"));

        // A chosen input that never went silent is never replaced.
        assert_eq!(silent.replacement("alsa_input.xlr", nodes), None);

        // Everything went silent: there is nothing left to open.
        silent.record("alsa_input.xlr", 1);
        silent.record("alsa_input.webcam", 1);
        assert_eq!(silent.replacement("", nodes), None);

        // Recording twice keeps one entry.
        silent.record("", 1);
        assert_eq!(silent.aside.iter().filter(|n| n.is_empty()).count(), 1);

        // They all get a second round, then slow ones only, until one of them is heard.
        assert!(silent.try_all_again());
        assert!(!silent.is_silent(""));
        silent.record("", 1);
        assert!(!silent.try_all_again());
        silent.heard("alsa_input.xlr");
        assert!(silent.try_all_again());
    }

    #[test]
    fn silent_inputs_are_tried_after_15_s_then_30_then_every_minute() {
        let mut silent = SilentInputs::default();
        let now = Instant::now();
        let wait = |silent: &mut SilentInputs| {
            silent.record("Headset", 1);
            let at = silent.next_round_at(now, &SLOW_ROUNDS);
            assert_eq!(silent.next_round_at(now + Duration::from_secs(5), &SLOW_ROUNDS), at, "planned once");
            silent.start_slow_round();
            assert!(!silent.is_silent("Headset"));
            (at - now).as_secs()
        };
        assert_eq!([(); 5].map(|()| wait(&mut silent)), [15, 30, 60, 60, 60]);
        // Muted in the middle of a round: what was not tried yet is left alone.
        silent.stop_slow_round();
        assert!(silent.is_silent("Headset"));
        silent.heard("Headset");
        assert_eq!(wait(&mut silent), 15, "heard in between");
    }

    #[test]
    fn a_silent_input_can_be_tried_again_once_unplugged_and_back() {
        let mut silent = SilentInputs::default();
        assert!(!silent.record("Headset", 2), "a second try first");
        assert!(silent.record("Headset", 2));
        assert!(silent.record("", 1));
        silent.keep_present(["Headset", "Webcam"], "");
        assert!(silent.is_silent("Headset") && silent.is_silent(""));
        silent.keep_present(["Webcam"], "");
        assert!(!silent.is_silent("Headset") && silent.is_silent(""));
    }

    #[test]
    fn mic_fallback_state_switches_to_default_after_two_failures_and_recovers_on_reconnect() {
        let mut st = MicFallbackState::default();
        let t0 = Instant::now();

        // First open failure on saved Bluetooth headset -> retries once before falling back
        assert!(!st.on_open_failure(t0, true));
        assert!(!st.saved.is_given_up());

        // Second open failure -> immediately triggers OS-default fallback with 10 s backoff
        assert!(st.on_open_failure(t0 + Duration::from_millis(200), true));
        assert!(st.saved.is_given_up());

        // While headset stays present-but-broken, wait until backoff expires
        assert!(!st.saved.should_return(t0 + Duration::from_secs(5), true));
        assert!(st.saved.is_given_up());

        // Headset vanishes completely (Bluetooth disconnect): clears backoff
        assert!(!st.saved.should_return(t0 + Duration::from_secs(6), false));
        assert!(st.saved.is_given_up());

        // Headset reconnects 2 s later: switches back immediately!
        assert!(st.saved.should_return(t0 + Duration::from_secs(8), true));
        assert!(!st.saved.is_given_up());

        // Saved open succeeds -> resets counters
        st.on_open_success(true);

        // Broken OS default fallback must NEVER flap back to the same broken default every 2 s,
        // nor switch to a default whose `default_input_config()` fails, while still switching
        // cleanly when a new healthy OS default appears.
        st.on_broken_default_fallback("Broken Mic".to_string());
        st.on_open_success(false);
        assert!(!st.should_follow_default_switch("Broken Mic", "USB Fallback Mic", true));
        assert!(!st.should_follow_default_switch("New Default Mic", "USB Fallback Mic", false));
        assert!(st.should_follow_default_switch("New Default Mic", "USB Fallback Mic", true));
        assert_eq!(st.broken_default_name, None);
        assert_eq!(st.saved_fails, 0);
        assert_eq!(st.default_fails, 0);

        // Failed auto-fallback candidates are skipped during the 30 s TTL, expire automatically
        // after transient OS audio restarts, and clear immediately when any mic opens.
        let t_fail = t0 + Duration::from_secs(10);
        st.on_fallback_open_failure("Broken Fallback", t_fail);
        st.on_fallback_open_failure("Broken Fallback", t_fail);
        assert_eq!(
            st.active_failed_fallbacks(t_fail + Duration::from_secs(5)),
            vec!["Broken Fallback".to_string()]
        );
        assert!(
            st.active_failed_fallbacks(t_fail + FAILED_FALLBACK_TTL).is_empty(),
            "failed fallback must become eligible again after TTL"
        );
        st.on_fallback_open_failure("Broken Fallback 2", t_fail);
        st.on_open_success(false);
        assert!(st.active_failed_fallbacks(t_fail).is_empty());

        // An unplugged headset is used again the instant it is back, without any wait.
        st.on_saved_missing();
        assert!(st.saved.is_given_up());
        assert!(st.saved.should_return(t0, true));
    }
}
