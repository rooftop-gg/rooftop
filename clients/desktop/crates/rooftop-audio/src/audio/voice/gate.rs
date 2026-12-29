//! Decides when the voice is sent: opens on speech, holds between two words, stays closed on noise.

use crate::audio::FRAME_SAMPLES;
use super::{Settings, reference::VoiceReference};

/// Voice speaking threshold in PTT mode (kept generous so quiet headsets still light the ring).
const SPEAKING_DB: f32 = -60.0;
/// Neural LSNR threshold (dB) required for instant 1-frame open in AI voice detection.
const SPEECH_LSNR_DB: f32 = -5.0;
/// Minimum neural LSNR (dB) required in automatic AI mode for sustained energy to open or hold the
/// open-mic gate, keeping pure non-speech room/AirPods background noise (`lsnr <= -13 dB`) from
/// latching it open while preserving quiet vowel onsets.
const MIN_AI_ENERGY_LSNR_DB: f32 = -12.5;
/// Frames above the threshold needed to open a closed gate without strong neural LSNR
/// (20 ms, rejects sharp 10 ms key taps while catching quiet voices immediately).
const SUSTAIN_FRAMES: u32 = 2;
/// Speaking indicator hold after the last loud post-denoise frame (320 ms, matching Electron `SPEAKING_HOLD`).
const SPEAKING_HOLD_FRAMES: u32 = 32;
/// Smooth clickless gate ramps: 5 ms fade-in (240 samples) and 40 ms fade-out (1920 samples) at 48 kHz.
const GATE_ATTACK_STEP: f32 = 1.0 / 240.0;
const GATE_RELEASE_STEP: f32 = 1.0 / 1920.0;
/// Below this, a sound is what leaks from a headset (-70..-55 dBFS) and not a voice. It depends on
/// nothing learned, so it never locks out a quiet -52..-50 dBFS XLR mic, nor someone whose OS mic
/// volume dropped mid-call.
const BLEED_FLOOR_DB: f32 = -54.0;

/// What is known of the frame that comes out of the chain.
pub(super) struct Heard {
    /// Its level once cleaned and brought to a steady loudness.
    pub(super) post_db: f32,
    /// Its level when it entered the microphone.
    pub(super) raw_db: f32,
    /// How sure the denoiser is that someone speaks.
    pub(super) lsnr: f32,
    pub(super) kept_by_denoiser: bool,
    /// The pause gate lets it through.
    pub(super) pause_open: bool,
    pub(super) ai_live: bool,
    pub(super) webrtc_ns: bool,
    /// Friends or a shared screen are playing.
    pub(super) far_active: bool,
    /// The microphone gives a voice at a normal level (>= -34 dBFS).
    pub(super) normal_mic: bool,
    /// The end of a sentence still in the chain after the key was released.
    pub(super) tail: bool,
}

impl Heard {
    fn denoised(&self) -> bool {
        self.ai_live || self.webrtc_ns
    }

    fn is_speech(&self, lsnr_db: f32) -> bool {
        self.ai_live && self.kept_by_denoiser && self.lsnr >= lsnr_db
    }
}

/// The noise left when nobody speaks: down quickly, up from the quietest moment of each second.
pub(super) struct NoiseFloor {
    pub(super) db: f32,
    seeded: bool,
    window_min_db: f32,
    window_frames: u32,
}

impl Default for NoiseFloor {
    fn default() -> Self {
        Self { db: -56.0, seeded: false, window_min_db: 0.0, window_frames: 0 }
    }
}

impl NoiseFloor {
    const WINDOW_FRAMES: u32 = 100;
    /// High enough for loud Bluetooth HFP / AirPods ambient rooms (-38..-30 dBFS) to adapt
    /// cleanly instead of latching the automatic open-mic gate open forever.
    const MAX_DB: f32 = -30.0;

    /// Initialize directly from the first non-silent frame (up to `MAX_DB`) so Standard-mode
    /// `MicPostGain` does not mistake the first ~200 ms of un-converged WebRTC NS room noise for
    /// cold-start speech and boost the background floor by +20 dB.
    pub(super) fn follow_seeded(&mut self, level_db: f32, may_rise: bool, speech: bool) {
        if !self.seeded && level_db > -90.0 {
            self.db = level_db.clamp(-74.0, Self::MAX_DB);
            self.seeded = true;
            self.window_min_db = self.db;
            self.window_frames = 1;
            return;
        }
        self.follow(level_db, may_rise, speech);
    }

