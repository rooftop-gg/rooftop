//! Removes the noise around a voice with DeepFilterNet3, and gives up when the computer is too slow.

use std::time::{Duration, Instant};

use crate::audio::{FRAME_SAMPLES, level::sane};

/// Default DeepFilterNet3 total pause suppression (70 dB = 25 dB warm neural speech + 45 dB smooth
/// PauseGate so mechanical keyboard transients stay completely inaudible without harsh cliff artifacts).
pub(crate) const DFN3_ATTENUATION_LIM_DB: f32 = 70.0;
/// Constant gentle DeepFilterNet3 attenuation limit matching Electron (`speechAttenuationDb = 25`):
/// keeps consonants and voice timbre warm and natural with zero metallic gating artifacts, while
/// `AiPauseGate` handles extra pause suppression between two sentences.
pub(super) const DFN3_SPEECH_MAX_ATTEN_DB: f32 = 25.0;

const _: () = assert!(dfn3_rs::FRAME_SIZE == FRAME_SAMPLES);

/// Real-time 48 kHz DeepFilterNet3 neural denoiser running at a constant warm speech attenuation
/// limit (`<= 25 dB`, `@workadventure/noise-suppression` `speechAttenuationDb = 25`)
/// with official `libDF` LSNR thresholds `(-15, 35, 35)`, plus a windowed CPU load monitor
/// (matching Electron's `LoadMonitor`: 100-frame = 1 s windows, handing off cleanly to WebRTC NS
/// if 2 consecutive windows exceed 65% real-time load or sustain `>= 20` slow frames) and periodic
/// diagnostic timing telemetry.
pub(super) struct MicDenoiser {
    pub(super) dfn3: Option<Box<dfn3_rs::Denoiser>>,
    df_out: [f32; FRAME_SAMPLES],
    pub(super) overloaded: bool,
    window_frames: u32,
    window_busy_us: u64,
    window_slow_frames: u32,
    window_max_us: u64,
    overloaded_windows: u8,
    telemetry_windows: u32,
    telemetry_busy_us: u64,
    telemetry_max_us: u64,
    telemetry_slow_frames: u32,
    active: bool,
    pub(super) last_atten_db: f32,
}

impl MicDenoiser {
    const WINDOW_FRAMES: u32 = 100; // 1.0 s @ 10 ms/frame
    const MAX_WINDOW_AVG_US: u64 = 6_500; // 65% of 10 ms real-time budget
    const SLOW_FRAME_US: u64 = 8_000; // 8.0 ms single-frame spike
    const SLOW_FRAMES_PER_WINDOW: u32 = 20;

    pub(super) fn new() -> Self {
        let mut dfn3 = Box::new(dfn3_rs::Denoiser::new());
        // Pre-warm all DeepFilterNet3 neural stages outside the real-time audio loop so the first
        // real speech frame never causes a cold-cache latency spike.
        dfn3.set_thresholds(-100.0, 100.0, 100.0);
        let warm_in = [1e-4_f32; FRAME_SAMPLES];
        let mut warm_out = [0.0_f32; FRAME_SAMPLES];
        for _ in 0..4 {
            dfn3.process(&warm_in, &mut warm_out);
        }
        dfn3.reset();
        // Match official libDF / Electron `df_bg.wasm` defaults (`-15, 35, 35`) instead of
        // dfn3_rs's stricter `-10 dB` floor, which hard-zeroed soft speech syllables and headset mics.
        dfn3.set_thresholds(-15.0, 35.0, 35.0);
        dfn3.set_attenuation_limit(DFN3_SPEECH_MAX_ATTEN_DB);
        Self {
            dfn3: Some(dfn3),
            df_out: [0.0; FRAME_SAMPLES],
            overloaded: false,
            window_frames: 0,
            window_busy_us: 0,
            window_slow_frames: 0,
            window_max_us: 0,
            overloaded_windows: 0,
            telemetry_windows: 0,
            telemetry_busy_us: 0,
            telemetry_max_us: 0,
            telemetry_slow_frames: 0,
            active: false,
            last_atten_db: DFN3_SPEECH_MAX_ATTEN_DB,
        }
    }

