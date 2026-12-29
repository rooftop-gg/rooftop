//! Zero-transcode encoded-bitstream ring buffer for instant video clips.
//!
//! Instead of re-encoding decoded video on the CPU, we tap the already-encoded WebRTC bitstream
//! on the cleartext side of `FrameCryptor` (`Encoder -> Tap -> E2EE` on sender, `E2EE -> Tap -> Decoder`
//! on receiver) with a single atomic guard when disabled (~0% CPU idle, < 1% CPU active).
//!
//! At cut time, H.264 / AV1 packets are remuxed directly into a faststart `.mp4` (`moov` before
//! `mdat`) with once-encoded AAC-LC audio so every clip plays natively on iPhone/Safari, macOS,
//! Windows, Linux, and Android without ever touching a software video encoder.

use std::{
    collections::{HashMap, HashSet, VecDeque},
    sync::{
        Arc, OnceLock, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use livekit::webrtc::video_frame::I420Buffer;
use parking_lot::Mutex;

use super::{
    aac::{AAC_SAMPLE_RATE, encode_aac_lc_mono_48k},
    mp4::{
        H264Config, VideoSample, VideoTrackConfig, annex_b_to_avcc, extract_h264_sps_pps_prefix,
        mux_mp4, parse_av1_sequence_header, parse_h264_sps_dimensions,
    },
    stats::encode_i420_preview_jpeg,
    webm,
};

/// The screen we share, among the streams kept.
pub const OWN: &str = "self";
/// Zero-transcode bitstream clips work on Windows, Linux, and macOS alike.
pub const HAS_PICTURE: bool = true;
/// Rolling history window (90 s on >= 12 GB RAM, 30 s on low-RAM machines).
pub const KEPT_MS: u64 = 90_000;
pub const LOW_RAM_KEPT_MS: u64 = 30_000;
pub const SHORTEST_MS: u64 = 5_000;
/// Maximum exported clip duration (60 s on >= 12 GB RAM, 30 s on low-RAM machines).
pub const LONGEST_MS: u64 = 60_000;
pub const LOW_RAM_LONGEST_MS: u64 = 30_000;
/// Default trim selection length when opening the clip modal (30 s fits cleanly under 25 MB at 1080p60).
pub const DEFAULT_CLIP_MS: u64 = 30_000;
/// Hard output cap leaving headroom under `UPLOAD_MAX` (25 MB) for AES-256-GCM encryption framing.
pub const MAX_CLIP_BYTES: usize = 24 * 1024 * 1024;
/// Periodic local screenshare keyframe cadence when clips are armed (5 s = <= 5 s cut granularity).
pub const CLIP_KEYFRAME_INTERVAL_MS: u64 = 5_000;
/// Hard total RAM cap for encoded packet buffers across all watched streams.
pub const HIGH_RAM_BUDGET_BYTES: usize = 64 * 1024 * 1024;
pub const LOW_RAM_BUDGET_BYTES: usize = 32 * 1024 * 1024;
const LOW_RAM_THRESHOLD_BYTES: u64 = 10 * 1024 * 1024 * 1024; // <= 10 GB -> 32 MB / 30 s tier
/// Max simultaneously buffered video streams (caps worst-case RAM & thumbnail work).
const MAX_BUFFERED_STREAMS: usize = 2;
/// Thumbnail capture cadence for the trim scrubber filmstrip (1 fps = ~0.03% CPU).
const THUMB_EVERY_MS: u64 = 1_000;
/// If the active simulcast top layer produces no frames for this long, allow failover to a lower layer.
const LAYER_STALE_MS: u64 = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum EncodedCodec {
    Unknown = 0,
    H264 = 1,
    Av1 = 2,
    Vp8 = 3,
    Vp9 = 4,
    H265 = 5,
}

impl EncodedCodec {
    pub fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::H264,
            2 => Self::Av1,
            3 => Self::Vp8,
            4 => Self::Vp9,
            5 => Self::H265,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MemoryTier {
    pub total_ram_bytes: u64,
    pub low_ram: bool,
    pub budget_bytes: usize,
    pub kept_ms: u64,
    pub longest_ms: u64,
}

pub fn memory_tier_for_bytes(total_ram_bytes: u64) -> MemoryTier {
    let low_ram = total_ram_bytes > 0 && total_ram_bytes <= LOW_RAM_THRESHOLD_BYTES;
    MemoryTier {
        total_ram_bytes,
        low_ram,
        budget_bytes: if low_ram { LOW_RAM_BUDGET_BYTES } else { HIGH_RAM_BUDGET_BYTES },
        kept_ms: if low_ram { LOW_RAM_KEPT_MS } else { KEPT_MS },
        longest_ms: if low_ram { LOW_RAM_LONGEST_MS } else { LONGEST_MS },
    }
}

pub fn detect_system_ram_bytes() -> u64 {
    #[cfg(target_os = "linux")]
    {
        if let Ok(meminfo) = std::fs::read_to_string("/proc/meminfo") {
            for line in meminfo.lines() {
                if let Some(rest) = line.strip_prefix("MemTotal:") {
                    if let Some(kb) = rest.split_whitespace().next().and_then(|s| s.parse::<u64>().ok()) {
                        return kb.saturating_mul(1024);
                    }
                }
            }
        }
        0
    }
    #[cfg(target_os = "macos")]
    {
        unsafe extern "C" {
            fn sysctlbyname(
                name: *const std::ffi::c_char,
                oldp: *mut std::ffi::c_void,
                oldlenp: *mut usize,
                newp: *const std::ffi::c_void,
                newlen: usize,
            ) -> std::ffi::c_int;
        }
        let mut mem: u64 = 0;
        let mut len = std::mem::size_of::<u64>();
        let ok = unsafe {
            sysctlbyname(
                c"hw.memsize".as_ptr(),
                (&mut mem as *mut u64).cast(),
                &mut len,
                std::ptr::null(),
                0,
            )
        };
        if ok == 0 { mem } else { 0 }
    }
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 {
            status.ullTotalPhys
        } else {
            0
        }
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
    {
        0
    }
}

pub fn host_memory_tier() -> MemoryTier {
    static TIER: OnceLock<MemoryTier> = OnceLock::new();
    *TIER.get_or_init(|| memory_tier_for_bytes(detect_system_ram_bytes()))
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum PacketConfig {
    Mp4(VideoTrackConfig),
    Vp8 { width: u16, height: u16 },
}

#[derive(Clone)]
struct Packet {
    at_ms: u64,
    key: bool,
    config_idx: usize,
    data: Arc<Vec<u8>>,
}

struct LayerInfo {
    area: u32,
    simulcast_idx: u8,
    last_seen_ms: u64,
}

struct Ring {
    configs: Vec<PacketConfig>,
    packets: VecDeque<Packet>,
    total_bytes: usize,
    small: VecDeque<(u64, Vec<u8>)>,
    last_small_ms: Option<u64>,
    /// Cached H.264 parameter sets (some encoders emit SPS/PPS only on the first IDR).
    last_sps: Option<Vec<u8>>,
    last_pps: Option<Vec<u8>>,
    last_av1: Option<super::mp4::Av1Config>,
    /// Cached active config index so delta P-frames do zero SPS parsing / zero byte scanning.
    last_config_idx: Option<usize>,
    /// Monotonic base anchor for incoming arrival timestamps.
    origin_us: Option<u64>,
    last_at_ms: u64,
    /// Sender simulcast layer tracking: keep only the highest-resolution active layer.
    active_ssrc: Option<u32>,
    layers: HashMap<u32, LayerInfo>,
}

impl Ring {
    fn new() -> Self {
        Self {
            configs: Vec::new(),
            packets: VecDeque::new(),
            total_bytes: 0,
            small: VecDeque::new(),
            last_small_ms: None,
            last_sps: None,
            last_pps: None,
            last_av1: None,
            last_config_idx: None,
            origin_us: None,
            last_at_ms: 0,
            active_ssrc: None,
            layers: HashMap::new(),
        }
    }

    fn intern_config(&mut self, cfg: PacketConfig) -> usize {
        if let Some(pos) = self.configs.iter().position(|c| c == &cfg) {
            pos
        } else {
            self.configs.push(cfg);
            self.configs.len() - 1
        }
    }

    fn should_accept_layer(
        &mut self,
        is_sender: bool,
        ssrc: u32,
        simulcast_idx: u8,
        width: u16,
        height: u16,
        is_key: bool,
        at_ms: u64,
    ) -> bool {
        if !is_sender {
            return true;
        }
        let area = u32::from(width).saturating_mul(u32::from(height));
        self.layers.insert(ssrc, LayerInfo { area, simulcast_idx, last_seen_ms: at_ms });

        match self.active_ssrc {
            None => {
                if !is_key {
                    return false;
                }
                self.active_ssrc = Some(ssrc);
                true
            }
            Some(active) if active == ssrc => true,
            Some(active) => {
                let active_info = self.layers.get(&active);
                let active_stale = active_info.is_none_or(|i| at_ms.saturating_sub(i.last_seen_ms) >= LAYER_STALE_MS);
                let better = active_info.is_none_or(|i| {
                    area > i.area || (area == i.area && simulcast_idx > i.simulcast_idx)
                });
                if is_key && (better || active_stale) {
                    self.active_ssrc = Some(ssrc);
                    true
                } else {
                    false
                }
            }
        }
    }

    fn push_packet(&mut self, packet: Packet, kept_ms: u64, max_bytes: usize) {
        // Never start an empty ring on a delta frame (unplayable without preceding IDR).
        if self.packets.is_empty() && !packet.key {
            return;
        }
        let oldest = packet.at_ms.saturating_sub(kept_ms);
        self.total_bytes = self.total_bytes.saturating_add(packet.data.len());
        self.packets.push_back(packet);

        // Evict oldest GOPs first while exceeding time window or hard RAM cap.
        while self.packets.len() > 1 {
            let over_time = self.packets.front().is_some_and(|p| p.at_ms < oldest);
            let over_ram = self.total_bytes > max_bytes;
            if !over_time && !over_ram {
                break;
            }
            let Some(next_key) = self.packets.iter().skip(1).position(|p| p.key).map(|i| i + 1) else {
                // Single huge GOP exceeds hard RAM cap: drop whole ring rather than growing unboundedly.
                if self.total_bytes > max_bytes {
                    self.packets.clear();
                    self.total_bytes = 0;
                    self.small.clear();
                }
                break;
            };
            // For time-based eviction, keep the GOP covering `oldest` if next_key is past `oldest`
            // unless we are over the RAM cap (RAM cap always wins).
            if !over_ram && self.packets[next_key].at_ms > oldest {
                break;
            }
            for dropped in self.packets.drain(..next_key) {
                self.total_bytes = self.total_bytes.saturating_sub(dropped.data.len());
            }
        }

        let first = self.packets.front().map_or(0, |p| p.at_ms);
        while self.small.front().is_some_and(|(at, _)| *at < first) {
            self.small.pop_front();
        }
    }

    fn push_encoded(
        &mut self,
        codec: EncodedCodec,
        is_sender: bool,
        is_key: bool,
        ssrc: u32,
        simulcast_idx: u8,
        width: u16,
        height: u16,
        arrival_us: u64,
        data: &[u8],
        kept_ms: u64,
        max_bytes: usize,
    ) {
        if data.is_empty() {
            return;
        }
        let origin = *self.origin_us.get_or_insert(arrival_us);
        let raw_ms = arrival_us.saturating_sub(origin) / 1_000;
        let at_ms = if self.packets.is_empty() {
            raw_ms
        } else {
            raw_ms.max(self.last_at_ms.saturating_add(1))
        };

        if !self.should_accept_layer(is_sender, ssrc, simulcast_idx, width, height, is_key, at_ms) {
            return;
        }

        // Hot path: store raw compressed WebRTC bitstream with ONE memcpy and zero P-frame scanning!
        // Annex-B -> AVCC conversion happens strictly once at clip-cut time.
        let (key, config_idx) = match codec {
            EncodedCodec::H264 => {
                if is_key || self.last_config_idx.is_none() {
                    let (sps, pps, has_idr) = extract_h264_sps_pps_prefix(data);
                    let mut changed = false;
                    if let Some(s) = sps {
                        if self.last_sps.as_ref() != Some(&s) {
                            self.last_sps = Some(s);
                            changed = true;
                        }
                    }
                    if let Some(p) = pps {
                        if self.last_pps.as_ref() != Some(&p) {
                            self.last_pps = Some(p);
                            changed = true;
                        }
                    }
                    let (Some(sps), Some(pps)) = (self.last_sps.as_ref(), self.last_pps.as_ref()) else {
                        return;
                    };
                    let idx = if changed || self.last_config_idx.is_none() {
                        let (sps_w, sps_h) = parse_h264_sps_dimensions(sps).unwrap_or((width.max(2), height.max(2)));
                        let w = if sps_w >= 2 { sps_w } else { width.max(2) };
                        let h = if sps_h >= 2 { sps_h } else { height.max(2) };
                        let cfg = PacketConfig::Mp4(VideoTrackConfig::H264(H264Config {
                            sps: sps.clone(),
                            pps: pps.clone(),
                            width: w,
                            height: h,
                        }));
                        let idx = self.intern_config(cfg);
                        self.last_config_idx = Some(idx);
                        idx
                    } else {
                        self.last_config_idx.unwrap()
                    };
                    (is_key || has_idr, idx)
                } else {
                    (false, self.last_config_idx.unwrap())
                }
            }
            EncodedCodec::Av1 => {
                if is_key || self.last_config_idx.is_none() {
                    if let Some(seq) = parse_av1_sequence_header(data, width, height) {
                        let changed = self.last_av1.as_ref() != Some(&seq);
                        self.last_av1 = Some(seq.clone());
                        if changed || self.last_config_idx.is_none() {
                            let idx = self.intern_config(PacketConfig::Mp4(VideoTrackConfig::Av1(seq)));
                            self.last_config_idx = Some(idx);
                        }
                    }
                }
                let Some(idx) = self.last_config_idx else {
                    return;
                };
                (is_key, idx)
            }
            EncodedCodec::Vp8 => {
                let idx = if is_key || self.last_config_idx.is_none() {
                    let w = width.max(2);
                    let h = height.max(2);
                    let idx = self.intern_config(PacketConfig::Vp8 { width: w, height: h });
                    self.last_config_idx = Some(idx);
                    idx
                } else {
                    self.last_config_idx.unwrap()
                };
                (is_key, idx)
            }
            EncodedCodec::Vp9 | EncodedCodec::H265 | EncodedCodec::Unknown => return,
        };

        self.last_at_ms = at_ms;
        self.push_packet(
            Packet { at_ms, key, config_idx, data: Arc::new(data.to_vec()) },
            kept_ms,
            max_bytes,
        );
    }

    fn push_thumbnail(&mut self, mut i420: I420Buffer, now_ms: u64) {
        if self.last_small_ms.is_some_and(|last| now_ms.saturating_sub(last) < THUMB_EVERY_MS) {
            return;
        }
        if let Some(jpeg) = encode_i420_preview_jpeg(&mut i420) {
            self.last_small_ms = Some(now_ms);
            self.small.push_back((now_ms, jpeg));
            while self.small.len() > 96 {
                self.small.pop_front();
            }
        }
    }
}

/// Output of `Held::cut_clip`: ready to save locally or send as a Rooftop chat attachment.
#[derive(Debug, Clone)]
pub struct CutClip {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
    pub ext: &'static str,
    pub width: u32,
    pub height: u32,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CutError {
    Empty,
    TooLarge { bytes: usize, max_bytes: usize },
    MuxFailed,
}

/// Snapshot of a stream's encoded ring taken when the user clicks Clip.
/// Immutable: trimming and re-cutting never affects live streaming or copies video frames again.
pub struct Held {
    configs: Vec<PacketConfig>,
    packets: Vec<Packet>,
    small: Vec<(u64, Vec<u8>)>,
    /// Call audio, mono 48 kHz `i16`, ending at `end_ms`.
    sound: Vec<i16>,
    end_ms: u64,
    longest_ms: u64,
}

impl Held {
    pub fn length_ms(&self) -> u64 {
        self.packets.first().map_or(0, |p| self.end_ms.saturating_sub(p.at_ms))
    }

    pub fn longest_ms(&self) -> u64 {
        self.longest_ms
    }

    /// Keyframe at or before `ms` (relative to start of held buffer).
    pub fn start_before(&self, ms: u64) -> u64 {
        let origin = self.packets.first().map_or(0, |p| p.at_ms);
        self.packets
            .iter()
            .filter(|p| p.key)
            .map(|p| p.at_ms - origin)
            .take_while(|at| *at <= ms)
            .last()
            .unwrap_or(0)
    }

    /// Keyframe at or after `ms` (relative to start of held buffer).
    pub fn start_after(&self, ms: u64) -> u64 {
        let origin = self.packets.first().map_or(0, |p| p.at_ms);
        self.packets
            .iter()
            .filter(|p| p.key)
            .map(|p| p.at_ms - origin)
            .find(|at| *at >= ms)
            .unwrap_or_else(|| self.start_before(ms))
    }

    /// Lightweight JPEG filmstrip frames with relative timestamps.
    pub fn pictures(&self) -> impl Iterator<Item = (u64, &[u8])> {
        let origin = self.packets.first().map_or(0, |p| p.at_ms);
        self.small.iter().map(move |(at, jpeg)| (at.saturating_sub(origin), jpeg.as_slice()))
    }

    /// Mono 48 kHz call audio corresponding to `[from_ms..to_ms]` for local preview replay.
    pub fn heard(&self, from_ms: u64, to_ms: u64) -> Vec<i16> {
        self.sound_between(from_ms, to_ms.saturating_sub(from_ms)).to_vec()
    }

    /// Default output extension for this clip (`"mp4"` for H.264/AV1, `"webm"` for VP8).
    pub fn ext(&self) -> &'static str {
        match self.packets.last().and_then(|p| self.configs.get(p.config_idx)) {
            Some(PacketConfig::Vp8 { .. }) => "webm",
            _ => "mp4",
        }
    }

    /// Default MIME type (`"video/mp4"` for H.264/AV1, `"video/webm"` for VP8).
    pub fn mime(&self) -> &'static str {
        match self.packets.last().and_then(|p| self.configs.get(p.config_idx)) {
            Some(PacketConfig::Vp8 { .. }) => "video/webm",
            _ => "video/mp4",
        }
    }

    /// Fast O(N) estimated output file size in bytes for `[from_ms..to_ms]` (video + ~12 KB/s AAC audio + container).
    pub fn estimate_bytes(&self, from_ms: u64, to_ms: u64) -> usize {
        let Some((slice, start, length)) = self.select_packets(from_ms, to_ms) else {
            return 0;
        };
        let video_bytes: usize = slice.iter().map(|p| p.data.len()).sum();
        let audio_bytes = if self.sound.is_empty() { 0 } else { (length as usize * 12_500) / 1_000 };
        let overhead = 4096 + slice.len() * 12;
        video_bytes + audio_bytes + overhead + usize::from(start == 0) * 0
    }

    /// Selects a contiguous, uniform-config packet slice starting on a keyframe within `[from_ms..to_ms]`.
    /// If resolution/SPS changed mid-selection, selects the contiguous single-config segment ending at `to_ms`
    /// so the resulting MP4 never mixes mismatched parameter sets.
    fn select_packets(&self, from_ms: u64, to_ms: u64) -> Option<(&[Packet], u64, u64)> {
        if from_ms >= to_ms.min(self.length_ms()) {
            return None;
        }
        let origin = self.packets.first()?.at_ms;
        let to = origin + to_ms.min(self.length_ms());
        let asked = origin + from_ms;
        let mut first = self.packets.iter().rposition(|p| p.key && p.at_ms <= asked)?;
        let end_exclusive = self.packets[first..]
            .iter()
            .position(|p| p.at_ms >= to)
            .map_or(self.packets.len(), |off| first + off);
        if end_exclusive <= first {
            return None;
        }
        // Enforce uniform video track config (SPS/PPS/resolution) across the cut.
        let target_cfg = self.packets[end_exclusive - 1].config_idx;
        if self.packets[first..end_exclusive].iter().any(|p| p.config_idx != target_cfg) {
            if let Some(switch_key) = (first..end_exclusive)
                .rev()
                .take_while(|&i| self.packets[i].config_idx == target_cfg)
                .filter(|&i| self.packets[i].key)
                .last()
            {
                first = switch_key;
            } else {
                return None;
            }
        }
        let start = self.packets[first].at_ms;
        let max_len = self.longest_ms;
        let capped_end = self.packets[first..end_exclusive]
            .iter()
            .position(|p| p.at_ms >= start + max_len)
            .map_or(end_exclusive, |off| first + off);
        if capped_end <= first {
            return None;
        }
        let last_at = self.packets[capped_end - 1].at_ms;
        let length = to.saturating_sub(start).max(last_at.saturating_sub(start).max(33)).min(max_len);
        Some((&self.packets[first..capped_end], start, length))
    }

    fn sound_between(&self, from_ms: u64, length_ms: u64) -> &[i16] {
        if self.sound.is_empty() || length_ms == 0 {
            return &[];
        }
        let total_ms = self.length_ms();
        let tail_ms = total_ms.saturating_sub(from_ms);
        let rate = u64::from(AAC_SAMPLE_RATE);
        let start_from_end = ((tail_ms * rate) / 1_000) as usize;
        let want = ((length_ms * rate) / 1_000) as usize;
        let start = self.sound.len().saturating_sub(start_from_end);
        let end = start.saturating_add(want).min(self.sound.len());
        &self.sound[start..end]
    }

    /// Exports `[from_ms..to_ms]` as a zero-transcode faststart `.mp4` (H.264/AV1 + AAC-LC) or
    /// `.webm` (VP8 + Opus fallback), enforcing `max_bytes`.
    pub fn cut_clip(&self, from_ms: u64, to_ms: u64, max_bytes: usize) -> Result<CutClip, CutError> {
        let Some((slice, start, length_ms)) = self.select_packets(from_ms, to_ms) else {
            return Err(CutError::Empty);
        };
        let cfg = self.configs.get(slice[0].config_idx).ok_or(CutError::Empty)?;
        let origin = self.packets[0].at_ms;
        let audio_pcm = self.sound_between(start.saturating_sub(origin), length_ms);

        let (bytes, mime, ext, width, height) = match cfg {
            PacketConfig::Mp4(track_cfg) => {
                // Convert Annex-B -> AVCC once at cut time for H.264 (zero ingest CPU overhead).
                let converted: Vec<(u64, bool, Vec<u8>)>;
                let samples: Vec<VideoSample<'_>> = match track_cfg {
                    VideoTrackConfig::H264(_) => {
                        converted = slice
                            .iter()
                            .filter_map(|p| {
                                let (avcc, _, _, has_idr) = annex_b_to_avcc(p.data.as_slice());
                                (!avcc.is_empty()).then_some((
                                    p.at_ms.saturating_sub(start),
                                    p.key || has_idr,
                                    avcc,
                                ))
                            })
                            .collect();
                        converted
                            .iter()
                            .map(|(at_ms, key, buf)| VideoSample {
                                at_ms: *at_ms,
                                key: *key,
                                data: buf.as_slice(),
                            })
                            .collect()
                    }
                    VideoTrackConfig::Av1(_) => slice
                        .iter()
                        .map(|p| VideoSample {
                            at_ms: p.at_ms.saturating_sub(start),
                            key: p.key,
                            data: p.data.as_slice(),
                        })
                        .collect(),
                };
                let aac = encode_aac_lc_mono_48k(audio_pcm);
                let bytes = mux_mp4(track_cfg, &samples, &aac, length_ms).ok_or(CutError::MuxFailed)?;
                let (w, h) = track_cfg.dimensions();
                (bytes, "video/mp4", "mp4", u32::from(w), u32::from(h))
            }
            PacketConfig::Vp8 { width, height } => {
                let pictures: Vec<webm::Picture<'_>> = slice
                    .iter()
                    .map(|p| webm::Picture {
                        at_ms: p.at_ms.saturating_sub(start),
                        key: p.key,
                        data: p.data.as_slice(),
                    })
                    .collect();
                let opus = rooftop_audio::recorder::encode_opus_packets_mono_48k(audio_pcm);
                let bytes = webm::write(u32::from(*width), u32::from(*height), length_ms, &pictures, &opus);
                (bytes, "video/webm", "webm", u32::from(*width), u32::from(*height))
            }
        };

        if bytes.len() > max_bytes {
            return Err(CutError::TooLarge { bytes: bytes.len(), max_bytes });
        }
        Ok(CutClip { bytes, mime, ext, width, height, duration_ms: length_ms })
    }

    /// Convenience wrapper returning raw bytes under `MAX_CLIP_BYTES`.
    pub fn cut(&self, from_ms: u64, to_ms: u64) -> Option<Vec<u8>> {
        self.cut_clip(from_ms, to_ms, MAX_CLIP_BYTES).ok().map(|c| c.bytes)
    }
}

/// Manages bounded zero-transcode encoded video rings across active watched/shared streams.
///
/// Disabled by default (`on = false`). When disabled, the C++ WebRTC frame tap runs a single
/// relaxed atomic check (~0.5 ns) and zero memory is allocated.
pub struct VideoClips {
    on: AtomicBool,
    tier: MemoryTier,
    rings: Mutex<HashMap<String, Ring>>,
    excluded: Mutex<HashSet<String>>,
    /// Counter of encoded frames accepted into the ring (useful for diagnostics & benchmarks).
    pub frames_buffered: AtomicU64,
}

impl Default for VideoClips {
    fn default() -> Self {
        Self::with_tier(host_memory_tier())
    }
}

impl VideoClips {
    pub fn with_tier(tier: MemoryTier) -> Self {
        Self {
            on: AtomicBool::new(false),
            tier,
            rings: Mutex::new(HashMap::new()),
            excluded: Mutex::new(HashSet::new()),
            frames_buffered: AtomicU64::new(0),
        }
    }

    pub fn tier(&self) -> MemoryTier {
        self.tier
    }

    pub fn is_on(&self) -> bool {
        self.on.load(Ordering::Relaxed)
    }

    /// Enables or disables video clip buffering. Turning off immediately frees all ring memory
    /// and disables the C++ WebRTC frame tap and periodic keyframe cadence.
    pub fn set_on(&self, on: bool) {
        let prev = self.on.swap(on, Ordering::SeqCst);
        if prev != on {
            if !on {
                self.rings.lock().clear();
            }
            if is_global_tap(self) {
                sync_cpp_tap_state(on);
            }
        }
    }

    /// Updates peers who opted out of clips (`noClips: true`), immediately erasing any buffered video.
    pub fn set_excluded(&self, peers: HashSet<String>) {
        let mut rings = self.rings.lock();
        for p in &peers {
            rings.remove(p);
        }
        *self.excluded.lock() = peers;
    }

    pub fn is_excluded(&self, peer: &str) -> bool {
        self.excluded.lock().contains(peer)
    }

    pub fn wants(&self, peer: &str) -> bool {
        if !self.on.load(Ordering::Relaxed) {
            return false;
        }
        if peer != OWN && self.excluded.lock().contains(peer) {
            return false;
        }
        true
    }

    /// Registers this `VideoClips` instance as the receiver of C++ WebRTC encoded frame tap callbacks.
    pub fn attach_global_tap(self: &Arc<Self>) {
        let mut slot = global_tap_slot().lock();
        *slot = Arc::downgrade(self);
        drop(slot);
        unsafe {
            rooftop_clip_tap_set_callback(Some(on_cpp_encoded_frame));
        }
        sync_cpp_tap_state(self.on.load(Ordering::SeqCst));
    }

    /// Registers a WebRTC `MediaStreamTrack::id()` so its encoded frames route to `peer_key`.
    pub fn register_track(track_id: &str, peer_key: &str) {
        if track_id.is_empty() || peer_key.is_empty() {
            return;
        }
        unsafe {
            rooftop_clip_tap_register_track(
                track_id.as_ptr().cast(),
                track_id.len(),
                peer_key.as_ptr().cast(),
                peer_key.len(),
            );
        }
    }

    pub fn unregister_track(track_id: &str) {
        if track_id.is_empty() {
            return;
        }
        unsafe {
            rooftop_clip_tap_unregister_track(track_id.as_ptr().cast(), track_id.len());
        }
    }

    pub fn clear_tracks() {
        unsafe {
            rooftop_clip_tap_clear_tracks();
        }
    }

    /// Non-blocking entry point invoked from the C++ WebRTC frame transformer thread.
    #[allow(clippy::too_many_arguments)]
    pub fn push_encoded_frame(
        &self,
        peer: &str,
        codec: EncodedCodec,
        is_sender: bool,
        is_keyframe: bool,
        ssrc: u32,
        simulcast_idx: u8,
        width: u16,
        height: u16,
        arrival_us: u64,
        data: &[u8],
    ) {
        if !self.on.load(Ordering::Relaxed) || data.is_empty() {
            return;
        }
        if peer != OWN {
            if let Some(excl) = self.excluded.try_lock() {
                if excl.contains(peer) {
                    return;
                }
            } else {
                return;
            }
        }
        let Some(mut rings) = self.rings.try_lock() else {
            return; // Never block WebRTC's encoder/decoder thread!
        };
        if !rings.contains_key(peer) && rings.len() >= MAX_BUFFERED_STREAMS {
            // Evict the oldest idle stream so total RAM stays strictly bounded.
            if let Some(evict_key) = rings
                .iter()
                .filter(|(k, _)| k.as_str() != OWN)
                .min_by_key(|(_, r)| r.last_at_ms)
                .map(|(k, _)| k.clone())
            {
                rings.remove(&evict_key);
            } else {
                return;
            }
        }
        let stream_count = rings.len().max(1);
        let per_stream_budget = self.tier.budget_bytes / stream_count;
        let ring = rings.entry(peer.to_string()).or_insert_with(Ring::new);
        ring.push_encoded(
            codec,
            is_sender,
            is_keyframe,
            ssrc,
            simulcast_idx,
            width,
            height,
            arrival_us,
            data,
            self.tier.kept_ms,
            per_stream_budget,
        );
        self.frames_buffered.fetch_add(1, Ordering::Relaxed);
    }

    /// Fast check before converting a frame to I420: true at most once per second while clips are armed.
    pub fn wants_thumbnail(&self, peer: &str) -> bool {
        if !self.on.load(Ordering::Relaxed) {
            return false;
        }
        let Some(rings) = self.rings.try_lock() else {
            return false;
        };
        let Some(ring) = rings.get(peer) else {
            return false;
        };
        ring.last_small_ms
            .is_none_or(|last| ring.last_at_ms.saturating_sub(last) >= THUMB_EVERY_MS)
    }

    /// Feeds an optional lightweight 1-fps thumbnail for the trim modal filmstrip (~0.03% CPU).
    pub fn maybe_push_thumbnail(&self, peer: &str, i420: I420Buffer) {
        if !self.on.load(Ordering::Relaxed) {
            return;
        }
        let Some(mut rings) = self.rings.try_lock() else {
            return;
        };
        let Some(ring) = rings.get_mut(peer) else {
            return;
        };
        let now_ms = ring.last_at_ms;
        ring.push_thumbnail(i420, now_ms);
    }

    pub fn forget(&self, peer: &str) {
        self.rings.lock().remove(peer);
    }

    pub fn forget_all(&self) {
        self.rings.lock().clear();
    }

    /// Total encoded bytes currently held in RAM across all rings.
    pub fn buffered_bytes(&self) -> usize {
        self.rings.lock().values().map(|r| r.total_bytes).sum()
    }

    /// Whether `peer` has at least one keyframe and >= `SHORTEST_MS` (or any video ready).
    pub fn has_clip_for(&self, peer: &str) -> bool {
        let rings = self.rings.lock();
        rings.get(peer).is_some_and(|r| !r.packets.is_empty())
    }

    /// Snapshots `peer`'s encoded ring together with call audio (`sound_48k`) for trimming.
    pub fn hold(&self, peer: &str, sound_48k: Vec<i16>) -> Option<Held> {
        if peer != OWN && self.excluded.lock().contains(peer) {
            return None;
        }
        let rings = self.rings.lock();
        let ring = rings.get(peer)?;
        if ring.packets.is_empty() {
            return None;
        }
        let end_ms = ring.packets.back().map_or(0, |p| p.at_ms.saturating_add(33));
        Some(Held {
            configs: ring.configs.clone(),
            packets: ring.packets.iter().cloned().collect(),
            small: ring.small.iter().cloned().collect(),
            sound: sound_48k,
            end_ms,
            longest_ms: self.tier.longest_ms,
        })
    }

    /// Snapshot at an explicit end timestamp (for deterministic tests).
    #[cfg(any(test, debug_assertions))]
    pub fn hold_at(&self, peer: &str, sound_48k: Vec<i16>, end_ms: u64) -> Option<Held> {
        let mut h = self.hold(peer, sound_48k)?;
        h.end_ms = end_ms;
        Some(h)
    }
}

/// RAII guard registering a local or remote screenshare track with the C++ encoded tap.
pub struct TrackTapGuard {
    track_id: String,
    peer: String,
    clips: Arc<VideoClips>,
}

impl TrackTapGuard {
    pub fn new(track_id: String, peer: String, clips: Arc<VideoClips>) -> Self {
        VideoClips::register_track(&track_id, &peer);
        Self { track_id, peer, clips }
    }
}

impl Drop for TrackTapGuard {
    fn drop(&mut self) {
        VideoClips::unregister_track(&self.track_id);
        self.clips.forget(&self.peer);
    }
}

fn global_tap_slot() -> &'static Mutex<Weak<VideoClips>> {
    static SLOT: OnceLock<Mutex<Weak<VideoClips>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(Weak::new()))
}

