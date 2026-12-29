//! The short queue of sound kept for each friend, so that an uneven network is not heard.
//! A voice has one channel, the sound of a shared screen has two.

use std::{array::from_fn, collections::VecDeque};

use crate::audio::{FRAME_SAMPLES, SAMPLE_RATE, resample::WebRtcResampler};

/// Maximum remote peer playout FIFO before clickless crossfade trim (180 ms).
pub(crate) const MAX_PEER_BUFFER_SAMPLES: usize = (SAMPLE_RATE as usize * 18) / 100; // 8640 frames = 180 ms
/// Initial remote peer pre-buffer (40 ms, scaled up to `max_callback_frames`): absorbs 20 ms
/// Linux PipeWire/ALSA callbacks (`Fixed(960)`), 10.67 ms macOS CoreAudio callbacks (`512`),
/// and `SyntheticAudioDevice` software-timer jitter without startup or steady-state underruns.
pub(crate) const PEER_PREBUFFER_FRAMES: usize = (SAMPLE_RATE as usize * 4) / 100; // 1920 frames = 40 ms
/// Continuous underrun duration before re-arming initial pre-buffer (80 ms = true silence pause).
pub(crate) const PEER_REPRIME_SILENCE_FRAMES: usize = (SAMPLE_RATE as usize * 8) / 100; // 3840 frames = 80 ms
/// Target trim level when a peer buffer overflows `MAX_PEER_BUFFER_SAMPLES` (50 ms).
pub(crate) const PEER_TRIM_FRAMES: usize = (SAMPLE_RATE as usize * 5) / 100; // 2400 frames = 50 ms
/// Clickless crossfade length when trimming an overflowing peer buffer (10 ms).
const PEER_TRIM_CROSSFADE_FRAMES: usize = (SAMPLE_RATE as usize) / 100; // 480 frames = 10 ms
/// Clickless fade-in length when resuming audio after a transient underrun (2 ms).
const PEER_RECOVERY_FADE_FRAMES: usize = 96; // 2 ms @ 48 kHz

pub(crate) struct PeerAudioBuf<const CH: usize> {
    /// 48 kHz, the channels one after the other.
    pub(crate) samples: VecDeque<i16>,
    /// Enough sound is waiting to start playing.
    primed: bool,
    underrun_frames: usize,
    was_underrunning: bool,
    recovery_fade_rem: usize,
    recovery_from: [f32; CH],
    fill_ema_frames: f32,
    asrc_phase: f64,
    prev: Option<[f32; CH]>,
    last: [f32; CH],
    resampler: Option<WebRtcResampler>,
    tmp_in: Vec<i16>,
    tmp_out: Vec<i16>,
}

impl<const CH: usize> Default for PeerAudioBuf<CH> {
    fn default() -> Self {
        Self {
            samples: VecDeque::with_capacity(FRAME_SAMPLES * 8 * CH),
            primed: false,
            underrun_frames: 0,
            was_underrunning: false,
            recovery_fade_rem: 0,
            recovery_from: [0.0; CH],
            fill_ema_frames: 0.0,
            asrc_phase: 0.0,
            prev: None,
            last: [0.0; CH],
            resampler: None,
            tmp_in: Vec::new(),
            tmp_out: Vec::new(),
        }
    }
}

impl<const CH: usize> PeerAudioBuf<CH> {
    pub(crate) fn frames(&self) -> usize {
        self.samples.len() / CH
    }

    /// Queues what arrives, at any sample rate and with any number of channels, and gives it back as queued.
    pub(crate) fn push<'a>(&'a mut self, samples: &'a [i16], src_rate: u32, src_channels: usize) -> &'a [i16] {
        let samples = &samples[..samples.len() - samples.len() % src_channels];
        let mut pcm = samples;
        if src_channels != CH {
            self.tmp_in.clear();
            for frame in samples.chunks_exact(src_channels) {
                if CH == 1 {
                    let sum: i32 = frame.iter().map(|&s| s as i32).sum();
                    self.tmp_in.push((sum / src_channels as i32) as i16);
                } else {
                    self.tmp_in.extend((0..CH).map(|c| *frame.get(c).unwrap_or(&frame[0])));
                }
            }
            pcm = &self.tmp_in;
        }
        if src_rate != SAMPLE_RATE {
            let rs = self
                .resampler
                .take_if(|rs| rs.src_rate == src_rate)
                .unwrap_or_else(|| WebRtcResampler::new(src_rate, SAMPLE_RATE, CH as u32));
            self.tmp_out.clear();
            self.resampler.insert(rs).process_i16(pcm, &mut self.tmp_out);
            pcm = &self.tmp_out;
        }
        self.samples.extend(pcm);
        pcm
    }

    /// Brings a queue that is too long down to `target_frames`, the two ends melted together so that
    /// nothing clicks. Gives the number of frames dropped.
    pub(crate) fn trim_crossfade(&mut self, target_frames: usize) -> usize {
        let total = self.frames();
        let dropped = total.saturating_sub(target_frames);
        let xf = PEER_TRIM_CROSSFADE_FRAMES.min(dropped).min(total - dropped);
        for k in 0..xf {
            let t = (k + 1) as f32 / (xf + 1) as f32;
            for i in k * CH..(k + 1) * CH {
                let old_s = self.samples[i] as f32;
                let new_s = &mut self.samples[dropped * CH + i];
                *new_s = (old_s * (1.0 - t) + *new_s as f32 * t).round().clamp(-32768.0, 32767.0) as i16;
            }
        }
        self.samples.drain(..dropped * CH);
        dropped
    }

    /// Nothing plays until enough sound is waiting again.
    fn rearm(&mut self) {
        self.primed = false;
        self.underrun_frames = 0;
        self.was_underrunning = false;
        self.recovery_fade_rem = 0;
        self.prev = None;
        self.asrc_phase = 0.0;
        self.last = [0.0; CH];
    }

