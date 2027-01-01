/*
 * Copyright 2025 LiveKit, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#pragma once

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "api/video_codecs/video_encoder.h"
#include "api/video_codecs/video_encoder_factory.h"

namespace livekit_ffi {
enum class VideoEncoderBackend : std::int32_t;

struct VideoEncoderBackendFactory {
  VideoEncoderBackend backend;
  std::unique_ptr<webrtc::VideoEncoderFactory> factory;
};

// Rooftop: one layer of a picture, as a hardware encoder is asked for it.
struct HardwareLayer {
  uint32_t width;
  uint32_t height;
  uint32_t fps;
  uint32_t kbps;
};

// Minimum H.264 Annex A level_idc (41=4.1 .. 62=6.2) that accommodates width x height @ fps.
uint8_t RequiredH264LevelIdc(uint32_t width, uint32_t height, uint32_t fps);

class VideoEncoderFactory : public webrtc::VideoEncoderFactory {
  class InternalFactory : public webrtc::VideoEncoderFactory {
   public:
    InternalFactory();

    std::vector<webrtc::SdpVideoFormat> GetSupportedFormats() const override;

    std::vector<webrtc::SdpVideoFormat> GetImplementations() const override;

    CodecSupport QueryCodecSupport(
        const webrtc::SdpVideoFormat& format,
        std::optional<std::string> scalability_mode) const override;

    std::unique_ptr<webrtc::VideoEncoder> Create(
        const webrtc::Environment& env, const webrtc::SdpVideoFormat& format) override;

    std::vector<std::string> BackendCodecs(VideoEncoderBackend backend) const;

    std::unique_ptr<webrtc::VideoEncoder> CreateHardware(
        const webrtc::Environment& env, const std::string& codec) const;

   private:
    std::vector<VideoEncoderBackendFactory> factories_;
  };

 public:
  VideoEncoderFactory();

  std::vector<webrtc::SdpVideoFormat> GetSupportedFormats() const override;

  std::vector<webrtc::SdpVideoFormat> GetImplementations() const override;

  CodecSupport QueryCodecSupport(
      const webrtc::SdpVideoFormat& format,
      std::optional<std::string> scalability_mode) const override;

  std::unique_ptr<webrtc::VideoEncoder> Create(
      const webrtc::Environment& env, const webrtc::SdpVideoFormat& format) override;

  // SDP codec names (VP8, VP9, AV1, H264, H265) that the given backend can
  // produce on this host. Auto is the union of every real encoder, which is
  // also the set Create() falls back to when a requested backend is missing.
  // PreEncoded lists the codecs the pass-through can forward.
  std::vector<std::string> BackendCodecs(VideoEncoderBackend backend) const;

  // Rooftop: opens for real one hardware encoder per layer, all at once, then
  // closes them. False as soon as one refuses.
  static bool HardwareOpens(const std::string& codec,
                            const HardwareLayer* layers,
                            size_t count);

 private:
  std::unique_ptr<InternalFactory> internal_factory_;
};
}  // namespace livekit_ffi
