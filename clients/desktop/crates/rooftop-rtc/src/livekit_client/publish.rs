//! How a picture goes out: the encoders this computer has, the sizes, and the second try without the graphics card.

use livekit::{
    Room,
    options::{
        DegradationPreference, TrackPublishOptions, VideoCodec, VideoEncoderBackend, VideoEncoding,
        VideoPreset,
    },
    prelude::{LocalTrack, LocalVideoTrack, TrackSource},
    webrtc::video_source::{RtcVideoSource, VideoResolution, native::NativeVideoSource},
};
use rooftop_core::screen_quality::{self, ScreenSend};

use super::watchdog::take_encoder_refusal;
use crate::video::screen_video_resolution;
use std::{
    sync::{Arc, OnceLock, atomic::AtomicBool},
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct HwVideoCaps {
    pub(super) has_hw_h264: bool,
    pub(super) has_hw_av1: bool,
}

static HW_VIDEO_CAPS: OnceLock<HwVideoCaps> = OnceLock::new();
pub(super) static HW_PROBE_TELEMETRY_SENT: AtomicBool = AtomicBool::new(false);

/// What a share asks of the graphics card. Each layer is one encoding session there, and a card
/// has a limited number of them, shared with the other apps that record or stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ScreenHwPlan {
    /// Every layer of the shared table.
    Layers,
    /// The top layer alone: 60 images a second still, with a single session.
    OneLayer,
    /// The processor encodes, at most 30 images a second.
    Software,
}

/// The plan the last failures led to, and since when. The next share starts from there instead of
/// showing nothing again. Cleared when the user toggles `hw_video_encode` in Settings.
static SCREEN_HW_PLAN: parking_lot::Mutex<Option<(ScreenHwPlan, Instant)>> = parking_lot::const_mutex(None);
/// The sessions another app held are free again some day: the graphics card gets another chance.
const SOFTWARE_PLAN_LASTS: Duration = Duration::from_secs(10 * 60);

pub fn reset_hw_screen_encode_fallback() {
    *SCREEN_HW_PLAN.lock() = None;
}

pub(super) fn set_screen_hw_plan(plan: ScreenHwPlan) {
    *SCREEN_HW_PLAN.lock() = Some((plan, Instant::now()));
}

pub(super) fn screen_hw_plan() -> ScreenHwPlan {
    let known = *SCREEN_HW_PLAN.lock();
    known.map_or(ScreenHwPlan::Layers, |(plan, since)| plan_after(plan, since.elapsed()))
}

fn plan_after(plan: ScreenHwPlan, age: Duration) -> ScreenHwPlan {
    match plan {
        ScreenHwPlan::Software if age >= SOFTWARE_PLAN_LASTS => ScreenHwPlan::OneLayer,
        plan => plan,
    }
}

/// What to try once the graphics card gave no picture with `layers` layers of `codec`.
pub(super) fn plan_after_failure(codec: &str, layers: usize) -> ScreenHwPlan {
    if codec != "H264" || layers > 1 { ScreenHwPlan::OneLayer } else { ScreenHwPlan::Software }
}

/// Probes the native WebRTC hardware video encoder backends (NVENC / VAAPI / VideoToolbox)
/// once per process. Avoids software AV1 burn AND avoids 3-layer 60fps software OpenH264
/// CPU spikes when a host has no hardware video encoder available.
pub(super) fn probe_hardware_video_encoders() -> HwVideoCaps {
    let disable_av1 = std::env::var_os("ROOFTOP_DISABLE_AV1").is_some();
    let caps = *HW_VIDEO_CAPS.get_or_init(|| {
        let pcf = livekit::webrtc::peer_connection_factory::PeerConnectionFactory::default();
        let codecs = pcf.video_encoder_codecs(VideoEncoderBackend::Hardware);
        let has_hw_h264 = codecs.contains(&livekit::webrtc::video_codec::VideoCodec::H264);
        let has_hw_av1 = codecs.contains(&livekit::webrtc::video_codec::VideoCodec::AV1);
        let msg = format!(
            "hardware video encoders: {:?} (hw_h264={}, AV1={})",
            codecs, has_hw_h264, has_hw_av1
        );
        println!("[rooftop-native] {msg}");
        rooftop_core::diag::log(msg);
        HwVideoCaps {
            has_hw_h264,
            has_hw_av1,
        }
    });
    HwVideoCaps {
        has_hw_h264: caps.has_hw_h264,
        has_hw_av1: caps.has_hw_av1 && !disable_av1,
    }
}

