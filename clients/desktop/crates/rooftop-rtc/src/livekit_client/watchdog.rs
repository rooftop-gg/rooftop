//! What watches a picture that goes out: no viewer, it rests; no picture from the graphics card, it changes encoder.

use livekit::{
    Room,
    prelude::{LocalTrack, LocalVideoTrack},
};
use parking_lot::Mutex;
use rooftop_audio::audio::AudioShared;
use std::{
    collections::HashSet,
    sync::{Arc, atomic::Ordering},
};
use tokio::sync::mpsc;

use super::messages::InternalMediaEvt;
use crate::video::{PREVIEW_MODE_OFF, VideoStats};

pub(super) fn spawn_camera_hw_watchdog(
    pub_track: livekit::publication::LocalTrackPublication,
    codec_label: &'static str,
    call_gen: u64,
    cam_gen: u64,
    int_tx: mpsc::UnboundedSender<InternalMediaEvt>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        let Some(track) = pub_track.track() else {
            return;
        };
        let Ok(stats) = track.get_stats().await else {
            return;
        };
        let mut bytes_sent = 0u64;
        let mut frames_encoded = 0u64;
        for one in &stats {
            if let livekit::webrtc::stats::RtcStats::OutboundRtp(o) = one {
                if o.stream.kind == "video" {
                    bytes_sent = bytes_sent.saturating_add(o.sent.bytes_sent);
                    frames_encoded = frames_encoded.saturating_add(u64::from(o.outbound.frames_encoded));
                }
            }
        }
        if bytes_sent == 0 && frames_encoded == 0 {
            rooftop_core::diag::log(format!(
                "livekit camera watchdog: {codec_label} produced 0 encoded frames after 5s; falling back to software"
            ));
            let _ = int_tx.send(InternalMediaEvt::CamEncoderFallback { call_gen, cam_gen });
        }
    })
}

const SCREEN_HW_WATCHDOG_SECS: u8 = 5;
/// The system already said that the encoder gave up: no need to wait for it as long.
const SCREEN_HW_REFUSED_SECS: u8 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScreenWatchdogAction {
    Wait,
    Healthy,
    Fallback,
}

fn step_screen_hw_watchdog(
    streak: &mut u8,
    bytes_sent: u64,
    frames_encoded: u64,
    encoder_expected: bool,
    refused: bool,
) -> ScreenWatchdogAction {
    if bytes_sent > 0 || frames_encoded > 0 {
        return ScreenWatchdogAction::Healthy;
    }
    if !encoder_expected {
        *streak = 0;
        return ScreenWatchdogAction::Wait;
    }
    *streak = streak.saturating_add(1);
    if *streak >= if refused { SCREEN_HW_REFUSED_SECS } else { SCREEN_HW_WATCHDOG_SECS } {
        ScreenWatchdogAction::Fallback
    } else {
        ScreenWatchdogAction::Wait
    }
}

/// An encoder refused to start: why, told once. `stage 0xHRESULT (name)` where Windows says it.
pub(super) fn take_encoder_refusal() -> Option<String> {
    let refused = rooftop_core::diag::take_encoder_refused();
    windows_encoder_refusal().or_else(|| refused.then(|| "refused".into()))
}

#[cfg(windows)]
fn windows_encoder_refusal() -> Option<String> {
    unsafe extern "C" {
        fn rooftop_mf_take_encoder_failure(out: *mut std::ffi::c_char, capacity: usize) -> usize;
    }
    let mut buf = [0u8; 256];
    // SAFETY: the callee writes at most `capacity` bytes and returns how many, without the final zero.
    let n = unsafe { rooftop_mf_take_encoder_failure(buf.as_mut_ptr().cast(), buf.len()) };
    (n > 0).then(|| String::from_utf8_lossy(&buf[..n.min(buf.len())]).into_owned())
}

#[cfg(not(windows))]
fn windows_encoder_refusal() -> Option<String> {
    None
}

/// The refusal as an anonymous counter: `nvidia_output_c00d36b4`.
pub(super) fn screen_hw_reason_detail(refusal: Option<&str>) -> String {
    let Some(refusal) = refusal else { return "silent".into() };
    if refusal == "refused" {
        return refusal.into();
    }
    let lower = refusal.to_ascii_lowercase();
    let maker = if lower.contains("nvidia") {
        "nvidia"
    } else if lower.contains("amd") {
        "amd"
    } else if lower.contains("intel") {
        "intel"
    } else {
        "other"
    };
    let mut words = lower.split_whitespace();
    let stage = words.next().unwrap_or("other");
    let code = words.next().and_then(|w| w.strip_prefix("0x")).unwrap_or("00000000");
    format!("{maker}_{stage}_{code}")
}

