// Copyright 2026 Solar Beam SAS
// SPDX-License-Identifier: Apache-2.0
//
// Clean-room NVENC encoder wrapper built directly against NVIDIA's MIT-licensed
// nvEncodeAPI.h header.

#include "NvEncoder/NvEncoder.h"

#include <algorithm>
#include <cstring>
#include <limits>

#if defined(_WIN32)
#include <windows.h>
#else
#include <dlfcn.h>
#endif

namespace {

using GetMaxSupportedVersionFn = NVENCSTATUS(NVENCAPI*)(uint32_t*);
using CreateInstanceFn =
    NVENCSTATUS(NVENCAPI*)(NV_ENCODE_API_FUNCTION_LIST*);

void* OpenNvEncLibrary() {
#if defined(_WIN32)
#if defined(_WIN64)
  return reinterpret_cast<void*>(LoadLibraryA("nvEncodeAPI64.dll"));
#else
  return reinterpret_cast<void*>(LoadLibraryA("nvEncodeAPI.dll"));
#endif
#else
  return dlopen("libnvidia-encode.so.1", RTLD_LAZY);
#endif
}

void* ResolveNvEncSymbol(void* handle, const char* name) {
#if defined(_WIN32)
  return reinterpret_cast<void*>(
      GetProcAddress(reinterpret_cast<HMODULE>(handle), name));
#else
  return dlsym(handle, name);
#endif
}

void CloseNvEncLibrary(void* handle) {
  if (!handle) {
    return;
  }
#if defined(_WIN32)
  FreeLibrary(reinterpret_cast<HMODULE>(handle));
#else
  dlclose(handle);
#endif
}

}  // namespace

NvEncoder::NvEncoder(NV_ENC_DEVICE_TYPE device_type,
                     void* device,
                     uint32_t width,
                     uint32_t height,
                     NV_ENC_BUFFER_FORMAT buffer_format,
                     uint32_t extra_output_delay)
    : device_(device),
      device_type_(device_type),
      width_(width),
      height_(height),
      buffer_format_(buffer_format),
      extra_output_delay_(extra_output_delay) {
  if (!device_) {
    NVENC_THROW_ERROR("NVENC requires a non-null device handle",
                      NV_ENC_ERR_INVALID_DEVICE);
  }
  if (width_ == 0 || height_ == 0 || width_ > 16384 || height_ > 16384) {
    NVENC_THROW_ERROR("NVENC requires bounded positive frame dimensions",
                      NV_ENC_ERR_INVALID_PARAM);
  }

  LoadNvEncApi();

  NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS session_params = {};
  session_params.version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER;
  session_params.device = device_;
  session_params.deviceType = device_type_;
  session_params.apiVersion = NVENCAPI_VERSION;

  const NVENCSTATUS status =
      api_.nvEncOpenEncodeSessionEx(&session_params, &encoder_);
  if (status != NV_ENC_SUCCESS || !encoder_) {
    CloseNvEncLibrary(module_handle_);
    module_handle_ = nullptr;
    NVENC_THROW_ERROR("nvEncOpenEncodeSessionEx failed", status);
  }
}

NvEncoder::~NvEncoder() {
  if (encoder_) {
    UnmapAllPendingInputs();
    for (NV_ENC_OUTPUT_PTR buf : bitstream_buffers_) {
      if (buf) {
        api_.nvEncDestroyBitstreamBuffer(encoder_, buf);
      }
    }
    bitstream_buffers_.clear();
    UnregisterInputResources();
    api_.nvEncDestroyEncoder(encoder_);
    encoder_ = nullptr;
  }
  CloseNvEncLibrary(module_handle_);
  module_handle_ = nullptr;
}

