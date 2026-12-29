#include "livekit/clip_tap.h"

#include <algorithm>
#include <cctype>
#include <chrono>
#include <string>

#include "api/video/video_codec_type.h"

namespace livekit_ffi {

namespace {

std::atomic<bool> g_clip_tap_enabled{false};
std::atomic<uint64_t> g_clip_keyframe_interval_ms{0};
std::atomic<RooftopClipFrameCb> g_clip_frame_cb{nullptr};
// Starts at 1 so a fresh transformer with cached_gen_ == 0 performs one lookup.
std::atomic<uint64_t> g_registry_gen{1};

webrtc::Mutex& RegistryMutex() {
  static webrtc::Mutex* mutex = new webrtc::Mutex();
  return *mutex;
}

std::unordered_map<std::string, std::string>& TappedTracks() {
  static auto* map = new std::unordered_map<std::string, std::string>();
  return *map;
}

uint64_t SteadyNowMicros() {
  auto now = std::chrono::steady_clock::now().time_since_epoch();
  return static_cast<uint64_t>(
      std::chrono::duration_cast<std::chrono::microseconds>(now).count());
}

ClipVideoCodec DetectCodec(const webrtc::TransformableVideoFrameInterface& vf) {
  switch (vf.Metadata().GetCodec()) {
    case webrtc::kVideoCodecH264:
      return ClipVideoCodec::H264;
    case webrtc::kVideoCodecAV1:
      return ClipVideoCodec::AV1;
    case webrtc::kVideoCodecVP8:
      return ClipVideoCodec::VP8;
    case webrtc::kVideoCodecVP9:
      return ClipVideoCodec::VP9;
    case webrtc::kVideoCodecH265:
      return ClipVideoCodec::H265;
    default:
      break;
  }

  std::string mime = vf.GetMimeType();
  std::transform(mime.begin(), mime.end(), mime.begin(), [](unsigned char c) {
    return static_cast<char>(std::tolower(c));
  });
  if (mime.find("h264") != std::string::npos ||
      mime.find("avc") != std::string::npos) {
    return ClipVideoCodec::H264;
  }
  if (mime.find("av1") != std::string::npos) {
    return ClipVideoCodec::AV1;
  }
  if (mime.find("vp8") != std::string::npos) {
    return ClipVideoCodec::VP8;
  }
  if (mime.find("vp9") != std::string::npos) {
    return ClipVideoCodec::VP9;
  }
  if (mime.find("h265") != std::string::npos ||
      mime.find("hevc") != std::string::npos) {
    return ClipVideoCodec::H265;
  }
  return ClipVideoCodec::Unknown;
}

std::string LookupPeerForTrack(const std::string& track_id) {
  if (track_id.empty()) {
    return {};
  }
  webrtc::MutexLock lock(&RegistryMutex());
  const auto& tracks = TappedTracks();
  auto it = tracks.find(track_id);
  if (it == tracks.end()) {
    return {};
  }
  return it->second;
}

}  // namespace

uint64_t ClipKeyframeIntervalMs() {
  return g_clip_keyframe_interval_ms.load(std::memory_order_relaxed);
}

EncodedVideoTapTransformer::EncodedVideoTapTransformer(std::string track_id,
                                                       bool is_sender)
    : is_sender_(is_sender), track_id_(std::move(track_id)) {}

void EncodedVideoTapTransformer::SetTrackId(std::string track_id) {
  webrtc::MutexLock lock(&mutex_);
  track_id_ = std::move(track_id);
  cached_gen_ = 0;
  cached_peer_.clear();
}

void EncodedVideoTapTransformer::DispatchIfTapped(
    const webrtc::TransformableFrameInterface& frame) {
  const auto cb = g_clip_frame_cb.load(std::memory_order_acquire);
  if (!cb) {
    return;
  }

  std::string peer;
  {
    webrtc::MutexLock lock(&mutex_);
    const uint64_t gen = g_registry_gen.load(std::memory_order_acquire);
    if (cached_gen_ != gen) {
      cached_peer_ = LookupPeerForTrack(track_id_);
      cached_gen_ = gen;
    }
    peer = cached_peer_;
  }
  if (peer.empty()) {
    return;
  }

  const auto* vf =
      dynamic_cast<const webrtc::TransformableVideoFrameInterface*>(&frame);
  if (!vf) {
    return;
  }

  const auto data = vf->GetData();
  if (data.empty()) {
    return;
  }

  const auto meta = vf->Metadata();
  const ClipVideoCodec codec = DetectCodec(*vf);
  const bool is_keyframe =
      vf->IsKeyFrame() ||
      meta.GetFrameType() == webrtc::VideoFrameType::kVideoFrameKey;

  cb(reinterpret_cast<const uint8_t*>(peer.data()), peer.size(),
     static_cast<uint8_t>(codec), is_sender_, is_keyframe, vf->GetSsrc(),
     meta.GetSimulcastIdx(), meta.GetWidth(), meta.GetHeight(),
     vf->GetTimestamp(), SteadyNowMicros(), data.data(), data.size());
}

void EncodedVideoTapTransformer::Transform(
    std::unique_ptr<webrtc::TransformableFrameInterface> frame) {
  if (!frame) {
    return;
  }

  if (g_clip_tap_enabled.load(std::memory_order_relaxed)) {
    DispatchIfTapped(*frame);
  }

  const uint32_t ssrc = frame->GetSsrc();
  webrtc::scoped_refptr<webrtc::TransformedFrameCallback> cb;
  {
    webrtc::MutexLock lock(&mutex_);
    auto it = sink_callbacks_.find(ssrc);
    if (it != sink_callbacks_.end()) {
      cb = it->second;
    } else {
      cb = callback_;
    }
  }

  if (cb) {
    cb->OnTransformedFrame(std::move(frame));
  }
}

void EncodedVideoTapTransformer::RegisterTransformedFrameCallback(
    webrtc::scoped_refptr<webrtc::TransformedFrameCallback> callback) {
  webrtc::MutexLock lock(&mutex_);
  callback_ = std::move(callback);
}

void EncodedVideoTapTransformer::RegisterTransformedFrameSinkCallback(
    webrtc::scoped_refptr<webrtc::TransformedFrameCallback> callback,
    uint32_t ssrc) {
  webrtc::MutexLock lock(&mutex_);
  sink_callbacks_[ssrc] = std::move(callback);
}

void EncodedVideoTapTransformer::UnregisterTransformedFrameCallback() {
  webrtc::MutexLock lock(&mutex_);
  callback_ = nullptr;
}

void EncodedVideoTapTransformer::UnregisterTransformedFrameSinkCallback(
    uint32_t ssrc) {
  webrtc::MutexLock lock(&mutex_);
  sink_callbacks_.erase(ssrc);
}

}  // namespace livekit_ffi

