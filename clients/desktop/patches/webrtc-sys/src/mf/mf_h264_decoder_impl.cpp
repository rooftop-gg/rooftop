#if defined(_WIN32)

#include "mf_h264_decoder_impl.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstring>
#include <ios>
#include <limits>

#include "api/array_view.h"
#include "api/video/i420_buffer.h"
#include "api/video/video_frame.h"
#include "common_video/h264/h264_common.h"
#include "modules/video_coding/include/video_error_codes.h"
#include "rtc_base/logging.h"
#include "third_party/libyuv/include/libyuv/convert.h"

namespace webrtc {

namespace {

using livekit_ffi::MfAsyncEventQueue;
using livekit_ffi::MfComPtr;
using livekit_ffi::ScopedComInit;

// Once hardware MediaFoundation H.264 decoding stalls or fails on this GPU/driver,
// remember it for subsequent decoder instances so stream bounces and new shares
// open CPU MediaFoundation immediately instead of repeating another HW black screen.
std::atomic<bool> g_mf_hw_decode_disabled{false};

// Scale 90 kHz RTP timestamp into 100 ns MF sample time cleanly (round-trippable).
int64_t RtpToSampleTime(uint32_t rtp) {
  return static_cast<int64_t>(rtp) * 100LL;
}
uint32_t SampleTimeToRtp(int64_t ts) {
  return static_cast<uint32_t>(ts / 100LL);
}

int64_t NowSteadyMs() {
  using namespace std::chrono;
  return duration_cast<milliseconds>(steady_clock::now().time_since_epoch())
      .count();
}

bool ContainsKeyframe(const uint8_t* data, size_t size) {
  auto nalus = H264::FindNaluIndices(ArrayView<const uint8_t>(data, size));
  for (const auto& nalu : nalus) {
    if (nalu.payload_start_offset >= size) continue;
    if (H264::ParseNaluType(data[nalu.payload_start_offset]) == H264::kIdr) {
      return true;
    }
  }
  return false;
}

}  // namespace

MfH264DecoderImpl::MfH264DecoderImpl() : buffer_pool_(false) {}

MfH264DecoderImpl::~MfH264DecoderImpl() {
  Release();
}

VideoDecoder::DecoderInfo MfH264DecoderImpl::GetDecoderInfo() const {
  DecoderInfo info;
  if (using_sw_fallback_) {
    info.implementation_name = "MediaFoundation H264 SW Decoder";
    info.is_hardware_accelerated = false;
  } else {
    info.implementation_name = "MediaFoundation H264 HW Decoder";
    info.is_hardware_accelerated = true;
  }
  return info;
}

bool MfH264DecoderImpl::Configure(const Settings& settings) {
  if (settings.codec_type() != kVideoCodecH264) {
    return false;
  }
  saved_settings_ = settings;
  consecutive_sw_resets_ = 0;
  if (!g_mf_hw_decode_disabled.load(std::memory_order_acquire) &&
      ContainedConfigure(settings, false)) {
    return true;
  }
  return ContainedConfigure(settings, true);
}

bool MfH264DecoderImpl::ContainedConfigure(const Settings& settings,
                                           bool software_only) {
  const bool ok = livekit_ffi::ContainDriver("decoder start", false, [&] {
    return ConfigureInternal(settings, software_only);
  });
  if (!ok) Release();
  return ok;
}

bool MfH264DecoderImpl::ConfigureInternal(const Settings& settings,
                                          bool software_only) {
  Release();

  ScopedComInit com;
  if (!com.Succeeded() || !livekit_ffi::EnsureMfStarted()) {
    return false;
  }

  if (software_only) {
    if (!livekit_ffi::ActivateSoftwareH264Decoder(&mft_)) {
      return false;
    }
    using_sw_fallback_ = true;
  } else {
    if (!livekit_ffi::ActivateHardwareH264Decoder(&mft_, &dxgi_)) {
      return false;
    }
    using_sw_fallback_ = false;
  }

  MfComPtr<IMFAttributes> attrs;
  is_async_ = false;
  if (SUCCEEDED(mft_.transform->GetAttributes(attrs.Put())) && attrs) {
    UINT32 async_val = 0;
    if (!software_only &&
        SUCCEEDED(attrs->GetUINT32(MF_TRANSFORM_ASYNC, &async_val)) &&
        async_val != 0) {
      is_async_ = true;
      if (FAILED(attrs->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE))) {
        Release();
        return false;
      }
    }
    attrs->SetUINT32(MF_LOW_LATENCY, TRUE);
    attrs->SetUINT32(livekit_ffi::kCodecApiAvDecVideoAccelerationH264,
                     software_only ? FALSE : TRUE);
  }

