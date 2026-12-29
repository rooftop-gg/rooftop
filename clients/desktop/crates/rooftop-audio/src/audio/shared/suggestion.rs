//! The microphone suggested when the active one stays silent, and the switch to it.

use std::sync::atomic::{AtomicBool, Ordering};

use crate::audio::device::name::classify_mic_label;
use super::AudioShared;

impl AudioShared {
    /// Suggests another microphone, where someone speaks, for as long as the active one is the same.
    pub(crate) fn suggest_input(&self, device_gen: u32, stop: &AtomicBool, name: &str, event: &'static str) {
        let mut suggested = self.suggested_input.lock();
        if stop.load(Ordering::Relaxed) || self.input_device_gen.load(Ordering::Acquire) != device_gen {
            return;
        }
        *suggested = Some((device_gen, name.to_string()));
        drop(suggested);
        let active = self.active_mic_name.lock().clone();
        let from = match active {
            Some(active) => classify_mic_label(&active),
            None if self.selected_input.lock().is_empty() => "default",
            None => "saved",
        };
        self.push_telemetry(event, format!("{from}_to_{}", classify_mic_label(name)));
    }

    pub fn suggested_input(&self) -> Option<String> {
        let cur_gen = self.input_device_gen.load(Ordering::Acquire);
        let guard = self.suggested_input.lock();
        guard
            .as_ref()
            .filter(|(g, _)| *g == cur_gen)
            .map(|(_, name)| name.clone())
    }

    pub fn take_suggested_input(&self) -> Option<String> {
        let cur_gen = self.input_device_gen.load(Ordering::Acquire);
        self.suggested_input
            .lock()
            .take()
            .filter(|(g, _)| *g == cur_gen)
            .map(|(_, name)| name)
    }

    pub fn clear_mic_suggestion(&self) {
        *self.suggested_input.lock() = None;
    }

    pub fn dismiss_suggested_input(&self, name: &str) {
        let mut dismissed = self.dismissed_inputs.lock();
        if !dismissed.iter().any(|x| x.eq_ignore_ascii_case(name)) {
            dismissed.push(name.to_string());
        }
        drop(dismissed);
        self.suggested_input
            .lock()
            .take_if(|(_, x)| x.eq_ignore_ascii_case(name));
        self.probe_cooldown_bump.store(true, Ordering::Release);
    }

    /// Is the microphone being opened one the user just accepted?
    pub(crate) fn is_suggestion_pending(&self, device_gen: u32) -> bool {
        let pending = self.pending_suggestion_switch.lock();
        pending.as_ref().is_some_and(|(g, ..)| *g == device_gen)
    }

    /// The suggested microphone plays: the switch is confirmed. Holds `selected_input`, so that
    /// leaving the call at the same moment never drops a switch that just succeeded.
    pub(crate) fn confirm_suggestion(&self, device_gen: u32) {
        let selected = self.selected_input.lock();
        let Some((name, previous, from)) = self.take_pending_suggestion(device_gen) else {
            return;
        };
        *self.mic_switch_result.lock() = Some((device_gen, Ok((name.clone(), previous))));
        drop(selected);
        self.push_telemetry(
            "mic_suggestion_accepted",
            format!("{from}_to_{}", classify_mic_label(&name)),
        );
    }

    /// The suggested microphone does not open: back to the previous one. False when there was none.
    pub(crate) fn rollback_suggestion(&self, device_gen: u32) -> bool {
        let mut selected = self.selected_input.lock();
        let Some((name, previous, _)) = self.take_pending_suggestion(device_gen) else {
            return false;
        };
        *selected = previous;
        let next_gen = self.input_device_gen.fetch_add(1, Ordering::Release).wrapping_add(1);
        *self.mic_switch_result.lock() = Some((next_gen, Err(name.clone())));
        drop(selected);
        self.dismiss_suggested_input(&name);
        true
    }

    fn take_pending_suggestion(&self, device_gen: u32) -> Option<(String, String, &'static str)> {
        if self.input_device_gen.load(Ordering::Acquire) != device_gen {
            return None;
        }
        self.pending_suggestion_switch
            .lock()
            .take_if(|(g, ..)| *g == device_gen)
            .map(|(_, name, previous, from)| (name, previous, from))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{recorder::CallRecorder, sounds::SoundPlayer};

    fn switching_to(name: &str) -> std::sync::Arc<AudioShared> {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.input_device_gen.store(7, Ordering::Release);
        *shared.selected_input.lock() = name.to_string();
        *shared.pending_suggestion_switch.lock() =
            Some((7, name.to_string(), "Old Mic".to_string(), "builtin"));
        shared
    }

    #[test]
    fn a_suggested_microphone_that_opens_is_kept() {
        let shared = switching_to("USB Mic");
        assert!(shared.is_suggestion_pending(7) && !shared.is_suggestion_pending(6));
        shared.confirm_suggestion(6);
        assert!(shared.mic_switch_result.lock().is_none(), "another microphone was chosen since");
        shared.confirm_suggestion(7);
        let result = shared.mic_switch_result.lock().take();
        assert_eq!(result, Some((7, Ok(("USB Mic".to_string(), "Old Mic".to_string())))));
        assert_eq!(*shared.selected_input.lock(), "USB Mic");
        assert!(!shared.rollback_suggestion(7), "nothing is pending any more");
    }

    #[test]
    fn a_suggested_microphone_that_fails_gives_the_previous_one_back() {
        let shared = switching_to("USB Mic");
        shared.suggest_input(7, &AtomicBool::new(false), "USB Mic", "mic_silent_detected");
        assert_eq!(shared.suggested_input().as_deref(), Some("USB Mic"));
        assert!(shared.rollback_suggestion(7));
        assert_eq!(*shared.selected_input.lock(), "Old Mic");
        assert_eq!(*shared.mic_switch_result.lock(), Some((8, Err("USB Mic".to_string()))));
        assert!(shared.suggested_input().is_none());
        assert_eq!(*shared.dismissed_inputs.lock(), ["USB Mic"], "never suggested again");
    }
}
