//! The microphone of the feedback window: the one a call already holds, or one opened for it.
//! What is heard goes to the shared feedback module, which finds the sentences and has them written.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::sync::mpsc;
use zenhook_feedback::{Feedback, SoundIn};

pub struct FeedbackVoiceHandle {
    stop: Arc<AtomicBool>,
    audio_shared: Option<Arc<crate::audio::AudioShared>>,
    pub active: Arc<AtomicBool>,
}

impl FeedbackVoiceHandle {
    pub fn stop(&self) {
        if !self.stop.swap(true, Ordering::SeqCst) {
            if let Some(shared) = &self.audio_shared {
                shared.set_feedback_mic_tap(None);
            }
        }
        self.active.store(false, Ordering::Relaxed);
    }
}

impl Drop for FeedbackVoiceHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Taps the already-running call/monitoring mic pipeline in `AudioShared` (48 kHz mono `f32`)
/// instead of opening a second OS mic stream, so feedback dictation keeps working even when the
/// user is muted or deafened in an active call or on exclusive WASAPI/ASIO USB interfaces.
pub fn start_feedback_from_shared(
    audio_shared: Arc<crate::audio::AudioShared>,
    feedback: &Feedback,
) -> Option<FeedbackVoiceHandle> {
    let sound = feedback.dictate_from(crate::audio::SAMPLE_RATE, 1)?;
    let stop = Arc::new(AtomicBool::new(false));
    let active = Arc::new(AtomicBool::new(true));
    let (pcm_tx, mut pcm_rx) = mpsc::unbounded_channel::<Vec<f32>>();

    audio_shared.set_feedback_mic_tap(Some(pcm_tx));

    let stop_c = stop.clone();
    let active_c = active.clone();
    let shared_c = audio_shared.clone();

    let spawned = std::thread::Builder::new()
        .name("rooftop-fb-tap".into())
        .spawn(move || {
            let mut channel_closed = false;
            while !stop_c.load(Ordering::Relaxed) {
                match pcm_rx.blocking_recv() {
                    Some(mut samples) => {
                        if stop_c.load(Ordering::Relaxed) {
                            break;
                        }
                        let mic_gain = shared_c.mic_gain();
                        if (mic_gain - 1.0).abs() > 0.005 {
                            for s in &mut samples {
                                *s = (*s * mic_gain).clamp(-1.0, 1.0);
                            }
                        }
                        if !sound.push(&samples) {
                            break;
                        }
                    }
                    None => {
                        channel_closed = true;
                        break;
                    }
                }
            }
            if !stop_c.swap(true, Ordering::SeqCst) && !channel_closed {
                shared_c.set_feedback_mic_tap(None);
            }
            active_c.store(false, Ordering::Relaxed);
        });

    if spawned.is_err() {
        stop.store(true, Ordering::SeqCst);
        active.store(false, Ordering::Relaxed);
        audio_shared.set_feedback_mic_tap(None);
    }

    Some(FeedbackVoiceHandle { stop, audio_shared: Some(audio_shared), active })
}

/// Opens this device. Its sound counts from the moment it plays: one that fails leaves the module untouched.
fn try_open_feedback_stream(device: &cpal::Device, feedback: &Feedback) -> Result<cpal::Stream, String> {
    let supported = device
        .default_input_config()
        .map_err(|e| format!("mic-config: {e}"))?;
    let sound = Arc::new(OnceLock::<SoundIn>::new());
    let heard = sound.clone();
    let stream = crate::audio::listen(
        device,
        &supported,
        cpal::BufferSize::Default,
        move |data| {
            if let Some(sound) = heard.get() {
                sound.push(data);
            }
        },
        |err| eprintln!("[feedback-voice] stream error: {err}"),
    )
    .map_err(|e| format!("stream-build: {e}"))?;
    stream.play().map_err(|e| format!("stream-play: {e}"))?;
    let opened = feedback
        .dictate_from(supported.sample_rate(), supported.channels())
        .ok_or("dictation-busy")?;
    let _ = sound.set(opened);
    Ok(stream)
}

