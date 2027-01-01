//! What the connection says of itself: what goes out, what comes in, delay, losses, upload.

use std::{collections::HashMap, sync::atomic::Ordering};

use super::{
    MediaTask,
    messages::MediaEvent,
    publish::{ScreenHwPlan, probe_hardware_video_encoders, screen_hw_plan},
};

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub(super) struct AudioTxSnapshot {
    pub(super) bytes_sent: u64,
    pub(super) packets_sent: u64,
    pub(super) codec: String,
}

/// Extract aggregate outbound audio bytes/packets and negotiated codec/fmtp from publisher stats.
pub(super) fn audio_tx_snapshot(stats: &[livekit::webrtc::stats::RtcStats]) -> Option<AudioTxSnapshot> {
    use livekit::webrtc::stats::RtcStats;
    let codecs: HashMap<&str, (&str, &str)> = stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::Codec(c) => Some((
                c.rtc.id.as_str(),
                (c.codec.mime_type.as_str(), c.codec.sdp_fmtp_line.as_str()),
            )),
            _ => None,
        })
        .collect();
    let mut total_bytes = 0u64;
    let mut total_pkts = 0u64;
    let mut codec_desc = String::new();
    let mut found = false;
    for one in stats {
        if let RtcStats::OutboundRtp(o) = one {
            if o.stream.kind == "audio" {
                found = true;
                total_bytes = total_bytes.saturating_add(o.sent.bytes_sent);
                total_pkts = total_pkts.saturating_add(o.sent.packets_sent);
                if codec_desc.is_empty() {
                    if let Some((mime, fmtp)) = codecs.get(o.stream.codec_id.as_str()) {
                        codec_desc = if fmtp.is_empty() {
                            (*mime).to_string()
                        } else {
                            format!("{mime} ({fmtp})")
                        };
                    }
                }
            }
        }
    }
    found.then_some(AudioTxSnapshot {
        bytes_sent: total_bytes,
        packets_sent: total_pkts,
        codec: codec_desc,
    })
}

#[derive(Debug, Default, Clone)]
pub(super) struct VideoTxSnapshot {
    pub(super) bytes_sent: u64,
    pub(super) frames_encoded: u64,
    pub(super) total_encode_time: f64,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) codec: String,
    pub(super) impl_name: String,
    pub(super) power_efficient: bool,
    pub(super) limitation: livekit::webrtc::stats::QualityLimitationReason,
    pub(super) res_changes: u32,
}

/// One layer of video that goes out: what viewers asked of it, and what its encoder gave.
#[derive(Debug, Default, Clone, PartialEq)]
pub(super) struct TxLayer {
    pub(super) ssrc: u32,
    pub(super) frames: u64,
    /// The whole pictures asked for, by those who can show nothing without one.
    pub(super) plis: u64,
    pub(super) key_frames: u64,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) impl_name: String,
}

pub(super) fn tx_layers(stats: &[livekit::webrtc::stats::RtcStats]) -> Vec<TxLayer> {
    use livekit::webrtc::stats::RtcStats;
    stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::OutboundRtp(o) if o.stream.kind == "video" && o.outbound.active => Some(TxLayer {
                ssrc: o.stream.ssrc,
                frames: u64::from(o.outbound.frames_encoded),
                plis: u64::from(o.outbound.pli_count),
                key_frames: u64::from(o.outbound.key_frames_encoded),
                width: o.outbound.frame_width,
                height: o.outbound.frame_height,
                impl_name: o.outbound.encoder_implementation.clone(),
            }),
            _ => None,
        })
        .collect()
}

#[derive(Debug, Default, Clone)]
pub(super) struct VideoRxSnapshot {
    pub(super) streams: u32,
    pub(super) bytes_received: u64,
    /// Of these, the ones that came again: packets asked for once more, and the old ones a media
    /// server repeats to measure the line. They hold no new picture.
    pub(super) bytes_resent: u64,
    pub(super) frames_received: u64,
    pub(super) frames_decoded: u64,
    pub(super) frames_dropped: u64,
    pub(super) total_decode_time: f64,
    pub(super) freezes: u32,
    pub(super) key_frames_decoded: u64,
    pub(super) packets_received: u64,
    pub(super) packets_discarded: u64,
    pub(super) packets_lost: u64,
    pub(super) packets_resent: u64,
    pub(super) nacks: u64,
    pub(super) plis: u64,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) codec: String,
    pub(super) impl_name: String,
}

