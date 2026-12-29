//! Sound without a device: finding the sentences, and writing them as WAV.

use std::collections::VecDeque;

/// What the speech server takes.
const RATE: u32 = 16_000;
const QUIET_SECONDS: f32 = 0.7;
const LONGEST_SECONDS: f32 = 15.0;
const BEFORE_SECONDS: f32 = 0.35;
/// How loud a voice starts, and goes on. Nothing raises the sound of a desktop microphone
/// before us, as a browser does: a quiet one speaks at 0.01.
const VOICE: f32 = 0.008;
const STILL_VOICE: f32 = 0.005;

/// Listens for sentences. Its only clock is the sound itself: a late buffer never ends a sentence.
pub struct Ear {
    rate: u32,
    channels: usize,
    /// Frames judged together: 2048 at 48 kHz, the same length of time at any rate,
    /// so that the noise floor moves alike whatever buffers the device gives.
    block: usize,
    waiting: Vec<f32>,
    channel: usize,
    noise: f32,
    level: f32,
    before: VecDeque<f32>,
    talk: Vec<f32>,
    talking: bool,
    quiet: usize,
}

impl Ear {
    pub fn new(rate: u32, channels: u16) -> Self {
        let rate = rate.max(8000);
        Self {
            rate,
            channels: usize::from(channels.max(1)),
            block: (rate as usize * 2048).div_ceil(48_000),
            waiting: Vec::new(),
            channel: 0,
            noise: 0.004,
            level: 0.0,
            before: VecDeque::new(),
            talk: Vec::new(),
            talking: false,
            quiet: 0,
        }
    }

    /// Interleaved samples from -1 to 1, in buffers of any size. Gives the sentences that are over:
    /// mono, at the rate of the source.
    pub fn hear(&mut self, samples: &[f32]) -> Vec<Vec<f32>> {
        self.waiting.extend_from_slice(samples);
        let size = self.block * self.channels;
        let whole = self.waiting.len() / size * size;
        let rest = self.waiting.split_off(whole);
        let blocks = std::mem::replace(&mut self.waiting, rest);
        blocks
            .chunks_exact(size)
            .filter_map(|b| self.hear_block(b))
            .collect()
    }

    fn hear_block(&mut self, block: &[f32]) -> Option<Vec<f32>> {
        let mono = self.mono(block);
        self.level = rms(&mono);
        if !self.talking {
            if self.level > (self.noise * 2.6).max(VOICE) {
                self.talking = true;
                self.quiet = 0;
                self.talk = self.before.drain(..).collect();
                self.talk.extend(mono);
            } else {
                self.noise = self.noise * 0.96 + self.level * 0.04;
                self.before.extend(mono);
                let keep = self.samples(BEFORE_SECONDS);
                let extra = self.before.len().saturating_sub(keep);
                self.before.drain(..extra);
            }
            return None;
        }
        self.quiet = if self.level > (self.noise * 1.8).max(STILL_VOICE) {
            0
        } else {
            self.quiet + mono.len()
        };
        self.talk.extend(mono);
        let over = self.quiet > self.samples(QUIET_SECONDS)
            || self.talk.len() >= self.samples(LONGEST_SECONDS);
        over.then(|| {
            self.talking = false;
            std::mem::take(&mut self.talk)
        })
    }

    /// The channel that carries the voice. The mean would halve a microphone plugged into one
    /// side of a stereo input, and jumping at every block would click: it must be twice as loud.
    fn mono(&mut self, block: &[f32]) -> Vec<f32> {
        let of = |c: usize| {
            block
                .iter()
                .skip(c)
                .step_by(self.channels)
                .map(|s| if s.is_finite() { *s } else { 0.0 })
        };
        let mut loudest = rms(&of(self.channel).collect::<Vec<_>>()) * 2.0;
        let mut best = self.channel;
        for c in 0..self.channels {
            let level = rms(&of(c).collect::<Vec<_>>());
            if level > loudest {
                (best, loudest) = (c, level);
            }
        }
        let mono = of(best).collect();
        self.channel = best;
        mono
    }

    fn samples(&self, seconds: f32) -> usize {
        (seconds * self.rate as f32) as usize
    }

    /// The sentence being said, so far. Empty between two sentences.
    pub fn so_far(&self) -> &[f32] {
        &self.talk
    }

    pub fn talking(&self) -> bool {
        self.talking
    }

    pub fn rate(&self) -> u32 {
        self.rate
    }

    /// From 0 to 1, for the eye.
    pub fn level(&self) -> f32 {
        (self.level * 9.0).min(1.0)
    }

    /// The end of the sound: the sentence being said, if any, last buffer included.
    pub fn finish(&mut self) -> Option<Vec<f32>> {
        let rest = std::mem::take(&mut self.waiting);
        if !self.talking {
            return None;
        }
        self.talking = false;
        let mono = self.mono(&rest);
        self.talk.extend(mono);
        Some(std::mem::take(&mut self.talk)).filter(|t| !t.is_empty())
    }
}

fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

/// A quiet voice made louder, up to six times, for the server to hear it. Near silence stays so.
pub(crate) fn raise(samples: &mut [f32]) {
    let peak = samples.iter().fold(0.0f32, |most, s| most.max(s.abs()));
    if peak > 0.004 && peak < 0.55 {
        let gain = (0.55 / peak).min(6.0);
        samples.iter_mut().for_each(|s| *s *= gain);
    }
}

/// Mono samples at `rate` as a 16 kHz mono 16-bit WAV. Each sample written is the mean of those
/// it stands for: picking one of three would fold hiss into the voice.
pub fn wav(samples: &[f32], rate: u32) -> Vec<u8> {
    let step = f64::from(rate.max(1)) / f64::from(RATE);
    let count = (samples.len() as f64 / step) as usize;
    let bytes = (count * 2) as u32;
    let mut out = Vec::with_capacity(44 + count * 2);
    out.extend(b"RIFF");
    out.extend((36 + bytes).to_le_bytes());
    out.extend(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes()); // PCM
    out.extend(1u16.to_le_bytes()); // mono
    out.extend(RATE.to_le_bytes());
    out.extend((RATE * 2).to_le_bytes());
    out.extend(2u16.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend(b"data");
    out.extend(bytes.to_le_bytes());
    for i in 0..count {
        let from = ((i as f64 * step) as usize).min(samples.len() - 1);
        let to = (((i + 1) as f64 * step) as usize).clamp(from + 1, samples.len());
        let mean = samples[from..to].iter().sum::<f32>() / (to - from) as f32;
        out.extend(((mean.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
    }
    out
}
