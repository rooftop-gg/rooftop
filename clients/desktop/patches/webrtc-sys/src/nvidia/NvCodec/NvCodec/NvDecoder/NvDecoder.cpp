// Copyright 2026 Solar Beam SAS
// SPDX-License-Identifier: Apache-2.0
//
// Clean-room NVDEC hardware decoder wrapper built directly against NVIDIA's
// MIT-licensed nvcuvid.h and cuviddec.h headers.

#include "NvDecoder/NvDecoder.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <limits>

namespace {

constexpr unsigned int kMaxSupportedDim = 8192;
constexpr int kMaxBufferedFrames = 32;

bool CheckedMulSize(size_t a, size_t b, size_t* out) {
  if (a != 0 && b > std::numeric_limits<size_t>::max() / a) {
    return false;
  }
  *out = a * b;
  return true;
}

class ScopedCudaContext {
 public:
  explicit ScopedCudaContext(CUcontext ctx) : ok_(false) {
    if (ctx && cuCtxPushCurrent(ctx) == CUDA_SUCCESS) {
      ok_ = true;
    }
  }
  ~ScopedCudaContext() {
    if (ok_) {
      cuCtxPopCurrent(nullptr);
    }
  }
  bool ok() const { return ok_; }

 private:
  bool ok_;
};

class ScopedCuvidLock {
 public:
  explicit ScopedCuvidLock(CUvideoctxlock lock) : lock_(lock), locked_(false) {
    if (lock_ && cuvidCtxLock(lock_, 0) == CUDA_SUCCESS) {
      locked_ = true;
    }
  }
  ~ScopedCuvidLock() {
    if (locked_) {
      cuvidCtxUnlock(lock_, 0);
    }
  }

 private:
  CUvideoctxlock lock_;
  bool locked_;
};

class ScopedMappedVideoFrame {
 public:
  ScopedMappedVideoFrame(CUvideodecoder decoder,
                         CUvideoctxlock lock,
                         unsigned long long dev_ptr)
      : decoder_(decoder), lock_(lock), dev_ptr_(dev_ptr) {}
  ~ScopedMappedVideoFrame() {
    if (decoder_ && dev_ptr_) {
      ScopedCuvidLock guard(lock_);
      cuvidUnmapVideoFrame(decoder_, dev_ptr_);
    }
  }

  ScopedMappedVideoFrame(const ScopedMappedVideoFrame&) = delete;
  ScopedMappedVideoFrame& operator=(const ScopedMappedVideoFrame&) = delete;

 private:
  CUvideodecoder decoder_;
  CUvideoctxlock lock_;
  unsigned long long dev_ptr_;
};

cudaVideoSurfaceFormat SelectOutputFormat(cudaVideoChromaFormat chroma,
                                          unsigned char bit_depth_minus8) {
  if (chroma == cudaVideoChromaFormat_444) {
    return bit_depth_minus8 > 0 ? cudaVideoSurfaceFormat_YUV444_16Bit
                                : cudaVideoSurfaceFormat_YUV444;
  }
  return bit_depth_minus8 > 0 ? cudaVideoSurfaceFormat_P016
                              : cudaVideoSurfaceFormat_NV12;
}

int NumChromaPlanesFor(cudaVideoSurfaceFormat fmt) {
  switch (fmt) {
    case cudaVideoSurfaceFormat_NV12:
    case cudaVideoSurfaceFormat_P016:
      return 1;
    case cudaVideoSurfaceFormat_YUV444:
    case cudaVideoSurfaceFormat_YUV444_16Bit:
      return 2;
    default:
      return 1;
  }
}

int ChromaHeightFor(cudaVideoSurfaceFormat fmt, int height) {
  switch (fmt) {
    case cudaVideoSurfaceFormat_NV12:
    case cudaVideoSurfaceFormat_P016:
      return (height + 1) / 2;
    case cudaVideoSurfaceFormat_YUV444:
    case cudaVideoSurfaceFormat_YUV444_16Bit:
      return height;
    default:
      return (height + 1) / 2;
  }
}

}  // namespace

