//! A headset plugged in and pulled out during a call, on a Mac's real sound system. The headset is one the system makes
//! on top of its speakers, so nobody has to plug anything.
//! It changes the sound output of the Mac it runs on, and gives it back: asked for by name, never with the others. A Mac
//! whose speakers and microphone are one device asks first whether the terminal may use the microphone.
//!   cargo test -p rooftop-audio --test mac_headset -- --ignored --nocapture
#![cfg(target_os = "macos")]

use rooftop_audio::{
    audio::{AudioShared, start_global_output},
    recorder::CallRecorder,
    sounds::SoundPlayer,
};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

const HEADSET: &str = "Rooftop test headset";
/// From the moment the system changes its output to the voices heard on the new one.
const FOLLOWS_WITHIN: Duration = Duration::from_secs(4);
/// What a friend's sentence may lose when the output changes.
const LONGEST_SILENCE_MS: u64 = 1_000;
/// How loud the friend talks, out of 32,767: enough to be counted, hardly heard by who sits in front of the Mac.
const QUIET: f32 = 300.0;

/// The Mac's list of sound outputs, and the one it plays on.
mod outputs {
    use core::{ffi::c_void, ptr::null};

    #[repr(C)]
    struct Address {
        selector: u32,
        scope: u32,
        element: u32,
    }
    #[link(name = "CoreAudio", kind = "framework")]
    unsafe extern "C" {
        fn AudioObjectGetPropertyData(object: u32, at: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32, data: *mut c_void) -> i32;
        fn AudioObjectGetPropertyDataSize(object: u32, at: *const Address, qualifier_size: u32, qualifier: *const c_void, size: *mut u32) -> i32;
        fn AudioObjectSetPropertyData(object: u32, at: *const Address, qualifier_size: u32, qualifier: *const c_void, size: u32, data: *const c_void) -> i32;
        fn AudioHardwareCreateAggregateDevice(description: *const c_void, device: *mut u32) -> i32;
        fn AudioHardwareDestroyAggregateDevice(device: u32) -> i32;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFDataCreate(alloc: *const c_void, bytes: *const u8, length: isize) -> *const c_void;
        fn CFPropertyListCreateWithData(alloc: *const c_void, data: *const c_void, options: usize, format: *mut isize, error: *mut *const c_void) -> *const c_void;
        fn CFStringGetCString(string: *const c_void, buffer: *mut u8, size: isize, encoding: u32) -> u8;
        fn CFRelease(cf: *const c_void);
    }

    const SYSTEM: u32 = 1;
    const fn global(selector: &[u8; 4]) -> Address {
        Address { selector: u32::from_be_bytes(*selector), scope: u32::from_be_bytes(*b"glob"), element: 0 }
    }

    pub fn current() -> u32 {
        let (mut device, mut size) = (0u32, 4u32);
        let status = unsafe { AudioObjectGetPropertyData(SYSTEM, &global(b"dOut"), 0, null(), &mut size, (&raw mut device).cast()) };
        assert_eq!(status, 0, "the Mac does not say which output it plays on");
        device
    }

    pub fn play_on(device: u32) {
        let status = unsafe { AudioObjectSetPropertyData(SYSTEM, &global(b"dOut"), 0, null(), 4, (&raw const device).cast()) };
        assert_eq!(status, 0, "the Mac refuses to play on {device}");
    }

    fn text(device: u32, selector: &[u8; 4]) -> String {
        let (mut string, mut size) = (null::<c_void>(), size_of::<*const c_void>() as u32);
        let mut buffer = [0u8; 256];
        unsafe {
            let status = AudioObjectGetPropertyData(device, &global(selector), 0, null(), &mut size, (&raw mut string).cast());
            assert!(status == 0 && !string.is_null(), "no name for output {device}: {status}");
            CFStringGetCString(string, buffer.as_mut_ptr(), buffer.len() as isize, 0x0800_0100);
            CFRelease(string);
        }
        String::from_utf8_lossy(buffer.split(|byte| *byte == 0).next().unwrap_or_default()).into_owned()
    }

    /// The other outputs this Mac really has.
    pub fn others(than: u32) -> Vec<u32> {
        let size_of_list = |object, at: &Address| {
            let mut size = 0;
            unsafe { AudioObjectGetPropertyDataSize(object, at, 0, null(), &mut size) };
            size
        };
        let mut size = size_of_list(SYSTEM, &global(b"dev#"));
        let mut all = vec![0u32; size as usize / 4];
        unsafe { AudioObjectGetPropertyData(SYSTEM, &global(b"dev#"), 0, null(), &mut size, all.as_mut_ptr().cast()) };
        let plays = Address { scope: u32::from_be_bytes(*b"outp"), ..global(b"stm#") };
        all.retain(|device| *device != 0 && *device != than && size_of_list(*device, &plays) > 0);
        all
    }

