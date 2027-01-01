// Copyright 2025 LiveKit, Inc.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

use std::sync::Arc;

use cxx::UniquePtr;

use crate::{impl_thread_safety, video_frame::ffi::VideoFrame};

#[cxx::bridge(namespace = "livekit_ffi")]
pub mod ffi {
    #[repr(i32)]
    pub enum ContentHint {
        None,
        Fluid,
        Detailed,
        Text,
    }

    #[derive(Debug)]
    pub struct VideoTrackSourceConstraints {
        pub has_min_fps: bool,
        pub min_fps: f64,
        pub has_max_fps: bool,
        pub max_fps: f64,
    }

    #[derive(Debug)]
    pub struct VideoResolution {
        pub width: u32,
        pub height: u32,
    }

    #[derive(Debug)]
    pub struct FrameMetadata {
        pub has_packet_trailer: bool,
        pub user_timestamp: u64,
        pub frame_id: u32,
        pub user_data: Vec<u8>,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    #[repr(i32)]
    pub enum EncodedVideoCodec {
        H264,
        H265,
        VP8,
        VP9,
        AV1,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    #[repr(i32)]
    pub enum EncodedFrameType {
        Key,
        Delta,
    }

    #[derive(Debug)]
    pub struct EncodedVideoFrameData {
        pub codec: EncodedVideoCodec,
        pub frame_type: EncodedFrameType,
        pub timestamp_us: i64,
    }

    #[derive(Debug)]
    pub struct EncodedRateControlRequest {
        pub has_request: bool,
        pub target_bitrate_bps: u64,
        pub framerate_fps: f64,
    }

    extern "C++" {
        include!("livekit/video_frame.h");
        include!("livekit/media_stream_track.h");

        type VideoFrame = crate::video_frame::ffi::VideoFrame;
        type MediaStreamTrack = crate::media_stream_track::ffi::MediaStreamTrack;
    }

    extern "C++" {
        include!("livekit/packet_trailer.h");
        include!("livekit/video_track.h");

        type PacketTrailerHandler = crate::packet_trailer::ffi::PacketTrailerHandler;
    }

    unsafe extern "C++" {

        type VideoTrack;
        type NativeVideoSink;
        type VideoTrackSource;

        fn add_sink(self: &VideoTrack, sink: &SharedPtr<NativeVideoSink>);
        fn remove_sink(self: &VideoTrack, sink: &SharedPtr<NativeVideoSink>);
        fn set_should_receive(self: &VideoTrack, should_receive: bool);
        fn should_receive(self: &VideoTrack) -> bool;
        fn content_hint(self: &VideoTrack) -> ContentHint;
        fn set_content_hint(self: &VideoTrack, hint: ContentHint);
        fn new_native_video_sink(observer: Box<VideoSinkWrapper>) -> SharedPtr<NativeVideoSink>;

        fn video_resolution(self: &VideoTrackSource) -> VideoResolution;
        fn on_captured_frame(
            self: &VideoTrackSource,
            frame: &UniquePtr<VideoFrame>,
            frame_metadata: &FrameMetadata,
        ) -> bool;
        fn capture_encoded_frame(
            self: &VideoTrackSource,
            width: i32,
            height: i32,
            frame: &EncodedVideoFrameData,
            payload: &[u8],
            frame_metadata: &FrameMetadata,
        ) -> bool;
        fn take_keyframe_request(self: &VideoTrackSource) -> bool;
        fn take_rate_control_request(self: &VideoTrackSource) -> EncodedRateControlRequest;
        fn set_packet_trailer_handler(
            self: &VideoTrackSource,
            handler: SharedPtr<PacketTrailerHandler>,
        );
        fn new_video_track_source(
            resolution: &VideoResolution,
            is_screencast: bool,
        ) -> SharedPtr<VideoTrackSource>;
        fn video_to_media(track: SharedPtr<VideoTrack>) -> SharedPtr<MediaStreamTrack>;
        unsafe fn media_to_video(track: SharedPtr<MediaStreamTrack>) -> SharedPtr<VideoTrack>;
        fn _shared_video_track() -> SharedPtr<VideoTrack>;
    }