impl VideoRxSnapshot {
    /// The data that came for the first time since `prev`.
    pub(super) fn new_bytes_since(&self, prev: &Self) -> u64 {
        let first_time = |s: &Self| s.bytes_received.saturating_sub(s.bytes_resent);
        first_time(self).saturating_sub(first_time(prev))
    }
}

pub(super) fn is_hw_codec_impl(impl_name: &str, power_efficient: bool) -> bool {
    let lower = impl_name.to_ascii_lowercase();
    if lower.is_empty() {
        return power_efficient;
    }
    let has_sw = lower.contains("openh264")
        || lower.contains("libvpx")
        || lower.contains("libaom")
        || lower.contains("ffmpeg")
        || lower.contains("dav1d")
        || lower.contains(" sw ");
    if has_sw {
        return false;
    }
    let has_hw = lower.contains("mediafoundation")
        || lower.contains("nvidia")
        || lower.contains("nvenc")
        || lower.contains("nvdec")
        || lower.contains("nvcuvid")
        || lower.contains("vaapi")
        || lower.contains("videotoolbox")
        || lower.contains("externalencoder")
        || lower.contains("mediacodec")
        || lower.contains("jetson")
        || lower.contains("amf")
        || lower.contains("qsv");
    if has_hw {
        return true;
    }
    power_efficient
}

/// Which encoder or decoder works, in one word of a short list (the raw names are too varied to count).
pub(super) fn codec_impl_tag(impl_name: &str) -> &'static str {
    let lower = impl_name.to_ascii_lowercase();
    if lower.is_empty() || lower == "unknown" {
        return "none";
    }
    [
        // The graphics card gave up in the middle of a stream and the processor took over.
        ("mediafoundation h264 sw", "mediafoundation_cpu"),
        ("mediafoundation", "mediafoundation"),
        ("nvidia", "nvidia"),
        ("nvenc", "nvidia"),
        ("nvdec", "nvidia"),
        ("vaapi", "vaapi"),
        ("videotoolbox", "videotoolbox"),
        ("openh264", "openh264"),
        ("libvpx", "libvpx"),
        ("libaom", "libaom"),
        ("dav1d", "dav1d"),
        ("ffmpeg", "ffmpeg"),
    ]
    .into_iter()
    .find(|(part, _)| lower.contains(part))
    .map_or("other", |(_, tag)| tag)
}

fn perf_codec_tag(codec_or_mime: &str) -> &'static str {
    let lower = codec_or_mime.to_ascii_lowercase();
    if lower.contains("av1") {
        "av1"
    } else if lower.contains("h264") || lower.contains("avc") {
        "h264"
    } else if lower.contains("vp8") {
        "vp8"
    } else if lower.contains("vp9") {
        "vp9"
    } else {
        "other"
    }
}

fn perf_fps_bucket(fps: f64) -> &'static str {
    if fps >= 50.0 {
        "50plus"
    } else if fps >= 30.0 {
        "30_49"
    } else if fps >= 15.0 {
        "15_29"
    } else {
        "lt15"
    }
}

pub(super) fn perf_lim_bucket(reason: livekit::webrtc::stats::QualityLimitationReason) -> &'static str {
    use livekit::webrtc::stats::QualityLimitationReason;
    match reason {
        QualityLimitationReason::Cpu => "cpu",
        QualityLimitationReason::Bandwidth => "bw",
        QualityLimitationReason::None | QualityLimitationReason::Other => "none",
    }
}

fn perf_cap_bucket(total_ms: f64) -> &'static str {
    if total_ms <= 0.0 || !total_ms.is_finite() {
        "na"
    } else if total_ms < 4.0 {
        "lt4"
    } else if total_ms <= 10.0 {
        "4_10"
    } else {
        "10plus"
    }
}

fn perf_drop_bucket(dropped: u64, decoded: u64) -> &'static str {
    let total = dropped.saturating_add(decoded);
    if total == 0 {
        return "ok";
    }
    let pct = (dropped as f64 * 100.0) / total as f64;
    if pct >= 5.0 {
        "high"
    } else if pct >= 1.0 {
        "warn"
    } else {
        "ok"
    }
}