  MfComPtr<ICodecAPI> codec_api;
  if (SUCCEEDED(mft_.transform.As(&codec_api)) && codec_api) {
    livekit_ffi::SetCodecApiBool(codec_api.Get(),
                                 livekit_ffi::kCodecApiAvLowLatencyMode, true);
  }

  input_stream_id_ = 0;
  output_stream_id_ = 0;
  DWORD in_ids[4] = {};
  DWORD out_ids[4] = {};
  if (SUCCEEDED(mft_.transform->GetStreamIDs(4, in_ids, 4, out_ids))) {
    input_stream_id_ = in_ids[0];
    output_stream_id_ = out_ids[0];
  }

  const auto* mf = livekit_ffi::GetMfPlatApi();
  if (!mf) {
    Release();
    return false;
  }
  MfComPtr<IMFMediaType> in_type;
  if (FAILED(mf->create_media_type(in_type.Put()))) {
    Release();
    return false;
  }
  in_type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
  in_type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
  in_type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
  const int init_w = settings.max_render_resolution().Valid()
                         ? settings.max_render_resolution().Width()
                         : 1920;
  const int init_h = settings.max_render_resolution().Valid()
                         ? settings.max_render_resolution().Height()
                         : 1080;
  MFSetAttributeSize(in_type.Get(), MF_MT_FRAME_SIZE,
                     static_cast<UINT32>(std::max(16, init_w)),
                     static_cast<UINT32>(std::max(16, init_h)));

  if (FAILED(mft_.transform->SetInputType(input_stream_id_, in_type.Get(), 0))) {
    Release();
    return false;
  }

  if (!NegotiateOutputType()) {
    Release();
    return false;
  }

  if (is_async_) {
    MfComPtr<IMFMediaEventGenerator> gen;
    if (FAILED(mft_.transform.As(&gen)) || !gen) {
      Release();
      return false;
    }
    event_queue_ = MfComPtr<MfAsyncEventQueue>(new MfAsyncEventQueue());
    if (!event_queue_->Start(gen.Get())) {
      Release();
      return false;
    }
  }

  mft_.transform->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
  mft_.transform->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);

  configured_ = true;
  has_seen_keyframe_ = false;
  consecutive_timeouts_ = 0;
  inputs_since_last_output_ = 0;
  first_unanswered_input_ms_ = 0;
  failed_emits_ = 0;
  RTC_LOG(LS_INFO) << "Windows MediaFoundation "
                   << (using_sw_fallback_ ? "SW" : "HW")
                   << " H264 decoder initialized (" << mft_.friendly_name
                   << "), async=" << is_async_
                   << ", d3d11=" << static_cast<bool>(dxgi_.manager);
  return true;
}

int32_t MfH264DecoderImpl::FallbackToSoftwareOrError(const char* reason) {
  constexpr int kMaxConsecutiveSwResets = 1;
  if (!using_sw_fallback_) {
    g_mf_hw_decode_disabled.store(true, std::memory_order_release);
    RTC_LOG(LS_WARNING)
        << "Windows MediaFoundation HW H264 decoder stalled/failed (" << reason
        << ", inputs_without_output=" << inputs_since_last_output_
        << ", failed_emits=" << failed_emits_
        << "); switching to CPU MediaFoundation H264 decoder for this session.";
    if (ContainedConfigure(saved_settings_, true)) {
      return WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME;
    }
  } else if (consecutive_sw_resets_ < kMaxConsecutiveSwResets) {
    consecutive_sw_resets_ += 1;
    RTC_LOG(LS_WARNING)
        << "Windows MediaFoundation SW H264 decoder stalled/failed (" << reason
        << ", inputs_without_output=" << inputs_since_last_output_
        << ", failed_emits=" << failed_emits_ << ", sw_reset="
        << consecutive_sw_resets_ << "/" << kMaxConsecutiveSwResets
        << "); reinitializing fresh CPU MediaFoundation H264 decoder.";
    if (ContainedConfigure(saved_settings_, true)) {
      return WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME;
    }
  }
  return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
}

