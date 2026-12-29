//! Brings a quiet microphone up before its noise is removed.

use crate::audio::{
    FRAME_SAMPLES,
    level::{MonoSoftLimiter, power_db, sliding_gain},
};
use super::reference::VoiceReference;

/// Calm floor-bounded pre-denoise input-window normalizer for DeepFilterNet3:
///
/// DeepFilterNet3's STFT feature extractor (`power + 1e-10` ERB floor) expects speech above
/// roughly `-34 dBFS`. Quiet headsets and dynamic XLR mics (`-58..-45 dBFS`) fall into DFN3's
/// noise floor without pre-lift. `MicPreGain` gently normalizes the denoiser input window and is
/// ALWAYS cleanly inverted after `AiPauseGate`, so `MicPostGain` remains the single calm loudness
/// controller (never cascading two AGCs) and a continuous per-sample `MonoSoftLimiter` replaces
/// per-block 10 ms hard peak stepping.
pub(super) struct MicPreGain {
    pub(super) gain_db: f32,
    pub(super) noise_floor_db: f32,
    pub(super) voice: VoiceReference,
    prev_in_db: f32,
    above_floor_streak: u8,
    has_floor: bool,
    limiter: MonoSoftLimiter,
}

impl MicPreGain {
    const TARGET_DB: f32 = -22.0;
    const MAX_GAIN_DB: f32 = 26.0;
    const MIN_GAIN_DB: f32 = -12.0;
    const STANDBY_NOISE_CAP_DB: f32 = -48.0;
    const ACTIVE_NOISE_CAP_DB: f32 = -40.0;
    const MAX_FLOOR_DB: f32 = -36.0;
    const INIT_FLOOR_DB: f32 = -62.0;
    const MIN_SIGNAL_DB: f32 = -84.0;
    /// Raw input floor below which quiet acoustic headset bleed (-70..-55 dBFS) never triggers
    /// pre-gain lift or feeds `voice`, while quiet -52..-50 dBFS XLR mics pass cleanly.
    const RAW_SPEECH_FLOOR_DB: f32 = -54.0;
    // Since `MicPreGain` is ALWAYS inverted after `AiPauseGate`, its sole role is keeping DFN3
    // inside its optimal input window (-34..-18 dBFS) for quiet XLR/headset mics without ever
    // affecting final output loudness; smooth `MonoSoftLimiter` prevents pre-DFN3 clipping.
    const FAST_BOOST_STEP_DB: f32 = 1.60;
    const BOOST_STEP_DB: f32 = 0.25;
    const STANDBY_STEP_DB: f32 = 0.45;
    const IDLE_RELAX_STEP_DB: f32 = 0.25;
    const CUT_STEP_DB: f32 = 1.00;
    const DECAY_TAIL_SLOPE_DB: f32 = 1.2;
    const CEILING: f32 = 0.85;

    pub(super) fn new() -> Self {
        Self {
            gain_db: 0.0,
            noise_floor_db: Self::INIT_FLOOR_DB,
            voice: VoiceReference::default(),
            prev_in_db: -100.0,
            above_floor_streak: 0,
            has_floor: false,
            limiter: MonoSoftLimiter::default(),
        }
    }

    pub(super) fn reset(&mut self) {
        *self = Self::new();
    }

    /// Apply smooth pre-denoise leveling in place. Returns the average linear gain applied so
    /// callers cleanly invert it after `DeepFilterNet3` + `AiPauseGate`.
    pub(super) fn process(
        &mut self,
        frame: &mut [f32; FRAME_SAMPLES],
        block_far_boost: bool,
        far_active: bool,
    ) -> f32 {
        let in_db = power_db(frame);
        let peak = frame.iter().fold(0.0f32, |peak, s| peak.max(s.abs()));
        let peak_max_db = if peak > 1e-6 {
            (20.0 * (Self::CEILING / peak).log10()).clamp(Self::MIN_GAIN_DB, Self::MAX_GAIN_DB)
        } else {
            Self::MAX_GAIN_DB
        };

        self.follow_noise(in_db);
        let above_floor = in_db > Self::MIN_SIGNAL_DB && in_db > self.noise_floor_db + 6.0;
        if !above_floor || in_db <= -56.0 {
            self.voice.quiet();
        } else if in_db >= self.prev_in_db - 2.0 {
            self.voice.heard(in_db, far_active);
        }

        let from_db = self.gain_db;
        if in_db > Self::MIN_SIGNAL_DB {
            self.move_gain(in_db, above_floor, peak_max_db, block_far_boost, far_active);
        } else {
            self.above_floor_streak = 0;
        }
        self.prev_in_db = in_db;
        // Smoothly pull down if peaks exceed ceiling (no instant 1-frame snap-down; continuous
        // per-sample `MonoSoftLimiter` below transparently catches any transient overshoot).
        if self.gain_db > peak_max_db {
            self.gain_db += (peak_max_db - self.gain_db).clamp(-Self::CUT_STEP_DB * 2.0, 0.0);
        }
        self.gain_db = self.gain_db.clamp(Self::MIN_GAIN_DB, Self::MAX_GAIN_DB);

        let mut applied_sum = 0.0f32;
        let mut lim_hit = false;
        for (i, s) in frame.iter_mut().enumerate() {
            let gain = sliding_gain(from_db, self.gain_db, i);
            applied_sum += gain;
            *s = self.limiter.process_sample(*s * gain, &mut lim_hit);
        }
        (applied_sum * (1.0 / FRAME_SAMPLES as f32)).max(1e-4)
    }