NvDecoder::NvDecoder(CUcontext cu_context,
                     bool use_device_frame,
                     cudaVideoCodec codec,
                     bool low_latency,
                     bool device_frame_pitched,
                     const Rect* crop_rect,
                     const Dim* resize_dim,
                     bool /*extract_user_sei*/,
                     int max_width,
                     int max_height,
                     unsigned int clk_rate,
                     bool force_zero_latency)
    : cu_context_(cu_context),
      use_device_frame_(use_device_frame),
      device_frame_pitched_(device_frame_pitched),
      codec_(codec),
      max_width_(max_width > 0 ? static_cast<unsigned int>(max_width) : 0),
      max_height_(max_height > 0 ? static_cast<unsigned int>(max_height) : 0) {
  if (crop_rect) {
    crop_rect_ = *crop_rect;
  }
  if (resize_dim) {
    resize_dim_ = *resize_dim;
  }

  if (cuvidCtxLockCreate(&ctx_lock_, cu_context_) != CUDA_SUCCESS) {
    std::fprintf(stderr, "NvDecoder: cuvidCtxLockCreate failed\n");
    return;
  }

  CUVIDPARSERPARAMS parser_params = {};
  parser_params.CodecType = codec_;
  parser_params.ulMaxNumDecodeSurfaces = 1;
  parser_params.ulClockRate = clk_rate;
  parser_params.ulErrorThreshold = 100;
  parser_params.ulMaxDisplayDelay = (low_latency || force_zero_latency) ? 0 : 4;
  parser_params.pUserData = this;
  parser_params.pfnSequenceCallback = HandleVideoSequenceProc;
  parser_params.pfnDecodePicture = HandlePictureDecodeProc;
  parser_params.pfnDisplayPicture = HandlePictureDisplayProc;

  if (cuvidCreateVideoParser(&parser_, &parser_params) != CUDA_SUCCESS) {
    std::fprintf(stderr, "NvDecoder: cuvidCreateVideoParser failed\n");
    parser_ = nullptr;
  }
}

NvDecoder::~NvDecoder() {
  if (parser_) {
    cuvidDestroyVideoParser(parser_);
    parser_ = nullptr;
  }
  DestroyDecoderOnly();
  FreeDeviceFrames();
  FreeHostFrames();
  frame_meta_.clear();
  if (ctx_lock_) {
    cuvidCtxLockDestroy(ctx_lock_);
    ctx_lock_ = nullptr;
  }
}

void NvDecoder::DestroyDecoderOnly() {
  if (!decoder_) {
    return;
  }
  ScopedCudaContext ctx(cu_context_);
  ScopedCuvidLock lock(ctx_lock_);
  cuvidDestroyDecoder(decoder_);
  decoder_ = nullptr;
}

void NvDecoder::FreeHostFrames() {
  if (host_frames_.empty()) {
    return;
  }
  ScopedCudaContext ctx(cu_context_);
  for (HostFrame& frame : host_frames_) {
    if (frame.data) {
      cuMemFreeHost(frame.data);
    }
  }
  host_frames_.clear();
}

void NvDecoder::FreeDeviceFrames() {
  if (device_frames_.empty()) {
    return;
  }
  ScopedCudaContext ctx(cu_context_);
  for (CUdeviceptr ptr : device_frames_) {
    if (ptr) {
      cuMemFree(ptr);
    }
  }
  device_frames_.clear();
  device_frame_bytes_.clear();
  device_frame_pitches_.clear();
}

int CUDAAPI NvDecoder::HandleVideoSequenceProc(void* user_data,
                                               CUVIDEOFORMAT* video_format) {
  if (!user_data) {
    return 0;
  }
  try {
    return static_cast<NvDecoder*>(user_data)->HandleVideoSequence(video_format);
  } catch (...) {
    return 0;
  }
}

int CUDAAPI NvDecoder::HandlePictureDecodeProc(void* user_data,
                                               CUVIDPICPARAMS* pic_params) {
  if (!user_data) {
    return 0;
  }
  try {
    return static_cast<NvDecoder*>(user_data)->HandlePictureDecode(pic_params);
  } catch (...) {
    return 0;
  }
}

int CUDAAPI NvDecoder::HandlePictureDisplayProc(void* user_data,
                                                CUVIDPARSERDISPINFO* disp_info) {
  if (!user_data) {
    return 0;
  }
  try {
    return static_cast<NvDecoder*>(user_data)->HandlePictureDisplay(disp_info);
  } catch (...) {
    return 0;
  }
}

