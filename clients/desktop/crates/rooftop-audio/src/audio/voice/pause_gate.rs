//! Goes fully silent between two sentences, without cutting the first syllable.
//!
//! Portions derived from `@workadventure/noise-suppression` (`PauseGate`),
//! licensed under the MIT License (Copyright (c) 2026 WorkAdvetu.re; see repository `NOTICE`).
//! Rooftop modifications and Rust port: Copyright 2026 Solar Beam SAS (Apache-2.0).

use std::collections::VecDeque;

use crate::audio::{FRAME_SAMPLES, level::{frame_rms, rms_to_db, sliding_gain}};

/// 1:1 port of Electron's `@workadventure/noise-suppression` `PauseGate`.
///
/// DeepFilterNet3 runs at a constant gentle limit (`<= 25 dB`) so active speech keeps zero metallic
/// or gating artifacts; `AiPauseGate` then attenuates pauses by up to `extra_atten_db` (up to 75 dB
/// more -> 100 dB total silence on keystrokes). The denoiser's certainty is about the sound that
/// enters it, 30 ms before that sound comes out: it opens the gate ahead of the word, so one frame
/// (10 ms) of queue is enough where Electron needed three. Measured on recorded speech
/// (`tests/delay.rs`): 20 ms less delay, and word starts kept better than with three.
pub(super) struct AiPauseGate {
    queue: VecDeque<[f32; FRAME_SAMPLES]>,
    input_levels_db: VecDeque<f32>,
    pub(super) gain_db: f32,
    pub(super) hangover: u32,
    pub(super) floor_db: Option<f32>,
    energy_streak: u8,
}

impl AiPauseGate {
    pub(super) const LOOKAHEAD_FRAMES: usize = 1; // 10 ms
    /// A voice heard entering the denoiser opens the gate until it comes out, and no longer: what
    /// comes out then keeps it open, or not.
    const EARLY_OPEN_FRAMES: u32 = 4;
    const EARLY_OPEN_LSNR: f32 = 0.0;
    /// 120 ms after the last sure frame: as long, counted from the sound that enters, as with
    /// Electron's 100 ms and three frames of queue.
    const HANGOVER_FRAMES: u32 = 12;
    /// Exact Electron release rate (`0.6 dB/frame`) across the audible word-tail zone (`0..-10 dB`,
    /// ~270 ms after speech ends with 100 ms hangover), preserving natural consonants and room
    /// decay; accelerates smoothly to `1.8 dB/frame` only deep in silence (`< -10 dB`) so pauses
    /// reach >30 dB attenuation by 500 ms and keystrokes stay dead silent.
    const RELEASE_DB_PER_FRAME: f32 = 0.6;
    const DEEP_RELEASE_DB_PER_FRAME: f32 = 2.0;
    const DEEP_RELEASE_KNEE_DB: f32 = -10.0;
    const SPEECH_ABOVE_FLOOR_DB: f32 = 9.0;
    const MAX_SPEECH_ATTEN_DB: f32 = 18.0;
    const FLOOR_CREEP_DB_PER_FRAME: f32 = 0.1;
    const INPUT_HISTORY_FRAMES: usize = 4;
    const DIGITAL_SILENCE_DB: f32 = -90.0;
    /// Pre-inversion speech sanity floor: quiet `-52 dBFS` XLR/headset mics are already lifted
    /// by `MicPreGain` (+20..26 dB) to `-32..-26 dBFS` before DFN3 (passing `-56 dBFS` with wide
    /// margin even on onset), while quiet `-70..-57 dBFS` headset bleed on a normal mic (`0 dB`
    /// standby) is attenuated cleanly by `-45..-75 dB` forever with zero lockout risk.
    const MIN_SPEECH_DB: f32 = -56.0;
    /// Allow tracking elevated Bluetooth HFP / AirPods / noisy-room residual floors up to -34 dBFS
    /// so non-speech ambient noise does not permanently force the energy fallback open.
    const MAX_FLOOR_DB: f32 = -34.0;
    /// Minimum DeepFilterNet3 neural LSNR (dB) required for the energy-above-floor fallback to
    /// open `AiPauseGate`, preventing pure non-speech noise (`lsnr <= -13 dB`) from latching
    /// the pause gate open while preserving soft vowel onsets (`lsnr ~ -11..-8 dB`).
    const MIN_ENERGY_OPEN_LSNR: f32 = -12.5;