void NvEncoder::LoadNvEncApi() {
  module_handle_ = OpenNvEncLibrary();
  if (!module_handle_) {
    NVENC_THROW_ERROR("Failed to load NVENC runtime library",
                      NV_ENC_ERR_OUT_OF_MEMORY);
  }

  auto get_max_ver = reinterpret_cast<GetMaxSupportedVersionFn>(
      ResolveNvEncSymbol(module_handle_, "NvEncodeAPIGetMaxSupportedVersion"));
  auto create_instance = reinterpret_cast<CreateInstanceFn>(
      ResolveNvEncSymbol(module_handle_, "NvEncodeAPICreateInstance"));
  if (!get_max_ver || !create_instance) {
    CloseNvEncLibrary(module_handle_);
    module_handle_ = nullptr;
    NVENC_THROW_ERROR("Missing NVENC entry points in runtime library",
                      NV_ENC_ERR_INVALID_CALL);
  }

  uint32_t driver_version = 0;
  NVENCSTATUS status = get_max_ver(&driver_version);
  if (status != NV_ENC_SUCCESS) {
    CloseNvEncLibrary(module_handle_);
    module_handle_ = nullptr;
    NVENC_THROW_ERROR("NvEncodeAPIGetMaxSupportedVersion failed", status);
  }

  const uint32_t header_version =
      (NVENCAPI_MAJOR_VERSION << 4) | NVENCAPI_MINOR_VERSION;
  if (header_version > driver_version) {
    CloseNvEncLibrary(module_handle_);
    module_handle_ = nullptr;
    NVENC_THROW_ERROR("NVIDIA driver NVENC API version is too old",
                      NV_ENC_ERR_INVALID_VERSION);
  }

  std::memset(&api_, 0, sizeof(api_));
  api_.version = NV_ENCODE_API_FUNCTION_LIST_VER;
  status = create_instance(&api_);
  if (status != NV_ENC_SUCCESS || !api_.nvEncOpenEncodeSessionEx) {
    CloseNvEncLibrary(module_handle_);
    module_handle_ = nullptr;
    NVENC_THROW_ERROR("NvEncodeAPICreateInstance failed", status);
  }
}

void NvEncoder::CreateDefaultEncoderParams(NV_ENC_INITIALIZE_PARAMS* init_params,
                                           GUID codec_guid,
                                           GUID preset_guid,
                                           NV_ENC_TUNING_INFO tuning_info) {
  if (!encoder_) {
    NVENC_THROW_ERROR("NVENC session is not open",
                      NV_ENC_ERR_ENCODER_NOT_INITIALIZED);
  }
  if (!init_params || !init_params->encodeConfig) {
    NVENC_THROW_ERROR("init_params and encodeConfig must be non-null",
                      NV_ENC_ERR_INVALID_PTR);
  }

  NV_ENC_CONFIG* const user_config = init_params->encodeConfig;
  std::memset(init_params, 0, sizeof(NV_ENC_INITIALIZE_PARAMS));
  std::memset(user_config, 0, sizeof(NV_ENC_CONFIG));

  init_params->version = NV_ENC_INITIALIZE_PARAMS_VER;
  init_params->encodeConfig = user_config;
  init_params->encodeGUID = codec_guid;
  init_params->presetGUID = preset_guid;
  init_params->tuningInfo = tuning_info;
  init_params->encodeWidth = width_;
  init_params->encodeHeight = height_;
  init_params->darWidth = width_;
  init_params->darHeight = height_;
  init_params->maxEncodeWidth = width_;
  init_params->maxEncodeHeight = height_;
  init_params->frameRateNum = 30;
  init_params->frameRateDen = 1;
  init_params->enablePTD = 1;
  init_params->enableEncodeAsync = 0;
  init_params->reportSliceOffsets = 0;
  init_params->enableSubFrameWrite = 0;

  NV_ENC_PRESET_CONFIG preset_config = {};
  preset_config.version = NV_ENC_PRESET_CONFIG_VER;
  preset_config.presetCfg.version = NV_ENC_CONFIG_VER;

  if (tuning_info != NV_ENC_TUNING_INFO_UNDEFINED &&
      api_.nvEncGetEncodePresetConfigEx) {
    NVENC_API_CALL(api_.nvEncGetEncodePresetConfigEx(
        encoder_, codec_guid, preset_guid, tuning_info, &preset_config));
  } else {
    NVENC_API_CALL(api_.nvEncGetEncodePresetConfig(
        encoder_, codec_guid, preset_guid, &preset_config));
  }

  std::memcpy(user_config, &preset_config.presetCfg, sizeof(NV_ENC_CONFIG));
  user_config->version = NV_ENC_CONFIG_VER;
}

