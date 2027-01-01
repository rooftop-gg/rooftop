#if defined(_WIN32)

#include "mf_h264_encoder_impl.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <ios>
#include <limits>

#include "api/array_view.h"
#include "api/video/i420_buffer.h"
#include "common_video/h264/h264_common.h"
#include "common_video/libyuv/include/webrtc_libyuv.h"
#include "livekit/h264_e2ee.h"
#include "modules/video_coding/include/video_codec_interface.h"
#include "modules/video_coding/include/video_error_codes.h"
#include "modules/video_coding/utility/simulcast_rate_allocator.h"
#include "rtc_base/logging.h"
#include "third_party/libyuv/include/libyuv/convert.h"

namespace webrtc {

namespace {

using livekit_ffi::MfAsyncEventQueue;
using livekit_ffi::MfComPtr;
using livekit_ffi::ScopedComInit;

constexpr int kAsyncNeedInputTimeoutMs = 200;
constexpr int kAsyncOutputWaitMs = 25;
constexpr int kMaxConsecutiveTimeouts = 15;
constexpr size_t kMaxPendingMeta = 16;

uint32_t ToMfH264Profile(H264Profile profile) {
  switch (profile) {
    case H264Profile::kProfileMain:
      return eAVEncH264VProfile_Main;
    case H264Profile::kProfileHigh:
    case H264Profile::kProfileConstrainedHigh:
      return eAVEncH264VProfile_High;
    default:
      return eAVEncH264VProfile_Base;
  }
}

}  // namespace

MfH264EncoderImpl::MfH264EncoderImpl(const Environment& env,
                                     const SdpVideoFormat& format)
    : env_(env),
      format_(format),
      packetization_mode_(
          H264EncoderSettings::Parse(format).packetization_mode) {
  auto it = format_.parameters.find("profile-level-id");
  if (it != format_.parameters.end()) {
    auto parsed = ParseH264ProfileLevelId(it->second.c_str());
    if (parsed.has_value()) {
      profile_ = parsed->profile;
    }
  }
}

MfH264EncoderImpl::~MfH264EncoderImpl() {
  Release();
}

int32_t MfH264EncoderImpl::InitEncode(const VideoCodec* inst,
                                      const Settings& settings) {
  return livekit_ffi::ContainDriver(
      "encoder start", int32_t{WEBRTC_VIDEO_CODEC_ENCODER_FAILURE},
      [&] { return InitEncodeInternal(inst, settings); });
}

int32_t MfH264EncoderImpl::InitEncodeInternal(const VideoCodec* inst,
                                              const Settings& settings) {
  (void)settings;
  if (!inst || inst->codecType != kVideoCodecH264) {
    return WEBRTC_VIDEO_CODEC_ERR_PARAMETER;
  }
  if (inst->numberOfSimulcastStreams > 1) {
    return WEBRTC_VIDEO_CODEC_ERR_SIMULCAST_PARAMETERS_NOT_SUPPORTED;
  }
  if (inst->maxFramerate == 0 || inst->width < 2 || inst->height < 2) {
    return WEBRTC_VIDEO_CODEC_ERR_PARAMETER;
  }

  Release();

  ScopedComInit com;
  if (!com.Succeeded() || !livekit_ffi::EnsureMfStarted()) {
    return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
  }

  codec_ = *inst;
  if (codec_.numberOfSimulcastStreams == 0) {
    codec_.simulcastStream[0].width = codec_.width;
    codec_.simulcastStream[0].height = codec_.height;
  }

  // Hardware NV12 encoders require even dimensions.
  width_ = static_cast<uint32_t>(codec_.width) & ~1u;
  height_ = static_cast<uint32_t>(codec_.height) & ~1u;
  max_fps_ = std::max<uint32_t>(1, codec_.maxFramerate);
  target_bps_ = std::max<uint32_t>(100'000, codec_.startBitrate * 1000);
  max_bps_ = std::max<uint32_t>(target_bps_, codec_.maxBitrate * 1000);

  if (!ConfigureMft(width_, height_, max_fps_, target_bps_, max_bps_)) {
    Release();
    return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
  }

  const size_t new_capacity =
      CalcBufferSize(VideoType::kI420, static_cast<int>(width_),
                     static_cast<int>(height_));
  encoded_image_.SetEncodedData(EncodedImageBuffer::Create(new_capacity));
  encoded_image_._encodedWidth = width_;
  encoded_image_._encodedHeight = height_;
  encoded_image_.set_size(0);

  sending_ = false;
  keyframe_request_.Reset();
  initialized_ = true;
  next_sample_time_100ns_ = 0;
  consecutive_timeouts_ = 0;
  pending_meta_.clear();
  cached_sps_.clear();
  cached_pps_.clear();

  RTC_LOG(LS_INFO) << "Windows MediaFoundation HW H264 encoder initialized ("
                   << mft_.friendly_name << "): " << width_ << "x" << height_
                   << " @ " << max_fps_ << "fps, target_bps=" << target_bps_
                   << ", async=" << is_async_
                   << ", d3d11=" << use_d3d11_input_;

  SimulcastRateAllocator init_allocator(env_, codec_);
  VideoBitrateAllocation allocation =
      init_allocator.Allocate(VideoBitrateAllocationParameters(
          DataRate::KilobitsPerSec(codec_.startBitrate), codec_.maxFramerate));
  SetRates(RateControlParameters(allocation, codec_.maxFramerate));
  return WEBRTC_VIDEO_CODEC_OK;
}

bool MfH264EncoderImpl::ConfigureMft(uint32_t width,
                                     uint32_t height,
                                     uint32_t fps,
                                     uint32_t target_bps,
                                     uint32_t max_bps) {
  MFT_REGISTER_TYPE_INFO out_info = {MFMediaType_Video, MFVideoFormat_H264};
  auto candidates = livekit_ffi::ListHardwareMfts(MFT_CATEGORY_VIDEO_ENCODER,
                                                  nullptr, &out_info);
  if (candidates.empty()) {
    RTC_LOG(LS_WARNING) << "No Windows hardware H264 encoder MFT available.";
    livekit_ffi::SetLastMfEncoderFailure("none", "list", MF_E_NOT_FOUND);
    return false;
  }
  std::string first_name;
  const char* first_stage = "activate";
  HRESULT first_error = E_FAIL;
  for (auto& cand : candidates) {
    const char* stage = "activate";
    HRESULT error = cand.activate->ActivateObject(__uuidof(IMFTransform),
                                                  mft_.transform.PutVoid());
    if (SUCCEEDED(error) && mft_.transform) {
      mft_.activate = cand.activate;
      mft_.friendly_name = cand.friendly_name;
      if (ConfigureActivatedMft(cand.has_adapter ? &cand.adapter_luid : nullptr,
                                width, height, fps, target_bps, max_bps, &stage,
                                &error)) {
        return true;
      }
    }
    RTC_LOG(LS_WARNING) << "MF H264 encoder " << cand.friendly_name
                        << " gave up at " << stage << ": hr=0x" << std::hex
                        << error;
    // The first one is the most telling: the next ones are second choices.
    if (first_name.empty()) {
      first_name = cand.friendly_name;
      first_stage = stage;
      first_error = error;
    }
    ReleaseMft();
  }
  livekit_ffi::SetLastMfEncoderFailure(first_name, first_stage, first_error);
  return false;
}

bool MfH264EncoderImpl::ConfigureActivatedMft(const LUID* adapter_luid,
                                              uint32_t width,
                                              uint32_t height,
                                              uint32_t fps,
                                              uint32_t target_bps,
                                              uint32_t max_bps,
                                              const char** stage,
                                              HRESULT* error) {
  HRESULT hr = S_OK;
  const auto fail = [&](const char* where, HRESULT why) {
    *stage = where;
    *error = why;
    return false;
  };

  MfComPtr<IMFAttributes> attrs;
  is_async_ = false;
  bool d3d11_aware = false;
  if (SUCCEEDED(mft_.transform->GetAttributes(attrs.Put())) && attrs) {
    UINT32 async_val = 0;
    if (SUCCEEDED(attrs->GetUINT32(MF_TRANSFORM_ASYNC, &async_val)) &&
        async_val != 0) {
      is_async_ = true;
      HRESULT unlock_hr = attrs->SetUINT32(MF_TRANSFORM_ASYNC_UNLOCK, TRUE);
      if (FAILED(unlock_hr)) {
        RTC_LOG(LS_WARNING) << "MF_TRANSFORM_ASYNC_UNLOCK failed: hr=0x"
                            << std::hex << unlock_hr;
        return fail("unlock", unlock_hr);
      }
    }
    UINT32 d3d_val = 0;
    if (SUCCEEDED(attrs->GetUINT32(MF_SA_D3D11_AWARE, &d3d_val)) &&
        d3d_val != 0) {
      d3d11_aware = true;
    }
    attrs->SetUINT32(MF_LOW_LATENCY, TRUE);
  }

  // Bind D3D11 DXGI device manager so hardware NVENC/AMF/QuickSync runs on GPU.
  use_d3d11_input_ = false;
  if (d3d11_aware && dxgi_.Initialize(adapter_luid)) {
    HRESULT d3d_hr = mft_.transform->ProcessMessage(
        MFT_MESSAGE_SET_D3D_MANAGER,
        reinterpret_cast<ULONG_PTR>(dxgi_.manager.Get()));
    if (SUCCEEDED(d3d_hr)) {
      use_d3d11_input_ = InitD3D11Surfaces(width, height);
    } else {
      RTC_LOG(LS_INFO) << "MFT_MESSAGE_SET_D3D_MANAGER rejected (hr=0x"
                       << std::hex << d3d_hr << "); using system-memory NV12.";
      dxgi_.Reset();
    }
  }

  // Resolve input/output stream IDs (some HW MFTs do not use 0/0).
  input_stream_id_ = 0;
  output_stream_id_ = 0;
  DWORD in_ids[4] = {};
  DWORD out_ids[4] = {};
  if (SUCCEEDED(mft_.transform->GetStreamIDs(4, in_ids, 4, out_ids))) {
    input_stream_id_ = in_ids[0];
    output_stream_id_ = out_ids[0];
  }

  // Low-latency real-time WebRTC encoder properties (best-effort per IHV).
  if (SUCCEEDED(mft_.transform.As(&codec_api_)) && codec_api_) {
    livekit_ffi::SetCodecApiBool(codec_api_.Get(),
                                 livekit_ffi::kCodecApiAvLowLatencyMode, true);
    livekit_ffi::SetCodecApiBool(codec_api_.Get(),
                                 livekit_ffi::kCodecApiAvEncCommonRealTime,
                                 true);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncMpvDefaultBPictureCount,
        0);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonRateControlMode,
        eAVEncCommonRateControlMode_CBR);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonMeanBitRate,
        target_bps);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonMaxBitRate, max_bps);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonQualityVsSpeed, 33);
    livekit_ffi::SetCodecApiUint32(codec_api_.Get(),
                                   livekit_ffi::kCodecApiAvEncMpvGopSize, 600);
    const bool use_cabac = profile_ != H264Profile::kProfileBaseline &&
                           profile_ != H264Profile::kProfileConstrainedBaseline;
    livekit_ffi::SetCodecApiBool(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncH264CabacEnable,
        use_cabac);
  }

  // 1) Set Output Type FIRST (required by Media Foundation video encoder MFTs).
  const auto* mf = livekit_ffi::GetMfPlatApi();
  if (!mf) return fail("platform", E_FAIL);
  MfComPtr<IMFMediaType> out_type;
  hr = mf->create_media_type(out_type.Put());
  if (FAILED(hr)) return fail("output", hr);
  out_type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
  out_type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
  out_type->SetUINT32(MF_MT_AVG_BITRATE, target_bps);
  out_type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
  MFSetAttributeSize(out_type.Get(), MF_MT_FRAME_SIZE, width, height);
  MFSetAttributeRatio(out_type.Get(), MF_MT_FRAME_RATE, fps, 1);
  MFSetAttributeRatio(out_type.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
  out_type->SetUINT32(MF_MT_MPEG2_PROFILE, ToMfH264Profile(profile_));

  hr = mft_.transform->SetOutputType(output_stream_id_, out_type.Get(), 0);
  if (FAILED(hr)) {
    // Retry without explicit profile in case the IHV MFT enforces its own level/profile.
    out_type->DeleteItem(MF_MT_MPEG2_PROFILE);
    hr = mft_.transform->SetOutputType(output_stream_id_, out_type.Get(), 0);
  }
  if (FAILED(hr)) {
    RTC_LOG(LS_WARNING) << "MF H264 SetOutputType failed (" << width << "x"
                        << height << "@" << fps << "): hr=0x" << std::hex << hr;
    return fail("output", hr);
  }

  // 2) Set Input Type (NV12 matching exact dimensions & framerate).
  MfComPtr<IMFMediaType> in_type;
  bool input_set = false;
  for (DWORD idx = 0;; ++idx) {
    MfComPtr<IMFMediaType> cand;
    HRESULT enum_hr = mft_.transform->GetInputAvailableType(
        input_stream_id_, idx, cand.Put());
    if (FAILED(enum_hr)) break;
    GUID subtype = GUID_NULL;
    if (SUCCEEDED(cand->GetGUID(MF_MT_SUBTYPE, &subtype)) &&
        subtype == MFVideoFormat_NV12) {
      in_type = std::move(cand);
      break;
    }
  }
  if (!in_type) {
    hr = mf->create_media_type(in_type.Put());
    if (FAILED(hr)) return fail("input", hr);
    in_type->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    in_type->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
  }
  in_type->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
  MFSetAttributeSize(in_type.Get(), MF_MT_FRAME_SIZE, width, height);
  MFSetAttributeRatio(in_type.Get(), MF_MT_FRAME_RATE, fps, 1);
  MFSetAttributeRatio(in_type.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
  in_type->SetUINT32(MF_MT_DEFAULT_STRIDE, width);

  hr = mft_.transform->SetInputType(input_stream_id_, in_type.Get(), 0);
  if (FAILED(hr)) {
    // Some Intel/AMD D3D11 MFTs reject an explicit MF_MT_DEFAULT_STRIDE on input.
    in_type->DeleteItem(MF_MT_DEFAULT_STRIDE);
    hr = mft_.transform->SetInputType(input_stream_id_, in_type.Get(), 0);
  }
  if (SUCCEEDED(hr)) {
    input_set = true;
  }
  if (!input_set) {
    RTC_LOG(LS_WARNING) << "MF H264 SetInputType(NV12) failed: hr=0x"
                        << std::hex << hr;
    return fail("input", hr);
  }

  // Inspect output stream buffer ownership requirements.
  MFT_OUTPUT_STREAM_INFO out_stream_info = {};
  if (SUCCEEDED(mft_.transform->GetOutputStreamInfo(output_stream_id_,
                                                    &out_stream_info))) {
    mft_provides_output_samples_ =
        (out_stream_info.dwFlags &
         (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES |
          MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
    output_buffer_size_ = std::max<DWORD>(
        out_stream_info.cbSize,
        std::max<DWORD>(256 * 1024, (width * height * 3) / 2));
  } else {
    mft_provides_output_samples_ = false;
    output_buffer_size_ = std::max<DWORD>(256 * 1024, (width * height * 3) / 2);
  }

  // Re-apply low-latency & bitrate after media types (some AMD/Intel drivers reset them on SetInputType).
  if (codec_api_) {
    livekit_ffi::SetCodecApiBool(codec_api_.Get(),
                                 livekit_ffi::kCodecApiAvLowLatencyMode, true);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncMpvDefaultBPictureCount,
        0);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonMeanBitRate,
        target_bps);
    livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonMaxBitRate, max_bps);
  }

  // Start async event pump BEFORE NOTIFY_START_OF_STREAM so initial METransformNeedInput isn't missed.
  if (is_async_) {
    MfComPtr<IMFMediaEventGenerator> gen;
    if (FAILED(mft_.transform.As(&gen)) || !gen) {
      RTC_LOG(LS_WARNING)
          << "Async MF encoder missing IMFMediaEventGenerator.";
      return fail("events", E_NOINTERFACE);
    }
    event_queue_ = MfComPtr<MfAsyncEventQueue>(new MfAsyncEventQueue());
    if (!event_queue_->Start(gen.Get())) {
      RTC_LOG(LS_WARNING) << "Failed starting async MF event queue.";
      return fail("events", E_FAIL);
    }
  }

  hr = mft_.transform->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0);
  if (FAILED(hr) && hr != E_NOTIMPL) {
    RTC_LOG(LS_WARNING) << "MFT_MESSAGE_NOTIFY_BEGIN_STREAMING failed: hr=0x"
                        << std::hex << hr;
    return fail("start", hr);
  }
  hr = mft_.transform->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0);
  if (FAILED(hr) && hr != E_NOTIMPL) {
    RTC_LOG(LS_WARNING) << "MFT_MESSAGE_NOTIFY_START_OF_STREAM failed: hr=0x"
                        << std::hex << hr;
    return fail("start", hr);
  }

  return true;
}

