//! Lightweight cross-platform inline video player for chat video attachments.
//! Decodes 480x270 24fps BGRA frames via `ffmpeg` into GPUI `RenderImage` frames, with synchronized
//! optional `cpal` audio playback, play/pause, scrubbing, mute toggle, and automatic fallback to
//! external system player (`os_shell::open_external`) when `ffmpeg` is unavailable or fails.

use std::{
    collections::VecDeque,
    io::Read,
    process::{Command, Stdio},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
    time::{Duration, Instant},
};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use gpui::RenderImage;
use parking_lot::Mutex;
use smallvec::smallvec;

pub const CHAT_VIDEO_MAX_W: f32 = 550.0;
pub const CHAT_VIDEO_MAX_H: f32 = 360.0;
pub const CHAT_VIDEO_MIN_W: f32 = 240.0;
pub const CHAT_VIDEO_MIN_H: f32 = 160.0;
pub const DECODE_MAX_W: u32 = 960;
pub const DECODE_MAX_H: u32 = 540;
const FALLBACK_DECODE_W: u32 = 854;
const FALLBACK_DECODE_H: u32 = 480;
const TARGET_FPS: u64 = 24;

/// Compute a stable chat video box (max 550x360, bounded by `avail_w`) keeping the true aspect ratio without cropping.
pub fn fit_chat_video_size(src_w: u32, src_h: u32, avail_w: f32) -> (f32, f32) {
    let max_w = avail_w.min(CHAT_VIDEO_MAX_W).max(160.0);
    let max_h = CHAT_VIDEO_MAX_H;
    let ratio = if src_w > 0 && src_h > 0 {
        (src_w as f32 / src_h as f32).clamp(0.35, 3.5)
    } else {
        16.0 / 9.0
    };
    let (mut w, mut h) = if ratio >= max_w / max_h {
        (max_w, max_w / ratio)
    } else {
        (max_h * ratio, max_h)
    };
    let min_w = CHAT_VIDEO_MIN_W.min(max_w);
    if w < min_w {
        w = min_w;
    }
    if h < CHAT_VIDEO_MIN_H {
        h = CHAT_VIDEO_MIN_H.min(max_h);
    }
    (w.round(), h.round())
}

/// Compute an even-pixel decode resolution fitting inside `DECODE_MAX_W x DECODE_MAX_H` without upscaling.
pub fn fit_decode_size(src_w: u32, src_h: u32) -> (u32, u32) {
    if src_w == 0 || src_h == 0 {
        return (FALLBACK_DECODE_W, FALLBACK_DECODE_H);
    }
    let scale = (DECODE_MAX_W as f32 / src_w as f32)
        .min(DECODE_MAX_H as f32 / src_h as f32)
        .min(1.0);
    let mut w = ((src_w as f32 * scale).round() as u32).max(2);
    let mut h = ((src_h as f32 * scale).round() as u32).max(2);
    w = (w & !1).max(2);
    h = (h & !1).max(2);
    (w, h)
}

/// Append `download=1` cleanly for attachment download actions.
pub fn download_url(url: &str) -> String {
    if url.contains('?') {
        format!("{url}&download=1")
    } else {
        format!("{url}?download=1")
    }
}

