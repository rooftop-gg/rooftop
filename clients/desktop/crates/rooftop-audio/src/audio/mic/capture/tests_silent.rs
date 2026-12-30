//! Microphones that open and never send a sound, on a computer made up for the test.

use cpal::{DeviceType, InterfaceType};
use parking_lot::Mutex;
use std::{collections::HashMap, thread::JoinHandle};

use super::*;
use crate::{audio::{device::input::Input, shared::MicNotice}, recorder::CallRecorder, sounds::SoundPlayer};

mod beside;

const PAD: &str = "Headset Microphone (Wireless Controller)";
const USB: &str = "Microphone (USB Audio Interface)";
const LAPTOP: &str = "Microphone Array (Realtek Audio)";

#[derive(Default)]
struct Computer {
    /// Its microphones, and whether each one sends sound.
    mics: Vec<(&'static str, bool)>,
    default: Option<&'static str>,
    /// The one it keeps for calls.
    for_calls: Option<&'static str>,
    /// What it says of them, when it does.
    kinds: HashMap<&'static str, (DeviceType, InterfaceType)>,
    /// What plays, in lower case.
    outputs: Vec<String>,
    /// How many times the microphones were listed.
    looks: u32,
    is_permission_asked: bool,
    /// The ones that take this long to send their first block, in real time.
    wakes_ms: HashMap<&'static str, u64>,
    /// The ones opened, in order, and the ones open now.
    opened: Vec<String>,
    open_now: Vec<String>,
    /// The last one that sent sound when it opened.
    beat: Option<Arc<Heartbeat>>,
}

impl Computer {
    fn input(&self, name: &str) -> Input<String> {
        let (kind, interface) = self.kinds.get(name).copied().unwrap_or_default();
        Input { device: name.to_string(), name: name.to_string(), kind, interface }
    }

    fn real(default: &'static str, mics: &[(&'static str, u64)]) -> Self {
        Self {
            mics: mics.iter().map(|(name, _)| (*name, true)).collect(),
            wakes_ms: mics.iter().copied().collect(),
            default: Some(default),
            ..Self::default()
        }
    }
}

struct MadeUp(Arc<Mutex<Computer>>);

impl Inputs for MadeUp {
    type Device = String;
    type Stream = Open;

    fn list(&self) -> Vec<Input<String>> {
        let mut computer = self.0.lock();
        computer.looks += 1;
        computer.mics.iter().map(|(name, _)| computer.input(name)).collect()
    }

    fn for_calls(&self) -> Option<Input<String>> {
        let computer = self.0.lock();
        computer.for_calls.map(|name| computer.input(name))
    }

    fn general(&self) -> Option<Input<String>> {
        let computer = self.0.lock();
        computer.default.map(|name| computer.input(name))
    }

    fn outputs(&self) -> Vec<String> {
        self.0.lock().outputs.clone()
    }

    fn is_usable(&self, _: &String) -> bool {
        true
    }