pub(super) fn perf_enc_init_detail(codec: &str, hw: bool, layers: usize, height: u32, fps: u32) -> String {
    let c = perf_codec_tag(codec);
    let mode = if hw { "hw" } else { "sw" };
    let l = layers.clamp(1, 3);
    let h = match height {
        360 => "360",
        480 => "480",
        720 => "720",
        1080 => "1080",
        1440 => "1440",
        2160 => "2160",
        _ => "other",
    };
    let f = match fps {
        15 => "15",
        30 => "30",
        60 => "60",
        120 => "120",
        _ => "other",
    };
    format!("{c}_{mode}_{l}l_{h}p{f}")
}

pub(super) fn perf_enc_health_detail(
    hw: bool,
    fps: f64,
    lim: livekit::webrtc::stats::QualityLimitationReason,
    cap_plus_conv_ms: f64,
) -> String {
    let mode = if hw { "hw" } else { "sw" };
    format!(
        "{mode}_fps{}_lim{}_cap{}",
        perf_fps_bucket(fps),
        perf_lim_bucket(lim),
        perf_cap_bucket(cap_plus_conv_ms),
    )
}

pub(super) fn perf_dec_health_detail(codec: &str, hw: bool, fps: f64, dropped: u64, decoded: u64) -> String {
    let c = perf_codec_tag(codec);
    let mode = if hw { "hw" } else { "sw" };
    format!(
        "{c}_{mode}_fps{}_drop{}",
        perf_fps_bucket(fps),
        perf_drop_bucket(dropped, decoded),
    )
}

pub(super) fn video_tx_snapshot(stats: &[livekit::webrtc::stats::RtcStats]) -> Option<VideoTxSnapshot> {
    use livekit::webrtc::stats::RtcStats;
    let codecs: HashMap<&str, &str> = stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::Codec(c) => Some((c.rtc.id.as_str(), c.codec.mime_type.as_str())),
            _ => None,
        })
        .collect();
    let mut best: Option<VideoTxSnapshot> = None;
    let mut total_bytes = 0u64;
    for one in stats {
        if let RtcStats::OutboundRtp(o) = one {
            if o.stream.kind != "video" || o.outbound.frames_encoded == 0 {
                continue;
            }
            total_bytes = total_bytes.saturating_add(o.sent.bytes_sent);
            let better = best.as_ref().is_none_or(|b| {
                o.outbound.frame_height > b.height
                    || (o.outbound.frame_height == b.height
                        && u64::from(o.outbound.frames_encoded) > b.frames_encoded)
            });
            if better {
                best = Some(VideoTxSnapshot {
                    bytes_sent: o.sent.bytes_sent,
                    frames_encoded: u64::from(o.outbound.frames_encoded),
                    total_encode_time: o.outbound.total_encode_time,
                    width: o.outbound.frame_width,
                    height: o.outbound.frame_height,
                    codec: codecs
                        .get(o.stream.codec_id.as_str())
                        .copied()
                        .unwrap_or("")
                        .to_string(),
                    impl_name: o.outbound.encoder_implementation.clone(),
                    power_efficient: o.outbound.power_efficient_encoder,
                    limitation: o.outbound.quality_limitation_reason,
                    res_changes: o.outbound.quality_limitation_resolution_changes,
                });
            }
        }
    }
    if let Some(ref mut top) = best {
        top.bytes_sent = total_bytes;
    }
    best
}

pub(super) fn video_rx_snapshot(stats: &[livekit::webrtc::stats::RtcStats]) -> Option<VideoRxSnapshot> {
    video_rx_sum(stats, |i| i.frames_decoded > 0)
}

/// The same for the streams that never gave a picture: what arrives of them all the same.
pub(super) fn undecoded_rx_snapshot(stats: &[livekit::webrtc::stats::RtcStats]) -> Option<VideoRxSnapshot> {
    video_rx_sum(stats, |i| i.frames_decoded == 0)
}

/// The same for one track alone, by the id WebRTC gives it.
pub(super) fn track_rx_snapshot(stats: &[livekit::webrtc::stats::RtcStats], track_id: &str) -> Option<VideoRxSnapshot> {
    video_rx_sum(stats, |i| i.track_identifier == track_id)
}