/// The page around an embedded video. In the viewer (`rtv.big(true, own)`), the app draws the
/// controls, unless the video fills the screen (`own`): the page tells what
/// the video does (`video_state:…`) and which of the viewer's keys were pressed over it (`video_key:…`).
const INLINE_VIDEO_JS: &str = r#"
var v=document.querySelector('video'),big=false,fsLock=0;
function post(m){try{if(window.ipc)window.ipc.postMessage(m);}catch(_){}}
function tell(){if(!big)return;var d=isFinite(v.duration)?v.duration:0;post('video_state:'+[v.paused||v.ended?0:1,v.readyState<3&&!v.paused?1:0,v.muted?1:0,Math.round(v.currentTime*1000),Math.round(d*1000),v.videoWidth,v.videoHeight,Math.round((isFinite(v.volume)?v.volume:1)*100)].join(','));}
function reqFs(){var now=Date.now();if(now-fsLock<250)return;fsLock=now;post('video_fullscreen');}
function onFs(){if(document.fullscreenElement||document.webkitFullscreenElement){reqFs();try{if(document.exitFullscreen)document.exitFullscreen().catch(function(){});else if(document.webkitExitFullscreen)document.webkitExitFullscreen();}catch(_){}}}
window.rtv={
big:function(on,own){big=on;v.controls=!on||own;tell();},
toggle:function(){if(v.paused||v.ended){var p=v.play();if(p)p.catch(function(){});}else v.pause();},
seek:function(f){if(isFinite(v.duration))v.currentTime=f*v.duration;tell();},
step:function(s){v.currentTime=Math.max(0,Math.min(isFinite(v.duration)?v.duration:1e9,v.currentTime+s));tell();},
mute:function(){v.muted=!v.muted;if(!v.muted&&v.volume===0)v.volume=0.5;tell();},
volume:function(x){var g=Math.max(0,Math.min(1,Number(x)||0));v.volume=g;if(g>0&&v.muted)v.muted=false;tell();}};
v.addEventListener('error',function(){var e=document.getElementById('e');if(e)e.style.display='flex';post('video_error');});
['play','playing','pause','waiting','timeupdate','durationchange','loadedmetadata','volumechange','seeked','ended'].forEach(function(n){v.addEventListener(n,tell);});
v.addEventListener('click',function(){if(big&&!v.controls)rtv.toggle();});
document.addEventListener('fullscreenchange',onFs);
document.addEventListener('webkitfullscreenchange',onFs);
v.addEventListener('webkitbeginfullscreen',function(){reqFs();try{if(v.webkitExitFullscreen)v.webkitExitFullscreen();}catch(_){}});
v.addEventListener('dblclick',function(ev){ev.preventDefault();reqFs();});
if(v.requestFullscreen){v.requestFullscreen=function(){reqFs();return Promise.resolve();};}
document.addEventListener('keydown',function(e){if(!big||e.ctrlKey||e.altKey||e.metaKey)return;var k={Escape:'escape',ArrowLeft:'left',ArrowRight:'right',' ':'space'}[e.key];if(k){e.preventDefault();e.stopPropagation();post('video_key:'+k);}},true);
post('video_ready');
"#;

/// What an embedded page tells about its video, or a key pressed over it.
#[derive(Debug, Clone, PartialEq)]
pub enum PageSays {
    Ready,
    State { playing: bool, loading: bool, muted: bool, volume: f32, position_ms: u64, duration_ms: u64, width: u32, height: u32 },
    Key(String),
}

/// Reads a word of the page; anything else is left aside.
pub fn page_says(message: &str) -> Option<PageSays> {
    if message == "video_ready" {
        return Some(PageSays::Ready);
    }
    if let Some(key) = message.strip_prefix("video_key:") {
        return matches!(key, "escape" | "left" | "right" | "space").then(|| PageSays::Key(key.to_string()));
    }
    let n: Vec<u64> = message.strip_prefix("video_state:")?.split(',').map(|x| x.parse().ok()).collect::<Option<_>>()?;
    let (playing, loading, muted, position_ms, duration_ms, width, height, volume_pct) = match n[..] {
        [p, l, m, pos, dur, w, h] => (p, l, m, pos, dur, w, h, 100),
        [p, l, m, pos, dur, w, h, vol] => (p, l, m, pos, dur, w, h, vol.min(100)),
        _ => return None,
    };
    Some(PageSays::State {
        playing: playing == 1,
        loading: loading == 1,
        muted: muted == 1,
        volume: (volume_pct as f32) / 100.0,
        position_ms,
        duration_ms,
        width: width.min(20_000) as u32,
        height: height.min(20_000) as u32,
    })
}

/// Minimal locked-down HTML document for embedded WebView2 (Windows) / WKWebView (macOS) inline playback.
/// URL is placed solely in the escaped `<video src>` attribute (never interpolated into script).
/// A static inline script relays playback errors (`video_error`) and fullscreen toggles (`video_fullscreen`)
/// via `window.ipc.postMessage(...)` so clicking the native `<video controls>` fullscreen button works
/// cleanly inside child WebViews.
pub fn inline_video_html(url: &str) -> String {
    let mut safe = String::with_capacity(url.len());
    for ch in url.chars() {
        match ch {
            '&' => safe.push_str("&amp;"),
            '"' => safe.push_str("&quot;"),
            '\'' => safe.push_str("&#39;"),
            '<' => safe.push_str("&lt;"),
            '>' => safe.push_str("&gt;"),
            _ => safe.push(ch),
        }
    }
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; media-src https: http:;\">\
         <style>html,body{{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#09090f;display:flex;align-items:center;justify-content:center;color:#d4d4d8;font:500 13px/1.4 system-ui,sans-serif}}\
         video{{width:100%;height:100%;object-fit:contain;background:#09090f;outline:none}}\
         #e{{display:none;position:absolute;inset:0;align-items:center;justify-content:center;padding:12px;text-align:center;background:#09090f}}</style></head>\
         <body><video controls autoplay playsinline preload=\"auto\" src=\"{safe}\"></video>\
         <div id=\"e\">Format non pris en charge ici.</div>\
         <script>{INLINE_VIDEO_JS}</script></body></html>"
    )
}

