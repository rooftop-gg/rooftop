//! Opens a stream on a microphone or a speaker, whatever the format of its samples.

use cpal::{
    BufferSize, Sample, SampleFormat, SizedSample, SupportedBufferSize, SupportedStreamConfig,
    SupportedStreamConfigRange, traits::DeviceTrait,
};
use std::{
    sync::{Arc, atomic::{AtomicBool, AtomicU64, Ordering}},
    time::Instant,
};

use crate::audio::SAMPLE_RATE;

/// A sample as a device gives it or wants it.
trait DeviceSample: SizedSample + Send + 'static {
    fn to_f32(self) -> f32;
    fn from_f32(s: f32) -> Self;
}

impl DeviceSample for f32 {
    fn to_f32(self) -> f32 {
        self
    }
    fn from_f32(s: f32) -> Self {
        s
    }
}

impl DeviceSample for i16 {
    fn to_f32(self) -> f32 {
        self as f32 / 32768.0
    }
    fn from_f32(s: f32) -> Self {
        (s.clamp(-1.0, 1.0) * 32767.0) as i16
    }
}

impl DeviceSample for i32 {
    fn to_f32(self) -> f32 {
        (self as f64 / 2_147_483_648.0) as f32
    }
    fn from_f32(s: f32) -> Self {
        (s.clamp(-1.0, 1.0) as f64 * 2_147_483_647.0) as i32
    }
}

impl DeviceSample for u16 {
    fn to_f32(self) -> f32 {
        (self as f32 - 32768.0) / 32768.0
    }
    fn from_f32(s: f32) -> Self {
        ((s.clamp(-1.0, 1.0) + 1.0) * 32767.5) as u16
    }
}

impl DeviceSample for f64 {
    fn to_f32(self) -> f32 {
        self as f32
    }
    fn from_f32(s: f32) -> Self {
        s as f64
    }
}

/// Calls `$open::<S>` with the type of sample the device speaks.
macro_rules! with_sample {
    ($cfg:expr, $open:ident($($arg:expr),*)) => {
        match $cfg.sample_format() {
            SampleFormat::F32 => $open::<f32>($($arg),*),
            SampleFormat::I16 => $open::<i16>($($arg),*),
            SampleFormat::I32 => $open::<i32>($($arg),*),
            SampleFormat::U16 => $open::<u16>($($arg),*),
            SampleFormat::F64 => $open::<f64>($($arg),*),
            other => Err(cpal::Error::with_message(
                cpal::ErrorKind::UnsupportedConfig,
                format!("unsupported sample format {other:?}"),
            )),
        }
    };
}

fn stream_config(cfg: &SupportedStreamConfig, buffer: BufferSize) -> cpal::StreamConfig {
    cpal::StreamConfig { buffer_size: buffer, ..cfg.config() }
}