bool MfH264EncoderImpl::RestartMft() {
  RTC_LOG(LS_WARNING) << "MF H264 encoder " << mft_.friendly_name
                      << " ignores keyframe requests; starting it again.";
  ReleaseMft();
  pending_meta_.clear();
  consecutive_timeouts_ = 0;
  keyframe_request_.Reset();
  return ConfigureMft(width_, height_, max_fps_, target_bps_,
                      std::max(max_bps_, target_bps_));
}

bool MfH264EncoderImpl::RenegotiateOutputType() {
  if (!mft_.transform) return false;
  MfComPtr<IMFMediaType> chosen;
  for (DWORD idx = 0;; ++idx) {
    MfComPtr<IMFMediaType> cand;
    HRESULT hr = mft_.transform->GetOutputAvailableType(output_stream_id_, idx,
                                                        cand.Put());
    if (FAILED(hr)) break;
    GUID subtype = GUID_NULL;
    if (SUCCEEDED(cand->GetGUID(MF_MT_SUBTYPE, &subtype)) &&
        subtype == MFVideoFormat_H264) {
      chosen = std::move(cand);
      break;
    }
  }
  if (!chosen) {
    if (FAILED(mft_.transform->GetOutputCurrentType(output_stream_id_,
                                                    chosen.Put())) ||
        !chosen) {
      return false;
    }
  }
  if (FAILED(mft_.transform->SetOutputType(output_stream_id_, chosen.Get(),
                                           0))) {
    return false;
  }
  MFT_OUTPUT_STREAM_INFO out_stream_info = {};
  if (SUCCEEDED(mft_.transform->GetOutputStreamInfo(output_stream_id_,
                                                    &out_stream_info))) {
    mft_provides_output_samples_ =
        (out_stream_info.dwFlags &
         (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES |
          MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES)) != 0;
    output_buffer_size_ = std::max<DWORD>(
        out_stream_info.cbSize,
        std::max<DWORD>(256 * 1024, (width_ * height_ * 3) / 2));
  }
  output_buf_.Reset();
  return true;
}