pub(super) fn screen_hw_fallback_detail(from_codec: &str, to_codec: &str, to_hw: bool) -> String {
    let norm = |c: &str| match c.to_ascii_lowercase().as_str() {
        "av1" => "av1",
        "h264" => "h264",
        "vp8" => "vp8",
        _ => "h264",
    };
    format!("{}_to_{}{}", norm(from_codec), norm(to_codec), if to_hw { "hw" } else { "" })
}

pub(super) fn has_video_rtp_stream(stats: &[livekit::webrtc::stats::RtcStats], outbound: bool) -> bool {
    use livekit::webrtc::stats::RtcStats;
    stats.iter().any(|one| match one {
        RtcStats::OutboundRtp(o) if outbound => o.stream.kind == "video",
        RtcStats::InboundRtp(i) if !outbound => i.stream.kind == "video",
        _ => false,
    })
}

pub(super) fn spawn_screen_watcher(
    local_video_track: LocalVideoTrack,
    vstats_watch: Arc<VideoStats>,
    watchers_ref: Arc<Mutex<HashSet<String>>>,
    audio_watch: Arc<AudioShared>,
) -> tokio::task::JoinHandle<()> {
    // Pause capture & conversion automatically when LiveKit dynacast reports 0 active
    // subscribers AND local preview is off (wakes in <1ms on viewer/preview activity).
    tokio::spawn(async move {
        // Brief startup grace so SFU negotiates and emits initial dynacast state.
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        let mut was_active = true;
        let mut pause_reported = false;
        let mut tick = tokio::time::interval(std::time::Duration::from_millis(250));
        loop {
            tick.tick().await;
            let preview_active =
                vstats_watch.preview_mode.load(Ordering::Relaxed) != PREVIEW_MODE_OFF;
            let dc_viewers = !watchers_ref.lock().is_empty();
            let layers = local_video_track.publishing_layers();
            let sfu_active = layers.is_empty() || layers.iter().any(|l| l.active);
            vstats_watch.unwatched.store(!dc_viewers && !sfu_active, Ordering::Relaxed);
            let should_capture = preview_active || dc_viewers || sfu_active;
            if should_capture != was_active {
                was_active = should_capture;
                vstats_watch.capture_gate.set_active(should_capture);
                if !should_capture && !pause_reported {
                    pause_reported = true;
                    audio_watch.push_telemetry(
                        "perf_capture_idle_pause",
                        "paused".to_string(),
                    );
                }
                rooftop_core::diag::log(if should_capture {
                    "screen capture resumed (viewer or preview active)"
                } else {
                    "screen capture paused (0 viewers, background)"
                });
            }
        }
    })
}