/// One layer as the graphics card is asked for it (`HardwareLayer` in webrtc-sys).
#[repr(C)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct HardwareLayer {
    width: u32,
    height: u32,
    fps: u32,
    kbps: u32,
}

/// The encoders `options` takes on the graphics card for a picture of this size, one per layer.
fn hardware_layers(size: &VideoResolution, options: &TrackPublishOptions) -> Vec<HardwareLayer> {
    livekit::options::compute_video_encodings(size.width, size.height, options)
        .iter()
        .map(|one| {
            let scale = one.scale_resolution_down_by.unwrap_or(1.0).max(1.0);
            HardwareLayer {
                width: (f64::from(size.width) / scale) as u32 & !1,
                height: (f64::from(size.height) / scale) as u32 & !1,
                fps: one.max_framerate.unwrap_or(30.0) as u32,
                kbps: (one.max_bitrate.unwrap_or(1_000_000) / 1000) as u32,
            }
        })
        .collect()
}

struct HardwareAnswer {
    av1: bool,
    layers: Vec<HardwareLayer>,
    opens: bool,
    /// Why not, as the system says it.
    refusal: Option<String>,
    at: Instant,
}

/// What the graphics card last answered. Held while it is being asked: who asks the same meanwhile gets the same answer.
static HARDWARE_ANSWERS: tokio::sync::Mutex<Vec<HardwareAnswer>> = tokio::sync::Mutex::const_new(Vec::new());
/// Asked when the share window opens, still good when the picture leaves. Another app may take the encoders later.
const HARDWARE_ANSWER_LASTS: Duration = Duration::from_secs(20);
/// How long a picture ready to leave waits for the card, all questions together. Half a second is usual.
const HARDWARE_ANSWER_WAIT: Duration = Duration::from_secs(3);

/// Opens for real the encoders this picture takes, all at once, then closes them. A graphics card
/// may announce an encoder and refuse to open it (no session left, a chip without one, a driver
/// too old). Known before the picture goes out, nobody looks at a black one meanwhile.
async fn hardware_opens(size: &VideoResolution, options: &TrackPublishOptions) -> Result<(), String> {
    let layers = hardware_layers(size, options);
    let av1 = options.video_codec == VideoCodec::AV1;
    let waiting = Arc::new(());
    let wanted = Arc::downgrade(&waiting);
    // In a task of its own: a question once asked holds the card until it is answered, even when nobody waits any more,
    // so that two never add up their encoders. One whose turn comes when nobody waits any more is not asked.
    let asked = tokio::spawn(async move {
        let mut answers = HARDWARE_ANSWERS.lock().await;
        if wanted.strong_count() == 0 {
            return Ok(());
        }
        answers.retain(|one| one.at.elapsed() < HARDWARE_ANSWER_LASTS);
        if !answers.iter().any(|one| one.av1 == av1 && one.layers == layers) {
            let opens = open_hardware(av1, &layers).await;
            let refusal = if opens { None } else { take_encoder_refusal() };
            answers.push(HardwareAnswer { av1, layers: layers.clone(), opens, refusal, at: Instant::now() });
        }
        let answer = answers.iter().find(|one| one.av1 == av1 && one.layers == layers).expect("just asked");
        if answer.opens { Ok(()) } else { Err(answer.refusal.clone().unwrap_or_else(|| "refused".into())) }
    });
    let answer = asked.await.unwrap_or(Ok(()));
    drop(waiting);
    answer
}

/// Whether to send with what the card was asked for, its answer awaited until `until`. A card too busy to answer has
/// refused nothing: it is used as if nobody had asked, and `ScreenHwPlan` watches the picture. Once it has refused
/// something, no more time is lost on it.
async fn hardware_takes(answer: impl Future<Output = Result<(), String>>, until: Instant, refused: &mut Option<String>) -> bool {
    match tokio::time::timeout_at(until.into(), answer).await {
        Ok(Ok(())) => true,
        Ok(Err(why)) => {
            refused.get_or_insert(why);
            false
        }
        Err(_) => {
            rooftop_core::diag::log("hardware encoders: no answer in time");
            refused.is_none()
        }
    }
}