    pub fn name(device: u32) -> String {
        text(device, b"lnam")
    }

    /// A headset that exists for the Mac as any other, playing through the speakers. Unplugged when dropped.
    pub struct Headset(pub u32);

    impl Headset {
        pub fn plug_in(name: &str, on: u32) -> Self {
            let speakers = text(on, b"uid ");
            let description = format!(
                "<plist version=\"1.0\"><dict><key>name</key><string>{name}</string><key>uid</key><string>rooftop-test-headset-{}</string>\
                 <key>master</key><string>{speakers}</string>\
                 <key>subdevices</key><array><dict><key>uid</key><string>{speakers}</string></dict></array></dict></plist>",
                std::process::id()
            );
            let mut device = 0;
            unsafe {
                let data = CFDataCreate(null(), description.as_ptr(), description.len() as isize);
                let dictionary = CFPropertyListCreateWithData(null(), data, 0, core::ptr::null_mut(), core::ptr::null_mut());
                assert!(!dictionary.is_null(), "the headset's description is not read");
                let status = AudioHardwareCreateAggregateDevice(dictionary, &mut device);
                CFRelease(dictionary);
                CFRelease(data);
                assert_eq!(status, 0, "the Mac refuses a test headset");
            }
            Self(device)
        }
    }

    impl Drop for Headset {
        fn drop(&mut self) {
            unsafe { AudioHardwareDestroyAggregateDevice(self.0) };
        }
    }

    /// The Mac plays again where it did, whatever happened to the test.
    pub struct GiveBack(pub u32);

    impl Drop for GiveBack {
        fn drop(&mut self) {
            unsafe { AudioObjectSetPropertyData(SYSTEM, &global(b"dOut"), 0, null(), 4, (&raw const self.0).cast()) };
        }
    }
}

/// A cut, not a late block: a busy Mac leaves 80 ms now and then, a change of output costs about 200 to 400 ms.
const A_CUT: Duration = Duration::from_millis(150);

/// A friend who talks without a pause, and the silences the speaker left in it.
struct Friend {
    over: Arc<AtomicBool>,
    cuts_ms: Arc<Mutex<Vec<u64>>>,
    heard_at: Arc<Mutex<Instant>>,
    /// The longest the Mac itself stood still.
    stood_still_ms: Arc<AtomicU64>,
    threads: Vec<std::thread::JoinHandle<()>>,
}