    pub(super) fn reset(&mut self) {
        if let Some(dfn3) = self.dfn3.as_mut() {
            dfn3.reset();
            dfn3.set_attenuation_limit(self.last_atten_db);
        }
        self.window_frames = 0;
        self.window_busy_us = 0;
        self.window_slow_frames = 0;
        self.window_max_us = 0;
        self.active = false;
    }

    pub(super) fn can_run_ai(&self) -> bool {
        !self.overloaded && self.dfn3.is_some()
    }

    pub(super) fn delay_frames(&self, use_ai: bool) -> u8 {
        if use_ai && self.can_run_ai() {
            (dfn3_rs::ALGORITHM_DELAY / FRAME_SAMPLES) as u8
        } else {
            0
        }
    }

    /// Record one frame's CPU time (microseconds) into the windowed load monitor.
    /// Returns `true` if two consecutive 1 s windows exceeded real-time budget.
    fn record_load_us(&mut self, elapsed_us: u64, enforce_limit: bool) -> bool {
        let slow_us = if cfg!(debug_assertions) && enforce_limit {
            80_000
        } else {
            Self::SLOW_FRAME_US
        };
        let avg_limit_us = if cfg!(debug_assertions) && enforce_limit {
            65_000
        } else {
            Self::MAX_WINDOW_AVG_US
        };
        self.window_frames += 1;
        self.window_busy_us += elapsed_us;
        if elapsed_us > self.window_max_us {
            self.window_max_us = elapsed_us;
        }
        if elapsed_us > slow_us {
            self.window_slow_frames += 1;
        }
        if self.window_frames < Self::WINDOW_FRAMES {
            return false;
        }
        let avg_us = self.window_busy_us / self.window_frames as u64;
        let slow = self.window_slow_frames;
        let max_us = self.window_max_us;
        self.telemetry_windows += 1;
        self.telemetry_busy_us += self.window_busy_us;
        self.telemetry_slow_frames += slow;
        if max_us > self.telemetry_max_us {
            self.telemetry_max_us = max_us;
        }
        self.window_frames = 0;
        self.window_busy_us = 0;
        self.window_slow_frames = 0;
        self.window_max_us = 0;

        if self.telemetry_windows >= 30 {
            let total_frames = self.telemetry_windows as u64 * Self::WINDOW_FRAMES as u64;
            let avg_ms = (self.telemetry_busy_us as f64 / total_frames as f64) / 1000.0;
            let max_ms = self.telemetry_max_us as f64 / 1000.0;
            rooftop_core::diag::log(format!(
                "dfn3 health 30s avg={avg_ms:.2}ms max={max_ms:.2}ms slow_frames={} simd={}",
                self.telemetry_slow_frames,
                rooftop_core::diag::dfn3_simd_label()
            ));
            self.telemetry_windows = 0;
            self.telemetry_busy_us = 0;
            self.telemetry_max_us = 0;
            self.telemetry_slow_frames = 0;
        }

        if avg_us > avg_limit_us || slow >= Self::SLOW_FRAMES_PER_WINDOW {
            self.overloaded_windows = self.overloaded_windows.saturating_add(1);
            if self.overloaded_windows >= 2 {
                self.overloaded = true;
                rooftop_core::diag::log(format!(
                    "DeepFilterNet3 sustained CPU overload (avg={:.2}ms max={:.2}ms slow={slow}/100 simd={}), handing off to WebRTC NS",
                    avg_us as f64 / 1000.0,
                    max_us as f64 / 1000.0,
                    rooftop_core::diag::dfn3_simd_label()
                ));
                return true;
            }
        } else {
            self.overloaded_windows = 0;
        }
        false
    }