void NvEncoder::CreateEncoder(const NV_ENC_INITIALIZE_PARAMS* encoder_params) {
  if (!encoder_) {
    NVENC_THROW_ERROR("NVENC session is not open",
                      NV_ENC_ERR_ENCODER_NOT_INITIALIZED);
  }
  if (encoder_initialized_) {
    NVENC_THROW_ERROR("NVENC encoder is already initialized",
                      NV_ENC_ERR_INVALID_CALL);
  }
  if (!encoder_params || !encoder_params->encodeConfig) {
    NVENC_THROW_ERROR("encoder_params and encodeConfig must be non-null",
                      NV_ENC_ERR_INVALID_PTR);
  }

  std::memcpy(&init_params_, encoder_params, sizeof(NV_ENC_INITIALIZE_PARAMS));
  std::memcpy(&encode_config_, encoder_params->encodeConfig,
              sizeof(NV_ENC_CONFIG));
  init_params_.version = NV_ENC_INITIALIZE_PARAMS_VER;
  encode_config_.version = NV_ENC_CONFIG_VER;
  init_params_.encodeConfig = &encode_config_;
  init_params_.enableEncodeAsync = 0;

  if (init_params_.encodeWidth == 0 || init_params_.encodeHeight == 0 ||
      init_params_.encodeWidth > 16384 || init_params_.encodeHeight > 16384) {
    NVENC_THROW_ERROR("NVENC encode dimensions out of bounds",
                      NV_ENC_ERR_INVALID_PARAM);
  }
  width_ = init_params_.encodeWidth;
  height_ = init_params_.encodeHeight;
  if (init_params_.maxEncodeWidth < width_) {
    init_params_.maxEncodeWidth = width_;
  }
  if (init_params_.maxEncodeHeight < height_) {
    init_params_.maxEncodeHeight = height_;
  }

  NVENC_API_CALL(api_.nvEncInitializeEncoder(encoder_, &init_params_));

  const uint64_t frame_interval_p =
      std::max<uint64_t>(1, encode_config_.frameIntervalP);
  const uint64_t lookahead = encode_config_.rcParams.enableLookahead
                                 ? encode_config_.rcParams.lookaheadDepth
                                 : 0;
  const uint64_t output_delay =
      (frame_interval_p - 1) + lookahead + extra_output_delay_;
  const uint64_t count = std::clamp<uint64_t>(output_delay + 1, 2, 64);
  buffer_count_ = static_cast<uint32_t>(count);
  to_send_ = 0;
  got_ = 0;

  try {
    AllocateInputBuffers(static_cast<int32_t>(buffer_count_));
    if (input_frames_.size() != buffer_count_ ||
        registered_resources_.size() != buffer_count_) {
      NVENC_THROW_ERROR("NVENC input buffer allocation count mismatch",
                        NV_ENC_ERR_OUT_OF_MEMORY);
    }
    mapped_inputs_.assign(buffer_count_, nullptr);

    bitstream_buffers_.assign(buffer_count_, nullptr);
    for (uint32_t i = 0; i < buffer_count_; ++i) {
      NV_ENC_CREATE_BITSTREAM_BUFFER create_bs = {};
      create_bs.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER;
      NVENC_API_CALL(api_.nvEncCreateBitstreamBuffer(encoder_, &create_bs));
      bitstream_buffers_[i] = create_bs.bitstreamBuffer;
    }
  } catch (...) {
    UnmapAllPendingInputs();
    for (NV_ENC_OUTPUT_PTR buf : bitstream_buffers_) {
      if (buf) {
        api_.nvEncDestroyBitstreamBuffer(encoder_, buf);
      }
    }
    bitstream_buffers_.clear();
    ReleaseInputBuffers();
    UnregisterInputResources();
    buffer_count_ = 0;
    to_send_ = 0;
    got_ = 0;
    encoder_initialized_ = false;
    throw;
  }

  encoder_initialized_ = true;
}

