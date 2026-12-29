//! Pure-Rust ISO/IEC 14496-12 faststart MP4 muxer (`ftyp` -> `moov` -> `mdat`) for zero-transcode
//! WebRTC clips (H.264 `avc1` + `avcC`, AV1 `av01` + `av1C`, and AAC-LC `mp4a` + `esds`).
//!
//! Designed specifically for universal playback on iPhone `AVPlayer`, Safari, macOS, Windows,
//! Linux, Android, Chrome, and Firefox:
//! - `moov` placed before `mdat` (faststart progressive playback & Range seeking).
//! - Exact per-frame `stts` deltas in 90 kHz timescale (frame-accurate A/V sync on VFR screen shares).
//! - Clean Annex-B -> AVCC conversion stripping out-of-band SPS/PPS/AUD/Filler NAL units from `mdat`.
//! - `elst` edit list compensating the 1024-sample AAC priming delay.

use super::aac::{AAC_AUDIO_SPECIFIC_CONFIG_48K_MONO, AAC_FRAME_SAMPLES, AAC_SAMPLE_RATE};

const VIDEO_TIMESCALE: u32 = 90_000;
const MOVIE_TIMESCALE: u32 = 1_000;

/// Extracted H.264 parameter sets (raw NAL units without Annex-B start codes).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct H264Config {
    pub sps: Vec<u8>,
    pub pps: Vec<u8>,
    pub width: u16,
    pub height: u16,
}

/// Extracted AV1 sequence header OBU + av1C config bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Av1Config {
    pub seq_header_obu: Vec<u8>,
    pub av1c: Vec<u8>,
    pub width: u16,
    pub height: u16,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VideoTrackConfig {
    H264(H264Config),
    Av1(Av1Config),
}

impl VideoTrackConfig {
    pub fn dimensions(&self) -> (u16, u16) {
        match self {
            Self::H264(c) => (c.width, c.height),
            Self::Av1(c) => (c.width, c.height),
        }
    }
}

/// One pre-encoded video sample ready for muxing (`data` is AVCC for H.264, raw OBUs for AV1).
pub struct VideoSample<'a> {
    pub at_ms: u64,
    pub key: bool,
    pub data: &'a [u8],
}

/// Fast scan of an Annex-B H.264 access unit into individual NAL slices (start codes stripped).
/// Skips non-zero runs directly instead of testing 3-4 bytes at every offset.
pub fn split_annex_b_nals(mut data: &[u8]) -> Vec<&[u8]> {
    let mut nals = Vec::new();
    let len = data.len();
    let mut i = 0usize;
    let mut start: Option<usize> = None;

    while i + 2 < len {
        // Jump straight to the next 0x00 byte (start codes always begin with 0x00 0x00).
        if data[i] != 0 {
            if let Some(off) = data[i..].iter().position(|&b| b == 0) {
                i += off;
                if i + 2 >= len {
                    break;
                }
            } else {
                break;
            }
        }
        if data[i + 1] == 0 {
            let sc_len = if data[i + 2] == 1 {
                3
            } else if data[i + 2] == 0 && i + 3 < len && data[i + 3] == 1 {
                4
            } else {
                0
            };
            if sc_len > 0 {
                if let Some(s) = start {
                    let mut end = i;
                    while end > s && data[end - 1] == 0 {
                        end -= 1;
                    }
                    if end > s {
                        nals.push(&data[s..end]);
                    }
                }
                i += sc_len;
                start = Some(i);
                continue;
            }
        }
        i += 1;
    }
    if let Some(s) = start {
        if s < len {
            nals.push(&data[s..]);
        }
    } else if !data.is_empty() {
        while data.last() == Some(&0) && data.len() > 1 {
            data = &data[..data.len() - 1];
        }
        nals.push(data);
    }
    nals
}

