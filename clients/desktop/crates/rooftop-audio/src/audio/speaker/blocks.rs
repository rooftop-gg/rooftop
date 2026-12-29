//! Gives the speaker the blocks it asks for, at its own sample rate.

use std::{collections::VecDeque, sync::{Arc, atomic::Ordering}};

use crate::audio::{
    FRAME_SAMPLES, SAMPLE_RATE, device::stream::Heartbeat, resample::WebRtcResampler,
    shared::{AudioShared, mix::OutputScratch},
};
#[cfg(target_os = "windows")]
use crate::audio::thread_priority::{MmcssGuard, WINDOWS_MMCSS_TASK, should_engage_speaker_mmcss};

pub(super) struct SpeakerBlocks {
    shared: Arc<AudioShared>,
    beat: Arc<Heartbeat>,
    rate: u32,
    has_played: bool,
    scratch: OutputScratch,
    resampler: WebRtcResampler,
    /// What was made at `rate` and not asked for yet, left then right.
    ready: VecDeque<i16>,
    pcm_48k: Vec<i16>,
    pcm_out: Vec<i16>,
    #[cfg(target_os = "windows")]
    priority: Option<MmcssGuard>,
}

impl SpeakerBlocks {
    pub(super) fn new(shared: Arc<AudioShared>, rate: u32, beat: Arc<Heartbeat>) -> Self {
        Self {
            shared,
            beat,
            rate: rate.max(1),
            has_played: false,
            scratch: OutputScratch::default(),
            resampler: WebRtcResampler::new(SAMPLE_RATE, rate, 2),
            ready: VecDeque::with_capacity(8192),
            pcm_48k: Vec::with_capacity(FRAME_SAMPLES * 2),
            pcm_out: Vec::with_capacity(4096),
            #[cfg(target_os = "windows")]
            priority: None,
        }
    }

    pub(super) fn fill(&mut self, left: &mut [f32], right: &mut [f32]) {
        #[cfg(target_os = "windows")]
        if should_engage_speaker_mmcss(self.shared.is_live_call_active()) {
            self.priority
                .get_or_insert_with(|| MmcssGuard::enter(WINDOWS_MMCSS_TASK, true));
        } else if self.priority.is_some() {
            self.priority = None;
        }
        self.beat.beat();
        if !std::mem::replace(&mut self.has_played, true) {
            let (frames, rate) = (left.len(), self.rate);
            eprintln!("[rooftop-native] speaker callback active frames={frames} rate={rate}");
        }
        if self.rate == SAMPLE_RATE {
            self.shared.pull_mixed_block(left, right, &mut self.scratch);
            return;
        }
        // The size of the block once at 48 kHz, for the queues of friends.
        let frames_48k = left.len() as u64 * SAMPLE_RATE as u64 / self.rate as u64;
        self.shared.max_callback_frames.fetch_max(
            frames_48k.clamp(FRAME_SAMPLES as u64, SAMPLE_RATE as u64) as usize,
            Ordering::Relaxed,
        );
        while self.ready.len() < left.len() * 2 {
            let (mut l, mut r) = ([0.0; FRAME_SAMPLES], [0.0; FRAME_SAMPLES]);
            self.shared.pull_mixed_block(&mut l, &mut r, &mut self.scratch);
            self.pcm_48k.clear();
            self.pcm_48k.extend(
                l.iter()
                    .zip(&r)
                    .flat_map(|(l, r)| [l, r])
                    .map(|s| (s.clamp(-1.0, 1.0) * 32767.0) as i16),
            );
            self.pcm_out.clear();
            self.resampler.process_i16(&self.pcm_48k, &mut self.pcm_out);
            self.ready.extend(&self.pcm_out);
        }
        for (l, r) in left.iter_mut().zip(right) {
            *l = self.ready.pop_front().unwrap_or(0) as f32 / 32768.0;
            *r = self.ready.pop_front().unwrap_or(0) as f32 / 32768.0;
        }
    }
}