    extern "Rust" {
        type VideoSinkWrapper;

        fn on_frame(self: &VideoSinkWrapper, frame: UniquePtr<VideoFrame>);
        fn on_discarded_frame(self: &VideoSinkWrapper);
        fn on_constraints_changed(
            self: &VideoSinkWrapper,
            constraints: VideoTrackSourceConstraints,
        );
    }
}

impl_thread_safety!(ffi::VideoTrack, Send + Sync);
impl_thread_safety!(ffi::NativeVideoSink, Send + Sync);
impl_thread_safety!(ffi::VideoTrackSource, Send + Sync);

pub trait VideoSink: Send {
    fn on_frame(&self, frame: UniquePtr<VideoFrame>);
    fn on_discarded_frame(&self);
    fn on_constraints_changed(&self, constraints: ffi::VideoTrackSourceConstraints);
}

pub struct VideoSinkWrapper {
    observer: Arc<dyn VideoSink>,
}

impl VideoSinkWrapper {
    pub fn new(observer: Arc<dyn VideoSink>) -> Self {
        Self { observer }
    }

    fn on_frame(&self, frame: UniquePtr<VideoFrame>) {
        self.observer.on_frame(frame);
    }

    fn on_discarded_frame(&self) {
        self.observer.on_discarded_frame();
    }

    fn on_constraints_changed(&self, constraints: ffi::VideoTrackSourceConstraints) {
        self.observer.on_constraints_changed(constraints);
    }
}

#[cfg(test)]
mod tests {
    #[cxx::bridge(namespace = "livekit_ffi")]
    pub mod ffi_tests {
        unsafe extern "C++" {
            include!("livekit/passthrough_video_encoder.h");

            fn passthrough_chain_guard_for_test(frames: &[u8]) -> Vec<u8>;

            include!("livekit/h264_e2ee.h");
            include!("livekit/resting_encoder.h");
            include!("livekit/keyframe_request.h");

            fn h264_for_e2ee_for_test(picture: &[u8], is_baseline: bool) -> Vec<u8>;
            fn resting_encoder_for_test(on_the_card: bool, idle_ms: i32) -> Vec<i32>;
            fn refused_encoder_for_test() -> i32;
            fn keyframe_request_for_test(ignored: i32, delay: i32, pictures: i32) -> Vec<i32>;

            include!("livekit/video_track.h");

            fn encoded_capture_order_for_test(threads: u32, frames_per_thread: u32) -> Vec<u64>;
        }
    }

    // Frame kinds and result bits, mirrored from passthrough_video_encoder.h.
    const KEY: u8 = 0;
    const DELTA: u8 = 1;
    const DROPPED: u8 = 2;
    const SENT: u8 = 1;
    const KEY_REQUESTED: u8 = 2;

    /// Delta frames after a frame dropped before the encoder are held, with a
    /// keyframe request, until the next keyframe restores the chain.
    #[test]
    fn passthrough_holds_deltas_after_gap() {
        let results = ffi_tests::passthrough_chain_guard_for_test(&[
            KEY, DELTA, DROPPED, DELTA, DELTA, KEY, DELTA,
        ]);
        assert_eq!(results, [SENT, SENT, KEY_REQUESTED, KEY_REQUESTED, SENT, SENT],);
    }

    /// Delta frames before the first keyframe cannot be decoded and are held.
    #[test]
    fn passthrough_waits_for_first_keyframe() {
        let results = ffi_tests::passthrough_chain_guard_for_test(&[DELTA, KEY, DELTA]);
        assert_eq!(results, [KEY_REQUESTED, SENT, SENT]);
    }