fn video_rx_sum(
    stats: &[livekit::webrtc::stats::RtcStats],
    is_wanted: impl Fn(&livekit::webrtc::stats::dictionaries::InboundRtpStreamStats) -> bool,
) -> Option<VideoRxSnapshot> {
    use livekit::webrtc::stats::RtcStats;
    let codecs: HashMap<&str, &str> = stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::Codec(c) => Some((c.rtc.id.as_str(), c.codec.mime_type.as_str())),
            _ => None,
        })
        .collect();
    let mut agg = VideoRxSnapshot::default();
    for one in stats {
        if let RtcStats::InboundRtp(i) = one {
            if i.stream.kind != "video" || !is_wanted(&i.inbound) {
                continue;
            }
            agg.streams = agg.streams.saturating_add(1);
            agg.bytes_received = agg.bytes_received.saturating_add(i.inbound.bytes_received);
            agg.bytes_resent = agg.bytes_resent.saturating_add(i.inbound.retransmitted_bytes_received);
            agg.frames_received = agg
                .frames_received
                .saturating_add(i.inbound.frames_received);
            agg.frames_decoded = agg
                .frames_decoded
                .saturating_add(u64::from(i.inbound.frames_decoded));
            agg.frames_dropped = agg
                .frames_dropped
                .saturating_add(u64::from(i.inbound.frames_dropped));
            agg.total_decode_time += i.inbound.total_decode_time;
            agg.freezes = agg.freezes.saturating_add(i.inbound.freeze_count);
            agg.key_frames_decoded += u64::from(i.inbound.key_frames_decoded);
            agg.packets_received = agg
                .packets_received
                .saturating_add(i.received.packets_received);
            agg.packets_discarded = agg
                .packets_discarded
                .saturating_add(i.inbound.packets_discarded);
            agg.packets_lost += i.received.packets_lost.max(0) as u64;
            agg.packets_resent += i.inbound.retransmitted_packets_received;
            agg.nacks += u64::from(i.inbound.nack_count);
            agg.plis += u64::from(i.inbound.pli_count);
            if i.inbound.frame_height >= agg.height {
                agg.width = i.inbound.frame_width;
                agg.height = i.inbound.frame_height;
                agg.codec = codecs
                    .get(i.stream.codec_id.as_str())
                    .copied()
                    .unwrap_or("")
                    .to_string();
                agg.impl_name = i.inbound.decoder_implementation.clone();
            }
        }
    }
    (agg.streams > 0).then_some(agg)
}

/// What the upload holds, in kb/s: the bandwidth estimate of the publisher connection's active
/// candidate pair (the one its transport selected, else the nominated one that succeeded).
fn upload_kbps(stats: &[livekit::webrtc::stats::RtcStats]) -> u32 {
    use livekit::webrtc::stats::{IceCandidatePairState, RtcStats};
    let selected: Vec<&str> = stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::Transport(t) => Some(t.transport.selected_candidate_pair_id.as_str()),
            _ => None,
        })
        .filter(|id| !id.is_empty())
        .collect();
    stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::CandidatePair(p) => Some(p),
            _ => None,
        })
        .find(|p| {
            if selected.is_empty() {
                p.candidate_pair.nominated && p.candidate_pair.state == Some(IceCandidatePairState::Succeeded)
            } else {
                selected.contains(&p.rtc.id.as_str())
            }
        })
        .map(|p| (p.candidate_pair.available_outgoing_bitrate / 1000.0).round() as u32)
        .unwrap_or(0)
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct VoiceConnStats {
    pub rtt_ms: Option<u32>,
    pub packet_loss_pct: Option<f32>,
    pub jitter_ms: Option<f32>,
    pub audio_codec: Option<String>,
    pub video_codec: Option<String>,
    pub upload_kbps: Option<u32>,
}

fn normalize_codec_label(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("opus") {
        return Some("Opus".to_string());
    }
    if lower.contains("av1") || lower.contains("av01") {
        return Some("AV1".to_string());
    }
    if lower.contains("h264") || lower.contains("avc") {
        return Some("H.264".to_string());
    }
    if lower.contains("vp9") {
        return Some("VP9".to_string());
    }
    if lower.contains("vp8") {
        return Some("VP8".to_string());
    }
    let base = trimmed
        .split(|c: char| c == ' ' || c == '(')
        .next()
        .unwrap_or(trimmed);
    let short = base.rsplit('/').next().unwrap_or(base).trim();
    (!short.is_empty()).then(|| short.to_string())
}