void NvEncoder::DestroyEncoder() {
  if (!encoder_) {
    return;
  }

  UnmapAllPendingInputs();

  for (NV_ENC_OUTPUT_PTR buf : bitstream_buffers_) {
    if (buf) {
      api_.nvEncDestroyBitstreamBuffer(encoder_, buf);
    }
  }
  bitstream_buffers_.clear();

  ReleaseInputBuffers();
  UnregisterInputResources();

  api_.nvEncDestroyEncoder(encoder_);
  encoder_ = nullptr;
  encoder_initialized_ = false;
  buffer_count_ = 0;
  to_send_ = 0;
  got_ = 0;

  CloseNvEncLibrary(module_handle_);
  module_handle_ = nullptr;
}

const NvEncInputFrame* NvEncoder::GetNextInputFrame() {
  if (!encoder_initialized_ || buffer_count_ == 0 || input_frames_.empty()) {
    NVENC_THROW_ERROR("NVENC encoder is not initialized",
                      NV_ENC_ERR_ENCODER_NOT_INITIALIZED);
  }
  if (to_send_ - got_ >= static_cast<uint64_t>(buffer_count_)) {
    NVENC_THROW_ERROR("NVENC input ring buffer full (all slots in flight)",
                      NV_ENC_ERR_ENCODER_BUSY);
  }
  return &input_frames_[static_cast<size_t>(to_send_ % buffer_count_)];
}

void NvEncoder::EncodeFrame(std::vector<std::vector<uint8_t>>& packets,
                            NV_ENC_PIC_PARAMS* pic_params) {
  packets.clear();
  if (!encoder_initialized_ || buffer_count_ == 0) {
    NVENC_THROW_ERROR("NVENC encoder is not initialized",
                      NV_ENC_ERR_ENCODER_NOT_INITIALIZED);
  }
  if (to_send_ - got_ >= static_cast<uint64_t>(buffer_count_)) {
    DrainCompletedPackets(packets);
    if (to_send_ - got_ >= static_cast<uint64_t>(buffer_count_)) {
      NVENC_THROW_ERROR("NVENC input ring buffer full after drain",
                        NV_ENC_ERR_ENCODER_BUSY);
    }
  }

  if (SubmitToGpu(pic_params)) {
    DrainCompletedPackets(packets);
  }
}

void NvEncoder::SubmitFrame(NV_ENC_PIC_PARAMS* pic_params) {
  if (!encoder_initialized_ || buffer_count_ == 0) {
    NVENC_THROW_ERROR("NVENC encoder is not initialized",
                      NV_ENC_ERR_ENCODER_NOT_INITIALIZED);
  }
  if (to_send_ - got_ >= static_cast<uint64_t>(buffer_count_)) {
    NVENC_THROW_ERROR("NVENC input ring buffer full (all slots in flight)",
                      NV_ENC_ERR_ENCODER_BUSY);
  }
  if (!SubmitToGpu(pic_params)) {
    NVENC_THROW_ERROR("NVENC asked for more input without reordering",
                      NV_ENC_ERR_NEED_MORE_INPUT);
  }
}

bool NvEncoder::SubmitToGpu(NV_ENC_PIC_PARAMS* pic_params) {
  const size_t idx = static_cast<size_t>(to_send_ % buffer_count_);
  if (mapped_inputs_[idx] != nullptr) {
    api_.nvEncUnmapInputResource(encoder_, mapped_inputs_[idx]);
    mapped_inputs_[idx] = nullptr;
  }
  NV_ENC_MAP_INPUT_RESOURCE map_params = {};
  map_params.version = NV_ENC_MAP_INPUT_RESOURCE_VER;
  map_params.registeredResource = registered_resources_[idx];
  NVENC_API_CALL(api_.nvEncMapInputResource(encoder_, &map_params));
  mapped_inputs_[idx] = map_params.mappedResource;

  NV_ENC_PIC_PARAMS local_params = {};
  if (pic_params) {
    std::memcpy(&local_params, pic_params, sizeof(NV_ENC_PIC_PARAMS));
  }
  local_params.version = NV_ENC_PIC_PARAMS_VER;
  local_params.pictureStruct = NV_ENC_PIC_STRUCT_FRAME;
  local_params.inputBuffer = map_params.mappedResource;
  local_params.bufferFmt = map_params.mappedBufferFmt;
  local_params.inputWidth = width_;
  local_params.inputHeight = height_;
  local_params.inputPitch = input_frames_[idx].pitch;
  local_params.outputBitstream = bitstream_buffers_[idx];
  local_params.completionEvent = nullptr;

  const NVENCSTATUS status = api_.nvEncEncodePicture(encoder_, &local_params);
  if (status == NV_ENC_SUCCESS || status == NV_ENC_ERR_NEED_MORE_INPUT) {
    ++to_send_;
    return status == NV_ENC_SUCCESS;
  }

  api_.nvEncUnmapInputResource(encoder_, mapped_inputs_[idx]);
  mapped_inputs_[idx] = nullptr;
  NVENC_THROW_ERROR("nvEncEncodePicture failed", status);
}

