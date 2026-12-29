//! The pictures of a feedback: a capture of the screen, or a file, made small enough to send.

/// Maximum number of screenshots/images attached to a single feedback submission.
pub const MAX_FEEDBACK_SHOTS: usize = 6;

/// Upper bound for a short video clip attached to a feedback submission (12 MB).
pub const MAX_FEEDBACK_VIDEO_BYTES: u64 = 12 * 1024 * 1024;

/// Upper bound for a user-selected feedback image file before downscaling (25 MB).
const MAX_FEEDBACK_IMAGE_BYTES: u64 = 25 * 1024 * 1024;

/// Maximum edge (pixels) of a feedback JPEG sent to `/api/feedback`.
const MAX_FEEDBACK_IMAGE_EDGE: u32 = 1600;

/// Downscale and JPEG-encode any `DynamicImage` into a feedback data URL + crisp GPUI thumbnail.
pub fn encode_feedback_image(
    dyn_img: image::DynamicImage,
) -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
    use image::codecs::jpeg::JpegEncoder;

    if dyn_img.width() == 0 || dyn_img.height() == 0 {
        return Err("empty image".to_string());
    }
    let resized = if dyn_img.width() > MAX_FEEDBACK_IMAGE_EDGE
        || dyn_img.height() > MAX_FEEDBACK_IMAGE_EDGE
    {
        dyn_img.resize(
            MAX_FEEDBACK_IMAGE_EDGE,
            MAX_FEEDBACK_IMAGE_EDGE,
            image::imageops::FilterType::Triangle,
        )
    } else {
        dyn_img
    };
    let rgb = resized.to_rgb8();
    let mut jpeg_buf = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut jpeg_buf, 85);
    enc.encode_image(&rgb)
        .map_err(|e| format!("jpeg encode failed: {e}"))?;
    let preview_img = if resized.width() > 960 || resized.height() > 960 {
        resized.resize(960, 960, image::imageops::FilterType::Triangle)
    } else {
        resized
    };
    let mut prev_rgba = preview_img.to_rgba8();
    for px in prev_rgba.pixels_mut() {
        let r = px.0[0];
        let b = px.0[2];
        px.0[0] = b;
        px.0[2] = r;
    }
    let thumb = std::sync::Arc::new(gpui::RenderImage::new(smallvec::smallvec![
        image::Frame::new(prev_rgba)
    ]));
    let data_url = format!("data:image/jpeg;base64,{}", B64.encode(&jpeg_buf));
    Ok((data_url, thumb))
}

/// The picture inside a data URL of `encode_feedback_image`, to be drawn on.
pub fn decode_feedback_image(data_url: &str) -> Result<image::RgbImage, String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD as B64};
    let (_, body) = data_url.split_once("base64,").ok_or("not a data url")?;
    let bytes = B64.decode(body).map_err(|e| e.to_string())?;
    Ok(image::load_from_memory(&bytes).map_err(|e| e.to_string())?.to_rgb8())
}

/// Decode raw image bytes (PNG/JPEG/WebP/GIF/BMP/TIFF, honoring EXIF orientation) for Feedback.
pub fn load_feedback_image_bytes(
    bytes: &[u8],
) -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    use image::ImageDecoder;

    if bytes.is_empty() {
        return Err("empty image bytes".to_string());
    }
    let dyn_img = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()
        .and_then(|r| r.into_decoder().ok())
        .and_then(|mut dec| {
            let orient = dec.orientation().ok();
            let mut im = image::DynamicImage::from_decoder(dec).ok()?;
            if let Some(o) = orient {
                im.apply_orientation(o);
            }
            Some(im)
        })
        .or_else(|| image::load_from_memory(bytes).ok())
        .ok_or_else(|| "unsupported image format".to_string())?;
    encode_feedback_image(dyn_img)
}

/// Read an image file from disk (<= 25 MB) and prepare it as a Feedback attachment.
pub fn load_feedback_image_path(
    path: &std::path::Path,
) -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("cannot read file: {e}"))?;
    if !meta.is_file() || meta.len() == 0 {
        return Err("empty or non-file path".to_string());
    }
    if meta.len() > MAX_FEEDBACK_IMAGE_BYTES {
        return Err("image file exceeds 25 MB".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("file read failed: {e}"))?;
    load_feedback_image_bytes(&bytes)
}