bool MfH264EncoderImpl::InitD3D11Surfaces(uint32_t width, uint32_t height) {
  if (!dxgi_.device) return false;
  UINT support = 0;
  if (FAILED(dxgi_.device->CheckFormatSupport(DXGI_FORMAT_NV12, &support)) ||
      (support & D3D11_FORMAT_SUPPORT_TEXTURE2D) == 0) {
    return false;
  }

  D3D11_TEXTURE2D_DESC staging_desc = {};
  staging_desc.Width = width;
  staging_desc.Height = height;
  staging_desc.MipLevels = 1;
  staging_desc.ArraySize = 1;
  staging_desc.Format = DXGI_FORMAT_NV12;
  staging_desc.SampleDesc.Count = 1;
  staging_desc.Usage = D3D11_USAGE_STAGING;
  staging_desc.CPUAccessFlags = D3D11_CPU_ACCESS_WRITE;

  if (FAILED(dxgi_.device->CreateTexture2D(&staging_desc, nullptr,
                                           staging_nv12_.Put()))) {
    return false;
  }

  D3D11_TEXTURE2D_DESC gpu_desc = staging_desc;
  gpu_desc.Usage = D3D11_USAGE_DEFAULT;
  gpu_desc.CPUAccessFlags = 0;
  gpu_desc.BindFlags = 0;

  for (size_t i = 0; i < kTextureRingSize; ++i) {
    if (FAILED(dxgi_.device->CreateTexture2D(&gpu_desc, nullptr,
                                             gpu_nv12_ring_[i].Put()))) {
      staging_nv12_.Reset();
      for (size_t j = 0; j < i; ++j) gpu_nv12_ring_[j].Reset();
      return false;
    }
  }
  ring_index_ = 0;
  return true;
}

