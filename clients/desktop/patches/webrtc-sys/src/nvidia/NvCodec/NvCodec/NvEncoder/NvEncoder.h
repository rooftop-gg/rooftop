// Copyright 2026 Solar Beam SAS
// SPDX-License-Identifier: Apache-2.0
//
// Clean-room NVENC encoder wrapper built directly against NVIDIA's MIT-licensed
// nvEncodeAPI.h header.

#ifndef WEBRTC_SYS_NVIDIA_NVENCODER_NVENCODER_H_
#define WEBRTC_SYS_NVIDIA_NVENCODER_NVENCODER_H_

#include <atomic>
#include <cstdint>
#include <exception>
#include <sstream>
#include <string>
#include <vector>

#include "nvEncodeAPI.h"

class NVENCException final : public std::exception {
 public:
  NVENCException(std::string message, NVENCSTATUS code)
      : message_(std::move(message)), code_(code) {}

  ~NVENCException() noexcept override = default;

  const char* what() const noexcept override { return message_.c_str(); }
  NVENCSTATUS getErrorCode() const noexcept { return code_; }
  const std::string& getErrorString() const noexcept { return message_; }

  static NVENCException makeNVENCException(const std::string& message,
                                           NVENCSTATUS code,
                                           const std::string& function_name,
                                           const std::string& file_name,
                                           int line_no) {
    std::ostringstream oss;
    oss << function_name << ": " << message << " (NVENCSTATUS=" << code
        << ") at " << file_name << ":" << line_no;
    return NVENCException(oss.str(), code);
  }

 private:
  std::string message_;
  NVENCSTATUS code_;
};

#define NVENC_THROW_ERROR(errorStr, errorCode)                         \
  do {                                                                 \
    throw NVENCException::makeNVENCException((errorStr), (errorCode),  \
                                             __func__, __FILE__,       \
                                             __LINE__);                \
  } while (0)

#define NVENC_API_CALL(nvencAPI)                                          \
  do {                                                                    \
    const NVENCSTATUS nvenc_err__ = (nvencAPI);                           \
    if (nvenc_err__ != NV_ENC_SUCCESS) {                                  \
      std::ostringstream nvenc_oss__;                                     \
      nvenc_oss__ << #nvencAPI << " failed with status " << nvenc_err__;  \
      throw NVENCException::makeNVENCException(                           \
          nvenc_oss__.str(), nvenc_err__, __func__, __FILE__, __LINE__);  \
    }                                                                     \
  } while (0)

struct NvEncInputFrame {
  void* inputPtr = nullptr;
  uint32_t chromaOffsets[2] = {0, 0};
  uint32_t numChromaPlanes = 0;
  uint32_t pitch = 0;
  uint32_t chromaPitch = 0;
  NV_ENC_BUFFER_FORMAT bufferFormat = NV_ENC_BUFFER_FORMAT_UNDEFINED;
  NV_ENC_INPUT_RESOURCE_TYPE resourceType =
      NV_ENC_INPUT_RESOURCE_TYPE_CUDADEVICEPTR;
};

class NvEncoder {
 public:
  NvEncoder(NV_ENC_DEVICE_TYPE device_type,
            void* device,
            uint32_t width,
            uint32_t height,
            NV_ENC_BUFFER_FORMAT buffer_format,
            uint32_t extra_output_delay = 3);

  virtual ~NvEncoder();

  NvEncoder(const NvEncoder&) = delete;
  NvEncoder& operator=(const NvEncoder&) = delete;

  void CreateDefaultEncoderParams(
      NV_ENC_INITIALIZE_PARAMS* init_params,
      GUID codec_guid,
      GUID preset_guid,
      NV_ENC_TUNING_INFO tuning_info = NV_ENC_TUNING_INFO_UNDEFINED);

  void CreateEncoder(const NV_ENC_INITIALIZE_PARAMS* encoder_params);
  void DestroyEncoder();

