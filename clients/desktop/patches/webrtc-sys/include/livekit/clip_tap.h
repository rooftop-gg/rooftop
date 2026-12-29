#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>

#include "api/frame_transformer_interface.h"
#include "api/scoped_refptr.h"
#include "rtc_base/synchronization/mutex.h"

namespace livekit_ffi {

enum class ClipVideoCodec : uint8_t {
  Unknown = 0,
  H264 = 1,
  AV1 = 2,
  VP8 = 3,
  VP9 = 4,
  H265 = 5,
};

using RooftopClipFrameCb = void (*)(const uint8_t* peer_ptr,
                                    size_t peer_len,
                                    uint8_t codec,
                                    bool is_sender,
                                    bool is_keyframe,
                                    uint32_t ssrc,
                                    uint8_t simulcast_idx,
                                    uint16_t width,
                                    uint16_t height,
                                    uint32_t rtp_timestamp,
                                    uint64_t arrival_us,
                                    const uint8_t* data_ptr,
                                    size_t data_len);

/// Zero-transcode encoded video bitstream tap placed on the cleartext side of
/// WebRTC's FrameTransformer pipeline:
/// - Sender:   Encoder -> EncodedVideoTapTransformer -> FrameCryptor (encrypt) -> Packetizer
/// - Receiver: Depacketizer -> FrameCryptor (decrypt) -> EncodedVideoTapTransformer -> Decoder
///
/// When clips are disabled (default), `Transform` performs a single relaxed atomic
/// load (~0.5 ns) and forwards the frame untouched with zero copies and zero locks.
class EncodedVideoTapTransformer : public webrtc::FrameTransformerInterface {
 public:
  EncodedVideoTapTransformer(std::string track_id, bool is_sender);
  ~EncodedVideoTapTransformer() override = default;

  void SetTrackId(std::string track_id);

  void Transform(
      std::unique_ptr<webrtc::TransformableFrameInterface> frame) override;

  void RegisterTransformedFrameCallback(
      webrtc::scoped_refptr<webrtc::TransformedFrameCallback> callback) override;
  void RegisterTransformedFrameSinkCallback(
      webrtc::scoped_refptr<webrtc::TransformedFrameCallback> callback,
      uint32_t ssrc) override;
  void UnregisterTransformedFrameCallback() override;
  void UnregisterTransformedFrameSinkCallback(uint32_t ssrc) override;

 private:
  void DispatchIfTapped(const webrtc::TransformableFrameInterface& frame);

  const bool is_sender_;
  webrtc::Mutex mutex_;
  std::string track_id_;
  uint64_t cached_gen_ = 0;
  std::string cached_peer_;
  webrtc::scoped_refptr<webrtc::TransformedFrameCallback> callback_;
  std::unordered_map<uint32_t,
                     webrtc::scoped_refptr<webrtc::TransformedFrameCallback>>
      sink_callbacks_;
};

/// Returns the requested periodic keyframe interval in milliseconds for local
/// screenshare encoders when clipping is armed (0 = disabled).
uint64_t ClipKeyframeIntervalMs();

}  // namespace livekit_ffi

extern "C" {

void rooftop_clip_tap_set_callback(livekit_ffi::RooftopClipFrameCb cb);
void rooftop_clip_tap_set_enabled(bool enabled);
void rooftop_clip_tap_set_keyframe_interval_ms(uint64_t interval_ms);
void rooftop_clip_tap_register_track(const char* track_id,
                                     size_t track_id_len,
                                     const char* peer_key,
                                     size_t peer_key_len);
void rooftop_clip_tap_unregister_track(const char* track_id,
                                       size_t track_id_len);
void rooftop_clip_tap_clear_tracks();

}  // extern "C"