/// Listens to a device: `on_sound` receives its samples, the channels one after the other.
pub(crate) fn listen(
    device: &cpal::Device,
    cfg: &SupportedStreamConfig,
    buffer: BufferSize,
    on_sound: impl FnMut(&[f32]) + Send + 'static,
    on_error: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, cpal::Error> {
    fn open<S: DeviceSample>(
        device: &cpal::Device,
        cfg: cpal::StreamConfig,
        mut on_sound: impl FnMut(&[f32]) + Send + 'static,
        on_error: impl FnMut(cpal::Error) + Send + 'static,
    ) -> Result<cpal::Stream, cpal::Error> {
        let mut sound: Vec<f32> = Vec::with_capacity(4096);
        let on_data = move |data: &[S], _: &_| {
            sound.clear();
            sound.extend(data.iter().map(|s| s.to_f32()));
            on_sound(&sound);
        };
        device.build_input_stream(cfg, on_data, on_error, None)
    }
    with_sample!(cfg, open(device, stream_config(cfg, buffer), on_sound, on_error))
}

/// Plays on a device: `fill` writes the left and the right of the block it asks for.
pub(in crate::audio) fn play(
    device: &cpal::Device,
    cfg: &SupportedStreamConfig,
    buffer: BufferSize,
    fill: impl FnMut(&mut [f32], &mut [f32]) + Send + 'static,
    on_error: impl FnMut(cpal::Error) + Send + 'static,
) -> Result<cpal::Stream, cpal::Error> {
    fn open<S: DeviceSample>(
        device: &cpal::Device,
        cfg: cpal::StreamConfig,
        mut fill: impl FnMut(&mut [f32], &mut [f32]) + Send + 'static,
        on_error: impl FnMut(cpal::Error) + Send + 'static,
    ) -> Result<cpal::Stream, cpal::Error> {
        let channels = cfg.channels.max(1) as usize;
        let (mut left, mut right) = (Vec::new(), Vec::new());
        let on_data = move |data: &mut [S], _: &_| {
            left.resize(data.len() / channels, 0.0);
            right.resize(data.len() / channels, 0.0);
            fill(&mut left, &mut right);
            write_stereo(data, channels, &left, &right);
        };
        device.build_output_stream(cfg, on_data, on_error, None)
    }
    with_sample!(cfg, open(device, stream_config(cfg, buffer), fill, on_error))
}

/// One speaker receives both sides. With more than two, only the two in front play.
fn write_stereo<S: DeviceSample>(data: &mut [S], channels: usize, left: &[f32], right: &[f32]) {
    for ((frame, &l), &r) in data.chunks_exact_mut(channels).zip(left).zip(right) {
        match frame {
            [mono] => *mono = S::from_f32((l + r) * 0.5),
            [front_l, front_r, others @ ..] => {
                *front_l = S::from_f32(l);
                *front_r = S::from_f32(r);
                others.fill(<S as Sample>::EQUILIBRIUM);
            }
            [] => {}
        }
    }
}

/// How far a format is from the one the driver prefers. None: we cannot read it.
pub(in crate::audio) fn format_rank(fmt: SampleFormat, preferred: SampleFormat) -> Option<u8> {
    let rank = match fmt {
        SampleFormat::F32 => 1,
        SampleFormat::I16 => 2,
        SampleFormat::I32 => 3,
        SampleFormat::U16 => 4,
        SampleFormat::F64 => 5,
        _ => return None,
    };
    Some(if fmt == preferred { 0 } else { rank })
}

/// The configuration closest to what a call uses: 48 kHz whenever the device can, then the order
/// given by `rank`. The driver's own configuration when none of the others can be read.
pub(in crate::audio) fn best_config<R: Ord>(
    configs: Option<impl Iterator<Item = SupportedStreamConfigRange>>,
    default: &SupportedStreamConfig,
    rank: impl Fn(&SupportedStreamConfigRange) -> R,
) -> SupportedStreamConfig {
    let has_48k = |c: &SupportedStreamConfigRange| {
        (c.min_sample_rate()..=c.max_sample_rate()).contains(&SAMPLE_RATE)
    };
    let best = configs
        .into_iter()
        .flatten()
        .filter(|c| format_rank(c.sample_format(), c.sample_format()).is_some())
        .min_by_key(|c| (!has_48k(c), rank(c)));
    let Some(best) = best else {
        return default.clone();
    };
    let wanted = if has_48k(&best) { SAMPLE_RATE } else { default.sample_rate() };
    let rate = wanted.clamp(best.min_sample_rate(), best.max_sample_rate());
    best.with_sample_rate(rate)
}

/// Asks Linux for blocks of about `frames`: its own choice can last hundreds of milliseconds.
pub(in crate::audio) fn linux_block(cfg: &SupportedStreamConfig, frames: u32) -> BufferSize {
    match *cfg.buffer_size() {
        SupportedBufferSize::Range { min, max } if cfg!(target_os = "linux") && min <= max => {
            BufferSize::Fixed(frames.clamp(min, max))
        }
        _ => BufferSize::Default,
    }
}

/// A block that came too late or too early. The stream goes on by itself: opening it again would cut
/// the sound for 200 ms.
pub(in crate::audio) fn is_xrun(err: &cpal::Error) -> bool {
    let msg = err.to_string().to_ascii_lowercase();
    err.kind() == cpal::ErrorKind::Xrun || msg.contains("underrun") || msg.contains("overrun")
}

/// A Mac moved the stream to its new speaker by itself, and it goes on.
pub(in crate::audio) fn is_rerouted(err: &cpal::Error) -> bool {
    err.kind() == cpal::ErrorKind::DeviceChanged
}

/// Tells the thread that opened a stream whether it is still alive.
pub(in crate::audio) struct Heartbeat {
    started: Instant,
    last_ms: AtomicU64,
    failed: AtomicBool,
}

impl Heartbeat {
    pub(in crate::audio) fn new() -> Arc<Self> {
        Arc::new(Self {
            started: Instant::now(),
            last_ms: AtomicU64::new(0),
            failed: AtomicBool::new(false),
        })
    }

    /// Opened `ms` ago, for the tests.
    #[cfg(test)]
    pub(in crate::audio) fn opened_ago(ms: u64) -> Arc<Self> {
        let started = Instant::now() - std::time::Duration::from_millis(ms);
        Arc::new(Self { started, last_ms: AtomicU64::new(0), failed: AtomicBool::new(false) })
    }

    /// One more block went through.
    pub(in crate::audio) fn beat(&self) {
        self.last_ms.store(self.age_ms().max(1), Ordering::Relaxed);
    }

    /// The driver gave up. True the first time.
    pub(in crate::audio) fn fail(&self) -> bool {
        !self.failed.swap(true, Ordering::AcqRel)
    }

    pub(in crate::audio) fn has_failed(&self) -> bool {
        self.failed.load(Ordering::Acquire)
    }

    pub(in crate::audio) fn has_beaten(&self) -> bool {
        self.last_ms.load(Ordering::Relaxed) > 0
    }

    pub(in crate::audio) fn age_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    /// Milliseconds since the last audio callback beat (or since stream start if none arrived yet).
    pub(in crate::audio) fn silent_ms(&self) -> u64 {
        self.age_ms().saturating_sub(self.last_ms.load(Ordering::Relaxed))
    }

    /// How long nothing went through, once that is too long to be normal.
    pub(in crate::audio) fn stalled_ms(&self) -> Option<u64> {
        let age = self.age_ms();
        let silent = age.saturating_sub(self.last_ms.load(Ordering::Relaxed));
        (age > 3500 && silent > 3000).then_some(silent)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn written<S: DeviceSample>(channels: usize, l: f32, r: f32) -> Vec<S> {
        let mut data = vec![S::from_f32(0.25); channels * 2];
        write_stereo(&mut data, channels, &[l, 0.0], &[r, 0.0]);
        data.truncate(channels);
        data
    }

    #[test]
    fn every_format_reaches_the_speaker_at_the_right_level() {
        assert_eq!(written::<f32>(2, 0.5, -0.25), [0.5, -0.25]);
        assert_eq!(written::<i16>(2, 0.5, -2.0), [16383, -32767]);
        assert_eq!(written::<i32>(2, 1.0, -0.5), [2_147_483_647, -1_073_741_823]);
        assert_eq!(written::<u16>(2, 1.0, -1.0), [65535, 0]);
        assert_eq!(written::<f64>(2, 0.5, -0.25), [0.5, -0.25]);
    }

    #[test]
    fn only_a_stream_that_stopped_is_opened_again() {
        let goes_on = |kind| {
            let err = cpal::Error::with_message(kind, "told by the driver");
            is_xrun(&err) || is_rerouted(&err)
        };
        assert!(goes_on(cpal::ErrorKind::DeviceChanged) && goes_on(cpal::ErrorKind::Xrun));
        assert!(!goes_on(cpal::ErrorKind::DeviceNotAvailable) && !goes_on(cpal::ErrorKind::StreamInvalidated));
    }

    #[test]
    fn one_speaker_hears_both_sides_and_surround_stays_silent() {
        assert_eq!(written::<f32>(1, 0.5, 0.25), [0.375]);
        assert_eq!(written::<i16>(1, 1.0, 1.0), [32767]);
        assert_eq!(written::<i16>(4, 0.5, 0.5), [16383, 16383, 0, 0]);
        assert_eq!(written::<u16>(3, 0.0, 0.0), [32767, 32767, 32768]);
    }

    #[test]
    fn every_format_of_a_microphone_is_read_at_the_right_level() {
        assert_eq!(0.5f32.to_f32(), 0.5);
        assert_eq!((-16384i16).to_f32(), -0.5);
        assert_eq!((-1_073_741_824i32).to_f32(), -0.5);
        assert_eq!(49152u16.to_f32(), 0.5);
        assert_eq!(0.5f64.to_f32(), 0.5);
    }

    #[test]
    fn a_device_is_opened_at_48_khz_then_in_the_order_asked() {
        let range = |channels, min, max, fmt| {
            SupportedStreamConfigRange::new(channels, min, max, SupportedBufferSize::Unknown, fmt)
        };
        let default = range(2, 44_100, 44_100, SampleFormat::I16).with_max_sample_rate();
        let by_channels = |c: &SupportedStreamConfigRange| c.channels();
        let pick = |list: Vec<_>| best_config(Some(list.into_iter()), &default, by_channels);

        let best = pick(vec![
            range(1, 8_000, 44_100, SampleFormat::F32),
            range(6, 44_100, 96_000, SampleFormat::F32),
            range(2, 44_100, 48_000, SampleFormat::I16),
            range(1, 48_000, 48_000, SampleFormat::I24),
        ]);
        assert_eq!((best.channels(), best.sample_rate()), (2, 48_000));

        let best = pick(vec![range(1, 8_000, 16_000, SampleFormat::I16)]);
        assert_eq!((best.channels(), best.sample_rate()), (1, 16_000), "as close as it can");

        let best = pick(vec![range(1, 48_000, 48_000, SampleFormat::I24)]);
        assert_eq!((best.channels(), best.sample_rate()), (2, 44_100), "nothing readable: the driver's own");
    }
}
