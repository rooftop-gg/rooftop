#include "h264_encoder_impl.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <string>
#include <utility>

#include "i420_buffer_cuda.h"
#include "absl/strings/match.h"
#include "absl/types/optional.h"
#include "api/video/video_codec_constants.h"
#include "api/video_codecs/scalability_mode.h"
#include <common_video/h264/h264_common.h>
#include "common_video/libyuv/include/webrtc_libyuv.h"
#include "modules/video_coding/include/video_codec_interface.h"
#include "modules/video_coding/include/video_error_codes.h"
#include "modules/video_coding/svc/create_scalability_structure.h"
#include "modules/video_coding/utility/simulcast_rate_allocator.h"
#include "modules/video_coding/utility/simulcast_utility.h"
#include "rtc_base/checks.h"
#include "rtc_base/logging.h"
#include "rtc_base/time_utils.h"
#include "system_wrappers/include/metrics.h"
#include "third_party/libyuv/include/libyuv/convert.h"
#include "third_party/libyuv/include/libyuv/scale.h"

namespace webrtc {

// Used by histograms. Values of entries should not be changed.
// Pictures handed to NVENC before the oldest one is collected. Three keep the
// chip busy while the next capture uploads, and bound the added delay.
constexpr size_t kMaxFramesInFlight = 3;
// Pictures held in all, with those still waiting for their upload.
constexpr size_t kMaxFramesHeld = 4;

// The simulcast layers finish on their own threads, and WebRTC takes encoded
// pictures from one thread at a time.
std::mutex& DeliveryMutex() {
  static std::mutex mutex;
  return mutex;
}

struct NvencSpeed {
  GUID preset;
  bool single_pass;
};

// One NVENC chip encodes every simulcast layer, and often shares the card with a
// game. P4 with its two-pass rate control holds 1440p at 60 fps; beyond that it
// takes longer than the time between two pictures (RTX 3090 Ti, 4K: 11.8 ms,
// against 8.3 ms at 120 fps), so larger streams trade a little quality for speed.
NvencSpeed NvencSpeedFor(int width, int height, float fps) {
  const double pixels_per_second = static_cast<double>(width) * height * fps;
  if (pixels_per_second <= 2560.0 * 1440.0 * 60.0) {
    return {NV_ENC_PRESET_P4_GUID, false};
  }
  if (pixels_per_second <= 3840.0 * 2160.0 * 60.0) {
    return {NV_ENC_PRESET_P2_GUID, true};
  }
  return {NV_ENC_PRESET_P1_GUID, true};
}

enum H264EncoderImplEvent {
  kH264EncoderEventInit = 0,
  kH264EncoderEventError = 1,
  kH264EncoderEventMax = 16,
};


NV_ENC_LEVEL H264LevelToNvEncLevel(webrtc::H264Level level) {
  switch (level) {
    case H264Level::kLevel1_b:
      return NV_ENC_LEVEL_H264_1b;
    case H264Level::kLevel1:
      return NV_ENC_LEVEL_H264_1;
    case H264Level::kLevel1_1:
      return NV_ENC_LEVEL_H264_11;
    case H264Level::kLevel1_2:
      return NV_ENC_LEVEL_H264_12;
    case H264Level::kLevel1_3:
      return NV_ENC_LEVEL_H264_13;
    case H264Level::kLevel2:
      return NV_ENC_LEVEL_H264_2;
    case H264Level::kLevel2_1:
      return NV_ENC_LEVEL_H264_21;
    case H264Level::kLevel2_2:
      return NV_ENC_LEVEL_H264_22;
    case H264Level::kLevel3:
      return NV_ENC_LEVEL_H264_3;
    case H264Level::kLevel3_1:
      return NV_ENC_LEVEL_H264_31;
    case H264Level::kLevel3_2:
      return NV_ENC_LEVEL_H264_32;
    case H264Level::kLevel4:
      return NV_ENC_LEVEL_H264_4;
    case H264Level::kLevel4_1:
      return NV_ENC_LEVEL_H264_41;
    case H264Level::kLevel4_2:
      return NV_ENC_LEVEL_H264_42;
    case H264Level::kLevel5:
      return NV_ENC_LEVEL_H264_5;
    case H264Level::kLevel5_1:
      return NV_ENC_LEVEL_H264_51;
    case H264Level::kLevel5_2:
      return NV_ENC_LEVEL_H264_52;
  }
  return NV_ENC_LEVEL_AUTOSELECT;  // Default value.
}


NvidiaH264EncoderImpl::NvidiaH264EncoderImpl(
    const webrtc::Environment& env,
    CUcontext context,
    CUmemorytype memory_type,
    NV_ENC_BUFFER_FORMAT nv_format,
    const SdpVideoFormat& format)
    : env_(env),
      encoder_(nullptr),
      cu_context_(context),
      cu_memory_type_(memory_type),
      cu_scaled_array_(nullptr),
      nv_format_(nv_format),
      packetization_mode_(
          H264EncoderSettings::Parse(format).packetization_mode),
      format_(format) {
  std::string hexString = format_.parameters.at("profile-level-id");
  std::optional<webrtc::H264ProfileLevelId> profile_level_id =
      webrtc::ParseH264ProfileLevelId(hexString.c_str());
  if (profile_level_id.has_value()) {
    profile_ = profile_level_id->profile;
    level_ = profile_level_id->level;
  }

  nv_enc_level_ = NV_ENC_LEVEL_AUTOSELECT;
  if (level_ != H264Level::kLevel1_b) {
    // Convert H264Level to NV_ENC_LEVEL.
    nv_enc_level_ = webrtc::H264LevelToNvEncLevel(level_);
  }

  RTC_CHECK_NE(cu_memory_type_, CU_MEMORYTYPE_HOST);
}

NvidiaH264EncoderImpl::~NvidiaH264EncoderImpl() {
  Release();
}

void NvidiaH264EncoderImpl::ReportInit() {
  if (has_reported_init_)
    return;
  RTC_HISTOGRAM_ENUMERATION("WebRTC.Video.H264EncoderImpl.Event",
                            kH264EncoderEventInit, kH264EncoderEventMax);
  has_reported_init_ = true;
}

void NvidiaH264EncoderImpl::ReportError() {
  if (has_reported_error_)
    return;
  RTC_HISTOGRAM_ENUMERATION("WebRTC.Video.H264EncoderImpl.Event",
                            kH264EncoderEventError, kH264EncoderEventMax);
  has_reported_error_ = true;
}

int32_t NvidiaH264EncoderImpl::InitEncode(
    const VideoCodec* inst,
    const VideoEncoder::Settings& settings) {
  if (!inst || inst->codecType != kVideoCodecH264) {
    ReportError();
    return WEBRTC_VIDEO_CODEC_ERR_PARAMETER;
  }
  if (inst->maxFramerate == 0) {
    ReportError();
    return WEBRTC_VIDEO_CODEC_ERR_PARAMETER;
  }
  if (inst->width < 1 || inst->height < 1) {
    ReportError();
    return WEBRTC_VIDEO_CODEC_ERR_PARAMETER;
  }

  int32_t release_ret = Release();
  if (release_ret != WEBRTC_VIDEO_CODEC_OK) {
    ReportError();
    return release_ret;
  }

  codec_ = *inst;

  // Code expects simulcastStream resolutions to be correct, make sure they are
  // filled even when there are no simulcast layers.
  if (codec_.numberOfSimulcastStreams == 0) {
    codec_.simulcastStream[0].width = codec_.width;
    codec_.simulcastStream[0].height = codec_.height;
  }

  // Initialize encoded image. Default buffer size: size of unencoded data.
  const size_t new_capacity =
      CalcBufferSize(VideoType::kI420, codec_.width, codec_.height);
  encoded_image_.SetEncodedData(EncodedImageBuffer::Create(new_capacity));
  encoded_image_._encodedWidth = codec_.width;
  encoded_image_._encodedHeight = codec_.height;
  encoded_image_.set_size(0);

  configuration_.sending = false;
  configuration_.frame_dropping_on = codec_.GetFrameDropEnabled();
  configuration_.key_frame_interval = codec_.H264()->keyFrameInterval;

  configuration_.width = codec_.width;
  configuration_.height = codec_.height;

  configuration_.max_frame_rate = codec_.maxFramerate;
  configuration_.target_bps = codec_.startBitrate * 1000;
  configuration_.max_bps = codec_.maxBitrate * 1000;

  const CUresult result = cuCtxSetCurrent(cu_context_);
  if (result != CUDA_SUCCESS) {
    return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
  }

  // Some NVIDIA GPUs have a limited Encode Session count.
  // We can't get the Session count, so catching NvEncThrow to avoid the crash.
  // refer:
  // https://developer.nvidia.com/video-encode-and-decode-gpu-support-matrix-new
  try {
    if (cu_memory_type_ == CU_MEMORYTYPE_DEVICE) {
      encoder_ = std::make_unique<NvEncoderCuda>(cu_context_, codec_.width,
                                                 codec_.height, nv_format_,
                                                 kMaxFramesInFlight - 1);
    } else {
      RTC_DCHECK_NOTREACHED();
    }
  } catch (const NVENCException& e) {
    // todo: If Encoder initialization fails, need to notify for Managed side.
    RTC_LOG(LS_ERROR) << "Failed Initialize NvEncoder " << e.what();
    return WEBRTC_VIDEO_CODEC_ERROR;
  }

  nv_initialize_params_.version = NV_ENC_INITIALIZE_PARAMS_VER;
  nv_encode_config_.version = NV_ENC_CONFIG_VER;
  nv_initialize_params_.encodeConfig = &nv_encode_config_;

  GUID encodeGuid = NV_ENC_CODEC_H264_GUID;
  const NvencSpeed speed = NvencSpeedFor(codec_.width, codec_.height,
                                         configuration_.max_frame_rate);

  encoder_->CreateDefaultEncoderParams(&nv_initialize_params_, encodeGuid,
                                       speed.preset,
                                       NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY);

  nv_initialize_params_.frameRateNum = std::max<uint32_t>(
      1, static_cast<uint32_t>(std::round(configuration_.max_frame_rate)));
  nv_initialize_params_.frameRateDen = 1;
  nv_initialize_params_.bufferFormat = nv_format_;

  nv_encode_config_.profileGUID = nv_profile_guid_;
  nv_encode_config_.gopLength = NVENC_INFINITE_GOPLENGTH;
  nv_encode_config_.frameIntervalP = 1;
  // Let NVENC select the minimum compliant H.264 level for (width, height, fps)
  // so 4K 60/120 fps (Level 5.2 / 6.0) is never rejected by an SDP Level 3.1/5.1 cap.
  nv_encode_config_.encodeCodecConfig.h264Config.level =
      NV_ENC_LEVEL_AUTOSELECT;
  nv_encode_config_.encodeCodecConfig.h264Config.idrPeriod =
      NVENC_INFINITE_GOPLENGTH;
  nv_encode_config_.rcParams.version = NV_ENC_RC_PARAMS_VER;
  nv_encode_config_.rcParams.rateControlMode = NV_ENC_PARAMS_RC_CBR;
  if (speed.single_pass) {
    nv_encode_config_.rcParams.multiPass = NV_ENC_MULTI_PASS_DISABLED;
  }
  nv_encode_config_.rcParams.averageBitRate = configuration_.target_bps;
  const uint64_t vbv_buffer_size =
      (static_cast<uint64_t>(nv_encode_config_.rcParams.averageBitRate) *
       nv_initialize_params_.frameRateDen /
       nv_initialize_params_.frameRateNum) *
      5;
  nv_encode_config_.rcParams.vbvBufferSize = static_cast<uint32_t>(
      std::min<uint64_t>(vbv_buffer_size, std::numeric_limits<uint32_t>::max()));
  nv_encode_config_.rcParams.vbvInitialDelay =
      nv_encode_config_.rcParams.vbvBufferSize;

  try {
    encoder_->CreateEncoder(&nv_initialize_params_);
  } catch (const NVENCException& e) {
    RTC_LOG(LS_ERROR) << "Failed Initialize NvEncoder " << e.what();
    return WEBRTC_VIDEO_CODEC_ERROR;
  }

  RTC_LOG(LS_INFO) << "NVIDIA H264 NVENC initialized: "
                   << codec_.width << "x" << codec_.height
                   << " @ " << codec_.maxFramerate << "fps, target_bps="
                   << configuration_.target_bps;

  SimulcastRateAllocator init_allocator(env_, codec_);
  VideoBitrateAllocation allocation =
      init_allocator.Allocate(VideoBitrateAllocationParameters(
          DataRate::KilobitsPerSec(codec_.startBitrate), codec_.maxFramerate));
  SetRates(RateControlParameters(allocation, codec_.maxFramerate));
  submit_thread_ = std::thread([this] { SubmitLoop(); });
  output_thread_ = std::thread([this] { OutputLoop(); });
  return WEBRTC_VIDEO_CODEC_OK;
}

int32_t NvidiaH264EncoderImpl::RegisterEncodeCompleteCallback(
    EncodedImageCallback* callback) {
  encoded_image_callback_ = callback;
  return WEBRTC_VIDEO_CODEC_OK;
}

int32_t NvidiaH264EncoderImpl::Release() {
  StopThreads();
  if (encoder_) {
    encoder_->DestroyEncoder();
    encoder_ = nullptr;
  }
  if (cu_scaled_array_) {
    cuArrayDestroy(cu_scaled_array_);
    cu_scaled_array_ = nullptr;
  }
  return WEBRTC_VIDEO_CODEC_OK;
}

int32_t NvidiaH264EncoderImpl::Encode(
    const VideoFrame& input_frame,
    const std::vector<VideoFrameType>* frame_types) {
  if (!encoder_) {
    ReportError();
    return WEBRTC_VIDEO_CODEC_UNINITIALIZED;
  }
  if (!encoded_image_callback_) {
    RTC_LOG(LS_WARNING)
        << "InitEncode() has been called, but a callback function "
           "has not been set with RegisterEncodeCompleteCallback()";
    ReportError();
    return WEBRTC_VIDEO_CODEC_UNINITIALIZED;
  }

  webrtc::scoped_refptr<I420BufferInterface> frame_buffer =
      input_frame.video_frame_buffer()->ToI420();
  if (!frame_buffer) {
    RTC_LOG(LS_ERROR) << "Failed to convert "
                      << VideoFrameBufferTypeToString(
                             input_frame.video_frame_buffer()->type())
                      << " image to I420. Can't encode frame.";
    return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
  }
  RTC_CHECK(frame_buffer->type() == VideoFrameBuffer::Type::kI420);

  bool is_keyframe_needed = false;
  if (configuration_.key_frame_request && configuration_.sending) {
    is_keyframe_needed = true;
  }

  bool send_key_frame =
      is_keyframe_needed ||
      (frame_types && (*frame_types)[0] == VideoFrameType::kVideoFrameKey);
  if (send_key_frame) {
    is_keyframe_needed = true;
    configuration_.key_frame_request = false;
  }

  RTC_DCHECK_EQ(configuration_.width, frame_buffer->width());
  RTC_DCHECK_EQ(configuration_.height, frame_buffer->height());

  if (!configuration_.sending) {
    return WEBRTC_VIDEO_CODEC_NO_OUTPUT;
  }

  if (frame_types != nullptr) {
    // Skip frame?
    if ((*frame_types)[0] == VideoFrameType::kEmptyFrame) {
      return WEBRTC_VIDEO_CODEC_NO_OUTPUT;
    }
  }

  QueuedFrame queued;
  queued.buffer = std::move(frame_buffer);
  queued.keyframe = is_keyframe_needed;
  queued.frame.rtp_timestamp = input_frame.rtp_timestamp();
  queued.frame.ntp_time_ms = input_frame.ntp_time_ms();
  queued.frame.render_time_ms = input_frame.render_time_ms();
  queued.frame.rotation = input_frame.rotation();
  queued.frame.color_space = input_frame.color_space();
  {
    // Waiting here, rather than dropping, lets WebRTC skip captures before they
    // are encoded: every picture taken is sent.
    std::unique_lock<std::mutex> lock(mutex_);
    changed_.wait(lock, [this] {
      return failed_ || queued_.size() + (submitting_ ? 1 : 0) +
                                pending_.size() <
                            kMaxFramesHeld;
    });
    if (failed_) {
      return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
    }
    queued_.push_back(std::move(queued));
  }
  configuration_.key_frame_request = false;
  changed_.notify_all();
  return WEBRTC_VIDEO_CODEC_OK;
}

void NvidiaH264EncoderImpl::SubmitLoop() {
  cuCtxSetCurrent(cu_context_);
  while (true) {
    QueuedFrame next;
    std::optional<std::pair<uint32_t, uint32_t>> rates;
    {
      std::unique_lock<std::mutex> lock(mutex_);
      changed_.wait(lock, [this] {
        // New rates wait for an idle session: NVENC is not reconfigured while a
        // picture is being collected.
        return stopping_ ||
               (!queued_.empty() &&
                (new_rates_ ? pending_.empty()
                            : pending_.size() < kMaxFramesInFlight));
      });
      if (stopping_) {
        break;
      }
      next = std::move(queued_.front());
      queued_.pop_front();
      rates = std::exchange(new_rates_, std::nullopt);
      submitting_ = true;
    }

    if (rates) {
      try {
        if (!encoder_->SetRates(rates->first, rates->second)) {
          RTC_LOG(LS_WARNING) << "Failed to reconfigure NVENC rates: encoder "
                                 "is not initialized.";
        }
      } catch (const NVENCException& e) {
        RTC_LOG(LS_WARNING) << "Failed to reconfigure NVENC rates to "
                            << rates->second << " bps @ " << rates->first
                            << " fps: " << e.what();
      }
    }

    bool failed = false;
    try {
      const NvEncInputFrame* nv_enc_input_frame = encoder_->GetNextInputFrame();
      if (cu_memory_type_ == CU_MEMORYTYPE_DEVICE) {
        CopyI420BufferToDeviceFrame(cu_context_, *next.buffer,
                                    *nv_enc_input_frame);
      }
      next.buffer = nullptr;

      NV_ENC_PIC_PARAMS pic_params = NV_ENC_PIC_PARAMS();
      pic_params.version = NV_ENC_PIC_PARAMS_VER;
      pic_params.encodePicFlags = 0;
      if (next.keyframe) {
        pic_params.encodePicFlags = NV_ENC_PIC_FLAG_FORCEINTRA |
                                    NV_ENC_PIC_FLAG_FORCEIDR |
                                    NV_ENC_PIC_FLAG_OUTPUT_SPSPPS;
      }
      encoder_->SubmitFrame(&pic_params);
    } catch (const NVENCException& e) {
      RTC_LOG(LS_ERROR) << "Failed EncodeFrame NvEncoder " << e.what();
      failed = true;
    }

    {
      std::lock_guard<std::mutex> lock(mutex_);
      submitting_ = false;
      if (failed) {
        failed_ = true;
      } else {
        pending_.push_back(next.frame);
      }
    }
    changed_.notify_all();
    if (failed) {
      ReportDropped(next.frame);
      break;
    }
  }
  cuCtxSetCurrent(nullptr);
}

void NvidiaH264EncoderImpl::OutputLoop() {
  cuCtxSetCurrent(cu_context_);
  while (true) {
    PendingFrame frame;
    {
      std::unique_lock<std::mutex> lock(mutex_);
      changed_.wait(lock, [this] {
        return !pending_.empty() || (stopping_ && !submitting_);
      });
      if (pending_.empty()) {
        break;
      }
      frame = pending_.front();
    }

    std::vector<uint8_t> packet;
    bool failed = false;
    try {
      packet = encoder_->RetrievePacket();
    } catch (const NVENCException& e) {
      RTC_LOG(LS_ERROR) << "Failed to collect an NVENC picture: " << e.what();
      failed = true;
    }

    bool deliver = false;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      pending_.pop_front();
      failed_ = failed_ || failed;
      deliver = !stopping_ && !failed;
    }
    changed_.notify_all();
    if (deliver) {
      std::lock_guard<std::mutex> lock(DeliveryMutex());
      ProcessEncodedFrame(packet, frame);
    } else if (failed) {
      ReportDropped(frame);
    }
  }
  cuCtxSetCurrent(nullptr);
}