    /// The noise of the room, followed down quickly and up slowly.
    fn follow_noise(&mut self, in_db: f32) {
        if in_db > -88.0 {
            if !self.has_floor {
                self.noise_floor_db = in_db.clamp(-76.0, Self::INIT_FLOOR_DB);
                self.has_floor = true;
            } else if in_db < self.noise_floor_db {
                self.noise_floor_db += 0.25 * (in_db - self.noise_floor_db);
            } else {
                let step = if in_db < self.noise_floor_db + 6.0 { 0.08 } else { 0.03 };
                self.noise_floor_db = (self.noise_floor_db + step).min(Self::MAX_FLOOR_DB);
            }
        } else if self.has_floor {
            self.noise_floor_db += 0.05 * (-74.0 - self.noise_floor_db);
        }
    }

    /// One step of the gain towards the level the denoiser works best at.
    fn move_gain(
        &mut self,
        in_db: f32,
        above_floor: bool,
        peak_max_db: f32,
        block_far_boost: bool,
        far_active: bool,
    ) {
        // Only grant positive idle standby gain for genuinely quiet mics (< -28 dBFS).
        // Normal mics (>= -28 dBFS) hold 0 dB standby indefinitely across hours of silent
        // listening so quiet headset bleed never gets pre-lifted into DFN3 + AiPauseGate,
        // while active speech > -54 dBFS (when `!far_active`) can still lift immediately if
        // OS mic volume drops mid-call.
        let history_standby_cap = match self.voice.db {
            Some(v_ref) => (-28.0 - v_ref).clamp(0.0, Self::MAX_GAIN_DB),
            None => Self::MAX_GAIN_DB,
        };
        let active_cap = if far_active { history_standby_cap } else { Self::MAX_GAIN_DB };
        let max_safe_gain = (Self::ACTIVE_NOISE_CAP_DB - self.noise_floor_db)
            .clamp(0.0, Self::MAX_GAIN_DB)
            .min(active_cap);
        let standby_gain = (Self::STANDBY_NOISE_CAP_DB - self.noise_floor_db)
            .clamp(0.0, 20.0)
            .min(history_standby_cap);

        let decaying_tail = in_db < self.prev_in_db - Self::DECAY_TAIL_SLOPE_DB;
        self.above_floor_streak = if above_floor && !decaying_tail {
            self.above_floor_streak.saturating_add(1)
        } else {
            0
        };
        let allow_active_boost = in_db > Self::RAW_SPEECH_FLOOR_DB
            && (!far_active
                || self
                    .voice
                    .db
                    .is_none_or(|v| in_db >= (v - 16.0).clamp(-64.0, -38.0)));

        // The gain to reach, and how far this frame may move down and up.
        let (wanted, down, up) = if in_db + self.gain_db > Self::TARGET_DB + 3.0 {
            let wanted = (Self::TARGET_DB - in_db).clamp(Self::MIN_GAIN_DB, peak_max_db);
            (wanted, -Self::CUT_STEP_DB, 0.0)
        } else if above_floor
            && allow_active_boost
            && self.above_floor_streak >= 4
            && !block_far_boost
        {
            let wanted = (Self::TARGET_DB - in_db)
                .clamp(Self::MIN_GAIN_DB, max_safe_gain.min(peak_max_db));
            let boost_cap = if in_db + self.gain_db < -34.0 {
                Self::FAST_BOOST_STEP_DB
            } else {
                Self::BOOST_STEP_DB
            };
            (wanted, -Self::CUT_STEP_DB, boost_cap)
        } else if !block_far_boost && self.gain_db < standby_gain {
            (standby_gain.min(peak_max_db), 0.0, Self::STANDBY_STEP_DB)
        } else if self.gain_db > max_safe_gain {
            (max_safe_gain, -Self::CUT_STEP_DB, 0.0)
        } else if !above_floor && self.gain_db > standby_gain {
            (standby_gain, -Self::IDLE_RELAX_STEP_DB, 0.0)
        } else {
            return;
        };
        self.gain_db += (wanted - self.gain_db).clamp(down, up);
    }
}
