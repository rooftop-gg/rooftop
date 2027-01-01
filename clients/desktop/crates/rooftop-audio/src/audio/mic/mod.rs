//! From the microphone to the room: capture, cleaning, and what is sent.

mod capture;
pub(super) mod fallback;
pub(crate) use fallback::SilentInputs;
mod input;
mod inputs;
mod probe;
mod process;
mod watchdog;

use livekit::webrtc::{audio_frame::AudioFrame, audio_source::native::NativeAudioSource};
use std::{
    borrow::Cow,
    sync::{Arc, atomic::{AtomicBool, Ordering}},
    time::Duration,
};
use tokio::sync::mpsc;

use crate::audio::{
    CHANNELS, FRAME_SAMPLES, SAMPLE_RATE,
    engine::AudioEngineHandle,
    shared::{AudioShared, LiveCallGuard},
};
use capture::Capture;
use process::Processor;
#[cfg(target_os = "windows")]
use crate::audio::thread_priority::{MmcssGuard, WINDOWS_MMCSS_TASK};

/// Start microphone capture (or synthetic 440 Hz tone in E2E test mode), run DeepFilterNet3 /
/// RNNoise 48 kHz neural speech denoising + open-mic/PTT gate on a dedicated OS DSP thread, and
/// push 10 ms frames into LiveKit (when `source` is Some) and HearSelf loopback.
pub fn start_mic_pipeline(
    source: Option<NativeAudioSource>,
    shared: Arc<AudioShared>,
) -> AudioEngineHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let pipeline_gen = shared
        .mic_pipeline_gen
        .fetch_add(1, Ordering::AcqRel)
        .wrapping_add(1);
    let in_call = source.is_some();
    let live_call_guard = in_call.then(|| {
        shared.live_call_count.fetch_add(1, Ordering::AcqRel);
        shared.wake_output();
        LiveCallGuard(shared.clone())
    });

    let captured = if shared.test_tone.load(Ordering::Relaxed) {
        *shared.mic_label.lock() = "Signal test 440 Hz".to_string();
        None
    } else {
        let (tx, captured) = std::sync::mpsc::sync_channel::<Vec<f32>>(32);
        let capture = Capture::new(shared.clone(), stop.clone(), tx, in_call);
        std::thread::Builder::new()
            .name("rooftop-mic".to_string())
            .spawn(move || capture.run())
            .ok();
        Some(captured)
    };

    let (to_room, from_mic) = mpsc::channel::<Vec<i16>>(32);
    let (far_tx, far_end) = std::sync::mpsc::sync_channel::<[i16; FRAME_SAMPLES]>(64);
    *shared.far_end_tx.lock() = Some((pipeline_gen, far_tx));
    let (shared_dsp, stop_dsp) = (shared.clone(), stop.clone());
    let dsp_thread = std::thread::Builder::new()
        .name("rooftop-mic-dsp".to_string())
        .spawn(move || {
            #[cfg(target_os = "windows")]
            let _mmcss = MmcssGuard::enter(WINDOWS_MMCSS_TASK, true);
            Processor::new(shared_dsp, stop_dsp, pipeline_gen, in_call, far_end, to_room).run(captured);
        })
        .ok();

    let task = tokio::spawn(send_to_room(source, from_mic, shared.clone(), stop.clone()));
    AudioEngineHandle {
        stop,
        task: Some(task),
        dsp_thread,
        shared_reset: Some(shared),
        _live_call_guard: live_call_guard,
    }
}

async fn send_to_room(
    source: Option<NativeAudioSource>,
    mut from_mic: mpsc::Receiver<Vec<i16>>,
    shared: Arc<AudioShared>,
    stop: Arc<AtomicBool>,
) {
    while !stop.load(Ordering::Relaxed) {
        let pcm = match tokio::time::timeout(Duration::from_millis(50), from_mic.recv()).await {
            Ok(Some(pcm)) => pcm,
            Ok(None) => break,
            Err(_) => continue,
        };
        let Some(source) = &source else {
            continue;
        };
        let frame = AudioFrame {
            data: Cow::Borrowed(&pcm),
            sample_rate: SAMPLE_RATE,
            num_channels: CHANNELS,
            samples_per_channel: FRAME_SAMPLES as u32,
        };
        if source.capture_frame(&frame).await.is_ok() {
            shared.frames_sent.fetch_add(1, Ordering::Relaxed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use livekit::webrtc::audio_stream::native::NativeAudioStream;

    #[test]
    fn direct_native_audio_source_delivers_zero_dropouts_under_pipewire_jitter() {
        use futures_util::StreamExt;
        use livekit::webrtc::audio_source::AudioSourceOptions;
        use livekit::webrtc::peer_connection_factory::native::PeerConnectionFactoryExt;
        use livekit::webrtc::peer_connection_factory::PeerConnectionFactory;

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let pcf = PeerConnectionFactory::default();
            let src = NativeAudioSource::new(
                AudioSourceOptions {
                    echo_cancellation: false,
                    noise_suppression: false,
                    auto_gain_control: false,
                },
                SAMPLE_RATE,
                CHANNELS,
                0,
            );
            let track = pcf.create_audio_track("test-direct-mic", src.clone());
            let mut stream = NativeAudioStream::new(track, SAMPLE_RATE as i32, CHANNELS as i32);

            let recv_task = tokio::spawn(async move {
                let mut received = 0u32;
                let mut zeros = 0u32;
                while received < 40 {
                    match tokio::time::timeout(Duration::from_millis(200), stream.next()).await {
                        Ok(Some(f)) => {
                            received += 1;
                            if f.data.iter().all(|&s| s == 0) {
                                zeros += 1;
                            }
                        }
                        _ => break,
                    }
                }
                (received, zeros)
            });

            let pcm = vec![8_000i16; FRAME_SAMPLES];
            // Push 40 frames in uneven PipeWire-like bursts (2 back-to-back with 16/21 ms gaps).
            for burst in 0..20 {
                for _ in 0..2 {
                    let af = AudioFrame {
                        data: Cow::Borrowed(&pcm),
                        sample_rate: SAMPLE_RATE,
                        num_channels: CHANNELS,
                        samples_per_channel: FRAME_SAMPLES as u32,
                    };
                    src.capture_frame(&af).await.unwrap();
                }
                if burst % 4 == 0 {
                    tokio::time::sleep(Duration::from_millis(16)).await;
                } else {
                    tokio::time::sleep(Duration::from_millis(21)).await;
                }
            }
            let (received, zeros) = recv_task.await.unwrap();
            assert_eq!(received, 40, "direct fast-path must deliver every captured 10 ms frame");
            assert_eq!(zeros, 0, "direct fast-path must inject zero silence dropouts");
        });
    }
}
