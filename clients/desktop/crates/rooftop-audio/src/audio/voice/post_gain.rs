//! Holds the cleaned voice at a steady level.

use crate::audio::{
    FRAME_SAMPLES,
    level::{MonoSoftLimiter, power_db, sliding_gain},
};
use super::reference::VoiceReference;

/// Single calm post-denoise speech leveler matching Chromium/WebRTC AGC2 ergonomics:
/// - Targets `-23 dBFS` (matching `@workadventure` `DEFAULT_POST_GAIN.targetDb`, leaving generous
///   crest-factor headroom so normal loud speech never slams a peak ceiling).
/// - Moves at `<= 6 dB/s` inside normal speech (matching WebRTC AGC2 `audio_processing.h:361`),
///   with faster cold-start lift ONLY for extreme quiet headsets/XLR mics below `-35 dBFS`.
/// - Uses a continuous per-sample `MonoSoftLimiter` instead of per-block `CEILING/peak` stepping,
///   eliminating 100 Hz gain steps and roughness on loud syllables and plosives.
pub(super) struct MicPostGain {
    pub(super) gain_db: f32,
    pub(super) voice: VoiceReference,
    recent_out_peak_db: Option<f32>,
    limiter: MonoSoftLimiter,
}

impl MicPostGain {
    const TARGET_DB: f32 = -23.0;
    const MAX_GAIN_DB: f32 = 32.0;
    const MIN_GAIN_DB: f32 = -12.0;
    /// Cold-start post-inversion floor (gated by `is_speech_candidate` + raw input `> -54 dBFS`):
    /// low enough to lift quiet `-52 dBFS` XLR/headset mics whose onset dips to `-64 dBFS` after
    /// DFN3 + `MicPreGain` inversion while rejecting `-70..-55 dBFS` headset bleed statelessly.
    const SPEECH_THRESHOLD_DB: f32 = -72.0;
    const RAW_SPEECH_FLOOR_DB: f32 = -54.0;
    /// True pause duration (400 ms) before resetting transient `recent_out_peak_db`
    /// (allows quiet mics to recover after a cough + pause while never pumping mid-word).
    const PEAK_RESET_IDLE_FRAMES: u32 = 40;
    /// Calm WebRTC-grade adjustment inside normal speech (`0.06 dB/frame = 6 dB/s`).
    const FINE_BOOST_STEP_DB: f32 = 0.06;
    const MED_BOOST_STEP_DB: f32 = 0.10;
    /// Fast initial calibration ONLY for confirmed quiet mics (`voice.db` is `None` or
    /// `< -34 dBFS`) AND only while recent output speech peak is still below `-34 dBFS`.
    const COLD_BOOST_STEP_DB: f32 = 1.40;
    const FINE_CUT_STEP_DB: f32 = 0.08;
    const HOT_CUT_STEP_DB: f32 = 0.35;

    pub(super) fn new() -> Self {
        Self {
            gain_db: 0.0,
            voice: VoiceReference::default(),
            recent_out_peak_db: None,
            limiter: MonoSoftLimiter::default(),
        }
    }

    pub(super) fn reset(&mut self) {
        *self = Self::new();
    }

    /// Process frame in place. Returns `true` if the continuous peak limiter engaged on this frame.
    pub(super) fn process(
        &mut self,
        frame: &mut [f32; FRAME_SAMPLES],
        is_speech_candidate: bool,
        far_active: bool,
        aligned_raw_db: f32,
    ) -> bool {
        let level_db = power_db(frame);
        let from_db = self.gain_db;
        // Reject quiet acoustic headset bleed statelessly (`aligned_raw_db <= -54 dBFS`) regardless
        // of how long the user listened silently, AND while `far_active` (friends talking on
        // Rooftop) enforce a strict relative echo guard against the established normal mic baseline.
        let far_bleed_guard_db = match self.normal_mic_db(far_active) {
            Some(v_ref) => (v_ref - 15.0).clamp(Self::SPEECH_THRESHOLD_DB, -38.0),
            None => Self::SPEECH_THRESHOLD_DB,
        };
        if is_speech_candidate
            && level_db > Self::SPEECH_THRESHOLD_DB
            && aligned_raw_db > Self::RAW_SPEECH_FLOOR_DB
            && level_db >= far_bleed_guard_db
        {
            self.voice.heard(level_db, far_active);
            self.move_gain(level_db, far_active);
        } else {
            self.voice.quiet();
            if self.voice.idle_frames >= Self::PEAK_RESET_IDLE_FRAMES {
                self.recent_out_peak_db = None;
            }
        }
        let mut lim_hit = false;
        for (i, s) in frame.iter_mut().enumerate() {
            let gain = sliding_gain(from_db, self.gain_db, i);
            *s = self.limiter.process_sample(*s * gain, &mut lim_hit);
        }
        lim_hit
    }

    /// While friends are heard, the usual level of a voice on a microphone that is not quiet.
    fn normal_mic_db(&self, far_active: bool) -> Option<f32> {
        self.voice.db.filter(|&v_ref| far_active && v_ref >= -34.0)
    }

    /// One step of the gain towards the target level.
    fn move_gain(&mut self, level_db: f32, far_active: bool) {
        let safe_max_gain = match self.normal_mic_db(far_active) {
            Some(v_ref) => (Self::TARGET_DB - v_ref + 6.0).clamp(0.0, Self::MAX_GAIN_DB),
            None => Self::MAX_GAIN_DB,
        };
        let cur_out_db = level_db + self.gain_db;
        let out_peak_db = match self.recent_out_peak_db {
            Some(prev) => cur_out_db.max(prev - 0.03),
            None => cur_out_db,
        };
        self.recent_out_peak_db = Some(out_peak_db);
        let wanted_db = (Self::TARGET_DB - level_db).clamp(Self::MIN_GAIN_DB, safe_max_gain);
        let is_quiet_mic = self.voice.db.is_none_or(|v| v < -34.0);
        let max_up = if is_quiet_mic && out_peak_db < -34.0 && cur_out_db < -34.0 {
            Self::COLD_BOOST_STEP_DB
        } else if (out_peak_db - Self::TARGET_DB).abs() <= 8.0 {
            Self::FINE_BOOST_STEP_DB
        } else {
            Self::MED_BOOST_STEP_DB
        };
        let max_down = if cur_out_db > -12.0 {
            Self::HOT_CUT_STEP_DB
        } else {
            Self::FINE_CUT_STEP_DB
        };
        self.gain_db += (wanted_db - self.gain_db).clamp(-max_down, max_up);
        if self.gain_db > safe_max_gain {
            self.gain_db += (safe_max_gain - self.gain_db).clamp(-Self::FINE_CUT_STEP_DB, 0.0);
        }
    }
}