    fn open(&self, name: &String, outlet: &Outlet) -> anyhow::Result<(Open, Arc<Heartbeat>, String)> {
        let mut computer = self.0.lock();
        computer.opened.push(name.clone());
        computer.open_now.push(name.clone());
        let open = Open { name: name.clone(), computer: self.0.clone(), is_closed: Arc::default() };
        if let Some(ms) = computer.wakes_ms.get(name.as_str()).copied() {
            let beat = Heartbeat::new();
            let from = computer.mics.iter().position(|(mic, _)| mic == name).unwrap() as f32;
            let (heard, outlet, is_closed) = (beat.clone(), outlet.clone(), open.is_closed.clone());
            std::thread::spawn(move || {
                while !is_closed.load(Ordering::Relaxed) {
                    if heard.age_ms() >= ms {
                        heard.beat();
                        outlet.send(&[from]);
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
            });
            return Ok((open, beat, String::new()));
        }
        let sends = computer.mics.iter().any(|(mic, sends)| mic == name && *sends);
        // A silent one is already as old as it takes to be given up.
        let beat = Heartbeat::opened_ago(if sends { 0 } else { 8000 });
        if sends {
            beat.beat();
            computer.beat = Some(beat.clone());
        }
        Ok((open, beat, String::new()))
    }

    fn is_permission_asked(&self) -> bool {
        self.0.lock().is_permission_asked
    }
}

/// A microphone that is open, until it is dropped.
struct Open {
    name: String,
    computer: Arc<Mutex<Computer>>,
    is_closed: Arc<AtomicBool>,
}

impl Drop for Open {
    fn drop(&mut self) {
        self.is_closed.store(true, Ordering::Relaxed);
        let open_now = &mut self.computer.lock().open_now;
        let found = open_now.iter().position(|name| *name == self.name);
        open_now.swap_remove(found.unwrap());
    }
}

struct Call {
    /// The blocks sent to the room, by the number of their microphone.
    sent: std::sync::mpsc::Receiver<Vec<f32>>,
    computer: Arc<Mutex<Computer>>,
    shared: Arc<AudioShared>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    is_muted: bool,
}

impl Call {
    /// Muted, so that every change of microphone is seen to keep it so.
    fn start(wanted: &str, default: &'static str, mics: &[(&'static str, bool)]) -> Self {
        Self::start_with(true, SLOW_ROUNDS, wanted, default, mics)
    }

    fn start_with(
        is_muted: bool,
        slow_rounds: [Duration; 3],
        wanted: &str,
        default: &'static str,
        mics: &[(&'static str, bool)],
    ) -> Self {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.live_call_count.fetch_add(1, Ordering::AcqRel);
        shared.muted.store(is_muted, Ordering::Relaxed);
        *shared.selected_input.lock() = wanted.to_string();
        let computer = Computer { mics: mics.to_vec(), default: Some(default), ..Computer::default() };
        Self::on(computer, is_muted, slow_rounds, shared)
    }

    /// Its microphones send their first block after this long, in real time.
    fn start_real(wanted: &str, default: &'static str, mics: &[(&'static str, u64)]) -> Self {
        Self::start_on(Computer::real(default, mics), wanted, false)
    }

    fn start_on(computer: Computer, wanted: &str, is_muted: bool) -> Self {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.live_call_count.fetch_add(1, Ordering::AcqRel);
        shared.muted.store(is_muted, Ordering::Relaxed);
        *shared.selected_input.lock() = wanted.to_string();
        Self::on(computer, is_muted, SLOW_ROUNDS, shared)
    }

    fn on(computer: Computer, is_muted: bool, slow_rounds: [Duration; 3], shared: Arc<AudioShared>) -> Self {
        let (computer, stop) = (Arc::new(Mutex::new(computer)), Arc::new(AtomicBool::new(false)));
        let (tx, sent) = std::sync::mpsc::sync_channel(10_000);
        let inputs = MadeUp(computer.clone());
        let mut capture = Capture::on(inputs, false, shared.clone(), stop.clone(), tx, true);
        capture.slow_rounds = slow_rounds;
        capture.follows_system = true;
        let thread = Some(std::thread::spawn(move || capture.run()));
        Self { sent, computer, shared, stop, thread, is_muted }
    }

    fn opened(&self) -> Vec<String> {
        self.computer.lock().opened.clone()
    }

    fn uses(&self, name: &str) -> bool {
        self.shared.active_mic_name.lock().as_deref() == Some(name)
    }