/// The question asked ahead for a picture about to leave. The next one takes its place: only the last choice counts.
static ASKED_AHEAD: std::sync::Mutex<Option<tokio::task::AbortHandle>> = std::sync::Mutex::new(None);

pub(super) fn ask_ahead(question: impl Future<Output = ()> + Send + 'static) {
    let next = tokio::spawn(question).abort_handle();
    if let Some(before) = ASKED_AHEAD.lock().unwrap_or_else(|held| held.into_inner()).replace(next) {
        before.abort();
    }
}

/// Asks the graphics card ahead for the share about to start.
pub(super) async fn hardware_ready_for_screen(send: ScreenSend, plan: ScreenHwPlan, av1_opt_in: bool, caps: HwVideoCaps) {
    for attempt in screen_attempts(send, plan, av1_opt_in, caps).iter().filter(|one| one.hw) {
        if hardware_opens(&screen_video_resolution(send.choice), &attempt.options).await.is_ok() {
            return;
        }
    }
}

/// The same for the camera, while it takes its first picture.
pub(super) async fn hardware_ready_for_camera(size: VideoResolution, av1_opt_in: bool, caps: HwVideoCaps) {
    for (_, _, options) in camera_attempts(true, av1_opt_in, caps).iter().filter(|(_, hw, _)| *hw) {
        if hardware_opens(&size, options).await.is_ok() {
            return;
        }
    }
}

/// A share or a camera that stopped leaves its encoders open until the call ends: once idle for three seconds,
/// they give their places on the graphics card back.
pub(super) fn free_idle_encoders() {
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_secs(4)).await;
        let _ = tokio::task::spawn_blocking(|| {
            unsafe extern "C" {
                fn rooftop_rest_idle_encoders();
            }
            // SAFETY: takes nothing and keeps nothing.
            unsafe { rooftop_rest_idle_encoders() }
        })
        .await;
    });
}

async fn open_hardware(av1: bool, layers: &[HardwareLayer]) -> bool {
    let codec = if av1 { c"AV1" } else { c"H264" };
    let began = Instant::now();
    let asked = layers.to_vec();
    let answer = tokio::task::spawn_blocking(move || {
        unsafe extern "C" {
            fn rooftop_hardware_opens(codec: *const std::ffi::c_char, layers: *const HardwareLayer, count: usize) -> bool;
        }
        // SAFETY: both pointers outlive the call, which only reads them.
        unsafe { rooftop_hardware_opens(codec.as_ptr(), asked.as_ptr(), asked.len()) }
    });
    let opens = matches!(answer.await, Ok(true));
    rooftop_core::diag::log(format!(
        "hardware encoders {codec:?} {} in {} ms: {layers:?}",
        if opens { "open" } else { "refused" },
        began.elapsed().as_millis()
    ));
    opens
}

fn degradation(send: ScreenSend, effective_fps: u32) -> DegradationPreference {
    if send.motion || effective_fps >= 60 {
        DegradationPreference::MaintainFramerate
    } else {
        DegradationPreference::MaintainResolution
    }
}

/// The simulcast layers under the top one, as presets (16:9; libwebrtc scales the real picture by
/// the larger ratio).
fn lighter_presets(layers: &[screen_quality::Layer]) -> Vec<VideoPreset> {
    layers[..layers.len() - 1]
        .iter()
        .map(|l| VideoPreset {
            width: (l.height * 16 / 9 + 1) & !1,
            height: l.height,
            encoding: VideoEncoding {
                max_bitrate: u64::from(l.kbps) * 1000,
                max_framerate: l.fps as f64,
            },
        })
        .collect()
}

