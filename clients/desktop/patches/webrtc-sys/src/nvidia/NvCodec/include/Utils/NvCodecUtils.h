// Copyright 2026 Solar Beam SAS
// SPDX-License-Identifier: Apache-2.0
//
// Clean-room CUDA driver result helper for webrtc-sys NVIDIA codecs.

#ifndef WEBRTC_SYS_NVIDIA_UTILS_NVCODEC_UTILS_H_
#define WEBRTC_SYS_NVIDIA_UTILS_NVCODEC_UTILS_H_

#include <cuda.h>

#include <cstdio>

inline bool CheckCudaDriverResult(CUresult result,
                                  int line,
                                  const char* file) {
  if (result == CUDA_SUCCESS) {
    return true;
  }
  const char* err_name = nullptr;
  if (cuGetErrorName(result, &err_name) != CUDA_SUCCESS || !err_name) {
    err_name = "CUDA_ERROR_UNKNOWN";
  }
  std::fprintf(stderr, "CUDA driver call failed: %s (%d) at %s:%d\n",
               err_name, static_cast<int>(result), file, line);
  return false;
}

#define ck(call) CheckCudaDriverResult((call), __LINE__, __FILE__)

#endif  // WEBRTC_SYS_NVIDIA_UTILS_NVCODEC_UTILS_H_