    pub(super) fn follow(&mut self, level_db: f32, may_rise: bool, speech: bool) {
        if level_db <= -90.0 {
            self.db += 0.06 * (-74.0 - self.db);
            self.window_frames = 0;
            return;
        }
        if level_db < self.db {
            self.db += 0.25 * (level_db - self.db);
        } else if may_rise {
            self.db = (self.db + 0.04).min(Self::MAX_DB);
        }
        if speech {
            self.window_frames = 0;
            return;
        }
        if self.window_frames == 0 || level_db < self.window_min_db {
            self.window_min_db = level_db;
        }
        self.window_frames += 1;
        if self.window_frames >= Self::WINDOW_FRAMES {
            self.db = self.db.max(self.window_min_db.min(Self::MAX_DB));
            self.window_frames = 0;
        }
    }
}

/// The levels a frame is compared with.
struct Thresholds {
    open_db: f32,
    /// Friends are heard through the speaker, and this microphone gives a normal voice: anything far
    /// below that voice is them, however long the listening lasts.
    far_bleed: bool,
    bleed_db: f32,
    hold_db: f32,
}

#[derive(Default)]
pub(super) struct VoiceGate {
    floor: NoiseFloor,
    /// How loud this person usually speaks once the gain is applied.
    pub(super) own_voice: VoiceReference,
    pub(super) env: f32,
    hold_frames: u32,
    speaking_hold_frames: u32,
    loud_streak_frames: u32,
}

impl VoiceGate {
    /// Muted, or the key was released: the gate closes, and what was learned of the voice stays.
    pub(super) fn close(&mut self) {
        let mut own_voice = std::mem::take(&mut self.own_voice);
        own_voice.pause();
        *self = Self { own_voice, ..Self::default() };
    }

    /// Says whether this frame is sent, whether its author is shown speaking, and the level it needed.
    pub(super) fn decide(&mut self, set: &Settings, heard: &Heard, ptt_active: bool) -> (bool, bool, f32) {
        if !set.test_tone && !set.ptt_mode {
            let speech = heard.is_speech(-4.0)
                || (heard.webrtc_ns
                    && heard.kept_by_denoiser
                    && self.hold_frames > 0
                    && heard.post_db > self.floor.db + 9.0);
            self.floor.follow(heard.post_db, self.hold_frames == 0 && !speech, speech);
        }
        let levels = self.thresholds(set, heard);
        let (open, speaking) = if set.test_tone {
            self.hold_frames = set.hold_frames;
            self.speaking_hold_frames = SPEAKING_HOLD_FRAMES;
            self.loud_streak_frames = 0;
            (true, true)
        } else if set.ptt_mode {
            self.loud_streak_frames = 0;
            self.hold_speaking(ptt_active && heard.post_db > SPEAKING_DB);
            let open = set.live || ptt_active;
            (open, open && self.speaking_hold_frames > 0)
        } else {
            let triggered = self.is_triggered(set, heard, &levels);
            self.hold_speaking(triggered);
            if triggered {
                self.hold_frames = set.hold_frames;
                self.loud_streak_frames = 0;
            } else {
                self.hold_frames = self.hold_frames.saturating_sub(1);
            }
            let open = self.hold_frames > 0;
            (open, open && self.speaking_hold_frames > 0)
        };
        self.learn_own_voice(set, heard, open && speaking);
        (open, speaking, levels.open_db)
    }

    fn hold_speaking(&mut self, loud: bool) {
        self.speaking_hold_frames = if loud {
            SPEAKING_HOLD_FRAMES
        } else {
            self.speaking_hold_frames.saturating_sub(1)
        };
    }