/// Fast header-only SPS/PPS scan for keyframe packets: inspects only leading parameter-set NALs
/// (stops immediately upon hitting the first VCL slice NAL) so keyframe config tracking never
/// scans the compressed video slice payload.
pub fn extract_h264_sps_pps_prefix(annex_b: &[u8]) -> (Option<Vec<u8>>, Option<Vec<u8>>, bool) {
    let len = annex_b.len();
    let mut sps = None;
    let mut pps = None;
    let mut has_idr = false;
    let mut i = 0usize;
    let mut nal_start: Option<usize> = None;

    let mut finish_nal = |nal: &[u8]| -> bool {
        if nal.is_empty() {
            return false;
        }
        match nal[0] & 0x1F {
            7 => sps = Some(nal.to_vec()),
            8 => pps = Some(nal.to_vec()),
            5 => {
                has_idr = true;
                return true; // Hit IDR slice: stop scanning rest of frame!
            }
            1 => return true, // Non-IDR slice: stop scanning
            _ => {}
        }
        false
    };

    // Parameter sets (SPS/PPS/SEI/AUD) always appear in the first few hundred bytes of an IDR.
    let scan_limit = len.min(4096);
    while i + 2 < scan_limit {
        if annex_b[i] != 0 {
            if let Some(off) = annex_b[i..scan_limit].iter().position(|&b| b == 0) {
                i += off;
                if i + 2 >= scan_limit {
                    break;
                }
            } else {
                break;
            }
        }
        if annex_b[i + 1] == 0 {
            let sc_len = if annex_b[i + 2] == 1 {
                3
            } else if annex_b[i + 2] == 0 && i + 3 < scan_limit && annex_b[i + 3] == 1 {
                4
            } else {
                0
            };
            if sc_len > 0 {
                if let Some(s) = nal_start {
                    let mut end = i;
                    while end > s && annex_b[end - 1] == 0 {
                        end -= 1;
                    }
                    if finish_nal(&annex_b[s..end]) {
                        return (sps, pps, has_idr);
                    }
                }
                i += sc_len;
                nal_start = Some(i);
                continue;
            }
        }
        i += 1;
    }
    if let Some(s) = nal_start {
        if s < len {
            let _ = finish_nal(&annex_b[s..]);
        }
    }
    (sps, pps, has_idr)
}

/// Converts an Annex-B H.264 access unit into:
/// - extracted SPS/PPS (if present in this access unit)
/// - whether it contains an IDR slice (NAL type 5)
/// - 4-byte length-prefixed AVCC payload (SPS/PPS/AUD/Filler stripped for strict `avc1` compliance)
pub fn annex_b_to_avcc(annex_b: &[u8]) -> (Vec<u8>, Option<Vec<u8>>, Option<Vec<u8>>, bool) {
    let nals = split_annex_b_nals(annex_b);
    let mut sps = None;
    let mut pps = None;
    let mut has_idr = false;
    let mut avcc = Vec::with_capacity(annex_b.len() + 16);

    for nal in nals {
        if nal.is_empty() {
            continue;
        }
        let nal_type = nal[0] & 0x1F;
        match nal_type {
            7 => sps = Some(nal.to_vec()),
            8 => pps = Some(nal.to_vec()),
            9 | 12 => continue, // AUD / Filler: omit from avc1 mdat samples
            _ => {
                if nal_type == 5 {
                    has_idr = true;
                }
                let Ok(len) = u32::try_from(nal.len()) else {
                    continue;
                };
                avcc.extend_from_slice(&len.to_be_bytes());
                avcc.extend_from_slice(nal);
            }
        }
    }
    (avcc, sps, pps, has_idr)
}