    /// Dec. 2026: friends of a player whose Intel chip encoded the share saw nothing. Quick Sync writes
    /// a short start code before the picture itself, the receiver puts back a long one, and what was
    /// signed with the picture is no longer the same.
    #[test]
    fn every_part_of_an_encoded_picture_starts_with_a_long_code() {
        let long = |picture: &[u8]| ffi_tests::h264_for_e2ee_for_test(picture, true);
        let quick_sync = [
            0, 0, 0, 1, 0x09, 0x30, 0, 0, 0, 1, 0x28, 0xce, 0x3c, 0x80, 0, 0, 0, 1, 0x06, 0x01, 0x07, 0, 0, 3, 2, 0x80,
            0, 0, 1, 0x21, 0x9a, 0x02, 0x3f,
        ];
        let sent = [
            0, 0, 0, 1, 0x09, 0x30, 0, 0, 0, 1, 0x28, 0xce, 0x3c, 0x80, 0, 0, 0, 1, 0x06, 0x01, 0x07, 0, 0, 3, 2, 0x80,
            0, 0, 0, 1, 0x21, 0x9a, 0x02, 0x3f,
        ];
        assert_eq!(long(&quick_sync), sent);
        assert_eq!(long(&sent), sent, "already long: left as it is");
        assert_eq!(long(&[0, 0, 1, 0x67, 9, 0, 0, 1, 0x65]), [0, 0, 0, 1, 0x67, 9, 0, 0, 0, 1, 0x65]);
        assert_eq!(long(&[0x65, 0, 0]), [0x65, 0, 0], "no code: nothing is lost");
        assert!(long(&[]).is_empty());
    }

    /// Then they saw it after up to 13 s, at random: in a whole picture from Quick Sync, the number of its
    /// parameters fell in the encrypted part, and the browser threw the picture away.
    #[test]
    fn a_whole_picture_says_its_parameters_in_its_first_byte() {
        let sent = |picture: &[u8]| ffi_tests::h264_for_e2ee_for_test(picture, true);
        // 1 0001000 | 1 0000000 0100.. becomes 1 011 1 000 | 0000 0100..: the « 1 » after the type is the number.
        assert_eq!(sent(&[0, 0, 1, 0x25, 0x88, 0x80, 0x4f, 0xff, 0xdc]), [0, 0, 0, 1, 0x25, 0xb8, 0x04, 0xff, 0xfd, 0xc0]);
        // The end moves to the byte before when it fits there.
        assert_eq!(sent(&[0, 0, 1, 0x65, 0x88, 0x84, 0x10]), [0, 0, 0, 1, 0x65, 0xb8, 0x41]);
        // Protected zeros: taken out before the bits move, put back where they are needed after.
        assert_eq!(
            sent(&[0, 0, 1, 0x65, 0x88, 0x80, 0, 0, 3, 1, 0x80]),
            [0, 0, 0, 1, 0x65, 0xb8, 0, 0, 3, 0, 0x18],
        );
        // Another profile, a picture that follows another, and one already short stay as they are.
        assert_eq!(
            ffi_tests::h264_for_e2ee_for_test(&[0, 0, 1, 0x65, 0x88, 0x84, 0x10], false),
            [0, 0, 0, 1, 0x65, 0x88, 0x84, 0x10],
        );
        assert_eq!(sent(&[0, 0, 1, 0x41, 0x88, 0x84]), [0, 0, 0, 1, 0x41, 0x88, 0x84]);
        assert_eq!(sent(&[0, 0, 1, 0x65, 0xb8, 0x41]), [0, 0, 0, 1, 0x65, 0xb8, 0x41]);
    }

    /// After four shares in one call, an NVIDIA card refused every other one: those that had stopped still held
    /// its eight places.
    #[test]
    fn an_idle_encoder_gives_its_place_back_and_takes_one_again() {
        // Opened, closed, pictures, kbps, pictures received, sizes asked whole: all of them on its return.
        assert_eq!(ffi_tests::resting_encoder_for_test(true, 0), [2, 1, 2, 500, 2, 2]);
        // Not for an encoder that was at work a moment ago, nor for one of the processor.
        assert_eq!(ffi_tests::resting_encoder_for_test(true, 60_000), [1, 0, 2, 500, 2, 0]);
        assert_eq!(ffi_tests::resting_encoder_for_test(false, 0), [1, 0, 2, 500, 2, 0]);
    }

