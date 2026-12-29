// Copyright 2026 Solar Beam SAS
// SPDX-License-Identifier: Apache-2.0
//
// Clean-room NVDEC hardware decoder wrapper built directly against NVIDIA's
// MIT-licensed nvcuvid.h and cuviddec.h headers.

#ifndef WEBRTC_SYS_NVIDIA_NVDECODER_NVDECODER_H_
#define WEBRTC_SYS_NVIDIA_NVDECODER_NVDECODER_H_

#include <cuda.h>

#include <cstdint>
#include <vector>

#include "cuviddec.h"
#include "nvcuvid.h"

struct Rect {
  int l = 0;
  int t = 0;
  int r = 0;
  int b = 0;
};

struct Dim {
  int w = 0;
  int h = 0;
};

class NvDecoder {
 public:
  NvDecoder(CUcontext cu_context,
            bool use_device_frame,
            cudaVideoCodec codec,
            bool low_latency = false,
            bool device_frame_pitched = false,
            const Rect* crop_rect = nullptr,
            const Dim* resize_dim = nullptr,
            bool extract_user_sei = false,
            int max_width = 0,
            int max_height = 0,
            unsigned int clk_rate = 1000,
            bool force_zero_latency = false);

  ~NvDecoder();

  NvDecoder(const NvDecoder&) = delete;
  NvDecoder& operator=(const NvDecoder&) = delete;

  int Decode(const uint8_t* data,
             int size,
             int flags = 0,
             int64_t timestamp = 0);

  uint8_t* GetFrame(int64_t* timestamp = nullptr);

  int GetWidth() const { return width_; }
  int GetHeight() const { return height_; }
  int GetDeviceFramePitch() const { return output_pitch_; }
  cudaVideoSurfaceFormat GetOutputFormat() const { return output_format_; }
  CUVIDEOFORMAT GetVideoFormatInfo() const { return video_format_; }

 private:
  static int CUDAAPI HandleVideoSequenceProc(void* user_data,
                                             CUVIDEOFORMAT* video_format);
  static int CUDAAPI HandlePictureDecodeProc(void* user_data,
                                             CUVIDPICPARAMS* pic_params);
  static int CUDAAPI HandlePictureDisplayProc(void* user_data,
                                              CUVIDPARSERDISPINFO* disp_info);

  int HandleVideoSequence(CUVIDEOFORMAT* video_format);
  int HandlePictureDecode(CUVIDPICPARAMS* pic_params);
  int HandlePictureDisplay(CUVIDPARSERDISPINFO* disp_info);
  void DestroyDecoderOnly();
  void FreeDeviceFrames();

  CUcontext cu_context_ = nullptr;
  CUvideoctxlock ctx_lock_ = nullptr;
  CUvideoparser parser_ = nullptr;
  CUvideodecoder decoder_ = nullptr;

  bool use_device_frame_ = false;
  bool device_frame_pitched_ = false;
  cudaVideoCodec codec_ = cudaVideoCodec_H264;
  cudaVideoChromaFormat chroma_format_ = cudaVideoChromaFormat_420;
  cudaVideoSurfaceFormat output_format_ = cudaVideoSurfaceFormat_NV12;
  int bit_depth_minus8_ = 0;

  Rect crop_rect_ = {};
  Dim resize_dim_ = {};
  unsigned int max_width_ = 0;
  unsigned int max_height_ = 0;
  unsigned int coded_width_ = 0;
  unsigned int coded_height_ = 0;

  int width_ = 0;
  int height_ = 0;
  int surface_height_ = 0;
  int chroma_height_ = 0;
  int num_chroma_planes_ = 1;
  int bpp_ = 1;
  int output_pitch_ = 0;

  struct DecodedFrameMeta {
    int width = 0;
    int height = 0;
    int pitch = 0;
    int chroma_height = 0;
    int num_chroma_planes = 1;
    cudaVideoSurfaceFormat format = cudaVideoSurfaceFormat_NV12;
    int64_t timestamp = 0;
  };

  CUVIDEOFORMAT video_format_ = {};

  std::vector<std::vector<uint8_t>> host_frames_;
  std::vector<CUdeviceptr> device_frames_;
  std::vector<size_t> device_frame_bytes_;
  std::vector<size_t> device_frame_pitches_;
  std::vector<DecodedFrameMeta> frame_meta_;
  int decoded_count_ = 0;
  int returned_count_ = 0;
};

#endif  // WEBRTC_SYS_NVIDIA_NVDECODER_NVDECODER_H_
