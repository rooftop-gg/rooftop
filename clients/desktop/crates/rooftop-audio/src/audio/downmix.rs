//! Turns what a microphone gives on several channels into one voice.

/// Smart multi-channel microphone downmixer: preserves full 0 dB level when a mono XLR/USB mic is
/// plugged into a single channel of a 2+ channel audio interface (Focusrite, GoXLR, Audient) instead
/// of dividing by channel count and losing -6 dB, while smoothly crossfading with hysteresis so
/// dual-channel interfaces near the threshold never jump 6 dB on a single sample.
pub struct SmartMicDownmixer {
    channels: usize,
    ch_env: Vec<f32>,
    single_mode: bool,
    single_blend: f32,
    active_ch: usize,
}

impl SmartMicDownmixer {
    pub fn new(channels: usize) -> Self {
        let ch = channels.max(1);
        Self {
            channels: ch,
            ch_env: vec![0.0; ch],
            single_mode: false,
            single_blend: 0.0,
            active_ch: 0,
        }
    }

    pub fn downmix_f32(&mut self, interleaved: &[f32], out: &mut Vec<f32>) {
        out.clear();
        let ch = self.channels;
        if ch == 1 {
            out.extend_from_slice(interleaved);
            return;
        }
        let n_frames = interleaved.len() / ch;
        if n_frames == 0 {
            return;
        }
        // Update slow per-channel RMS envelope on this block.
        for c in 0..ch {
            let mut sum_sq = 0.0f32;
            for f in 0..n_frames {
                let v = interleaved[f * ch + c];
                if v.is_finite() {
                    sum_sq += v * v;
                }
            }
            let rms = (sum_sq / n_frames as f32).sqrt();
            let alpha = if rms > self.ch_env[c] { 0.25 } else { 0.02 };
            self.ch_env[c] += alpha * (rms - self.ch_env[c]);
        }
        let (best_ch, best_env) = self
            .ch_env
            .iter()
            .copied()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap_or((0, 0.0));
        let second_env = self
            .ch_env
            .iter()
            .copied()
            .enumerate()
            .filter(|(i, _)| *i != best_ch)
            .map(|(_, v)| v)
            .fold(0.0f32, f32::max);
        // Hysteresis prevents mode chatter when a secondary channel sits near 12% of primary.
        if self.single_mode {
            if best_env <= 1e-4 || second_env > best_env * 0.18 {
                self.single_mode = false;
            } else {
                self.active_ch = best_ch;
            }
        } else if best_env > 1e-4 && second_env < best_env * 0.10 {
            self.single_mode = true;
            self.active_ch = best_ch;
        }
        let target_blend = if self.single_mode { 1.0f32 } else { 0.0f32 };
        // Smooth ~20 ms crossfade at 48 kHz (960 samples).
        const BLEND_STEP: f32 = 1.0 / 960.0;
        let inv = 1.0 / ch as f32;
        out.reserve(n_frames);
        for frame in interleaved.chunks_exact(ch) {
            if self.single_blend < target_blend {
                self.single_blend = (self.single_blend + BLEND_STEP).min(target_blend);
            } else if self.single_blend > target_blend {
                self.single_blend = (self.single_blend - BLEND_STEP).max(target_blend);
            }
            let avg: f32 = frame.iter().copied().sum::<f32>() * inv;
            let solo = frame[self.active_ch];
            out.push(avg + (solo - avg) * self.single_blend);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::audio::{FRAME_SAMPLES, resample::StatefulResampler};

    #[test]
    fn smart_downmix_preserves_single_channel_xlr_and_averages_stereo() {
        let mut dm = SmartMicDownmixer::new(2);
        let mut out = Vec::new();
        // Mono XLR mic plugged into channel 0, channel 1 dead silent -> must keep full 0 dB gain (0.5, not 0.25!).
        let mut xlr = Vec::with_capacity(FRAME_SAMPLES * 2);
        for _ in 0..FRAME_SAMPLES {
            xlr.push(0.5);
            xlr.push(0.0);
        }
        for _ in 0..10 {
            dm.downmix_f32(&xlr, &mut out);
        }
        assert!(
            (out[0] - 0.5).abs() < 1e-4,
            "single-channel XLR mic must keep full 0 dB amplitude (got {})",
            out[0]
        );

        // True stereo signal on both channels -> must average cleanly.
        let mut dm2 = SmartMicDownmixer::new(2);
        let mut stereo = Vec::with_capacity(FRAME_SAMPLES * 2);
        for _ in 0..FRAME_SAMPLES {
            stereo.push(0.4);
            stereo.push(0.2);
        }
        for _ in 0..10 {
            dm2.downmix_f32(&stereo, &mut out);
        }
        assert!(
            (out[0] - 0.3).abs() < 1e-4,
            "dual-channel mic should average cleanly (got {})",
            out[0]
        );
    }

    #[test]
    fn smart_downmixer_crossfades_smoothly_and_stateful_resampler_has_no_boundary_hold() {
        // 1. SmartMicDownmixer smooth transition (no 6 dB single-sample jump).
        let mut dm = SmartMicDownmixer::new(2);
        let mut out = Vec::new();
        // Start with single channel active for 1500 frames so blend reaches 1.0.
        let mut single = Vec::with_capacity(480 * 2);
        for _ in 0..480 {
            single.push(0.5f32);
            single.push(0.0f32);
        }
        for _ in 0..4 {
            dm.downmix_f32(&single, &mut out);
        }
        let before = *out.last().unwrap();
        // Now second channel becomes active at 0.30 (exceeds 0.18 hysteresis exit).
        let mut dual = Vec::with_capacity(480 * 2);
        for _ in 0..480 {
            dual.push(0.5f32);
            dual.push(0.3f32);
        }
        dm.downmix_f32(&dual, &mut out);
        let jump = (out[0] - before).abs();
        assert!(
            jump < 0.01,
            "SmartMicDownmixer must crossfade smoothly instead of jumping abruptly (jump={jump:.4})"
        );

        // 2. StatefulResampler across block boundaries on a linear ramp.
        let mut rs = StatefulResampler::new(22_050, 48_000);
        let b1: Vec<f32> = (0..100).map(|i| i as f32 / 200.0).collect();
        let b2: Vec<f32> = (100..200).map(|i| i as f32 / 200.0).collect();
        let o1 = rs.process(&b1);
        let o2 = rs.process(&b2);
        let boundary_step = (o2[0] - *o1.last().unwrap()).abs();
        assert!(
            boundary_step < 0.01,
            "StatefulResampler must interpolate continuously across block boundaries (step={boundary_step:.5})"
        );
    }
}
