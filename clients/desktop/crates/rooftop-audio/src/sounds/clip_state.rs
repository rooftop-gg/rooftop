//! Audio clips in messages: what is known of them, their playback, their caches.
use super::*;

/// Number of vertical bars in an inline chat audio player waveform.
pub const CLIP_WAVEFORM_BARS: usize = 32;

/// Hard ceiling on remote audio attachment download size (matches 25 MB server limit + headroom).
pub const CLIP_MAX_DOWNLOAD_BYTES: usize = 32 * 1024 * 1024;

/// Hard ceiling on total compressed bytes kept in the in-memory LRU cache for instant replay.
pub const CLIP_RAW_CACHE_MAX_BYTES: usize = 24 * 1024 * 1024;

/// Hard ceiling on cached compressed clip entries.
pub const CLIP_RAW_CACHE_MAX_ENTRIES: usize = 16;

/// Hard ceiling on cached clip metadata entries (duration + 32-bar waveform).
pub const CLIP_META_CACHE_MAX_ENTRIES: usize = 128;

/// Hard ceiling on interleaved 48 kHz `i16` PCM samples kept for the single active chat clip
/// (~96 MiB = ~8.7 min stereo or ~17.5 min mono).
pub const CLIP_MAX_DECODED_SAMPLES: usize = 48 * 1024 * 1024;

/// Higher ceiling for local recorded calls played from the user's own Clips library
/// (2 hours of 48 kHz mono = 345.6M samples, freed immediately on stop).
pub const LOCAL_REC_MAX_DECODED_SAMPLES: usize = (SAMPLE_RATE as usize) * 60 * 120;

/// Short linear fade-in (4 ms @ 48 kHz) applied on play/resume/seek to prevent audible clicks.
pub(super) const CLIP_FADE_FRAMES: usize = (SAMPLE_RATE as usize) / 250;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipMeta {
    pub duration_ms: u64,
    pub waveform: [u8; CLIP_WAVEFORM_BARS],
    pub channels: u8,
}

#[derive(Debug, Clone)]
pub struct DecodedClip {
    /// Interleaved 48 kHz `i16` PCM (`samples.len() == total_frames * channels as usize`).
    pub samples: Arc<Vec<i16>>,
    pub channels: u8,
    pub meta: ClipMeta,
}

impl DecodedClip {
    pub fn total_frames(&self) -> usize {
        let ch = (self.channels as usize).max(1);
        self.samples.len() / ch
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ClipSnapshot {
    pub active_url: Option<String>,
    pub loading_url: Option<String>,
    pub error: Option<(String, String)>,
    pub playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub progress: f32,
    pub volume: f32,
    pub muted: bool,
    pub playback_rate: f32,
}

/// Cycle inline audio playback speed: `1.0 -> 1.5 -> 2.0 -> 1.0`.
pub fn next_clip_playback_rate(current: f32) -> f32 {
    if (current - 1.0).abs() < 0.05 {
        1.5
    } else if (current - 1.5).abs() < 0.05 {
        2.0
    } else {
        1.0
    }
}

/// Compact pill label for inline audio playback speed.
pub fn format_clip_playback_rate(rate: f32) -> &'static str {
    if (rate - 1.5).abs() < 0.05 {
        "1.5x"
    } else if (rate - 2.0).abs() < 0.05 {
        "2x"
    } else {
        "1x"
    }
}

pub(super) struct ClipPlaybackState {
    pub(super) active_url: Option<String>,
    pub(super) loading_url: Option<String>,
    pub(super) loading_gen: u64,
    pub(super) pending_seek_frac: Option<f32>,
    pub(super) error: Option<(String, String)>,
    pub(super) clip: Option<DecodedClip>,
    pub(super) frame_pos: usize,
    pub(super) frame_pos_f: f64,
    pub(super) playing: bool,
    pub(super) volume: f32,
    pub(super) muted: bool,
    pub(super) playback_rate: f32,
    pub(super) fade_in_pos: usize,
}

impl Default for ClipPlaybackState {
    fn default() -> Self {
        Self {
            active_url: None,
            loading_url: None,
            loading_gen: 0,
            pending_seek_frac: None,
            error: None,
            clip: None,
            frame_pos: 0,
            frame_pos_f: 0.0,
            playing: false,
            volume: 0.78,
            muted: false,
            playback_rate: 1.0,
            fade_in_pos: 0,
        }
    }
}

#[derive(Default)]
pub(super) struct ClipRawCache {
    pub(super) order: VecDeque<String>,
    pub(super) entries: HashMap<String, Arc<Vec<u8>>>,
    pub(super) total_bytes: usize,
}

impl ClipRawCache {
    pub(super) fn get(&mut self, url: &str) -> Option<Arc<Vec<u8>>> {
        let bytes = self.entries.get(url)?.clone();
        if let Some(pos) = self.order.iter().position(|k| k == url) {
            self.order.remove(pos);
        }
        self.order.push_back(url.to_string());
        Some(bytes)
    }

    pub(super) fn insert(&mut self, url: String, bytes: Arc<Vec<u8>>) {
        if bytes.len() > CLIP_RAW_CACHE_MAX_BYTES {
            return;
        }
        if let Some(prev) = self.entries.remove(&url) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.len());
            if let Some(pos) = self.order.iter().position(|k| k == &url) {
                self.order.remove(pos);
            }
        }
        while !self.order.is_empty()
            && (self.entries.len() >= CLIP_RAW_CACHE_MAX_ENTRIES
                || self.total_bytes + bytes.len() > CLIP_RAW_CACHE_MAX_BYTES)
        {
            if let Some(oldest) = self.order.pop_front() {
                if let Some(evicted) = self.entries.remove(&oldest) {
                    self.total_bytes = self.total_bytes.saturating_sub(evicted.len());
                }
            }
        }
        self.total_bytes += bytes.len();
        self.order.push_back(url.clone());
        self.entries.insert(url, bytes);
    }

    pub(super) fn clear(&mut self) {
        self.order.clear();
        self.entries.clear();
        self.total_bytes = 0;
    }
}

#[derive(Default)]
pub(super) struct ClipMetaCache {
    pub(super) order: VecDeque<String>,
    pub(super) entries: HashMap<String, ClipMeta>,
}

impl ClipMetaCache {
    pub(super) fn get(&self, url: &str) -> Option<ClipMeta> {
        self.entries.get(url).cloned()
    }

    pub(super) fn insert(&mut self, url: String, meta: ClipMeta) {
        if self.entries.contains_key(&url) {
            if let Some(pos) = self.order.iter().position(|k| k == &url) {
                self.order.remove(pos);
            }
        } else {
            while self.entries.len() >= CLIP_META_CACHE_MAX_ENTRIES {
                if let Some(oldest) = self.order.pop_front() {
                    self.entries.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        self.order.push_back(url.clone());
        self.entries.insert(url, meta);
    }
}