fn active_rtt_ms(stats: &[livekit::webrtc::stats::RtcStats]) -> Option<u32> {
    use livekit::webrtc::stats::{IceCandidatePairState, RtcStats};
    let selected: Vec<&str> = stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::Transport(t) => Some(t.transport.selected_candidate_pair_id.as_str()),
            _ => None,
        })
        .filter(|id| !id.is_empty())
        .collect();
    let pair = stats
        .iter()
        .filter_map(|one| match one {
            RtcStats::CandidatePair(p) => Some(p),
            _ => None,
        })
        .find(|p| {
            if selected.is_empty() {
                p.candidate_pair.nominated
                    && p.candidate_pair.state == Some(IceCandidatePairState::Succeeded)
            } else {
                selected.contains(&p.rtc.id.as_str())
            }
        })?;
    let rtt = pair.candidate_pair.current_round_trip_time;
    if rtt.is_finite() && rtt > 0.0 {
        Some((rtt * 1000.0).round() as u32)
    } else {
        None
    }
}

pub fn extract_voice_conn_stats(
    pub_stats: &[livekit::webrtc::stats::RtcStats],
    sub_stats: &[livekit::webrtc::stats::RtcStats],
) -> VoiceConnStats {
    use livekit::webrtc::stats::RtcStats;
    let rtt_ms = active_rtt_ms(pub_stats).or_else(|| active_rtt_ms(sub_stats));
    let up = upload_kbps(pub_stats);
    let upload_kbps = (up > 0).then_some(up);

    let audio_codec = audio_tx_snapshot(pub_stats)
        .and_then(|s| normalize_codec_label(&s.codec))
        .or_else(|| {
            let codecs: HashMap<&str, &str> = sub_stats
                .iter()
                .filter_map(|one| match one {
                    RtcStats::Codec(c) => Some((c.rtc.id.as_str(), c.codec.mime_type.as_str())),
                    _ => None,
                })
                .collect();
            sub_stats.iter().find_map(|one| match one {
                RtcStats::InboundRtp(i) if i.stream.kind == "audio" => codecs
                    .get(i.stream.codec_id.as_str())
                    .and_then(|m| normalize_codec_label(m)),
                _ => None,
            })
        });

    let video_codec = video_tx_snapshot(pub_stats)
        .and_then(|s| normalize_codec_label(&s.codec))
        .or_else(|| video_rx_snapshot(sub_stats).and_then(|s| normalize_codec_label(&s.codec)));

    let mut total_lost: i64 = 0;
    let mut total_recv: u64 = 0;
    let mut max_jitter_s: f64 = 0.0;
    let mut has_in_audio = false;
    for one in sub_stats {
        if let RtcStats::InboundRtp(i) = one {
            if i.stream.kind == "audio" {
                has_in_audio = true;
                total_lost = total_lost.saturating_add(i.received.packets_lost.max(0));
                total_recv = total_recv.saturating_add(i.received.packets_received);
                if i.received.jitter.is_finite() && i.received.jitter > max_jitter_s {
                    max_jitter_s = i.received.jitter;
                }
            }
        }
    }
    let (packet_loss_pct, jitter_ms) = if has_in_audio {
        let total = total_recv.saturating_add(total_lost.max(0) as u64);
        let loss = if total > 0 {
            Some(((total_lost.max(0) as f64) * 100.0 / (total as f64)) as f32)
        } else {
            Some(0.0)
        };
        let jit = (max_jitter_s > 0.0).then_some((max_jitter_s * 1000.0) as f32);
        (loss, jit)
    } else {
        let mut frac: Option<f32> = None;
        let mut rjit: Option<f32> = None;
        for one in pub_stats {
            if let RtcStats::RemoteInboundRtp(r) = one {
                if r.stream.kind == "audio" {
                    if r.remote_inbound.fraction_lost.is_finite() {
                        frac = Some((r.remote_inbound.fraction_lost.max(0.0) * 100.0) as f32);
                    }
                    if r.received.jitter.is_finite() && r.received.jitter > 0.0 {
                        rjit = Some((r.received.jitter * 1000.0) as f32);
                    }
                }
            }
        }
        (frac, rjit)
    };

    VoiceConnStats {
        rtt_ms,
        packet_loss_pct,
        jitter_ms,
        audio_codec,
        video_codec,
        upload_kbps,
    }
}

