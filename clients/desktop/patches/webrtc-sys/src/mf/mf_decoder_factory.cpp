#if defined(_WIN32)

#include "mf_decoder_factory.h"

#include <string>

#include "absl/strings/match.h"
#include "media/base/media_constants.h"
#include "mf_common.h"
#include "mf_h264_decoder_impl.h"
#include "modules/video_coding/codecs/h264/include/h264.h"
#include "rtc_base/logging.h"

namespace webrtc {

namespace {

constexpr char kDisableMfHwDecEnv[] = "LK_DISABLE_MF_HW_DEC";

struct MfDecoderProbeResult {
  bool h264_supported = false;
  std::string h264_name;
};

const MfDecoderProbeResult& CachedMfDecoderProbe() {
  static const MfDecoderProbeResult probe = [] {
    MfDecoderProbeResult res;
    // Asked of Windows: std::getenv does not see what Rust set after the start.
    if (GetEnvironmentVariableA(kDisableMfHwDecEnv, nullptr, 0) != 0) {
      RTC_LOG(LS_INFO) << "Windows MediaFoundation HW decoder disabled via "
                       << kDisableMfHwDecEnv;
      return res;
    }
    res.h264_supported = livekit_ffi::ContainDriver(
        "probe", false, [&] {
          return livekit_ffi::ProbeHardwareH264Decoder(&res.h264_name);
        });
    if (res.h264_supported) {
      RTC_LOG(LS_INFO) << "Windows MediaFoundation HW H264 decoder available: "
                       << res.h264_name;
    } else {
      RTC_LOG(LS_INFO)
          << "Windows MediaFoundation HW H264 decoder unavailable.";
    }
    return res;
  }();
  return probe;
}

}  // namespace

MfVideoDecoderFactory::MfVideoDecoderFactory() {
  if (!IsSupported()) {
    return;
  }
  supported_formats_.push_back(CreateH264Format(
      H264Profile::kProfileConstrainedBaseline, H264Level::kLevel5_1, "1"));
  supported_formats_.push_back(CreateH264Format(
      H264Profile::kProfileBaseline, H264Level::kLevel5_1, "1"));
  supported_formats_.push_back(CreateH264Format(
      H264Profile::kProfileMain, H264Level::kLevel5_1, "1"));
  supported_formats_.push_back(CreateH264Format(
      H264Profile::kProfileHigh, H264Level::kLevel5_1, "1"));
}

bool MfVideoDecoderFactory::IsSupported() {
  return CachedMfDecoderProbe().h264_supported;
}

std::vector<SdpVideoFormat> MfVideoDecoderFactory::GetSupportedFormats() const {
  return supported_formats_;
}

std::unique_ptr<VideoDecoder> MfVideoDecoderFactory::Create(
    const Environment& env,
    const SdpVideoFormat& format) {
  (void)env;
  if (!IsSupported() || !absl::EqualsIgnoreCase(format.name, kH264CodecName)) {
    return nullptr;
  }
  return std::make_unique<MfH264DecoderImpl>();
}

}  // namespace webrtc

#endif  // defined(_WIN32)