/// Read a short video clip (MP4 / WebM / MOV, <= 12 MB) and return `(filename, data_url, bytes_len)`.
pub fn load_feedback_video_path(path: &std::path::Path) -> Result<(String, String, u64), String> {
    use base64::{Engine as _, engine::general_purpose::STANDARD as B64};

    let meta = std::fs::metadata(path).map_err(|e| format!("cannot read video: {e}"))?;
    if !meta.is_file() || meta.len() == 0 {
        return Err("empty_video".to_string());
    }
    if meta.len() > MAX_FEEDBACK_VIDEO_BYTES {
        return Err("video_too_large".to_string());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("video read failed: {e}"))?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        if ext == "mov" {
            "video/quicktime"
        } else {
            "video/mp4"
        }
    } else if bytes.len() >= 4 && bytes[0..4] == [0x1a, 0x45, 0xdf, 0xa3] {
        "video/webm"
    } else {
        return Err("unsupported_video".to_string());
    };
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("clip.mp4")
        .to_string();
    let data_url = format!("data:{mime};base64,{}", B64.encode(&bytes));
    Ok((name, data_url, bytes.len() as u64))
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn run_cmd_capture_stdout(
    program: &str,
    args: &[&str],
    timeout: std::time::Duration,
) -> Result<Vec<u8>, String> {
    use std::io::Read;
    use std::process::{Command, Stdio};

    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{program} spawn: {e}"))?;

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let out_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stdout_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });
    let err_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(ref mut r) = stderr_pipe {
            let _ = r.read_to_end(&mut buf);
        }
        buf
    });

    let deadline = std::time::Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("{program} timed out"));
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{program} wait: {e}"));
            }
        }
    };

    let out = out_reader.join().unwrap_or_default();
    let err = err_reader.join().unwrap_or_default();
    if !status.success() {
        let msg = String::from_utf8_lossy(&err).trim().to_string();
        return Err(if msg.is_empty() {
            format!("{program} exited with {status}")
        } else {
            format!("{program}: {msg}")
        });
    }
    Ok(out)
}

#[cfg(target_os = "macos")]
fn run_cmd_capture_tmp_file(
    program: &str,
    build_args: impl FnOnce(&str) -> Vec<String>,
    ext: &str,
    timeout: std::time::Duration,
) -> Result<Vec<u8>, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = std::env::temp_dir().join(format!(
        "rooftop-fb-shot-{}-{stamp}.{ext}",
        std::process::id()
    ));
    let tmp_str = tmp.to_string_lossy().into_owned();
    let args = build_args(&tmp_str);
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let res = run_cmd_capture_stdout(program, &arg_refs, timeout);
    let bytes = res.and_then(|_| {
        std::fs::read(&tmp).map_err(|e| format!("{program} output read: {e}"))
    });
    let _ = std::fs::remove_file(&tmp);
    bytes
}

/// Not on Windows: there, xcap leaves the windows of the calling process out of its list.
#[cfg(not(target_os = "windows"))]
fn capture_own_window_xcap_with_timeout(
    timeout: std::time::Duration,
) -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(capture_own_window_via_xcap());
    });
    match rx.recv_timeout(timeout) {
        Ok(res) => res,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err("xcap window capture timed out".to_string()),
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            Err("xcap window worker aborted".to_string())
        }
    }
}

/// Find and capture ONLY the current Rooftop process window via `xcap::Window::all()`.
/// Never falls back to capturing the full monitor (privacy: hides other apps, taskbars, and games).
#[cfg(not(target_os = "windows"))]
fn find_own_xcap_window() -> Result<xcap::Window, String> {
    let my_pid = std::process::id();
    let windows = xcap::Window::all().map_err(|e| format!("xcap windows: {e}"))?;
    windows
        .into_iter()
        .filter(|w| {
            w.pid().ok() == Some(my_pid)
                && !w.is_minimized().unwrap_or(false)
                && w.width().unwrap_or(0) >= 120
                && w.height().unwrap_or(0) >= 100
        })
        .max_by_key(|w| {
            let area = u64::from(w.width().unwrap_or(0)) * u64::from(w.height().unwrap_or(0));
            let title_boost = if w.title().unwrap_or_default().trim().eq_ignore_ascii_case("rooftop") {
                1u64 << 48
            } else {
                0
            };
            title_boost | area
        })
        .ok_or_else(|| format!("no visible Rooftop window found for pid {my_pid}"))
}

#[cfg(not(target_os = "windows"))]
fn capture_own_window_via_xcap() -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    let win = find_own_xcap_window()?;
    let raw = win
        .capture_image()
        .map_err(|e| format!("xcap window capture: {e}"))?;
    encode_feedback_image(image::DynamicImage::ImageRgba8(raw))
}

