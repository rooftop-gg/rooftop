//! What the captures of Mac and Windows share: the way to the room, and the old loopback devices.

use cpal::{BufferSize, SupportedStreamConfig, traits::StreamTrait};
use std::{sync::{Arc, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use tokio::sync::mpsc;

use crate::audio::{SAMPLE_RATE, device::stream::listen, resample::WebRtcResampler};
use super::ScreenAudioTarget;

/// Said when the shared window's app can no longer be heard alone.
const WINDOW_SOUND_LOST: &str =
    "Le son de cette fenêtre n'est plus disponible : le partage continue sans son.";

pub(super) struct Capture {
    pub(super) target: ScreenAudioTarget,
    pub(super) stop: Arc<AtomicBool>,
    /// 48 kHz, left then right.
    pub(super) to_room: mpsc::Sender<Vec<i16>>,
    /// Only macOS lets the user stop a share from its own menu.
    #[cfg_attr(target_os = "windows", allow(dead_code))]
    pub(super) on_user_stopped: Option<mpsc::UnboundedSender<String>>,
    pub(super) on_sound_lost: Option<mpsc::UnboundedSender<String>>,
    /// The whole computer is heard, the voices of the call with it.
    pub(super) with_voices: Arc<AtomicBool>,
}

impl Capture {
    pub(super) fn is_stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    pub(super) fn wait(&self, ms: u64) {
        let until = Instant::now() + Duration::from_millis(ms);
        while Instant::now() < until && !self.is_stopped() {
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    /// The system cannot capture the sound itself. The whole computer can still be heard through the
    /// loopback device `find` gives. The sound of a window never widens to every app: the share goes on
    /// without sound, and says so.
    pub(super) fn fall_back(&self, find: impl FnOnce() -> Option<(cpal::Device, SupportedStreamConfig)>) {
        if self.is_stopped() {
            return;
        }
        if self.target != ScreenAudioTarget::System {
            if let Some(tx) = &self.on_sound_lost {
                let _ = tx.send(WINDOW_SOUND_LOST.to_string());
            }
            return;
        }
        let Some((device, cfg)) = find() else {
            return;
        };
        let mut stereo = StereoTo48k::new(cfg.sample_rate(), cfg.channels().max(1) as usize);
        let to_room = self.to_room.clone();
        let on_sound = move |sound: &[f32]| {
            let pcm = stereo.convert(sound);
            if !pcm.is_empty() {
                let _ = to_room.try_send(pcm);
            }
        };
        let Ok(stream) = listen(&device, &cfg, BufferSize::Default, on_sound, |_| {}) else {
            return;
        };
        self.with_voices.store(true, Ordering::Relaxed);
        if stream.play().is_ok() {
            while !self.is_stopped() {
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    }
}

/// Makes 48 kHz stereo out of any sample rate and any number of channels.
pub(super) struct StereoTo48k {
    channels: usize,
    resampler: WebRtcResampler,
    pcm: Vec<i16>,
}

impl StereoTo48k {
    pub(super) fn new(rate: u32, channels: usize) -> Self {
        Self { channels, resampler: WebRtcResampler::new(rate, SAMPLE_RATE, 2), pcm: Vec::new() }
    }

    pub(super) fn convert(&mut self, sound: &[f32]) -> Vec<i16> {
        self.pcm.clear();
        for frame in sound.chunks_exact(self.channels) {
            let left = frame[0];
            let right = *frame.get(1).unwrap_or(&left);
            self.pcm.extend([left, right].map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16));
        }
        let mut out = Vec::new();
        self.resampler.process_i16(&self.pcm, &mut out);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_share_never_falls_back_to_the_whole_computer() {
        let (to_room, _from_capture) = mpsc::channel(1);
        let (lost, mut on_lost) = mpsc::unbounded_channel();
        let mut capture = Capture {
            target: ScreenAudioTarget::App(4000),
            stop: Arc::new(AtomicBool::new(false)),
            to_room,
            on_user_stopped: None,
            on_sound_lost: Some(lost),
            with_voices: Arc::default(),
        };
        capture.fall_back(|| panic!("app gone or no per-app capture"));
        assert_eq!(on_lost.try_recv().as_deref(), Ok(WINDOW_SOUND_LOST));

        capture.target = ScreenAudioTarget::System;
        let mut asked = false;
        capture.fall_back(|| {
            asked = true;
            None
        });
        assert!(asked, "the whole computer, chosen as such, may use the legacy loopback");
        assert!(on_lost.try_recv().is_err());

        capture.stop.store(true, Ordering::Relaxed);
        capture.fall_back(|| panic!("the share is over"));
    }

    #[test]
    fn any_loopback_device_becomes_stereo() {
        assert_eq!(StereoTo48k::new(48_000, 1).convert(&[0.5, 2.0]), [16383, 16383, 32767, 32767]);
        assert_eq!(StereoTo48k::new(48_000, 3).convert(&[0.5, -0.5, 1.0]), [16383, -16383]);
        let from_44k = StereoTo48k::new(44_100, 2).convert(&vec![0.5; 44_100 * 2]);
        assert!((47_000 * 2..=48_000 * 2).contains(&from_44k.len()), "{}", from_44k.len());
    }
}
