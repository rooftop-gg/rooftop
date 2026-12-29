//! The pictures that come from the others.

use livekit::webrtc::video_stream::native::NativeVideoStream;
use std::{
    sync::{Arc, atomic::Ordering},
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use super::{
    clip::TrackTapGuard,
    picture::{DecodedVideoFrame, bgra_to_render_image},
    pixels::{fit_aspect_even, i420_to_bgra},
    stats::VideoStats,
};

pub fn spawn_remote_video_consumer(
    peer_id: String,
    peer_name: String,
    track: livekit::webrtc::video_track::RtcVideoTrack,
    is_camera: bool,
    emit_gpui_image: bool,
    stats: Arc<VideoStats>,
    frame_tx: mpsc::Sender<DecodedVideoFrame>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        use futures_util::StreamExt;
        let _clip_tap = (!is_camera).then(|| {
            TrackTapGuard::new(track.id(), peer_id.clone(), stats.clips.clone())
        });
        let mut stream = NativeVideoStream::new(track);
        let mut fps_start = Instant::now();
        let mut fps_count: u32 = 0;
        let mut current_fps: u32 = 0;
        let mut logged_first_frame = false;
        let mut sent_first_gpui_frame = false;

        while let Some(frame) = stream.next().await {
            let w = frame.buffer.width();
            let h = frame.buffer.height();
            if !logged_first_frame {
                logged_first_frame = true;
                rooftop_core::diag::log(format!(
                    "video first frame decoded peer={peer_id} size={w}x{h} camera={is_camera}"
                ));
            }
            if !is_camera {
                stats.last_width.store(w, Ordering::Relaxed);
                stats.last_height.store(h, Ordering::Relaxed);
                stats.inbound_frames.fetch_add(1, Ordering::Relaxed);
                stats.record_peer_screen_frame(&peer_id);
                if stats.clips.wants_thumbnail(&peer_id) {
                    stats.clips.maybe_push_thumbnail(&peer_id, frame.buffer.to_i420());
                }
            }

            fps_count += 1;
            let elapsed = fps_start.elapsed();
            if elapsed >= Duration::from_secs(1) {
                current_fps = ((fps_count as f64) / elapsed.as_secs_f64()).round() as u32;
                if !is_camera {
                    stats.inbound_fps.store(current_fps, Ordering::Relaxed);
                }
                fps_start = Instant::now();
                fps_count = 0;
            }

            // Skip YUV->BGRA conversion & GPU texture allocation entirely when hidden (`cap_h == 0`)
            // or when GPUI hasn't drained the bounded queue yet; cap grid tiles to `cap_h` before BGRA.
            // Never drop the very first GPUI frame on a transient full queue so static screen shares
            // always exit "Connecting to stream..." immediately.
            let cap_h = stats.remote_render_cap.load(Ordering::Relaxed);
            if emit_gpui_image && cap_h > 0 && (!sent_first_gpui_frame || frame_tx.capacity() > 0) {
                let mut i420 = frame.buffer.to_i420();
                if !is_camera && h > cap_h {
                    let (tw, th) = fit_aspect_even(w, h, cap_h.saturating_mul(32) / 9, cap_h);
                    if tw < w || th < h {
                        i420 = i420.scale(tw as i32, th as i32);
                    }
                }
                let (bw, bh, bgra) = i420_to_bgra(&i420);
                if let Some(image) = bgra_to_render_image(bw, bh, bgra) {
                    let decoded = DecodedVideoFrame {
                        peer_id: peer_id.clone(),
                        peer_name: peer_name.clone(),
                        height: h,
                        fps: current_fps,
                        image,
                        is_local: false,
                        is_camera,
                    };
                    if !sent_first_gpui_frame {
                        if tokio::time::timeout(Duration::from_millis(250), frame_tx.send(decoded))
                            .await
                            .is_ok_and(|r| r.is_ok())
                        {
                            sent_first_gpui_frame = true;
                        }
                    } else {
                        let _ = frame_tx.try_send(decoded);
                    }
                }
            }
        }
        if !is_camera {
            stats.inbound_fps.store(0, Ordering::Relaxed);
        }
    })
}
