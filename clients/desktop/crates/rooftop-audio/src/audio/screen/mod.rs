//! The sound of a shared screen or window, without the voices of the call.

#[cfg(any(target_os = "macos", target_os = "windows"))]
mod capture;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac_capture;
pub(super) mod pipewire_links;
#[cfg(target_os = "windows")]
pub(super) mod windows_capture;

use livekit::webrtc::{audio_frame::AudioFrame, audio_source::native::NativeAudioSource};
use std::{borrow::Cow, sync::{Arc, atomic::{AtomicBool, Ordering}}};
use tokio::sync::mpsc;

use crate::audio::{AudioShared, FRAME_SAMPLES, SAMPLE_RATE, engine::AudioEngineHandle};
#[cfg(target_os = "macos")]
use mac_capture as system;
#[cfg(target_os = "windows")]
use windows_capture as system;

/// Whose sound a screen share carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScreenAudioTarget {
    /// Every app except Rooftop.
    System,
    /// Only this process and its children (the shared window's app).
    App(u32),
    /// Linux PipeWire: match an active audio stream by app/node name (and optional PID),
    /// working on Wayland and Wine/Proton games whose PipeWire stream exposes no PID.
    NamedApp { name: String, pid: Option<u32> },
}

/// Capture system / game desktop audio loopback (48 kHz stereo) for LiveKit `TrackSource::ScreenshareAudio`,
/// excluding Rooftop's own call voices on all 3 desktop OSes so viewers never hear themselves in echo:
/// - Linux: isolated PipeWire capture node (`node.autoconnect = false`) dynamically linked via
///   `pw-dump` + `pw-link` to every non-Rooftop `Stream/Output/Audio` app (games, browser, music),
///   completely excluding Rooftop's own playback stream.
/// - Windows: native WASAPI Process Loopback (`PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`,
///   Win10 20348+/Win11) excluding Rooftop's own PID tree.
/// - macOS: native ScreenCaptureKit system audio excluding Rooftop's own process (macOS 13+).
///
/// With `ScreenAudioTarget::App(pid)` only that app's sound is captured: PipeWire links only the
/// streams owned by `pid` or its children, WASAPI Process Loopback includes `pid`'s process tree,
/// ScreenCaptureKit filters on that application and its helper processes. When that capture is
/// missing or lost (Windows before build 20348, macOS before 13, the app quit, Linux without the
/// PipeWire tools), the share goes on
/// silent and `on_sound_lost` says so; only `System` falls back to the legacy
/// whole-computer loopback.
pub fn start_screen_audio_capture(
    source: NativeAudioSource,
    target: ScreenAudioTarget,
    share_audio_muted: Arc<AtomicBool>,
    shared: Arc<AudioShared>,
    #[cfg_attr(target_os = "linux", allow(unused_variables))] on_user_stopped: Option<mpsc::UnboundedSender<String>>,
    on_sound_lost: Option<mpsc::UnboundedSender<String>>,
) -> AudioEngineHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let with_voices = Arc::new(AtomicBool::new(false));
    let room = RoomFeed { source, muted: share_audio_muted, shared, with_voices: with_voices.clone(), pending: Vec::new(), failures: 0 };

    #[cfg(target_os = "linux")]
    let task = tokio::spawn(linux::run(room, target, stop.clone(), on_sound_lost));

    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let task = {
        let (to_room, sound) = mpsc::channel::<Vec<i16>>(32);
        let capture = capture::Capture {
            target,
            stop: stop.clone(),
            to_room,
            on_user_stopped,
            on_sound_lost,
            with_voices,
        };
        std::thread::Builder::new()
            .name("rooftop-screen-sound".to_string())
            .spawn(move || system::run(&capture))
            .ok();
        tokio::spawn(room.send_all(sound, stop.clone()))
    };

    AudioEngineHandle {
        stop,
        task: Some(task),
        dsp_thread: None,
        shared_reset: None,
        _live_call_guard: None,
    }
}

/// Sends the sound to the room, in stereo frames of 10 ms.
struct RoomFeed {
    source: NativeAudioSource,
    muted: Arc<AtomicBool>,
    /// Own share audio kept for local clips without looping back into speakers.
    shared: Arc<AudioShared>,
    /// When whole-system loopback fell back, skip clip mixing to avoid doubling voices / noClips.
    with_voices: Arc<AtomicBool>,
    pending: Vec<i16>,
    failures: u32,
}

impl RoomFeed {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    async fn send_all(mut self, mut sound: mpsc::Receiver<Vec<i16>>, stop: Arc<AtomicBool>) {
        while !stop.load(Ordering::Relaxed) {
            match tokio::time::timeout(std::time::Duration::from_millis(80), sound.recv()).await {
                Ok(Some(chunk)) => self.push(&chunk).await,
                Ok(None) => break,
                Err(_) => {}
            }
        }
    }

    #[cfg(target_os = "linux")]
    fn clear(&mut self) {
        self.pending.clear();
    }

    async fn push(&mut self, sound: &[i16]) {
        const FRAME: usize = FRAME_SAMPLES * 2;
        self.pending.extend_from_slice(sound);
        // More than 200 ms late: only the last 40 ms are kept.
        if self.pending.len() > FRAME * 20 {
            let late = self.pending.len() - FRAME * 4;
            self.pending.drain(..late - late % 2);
        }
        for pcm in self.pending.chunks_exact_mut(FRAME) {
            if self.muted.load(Ordering::Relaxed) {
                pcm.fill(0);
            }
            if !self.with_voices.load(Ordering::Relaxed) {
                self.shared.push_share_clip(pcm);
            }
            let frame = AudioFrame {
                data: Cow::Borrowed(pcm),
                sample_rate: SAMPLE_RATE,
                num_channels: 2,
                samples_per_channel: FRAME_SAMPLES as u32,
            };
            if let Err(err) = self.source.capture_frame(&frame).await {
                self.failures += 1;
                if self.failures == 1 || self.failures % 500 == 0 {
                    rooftop_core::diag::log(format!(
                        "screen audio capture_frame failed (#{}): {err:?}",
                        self.failures
                    ));
                }
            }
        }
        let sent = self.pending.len() - self.pending.len() % FRAME;
        self.pending.drain(..sent);
    }
}
