#include "livekit/resting_encoder.h"

#include <algorithm>
#include <chrono>
#include <mutex>
#include <optional>
#include <utility>
#include <vector>

#include "api/video/i420_buffer.h"
#include "api/video/video_frame.h"
#include "api/video_codecs/video_codec.h"
#include "modules/video_coding/include/video_error_codes.h"
#include "rtc_base/logging.h"
#if defined(USE_MF_VIDEO_CODEC)
#include "mf/mf_common.h"
#endif

namespace livekit_ffi {
namespace {

int64_t NowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

class RestingEncoder;

// Taken before an encoder's own lock is tried, never waited for the other way round.
std::mutex& RegistryLock() {
  static std::mutex* lock = new std::mutex();
  return *lock;
}

std::vector<RestingEncoder*>& Registry() {
  static auto* all = new std::vector<RestingEncoder*>();
  return *all;
}

class RestingEncoder final : public webrtc::VideoEncoder {
 public:
  explicit RestingEncoder(std::unique_ptr<webrtc::VideoEncoder> encoder)
      : encoder_(std::move(encoder)) {
    std::lock_guard<std::mutex> lock(RegistryLock());
    Registry().push_back(this);
  }

  ~RestingEncoder() override {
    std::lock_guard<std::mutex> lock(RegistryLock());
    std::erase(Registry(), this);
  }

  void SetFecControllerOverride(
      webrtc::FecControllerOverride* fec_controller_override) override {
    std::lock_guard<std::mutex> lock(mutex_);
    encoder_->SetFecControllerOverride(fec_controller_override);
  }

  int InitEncode(const webrtc::VideoCodec* codec,
                 const Settings& settings) override {
    RestIdleEncoders(this, kEncoderIdleMs);
    std::lock_guard<std::mutex> lock(mutex_);
    is_resting_ = false;
    rates_.reset();
    if (codec) codec_ = *codec;
    settings_.emplace(settings);
    last_picture_ms_ = NowMs();
    const int result = encoder_->InitEncode(codec, settings);
    // One that was refused holds no place, and must not be opened later by its next picture.
    is_open_ = codec && result == WEBRTC_VIDEO_CODEC_OK;
    return result;
  }

  int32_t RegisterEncodeCompleteCallback(
      webrtc::EncodedImageCallback* callback) override {
    std::lock_guard<std::mutex> lock(mutex_);
    callback_ = callback;
    return encoder_->RegisterEncodeCompleteCallback(callback);
  }

  int32_t Release() override {
    std::lock_guard<std::mutex> lock(mutex_);
    is_resting_ = false;
    is_open_ = false;
    return encoder_->Release();
  }

  int32_t Encode(
      const webrtc::VideoFrame& frame,
      const std::vector<webrtc::VideoFrameType>* frame_types) override {
    std::lock_guard<std::mutex> lock(mutex_);
    last_picture_ms_ = NowMs();
    if (is_resting_) {
      // The others that have nothing to do make room first. Only their locks are tried.
      RestIdleEncoders(this, kEncoderIdleMs);
      const int result = encoder_->InitEncode(&codec_, *settings_);
      if (result != WEBRTC_VIDEO_CODEC_OK) return result;
      is_resting_ = false;
      encoder_->RegisterEncodeCompleteCallback(callback_);
      if (rates_) encoder_->SetRates(*rates_);
      // Nothing before this picture can be built on: whoever watches needs a whole one, in every size.
      const size_t sizes =
          frame_types && !frame_types->empty()
              ? frame_types->size()
              : std::max<size_t>(1, codec_.numberOfSimulcastStreams);
      const std::vector<webrtc::VideoFrameType> whole(
          sizes, webrtc::VideoFrameType::kVideoFrameKey);
      return encoder_->Encode(frame, &whole);
    }
    return encoder_->Encode(frame, frame_types);
  }

  void SetRates(const RateControlParameters& parameters) override {
    std::lock_guard<std::mutex> lock(mutex_);
    rates_ = parameters;
    if (!is_resting_) encoder_->SetRates(parameters);
  }

  void OnPacketLossRateUpdate(float packet_loss_rate) override {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!is_resting_) encoder_->OnPacketLossRateUpdate(packet_loss_rate);
  }

  void OnRttUpdate(int64_t rtt_ms) override {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!is_resting_) encoder_->OnRttUpdate(rtt_ms);
  }

  void OnLossNotification(const LossNotification& loss_notification) override {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!is_resting_) encoder_->OnLossNotification(loss_notification);
  }

  EncoderInfo GetEncoderInfo() const override {
    std::lock_guard<std::mutex> lock(mutex_);
    // Asked before each picture: at rest it stays the encoder it was.
    return is_resting_ ? info_ : encoder_->GetEncoderInfo();
  }

  void RestIfIdle(int64_t now_ms, int64_t idle_ms) {
    std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
    // In use at this instant: not idle.
    if (!lock.owns_lock() || !is_open_ || is_resting_ ||
        now_ms - last_picture_ms_ < idle_ms) {
      return;
    }
    info_ = encoder_->GetEncoderInfo();
    if (!info_.is_hardware_accelerated) return;
    encoder_->Release();
    is_resting_ = true;
    RTC_LOG(LS_INFO) << "Idle encoder off the graphics card: "
                     << info_.implementation_name;
  }

 private:
  mutable std::mutex mutex_;
  bool is_open_ = false;
  bool is_resting_ = false;
  int64_t last_picture_ms_ = 0;
  webrtc::VideoCodec codec_;
  std::optional<Settings> settings_;
  std::optional<RateControlParameters> rates_;
  webrtc::EncodedImageCallback* callback_ = nullptr;
  EncoderInfo info_;
  std::unique_ptr<webrtc::VideoEncoder> encoder_;
};

}  // namespace