/// Starts a background mic capture thread for the feedback modal.
pub fn start_feedback_capture(
    preferred_device: Option<String>,
    feedback: &Feedback,
) -> Result<FeedbackVoiceHandle, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let active = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);

    let stop_c = stop.clone();
    let active_c = active.clone();
    let feedback = feedback.clone();

    std::thread::Builder::new()
        .name("rooftop-fb-mic".into())
        .spawn(move || {
            #[cfg(target_os = "linux")]
            {
                // Told to the module at the first sound: PipeWire missing or refused leaves it untouched for cpal.
                let mut sound: Option<SoundIn> = None;
                let listener = feedback.clone();
                match crate::pipewire_audio::run_pipewire_feedback_capture(
                    preferred_device.as_deref(),
                    stop_c.clone(),
                    active_c.clone(),
                    &ready_tx,
                    move |mono| {
                        if sound.is_none() {
                            sound = listener.dictate_from(crate::audio::SAMPLE_RATE, 1);
                        }
                        if let Some(sound) = &sound {
                            sound.push(mono);
                        }
                    },
                ) {
                    Ok(true) => {
                        active_c.store(false, Ordering::Release);
                        return;
                    }
                    Err(e) => {
                        rooftop_core::diag::log(format!(
                            "feedback-voice: pipewire capture failed ({e}), falling back to cpal"
                        ));
                        if stop_c.load(Ordering::Relaxed) {
                            active_c.store(false, Ordering::Release);
                            let _ = ready_tx.try_send(Err(e));
                            return;
                        }
                        // Keep `active_c` as-is (still `true` if PipeWire went live and stalled)
                        // until cpal either opens a fallback stream or fails terminally below.
                    }
                    Ok(false) => {}
                }
            }

            let host = cpal::default_host();
            let preferred_dev = preferred_device
                .as_deref()
                .filter(|n| !n.trim().is_empty() && !n.eq_ignore_ascii_case("default"))
                .and_then(|wanted| {
                    host.input_devices().ok().and_then(|mut devs| {
                        devs.find(|d| {
                            d.description()
                                .ok()
                                .map(|desc| desc.name() == wanted)
                                .unwrap_or(false)
                        })
                    })
                });

            let mut candidates: Vec<cpal::Device> = Vec::new();
            if let Some(dev) = preferred_dev {
                candidates.push(dev);
            }
            if let Some(def) = crate::audio::resolve_default_input_device(&host) {
                let def_name = def.description().ok().map(|d| d.name().to_string());
                let already_added = def_name.is_some()
                    && candidates
                        .first()
                        .and_then(|d| d.description().ok())
                        .map(|d| d.name().to_string())
                        == def_name;
                if !already_added {
                    candidates.push(def);
                }
            }

            if candidates.is_empty() {
                active_c.store(false, Ordering::Release);
                let _ = ready_tx.try_send(Err("no-mic".into()));
                return;
            }

            // PipeWire heard something, then stalled: its dictation ends before another microphone begins one.
            feedback.stop_dictation();
            let mut last_err = String::from("no-mic");
            let mut opened_stream: Option<cpal::Stream> = None;
            for dev in &candidates {
                match try_open_feedback_stream(dev, &feedback) {
                    Ok(s) => {
                        opened_stream = Some(s);
                        break;
                    }
                    Err(e) => {
                        eprintln!("[feedback-voice] failed to open input device: {e}");
                        last_err = e;
                    }
                }
            }
            let Some(stream) = opened_stream else {
                active_c.store(false, Ordering::Release);
                let _ = ready_tx.try_send(Err(last_err));
                return;
            };
            active_c.store(true, Ordering::Relaxed);
            let _ = ready_tx.try_send(Ok(()));

            while !stop_c.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(40));
            }
            drop(stream);
            active_c.store(false, Ordering::Relaxed);
        })
        .map_err(|e| format!("thread: {e}"))?;

    match ready_rx.recv_timeout(Duration::from_secs(3)) {
        Ok(Ok(())) => Ok(FeedbackVoiceHandle { stop, audio_shared: None, active }),
        Ok(Err(e)) => Err(e),
        Err(_) => {
            stop.store(true, Ordering::SeqCst);
            Err("mic-timeout".into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;
    use zenhook_feedback::{Config, Mic, Request, Response, SystemClock, Transport};

    struct Deaf;
    impl Transport for Deaf {
        fn post(&self, _: Request) -> Result<Response, String> {
            Err("no network here".into())
        }
    }

    fn feedback() -> Feedback {
        let config = Config::new("test", "1", "fr", std::env::temp_dir().join("rooftop-no-feedback"));
        Feedback::with(config, Deaf, SystemClock::default(), || {})
    }

    fn until(what: &str, ready: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(2);
        while !ready() {
            assert!(Instant::now() < deadline, "{what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    fn shared() -> Arc<crate::audio::AudioShared> {
        crate::audio::AudioShared::new(
            false,
            crate::sounds::SoundPlayer::new(),
            crate::recorder::CallRecorder::new(false, 30),
        )
    }

    #[test]
    fn the_calls_microphone_is_lent_and_given_back_at_once() {
        let (shared, feedback) = (shared(), feedback());
        let handle = start_feedback_from_shared(shared.clone(), &feedback).unwrap();
        assert!(handle.active.load(Ordering::Relaxed));
        assert!(shared.feedback_mic_tx.lock().is_some());

        handle.stop();
        assert!(!handle.active.load(Ordering::Relaxed));
        assert!(shared.feedback_mic_tx.lock().is_none());
        until("the module knows it is over", || feedback.view().mic == Mic::Off);
        assert!(start_feedback_from_shared(shared, &feedback).is_some(), "and it opens again");
    }

    #[test]
    fn the_gain_of_the_microphone_raises_a_quiet_voice() {
        let (shared, feedback) = (shared(), feedback());
        shared.mic_gain_pct.store(200, Ordering::Relaxed);
        let handle = start_feedback_from_shared(shared.clone(), &feedback).unwrap();
        if let Some(tx) = shared.feedback_mic_tx.lock().as_ref() {
            let _ = tx.send(vec![0.05f32; 4800]);
        }
        // 0.05, doubled, on the module's scale of nine.
        until("the level of the voice", || (feedback.view().level - 0.9).abs() < 0.02);
        handle.stop();
    }
}
