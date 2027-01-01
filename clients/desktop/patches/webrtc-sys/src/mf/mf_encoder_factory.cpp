#if defined(_WIN32)

#include "mf_encoder_factory.h"

#include <cstdlib>
#include <mutex>
#include <string>

#include "absl/strings/match.h"
#include "media/base/media_constants.h"
#include "mf_common.h"
#include "mf_h264_encoder_impl.h"
#include "modules/video_coding/codecs/h264/include/h264.h"
#include "rtc_base/logging.h"

namespace webrtc {

namespace {

constexpr char kDisableMfHwEncEnv[] = "LK_DISABLE_MF_HW_ENC";

struct MfEncoderProbeResult {
  bool h264_supported = false;
  std::string h264_name;
};

const MfEncoderProbeResult& CachedMfEncoderProbe() {
  static const MfEncoderProbeResult probe = [] {
    MfEncoderProbeResult res;
    if (std::getenv(kDisableMfHwEncEnv) != nullptr) {
      RTC_LOG(LS_INFO) << "Windows MediaFoundation HW encoder disabled via "
                       << kDisableMfHwEncEnv;
      return res;
    }
    MFT_REGISTER_TYPE_INFO out_info = {MFMediaType_Video, MFVideoFormat_H264};
    res.h264_supported = livekit_ffi::ContainDriver(
        "probe", false, [&] {
          return livekit_ffi::ProbeHardwareMft(
              MFT_CATEGORY_VIDEO_ENCODER, nullptr, &out_info, &res.h264_name);
        });
    if (res.h264_supported) {
      RTC_LOG(LS_INFO) << "Windows MediaFoundation HW H264 encoder available: "
                       << res.h264_name;
    } else {
      RTC_LOG(LS_INFO)
          << "Windows MediaFoundation HW H264 encoder unavailable.";
    }
    return res;
  }();
  return probe;
}

}  // namespace

MfVideoEncoderFactory::MfVideoEncoderFactory() {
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

bool MfVideoEncoderFactory::IsSupported() {
  return CachedMfEncoderProbe().h264_supported;
}

std::vector<SdpVideoFormat> MfVideoEncoderFactory::GetSupportedFormats() const {
  return supported_formats_;
}

std::vector<SdpVideoFormat> MfVideoEncoderFactory::GetImplementations() const {
  return supported_formats_;
}

std::unique_ptr<VideoEncoder> MfVideoEncoderFactory::Create(
    const Environment& env,
    const SdpVideoFormat& format) {
  if (!IsSupported() || !absl::EqualsIgnoreCase(format.name, kH264CodecName)) {
    return nullptr;
  }
  for (const auto& supported : supported_formats_) {
    if (format.IsSameCodec(supported)) {
      return std::make_unique<MfH264EncoderImpl>(env, format);
    }
  }
  // Relax profile/level match if an SDP requests an H.264 variant we can still encode.
  return std::make_unique<MfH264EncoderImpl>(env, format);
}

}  // namespace webrtc

#endif  // defined(_WIN32)