/// AV1 for screen/camera only when the user explicitly opted in (`av1_opt_in`), hardware video
/// encoding is enabled (`allow_hw`), `ROOFTOP_DISABLE_AV1` is not set (already applied to
/// `caps.has_hw_av1`), and a hardware AV1 encoder is present.
/// The `livekit` 0.12 Rust SDK has no `backup_codec`, so hardware H.264 stays the safe default
/// to ensure viewers without an AV1 decoder never see a black screen.
fn screen_wants_av1(caps: HwVideoCaps, allow_hw: bool, av1_opt_in: bool) -> bool {
    allow_hw && av1_opt_in && caps.has_hw_av1 && caps.has_hw_h264
}

/// The same layers as hardware H.264, in hardware AV1 (simulcast, not SVC: the viewer's menu
/// lists layers by height and frame rate).
fn screen_publish_options_av1(send: ScreenSend) -> TrackPublishOptions {
    TrackPublishOptions {
        video_codec: VideoCodec::AV1,
        ..screen_publish_options(send, true)
    }
}

/// VP8, when H.264 cannot be opened: the same layers as software H.264 (at most 30 images).
fn screen_publish_options_vp8(send: ScreenSend) -> TrackPublishOptions {
    TrackPublishOptions {
        video_codec: VideoCodec::VP8,
        video_encoder: VideoEncoderBackend::Software,
        ..screen_publish_options(send, false)
    }
}

/// The chosen size and frame rate in the layers of `shared/screen-quality.json`: the top one is
/// the source itself, the lighter ones are presets. With hardware encoding: simulcast; without a
/// hardware encoder: a single 30 fps software layer (never double-encoding on CPU).
fn screen_publish_options(send: ScreenSend, use_hw_h264: bool) -> TrackPublishOptions {
    let layers = screen_quality::screen_layers(send.choice.size, send.choice.fps, use_hw_h264, 0);
    screen_publish_options_with(send, &layers, use_hw_h264)
}

fn screen_publish_options_with(send: ScreenSend, layers: &[screen_quality::Layer], use_hw_h264: bool) -> TrackPublishOptions {
    let top = *layers.last().expect("a top layer");
    let simulcast = layers.len() > 1;
    TrackPublishOptions {
        source: TrackSource::Screenshare,
        video_codec: VideoCodec::H264,
        video_encoder: if use_hw_h264 {
            VideoEncoderBackend::Hardware
        } else {
            VideoEncoderBackend::Software
        },
        video_encoding: Some(VideoEncoding {
            max_bitrate: u64::from(top.kbps) * 1000,
            max_framerate: top.fps as f64,
        }),
        simulcast,
        simulcast_layers: if simulcast {
            Some(lighter_presets(layers))
        } else {
            None
        },
        scalability_mode: None,
        degradation_preference: Some(degradation(send, top.fps)),
        ..Default::default()
    }
}

fn camera_publish_options(use_av1: bool, has_hw_encoder: bool) -> TrackPublishOptions {
    TrackPublishOptions {
        source: TrackSource::Camera,
        video_codec: if use_av1 && has_hw_encoder {
            VideoCodec::AV1
        } else {
            VideoCodec::H264
        },
        video_encoder: if has_hw_encoder {
            VideoEncoderBackend::Hardware
        } else {
            VideoEncoderBackend::Software
        },
        video_encoding: Some(VideoEncoding {
            max_bitrate: 2_500_000,
            max_framerate: 30.0,
        }),
        simulcast: has_hw_encoder,
        scalability_mode: None,
        ..Default::default()
    }
}

/// Software VP8 fallback for webcam when neither hardware nor software H.264 can be published.
fn camera_publish_options_vp8() -> TrackPublishOptions {
    TrackPublishOptions {
        video_codec: VideoCodec::VP8,
        video_encoder: VideoEncoderBackend::Software,
        ..camera_publish_options(false, false)
    }
}

