#pragma once

#if defined(_WIN32)

#include <memory>
#include <vector>

#include "api/video_codecs/sdp_video_format.h"
#include "api/video_codecs/video_decoder.h"
#include "api/video_codecs/video_decoder_factory.h"

namespace webrtc {

class MfVideoDecoderFactory final : public VideoDecoderFactory {
 public:
  MfVideoDecoderFactory();
  ~MfVideoDecoderFactory() override = default;

  static bool IsSupported();

  std::vector<SdpVideoFormat> GetSupportedFormats() const override;
  std::unique_ptr<VideoDecoder> Create(const Environment& env,
                                       const SdpVideoFormat& format) override;

 private:
  std::vector<SdpVideoFormat> supported_formats_;
};

}  // namespace webrtc

#endif  // defined(_WIN32)