void NvEncoder::DrainCompletedPackets(
    std::vector<std::vector<uint8_t>>& packets) {
  while (got_ < to_send_) {
    packets.push_back(RetrievePacket());
  }
}

std::vector<uint8_t> NvEncoder::RetrievePacket() {
  if (got_ >= to_send_) {
    NVENC_THROW_ERROR("No picture is waiting in NVENC",
                      NV_ENC_ERR_INVALID_CALL);
  }
  const size_t idx = static_cast<size_t>(got_ % buffer_count_);
  NV_ENC_LOCK_BITSTREAM lock_bs = {};
  lock_bs.version = NV_ENC_LOCK_BITSTREAM_VER;
  lock_bs.outputBitstream = bitstream_buffers_[idx];
  lock_bs.doNotWait = 0;

  std::vector<uint8_t> packet;
  const NVENCSTATUS lock_status = api_.nvEncLockBitstream(encoder_, &lock_bs);
  if (lock_status == NV_ENC_SUCCESS) {
    if (lock_bs.bitstreamBufferPtr && lock_bs.bitstreamSizeInBytes > 0) {
      const auto* begin =
          static_cast<const uint8_t*>(lock_bs.bitstreamBufferPtr);
      packet.assign(begin, begin + lock_bs.bitstreamSizeInBytes);
    }
    api_.nvEncUnlockBitstream(encoder_, bitstream_buffers_[idx]);
  }
  if (mapped_inputs_[idx]) {
    api_.nvEncUnmapInputResource(encoder_, mapped_inputs_[idx]);
    mapped_inputs_[idx] = nullptr;
  }
  // Last: from here the submitting thread may reuse this slot.
  ++got_;
  if (lock_status != NV_ENC_SUCCESS) {
    NVENC_THROW_ERROR("nvEncLockBitstream failed", lock_status);
  }
  return packet;
}

void NvEncoder::UnmapAllPendingInputs() {
  if (!encoder_) {
    mapped_inputs_.clear();
    return;
  }
  for (NV_ENC_INPUT_PTR& ptr : mapped_inputs_) {
    if (ptr) {
      api_.nvEncUnmapInputResource(encoder_, ptr);
      ptr = nullptr;
    }
  }
  mapped_inputs_.clear();
}

bool NvEncoder::SetRates(uint32_t frame_rate_num, uint32_t average_bit_rate) {
  if (!encoder_initialized_ || !encoder_) {
    return false;
  }

  const uint32_t safe_fps = std::max<uint32_t>(1, frame_rate_num);
  NV_ENC_CONFIG next_config = encode_config_;
  next_config.version = NV_ENC_CONFIG_VER;
  next_config.rcParams.version = NV_ENC_RC_PARAMS_VER;
  next_config.rcParams.averageBitRate = average_bit_rate;
  if (next_config.rcParams.maxBitRate != 0 &&
      next_config.rcParams.maxBitRate < average_bit_rate) {
    next_config.rcParams.maxBitRate = average_bit_rate;
  }
  const uint64_t vbv_size =
      (static_cast<uint64_t>(average_bit_rate) * 5ULL) / safe_fps;
  next_config.rcParams.vbvBufferSize = static_cast<uint32_t>(
      std::min<uint64_t>(vbv_size, std::numeric_limits<uint32_t>::max()));
  next_config.rcParams.vbvInitialDelay = next_config.rcParams.vbvBufferSize;

  NV_ENC_RECONFIGURE_PARAMS reconfig = {};
  reconfig.version = NV_ENC_RECONFIGURE_PARAMS_VER;
  reconfig.reInitEncodeParams = init_params_;
  reconfig.reInitEncodeParams.version = NV_ENC_INITIALIZE_PARAMS_VER;
  reconfig.reInitEncodeParams.encodeConfig = &next_config;
  reconfig.reInitEncodeParams.frameRateNum = safe_fps;
  reconfig.reInitEncodeParams.frameRateDen = 1;
  reconfig.resetEncoder = 0;
  reconfig.forceIDR = 0;

  NVENC_API_CALL(api_.nvEncReconfigureEncoder(encoder_, &reconfig));

  encode_config_ = next_config;
  init_params_ = reconfig.reInitEncodeParams;
  init_params_.encodeConfig = &encode_config_;
  return true;
}

