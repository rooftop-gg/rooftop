// Built and run by test-nvidia-decoder.sh: feeds pictures whose size keeps changing to the app's own NVIDIA
// decoder, as a shared screen does in its first second, one whole picture at a time as the app does.
// Each output buffer ends on a forbidden page, so a picture written past its buffer stops the test at once
// (a memory checker does not see what the driver writes). What comes out is compared byte for byte.
#include "NvDecoder/NvDecoder.h"
#include <sys/mman.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <map>
#include <vector>

static std::map<void*, std::pair<void*, size_t>>& guarded() {
  static std::map<void*, std::pair<void*, size_t>> m;
  return m;
}
void* operator new[](size_t n) {
  const size_t page = 4096, body = (n + page - 1) / page * page;
  if (n < 50000) return malloc(n);
  char* at = (char*)mmap(nullptr, body + page, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  mprotect(at + body, page, PROT_NONE);
  guarded()[at + body - n] = {at, body + page};
  return at + body - n;
}
void operator delete[](void* p) noexcept {
  auto it = guarded().find(p);
  if (it == guarded().end()) return free(p);
  munmap(it->second.first, it->second.second);
  guarded().erase(it);
}
void operator delete[](void* p, size_t) noexcept { operator delete[](p); }

using Bytes = std::vector<uint8_t>;
static Bytes read(const std::string& path) {
  std::ifstream f(path, std::ios::binary);
  return Bytes((std::istreambuf_iterator<char>(f)), {});
}

// One packet per picture. The files start each picture with a delimiter, which a call does not send.
static std::vector<Bytes> pictures(const Bytes& b, bool hevc) {
  std::vector<Bytes> out;
  for (size_t k = 0; k + 4 < b.size(); k++) {
    if (b[k] || b[k + 1] || b[k + 2] != 1) continue;
    const bool delimiter = hevc ? ((b[k + 3] >> 1) & 63) == 35 : (b[k + 3] & 31) == 9;
    if (delimiter) { out.push_back({}); continue; }
    if (out.empty()) continue;
    size_t end = k + 3;
    while (end + 3 < b.size() && !(b[end] == 0 && b[end + 1] == 0 && b[end + 2] == 1)) end++;
    if (end + 3 >= b.size()) end = b.size();
    out.back().insert(out.back().end(), {0, 0, 0, 1});
    out.back().insert(out.back().end(), b.begin() + k + 3, b.begin() + end);
  }
  return out;
}

int main(int argc, char** argv) {  // FORMAT DIR WIDTHxHEIGHT:PICTURES...
  if (argc < 4) return 2;
  setvbuf(stdout, nullptr, _IONBF, 0);
  const bool hevc = !strcmp(argv[1], "h265");
  CUdevice device; CUcontext context;
  if (cuInit(0) || cuDeviceGet(&device, 0) || cuCtxCreate(&context, 0, 0, device) || cuCtxSetCurrent(context)) return 2;
  auto* decoder = new NvDecoder(context, false, hevc ? cudaVideoCodec_HEVC : cudaVideoCodec_H264, true, false, nullptr, nullptr, false, 4096, 4096);
  int at = 0, wrong = 0;
  for (int a = 3; a < argc; a++) {
    int w, h, count;
    if (sscanf(argv[a], "%dx%d:%d", &w, &h, &count) != 3) return 2;
    const std::string name = std::string(argv[2]) + "/" + std::to_string(w) + "x" + std::to_string(h);
    const auto packets = pictures(read(name + "." + argv[1]), hevc);
    const Bytes expected = read(name + "." + argv[1] + ".nv12");
    const size_t size = (size_t)w * h * 3 / 2;
    if ((int)packets.size() < count || expected.size() < size * count) { printf("bad sample %s\n", name.c_str()); return 2; }
    for (int i = 0; i < count; i++, at++) {
      const int n = decoder->Decode(packets[i].data(), (int)packets[i].size(), CUVID_PKT_TIMESTAMP | CUVID_PKT_ENDOFPICTURE, at);
      int64_t stamp = -1;
      uint8_t* frame = n == 1 ? decoder->GetFrame(&stamp) : nullptr;
      const bool good = frame && stamp == at && decoder->GetWidth() == w && decoder->GetHeight() == h && !memcmp(frame, &expected[size * i], size);
      if (good) continue;
      wrong++;
      printf("FAIL %s picture %d (%dx%d): %d out, stamp %lld, %dx%d%s\n", argv[1], at, w, h, n, (long long)stamp, decoder->GetWidth(), decoder->GetHeight(), frame ? ", not the same picture" : "");
    }
  }
  delete decoder;
  printf("%s %s: %d pictures, %d wrong\n", wrong ? "FAIL" : "ok  ", argv[1], at, wrong);
  return wrong ? 1 : 0;
}
