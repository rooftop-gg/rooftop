#pragma once

#include <cstdint>
#include <memory>

#include "api/video_codecs/video_encoder.h"
#include "rust/cxx.h"

namespace livekit_ffi {

// Rooftop: an encoder that gives its place on the graphics card back while it has nothing to encode, and
// takes one again with its next picture.
//
// A share or a camera that stops leaves the room, but libwebrtc keeps its encoder open until the call ends
// (its m-section stays, in case it sends again). An NVIDIA card has eight places for all applications: after
// four shares in one call, it refused every other one. Encoders of the processor are left alone.
std::unique_ptr<webrtc::VideoEncoder> MakeRestingEncoder(
    std::unique_ptr<webrtc::VideoEncoder> encoder);

// Puts to rest those that have had no picture for `idle_ms`, but not `except`.
void RestIdleEncoders(const webrtc::VideoEncoder* except, int64_t idle_ms);

// Longer than the gap between two pictures of a share that hardly moves.
inline constexpr int64_t kEncoderIdleMs = 3000;

#ifdef LIVEKIT_TEST
// One encoder has a picture, then all idle ones rest, then it has another. Returns the times it was opened,
// the times it was closed before the end, the pictures it was given, the bitrate it had for the last one,
// whether what it encoded still reached who asked, and the sizes asked as whole pictures.
rust::Vec<int32_t> resting_encoder_for_test(bool on_the_card, int32_t idle_ms);
// The times an encoder the card refused was put to rest: it holds no place.
int32_t refused_encoder_for_test();
#endif

}  // namespace livekit_ffi
