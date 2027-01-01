#pragma once

#if defined(_WIN32)

#include <cstdint>
#include <optional>
#include <vector>

#include "api/video/color_space.h"
#include "api/video_codecs/video_decoder.h"
#include "common_video/h264/h264_bitstream_parser.h"
#include "common_video/include/video_frame_buffer_pool.h"
#include "mf_common.h"

namespace webrtc {

class MfH264DecoderImpl final : public VideoDecoder {
 public:
  MfH264DecoderImpl();
  ~MfH264DecoderImpl() override;

  bool Configure(const Settings& settings) override;
  int32_t Decode(const EncodedImage& input_image,
                 bool missing_frames,
                 int64_t render_time_ms) override;
  int32_t RegisterDecodeCompleteCallback(
      DecodedImageCallback* callback) override;
  int32_t Release() override;
  DecoderInfo GetDecoderInfo() const override;

#ifdef LIVEKIT_TEST
  // Puts `mft` in the place of the card's own decoder.
  void UseCardForTest(livekit_ffi::MfComPtr<IMFTransform> mft);
#endif

 private:
  int32_t DecodeInternal(const EncodedImage& input_image, bool allow_sw_retry);
  bool ConfigureInternal(const Settings& settings, bool software_only);
  bool ContainedConfigure(const Settings& settings, bool software_only);
  int32_t FallbackToSoftwareOrError(const char* reason);
  bool NegotiateOutputType();
  bool EnsureStagingTexture(uint32_t width, uint32_t height, DXGI_FORMAT fmt);
  int32_t DrainOutputs(const std::optional<ColorSpace>& color_space,
                       std::optional<int> qp,
                       uint32_t fallback_rtp_ts,
                       bool wait_for_one);
  bool EmitDecodedSample(IMFSample* sample,
                         const std::optional<ColorSpace>& color_space,
                         std::optional<int> qp,
                         uint32_t fallback_rtp_ts);

  DecodedImageCallback* callback_ = nullptr;
  H264BitstreamParser h264_bitstream_parser_;
  VideoFrameBufferPool buffer_pool_;

  livekit_ffi::MfDxgiDevice dxgi_;
  livekit_ffi::ActivatedMft mft_;
  livekit_ffi::MfComPtr<livekit_ffi::MfAsyncEventQueue> event_queue_;
  bool is_async_ = false;
  bool configured_ = false;
  bool has_seen_keyframe_ = false;
  bool using_sw_fallback_ = false;
  Settings saved_settings_;
  int consecutive_timeouts_ = 0;
  int inputs_since_last_output_ = 0;
  int64_t first_unanswered_input_ms_ = 0;
  int failed_emits_ = 0;
  int consecutive_sw_resets_ = 0;
  DWORD input_stream_id_ = 0;
  DWORD output_stream_id_ = 0;
  bool mft_provides_output_samples_ = false;
  DWORD output_buffer_size_ = 0;

  uint32_t coded_width_ = 0;
  uint32_t coded_height_ = 0;
  uint32_t crop_x_ = 0;
  uint32_t crop_y_ = 0;
  uint32_t visible_width_ = 0;
  uint32_t visible_height_ = 0;
  int32_t default_stride_ = 0;

  // Reusable D3D11 staging readback texture for IMFDXGIBuffer NV12 frames.
  livekit_ffi::MfComPtr<ID3D11Texture2D> staging_readback_;
  uint32_t staging_w_ = 0;
  uint32_t staging_h_ = 0;
  DXGI_FORMAT staging_fmt_ = DXGI_FORMAT_UNKNOWN;
  livekit_ffi::MfComPtr<IMFMediaBuffer> output_buf_;
};

}  // namespace webrtc

#endif  // defined(_WIN32)