int NvDecoder::HandleVideoSequence(CUVIDEOFORMAT* fmt) {
  if (!fmt) {
    return 0;
  }

  // Strictly validate untrusted bitstream dimensions and bit depth before any signed/short casts.
  if (fmt->coded_width < 2 || fmt->coded_height < 2 ||
      fmt->coded_width > kMaxSupportedDim ||
      fmt->coded_height > kMaxSupportedDim ||
      fmt->bit_depth_luma_minus8 > 8) {
    std::fprintf(stderr,
                 "NvDecoder: rejected invalid bitstream dimensions %ux%u (bit_depth_minus8=%u)\n",
                 fmt->coded_width, fmt->coded_height,
                 static_cast<unsigned int>(fmt->bit_depth_luma_minus8));
    return 0;
  }

  const int coded_w = static_cast<int>(fmt->coded_width);
  const int coded_h = static_cast<int>(fmt->coded_height);
  const int num_decode_surfaces = std::clamp<int>(
      static_cast<int>(fmt->min_num_decode_surfaces), 1, 64);

  const cudaVideoSurfaceFormat next_output_format =
      SelectOutputFormat(fmt->chroma_format, fmt->bit_depth_luma_minus8);
  const int next_bpp = fmt->bit_depth_luma_minus8 > 0 ? 2 : 1;

  int disp_left = fmt->display_area.left;
  int disp_top = fmt->display_area.top;
  int disp_right = fmt->display_area.right;
  int disp_bottom = fmt->display_area.bottom;
  if (crop_rect_.r > crop_rect_.l && crop_rect_.b > crop_rect_.t) {
    disp_left = crop_rect_.l;
    disp_top = crop_rect_.t;
    disp_right = crop_rect_.r;
    disp_bottom = crop_rect_.b;
  }
  if (disp_left < 0 || disp_top < 0 || disp_right <= disp_left ||
      disp_bottom <= disp_top || disp_right > coded_w ||
      disp_bottom > coded_h) {
    disp_left = 0;
    disp_top = 0;
    disp_right = coded_w;
    disp_bottom = coded_h;
  }

  const int disp_w = disp_right - disp_left;
  const int disp_h = disp_bottom - disp_top;
  const int target_w =
      (resize_dim_.w > 0 && resize_dim_.h > 0) ? resize_dim_.w : disp_w;
  const int target_h =
      (resize_dim_.w > 0 && resize_dim_.h > 0) ? resize_dim_.h : disp_h;
  if (target_w < 2 || target_h < 2 ||
      static_cast<unsigned int>(target_w) > kMaxSupportedDim ||
      static_cast<unsigned int>(target_h) > kMaxSupportedDim) {
    return 0;
  }
  const int aligned_w = (target_w + 1) & ~1;
  const int aligned_h = (target_h + 1) & ~1;
  if (aligned_w < 2 || aligned_h < 2 ||
      static_cast<unsigned int>(aligned_w) > kMaxSupportedDim ||
      static_cast<unsigned int>(aligned_h) > kMaxSupportedDim) {
    return 0;
  }

  // Query hardware decoder caps BEFORE mutating decoder state or allocating surfaces.
  CUVIDDECODECAPS caps = {};
  caps.eCodecType = fmt->codec;
  caps.eChromaFormat = fmt->chroma_format;
  caps.nBitDepthMinus8 = static_cast<unsigned int>(fmt->bit_depth_luma_minus8);
  {
    ScopedCudaContext ctx(cu_context_);
    if (!ctx.ok()) {
      return 0;
    }
    if (cuvidGetDecoderCaps(&caps) != CUDA_SUCCESS || !caps.bIsSupported) {
      std::fprintf(stderr, "NvDecoder: codec %d not supported by GPU\n",
                   static_cast<int>(fmt->codec));
      return 0;
    }
    if (fmt->coded_width < caps.nMinWidth ||
        fmt->coded_height < caps.nMinHeight ||
        fmt->coded_width > caps.nMaxWidth ||
        fmt->coded_height > caps.nMaxHeight) {
      std::fprintf(stderr,
                   "NvDecoder: dimensions %ux%u outside GPU caps [%u..%u]x[%u..%u]\n",
                   fmt->coded_width, fmt->coded_height, caps.nMinWidth,
                   caps.nMaxWidth, caps.nMinHeight, caps.nMaxHeight);
      return 0;
    }
    const uint64_t mb_count =
        (static_cast<uint64_t>(fmt->coded_width) * fmt->coded_height) / 256ULL;
    if (caps.nMaxMBCount > 0 && mb_count > caps.nMaxMBCount) {
      std::fprintf(stderr, "NvDecoder: macroblock count exceeds GPU limit\n");
      return 0;
    }
    if ((caps.nOutputFormatMask &
         (1u << static_cast<unsigned int>(next_output_format))) == 0) {
      std::fprintf(stderr, "NvDecoder: output format %d unsupported by GPU\n",
                   static_cast<int>(next_output_format));
      return 0;
    }
  }

  const bool geometry_changed = (aligned_w != width_) ||
                                (aligned_h != height_) ||
                                (next_output_format != output_format_) ||
                                (next_bpp != bpp_);

  const bool can_reconfigure =
      decoder_ != nullptr &&
      codec_ == fmt->codec &&
      chroma_format_ == fmt->chroma_format &&
      bit_depth_minus8_ == static_cast<int>(fmt->bit_depth_luma_minus8) &&
      fmt->coded_width <= max_width_ &&
      fmt->coded_height <= max_height_;

  if (can_reconfigure) {
    CUVIDRECONFIGUREDECODERINFO reconfig = {};
    reconfig.ulWidth = fmt->coded_width;
    reconfig.ulHeight = fmt->coded_height;
    reconfig.ulTargetWidth = static_cast<unsigned int>(aligned_w);
    reconfig.ulTargetHeight = static_cast<unsigned int>(aligned_h);
    reconfig.ulNumDecodeSurfaces = static_cast<unsigned int>(num_decode_surfaces);
    reconfig.display_area.left = static_cast<short>(disp_left);
    reconfig.display_area.top = static_cast<short>(disp_top);
    reconfig.display_area.right = static_cast<short>(disp_right);
    reconfig.display_area.bottom = static_cast<short>(disp_bottom);
    reconfig.target_rect.left = 0;
    reconfig.target_rect.top = 0;
    reconfig.target_rect.right = static_cast<short>(aligned_w);
    reconfig.target_rect.bottom = static_cast<short>(aligned_h);

    ScopedCudaContext ctx(cu_context_);
    ScopedCuvidLock lock(ctx_lock_);
    const CUresult res = cuvidReconfigureDecoder(decoder_, &reconfig);
    if (res == CUDA_SUCCESS) {
      if (geometry_changed) {
        // Drop any pre-reconfiguration buffered frames from this Decode() call so callers
        // never read an undersized old frame using the new larger width/height/pitch.
        decoded_count_ = 0;
        returned_count_ = 0;
      }
      video_format_ = *fmt;
      coded_width_ = fmt->coded_width;
      coded_height_ = fmt->coded_height;
      width_ = aligned_w;
      height_ = aligned_h;
      surface_height_ = aligned_h;
      output_format_ = next_output_format;
      bpp_ = next_bpp;
      num_chroma_planes_ = NumChromaPlanesFor(output_format_);
      chroma_height_ = ChromaHeightFor(output_format_, height_);
      output_pitch_ = width_ * bpp_;
      return num_decode_surfaces;
    }
    // Fall through to full recreate if hardware rejected in-place reconfigure.
    cuvidDestroyDecoder(decoder_);
    decoder_ = nullptr;
  } else if (decoder_) {
    DestroyDecoderOnly();
  }

  const unsigned int next_max_w = std::max(max_width_, fmt->coded_width);
  const unsigned int next_max_h = std::max(max_height_, fmt->coded_height);

  CUVIDDECODECREATEINFO create_info = {};
  create_info.CodecType = fmt->codec;
  create_info.ChromaFormat = fmt->chroma_format;
  create_info.OutputFormat = next_output_format;
  create_info.bitDepthMinus8 = static_cast<unsigned long>(fmt->bit_depth_luma_minus8);
  create_info.DeinterlaceMode = fmt->progressive_sequence
                                    ? cudaVideoDeinterlaceMode_Weave
                                    : cudaVideoDeinterlaceMode_Adaptive;
  create_info.ulNumOutputSurfaces = 2;
  create_info.ulCreationFlags = cudaVideoCreate_PreferCUVID;
  create_info.ulNumDecodeSurfaces = static_cast<unsigned long>(num_decode_surfaces);
  create_info.vidLock = ctx_lock_;
  create_info.ulWidth = fmt->coded_width;
  create_info.ulHeight = fmt->coded_height;
  create_info.ulMaxWidth = next_max_w;
  create_info.ulMaxHeight = next_max_h;
  create_info.display_area.left = static_cast<short>(disp_left);
  create_info.display_area.top = static_cast<short>(disp_top);
  create_info.display_area.right = static_cast<short>(disp_right);
  create_info.display_area.bottom = static_cast<short>(disp_bottom);
  create_info.ulTargetWidth = static_cast<unsigned long>(aligned_w);
  create_info.ulTargetHeight = static_cast<unsigned long>(aligned_h);
  create_info.target_rect.left = 0;
  create_info.target_rect.top = 0;
  create_info.target_rect.right = static_cast<short>(aligned_w);
  create_info.target_rect.bottom = static_cast<short>(aligned_h);

  ScopedCudaContext ctx(cu_context_);
  ScopedCuvidLock lock(ctx_lock_);
  if (cuvidCreateDecoder(&decoder_, &create_info) != CUDA_SUCCESS) {
    std::fprintf(stderr, "NvDecoder: cuvidCreateDecoder failed\n");
    decoder_ = nullptr;
    return 0;
  }

  if (geometry_changed) {
    decoded_count_ = 0;
    returned_count_ = 0;
  }
  video_format_ = *fmt;
  codec_ = fmt->codec;
  chroma_format_ = fmt->chroma_format;
  bit_depth_minus8_ = static_cast<int>(fmt->bit_depth_luma_minus8);
  output_format_ = next_output_format;
  bpp_ = next_bpp;
  coded_width_ = fmt->coded_width;
  coded_height_ = fmt->coded_height;
  max_width_ = next_max_w;
  max_height_ = next_max_h;
  width_ = aligned_w;
  height_ = aligned_h;
  surface_height_ = aligned_h;
  num_chroma_planes_ = NumChromaPlanesFor(output_format_);
  chroma_height_ = ChromaHeightFor(output_format_, height_);
  output_pitch_ = width_ * bpp_;

  return num_decode_surfaces;
}

