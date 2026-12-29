// Copyright 2026 Solar Beam SAS
// SPDX-License-Identifier: Apache-2.0
//
// Clean-room CUDA surface allocator for NvEncoder.

#include "NvEncoder/NvEncoderCuda.h"

#include <cstdint>
#include <vector>

namespace {

uint32_t TotalSurfaceRowsForFormat(NV_ENC_BUFFER_FORMAT format,
                                   uint32_t luma_height) {
  switch (format) {
    case NV_ENC_BUFFER_FORMAT_NV12:
    case NV_ENC_BUFFER_FORMAT_YV12:
    case NV_ENC_BUFFER_FORMAT_IYUV:
    case NV_ENC_BUFFER_FORMAT_YUV420_10BIT:
      // Y plane is luma_height rows at full pitch; for 4:2:0 planar (IYUV/YV12)
      // two half-pitch chroma planes occupy the same total bytes as one
      // full-pitch half-height plane.
      return luma_height + (luma_height + 1) / 2;
    case NV_ENC_BUFFER_FORMAT_YUV444:
    case NV_ENC_BUFFER_FORMAT_YUV444_10BIT:
      return luma_height * 3;
    default:
      return luma_height;
  }
}

class ScopedCudaContextGuard {
 public:
  explicit ScopedCudaContextGuard(CUcontext ctx) : pushed_(false) {
    CUDA_DRVAPI_CALL(cuCtxPushCurrent(ctx));
    pushed_ = true;
  }
  ~ScopedCudaContextGuard() {
    if (pushed_) {
      cuCtxPopCurrent(nullptr);
    }
  }
  ScopedCudaContextGuard(const ScopedCudaContextGuard&) = delete;
  ScopedCudaContextGuard& operator=(const ScopedCudaContextGuard&) = delete;

 private:
  bool pushed_;
};

}  // namespace

NvEncoderCuda::NvEncoderCuda(CUcontext cu_context,
                             uint32_t width,
                             uint32_t height,
                             NV_ENC_BUFFER_FORMAT buffer_format,
                             uint32_t extra_output_delay)
    : NvEncoder(NV_ENC_DEVICE_TYPE_CUDA,
                cu_context,
                width,
                height,
                buffer_format,
                extra_output_delay),
      cu_context_(cu_context) {}

NvEncoderCuda::~NvEncoderCuda() {
  DestroyEncoder();
}

void NvEncoderCuda::AllocateInputBuffers(int32_t num_input_buffers) {
  if (num_input_buffers <= 0) {
    return;
  }

  ScopedCudaContextGuard ctx_guard(cu_context_);

  const uint32_t width_bytes =
      GetWidthInBytes(GetPixelFormat(), static_cast<uint32_t>(GetEncodeWidth()));
  const uint32_t total_rows = TotalSurfaceRowsForFormat(
      GetPixelFormat(), static_cast<uint32_t>(GetEncodeHeight()));

  std::vector<void*> raw_ptrs;
  raw_ptrs.reserve(static_cast<size_t>(num_input_buffers));
  device_buffers_.reserve(static_cast<size_t>(num_input_buffers));

  try {
    size_t uniform_pitch = 0;
    for (int32_t i = 0; i < num_input_buffers; ++i) {
      CUdeviceptr dev_ptr = 0;
      size_t pitch = 0;
      CUDA_DRVAPI_CALL(
          cuMemAllocPitch(&dev_ptr, &pitch, width_bytes, total_rows, 16));
      if (i == 0) {
        uniform_pitch = pitch;
      } else if (pitch != uniform_pitch) {
        cuMemFree(dev_ptr);
        NVENC_THROW_ERROR("NVENC CUDA surface pitch mismatch across ring slots",
                          NV_ENC_ERR_OUT_OF_MEMORY);
      }
      device_buffers_.push_back(dev_ptr);
      raw_ptrs.push_back(reinterpret_cast<void*>(dev_ptr));
    }
    cuda_pitch_ = uniform_pitch;
    RegisterInputResources(std::move(raw_ptrs),
                           NV_ENC_INPUT_RESOURCE_TYPE_CUDADEVICEPTR,
                           GetEncodeWidth(), GetEncodeHeight(),
                           static_cast<int>(cuda_pitch_), GetPixelFormat());
  } catch (...) {
    UnregisterInputResources();
    for (CUdeviceptr ptr : device_buffers_) {
      if (ptr) {
        cuMemFree(ptr);
      }
    }
    device_buffers_.clear();
    throw;
  }
}

void NvEncoderCuda::ReleaseInputBuffers() {
  if (device_buffers_.empty()) {
    return;
  }
  const bool pushed = (cuCtxPushCurrent(cu_context_) == CUDA_SUCCESS);
  UnregisterInputResources();
  for (CUdeviceptr ptr : device_buffers_) {
    if (ptr) {
      cuMemFree(ptr);
    }
  }
  device_buffers_.clear();
  if (pushed) {
    cuCtxPopCurrent(nullptr);
  }
}