    #[test]
    fn an_encoder_the_card_refused_is_not_put_to_rest() {
        assert_eq!(ffi_tests::refused_encoder_for_test(), 0);
    }

    /// Intel's encoder was let go without being told to stop, and stayed in memory for good.
    #[cfg(target_os = "windows")]
    #[test]
    fn a_closed_encoder_is_gone() {
        extern "C" {
            fn rooftop_closed_encoder_is_gone_for_test() -> bool;
        }
        // SAFETY: takes nothing and keeps nothing.
        assert!(unsafe { rooftop_closed_encoder_is_gone_for_test() });
    }

    /// Version 3967 was ended twice while it showed a share, by a C++ exception nothing caught (0xE06D7363).
    #[cfg(target_os = "windows")]
    #[test]
    fn a_driver_that_throws_ends_the_picture_not_the_app() {
        extern "C" {
            fn rooftop_throwing_driver_for_test() -> i32;
        }
        // SAFETY: takes nothing and keeps nothing.
        assert_eq!(unsafe { rooftop_throwing_driver_for_test() }, 15);
    }

    /// A whole picture asked of an encoder that takes three pictures to answer: told once, given once.
    #[test]
    fn a_whole_picture_is_asked_for_once_when_the_encoder_obeys() {
        assert_eq!(ffi_tests::keyframe_request_for_test(0, 0, 600), [10, 1, 0, 2]);
        assert_eq!(ffi_tests::keyframe_request_for_test(0, 3, 600), [10, 1, 0, 2]);
    }

    /// The encoder ignores the request without a word: whoever waits for it would see nothing until
    /// the next whole picture it makes by itself, 600 pictures later.
    #[test]
    fn a_whole_picture_ignored_by_the_encoder_is_asked_for_again() {
        assert_eq!(ffi_tests::keyframe_request_for_test(1, 3, 600), [29, 2, 0, 2]);
        assert_eq!(ffi_tests::keyframe_request_for_test(2, 3, 600), [48, 3, 0, 2]);
    }

    /// One that never listens is started again, once: its first picture is whole.
    #[test]
    fn an_encoder_that_never_gives_a_whole_picture_is_started_again() {
        assert_eq!(ffi_tests::keyframe_request_for_test(i32::MAX, 3, 600), [67, 3, 1, 2]);
    }

    /// Concurrent captures are numbered in the order they are delivered, so
    /// the pass-through encoder never sees a false gap.
    #[test]
    fn concurrent_encoded_captures_are_numbered_in_delivery_order() {
        let order = ffi_tests::encoded_capture_order_for_test(8, 500);
        assert_eq!(order, (0..4000).collect::<Vec<u64>>());
    }

    /// VAAPI/NVENC H.264 level_idc must scale with resolution and framerate up to 4K 120 fps (Level 6.0),
    /// never remaining pinned at Level 4.1 (1080p30) or Level 5.1 (4K30).
    #[test]
    fn required_h264_level_scales_through_4k_120fps() {
        unsafe extern "C" {
            fn rooftop_required_h264_level_idc(width: u32, height: u32, fps: u32) -> u8;
        }
        let lvl = |w, h, fps| unsafe { rooftop_required_h264_level_idc(w, h, fps) };
        assert_eq!(lvl(1280, 720, 30), 41);
        assert_eq!(lvl(1920, 1080, 30), 41);
        assert_eq!(lvl(1920, 1080, 60), 42);
        assert_eq!(lvl(1920, 1080, 120), 51);
        assert_eq!(lvl(2560, 1440, 60), 51);
        assert_eq!(lvl(2560, 1440, 120), 52);
        assert_eq!(lvl(3840, 2160, 30), 51);
        assert_eq!(lvl(3840, 2160, 60), 52);
        assert_eq!(lvl(3840, 2160, 120), 60, "4K 120 fps requires H.264 Level 6.0");
        assert_eq!(lvl(7680, 4320, 60), 62);
    }
}