bool MfH264EncoderImpl::BuildInputSample(
    const I420BufferInterface& i420,
    int64_t sample_time_100ns,
    int64_t sample_duration_100ns,
    MfComPtr<IMFSample>* sample_out) {
  const auto* mf = livekit_ffi::GetMfPlatApi();
  if (!mf) return false;
  MfComPtr<IMFSample> sample;
  if (FAILED(mf->create_sample(sample.Put())) || !sample) return false;
  sample->SetSampleTime(sample_time_100ns);
  sample->SetSampleDuration(sample_duration_100ns);

  if (use_d3d11_input_ && staging_nv12_ && dxgi_.context) {
    D3D11_MAPPED_SUBRESOURCE mapped = {};
    HRESULT hr = dxgi_.context->Map(staging_nv12_.Get(), 0, D3D11_MAP_WRITE, 0,
                                    &mapped);
    if (SUCCEEDED(hr) && mapped.pData) {
      uint8_t* dst_y = static_cast<uint8_t*>(mapped.pData);
      const int dst_stride = static_cast<int>(mapped.RowPitch);
      uint8_t* dst_uv = dst_y + static_cast<size_t>(dst_stride) * height_;
      libyuv::I420ToNV12(i420.DataY(), i420.StrideY(), i420.DataU(),
                         i420.StrideU(), i420.DataV(), i420.StrideV(), dst_y,
                         dst_stride, dst_uv, dst_stride,
                         static_cast<int>(width_), static_cast<int>(height_));
      dxgi_.context->Unmap(staging_nv12_.Get(), 0);

      ID3D11Texture2D* gpu_tex = gpu_nv12_ring_[ring_index_].Get();
      ring_index_ = (ring_index_ + 1) % kTextureRingSize;
      dxgi_.context->CopyResource(gpu_tex, staging_nv12_.Get());
      // Ensure CopyResource is flushed to the GPU queue before the video engine reads it.
      dxgi_.context->Flush();

      MfComPtr<IMFMediaBuffer> dxgi_buf;
      if (SUCCEEDED(mf->create_dxgi_surface_buffer(__uuidof(ID3D11Texture2D),
                                                   gpu_tex, 0, FALSE,
                                                   dxgi_buf.Put())) &&
          dxgi_buf) {
        MfComPtr<IMF2DBuffer> buf2d;
        DWORD len = 0;
        if (SUCCEEDED(dxgi_buf.As(&buf2d)) && buf2d &&
            SUCCEEDED(buf2d->GetContiguousLength(&len))) {
          dxgi_buf->SetCurrentLength(len);
        }
        sample->AddBuffer(dxgi_buf.Get());
        *sample_out = std::move(sample);
        return true;
      }
    }
    // Fall back to CPU NV12 buffer if D3D11 staging failed transiently.
    use_d3d11_input_ = false;
  }

  // Reusable 4-slot 2D NV12 memory buffer ring so async MFTs never race on an in-flight input.
  const DWORD nv12_size = (width_ * height_ * 3) / 2;
  auto& cpu_buf = cpu_input_ring_[cpu_ring_index_];
  cpu_ring_index_ = (cpu_ring_index_ + 1) % kTextureRingSize;
  if (!cpu_buf) {
    if (FAILED(mf->create_2d_media_buffer(width_, height_,
                                          MFVideoFormat_NV12.Data1, FALSE,
                                          cpu_buf.Put()))) {
      if (FAILED(mf->create_memory_buffer(nv12_size, cpu_buf.Put()))) {
        return false;
      }
    }
  }

  MfComPtr<IMF2DBuffer> buf2d;
  if (SUCCEEDED(cpu_buf.As(&buf2d)) && buf2d) {
    BYTE* scan0 = nullptr;
    LONG pitch = 0;
    if (FAILED(buf2d->Lock2D(&scan0, &pitch)) || !scan0 || pitch <= 0) {
      return false;
    }
    uint8_t* dst_y = scan0;
    uint8_t* dst_uv = dst_y + static_cast<size_t>(pitch) * height_;
    libyuv::I420ToNV12(i420.DataY(), i420.StrideY(), i420.DataU(),
                       i420.StrideU(), i420.DataV(), i420.StrideV(), dst_y,
                       pitch, dst_uv, pitch, static_cast<int>(width_),
                       static_cast<int>(height_));
    buf2d->Unlock2D();
    cpu_buf->SetCurrentLength(static_cast<DWORD>(pitch) * height_ * 3 / 2);
  } else {
    BYTE* data = nullptr;
    DWORD max_len = 0;
    if (FAILED(cpu_buf->Lock(&data, &max_len, nullptr)) || !data ||
        max_len < nv12_size) {
      return false;
    }
    uint8_t* dst_y = data;
    uint8_t* dst_uv = dst_y + static_cast<size_t>(width_) * height_;
    libyuv::I420ToNV12(i420.DataY(), i420.StrideY(), i420.DataU(),
                       i420.StrideU(), i420.DataV(), i420.StrideV(), dst_y,
                       static_cast<int>(width_), dst_uv,
                       static_cast<int>(width_), static_cast<int>(width_),
                       static_cast<int>(height_));
    cpu_buf->Unlock();
    cpu_buf->SetCurrentLength(nv12_size);
  }

  sample->AddBuffer(cpu_buf.Get());
  *sample_out = std::move(sample);
  return true;
}