extern "C" {

void rooftop_clip_tap_set_callback(livekit_ffi::RooftopClipFrameCb cb) {
  livekit_ffi::g_clip_frame_cb.store(cb, std::memory_order_release);
}

void rooftop_clip_tap_set_enabled(bool enabled) {
  livekit_ffi::g_clip_tap_enabled.store(enabled, std::memory_order_release);
}

void rooftop_clip_tap_set_keyframe_interval_ms(uint64_t interval_ms) {
  livekit_ffi::g_clip_keyframe_interval_ms.store(interval_ms,
                                                 std::memory_order_release);
}

void rooftop_clip_tap_register_track(const char* track_id,
                                     size_t track_id_len,
                                     const char* peer_key,
                                     size_t peer_key_len) {
  if (!track_id || track_id_len == 0 || !peer_key || peer_key_len == 0) {
    return;
  }
  {
    webrtc::MutexLock lock(&livekit_ffi::RegistryMutex());
    livekit_ffi::TappedTracks()[std::string(track_id, track_id_len)] =
        std::string(peer_key, peer_key_len);
  }
  livekit_ffi::g_registry_gen.fetch_add(1, std::memory_order_release);
}

void rooftop_clip_tap_unregister_track(const char* track_id,
                                       size_t track_id_len) {
  if (!track_id || track_id_len == 0) {
    return;
  }
  {
    webrtc::MutexLock lock(&livekit_ffi::RegistryMutex());
    livekit_ffi::TappedTracks().erase(std::string(track_id, track_id_len));
  }
  livekit_ffi::g_registry_gen.fetch_add(1, std::memory_order_release);
}

void rooftop_clip_tap_clear_tracks() {
  {
    webrtc::MutexLock lock(&livekit_ffi::RegistryMutex());
    livekit_ffi::TappedTracks().clear();
  }
  livekit_ffi::g_registry_gen.fetch_add(1, std::memory_order_release);
}

}  // extern "C"