/// Publish a camera `NativeVideoSource` with full codec fallback (optional HW AV1 -> HW H.264 -> HW H.264 with one
/// layer -> SW H.264 -> SW VP8), matching `publish_screen_share`. Returns `(publication, used_hw_encoder, codec_name)`.
pub(super) async fn publish_camera_track_with_fallback(
    room: &Room,
    video_source: &NativeVideoSource,
    allow_hw: bool,
    av1_opt_in: bool,
    hw_caps: HwVideoCaps,
) -> Result<(livekit::publication::LocalTrackPublication, bool, &'static str), livekit::RoomError> {
    let mut last_err: Option<livekit::RoomError> = None;
    let mut refused = None;
    let until = Instant::now() + HARDWARE_ANSWER_WAIT;
    for (label, used_hw, opts) in camera_attempts(allow_hw, av1_opt_in, hw_caps) {
        if used_hw && !hardware_takes(hardware_opens(&video_source.video_resolution(), &opts), until, &mut refused).await {
            continue;
        }
        let local_video = LocalVideoTrack::create_video_track(
            "camera",
            RtcVideoSource::Native(video_source.clone()),
        );
        match room
            .local_participant()
            .publish_track(LocalTrack::Video(local_video), opts)
            .await
        {
            Ok(pub_track) => {
                rooftop_core::diag::log(format!(
                    "livekit camera published codec={label} sid={}",
                    pub_track.sid()
                ));
                return Ok((pub_track, used_hw, label));
            }
            Err(err) => {
                rooftop_core::diag::log(format!(
                    "livekit camera publish failed codec={label}: {err}"
                ));
                last_err = Some(err);
            }
        }
    }
    Err(last_err.expect("at least one camera publish attempt"))
}

