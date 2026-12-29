//! Keeps a microphone open during the whole call: the chosen one, or the closest that works.

use std::{
    sync::{Arc, atomic::{AtomicBool, Ordering}, mpsc::SyncSender},
    time::{Duration, Instant},
};

use crate::audio::{
    device::{
        input::system_input,
        name::{classify_mic_label, is_generic_mic_name, match_device_index},
        stream::Heartbeat,
    },
    shared::AudioShared,
};
use super::{
    fallback::{MIC_DEFAULT_FALLBACK_AFTER_FAILS, MicFallbackState, SLOW_ROUNDS},
    input::{classify_mic_open_error, describe_mic_open_error, find_working_fallback_input_device},
    inputs::{Inputs, Outlet, SystemInputs},
};

/// A microphone to open.
struct Mic<D> {
    device: D,
    name: String,
    /// It is the one the user chose, and not a replacement.
    is_saved: bool,
    /// True when picked by auto-fallback after the OS default mic failed repeatedly.
    is_auto_fallback: bool,
    /// Looked at only when it is slow to send its first sound.
    is_bluetooth: bool,
    /// How it was found, for the usage counts.
    found_by: &'static str,
}

pub(super) struct Capture<I: Inputs = SystemInputs> {
    inputs: I,
    /// PipeWire is asked first, where there is one.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    is_pipewire_first: bool,
    shared: Arc<AudioShared>,
    stop: Arc<AtomicBool>,
    outlet: Outlet,
    in_call: bool,
    /// The first opening of a call was counted, whether it worked or not.
    is_counted: bool,
    /// The choice being served: it changes when another microphone is chosen.
    device_gen: Option<u32>,
    fallback: MicFallbackState,
    /// The ones that opened and stayed silent, for the choice being served.
    silent: super::SilentInputs,
    slow_rounds: [Duration; 3],
    /// How many times a microphone set aside was listened to while its replacement is used.
    side_tries: usize,
    /// The system's microphone when it was last looked at.
    last_default: Option<String>,
    /// The same when the one being opened was chosen.
    system_name: String,
    /// The app changes microphone with the system. PipeWire and ALSA do it by themselves.
    follows_system: bool,
    retry_ms: u64,
    /// Openings that failed in a row, and whether this call told it.
    failures: u32,
    is_failure_told: bool,
    is_error_logged: bool,
}

/// A microphone that is open.
struct Opened<I: Inputs> {
    mic: Mic<I::Device>,
    beat: Arc<Heartbeat>,
    outlet: Outlet,
    _stream: I::Stream,
}

impl<I: Inputs> Opened<I> {
    fn is_lost(&self) -> bool {
        self.beat.has_failed() || self.beat.stalled_ms().is_some()
    }
}

/// What to do next.
enum Choice<D> {
    Open(Mic<D>),
    /// There is no microphone.
    Missing,
    /// There are some, and none sends anything.
    AllSilent,
}

/// A microphone set aside, while its replacement is used.
enum SideTry<S> {
    Waits(Instant),
    Listens { name: String, beat: Arc<Heartbeat>, _stream: S },
}

/// How long it is listened to: nobody waits for it, so a slow one has the time to start.
const SIDE_TRY_MS: u64 = 7000;

/// How long a microphone has to send its first sound before another one is opened beside it.
const BESIDE_AFTER_MS: u64 = 1000;

/// The same for a Bluetooth one, which is often slower to start.
const BESIDE_BLUETOOTH_AFTER_MS: u64 = 2500;

/// How long between two looks for the one to open beside it, when there was none: each look asks the system for
/// every microphone.
const BESIDE_AGAIN: Duration = Duration::from_secs(2);

/// How long between two looks for a new microphone once every one is silent.
const REST_MS: u64 = 2000;

/// A microphone that had opened is told once it fails this many times in a row: one that is changing
/// its settings comes back before.
const TOLD_AFTER_FAILURES: u32 = 3;

const FIRST_RETRY_MS: u64 = 200;

impl Capture {
    pub(super) fn new(
        shared: Arc<AudioShared>,
        stop: Arc<AtomicBool>,
        tx: SyncSender<Vec<f32>>,
        in_call: bool,
    ) -> Self {
        Self::on(SystemInputs, true, shared, stop, tx, in_call)
    }
}

