//! What became of the microphones tried for the choice being served: for the user, and for a report.

use std::{collections::VecDeque, sync::atomic::Ordering};

use crate::audio::device::name::classify_mic_label;
use super::AudioShared;

/// Openings a report tells, the last ones.
const TOLD_TRIES: usize = 12;

/// What the user is told, once.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MicNotice {
    /// This one is used now, and the user did not ask for it: the other one sent nothing, was unplugged, works
    /// again, or the system changed its own.
    Replaced(String),
    /// No microphone sends anything.
    Unheard,
}

#[derive(Debug, Default)]
pub struct MicStatus {
    /// How many inputs the system lists.
    inputs: usize,
    /// The kind of each microphone opened and what came of it, never its name.
    tries: VecDeque<String>,
    is_unheard: bool,
    /// The last one used, and the last one whose sound was sent: they differ while two are tried at once.
    used: Option<String>,
    sent: Option<String>,
    notice: Option<MicNotice>,
}

impl AudioShared {
    /// Another choice is served.
    pub(crate) fn reset_mic_status(&self) {
        *self.mic_status.lock() = MicStatus::default();
    }

    pub(crate) fn set_mic_inputs(&self, inputs: usize) {
        self.mic_status.lock().inputs = inputs;
    }

    pub(crate) fn record_mic_try(&self, name: &str, result: &str) {
        let tries = &mut self.mic_status.lock().tries;
        if tries.len() >= TOLD_TRIES {
            tries.pop_front();
        }
        tries.push_back(format!("{}:{result}", classify_mic_label(name)));
    }

    /// The sound sent is the one of this microphone. When it was another one's, what was learned of the voice is
    /// forgotten (`Processor`).
    pub(crate) fn mic_sends(&self, name: &str) {
        let last = self.mic_status.lock().sent.replace(name.to_string());
        if last.is_some_and(|last| last != name) {
            self.mic_switches.fetch_add(1, Ordering::Release);
        }
    }

    /// A microphone sends sound. `is_instead`: it stands in for one that sent nothing.
    pub(crate) fn mic_heard(&self, name: &str, is_instead: bool) {
        self.record_mic_try(name, "heard");
        self.mic_sends(name);
        let mut status = self.mic_status.lock();
        status.is_unheard = false;
        status.notice = None;
        let last = status.used.replace(name.to_string());
        if last.as_deref() != Some(name) && (is_instead || last.is_some()) {
            status.notice = Some(MicNotice::Replaced(name.to_string()));
        }
    }

    /// Every microphone was tried, and none sends anything.
    pub(crate) fn no_mic_heard(&self) {
        let mut status = self.mic_status.lock();
        if !std::mem::replace(&mut status.is_unheard, true) {
            status.notice = Some(MicNotice::Unheard);
        }
    }

    pub fn is_no_mic_heard(&self) -> bool {
        self.mic_status.lock().is_unheard
    }

    pub fn take_mic_notice(&self) -> Option<MicNotice> {
        self.mic_status.lock().notice.take()
    }

    /// The words of a report on a microphone that failed. When none sends anything, which ones were tried,
    /// by kind and never by name; what follows « more: » does not make another report.
    pub fn describe_mic_failure(&self, detail: &str) -> String {
        if detail == "no_callback" {
            format!("mic_open_failed: {detail} more: {}", self.describe_mic_tries())
        } else {
            format!("mic_open_failed: {detail}")
        }
    }

    /// For a report: `mic_inputs=2 mic_tries=[headset:silent, usb:heard]`.
    pub fn describe_mic_tries(&self) -> String {
        let status = self.mic_status.lock();
        let tries: Vec<&str> = status.tries.iter().map(String::as_str).collect();
        format!("mic_inputs={} mic_tries=[{}]", status.inputs, tries.join(", "))
    }
}
