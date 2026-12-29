//! Brings quiet and loud friends to the same level.

use crate::audio::FRAME_SAMPLES;

/// Zero-allocation per-peer incoming voice RX auto-leveler.
/// Tracks active speech RMS over 10 ms frames above `-45 dBFS`, smoothly converging toward
/// `-18 dBFS` (`0.125`) with slow attack (~300 ms) and slow release (~1.2 s) so it never
/// pumps between syllables or amplifies background noise. Applied BEFORE the user's manual
/// per-peer volume slider (`0..200%`).
pub(crate) struct PeerRxLeveler {
    speech_rms: f32,
    target_gain: f32,
    current_gain: f32,
    frame_sq_sum: f64,
    frame_samples: usize,
}

impl Default for PeerRxLeveler {
    fn default() -> Self {
        Self {
            speech_rms: Self::TARGET_RMS,
            target_gain: 1.0,
            current_gain: 1.0,
            frame_sq_sum: 0.0,
            frame_samples: 0,
        }
    }
}

impl PeerRxLeveler {
    const TARGET_RMS: f32 = 0.125; // -18 dBFS
    const ACTIVE_THRESH: f32 = 0.0056234; // -45 dBFS
    const MIN_GAIN: f32 = 0.35; // ~-9.1 dB
    const MAX_GAIN: f32 = 2.4; // ~+7.6 dB
    /// 1 - exp(-0.010 / 0.300): ~300 ms attack per 10 ms active speech frame.
    const ATTACK_ALPHA: f32 = 0.03278;
    /// 1 - exp(-0.010 / 1.200): ~1.2 s release per 10 ms active speech frame.
    const RELEASE_ALPHA: f32 = 0.00830;
    /// ~20 ms per-sample gain interpolation at 48 kHz (zero 100 Hz frame-boundary steps).
    const GAIN_SMOOTH: f32 = 1.0 / 960.0;

    #[inline]
    pub(crate) fn process_sample(&mut self, raw_s: f32) -> f32 {
        let s = if raw_s.is_finite() { raw_s } else { 0.0 };
        self.frame_sq_sum += (s as f64) * (s as f64);
        self.frame_samples += 1;
        if self.frame_samples >= FRAME_SAMPLES {
            let rms = (self.frame_sq_sum / self.frame_samples as f64).sqrt() as f32;
            self.frame_sq_sum = 0.0;
            self.frame_samples = 0;
            if rms >= Self::ACTIVE_THRESH {
                let alpha = if rms > self.speech_rms {
                    Self::ATTACK_ALPHA
                } else {
                    Self::RELEASE_ALPHA
                };
                self.speech_rms += alpha * (rms - self.speech_rms);
                self.target_gain = (Self::TARGET_RMS / self.speech_rms.max(1e-6))
                    .clamp(Self::MIN_GAIN, Self::MAX_GAIN);
            }
        }
        self.current_gain += Self::GAIN_SMOOTH * (self.target_gain - self.current_gain);
        s * self.current_gain
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        audio::{SAMPLE_RATE, shared::{AudioShared, mix::OutputScratch}},
        recorder::CallRecorder, sounds::SoundPlayer,
    };
    use rooftop_core::store::ListenPrefs;