impl Friend {
    fn talking(shared: &Arc<AudioShared>) -> Self {
        let (over, cuts_ms) = (Arc::new(AtomicBool::new(false)), Arc::new(Mutex::new(Vec::new())));
        let heard_at = Arc::new(Mutex::new(Instant::now()));
        let stood_still_ms = Arc::new(AtomicU64::new(0));
        let voice = {
            let (shared, over) = (shared.clone(), over.clone());
            std::thread::spawn(move || {
                let (start, mut sent) = (Instant::now(), 0u64);
                while !over.load(Ordering::Relaxed) {
                    while sent * 10 < start.elapsed().as_millis() as u64 {
                        let block: Vec<i16> = (0..480)
                            .map(|i| ((sent * 480 + i) as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin())
                            .map(|s| (s * QUIET) as i16)
                            .collect();
                        shared.push_remote_pcm("friend", &block, 48_000, 1, false);
                        sent += 1;
                    }
                    std::thread::sleep(Duration::from_millis(5));
                }
            })
        };
        let ear = {
            let (shared, over, cuts_ms, heard_at) = (shared.clone(), over.clone(), cuts_ms.clone(), heard_at.clone());
            let stood_still_ms = stood_still_ms.clone();
            std::thread::spawn(move || {
                while !over.load(Ordering::Relaxed) {
                    // Put back to nothing each time: only a block that was really played says something else.
                    if shared.speaker_rms_x1000.swap(0, Ordering::Relaxed) > 0 {
                        let silence = std::mem::replace(&mut *heard_at.lock().unwrap(), Instant::now()).elapsed();
                        if silence >= A_CUT {
                            cuts_ms.lock().unwrap().push(silence.as_millis() as u64);
                        }
                    }
                    let before = Instant::now();
                    std::thread::sleep(Duration::from_millis(15));
                    stood_still_ms.fetch_max(before.elapsed().as_millis() as u64 - 15, Ordering::Relaxed);
                }
            })
        };
        Self { over, cuts_ms, heard_at, stood_still_ms, threads: vec![voice, ear] }
    }

    /// The silences since last asked, in milliseconds. None may still be going on.
    fn cuts(&self) -> Vec<u64> {
        let silent = self.heard_at.lock().unwrap().elapsed();
        assert!(silent < Duration::from_millis(500), "the friend is no longer heard, for {silent:?} already");
        std::mem::take(&mut *self.cuts_ms.lock().unwrap())
    }
}

impl Drop for Friend {
    fn drop(&mut self) {
        self.over.store(true, Ordering::Relaxed);
        for thread in self.threads.drain(..) {
            let _ = thread.join();
        }
    }
}

fn times_opened() -> usize {
    rooftop_core::diag::snapshot("").matches("speaker opened").count()
}

#[test]
#[ignore = "changes the sound output of the Mac it runs on"]
fn a_headset_plugged_in_and_out_during_a_call_keeps_the_voices() {
    let speakers = outputs::current();
    let _give_back = outputs::GiveBack(speakers);
    let speakers_name = outputs::name(speakers);

    let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
    shared.live_call_count.fetch_add(1, Ordering::AcqRel);
    let _output = start_global_output(shared.clone());
    let friend = Friend::talking(&shared);
    let plays_on = |name: &str| {
        let asked = Instant::now();
        while shared.active_output_name.lock().as_deref() != Some(name) {
            assert!(asked.elapsed() < FOLLOWS_WITHIN, "still on {:?}, not on {name}", shared.active_output_name.lock());
            std::thread::sleep(Duration::from_millis(20));
        }
    };
    plays_on(&speakers_name);
    std::thread::sleep(Duration::from_secs(1));
    friend.cuts();

    // What a change of output costs: the silences, and how many times the speaker was opened for it.
    let mut costs = Vec::new();
    let mut change = |what: &str, name: &str, change: &mut dyn FnMut()| {
        let before = times_opened();
        change();
        plays_on(name);
        // Long enough for a speaker opened again and again to show. Never the same wait: the app looks at the output once
        // a second, the Mac tells of a change 0.3 s after it, and each must come first in turn.
        std::thread::sleep(Duration::from_millis(2_500 + 150 * (costs.len() as u64 % 7)));
        let (cuts, opened) = (friend.cuts(), times_opened() - before);
        println!("{what}: silences {cuts:?} ms, opened {opened} time(s)");
        costs.push((what.to_string(), cuts, opened));
    };
    for other in outputs::others(speakers) {
        let name = outputs::name(other);
        change(&format!("'{name}' chosen"), &name, &mut || outputs::play_on(other));
        change(&format!("back from '{name}'"), &speakers_name, &mut || outputs::play_on(speakers));
    }
    for turn in 1..=3 {
        let mut headset = None;
        change(&format!("turn {turn}, plugged in"), HEADSET, &mut || {
            headset = Some(outputs::Headset::plug_in(HEADSET, speakers));
            outputs::play_on(headset.as_ref().map_or(speakers, |headset| headset.0));
        });
        change(&format!("turn {turn}, speakers chosen"), &speakers_name, &mut || outputs::play_on(speakers));
        change(&format!("turn {turn}, headset chosen"), HEADSET, &mut || outputs::play_on(headset.as_ref().map_or(speakers, |headset| headset.0)));
        // While it plays: the Mac goes back to its speakers by itself.
        change(&format!("turn {turn}, pulled out"), &speakers_name, &mut || drop(headset.take()));
    }
    let stood_still = friend.stood_still_ms.load(Ordering::Relaxed);
    println!("the Mac itself stood still for {stood_still} ms at most");
    assert!(stood_still < 60, "this Mac is too busy to tell ({stood_still} ms without an answer): to be run again, alone");
    for (what, cuts, opened) in &costs {
        assert!(cuts.len() <= 1, "{what}: one change of output is heard as {} cuts, {cuts:?} ms", cuts.len());
        assert!(cuts.iter().sum::<u64>() < LONGEST_SILENCE_MS, "{what}: {cuts:?} ms without the friend's voice");
        assert_eq!(*opened, 1, "{what}: one change of output opens the speaker once");
    }
    let said = shared.drain_telemetry();
    assert!(!said.iter().any(|(event, _)| event.starts_with("output_")), "a headset is no breakdown: {said:?}");
}