/// Parses coded width & height from an H.264 SPS NAL unit (handles emulation prevention bytes
/// `0x00 0x00 0x03`, High/Main/Baseline profiles, and frame cropping).
pub fn parse_h264_sps_dimensions(sps: &[u8]) -> Option<(u16, u16)> {
    if sps.len() < 4 || (sps[0] & 0x1F) != 7 {
        return None;
    }
    // Remove emulation prevention bytes (0x00 0x00 0x03 -> 0x00 0x00).
    let mut rbsp = Vec::with_capacity(sps.len());
    let mut i = 1usize; // skip NAL header byte
    while i < sps.len() {
        if i + 2 < sps.len() && sps[i] == 0 && sps[i + 1] == 0 && sps[i + 2] == 3 {
            rbsp.push(0);
            rbsp.push(0);
            i += 3;
        } else {
            rbsp.push(sps[i]);
            i += 1;
        }
    }

    struct BitReader<'a> {
        data: &'a [u8],
        bit: usize,
    }
    impl<'a> BitReader<'a> {
        fn read_bits(&mut self, n: usize) -> Option<u32> {
            if self.bit + n > self.data.len() * 8 {
                return None;
            }
            let mut val = 0u32;
            for _ in 0..n {
                let byte = self.data[self.bit >> 3];
                let shift = 7 - (self.bit & 7);
                val = (val << 1) | u32::from((byte >> shift) & 1);
                self.bit += 1;
            }
            Some(val)
        }
        fn read_ue(&mut self) -> Option<u32> {
            let mut zeros = 0usize;
            while self.read_bits(1)? == 0 {
                zeros += 1;
                if zeros > 31 {
                    return None;
                }
            }
            if zeros == 0 {
                return Some(0);
            }
            let suffix = self.read_bits(zeros)?;
            Some(((1u32 << zeros) - 1) + suffix)
        }
        fn read_se(&mut self) -> Option<i32> {
            let code = self.read_ue()?;
            let sign = if (code & 1) == 1 { 1 } else { -1 };
            Some(sign * (((code + 1) >> 1) as i32))
        }
    }

    let mut br = BitReader { data: &rbsp, bit: 0 };
    let profile_idc = br.read_bits(8)?;
    let _constraints = br.read_bits(8)?;
    let _level_idc = br.read_bits(8)?;
    let _sps_id = br.read_ue()?;

    let mut chroma_format_idc = 1u32;
    let mut separate_colour_plane_flag = 0u32;
    if matches!(
        profile_idc,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    ) {
        chroma_format_idc = br.read_ue()?;
        if chroma_format_idc == 3 {
            separate_colour_plane_flag = br.read_bits(1)?;
        }
        let _bit_depth_luma = br.read_ue()?;
        let _bit_depth_chroma = br.read_ue()?;
        let _qpprime = br.read_bits(1)?;
        let seq_scaling_matrix_present = br.read_bits(1)?;
        if seq_scaling_matrix_present != 0 {
            let count = if chroma_format_idc != 3 { 8 } else { 12 };
            for idx in 0..count {
                if br.read_bits(1)? != 0 {
                    let size = if idx < 6 { 16 } else { 64 };
                    let mut last_scale = 8i32;
                    let mut next_scale = 8i32;
                    for _ in 0..size {
                        if next_scale != 0 {
                            let delta = br.read_se()?;
                            next_scale = (last_scale + delta + 256) % 256;
                        }
                        last_scale = if next_scale == 0 { last_scale } else { next_scale };
                    }
                }
            }
        }
    }

    let _log2_max_frame_num = br.read_ue()?;
    let pic_order_cnt_type = br.read_ue()?;
    if pic_order_cnt_type == 0 {
        let _log2_max_poc = br.read_ue()?;
    } else if pic_order_cnt_type == 1 {
        let _delta_pic_order = br.read_bits(1)?;
        let _offset_non_ref = br.read_se()?;
        let _offset_top_bottom = br.read_se()?;
        let num_ref = br.read_ue()?;
        for _ in 0..num_ref {
            let _ = br.read_se()?;
        }
    }
    let _max_num_ref = br.read_ue()?;
    let _gaps = br.read_bits(1)?;
    let pic_width_in_mbs_minus1 = br.read_ue()?;
    let pic_height_in_map_units_minus1 = br.read_ue()?;
    let frame_mbs_only_flag = br.read_bits(1)?;
    if frame_mbs_only_flag == 0 {
        let _mb_adaptive = br.read_bits(1)?;
    }
    let _direct_8x8 = br.read_bits(1)?;
    let frame_cropping_flag = br.read_bits(1)?;
    let (crop_l, crop_r, crop_t, crop_b) = if frame_cropping_flag != 0 {
        (br.read_ue()?, br.read_ue()?, br.read_ue()?, br.read_ue()?)
    } else {
        (0, 0, 0, 0)
    };

    let (crop_unit_x, crop_unit_y) = if separate_colour_plane_flag != 0 || chroma_format_idc == 0 {
        (1, 2 - frame_mbs_only_flag)
    } else {
        let sub_w = if chroma_format_idc == 1 || chroma_format_idc == 2 { 2 } else { 1 };
        let sub_h = if chroma_format_idc == 1 { 2 } else { 1 };
        (sub_w, sub_h * (2 - frame_mbs_only_flag))
    };

    let raw_w = (pic_width_in_mbs_minus1 + 1).checked_mul(16)?;
    let raw_h = (2 - frame_mbs_only_flag).checked_mul((pic_height_in_map_units_minus1 + 1).checked_mul(16)?)?;
    let w = raw_w.checked_sub(crop_l.saturating_add(crop_r).saturating_mul(crop_unit_x))?;
    let h = raw_h.checked_sub(crop_t.saturating_add(crop_b).saturating_mul(crop_unit_y))?;
    (w > 0 && h > 0).then(|| (w.min(u32::from(u16::MAX)) as u16, h.min(u32::from(u16::MAX)) as u16))
}

