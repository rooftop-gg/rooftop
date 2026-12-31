//! Sharing the screen on Linux under Wayland: the system asks what to share, PipeWire brings the pictures.

use livekit::webrtc::{
    video_frame::{I420Buffer, VideoBuffer, VideoFrame, VideoRotation},
    video_source::native::NativeVideoSource,
};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use super::{
    pace::{FrameTimer, WaylandFramePacer},
    picture::{DecodedVideoFrame, bgra_to_render_image},
    pipewire_pods::{build_pw_buffers_pod, build_pw_enum_format_pod, init_pipewire_for_linux},
    pixels::{fit_aspect_even, i420_to_bgra, packed4_to_scaled_i420},
    stats::{PREVIEW_MODE_OFF, VideoStats, encode_i420_preview_jpeg, should_emit_local_preview},
};

pub struct WaylandPortalSession {
    pub session: ashpd::desktop::Session<ashpd::desktop::screencast::Screencast>,
    pub node_id: u32,
    pub pw_fd: Option<std::os::fd::OwnedFd>,
    /// New single-use token to restore this same source next time without the dialog.
    pub restore_token: Option<String>,
    /// A whole screen was chosen (not a window): its sound is the whole computer's.
    pub is_monitor: bool,
    /// A restore token was given to the portal (« Repartager »).
    pub restore_requested: bool,
    /// How long the portal took to answer: a restored source answers at once, a dialog does not.
    pub answered_after: Duration,
}

/// Prompt the native Linux Wayland ScreenCast portal (`org.freedesktop.portal.ScreenCast`) once
/// so the user chooses any monitor or Wayland/XWayland window in a single OS dialog.
/// Returns `Err(None)` on user cancel, or `Err(Some(msg))` on portal error.
/// The choice is kept until revoked (`persist_mode`): with the last `restore_token` the portal
/// shares the same source again without asking (portals that do not support it just ask).
pub async fn open_wayland_screencast_portal(
    restore_token: Option<String>,
) -> Result<WaylandPortalSession, Option<String>> {
    use ashpd::desktop::{
        PersistMode, ResponseError,
        screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType},
    };

    let restore_requested = restore_token.is_some();
    let asked_at = Instant::now();
    let open_portal = async {
        let proxy = Screencast::new().await?;
        let session = proxy.create_session(Default::default()).await?;
        proxy
            .select_sources(
                &session,
                SelectSourcesOptions::default()
                    .set_sources(SourceType::MONITOR | SourceType::WINDOW)
                    .set_cursor_mode(CursorMode::EMBEDDED)
                    .set_multiple(false)
                    .set_persist_mode(PersistMode::ExplicitlyRevoked)
                    .set_restore_token(restore_token.as_deref()),
            )
            .await?
            .response()?;
        let response = proxy
            .start(&session, None, Default::default())
            .await?
            .response()?;
        let node_id = response
            .streams()
            .first()
            .map(|s| s.pipe_wire_node_id())
            .ok_or_else(|| ashpd::Error::Response(ResponseError::Cancelled))?;
        let is_monitor = response
            .streams()
            .first()
            .and_then(|s| s.source_type())
            == Some(SourceType::MONITOR);
        let pw_fd = proxy
            .open_pipe_wire_remote(&session, Default::default())
            .await
            .ok();
        Ok::<_, ashpd::Error>(WaylandPortalSession {
            session,
            node_id,
            pw_fd,
            restore_token: response.restore_token().map(str::to_owned),
            is_monitor,
            restore_requested,
            answered_after: asked_at.elapsed(),
        })
    };

    match open_portal.await {
        Ok(v) => {
            rooftop_core::diag::log(format!(
                "wayland portal selected node_id={} has_fd={} monitor={} restore_requested={} new_token={} answered_after={}ms",
                v.node_id,
                v.pw_fd.is_some(),
                v.is_monitor,
                v.restore_requested,
                v.restore_token.is_some(),
                v.answered_after.as_millis()
            ));
            Ok(v)
        }
        Err(ashpd::Error::Response(ResponseError::Cancelled)) => Err(None),
        Err(err) => Err(Some(format!("Portail Wayland indisponible : {err}"))),
    }
}