    pub(super) fn process_f32(
        &mut self,
        work: &[f32; FRAME_SAMPLES],
        run_ai: bool,
        atten_lim_db: f32,
        out: &mut [f32; FRAME_SAMPLES],
    ) -> (u32, f32) {
        let clean_in = work.map(sane);

        if run_ai && self.can_run_ai() {
            if let Some(dfn3) = self.dfn3.as_mut() {
                let target_atten = atten_lim_db.clamp(15.0, 100.0);
                if !self.active {
                    dfn3.reset();
                    dfn3.set_attenuation_limit(target_atten);
                    self.last_atten_db = target_atten;
                    self.active = true;
                } else if (self.last_atten_db - target_atten).abs() >= 0.5 {
                    dfn3.set_attenuation_limit_smooth(
                        target_atten,
                        Duration::from_millis(20),
                    );
                    self.last_atten_db = target_atten;
                }
                let t0 = Instant::now();
                let lsnr = dfn3.process(&clean_in, &mut self.df_out);
                let elapsed_us = t0.elapsed().as_micros() as u64;
                let tripped = self.record_load_us(elapsed_us, true);
                if tripped {
                    self.dfn3 = None;
                }
                *out = self.df_out.map(sane);
                let clean_lsnr = if lsnr.is_finite() { lsnr } else { -15.0 };
                let vad_pct = (((clean_lsnr + 15.0) / 35.0).clamp(0.0, 1.0) * 100.0).round() as u32;
                return (vad_pct, clean_lsnr);
            }
        }

        self.active = false;
        out.copy_from_slice(&clean_in);
        (0, -15.0)
    }

    #[cfg(test)]
    pub(crate) fn process(
        &mut self,
        work: &[f32; FRAME_SAMPLES],
        use_ai: bool,
        pcm_out: &mut [i16],
    ) -> u32 {
        let mut out = [0.0f32; FRAME_SAMPLES];
        let (vad, _) = self.process_f32(work, use_ai, DFN3_SPEECH_MAX_ATTEN_DB, &mut out);
        for (dst, &src) in pcm_out.iter_mut().zip(out.iter()) {
            *dst = (src * 32767.0).clamp(-32768.0, 32767.0) as i16;
        }
        vad
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deepfilternet3_processes_48khz_frame_and_suppresses_noise() {
        let mut denoiser = MicDenoiser::new();
        let mut pcm_out = [0i16; FRAME_SAMPLES];
        let mut state: u32 = 0x1234_5678;
        let mut in_rms_sum = 0.0f64;
        let mut out_rms_sum = 0.0f64;
        // Feed 40 frames (400 ms) of steady broadband white noise; DeepFilterNet3 (with Electron's
        // 25 dB attenuation limit) must stay finite and strongly attenuate stationary noise.
        for frame_idx in 0..40 {
            let mut noise = [0.0f32; FRAME_SAMPLES];
            for s in &mut noise {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                let u = ((state >> 8) as f32 / ((1u32 << 24) as f32)) * 2.0 - 1.0;
                *s = u * 0.12;
            }
            let vad = denoiser.process(&noise, true, &mut pcm_out);
            assert!(vad <= 100);
            if frame_idx >= 15 {
                let in_e: f64 = noise.iter().map(|&x| (x as f64) * (x as f64)).sum();
                let out_e: f64 = pcm_out
                    .iter()
                    .map(|&x| {
                        let f = x as f64 / 32768.0;
                        f * f
                    })
                    .sum();
                in_rms_sum += (in_e / FRAME_SAMPLES as f64).sqrt();
                out_rms_sum += (out_e / FRAME_SAMPLES as f64).sqrt();
            }
        }
        assert!(
            out_rms_sum < in_rms_sum * 0.35,
            "DeepFilterNet3 should strongly attenuate steady broadband noise (in={in_rms_sum:.4}, out={out_rms_sum:.4})"
        );
    }

    #[test]
    fn dfn3_windowed_load_monitor_hands_off_on_sustained_overload() {
        let mut denoiser = MicDenoiser::new();
        assert!(denoiser.can_run_ai());
        // Alternating 9 ms / 5 ms frames (avg 7.0 ms > 6.5 ms) over 2 windows must trigger overload cleanly.
        let mut tripped = false;
        for i in 0..200 {
            let us = if i % 2 == 0 { 9_000 } else { 5_000 };
            if denoiser.record_load_us(us, false) {
                tripped = true;
            }
        }
        assert!(tripped, "sustained >65% CPU load over two 1 s windows must trigger handoff");
        assert!(!denoiser.can_run_ai());
    }
}
