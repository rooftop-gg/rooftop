//! Learns how loud a person usually speaks.

/// The usual level of a voice, kept through any silence, so that the sound of friends leaking from a
/// headset is never taken for a quiet voice. Fed with confirmed speech only.
pub(super) struct VoiceReference {
    pub(super) db: Option<f32>,
    speech_frames: u32,
    pub(super) idle_frames: u32,
    average_db: f32,
    /// Plain mean of the same speech, each frame counting as much as the others.
    mean_db: f32,
}

impl Default for VoiceReference {
    fn default() -> Self {
        Self { db: None, speech_frames: 0, idle_frames: 0, average_db: -60.0, mean_db: -60.0 }
    }
}

impl VoiceReference {
    /// Speech needed before the first reference (700 ms), so that a 150 ms cough or a 300-600 ms
    /// laugh at the start never sets it.
    const MIN_SPEECH_FRAMES: u32 = 70;
    /// Pauses shorter than this (200 ms) are the gaps between words: speech keeps adding up.
    const PAUSE_FRAMES: u32 = 20;
    /// The reference climbs slower (+3 dB/s) than it falls (-8 dB/s), so that a shout or a laugh on a
    /// quiet microphone never locks it above the real speaking level.
    const UP_STEP_DB: f32 = 0.03;
    const DOWN_STEP_DB: f32 = 0.08;
    /// How far the first reference may be above the plain mean: a shout that comes just before it is
    /// set counts for the few frames it lasted, not for the whole second before.
    const FIRST_ABOVE_MEAN_DB: f32 = 4.0;

    /// One more frame of speech at this level. It never falls while friends are heard.
    pub(super) fn heard(&mut self, level_db: f32, far_active: bool) {
        self.idle_frames = 0;
        if self.speech_frames == 0 {
            self.average_db = level_db;
            self.mean_db = level_db;
        } else {
            let alpha = if level_db > self.average_db { 0.20 } else { 0.06 };
            self.average_db += alpha * (level_db - self.average_db);
        }
        self.speech_frames = self.speech_frames.saturating_add(1);
        self.mean_db += (level_db - self.mean_db) / self.speech_frames as f32;
        if self.speech_frames < Self::MIN_SPEECH_FRAMES {
            return;
        }
        self.db = Some(match self.db {
            None => self.average_db.min(self.mean_db + Self::FIRST_ABOVE_MEAN_DB),
            Some(prev) if self.average_db > prev => {
                prev + (0.08 * (self.average_db - prev)).min(Self::UP_STEP_DB)
            }
            Some(prev) if far_active => prev,
            Some(prev) => {
                (prev + (0.04 * (self.average_db - prev)).max(-Self::DOWN_STEP_DB)).max(-60.0)
            }
        });
    }

    /// One more frame without speech.
    pub(super) fn quiet(&mut self) {
        self.idle_frames = self.idle_frames.saturating_add(1);
        if self.idle_frames >= Self::PAUSE_FRAMES {
            self.speech_frames = 0;
        }
    }

    /// The level of the microphone was changed by hand: learn again.
    pub(super) fn forget(&mut self) {
        self.db = None;
        self.speech_frames = 0;
    }

    /// Muted, or the key was released: what was learned stays.
    pub(super) fn pause(&mut self) {
        self.speech_frames = 0;
        self.idle_frames = 0;
    }
}