/// The window a feedback shows, to be named on the main thread. Only Windows needs it: the other systems find it.
pub fn feedback_window(window: &gpui::Window) -> Option<isize> {
    #[cfg(target_os = "windows")]
    return super::window::windows_hwnd_raw(window);
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window;
        None
    }
}

/// Asks `window` alone to draw itself. The screen is never read, so nothing in front of it shows.
#[cfg(target_os = "windows")]
fn capture_own_window_win32(
    window: Option<isize>,
    timeout: std::time::Duration,
) -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    use raw_window_handle::{HandleError, HasWindowHandle, RawWindowHandle, Win32WindowHandle, WindowHandle};

    struct Ours(Win32WindowHandle);
    impl HasWindowHandle for Ours {
        fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
            // SAFETY: a window closed since is refused by the capture, which first asks Windows whose it is.
            Ok(unsafe { WindowHandle::borrow_raw(RawWindowHandle::Win32(self.0)) })
        }
    }

    let hwnd = window.and_then(std::num::NonZeroIsize::new).ok_or("no Rooftop window to capture")?;
    let (tx, rx) = std::sync::mpsc::channel();
    // Its own thread: the window answers from the main one, which may be busy.
    std::thread::spawn(move || {
        let shot = zenhook_feedback::capture_own_window(&Ours(Win32WindowHandle::new(hwnd)))
            .map_err(|e| e.to_string())
            .and_then(|picture| load_feedback_image_bytes(picture.jpeg()));
        let _ = tx.send(shot);
    });
    rx.recv_timeout(timeout).map_err(|e| format!("window capture: {e}"))?
}

/// Score a Wayland foreign toplevel for belonging strictly to Rooftop (`0` = not Rooftop, never capture).
/// Requires an explicit Rooftop `app_id` so foreign windows with empty `app_id` can never be matched by title alone.
#[cfg(any(target_os = "linux", test))]
fn score_rooftop_toplevel(app_id: &str, title: &str) -> u8 {
    let aid = app_id.trim().to_ascii_lowercase();
    let ttl = title.trim().to_ascii_lowercase();
    let is_rooftop_app = aid == "gg.rooftop.rooftop" || aid == "rooftop" || aid == "rooftop-native";
    if is_rooftop_app && ttl == "rooftop" {
        3
    } else if is_rooftop_app {
        2
    } else {
        0
    }
}

/// Convert a 32-bit Wayland shm frame (`argb8888`, `xrgb8888`, `abgr8888`, `xbgr8888`) to `RgbaImage`.
#[cfg(any(target_os = "linux", test))]
fn convert_shm_frame_to_rgba(raw: &[u8], width: u32, height: u32, is_bgr: bool, opaque: bool) -> Option<image::RgbaImage> {
    let expected = (width as usize).checked_mul(height as usize)?.checked_mul(4)?;
    if raw.len() < expected || width == 0 || height == 0 {
        return None;
    }
    let mut out = vec![0u8; expected];
    for (src, dst) in raw[..expected].chunks_exact(4).zip(out.chunks_exact_mut(4)) {
        if is_bgr {
            // Little-endian ARGB8888 / XRGB8888 => bytes in memory are [B, G, R, A/X].
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = if opaque { 255 } else { src[3] };
        } else {
            // Little-endian ABGR8888 / XBGR8888 => bytes in memory are [R, G, B, A/X].
            dst[0] = src[0];
            dst[1] = src[1];
            dst[2] = src[2];
            dst[3] = if opaque { 255 } else { src[3] };
        }
    }
    image::RgbaImage::from_raw(width, height, out)
}