#[derive(Clone)]
pub struct InlineVideoSnapshot {
    pub active_url: Option<String>,
    pub playing: bool,
    pub loading: bool,
    pub muted: bool,
    pub volume: f32,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub progress: f32,
    pub width: u32,
    pub height: u32,
    pub frame: Option<Arc<RenderImage>>,
    pub failed: bool,
}

impl Default for InlineVideoSnapshot {
    fn default() -> Self {
        Self {
            active_url: None,
            playing: false,
            loading: false,
            muted: false,
            volume: 1.0,
            position_ms: 0,
            duration_ms: 0,
            progress: 0.0,
            width: 0,
            height: 0,
            frame: None,
            failed: false,
        }
    }
}

#[derive(Default)]
struct InnerState {
    active_url: Option<String>,
    playing: bool,
    loading: bool,
    position_ms: u64,
    duration_ms: u64,
    width: u32,
    height: u32,
    frame: Option<Arc<RenderImage>>,
    failed: bool,
}

pub struct InlineVideoPlayer {
    state: Mutex<InnerState>,
    generation: AtomicU64,
    muted: Arc<AtomicBool>,
    volume_pct: Arc<AtomicU32>,
    /// In the viewer, a video that does not play is said there: the browser does not open by itself.
    stays_in: AtomicBool,
}

