#pragma once

#include <cstdint>

#include "rust/cxx.h"

namespace livekit_ffi {

// Rooftop: a whole picture (IDR) asked of an encoder that may not give it.
//
// Someone who lost a packet for good sees nothing until the next whole picture. Telling the encoder to
// make one is only a wish: a driver may refuse it, or forget it, and say nothing. So the request stands
// until a whole picture comes out. Told `kTries` times in vain, the encoder is started again: its first
// picture is always whole.
//
// Times are those of the pictures given to the encoder, in units of 100 ns.
class KeyframeRequest {
 public:
  static constexpr int64_t kRetryAfter = 3'000'000;  // 300 ms
  static constexpr int kTries = 3;

  // A new encoder: it owes a whole picture first.
  void Reset() { *this = KeyframeRequest(); }

  void Ask() { wanted_ = true; }

  // Whether the encoder ignored every try, and must be started again before the picture of `now`.
  bool ShouldRestart(int64_t now) const { return IsIgnored(now) && tries_ >= kTries; }

  // Whether to tell the encoder that the picture of `now` must be whole. It counts as told.
  bool TakeForce(int64_t now) {
    if (!wanted_ || (tries_ > 0 && !IsIgnored(now))) return false;
    told_at_ = now;
    ignored_ = false;
    ++tries_;
    return true;
  }

  // The picture given to the encoder at `taken_at` came out.
  void OnEncoded(int64_t taken_at, bool is_keyframe) {
    if (is_keyframe && taken_at >= told_at_) {
      wanted_ = false;
      tries_ = 0;
      ignored_ = false;
    } else if (wanted_ && tries_ > 0 && taken_at >= told_at_) {
      // Pictures given before the request may still come out after it: they say nothing of it.
      ignored_ = true;
    }
  }

 private:
  bool IsIgnored(int64_t now) const {
    return wanted_ && ignored_ && now - told_at_ >= kRetryAfter;
  }

  bool wanted_ = true;
  bool ignored_ = false;
  int tries_ = 0;
  int64_t told_at_ = 0;
};

#ifdef LIVEKIT_TEST
// Runs an encoder that ignores its first `ignored` requests (its first picture is whole all the same, as
// after each start) and gives each picture `delay` later. A whole picture is asked for at the 10th of
// `pictures`, 60 a second. Returns the picture taken when it was next whole (-1: never), the times the
// encoder was told, the times it was started again, and the whole pictures it gave.
rust::Vec<int32_t> keyframe_request_for_test(int32_t ignored,
                                             int32_t delay,
                                             int32_t pictures);
#endif

}  // namespace livekit_ffi
