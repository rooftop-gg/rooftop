//! Sends the sounds of the soundbox to the room, over the voice or while muted.

use std::sync::atomic::Ordering;
use tokio::sync::mpsc;

use crate::audio::{FRAME_SAMPLES, SAMPLE_RATE};
use super::AudioShared;

impl AudioShared {
    pub fn set_soundbox_tx_wake(&self, tx: Option<mpsc::UnboundedSender<bool>>) {
        *self.soundbox_tx_wake_tx.lock() = tx;
    }

    /// Enqueue 48 kHz mono Soundbox PCM for real-time post-DSP LiveKit broadcast (bypasses DFN3,
    /// PauseGate, and local mic mute while keeping physical microphone 100% zeroed when muted).
    pub fn enqueue_soundbox_tx(&self, pcm: &[i16], gain: f32) {
        if pcm.is_empty() {
            return;
        }
        const MAX_TX_SAMPLES: usize = (SAMPLE_RATE as usize) * 6;
        let max_len = pcm.len().min(MAX_TX_SAMPLES);
        let mut q = self.soundbox_tx_queue.lock();
        let was_active = self.soundbox_tx_active.load(Ordering::Acquire);
        let need_preroll = !was_active
            && (self.mic_blocked() || self.is_deafened());
        // When waking from a LiveKit-muted track, prepend 40 ms of silence so the SFU processes
        // `pub_track.unmute()` before the first audible sample hits Opus (zero clipped attacks).
        let offset = if need_preroll && q.is_empty() {
            let pad = FRAME_SAMPLES * 4;
            q.resize(pad, 0);
            pad
        } else {
            0
        };
        let needed = (offset + max_len).min(MAX_TX_SAMPLES);
        if q.len() < needed {
            q.resize(needed, 0);
        }
        for (i, &s) in pcm.iter().take(needed - offset).enumerate() {
            let idx = offset + i;
            let mixed = (q[idx] as f32 / 32768.0) + (s as f32 / 32768.0) * gain;
            let limited = if mixed.abs() > 0.7 {
                mixed.signum() * (0.7 + 0.28 * ((mixed.abs() - 0.7) / 0.3).tanh())
            } else {
                mixed
            };
            q[idx] = (limited * 32767.0).clamp(-32768.0, 32767.0) as i16;
        }
        // State transition + wake notification stay serialized under `soundbox_tx_queue` lock
        // (strict lock order: queue -> wake_tx) so `pull_soundbox_tx_frame` can never race tail end.
        self.soundbox_tx_tail_frames.store(5, Ordering::Relaxed);
        if !self.soundbox_tx_active.swap(true, Ordering::AcqRel) {
            if let Some(tx) = self.soundbox_tx_wake_tx.lock().as_ref() {
                let _ = tx.send(true);
            }
        }
    }

    pub fn stop_soundbox_tx(&self) {
        let mut q = self.soundbox_tx_queue.lock();
        q.clear();
        self.soundbox_tx_tail_frames.store(0, Ordering::Relaxed);
        if self.soundbox_tx_active.swap(false, Ordering::AcqRel) {
            if let Some(tx) = self.soundbox_tx_wake_tx.lock().as_ref() {
                let _ = tx.send(false);
            }
        }
    }

    pub fn is_soundbox_tx_playing(&self) -> bool {
        self.soundbox_tx_active.load(Ordering::Acquire)
    }

