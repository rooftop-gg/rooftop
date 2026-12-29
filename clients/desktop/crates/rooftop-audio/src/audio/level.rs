//! Measures how loud a sound is, and keeps it from clipping.

use crate::audio::FRAME_SAMPLES;

/// Transparent continuous per-sample mono peak limiter (zero 10 ms frame-boundary gain steps).
/// Smoothly reduces gain above -2.0 dBFS (~1 ms attack, ~80 ms release) and applies a gentle
/// hyperbolic-tangent soft ceiling between 0.86 and 0.92 (-0.7 dBFS) so sudden plosives or
/// studio condenser peaks never hard-clip and never step at 100 Hz.
pub(super) struct MonoSoftLimiter {
    gain: f32,
}

impl Default for MonoSoftLimiter {
    fn default() -> Self {
        Self { gain: 1.0 }
    }
}

impl MonoSoftLimiter {
    const THRESH: f32 = 0.794; // -2.0 dBFS
    const KNEE_START: f32 = 0.85;
    const CEIL: f32 = 0.92; // -0.72 dBFS
    const ATTACK: f32 = 0.025; // ~0.8 ms @ 48 kHz
    const RELEASE: f32 = 0.00026; // ~80 ms @ 48 kHz

    #[inline]
    pub(super) fn process_sample(&mut self, x: f32, hit_flag: &mut bool) -> f32 {
        let a = x.abs();
        let desired = if a > Self::THRESH {
            *hit_flag = true;
            (Self::THRESH / a).min(1.0)
        } else {
            1.0
        };
        let coeff = if desired < self.gain {
            Self::ATTACK
        } else {
            Self::RELEASE
        };
        self.gain += coeff * (desired - self.gain);
        let y = x * self.gain;
        let ay = y.abs();
        if ay > Self::KNEE_START {
            *hit_flag = true;
            let span = Self::CEIL - Self::KNEE_START;
            let excess = (ay - Self::KNEE_START) / span;
            y.signum() * (Self::KNEE_START + span * excess.tanh())
        } else {
            y
        }
    }
}

/// Pure-Rust 2nd-order Butterworth 80 Hz high-pass filter at 48 kHz (`f64` Direct Form II
/// Transposed state). Used when echo cancellation and WebRTC NS are both off so voice keeps full
/// 48 kHz (0-24 kHz) `f32` fidelity instead of being downsampled to 32 kHz inside `webrtc-sys` APM.
pub(super) struct HighPass80Hz {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl HighPass80Hz {
    pub(super) fn new(sample_rate: f64) -> Self {
        let w0 = 2.0 * std::f64::consts::PI * 80.0 / sample_rate;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / std::f64::consts::SQRT_2;
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + cos_w0) * 0.5) / a0,
            b1: (-(1.0 + cos_w0)) / a0,
            b2: ((1.0 + cos_w0) * 0.5) / a0,
            a1: (-2.0 * cos_w0) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    pub(super) fn reset(&mut self) {
        self.z1 = 0.0;
        self.z2 = 0.0;
    }

    pub(super) fn process_in_place(&mut self, buf: &mut [f32]) {
        for s in buf.iter_mut() {
            let x = if s.is_finite() { *s as f64 } else { 0.0 };
            let y = self.b0 * x + self.z1;
            self.z1 = self.b1 * x - self.a1 * y + self.z2;
            self.z2 = self.b2 * x - self.a2 * y;
            *s = y as f32;
        }
    }
}

/// Transparent stereo-linked soft-knee brickwall limiter matching Electron's Web Audio
/// `DynamicsCompressorNode` (-1.5 dBFS threshold, ~1 ms attack, ~80 ms release) so boosted voices
/// and loud multi-speaker bursts stay warm and clip-free.
pub(super) struct SoftLimiter {
    gain: f32,
}

impl Default for SoftLimiter {
    fn default() -> Self {
        Self { gain: 1.0 }
    }
}

impl SoftLimiter {
    #[inline]
    fn soft_knee(x: f32) -> f32 {
        const KNEE_START: f32 = 0.86;
        const CEIL: f32 = 0.96;
        let ax = x.abs();
        if ax > KNEE_START {
            let span = CEIL - KNEE_START;
            let excess = (ax - KNEE_START) / span;
            x.signum() * (KNEE_START + span * excess.tanh())
        } else {
            x
        }
    }

    #[inline]
    pub(super) fn process_stereo(&mut self, l: f32, r: f32) -> (f32, f32) {
        const THRESH: f32 = 0.84; // -1.5 dBFS
        const CEIL: f32 = 0.98;
        const ATTACK: f32 = 0.021; // ~1 ms @ 48 kHz
        const RELEASE: f32 = 0.00026; // ~80 ms @ 48 kHz
        let peak = l.abs().max(r.abs());
        let desired = if peak > THRESH {
            (THRESH / peak).min(1.0)
        } else {
            1.0
        };
        let coeff = if desired < self.gain { ATTACK } else { RELEASE };
        self.gain += coeff * (desired - self.gain);
        let g = self.gain;
        (
            Self::soft_knee(l * g).clamp(-CEIL, CEIL),
            Self::soft_knee(r * g).clamp(-CEIL, CEIL),
        )
    }
}

/// The loudness of a frame in dB, down to -120 dB.
pub(super) fn power_db(frame: &[f32]) -> f32 {
    let energy: f32 = frame.iter().map(|&x| x * x).sum();
    10.0 * (energy / frame.len() as f32 + 1e-12).log10()
}

