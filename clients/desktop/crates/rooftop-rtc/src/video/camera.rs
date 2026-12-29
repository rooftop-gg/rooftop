//! The camera: the ones there are, their picture sent, and one's own seen as in a mirror.

use livekit::webrtc::{
    video_frame::{I420Buffer, VideoBuffer, VideoFrame, VideoRotation},
    video_source::{VideoResolution, native::NativeVideoSource},
};
use rooftop_core::store::CamQuality;
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use super::{
    blur::apply_radial_bg_blur_i420,
    mjpeg::inject_mjpeg_dht_if_missing,
    picture::{DecodedVideoFrame, bgra_to_render_image},
    pixels::{
        fit_aspect_even, flip_rgba_horizontal_in_place, i420_to_bgra, nv12_to_i420, rgba_to_i420,
        yuyv_to_i420,
    },
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CameraDevice {
    pub id: String,
    pub label: String,
}

pub fn cam_resolution(quality: CamQuality) -> VideoResolution {
    match quality {
        CamQuality::Q360 => VideoResolution { width: 640, height: 360 },
        CamQuality::Q720 => VideoResolution { width: 1280, height: 720 },
        CamQuality::Q1080 => VideoResolution { width: 1920, height: 1080 },
    }
}

/// Ensure macOS AVFoundation camera authorization has been requested via `nokhwa_initialize`.
/// Without this, macOS rejects `AVCaptureDevice` queries/capture when authorization is `NotDetermined`.
#[cfg(target_os = "macos")]
fn ensure_macos_camera_permission() -> bool {
    if nokhwa::nokhwa_check() {
        return true;
    }
    let pair = Arc::new((std::sync::Mutex::new(None::<bool>), std::sync::Condvar::new()));
    let pair_cb = pair.clone();
    nokhwa::nokhwa_initialize(move |ok| {
        if let Ok(mut guard) = pair_cb.0.lock() {
            *guard = Some(ok);
            pair_cb.1.notify_all();
        }
    });
    let deadline = Instant::now() + Duration::from_secs(30);
    if let Ok(mut guard) = pair.0.lock() {
        while guard.is_none() {
            let Some(rem) = deadline.checked_duration_since(Instant::now()) else {
                break;
            };
            let Ok((g, res)) = pair.1.wait_timeout(guard, rem) else {
                return nokhwa::nokhwa_check();
            };
            guard = g;
            if res.timed_out() {
                break;
            }
        }
        return guard.unwrap_or_else(nokhwa::nokhwa_check);
    }
    nokhwa::nokhwa_check()
}

#[cfg(not(target_os = "macos"))]
fn ensure_macos_camera_permission() -> bool {
    true
}

/// Enumerate attached webcams using 100% native OS APIs (V4L2 on Linux, AVFoundation on macOS,
/// Media Foundation on Windows) via `nokhwa` — ZERO external `ffmpeg` dependency required.
pub fn list_cameras() -> Vec<CameraDevice> {
    use nokhwa::utils::{ApiBackend, CameraIndex};
    #[cfg(target_os = "macos")]
    {
        if !nokhwa::nokhwa_check() {
            // Non-blocking kick for Settings enumeration; explicit camera start waits on the prompt.
            nokhwa::nokhwa_initialize(|_| {});
        }
    }
    let list = match nokhwa::query(ApiBackend::Auto) {
        Ok(list) => list,
        Err(err) => {
            rooftop_core::diag::log(format!("camera query failed: {err}"));
            return Vec::new();
        }
    };
    let (capture_nodes, other_nodes): (Vec<_>, Vec<_>) = list.into_iter().partition(|info| {
        match info.index() {
            CameraIndex::Index(i) => is_capture_node(*i),
            CameraIndex::String(_) => true,
        }
    });
    // On Linux, if sysfs index filtering drops every V4L2 node (unusual driver), keep the unfiltered list.
    let chosen = if capture_nodes.is_empty() {
        other_nodes
    } else {
        capture_nodes
    };
    let mut cams: Vec<CameraDevice> = chosen
        .into_iter()
        .map(|info| {
            let id = match info.index() {
                CameraIndex::Index(i) => i.to_string(),
                CameraIndex::String(s) => s.clone(),
            };
            let label = info.human_name();
            CameraDevice {
                id: id.clone(),
                label: if label.trim().is_empty() {
                    format!("Caméra {id}")
                } else {
                    label
                },
            }
        })
        .collect();
    // /dev/video0 before /dev/video2: the first in the list is the camera a fresh install opens.
    cams.sort_by_key(|c| c.id.parse::<u32>().unwrap_or(u32::MAX));
    cams
}

/// On Linux a webcam shows as two nodes, its picture (/dev/videoN, index 0) and its metadata (/dev/videoN+1, index 1):
/// opening the second fails (« Failed to Fufill »), so only a device's first node is a camera one can open.
#[cfg(target_os = "linux")]
fn is_capture_node(n: u32) -> bool {
    let index = std::fs::read_to_string(format!("/sys/class/video4linux/video{n}/index"));
    capture_node_from_sysfs_index(index.ok().as_deref())
}

#[cfg(not(target_os = "linux"))]
fn is_capture_node(_n: u32) -> bool {
    true
}

/// Unreadable (no sysfs, an odd driver): kept, opening it tells.
#[cfg(any(target_os = "linux", test))]
pub fn capture_node_from_sysfs_index(index: Option<&str>) -> bool {
    index.map_or(true, |s| s.trim() == "0")
}

pub struct CameraHandle {
    stop: Arc<AtomicBool>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl CameraHandle {
    pub async fn stop_async(mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(join) = self.join.take() {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = join.join();
            })
            .await;
        }
    }
}

