//! Listens to the other microphones when the active one stays silent, to suggest the right one.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::{sync::{Arc, atomic::{AtomicBool, AtomicI32, Ordering}}, time::Duration};

use crate::audio::{
    device::{
        communications_input, device_name, input::{Input, output_names},
        name::{classify_mic_label, normalize_mic_name, stand_in_rank},
        stream::listen,
    },
    level::{frame_rms, rms_to_db},
    shared::AudioShared,
};

/// Minimum candidate level, maximum active silence level, required SNR margin (dB), and consecutive
/// 80 ms hits required before suggesting a microphone switch.
/// Webcam microphones have omnidirectional capsules with aggressive Windows AGC that constantly pick
/// up desktop speaker bleed, keyboard clicks, and room noise; when the user is already on a dedicated
/// USB or headset mic, require clearly sustained loud speech so ambient bleed never triggers a false
/// "switch to webcam" banner.
fn voice_detected_thresholds(active_mic: &str, candidate_mic: &str) -> (f32, f32, f32, u8) {
    let candidate_is_webcam = classify_mic_label(candidate_mic) == "webcam";
    let active_is_dedicated = matches!(classify_mic_label(active_mic), "usb" | "headset");
    if candidate_is_webcam && active_is_dedicated {
        (-34.0, -58.0, 24.0, 6)
    } else {
        (-44.0, -54.0, 16.0, 3)
    }
}

/// Candidate probe priority: dedicated microphones before webcams, then Windows communications default.
fn rank_probe_candidate(candidate_name: &str, is_for_calls: bool) -> (u8, bool) {
    let is_webcam = u8::from(classify_mic_label(candidate_name) == "webcam");
    (is_webcam, !is_for_calls)
}

/// One of the other microphones, listened to for 2 s at most.
struct Probe {
    name: String,
    /// The level of the last block, -100 dB once read.
    db_x10: Arc<AtomicI32>,
    failed: Arc<AtomicBool>,
    hits: u8,
    peak_db: f32,
    min_db: f32,
    max_active_db: f32,
    min_margin_db: f32,
    min_hits: u8,
    _stream: cpal::Stream,
}

impl Probe {
    fn open(device: &cpal::Device, name: String, active_mic: &str) -> Option<Self> {
        let cfg = device.default_input_config().ok()?;
        let db_x10 = Arc::new(AtomicI32::new(-1000));
        let failed = Arc::new(AtomicBool::new(false));
        let (heard, errored) = (db_x10.clone(), failed.clone());
        let on_sound = move |sound: &[f32]| {
            if !sound.is_empty() {
                let db = rms_to_db(frame_rms(sound));
                heard.store((db * 10.0).round() as i32, Ordering::Relaxed);
            }
        };
        let on_error = move |_| errored.store(true, Ordering::Release);
        let stream = listen(device, &cfg, cpal::BufferSize::Default, on_sound, on_error).ok()?;
        stream.play().ok()?;
        let (min_db, max_active_db, min_margin_db, min_hits) =
            voice_detected_thresholds(active_mic, &name);
        Some(Self {
            name,
            db_x10,
            failed,
            hits: 0,
            peak_db: -100.0,
            min_db,
            max_active_db,
            min_margin_db,
            min_hits,
            _stream: stream,
        })
    }

    /// Someone speaks here, consecutively while the active microphone hears nothing.
    fn hears_voice(&mut self, active_db: f32) -> bool {
        if self.failed.load(Ordering::Acquire) {
            self.hits = 0;
            return false;
        }
        // Consume the latest callback level (swap to -100 dB) so a stalled/unplugged
        // device can never keep scoring hits from a stale previous loud chunk.
        let db = self.db_x10.swap(-1000, Ordering::AcqRel) as f32 / 10.0;
        self.peak_db = self.peak_db.max(db);
        let is_voice = db > self.min_db
            && active_db < self.max_active_db
            && db - active_db >= self.min_margin_db;
        self.hits = if is_voice { self.hits.saturating_add(1) } else { self.hits.saturating_sub(1) };
        is_voice && self.hits >= self.min_hits
    }
}

/// Briefly listen on up to 3 other real microphones when the active mic stays silent during a call.
/// `is_searching` goes back to false at the end.
pub(super) fn spawn_other_mic_probe(
    shared: Arc<AudioShared>,
    stop: Arc<AtomicBool>,
    device_gen: u32,
    is_searching: Arc<AtomicBool>,
) {
    struct Done(Arc<AtomicBool>);
    impl Drop for Done {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }

    // Dropped with the closure when the thread cannot even start.
    let done = Done(is_searching);
    let _ = std::thread::Builder::new()
        .name("rooftop-mic-probe".to_string())
        .spawn(move || {
            let _done = done;
            #[cfg(target_os = "linux")]
            if crate::pipewire_audio::probe_other_pipewire_mics(shared.clone(), stop.clone(), device_gen) {
                return;
            }
            let active_mic = shared.active_mic_name.lock().clone().unwrap_or_default();
            let probes = candidates(&shared)
                .into_iter()
                .take(3)
                .filter_map(|(device, name)| Probe::open(&device, name, &active_mic))
                .collect();
            if let Some(name) = find_voice(probes, &shared, &stop, device_gen) {
                shared.suggest_input(device_gen, &stop, &name, "mic_silent_detected");
            }
        });
}