int NvDecoder::HandlePictureDecode(CUVIDPICPARAMS* pic_params) {
  if (!decoder_ || !pic_params) {
    return 0;
  }
  ScopedCudaContext ctx(cu_context_);
  ScopedCuvidLock lock(ctx_lock_);
  if (cuvidDecodePicture(decoder_, pic_params) != CUDA_SUCCESS) {
    return 0;
  }
  return 1;
}

int NvDecoder::HandlePictureDisplay(CUVIDPARSERDISPINFO* disp_info) {
  if (!decoder_ || !disp_info || width_ <= 0 || height_ <= 0 ||
      bpp_ <= 0 || surface_height_ < height_) {
    return 0;
  }
  if (decoded_count_ < 0 || decoded_count_ >= kMaxBufferedFrames ||
      (host_slots_ > 0 && decoded_count_ >= host_slots_ - 1)) {
    return 0;
  }

  CUVIDPROCPARAMS proc_params = {};
  proc_params.progressive_frame = disp_info->progressive_frame;
  proc_params.second_field = 0;
  proc_params.top_field_first = disp_info->top_field_first;
  proc_params.unpaired_field = disp_info->repeat_first_field < 0 ? 1 : 0;

  ScopedCudaContext ctx(cu_context_);
  if (!ctx.ok()) {
    return 0;
  }

  unsigned long long src_dev_ptr = 0;
  unsigned int src_pitch = 0;
  {
    ScopedCuvidLock lock(ctx_lock_);
    if (cuvidMapVideoFrame(decoder_, disp_info->picture_index, &src_dev_ptr,
                           &src_pitch, &proc_params) != CUDA_SUCCESS) {
      return 0;
    }
  }
  // RAII unmap guarantees the NVDEC surface is ALWAYS released even on std::bad_alloc.
  ScopedMappedVideoFrame mapped_guard(decoder_, ctx_lock_, src_dev_ptr);

  size_t row_bytes = 0;
  if (!CheckedMulSize(static_cast<size_t>(width_), static_cast<size_t>(bpp_),
                      &row_bytes) ||
      row_bytes == 0 || src_pitch < row_bytes) {
    return 0;
  }
  const size_t total_rows =
      static_cast<size_t>(height_) +
      static_cast<size_t>(chroma_height_) *
          static_cast<size_t>(num_chroma_planes_);
  size_t packed_bytes = 0;
  if (!CheckedMulSize(row_bytes, total_rows, &packed_bytes) ||
      packed_bytes == 0) {
    return 0;
  }

  const size_t frame_index = static_cast<size_t>(decoded_count_);
  size_t host_slot = frame_index;
  size_t slot_pitch = row_bytes;
  bool copy_ok = true;

  if (use_device_frame_) {
    if (device_frames_.size() <= frame_index) {
      device_frames_.resize(frame_index + 1, 0);
      device_frame_bytes_.resize(frame_index + 1, 0);
      device_frame_pitches_.resize(frame_index + 1, 0);
    }

    bool need_alloc = (device_frames_[frame_index] == 0);
    if (!need_alloc) {
      const size_t cur_pitch = device_frame_pitches_[frame_index];
      size_t required_for_slot = 0;
      if (device_frame_pitched_) {
        need_alloc = (cur_pitch < row_bytes) ||
                     !CheckedMulSize(cur_pitch, total_rows, &required_for_slot) ||
                     (device_frame_bytes_[frame_index] < required_for_slot);
      } else {
        need_alloc = (cur_pitch != row_bytes) ||
                     (device_frame_bytes_[frame_index] < packed_bytes);
      }
    }

    if (need_alloc) {
      if (device_frames_[frame_index]) {
        cuMemFree(device_frames_[frame_index]);
        device_frames_[frame_index] = 0;
        device_frame_bytes_[frame_index] = 0;
        device_frame_pitches_[frame_index] = 0;
      }
      if (device_frame_pitched_) {
        size_t alloc_pitch = 0;
        if (cuMemAllocPitch(&device_frames_[frame_index], &alloc_pitch,
                            row_bytes, total_rows, 16) != CUDA_SUCCESS) {
          copy_ok = false;
        } else {
          size_t alloc_bytes = 0;
          if (alloc_pitch < row_bytes ||
              !CheckedMulSize(alloc_pitch, total_rows, &alloc_bytes)) {
            cuMemFree(device_frames_[frame_index]);
            device_frames_[frame_index] = 0;
            copy_ok = false;
          } else {
            device_frame_pitches_[frame_index] = alloc_pitch;
            device_frame_bytes_[frame_index] = alloc_bytes;
          }
        }
      } else {
        if (cuMemAlloc(&device_frames_[frame_index], packed_bytes) !=
            CUDA_SUCCESS) {
          copy_ok = false;
        } else {
          device_frame_pitches_[frame_index] = row_bytes;
          device_frame_bytes_[frame_index] = packed_bytes;
        }
      }
    }

    if (copy_ok) {
      const size_t dst_pitch = device_frame_pitches_[frame_index];
      slot_pitch = dst_pitch;
      output_pitch_ = static_cast<int>(dst_pitch);
      CUDA_MEMCPY2D copy = {};
      copy.srcMemoryType = CU_MEMORYTYPE_DEVICE;
      copy.srcDevice = static_cast<CUdeviceptr>(src_dev_ptr);
      copy.srcPitch = src_pitch;
      copy.dstMemoryType = CU_MEMORYTYPE_DEVICE;
      copy.dstDevice = device_frames_[frame_index];
      copy.dstPitch = dst_pitch;
      copy.WidthInBytes = row_bytes;
      copy.Height = static_cast<size_t>(height_);
      copy_ok = (cuMemcpy2D(&copy) == CUDA_SUCCESS);

      for (int p = 0; copy_ok && p < num_chroma_planes_; ++p) {
        copy.srcDevice =
            static_cast<CUdeviceptr>(src_dev_ptr) +
            static_cast<size_t>(surface_height_ + p * chroma_height_) *
                src_pitch;
        copy.dstDevice =
            device_frames_[frame_index] +
            static_cast<size_t>(height_ + p * chroma_height_) * dst_pitch;
        copy.Height = static_cast<size_t>(chroma_height_);
        copy_ok = (cuMemcpy2D(&copy) == CUDA_SUCCESS);
      }
    }
  } else {
    slot_pitch = row_bytes;
    output_pitch_ = static_cast<int>(row_bytes);
    if (host_slots_ > 0) {
      host_slot = next_host_slot_;
      next_host_slot_ = (next_host_slot_ + 1) % static_cast<size_t>(host_slots_);
    }
    if (host_frames_.size() <= host_slot) {
      host_frames_.resize(host_slot + 1);
    }
    HostFrame& host_frame = host_frames_[host_slot];
    if (host_frame.bytes < packed_bytes) {
      if (host_frame.data) {
        cuMemFreeHost(host_frame.data);
        host_frame = HostFrame{};
      }
      void* memory = nullptr;
      if (cuMemHostAlloc(&memory, packed_bytes, 0) != CUDA_SUCCESS) {
        return 0;
      }
      host_frame.data = static_cast<uint8_t*>(memory);
      host_frame.bytes = packed_bytes;
    }

    uint8_t* dst = host_frame.data;
    CUDA_MEMCPY2D copy = {};
    copy.srcMemoryType = CU_MEMORYTYPE_DEVICE;
    copy.srcDevice = static_cast<CUdeviceptr>(src_dev_ptr);
    copy.srcPitch = src_pitch;
    copy.dstMemoryType = CU_MEMORYTYPE_HOST;
    copy.dstHost = dst;
    copy.dstPitch = row_bytes;
    copy.WidthInBytes = row_bytes;
    copy.Height = static_cast<size_t>(height_);
    copy_ok = (cuMemcpy2D(&copy) == CUDA_SUCCESS);

    for (int p = 0; copy_ok && p < num_chroma_planes_; ++p) {
      copy.srcDevice =
          static_cast<CUdeviceptr>(src_dev_ptr) +
          static_cast<size_t>(surface_height_ + p * chroma_height_) * src_pitch;
      copy.dstHost =
          dst + static_cast<size_t>(height_ + p * chroma_height_) * row_bytes;
      copy.Height = static_cast<size_t>(chroma_height_);
      copy_ok = (cuMemcpy2D(&copy) == CUDA_SUCCESS);
    }
  }

  if (!copy_ok) {
    return 0;
  }

  if (frame_meta_.size() <= frame_index) {
    frame_meta_.resize(frame_index + 1);
  }
  frame_meta_[frame_index] = DecodedFrameMeta{
      width_,
      height_,
      static_cast<int>(slot_pitch),
      chroma_height_,
      num_chroma_planes_,
      output_format_,
      disp_info->timestamp,
      host_slot,
  };
  ++decoded_count_;
  return 1;
}

