//! Native Linux PipeWire audio device discovery and real-time capture/playback streams.
//!
//! Why this exists: on Linux, `cpal` talks to ALSA, which never exposes Bluetooth (BlueZ5)
//! headsets or virtual PipeWire nodes individually and can hit ALSA busy/permission errors when
//! opening hardware PCMs already owned by PipeWire. Talking directly to `libpipewire-0.3`
//! (already dynamically loaded via WebRTC's PipeWire initializer) discovers every real
//! `Audio/Source` and `Audio/Sink` including Bluetooth earbuds (`ANKER AeroClip 2`, AirPods,
//! Sony WH/WF, etc.), triggers WirePlumber's automatic HFP/mSBC switch when a Bluetooth mic is
//! explicitly opened (`media.role = Communication`), and lets System Default follow OS routing
//! live. When PipeWire is absent (legacy PulseAudio/ALSA hosts), callers fall back to `cpal`.

use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, HashSet},
    io::Cursor,
    rc::Rc,
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use pipewire as pw;
use pw::{
    context::ContextRc,
    keys::{
        APP_NAME, MEDIA_CATEGORY, MEDIA_ROLE, MEDIA_TYPE, NODE_DESCRIPTION, NODE_LATENCY,
        NODE_NAME,
    },
    main_loop::MainLoopRc,
    properties::properties,
    spa::{
        param::{
            ParamType,
            audio::{AudioFormat, AudioInfoRaw},
            format::{MediaSubtype, MediaType},
            format_utils,
        },
        pod::{Object, Pod, Value, serialize::PodSerializer},
        utils::{Direction, SpaTypes},
    },
    stream::{StreamBox, StreamFlags, StreamRc, StreamState},
    types::ObjectType,
};

use crate::audio::{
    AudioShared, FRAME_SAMPLES, OutputScratch, SAMPLE_RATE, SmartMicDownmixer, WebRtcResampler,
    classify_mic_label, is_generic_mic_name, is_loopback_input_name, normalize_mic_name, stand_in_rank,
};

// One file per subject (they were here: what was private is pub(super)).
mod devices;
mod targets;
mod input;
mod output;
mod capture;
pub use self::{
    devices::*,
    output::*,
    capture::*,
};
pub(crate) use self::input::*;
use self::{
    targets::*,
};

static PW_INIT: OnceLock<Result<(), String>> = OnceLock::new();

/// Initialize PipeWire once per process despite `webrtc-sys` static `pipewire_stubs.o` shadowing
/// `libpipewire` symbols. Safe to call concurrently from video and audio threads.
pub fn init_pipewire_once() -> Result<(), String> {
    PW_INIT
        .get_or_init(|| {
            unsafe extern "C" {
                #[link_name = "_ZN6webrtc18InitializePipeWireEv"]
                fn webrtc_initialize_pipewire() -> bool;
            }
            if !unsafe { webrtc_initialize_pipewire() } {
                return Err("libpipewire-0.3.so.0 introuvable".to_string());
            }
            pw::init();
            Ok(())
        })
        .clone()
}

fn build_audio_format_pod(rate: u32, channels: Option<u32>) -> anyhow::Result<Vec<u8>> {
    let mut audio_info = AudioInfoRaw::new();
    audio_info.set_format(AudioFormat::F32LE);
    if rate > 0 {
        audio_info.set_rate(rate);
    }
    if let Some(ch) = channels {
        audio_info.set_channels(ch);
        if ch == 2 {
            let mut pos = [0u32; pw::spa::param::audio::MAX_CHANNELS];
            pos[0] = pw::spa::sys::SPA_AUDIO_CHANNEL_FL;
            pos[1] = pw::spa::sys::SPA_AUDIO_CHANNEL_FR;
            audio_info.set_position(pos);
        }
    }
    let obj = Object {
        type_: SpaTypes::ObjectParamFormat.as_raw(),
        id: ParamType::EnumFormat.as_raw(),
        properties: audio_info.into(),
    };
    let (cursor, _) = PodSerializer::serialize(Cursor::new(Vec::new()), &Value::Object(obj))
        .map_err(|e| anyhow::anyhow!("PipeWire audio format pod: {e:?}"))?;
    Ok(cursor.into_inner())
}

#[cfg(test)]
mod tests;