impl MediaTask {
    pub(super) fn measure_upload(&self) {
        if let Some(call) = self.active.as_ref() {
            let room = call.room.clone();
            let evt = self.evt_tx.clone();
            let allow_hw = self.audio_shared.hw_video_encode.load(Ordering::Relaxed);
            tokio::spawn(async move {
                let encoder = allow_hw
                    && screen_hw_plan() != ScreenHwPlan::Software
                    && tokio::task::spawn_blocking(probe_hardware_video_encoders)
                        .await
                        .map(|caps| caps.has_hw_h264)
                        .unwrap_or(false);
                let kbps = room
                    .get_stats()
                    .await
                    .map(|stats| upload_kbps(&stats.publisher_stats))
                    .unwrap_or(0);
                let _ = evt.send(MediaEvent::UploadMeasured { kbps, encoder });
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn the_upload_is_the_estimate_of_the_pair_the_transport_selected() {
        use livekit::webrtc::stats::{CandidatePairStats, IceCandidatePairState, RtcStats, TransportStats};
        let pair = |id: &str, kbps: f64, nominated: bool| {
            let mut p = CandidatePairStats::default();
            p.rtc.id = id.into();
            p.candidate_pair.available_outgoing_bitrate = kbps * 1000.0;
            p.candidate_pair.nominated = nominated;
            p.candidate_pair.state = Some(IceCandidatePairState::Succeeded);
            RtcStats::CandidatePair(p)
        };
        let mut transport = TransportStats::default();
        transport.transport.selected_candidate_pair_id = "b".into();
        let stats = vec![pair("a", 900.0, true), pair("b", 6400.0, false), RtcStats::Transport(transport)];
        assert_eq!(upload_kbps(&stats), 6400);
        assert_eq!(upload_kbps(&stats[..2]), 900, "no transport said: the nominated pair");
        assert_eq!(upload_kbps(&[]), 0, "nothing measured yet");
    }

#[test]
    fn perf_telemetry_helpers_classify_backends_and_format_server_allowlist_tokens() {
        use livekit::webrtc::stats::QualityLimitationReason;
        assert!(is_hw_codec_impl("MediaFoundation H264 HW Encoder", false));
        assert!(is_hw_codec_impl("SimulcastEncoderAdapter (NvEncoder, NvEncoder)", false));
        assert!(is_hw_codec_impl("VideoToolbox", false));
        assert!(is_hw_codec_impl("VAAPI", false));
        assert!(!is_hw_codec_impl("OpenH264", false));
        assert!(!is_hw_codec_impl("libaom", false));
        assert!(!is_hw_codec_impl("FFmpeg", false));
        assert!(is_hw_codec_impl("", true));

        assert_eq!(
            perf_enc_init_detail("H264", true, 3, 1080, 60),
            "h264_hw_3l_1080p60"
        );
        assert_eq!(
            perf_enc_init_detail("H264", false, 1, 1080, 30),
            "h264_sw_1l_1080p30"
        );
        assert_eq!(
            perf_enc_init_detail("AV1", true, 3, 1440, 60),
            "av1_hw_3l_1440p60"
        );
        assert_eq!(
            perf_enc_health_detail(true, 59.5, QualityLimitationReason::None, 2.3),
            "hw_fps50plus_limnone_caplt4"
        );
        assert_eq!(
            perf_enc_health_detail(false, 22.0, QualityLimitationReason::Cpu, 14.5),
            "sw_fps15_29_limcpu_cap10plus"
        );
        assert_eq!(
            perf_dec_health_detail("video/H264", true, 59.9, 1, 1800),
            "h264_hw_fps50plus_dropok"
        );
        assert_eq!(
            perf_dec_health_detail("video/AV1", false, 35.0, 40, 960),
            "av1_sw_fps30_49_dropwarn"
        );
        assert_eq!(
            perf_dec_health_detail("video/VP8", false, 12.0, 100, 900),
            "vp8_sw_fpslt15_drophigh"
        );
    }

#[test]
    fn audio_tx_snapshot_extracts_bytes_packets_and_opus_fmtp() {
        use livekit::webrtc::stats::{CodecStats, OutboundRtpStats, RtcStats};
        let mut codec = CodecStats::default();
        codec.rtc.id = "c1".into();
        codec.codec.mime_type = "audio/opus".into();
        codec.codec.sdp_fmtp_line = "minptime=10;useinbandfec=1;maxaveragebitrate=96000".into();

        let mut out = OutboundRtpStats::default();
        out.stream.kind = "audio".into();
        out.stream.codec_id = "c1".into();
        out.sent.bytes_sent = 360_000;
        out.sent.packets_sent = 1500;

        let snap = audio_tx_snapshot(&[RtcStats::Codec(codec), RtcStats::OutboundRtp(out)])
            .expect("audio outbound stats must be extracted");
        assert_eq!(snap.bytes_sent, 360_000);
        assert_eq!(snap.packets_sent, 1500);
        assert!(snap.codec.contains("audio/opus") && snap.codec.contains("maxaveragebitrate=96000"));
    }

    /// A frozen share is found by its own track among the others: the id the track gives itself must
    /// be the one the library writes in its stats.
    #[tokio::test]
    async fn net_loopback_a_track_is_found_in_the_stats_by_its_own_id() {
        use livekit::webrtc::{
            media_stream_track::MediaStreamTrack,
            ice_candidate::IceCandidate,
            peer_connection::{AnswerOptions, OfferOptions},
            peer_connection_factory::{PeerConnectionFactory, RtcConfiguration, native::PeerConnectionFactoryExt},
            video_frame::{I420Buffer, VideoFrame, VideoRotation},
            video_source::{VideoResolution, native::NativeVideoSource},
        };
        let factory = PeerConnectionFactory::default();
        let theirs = factory.create_peer_connection(RtcConfiguration::default()).unwrap();
        let ours = factory.create_peer_connection(RtcConfiguration::default()).unwrap();
        let (to_ours, mut for_ours) = tokio::sync::mpsc::unbounded_channel::<IceCandidate>();
        let (to_theirs, mut for_theirs) = tokio::sync::mpsc::unbounded_channel::<IceCandidate>();
        let (came, mut tracks) = tokio::sync::mpsc::unbounded_channel();
        theirs.on_ice_candidate(Some(Box::new(move |c| drop(to_ours.send(c)))));
        ours.on_ice_candidate(Some(Box::new(move |c| drop(to_theirs.send(c)))));
        ours.on_track(Some(Box::new(move |event| drop(came.send(event.track)))));

        let source = NativeVideoSource::new(VideoResolution { width: 320, height: 180 }, false);
        for name in ["one", "two"] {
            let track = factory.create_video_track(name, source.clone());
            theirs.add_track(MediaStreamTrack::Video(track), &["share"]).unwrap();
        }
        let offer = theirs.create_offer(OfferOptions::default()).await.unwrap();
        theirs.set_local_description(offer.clone()).await.unwrap();
        ours.set_remote_description(offer).await.unwrap();
        let answer = ours.create_answer(AnswerOptions::default()).await.unwrap();
        ours.set_local_description(answer.clone()).await.unwrap();
        theirs.set_remote_description(answer).await.unwrap();
        let ids = [tracks.recv().await.unwrap().id(), tracks.recv().await.unwrap().id()];
        assert_ne!(ids[0], ids[1]);

        let mut found = Vec::new();
        for n in 0..200 {
            while let Ok(c) = for_ours.try_recv() {
                ours.add_ice_candidate(c).await.unwrap();
            }
            while let Ok(c) = for_theirs.try_recv() {
                theirs.add_ice_candidate(c).await.unwrap();
            }
            source.capture_frame(&VideoFrame {
                rotation: VideoRotation::VideoRotation0,
                timestamp_us: 0,
                frame_metadata: None,
                buffer: I420Buffer::new(320, 180),
            });
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            if n % 10 == 9 {
                let stats = ours.get_stats().await.unwrap();
                found = ids.iter().filter_map(|id| track_rx_snapshot(&stats, id)).collect();
                if found.len() == 2 && found.iter().all(|one| one.frames_decoded > 0) {
                    break;
                }
            }
        }
        assert_eq!(found.len(), 2);
        assert!(found.iter().all(|one| one.streams == 1 && one.frames_decoded > 0 && one.bytes_received > 0));
        assert!(track_rx_snapshot(&ours.get_stats().await.unwrap(), "another").is_none());
        theirs.close();
        ours.close();
    }
}
