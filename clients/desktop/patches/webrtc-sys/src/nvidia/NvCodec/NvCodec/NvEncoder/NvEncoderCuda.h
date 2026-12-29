// Copyright 2026 Solar Beam SAS
// SPDX-License-Identifier: Apache-2.0
//
// Clean-room CUDA surface allocator for NvEncoder.

#ifndef WEBRTC_SYS_NVIDIA_NVENCODER_NVENCODER_CUDA_H_
#define WEBRTC_SYS_NVIDIA_NVENCODER_NVENCODER_CUDA_H_

#include <cuda.h>

#include <cstdint>
#include <sstream>
#include <vector>

#include "NvEncoder/NvEncoder.h"

#define CUDA_DRVAPI_CALL(call)                                             \
  do {                                                                     \
    const CUresult cuda_err__ = (call);                                    \
    if (cuda_err__ != CUDA_SUCCESS) {                                      \
      const char* cuda_name__ = nullptr;                                   \
      if (cuGetErrorName(cuda_err__, &cuda_name__) != CUDA_SUCCESS ||      \
          !cuda_name__) {                                                  \
        cuda_name__ = "CUDA_ERROR_UNKNOWN";                                \
      }                                                                    \
      std::ostringstream cuda_oss__;                                       \
      cuda_oss__ << #call << " failed: " << cuda_name__ << " ("            \
                 << static_cast<int>(cuda_err__) << ")";                   \
      throw NVENCException::makeNVENCException(                            \
          cuda_oss__.str(), NV_ENC_ERR_GENERIC, __func__, __FILE__,        \
          __LINE__);                                                       \
    }                                                                      \
  } while (0)

class NvEncoderCuda : public NvEncoder {
 public:
  NvEncoderCuda(CUcontext cu_context,
                uint32_t width,
                uint32_t height,
                NV_ENC_BUFFER_FORMAT buffer_format,
                uint32_t extra_output_delay = 3);

  ~NvEncoderCuda() override;

 protected:
  void AllocateInputBuffers(int32_t num_input_buffers) override;
  void ReleaseInputBuffers() override;

 private:
  CUcontext cu_context_ = nullptr;
  std::vector<CUdeviceptr> device_buffers_;
  size_t cuda_pitch_ = 0;
};

#endif  // WEBRTC_SYS_NVIDIA_NVENCODER_NVENCODER_CUDA_H_