int NvDecoder::Decode(const uint8_t* data,
                      int size,
                      int flags,
                      int64_t timestamp) {
  decoded_count_ = 0;
  returned_count_ = 0;
  if (!parser_) {
    return 0;
  }

  CUVIDSOURCEDATAPACKET packet = {};
  packet.payload = data;
  packet.payload_size = (data && size > 0) ? static_cast<unsigned long>(size) : 0;
  packet.flags = static_cast<unsigned long>(flags) | CUVID_PKT_TIMESTAMP;
  if (!data || size <= 0) {
    packet.flags |= CUVID_PKT_ENDOFSTREAM;
  }
  packet.timestamp = timestamp;

  if (cuvidParseVideoData(parser_, &packet) != CUDA_SUCCESS) {
    return 0;
  }
  return decoded_count_;
}

uint8_t* NvDecoder::GetFrame(int64_t* timestamp) {
  if (returned_count_ >= decoded_count_) {
    return nullptr;
  }
  const size_t idx = static_cast<size_t>(returned_count_++);
  if (idx >= frame_meta_.size()) {
    return nullptr;
  }
  const DecodedFrameMeta& meta = frame_meta_[idx];
  // Keep geometry getters strictly synchronized with the returned frame buffer.
  width_ = meta.width;
  height_ = meta.height;
  output_pitch_ = meta.pitch;
  chroma_height_ = meta.chroma_height;
  num_chroma_planes_ = meta.num_chroma_planes;
  output_format_ = meta.format;
  if (timestamp) {
    *timestamp = meta.timestamp;
  }
  const size_t total_rows =
      static_cast<size_t>(meta.height) +
      static_cast<size_t>(meta.chroma_height) *
          static_cast<size_t>(meta.num_chroma_planes);
  size_t needed = 0;
  if (meta.width <= 0 || meta.height <= 0 || meta.pitch <= 0 ||
      !CheckedMulSize(static_cast<size_t>(meta.pitch), total_rows, &needed)) {
    return nullptr;
  }
  if (use_device_frame_) {
    if (idx >= device_frames_.size() || !device_frames_[idx] ||
        device_frame_bytes_[idx] < needed) {
      return nullptr;
    }
    return reinterpret_cast<uint8_t*>(device_frames_[idx]);
  }
  if (meta.host_slot >= host_frames_.size() ||
      host_frames_[meta.host_slot].bytes < needed) {
    return nullptr;
  }
  return host_frames_[meta.host_slot].data;
}
