//! Keeps our own voice for hearing oneself and for recordings, and the sound of our own share for clips.

use std::sync::atomic::Ordering;

use crate::audio::SAMPLE_RATE;
use super::AudioShared;

pub(super) const SHARE_CLIP_FIRST: usize = SAMPLE_RATE as usize / 25; // 40 ms
const SHARE_CLIP_MOST: usize = SAMPLE_RATE as usize / 5;

pub(super) const HEAR_SELF_DELAY_SAMPLES: usize = (SAMPLE_RATE as usize * 35) / 100; // 350 ms delay

impl AudioShared {
    pub(crate) fn push_hear_self(&self, samples: &[i16]) {
        if !self.hear_self.load(Ordering::Relaxed) {
            let mut q = self.hear_self_buf.lock();
            if !q.is_empty() {
                q.clear();
            }
            return;
        }
        let mut q = self.hear_self_buf.lock();
        for &s in samples {
            q.push_back(s as f32 / 32768.0);
        }
        let cap = HEAR_SELF_DELAY_SAMPLES + SAMPLE_RATE as usize / 2;
        while q.len() > cap {
            q.pop_front();
        }
        drop(q);
        self.wake_output();
    }

    /// The sound of the screen we share, interleaved stereo 48 kHz.
    pub(crate) fn push_share_clip(&self, stereo: &[i16]) {
        let mut q = self.share_clip_buf.lock();
        if !self.recorder.keeps_clips() {
            q.clear();
            return;
        }
        q.extend(stereo.chunks_exact(2).map(|s| (f32::from(s[0]) + f32::from(s[1])) / 65536.0));
        if q.len() > SHARE_CLIP_MOST {
            let excess = q.len() - SHARE_CLIP_FIRST;
            q.drain(..excess);
        }
    }

    pub fn push_mic_rec(&self, samples: &[i16]) {
        if !self.recorder.is_capturing() {
            let mut q = self.mic_rec_buf.lock();
            if !q.is_empty() {
                q.clear();
            }
            return;
        }
        let mut q = self.mic_rec_buf.lock();
        for &s in samples {
            q.push_back(s as f32 / 32768.0);
        }
        let cap = SAMPLE_RATE as usize / 4;
        if q.len() > cap {
            let excess = q.len() - cap;
            q.drain(..excess);
        }
    }
}
