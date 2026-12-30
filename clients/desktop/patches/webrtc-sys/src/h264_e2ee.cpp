#include "livekit/h264_e2ee.h"

namespace livekit_ffi {
namespace {

constexpr uint8_t kIdr = 5;
// First macroblock 0 (« 1 »), then slice type 7 (« 0001000 »).
constexpr uint8_t kFirstSliceOfType7 = 0x88;

// Appends one part (NAL unit), its start code left out.
void AppendPart(const uint8_t* part, size_t size, bool is_baseline, std::vector<uint8_t>* out) {
  if (!is_baseline || size < 3 || (part[0] & 0x1f) != kIdr || part[1] != kFirstSliceOfType7) {
    out->insert(out->end(), part, part + size);
    return;
  }
  // Without the bytes that keep start codes out of a part (00 00 03).
  std::vector<uint8_t> bare;
  bare.reserve(size);
  int zeros = 0;
  for (size_t i = 2; i < size; ++i) {
    if (zeros >= 2 && part[i] == 3) {
      zeros = 0;
      continue;
    }
    zeros = part[i] == 0 ? zeros + 1 : 0;
    bare.push_back(part[i]);
  }
  // The same bits four places earlier, after first macroblock 0 (« 1 ») and slice type 2 (« 011 »).
  std::vector<uint8_t> moved;
  moved.reserve(bare.size() + 1);
  uint8_t high = 0xb;
  for (uint8_t byte : bare) {
    moved.push_back(static_cast<uint8_t>(high << 4 | byte >> 4));
    high = byte & 0xf;
  }
  moved.push_back(static_cast<uint8_t>(high << 4));
  // The last bit set ends the slice: a byte without any is no longer part of it.
  while (!moved.empty() && moved.back() == 0) moved.pop_back();

  out->push_back(part[0]);
  zeros = 0;
  for (uint8_t byte : moved) {
    if (zeros >= 2 && byte <= 3) {
      out->push_back(3);
      zeros = 0;
    }
    out->push_back(byte);
    zeros = byte == 0 ? zeros + 1 : 0;
  }
}

}  // namespace

void AppendForE2ee(const uint8_t* data, size_t size, bool is_baseline, std::vector<uint8_t>* out) {
  static constexpr uint8_t kStartCode[] = {0, 0, 0, 1};
  out->reserve(out->size() + size + 16);
  size_t from = 0;
  bool in_part = false;
  const auto close = [&](size_t end) {
    if (in_part) {
      AppendPart(data + from, end - from, is_baseline, out);
    } else {
      out->insert(out->end(), data + from, data + end);
    }
  };
  size_t i = 0;
  while (i + 2 < size) {
    if (data[i + 2] > 1) {
      // No start code goes through this byte.
      i += 3;
    } else if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1) {
      // A part never ends with a zero: those before the « 1 » are the start code's.
      size_t end = i;
      while (end > from && data[end - 1] == 0) --end;
      close(end);
      out->insert(out->end(), kStartCode, kStartCode + sizeof(kStartCode));
      i += 3;
      from = i;
      in_part = true;
    } else {
      ++i;
    }
  }
  close(size);
}

#ifdef LIVEKIT_TEST
rust::Vec<uint8_t> h264_for_e2ee_for_test(rust::Slice<const uint8_t> picture, bool is_baseline) {
  std::vector<uint8_t> out;
  AppendForE2ee(picture.data(), picture.size(), is_baseline, &out);
  rust::Vec<uint8_t> result;
  for (uint8_t byte : out) result.push_back(byte);
  return result;
}
#endif

}  // namespace livekit_ffi