    /// Mix the next 10 ms (480-sample) post-DSP Soundbox broadcast frame onto `dst`.
    /// Returns `true` while Soundbox broadcast (or its 50 ms Opus flush tail) is active.
    pub fn pull_soundbox_tx_frame(&self, dst: &mut [i16; FRAME_SAMPLES]) -> bool {
        let mut q = self.soundbox_tx_queue.lock();
        if !q.is_empty() {
            for slot in dst.iter_mut() {
                if let Some(sbx) = q.pop_front() {
                    let mixed = (*slot as f32 / 32768.0) + (sbx as f32 / 32768.0);
                    let limited = if mixed.abs() > 0.75 {
                        mixed.signum() * (0.75 + 0.23 * ((mixed.abs() - 0.75) / 0.25).tanh())
                    } else {
                        mixed
                    };
                    *slot = (limited * 32767.0).clamp(-32768.0, 32767.0) as i16;
                } else {
                    break;
                }
            }
            self.soundbox_tx_tail_frames.store(5, Ordering::Relaxed);
            return true;
        }
        if self.soundbox_tx_active.load(Ordering::Acquire) {
            let rem = self.soundbox_tx_tail_frames.load(Ordering::Relaxed);
            if rem > 1 {
                self.soundbox_tx_tail_frames.store(rem - 1, Ordering::Relaxed);
                return true;
            }
            self.soundbox_tx_tail_frames.store(0, Ordering::Relaxed);
            if self.soundbox_tx_active.swap(false, Ordering::AcqRel) {
                if let Some(tx) = self.soundbox_tx_wake_tx.lock().as_ref() {
                    let _ = tx.send(false);
                }
            }
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{audio::voice::MicDsp, recorder::CallRecorder, sounds::SoundPlayer};

    #[test]
    fn soundbox_tx_casts_while_muted_with_zero_mic_leak_and_wakes_sfu() {
        let shared = AudioShared::new(false, SoundPlayer::new(), CallRecorder::new(false, 30));
        shared.muted.store(true, Ordering::Relaxed);
        let (wake_tx, mut wake_rx) = tokio::sync::mpsc::unbounded_channel();
        shared.set_soundbox_tx_wake(Some(wake_tx));

        let mut dsp = MicDsp::new();
        let mut pcm_out = [0i16; FRAME_SAMPLES];
        let loud_mic = [0.4f32; FRAME_SAMPLES];
        // Physical mic MUST remain 100% zeroed while muted.
        let _ = dsp.process_frame(&loud_mic, true, &shared, &mut pcm_out);
        assert!(pcm_out.iter().all(|&s| s == 0), "muted mic must never leak into pcm_out");

        // Enqueue a 60 ms (6 frames) tone clip onto Soundbox TX while still muted.
        let tone: Vec<i16> = (0..(FRAME_SAMPLES * 6))
            .map(|i| {
                let t = i as f32 / SAMPLE_RATE as f32;
                ((2.0 * std::f32::consts::PI * 660.0 * t).sin() * 14_000.0) as i16
            })
            .collect();
        shared.enqueue_soundbox_tx(&tone, 0.85);
        assert!(shared.is_soundbox_tx_playing());
        assert_eq!(wake_rx.try_recv().ok(), Some(true), "SFU track must wake when muted soundbox starts");

        // First 4 frames (40 ms pre-roll) are clean silence while SFU unmutes.
        let mut non_silent_frames = 0usize;
        let mut total_frames = 0usize;
        while shared.is_soundbox_tx_playing() && total_frames < 30 {
            let _ = dsp.process_frame(&loud_mic, true, &shared, &mut pcm_out);
            assert!(pcm_out.iter().all(|&s| s == 0), "physical mic must stay zeroed during muted soundbox cast");
            let active = shared.pull_soundbox_tx_frame(&mut pcm_out);
            if total_frames < 4 {
                assert!(pcm_out.iter().all(|&s| s == 0), "pre-roll frame {total_frames} must be silent");
            }
            if pcm_out.iter().any(|&s| s.abs() > 1000) {
                non_silent_frames += 1;
            }
            total_frames += 1;
            if !active {
                break;
            }
        }
        assert!(non_silent_frames >= 5, "all tone frames must cast loudly (got {non_silent_frames})");
        assert!(!shared.is_soundbox_tx_playing());
        assert_eq!(wake_rx.try_recv().ok(), Some(false), "SFU track must re-mute after flush tail");

        // Physical mic MUST also stay 100% zeroed when deafened even if `muted == false`.
        shared.muted.store(false, Ordering::Relaxed);
        shared.deafened.store(true, Ordering::Relaxed);
        let _ = dsp.process_frame(&loud_mic, true, &shared, &mut pcm_out);
        assert!(pcm_out.iter().all(|&s| s == 0), "deafened mic must never leak into pcm_out");
        shared.deafened.store(false, Ordering::Relaxed);
        shared.muted.store(true, Ordering::Relaxed);

        // Also test immediate stop_soundbox_tx().
        shared.enqueue_soundbox_tx(&tone, 0.85);
        assert_eq!(wake_rx.try_recv().ok(), Some(true));
        shared.stop_soundbox_tx();
        assert!(!shared.is_soundbox_tx_playing());
        assert_eq!(wake_rx.try_recv().ok(), Some(false));
    }
}