/// Dispatch Wayland events with a real OS `poll(2)` deadline so stalled compositors or
/// unanswered permission prompts never block or leak a worker thread, FD, or capture session.
#[cfg(target_os = "linux")]
fn wayland_dispatch_with_deadline<D>(
    conn: &wayland_client::Connection,
    queue: &mut wayland_client::EventQueue<D>,
    state: &mut D,
    deadline: std::time::Instant,
) -> Result<(), String> {
    use std::os::fd::AsRawFd;

    queue
        .dispatch_pending(state)
        .map_err(|e| format!("wayland dispatch: {e}"))?;
    conn.flush().map_err(|e| format!("wayland flush: {e}"))?;

    let Some(guard) = queue.prepare_read() else {
        queue
            .dispatch_pending(state)
            .map_err(|e| format!("wayland dispatch: {e}"))?;
        return Ok(());
    };
    let Some(remaining) = deadline.checked_duration_since(std::time::Instant::now()) else {
        drop(guard);
        return Err("wayland capture timed out".to_string());
    };
    let timeout_ms = remaining.as_millis().min(i32::MAX as u128) as libc::c_int;
    let mut pfd = libc::pollfd {
        fd: guard.connection_fd().as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: `pfd` is a valid single `pollfd` struct referencing the open Wayland socket FD.
    let rc = unsafe { libc::poll(&mut pfd, 1, timeout_ms) };
    if rc < 0 {
        let err = std::io::Error::last_os_error();
        drop(guard);
        if err.kind() == std::io::ErrorKind::Interrupted {
            return Ok(());
        }
        return Err(format!("wayland poll: {err}"));
    }
    if rc == 0 {
        drop(guard);
        return Err("wayland capture timed out".to_string());
    }
    guard
        .read()
        .map_err(|e| format!("wayland read: {e}"))?;
    queue
        .dispatch_pending(state)
        .map_err(|e| format!("wayland dispatch: {e}"))?;
    Ok(())
}

/// Capture strictly the Rooftop Wayland toplevel via the standard `ext-image-copy-capture-v1` +
/// `ext-foreign-toplevel-list-v1` protocols (compositor-level surface copy with zero overlays).
#[cfg(target_os = "linux")]
fn capture_own_window_wayland_ext(
    timeout: std::time::Duration,
) -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    use std::io::{Read, Seek, SeekFrom};
    use std::os::fd::AsFd;
    use wayland_client::protocol::{wl_buffer, wl_callback, wl_registry, wl_shm, wl_shm_pool};
    use wayland_client::{Connection, Dispatch, QueueHandle, WEnum, delegate_noop};
    use wayland_protocols::ext::foreign_toplevel_list::v1::client::{
        ext_foreign_toplevel_handle_v1, ext_foreign_toplevel_list_v1,
    };
    use wayland_protocols::ext::image_capture_source::v1::client::{
        ext_foreign_toplevel_image_capture_source_manager_v1, ext_image_capture_source_v1,
    };
    use wayland_protocols::ext::image_copy_capture::v1::client::{
        ext_image_copy_capture_frame_v1, ext_image_copy_capture_manager_v1,
        ext_image_copy_capture_session_v1,
    };

    #[derive(Default)]
    struct ToplevelEntry {
        handle: Option<ext_foreign_toplevel_handle_v1::ExtForeignToplevelHandleV1>,
        app_id: String,
        title: String,
        closed: bool,
    }

    #[derive(Default)]
    struct State {
        shm: Option<wl_shm::WlShm>,
        toplevel_list: Option<ext_foreign_toplevel_list_v1::ExtForeignToplevelListV1>,
        source_mgr: Option<
            ext_foreign_toplevel_image_capture_source_manager_v1::ExtForeignToplevelImageCaptureSourceManagerV1,
        >,
        copy_mgr: Option<ext_image_copy_capture_manager_v1::ExtImageCopyCaptureManagerV1>,
        toplevels: Vec<ToplevelEntry>,
        buf_w: u32,
        buf_h: u32,
        shm_formats: Vec<wl_shm::Format>,
        session_done: bool,
        session_stopped: bool,
        frame_ready: bool,
        frame_failed: Option<String>,
        sync_done: bool,
    }

    impl Dispatch<wl_callback::WlCallback, ()> for State {
        fn event(
            state: &mut Self,
            _: &wl_callback::WlCallback,
            ev: wl_callback::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
            if matches!(ev, wl_callback::Event::Done { .. }) {
                state.sync_done = true;
            }
        }
    }

    impl Dispatch<wl_registry::WlRegistry, ()> for State {
        fn event(
            state: &mut Self,
            reg: &wl_registry::WlRegistry,
            ev: wl_registry::Event,
            _: &(),
            _: &Connection,
            qh: &QueueHandle<Self>,
        ) {
            if let wl_registry::Event::Global { name, interface, version } = ev {
                match interface.as_str() {
                    "wl_shm" => state.shm = Some(reg.bind(name, version.min(1), qh, ())),
                    "ext_foreign_toplevel_list_v1" => {
                        state.toplevel_list = Some(reg.bind(name, version.min(1), qh, ()));
                    }
                    "ext_foreign_toplevel_image_capture_source_manager_v1" => {
                        state.source_mgr = Some(reg.bind(name, version.min(1), qh, ()));
                    }
                    "ext_image_copy_capture_manager_v1" => {
                        state.copy_mgr = Some(reg.bind(name, version.min(1), qh, ()));
                    }
                    _ => {}
                }
            }
        }
    }

    impl Dispatch<ext_foreign_toplevel_list_v1::ExtForeignToplevelListV1, ()> for State {
        fn event(
            state: &mut Self,
            _: &ext_foreign_toplevel_list_v1::ExtForeignToplevelListV1,
            ev: ext_foreign_toplevel_list_v1::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
            if let ext_foreign_toplevel_list_v1::Event::Toplevel { toplevel } = ev {
                state.toplevels.push(ToplevelEntry {
                    handle: Some(toplevel),
                    app_id: String::new(),
                    title: String::new(),
                    closed: false,
                });
            }
        }
        wayland_client::event_created_child!(State, ext_foreign_toplevel_list_v1::ExtForeignToplevelListV1, [
            ext_foreign_toplevel_list_v1::EVT_TOPLEVEL_OPCODE => (ext_foreign_toplevel_handle_v1::ExtForeignToplevelHandleV1, ()),
        ]);
    }

    impl Dispatch<ext_foreign_toplevel_handle_v1::ExtForeignToplevelHandleV1, ()> for State {
        fn event(
            state: &mut Self,
            proxy: &ext_foreign_toplevel_handle_v1::ExtForeignToplevelHandleV1,
            ev: ext_foreign_toplevel_handle_v1::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
            if let Some(entry) = state.toplevels.iter_mut().find(|e| e.handle.as_ref() == Some(proxy)) {
                match ev {
                    ext_foreign_toplevel_handle_v1::Event::AppId { app_id } => entry.app_id = app_id,
                    ext_foreign_toplevel_handle_v1::Event::Title { title } => entry.title = title,
                    ext_foreign_toplevel_handle_v1::Event::Closed => entry.closed = true,
                    _ => {}
                }
            }
        }
    }

    impl Dispatch<ext_image_copy_capture_session_v1::ExtImageCopyCaptureSessionV1, ()> for State {
        fn event(
            state: &mut Self,
            _: &ext_image_copy_capture_session_v1::ExtImageCopyCaptureSessionV1,
            ev: ext_image_copy_capture_session_v1::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
            match ev {
                ext_image_copy_capture_session_v1::Event::BufferSize { width, height } => {
                    state.buf_w = width;
                    state.buf_h = height;
                }
                ext_image_copy_capture_session_v1::Event::ShmFormat { format } => {
                    if let WEnum::Value(fmt) = format {
                        state.shm_formats.push(fmt);
                    }
                }
                ext_image_copy_capture_session_v1::Event::Done => state.session_done = true,
                ext_image_copy_capture_session_v1::Event::Stopped => state.session_stopped = true,
                _ => {}
            }
        }
    }

    impl Dispatch<ext_image_copy_capture_frame_v1::ExtImageCopyCaptureFrameV1, ()> for State {
        fn event(
            state: &mut Self,
            _: &ext_image_copy_capture_frame_v1::ExtImageCopyCaptureFrameV1,
            ev: ext_image_copy_capture_frame_v1::Event,
            _: &(),
            _: &Connection,
            _: &QueueHandle<Self>,
        ) {
            match ev {
                ext_image_copy_capture_frame_v1::Event::Ready => state.frame_ready = true,
                ext_image_copy_capture_frame_v1::Event::Failed { reason } => {
                    state.frame_failed = Some(format!("frame capture failed: {reason:?}"));
                }
                _ => {}
            }
        }
    }

    delegate_noop!(State: ignore wl_shm::WlShm);
    delegate_noop!(State: ignore wl_shm_pool::WlShmPool);
    delegate_noop!(State: ignore wl_buffer::WlBuffer);
    delegate_noop!(State: ignore ext_image_capture_source_v1::ExtImageCaptureSourceV1);
    delegate_noop!(State: ignore ext_foreign_toplevel_image_capture_source_manager_v1::ExtForeignToplevelImageCaptureSourceManagerV1);
    delegate_noop!(State: ignore ext_image_copy_capture_manager_v1::ExtImageCopyCaptureManagerV1);

    let deadline = std::time::Instant::now() + timeout;
    let conn = Connection::connect_to_env().map_err(|e| format!("wayland connect: {e}"))?;
    let mut queue = conn.new_event_queue::<State>();
    let qh = queue.handle();
    let mut state = State::default();
    let _registry = conn.display().get_registry(&qh, ());

    let roundtrip_deadline = |conn: &Connection,
                              queue: &mut wayland_client::EventQueue<State>,
                              state: &mut State,
                              qh: &QueueHandle<State>|
     -> Result<(), String> {
        state.sync_done = false;
        let _cb = conn.display().sync(qh, ());
        while !state.sync_done {
            wayland_dispatch_with_deadline(conn, queue, state, deadline)?;
        }
        Ok(())
    };

    // Roundtrip 1: bind globals; Roundtrip 2: receive foreign toplevels & their app_id/title events.
    roundtrip_deadline(&conn, &mut queue, &mut state, &qh)
        .map_err(|e| format!("wayland roundtrip 1: {e}"))?;
    let shm = state.shm.clone().ok_or_else(|| "wayland wl_shm unavailable".to_string())?;
    let _list = state.toplevel_list.clone().ok_or_else(|| "ext_foreign_toplevel_list_v1 unavailable".to_string())?;
    let source_mgr = state
        .source_mgr
        .clone()
        .ok_or_else(|| "ext_foreign_toplevel_image_capture_source_manager_v1 unavailable".to_string())?;
    let copy_mgr = state
        .copy_mgr
        .clone()
        .ok_or_else(|| "ext_image_copy_capture_manager_v1 unavailable".to_string())?;

    if let Err(err) = roundtrip_deadline(&conn, &mut queue, &mut state, &qh) {
        if let Some(list) = state.toplevel_list.take() {
            list.stop();
            list.destroy();
        }
        let _ = conn.flush();
        return Err(format!("wayland roundtrip 2: {err}"));
    }

    let Some(target_handle) = state
        .toplevels
        .iter()
        .filter(|e| !e.closed)
        .filter_map(|e| {
            let score = score_rooftop_toplevel(&e.app_id, &e.title);
            if score > 0 {
                e.handle.clone().map(|h| (score, h))
            } else {
                None
            }
        })
        .max_by_key(|(score, _)| *score)
        .map(|(_, h)| h)
    else {
        if let Some(list) = state.toplevel_list.take() {
            list.stop();
            list.destroy();
        }
        let _ = conn.flush();
        return Err("no Rooftop toplevel window found on Wayland".to_string());
    };

    let source = source_mgr.create_source(&target_handle, &qh, ());
    let session = copy_mgr.create_session(
        &source,
        ext_image_copy_capture_manager_v1::Options::empty(),
        &qh,
        (),
    );

    while !state.session_done && !state.session_stopped {
        if let Err(err) = wayland_dispatch_with_deadline(&conn, &mut queue, &mut state, deadline) {
            session.destroy();
            source.destroy();
            if let Some(list) = state.toplevel_list.take() {
                list.stop();
                list.destroy();
            }
            let _ = conn.flush();
            return Err(err);
        }
    }
    if state.session_stopped || state.buf_w == 0 || state.buf_h == 0 {
        session.destroy();
        source.destroy();
        if let Some(list) = state.toplevel_list.take() {
            list.stop();
            list.destroy();
        }
        let _ = conn.flush();
        return Err("wayland capture session stopped or empty dimensions".to_string());
    }

    let (chosen_fmt, is_bgr, opaque) = [
        (wl_shm::Format::Xrgb8888, true, true),
        (wl_shm::Format::Argb8888, true, false),
        (wl_shm::Format::Xbgr8888, false, true),
        (wl_shm::Format::Abgr8888, false, false),
    ]
    .into_iter()
    .find(|(f, _, _)| state.shm_formats.contains(f))
    .ok_or_else(|| format!("unsupported wayland shm formats: {:?}", state.shm_formats))?;

    let stride = state
        .buf_w
        .checked_mul(4)
        .ok_or_else(|| "wayland stride overflow".to_string())?;
    let byte_len = (stride as usize)
        .checked_mul(state.buf_h as usize)
        .ok_or_else(|| "wayland buffer size overflow".to_string())?;

    let mut shm_file = tempfile::tempfile().map_err(|e| format!("wayland shm tempfile: {e}"))?;
    shm_file
        .set_len(byte_len as u64)
        .map_err(|e| format!("wayland shm set_len: {e}"))?;

    let pool = shm.create_pool(shm_file.as_fd(), byte_len as i32, &qh, ());
    let buffer = pool.create_buffer(
        0,
        state.buf_w as i32,
        state.buf_h as i32,
        stride as i32,
        chosen_fmt,
        &qh,
        (),
    );

    let frame = session.create_frame(&qh, ());
    frame.attach_buffer(&buffer);
    frame.damage_buffer(0, 0, state.buf_w as i32, state.buf_h as i32);
    frame.capture();

    let mut dispatch_err: Option<String> = None;
    while !state.frame_ready && state.frame_failed.is_none() && !state.session_stopped {
        if let Err(err) = wayland_dispatch_with_deadline(&conn, &mut queue, &mut state, deadline) {
            dispatch_err = Some(err);
            break;
        }
    }

    let frame_err = dispatch_err.or_else(|| state.frame_failed.take());
    frame.destroy();
    buffer.destroy();
    pool.destroy();
    session.destroy();
    source.destroy();
    if let Some(list) = state.toplevel_list.take() {
        list.stop();
        list.destroy();
    }
    let _ = conn.flush();

    if let Some(err) = frame_err {
        return Err(err);
    }
    if !state.frame_ready {
        return Err("wayland frame not ready before session stop".to_string());
    }

    shm_file
        .seek(SeekFrom::Start(0))
        .map_err(|e| format!("wayland shm seek: {e}"))?;
    let mut raw = vec![0u8; byte_len];
    shm_file
        .read_exact(&mut raw)
        .map_err(|e| format!("wayland shm read: {e}"))?;

    let rgba = convert_shm_frame_to_rgba(&raw, state.buf_w, state.buf_h, is_bgr, opaque)
        .ok_or_else(|| "wayland shm pixel conversion failed".to_string())?;
    encode_feedback_image(image::DynamicImage::ImageRgba8(rgba))
}