/// Detects a hardware screen-share encoder that accepted SDP signaling (`publish_track` returned
/// `Ok`) yet silently drops every frame at `InitEncode`/`Encode` (causing SFU `publish time out`).
/// Waits for `SCREEN_HW_WATCHDOG_SECS` consecutive active seconds while the room is connected, the
/// publication is unmuted, capture has pushed at least one frame, and the WebRTC sender has at
/// least one active encoding layer (`publishing_layers()` non-empty and `any(|l| l.active)`).
/// Never treats `peers_watching_me` alone as active so dynacast pauses (e.g. a viewer minimized to
/// tray) cannot trigger a false fallback. Exits immediately once the first encoded frame or RTP
/// byte leaves.
#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_screen_hw_watchdog(
    room: Arc<Room>,
    pub_track: livekit::publication::LocalTrackPublication,
    codec_label: &'static str,
    layers: usize,
    call_gen: u64,
    screen_gen: u64,
    start_outbound_frames: u64,
    video_stats: Arc<VideoStats>,
    int_tx: mpsc::UnboundedSender<InternalMediaEvt>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let step = std::time::Duration::from_secs(1);
        let mut tick = tokio::time::interval_at(tokio::time::Instant::now() + step, step);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut streak: u8 = 0;
        let mut refusal = None;
        loop {
            tick.tick().await;
            refusal = refusal.or_else(take_encoder_refusal);
            let Some(track) = pub_track.track() else {
                return;
            };
            let Ok(stats) = track.get_stats().await else {
                continue;
            };
            let mut bytes_sent = 0u64;
            let mut frames_encoded = 0u64;
            for one in &stats {
                if let livekit::webrtc::stats::RtcStats::OutboundRtp(o) = one {
                    if o.stream.kind == "video" {
                        bytes_sent = bytes_sent.saturating_add(o.sent.bytes_sent);
                        frames_encoded =
                            frames_encoded.saturating_add(u64::from(o.outbound.frames_encoded));
                    }
                }
            }
            let captured = video_stats.outbound_frames.load(Ordering::Relaxed);
            let has_captured_frame = captured > start_outbound_frames;
            let capture_active = video_stats.capture_gate.is_active();
            let room_connected = room.connection_state() == livekit::ConnectionState::Connected;
            let unmuted = !pub_track.is_muted();
            let sfu_active = match &track {
                LocalTrack::Video(vt) => vt.publishing_layers().iter().any(|l| l.active),
                _ => false,
            };
            let encoder_expected =
                room_connected && unmuted && capture_active && has_captured_frame && sfu_active;
            match step_screen_hw_watchdog(&mut streak, bytes_sent, frames_encoded, encoder_expected, refusal.is_some()) {
                ScreenWatchdogAction::Healthy => return,
                ScreenWatchdogAction::Wait => {}
                ScreenWatchdogAction::Fallback => {
                    rooftop_core::diag::log(format!(
                        "livekit screen watchdog: HW-{codec_label} ({layers} layers) produced 0 encoded frames after {streak}s (captured={}, refusal={refusal:?}); changing encoder",
                        captured.saturating_sub(start_outbound_frames)
                    ));
                    let _ = int_tx.send(InternalMediaEvt::ScreenEncoderFallback {
                        call_gen,
                        screen_gen,
                        from_codec: codec_label,
                        from_layers: layers,
                        refusal,
                    });
                    return;
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn screen_hw_watchdog_requires_five_active_zero_frame_ticks() {
        let mut streak = 0u8;
        // Capture not yet pushing frames or SFU paused by dynacast: never advances.
        for _ in 0..10 {
            assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 0, false, false), ScreenWatchdogAction::Wait);
            assert_eq!(streak, 0);
        }
        // Four consecutive active zero-frame ticks wait; a dynacast pause resets the streak.
        for i in 1..=4 {
            assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 0, true, false), ScreenWatchdogAction::Wait);
            assert_eq!(streak, i);
        }
        assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 0, false, false), ScreenWatchdogAction::Wait);
        assert_eq!(streak, 0);
        // Any encoded frame or RTP byte immediately marks the hardware encoder healthy.
        assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 1, true, false), ScreenWatchdogAction::Healthy);
        assert_eq!(step_screen_hw_watchdog(&mut streak, 1200, 0, false, false), ScreenWatchdogAction::Healthy);
        // Five consecutive active zero-frame ticks trigger the software fallback.
        for _ in 1..=4 {
            assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 0, true, false), ScreenWatchdogAction::Wait);
        }
        assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 0, true, false), ScreenWatchdogAction::Fallback);

        // An encoder that said no is not waited for as long.
        streak = 0;
        assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 0, true, true), ScreenWatchdogAction::Wait);
        assert_eq!(step_screen_hw_watchdog(&mut streak, 0, 0, true, true), ScreenWatchdogAction::Fallback);

        assert_eq!(screen_hw_fallback_detail("H264", "H264", false), "h264_to_h264");
        assert_eq!(screen_hw_fallback_detail("H264", "H264", true), "h264_to_h264hw");
        assert_eq!(screen_hw_fallback_detail("H264", "VP8", false), "h264_to_vp8");
        assert_eq!(screen_hw_fallback_detail("AV1", "H264", true), "av1_to_h264hw");
        assert_eq!(screen_hw_fallback_detail("AV1", "VP8", false), "av1_to_vp8");

        assert_eq!(screen_hw_reason_detail(Some("output 0xc00d36b4 (NVIDIA H.264 Encoder MFT)")), "nvidia_output_c00d36b4");
        assert_eq!(screen_hw_reason_detail(Some("start 0x8000ffff (Intel Quick Sync)")), "intel_start_8000ffff");
        assert_eq!(screen_hw_reason_detail(Some("refused")), "refused");
        assert_eq!(screen_hw_reason_detail(None), "silent");
    }
}
