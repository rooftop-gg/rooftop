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

    #[test]
    fn screen_publish_options_and_hardware_layers_cover_4k_120fps_up_to_24mbps() {
        let share_4k120 = ScreenSend {
            choice: screen_quality::Choice { size: 2160, fps: 120 },
            motion: false,
            fps_picked: true,
        };
        let hw = screen_publish_options(share_4k120, true);
        assert_eq!(hw.video_codec, VideoCodec::H264);
        assert_eq!(hw.video_encoder, VideoEncoderBackend::Hardware);
        assert!(hw.simulcast);
        assert_eq!(
            hw.video_encoding.as_ref().map(|e| (e.max_bitrate, e.max_framerate)),
            Some((24_000_000, 120.0)),
            "top 4K 120 fps layer must publish at 24 Mbps / 120 fps"
        );
        assert_eq!(hw.degradation_preference, Some(DegradationPreference::MaintainFramerate));
        let lighter = hw.simulcast_layers.as_ref().expect("lighter simulcast presets");
        assert_eq!(
            lighter
                .iter()
                .map(|l| (l.width, l.height, l.encoding.max_bitrate, l.encoding.max_framerate))
                .collect::<Vec<_>>(),
            vec![(640, 360, 500_000, 30.0), (1280, 720, 4_000_000, 60.0)],
            "4K 120 fps keeps 360p30 and 720p60 beneath it (never wasting a 720p120 middle layer)"
        );

        let mut layers = hardware_layers(&VideoResolution { width: 3840, height: 2160 }, &hw)
            .into_iter()
            .map(|l| (l.width, l.height, l.fps, l.kbps))
            .collect::<Vec<_>>();
        layers.sort();
        assert_eq!(
            layers,
            vec![
                (640, 360, 30, 500),
                (1280, 720, 60, 4_000),
                (3840, 2160, 120, 24_000),
            ]
        );

        // 1440p120 (18 Mbps) and 1080p120 (12 Mbps) match shared/screen-quality.json.
        let opts_1440 = screen_publish_options(
            ScreenSend { choice: screen_quality::Choice { size: 1440, fps: 120 }, motion: true, fps_picked: true },
            true,
        );
        assert_eq!(opts_1440.video_encoding.as_ref().map(|e| (e.max_bitrate, e.max_framerate)), Some((18_000_000, 120.0)));
        let opts_1080 = screen_publish_options(
            ScreenSend { choice: screen_quality::Choice { size: 1080, fps: 120 }, motion: true, fps_picked: true },
            true,
        );
        assert_eq!(opts_1080.video_encoding.as_ref().map(|e| (e.max_bitrate, e.max_framerate)), Some((12_000_000, 120.0)));

        // Software fallback safely caps 4K 120 fps to a single 30 fps layer.
        let sw = screen_publish_options(share_4k120, false);
        assert!(!sw.simulcast);
        assert!(sw.simulcast_layers.is_none());
        assert_eq!(sw.video_encoding.as_ref().map(|e| (e.max_bitrate, e.max_framerate)), Some((11_000_000, 30.0)));

        // When hardware H.264 is present on this machine, verify the pre-flight probe runs cleanly on 4K 120 fps.
        let caps = probe_hardware_video_encoders();
        if caps.has_hw_h264 {
            let rt = tokio::runtime::Runtime::new().unwrap();
            let top_only = screen_publish_options_with(
                share_4k120,
                &[screen_quality::Layer { height: 2160, fps: 120, kbps: 24_000 }],
                true,
            );
            let hw_layers = hardware_layers(&VideoResolution { width: 3840, height: 2160 }, &top_only);
            let opened = rt.block_on(open_hardware(false, &hw_layers));
            eprintln!("[test] real GPU open_hardware(H264, 3840x2160@120fps 24Mbps) = {opened}");
            assert!(opened, "hardware H.264 encoder on this GPU must accept 3840x2160 @ 120 fps");
        }
    }

    /// Minimal self-contained SHA-256 + HMAC-SHA256 + base64url HS256 JWT signer for local LiveKit E2E tests.
    fn test_sign_livekit_jwt(api_key: &str, api_secret: &str, identity: &str, room: &str, can_publish: bool) -> String {
        fn sha256(data: &[u8]) -> [u8; 32] {
            const K: [u32; 64] = [
                0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
                0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
                0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
                0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
                0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
                0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
                0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
                0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
            ];
            let mut h: [u32; 8] = [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
            ];
            let mut msg = data.to_vec();
            let bit_len = (data.len() as u64) * 8;
            msg.push(0x80);
            while (msg.len() % 64) != 56 {
                msg.push(0);
            }
            msg.extend_from_slice(&bit_len.to_be_bytes());
            for chunk in msg.chunks_exact(64) {
                let mut w = [0u32; 64];
                for i in 0..16 {
                    w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
                }
                for i in 16..64 {
                    let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
                    let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
                    w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
                }
                let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
                for i in 0..64 {
                    let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
                    let ch = (e & f) ^ ((!e) & g);
                    let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
                    let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
                    let maj = (a & b) ^ (a & c) ^ (b & c);
                    let t2 = s0.wrapping_add(maj);
                    hh = g; g = f; f = e; e = d.wrapping_add(t1);
                    d = c; c = b; b = a; a = t1.wrapping_add(t2);
                }
                for (slot, delta) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
                    *slot = slot.wrapping_add(delta);
                }
            }
            let mut out = [0u8; 32];
            for (i, word) in h.iter().enumerate() {
                out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
            }
            out
        }
        fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
            let mut k = [0u8; 64];
            if key.len() > 64 {
                k[..32].copy_from_slice(&sha256(key));
            } else {
                k[..key.len()].copy_from_slice(key);
            }
            let mut ipad = [0x36u8; 64];
            let mut opad = [0x5cu8; 64];
            for i in 0..64 {
                ipad[i] ^= k[i];
                opad[i] ^= k[i];
            }
            let mut inner = Vec::with_capacity(64 + msg.len());
            inner.extend_from_slice(&ipad);
            inner.extend_from_slice(msg);
            let h1 = sha256(&inner);
            let mut outer = Vec::with_capacity(96);
            outer.extend_from_slice(&opad);
            outer.extend_from_slice(&h1);
            sha256(&outer)
        }
        fn b64url(bytes: &[u8]) -> String {
            const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
            let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
            for chunk in bytes.chunks(3) {
                let b0 = chunk[0] as u32;
                let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
                let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
                let n = (b0 << 16) | (b1 << 8) | b2;
                s.push(A[((n >> 18) & 63) as usize] as char);
                s.push(A[((n >> 12) & 63) as usize] as char);
                if chunk.len() > 1 { s.push(A[((n >> 6) & 63) as usize] as char); }
                if chunk.len() > 2 { s.push(A[(n & 63) as usize] as char); }
            }
            s
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let head = b64url(br#"{"alg":"HS256","typ":"JWT"}"#);
        let payload = serde_json::json!({
            "iss": api_key,
            "sub": identity,
            "name": identity,
            "nbf": now.saturating_sub(10),
            "exp": now + 600,
            "video": {
                "room": room,
                "roomJoin": true,
                "canPublish": can_publish,
                "canSubscribe": true,
                "canPublishData": true,
            }
        });
        let body = b64url(payload.to_string().as_bytes());
        let signing = format!("{head}.{body}");
        let sig = b64url(&hmac_sha256(api_secret.as_bytes(), signing.as_bytes()));
        format!("{signing}.{sig}")
    }

    fn find_local_livekit_server() -> Option<std::path::PathBuf> {
        let bin = if cfg!(target_os = "windows") { "livekit-server.exe" } else { "livekit-server" };
        let platform = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("linux", "x86_64") => "linux-x64",
            ("linux", "aarch64") => "linux-arm64",
            ("macos", "aarch64") => "darwin-arm64",
            ("macos", "x86_64") => "darwin-x64",
            ("windows", "x86_64") => "win32-x64",
            _ => "",
        };
        if !platform.is_empty() {
            let candidate = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../../../../node_modules/.cache/rooftop-media")
                .join(platform)
                .join(bin);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        std::env::var_os("PATH").and_then(|paths| {
            std::env::split_paths(&paths)
                .map(|dir| dir.join(bin))
                .find(|p| p.is_file())
        })
    }

    /// Real end-to-end native Rust 4K 120 fps screen share over a real local LiveKit SFU:
    /// spawns `livekit-server`, connects two real `livekit::Room` peers, publishes 3840x2160 @ 120 fps
    /// (24 Mbps, 360p30/720p60/2160p120 simulcast) via `publish_screen_track_with_fallback`, feeds real
    /// moving 4K I420 frames, and asserts the remote native Rust subscriber decodes live frames at HIGH quality.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn net_loopback_native_4k_120fps_screen_share_streams_over_real_livekit_sfu() {
        use futures_util::StreamExt;
        use livekit::{
            RoomEvent, RoomOptions,
            prelude::RemoteTrack,
            track::VideoQuality,
            webrtc::{
                video_frame::{I420Buffer, VideoFrame, VideoRotation},
                video_stream::native::NativeVideoStream,
            },
        };
        use std::net::TcpListener;

        // To measure a graphics card: how many images a second to share (120), for how long, and the
        // rate the viewer must receive once settled. Without them the test stays short, rate unchecked.
        let number = |name: &str| std::env::var(name).ok().and_then(|v| v.parse::<u32>().ok());
        let share_fps = number("ROOFTOP_SHARE_FPS").unwrap_or(120);
        let share_seconds = number("ROOFTOP_SHARE_SECONDS").map(|s| s.max(10));
        let share_min_fps = number("ROOFTOP_SHARE_MIN_FPS");

        let Some(lk_bin) = find_local_livekit_server() else {
            eprintln!("[e2e-4k120] livekit-server binary not found locally; skipping native SFU E2E");
            return;
        };
        let free_port = || TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let http_port = free_port();
        let udp_port = free_port();
        let tcp_port = free_port();
        let api_key = "rooftop4k120key";
        let api_secret = "rooftop4k120secret_0123456789abcdef";

        let work_dir = std::env::temp_dir().join(format!("rooftop-lk-4k120-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&work_dir);
        let cfg_path = work_dir.join("media.yaml");
        std::fs::write(
            &cfg_path,
            format!(
                "port: {http_port}\nbind_addresses: ['127.0.0.1']\nrtc:\n  udp_port: {udp_port}\n  tcp_port: {tcp_port}\n  node_ip: 127.0.0.1\n  use_external_ip: false\n  enable_loopback_candidate: true\n  packet_buffer_size_video: 3000\n  congestion_control:\n    enabled: true\n    allow_pause: false\nkeys:\n  {api_key}: {api_secret}\nlogging:\n  level: warn\n"
            ),
        )
        .expect("write livekit config");

        let child = std::process::Command::new(&lk_bin)
            .args(["--config", cfg_path.to_str().unwrap()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn livekit-server");

        struct KillGuard(std::process::Child, std::path::PathBuf);
        impl Drop for KillGuard {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
                let _ = std::fs::remove_dir_all(&self.1);
            }
        }
        let _guard = KillGuard(child, work_dir);

        // Wait for LiveKit HTTP/WS listener to open.
        let addr = format!("127.0.0.1:{http_port}");
        let mut ready = false;
        for _ in 0..80 {
            if std::net::TcpStream::connect(&addr).is_ok() {
                ready = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(ready, "local livekit-server did not start on {addr}");

        let ws_url = format!("ws://{addr}");
        let pub_tok = test_sign_livekit_jwt(api_key, api_secret, "streamer", "room-4k120", true);
        let sub_tok = test_sign_livekit_jwt(api_key, api_secret, "viewer", "room-4k120", false);

        let (sub_room, mut sub_events) = Room::connect(&ws_url, &sub_tok, RoomOptions::default())
            .await
            .expect("viewer connects to livekit");
        let (pub_room, _pub_events) = Room::connect(&ws_url, &pub_tok, RoomOptions::default())
            .await
            .expect("streamer connects to livekit");

        let send = ScreenSend {
            choice: screen_quality::Choice { size: 2160, fps: share_fps },
            motion: true,
            fps_picked: true,
        };
        let video_source = NativeVideoSource::new(screen_video_resolution(send.choice), true);
        let hw_caps = tokio::task::spawn_blocking(probe_hardware_video_encoders)
            .await
            .unwrap();
        let published = publish_screen_track_with_fallback(
            &pub_room,
            &video_source,
            send,
            ScreenHwPlan::Layers,
            false,
            hw_caps,
        )
        .await
        .expect("publish 4K 120 fps screen share");

        eprintln!(
            "[e2e-4k120] published codec={} hw={} layers={:?}",
            published.codec,
            published.using_hw,
            published.layers.iter().map(|l| (l.height, l.fps, l.kbps)).collect::<Vec<_>>()
        );
        if hw_caps.has_hw_h264 {
            assert!(published.using_hw, "must use real hardware H.264 encoder when GPU supports it");
            assert_eq!(published.layers.last().map(|l| (l.height, l.fps, l.kbps)), Some((2160, share_fps, if share_fps > 60 { 24_000 } else { 16_000 })));
        }

        // Pre-build a 24-frame ring of distinct 3840x2160 I420 buffers so capture never mutates an
        // in-flight frame buffer while WebRTC encodes it asynchronously and keeps crisp 120 fps pacing.
        let stop_feed = Arc::new(AtomicBool::new(false));
        let stop_feed_bg = stop_feed.clone();
        let feed_source = video_source.clone();
        let feed_task = std::thread::spawn(move || {
            const RING: usize = 8;
            let ring: Vec<I420Buffer> = (0..RING)
                .map(|i| {
                    let mut buf = I420Buffer::new(3840, 2160);
                    let (sy, _su, _sv) = buf.strides();
                    let (y, u, v) = buf.data_mut();
                    let fill_y = if i % 2 == 0 { 36u8 } else { 44u8 };
                    y.fill(fill_y);
                    let band_row = (i * 80) % 2000;
                    for row in band_row..(band_row + 120).min(2160) {
                        let off = row * sy as usize;
                        y[off..off + 3840].fill(224);
                    }
                    u.fill(140);
                    v.fill(120);
                    buf
                })
                .collect();
            let started = Instant::now();
            let interval = Duration::from_micros(1_000_000 / u64::from(share_fps));
            let mut frame_no: u64 = 0;
            while !stop_feed_bg.load(std::sync::atomic::Ordering::Relaxed) {
                let buf = &ring[(frame_no as usize) % RING];
                let vf = VideoFrame {
                    rotation: VideoRotation::VideoRotation0,
                    timestamp_us: (frame_no as i64) * 1_000_000 / i64::from(share_fps),
                    buffer: buf,
                    frame_metadata: None,
                };
                feed_source.capture_frame(&vf);
                frame_no += 1;
                let target = started + interval * (frame_no as u32);
                if let Some(wait) = target.checked_duration_since(Instant::now()) {
                    std::thread::sleep(wait);
                }
            }
            frame_no
        });

        // Wait for remote subscriber to receive the published 4K screen share track and decode live frames.
        let remote_video = tokio::time::timeout(Duration::from_secs(12), async {
            while let Some(ev) = sub_events.recv().await {
                if let RoomEvent::TrackSubscribed {
                    track: RemoteTrack::Video(video_track),
                    publication,
                    ..
                } = ev
                {
                    if publication.source() == TrackSource::Screenshare {
                        publication.set_video_quality(VideoQuality::High);
                        return video_track;
                    }
                }
            }
            panic!("LiveKit event stream ended before receiving 4K screen share");
        })
        .await
        .expect("viewer subscribes to 4K 120 fps screen track");

        let mut rx_stream = NativeVideoStream::new(remote_video.rtc_track());
        let mut received_frames = 0u32;
        let mut high_res_frames = 0u32;
        let mut max_w = 0u32;
        let mut max_h = 0u32;
        let mut first_4k_at: Option<Instant> = None;
        let mut frames_at_4k_start = 0u32;
        let rx_start = Instant::now();
        let rx_deadline = rx_start + Duration::from_secs(share_seconds.unwrap_or(12).into());
        let mut by_second: Vec<u32> = Vec::new();
        while Instant::now() < rx_deadline {
            let rem = rx_deadline.saturating_duration_since(Instant::now());
            match tokio::time::timeout(rem.min(Duration::from_secs(2)), rx_stream.next()).await {
                Ok(Some(frame)) => {
                    received_frames += 1;
                    let fw = frame.buffer.width();
                    let fh = frame.buffer.height();
                    if fh > max_h {
                        eprintln!(
                            "[e2e-4k120] +{:.2}s rx resolution stepped up to {}x{} (frame #{})",
                            rx_start.elapsed().as_secs_f64(),
                            fw,
                            fh,
                            received_frames
                        );
                    }
                    max_w = max_w.max(fw);
                    max_h = max_h.max(fh);
                    if fh >= 2160 {
                        high_res_frames += 1;
                        let second = rx_start.elapsed().as_secs() as usize;
                        by_second.resize(by_second.len().max(second + 1), 0);
                        by_second[second] += 1;
                        if first_4k_at.is_none() {
                            first_4k_at = Some(Instant::now());
                            frames_at_4k_start = received_frames;
                        }
                        if share_seconds.is_none() && high_res_frames >= 60 {
                            break;
                        }
                    }
                }
                // While measuring, a silence counts as zero images, and what comes after it still counts.
                Err(_) if share_seconds.is_some() => continue,
                _ => break,
            }
        }
        let elapsed_s = rx_start.elapsed().as_secs_f64().max(0.001);
        let fourk_fps = first_4k_at.map(|t| {
            let dt = t.elapsed().as_secs_f64().max(0.001);
            (received_frames.saturating_sub(frames_at_4k_start)) as f64 / dt
        });
        if let Ok(stats) = remote_video.get_stats().await {
            for s in &stats {
                if let livekit::webrtc::stats::RtcStats::InboundRtp(inb) = s {
                    eprintln!(
                        "[e2e-4k120] inbound {}x{} fps={:.1} rx={} dec={} drop={} key={} pli={} nack={} dec_impl={:?} bytes={}",
                        inb.inbound.frame_width,
                        inb.inbound.frame_height,
                        inb.inbound.frames_per_second,
                        inb.inbound.frames_received,
                        inb.inbound.frames_decoded,
                        inb.inbound.frames_dropped,
                        inb.inbound.key_frames_decoded,
                        inb.inbound.pli_count,
                        inb.inbound.nack_count,
                        inb.inbound.decoder_implementation,
                        inb.inbound.bytes_received,
                    );
                }
            }
        }
        let mut encoded_4k_frames = 0u32;
        let mut active_outbound_rids = Vec::new();
        if let Some(LocalTrack::Video(local_video)) = published.track.track() {
            if let Ok(stats) = local_video.get_stats().await {
                for s in &stats {
                    if let livekit::webrtc::stats::RtcStats::OutboundRtp(out) = s {
                        if out.outbound.frames_encoded > 0 {
                            active_outbound_rids.push((
                                out.outbound.rid.clone(),
                                out.outbound.frame_width,
                                out.outbound.frame_height,
                                out.outbound.frames_encoded,
                            ));
                        }
                        if out.outbound.frame_height >= 2160 {
                            encoded_4k_frames = encoded_4k_frames.max(out.outbound.frames_encoded);
                        }
                        eprintln!(
                            "[e2e-4k120] outbound rid={:?} {}x{} fps={:.1} encoded={} lim={:?} enc={} bytes={}",
                            out.outbound.rid,
                            out.outbound.frame_width,
                            out.outbound.frame_height,
                            out.outbound.frames_per_second,
                            out.outbound.frames_encoded,
                            out.outbound.quality_limitation_reason,
                            out.outbound.encoder_implementation,
                            out.sent.bytes_sent,
                        );
                    }
                }
            }
        }

        stop_feed.store(true, std::sync::atomic::Ordering::Relaxed);
        let fed_frames = feed_task.join().unwrap_or(0);
        eprintln!(
            "[e2e-4k120] fed={fed_frames} 4K frames in {:.2}s ({:.1} fps), subscriber decoded={received_frames} frames ({high_res_frames} at 4K, 4K rx fps={:?}), max_received={}x{}",
            elapsed_s,
            fed_frames as f64 / elapsed_s,
            fourk_fps.map(|f| (f * 10.0).round() / 10.0),
            max_w,
            max_h
        );

        // Five seconds to settle, and the last one is cut short.
        let settled = by_second.get(5..by_second.len().saturating_sub(1)).unwrap_or_default();
        let settled_fps = settled.iter().sum::<u32>() as f64 / settled.len().max(1) as f64;
        eprintln!("[e2e-4k120] 4K images received each second={by_second:?}, settled={settled_fps:.1} fps");

        let _ = pub_room.close().await;
        let _ = sub_room.close().await;

        assert!(received_frames >= 20, "subscriber must decode sustained real frames from 4K 120 fps share, got {received_frames}");
        if let (Some(min), Some(_)) = (share_min_fps, share_seconds) {
            assert!(settled_fps >= f64::from(min), "the viewer must receive {min} fps in 4K, got {settled_fps:.1}");
        }
        if published.using_hw {
            assert_eq!(
                (max_w, max_h),
                (3840, 2160),
                "hardware 4K 120 fps share must deliver real 3840x2160 frames to remote subscriber, got {max_w}x{max_h} (outbound={active_outbound_rids:?})"
            );
            assert!(
                high_res_frames >= 15,
                "subscriber must decode sustained 4K (3840x2160) frames over real LiveKit SFU, got {high_res_frames}"
            );
            assert!(
                encoded_4k_frames >= 15,
                "outbound hardware encoder must encode sustained 4K frames, got {encoded_4k_frames}"
            );
            assert!(
                active_outbound_rids.len() >= 3,
                "hardware 4K 120 fps simulcast must encode all 3 layers (360p/720p/2160p), got {active_outbound_rids:?}"
            );
        } else {
            assert!(max_w >= 640 && max_h >= 360, "decoded frame dimensions must be valid, got {max_w}x{max_h}");
        }
    }

    #[test]
    fn hardware_h264_encoders_guard_4k_120fps_level_vram_and_simulcast_isolation() {
        let vaapi_cpp = include_str!("../../../../patches/webrtc-sys/src/vaapi/vaapi_h264_encoder_wrapper.cpp");
        assert!(
            !vaapi_cpp.contains("static int PicOrderCntMsb_ref"),
            "VAAPI POC state must live per VA264Context, never in process-global statics shared across simulcast layers"
        );
        assert!(
            vaapi_cpp.contains("RequiredH264LevelIdc"),
            "VAAPI sequence header must compute H.264 level_idc dynamically for 4K 120 fps (Level 6.0)"
        );
        assert!(
            vaapi_cpp.contains("SRC_SURFACE_NUM") && vaapi_cpp.contains("REF_SURFACE_NUM") && vaapi_cpp.contains("CODED_BUF_NUM"),
            "VAAPI must bound source/ref/coded GPU surfaces so 4K simulcast does not thrash 512 MB iGPU VRAM"
        );
        assert!(
            vaapi_cpp.contains("libyuv::I420ToNV12"),
            "VAAPI upload must use SIMD stride-aware libyuv conversion instead of byte-by-byte GPU writes"
        );
        let nvenc_cpp = include_str!("../../../../patches/webrtc-sys/src/nvidia/h264_encoder_impl.cpp");
        assert!(
            nvenc_cpp.contains("NV_ENC_LEVEL_AUTOSELECT"),
            "NVENC H.264 must use NV_ENC_LEVEL_AUTOSELECT so 4K 60/120 fps is never rejected by an SDP Level 3.1/5.1 cap"
        );
    }
}
