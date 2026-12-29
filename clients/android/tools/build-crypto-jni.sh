#!/usr/bin/env bash
# Builds `librooftop_crypto.so` (OpenMLS X-Wing ML-KEM-768 + X25519 JNI bridge) for Android arm64-v8a & x86_64.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
NDK_DIR="${ANDROID_NDK_HOME:-$(ls -d "$SDK"/ndk/* 2>/dev/null | sort -V | tail -1 || true)}"
[ -n "$NDK_DIR" ] && [ -d "$NDK_DIR" ] || { echo "Android NDK not found under $SDK/ndk" >&2; exit 1; }

HOST_OS="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$HOST_OS" in
  darwin) PREBUILT="darwin-x86_64" ;;
  linux)  PREBUILT="linux-x86_64" ;;
  *) echo "Unsupported host OS: $HOST_OS" >&2; exit 1 ;;
esac
BIN="$NDK_DIR/toolchains/llvm/prebuilt/$PREBUILT/bin"
[ -d "$BIN" ] || { echo "NDK toolchain bin missing at $BIN" >&2; exit 1; }

OUT_BASE="$ROOT/clients/android/app/src/main/jniLibs"
mkdir -p "$OUT_BASE/arm64-v8a" "$OUT_BASE/x86_64"

# Deterministic path remapping so prebuilt JNI binaries never embed host build paths.
CARGO_DIR="${CARGO_HOME:-$HOME/.cargo}"
SYSROOT_DIR="$(rustc --print sysroot 2>/dev/null || true)"
SEP=$'\x1f'
REMAPS="--remap-path-prefix=${HOME}=/build${SEP}--remap-path-prefix=${CARGO_DIR}=/cargo${SEP}--remap-path-prefix=${NDK_DIR}=/ndk${SEP}--remap-path-prefix=${ROOT}=/src"
# Android phones with 16 KB memory pages refuse a library whose segments are aligned on 4 KB.
REMAPS="${REMAPS}${SEP}-Clink-arg=-Wl,-z,max-page-size=16384"
if [ -n "$SYSROOT_DIR" ]; then
  REMAPS="${REMAPS}${SEP}--remap-path-prefix=${SYSROOT_DIR}=/rustc"
fi
if [ -n "${CARGO_ENCODED_RUSTFLAGS:-}" ]; then
  ENCODED_FLAGS="${CARGO_ENCODED_RUSTFLAGS}${SEP}${REMAPS}"
elif [ -n "${RUSTFLAGS:-}" ]; then
  set -f
  # shellcheck disable=SC2086
  USER_ENCODED="$(printf "%s${SEP}" $RUSTFLAGS)"
  set +f
  ENCODED_FLAGS="${USER_ENCODED}${REMAPS}"
else
  ENCODED_FLAGS="${REMAPS}"
fi
C_PREFIX_MAP="-ffile-prefix-map=${HOME}=/build -ffile-prefix-map=${CARGO_DIR}=/cargo -ffile-prefix-map=${ROOT}=/src"

cd "$ROOT/clients/desktop"
CARGO_ENCODED_RUSTFLAGS="$ENCODED_FLAGS" \
CFLAGS_aarch64_linux_android="${CFLAGS_aarch64_linux_android:+$CFLAGS_aarch64_linux_android }${C_PREFIX_MAP}" \
CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$BIN/aarch64-linux-android24-clang" \
CC_aarch64_linux_android="$BIN/aarch64-linux-android24-clang" \
AR_aarch64_linux_android="$BIN/llvm-ar" \
cargo build --locked --release -p rooftop-crypto --features android-jni --target aarch64-linux-android

CARGO_ENCODED_RUSTFLAGS="$ENCODED_FLAGS" \
CFLAGS_x86_64_linux_android="${CFLAGS_x86_64_linux_android:+$CFLAGS_x86_64_linux_android }${C_PREFIX_MAP}" \
CARGO_TARGET_X86_64_LINUX_ANDROID_LINKER="$BIN/x86_64-linux-android24-clang" \
CC_x86_64_linux_android="$BIN/x86_64-linux-android24-clang" \
AR_x86_64_linux_android="$BIN/llvm-ar" \
cargo build --locked --release -p rooftop-crypto --features android-jni --target x86_64-linux-android

TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/clients/desktop/target}"
cp "$TARGET_DIR/aarch64-linux-android/release/librooftop_crypto.so" "$OUT_BASE/arm64-v8a/librooftop_crypto.so"
cp "$TARGET_DIR/x86_64-linux-android/release/librooftop_crypto.so" "$OUT_BASE/x86_64/librooftop_crypto.so"
"$BIN/llvm-strip" --strip-unneeded "$OUT_BASE/arm64-v8a/librooftop_crypto.so" "$OUT_BASE/x86_64/librooftop_crypto.so" 2>/dev/null || true
ls -lh "$OUT_BASE/arm64-v8a/librooftop_crypto.so" "$OUT_BASE/x86_64/librooftop_crypto.so"

# Record exact toolchain versions and SHA-256 digests for independent byte-for-byte JNI verification.
RUSTC_VER="$(rustc --version)"
CARGO_VER="$(cargo --version)"
NDK_VER="$(basename "$NDK_DIR")"
python3 - "$OUT_BASE" "$RUSTC_VER" "$CARGO_VER" "$NDK_VER" <<'PY'
import hashlib, json, pathlib, sys
out, rustc_v, cargo_v, ndk_v = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
files = [
    "arm64-v8a/librooftop_crypto.so",
    "x86_64/librooftop_crypto.so",
]
sha256 = {name: hashlib.sha256((out / name).read_bytes()).hexdigest() for name in files}
info = {
    "source_crate": "clients/desktop/crates/rooftop-crypto",
    "build_script": "clients/android/tools/build-crypto-jni.sh",
    "rustc": rustc_v,
    "cargo": cargo_v,
    "ndk": ndk_v,
    "targets": ["aarch64-linux-android", "x86_64-linux-android"],
    "features": "android-jni",
    "locked": True,
    "sha256": sha256,
}
(out / "BUILD_INFO.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
PY
