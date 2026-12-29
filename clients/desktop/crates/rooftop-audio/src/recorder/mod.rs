use parking_lot::Mutex;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs::File,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use crate::audio::SAMPLE_RATE;
use rooftop_core::{i18n::Lang, store::{SavedClip, clips_dir}};

// One file per subject (they were here: what was private is pub(super)).
mod rec_signal;
mod save;
mod clip_text;
pub use self::{
    rec_signal::*,
    save::*,
    clip_text::*,
};

/// Recording sample rate for calls (48 kHz fullband Opus, matching instant clips and voice streams).
pub const VOICE_REC_SAMPLE_RATE: u32 = SAMPLE_RATE;
const CHUNK_SAMPLES_48K: usize = VOICE_REC_SAMPLE_RATE as usize; // 1 s = 96 KB per chunk
const MAX_RECORD_SAMPLES_48K: usize = (VOICE_REC_SAMPLE_RATE as usize) * 60 * 60 * 4; // 4-hour safety cap

/// Ogg/Opus target bitrates: 48 kbps fullband Audio for both call recordings (~32 MB / 90 min)
/// and 15-60 s instant clips (~180 KB / 30 s).
pub const MEETING_OPUS_BITRATE_BPS: i32 = 48_000;
pub const CLIP_OPUS_BITRATE_BPS: i32 = 48_000;

static SHUTDOWN_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Complete recording snapshot swapped out atomically on stop (zero disk I/O on UI/audio threads).
pub struct RecordedSession {
    pub chunks_48k: Vec<Vec<i16>>,
    pub started_at_ms: u64,
    pub ended_at_ms: u64,
    pub is_dm: bool,
    pub server_url: Option<String>,
    pub channel_id: Option<String>,
    pub channel_name: Option<String>,
}

/// Client-side audio recorder (48 kHz fullband -> Ogg/Opus 48 kbps) and rolling 15s/30s/60s instant clip ring buffer (48 kHz mono -> Ogg/Opus 48 kbps).
/// Audio-thread writes are non-blocking (`try_lock`); Opus encoding & disk I/O run off the UI thread.
pub struct CallRecorder {
    recording: AtomicBool,
    paused: AtomicBool,
    clip_enabled: AtomicBool,
    video_clip_enabled: AtomicBool,
    clip_secs: AtomicU64,
    video_clip_secs: AtomicU64,
    recorded_frames: AtomicU64,
    started_at_ms: AtomicU64,
    recorded_chunks: Mutex<Vec<Vec<i16>>>,
    channel_meta: Mutex<(Option<String>, Option<String>, Option<String>, bool)>,
    ring_buffer: Mutex<VecDeque<i16>>,
    /// The call whose sound the clip buffer holds.
    ring_call: Mutex<Option<String>>,
    no_clips_peers: Mutex<HashSet<String>>,
}

impl CallRecorder {
    pub fn new(clip_enabled: bool, clip_secs: u64) -> Arc<Self> {
        Arc::new(Self {
            recording: AtomicBool::new(false),
            paused: AtomicBool::new(false),
            clip_enabled: AtomicBool::new(clip_enabled),
            video_clip_enabled: AtomicBool::new(false),
            clip_secs: AtomicU64::new(clip_secs.clamp(15, 60)),
            video_clip_secs: AtomicU64::new(30),
            recorded_frames: AtomicU64::new(0),
            started_at_ms: AtomicU64::new(0),
            recorded_chunks: Mutex::new(Vec::new()),
            channel_meta: Mutex::new((None, None, None, false)),
            ring_buffer: Mutex::new(VecDeque::with_capacity(SAMPLE_RATE as usize * 30)),
            ring_call: Mutex::new(None),
            no_clips_peers: Mutex::new(HashSet::new()),
        })
    }

    pub fn set_clip_config(&self, enabled: bool, secs: u64) {
        self.clip_enabled.store(enabled, Ordering::Relaxed);
        self.clip_secs.store(secs.clamp(15, 60), Ordering::Relaxed);
        if !self.keeps_clips() {
            self.ring_buffer.lock().clear();
        }
    }

    pub fn set_video_clip_config(&self, enabled: bool, secs: u64) {
        self.video_clip_enabled.store(enabled, Ordering::Relaxed);
        self.video_clip_secs.store(secs.clamp(15, 90), Ordering::Relaxed);
        if !self.keeps_clips() {
            self.ring_buffer.lock().clear();
        }
    }