  const NvEncInputFrame* GetNextInputFrame();
  void EncodeFrame(std::vector<std::vector<uint8_t>>& packets,
                   NV_ENC_PIC_PARAMS* pic_params = nullptr);

  // EncodeFrame() in two halves, so the next picture can be uploaded while the
  // GPU still works on this one. SubmitFrame() runs on one thread, and
  // RetrievePacket() on one other: each call returns the oldest submitted
  // picture, waiting for the GPU to finish it. The caller submits no more than
  // GetBufferCount() pictures ahead, and stops both before DestroyEncoder().
  void SubmitFrame(NV_ENC_PIC_PARAMS* pic_params);
  std::vector<uint8_t> RetrievePacket();
  uint32_t GetBufferCount() const { return buffer_count_; }

  bool SetRates(uint32_t frame_rate_num, uint32_t average_bit_rate);

  int GetEncodeWidth() const { return static_cast<int>(width_); }
  int GetEncodeHeight() const { return static_cast<int>(height_); }
  NV_ENC_BUFFER_FORMAT GetPixelFormat() const { return buffer_format_; }

 protected:
  virtual void AllocateInputBuffers(int32_t num_input_buffers) = 0;
  virtual void ReleaseInputBuffers() = 0;

  void RegisterInputResources(std::vector<void*> input_frames,
                              NV_ENC_INPUT_RESOURCE_TYPE resource_type,
                              int width,
                              int height,
                              int pitch,
                              NV_ENC_BUFFER_FORMAT buffer_format);
  void UnregisterInputResources();

  static uint32_t GetNumChromaPlanes(NV_ENC_BUFFER_FORMAT format);
  static uint32_t GetChromaPitch(NV_ENC_BUFFER_FORMAT format,
                                 uint32_t luma_pitch);
  static uint32_t GetChromaHeight(NV_ENC_BUFFER_FORMAT format,
                                  uint32_t luma_height);
  static uint32_t GetWidthInBytes(NV_ENC_BUFFER_FORMAT format, uint32_t width);
  static void GetChromaSubPlaneOffsets(NV_ENC_BUFFER_FORMAT format,
                                       uint32_t pitch,
                                       uint32_t height,
                                       std::vector<uint32_t>& offsets);

  void* device_ = nullptr;
  NV_ENC_DEVICE_TYPE device_type_ = NV_ENC_DEVICE_TYPE_CUDA;
  void* encoder_ = nullptr;
  NV_ENCODE_API_FUNCTION_LIST api_ = {};
  uint32_t width_ = 0;
  uint32_t height_ = 0;
  NV_ENC_BUFFER_FORMAT buffer_format_ = NV_ENC_BUFFER_FORMAT_UNDEFINED;
  uint32_t extra_output_delay_ = 0;
  bool encoder_initialized_ = false;

  std::vector<NvEncInputFrame> input_frames_;
  std::vector<NV_ENC_REGISTERED_PTR> registered_resources_;
  std::vector<NV_ENC_INPUT_PTR> mapped_inputs_;
  std::vector<NV_ENC_OUTPUT_PTR> bitstream_buffers_;

 private:
  void LoadNvEncApi();
  // True when the picture is encoding, false when NVENC wants more input first.
  bool SubmitToGpu(NV_ENC_PIC_PARAMS* pic_params);
  void DrainCompletedPackets(std::vector<std::vector<uint8_t>>& packets);
  void UnmapAllPendingInputs();

  void* module_handle_ = nullptr;
  NV_ENC_INITIALIZE_PARAMS init_params_ = {};
  NV_ENC_CONFIG encode_config_ = {};
  uint32_t buffer_count_ = 0;
  std::atomic<uint64_t> to_send_{0};
  std::atomic<uint64_t> got_{0};
};

#endif  // WEBRTC_SYS_NVIDIA_NVENCODER_NVENCODER_H_
