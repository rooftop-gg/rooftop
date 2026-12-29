//! Async voice message recorder for Rooftop Native.
//! Records mono audio into memory (capped at 120 seconds) via `AudioShared` mic tap
//! when already in a voice call, or via the user's selected/default `cpal` input device
//! when idle, and encodes a compact 16 kHz 16-bit mono RIFF WAV for upload.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::audio::{device_name, listen, resolve_default_input_device};

pub const VOICE_NOTE_MAX_SECS: u64 = 120;

pub fn format_voice_duration(total_secs: u64) -> String {
    let clamped = total_secs.min(VOICE_NOTE_MAX_SECS);
    format!("{}:{:02}", clamped / 60, clamped % 60)
}

pub fn voice_note_filename() -> String {
    let now = chrono::Local::now();
    format!("vocal-{}.wav", now.format("%Y%m%d-%H%M%S"))
}

pub struct VoiceNoteRecorder {
    stop: Arc<AtomicBool>,
    samples: Arc<Mutex<Vec<f32>>>,
    src_rate: u32,
    started_at: Instant,
    audio_shared: Option<Arc<crate::audio::AudioShared>>,
}

impl VoiceNoteRecorder {
    /// Start recording a voice note. If `audio_shared` is provided (active call/mic pipeline),
    /// taps its 48 kHz mono stream directly so we never collide with the active call device.
    pub fn start(
        audio_shared: Option<Arc<crate::audio::AudioShared>>,
        preferred_input: &str,
    ) -> Result<Self, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let samples: Arc<Mutex<Vec<f32>>> = Arc::new(Mutex::new(Vec::with_capacity(48_000 * 10)));

        if let Some(shared) = audio_shared {
            let src_rate = crate::audio::SAMPLE_RATE;
            let max_samples = (src_rate as usize) * (VOICE_NOTE_MAX_SECS as usize);
            let (pcm_tx, mut pcm_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<f32>>();
            shared.set_feedback_mic_tap(Some(pcm_tx));

            let stop_c = stop.clone();
            let samples_c = samples.clone();
            let shared_c = shared.clone();
            std::thread::Builder::new()
                .name("rooftop-voice-note-tap".into())
                .spawn(move || {
                    while !stop_c.load(Ordering::Relaxed) {
                        match pcm_rx.blocking_recv() {
                            Some(mut chunk) => {
                                if stop_c.load(Ordering::Relaxed) {
                                    break;
                                }
                                let gain = shared_c.mic_gain();
                                if (gain - 1.0).abs() > 0.005 {
                                    for s in &mut chunk {
                                        *s = (*s * gain).clamp(-1.0, 1.0);
                                    }
                                }
                                let mut buf = samples_c.lock();
                                if buf.len() >= max_samples {
                                    break;
                                }
                                let take = (max_samples - buf.len()).min(chunk.len());
                                buf.extend_from_slice(&chunk[..take]);
                            }
                            None => break,
                        }
                    }
                    shared_c.set_feedback_mic_tap(None);
                })
                .map_err(|e| format!("voice-note-thread: {e}"))?;

            return Ok(Self {
                stop,
                samples,
                src_rate,
                started_at: Instant::now(),
                audio_shared: Some(shared),
            });
        }

        let host = cpal::default_host();
        let wanted = preferred_input.trim();
        let device = if !wanted.is_empty() && !wanted.eq_ignore_ascii_case("default") {
            host.input_devices()
                .ok()
                .and_then(|mut it| it.find(|d| device_name(d).as_deref() == Some(wanted)))
                .or_else(|| resolve_default_input_device(&host))
        } else {
            resolve_default_input_device(&host)
        }
        .ok_or_else(|| "no-input-device".to_string())?;

        let supported = device
            .default_input_config()
            .map_err(|e| format!("mic-config: {e}"))?;
        let src_rate = supported.sample_rate().max(8_000);
        let channels = (supported.channels() as usize).max(1);
        let max_samples = (src_rate as usize) * (VOICE_NOTE_MAX_SECS as usize);

        let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<Result<(), String>>(1);
        let stop_c = stop.clone();
        let samples_c = samples.clone();

        std::thread::Builder::new()
            .name("rooftop-voice-note-cpal".into())
            .spawn(move || {
                let push_mono = move |interleaved: &[f32]| {
                    let mut buf = samples_c.lock();
                    let room = max_samples.saturating_sub(buf.len());
                    if channels == 1 {
                        buf.extend_from_slice(&interleaved[..room.min(interleaved.len())]);
                    } else {
                        buf.extend(interleaved.chunks(channels).take(room).map(|frame| {
                            (frame.iter().sum::<f32>() / frame.len() as f32).clamp(-1.0, 1.0)
                        }));
                    }
                };
                let on_error = |err| eprintln!("[voice-note] stream error: {err}");
                let buffer = cpal::BufferSize::Default;
                let stream = match listen(&device, &supported, buffer, push_mono, on_error) {
                    Ok(s) => s,
                    Err(e) => {
                        let _ = ready_tx.send(Err(format!("mic-stream: {e}")));
                        return;
                    }
                };
                if let Err(e) = stream.play() {
                    let _ = ready_tx.send(Err(format!("mic-play: {e}")));
                    return;
                }
                let _ = ready_tx.send(Ok(()));
                while !stop_c.load(Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(30));
                }
                drop(stream);
            })
            .map_err(|e| format!("voice-note-thread: {e}"))?;

        match ready_rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(())) => Ok(Self {
                stop,
                samples,
                src_rate,
                started_at: Instant::now(),
                audio_shared: None,
            }),
            Ok(Err(e)) => Err(e),
            Err(_) => {
                stop.store(true, Ordering::SeqCst);
                Err("mic-start-timeout".into())
            }
        }
    }

    pub fn elapsed_secs(&self) -> u64 {
        self.started_at.elapsed().as_secs()
    }

    pub fn cancel(mut self) {
        self.stop_inner();
        self.samples.lock().clear();
    }

    pub fn finish_wav(mut self) -> Option<Vec<u8>> {
        self.stop_inner();
        let data = std::mem::take(&mut *self.samples.lock());
        // Require at least ~150 ms of audio
        if data.len() < (self.src_rate as usize / 7).max(256) {
            return None;
        }
        Some(zenhook_feedback::wav(&data, self.src_rate))
    }

    fn stop_inner(&mut self) {
        if !self.stop.swap(true, Ordering::SeqCst) {
            if let Some(shared) = self.audio_shared.take() {
                shared.set_feedback_mic_tap(None);
            }
        }
    }
}

impl Drop for VoiceNoteRecorder {
    fn drop(&mut self) {
        self.stop_inner();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_duration_formats_and_clamps() {
        assert_eq!(format_voice_duration(0), "0:00");
        assert_eq!(format_voice_duration(12), "0:12");
        assert_eq!(format_voice_duration(65), "1:05");
        assert_eq!(format_voice_duration(120), "2:00");
        assert_eq!(format_voice_duration(999), "2:00");
    }

    #[test]
    fn voice_filename_has_expected_prefix_and_ext() {
        let name = voice_note_filename();
        assert!(name.starts_with("vocal-"));
        assert!(name.ends_with(".wav"));
    }
}