    pub fn keeps_clips(&self) -> bool {
        self.clip_enabled.load(Ordering::Relaxed) || self.video_clip_enabled.load(Ordering::Relaxed)
    }

    fn effective_ring_secs(&self) -> u64 {
        let a = if self.clip_enabled.load(Ordering::Relaxed) {
            self.clip_secs.load(Ordering::Relaxed)
        } else {
            0
        };
        let v = if self.video_clip_enabled.load(Ordering::Relaxed) {
            self.video_clip_secs.load(Ordering::Relaxed)
        } else {
            0
        };
        a.max(v).clamp(15, 90)
    }

    /// Update the set of peer IDs who opted out of local clip recording (`noClips: true`).
    pub fn set_no_clips_peers(&self, peers: HashSet<String>) {
        *self.no_clips_peers.lock() = peers;
    }

    /// Non-blocking snapshot guard for the real-time audio callback.
    pub fn try_lock_no_clips_peers(&self) -> Option<parking_lot::MutexGuard<'_, HashSet<String>>> {
        self.no_clips_peers.try_lock()
    }

    /// Check whether a peer is currently excluded from local clip recording.
    pub fn is_peer_excluded_from_clips(&self, peer_id: &str) -> bool {
        self.no_clips_peers.lock().contains(peer_id)
    }

    pub fn is_recording(&self) -> bool {
        self.recording.load(Ordering::Relaxed)
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::Relaxed)
    }

    pub fn is_capturing(&self) -> bool {
        (self.recording.load(Ordering::Relaxed) && !self.paused.load(Ordering::Relaxed))
            || self.keeps_clips()
    }

    /// Lock-free elapsed recording duration in seconds (safe to call from UI render every frame).
    pub fn duration_secs(&self) -> u64 {
        self.recorded_frames.load(Ordering::Relaxed) / VOICE_REC_SAMPLE_RATE as u64
    }

    /// Lock-free elapsed recording duration in milliseconds.
    pub fn duration_ms(&self) -> u64 {
        (self.recorded_frames.load(Ordering::Relaxed) * 1000) / VOICE_REC_SAMPLE_RATE as u64
    }

    #[cfg(test)]
    pub fn start_recording(&self) {
        self.start_recording_in_room(None, None, None, false);
    }

    pub fn start_recording_in_room(
        &self,
        server_url: Option<String>,
        channel_id: Option<String>,
        channel_name: Option<String>,
        is_dm: bool,
    ) {
        self.recorded_chunks.lock().clear();
        *self.channel_meta.lock() = (server_url, channel_id, channel_name, is_dm);
        self.recorded_frames.store(0, Ordering::Relaxed);
        let now_ms = now_epoch_ms();
        self.started_at_ms.store(now_ms, Ordering::Relaxed);
        self.paused.store(false, Ordering::Relaxed);
        self.recording.store(true, Ordering::SeqCst);
    }

    pub fn toggle_pause(&self) {
        if self.recording.load(Ordering::Relaxed) {
            let next = !self.paused.load(Ordering::Relaxed);
            self.paused.store(next, Ordering::Relaxed);
        }
    }

    /// Feed a block of 48 kHz mono samples using non-blocking `try_lock` so the real-time speaker
    /// callback thread never stalls waiting on UI or disk-save snapshots.
    #[cfg(test)]
    pub fn push_mixed_block(&self, samples: &[f32]) {
        self.push_mixed_blocks(samples, samples);
    }

    /// Feed separate 48 kHz mono blocks for full recording (`rec_samples`) and the instant-clip
    /// ring buffer (`clip_samples`, which excludes peers with `noClips: true`).
    pub fn push_mixed_blocks(&self, rec_samples: &[f32], clip_samples: &[f32]) {
        if rec_samples.is_empty() && clip_samples.is_empty() {
            return;
        }
        let rec = self.recording.load(Ordering::Relaxed) && !self.paused.load(Ordering::Relaxed);
        let clip = self.keeps_clips();
        if !rec && !clip {
            return;
        }
        if rec && !rec_samples.is_empty() {
            if let Some(mut chunks) = self.recorded_chunks.try_lock() {
                // Re-check under the lock so a concurrent `take_session_for_save()` cannot
                // leave stray frames or non-zero `recorded_frames` after stop.
                if self.recording.load(Ordering::Acquire) && !self.paused.load(Ordering::Relaxed) {
                    let cur_total = self.recorded_frames.load(Ordering::Relaxed) as usize;
                    if cur_total < MAX_RECORD_SAMPLES_48K {
                        let max_add = (MAX_RECORD_SAMPLES_48K - cur_total).min(rec_samples.len());
                        let mut written = 0usize;
                        for &s in &rec_samples[..max_add] {
                            let need_new = chunks
                                .last()
                                .map(|c| c.len() >= CHUNK_SAMPLES_48K)
                                .unwrap_or(true);
                            if need_new {
                                chunks.push(Vec::with_capacity(CHUNK_SAMPLES_48K));
                            }
                            let dst = chunks.last_mut().unwrap();
                            dst.push((s * 32767.0).clamp(-32768.0, 32767.0) as i16);
                            written += 1;
                        }
                        if written > 0 {
                            self.recorded_frames
                                .fetch_add(written as u64, Ordering::Relaxed);
                        }
                    }
                }
            }
        }
        if clip && !clip_samples.is_empty() {
            let max_len = (self.effective_ring_secs() as usize) * (SAMPLE_RATE as usize);
            if let Some(mut ring) = self.ring_buffer.try_lock() {
                for &s in clip_samples {
                    ring.push_back((s * 32767.0).clamp(-32768.0, 32767.0) as i16);
                }
                if ring.len() > max_len {
                    let excess = ring.len() - max_len;
                    ring.drain(..excess);
                }
            }
        }
    }

    /// Instant O(1) stop & ownership swap (zero disk I/O on UI thread). Pass result to
    /// `spawn_save_session` on a background blocking thread.
    pub fn take_session_for_save(&self) -> RecordedSession {
        let mut chunks_guard = self.recorded_chunks.lock();
        self.recording.store(false, Ordering::Release);
        self.paused.store(false, Ordering::Relaxed);
        self.recorded_frames.store(0, Ordering::Relaxed);
        let chunks_48k = std::mem::take(&mut *chunks_guard);
        drop(chunks_guard);
        let (server_url, channel_id, channel_name, is_dm) = std::mem::take(&mut *self.channel_meta.lock());
        let started_at_ms = self.started_at_ms.swap(0, Ordering::Relaxed);
        let ended_at_ms = now_epoch_ms().max(started_at_ms);
        RecordedSession {
            chunks_48k,
            started_at_ms,
            ended_at_ms,
            is_dm,
            server_url,
            channel_id,
            channel_name,
        }
    }

    /// A call opens, the one before it closed: a clip never holds two calls. The same call come back keeps its last seconds.
    pub fn open_call(&self, call: String) {
        let mut held = self.ring_call.lock();
        if held.as_deref() != Some(call.as_str()) {
            self.ring_buffer.lock().clear();
            *held = Some(call);
        }
    }

    /// The call was left, not cut: its last seconds can still be clipped, until any call opens, this one included.
    pub fn close_call(&self) {
        *self.ring_call.lock() = None;
    }

    /// Snapshot the full rolling 48 kHz audio ring buffer (used for video clips).
    pub fn snapshot_kept(&self) -> Vec<i16> {
        let ring = self.ring_buffer.lock();
        let (a, b) = ring.as_slices();
        let mut out = Vec::with_capacity(a.len() + b.len());
        out.extend_from_slice(a);
        out.extend_from_slice(b);
        out
    }

    /// Snapshot the trailing `clip_secs` of the 48 kHz instant audio clip ring buffer.
    pub fn snapshot_instant_clip(&self) -> Vec<i16> {
        let want = (self.clip_secs.load(Ordering::Relaxed) as usize) * (SAMPLE_RATE as usize);
        let ring = self.ring_buffer.lock();
        let skip = ring.len().saturating_sub(want);
        let (a, b) = ring.as_slices();
        let mut out = Vec::with_capacity(ring.len().saturating_sub(skip));
        if skip < a.len() {
            out.extend_from_slice(&a[skip..]);
            out.extend_from_slice(b);
        } else {
            out.extend_from_slice(&b[skip - a.len()..]);
        }
        out
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests;