void NvidiaH264EncoderImpl::ReportDropped(const PendingFrame& frame) {
  // SimulcastEncoderAdapter counts every picture it handed over.
  std::lock_guard<std::mutex> lock(DeliveryMutex());
  encoded_image_callback_->OnFrameDropped(frame.rtp_timestamp,
                                          /*spatial_id=*/0,
                                          /*is_end_of_temporal_unit=*/true);
}

void NvidiaH264EncoderImpl::StopThreads() {
  {
    std::lock_guard<std::mutex> lock(mutex_);
    stopping_ = true;
  }
  changed_.notify_all();
  if (submit_thread_.joinable()) {
    submit_thread_.join();
  }
  if (output_thread_.joinable()) {
    output_thread_.join();
  }
  queued_.clear();
  pending_.clear();
  new_rates_.reset();
  submitting_ = false;
  stopping_ = false;
  failed_ = false;
}

int32_t NvidiaH264EncoderImpl::ProcessEncodedFrame(
    std::vector<uint8_t>& packet,
    const PendingFrame& frame) {
  encoded_image_._encodedWidth = encoder_->GetEncodeWidth();
  encoded_image_._encodedHeight = encoder_->GetEncodeHeight();
  encoded_image_.SetRtpTimestamp(frame.rtp_timestamp);
  encoded_image_.SetSimulcastIndex(0);
  encoded_image_.ntp_time_ms_ = frame.ntp_time_ms;
  encoded_image_.capture_time_ms_ = frame.render_time_ms;
  encoded_image_.rotation_ = frame.rotation;
  encoded_image_.content_type_ = VideoContentType::UNSPECIFIED;
  encoded_image_.timing_.flags = VideoSendTiming::kInvalid;
  encoded_image_._frameType = VideoFrameType::kVideoFrameDelta;
  encoded_image_.SetColorSpace(frame.color_space);
  std::vector<H264::NaluIndex> naluIndices = H264::FindNaluIndices(packet);
  for (uint32_t i = 0; i < naluIndices.size(); i++) {
    const H264::NaluType naluType =
        H264::ParseNaluType(packet[naluIndices[i].payload_start_offset]);
    if (naluType == H264::kIdr) {
      encoded_image_._frameType = VideoFrameType::kVideoFrameKey;
      break;
    }
  }

  encoded_image_.SetEncodedData(
      EncodedImageBuffer::Create(packet.data(), packet.size()));
  encoded_image_.set_size(packet.size());

  h264_bitstream_parser_.ParseBitstream(encoded_image_);
  encoded_image_.qp_ = h264_bitstream_parser_.GetLastSliceQp().value_or(-1);

  CodecSpecificInfo codecInfo;
  codecInfo.codecType = kVideoCodecH264;
  codecInfo.codecSpecific.H264.packetization_mode =
      H264PacketizationMode::NonInterleaved;

  const auto result =
      encoded_image_callback_->OnEncodedImage(encoded_image_, &codecInfo);
  // The frame has already been delivered, so a failed send (for example, a
  // simulcast layer paused by dynacast) must not be reported as an encode
  // error: SimulcastEncoderAdapter would drop an RTP timestamp that its
  // callback has already consumed.
  if (result.error != EncodedImageCallback::Result::OK) {
    RTC_LOG(LS_WARNING) << "Encode m_encodedCompleteCallback failed "
                        << result.error;
  }
  return WEBRTC_VIDEO_CODEC_OK;
}