/// The gain of sample `i` of a 10 ms frame that slides from one level to another.
#[inline]
pub(super) fn sliding_gain(from_db: f32, to_db: f32, i: usize) -> f32 {
    let db = from_db + (to_db - from_db) * (i as f32 * (1.0 / FRAME_SAMPLES as f32));
    10.0f32.powf(db / 20.0)
}

/// A sample inside [-1, 1], silence when a driver gives something that is not a number.
#[inline]
pub(super) fn sane(s: f32) -> f32 {
    if s.is_finite() { s.clamp(-1.0, 1.0) } else { 0.0 }
}

pub(super) fn frame_rms(frame: &[f32]) -> f32 {
    if frame.is_empty() {
        return 0.0;
    }
    let sum_sq: f32 = frame.iter().map(|&x| x * x).sum();
    (sum_sq / frame.len() as f32).sqrt()
}

pub(super) fn rms_to_db(rms: f32) -> f32 {
    if rms > 1e-5 {
        20.0 * rms.log10()
    } else {
        -100.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use livekit::webrtc::native::apm::AudioProcessingModule;

    use crate::audio::{CHANNELS, SAMPLE_RATE, resample::WebRtcResampler};

    #[test]
    fn soft_limiter_and_webrtc_resampler_stay_clean() {
        let mut lim = SoftLimiter::default();
        // Below -1.5 dBFS threshold: unity gain untouched.
        let (l0, r0) = lim.process_stereo(0.25, -0.30);
        assert!((l0 - 0.25).abs() < 1e-5 && (r0 + 0.30).abs() < 1e-5);
        // Loud 2.0x peak: smoothly attenuated <= 0.98 without NaN.
        let mut last_l = 0.0f32;
        for _ in 0..240 {
            let (l, r) = lim.process_stereo(2.0, -1.8);
            assert!(l.is_finite() && r.is_finite() && l.abs() <= 0.98 && r.abs() <= 0.98);
            last_l = l;
        }
        assert!(last_l <= 0.90, "soft limiter should settle near -1.5 dBFS (got {last_l})");

        // WebRTC sinc resampler 44.1 kHz -> 48 kHz produces exact 480-sample 10 ms output blocks.
        let mut rs = WebRtcResampler::new(44_100, SAMPLE_RATE, 1);
        let mut src = vec![0i16; 441 * 4];
        for (i, s) in src.iter_mut().enumerate() {
            *s = ((2.0 * std::f32::consts::PI * 440.0 * i as f32 / 44_100.0).sin() * 12_000.0) as i16;
        }
        let mut dst = Vec::new();
        rs.process_i16(&src, &mut dst);
        assert_eq!(dst.len(), FRAME_SAMPLES * 4);
        assert!(dst.iter().any(|&s| s.abs() > 5000));
    }

    #[test]
    fn highpass_48khz_preserves_fullband_19khz_while_apm_32khz_status_is_measured() {
        // Pure-Rust 48 kHz 80 Hz Butterworth HPF (used when AEC & WebRTC NS are off) must pass
        // 19 kHz at unity gain while cutting 30 Hz rumble.
        let mut hpf = HighPass80Hz::new(SAMPLE_RATE as f64);
        let mut hi = [0.0f32; FRAME_SAMPLES];
        let mut lo = [0.0f32; FRAME_SAMPLES];
        for f in 0..10usize {
            let base = f * FRAME_SAMPLES;
            for i in 0..FRAME_SAMPLES {
                let t = (base + i) as f32 / SAMPLE_RATE as f32;
                hi[i] = (2.0 * std::f32::consts::PI * 19_000.0 * t).sin() * 0.5;
                lo[i] = (2.0 * std::f32::consts::PI * 30.0 * t).sin() * 0.5;
            }
            hpf.process_in_place(&mut hi);
        }
        let hi_rms = frame_rms(&hi);
        assert!(
            hi_rms > 0.34,
            "48 kHz Butterworth HPF must preserve 19 kHz full-band spectrum (rms={hi_rms:.4})"
        );
        let mut hpf_lo = HighPass80Hz::new(SAMPLE_RATE as f64);
        for f in 0..20usize {
            let base = f * FRAME_SAMPLES;
            for i in 0..FRAME_SAMPLES {
                let t = (base + i) as f32 / SAMPLE_RATE as f32;
                lo[i] = (2.0 * std::f32::consts::PI * 30.0 * t).sin() * 0.5;
            }
            hpf_lo.process_in_place(&mut lo);
        }
        let lo_rms = frame_rms(&lo);
        assert!(
            lo_rms < 0.08,
            "80 Hz Butterworth HPF must strongly attenuate 30 Hz rumble (rms={lo_rms:.4})"
        );

        // Empirical measurement of webrtc-sys APM internal rate on 19 kHz tone:
        let mut apm = AudioProcessingModule::new(true, false, true, false);
        let mut apm_hi = [0i16; FRAME_SAMPLES];
        for f in 0..10usize {
            let base = f * FRAME_SAMPLES;
            for i in 0..FRAME_SAMPLES {
                let t = (base + i) as f32 / SAMPLE_RATE as f32;
                apm_hi[i] = ((2.0 * std::f32::consts::PI * 19_000.0 * t).sin() * 16_000.0) as i16;
            }
            let _ = apm.process_stream(&mut apm_hi, SAMPLE_RATE as i32, CHANNELS as i32);
        }
        let apm_19k_rms = (apm_hi
            .iter()
            .map(|&s| (s as f64 / 32768.0).powi(2))
            .sum::<f64>()
            / FRAME_SAMPLES as f64)
            .sqrt();
        eprintln!(
            "[probe] 19 kHz tone RMS: HighPass80Hz={hi_rms:.4} vs webrtc-sys APM={apm_19k_rms:.5}"
        );
    }
}