void NvEncoder::RegisterInputResources(std::vector<void*> input_frames,
                                       NV_ENC_INPUT_RESOURCE_TYPE resource_type,
                                       int width,
                                       int height,
                                       int pitch,
                                       NV_ENC_BUFFER_FORMAT buffer_format) {
  if (width <= 0 || height <= 0 || pitch <= 0) {
    NVENC_THROW_ERROR("NVENC RegisterInputResources requires positive geometry",
                      NV_ENC_ERR_INVALID_PARAM);
  }
  const uint32_t min_pitch =
      GetWidthInBytes(buffer_format, static_cast<uint32_t>(width));
  if (static_cast<uint32_t>(pitch) < min_pitch) {
    NVENC_THROW_ERROR("NVENC input pitch smaller than row width in bytes",
                      NV_ENC_ERR_INVALID_PARAM);
  }
  UnregisterInputResources();
  input_frames_.reserve(input_frames.size());
  registered_resources_.reserve(input_frames.size());

  const uint32_t num_chroma_planes = GetNumChromaPlanes(buffer_format);
  const uint32_t chroma_pitch =
      GetChromaPitch(buffer_format, static_cast<uint32_t>(pitch));
  std::vector<uint32_t> chroma_offsets;
  GetChromaSubPlaneOffsets(buffer_format, static_cast<uint32_t>(pitch),
                           static_cast<uint32_t>(height), chroma_offsets);

  for (void* raw_ptr : input_frames) {
    NV_ENC_REGISTER_RESOURCE reg = {};
    reg.version = NV_ENC_REGISTER_RESOURCE_VER;
    reg.resourceType = resource_type;
    reg.width = static_cast<uint32_t>(width);
    reg.height = static_cast<uint32_t>(height);
    reg.pitch = static_cast<uint32_t>(pitch);
    reg.resourceToRegister = raw_ptr;
    reg.bufferFormat = buffer_format;
    reg.bufferUsage = NV_ENC_INPUT_IMAGE;

    NVENC_API_CALL(api_.nvEncRegisterResource(encoder_, &reg));
    registered_resources_.push_back(reg.registeredResource);

    NvEncInputFrame frame = {};
    frame.inputPtr = raw_ptr;
    frame.pitch = static_cast<uint32_t>(pitch);
    frame.chromaPitch = chroma_pitch;
    frame.numChromaPlanes = num_chroma_planes;
    frame.bufferFormat = buffer_format;
    frame.resourceType = resource_type;
    for (uint32_t p = 0; p < num_chroma_planes && p < 2; ++p) {
      frame.chromaOffsets[p] = chroma_offsets[p];
    }
    input_frames_.push_back(frame);
  }
}

void NvEncoder::UnregisterInputResources() {
  if (encoder_) {
    for (NV_ENC_REGISTERED_PTR reg : registered_resources_) {
      if (reg) {
        api_.nvEncUnregisterResource(encoder_, reg);
      }
    }
  }
  registered_resources_.clear();
  input_frames_.clear();
}

uint32_t NvEncoder::GetNumChromaPlanes(NV_ENC_BUFFER_FORMAT format) {
  switch (format) {
    case NV_ENC_BUFFER_FORMAT_NV12:
    case NV_ENC_BUFFER_FORMAT_YUV420_10BIT:
      return 1;
    case NV_ENC_BUFFER_FORMAT_YV12:
    case NV_ENC_BUFFER_FORMAT_IYUV:
    case NV_ENC_BUFFER_FORMAT_YUV444:
    case NV_ENC_BUFFER_FORMAT_YUV444_10BIT:
      return 2;
    default:
      return 0;
  }
}