fn is_global_tap(clips: &VideoClips) -> bool {
    global_tap_slot()
        .lock()
        .upgrade()
        .is_some_and(|arc| std::ptr::eq(Arc::as_ptr(&arc), clips as *const VideoClips))
}

fn sync_cpp_tap_state(enabled: bool) {
    unsafe {
        rooftop_clip_tap_set_enabled(enabled);
        rooftop_clip_tap_set_keyframe_interval_ms(if enabled { CLIP_KEYFRAME_INTERVAL_MS } else { 0 });
    }
}

type RooftopClipFrameCb = unsafe extern "C" fn(
    peer_ptr: *const u8,
    peer_len: usize,
    codec: u8,
    is_sender: bool,
    is_keyframe: bool,
    ssrc: u32,
    simulcast_idx: u8,
    width: u16,
    height: u16,
    rtp_timestamp: u32,
    arrival_us: u64,
    data_ptr: *const u8,
    data_len: usize,
);

unsafe extern "C" {
    fn rooftop_clip_tap_set_callback(cb: Option<RooftopClipFrameCb>);
    fn rooftop_clip_tap_set_enabled(enabled: bool);
    fn rooftop_clip_tap_set_keyframe_interval_ms(interval_ms: u64);
    fn rooftop_clip_tap_register_track(
        track_id: *const std::ffi::c_char,
        track_id_len: usize,
        peer_key: *const std::ffi::c_char,
        peer_key_len: usize,
    );
    fn rooftop_clip_tap_unregister_track(track_id: *const std::ffi::c_char, track_id_len: usize);
    fn rooftop_clip_tap_clear_tracks();
}

