#!/usr/bin/env bash
# The NVIDIA decoder of the Linux app, on pictures whose size keeps changing (test-nvidia-decoder.cpp).
# Needs an NVIDIA card, the CUDA headers, clang++ and ffmpeg: says so and stops where one is missing.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
NV="$ROOT/clients/desktop/patches/webrtc-sys/src/nvidia/NvCodec"
CUDA="${CUDA_HOME:-/opt/cuda}"
for need in clang++ ffmpeg; do command -v "$need" >/dev/null || { echo "skipped: no $need"; exit 0; }; done
[ -e /dev/nvidia0 ] && [ -f "$CUDA/include/cuda.h" ] || { echo "skipped: no NVIDIA card or no CUDA headers"; exit 0; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
clang++ -std=c++17 -O1 -g -w -I"$CUDA/include" -I"$NV/include" -I"$NV/NvCodec" \
  "$ROOT/clients/desktop/tools/test-nvidia-decoder.cpp" "$NV/NvCodec/NvDecoder/NvDecoder.cpp" \
  -L"$CUDA/lib" -lcuda -lnvcuvid -o "$TMP/run"

for size in 1272x720 1280x720 640x360 318x180 1920x1080; do
  ffmpeg -v error -f lavfi -i "testsrc2=s=$size:r=30:d=0.2" -pix_fmt yuv420p -bf 0 -c:v libx264 -preset ultrafast -x264-params aud=1 -f h264 "$TMP/$size.h264"
  ffmpeg -v error -f lavfi -i "testsrc2=s=$size:r=30:d=0.2" -pix_fmt yuv420p -c:v libx265 -preset ultrafast -x265-params aud=1:bframes=0:log-level=none -f hevc "$TMP/$size.h265"
  for f in h264 h265; do ffmpeg -v error -i "$TMP/$size.$f" -pix_fmt nv12 -f rawvideo "$TMP/$size.$f.nv12"; done
done
# 1272, 1280, 1272 in a row is what crashed the app: one picture each.
for f in h264 h265; do
  status=0
  "$TMP/run" "$f" "$TMP" 1272x720:1 1280x720:1 1272x720:1 1280x720:6 640x360:1 1920x1080:1 318x180:6 1272x720:1 1920x1080:6 > "$TMP/out" 2>&1 || status=$?
  grep -v "^Session" "$TMP/out" || true
  [ "$status" -lt 128 ] || echo "FAIL $f: stopped while a picture was being written, past the end of its buffer"
  [ "$status" = 0 ] || exit 1
done