uint32_t NvEncoder::GetChromaPitch(NV_ENC_BUFFER_FORMAT format,
                                   uint32_t luma_pitch) {
  switch (format) {
    case NV_ENC_BUFFER_FORMAT_YV12:
    case NV_ENC_BUFFER_FORMAT_IYUV:
      return (luma_pitch + 1) / 2;
    case NV_ENC_BUFFER_FORMAT_NV12:
    case NV_ENC_BUFFER_FORMAT_YUV420_10BIT:
    case NV_ENC_BUFFER_FORMAT_YUV444:
    case NV_ENC_BUFFER_FORMAT_YUV444_10BIT:
      return luma_pitch;
    default:
      return 0;
  }
}

uint32_t NvEncoder::GetChromaHeight(NV_ENC_BUFFER_FORMAT format,
                                    uint32_t luma_height) {
  switch (format) {
    case NV_ENC_BUFFER_FORMAT_NV12:
    case NV_ENC_BUFFER_FORMAT_YV12:
    case NV_ENC_BUFFER_FORMAT_IYUV:
    case NV_ENC_BUFFER_FORMAT_YUV420_10BIT:
      return (luma_height + 1) / 2;
    case NV_ENC_BUFFER_FORMAT_YUV444:
    case NV_ENC_BUFFER_FORMAT_YUV444_10BIT:
      return luma_height;
    default:
      return 0;
  }
}

uint32_t NvEncoder::GetWidthInBytes(NV_ENC_BUFFER_FORMAT format,
                                    uint32_t width) {
  switch (format) {
    case NV_ENC_BUFFER_FORMAT_NV12:
    case NV_ENC_BUFFER_FORMAT_YV12:
    case NV_ENC_BUFFER_FORMAT_IYUV:
    case NV_ENC_BUFFER_FORMAT_YUV444:
    case NV_ENC_BUFFER_FORMAT_U8:
      return width;
    case NV_ENC_BUFFER_FORMAT_YUV420_10BIT:
    case NV_ENC_BUFFER_FORMAT_YUV444_10BIT:
      return width * 2;
    case NV_ENC_BUFFER_FORMAT_ARGB:
    case NV_ENC_BUFFER_FORMAT_ARGB10:
    case NV_ENC_BUFFER_FORMAT_AYUV:
    case NV_ENC_BUFFER_FORMAT_ABGR:
    case NV_ENC_BUFFER_FORMAT_ABGR10:
      return width * 4;
    default:
      NVENC_THROW_ERROR("Unsupported NVENC buffer format",
                        NV_ENC_ERR_INVALID_PARAM);
  }
}

void NvEncoder::GetChromaSubPlaneOffsets(NV_ENC_BUFFER_FORMAT format,
                                         uint32_t pitch,
                                         uint32_t height,
                                         std::vector<uint32_t>& offsets) {
  offsets.clear();
  const uint64_t chroma_height = GetChromaHeight(format, height);
  const uint64_t chroma_pitch = GetChromaPitch(format, pitch);
  const uint64_t y_bytes = static_cast<uint64_t>(pitch) * height;
  const uint64_t c_bytes = chroma_pitch * chroma_height;
  if (y_bytes > std::numeric_limits<uint32_t>::max() ||
      c_bytes > std::numeric_limits<uint32_t>::max() - y_bytes) {
    NVENC_THROW_ERROR("NVENC chroma plane offset overflow",
                      NV_ENC_ERR_INVALID_PARAM);
  }
  switch (format) {
    case NV_ENC_BUFFER_FORMAT_NV12:
    case NV_ENC_BUFFER_FORMAT_YUV420_10BIT:
      offsets.push_back(static_cast<uint32_t>(y_bytes));
      break;
    case NV_ENC_BUFFER_FORMAT_YV12:
    case NV_ENC_BUFFER_FORMAT_IYUV:
    case NV_ENC_BUFFER_FORMAT_YUV444:
    case NV_ENC_BUFFER_FORMAT_YUV444_10BIT:
      offsets.push_back(static_cast<uint32_t>(y_bytes));
      offsets.push_back(static_cast<uint32_t>(y_bytes + c_bytes));
      break;
    default:
      break;
  }
}