/// Extracts an AV1 Sequence Header OBU from an OBU bitstream and builds a compliant 4-byte+ `av1C`.
pub fn parse_av1_sequence_header(data: &[u8], fallback_w: u16, fallback_h: u16) -> Option<Av1Config> {
    let mut pos = 0usize;
    while pos < data.len() {
        let obu_start = pos;
        let hdr = data[pos];
        pos += 1;
        if (hdr & 0x80) != 0 {
            return None;
        }
        let obu_type = (hdr >> 3) & 0x0F;
        let has_ext = (hdr & 0x04) != 0;
        let has_size = (hdr & 0x02) != 0;
        if has_ext {
            if pos >= data.len() {
                return None;
            }
            pos += 1;
        }
        let payload_len = if has_size {
            let mut val = 0usize;
            let mut shift = 0usize;
            loop {
                if pos >= data.len() || shift > 56 {
                    return None;
                }
                let b = data[pos];
                pos += 1;
                val |= ((b & 0x7F) as usize) << shift;
                if (b & 0x80) == 0 {
                    break;
                }
                shift += 7;
            }
            val
        } else {
            data.len() - pos
        };
        let obu_end = pos.checked_add(payload_len)?;
        if obu_end > data.len() {
            return None;
        }
        if obu_type == 1 && payload_len >= 2 {
            // Sequence Header OBU
            let seq_payload = &data[pos..obu_end];
            let seq_profile = (seq_payload[0] >> 5) & 0x07;
            let mut av1c = Vec::with_capacity(4 + (obu_end - obu_start));
            av1c.push(0x81); // marker=1, version=1
            // seq_profile (3) | seq_level_idx_0 (5) -> safe 5.1 (13) fallback if not parsed deeper
            av1c.push((seq_profile << 5) | 13);
            av1c.push(0x0C); // tier=0, high_bitdepth=0, twelve_bit=0, monochrome=0, subsampling_x=1, subsampling_y=1, chroma_pos=0
            av1c.push(0x00); // initial_presentation_delay_present=0
            av1c.extend_from_slice(&data[obu_start..obu_end]);
            return Some(Av1Config {
                seq_header_obu: data[obu_start..obu_end].to_vec(),
                av1c,
                width: fallback_w.max(2),
                height: fallback_h.max(2),
            });
        }
        pos = obu_end;
    }
    None
}

fn mp4_box(tag: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let size = (8 + payload.len()) as u32;
    let mut out = Vec::with_capacity(size as usize);
    out.extend_from_slice(&size.to_be_bytes());
    out.extend_from_slice(tag);
    out.extend_from_slice(payload);
    out
}

