#pragma once

#if defined(_WIN32)

#include <memory>
#include <vector>

#include "api/video_codecs/sdp_video_format.h"
#include "api/video_codecs/video_encoder.h"
#include "api/video_codecs/video_encoder_factory.h"

namespace webrtc {

class MfVideoEncoderFactory final : public VideoEncoderFactory {
 public:
  MfVideoEncoderFactory();
  ~MfVideoEncoderFactory() override = default;

  static bool IsSupported();

  std::vector<SdpVideoFormat> GetSupportedFormats() const override;
  std::vector<SdpVideoFormat> GetImplementations() const override;
  std::unique_ptr<VideoEncoder> Create(const Environment& env,
                                       const SdpVideoFormat& format) override;

 private:
  std::vector<SdpVideoFormat> supported_formats_;
};

}  // namespace webrtc

#endif  // defined(_WIN32)