int32_t MfH264EncoderImpl::RegisterEncodeCompleteCallback(
    EncodedImageCallback* callback) {
  callback_ = callback;
  return WEBRTC_VIDEO_CODEC_OK;
}

int32_t MfH264EncoderImpl::Release() {
  initialized_ = false;
  sending_ = false;
  ReleaseMft();
  pending_meta_.clear();
  cached_sps_.clear();
  cached_pps_.clear();
  is_baseline_ = false;
  return WEBRTC_VIDEO_CODEC_OK;
}

void MfH264EncoderImpl::ReleaseMft() {
  if (mft_.transform) {
    livekit_ffi::ContainDriver("encoder flush", false, [&] {
      mft_.transform->ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
      mft_.transform->ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
      return true;
    });
  }
  if (event_queue_) {
    event_queue_->Stop();
    event_queue_.Reset();
  }
  livekit_ffi::ContainDriver("encoder stop", false, [&] {
    codec_api_.Reset();
    mft_.Shutdown();
    return true;
  });

  staging_nv12_.Reset();
  for (size_t i = 0; i < kTextureRingSize; ++i) {
    gpu_nv12_ring_[i].Reset();
    cpu_input_ring_[i].Reset();
  }
  ring_index_ = 0;
  cpu_ring_index_ = 0;
  output_buf_.Reset();
  dxgi_.Reset();
  use_d3d11_input_ = false;
}