    fn wait_for(&self, what: &str, is_done: impl Fn(&Self) -> bool) {
        let until = Instant::now() + Duration::from_secs(8);
        while !is_done(self) {
            assert!(Instant::now() < until, "never: {what}; opened: {:?}", self.opened());
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn mute(&mut self, is_muted: bool) {
        self.is_muted = is_muted;
        self.shared.muted.store(is_muted, Ordering::Relaxed);
    }

    fn choose(&self, name: &str) {
        *self.shared.selected_input.lock() = name.to_string();
        self.shared.input_device_gen.fetch_add(1, Ordering::Release);
    }
}

impl Drop for Call {
    fn drop(&mut self) {
        let is_muted = self.shared.muted.load(Ordering::Relaxed);
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.thread.take().unwrap().join();
        if !std::thread::panicking() {
            assert_eq!(is_muted, self.is_muted, "changing microphone never mutes nor unmutes");
            assert_eq!(self.computer.lock().open_now, [""; 0], "every microphone is closed with the call");
        }
    }
}

#[test]
fn a_silent_default_gives_way_to_the_next_microphone_and_is_not_opened_again() {
    let call = Call::start("", PAD, &[(PAD, false), (USB, true)]);
    call.wait_for("the other one is used", |call| call.uses(USB));
    assert_eq!(call.opened(), [PAD, USB]);

    // The replacement breaks later in the call: it is opened again, not the one that was silent.
    call.computer.lock().beat.take().unwrap().fail();
    call.wait_for("a third opening", |call| call.opened().len() == 3);
    assert_eq!(call.opened(), [PAD, USB, USB]);
}

#[test]
fn a_silent_microphone_alone_is_not_opened_in_a_loop_and_a_new_one_is_enough() {
    let call = Call::start("", PAD, &[(PAD, false)]);
    call.wait_for("two openings", |call| call.opened().len() == 2);
    std::thread::sleep(Duration::from_secs(3));
    assert_eq!(call.opened(), [PAD, PAD], "left alone");

    call.computer.lock().mics.push((USB, true));
    call.wait_for("the one just plugged in is used", |call| call.uses(USB));
    assert_eq!(call.opened(), [PAD, PAD, USB]);
}

#[test]
fn the_chosen_microphone_gets_a_second_try_and_another_choice_counts_again() {
    let call = Call::start(USB, LAPTOP, &[(USB, false), (LAPTOP, true)]);
    call.wait_for("the system's one is used", |call| call.uses(LAPTOP));
    assert_eq!(call.opened(), [USB, USB, LAPTOP]);

    // Chosen again by hand, once it works.
    call.computer.lock().mics[0].1 = true;
    call.choose(USB);
    call.wait_for("the chosen one is used", |call| call.uses(USB));
    assert_eq!(call.opened(), [USB, USB, LAPTOP, USB]);
}

#[test]
fn the_user_is_told_what_is_used_instead_or_that_nothing_is_heard() {
    let call = Call::start("", PAD, &[(PAD, false), (USB, true)]);
    call.wait_for("the other one is used", |call| call.uses(USB));
    call.wait_for("it is heard", |call| call.shared.take_mic_notice() == Some(MicNotice::Replaced(USB.into())));
    assert_eq!(call.shared.describe_mic_tries(), "mic_inputs=2 mic_tries=[headset:silent, usb:heard]");
    assert_eq!(call.shared.drain_telemetry(), [("mic_open_default", "headset".to_string())], "nothing to report");
    drop(call);

    let call = Call::start("", PAD, &[(PAD, false), (LAPTOP, false)]);
    call.wait_for("a report", |call| {
        call.shared.drain_telemetry().contains(&("mic_open_failed", "no_callback".to_string()))
    });
    assert_eq!(call.opened(), [PAD, LAPTOP, PAD, LAPTOP], "two rounds");
    assert_eq!(call.shared.take_mic_notice(), Some(MicNotice::Unheard));
    assert!(call.shared.is_no_mic_heard());
    assert_eq!(
        call.shared.describe_mic_tries(),
        "mic_inputs=2 mic_tries=[headset:silent, builtin:silent, headset:silent, builtin:silent]"
    );
    assert_eq!(
        call.shared.describe_mic_failure("no_callback"),
        "mic_open_failed: no_callback more: mic_inputs=2 mic_tries=[headset:silent, builtin:silent, headset:silent, builtin:silent]"
    );
    assert_eq!(call.shared.describe_mic_failure("busy"), "mic_open_failed: busy");

    // One of them wakes up, and the system is told to use it: it is tried again.
    let mut computer = call.computer.lock();
    computer.mics[1].1 = true;
    computer.default = Some(LAPTOP);
    drop(computer);
    call.wait_for("the new default is used", |call| call.uses(LAPTOP) && !call.shared.is_no_mic_heard());
    assert_eq!(call.shared.take_mic_notice(), None);
}

#[test]
fn the_chosen_microphone_that_stays_silent_does_not_cut_the_one_that_works() {
    let call = Call::start(USB, LAPTOP, &[(USB, false), (LAPTOP, true)]);
    call.wait_for("the system's one is used", |call| call.uses(LAPTOP));
    call.wait_for("the user knows", |call| {
        call.shared.take_mic_notice() == Some(MicNotice::Replaced(LAPTOP.into()))
    });
    // The search for a chosen microphone that is back runs every 2 s.
    let beat = call.computer.lock().beat.clone().unwrap();
    for _ in 0..26 {
        beat.beat();
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(call.opened(), [USB, USB, LAPTOP]);

    // Unplugged, then plugged in again: it is used at once.
    call.computer.lock().mics.remove(0);
    for _ in 0..23 {
        beat.beat();
        std::thread::sleep(Duration::from_millis(100));
    }
    call.computer.lock().mics.push((USB, true));
    for _ in 0..25 {
        beat.beat();
        std::thread::sleep(Duration::from_millis(100));
    }
    call.wait_for("the chosen one is used", |call| call.uses(USB));
}

/// 15 s, 30 s and 60 s, fifty times faster.
const FAST: [Duration; 3] = [Duration::from_millis(300), Duration::from_millis(600), Duration::from_millis(1200)];

#[test]
fn a_microphone_silent_for_a_minute_is_heard_once_it_wakes_up_without_a_gesture() {
    let call = Call::start_with(false, FAST, "", PAD, &[(PAD, false)]);
    call.wait_for("the user knows", |call| call.shared.take_mic_notice() == Some(MicNotice::Unheard));
    // Two openings, then the slow ones of the first minute.
    call.wait_for("slow rounds", |call| call.opened().len() == 4);
    assert!(call.shared.is_no_mic_heard(), "still said in the settings");
    assert_eq!(call.shared.take_mic_notice(), None, "not told twice");
    let reports = call.shared.drain_telemetry();
    assert_eq!(reports.iter().filter(|(event, _)| *event == "mic_open_failed").count(), 1);

    call.computer.lock().mics[0].1 = true;
    call.wait_for("it is heard", |call| call.uses(PAD) && !call.shared.is_no_mic_heard());
    assert_eq!(call.opened().len(), 5);
    assert_eq!((call.shared.take_mic_notice(), call.shared.drain_telemetry()), (None, vec![]));
}

#[test]
fn silent_microphones_are_left_alone_while_muted_and_tried_at_once_when_unmuted() {
    let mut call = Call::start_with(true, FAST, USB, PAD, &[(PAD, false), (USB, false)]);
    call.wait_for("a report", |call| {
        call.shared.drain_telemetry().contains(&("mic_open_failed", "no_callback".to_string()))
    });
    let opened = call.opened().len();
    std::thread::sleep(Duration::from_millis(2500));
    assert_eq!(call.opened().len(), opened, "nothing opens while muted");

    call.computer.lock().mics[1].1 = true;
    call.mute(false);
    call.wait_for("the chosen one is heard", |call| call.uses(USB) && !call.shared.is_no_mic_heard());
    assert_eq!(call.opened().len(), opened + 1);
}

#[test]
fn a_virtual_cable_or_a_capture_card_never_stands_in_even_alone() {
    let cable = "CABLE Output (VB-Audio Virtual Cable)";
    let card = "Digital Audio Interface (USB3.0 HD Audio Capture)";
    let call = Call::start("", PAD, &[(PAD, false), (cable, true), (card, true)]);
    call.wait_for("the user knows", |call| call.shared.take_mic_notice() == Some(MicNotice::Unheard));
    assert_eq!(call.opened(), [PAD, PAD]);

    // A real one passes before a doubtful one, and the user can still choose the cable.
    let call = Call::start("", PAD, &[(PAD, false), (cable, true), ("USB Line", true), (LAPTOP, true)]);
    call.wait_for("the real one is used", |call| call.uses(LAPTOP));
    call.choose(cable);
    call.wait_for("the chosen one is used", |call| call.uses(cable));
}

#[test]
fn the_system_going_from_a_silent_microphone_to_another_silent_one_tries_it_once() {
    let call = Call::start("", PAD, &[(PAD, false), (LAPTOP, false)]);
    call.wait_for("two rounds", |call| call.shared.is_no_mic_heard());
    let opened = call.opened().len();
    call.computer.lock().default = Some(LAPTOP);
    std::thread::sleep(Duration::from_millis(5000));
    assert_eq!(call.opened()[opened..], [LAPTOP], "once, muted or not");

    call.computer.lock().mics.push((USB, true));
    call.wait_for("the one that works is used", |call| call.uses(USB));
    assert_eq!(call.opened()[opened..], [LAPTOP, USB]);

    // The same while another one is used.
    call.computer.lock().default = Some(PAD);
    let beat = call.computer.lock().beat.clone().unwrap();
    call.wait_for("the new default is tried", |call| {
        beat.beat();
        call.opened().len() == opened + 3
    });
    call.wait_for("back to the one that works", |call| call.uses(USB));
    assert_eq!(call.opened()[opened..], [LAPTOP, USB, PAD, USB]);
}

#[test]
fn a_microphone_already_heard_comes_back_without_cutting_its_replacement() {
    for wanted in ["", USB] {
        let default = if wanted.is_empty() { USB } else { LAPTOP };
        let call = Call::start_with(false, FAST, wanted, default, &[(USB, true), (LAPTOP, true)]);
        call.wait_for("it is used", |call| call.uses(USB));
        std::thread::sleep(Duration::from_millis(100));

        // The computer wakes up: it opens again and sends nothing, twice.
        let first = call.computer.lock().beat.clone().unwrap();
        call.computer.lock().mics[0].1 = false;
        first.fail();
        call.wait_for("the other one is used", |call| call.uses(LAPTOP));
        assert_eq!(call.opened(), [USB, USB, USB, LAPTOP]);

        // Listened to beside the replacement, which is never closed.
        let beat = call.computer.lock().beat.clone().unwrap();
        call.wait_for("listened to twice", |call| {
            beat.beat();
            assert!(call.uses(LAPTOP));
            call.opened().len() == 6
        });
        assert_eq!(call.opened()[4..], [USB, USB]);
        call.computer.lock().mics[0].1 = true;
        call.wait_for("it is back", |call| {
            beat.beat();
            call.uses(USB)
        });
        assert_eq!(call.opened()[6..], [USB, USB], "listened to, then used");
    }
}

#[test]
fn nothing_is_said_while_the_system_asks_for_the_microphone() {
    let call = Call::start_with(false, FAST, "", PAD, &[(PAD, false)]);
    call.computer.lock().is_permission_asked = true;
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!call.shared.is_no_mic_heard() && call.shared.take_mic_notice().is_none());

    let mut computer = call.computer.lock();
    (computer.is_permission_asked, computer.mics[0].1) = (false, true);
    drop(computer);
    call.wait_for("it is heard", |call| call.uses(PAD));
    assert_eq!(call.shared.drain_telemetry(), [("mic_open_default", "headset".to_string())]);
}

#[test]
fn without_a_choice_the_microphone_the_system_keeps_for_calls_is_used_and_followed() {
    let call = Call::start("", LAPTOP, &[(LAPTOP, true), (USB, true), (PAD, false)]);
    call.wait_for("the general one, for want of another", |call| call.uses(LAPTOP));
    let set = |name| call.computer.lock().for_calls = Some(name);
    let beat = call.computer.lock().beat.clone().unwrap();
    set(USB);
    call.wait_for("the one for calls", |call| {
        beat.beat();
        call.uses(USB)
    });
    drop(call);

    // It sends nothing: the general one comes next, before one that looks better.
    let line = "USB Line";
    let mics = [(PAD, false), (USB, true), (line, true)];
    let call = Call::start(LAPTOP, line, &mics);
    call.computer.lock().for_calls = Some(PAD);
    call.choose("");
    call.wait_for("the general one", |call| call.uses(line));
    assert_eq!(call.opened()[call.opened().len() - 2..], [PAD, line]);
}

#[test]
fn a_microphone_by_its_type_stands_in_before_one_by_its_name() {
    let line = "Microphone (Line 3/4)";
    let call = Call::start(LAPTOP, LAPTOP, &[(PAD, false), (LAPTOP, true), (line, true), ("Analogue 1 + 2", true)]);
    let mut computer = call.computer.lock();
    computer.kinds.insert(line, (DeviceType::Unknown, InterfaceType::Line));
    computer.kinds.insert("Analogue 1 + 2", (DeviceType::Microphone, InterfaceType::Usb));
    computer.mics.remove(1);
    computer.default = Some(PAD);
    drop(computer);
    call.choose("");
    call.wait_for("the real microphone", |call| call.uses("Analogue 1 + 2"));
    assert!(!call.opened().contains(&line.to_string()));
}

#[test]
fn the_microphone_allowed_while_muted_is_tried_once_unmuted_and_nothing_is_said() {
    let mut call = Call::start_with(true, FAST, "", PAD, &[(PAD, false)]);
    call.computer.lock().is_permission_asked = true;
    call.wait_for("it was tried", |call| call.opened().len() == 2);
    std::thread::sleep(Duration::from_millis(500));
    let mut computer = call.computer.lock();
    (computer.is_permission_asked, computer.mics[0].1) = (false, true);
    drop(computer);
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!call.shared.is_no_mic_heard() && call.shared.take_mic_notice().is_none());
    assert_eq!(call.shared.drain_telemetry(), [("mic_open_default", "headset".to_string())]);
    assert_eq!(call.opened().len(), 2, "nothing opens while muted");

    call.mute(false);
    call.wait_for("it is heard", |call| call.uses(PAD) && call.opened().len() == 3);
}

#[test]
fn a_bluetooth_headset_kept_for_calls_gives_way_to_a_real_general_microphone() {
    let headset = "Micro-casque (Unheard Of)";
    let cable = "CABLE Output (VB-Audio Virtual Cable)";
    for (general, used) in [(USB, USB), (cable, headset)] {
        let mut computer = Computer::real(general, &[(headset, 0), (general, 0)]);
        computer.for_calls = Some(headset);
        computer.kinds.insert(headset, (DeviceType::Headset, InterfaceType::Bluetooth));
        let call = Call::start_on(computer, "", false);
        call.wait_for("it is used", |call| call.uses(used));
        std::thread::sleep(Duration::from_millis(2500));
        assert_eq!(call.opened(), [used]);
    }
}

#[test]
fn a_change_of_microphone_nobody_asked_for_is_told_once() {
    let mut computer = Computer::real(LAPTOP, &[(LAPTOP, 0), (USB, 0)]);
    computer.for_calls = Some(LAPTOP);
    let call = Call::start_on(computer, "", false);
    call.wait_for("the first one is used", |call| call.uses(LAPTOP));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(call.shared.take_mic_notice(), None, "nothing changed");

    call.computer.lock().for_calls = Some(USB);
    call.wait_for("the change is told", |call| {
        call.shared.take_mic_notice() == Some(MicNotice::Replaced(USB.into()))
    });
    std::thread::sleep(Duration::from_millis(2500));
    assert_eq!(call.shared.take_mic_notice(), None, "once");
    assert_eq!(call.shared.mic_switches.load(Ordering::Relaxed), 1, "the voice is learned again");

    call.choose(LAPTOP);
    call.wait_for("the chosen one is used", |call| call.uses(LAPTOP));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(call.shared.take_mic_notice(), None, "asked for");
}