impl Drop for InlineVideoPlayer {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Default for InlineVideoPlayer {
    fn default() -> Self {
        Self::new()
    }
}

impl InlineVideoPlayer {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(InnerState::default()),
            generation: AtomicU64::new(0),
            muted: Arc::new(AtomicBool::new(false)),
            volume_pct: Arc::new(AtomicU32::new(100)),
            stays_in: AtomicBool::new(false),
        }
    }

    pub fn set_stays_in(&self, on: bool) {
        self.stays_in.store(on, Ordering::SeqCst);
    }

    pub fn snapshot(&self) -> InlineVideoSnapshot {
        let st = self.state.lock();
        let progress = if st.duration_ms > 0 {
            (st.position_ms as f32 / st.duration_ms as f32).clamp(0.0, 1.0)
        } else {
            0.0
        };
        InlineVideoSnapshot {
            active_url: st.active_url.clone(),
            playing: st.playing,
            loading: st.loading,
            muted: self.muted.load(Ordering::Relaxed),
            volume: (self.volume_pct.load(Ordering::Relaxed).min(100) as f32) / 100.0,
            position_ms: st.position_ms,
            duration_ms: st.duration_ms,
            progress,
            width: st.width,
            height: st.height,
            frame: st.frame.clone(),
            failed: st.failed,
        }
    }

    pub fn set_volume(&self, volume: f32) -> f32 {
        let clamped = if volume.is_finite() { volume.clamp(0.0, 1.0) } else { 1.0 };
        let pct = (clamped * 100.0).round() as u32;
        self.volume_pct.store(pct, Ordering::Relaxed);
        if pct > 0 {
            self.muted.store(false, Ordering::Relaxed);
        }
        (pct as f32) / 100.0
    }

    pub fn volume(&self) -> f32 {
        (self.volume_pct.load(Ordering::Relaxed).min(100) as f32) / 100.0
    }

    pub fn toggle_mute(&self) -> bool {
        let was_muted = self.muted.load(Ordering::Relaxed);
        let pct = self.volume_pct.load(Ordering::Relaxed);
        if was_muted || pct == 0 {
            if pct == 0 {
                self.volume_pct.store(50, Ordering::Relaxed);
            }
            self.muted.store(false, Ordering::Relaxed);
            false
        } else {
            self.muted.store(true, Ordering::Relaxed);
            true
        }
    }

    pub fn stop(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        let mut st = self.state.lock();
        st.playing = false;
        st.loading = false;
    }

    /// Stops, and keeps nothing of the video: neither its picture nor where it was.
    pub fn forget(&self) {
        self.stop();
        *self.state.lock() = InnerState::default();
    }

    /// Play/pause a video attachment. Returns `false` when `ffmpeg` is missing or URL is unsafe
    /// so the caller can immediately fall back to `os_shell::open_external`.
    pub fn toggle<F>(self: &Arc<Self>, url: String, on_notify: F) -> bool
    where
        F: Fn() + Send + Sync + 'static,
    {
        if !is_safe_video_url(&url) || !ffmpeg_available() {
            return false;
        }
        let notify: Arc<dyn Fn() + Send + Sync> = Arc::new(on_notify);

        let start_from_ms = {
            let mut st = self.state.lock();
            if st.active_url.as_deref() == Some(url.as_str()) {
                if st.playing || st.loading {
                    // Pause: cancel active worker, keep last rendered frame and position.
                    self.generation.fetch_add(1, Ordering::SeqCst);
                    st.playing = false;
                    st.loading = false;
                    return true;
                }
                // Resume from current position (or restart from 0 if finished).
                let resume_ms = if st.duration_ms > 0 && st.position_ms + 250 >= st.duration_ms {
                    0
                } else {
                    st.position_ms
                };
                st.playing = true;
                st.loading = true;
                st.failed = false;
                resume_ms
            } else {
                st.active_url = Some(url.clone());
                st.playing = true;
                st.loading = true;
                st.position_ms = 0;
                st.duration_ms = 0;
                st.width = 0;
                st.height = 0;
                st.frame = None;
                st.failed = false;
                0
            }
        };

        self.spawn_playback(url, start_from_ms, notify);
        true
    }

    /// Ensure playback is active for `url` without toggling off or restarting an already-active video (used by fullscreen viewer).
    pub fn ensure_started<F>(self: &Arc<Self>, url: String, on_notify: F) -> bool
    where
        F: Fn() + Send + Sync + 'static,
    {
        if !is_safe_video_url(&url) || !ffmpeg_available() {
            return false;
        }
        {
            let st = self.state.lock();
            if st.active_url.as_deref() == Some(url.as_str()) && (st.playing || st.loading || st.frame.is_some()) {
                return true;
            }
        }
        self.toggle(url, on_notify)
    }

    /// Seek to a normalized fraction `0.0..=1.0` of the active video.
    pub fn seek<F>(self: &Arc<Self>, url: String, frac: f32, on_notify: F)
    where
        F: Fn() + Send + Sync + 'static,
    {
        if !is_safe_video_url(&url) || !ffmpeg_available() {
            return;
        }
        let clamped = frac.clamp(0.0, 1.0);
        let (target_ms, should_play) = {
            let mut st = self.state.lock();
            if st.active_url.as_deref() != Some(url.as_str()) || st.duration_ms == 0 {
                return;
            }
            let target = ((st.duration_ms as f64) * (clamped as f64)).round() as u64;
            st.position_ms = target;
            st.failed = false;
            if st.playing {
                st.loading = true;
                (target, true)
            } else {
                (target, false)
            }
        };

        let notify: Arc<dyn Fn() + Send + Sync> = Arc::new(on_notify);
        if should_play {
            self.spawn_playback(url, target_ms, notify);
        } else {
            // Grab a single preview frame at the scrubbed timestamp while paused.
            let play_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
            let player = Arc::clone(self);
            let (known_w, known_h) = {
                let st = self.state.lock();
                (st.width, st.height)
            };
            std::thread::Builder::new()
                .name("rooftop-vid-scrub".to_string())
                .spawn(move || {
                    let (dec_w, dec_h, pad) = if known_w > 0 && known_h > 0 {
                        let (w, h) = fit_decode_size(known_w, known_h);
                        (w, h, false)
                    } else {
                        (FALLBACK_DECODE_W, FALLBACK_DECODE_H, true)
                    };
                    if let Some(frame) = grab_single_frame(&url, target_ms, dec_w, dec_h, pad) {
                        if player.generation.load(Ordering::SeqCst) == play_gen {
                            player.state.lock().frame = Some(frame);
                            notify();
                        }
                    }
                })
                .ok();
        }
    }

    fn spawn_playback(
        self: &Arc<Self>,
        url: String,
        start_ms: u64,
        notify: Arc<dyn Fn() + Send + Sync>,
    ) {
        let play_gen = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let player = Arc::clone(self);

        std::thread::Builder::new()
            .name("rooftop-vid-play".to_string())
            .spawn(move || {
                // Probe duration and display dimensions once if unknown yet.
                let (need_meta, mut known_w, mut known_h) = {
                    let st = player.state.lock();
                    (st.duration_ms == 0 || st.width == 0 || st.height == 0, st.width, st.height)
                };
                if need_meta {
                    let (dur_opt, dims_opt) = probe_video_meta(&url);
                    if player.generation.load(Ordering::SeqCst) != play_gen {
                        return;
                    }
                    let mut st = player.state.lock();
                    if let Some(dur) = dur_opt {
                        st.duration_ms = dur;
                    }
                    if let Some((sw, sh)) = dims_opt {
                        st.width = sw;
                        st.height = sh;
                        known_w = sw;
                        known_h = sh;
                    }
                    drop(st);
                    notify();
                }

                let (dec_w, dec_h, vf) = if known_w > 0 && known_h > 0 {
                    let (w, h) = fit_decode_size(known_w, known_h);
                    (w, h, format!("scale={w}:{h},fps={TARGET_FPS}"))
                } else {
                    (
                        FALLBACK_DECODE_W,
                        FALLBACK_DECODE_H,
                        format!(
                            "scale={FALLBACK_DECODE_W}:{FALLBACK_DECODE_H}:force_original_aspect_ratio=decrease,pad={FALLBACK_DECODE_W}:{FALLBACK_DECODE_H}:(ow-iw)/2:(oh-ih)/2:color=0x09090f,fps={TARGET_FPS}"
                        ),
                    )
                };
                let frame_bytes = (dec_w as usize) * (dec_h as usize) * 4;

                // Spawn optional audio decoder alongside video.
                let audio_stop = Arc::new(AtomicBool::new(false));
                let audio_thread = spawn_audio_thread(
                    url.clone(),
                    start_ms,
                    Arc::clone(&player.muted),
                    Arc::clone(&player.volume_pct),
                    Arc::clone(&audio_stop),
                );

                let seek_arg = format_ffmpeg_seek(start_ms);
                let mut cmd = hidden_command("ffmpeg");
                cmd.args([
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-nostdin",
                    "-protocol_whitelist",
                    "https,http,tcp,tls",
                    "-re",
                    "-ss",
                    &seek_arg,
                    "-i",
                    &url,
                    "-an",
                    "-sn",
                    "-dn",
                    "-vf",
                    &vf,
                    "-pix_fmt",
                    "bgra",
                    "-f",
                    "rawvideo",
                    "-",
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null());

                let Ok(mut child) = cmd.spawn() else {
                    audio_stop.store(true, Ordering::SeqCst);
                    let _ = audio_thread.map(|t| t.join());
                    player.mark_failed_and_fallback(play_gen, &url, &notify);
                    return;
                };

                let Some(mut stdout) = child.stdout.take() else {
                    let _ = child.kill();
                    let _ = child.wait();
                    audio_stop.store(true, Ordering::SeqCst);
                    let _ = audio_thread.map(|t| t.join());
                    player.mark_failed_and_fallback(play_gen, &url, &notify);
                    return;
                };

                let mut buf = vec![0u8; frame_bytes];
                let mut frames_decoded: u64 = 0;
                let started_at = Instant::now();

                loop {
                    if player.generation.load(Ordering::SeqCst) != play_gen {
                        break;
                    }
                    if stdout.read_exact(&mut buf).is_err() {
                        break;
                    }
                    if player.generation.load(Ordering::SeqCst) != play_gen {
                        break;
                    }
                    frames_decoded += 1;
                    if let Some(img) = bgra_to_render_image(buf.clone(), dec_w, dec_h) {
                        let elapsed_ms = (frames_decoded * 1000) / TARGET_FPS;
                        let wall_ms = started_at.elapsed().as_millis() as u64;
                        let pos = start_ms.saturating_add(elapsed_ms.max(wall_ms));
                        let mut st = player.state.lock();
                        st.loading = false;
                        st.frame = Some(img);
                        st.position_ms = if st.duration_ms > 0 {
                            pos.min(st.duration_ms)
                        } else {
                            pos
                        };
                        drop(st);
                        notify();
                    }
                }

                let _ = child.kill();
                let _ = child.wait();
                audio_stop.store(true, Ordering::SeqCst);
                let _ = audio_thread.map(|t| t.join());

                if player.generation.load(Ordering::SeqCst) == play_gen {
                    if frames_decoded == 0 {
                        player.mark_failed_and_fallback(play_gen, &url, &notify);
                    } else {
                        let mut st = player.state.lock();
                        st.playing = false;
                        st.loading = false;
                        if st.duration_ms > 0 {
                            st.position_ms = st.duration_ms;
                        }
                        drop(st);
                        notify();
                    }
                }
            })
            .ok();
    }

    fn mark_failed_and_fallback(
        &self,
        play_gen: u64,
        url: &str,
        notify: &Arc<dyn Fn() + Send + Sync>,
    ) {
        if self.generation.load(Ordering::SeqCst) == play_gen {
            let mut st = self.state.lock();
            st.playing = false;
            st.loading = false;
            st.failed = true;
            drop(st);
            notify();
            if !self.stays_in.load(Ordering::SeqCst) {
                crate::os_shell::open_external(url);
            }
        }
    }
}