fn mp4_full_box(tag: &[u8; 4], version: u8, flags: u32, payload: &[u8]) -> Vec<u8> {
    let size = (12 + payload.len()) as u32;
    let mut out = Vec::with_capacity(size as usize);
    out.extend_from_slice(&size.to_be_bytes());
    out.extend_from_slice(tag);
    let vf = (u32::from(version) << 24) | (flags & 0x00FF_FFFF);
    out.extend_from_slice(&vf.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

fn concat_boxes(boxes: &[Vec<u8>]) -> Vec<u8> {
    let total: usize = boxes.iter().map(Vec::len).sum();
    let mut out = Vec::with_capacity(total);
    for b in boxes {
        out.extend_from_slice(b);
    }
    out
}

fn build_ftyp(config: &VideoTrackConfig) -> Vec<u8> {
    let mut p = Vec::with_capacity(28);
    p.extend_from_slice(b"isom");
    p.extend_from_slice(&0x0000_0200u32.to_be_bytes());
    p.extend_from_slice(b"isom");
    p.extend_from_slice(b"iso2");
    match config {
        VideoTrackConfig::H264(_) => p.extend_from_slice(b"avc1"),
        VideoTrackConfig::Av1(_) => p.extend_from_slice(b"av01"),
    }
    p.extend_from_slice(b"mp41");
    mp4_box(b"ftyp", &p)
}

fn build_mvhd(duration_ms: u32, next_track_id: u32) -> Vec<u8> {
    let mut p = Vec::with_capacity(96);
    p.extend_from_slice(&0u32.to_be_bytes()); // creation_time
    p.extend_from_slice(&0u32.to_be_bytes()); // modification_time
    p.extend_from_slice(&MOVIE_TIMESCALE.to_be_bytes());
    p.extend_from_slice(&duration_ms.to_be_bytes());
    p.extend_from_slice(&0x0001_0000u32.to_be_bytes()); // rate 1.0
    p.extend_from_slice(&0x0100u16.to_be_bytes()); // volume 1.0
    p.extend_from_slice(&[0u8; 10]); // reserved
    // Unity matrix (9 * u32)
    for v in [0x0001_0000u32, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000] {
        p.extend_from_slice(&v.to_be_bytes());
    }
    p.extend_from_slice(&[0u8; 24]); // pre_defined
    p.extend_from_slice(&next_track_id.to_be_bytes());
    mp4_full_box(b"mvhd", 0, 0, &p)
}

fn build_tkhd(track_id: u32, duration_ms: u32, width: u16, height: u16, is_audio: bool) -> Vec<u8> {
    let mut p = Vec::with_capacity(80);
    p.extend_from_slice(&0u32.to_be_bytes()); // creation_time
    p.extend_from_slice(&0u32.to_be_bytes()); // modification_time
    p.extend_from_slice(&track_id.to_be_bytes());
    p.extend_from_slice(&0u32.to_be_bytes()); // reserved
    p.extend_from_slice(&duration_ms.to_be_bytes());
    p.extend_from_slice(&[0u8; 8]); // reserved
    p.extend_from_slice(&0u16.to_be_bytes()); // layer
    p.extend_from_slice(&(if is_audio { 1u16 } else { 0u16 }).to_be_bytes()); // alternate_group
    p.extend_from_slice(&(if is_audio { 0x0100u16 } else { 0u16 }).to_be_bytes()); // volume
    p.extend_from_slice(&0u16.to_be_bytes()); // reserved
    for v in [0x0001_0000u32, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000] {
        p.extend_from_slice(&v.to_be_bytes());
    }
    p.extend_from_slice(&(u32::from(width) << 16).to_be_bytes());
    p.extend_from_slice(&(u32::from(height) << 16).to_be_bytes());
    // flags = 3 (track_enabled | track_in_movie)
    mp4_full_box(b"tkhd", 0, 3, &p)
}

fn build_edts(segment_duration_ms: u32, media_time: i32) -> Vec<u8> {
    let mut elst = Vec::with_capacity(16);
    elst.extend_from_slice(&1u32.to_be_bytes()); // entry_count
    elst.extend_from_slice(&segment_duration_ms.to_be_bytes());
    elst.extend_from_slice(&media_time.to_be_bytes());
    elst.extend_from_slice(&1u16.to_be_bytes()); // media_rate_integer = 1
    elst.extend_from_slice(&0u16.to_be_bytes()); // media_rate_fraction = 0
    mp4_box(b"edts", &mp4_full_box(b"elst", 0, 0, &elst))
}

fn build_mdhd(timescale: u32, duration: u32) -> Vec<u8> {
    let mut p = Vec::with_capacity(20);
    p.extend_from_slice(&0u32.to_be_bytes());
    p.extend_from_slice(&0u32.to_be_bytes());
    p.extend_from_slice(&timescale.to_be_bytes());
    p.extend_from_slice(&duration.to_be_bytes());
    p.extend_from_slice(&0x55C4u16.to_be_bytes()); // 'und' language
    p.extend_from_slice(&0u16.to_be_bytes());
    mp4_full_box(b"mdhd", 0, 0, &p)
}

fn build_hdlr(handler_type: &[u8; 4], name: &[u8]) -> Vec<u8> {
    let mut p = Vec::with_capacity(20 + name.len() + 1);
    p.extend_from_slice(&0u32.to_be_bytes()); // pre_defined
    p.extend_from_slice(handler_type);
    p.extend_from_slice(&[0u8; 12]); // reserved
    p.extend_from_slice(name);
    p.push(0);
    mp4_full_box(b"hdlr", 0, 0, &p)
}

fn build_dinf() -> Vec<u8> {
    let url = mp4_full_box(b"url ", 0, 1, &[]); // self-contained flag = 1
    let mut dref_p = Vec::with_capacity(4 + url.len());
    dref_p.extend_from_slice(&1u32.to_be_bytes());
    dref_p.extend_from_slice(&url);
    mp4_box(b"dinf", &mp4_full_box(b"dref", 0, 0, &dref_p))
}

fn build_avcc(cfg: &H264Config) -> Vec<u8> {
    let profile = cfg.sps.get(1).copied().unwrap_or(0x42);
    let compat = cfg.sps.get(2).copied().unwrap_or(0xE0);
    let level = cfg.sps.get(3).copied().unwrap_or(0x33);
    let mut p = Vec::with_capacity(11 + cfg.sps.len() + cfg.pps.len());
    p.push(1); // configurationVersion
    p.push(profile);
    p.push(compat);
    p.push(level);
    p.push(0xFF); // 6 reserved '1' bits + lengthSizeMinusOne=3 (4-byte NAL length)
    p.push(0xE1); // 3 reserved '1' bits + numOfSequenceParameterSets=1
    p.extend_from_slice(&(cfg.sps.len() as u16).to_be_bytes());
    p.extend_from_slice(&cfg.sps);
    p.push(1); // numOfPictureParameterSets=1
    p.extend_from_slice(&(cfg.pps.len() as u16).to_be_bytes());
    p.extend_from_slice(&cfg.pps);
    mp4_box(b"avcC", &p)
}

fn build_video_stsd(config: &VideoTrackConfig) -> Vec<u8> {
    let (w, h) = config.dimensions();
    let (tag, codec_box) = match config {
        VideoTrackConfig::H264(c) => (b"avc1", build_avcc(c)),
        VideoTrackConfig::Av1(c) => (b"av01", mp4_box(b"av1C", &c.av1c)),
    };
    let mut entry = Vec::with_capacity(78 + codec_box.len());
    entry.extend_from_slice(&[0u8; 6]); // reserved
    entry.extend_from_slice(&1u16.to_be_bytes()); // data_reference_index
    entry.extend_from_slice(&[0u8; 16]); // pre_defined + reserved
    entry.extend_from_slice(&w.to_be_bytes());
    entry.extend_from_slice(&h.to_be_bytes());
    entry.extend_from_slice(&0x0048_0000u32.to_be_bytes()); // horizresolution 72 dpi
    entry.extend_from_slice(&0x0048_0000u32.to_be_bytes()); // vertresolution 72 dpi
    entry.extend_from_slice(&0u32.to_be_bytes()); // reserved
    entry.extend_from_slice(&1u16.to_be_bytes()); // frame_count
    entry.extend_from_slice(&[0u8; 32]); // compressorname
    entry.extend_from_slice(&0x0018u16.to_be_bytes()); // depth = 24
    entry.extend_from_slice(&0xFFFFu16.to_be_bytes()); // pre_defined = -1
    entry.extend_from_slice(&codec_box);
    let sample_entry = mp4_box(tag, &entry);
    let mut stsd_p = Vec::with_capacity(4 + sample_entry.len());
    stsd_p.extend_from_slice(&1u32.to_be_bytes());
    stsd_p.extend_from_slice(&sample_entry);
    mp4_full_box(b"stsd", 0, 0, &stsd_p)
}

fn build_audio_stsd(avg_bitrate: u32) -> Vec<u8> {
    // MPEG-4 ES Descriptor for AAC-LC 48 kHz mono
    let max_br = avg_bitrate.max(128_000);
    let mut esds = Vec::with_capacity(32);
    esds.push(0x03); // ES_DescrTag
    esds.push(25); // length
    esds.extend_from_slice(&2u16.to_be_bytes()); // ES_ID = 2
    esds.push(0x00); // flags
    esds.push(0x04); // DecoderConfigDescrTag
    esds.push(17); // length
    esds.push(0x40); // objectTypeIndication: MPEG-4 Audio (AAC)
    esds.push(0x15); // streamType: Audio (5 << 2) | 1
    esds.extend_from_slice(&[0x00, 0x06, 0x00]); // bufferSizeDB = 1536
    esds.extend_from_slice(&max_br.to_be_bytes());
    esds.extend_from_slice(&avg_bitrate.to_be_bytes());
    esds.push(0x05); // DecSpecificInfoTag
    esds.push(2); // length
    esds.extend_from_slice(&AAC_AUDIO_SPECIFIC_CONFIG_48K_MONO);
    esds.push(0x06); // SLConfigDescrTag
    esds.push(1); // length
    esds.push(0x02); // predefined = MP4

    let esds_box = mp4_full_box(b"esds", 0, 0, &esds);
    let mut entry = Vec::with_capacity(28 + esds_box.len());
    entry.extend_from_slice(&[0u8; 6]); // reserved
    entry.extend_from_slice(&1u16.to_be_bytes()); // data_reference_index
    entry.extend_from_slice(&[0u8; 8]); // reserved
    entry.extend_from_slice(&1u16.to_be_bytes()); // channelcount = 1 (mono)
    entry.extend_from_slice(&16u16.to_be_bytes()); // samplesize = 16
    entry.extend_from_slice(&0u16.to_be_bytes()); // pre_defined
    entry.extend_from_slice(&0u16.to_be_bytes()); // reserved
    entry.extend_from_slice(&(AAC_SAMPLE_RATE << 16).to_be_bytes()); // 16.16 fixed-point
    entry.extend_from_slice(&esds_box);
    let mp4a = mp4_box(b"mp4a", &entry);
    let mut stsd_p = Vec::with_capacity(4 + mp4a.len());
    stsd_p.extend_from_slice(&1u32.to_be_bytes());
    stsd_p.extend_from_slice(&mp4a);
    mp4_full_box(b"stsd", 0, 0, &stsd_p)
}

fn build_stts(deltas: &[u32]) -> Vec<u8> {
    // Run-length compress adjacent equal deltas.
    let mut runs: Vec<(u32, u32)> = Vec::new();
    for &d in deltas {
        if let Some(last) = runs.last_mut().filter(|(_, prev)| *prev == d) {
            last.0 += 1;
        } else {
            runs.push((1, d));
        }
    }
    let mut p = Vec::with_capacity(4 + runs.len() * 8);
    p.extend_from_slice(&(runs.len() as u32).to_be_bytes());
    for (count, delta) in runs {
        p.extend_from_slice(&count.to_be_bytes());
        p.extend_from_slice(&delta.to_be_bytes());
    }
    mp4_full_box(b"stts", 0, 0, &p)
}

fn build_stss(sync_samples: &[u32]) -> Vec<u8> {
    let mut p = Vec::with_capacity(4 + sync_samples.len() * 4);
    p.extend_from_slice(&(sync_samples.len() as u32).to_be_bytes());
    for &s in sync_samples {
        p.extend_from_slice(&s.to_be_bytes());
    }
    mp4_full_box(b"stss", 0, 0, &p)
}

fn build_stsc(sample_count: u32) -> Vec<u8> {
    // All samples of this track stored contiguously in 1 chunk -> compact, zero seek overhead.
    let mut p = Vec::with_capacity(16);
    p.extend_from_slice(&1u32.to_be_bytes()); // entry_count = 1
    p.extend_from_slice(&1u32.to_be_bytes()); // first_chunk = 1
    p.extend_from_slice(&sample_count.to_be_bytes());
    p.extend_from_slice(&1u32.to_be_bytes()); // sample_description_index = 1
    mp4_full_box(b"stsc", 0, 0, &p)
}

fn build_stsz(sizes: &[u32]) -> Vec<u8> {
    let mut p = Vec::with_capacity(8 + sizes.len() * 4);
    p.extend_from_slice(&0u32.to_be_bytes()); // variable sample size
    p.extend_from_slice(&(sizes.len() as u32).to_be_bytes());
    for &sz in sizes {
        p.extend_from_slice(&sz.to_be_bytes());
    }
    mp4_full_box(b"stsz", 0, 0, &p)
}

fn build_stco(chunk_offset: u32) -> Vec<u8> {
    let mut p = Vec::with_capacity(8);
    p.extend_from_slice(&1u32.to_be_bytes());
    p.extend_from_slice(&chunk_offset.to_be_bytes());
    mp4_full_box(b"stco", 0, 0, &p)
}

fn build_video_trak(
    config: &VideoTrackConfig,
    movie_dur_ms: u32,
    media_dur_90k: u32,
    deltas: &[u32],
    sync_samples: &[u32],
    sizes: &[u32],
    chunk_offset: u32,
) -> Vec<u8> {
    let (w, h) = config.dimensions();
    let stbl = mp4_box(
        b"stbl",
        &concat_boxes(&[
            build_video_stsd(config),
            build_stts(deltas),
            build_stss(sync_samples),
            build_stsc(sizes.len() as u32),
            build_stsz(sizes),
            build_stco(chunk_offset),
        ]),
    );
    let vmhd = mp4_full_box(b"vmhd", 0, 1, &[0u8; 8]);
    let minf = mp4_box(b"minf", &concat_boxes(&[vmhd, build_dinf(), stbl]));
    let mdia = mp4_box(
        b"mdia",
        &concat_boxes(&[
            build_mdhd(VIDEO_TIMESCALE, media_dur_90k),
            build_hdlr(b"vide", b"VideoHandler"),
            minf,
        ]),
    );
    mp4_box(b"trak", &concat_boxes(&[build_tkhd(1, movie_dur_ms, w, h, false), mdia]))
}

fn build_audio_trak(
    movie_dur_ms: u32,
    aac_frames: &[Vec<u8>],
    chunk_offset: u32,
) -> Vec<u8> {
    let sample_count = aac_frames.len() as u32;
    let media_dur = sample_count.saturating_mul(AAC_FRAME_SAMPLES as u32);
    let total_bytes: usize = aac_frames.iter().map(Vec::len).sum();
    let avg_bitrate = if movie_dur_ms > 0 {
        ((total_bytes as u64 * 8 * 1000) / u64::from(movie_dur_ms)).clamp(16_000, 256_000) as u32
    } else {
        96_000
    };
    let deltas = vec![AAC_FRAME_SAMPLES as u32; aac_frames.len()];
    let sizes: Vec<u32> = aac_frames.iter().map(|f| f.len() as u32).collect();
    let stbl = mp4_box(
        b"stbl",
        &concat_boxes(&[
            build_audio_stsd(avg_bitrate),
            build_stts(&deltas),
            build_stsc(sample_count),
            build_stsz(&sizes),
            build_stco(chunk_offset),
        ]),
    );
    let smhd = mp4_full_box(b"smhd", 0, 0, &[0u8; 4]);
    let minf = mp4_box(b"minf", &concat_boxes(&[smhd, build_dinf(), stbl]));
    let mdia = mp4_box(
        b"mdia",
        &concat_boxes(&[
            build_mdhd(AAC_SAMPLE_RATE, media_dur),
            build_hdlr(b"soun", b"SoundHandler"),
            minf,
        ]),
    );
    // Skip the 1024-sample AAC encoder MDCT priming frame for exact A/V alignment.
    let edts = build_edts(movie_dur_ms, AAC_FRAME_SAMPLES as i32);
    mp4_box(b"trak", &concat_boxes(&[build_tkhd(2, movie_dur_ms, 0, 0, true), edts, mdia]))
}

/// Muxes zero-transcode video samples (`avc1` or `av01`) and optional raw AAC-LC frames into a
/// complete faststart `.mp4` (`ftyp` -> `moov` -> `mdat`).
pub fn mux_mp4(
    config: &VideoTrackConfig,
    video: &[VideoSample<'_>],
    audio_aac: &[Vec<u8>],
    duration_ms: u64,
) -> Option<Vec<u8>> {
    if video.is_empty() {
        return None;
    }

    // Compute exact per-frame 90 kHz deltas (VFR-safe).
    let mut deltas = Vec::with_capacity(video.len());
    let mut sync_samples = Vec::new();
    let mut video_sizes = Vec::with_capacity(video.len());
    let mut video_bytes_total = 0usize;

    for (i, sample) in video.iter().enumerate() {
        if sample.key || i == 0 {
            sync_samples.push((i + 1) as u32);
        }
        let next_ms = video
            .get(i + 1)
            .map(|n| n.at_ms)
            .unwrap_or_else(|| duration_ms.max(sample.at_ms + 33));
        let delta_ms = next_ms.saturating_sub(sample.at_ms).clamp(1, 5_000);
        deltas.push((delta_ms * 90) as u32);
        let sz = u32::try_from(sample.data.len()).ok()?;
        video_sizes.push(sz);
        video_bytes_total = video_bytes_total.checked_add(sample.data.len())?;
    }

    let media_dur_90k: u32 = deltas.iter().copied().fold(0u32, u32::saturating_add).max(90);
    let movie_dur_ms = ((u64::from(media_dur_90k) + 45) / 90).max(duration_ms).min(u64::from(u32::MAX)) as u32;
    let has_audio = !audio_aac.is_empty();
    let audio_bytes_total: usize = audio_aac.iter().map(Vec::len).sum();
    let mdat_payload_len = video_bytes_total.checked_add(audio_bytes_total)?;
    let mdat_total_len = mdat_payload_len.checked_add(8)?;
    u32::try_from(mdat_total_len).ok()?;

    let ftyp = build_ftyp(config);
    let build_moov = |video_offset: u32, audio_offset: u32| -> Vec<u8> {
        let mut children = vec![
            build_mvhd(movie_dur_ms, if has_audio { 3 } else { 2 }),
            build_video_trak(config, movie_dur_ms, media_dur_90k, &deltas, &sync_samples, &video_sizes, video_offset),
        ];
        if has_audio {
            children.push(build_audio_trak(movie_dur_ms, audio_aac, audio_offset));
        }
        mp4_box(b"moov", &concat_boxes(&children))
    };

    // Pass 1: measure exact `moov` size (all stco offsets are fixed 32-bit values, so size is invariant).
    let moov_size = build_moov(0, 0).len();
    let mdat_data_start = u32::try_from(ftyp.len() + moov_size + 8).ok()?;
    let video_offset = mdat_data_start;
    let audio_offset = video_offset.checked_add(u32::try_from(video_bytes_total).ok()?)?;
    let moov = build_moov(video_offset, audio_offset);
    debug_assert_eq!(moov.len(), moov_size);

    let mut out = Vec::with_capacity(ftyp.len() + moov.len() + mdat_total_len);
    out.extend_from_slice(&ftyp);
    out.extend_from_slice(&moov);
    out.extend_from_slice(&(mdat_total_len as u32).to_be_bytes());
    out.extend_from_slice(b"mdat");
    for s in video {
        out.extend_from_slice(s.data);
    }
    for a in audio_aac {
        out.extend_from_slice(a);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_3_and_4_byte_annex_b_nals_and_strips_sps_pps_into_avcc() {
        let annex_b = [
            0, 0, 0, 1, 0x67, 0x42, 0xE0, 0x1F, // SPS
            0, 0, 1, 0x68, 0xCE, 0x3C, 0x80, // PPS
            0, 0, 0, 1, 0x09, 0x10, // AUD (stripped)
            0, 0, 1, 0x65, 0x88, 0x84, 0x21, // IDR
        ];
        let (avcc, sps, pps, has_idr) = annex_b_to_avcc(&annex_b);
        assert_eq!(sps.as_deref(), Some(&[0x67, 0x42, 0xE0, 0x1F][..]));
        assert_eq!(pps.as_deref(), Some(&[0x68, 0xCE, 0x3C, 0x80][..]));
        assert!(has_idr);
        assert_eq!(avcc, vec![0, 0, 0, 4, 0x65, 0x88, 0x84, 0x21]);
    }

    #[test]
    fn faststart_mp4_places_moov_before_mdat() {
        let cfg = VideoTrackConfig::H264(H264Config {
            sps: vec![0x67, 0x42, 0xE0, 0x1F],
            pps: vec![0x68, 0xCE, 0x3C, 0x80],
            width: 1280,
            height: 720,
        });
        let sample = vec![0, 0, 0, 4, 0x65, 0x88, 0x84, 0x21];
        let mp4 = mux_mp4(&cfg, &[VideoSample { at_ms: 0, key: true, data: &sample }], &[], 1000).unwrap();
        let ftyp_pos = mp4.windows(4).position(|w| w == b"ftyp").unwrap();
        let moov_pos = mp4.windows(4).position(|w| w == b"moov").unwrap();
        let mdat_pos = mp4.windows(4).position(|w| w == b"mdat").unwrap();
        assert!(ftyp_pos < moov_pos && moov_pos < mdat_pos, "must be faststart (ftyp < moov < mdat)");
    }
}