int32_t MfH264EncoderImpl::Encode(
    const VideoFrame& input_frame,
    const std::vector<VideoFrameType>* frame_types) {
  return livekit_ffi::ContainDriver(
      "encode", int32_t{WEBRTC_VIDEO_CODEC_ENCODER_FAILURE},
      [&] { return EncodeInternal(input_frame, frame_types); });
}

int32_t MfH264EncoderImpl::EncodeInternal(
    const VideoFrame& input_frame,
    const std::vector<VideoFrameType>* frame_types) {
  if (!initialized_ || !mft_.transform || !callback_) {
    return WEBRTC_VIDEO_CODEC_UNINITIALIZED;
  }
  if (!sending_) {
    return WEBRTC_VIDEO_CODEC_NO_OUTPUT;
  }
  if (frame_types && !frame_types->empty() &&
      (*frame_types)[0] == VideoFrameType::kEmptyFrame) {
    return WEBRTC_VIDEO_CODEC_NO_OUTPUT;
  }
  // It stands until a keyframe comes out, whatever happens to this picture.
  if (frame_types && !frame_types->empty() &&
      (*frame_types)[0] == VideoFrameType::kVideoFrameKey) {
    keyframe_request_.Ask();
  }

  ScopedComInit com;

  if (keyframe_request_.ShouldRestart(next_sample_time_100ns_) &&
      !RestartMft()) {
    return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
  }

  auto i420 = input_frame.video_frame_buffer()->ToI420();
  if (!i420) {
    return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
  }

  // Handle dynamic resolution changes gracefully by scaling to configured even dimensions.
  if (static_cast<uint32_t>(i420->width()) != width_ ||
      static_cast<uint32_t>(i420->height()) != height_) {
    auto scaled =
        I420Buffer::Create(static_cast<int>(width_), static_cast<int>(height_));
    scaled->ScaleFrom(*i420);
    i420 = scaled;
  }

  // Drain any outputs that arrived asynchronously before feeding the next frame.
  if (is_async_) {
    int32_t drain_rc = DrainAvailableOutputs(false, 0);
    if (drain_rc != WEBRTC_VIDEO_CODEC_OK) return drain_rc;
    if (event_queue_->HasError()) {
      RTC_LOG(LS_ERROR) << "MF H264 async error before input: hr=0x" << std::hex
                        << event_queue_->LastError();
      livekit_ffi::SetLastMfEncoderFailure(mft_.friendly_name, "event",
                                           event_queue_->LastError());
      return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
    }
    if (!event_queue_->ConsumeNeedInput(kAsyncNeedInputTimeoutMs)) {
      // Drain again in case output was blocking input slots.
      DrainAvailableOutputs(false, 0);
      if (!event_queue_->ConsumeNeedInput(50)) {
        consecutive_timeouts_ += 1;
        if (consecutive_timeouts_ >= kMaxConsecutiveTimeouts) {
          RTC_LOG(LS_ERROR)
              << "MF H264 encoder timed out waiting for METransformNeedInput.";
          livekit_ffi::SetLastMfEncoderFailure(mft_.friendly_name, "timeout",
                                               MF_E_NOTACCEPTING);
          return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
        }
        return WEBRTC_VIDEO_CODEC_NO_OUTPUT;
      }
    }
    consecutive_timeouts_ = 0;
  }

  if (keyframe_request_.TakeForce(next_sample_time_100ns_)) {
    const HRESULT force_hr = livekit_ffi::SetCodecApiUint32(
        codec_api_.Get(), livekit_ffi::kCodecApiAvEncVideoForceKeyFrame, 1);
    if (FAILED(force_hr)) {
      RTC_LOG(LS_WARNING) << "MF H264 encoder refused a keyframe request: hr=0x"
                          << std::hex << force_hr;
    }
  }

  const int64_t duration_100ns = 10'000'000LL / std::max<uint32_t>(1, max_fps_);
  const int64_t sample_time = next_sample_time_100ns_;
  next_sample_time_100ns_ += duration_100ns;

  MfComPtr<IMFSample> sample;
  if (!BuildInputSample(*i420, sample_time, duration_100ns, &sample)) {
    return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
  }

  PendingFrameMeta meta;
  meta.sample_time_100ns = sample_time;
  meta.rtp_timestamp = input_frame.rtp_timestamp();
  meta.ntp_time_ms = input_frame.ntp_time_ms();
  meta.capture_time_ms = input_frame.render_time_ms();
  meta.rotation = input_frame.rotation();
  meta.color_space = input_frame.color_space();
  pending_meta_.push_back(meta);
  if (pending_meta_.size() > kMaxPendingMeta) {
    pending_meta_.pop_front();
  }

  HRESULT hr = mft_.transform->ProcessInput(input_stream_id_, sample.Get(), 0);
  if (hr == MF_E_NOTACCEPTING) {
    // Output queue full: drain outputs and retry input once.
    int32_t drain_rc = DrainAvailableOutputs(false, 0);
    if (drain_rc != WEBRTC_VIDEO_CODEC_OK) return drain_rc;
    hr = mft_.transform->ProcessInput(input_stream_id_, sample.Get(), 0);
  }
  if (FAILED(hr)) {
    // If D3D11 surface was rejected on the first frame, fall back once to CPU NV12 buffer.
    if (use_d3d11_input_) {
      RTC_LOG(LS_INFO)
          << "MF H264 ProcessInput rejected DXGI surface (hr=0x" << std::hex
          << hr << "); switching to CPU NV12 input buffer.";
      use_d3d11_input_ = false;
      sample.Reset();
      if (BuildInputSample(*i420, sample_time, duration_100ns, &sample)) {
        hr = mft_.transform->ProcessInput(input_stream_id_, sample.Get(), 0);
      }
    }
    if (FAILED(hr)) {
      RTC_LOG(LS_ERROR) << "MF H264 ProcessInput failed: hr=0x" << std::hex
                        << hr;
      livekit_ffi::SetLastMfEncoderFailure(mft_.friendly_name, "feed", hr);
      return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
    }
  }

  return DrainAvailableOutputs(true, kAsyncOutputWaitMs);
}