unsafe extern "C" fn on_cpp_encoded_frame(
    peer_ptr: *const u8,
    peer_len: usize,
    codec: u8,
    is_sender: bool,
    is_keyframe: bool,
    ssrc: u32,
    simulcast_idx: u8,
    width: u16,
    height: u16,
    _rtp_timestamp: u32,
    arrival_us: u64,
    data_ptr: *const u8,
    data_len: usize,
) {
    if peer_ptr.is_null() || peer_len == 0 || data_ptr.is_null() || data_len == 0 {
        return;
    }
    let Some(clips) = global_tap_slot().try_lock().and_then(|g| g.upgrade()) else {
        return;
    };
    let peer_bytes = unsafe { std::slice::from_raw_parts(peer_ptr, peer_len) };
    let Ok(peer) = std::str::from_utf8(peer_bytes) else {
        return;
    };
    let data = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
    clips.push_encoded_frame(
        peer,
        EncodedCodec::from_u8(codec),
        is_sender,
        is_keyframe,
        ssrc,
        simulcast_idx,
        width,
        height,
        arrival_us,
        data,
    );
}

/// Synthetic H.264 + 440 Hz tone `Held` clip for UI/trim tests and `test_drive`.
#[cfg(any(test, debug_assertions))]
pub fn made_up(seconds: u64) -> Option<Held> {
    // Minimal valid Baseline H.264 640x360 SPS + PPS + synthetic Annex-B keyframes/deltas every 1s / 33ms.
    let sps: &[u8] = &[
        0x67, 0x42, 0xC0, 0x1E, 0xD9, 0x00, 0xA0, 0x47, 0xFE, 0xC8,
    ];
    let pps: &[u8] = &[0x68, 0xCE, 0x3C, 0x80];
    let mut idr_annex_b = Vec::new();
    idr_annex_b.extend_from_slice(&[0, 0, 0, 1]);
    idr_annex_b.extend_from_slice(sps);
    idr_annex_b.extend_from_slice(&[0, 0, 0, 1]);
    idr_annex_b.extend_from_slice(pps);
    idr_annex_b.extend_from_slice(&[0, 0, 0, 1, 0x65, 0x88, 0x84, 0x21, 0xA0]);
    let delta_annex_b: &[u8] = &[0, 0, 0, 1, 0x41, 0x9A, 0x24, 0x6C];

    let clips = VideoClips::with_tier(memory_tier_for_bytes(16 * 1024 * 1024 * 1024));
    clips.set_on(true);
    for n in 0..seconds * 10 {
        let is_key = n % 10 == 0;
        let payload = if is_key { idr_annex_b.as_slice() } else { delta_annex_b };
        clips.push_encoded_frame(
            "made up",
            EncodedCodec::H264,
            false,
            is_key,
            1001,
            0,
            640,
            360,
            n * 100_000,
            payload,
        );
        if is_key {
            let mut i420 = I420Buffer::new(320, 180);
            let sec = (n / 10) as u8;
            let (y_s, u_s, v_s) = i420.strides();
            let (y_p, u_p, v_p) = i420.data_mut();
            let base_y = 48u8.saturating_add(sec.wrapping_mul(5) % 140);
            for row in 0..180usize {
                let row_y = base_y.saturating_add(((row * 60) / 180) as u8);
                y_p[row * y_s as usize..row * y_s as usize + 320].fill(row_y);
            }
            let u_val = 96u8.wrapping_add(sec.wrapping_mul(9));
            let v_val = 160u8.wrapping_sub(sec.wrapping_mul(7));
            for row in 0..90usize {
                u_p[row * u_s as usize..row * u_s as usize + 160].fill(u_val);
                v_p[row * v_s as usize..row * v_s as usize + 160].fill(v_val);
            }
            clips.maybe_push_thumbnail("made up", i420);
        }
    }
    let sound: Vec<i16> = (0..seconds as usize * 48_000)
        .map(|i| ((i as f64 * 440.0 * std::f64::consts::TAU / 48_000.0).sin() * 9_000.0) as i16)
        .collect();
    clips.hold_at("made up", sound, seconds * 1_000)
}

#[cfg(test)]
mod tests;