/// Where someone speaks within 2 s. Nothing as soon as the search is no longer needed.
fn find_voice(
    mut probes: Vec<Probe>,
    shared: &AudioShared,
    stop: &AtomicBool,
    device_gen: u32,
) -> Option<String> {
    for _ in 0..25 {
        if probes.is_empty() {
            return None;
        }
        std::thread::sleep(Duration::from_millis(80));
        let active_db = shared.mic_db();
        if stop.load(Ordering::Relaxed)
            || shared.input_device_gen.load(Ordering::Relaxed) != device_gen
            || !shared.is_voice_expected()
            || active_db > -48.0
        {
            return None;
        }
        // Skip speech detection while far-end voices/screen audio are playing through speakers,
        // preventing desktop speaker bleed into a webcam/laptop mic from causing a false banner.
        if shared.speaker_rms_x1000.load(Ordering::Relaxed) > 15 {
            for probe in &mut probes {
                probe.db_x10.store(-1000, Ordering::Relaxed);
                probe.hits = 0;
            }
            continue;
        }
        let mut best: Option<&Probe> = None;
        for probe in &mut probes {
            if probe.hears_voice(active_db) && best.is_none_or(|b| probe.peak_db > b.peak_db) {
                best = Some(&*probe);
            }
        }
        if let Some(best) = best {
            return Some(best.name.clone());
        }
    }
    None
}

/// The real microphones worth a try, the one Windows keeps for calls first.
fn candidates(shared: &AudioShared) -> Vec<(cpal::Device, String)> {
    let host = cpal::default_host();
    let Ok(devices) = host.input_devices() else {
        return Vec::new();
    };
    let active = shared.active_mic_name.lock().clone();
    let selected = shared.selected_input.lock().clone();
    let mut seen: Vec<String> = [active.unwrap_or_default(), selected]
        .iter()
        .map(|name| normalize_mic_name(name))
        .filter(|n| !n.is_empty())
        .collect();
    let dismissed = shared.dismissed_inputs.lock().clone();
    let outputs = output_names(&host);
    let for_calls = communications_input(&host).and_then(|d| device_name(&d)).map(|n| normalize_mic_name(&n));

    let mut found = Vec::new();
    for device in devices {
        let input = Input::of(device);
        let norm = normalize_mic_name(&input.name);
        if !is_quiet_to_open(&input, &|| outputs.clone())
            || seen.contains(&norm)
            || dismissed.iter().any(|d| d.eq_ignore_ascii_case(&input.name))
        {
            continue;
        }
        let is_for_calls = for_calls.as_ref() == Some(&norm);
        let rank = rank_probe_candidate(&input.name, is_for_calls);
        seen.push(norm);
        found.push((rank, input.device, input.name));
    }
    found.sort_by_key(|(rank, ..)| *rank);
    found.into_iter().map(|(_, device, name)| (device, name)).collect()
}

/// Can it open beside the microphone in use? A Bluetooth one lowers the sound of its headset.
pub(super) fn is_quiet_to_open<D>(input: &Input<D>, outputs: &dyn Fn() -> Vec<String>) -> bool {
    is_wired(input.interface) && is_physical_mic(&input.name) && !input.is_bluetooth(outputs)
}

/// Hardware-level transport filter (CoreAudio Bluetooth/Virtual, WASAPI BTHENUM, PipeWire bluez5):
/// never open Bluetooth mics (forces A2DP -> narrowband HFP glitch) or virtual desktop audio routes.
fn is_wired(interface: cpal::InterfaceType) -> bool {
    use cpal::InterfaceType::*;
    matches!(interface, Usb | BuiltIn | Pci | Thunderbolt | FireWire | Line | Unknown)
}

/// The same from the name alone, for the drivers that do not say.
fn is_physical_mic(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    // On Linux ALSA/PipeWire, skip generic virtual routing aliases so the silent-mic
    // probe never opens duplicate streams that trigger Bluetooth HFP switches or XRUNs.
    let route = low.split(':').next().unwrap_or_default();
    let is_alsa_alias = match route {
        "default" | "sysdefault" | "pipewire" | "pulse" => true,
        "plughw" | "hw" => low.contains(':'),
        "oss" | "jack" | "null" => low == route,
        _ => false,
    };
    stand_in_rank(name).is_some()
        && classify_mic_label(name) != "bluetooth"
        && !low.starts_with("headset (")
        && !(cfg!(target_os = "linux") && is_alsa_alias)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_real_wired_microphones_are_listened_to() {
        assert!(is_physical_mic("Blue Yeti USB"));
        assert!(is_physical_mic("MacBook Pro Microphone"));
        for name in ["", "AirPods Pro", "Headset (WH-1000XM4 Hands-Free)", "BlackHole 2ch"] {
            assert!(!is_physical_mic(name), "{name}");
        }
        assert!(is_wired(cpal::InterfaceType::Usb) && !is_wired(cpal::InterfaceType::Bluetooth));
    }

    #[test]
    fn dedicated_mics_outrank_webcams_and_webcam_downgrade_needs_strong_sustained_speech() {
        assert!(
            rank_probe_candidate("HyperX QuadCast USB", false)
                < rank_probe_candidate("Logitech C920 Webcam", true),
            "dedicated USB mic must be probed before webcam even when webcam is OS comms default"
        );
        let (min_db, max_act, margin, hits) =
            voice_detected_thresholds("HyperX Cloud II Headset", "Logitech C920 Webcam");
        assert_eq!((min_db, max_act, margin, hits), (-34.0, -58.0, 24.0, 6));

        let (v_min, v_act, v_margin, v_hits) =
            voice_detected_thresholds("VoiceMeeter Output", "Blue Yeti USB");
        assert_eq!((v_min, v_act, v_margin, v_hits), (-44.0, -54.0, 16.0, 3));
    }
}
