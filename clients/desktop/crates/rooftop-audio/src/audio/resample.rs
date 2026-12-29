//! Changes the sample rate of a sound to the 48 kHz everything here works at.

use livekit::webrtc::native::audio_resampler::AudioResampler;

/// High-quality anti-aliasing audio resampler backed by Google WebRTC's native `PushResampler`
/// (sinc/polyphase, processing exact 10 ms blocks), with automatic fallback to `StatefulResampler`
/// only for exotic sample rates not divisible by 100 Hz.
pub struct WebRtcResampler {
    pub(super) src_rate: u32,
    dst_rate: u32,
    channels: u32,
    webrtc: Option<AudioResampler>,
    in_buf: Vec<i16>,
    fallback_l: StatefulResampler,
    fallback_r: StatefulResampler,
}

impl WebRtcResampler {
    pub fn new(src_rate: u32, dst_rate: u32, channels: u32) -> Self {
        let ch = channels.clamp(1, 2);
        let can_use_webrtc = src_rate != dst_rate
            && (8_000..=192_000).contains(&src_rate)
            && (8_000..=192_000).contains(&dst_rate)
            && src_rate % 100 == 0
            && dst_rate % 100 == 0;
        let block_samples = ((src_rate / 100) * ch) as usize;
        Self {
            src_rate: src_rate.max(1),
            dst_rate: dst_rate.max(1),
            channels: ch,
            webrtc: if can_use_webrtc {
                Some(AudioResampler::default())
            } else {
                None
            },
            in_buf: Vec::with_capacity(block_samples * 4),
            fallback_l: StatefulResampler::new(src_rate, dst_rate),
            fallback_r: StatefulResampler::new(src_rate, dst_rate),
        }
    }

    /// Resample interleaved `i16` (`self.channels` channels) into `out` (`dst_rate`, same channels).
    pub(super) fn process_i16(&mut self, input: &[i16], out: &mut Vec<i16>) {
        if input.is_empty() {
            return;
        }
        if self.src_rate == self.dst_rate {
            out.extend_from_slice(input);
            return;
        }
        if let Some(ref mut rs) = self.webrtc {
            let spc = self.src_rate / 100;
            let block_len = (spc * self.channels) as usize;
            self.in_buf.extend_from_slice(input);
            let mut consumed = 0usize;
            while self.in_buf.len() - consumed >= block_len {
                let chunk = &self.in_buf[consumed..consumed + block_len];
                let res = rs.remix_and_resample(
                    chunk,
                    spc,
                    self.channels,
                    self.src_rate,
                    self.channels,
                    self.dst_rate,
                );
                out.extend_from_slice(res);
                consumed += block_len;
            }
            if consumed > 0 {
                self.in_buf.drain(..consumed);
            }
            return;
        }
        let ch = self.channels as usize;
        if ch == 1 {
            let f_in: Vec<f32> = input.iter().map(|&s| s as f32 / 32768.0).collect();
            for s in self.fallback_l.process(&f_in) {
                out.push((s.clamp(-1.0, 1.0) * 32767.0) as i16);
            }
        } else {
            let n = input.len() / 2;
            let mut l = Vec::with_capacity(n);
            let mut r = Vec::with_capacity(n);
            for pair in input.chunks_exact(2) {
                l.push(pair[0] as f32 / 32768.0);
                r.push(pair[1] as f32 / 32768.0);
            }
            let lo = self.fallback_l.process(&l);
            let ro = self.fallback_r.process(&r);
            for (&lv, &rv) in lo.iter().zip(ro.iter()) {
                out.push((lv.clamp(-1.0, 1.0) * 32767.0) as i16);
                out.push((rv.clamp(-1.0, 1.0) * 32767.0) as i16);
            }
        }
    }

    /// Resample mono `f32` into `f32` at `dst_rate` using WebRTC's sinc anti-aliasing filter.
    pub fn process_mono_f32(&mut self, input: &[f32], tmp_i16: &mut Vec<i16>, out_i16: &mut Vec<i16>, out_f32: &mut Vec<f32>) {
        out_f32.clear();
        if input.is_empty() {
            return;
        }
        if self.src_rate == self.dst_rate {
            out_f32.extend_from_slice(input);
            return;
        }
        tmp_i16.clear();
        tmp_i16.reserve(input.len());
        for &s in input {
            let v = if s.is_finite() { s.clamp(-1.0, 1.0) } else { 0.0 };
            tmp_i16.push((v * 32767.0) as i16);
        }
        out_i16.clear();
        self.process_i16(tmp_i16, out_i16);
        out_f32.reserve(out_i16.len());
        for &s in out_i16.iter() {
            out_f32.push(s as f32 / 32768.0);
        }
    }
}

/// Continuous stateful linear resampler preserving fractional phase & boundary sample across callbacks.
pub(super) struct StatefulResampler {
    src_rate: u32,
    dst_rate: u32,
    phase: f64,
    last_sample: f32,
    has_last: bool,
}

impl StatefulResampler {
    pub(super) fn new(src_rate: u32, dst_rate: u32) -> Self {
        Self {
            src_rate: src_rate.max(1),
            dst_rate: dst_rate.max(1),
            phase: 0.0,
            last_sample: 0.0,
            has_last: false,
        }
    }

    pub(super) fn process(&mut self, input: &[f32]) -> Vec<f32> {
        if input.is_empty() {
            return Vec::new();
        }
        if self.src_rate == self.dst_rate {
            self.last_sample = *input.last().unwrap_or(&0.0);
            self.has_last = true;
            return input.to_vec();
        }
        let step = self.src_rate as f64 / self.dst_rate as f64;
        let est = ((input.len() as f64 / step).ceil() as usize).saturating_add(2);
        let mut out = Vec::with_capacity(est);
        let prev = if self.has_last { self.last_sample } else { input[0] };
        let n = input.len();
        while self.phase < n as f64 {
            let idx = (self.phase.floor() as usize).min(n - 1);
            let frac = (self.phase - idx as f64) as f32;
            let s0 = if idx == 0 { prev } else { input[idx - 1] };
            let s1 = input[idx];
            out.push(s0 + (s1 - s0) * frac);
            self.phase += step;
        }
        self.phase -= n as f64;
        self.last_sample = input[n - 1];
        self.has_last = true;
        out
    }
}