pub fn hidden_command(program: &str) -> Command {
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub fn ffmpeg_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        hidden_command("ffmpeg")
            .arg("-version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    })
}

pub fn is_safe_video_url(url: &str) -> bool {
    rooftop_core::media_url::is_safe_remote_media_url(url)
}

pub fn format_ffmpeg_seek(ms: u64) -> String {
    format!("{:.3}", ms as f64 / 1000.0)
}

pub fn format_video_clock(ms: u64) -> String {
    let total_secs = ms / 1000;
    let mins = total_secs / 60;
    let secs = total_secs % 60;
    format!("{mins}:{secs:02}")
}

pub fn bgra_to_render_image(bgra: Vec<u8>, w: u32, h: u32) -> Option<Arc<RenderImage>> {
    let rgba = image::RgbaImage::from_raw(w, h, bgra)?;
    let frame = image::Frame::new(rgba);
    Some(Arc::new(RenderImage::new(smallvec![frame])))
}

// No `-enable_drefs 0` on these commands: files outside the clip are never followed by default, and that option belongs to
// MP4 alone, so ffmpeg refused every WebM and MKV with it.
fn probe_video_meta(url: &str) -> (Option<u64>, Option<(u32, u32)>) {
    let Ok(mut child) = hidden_command("ffprobe")
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "https,http,tcp,tls",
            "-analyzeduration",
            "2000000",
            "-probesize",
            "4000000",
            "-select_streams",
            "v:0",
            "-show_entries",
            "format=duration:stream=width,height:stream_tags=rotate:stream_side_data=rotation",
            "-of",
            "json",
            url,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return (None, None);
    };
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        let _ = child.wait();
        return (None, None);
    };
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take(256 * 1024).read_to_end(&mut buf);
        buf
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    let ok = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.success(),
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    break false;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break false;
            }
        }
    };
    let raw = reader.join().unwrap_or_default();
    if !ok || raw.is_empty() {
        return (None, None);
    }
    let Ok(val) = serde_json::from_slice::<serde_json::Value>(&raw) else {
        return (None, None);
    };
    let dur = val
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|secs| secs.is_finite() && *secs > 0.0 && *secs < 86_400.0)
        .map(|secs| (secs * 1000.0).round() as u64);
    let dims = val
        .get("streams")
        .and_then(|s| s.as_array())
        .and_then(|arr| arr.first())
        .and_then(|st| {
            let mut w = st.get("width")?.as_u64()? as u32;
            let mut h = st.get("height")?.as_u64()? as u32;
            if w == 0 || h == 0 || w > 20_000 || h > 20_000 {
                return None;
            }
            let rot_tag = st
                .get("tags")
                .and_then(|t| t.get("rotate"))
                .and_then(|r| r.as_str())
                .and_then(|s| s.trim().parse::<i32>().ok())
                .unwrap_or(0);
            let rot_sd = st
                .get("side_data_list")
                .and_then(|a| a.as_array())
                .into_iter()
                .flatten()
                .find_map(|sd| sd.get("rotation").and_then(|r| r.as_i64()))
                .unwrap_or(0) as i32;
            let rot = if rot_sd != 0 { rot_sd } else { rot_tag };
            if rot.abs() % 180 == 90 {
                std::mem::swap(&mut w, &mut h);
            }
            Some((w, h))
        });
    (dur, dims)
}