int32_t MfH264EncoderImpl::DrainAvailableOutputs(bool wait_for_one,
                                                 int wait_ms) {
  bool waited = false;
  for (;;) {
    if (is_async_) {
      bool has_output = event_queue_->TryConsumeHaveOutput();
      if (!has_output && wait_for_one && !waited) {
        waited = true;
        has_output = event_queue_->WaitForHaveOutput(wait_ms);
      }
      if (!has_output) {
        if (event_queue_->HasError()) {
          return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
        }
        return WEBRTC_VIDEO_CODEC_OK;
      }
    }

    MFT_OUTPUT_DATA_BUFFER out_data = {};
    out_data.dwStreamID = output_stream_id_;
    MfComPtr<IMFSample> owned_sample;
    if (!mft_provides_output_samples_) {
      const auto* mf = livekit_ffi::GetMfPlatApi();
      if (!mf || FAILED(mf->create_sample(owned_sample.Put()))) {
        return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
      }
      if (!output_buf_) {
        if (FAILED(mf->create_memory_buffer(output_buffer_size_,
                                            output_buf_.Put()))) {
          return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
        }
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
      // Media Foundation requires SetOutputType renegotiation before calling ProcessOutput again
      // (async IHV encoders such as Intel QSV signal stream change on their first output).
      if (!RenegotiateOutputType()) {
        RTC_LOG(LS_ERROR)
            << "MF H264 encoder failed RenegotiateOutputType on stream change.";
        return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
      }
      waited = false;
      continue;
    }
    if (FAILED(hr)) {
      if (mft_provides_output_samples_ && out_data.pSample) {
        out_data.pSample->Release();
      }
      RTC_LOG(LS_ERROR) << "MF H264 ProcessOutput failed: hr=0x" << std::hex
                        << hr;
      livekit_ffi::SetLastMfEncoderFailure(mft_.friendly_name, "encode", hr);
      return WEBRTC_VIDEO_CODEC_ENCODER_FAILURE;
    }

    int32_t emit_rc = WEBRTC_VIDEO_CODEC_OK;
    if (out_data.pSample) {
      emit_rc = EmitEncodedSample(out_data.pSample);
      if (mft_provides_output_samples_) {
        out_data.pSample->Release();
      }
    }
    if (emit_rc != WEBRTC_VIDEO_CODEC_OK) {
      return emit_rc;
    }

    // On async MFT, loop back to the top where TryConsumeHaveOutput() checks if
    // another output event is already queued; on sync MFT, loop until NEED_MORE_INPUT.
    wait_for_one = false;
  }
}

void MfH264EncoderImpl::CacheAndMaybePrependSpsPps(const uint8_t* data,
                                                   size_t size,
                                                   std::vector<uint8_t>* out,
                                                   bool* is_keyframe) {
  *is_keyframe = false;
  bool has_sps = false;
  bool has_pps = false;
  auto nalus = H264::FindNaluIndices(ArrayView<const uint8_t>(data, size));
  for (const auto& nalu : nalus) {
    if (nalu.payload_start_offset >= size) continue;
    H264::NaluType type = H264::ParseNaluType(data[nalu.payload_start_offset]);
    const size_t nalu_total =
        (nalu.payload_start_offset - nalu.start_offset) + nalu.payload_size;
    if (nalu.start_offset + nalu_total > size) continue;
    if (type == H264::kSps) {
      has_sps = true;
      // What the encoder really gives, not what it was asked for: 66 is Baseline.
      is_baseline_ = nalu.payload_size > 1 && data[nalu.payload_start_offset + 1] == 66;
      cached_sps_.assign(data + nalu.start_offset,
                         data + nalu.start_offset + nalu_total);
    } else if (type == H264::kPps) {
      has_pps = true;
      cached_pps_.assign(data + nalu.start_offset,
                         data + nalu.start_offset + nalu_total);
    } else if (type == H264::kIdr) {
      *is_keyframe = true;
    }
  }

  out->clear();
  if (*is_keyframe && (!has_sps || !has_pps) && !cached_sps_.empty() &&
      !cached_pps_.empty()) {
    if (!has_sps) {
      livekit_ffi::AppendForE2ee(cached_sps_.data(), cached_sps_.size(), is_baseline_, out);
    }
    if (!has_pps) {
      livekit_ffi::AppendForE2ee(cached_pps_.data(), cached_pps_.size(), is_baseline_, out);
    }
  }
  livekit_ffi::AppendForE2ee(data, size, is_baseline_, out);
}

int32_t MfH264EncoderImpl::EmitEncodedSample(IMFSample* sample) {
  MfComPtr<IMFMediaBuffer> contiguous;
  HRESULT hr = sample->ConvertToContiguousBuffer(contiguous.Put());
  if (FAILED(hr) || !contiguous) {
    return WEBRTC_VIDEO_CODEC_OK;
  }

  BYTE* raw = nullptr;
  DWORD len = 0;
  hr = contiguous->Lock(&raw, nullptr, &len);
  if (FAILED(hr) || !raw || len == 0) {
    if (SUCCEEDED(hr)) contiguous->Unlock();
    return WEBRTC_VIDEO_CODEC_OK;
  }

  bool is_keyframe = false;
  CacheAndMaybePrependSpsPps(raw, static_cast<size_t>(len), &packet_scratch_,
                             &is_keyframe);
  contiguous->Unlock();

  if (packet_scratch_.empty()) {
    return WEBRTC_VIDEO_CODEC_OK;
  }

  // Match sample timestamp to exact input VideoFrame metadata.
  int64_t out_ts = -1;
  sample->GetSampleTime(&out_ts);
  PendingFrameMeta meta;
  if (!pending_meta_.empty()) {
    auto it = std::find_if(pending_meta_.begin(), pending_meta_.end(),
                           [out_ts](const PendingFrameMeta& m) {
                             return m.sample_time_100ns == out_ts;
                           });
    if (it != pending_meta_.end()) {
      meta = *it;
      pending_meta_.erase(pending_meta_.begin(), std::next(it));
    } else {
      meta = pending_meta_.front();
      pending_meta_.pop_front();
    }
    keyframe_request_.OnEncoded(meta.sample_time_100ns, is_keyframe);
  }

  encoded_image_._encodedWidth = width_;
  encoded_image_._encodedHeight = height_;
  encoded_image_.SetRtpTimestamp(meta.rtp_timestamp);
  encoded_image_.SetSimulcastIndex(0);
  encoded_image_.ntp_time_ms_ = meta.ntp_time_ms;
  encoded_image_.capture_time_ms_ = meta.capture_time_ms;
  encoded_image_.rotation_ = meta.rotation;
  encoded_image_.content_type_ = VideoContentType::UNSPECIFIED;
  encoded_image_.timing_.flags = VideoSendTiming::kInvalid;
  encoded_image_._frameType =
      is_keyframe ? VideoFrameType::kVideoFrameKey
                  : VideoFrameType::kVideoFrameDelta;
  encoded_image_.SetColorSpace(meta.color_space);
  encoded_image_.SetEncodedData(
      EncodedImageBuffer::Create(packet_scratch_.data(), packet_scratch_.size()));
  encoded_image_.set_size(packet_scratch_.size());

  h264_bitstream_parser_.ParseBitstream(encoded_image_);
  encoded_image_.qp_ = h264_bitstream_parser_.GetLastSliceQp().value_or(-1);

  CodecSpecificInfo codec_info;
  codec_info.codecType = kVideoCodecH264;
  codec_info.codecSpecific.H264.packetization_mode = packetization_mode_;

  const auto result = callback_->OnEncodedImage(encoded_image_, &codec_info);
  if (result.error != EncodedImageCallback::Result::OK) {
    RTC_LOG(LS_WARNING) << "MF H264 OnEncodedImage returned " << result.error;
  }
  return WEBRTC_VIDEO_CODEC_OK;
}

void MfH264EncoderImpl::SetRates(const RateControlParameters& parameters) {
  if (!initialized_) return;
  if (!std::isfinite(parameters.framerate_fps) ||
      parameters.framerate_fps < 1.0) {
    return;
  }
  const uint32_t new_bps = parameters.bitrate.get_sum_bps();
  if (new_bps == 0) {
    sending_ = false;
    return;
  }

  if (!sending_) {
    // Request an IDR keyframe when resuming from a dynacast pause.
    keyframe_request_.Ask();
  }
  sending_ = true;

  const uint32_t new_fps = static_cast<uint32_t>(std::clamp(
      std::round(parameters.framerate_fps), 1.0, 120.0));
  if (codec_api_ && new_bps != target_bps_) {
    livekit_ffi::ContainDriver("encoder rate", false, [&] {
      livekit_ffi::SetCodecApiUint32(
          codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonMeanBitRate,
          new_bps);
      const uint32_t peak_bps = std::max(new_bps, new_bps + new_bps / 5);
      livekit_ffi::SetCodecApiUint32(
          codec_api_.Get(), livekit_ffi::kCodecApiAvEncCommonMaxBitRate,
          peak_bps);
      return true;
    });
  }
  target_bps_ = new_bps;
  max_fps_ = new_fps;
  codec_.maxFramerate = new_fps;
  codec_.maxBitrate = new_bps / 1000;
}

VideoEncoder::EncoderInfo MfH264EncoderImpl::GetEncoderInfo() const {
  EncoderInfo info;
  info.supports_native_handle = false;
  info.implementation_name = "MediaFoundation H264 HW Encoder";
  info.scaling_settings = VideoEncoder::ScalingSettings::kOff;
  info.is_hardware_accelerated = true;
  info.supports_simulcast = false;
  info.preferred_pixel_formats = {VideoFrameBuffer::Type::kI420};
  return info;
}

}  // namespace webrtc

#endif  // defined(_WIN32)