/// The camera's encoders to try, in order: `(name, on the graphics card, options)`.
fn camera_attempts(allow_hw: bool, av1_opt_in: bool, hw_caps: HwVideoCaps) -> Vec<(&'static str, bool, TrackPublishOptions)> {
    let mut attempts: Vec<(&'static str, bool, TrackPublishOptions)> = Vec::new();
    if screen_wants_av1(hw_caps, allow_hw, av1_opt_in) {
        attempts.push(("HW-AV1", true, camera_publish_options(true, true)));
    }
    if allow_hw && hw_caps.has_hw_h264 {
        let every = camera_publish_options(false, true);
        let one = TrackPublishOptions { simulcast: false, ..every.clone() };
        attempts.push(("HW-H264", true, every));
        attempts.push(("HW-H264-1", true, one));
    }
    attempts.push(("SW-H264", false, camera_publish_options(false, false)));
    attempts.push(("SW-VP8", false, camera_publish_options_vp8()));
    attempts
}

/// A share that went out: with which encoder, and the layers viewers may pick.
pub(super) struct PublishedScreen {
    pub(super) track: livekit::publication::LocalTrackPublication,
    pub(super) using_hw: bool,
    /// `"AV1"`, `"H264"` or `"VP8"`.
    pub(super) codec: &'static str,
    pub(super) layers: Vec<screen_quality::Layer>,
    /// Why the graphics card did not take it as first asked, when it refused before anything went out.
    pub(super) refused: Option<String>,
}

struct ScreenAttempt {
    codec: &'static str,
    hw: bool,
    layers: Vec<screen_quality::Layer>,
    options: TrackPublishOptions,
}

/// The encoders to try, in order: hardware AV1 when asked for, hardware H.264, the same with one
/// layer, then software H.264 and VP8. The livekit 0.12 Rust SDK has no `backup_codec`: hardware H.264 is the safe
/// default so viewers without an AV1 decoder never see a black screen.
fn screen_attempts(send: ScreenSend, plan: ScreenHwPlan, av1_opt_in: bool, caps: HwVideoCaps) -> Vec<ScreenAttempt> {
    let table = |hw| screen_quality::screen_layers(send.choice.size, send.choice.fps, hw, 0);
    let mut attempts = Vec::new();
    if plan == ScreenHwPlan::Layers && screen_wants_av1(caps, true, av1_opt_in) {
        attempts.push(ScreenAttempt { codec: "AV1", hw: true, layers: table(true), options: screen_publish_options_av1(send) });
    }
    if plan != ScreenHwPlan::Software && caps.has_hw_h264 {
        let every = table(true);
        let top = every[every.len() - 1..].to_vec();
        if plan == ScreenHwPlan::Layers && every.len() > 1 {
            let options = screen_publish_options_with(send, &every, true);
            attempts.push(ScreenAttempt { codec: "H264", hw: true, layers: every, options });
        }
        let options = screen_publish_options_with(send, &top, true);
        attempts.push(ScreenAttempt { codec: "H264", hw: true, layers: top, options });
    }
    attempts.push(ScreenAttempt { codec: "H264", hw: false, layers: table(false), options: screen_publish_options(send, false) });
    attempts.push(ScreenAttempt { codec: "VP8", hw: false, layers: table(false), options: screen_publish_options_vp8(send) });
    attempts
}

/// Publishes a shared screen with the first encoder that opens and accepts it.
pub(super) async fn publish_screen_track_with_fallback(
    room: &Room,
    video_source: &NativeVideoSource,
    send: ScreenSend,
    plan: ScreenHwPlan,
    av1_opt_in: bool,
    hw_caps: HwVideoCaps,
) -> Result<PublishedScreen, (&'static str, bool, livekit::RoomError)> {
    let mut last_err: Option<(&'static str, bool, livekit::RoomError)> = None;
    let mut refused = None;
    let until = Instant::now() + HARDWARE_ANSWER_WAIT;
    for ScreenAttempt { codec, hw, layers, options } in screen_attempts(send, plan, av1_opt_in, hw_caps) {
        if hw && !hardware_takes(hardware_opens(&video_source.video_resolution(), &options), until, &mut refused).await {
            continue;
        }
        let local_video = LocalVideoTrack::create_video_track(
            "screen",
            RtcVideoSource::Native(video_source.clone()),
        );
        match room
            .local_participant()
            .publish_track(LocalTrack::Video(local_video), options)
            .await
        {
            Ok(track) => return Ok(PublishedScreen { track, using_hw: hw, codec, layers, refused }),
            Err(err) => {
                let backend = if hw { "Hardware" } else { "Software" };
                rooftop_core::diag::log(format!(
                    "livekit screen publish attempt failed codec={codec} backend={backend} err={err}"
                ));
                if hw && codec == "H264" {
                    eprintln!(
                        "[rooftop-native] hardware H.264 screen publish failed ({err}), falling back to software H.264"
                    );
                }
                last_err = Some((codec, hw, err));
            }
        }
    }
    Err(last_err.expect("at least one screen publish attempt"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::livekit_client::stats::is_hw_codec_impl;

    #[tokio::test]
    async fn a_card_too_busy_to_answer_is_not_a_card_that_refuses() {
        let soon = || Instant::now() + Duration::from_millis(20);
        let mut refused = None;
        assert!(hardware_takes(std::future::pending(), soon(), &mut refused).await, "used as if nobody had asked");
        assert!(hardware_takes(async { Ok(()) }, soon(), &mut refused).await);
        assert!(!hardware_takes(async { Err("no session left".into()) }, soon(), &mut refused).await);
        assert_eq!(refused.as_deref(), Some("no session left"));
        assert!(!hardware_takes(std::future::pending(), soon(), &mut refused).await, "it refused once: the processor, at once");
        assert_eq!(refused.as_deref(), Some("no session left"), "the first reason is the one told");
    }

#[test]
    fn a_failing_graphics_card_is_asked_for_less_before_the_processor_takes_over() {
        let send = ScreenSend { choice: screen_quality::Choice { size: 1080, fps: 60 }, motion: true, fps_picked: false };
        let caps = HwVideoCaps { has_hw_h264: true, has_hw_av1: true };
        let tries = |plan, av1| {
            screen_attempts(send, plan, av1, caps)
                .iter()
                .map(|a| {
                    assert_eq!(a.options.simulcast, a.layers.len() > 1);
                    assert_eq!(a.options.video_encoder == VideoEncoderBackend::Hardware, a.hw);
                    let top = a.layers.last().unwrap();
                    (a.codec, a.hw, a.layers.len(), top.height, top.fps)
                })
                .collect::<Vec<_>>()
        };
        let software = [("H264", false, 1, 1080, 30), ("VP8", false, 1, 1080, 30)];
        assert_eq!(
            tries(ScreenHwPlan::Layers, false),
            [&[("H264", true, 3, 1080, 60), ("H264", true, 1, 1080, 60)][..], &software].concat()
        );
        assert_eq!(tries(ScreenHwPlan::Layers, true)[0], ("AV1", true, 3, 1080, 60));
        assert_eq!(
            tries(ScreenHwPlan::OneLayer, true),
            [&[("H264", true, 1, 1080, 60)][..], &software].concat(),
            "one session on the graphics card, still 60 images a second"
        );
        assert_eq!(tries(ScreenHwPlan::Software, true), software);

        assert_eq!(plan_after_failure("AV1", 3), ScreenHwPlan::OneLayer);
        assert_eq!(plan_after_failure("H264", 3), ScreenHwPlan::OneLayer);
        assert_eq!(plan_after_failure("H264", 1), ScreenHwPlan::Software);

        // A failure does not condemn the graphics card until the app is restarted.
        assert_eq!(plan_after(ScreenHwPlan::Software, Duration::from_secs(60)), ScreenHwPlan::Software);
        assert_eq!(plan_after(ScreenHwPlan::Software, SOFTWARE_PLAN_LASTS), ScreenHwPlan::OneLayer);
        assert_eq!(plan_after(ScreenHwPlan::OneLayer, SOFTWARE_PLAN_LASTS), ScreenHwPlan::OneLayer);
    }

#[test]
    fn screen_and_camera_publish_options_preserve_simulcast_for_av1_and_h264() {
        let game = ScreenSend { choice: screen_quality::Choice { size: 1080, fps: 60 }, motion: true, fps_picked: false };
        let scr_hw = screen_publish_options(game, true);
        assert_eq!(scr_hw.video_codec, VideoCodec::H264);
        assert_eq!(scr_hw.video_encoder, VideoEncoderBackend::Hardware);
        assert!(scr_hw.simulcast);
        assert!(scr_hw.scalability_mode.is_none());
        let layers = scr_hw.simulcast_layers.as_ref().expect("lighter layers");
        assert_eq!(
            layers.iter().map(|l| (l.width, l.height, l.encoding.max_framerate)).collect::<Vec<_>>(),
            vec![(640, 360, 30.0), (1280, 720, 60.0)],
            "the shared table's 1080p60: 360p30 and 720p60 under it"
        );
        assert_eq!(scr_hw.video_encoding.as_ref().map(|e| (e.max_bitrate, e.max_framerate)), Some((8_000_000, 60.0)));
        assert_eq!(scr_hw.degradation_preference, Some(DegradationPreference::MaintainFramerate));

        let text = ScreenSend { choice: screen_quality::Choice { size: 720, fps: 30 }, motion: false, fps_picked: false };
        let scr_text = screen_publish_options(text, true);
        assert_eq!(scr_text.simulcast_layers.as_ref().map(|v| v.len()), Some(1), "720p: 360p under it");
        assert_eq!(scr_text.degradation_preference, Some(DegradationPreference::MaintainResolution));
        assert!(is_hw_codec_impl("NVIDIA H264 Decoder", false));
        assert!(is_hw_codec_impl("MediaFoundation", false));
        assert!(!is_hw_codec_impl("OpenH264", false));

        // Default whole-screen 1080p60 (`motion: false, fps_picked: false`) keeps framerate
        // priority when hardware encoding delivers 60 fps, and falls back to resolution priority
        // when software encoding caps to 30 fps.
        let default_monitor_60 = ScreenSend {
            choice: screen_quality::Choice { size: 1080, fps: 60 },
            motion: false,
            fps_picked: false,
        };
        assert_eq!(
            screen_publish_options(default_monitor_60, true).degradation_preference,
            Some(DegradationPreference::MaintainFramerate),
            "default 1080p60 whole screen must protect 60 fps under bandwidth pressure"
        );
        assert_eq!(
            screen_publish_options(default_monitor_60, false).degradation_preference,
            Some(DegradationPreference::MaintainResolution),
            "30 fps software fallback on a whole screen keeps sharp text"
        );
        let picked_30_monitor = ScreenSend {
            choice: screen_quality::Choice { size: 1080, fps: 30 },
            motion: false,
            fps_picked: true,
        };
        assert_eq!(
            screen_publish_options(picked_30_monitor, true).degradation_preference,
            Some(DegradationPreference::MaintainResolution),
        );

        // Without a hardware encoder: a single 30 fps layer (never double-encoding on CPU).
        let scr_sw = screen_publish_options(game, false);
        assert_eq!(scr_sw.video_codec, VideoCodec::H264);
        assert_eq!(scr_sw.video_encoder, VideoEncoderBackend::Software);
        assert!(!scr_sw.simulcast, "software fallback never burns CPU on simulcast");
        assert!(scr_sw.simulcast_layers.is_none());
        assert_eq!(scr_sw.video_encoding.as_ref().map(|e| e.max_framerate), Some(30.0));

        // AV1 only from a hardware AV1 encoder AND explicit user opt-in + HW encode enabled.
        let both_hw = HwVideoCaps { has_hw_h264: true, has_hw_av1: true };
        assert!(!screen_wants_av1(both_hw, true, false), "AV1 must stay off by default (no backup_codec)");
        assert!(!screen_wants_av1(both_hw, false, true), "AV1 must stay off when HW encoding is disabled");
        assert!(screen_wants_av1(both_hw, true, true));
        assert!(!screen_wants_av1(HwVideoCaps { has_hw_h264: true, has_hw_av1: false }, true, true));
        let scr_av1 = screen_publish_options_av1(game);
        assert_eq!((scr_av1.video_codec, scr_av1.video_encoder), (VideoCodec::AV1, VideoEncoderBackend::Hardware));
        assert!(scr_av1.simulcast && scr_av1.scalability_mode.is_none());
        assert_eq!(scr_av1.simulcast_layers.as_ref().map(|v| v.len()), Some(2));

        let scr_vp8 = screen_publish_options_vp8(game);
        assert_eq!(scr_vp8.video_codec, VideoCodec::VP8);
        assert!(!scr_vp8.simulcast, "VP8 software fallback uses a single layer");
        assert!(scr_vp8.simulcast_layers.is_none());

        let cam_av1 = camera_publish_options(true, true);
        assert_eq!(cam_av1.video_codec, VideoCodec::AV1);
        assert!(cam_av1.simulcast);
        assert!(cam_av1.scalability_mode.is_none());

        let cam_h264 = camera_publish_options(false, true);
        assert_eq!(cam_h264.video_codec, VideoCodec::H264);
        assert!(cam_h264.simulcast);
        assert!(cam_h264.scalability_mode.is_none());

        let cam_sw = camera_publish_options(true, false);
        assert_eq!(cam_sw.video_codec, VideoCodec::H264);
        assert_eq!(cam_sw.video_encoder, VideoEncoderBackend::Software);
        assert!(!cam_sw.simulcast);
    }

    #[test]
    fn the_encoders_asked_for_are_those_of_the_layers_that_go_out() {
        let game = ScreenSend { choice: screen_quality::Choice { size: 1080, fps: 60 }, motion: true, fps_picked: false };
        let sizes = |options: &TrackPublishOptions| {
            let mut all: Vec<_> = hardware_layers(&VideoResolution { width: 1920, height: 1080 }, options).iter().map(|l| (l.width, l.height, l.fps, l.kbps)).collect();
            all.sort();
            all
        };
        let screen = sizes(&screen_publish_options(game, true));
        assert_eq!(screen.iter().map(|l| (l.0, l.1, l.2)).collect::<Vec<_>>(), [(640, 360, 30), (1280, 720, 60), (1920, 1080, 60)]);
        assert_eq!(screen[2].3, 8_000);
        assert_eq!(sizes(&camera_publish_options(false, true)).len(), 3);
        let one = TrackPublishOptions { simulcast: false, ..camera_publish_options(false, true) };
        assert_eq!(sizes(&one), [(1920, 1080, 30, 2_500)]);
    }

    /// A card opens a dozen encoders at most: one kept by mistake at each question would soon refuse them all.
    #[test]
    fn asking_the_graphics_card_keeps_nothing_open() {
        if !probe_hardware_video_encoders().has_hw_h264 {
            return;
        }
        let rt = tokio::runtime::Runtime::new().unwrap();
        let options = camera_publish_options(false, true);
        let layers = hardware_layers(&VideoResolution { width: 1280, height: 720 }, &options);
        let ask = || rt.block_on(open_hardware(false, &layers));
        if ask() {
            assert!((0..14).all(|_| ask()));
        }
    }

#[test]
    fn hardware_encoder_probe_reports_available_codecs() {
        let caps = probe_hardware_video_encoders();
        eprintln!("[test] probed hardware video caps: {:?}", caps);
    }
}