    #[test]
    fn peer_rx_leveler_converges_quiet_and_loud_peers_honors_manual_volume_and_ignores_noise() {
        let make_sine = |rms_db: f32, frames: usize, phase_offset: usize| -> Vec<i16> {
            let target_rms = 10.0f32.powf(rms_db / 20.0);
            let peak = (target_rms * std::f32::consts::SQRT_2).min(0.99);
            (0..frames)
                .map(|i| {
                    let t = (phase_offset + i) as f32 / SAMPLE_RATE as f32;
                    ((std::f32::consts::TAU * 320.0 * t).sin() * peak * 32767.0).round() as i16
                })
                .collect()
        };
        let block_rms = |buf: &[f32]| -> f32 {
            let sum_sq: f64 = buf.iter().map(|&s| (s as f64) * (s as f64)).sum();
            (sum_sq / buf.len().max(1) as f64).sqrt() as f32
        };

        let run_peer = |peer_id: &str, rms_db: f32, manual_vol: f32, seconds: usize| -> f32 {
            let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
            shared.set_peer_listen(
                peer_id,
                ListenPrefs {
                    volume: manual_vol,
                    muted: false,
                    screen_volume: 1.0,
                    screen_muted: false,
                },
            );
            let mut scratch = OutputScratch::default();
            let cb = FRAME_SAMPLES * 2; // 20 ms
            let mut l = vec![0.0f32; cb];
            let mut r = vec![0.0f32; cb];
            shared.pull_mixed_block(&mut l, &mut r, &mut scratch);

            // Prime prebuffer.
            let mut phase = 0usize;
            for _ in 0..5 {
                let f = make_sine(rms_db, FRAME_SAMPLES, phase);
                phase += FRAME_SAMPLES;
                shared.push_remote_pcm(peer_id, &f, SAMPLE_RATE, 1, false);
            }
            let total_blocks = (seconds * SAMPLE_RATE as usize) / cb;
            let mut last_rms = 0.0f32;
            for _ in 0..total_blocks {
                for _ in 0..2 {
                    let f = make_sine(rms_db, FRAME_SAMPLES, phase);
                    phase += FRAME_SAMPLES;
                    shared.push_remote_pcm(peer_id, &f, SAMPLE_RATE, 1, false);
                }
                shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
                last_rms = block_rms(&l);
            }
            last_rms
        };

        // 1. Quiet peer (-32 dBFS) and loud peer (-8 dBFS): 24 dB input gap narrows dramatically
        //    with bounded gain [0.35, 2.4] targeting -18 dBFS (0.125).
        let quiet_in = 10.0f32.powf(-32.0 / 20.0); // ~0.0251
        let loud_in = 10.0f32.powf(-8.0 / 20.0); // ~0.3981
        let quiet_out = run_peer("quiet", -32.0, 1.0, 4);
        let loud_out = run_peer("loud", -8.0, 1.0, 4);
        assert!(
            quiet_out > quiet_in * 2.1 && quiet_out <= quiet_in * 2.5,
            "quiet -32 dBFS peer must be boosted cleanly toward max 2.4x (in={quiet_in:.4}, out={quiet_out:.4})"
        );
        assert!(
            loud_out < loud_in * 0.42 && loud_out >= loud_in * 0.33,
            "loud -8 dBFS peer must be tamed cleanly toward min 0.35x (in={loud_in:.4}, out={loud_out:.4})"
        );
        let gap_db = 20.0 * (loud_out / quiet_out).log10();
        assert!(
            gap_db < 9.0,
            "24 dB input loudness gap between -32 dBFS and -8 dBFS peers must shrink below 9 dB (got {gap_db:.2} dB)"
        );

        // 2. Moderate quiet (-24 dBFS) vs loud (-11 dBFS) converge right onto -18 dBFS (0.125).
        let mod_quiet_out = run_peer("mod_q", -24.0, 1.0, 4);
        let mod_loud_out = run_peer("mod_l", -11.0, 1.0, 4);
        assert!(
            (mod_quiet_out - 0.125).abs() < 0.02 && (mod_loud_out - 0.125).abs() < 0.02,
            "moderate quiet ({mod_quiet_out:.4}) and loud ({mod_loud_out:.4}) peers must converge to ~-18 dBFS (0.125)"
        );

        // 3. Manual per-peer volume slider (0..200%) is applied AFTER auto-leveler and honored proportionally.
        let half_vol_out = run_peer("loud_half", -8.0, 0.5, 4);
        let boost_vol_out = run_peer("loud_boost", -8.0, 1.6, 4);
        assert!(
            ((half_vol_out / loud_out) - 0.5).abs() < 0.04,
            "manual 50% volume must halve leveled output (ratio={:.3})",
            half_vol_out / loud_out
        );
        assert!(
            ((boost_vol_out / loud_out) - 1.6).abs() < 0.06,
            "manual 160% volume must boost leveled output proportionally (ratio={:.3})",
            boost_vol_out / loud_out
        );

        // 4. Background noise below -45 dBFS must NEVER be amplified, and syllable pauses must not pump.
        let noise_in = 10.0f32.powf(-52.0 / 20.0); // ~0.0025 < -45 dBFS
        let noise_out = run_peer("noise", -52.0, 1.0, 3);
        assert!(
            (noise_out - noise_in).abs() < 0.0005,
            "background noise below -45 dBFS must stay at unity gain (in={noise_in:.5}, out={noise_out:.5})"
        );

        let mut lev = PeerRxLeveler::default();
        // Train on 1.5 s of loud -8 dBFS speech so gain drops toward 0.35.
        for i in 0..(SAMPLE_RATE as usize * 3 / 2) {
            let t = i as f32 / SAMPLE_RATE as f32;
            let s = (std::f32::consts::TAU * 300.0 * t).sin() * 0.56;
            let _ = lev.process_sample(s);
        }
        let gain_before_pause = lev.target_gain;
        assert!(gain_before_pause < 0.42);
        // 500 ms syllable pause of -55 dBFS background hiss: target_gain must hold steady (zero pumping).
        for i in 0..(SAMPLE_RATE as usize / 2) {
            let t = i as f32 / SAMPLE_RATE as f32;
            let s = (std::f32::consts::TAU * 120.0 * t).sin() * 0.002;
            let _ = lev.process_sample(s);
        }
        assert!(
            (lev.target_gain - gain_before_pause).abs() < 1e-5,
            "leveler must hold gain steady during syllable pauses without pumping"
        );

        // 5. Multiple loud peers + loud Soundbox clip simultaneously must stay clip-free via SoftLimiter.
        let sounds = SoundPlayer::new();
        let shared = AudioShared::new(false, sounds.clone(), CallRecorder::new(false, 30));
        let mut scratch = OutputScratch::default();
        let cb = FRAME_SAMPLES * 2;
        let mut l = vec![0.0f32; cb];
        let mut r = vec![0.0f32; cb];
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
        let loud_pcm = make_sine(-3.0, FRAME_SAMPLES * 6, 0);
        for peer in ["p1", "p2", "p3", "p4"] {
            shared.push_remote_pcm(peer, &loud_pcm, SAMPLE_RATE, 1, false);
        }
        sounds.play_soundbox_pcm(&loud_pcm, 1.0);
        shared.pull_mixed_block(&mut l, &mut r, &mut scratch);
        let max_out = l
            .iter()
            .chain(r.iter())
            .map(|s| s.abs())
            .fold(0.0f32, f32::max);
        assert!(
            max_out <= 0.98 && l.iter().chain(r.iter()).all(|s| s.is_finite()),
            "multi-speaker + soundbox mix must never clip or NaN (max_out={max_out:.4})"
        );
    }
}
