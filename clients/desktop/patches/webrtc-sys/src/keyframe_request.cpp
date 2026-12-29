#include "livekit/keyframe_request.h"

#ifdef LIVEKIT_TEST
#include <deque>

namespace livekit_ffi {

rust::Vec<int32_t> keyframe_request_for_test(int32_t ignored,
                                             int32_t delay,
                                             int32_t pictures) {
  constexpr int64_t kPicture = 10'000'000 / 60;
  constexpr int32_t kAskedAt = 10;
  struct Picture {
    int32_t index;
    bool is_whole;
  };
  KeyframeRequest request;
  std::deque<Picture> inside;
  bool is_new = true;
  int32_t answered_at = -1, told = 0, restarts = 0, whole = 0;
  for (int32_t i = 0; i < pictures; ++i) {
    const int64_t now = i * kPicture;
    if (i == kAskedAt) request.Ask();
    if (request.ShouldRestart(now)) {
      request.Reset();
      inside.clear();
      is_new = true;
      ++restarts;
    }
    bool is_whole = is_new;
    if (request.TakeForce(now) && !is_new) {
      ++told;
      is_whole = told > ignored;
    }
    is_new = false;
    inside.push_back({i, is_whole});
    if (static_cast<int32_t>(inside.size()) <= delay) continue;
    const Picture out = inside.front();
    inside.pop_front();
    request.OnEncoded(out.index * kPicture, out.is_whole);
    if (!out.is_whole) continue;
    ++whole;
    if (out.index >= kAskedAt && answered_at < 0) answered_at = out.index;
  }
  rust::Vec<int32_t> result;
  for (int32_t value : {answered_at, told, restarts, whole}) {
    result.push_back(value);
  }
  return result;
}

}  // namespace livekit_ffi
#endif