impl Drop for CameraHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// One's own camera preview in BGRA: mirrored when asked, like a looking glass. The published frame never is.
pub fn camera_preview_bgra(i420: &I420Buffer, mirror: bool) -> (u32, u32, Vec<u8>) {
    let (w, h, mut bgra) = i420_to_bgra(i420);
    if mirror {
        flip_rgba_horizontal_in_place(&mut bgra, w, h);
    }
    (w, h, bgra)
}

/// The camera's picture, made smaller when it is over the chosen size, in its own shape (4:3 stays 4:3).
fn picture_to_send(mut i420: I420Buffer, max_w: u32, max_h: u32) -> I420Buffer {
    let (w, h) = (i420.width(), i420.height());
    if w > max_w || h > max_h {
        let (w, h) = fit_aspect_even(w, h, max_w, max_h);
        i420 = i420.scale(w as i32, h as i32);
    }
    i420
}

/// Start 100% native OS webcam capture (V4L2 / AVFoundation / Media Foundation via `nokhwa`),
/// publishing directly into LiveKit `NativeVideoSource` AND emitting GPUI preview frames.
#[allow(clippy::too_many_arguments)]
pub fn start_camera_capture(
    source: Option<NativeVideoSource>,
    peer_id: String,
    peer_name: String,
    device_id: String,
    quality: CamQuality,
    mirror: bool,
    bg_blur: Arc<AtomicBool>,
    emit_preview: bool,
    preview_tx: mpsc::UnboundedSender<DecodedVideoFrame>,
    err_tx: Option<mpsc::UnboundedSender<String>>,
    first_frame_tx: Option<tokio::sync::oneshot::Sender<()>>,
) -> CameraHandle {
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = stop.clone();
    let res = cam_resolution(quality);
    let (target_w, target_h) = if source.is_none() {
        (640u32, 360u32)
    } else {
        (res.width, res.height)
    };

    let join = std::thread::Builder::new()
        .name("rooftop-camera-capture".to_string())
        .spawn(move || {
            use nokhwa::{
                Camera,
                pixel_format::RgbAFormat,
                utils::{
                    CameraFormat, CameraIndex, FrameFormat, RequestedFormat, RequestedFormatType,
                    Resolution,
                },
            };

            if !ensure_macos_camera_permission() {
                rooftop_core::diag::log("camera start blocked: macOS camera permission denied");
                if let Some(tx) = err_tx {
                    let _ = tx.send(
                        "Accès caméra refusé dans Réglages Système > Confidentialité et sécurité"
                            .to_string(),
                    );
                }
                return;
            }

            let parse_index = |id: &str| {
                id.parse::<u32>()
                    .map(CameraIndex::Index)
                    .unwrap_or_else(|_| CameraIndex::String(id.to_string()))
            };

            // Build candidate list: requested device first, then any enumerated fallback cameras
            // so a stale/unplugged saved device ID never breaks webcam activation.
            let enumerated = list_cameras();
            let mut candidates: Vec<CameraIndex> = Vec::new();
            let trimmed_id = device_id.trim();
            if !trimmed_id.is_empty() {
                candidates.push(parse_index(trimmed_id));
            }
            for dev in &enumerated {
                let idx = parse_index(&dev.id);
                if !candidates.contains(&idx) {
                    candidates.push(idx);
                }
            }
            if candidates.is_empty() {
                rooftop_core::diag::log(
                    "camera list empty; probing CameraIndex::Index(0) as last-resort fallback",
                );
                candidates.push(CameraIndex::Index(0));
            }

            let make_requests = || {
                [
                    RequestedFormat::new::<RgbAFormat>(RequestedFormatType::Closest(
                        CameraFormat::new(Resolution::new(target_w, target_h), FrameFormat::MJPEG, 30),
                    )),
                    RequestedFormat::new::<RgbAFormat>(RequestedFormatType::Closest(
                        CameraFormat::new(Resolution::new(target_w, target_h), FrameFormat::YUYV, 30),
                    )),
                    RequestedFormat::new::<RgbAFormat>(RequestedFormatType::Closest(
                        CameraFormat::new(Resolution::new(target_w, target_h), FrameFormat::NV12, 30),
                    )),
                    RequestedFormat::new::<RgbAFormat>(RequestedFormatType::HighestFrameRate(30)),
                    RequestedFormat::new::<RgbAFormat>(RequestedFormatType::AbsoluteHighestFrameRate),
                    RequestedFormat::new::<RgbAFormat>(RequestedFormatType::None),
                ]
            };

            let mut opened: Option<Camera> = None;
            let mut last_open_err = String::new();
            'outer: for idx in &candidates {
                for req in make_requests() {
                    match Camera::new(idx.clone(), req) {
                        Ok(mut cam) => match cam.open_stream() {
                            Ok(()) => {
                                rooftop_core::diag::log(format!(
                                    "camera opened idx={idx:?} name='{}' fmt={}",
                                    cam.info().human_name(),
                                    cam.camera_format()
                                ));
                                opened = Some(cam);
                                break 'outer;
                            }
                            Err(e) => {
                                last_open_err = format!("open_stream({idx:?}): {e}");
                                rooftop_core::diag::log(format!("camera {last_open_err}"));
                            }
                        },
                        Err(e) => {
                            last_open_err = format!("Camera::new({idx:?}): {e}");
                        }
                    }
                }
            }

            let mut camera = match opened {
                Some(c) => c,
                None => {
                    rooftop_core::diag::log(format!("camera failed on all candidates: {last_open_err}"));
                    if let Some(tx) = err_tx {
                        let msg = if enumerated.is_empty() {
                            "Aucune caméra détectée sur cet appareil"
                        } else {
                            "Impossible d'ouvrir la caméra (occupée ou permission refusée)"
                        };
                        let _ = tx.send(msg.to_string());
                    }
                    return;
                }
            };

            let started = Instant::now();
            let mut fps_start = Instant::now();
            let mut fps_frames = 0u32;
            let mut cur_fps = 30u32;
            let mut last_preview = Instant::now() - Duration::from_secs(1);
            let mut consec_errs: u32 = 0;
            let mut consec_decode_errs: u32 = 0;
            let mut logged_decode_err = false;
            let mut first_frame_tx = first_frame_tx;

            while !stop_flag.load(Ordering::Relaxed) {
                let frame = match camera.frame() {
                    Ok(f) => f,
                    Err(e) => {
                        consec_errs += 1;
                        if consec_errs == 1 || consec_errs == 50 {
                            rooftop_core::diag::log(format!("camera frame err #{consec_errs}: {e}"));
                        }
                        if consec_errs >= 50 {
                            if let Some(tx) = err_tx {
                                let _ = tx.send("Caméra déconnectée ou indisponible".to_string());
                            }
                            break;
                        }
                        std::thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                };
                consec_errs = 0;

                let src_fmt = frame.source_frame_format();
                let res_raw = frame.resolution();
                let raw_buf = frame.buffer();
                let decoded_i420: Result<I420Buffer, String> = match src_fmt {
                    FrameFormat::NV12 => nv12_to_i420(raw_buf, res_raw.width(), res_raw.height())
                        .ok_or_else(|| {
                            format!(
                                "nv12 decode failed res={}x{} len={}",
                                res_raw.width(),
                                res_raw.height(),
                                raw_buf.len()
                            )
                        }),
                    FrameFormat::YUYV => yuyv_to_i420(raw_buf, res_raw.width(), res_raw.height())
                        .ok_or_else(|| {
                            format!(
                                "yuyv decode failed res={}x{} len={}",
                                res_raw.width(),
                                res_raw.height(),
                                raw_buf.len()
                            )
                        }),
                    FrameFormat::MJPEG => {
                        // Pure-Rust MJPEG via `image` (`zune-jpeg` SIMD) with automatic Annex-K DHT
                        // table injection for UVC webcams that omit Huffman headers.
                        let img = image::load_from_memory_with_format(
                            raw_buf,
                            image::ImageFormat::Jpeg,
                        )
                        .or_else(|first_err| {
                            if let Some(with_dht) = inject_mjpeg_dht_if_missing(raw_buf) {
                                image::load_from_memory_with_format(
                                    &with_dht,
                                    image::ImageFormat::Jpeg,
                                )
                            } else {
                                Err(first_err)
                            }
                        });
                        match img {
                            Ok(decoded) => {
                                let rgba = decoded.to_rgba8();
                                let (fw, fh) = (rgba.width(), rgba.height());
                                if fw == 0 || fh == 0 {
                                    Err("mjpeg empty dimensions".to_string())
                                } else {
                                    Ok(rgba_to_i420(rgba.as_raw(), fw, fh))
                                }
                            }
                            Err(e) => Err(format!("mjpeg decode failed len={}: {e}", raw_buf.len())),
                        }
                    }
                    _ => match frame.decode_image::<RgbAFormat>() {
                        Ok(rgba) => {
                            let (fw, fh) = (rgba.width(), rgba.height());
                            if fw == 0 || fh == 0 {
                                Err("decoded empty dimensions".to_string())
                            } else {
                                Ok(rgba_to_i420(rgba.as_raw(), fw, fh))
                            }
                        }
                        Err(e) => Err(format!(
                            "nokhwa decode failed fmt={src_fmt:?} res={}x{} len={}: {e}",
                            res_raw.width(),
                            res_raw.height(),
                            raw_buf.len()
                        )),
                    },
                };

                let mut i420 = match decoded_i420 {
                    Ok(buf) => {
                        consec_decode_errs = 0;
                        buf
                    }
                    Err(e) => {
                        consec_decode_errs += 1;
                        if !logged_decode_err {
                            logged_decode_err = true;
                            rooftop_core::diag::log(format!("camera decode error: {e}"));
                        }
                        if consec_decode_errs >= 30 {
                            rooftop_core::diag::log(format!(
                                "camera aborted after {consec_decode_errs} consecutive decode errors: {e}"
                            ));
                            if let Some(tx) = err_tx {
                                let _ = tx.send(
                                    "Format vidéo de la caméra non pris en charge".to_string(),
                                );
                            }
                            break;
                        }
                        continue;
                    }
                };

                i420 = picture_to_send(i420, target_w, target_h);
                let out_w = i420.width();
                let out_h = i420.height();

                if bg_blur.load(Ordering::Relaxed) {
                    apply_radial_bg_blur_i420(&mut i420);
                }

                if let Some(ref src) = source {
                    let vf = VideoFrame {
                        rotation: VideoRotation::VideoRotation0,
                        timestamp_us: started.elapsed().as_micros() as i64,
                        buffer: i420,
                        frame_metadata: None,
                    };
                    src.capture_frame(&vf);
                    i420 = vf.buffer;
                }
                if let Some(tx) = first_frame_tx.take() {
                    rooftop_core::diag::log(format!(
                        "camera first frame ready fmt={src_fmt:?} size={out_w}x{out_h}"
                    ));
                    let _ = tx.send(());
                }

                fps_frames += 1;
                if fps_start.elapsed() >= Duration::from_secs(1) {
                    cur_fps =
                        ((fps_frames as f64) / fps_start.elapsed().as_secs_f64()).round() as u32;
                    fps_start = Instant::now();
                    fps_frames = 0;
                }

                if emit_preview && last_preview.elapsed() >= Duration::from_millis(33) {
                    last_preview = Instant::now();
                    let preview_i420 = if out_w > 480 {
                        let ph = ((out_h as f32 * 480.0) / out_w as f32).round().max(16.0) as i32;
                        i420.scale(480, ph)
                    } else {
                        i420
                    };
                    let (pw, ph, bgra) = camera_preview_bgra(&preview_i420, mirror);
                    if let Some(image) = bgra_to_render_image(pw, ph, bgra) {
                        let _ = preview_tx.send(DecodedVideoFrame {
                            peer_id: peer_id.clone(),
                            peer_name: peer_name.clone(),
                            height: out_h,
                            fps: cur_fps,
                            image,
                            is_local: true,
                            is_camera: true,
                        });
                    }
                }
            }

            let _ = camera.stop_stream();
        })
        .ok();

    CameraHandle { stop, join }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_webcams_picture_node_is_a_camera() {
        assert!(capture_node_from_sysfs_index(Some("0\n")));
        assert!(!capture_node_from_sysfs_index(Some("1\n")), "a C920's /dev/video1 is its metadata, not a camera");
        assert!(capture_node_from_sysfs_index(None), "no sysfs: kept, opening it tells");
    }

    #[test]
    fn the_mirror_is_on_the_preview_never_on_the_published_frame() {
        // Left half red, right half blue, as the camera sees it.
        let (w, h) = (16u32, 16u32);
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..h {
            for x in 0..w {
                rgba.extend_from_slice(if x < w / 2 { &[255, 0, 0, 255] } else { &[0, 0, 255, 255] });
            }
        }
        let sent = rgba_to_i420(&rgba, w, h);
        let red_left = |bgra: &[u8]| bgra[2] > 200 && bgra[0] < 60;
        let (_, _, unmirrored) = camera_preview_bgra(&sent, false);
        assert!(red_left(&unmirrored), "the published frame keeps red on the left");
        let (_, _, mirrored) = camera_preview_bgra(&sent, true);
        assert!(!red_left(&mirrored), "one's own preview shows it like a mirror");
        let (_, _, again) = camera_preview_bgra(&sent, false);
        assert!(red_left(&again), "the preview leaves the published buffer untouched");
    }

    /// A 4:3 webcam (1280x960, 640x480) was sent flattened to 16:9: everyone looked wide.
    #[test]
    fn a_camera_keeps_its_shape_when_made_smaller() {
        let sent = |w, h, max_w, max_h| {
            let b = picture_to_send(I420Buffer::new(w, h), max_w, max_h);
            (b.width(), b.height())
        };
        assert_eq!(sent(1280, 960, 1280, 720), (960, 720), "4:3 stays 4:3");
        assert_eq!(sent(640, 480, 640, 360), (480, 360));
        assert_eq!(sent(1920, 1440, 1920, 1080), (1440, 1080));
        assert_eq!(sent(1080, 1920, 1280, 720), (404, 720), "a phone held upright");
        assert_eq!(sent(1920, 1080, 1280, 720), (1280, 720), "16:9 fills the size");
        assert_eq!(sent(640, 480, 1280, 720), (640, 480), "a small picture is not enlarged");
    }
}