    pub(super) fn new() -> Self {
        Self {
            queue: VecDeque::with_capacity(Self::LOOKAHEAD_FRAMES + 1),
            input_levels_db: VecDeque::with_capacity(Self::INPUT_HISTORY_FRAMES + 1),
            gain_db: 0.0,
            hangover: 0,
            floor_db: None,
            energy_streak: 0,
        }
    }

    pub(super) fn reset(&mut self) {
        self.queue.clear();
        self.input_levels_db.clear();
        self.gain_db = 0.0;
        self.hangover = 0;
        self.floor_db = None;
        self.energy_streak = 0;
    }

    pub(crate) fn process(
        &mut self,
        denoised: &[f32; FRAME_SAMPLES],
        raw_input: &[f32; FRAME_SAMPLES],
        lsnr: f32,
        extra_atten_db: f32,
        out: &mut [f32; FRAME_SAMPLES],
    ) -> bool {
        let level_db = rms_to_db(frame_rms(denoised));
        let in_db = rms_to_db(frame_rms(raw_input));
        self.input_levels_db.push_back(in_db);
        if self.input_levels_db.len() > Self::INPUT_HISTORY_FRAMES {
            self.input_levels_db.pop_front();
        }
        let max_in_db = self
            .input_levels_db
            .iter()
            .copied()
            .fold(f32::NEG_INFINITY, f32::max);
        let kept_by_denoiser =
            level_db > Self::MIN_SPEECH_DB && (level_db - max_in_db) > -Self::MAX_SPEECH_ATTEN_DB;

        if extra_atten_db < 0.5 {
            self.queue.clear();
            self.gain_db = 0.0;
            self.hangover = 0;
            self.floor_db = None;
            self.energy_streak = 0;
            out.copy_from_slice(denoised);
            return kept_by_denoiser;
        }

        if level_db > Self::DIGITAL_SILENCE_DB {
            let next_floor = match self.floor_db {
                Some(prev) => {
                    if self.hangover > 0 {
                        level_db.min(prev)
                    } else {
                        level_db.min(prev + Self::FLOOR_CREEP_DB_PER_FRAME)
                    }
                }
                None => level_db,
            }
            .min(Self::MAX_FLOOR_DB);
            self.floor_db = Some(next_floor);
            if lsnr >= Self::EARLY_OPEN_LSNR && in_db > Self::MIN_SPEECH_DB {
                self.hangover = self.hangover.max(Self::EARLY_OPEN_FRAMES);
            }
            let neural_speech = lsnr >= -3.0 && level_db > Self::MIN_SPEECH_DB;
            let energy_hit = kept_by_denoiser
                && lsnr >= Self::MIN_ENERGY_OPEN_LSNR
                && level_db > next_floor + Self::SPEECH_ABOVE_FLOOR_DB;
            self.energy_streak = if energy_hit {
                self.energy_streak.saturating_add(1)
            } else {
                0
            };
            // Reject single-frame (10 ms) sharp mechanical key clicks on low-LSNR energy fallback
            // while still opening smoothly on >= 20 ms sustained quiet speech onsets.
            let energy_speech = self.energy_streak >= 2;
            if kept_by_denoiser && (energy_speech || neural_speech) {
                self.hangover = Self::LOOKAHEAD_FRAMES as u32 + Self::HANGOVER_FRAMES;
            }
        }

        self.queue.push_back(*denoised);
        if self.queue.len() <= Self::LOOKAHEAD_FRAMES {
            out.fill(0.0);
            return kept_by_denoiser;
        }
        let delayed = self.queue.pop_front().unwrap();
        let from_db = self.gain_db;
        if self.hangover > 0 {
            self.hangover -= 1;
            let attack_step = extra_atten_db / (Self::LOOKAHEAD_FRAMES as f32);
            self.gain_db = (self.gain_db + attack_step).min(0.0);
        } else {
            let rel_step = if self.gain_db > Self::DEEP_RELEASE_KNEE_DB {
                Self::RELEASE_DB_PER_FRAME
            } else {
                Self::DEEP_RELEASE_DB_PER_FRAME
            };
            self.gain_db = (self.gain_db - rel_step).max(-extra_atten_db);
        }
        for (i, (dst, &src)) in out.iter_mut().zip(delayed.iter()).enumerate() {
            *dst = src * sliding_gain(from_db, self.gain_db, i);
        }
        kept_by_denoiser
    }
}