std::unique_ptr<webrtc::VideoEncoder> MakeRestingEncoder(
    std::unique_ptr<webrtc::VideoEncoder> encoder) {
  return std::make_unique<RestingEncoder>(std::move(encoder));
}

void RestIdleEncoders(const webrtc::VideoEncoder* except, int64_t idle_ms) {
#if defined(USE_MF_VIDEO_CODEC)
  // Closing an encoder calls COM, and this may run on a thread that never did.
  const ScopedComInit com;
#endif
  const int64_t now_ms = NowMs();
  std::lock_guard<std::mutex> lock(RegistryLock());
  for (RestingEncoder* one : Registry()) {
    if (one != except) one->RestIfIdle(now_ms, idle_ms);
  }
}

#ifdef LIVEKIT_TEST
namespace {

struct Seen {
  int32_t opened = 0, closed = 0, pictures = 0, kbps = 0, whole = 0;
};

class CountingEncoder final : public webrtc::VideoEncoder {
 public:
  CountingEncoder(Seen* seen, bool on_the_card, bool is_refused = false)
      : seen_(seen), on_the_card_(on_the_card), is_refused_(is_refused) {}

  int InitEncode(const webrtc::VideoCodec*, const Settings&) override {
    if (is_refused_) return WEBRTC_VIDEO_CODEC_ERROR;
    ++seen_->opened;
    is_open_ = true;
    seen_->kbps = 0;
    callback_ = nullptr;
    return WEBRTC_VIDEO_CODEC_OK;
  }
  int32_t RegisterEncodeCompleteCallback(
      webrtc::EncodedImageCallback* callback) override {
    callback_ = callback;
    return WEBRTC_VIDEO_CODEC_OK;
  }
  int32_t Release() override {
    if (is_open_ || is_refused_) ++seen_->closed;
    is_open_ = false;
    return WEBRTC_VIDEO_CODEC_OK;
  }
  int32_t Encode(const webrtc::VideoFrame&,
                 const std::vector<webrtc::VideoFrameType>* types) override {
    if (!is_open_) return WEBRTC_VIDEO_CODEC_UNINITIALIZED;
    ++seen_->pictures;
    if (types && !types->empty() &&
        std::ranges::all_of(*types, [](webrtc::VideoFrameType type) {
          return type == webrtc::VideoFrameType::kVideoFrameKey;
        })) {
      seen_->whole += static_cast<int32_t>(types->size());
    }
    if (callback_) callback_->OnEncodedImage(webrtc::EncodedImage(), nullptr);
    return WEBRTC_VIDEO_CODEC_OK;
  }
  void SetRates(const RateControlParameters& parameters) override {
    seen_->kbps = parameters.bitrate.get_sum_kbps();
  }
  EncoderInfo GetEncoderInfo() const override {
    EncoderInfo info;
    info.is_hardware_accelerated = on_the_card_;
    return info;
  }

 private:
  Seen* seen_;
  bool on_the_card_;
  bool is_refused_;
  bool is_open_ = false;
  webrtc::EncodedImageCallback* callback_ = nullptr;
};

class CountingCallback final : public webrtc::EncodedImageCallback {
 public:
  Result OnEncodedImage(const webrtc::EncodedImage&,
                        const webrtc::CodecSpecificInfo*) override {
    ++received;
    return Result(Result::OK);
  }
  void OnFrameDropped(uint32_t, int, bool) override {}
  int32_t received = 0;
};

}  // namespace

rust::Vec<int32_t> resting_encoder_for_test(bool on_the_card, int32_t idle_ms) {
  Seen seen;
  CountingCallback callback;
  auto encoder =
      MakeRestingEncoder(std::make_unique<CountingEncoder>(&seen, on_the_card));
  const webrtc::VideoCodec codec;
  encoder->InitEncode(&codec, webrtc::VideoEncoder::Settings(
                                  webrtc::VideoEncoder::Capabilities(false), 1,
                                  1200));
  encoder->RegisterEncodeCompleteCallback(&callback);
  webrtc::VideoBitrateAllocation bitrate;
  bitrate.SetBitrate(0, 0, 500'000);
  encoder->SetRates(
      webrtc::VideoEncoder::RateControlParameters(bitrate, 30.0));
  const webrtc::VideoFrame frame =
      webrtc::VideoFrame::Builder()
          .set_video_frame_buffer(webrtc::I420Buffer::Create(2, 2))
          .build();
  // Two sizes, neither asked whole.
  const std::vector<webrtc::VideoFrameType> usual(
      2, webrtc::VideoFrameType::kVideoFrameDelta);
  encoder->Encode(frame, &usual);
  RestIdleEncoders(nullptr, idle_ms);
  const int32_t closed = seen.closed;
  encoder->Encode(frame, &usual);
  rust::Vec<int32_t> result;
  for (int32_t value :
       {seen.opened, closed, seen.pictures, seen.kbps, callback.received,
        seen.whole}) {
    result.push_back(value);
  }
  return result;
}

int32_t refused_encoder_for_test() {
  Seen seen;
  auto encoder = MakeRestingEncoder(
      std::make_unique<CountingEncoder>(&seen, true, /*is_refused=*/true));
  const webrtc::VideoCodec codec;
  encoder->InitEncode(&codec, webrtc::VideoEncoder::Settings(
                                  webrtc::VideoEncoder::Capabilities(false), 1,
                                  1200));
  RestIdleEncoders(nullptr, 0);
  return seen.closed;
}
#endif

}  // namespace livekit_ffi

// Called by the application (rooftop-rtc) a moment after a share or a camera stopped.
extern "C" void rooftop_rest_idle_encoders() {
  livekit_ffi::RestIdleEncoders(nullptr, livekit_ffi::kEncoderIdleMs);
}
