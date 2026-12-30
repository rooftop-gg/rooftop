#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

#include "rust/cxx.h"

namespace livekit_ffi {

// Rooftop: appends an encoded picture in a form that end-to-end encryption leaves readable to whoever
// receives it. Two habits of Intel's Quick Sync encoder, both allowed, hid the picture from them:
//
// - A three-byte start code (00 00 01) before the picture itself. RTP carries no start code: the one who
//   receives puts back four bytes (00 00 00 01). All that comes before the picture is signed as it was
//   sent, start codes included: one byte more, and no picture was ever decrypted.
// - A whole picture (IDR) that says « I, and so are all its slices » (type 7), in seven bits. Only the
//   first byte of a slice is left in clear, and the number of its parameters (PPS) then falls in the next
//   one: read encrypted, it is any number, and the browser throws the picture away until chance gives
//   the right one. « I » alone (type 2) takes three bits, and keeps that number in the first byte.
//
// `is_baseline`: the stream has the Baseline profile. The second change moves every bit that follows,
// which the arithmetic coding of the other profiles does not allow.
void AppendForE2ee(const uint8_t* data, size_t size, bool is_baseline, std::vector<uint8_t>* out);

#ifdef LIVEKIT_TEST
rust::Vec<uint8_t> h264_for_e2ee_for_test(rust::Slice<const uint8_t> picture, bool is_baseline);
#endif

}  // namespace livekit_ffi