    /// Nobody listens any more.
    pub(crate) fn clear(&mut self) {
        self.samples.clear();
        self.rearm();
    }

    /// Is there something to play? A queue starts once `prebuffer_frames` are waiting.
    pub(crate) fn is_ready(&mut self, prebuffer_frames: usize) -> bool {
        if !self.primed && self.frames() >= prebuffer_frames {
            self.primed = true;
            self.fill_ema_frames = self.frames() as f32;
        }
        self.primed
    }

    /// Plays `n` frames: `shape` brings each one to its level, `emit` receives it. Nothing is emitted
    /// when muted. Gives how many times the sound ran out, and how many frames were missing.
    pub(crate) fn play(
        &mut self,
        n: usize,
        prebuffer_frames: usize,
        reprime_silence_frames: usize,
        muted: bool,
        mut shape: impl FnMut([f32; CH]) -> [f32; CH],
        mut emit: impl FnMut(usize, [f32; CH]),
    ) -> (u64, u64) {
        let ratio = self.compute_asrc_ratio(self.frames(), prebuffer_frames.max(n));
        let (mut events, mut missing) = (0, 0);
        for i in 0..n {
            if let Some(raw) = self.pop_asrc(ratio) {
                if self.was_underrunning {
                    self.was_underrunning = false;
                    self.recovery_fade_rem = PEER_RECOVERY_FADE_FRAMES;
                    self.recovery_from = self.last;
                }
                self.underrun_frames = 0;
                if muted {
                    self.recovery_fade_rem = 0;
                    self.last = [0.0; CH];
                } else {
                    let shaped = shape(raw);
                    self.last = self.fade_back(shaped);
                }
            } else {
                // The last sound dies away instead of being cut.
                events += u64::from(!self.was_underrunning);
                missing += 1;
                self.was_underrunning = true;
                self.underrun_frames = self.underrun_frames.saturating_add(1);
                self.last = self.last.map(|v| v * 0.992);
            }
            if !muted {
                emit(i, self.last);
            }
        }
        // Only re-arm initial pre-buffer after >= 80 ms true silence (scaled above large ALSA periods)
        // so tiny 1-2 ms clock-jitter underruns or large callbacks never cause voice cutouts.
        if self.underrun_frames >= reprime_silence_frames {
            self.rearm();
        }
        (events, missing)
    }

    /// Sound that comes back after a gap starts from where the gap had faded to.
    #[inline]
    fn fade_back(&mut self, frame: [f32; CH]) -> [f32; CH] {
        if self.recovery_fade_rem == 0 {
            return frame;
        }
        let done = (PEER_RECOVERY_FADE_FRAMES - self.recovery_fade_rem + 1) as f32;
        let t = done / (PEER_RECOVERY_FADE_FRAMES + 1) as f32;
        self.recovery_fade_rem -= 1;
        from_fn(|c| self.recovery_from[c] * (1.0 - t) + frame[c] * t)
    }

    /// Compute proportional micro-ASRC step ratio (`0.996..=1.004`, ±10 ms deadband) to absorb
    /// clock drift between `SyntheticAudioDevice`'s 10 ms software timer and the hardware DAC.
    fn compute_asrc_ratio(&mut self, avail_frames: usize, target_frames: usize) -> f64 {
        let avail = avail_frames as f32;
        if self.fill_ema_frames <= 0.0 {
            self.fill_ema_frames = avail;
        } else {
            self.fill_ema_frames += 0.05 * (avail - self.fill_ema_frames);
        }
        let err = self.fill_ema_frames - target_frames as f32;
        const DEADBAND: f32 = 480.0; // ±10 ms bit-exact passthrough zone
        if err.abs() <= DEADBAND {
            if self.asrc_phase < 0.005 {
                self.asrc_phase = 0.0;
            }
            1.0
        } else {
            let excess = (err - err.signum() * DEADBAND) as f64;
            (1.0 + excess * 0.000_002_5).clamp(0.996, 1.004)
        }
    }

    #[inline]
    fn pop(&mut self) -> Option<[f32; CH]> {
        (self.samples.len() >= CH)
            .then(|| from_fn(|_| self.samples.pop_front().unwrap_or(0) as f32 / 32768.0))
    }

    /// Pull one normalized frame (`-1.0..1.0`) with zero-allocation micro-ASRC.
    /// Bit-exact when `ratio == 1.0` and `asrc_phase == 0.0`, and sample-accurate across
    /// transitions into/out of the deadband (zero duplicated or skipped samples).
    #[inline]
    fn pop_asrc(&mut self, ratio: f64) -> Option<[f32; CH]> {
        if self.samples.len() < CH {
            return None;
        }
        let Some(mut prev) = self.prev.filter(|_| (ratio - 1.0).abs() >= 1e-9 || self.asrc_phase != 0.0)
        else {
            self.asrc_phase = 0.0;
            self.prev = self.pop();
            return self.prev;
        };
        self.asrc_phase += ratio;
        while self.asrc_phase >= 1.0 {
            let Some(frame) = self.pop() else {
                self.asrc_phase = 0.0;
                return None;
            };
            prev = frame;
            self.prev = Some(frame);
            self.asrc_phase -= 1.0;
        }
        if self.asrc_phase <= 1e-9 {
            return Some(prev);
        }
        if self.samples.len() < CH {
            self.asrc_phase = 0.0;
            return Some(prev);
        }
        let phase = self.asrc_phase as f32;
        Some(from_fn(|c| {
            let next = self.samples[c] as f32 / 32768.0;
            prev[c] + (next - prev[c]) * phase
        }))
    }
}