    fn thresholds(&self, set: &Settings, heard: &Heard) -> Thresholds {
        let far_bleed = heard.far_active && heard.normal_mic;
        let bleed_db = match self.own_voice.db {
            Some(v) if far_bleed && v >= -38.0 => (v - 16.0).clamp(BLEED_FLOOR_DB, -39.0),
            _ => BLEED_FLOOR_DB,
        };
        let open_db = if !set.auto_sensitivity {
            set.gate_db
        } else {
            let base = (self.floor.db + 8.0).clamp(-64.0, -22.0);
            if far_bleed { base.max(bleed_db) } else { base }
        };
        Thresholds { open_db, far_bleed, bleed_db, hold_db: (bleed_db - 4.0).max(-58.0) }
    }

    /// Open microphone: does this frame open the gate, or keep it open?
    fn is_triggered(&mut self, set: &Settings, heard: &Heard, levels: &Thresholds) -> bool {
        let post_db = heard.post_db;
        let auto = set.auto_sensitivity;
        // Quiet once cleaned, yet loud enough when it entered the microphone.
        let raw_is_voice = heard.raw_db > BLEED_FLOOR_DB;
        let strict = levels.far_bleed;

        if self.hold_frames > 0 {
            self.loud_streak_frames = 0;
            let denoiser_energy_ok = !auto
                || if heard.ai_live {
                    heard.pause_open && heard.lsnr >= MIN_AI_ENERGY_LSNR_DB
                } else if heard.webrtc_ns {
                    heard.kept_by_denoiser
                } else {
                    true
                };
            let still_loud = post_db > levels.open_db - 3.0
                && denoiser_energy_ok
                && (!auto || strict || !heard.denoised() || post_db > levels.hold_db || raw_is_voice);
            let still_voice =
                post_db > levels.hold_db || (!strict && raw_is_voice && post_db > -70.0);
            return still_loud || (auto && heard.is_speech(-6.0) && still_voice);
        }
        let is_voice = post_db > levels.bleed_db || (!strict && raw_is_voice && post_db > -68.0);
        if auto && heard.is_speech(SPEECH_LSNR_DB) && is_voice {
            self.loud_streak_frames = 0;
            return true;
        }
        let loud = post_db > levels.open_db;
        if !(heard.denoised() && (auto || set.keyboard_filter)) {
            self.loud_streak_frames = 0;
            return loud;
        }
        // A key tap is loud for one frame only.
        if !loud || (auto && !strict && post_db <= BLEED_FLOOR_DB && !raw_is_voice) {
            self.loud_streak_frames = 0;
            return false;
        }
        self.loud_streak_frames = self.loud_streak_frames.saturating_add(1);
        let sustained = self.loud_streak_frames >= SUSTAIN_FRAMES;
        if heard.ai_live {
            heard.lsnr >= SPEECH_LSNR_DB
                || (heard.kept_by_denoiser
                    && sustained
                    && (!auto || (heard.pause_open && heard.lsnr >= MIN_AI_ENERGY_LSNR_DB)))
        } else {
            (!auto || heard.kept_by_denoiser) && sustained
        }
    }

    /// The reference moves on our own speech through an open gate only, never on silence or on friends.
    fn learn_own_voice(&mut self, set: &Settings, heard: &Heard, speaking: bool) {
        if !set.test_tone
            && !heard.tail
            && speaking
            && heard.raw_db > BLEED_FLOOR_DB
            && heard.post_db > -58.0
            && (!heard.ai_live || (heard.pause_open && heard.lsnr >= -3.0))
        {
            self.own_voice.heard(heard.post_db, heard.far_active);
        } else {
            self.own_voice.quiet();
        }
    }

    /// Opens and closes without a click (5 ms up, 40 ms down), and writes the samples to send.
    pub(super) fn shape(
        &mut self,
        open: bool,
        voice: &[f32; FRAME_SAMPLES],
        pcm_out: &mut [i16; FRAME_SAMPLES],
    ) {
        for (dst, &src) in pcm_out.iter_mut().zip(voice) {
            self.env = if open {
                (self.env + GATE_ATTACK_STEP).min(1.0)
            } else {
                (self.env - GATE_RELEASE_STEP).max(0.0)
            };
            let gated = if src.is_finite() { src * self.env } else { 0.0 };
            *dst = (gated * 32767.0).clamp(-32768.0, 32767.0) as i16;
        }
    }
}