/// Capture a downscaled JPEG screenshot (`data:image/jpeg;base64,...`) + GPUI preview thumbnail of
/// **ONLY the Rooftop application window** for Feedback.
///
/// Privacy rule (2026-12-20): never capture the full desktop/monitor behind Rooftop. If window-only
/// capture is unavailable on a given compositor/platform, fail closed and let the user attach or paste
/// an image manually.
///
/// `window` comes from [`feedback_window`].
pub fn capture_feedback_screenshot(window: Option<isize>) -> Result<(String, std::sync::Arc<gpui::RenderImage>), String> {
    let mut errors: Vec<String> = Vec::new();

    #[cfg(target_os = "linux")]
    {
        let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|v| !v.is_empty())
            || std::env::var("XDG_SESSION_TYPE")
                .is_ok_and(|v| v.eq_ignore_ascii_case("wayland"));
        let timeout = std::time::Duration::from_secs(3);

        if is_wayland {
            // 1. Standard Wayland toplevel surface capture (`ext-image-copy-capture-v1`, zero overlays/other apps)
            match capture_own_window_wayland_ext(timeout) {
                Ok(shot) => return Ok(shot),
                Err(e) => errors.push(e),
            }
            // 2. Fallback to own-PID window via xcap (XWayland); never screen-region crops or unverified active windows
            match capture_own_window_xcap_with_timeout(timeout) {
                Ok(shot) => return Ok(shot),
                Err(e) => errors.push(e),
            }
        } else {
            // X11: prefer own-PID window via xcap, then verified own-PID active window via xdotool + import
            match capture_own_window_xcap_with_timeout(timeout) {
                Ok(shot) => return Ok(shot),
                Err(e) => errors.push(e),
            }
            let own_wid = run_cmd_capture_stdout("xdotool", &["getactivewindow"], timeout)
                .ok()
                .and_then(|b| String::from_utf8(b).ok())
                .map(|s| s.trim().to_string())
                .filter(|wid| {
                    !wid.is_empty()
                        && run_cmd_capture_stdout("xdotool", &["getwindowpid", wid], timeout)
                            .ok()
                            .and_then(|b| String::from_utf8(b).ok())
                            .and_then(|s| s.trim().parse::<u32>().ok())
                            == Some(std::process::id())
                });
            if let Some(wid) = own_wid {
                match run_cmd_capture_stdout("import", &["-window", &wid, "png:-"], timeout)
                    .and_then(|bytes| load_feedback_image_bytes(&bytes))
                {
                    Ok(shot) => return Ok(shot),
                    Err(e) => errors.push(e),
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        let timeout = std::time::Duration::from_secs(4);
        match capture_own_window_xcap_with_timeout(timeout) {
            Ok(shot) => return Ok(shot),
            Err(e) => errors.push(e),
        }
        // Fallback: window-only `screencapture -l <CGWindowID>` (never full screen)
        if let Ok(win) = find_own_xcap_window()
            && let Ok(wid) = win.id()
            && wid != 0
        {
            let wid_str = wid.to_string();
            match run_cmd_capture_tmp_file(
                "screencapture",
                |p| vec!["-l".into(), wid_str.clone(), "-x".into(), "-o".into(), "-t".into(), "jpg".into(), p.into()],
                "jpg",
                timeout,
            )
            .and_then(|bytes| load_feedback_image_bytes(&bytes))
            {
                Ok(shot) => return Ok(shot),
                Err(e) => errors.push(e),
            }
        }
    }

    #[cfg(target_os = "windows")]
    match capture_own_window_win32(window, std::time::Duration::from_secs(4)) {
        Ok(shot) => return Ok(shot),
        Err(e) => errors.push(e),
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window;

    let summary = errors.join(" | ");
    rooftop_core::diag::log(format!("feedback window-only capture failed: {summary}"));
    Err(summary)
}

#[cfg(test)]
mod tests {
    use super::*;

#[test]
    fn load_feedback_image_bytes_downscales_and_encodes_jpeg() {
        use base64::{Engine as _, engine::general_purpose::STANDARD as B64};

        let img = image::RgbaImage::from_fn(2400, 1200, |x, y| {
            image::Rgba([(x % 256) as u8, (y % 256) as u8, 120, 255])
        });
        let mut png_bytes = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(
                &mut std::io::Cursor::new(&mut png_bytes),
                image::ImageFormat::Png,
            )
            .expect("encode test png");

        let (data_url, _thumb) =
            load_feedback_image_bytes(&png_bytes).expect("must decode and downscale png");
        let b64 = data_url
            .strip_prefix("data:image/jpeg;base64,")
            .expect("must return jpeg data url");
        let jpeg = B64.decode(b64).expect("valid base64");
        assert!(jpeg.starts_with(&[0xff, 0xd8, 0xff]), "valid JPEG magic");
        let decoded = image::load_from_memory(&jpeg).expect("decode output jpeg");
        assert!(decoded.width() <= MAX_FEEDBACK_IMAGE_EDGE);
        assert!(decoded.height() <= MAX_FEEDBACK_IMAGE_EDGE);
        assert_eq!(decoded.width(), 1600);
        assert_eq!(decoded.height(), 800);
    }

#[test]
    fn load_feedback_image_bytes_rejects_invalid_payload() {
        assert!(load_feedback_image_bytes(b"").is_err());
        assert!(load_feedback_image_bytes(b"not an image at all").is_err());
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn run_cmd_capture_stdout_errors_cleanly_on_missing_binary() {
        let err = run_cmd_capture_stdout(
            "rooftop-nonexistent-screenshot-tool-xyz",
            &[],
            std::time::Duration::from_millis(200),
        );
        assert!(err.is_err());
    }

    #[test]
    fn score_rooftop_toplevel_never_matches_other_apps() {
        assert_eq!(score_rooftop_toplevel("gg.rooftop.Rooftop", "Rooftop"), 3);
        assert_eq!(score_rooftop_toplevel("gg.rooftop.Rooftop", "Stream"), 2);
        // Empty app_id must never match by title alone (fail closed against foreign windows).
        assert_eq!(score_rooftop_toplevel("", "Rooftop"), 0);
        assert_eq!(score_rooftop_toplevel("firefox", "Rooftop — Mozilla Firefox"), 0);
        assert_eq!(score_rooftop_toplevel("brave-browser", "Brave"), 0);
        assert_eq!(score_rooftop_toplevel("steam_app_123", "World of Warcraft"), 0);
    }

    #[test]
    fn convert_shm_frame_to_rgba_converts_xrgb_and_abgr() {
        // 1x1 XRGB8888 pixel in memory: [B=10, G=20, R=30, X=0] -> RGBA [30, 20, 10, 255]
        let xrgb = convert_shm_frame_to_rgba(&[10, 20, 30, 0], 1, 1, true, true).unwrap();
        assert_eq!(xrgb.get_pixel(0, 0).0, [30, 20, 10, 255]);
        // 1x1 ABGR8888 pixel in memory: [R=40, G=50, B=60, A=200] -> RGBA [40, 50, 60, 200]
        let abgr = convert_shm_frame_to_rgba(&[40, 50, 60, 200], 1, 1, false, false).unwrap();
        assert_eq!(abgr.get_pixel(0, 0).0, [40, 50, 60, 200]);
    }
}