fn grab_single_frame(
    url: &str,
    pos_ms: u64,
    dec_w: u32,
    dec_h: u32,
    pad: bool,
) -> Option<Arc<RenderImage>> {
    let seek_arg = format_ffmpeg_seek(pos_ms);
    let vf = if pad {
        format!(
            "scale={dec_w}:{dec_h}:force_original_aspect_ratio=decrease,pad={dec_w}:{dec_h}:(ow-iw)/2:(oh-ih)/2:color=0x09090f"
        )
    } else {
        format!("scale={dec_w}:{dec_h}")
    };
    let mut child = hidden_command("ffmpeg")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-protocol_whitelist",
            "https,http,tcp,tls",
            "-ss",
            &seek_arg,
            "-i",
            url,
            "-an",
            "-sn",
            "-dn",
            "-vframes",
            "1",
            "-vf",
            &vf,
            "-pix_fmt",
            "bgra",
            "-f",
            "rawvideo",
            "-",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let mut buf = vec![0u8; (dec_w as usize) * (dec_h as usize) * 4];
    let ok = stdout.read_exact(&mut buf).is_ok();
    let _ = child.kill();
    let _ = child.wait();
    ok.then(|| bgra_to_render_image(buf, dec_w, dec_h)).flatten()
}

/// Optional best-effort audio playback synchronized with the video via `ffmpeg` -> `cpal`.
/// Never fails video playback if the file has no audio track or the host has no audio device.
fn spawn_audio_thread(
    url: String,
    start_ms: u64,
    muted: Arc<AtomicBool>,
    volume_pct: Arc<AtomicU32>,
    stop: Arc<AtomicBool>,
) -> Option<std::thread::JoinHandle<()>> {
    std::thread::Builder::new()
        .name("rooftop-vid-audio".to_string())
        .spawn(move || {
            let host = cpal::default_host();
            let Some(device) = host.default_output_device() else {
                return;
            };
            let Ok(def_cfg) = device.default_output_config() else {
                return;
            };
            let sample_rate = def_cfg.sample_rate();
            let channels = def_cfg.channels().max(1);

            let seek_arg = format_ffmpeg_seek(start_ms);
            let mut cmd = hidden_command("ffmpeg");
            cmd.args([
                "-hide_banner",
                "-loglevel",
                "error",
                "-nostdin",
                "-protocol_whitelist",
                "https,http,tcp,tls",
                "-ss",
                &seek_arg,
                "-i",
                &url,
                "-vn",
                "-sn",
                "-dn",
                "-ac",
                &channels.to_string(),
                "-ar",
                &sample_rate.to_string(),
                "-f",
                "f32le",
                "-",
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

            let Ok(mut child) = cmd.spawn() else {
                return;
            };
            let Some(mut stdout) = child.stdout.take() else {
                let _ = child.kill();
                let _ = child.wait();
                return;
            };

            let ring: Arc<Mutex<VecDeque<f32>>> = Arc::new(Mutex::new(VecDeque::with_capacity(
                (sample_rate as usize) * (channels as usize) / 2,
            )));
            let ring_cb = Arc::clone(&ring);
            let muted_cb = Arc::clone(&muted);
            let vol_cb = Arc::clone(&volume_pct);
            let stream_cfg: cpal::StreamConfig = def_cfg.config();
            let stream = match def_cfg.sample_format() {
                cpal::SampleFormat::F32 => device.build_output_stream(
                    stream_cfg,
                    move |data: &mut [f32], _| {
                        let gain = if muted_cb.load(Ordering::Relaxed) {
                            0.0
                        } else {
                            (vol_cb.load(Ordering::Relaxed).min(100) as f32) / 100.0
                        };
                        let mut q = ring_cb.lock();
                        for sample in data.iter_mut() {
                            let s = q.pop_front().unwrap_or(0.0);
                            *sample = s * gain;
                        }
                    },
                    |_| {},
                    None,
                ),
                cpal::SampleFormat::I16 => device.build_output_stream(
                    stream_cfg,
                    move |data: &mut [i16], _| {
                        let gain = if muted_cb.load(Ordering::Relaxed) {
                            0.0
                        } else {
                            (vol_cb.load(Ordering::Relaxed).min(100) as f32) / 100.0
                        };
                        let mut q = ring_cb.lock();
                        for sample in data.iter_mut() {
                            let s = (q.pop_front().unwrap_or(0.0) * gain).clamp(-1.0, 1.0);
                            *sample = (s * 32767.0) as i16;
                        }
                    },
                    |_| {},
                    None,
                ),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return;
                }
            };

            let Ok(stream) = stream else {
                let _ = child.kill();
                let _ = child.wait();
                return;
            };
            if stream.play().is_err() {
                let _ = child.kill();
                let _ = child.wait();
                return;
            }

            let max_buffered = (sample_rate as usize) * (channels as usize);
            let mut raw = [0u8; 4096];
            while !stop.load(Ordering::SeqCst) {
                while ring.lock().len() > max_buffered && !stop.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                match stdout.read(&mut raw) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let usable = n - (n % 4);
                        let mut q = ring.lock();
                        for chunk in raw[..usable].chunks_exact(4) {
                            q.push_back(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
                        }
                    }
                }
            }

            drop(stream);
            let _ = child.kill();
            let _ = child.wait();
        })
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clock_and_seek_formatting() {
        assert_eq!(format_video_clock(0), "0:00");
        assert_eq!(format_video_clock(5_400), "0:05");
        assert_eq!(format_video_clock(65_000), "1:05");
        assert_eq!(format_ffmpeg_seek(1250), "1.250");
    }

    #[test]
    fn video_url_validation_rejects_non_http_and_private_targets() {
        assert!(is_safe_video_url("https://rooftop.example/files/demo.mp4"));
        assert!(is_safe_video_url("http://127.0.0.1:4301/files/clip.webm"));
        assert!(is_safe_video_url("http://hub.localhost:4301/files/clip.webm"));
        assert!(!is_safe_video_url("http://rooftop.example/files/demo.mp4"));
        assert!(!is_safe_video_url("https://169.254.169.254/latest/meta-data"));
        assert!(!is_safe_video_url("https://10.0.0.1/files/clip.mp4"));
        assert!(!is_safe_video_url("https://127.0.0.1/files/clip.mp4"));
        assert!(!is_safe_video_url("https://user:pass@rooftop.example/files/demo.mp4"));
        assert!(!is_safe_video_url("file:///etc/passwd"));
        assert!(!is_safe_video_url("javascript:alert(1)"));
        assert!(!is_safe_video_url("not a url"));
    }

    #[test]
    fn no_command_passes_an_option_that_only_mp4_knows() {
        let source = include_str!("inline_video.rs");
        let option = concat!("\"-enable_", "drefs\"");
        assert!(!source.contains(option), "ffmpeg refuses WebM and MKV when given {option}");
    }

    #[test]
    fn the_page_tells_its_video_and_nothing_else_is_read() {
        assert_eq!(
            page_says("video_state:1,0,1,1500,48000,1920,1080"),
            Some(PageSays::State { playing: true, loading: false, muted: true, volume: 1.0, position_ms: 1500, duration_ms: 48_000, width: 1920, height: 1080 })
        );
        assert_eq!(
            page_says("video_state:1,0,0,2500,48000,1920,1080,42"),
            Some(PageSays::State { playing: true, loading: false, muted: false, volume: 0.42, position_ms: 2500, duration_ms: 48_000, width: 1920, height: 1080 })
        );
        assert_eq!(page_says("video_ready"), Some(PageSays::Ready));
        assert_eq!(page_says("video_key:space"), Some(PageSays::Key("space".into())));
        for other in ["video_key:f4", "video_state:1,2", "video_state:a,0,0,0,0,0,0", "hello"] {
            assert_eq!(page_says(other), None, "{other}");
        }
    }

    #[test]
    fn player_mute_volume_and_bgra_frame_creation() {
        let player = InlineVideoPlayer::new();
        assert!(!player.snapshot().muted);
        assert!((player.snapshot().volume - 1.0).abs() < 1e-5);
        assert!(player.toggle_mute());
        assert!(player.snapshot().muted);
        // Setting a positive volume unmutes immediately and clamps out-of-range inputs.
        assert!((player.set_volume(0.35) - 0.35).abs() < 1e-5);
        assert!(!player.snapshot().muted);
        assert!((player.snapshot().volume - 0.35).abs() < 1e-5);
        assert!((player.set_volume(1.8) - 1.0).abs() < 1e-5);
        assert!((player.set_volume(-0.2) - 0.0).abs() < 1e-5);
        // Toggling mute while at 0% restores an audible 50% level.
        assert!(!player.toggle_mute());
        assert!((player.snapshot().volume - 0.5).abs() < 1e-5);

        let img = bgra_to_render_image(vec![0u8; 4 * 2 * 2], 2, 2);
        assert!(img.is_some());
        assert!(bgra_to_render_image(vec![0u8; 3], 2, 2).is_none());
    }

    #[test]
    fn chat_video_box_and_decode_size_preserve_ratio() {
        assert_eq!(fit_chat_video_size(1920, 1080, 900.0), (550.0, 309.0));
        assert_eq!(fit_chat_video_size(1080, 1080, 900.0), (360.0, 360.0));
        assert_eq!(fit_chat_video_size(960, 380, 900.0), (550.0, 218.0));
        assert_eq!(fit_chat_video_size(1080, 1920, 900.0), (240.0, 360.0));
        assert_eq!(fit_chat_video_size(0, 0, 900.0), (550.0, 309.0));
        assert_eq!(fit_chat_video_size(1920, 1080, 320.0), (320.0, 180.0));
        assert_eq!(fit_decode_size(1920, 1080), (960, 540));
        assert_eq!(fit_decode_size(1080, 1080), (540, 540));
        assert_eq!(fit_decode_size(320, 180), (320, 180));
        assert_eq!(fit_decode_size(0, 0), (854, 480));
        assert_eq!(download_url("https://a.test/files/1"), "https://a.test/files/1?download=1");
        assert_eq!(download_url("https://a.test/files/1?x=1"), "https://a.test/files/1?x=1&download=1");
        let html = inline_video_html("https://a.test/v.mp4?a=1&b=\"x\"");
        assert!(html.contains("default-src 'none'"));
        assert!(html.contains("src=\"https://a.test/v.mp4?a=1&amp;b=&quot;x&quot;\""));
        assert!(html.contains("object-fit:contain"));
        assert!(html.contains("playsinline"));
        assert!(html.contains("post('video_error')"));
        assert!(html.contains("post('video_fullscreen')"));
        assert!(html.contains("fullscreenchange"));
    }
}
