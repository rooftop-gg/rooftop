//! Everything a call sounds like: the microphone, the voices of friends, the speaker and the sound of a shared screen.

mod device;
mod downmix;
mod engine;
mod level;
mod mic;
mod peer;
mod resample;
mod screen;
mod shared;
mod speaker;
mod thread_priority;
mod voice;

pub use device::{list_audio_devices, name::classify_mic_label, resolve_default_input_device};
pub(crate) use device::{device_name, stream::listen};
pub use engine::AudioEngineHandle;
pub use mic::start_mic_pipeline;
pub use peer::spawn_remote_audio_consumer;
pub use screen::{
    ScreenAudioTarget,
    pipewire_links::{PipeWireAudioApp, list_pipewire_audio_apps},
    start_screen_audio_capture,
};
pub use shared::{AudioShared, MicNotice};
pub use speaker::{GlobalOutputHandle, start_global_output};
#[cfg(target_os = "linux")]
pub(crate) use speaker::rest as speaker_rest;
#[cfg(target_os = "windows")]
pub use screen::windows_capture::windows_has_process_loopback;
#[cfg(target_os = "linux")]
pub(crate) use device::name::{is_generic_mic_name, is_loopback_input_name, normalize_mic_name, stand_in_rank};
#[cfg(target_os = "linux")]
pub(crate) use downmix::SmartMicDownmixer;
#[cfg(target_os = "linux")]
pub(crate) use mic::SilentInputs;
#[cfg(target_os = "linux")]
pub(crate) use resample::WebRtcResampler;
#[cfg(target_os = "linux")]
pub(crate) use shared::mix::OutputScratch;

pub const SAMPLE_RATE: u32 = 48_000;
pub const CHANNELS: u32 = 1;
/// 10 ms at 48 kHz = 480 samples, matching both WebRTC APM and DeepFilterNet3 (`dfn3_rs::FRAME_SIZE`).
pub const FRAME_SAMPLES: usize = 480;