/// A picture as PipeWire gives it (`stride` bytes a line, 0 when it does not say), made into the
/// one that is sent. `None` when it cannot be read.
fn pipewire_picture_to_i420(
    fmt: pipewire::spa::param::video::VideoFormat,
    raw: &[u8],
    stride: i32,
    (w, h): (u32, u32),
    (max_w, max_h): (u32, u32),
    scratch_rgba: &mut Vec<u8>,
    scratch_scaled: &mut Vec<u8>,
) -> Option<I420Buffer> {
    use pipewire::spa::param::video::VideoFormat;
    match fmt {
        VideoFormat::BGRA | VideoFormat::BGRx => {
            let s = if stride > 0 { stride as u32 } else { w * 4 };
            packed4_to_scaled_i420(
                raw,
                s,
                w,
                h,
                max_w,
                max_h,
                true,
                scratch_scaled,
            )
        }
        VideoFormat::RGBA | VideoFormat::RGBx => {
            let s = if stride > 0 { stride as u32 } else { w * 4 };
            packed4_to_scaled_i420(
                raw,
                s,
                w,
                h,
                max_w,
                max_h,
                false,
                scratch_scaled,
            )
        }
        VideoFormat::ABGR | VideoFormat::xBGR | VideoFormat::ARGB | VideoFormat::xRGB => {
            let line = (w as usize) * 4;
            let src_stride = if stride > 0 { stride as usize } else { line };
            if src_stride < line || raw.len() < src_stride.saturating_mul(h as usize) {
                None
            } else {
                scratch_rgba.resize((w * h * 4) as usize, 255);
                let is_argb = matches!(fmt, VideoFormat::ARGB | VideoFormat::xRGB);
                for row in 0..h as usize {
                    let srow = &raw[row * src_stride..row * src_stride + line];
                    let drow = &mut scratch_rgba
                        [row * (w as usize) * 4..(row + 1) * (w as usize) * 4];
                    for (src_px, dst_px) in
                        srow.chunks_exact(4).zip(drow.chunks_exact_mut(4))
                    {
                        if is_argb {
                            // [A, R, G, B] -> [R, G, B, 255]
                            dst_px[0] = src_px[1];
                            dst_px[1] = src_px[2];
                            dst_px[2] = src_px[3];
                        } else {
                            // [A, B, G, R] -> [R, G, B, 255]
                            dst_px[0] = src_px[3];
                            dst_px[1] = src_px[2];
                            dst_px[2] = src_px[1];
                        }
                        dst_px[3] = 255;
                    }
                }
                packed4_to_scaled_i420(
                    scratch_rgba,
                    w * 4,
                    w,
                    h,
                    max_w,
                    max_h,
                    false,
                    scratch_scaled,
                )
            }
        }
        VideoFormat::RGB | VideoFormat::BGR => {
            let line = (w as usize) * 3;
            let src_stride = if stride > 0 { stride as usize } else { line };
            if src_stride < line || raw.len() < src_stride.saturating_mul(h as usize) {
                None
            } else {
                scratch_rgba.resize((w * h * 4) as usize, 255);
                let swap_rb = fmt == VideoFormat::BGR;
                for row in 0..h as usize {
                    let srow = &raw[row * src_stride..row * src_stride + line];
                    let drow = &mut scratch_rgba
                        [row * (w as usize) * 4..(row + 1) * (w as usize) * 4];
                    for (src_px, dst_px) in srow.chunks_exact(3).zip(drow.chunks_exact_mut(4))
                    {
                        if swap_rb {
                            dst_px[0] = src_px[2];
                            dst_px[1] = src_px[1];
                            dst_px[2] = src_px[0];
                        } else {
                            dst_px[0] = src_px[0];
                            dst_px[1] = src_px[1];
                            dst_px[2] = src_px[2];
                        }
                        dst_px[3] = 255;
                    }
                }
                packed4_to_scaled_i420(
                    scratch_rgba,
                    w * 4,
                    w,
                    h,
                    max_w,
                    max_h,
                    false,
                    scratch_scaled,
                )
            }
        }
        _ => None,
    }
}

