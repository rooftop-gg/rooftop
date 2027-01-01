#pragma once

#if defined(_WIN32)

#include <cstdint>
#include <deque>
#include <memory>
#include <vector>

#include "api/environment/environment.h"
#include "api/video/encoded_image.h"
#include "api/video_codecs/h264_profile_level_id.h"
#include "api/video_codecs/sdp_video_format.h"
#include "api/video_codecs/video_encoder.h"
#include "common_video/h264/h264_bitstream_parser.h"
#include "modules/video_coding/codecs/h264/include/h264.h"
#include "livekit/keyframe_request.h"
#include "mf_common.h"

namespace webrtc {

class MfH264EncoderImpl final : public VideoEncoder {
 public:
  MfH264EncoderImpl(const Environment& env, const SdpVideoFormat& format);
  ~MfH264EncoderImpl() override;

  int32_t InitEncode(const VideoCodec* codec_settings,
                     const Settings& settings) override;
  int32_t RegisterEncodeCompleteCallback(
      EncodedImageCallback* callback) override;
  int32_t Release() override;
  int32_t Encode(const VideoFrame& frame,
                 const std::vector<VideoFrameType>* frame_types) override;
  void SetRates(const RateControlParameters& parameters) override;
  EncoderInfo GetEncoderInfo() const override;

 private:
  int32_t InitEncodeInternal(const VideoCodec* codec_settings,
                             const Settings& settings);
  int32_t EncodeInternal(const VideoFrame& frame,
                         const std::vector<VideoFrameType>* frame_types);

  struct PendingFrameMeta {
    int64_t sample_time_100ns = 0;
    uint32_t rtp_timestamp = 0;
    int64_t ntp_time_ms = 0;
    int64_t capture_time_ms = 0;
    VideoRotation rotation = kVideoRotation_0;
    std::optional<ColorSpace> color_space;
  };

  // Tries every hardware encoder of the computer, on its own graphics card, until one starts.
  bool ConfigureMft(uint32_t width,
                    uint32_t height,
                    uint32_t fps,
                    uint32_t target_bps,
                    uint32_t max_bps);
  // Sets up the encoder in `mft_`. On failure, says where in `stage` and why in `error`.
  bool ConfigureActivatedMft(const LUID* adapter_luid,
                             uint32_t width,
                             uint32_t height,
                             uint32_t fps,
                             uint32_t target_bps,
                             uint32_t max_bps,
                             const char** stage,
                             HRESULT* error);
  // Gives back the encoder and its graphics card.
  void ReleaseMft();
  bool InitD3D11Surfaces(uint32_t width, uint32_t height);
  // Starts the encoder again, for it to begin with a whole picture.
  bool RestartMft();
  bool RenegotiateOutputType();
  bool BuildInputSample(const I420BufferInterface& i420,
                        int64_t sample_time_100ns,
                        int64_t sample_duration_100ns,
                        livekit_ffi::MfComPtr<IMFSample>* sample_out);
  int32_t DrainAvailableOutputs(bool wait_for_one, int wait_ms);
  int32_t EmitEncodedSample(IMFSample* sample);
  void CacheAndMaybePrependSpsPps(const uint8_t* data,
                                  size_t size,
                                  std::vector<uint8_t>* out,
                                  bool* is_keyframe);

  const Environment env_;
  SdpVideoFormat format_;
  H264Profile profile_ = H264Profile::kProfileConstrainedBaseline;
  H264PacketizationMode packetization_mode_ =
      H264PacketizationMode::NonInterleaved;

  VideoCodec codec_{};
  EncodedImage encoded_image_;
  EncodedImageCallback* callback_ = nullptr;
  H264BitstreamParser h264_bitstream_parser_;

  uint32_t width_ = 0;
  uint32_t height_ = 0;
  uint32_t max_fps_ = 30;
  uint32_t target_bps_ = 0;
  uint32_t max_bps_ = 0;
  bool sending_ = false;
  livekit_ffi::KeyframeRequest keyframe_request_;
  bool initialized_ = false;

  livekit_ffi::MfDxgiDevice dxgi_;
  livekit_ffi::ActivatedMft mft_;
  livekit_ffi::MfComPtr<ICodecAPI> codec_api_;
  livekit_ffi::MfComPtr<livekit_ffi::MfAsyncEventQueue> event_queue_;
  bool is_async_ = false;
  bool use_d3d11_input_ = false;
  DWORD input_stream_id_ = 0;
  DWORD output_stream_id_ = 0;
  bool mft_provides_output_samples_ = false;
  DWORD output_buffer_size_ = 0;

  // Reusable D3D11 staging + 8-slot GPU NV12 texture ring (zero per-frame alloc/sync stall).
  static constexpr size_t kTextureRingSize = 8;
  livekit_ffi::MfComPtr<ID3D11Texture2D> staging_nv12_;
  livekit_ffi::MfComPtr<ID3D11Texture2D> gpu_nv12_ring_[kTextureRingSize];
  size_t ring_index_ = 0;

  // Reusable 8-slot CPU NV12 buffer ring fallback when driver rejects D3D11 surfaces.
  livekit_ffi::MfComPtr<IMFMediaBuffer> cpu_input_ring_[kTextureRingSize];
  size_t cpu_ring_index_ = 0;
  livekit_ffi::MfComPtr<IMFMediaBuffer> output_buf_;

  int64_t next_sample_time_100ns_ = 0;
  std::deque<PendingFrameMeta> pending_meta_;
  std::vector<uint8_t> cached_sps_;
  bool is_baseline_ = false;
  std::vector<uint8_t> cached_pps_;
  std::vector<uint8_t> packet_scratch_;
  int consecutive_timeouts_ = 0;
};

}  // namespace webrtc

#endif  // defined(_WIN32)
