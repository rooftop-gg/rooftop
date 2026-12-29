//! Another microphone opens beside one that takes too long to send its first sound.

use super::*;

const NEVER: u64 = 600_000;

impl Call {
    /// The microphones sent so far, one after the other.
    fn sent(&self) -> Vec<&'static str> {
        let numbers = self.sent.try_iter().map(|block| block[0] as usize);
        let mut sent: Vec<_> = numbers.map(|number| self.computer.lock().mics[number].0).collect();
        sent.dedup();
        sent
    }

    fn open_now(&self) -> Vec<String> {
        self.computer.lock().open_now.clone()
    }

    fn first_sound_ms(&self, start: Instant) -> u128 {
        self.sent.recv_timeout(Duration::from_secs(20)).expect("a sound");
        start.elapsed().as_millis()
    }
}

fn pause(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

#[test]
fn someone_is_heard_after_a_second_when_the_planned_microphone_is_silent() {
    let start = Instant::now();
    let call = Call::start_real("", PAD, &[(PAD, NEVER), (USB, 40)]);
    let first = call.first_sound_ms(start);
    assert!((1000..2500).contains(&first), "{first} ms");
    assert_eq!(call.shared.take_mic_notice(), None, "the planned one can still wake up");

    call.wait_for("the user knows", |call| {
        call.shared.take_mic_notice() == Some(MicNotice::Replaced(USB.into()))
    });
    assert!(start.elapsed() >= Duration::from_millis(3500));
    pause(2500);
    assert_eq!(call.opened(), [PAD, USB], "the one that is heard is not opened again");
    assert_eq!((call.open_now(), call.sent()), (vec![USB.to_string()], vec![USB]));
    assert_eq!(call.shared.take_mic_notice(), None, "told once");
}

#[test]
fn two_silent_microphones_do_not_wait_for_each_other() {
    let yeti = "Microphone (Blue Yeti)";
    let start = Instant::now();
    let call = Call::start_real("", PAD, &[(PAD, NEVER), (yeti, NEVER), (USB, 40)]);
    let first = call.first_sound_ms(start);
    assert!(first < 5000, "{first} ms");
    assert_eq!(call.opened(), [PAD, yeti, USB]);
}

#[test]
fn the_planned_microphone_that_wakes_up_in_time_is_preferred() {
    let call = Call::start_real("", PAD, &[(PAD, 2000), (USB, 40)]);
    pause(4500);
    assert_eq!(call.sent(), [USB, PAD], "one at a time");
    assert_eq!((call.opened(), call.open_now()), (vec![PAD.to_string(), USB.to_string()], vec![PAD.to_string()]));
    assert_eq!(call.shared.take_mic_notice(), None);
}

#[test]
fn nothing_opens_beside_a_microphone_that_starts_in_time() {
    let call = Call::start_real("", PAD, &[(PAD, 500), (USB, 40)]);
    pause(2000);
    assert_eq!((call.opened(), call.sent()), (vec![PAD.to_string()], vec![PAD]));
}

#[test]
fn the_chosen_microphone_is_used_as_soon_as_it_works() {
    let call = Call::start_real(LAPTOP, USB, &[(LAPTOP, 5000), (USB, 40)]);
    pause(6500);
    assert_eq!(call.sent(), [USB, LAPTOP]);
    assert_eq!(call.opened(), [LAPTOP, USB]);
    assert_eq!(call.shared.take_mic_notice(), None);
}

#[test]
fn nothing_opens_beside_while_muted_and_nothing_stays_open() {
    let mics = [(PAD, NEVER), (USB, 40)];
    let mut call = Call::start_on(Computer::real(PAD, &mics), "", true);
    pause(1600);
    assert_eq!(call.opened(), [PAD]);
    call.mute(false);
    call.wait_for("the other one is used", |call| call.uses(USB));
    call.mute(true);
    call.wait_for("the other one is closed", |call| call.open_now() == [PAD]);
}

#[test]
fn a_bluetooth_headset_never_opens_beside() {
    // Windows says it is a headset, and not that it is a Bluetooth one.
    let headset = "Micro-casque (Unheard Of)";
    let mut computer = Computer::real(PAD, &[(PAD, NEVER), (headset, 40), ("Headset (WH-1000XM4)", 40)]);
    computer.kinds.insert(headset, (DeviceType::Headset, InterfaceType::Unknown));
    let call = Call::start_on(computer, "", false);
    pause(3000);
    assert_eq!(call.opened(), [PAD]);
    call.wait_for("it is used once the first one is closed", |call| call.uses(headset));
    assert_eq!(call.open_now(), [headset]);
}

#[test]
fn nothing_opens_beside_while_the_system_asks_for_the_microphone() {
    let mut computer = Computer::real(PAD, &[(PAD, NEVER), (USB, 40)]);
    computer.is_permission_asked = true;
    let call = Call::start_on(computer, "", false);
    pause(2000);
    assert_eq!(call.opened(), [PAD]);
}

#[test]
fn both_microphones_are_closed_when_the_call_ends_or_another_one_is_chosen() {
    let call = Call::start_real("", PAD, &[(PAD, NEVER), (USB, NEVER), (LAPTOP, 40)]);
    call.wait_for("two are open", |call| call.open_now().len() == 2);
    call.choose(LAPTOP);
    call.wait_for("only the chosen one is open", |call| call.open_now() == [LAPTOP]);
    drop(call);

    let call = Call::start_real("", PAD, &[(PAD, NEVER), (USB, NEVER)]);
    call.wait_for("two are open", |call| call.open_now().len() == 2);
}

#[test]
fn a_replacement_is_not_left_for_the_microphone_of_the_system_that_was_passed_over() {
    let cable = "CABLE Output (VB-Audio Virtual Cable)";
    let call = Call::start_real(LAPTOP, cable, &[(LAPTOP, NEVER), (cable, 40), (USB, 40)]);
    pause(10_500);
    assert_eq!(call.sent(), [USB]);
    assert_eq!(call.opened(), [LAPTOP, USB]);
}

#[test]
fn a_bluetooth_microphone_has_more_time_before_another_one_opens() {
    // A Mac says nothing of it, but it plays as well.
    let headset = "Unheard Of";
    let mut computer = Computer::real(headset, &[(headset, 2200), (USB, 40)]);
    computer.outputs = vec!["unheard of".to_string()];
    let call = Call::start_on(computer, "", false);
    pause(3200);
    assert_eq!((call.opened(), call.sent()), (vec![headset.to_string()], vec![headset]));
    drop(call);

    let mut computer = Computer::real(headset, &[(headset, NEVER), (USB, 40)]);
    computer.outputs = vec!["unheard of".to_string()];
    let start = Instant::now();
    let call = Call::start_on(computer, "", false);
    let first = call.first_sound_ms(start);
    assert!((2500..3400).contains(&first), "{first} ms");
}

#[test]
fn a_headset_that_plays_without_a_known_name_never_opens_beside() {
    let mut computer = Computer::real(PAD, &[(PAD, NEVER), ("Unheard Of", 40)]);
    computer.outputs = vec!["unheard of".to_string()];
    let call = Call::start_on(computer, "", false);
    pause(3000);
    assert_eq!(call.opened(), [PAD]);
}

#[test]
fn the_microphones_are_not_listed_again_and_again_when_there_is_no_other_one() {
    let call = Call::start_real("", PAD, &[(PAD, NEVER)]);
    pause(900);
    let before = call.computer.lock().looks;
    pause(2300);
    let looks = call.computer.lock().looks - before;
    assert!(looks <= 3, "{looks}");
}