/// Native Linux Wayland ScreenCast portal capture (`org.freedesktop.portal.ScreenCast` + PipeWire).
/// Exposes ALL monitors AND ALL native Wayland + XWayland windows on GNOME, KDE, Hyprland and Sway.
#[allow(clippy::too_many_arguments)]
pub(super) fn run_linux_wayland_portal_capture(
    rt_handle: Option<tokio::runtime::Handle>,
    portal: WaylandPortalSession,
    source: NativeVideoSource,
    peer_id: String,
    peer_name: String,
    max_w: u32,
    max_h: u32,
    target_fps: u32,
    emit_preview: bool,
    stop_flag: Arc<AtomicBool>,
    quit_hook: Arc<parking_lot::Mutex<Option<Box<dyn FnOnce() + Send>>>>,
    stats: Arc<VideoStats>,
    preview_tx: mpsc::UnboundedSender<DecodedVideoFrame>,
    err_tx: Option<mpsc::UnboundedSender<String>>,
) {
    use pipewire::{
        channel,
        context::ContextRc,
        keys::{MEDIA_CATEGORY, MEDIA_ROLE, MEDIA_TYPE},
        main_loop::MainLoopRc,
        properties,
        spa::{
            buffer::ChunkFlags,
            param::{
                ParamType,
                format::{MediaSubtype, MediaType},
                format_utils,
                video::VideoInfoRaw,
            },
            pod::Pod,
            utils::Direction,
        },
        stream::{StreamFlags, StreamRc, StreamState},
    };

    let WaylandPortalSession {
        session,
        node_id,
        pw_fd,
        ..
    } = portal;

    let run_async = |fut: std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>| {
        if let Some(ref rt) = rt_handle {
            rt.block_on(fut);
        } else if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
        {
            rt.block_on(fut);
        }
    };

    if stop_flag.load(Ordering::Relaxed) {
        run_async(Box::pin(async move {
            let _ = session.close().await;
        }));
        return;
    }

    if let Err(err) = init_pipewire_for_linux() {
        run_async(Box::pin(async move {
            let _ = session.close().await;
        }));
        if let Some(tx) = err_tx {
            let _ = tx.send(format!("Erreur capture Wayland : {err}"));
        }
        return;
    }

    struct PwCaptureState {
        format: VideoInfoRaw,
        started: Instant,
        fps_window_start: Instant,
        fps_window_frames: u32,
        pacer: WaylandFramePacer,
        last_hover_jpeg: Instant,
        ever_active: bool,
        was_streaming: bool,
        logged_first_frame: bool,
        logged_unmapped: bool,
        scratch_rgba: Vec<u8>,
        scratch_scaled: Vec<u8>,
        timer: FrameTimer,
    }

    let pw_result: Result<(), String> = (|| {
        let main_loop = MainLoopRc::new(None).map_err(|e| format!("PipeWire loop: {e}"))?;
        let context =
            ContextRc::new(&main_loop, None).map_err(|e| format!("PipeWire context: {e}"))?;
        let core = match pw_fd {
            Some(fd) => context
                .connect_fd_rc(fd, None)
                .or_else(|_| context.connect_rc(None)),
            None => context.connect_rc(None),
        }
        .map_err(|e| format!("PipeWire connect: {e}"))?;

        let stream = StreamRc::new(
            core,
            "Rooftop",
            properties::properties! {
                *MEDIA_TYPE => "Video",
                *MEDIA_CATEGORY => "Capture",
                *MEDIA_ROLE => "Screen",
            },
        )
        .map_err(|e| format!("PipeWire stream: {e}"))?;

        let (quit_tx, quit_rx) = channel::channel::<()>();
        let loop_for_quit = main_loop.clone();
        let _quit_attach = quit_rx.attach(main_loop.loop_(), move |_| {
            loop_for_quit.quit();
        });

        {
            let mut slot = quit_hook.lock();
            *slot = Some(Box::new(move || {
                let _ = quit_tx.send(());
            }));
        }
        if stop_flag.load(Ordering::Relaxed) {
            return Ok(());
        }

        stats.reset_local_preview_pending();
        let state = PwCaptureState {
            format: VideoInfoRaw::default(),
            started: Instant::now(),
            fps_window_start: Instant::now(),
            fps_window_frames: 0,
            pacer: WaylandFramePacer::new(target_fps),
            last_hover_jpeg: Instant::now() - Duration::from_secs(14),
            ever_active: false,
            was_streaming: false,
            logged_first_frame: false,
            logged_unmapped: false,
            scratch_rgba: Vec::new(),
            scratch_scaled: Vec::new(),
            timer: FrameTimer::new("wayland-pipewire"),
        };

        let loop_on_end = main_loop.clone();
        let stop_cb = stop_flag.clone();
        let stats_cb = stats.clone();
        let err_cb = err_tx.clone();

        let _listener = stream
            .add_local_listener_with_user_data(state)
            .state_changed(move |_, user_data, old, new_state| {
                eprintln!(
                    "[rooftop-native] wayland pipewire state {:?} -> {:?}",
                    old, new_state
                );
                match new_state {
                    StreamState::Connecting | StreamState::Paused => {
                        user_data.ever_active = true;
                    }
                    StreamState::Streaming => {
                        user_data.ever_active = true;
                        user_data.was_streaming = true;
                    }
                    StreamState::Error(msg) => {
                        if !stop_cb.load(Ordering::Relaxed) {
                            if let Some(ref tx) = err_cb {
                                let _ = tx.send(format!("Flux PipeWire interrompu : {msg}"));
                            }
                        }
                        loop_on_end.quit();
                    }
                    StreamState::Unconnected if user_data.was_streaming || user_data.ever_active => {
                        if !stop_cb.load(Ordering::Relaxed) {
                            if let Some(ref tx) = err_cb {
                                let msg = if user_data.was_streaming {
                                    "Partage terminé (fenêtre fermée)"
                                } else {
                                    "Flux vidéo Wayland interrompu avant démarrage"
                                };
                                let _ = tx.send(msg.to_string());
                            }
                        }
                        loop_on_end.quit();
                    }
                    _ => {}
                }
            })
            .param_changed(|stream, user_data, id, param| {
                let Some(param) = param else { return };
                if id != ParamType::Format.as_raw() {
                    return;
                }
                let Ok((media_type, media_subtype)) = format_utils::parse_format(param) else {
                    return;
                };
                if media_type != MediaType::Video || media_subtype != MediaSubtype::Raw {
                    return;
                }
                if user_data.format.parse(param).is_err() {
                    return;
                }
                // Announce MemFd | MemPtr buffer support so xdg-desktop-portal-wlr /
                // GNOME / KDE allocate mappable SHM buffers cleanly.
                let upd_res = build_pw_buffers_pod().and_then(|buf_bytes| {
                    let pod = Pod::from_bytes(&buf_bytes)
                        .ok_or_else(|| "invalid buffers pod".to_string())?;
                    let mut buf_params = [pod];
                    stream
                        .update_params(&mut buf_params)
                        .map_err(|e| format!("{e}"))
                });
                let sz = user_data.format.size();
                eprintln!(
                    "[rooftop-native] wayland pipewire format={:?} {}x{} buffers_negotiation={:?}",
                    user_data.format.format(),
                    sz.width,
                    sz.height,
                    upd_res
                );
            })
            .process(move |stream, user_data| {
                let Some(mut buffer) = stream.dequeue_buffer() else {
                    return;
                };
                if stop_flag.load(Ordering::Relaxed) {
                    return;
                }
                // Zero-CPU drop when 0 viewers are subscribed AND local preview is off.
                if !stats_cb.capture_gate.is_active()
                    && stats_cb.preview_mode.load(Ordering::Relaxed) == PREVIEW_MODE_OFF
                {
                    stats_cb.outbound_fps.store(0, Ordering::Relaxed);
                    user_data.fps_window_start = Instant::now();
                    user_data.fps_window_frames = 0;
                    user_data.pacer.reset();
                    return;
                }
                if stats_cb.rest_before_next_preview().is_some() {
                    return;
                }
                let datas = buffer.datas_mut();
                if datas.is_empty() {
                    return;
                }
                let size = user_data.format.size();
                if size.width == 0 || size.height == 0 {
                    return;
                }
                let data_type = datas[0].type_();
                let raw_fd = datas[0].as_raw().fd;
                let chunk = datas[0].chunk();
                if chunk.flags().contains(ChunkFlags::CORRUPTED) || chunk.size() == 0 {
                    return;
                }
                let offset = chunk.offset() as usize;
                let chunk_size = chunk.size() as usize;
                let stride = chunk.stride();
                let Some(frame_data) = datas[0].data() else {
                    if !user_data.logged_unmapped {
                        user_data.logged_unmapped = true;
                        eprintln!(
                            "[rooftop-native] wayland pipewire buffer not mapped type={:?} fd={} chunk_size={}",
                            data_type, raw_fd, chunk_size
                        );
                    }
                    return;
                };
                if offset >= frame_data.len() {
                    return;
                }
                // Pace on validated frame ARRIVAL (before 4-7 ms YUV conversion) so unusable
                // buffers never steal a slot and 60 Hz / 30 Hz sources never halve.
                let arrival = Instant::now();
                if !user_data.pacer.should_accept(arrival) {
                    return;
                }
                let end = offset.saturating_add(chunk_size).min(frame_data.len());
                let raw = &frame_data[offset..end];

                let w = size.width;
                let h = size.height;
                stats_cb.source_height.store(h, Ordering::Relaxed);
                let fmt = user_data.format.format();
                // The system hands the picture over already taken: only the conversion costs here.
                let convert_started = Instant::now();
                let converted = pipewire_picture_to_i420(
                    fmt,
                    raw,
                    stride,
                    (w, h),
                    (max_w, max_h),
                    &mut user_data.scratch_rgba,
                    &mut user_data.scratch_scaled,
                );
                let Some(mut i420) = converted else {
                    return;
                };
                if !user_data.logged_first_frame {
                    user_data.logged_first_frame = true;
                    eprintln!(
                        "[rooftop-native] wayland pipewire first frame {}x{} -> {}x{} fmt={:?} stride={} type={:?}",
                        w,
                        h,
                        i420.width(),
                        i420.height(),
                        fmt,
                        stride,
                        data_type
                    );
                }

                user_data
                    .timer
                    .record(Duration::ZERO, convert_started.elapsed());
                let out_w = i420.width();
                let out_h = i420.height();
                stats_cb.last_width.store(out_w, Ordering::Relaxed);
                stats_cb.last_height.store(out_h, Ordering::Relaxed);
                if user_data.last_hover_jpeg.elapsed() >= Duration::from_secs(12) {
                    user_data.last_hover_jpeg = Instant::now();
                    if let Some(jpeg) = encode_i420_preview_jpeg(&mut i420) {
                        stats_cb.store_preview_jpeg(jpeg);
                    }
                }

                // When it arrived: the time its conversion took varies, and would shake the picture.
                let ts_us = arrival.duration_since(user_data.started).as_micros() as i64;
                let vf = VideoFrame {
                    rotation: VideoRotation::VideoRotation0,
                    timestamp_us: ts_us,
                    buffer: i420,
                    frame_metadata: None,
                };
                source.capture_frame(&vf);

                user_data.fps_window_frames += 1;
                stats_cb.outbound_frames.fetch_add(1, Ordering::Relaxed);
                let window_elapsed = user_data.fps_window_start.elapsed();
                if window_elapsed >= Duration::from_secs(1) {
                    let measured_fps = ((user_data.fps_window_frames as f64)
                        / window_elapsed.as_secs_f64())
                    .round() as u32;
                    stats_cb.outbound_fps.store(measured_fps, Ordering::Relaxed);
                    user_data.fps_window_start = Instant::now();
                    user_data.fps_window_frames = 0;
                    if let Some(line) =
                        user_data.timer.report_with_stats(measured_fps, out_w, out_h, &stats_cb)
                    {
                        rooftop_core::diag::log(line);
                    }
                }

                if let Some((pmw, pmh)) = should_emit_local_preview(emit_preview, &stats_cb) {
                    let mut preview_i420 = vf.buffer;
                    let (pw_t, ph_t) = fit_aspect_even(out_w, out_h, pmw, pmh);
                    if pw_t != out_w || ph_t != out_h {
                        preview_i420 = preview_i420.scale(pw_t as i32, ph_t as i32);
                    }
                    let (pw, ph, bgra) = i420_to_bgra(&preview_i420);
                    if let Some(image) = bgra_to_render_image(pw, ph, bgra) {
                        stats_cb.acquire_local_preview_slot();
                        if preview_tx
                            .send(DecodedVideoFrame {
                                peer_id: peer_id.clone(),
                                peer_name: peer_name.clone(),
                                height: out_h,
                                fps: stats_cb.outbound_fps.load(Ordering::Relaxed),
                                image,
                                is_local: true,
                                is_camera: false,
                            })
                            .is_err()
                        {
                            stats_cb.release_local_preview_slot();
                        }
                    }
                }
            })
            .register()
            .map_err(|e| format!("PipeWire listener: {e}"))?;

        let values = build_pw_enum_format_pod(target_fps)?;
        let mut params = [Pod::from_bytes(&values)
            .ok_or_else(|| "PipeWire pod bytes invalid".to_string())?];

        stream
            .connect(
                Direction::Input,
                Some(node_id),
                StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS,
                &mut params,
            )
            .map_err(|e| format!("PipeWire stream connect: {e}"))?;

        main_loop.run();
        Ok(())
    })();

    stats.outbound_fps.store(0, Ordering::Relaxed);
    stats.source_height.store(0, Ordering::Relaxed);
    stats.reset_local_preview_pending();
    let _ = quit_hook.lock().take();
    run_async(Box::pin(async move {
        let _ = session.close().await;
    }));

    if let Err(err) = pw_result {
        if let Some(tx) = err_tx {
            let _ = tx.send(format!("Erreur capture Wayland : {err}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipewire::spa::param::video::VideoFormat;

    const FORMATS: [(VideoFormat, usize); 10] = [
        (VideoFormat::BGRA, 4),
        (VideoFormat::BGRx, 4),
        (VideoFormat::RGBA, 4),
        (VideoFormat::RGBx, 4),
        (VideoFormat::ABGR, 4),
        (VideoFormat::xBGR, 4),
        (VideoFormat::ARGB, 4),
        (VideoFormat::xRGB, 4),
        (VideoFormat::RGB, 3),
        (VideoFormat::BGR, 3),
    ];

    /// While a shared window changes size, a picture of the former width can still arrive: its lines
    /// are shorter than the new size says. Reading past them closed the app.
    #[test]
    fn a_picture_with_lines_too_short_for_its_size_is_dropped() {
        let (mut a, mut b) = (Vec::new(), Vec::new());
        for (fmt, bytes) in FORMATS {
            let stride = 640 * bytes;
            let raw = vec![128u8; stride * 360];
            let mut read = |size| {
                let got = pipewire_picture_to_i420(
                    fmt,
                    &raw,
                    stride as i32,
                    size,
                    (1920, 1080),
                    &mut a,
                    &mut b,
                );
                got.map(|p| (p.width(), p.height()))
            };
            assert_eq!(read((800, 360)), None, "{fmt:?}: wider than its lines");
            assert_eq!(read((640, 400)), None, "{fmt:?}: taller than its bytes");
            assert_eq!(read((640, 360)), Some((640, 360)), "{fmt:?}: whole");
        }
    }

    #[test]
    fn every_order_of_colours_gives_the_same_red() {
        let (mut a, mut b) = (Vec::new(), Vec::new());
        for (fmt, bytes) in FORMATS {
            let red: &[u8] = match fmt {
                VideoFormat::BGRA | VideoFormat::BGRx => &[0, 0, 255, 255],
                VideoFormat::RGBA | VideoFormat::RGBx => &[255, 0, 0, 255],
                VideoFormat::ABGR | VideoFormat::xBGR => &[255, 0, 0, 255],
                VideoFormat::ARGB | VideoFormat::xRGB => &[255, 255, 0, 0],
                VideoFormat::RGB => &[255, 0, 0],
                _ => &[0, 0, 255],
            };
            // Two spare pixels at the end of each line, and no line length given without them.
            for (spare, told) in [(2, true), (0, false)] {
                let line = [red.repeat(16), vec![7u8; spare * bytes]].concat();
                let raw = line.repeat(16);
                let stride = if told { line.len() as i32 } else { 0 };
                let got = pipewire_picture_to_i420(
                    fmt,
                    &raw,
                    stride,
                    (16, 16),
                    (1920, 1080),
                    &mut a,
                    &mut b,
                );
                let (_, _, bgra) = i420_to_bgra(&got.expect("a picture"));
                let px = &bgra[8 * 16 * 4 + 8 * 4..][..3];
                assert!(px[2] > 220 && px[1] < 40 && px[0] < 40, "{fmt:?}: {px:?}");
            }
        }
    }
}