VideoEncoder::EncoderInfo NvidiaH264EncoderImpl::GetEncoderInfo() const {
  EncoderInfo info;
  info.supports_native_handle = false;
  info.implementation_name = "NVIDIA H264 Encoder";
  info.scaling_settings = VideoEncoder::ScalingSettings::kOff;
  info.is_hardware_accelerated = true;
  info.supports_simulcast = false;
  info.preferred_pixel_formats = {VideoFrameBuffer::Type::kI420};
  return info;
}

void NvidiaH264EncoderImpl::SetRates(
    const RateControlParameters& parameters) {
  if (!encoder_) {
    RTC_LOG(LS_WARNING) << "SetRates() while uninitialized.";
    return;
  }

  if (!std::isfinite(parameters.framerate_fps) ||
      parameters.framerate_fps < 1.0) {
    RTC_LOG(LS_WARNING) << "Invalid frame rate: " << parameters.framerate_fps;
    return;
  }

  const uint32_t target_bps = parameters.bitrate.get_sum_bps();
  if (target_bps == 0) {
    configuration_.SetStreamState(false);
    return;
  }

  const uint32_t frame_rate = static_cast<uint32_t>(std::clamp(
      std::round(parameters.framerate_fps), 1.0,
      static_cast<double>(std::numeric_limits<uint32_t>::max())));
  if (configuration_.sending && target_bps == configuration_.target_bps &&
      frame_rate == static_cast<uint32_t>(configuration_.max_frame_rate)) {
    return;
  }
  {
    // The submitting thread owns the session: it applies the latest rates
    // before its next picture.
    std::lock_guard<std::mutex> lock(mutex_);
    new_rates_ = {frame_rate, target_bps};
  }
  changed_.notify_all();

  codec_.maxFramerate = frame_rate;
  codec_.maxBitrate = target_bps / 1000;
  configuration_.target_bps = target_bps;
  configuration_.max_frame_rate = frame_rate;
  configuration_.SetStreamState(true);
}

void NvidiaH264EncoderImpl::LayerConfig::SetStreamState(bool send_stream) {
  if (send_stream && !sending) {
    // Need a key frame if we have not sent this stream before.
    key_frame_request = true;
  }
  sending = send_stream;
}

}  // namespace webrtc