impl<I: Inputs> Capture<I> {
    fn on(
        inputs: I,
        is_pipewire_first: bool,
        shared: Arc<AudioShared>,
        stop: Arc<AtomicBool>,
        tx: SyncSender<Vec<f32>>,
        in_call: bool,
    ) -> Self {
        Self {
            inputs,
            is_pipewire_first,
            shared,
            stop,
            outlet: Outlet::new(tx),
            in_call,
            is_counted: false,
            device_gen: None,
            fallback: MicFallbackState::default(),
            silent: super::SilentInputs::default(),
            slow_rounds: SLOW_ROUNDS,
            side_tries: 0,
            last_default: None,
            system_name: String::new(),
            follows_system: cfg!(any(target_os = "windows", target_os = "macos")),
            retry_ms: FIRST_RETRY_MS,
            failures: 0,
            is_failure_told: false,
            is_error_logged: false,
        }
    }

    pub(super) fn run(mut self) {
        while !self.stop.load(Ordering::Relaxed) {
            let (device_gen, wanted, is_suggested) = {
                let selected = self.shared.selected_input.lock();
                let device_gen = self.shared.input_device_gen.load(Ordering::Acquire);
                (device_gen, selected.clone(), self.shared.is_suggestion_pending(device_gen))
            };
            if self.device_gen != Some(device_gen) {
                self.device_gen = Some(device_gen);
                self.fallback = MicFallbackState::default();
                self.silent = super::SilentInputs::default();
                self.side_tries = 0;
                self.last_default = None;
                self.shared.reset_mic_status();
                self.worked();
            }
            if self.shared.mic_blocked() {
                self.silent.stop_slow_round();
            }

            #[cfg(target_os = "linux")]
            if self.is_pipewire_first {
                use crate::pipewire_audio::PipewireInput;
                match crate::pipewire_audio::run_pipewire_input_session(
                    &wanted,
                    is_suggested,
                    self.outlet.tx.clone(),
                    self.stop.clone(),
                    self.shared.clone(),
                    device_gen,
                    self.in_call,
                    &mut self.is_counted,
                    &mut self.silent,
                ) {
                    Ok(PipewireInput::Ended) => {
                        self.worked();
                        self.wait(200);
                        continue;
                    }
                    Ok(PipewireInput::Silent) => {
                        self.wait(200);
                        continue;
                    }
                    Ok(PipewireInput::AllSilent) => {
                        self.on_all_silent();
                        continue;
                    }
                    Err(err) => {
                        *self.shared.active_mic_name.lock() = None;
                        if !self.shared.rollback_suggestion(device_gen) {
                            self.failed("pipewire", &err.to_string());
                        }
                        continue;
                    }
                    // PipeWire unavailable on this host: fall through to ALSA/cpal.
                    Ok(PipewireInput::Unavailable) => {}
                }
            }

            let mic = match self.choose(&wanted, is_suggested) {
                Choice::Open(mic) => mic,
                Choice::Missing => {
                    *self.shared.active_mic_name.lock() = None;
                    if !self.shared.rollback_suggestion(device_gen) {
                        self.count("mic_open_failed", "missing".to_string());
                        *self.shared.mic_label.lock() = "Aucun micro (mode écoute)".to_string();
                        // Ask again every second, so that a headset just plugged in is enough to be heard.
                        self.wait(1000);
                    }
                    continue;
                }
                Choice::AllSilent => {
                    self.on_all_silent();
                    continue;
                }
            };
            let is_saved = mic.is_saved;
            let is_auto_fallback = mic.is_auto_fallback;
            let mic_name = mic.name.clone();
            let err = match self.listen(mic, &wanted, device_gen) {
                Ok(()) => {
                    self.wait(200);
                    continue;
                }
                Err(err) => err,
            };
            self.shared.record_mic_try(&mic_name, &describe_mic_open_error(&err.to_string()));
            *self.shared.active_mic_name.lock() = None;
            if self.shared.rollback_suggestion(device_gen) {
                continue;
            }
            if is_auto_fallback {
                self.fallback.on_fallback_open_failure(&mic_name, Instant::now());
            }
            if !is_suggested && self.fallback.on_open_failure(Instant::now(), is_saved) {
                rooftop_core::diag::log(format!(
                    "mic falling back from saved '{wanted}' to system default input after open error: {err}"
                ));
                self.retry_ms = FIRST_RETRY_MS;
                continue;
            }
            self.failed("cpal", &err.to_string());
        }
    }

