//! The picture of a call: the screen one shares, the camera, and what comes from the others.

mod aac;
mod awake;
mod away;
mod blur;
mod camera;
mod clip;
mod desktop_capture;
#[cfg(target_os = "windows")]
mod duplication;
mod games;
mod mjpeg;
mod mp4;
mod pace;
mod picture;
#[cfg(target_os = "linux")]
mod pipewire_pods;
mod pixels;
mod remote;
mod screen;
mod stats;
mod targets;
mod webm;
#[cfg(target_os = "linux")]
mod wayland;

pub use blur::apply_radial_bg_blur_i420;
pub use camera::{
    CameraDevice, CameraHandle, cam_resolution, camera_preview_bgra, list_cameras,
    start_camera_capture,
};
#[cfg(any(test, debug_assertions))]
pub use clip::made_up;
pub use clip::{
    CLIP_KEYFRAME_INTERVAL_MS, CutClip, CutError, DEFAULT_CLIP_MS, EncodedCodec, HAS_PICTURE,
    HIGH_RAM_BUDGET_BYTES, Held, KEPT_MS, LONGEST_MS, LOW_RAM_BUDGET_BYTES, LOW_RAM_KEPT_MS,
    LOW_RAM_LONGEST_MS, MAX_CLIP_BYTES, MemoryTier, OWN, SHORTEST_MS, TrackTapGuard, VideoClips,
    host_memory_tier, memory_tier_for_bytes,
};
pub use games::looks_like_game;
pub use mjpeg::inject_mjpeg_dht_if_missing;
pub use pace::{FrameTimer, median_and_p95};
#[cfg(any(test, feature = "test-support"))]
pub use picture::STREAM_PICTURES;
pub use picture::{DecodedVideoFrame, bgra_to_render_image, record_stream_picture, whole_picture};
pub use pixels::{
    bgra_to_i420_strided, fit_aspect_even, flip_rgba_horizontal_in_place, i420_to_bgra,
    nv12_to_i420, rgba_to_i420, rgba_to_i420_strided, scale_argb_into, yuyv_to_i420,
};
pub use remote::spawn_remote_video_consumer;
pub use screen::{
    SHARP_HEIGHT, SHARP_WIDTH, SMOOTH_HEIGHT, SMOOTH_WIDTH, ScreenShareHandle,
    screen_video_resolution, start_screen_capture,
};
pub use stats::{
    CaptureGate, PREVIEW_MODE_ACTIVE, PREVIEW_MODE_BACKGROUND, PREVIEW_MODE_OFF, VideoStats,
    encode_i420_preview_jpeg,
};
pub use targets::{
    CaptureTarget, is_wayland_session, list_capture_targets, max_monitor_pixel_height,
    target_pixel_height,
};
#[cfg(target_os = "linux")]
pub use wayland::{WaylandPortalSession, open_wayland_screencast_portal};