bool MfH264DecoderImpl::NegotiateOutputType() {
  MfComPtr<IMFMediaType> chosen;
  for (DWORD idx = 0;; ++idx) {
    MfComPtr<IMFMediaType> cand;
    HRESULT hr = mft_.transform->GetOutputAvailableType(output_stream_id_, idx,
                                                        cand.Put());
    if (FAILED(hr)) break;
    GUID subtype = GUID_NULL;
    if (SUCCEEDED(cand->GetGUID(MF_MT_SUBTYPE, &subtype)) &&
        subtype == MFVideoFormat_NV12) {
      chosen = std::move(cand);
      break;
    }
  }
  if (!chosen) return false;

  if (FAILED(mft_.transform->SetOutputType(output_stream_id_, chosen.Get(), 0))) {
    return false;
  }

  MfComPtr<IMFMediaType> active;
  if (FAILED(mft_.transform->GetOutputCurrentType(output_stream_id_,
                                                  active.Put())) ||
      !active) {
    active = chosen;
  }

  UINT32 w = 0, h = 0;
  if (SUCCEEDED(MFGetAttributeSize(active.Get(), MF_MT_FRAME_SIZE, &w, &h))) {
    coded_width_ = w;
    coded_height_ = h;
  }
  visible_width_ = coded_width_;
  visible_height_ = coded_height_;
  crop_x_ = 0;
  crop_y_ = 0;

  MFVideoArea area = {};
  UINT32 area_size = 0;
  if (SUCCEEDED(active->GetBlob(MF_MT_MINIMUM_DISPLAY_APERTURE,
                                reinterpret_cast<UINT8*>(&area), sizeof(area),
                                &area_size)) &&
      area_size == sizeof(area) && area.Area.cx > 0 && area.Area.cy > 0) {
    crop_x_ = static_cast<uint32_t>(std::max<int16_t>(0, area.OffsetX.value));
    crop_y_ = static_cast<uint32_t>(std::max<int16_t>(0, area.OffsetY.value));
    visible_width_ = static_cast<uint32_t>(area.Area.cx);
    visible_height_ = static_cast<uint32_t>(area.Area.cy);
  }

  UINT32 stride_u32 = 0;
  if (SUCCEEDED(active->GetUINT32(MF_MT_DEFAULT_STRIDE, &stride_u32)) &&
      static_cast<int32_t>(stride_u32) > 0) {
    default_stride_ = static_cast<int32_t>(stride_u32);
  } else {
    default_stride_ = static_cast<int32_t>(coded_width_);
  }

  MFT_OUTPUT_STREAM_INFO info = {};
  if (SUCCEEDED(mft_.transform->GetOutputStreamInfo(output_stream_id_, &info))) {
    mft_provides_output_samples_ =
        (info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES |
                         MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
    output_buffer_size_ = std::max<DWORD>(
        info.cbSize, (coded_width_ * coded_height_ * 3) / 2);
  } else {
    mft_provides_output_samples_ = false;
    output_buffer_size_ = std::max<DWORD>(1, (coded_width_ * coded_height_ * 3) / 2);
  }
  output_buf_.Reset();
  return true;
}

bool MfH264DecoderImpl::EnsureStagingTexture(uint32_t width,
                                             uint32_t height,
                                             DXGI_FORMAT fmt) {
  if (staging_readback_ && staging_w_ == width && staging_h_ == height &&
      staging_fmt_ == fmt) {
    return true;
  }
  staging_readback_.Reset();
  if (!dxgi_.device) return false;
  D3D11_TEXTURE2D_DESC desc = {};
  desc.Width = width;
  desc.Height = height;
  desc.MipLevels = 1;
  desc.ArraySize = 1;
  desc.Format = fmt;
  desc.SampleDesc.Count = 1;
  desc.Usage = D3D11_USAGE_STAGING;
  desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
  if (FAILED(dxgi_.device->CreateTexture2D(&desc, nullptr,
                                           staging_readback_.Put()))) {
    return false;
  }
  staging_w_ = width;
  staging_h_ = height;
  staging_fmt_ = fmt;
  return true;
}

int32_t MfH264DecoderImpl::RegisterDecodeCompleteCallback(
    DecodedImageCallback* callback) {
  callback_ = callback;
  return WEBRTC_VIDEO_CODEC_OK;
}

int32_t MfH264DecoderImpl::Release() {
  configured_ = false;
  has_seen_keyframe_ = false;
  consecutive_timeouts_ = 0;
  inputs_since_last_output_ = 0;
  first_unanswered_input_ms_ = 0;
  failed_emits_ = 0;
  if (mft_.transform) {
    livekit_ffi::ContainDriver("decoder flush", false, [&] {
      mft_.transform->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
      mft_.transform->ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
      return true;
    });
  }
  if (event_queue_) {
    event_queue_->Stop();
    event_queue_.Reset();
  }
  livekit_ffi::ContainDriver("decoder stop", false, [&] {
    mft_.Shutdown();
    return true;
  });
  staging_readback_.Reset();
  output_buf_.Reset();
  dxgi_.Reset();
  buffer_pool_.Release();
  return WEBRTC_VIDEO_CODEC_OK;
}

int32_t MfH264DecoderImpl::Decode(const EncodedImage& input_image,
                                  bool missing_frames,
                                  int64_t render_time_ms) {
  (void)missing_frames;
  (void)render_time_ms;
  constexpr int32_t kThrew = std::numeric_limits<int32_t>::min();
  const int32_t rc = livekit_ffi::ContainDriver(
      "decode", kThrew, [&] { return DecodeInternal(input_image, true); });
  return rc == kThrew ? FallbackToSoftwareOrError("driver_exception") : rc;
}

int32_t MfH264DecoderImpl::DecodeInternal(const EncodedImage& input_image,
                                          bool allow_sw_retry) {
  if (!configured_ || !mft_.transform || !callback_) {
    return WEBRTC_VIDEO_CODEC_UNINITIALIZED;
  }
  if (!input_image.data() || input_image.size() == 0) {
    return WEBRTC_VIDEO_CODEC_ERR_PARAMETER;
  }

  ScopedComInit com;

  const bool is_key =
      input_image._frameType == VideoFrameType::kVideoFrameKey ||
      ContainsKeyframe(input_image.data(), input_image.size());
  if (!has_seen_keyframe_) {
    if (!is_key) {
      return WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME;
    }
    has_seen_keyframe_ = true;
  }

  h264_bitstream_parser_.ParseBitstream(input_image);
  std::optional<int> qp = h264_bitstream_parser_.GetLastSliceQp();
  std::optional<ColorSpace> color_space;
  if (input_image.ColorSpace()) {
    color_space = *input_image.ColorSpace();
  }

  if (is_async_) {
    int32_t pre_rc =
        DrainOutputs(color_space, qp, input_image.RtpTimestamp(), false);
    if (pre_rc == WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE) {
      return FallbackToSoftwareOrError("async_pre_drain");
    }
    if (pre_rc != WEBRTC_VIDEO_CODEC_OK) return pre_rc;
    if (event_queue_->HasError()) {
      return FallbackToSoftwareOrError("async_event_error");
    }
    if (!event_queue_->ConsumeNeedInput(150)) {
      int32_t retry_rc =
          DrainOutputs(color_space, qp, input_image.RtpTimestamp(), false);
      if (retry_rc == WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE) {
        return FallbackToSoftwareOrError("async_retry_drain");
      }
      if (retry_rc != WEBRTC_VIDEO_CODEC_OK) return retry_rc;
      if (!event_queue_->ConsumeNeedInput(50)) {
        if (first_unanswered_input_ms_ == 0) {
          first_unanswered_input_ms_ = NowSteadyMs();
        }
        consecutive_timeouts_ += 1;
        const int64_t timeout_stall_ms =
            NowSteadyMs() - first_unanswered_input_ms_;
        if (consecutive_timeouts_ >= 2 || timeout_stall_ms >= 3000) {
          const bool was_sw = using_sw_fallback_;
          const int32_t fb = FallbackToSoftwareOrError("async_need_input_timeout");
          if (allow_sw_retry && !was_sw && using_sw_fallback_ && is_key &&
              fb == WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME) {
            return DecodeInternal(input_image, false);
          }
          return fb;
        }
        // Recover from transient GPU stalls (e.g. fullscreen alt-tab) by requesting a keyframe.
        has_seen_keyframe_ = false;
        return WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME;
      }
    }
    consecutive_timeouts_ = 0;
  }

  const auto* mf = livekit_ffi::GetMfPlatApi();
  if (!mf) {
    return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
  }
  MfComPtr<IMFSample> sample;
  MfComPtr<IMFMediaBuffer> buf;
  if (FAILED(mf->create_sample(sample.Put())) ||
      FAILED(mf->create_memory_buffer(static_cast<DWORD>(input_image.size()),
                                      buf.Put()))) {
    return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
  }
  BYTE* dst = nullptr;
  if (FAILED(buf->Lock(&dst, nullptr, nullptr)) || !dst) {
    return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
  }
  std::memcpy(dst, input_image.data(), input_image.size());
  buf->Unlock();
  buf->SetCurrentLength(static_cast<DWORD>(input_image.size()));
  sample->AddBuffer(buf.Get());
  sample->SetSampleTime(RtpToSampleTime(input_image.RtpTimestamp()));
  if (is_key) {
    sample->SetUINT32(MFSampleExtension_CleanPoint, TRUE);
  }

  HRESULT hr = mft_.transform->ProcessInput(input_stream_id_, sample.Get(), 0);
  if (hr == MF_E_NOTACCEPTING) {
    int32_t drain_rc =
        DrainOutputs(color_space, qp, input_image.RtpTimestamp(), false);
    if (drain_rc == WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE) {
      return FallbackToSoftwareOrError("not_accepting_drain");
    }
    if (drain_rc != WEBRTC_VIDEO_CODEC_OK) return drain_rc;
    hr = mft_.transform->ProcessInput(input_stream_id_, sample.Get(), 0);
  }
  if (FAILED(hr)) {
    RTC_LOG(LS_WARNING) << "MF H264 decoder ProcessInput failed: hr=0x"
                        << std::hex << hr;
    const bool was_sw = using_sw_fallback_;
    const int32_t fb = FallbackToSoftwareOrError("process_input_failed");
    if (allow_sw_retry && !was_sw && using_sw_fallback_ && is_key &&
        fb == WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME) {
      return DecodeInternal(input_image, false);
    }
    return fb;
  }

  if (inputs_since_last_output_ == 0) {
    first_unanswered_input_ms_ = NowSteadyMs();
  }
  inputs_since_last_output_ += 1;
  int32_t rc = DrainOutputs(color_space, qp, input_image.RtpTimestamp(), true);
  if (rc == WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE) {
    return FallbackToSoftwareOrError("process_output_failed");
  }
  if (rc != WEBRTC_VIDEO_CODEC_OK) {
    return rc;
  }
  // Guard against silent HW or SW MFT black screens (e.g. non-16-aligned streams like 1920x1032,
  // 1440p/4K DXVA pipeline stalls, mid-stream simulcast SPS changes, or low-fps/packet-loss
  // keyframe cadences that deliver only 2-3 frames in 3 s): fall back HW->SW or to OpenH264 well
  // before a 10 s black screen.
  const int64_t stall_ms = first_unanswered_input_ms_ > 0
                               ? (NowSteadyMs() - first_unanswered_input_ms_)
                               : 0;
  if (failed_emits_ >= 3 || inputs_since_last_output_ >= 24 ||
      (inputs_since_last_output_ >= 2 && stall_ms >= 3000)) {
    const bool was_sw = using_sw_fallback_;
    const int32_t fb = FallbackToSoftwareOrError(
        failed_emits_ >= 3
            ? "emit_failed"
            : (inputs_since_last_output_ >= 24
                   ? "zero_decoded_frames"
                   : "zero_decoded_frames_timeout"));
    if (allow_sw_retry && !was_sw && using_sw_fallback_ && is_key &&
        fb == WEBRTC_VIDEO_CODEC_OK_REQUEST_KEYFRAME) {
      return DecodeInternal(input_image, false);
    }
    return fb;
  }
  return WEBRTC_VIDEO_CODEC_OK;
}

int32_t MfH264DecoderImpl::DrainOutputs(
    const std::optional<ColorSpace>& color_space,
    std::optional<int> qp,
    uint32_t fallback_rtp_ts,
    bool wait_for_one) {
  bool waited = false;
  bool skip_async_wait_once = false;
  for (int iter = 0; iter < 16; ++iter) {
    if (is_async_) {
      if (skip_async_wait_once) {
        // Per MSDN Async MFT contract, after MF_E_TRANSFORM_STREAM_CHANGE and SetOutputType,
        // call ProcessOutput again immediately without waiting for a second METransformHaveOutput.
        skip_async_wait_once = false;
      } else {
        bool ready = event_queue_->TryConsumeHaveOutput();
        if (!ready && wait_for_one && !waited) {
          waited = true;
          ready = event_queue_->WaitForHaveOutput(15);
        }
        if (!ready) {
          return event_queue_->HasError() ? WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE
                                          : WEBRTC_VIDEO_CODEC_OK;
        }
      }
    }

    MFT_OUTPUT_DATA_BUFFER out_data = {};
    out_data.dwStreamID = output_stream_id_;
    MfComPtr<IMFSample> owned_sample;
    if (!mft_provides_output_samples_) {
      const auto* mf = livekit_ffi::GetMfPlatApi();
      if (!mf || FAILED(mf->create_sample(owned_sample.Put()))) {
        return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
      }
      if (!output_buf_ &&
          FAILED(mf->create_memory_buffer(
              std::max<DWORD>(output_buffer_size_, 2560 * 1440 * 3 / 2),
              output_buf_.Put()))) {
        return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
      }
      output_buf_->SetCurrentLength(0);
      owned_sample->AddBuffer(output_buf_.Get());
      out_data.pSample = owned_sample.Get();
    }

    DWORD status = 0;
    HRESULT hr = mft_.transform->ProcessOutput(0, 1, &out_data, &status);
    if (out_data.pEvents) {
      out_data.pEvents->Release();
      out_data.pEvents = nullptr;
    }

    if (hr == MF_E_TRANSFORM_NEED_MORE_INPUT) {
      return WEBRTC_VIDEO_CODEC_OK;
    }
    if (hr == MF_E_TRANSFORM_STREAM_CHANGE) {
      if (!NegotiateOutputType()) {
        return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
      }
      skip_async_wait_once = true;
      waited = false;
      continue;
    }
    if (FAILED(hr)) {
      if (mft_provides_output_samples_ && out_data.pSample) {
        out_data.pSample->Release();
      }
      RTC_LOG(LS_WARNING) << "MF H264 decoder ProcessOutput failed: hr=0x"
                          << std::hex << hr;
      return WEBRTC_VIDEO_CODEC_FALLBACK_SOFTWARE;
    }

    if (out_data.pSample) {
      const bool emitted =
          EmitDecodedSample(out_data.pSample, color_space, qp, fallback_rtp_ts);
      if (mft_provides_output_samples_) {
        out_data.pSample->Release();
      }
      if (emitted) {
        inputs_since_last_output_ = 0;
        first_unanswered_input_ms_ = 0;
        failed_emits_ = 0;
        consecutive_sw_resets_ = 0;
      } else {
        failed_emits_ += 1;
      }
    }
  }
  return WEBRTC_VIDEO_CODEC_OK;
}

bool MfH264DecoderImpl::EmitDecodedSample(
    IMFSample* sample,
    const std::optional<ColorSpace>& color_space,
    std::optional<int> qp,
    uint32_t fallback_rtp_ts) {
  MfComPtr<IMFMediaBuffer> buf;
  if (FAILED(sample->GetBufferByIndex(0, buf.Put())) || !buf) {
    return false;
  }

  const uint32_t out_w = visible_width_ > 0 ? visible_width_ : coded_width_;
  const uint32_t out_h = visible_height_ > 0 ? visible_height_ : coded_height_;
  if (out_w < 2 || out_h < 2) return false;

  auto i420 = buffer_pool_.CreateI420Buffer(static_cast<int>(out_w),
                                            static_cast<int>(out_h));
  if (!i420) return false;

  bool converted = false;

  // Path 1: GPU DXGI surface output (IMFDXGIBuffer -> D3D11 staging readback -> SIMD NV12ToI420).
  MfComPtr<IMFDXGIBuffer> dxgi_buf;
  if (dxgi_.context && SUCCEEDED(buf.As(&dxgi_buf)) && dxgi_buf) {
    MfComPtr<ID3D11Texture2D> tex;
    UINT subidx = 0;
    if (SUCCEEDED(dxgi_buf->GetResource(__uuidof(ID3D11Texture2D),
                                        tex.PutVoid())) &&
        tex && SUCCEEDED(dxgi_buf->GetSubresourceIndex(&subidx))) {
      D3D11_TEXTURE2D_DESC desc = {};
      tex->GetDesc(&desc);
      if (desc.Format == DXGI_FORMAT_NV12 &&
          EnsureStagingTexture(desc.Width, desc.Height, desc.Format)) {
        dxgi_.context->CopySubresourceRegion(staging_readback_.Get(), 0, 0, 0,
                                             0, tex.Get(), subidx, nullptr);
        D3D11_MAPPED_SUBRESOURCE mapped = {};
        if (SUCCEEDED(dxgi_.context->Map(staging_readback_.Get(), 0,
                                         D3D11_MAP_READ, 0, &mapped)) &&
            mapped.pData) {
          const uint8_t* base = static_cast<const uint8_t*>(mapped.pData);
          const int pitch = static_cast<int>(mapped.RowPitch);
          const uint32_t cx = (crop_x_ & ~1u);
          const uint32_t cy = (crop_y_ & ~1u);
          const uint8_t* src_y = base + static_cast<size_t>(cy) * pitch + cx;
          const uint8_t* src_uv =
              base + static_cast<size_t>(desc.Height) * pitch +
              static_cast<size_t>(cy / 2) * pitch + cx;
          if (cx + out_w <= desc.Width && cy + out_h <= desc.Height) {
            converted =
                libyuv::NV12ToI420(src_y, pitch, src_uv, pitch,
                                   i420->MutableDataY(), i420->StrideY(),
                                   i420->MutableDataU(), i420->StrideU(),
                                   i420->MutableDataV(), i420->StrideV(),
                                   static_cast<int>(out_w),
                                   static_cast<int>(out_h)) == 0;
          }
          dxgi_.context->Unmap(staging_readback_.Get(), 0);
        }
      }
    }
  }

  // Path 2: IMF2DBuffer CPU-accessible NV12 surface.
  if (!converted) {
    MfComPtr<IMF2DBuffer> buf2d;
    if (SUCCEEDED(buf.As(&buf2d)) && buf2d) {
      BYTE* scan0 = nullptr;
      LONG pitch = 0;
      if (SUCCEEDED(buf2d->Lock2D(&scan0, &pitch)) && scan0 && pitch > 0) {
        const uint32_t plane_h = coded_height_ > 0 ? coded_height_ : out_h;
        const uint32_t cx = (crop_x_ & ~1u);
        const uint32_t cy = (crop_y_ & ~1u);
        if (cx + out_w <= static_cast<uint32_t>(pitch) &&
            cy + out_h <= plane_h) {
          const uint8_t* src_y = scan0 + static_cast<size_t>(cy) * pitch + cx;
          const uint8_t* src_uv =
              scan0 + static_cast<size_t>(plane_h) * pitch +
              static_cast<size_t>(cy / 2) * pitch + cx;
          converted =
              libyuv::NV12ToI420(src_y, pitch, src_uv, pitch,
                                 i420->MutableDataY(), i420->StrideY(),
                                 i420->MutableDataU(), i420->StrideU(),
                                 i420->MutableDataV(), i420->StrideV(),
                                 static_cast<int>(out_w),
                                 static_cast<int>(out_h)) == 0;
        }
        buf2d->Unlock2D();
      }
    }
  }

  // Path 3: Contiguous IMFMediaBuffer Lock fallback.
  if (!converted) {
    BYTE* raw = nullptr;
    DWORD len = 0;
    if (SUCCEEDED(buf->Lock(&raw, nullptr, &len)) && raw) {
      const int pitch =
          default_stride_ > 0 ? default_stride_ : static_cast<int>(coded_width_);
      uint32_t plane_h = coded_height_ > 0 ? coded_height_ : out_h;
      const size_t coded_bytes = static_cast<size_t>(pitch) * plane_h * 3 / 2;
      const size_t visible_bytes = static_cast<size_t>(pitch) * out_h * 3 / 2;
      // Non-16-aligned streams (e.g. 1920x1032) may deliver tightly packed NV12 buffers
      // whose length matches visible_height rather than coded_height.
      if (pitch > 0 && len < coded_bytes && len >= visible_bytes) {
        plane_h = out_h;
      }
      const size_t min_bytes = static_cast<size_t>(pitch) * plane_h * 3 / 2;
      const uint32_t cx = (crop_x_ & ~1u);
      const uint32_t cy = (crop_y_ & ~1u);
      if (pitch > 0 && len >= min_bytes &&
          cx + out_w <= static_cast<uint32_t>(pitch) && cy + out_h <= plane_h) {
        const uint8_t* src_y = raw + static_cast<size_t>(cy) * pitch + cx;
        const uint8_t* src_uv =
            raw + static_cast<size_t>(plane_h) * pitch +
            static_cast<size_t>(cy / 2) * pitch + cx;
        converted =
            libyuv::NV12ToI420(src_y, pitch, src_uv, pitch,
                               i420->MutableDataY(), i420->StrideY(),
                               i420->MutableDataU(), i420->StrideU(),
                               i420->MutableDataV(), i420->StrideV(),
                               static_cast<int>(out_w),
                               static_cast<int>(out_h)) == 0;
      }
      buf->Unlock();
    }
  }

  if (!converted) {
    RTC_LOG(LS_WARNING) << "MF H264 decoder failed to convert NV12 sample ("
                        << out_w << "x" << out_h << ", coded=" << coded_width_
                        << "x" << coded_height_ << ", stride=" << default_stride_
                        << ")";
    return false;
  }

  int64_t sample_ts = 0;
  const uint32_t rtp_ts = SUCCEEDED(sample->GetSampleTime(&sample_ts))
                              ? SampleTimeToRtp(sample_ts)
                              : fallback_rtp_ts;

  VideoFrame::Builder builder;
  builder.set_video_frame_buffer(i420).set_timestamp_rtp(rtp_ts);
  if (color_space.has_value()) {
    builder.set_color_space(*color_space);
  }
  VideoFrame decoded_frame = builder.build();
  std::optional<int32_t> decode_time_ms;
  callback_->Decoded(decoded_frame, decode_time_ms, qp);
  return true;
}

#ifdef LIVEKIT_TEST
void MfH264DecoderImpl::UseCardForTest(
    livekit_ffi::MfComPtr<IMFTransform> mft) {
  mft_.Shutdown();
  mft_.transform = std::move(mft);
  is_async_ = false;
  using_sw_fallback_ = false;
}
#endif

}  // namespace webrtc

#endif  // defined(_WIN32)