    /// A microphone opened and never sent a block (a mixer's headset jack with nothing plugged in, a
    /// game controller): it is set aside once this happened `allowed` times, and the next one is tried.
    fn on_silent(&mut self, mic: &Mic<I::Device>, allowed: u32) {
        rooftop_core::diag::log(format!("mic '{}' opened but never sent a block", mic.name));
        self.shared.record_mic_try(&mic.name, "silent");
        *self.shared.mic_label.lock() = UNAVAILABLE.to_string();
        if self.silent.record(&mic.name, allowed) && mic.is_saved {
            self.fallback.on_saved_missing();
        }
    }

    /// The chosen one gets a second try, as do one already heard in this call, and a Bluetooth one, which can take
    /// longer than that to wake up.
    fn is_trusted(&self, mic: &Mic<I::Device>) -> bool {
        mic.is_saved
            || mic.is_bluetooth
            || self.silent.was_heard(&mic.name)
            || classify_mic_label(&mic.name) == "bluetooth"
    }

    /// Every microphone is silent: they get a second round, then slower and slower ones, none while the
    /// user is muted. One that is plugged in, that the system picks or that the user chooses is tried at
    /// once, and they all are when the user unmutes.
    fn on_all_silent(&mut self) {
        if self.silent.try_all_again() {
            self.fallback = MicFallbackState::default();
            return;
        }
        if self.inputs.is_permission_asked() {
            // Nothing is heard before the user answers the system: nothing is wrong yet. Someone who answers
            // while muted is only heard once unmuted: the microphones are tried again then.
            while (self.inputs.is_permission_asked() || self.shared.mic_blocked()) && self.is_current() {
                std::thread::sleep(Duration::from_millis(200));
            }
            self.silent.start_slow_round();
            self.fallback = MicFallbackState::default();
            return;
        }
        self.shared.no_mic_heard();
        *self.shared.mic_label.lock() = UNAVAILABLE.to_string();
        if self.in_call && !std::mem::replace(&mut self.is_failure_told, true) {
            self.is_counted = true;
            self.shared.push_telemetry("mic_open_failed", "no_callback".to_string());
        }
        let next_round_at = self.silent.next_round_at(Instant::now(), &self.slow_rounds);
        let until = Instant::now() + Duration::from_millis(REST_MS);
        let was_muted = self.shared.mic_blocked();
        while Instant::now() < until && self.is_current() {
            let is_muted = self.shared.mic_blocked();
            if was_muted && !is_muted {
                self.silent.hurry();
            }
            if !is_muted && (was_muted || Instant::now() >= next_round_at) {
                self.silent.start_slow_round();
                self.fallback = MicFallbackState::default();
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    fn is_current(&self) -> bool {
        !self.stop.load(Ordering::Relaxed)
            && Some(self.shared.input_device_gen.load(Ordering::Relaxed)) == self.device_gen
    }

    /// Waits, unless another microphone is chosen in the meantime.
    fn wait(&self, ms: u64) {
        let until = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < until && self.is_current() {
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Counts how the microphone of a call opened, once per call.
    fn count(&mut self, event: &'static str, detail: String) {
        if self.in_call && !std::mem::replace(&mut self.is_counted, true) {
            self.shared.push_telemetry(event, detail);
        }
    }

    fn worked(&mut self) {
        self.retry_ms = FIRST_RETRY_MS;
        self.failures = 0;
        self.is_error_logged = false;
    }

    /// Nothing opened: says why, then waits twice as long each time, up to 15 s (wakes immediately on
    /// device change). A microphone that does not open is not one that comes and goes: it never counts as
    /// flapping.
    fn failed(&mut self, through: &str, err: &str) {
        let reason = classify_mic_open_error(err);
        self.failures += 1;
        if self.in_call
            && !self.is_failure_told
            && (!self.is_counted || self.failures >= TOLD_AFTER_FAILURES)
        {
            self.is_failure_told = true;
            self.is_counted = true;
            self.shared.push_telemetry("mic_open_failed", describe_mic_open_error(err));
        }
        if !std::mem::replace(&mut self.is_error_logged, true) {
            rooftop_core::diag::log(format!("mic stream ({through}) error: {err}"));
        }
        *self.shared.mic_label.lock() = if reason == "audio_service" && cfg!(target_os = "windows") {
            "Service audio Windows arrêté".to_string()
        } else {
            UNAVAILABLE.to_string()
        };
        self.wait(self.retry_ms);
        self.retry_ms = (self.retry_ms * 2).min(15_000);
    }

    // ---- which microphone ----

    /// The chosen microphone, or the system's one when there is no choice or when it does not work, or
    /// another one when that one does not work either.
    fn choose(&mut self, wanted: &str, is_suggested: bool) -> Choice<I::Device> {
        let default = self.system_mic();
        let default_name = default.as_ref().map(|(_, name)| name.clone().unwrap_or_else(|| UNNAMED.to_string()));
        let default_name = default_name.unwrap_or_default();
        self.system_name = default_name.clone();
        self.note_present(&default_name);
        if !wanted.is_empty() && (is_suggested || !self.fallback.saved.is_given_up()) {
            let found = self.find(wanted);
            let is_silent = found.as_ref().is_some_and(|(_, name, _)| self.silent.is_silent(name));
            if let Some((device, name, renamed)) = found.filter(|_| is_suggested || !is_silent) {
                let found_by = if renamed { "mic_rebound_label" } else { "mic_open_saved" };
                return Choice::Open(Mic::new(device, Some(name), true, false, found_by));
            }
            if is_suggested {
                // Never another one in silence: the user accepted this one.
                return Choice::Missing;
            }
            if !is_silent {
                // Unplugged, or its driver is being installed again.
                rooftop_core::diag::log(format!(
                    "saved mic '{wanted}' unavailable, falling back to system default"
                ));
            }
            self.fallback.on_saved_missing();
        }
        let last_default = self.last_default.replace(default_name.clone());
        if last_default.is_some_and(|last| last != default_name) {
            // The system was just told to use this one: it is tried again, once.
            self.silent.forget(&default_name);
        }
        let is_silent = match default {
            Some(_) => self.silent.is_silent(&default_name),
            None => !self.silent.is_empty(),
        };
        if !is_suggested && (is_silent || self.fallback.default_fails >= MIC_DEFAULT_FALLBACK_AFTER_FAILS) {
            let found = self.stand_in(&default_name, false);
            if is_silent || found.is_some() {
                self.fallback.on_broken_default_fallback(default_name.clone());
            }
            if let Some(mic) = found {
                rooftop_core::diag::log(format!(
                    "mic auto-fallback from broken default '{default_name}' -> '{}'",
                    mic.name
                ));
                return Choice::Open(mic);
            }
            if is_silent {
                return Choice::AllSilent;
            }
        }
        match default {
            Some((device, name)) => Choice::Open(Mic::new(device, name, false, false, "mic_open_default")),
            None => Choice::Missing,
        }
    }

    /// The one to use instead of this one: the system's, then the best of the others, but those that failed or
    /// stayed silent. `is_beside`: this one stays open meanwhile.
    fn stand_in(&mut self, instead_of: &str, is_beside: bool) -> Option<Mic<I::Device>> {
        let mut skipped = self.fallback.active_failed_fallbacks(Instant::now());
        skipped.extend_from_slice(self.silent.names());
        let system = self.system_mic().and_then(|(_, name)| name);
        let first = [system, self.inputs.general().map(|input| input.name)];
        let (device, name) =
            find_working_fallback_input_device(&self.inputs, instead_of, &skipped, &first, is_beside)?;
        Some(Mic::new(device, Some(name), false, true, "mic_open_default"))
    }

    /// The system's microphone for a call.
    fn system_mic(&self) -> Option<(I::Device, Option<String>)> {
        let general = || self.inputs.general();
        let input = system_input(self.inputs.for_calls(), general, &|| self.inputs.outputs())?;
        Some((input.device, Some(input.name).filter(|name| !name.is_empty())))
    }

    fn is_bluetooth(&self, name: &str) -> bool {
        let list = self.inputs.list();
        let found = list.iter().find(|input| input.name == name);
        found.is_some_and(|input| input.is_bluetooth(&|| self.inputs.outputs()))
    }

    /// Looks at what is plugged in: a silent microphone that went away can be tried again.
    fn note_present(&mut self, default_name: &str) {
        let list = self.inputs.list();
        self.shared.set_mic_inputs(list.len());
        self.silent.keep_present(list.iter().map(|input| input.name.as_str()), default_name);
    }

    /// The input with this name. True when only the number Windows gives to a socket changed.
    fn find(&self, wanted: &str) -> Option<(I::Device, String, bool)> {
        let mut list = self.inputs.list();
        let names: Vec<String> = list.iter().map(|input| input.name.clone()).collect();
        let (found, renamed) = match_device_index(wanted, &names, is_generic_mic_name)?;
        let input = list.swap_remove(found);
        Some((input.device, input.name, renamed))
    }

    // ---- listening ----

    /// Opens a microphone and stays until it fails, stays silent, or another one must be used.
    fn listen(&mut self, mic: Mic<I::Device>, wanted: &str, device_gen: u32) -> anyhow::Result<()> {
        let planned = self.open(mic)?;
        self.put_on_air(&planned);
        self.count(planned.mic.found_by, classify_mic_label(&planned.mic.name).to_string());
        self.shared.confirm_suggestion(device_gen);
        if let Some(heard) = self.first_to_speak(planned) {
            self.watch(&heard, wanted);
            self.worked();
        }
        *self.shared.active_mic_name.lock() = None;
        if self.stop.load(Ordering::Relaxed) {
            self.shared.set_feedback_mic_tap(None);
        }
        Ok(())
    }

    /// Opens it without sending it yet.
    fn open(&mut self, mic: Mic<I::Device>) -> anyhow::Result<Opened<I>> {
        let outlet = self.outlet.next();
        let (stream, beat, about) = self.inputs.open(&mic.device, &outlet)?;
        rooftop_core::diag::log(format!("mic opened device='{}' {about}", mic.name));
        Ok(Opened { mic, beat, outlet, _stream: stream })
    }

    /// Sends this one, and no other.
    fn put_on_air(&self, opened: &Opened<I>) {
        opened.outlet.take_air();
        *self.shared.active_mic_name.lock() = Some(opened.mic.name.clone());
        *self.shared.mic_label.lock() = opened.mic.name.clone();
        if opened.beat.has_beaten() {
            self.shared.mic_sends(&opened.mic.name);
        }
    }

    /// Waits for the first sound. After a second without any, the best replacement opens beside the planned
    /// microphone and is sent as soon as it is heard; the planned one is preferred if it wakes up in time.
    /// Nothing opens beside it while the user is muted, nor stays open. None when nothing was heard.
    fn first_to_speak(&mut self, mut planned: Opened<I>) -> Option<Opened<I>> {
        let mut beside: Option<Opened<I>> = None;
        let mut next_look_at = Instant::now();
        while self.is_current() {
            if planned.beat.has_beaten() {
                self.put_on_air(&planned);
                return Some(planned);
            }
            let is_cut = self.shared.mic_blocked() || self.shared.is_deafened();
            if let Some(other) = beside.take_if(|other| is_cut || other.is_lost()) {
                self.put_on_air(&planned);
                if other.beat.has_failed() || other.beat.has_beaten() && !is_cut {
                    self.fallback.on_fallback_open_failure(&other.mic.name, Instant::now());
                } else if !is_cut {
                    self.on_silent(&other.mic, 1);
                }
            }
            // Nobody waits for a trusted one while another is tried: it has the time to start.
            let has_time = beside.is_some()
                && self.is_trusted(&planned.mic)
                && !planned.beat.has_failed()
                && planned.beat.age_ms() <= SIDE_TRY_MS;
            if planned.is_lost() && !has_time {
                let Some(next) = beside.take() else {
                    if planned.beat.has_failed() {
                        self.shared.record_mic_flap_reopen(Instant::now());
                    } else {
                        let allowed = if self.is_trusted(&planned.mic) { 2 } else { 1 };
                        self.on_silent(&planned.mic, allowed);
                    }
                    return None;
                };
                self.on_silent(&planned.mic, 1);
                if next.mic.name != self.system_name {
                    self.fallback.on_broken_default_fallback(self.system_name.clone());
                }
                self.put_on_air(&next);
                planned = next;
                continue;
            }
            if let Some(other) = &beside {
                if other.beat.has_beaten() && !other.outlet.is_on_air() {
                    self.put_on_air(other);
                }
            } else if !is_cut && planned.beat.age_ms() >= BESIDE_AFTER_MS && Instant::now() >= next_look_at {
                let left = BESIDE_BLUETOOTH_AFTER_MS.saturating_sub(planned.beat.age_ms());
                planned.mic.is_bluetooth = left > 0 && self.is_bluetooth(&planned.mic.name) || planned.mic.is_bluetooth;
                next_look_at = Instant::now();
                if left > 0 && planned.mic.is_bluetooth {
                    next_look_at += Duration::from_millis(left);
                } else if self.inputs.is_permission_asked() {
                    // Nothing opens before the user answers the system.
                    next_look_at += BESIDE_AGAIN;
                } else if let Some(mic) = self.stand_in(&planned.mic.name, true) {
                    beside = self.open_beside(mic, &planned.mic.name);
                } else {
                    next_look_at += BESIDE_AGAIN;
                }
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        None
    }

    fn open_beside(&mut self, mic: Mic<I::Device>, planned: &str) -> Option<Opened<I>> {
        let name = mic.name.clone();
        rooftop_core::diag::log(format!("mic '{planned}' sends nothing yet, trying '{name}' beside it"));
        self.open(mic)
            .inspect_err(|err| {
                self.shared.record_mic_try(&name, &describe_mic_open_error(&err.to_string()));
                self.fallback.on_fallback_open_failure(&name, Instant::now());
            })
            .ok()
    }

    /// Stays while the microphone works.
    fn watch(&mut self, opened: &Opened<I>, wanted: &str) {
        let Opened { mic, beat, .. } = opened;
        // A mic counts as working once it sends sound, not once it opens.
        let is_instead =
            !self.silent.is_empty() && (mic.is_auto_fallback || !(mic.is_saved || wanted.is_empty()));
        self.fallback.on_open_success(mic.is_saved);
        self.silent.heard(&mic.name);
        self.shared.mic_heard(&mic.name, is_instead);
        let mut last_check = Instant::now();
        let mut aside = SideTry::Waits(last_check);
        while self.is_current() && !beat.has_failed() {
            if let Some(ms) = beat.stalled_ms() {
                rooftop_core::diag::log(format!("mic stream stalled ({ms} ms without callback), restarting"));
                break;
            }
            if self.is_set_aside_back(&mut aside, wanted) {
                return;
            }
            if last_check.elapsed() >= Duration::from_secs(2) {
                last_check = Instant::now();
                if self.is_another_due(mic, wanted) {
                    return;
                }
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        if self.is_current() {
            self.shared.record_mic_flap_reopen(Instant::now());
        }
    }

    /// The chosen microphone, or the system's one already heard in this call, was set aside: it is listened
    /// to from time to time beside its replacement, which goes on. True when it sends sound again.
    fn is_set_aside_back(&mut self, aside: &mut SideTry<I::Stream>, wanted: &str) -> bool {
        if self.silent.is_empty() || self.shared.mic_blocked() {
            // Nothing opens while the user is muted, and nothing stays open.
            if let SideTry::Listens { .. } = aside {
                *aside = SideTry::Waits(Instant::now());
            }
            return false;
        }
        match aside {
            SideTry::Waits(since) => {
                if since.elapsed() < self.slow_rounds[self.side_tries.min(self.slow_rounds.len() - 1)] {
                    return false;
                }
                *aside = SideTry::Waits(Instant::now());
                let Some((device, name)) = self.set_aside(wanted) else {
                    return false;
                };
                self.side_tries += 1;
                // Never on the air: what it says goes nowhere.
                if let Ok((stream, beat, _)) = self.inputs.open(&device, &self.outlet.next()) {
                    *aside = SideTry::Listens { name, beat, _stream: stream };
                }
                false
            }
            SideTry::Listens { name, beat, .. } if beat.has_beaten() => {
                rooftop_core::diag::log(format!("mic '{name}' sends sound again, switching back"));
                self.silent.forget(name);
                self.fallback = MicFallbackState::default();
                true
            }
            SideTry::Listens { beat, .. } => {
                if beat.has_failed() || beat.age_ms() > SIDE_TRY_MS {
                    *aside = SideTry::Waits(Instant::now());
                }
                false
            }
        }
    }

    /// The microphone to go back to, when it was set aside: the chosen one, or without a choice the
    /// system's one if it was heard.
    fn set_aside(&self, wanted: &str) -> Option<(I::Device, String)> {
        let (device, name) = if wanted.is_empty() {
            let (device, name) = self.system_mic()?;
            (device, name.filter(|name| self.silent.was_heard(name))?)
        } else {
            let (device, name, _) = self.find(wanted)?;
            (device, name)
        };
        self.silent.is_silent(&name).then_some((device, name))
    }

    /// The chosen microphone is back, or the system now uses another one.
    fn is_another_due(&mut self, mic: &Mic<I::Device>, wanted: &str) -> bool {
        if !wanted.is_empty() && self.fallback.saved.is_given_up() {
            let found = self.find(wanted);
            self.note_present("");
            // Still there and silent: opening it again would cut the one that works.
            let is_silent = found.as_ref().is_some_and(|(_, name, _)| self.silent.is_silent(name));
            if !is_silent && self.fallback.saved.should_return(Instant::now(), found.is_some()) {
                rooftop_core::diag::log(format!("saved mic '{wanted}' available again, switching back"));
                return true;
            }
        }
        let follows_system = wanted.is_empty() || self.fallback.saved.is_given_up();
        if self.follows_system
            && follows_system
            && mic.name != UNNAMED
            && let Some((default, Some(name))) = self.system_mic()
            && self
                .fallback
                .should_follow_default_switch(&name, &mic.name, self.inputs.is_usable(&default))
        {
            self.silent.forget(&name);
            self.last_default = Some(name.clone());
            rooftop_core::diag::log(format!(
                "system default mic changed '{}' -> '{name}', switching",
                mic.name
            ));
            return true;
        }
        false
    }
}

/// What a report calls a microphone that cannot be used.
const UNAVAILABLE: &str = "Micro indisponible (permission ou périphérique)";

/// What a microphone without a name is called.
const UNNAMED: &str = "Micro système";

impl<D> Mic<D> {
    fn new(
        device: D,
        name: Option<String>,
        is_saved: bool,
        is_auto_fallback: bool,
        found_by: &'static str,
    ) -> Self {
        let name = name.unwrap_or_else(|| UNNAMED.to_string());
        Self { device, name, is_saved, is_auto_fallback, is_bluetooth: false, found_by }
    }
}

#[cfg(test)]
mod tests_silent;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{recorder::CallRecorder, sounds::SoundPlayer};

    const REFUSED: &str = "Failed to initialize audio client: The parameter is incorrect. (os error -2147024809) [rate=48000 ch=2 fmt=F32 tries=2]";

    fn in_call() -> Capture {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.live_call_count.fetch_add(1, Ordering::AcqRel);
        let (tx, _) = std::sync::mpsc::sync_channel(1);
        let mut capture = Capture::new(shared.clone(), Arc::new(AtomicBool::new(false)), tx, true);
        capture.device_gen = Some(shared.input_device_gen.load(Ordering::Acquire));
        capture
    }

    fn told_after(capture: &mut Capture, failures: u32) -> Vec<(&'static str, String)> {
        for _ in 0..failures {
            capture.retry_ms = 0;
            capture.failed("cpal", REFUSED);
        }
        capture.shared.drain_telemetry()
    }

    #[test]
    fn a_microphone_that_does_not_open_is_told_once_and_is_not_flapping() {
        let told = [(
            "mic_open_failed",
            "format code=0x80070057 rate=48000 ch=2 fmt=F32 tries=2".to_string(),
        )];
        assert_eq!(told_after(&mut in_call(), 30), told);

        // Refused in the middle of a call it had opened in: told as well, once it lasts.
        let mut capture = in_call();
        capture.is_counted = true;
        assert_eq!(told_after(&mut capture, 2), []);
        capture.worked();
        assert_eq!(told_after(&mut capture, 2), []);
        assert_eq!(told_after(&mut capture, 1), told);
        assert_eq!(told_after(&mut capture, 30), []);
    }
}
