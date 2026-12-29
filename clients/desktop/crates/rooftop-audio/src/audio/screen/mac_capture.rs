//! Takes the sound of a Mac, or of one app, through ScreenCaptureKit.

use cpal::traits::{DeviceTrait, HostTrait};
use std::{ffi::{c_int, c_void}, time::{Duration, Instant}};
use tokio::sync::mpsc;

use crate::audio::device::device_name;
use super::{ScreenAudioTarget, capture::{Capture, StereoTo48k}};

type MacAudioCallback = unsafe extern "C" fn(*const f32, c_int, c_int, *mut c_void);

unsafe extern "C" {
    fn rooftop_mac_screen_audio_start(
        cb: MacAudioCallback,
        ctx: *mut c_void,
        only_pid: c_int,
    ) -> *mut c_void;
    fn rooftop_mac_screen_audio_stop_state(handle: *mut c_void) -> c_int;
    fn rooftop_mac_screen_audio_stop(handle: *mut c_void);
}

/// Where ScreenCaptureKit puts what it hears, from its own serial queue.
struct Heard {
    to_room: mpsc::Sender<Vec<i16>>,
    /// The sample rate and its converter: always 48 kHz, which is what we ask for.
    stereo: (c_int, StereoTo48k),
}

unsafe extern "C" fn on_audio(
    interleaved_stereo: *const f32,
    frames: c_int,
    sample_rate: c_int,
    ctx: *mut c_void,
) {
    if interleaved_stereo.is_null() || ctx.is_null() || frames <= 0 || sample_rate <= 0 {
        return;
    }
    let _ = std::panic::catch_unwind(|| {
        let heard = unsafe { &mut *(ctx as *mut Heard) };
        let samples = (frames as usize).saturating_mul(2);
        let sound = unsafe { std::slice::from_raw_parts(interleaved_stereo, samples) };
        if heard.stereo.0 != sample_rate {
            heard.stereo = (sample_rate, StereoTo48k::new(sample_rate as u32, 2));
        }
        let _ = heard.to_room.try_send(heard.stereo.1.convert(sound));
    });
}

enum Outcome {
    Stopped,
    UserStopped,
    StreamLost { ran_secs: u64 },
    Unavailable,
}

/// Prefer native macOS 13+ ScreenCaptureKit system audio (excludes Rooftop's own PID, zero virtual
/// driver required), started again up to 3 times in a row when it is lost, for instance while the
/// displays come back after a wake. Then BlackHole or Loopback, for the whole computer only.
pub(super) fn run(capture: &Capture) {
    let mut has_started = false;
    let mut losses = 0u32;
    while !capture.is_stopped() {
        match run_once(capture) {
            Outcome::Stopped => return,
            // The menu bar's "Stop sharing", or the permission taken back: never start again.
            Outcome::UserStopped => {
                if let Some(tx) = &capture.on_user_stopped {
                    let _ = tx.send("Partage d'écran arrêté depuis macOS".to_string());
                }
                return;
            }
            Outcome::Unavailable if !has_started => break,
            Outcome::Unavailable => losses += 1,
            Outcome::StreamLost { ran_secs } => {
                has_started = true;
                losses = if ran_secs >= 10 { 1 } else { losses + 1 };
            }
        }
        if losses > 3 {
            rooftop_core::diag::log("macOS ScreenCaptureKit audio stopped repeatedly, falling back to virtual loopback");
            break;
        }
        capture.wait((250 << (losses - 1)).min(1000));
    }
    capture.fall_back(|| {
        let is_virtual = |device: &cpal::Device| {
            let name = device_name(device).unwrap_or_default().to_ascii_lowercase();
            ["blackhole", "loopback", "soundflower", "background music"].iter().any(|v| name.contains(v))
        };
        let device = cpal::default_host().input_devices().ok()?.find(is_virtual)?;
        let cfg = device.default_input_config().ok()?;
        Some((device, cfg))
    });
}

/// Runs native macOS 13+ ScreenCaptureKit system audio capture (excluding Rooftop's own PID)
/// until the share is stopped, the user stops sharing from macOS, or ScreenCaptureKit errors.
/// With `ScreenAudioTarget::App(pid)` the filter keeps only that application's sound.
fn run_once(capture: &Capture) -> Outcome {
    let only_pid: c_int = match &capture.target {
        ScreenAudioTarget::System => 0,
        ScreenAudioTarget::App(pid) => c_int::try_from(*pid).unwrap_or(0),
        ScreenAudioTarget::NamedApp { pid, .. } => {
            pid.and_then(|p| c_int::try_from(p).ok()).unwrap_or(0)
        }
    };
    let heard = Heard { to_room: capture.to_room.clone(), stereo: (48_000, StereoTo48k::new(48_000, 2)) };
    let ctx = Box::into_raw(Box::new(heard)) as *mut c_void;
    let handle = unsafe { rooftop_mac_screen_audio_start(on_audio, ctx, only_pid) };
    if handle.is_null() {
        unsafe {
            drop(Box::from_raw(ctx as *mut Heard));
        }
        return Outcome::Unavailable;
    }
    let started_at = Instant::now();
    let mut stop_state: c_int = 0;
    while !capture.is_stopped() {
        stop_state = unsafe { rooftop_mac_screen_audio_stop_state(handle) };
        if stop_state != 0 {
            break;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    // Drains the serial ScreenCaptureKit queue synchronously before returning, so `ctx`
    // cannot be read by any callback once `rooftop_mac_screen_audio_stop` returns.
    unsafe {
        rooftop_mac_screen_audio_stop(handle);
        drop(Box::from_raw(ctx as *mut Heard));
    }
    if capture.is_stopped() || stop_state == 0 {
        Outcome::Stopped
    } else if stop_state == 2 {
        Outcome::UserStopped
    } else {
        Outcome::StreamLost { ran_secs: started_at.elapsed().as_secs() }
    }
}
