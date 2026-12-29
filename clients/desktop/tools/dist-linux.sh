#!/usr/bin/env bash
# Build native Rust Rooftop for Linux x86_64 and produce:
#   - dist/native/rooftop-<version>.AppImage (Type-2 FUSE3 AppImage with missing non-core libs bundled)
#   - dist/native/rooftop-<version>-linux-x86_64.tar.gz (always built as portable archive)
#   - dist/native/latest-linux.yml (electron-updater & Rust updater compatible SHA-512 manifest)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
NATIVE="$ROOT/clients/desktop"
OUT="${ROOFTOP_DIST_DIR:-$ROOT/dist/native}"
VERSION="$(awk -F'"' '/^version =/{print $2; exit}' "$NATIVE/Cargo.toml")"

mkdir -p "$OUT"

GLIBC_TARGET="${ROOFTOP_LINUX_GLIBC:-2.31}"
TARGET_DIR="${CARGO_TARGET_DIR:-$NATIVE/target}"
case "$TARGET_DIR" in /*) ;; *) TARGET_DIR="$NATIVE/$TARGET_DIR" ;; esac

# Pinned official AppImage Type-2 static FUSE3 runtime (works out-of-the-box on vanilla Ubuntu 22.04/24.04/26.04
# without libfuse2, plus Arch/Fedora/Debian with fusermount3, and still supports --appimage-extract-and-run).
TYPE2_RUNTIME_TAG="20251108"
TYPE2_RUNTIME_URL="https://github.com/AppImage/type2-runtime/releases/download/${TYPE2_RUNTIME_TAG}/runtime-x86_64"
TYPE2_RUNTIME_SHA256="2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d"

# Auto-detect CUDA headers (Arch-based Linux installs CUDA at /opt/cuda, while webrtc-sys defaults to /usr/local/cuda).
# libcuda.so.1 / libnvidia-encode.so.1 / libnvcuvid.so.1 are dlopened at runtime, so the resulting binary stays
# 100% portable on AMD/Intel/non-NVIDIA Linux machines while unlocking zero-CPU NVENC/NVDEC on NVIDIA GPUs.
if [ -z "${CUDA_HOME:-}" ]; then
  for cand in /opt/cuda /usr/local/cuda /usr; do
    if [ -f "$cand/include/cuda.h" ]; then
      export CUDA_HOME="$cand"
      break
    fi
  done
fi

if [ -n "${ROOFTOP_LINUX_BIN:-}" ]; then
  if [ ! -f "$ROOFTOP_LINUX_BIN" ]; then
    echo "[dist-linux] ERROR: ROOFTOP_LINUX_BIN does not exist: $ROOFTOP_LINUX_BIN" >&2
    exit 1
  fi
  BIN="$ROOFTOP_LINUX_BIN"
  echo "[dist-linux] Packaging pre-built binary $BIN (version $VERSION)..."
else
  if [ -n "${CUDA_HOME:-}" ] && [ -f "$CUDA_HOME/include/cuda.h" ]; then
    echo "[dist-linux] CUDA headers found at $CUDA_HOME (NVENC/NVDEC hardware encode/decode enabled)"
  else
    echo "[dist-linux] WARNING: cuda.h not found (checked /opt/cuda, /usr/local/cuda, /usr); building without NVIDIA NVENC." >&2
  fi

  SEP=$'\x1f'
  ENCODED_FLAGS="--remap-path-prefix=${ROOT}=/rooftop${SEP}--remap-path-prefix=${HOME}=/build"
  if [ -n "${CARGO_HOME:-}" ]; then
    ENCODED_FLAGS="${ENCODED_FLAGS}${SEP}--remap-path-prefix=${CARGO_HOME}=/cargo"
  fi
  if [ -n "${CARGO_ENCODED_RUSTFLAGS:-}" ]; then
    ENCODED_FLAGS="${CARGO_ENCODED_RUSTFLAGS}${SEP}${ENCODED_FLAGS}"
  fi

  if [ "${ROOFTOP_LINUX_NATIVE_BUILD:-0}" != "1" ] && command -v cargo-zigbuild >/dev/null 2>&1 && command -v zig >/dev/null 2>&1; then
    TARGET="x86_64-unknown-linux-gnu.${GLIBC_TARGET}"
    if [ -n "${CUDA_HOME:-}" ] && [ -f "$CUDA_HOME/include/cuda.h" ] && \
       grep -qs "cuda.h not found" "$TARGET_DIR/x86_64-unknown-linux-gnu/release/build"/webrtc-sys-*/output 2>/dev/null; then
      echo "[dist-linux] Cleaning stale no-NVENC webrtc-sys cache..."
      (cd "$NATIVE" && cargo clean -p webrtc-sys --release --target x86_64-unknown-linux-gnu)
    fi
    echo "[dist-linux] Building rooftop-native $VERSION via cargo zigbuild ($TARGET for broad distro compatibility)..."
    # Host shared libs (/usr/lib/libasound.so, libxkbcommon.so) may reference newer host glibc symbols internally;
    # --allow-shlib-undefined lets lld link against them while keeping rooftop-native's own symbol table pinned to GLIBC_${GLIBC_TARGET}.
    (cd "$NATIVE" && CARGO_ENCODED_RUSTFLAGS="${ENCODED_FLAGS}" cargo-zigbuild rustc --locked --release --target "$TARGET" -- -C link-arg=-Wl,--allow-shlib-undefined)
    BIN="$TARGET_DIR/x86_64-unknown-linux-gnu/release/rooftop-native"
  else
    if [ -n "${CUDA_HOME:-}" ] && [ -f "$CUDA_HOME/include/cuda.h" ] && \
       grep -qs "cuda.h not found" "$TARGET_DIR/release/build"/webrtc-sys-*/output 2>/dev/null; then
      echo "[dist-linux] Cleaning stale no-NVENC webrtc-sys cache..."
      (cd "$NATIVE" && cargo clean -p webrtc-sys --release)
    fi
    echo "[dist-linux] Building rooftop-native $VERSION (--release)..."
    (cd "$NATIVE" && CARGO_ENCODED_RUSTFLAGS="${ENCODED_FLAGS}" cargo build --locked --release)
    BIN="$TARGET_DIR/release/rooftop-native"
  fi
  chmod +x "$BIN"
fi

# Guard against accidentally shipping a Linux binary without NVENC when CUDA headers were available
if [ "${ROOFTOP_ALLOW_NO_NVENC:-0}" != "1" ] && [ -n "${CUDA_HOME:-}" ] && [ -f "$CUDA_HOME/include/cuda.h" ]; then
  if ! LC_ALL=C grep -a -F -q "NvEncoderCuda" "$BIN"; then
    echo "[dist-linux] ERROR: CUDA_HOME=$CUDA_HOME was set but NvEncoderCuda is missing from $BIN." >&2
    exit 1
  fi
fi

# Guard against accidentally shipping a binary or bundled library tied to bleeding-edge glibc (>= 2.36).
# mode="strict" (default for rooftop-native binary): fail closed on any GLIBC_2.36+ or GLIBC_ABI_DT_RELR.
# mode="bundled" (host-copied fallback .so): warn on GLIBC_2.36+/DT_RELR unless ROOFTOP_STRICT_BUNDLED_GLIBC=1
# (Arch/Debian Trixie host libxkbcommon.so.0 uses __isoc23_strtol@GLIBC_2.38; AppRun still prefers host libs when present).
check_elf_glibc() {
  local elf="$1"
  local label="$2"
  local mode="${3:-strict}"
  if [ "${ROOFTOP_ALLOW_HIGH_GLIBC:-0}" = "1" ]; then
    return 0
  fi
  local high=""
  local re='GLIBC_(2\.(3[6-9]|[4-9][0-9]|[1-9][0-9]{2})|[3-9]\.[0-9]+)'
  high="$({
    if command -v objdump >/dev/null 2>&1; then
      LC_ALL=C objdump -T "$elf" 2>/dev/null | grep -oE "$re" || true
    fi
    if command -v readelf >/dev/null 2>&1; then
      LC_ALL=C readelf -V "$elf" 2>/dev/null | grep -oE "$re" || true
    fi
  } | sort -Vu | tr '\n' ' ' | sed 's/[[:space:]]*$//')"
  if [ -n "$high" ]; then
    if [ "$mode" = "bundled" ] && [ "${ROOFTOP_STRICT_BUNDLED_GLIBC:-0}" != "1" ]; then
      echo "[dist-linux] WARNING: $label requires recent glibc symbols ($high); fallback path requires matching host glibc (set ROOFTOP_BUNDLE_LIB_DIR to an older-glibc sysroot or ROOFTOP_STRICT_BUNDLED_GLIBC=1 to enforce)." >&2
    else
      echo "[dist-linux] ERROR: $label requires recent glibc symbols ($high) which will crash on Ubuntu 22.04/24.04 & Debian 12." >&2
      echo "[dist-linux] Install cargo-zigbuild + zig (or build inside an ubuntu:22.04/debian container; override with ROOFTOP_ALLOW_HIGH_GLIBC=1)." >&2
      exit 1
    fi
  fi
  if command -v readelf >/dev/null 2>&1 && LC_ALL=C readelf -V "$elf" 2>/dev/null | grep -q 'GLIBC_ABI_DT_RELR'; then
    if [ "$mode" = "bundled" ] && [ "${ROOFTOP_STRICT_BUNDLED_GLIBC:-0}" != "1" ]; then
      echo "[dist-linux] WARNING: $label uses GLIBC_ABI_DT_RELR (requires glibc >= 2.36: Ubuntu 24.04/26.04+, Debian 12+, Fedora 37+, Arch)." >&2
    else
      echo "[dist-linux] ERROR: $label requires GLIBC_ABI_DT_RELR (glibc >= 2.36) which will crash on Ubuntu 22.04 (glibc 2.35)." >&2
      exit 1
    fi
  fi
}

check_elf_glibc "$BIN" "binary ($BIN)" strict

# Official AppImage excludelist + host desktop/driver/plugin-coupled base libraries.
# Only non-core libraries NOT matching this list are bundled:
#   - libxkbcommon-x11.so.0 + libxcb-xkb.so.1 (missing on fresh vanilla Ubuntu 26.04 desktops)
#   - libxkbcommon.so.0 (MUST stay paired with libxkbcommon-x11.so.0 from the same build:
#     libxkbcommon-x11 directly accesses private struct xkb_context internals, so mixing a bundled
#     libxkbcommon-x11.so.0 with a different host libxkbcommon.so.0 patch version aborts on X11 with
#     `xkb_context_ref: Assertion 'ctx->refcnt' failed`; depends only on libc.so.6 and is NOT on the
#     AppImage excludelist).
is_excluded_lib() {
  case "$1" in
    # Dynamic linker, glibc, C/C++ standard runtimes
    ld-linux*.so*|libc.so.*|libm.so.*|libmvec.so.*|libdl.so.*|libpthread.so.*|librt.so.*|\
    libresolv.so.*|libnsl.so.*|libutil.so.*|libanl.so.*|libcrypt.so.*|\
    libgcc_s.so.*|libstdc++.so.*)
      return 0 ;;
    # GPU / graphics / windowing drivers & base X11/Wayland protocol libs (AppImage excludelist)
    libGL.so.*|libGLX.so.*|libGLdispatch.so.*|libEGL.so.*|libGLES*.so.*|libOpenGL.so.*|\
    libvulkan.so.*|libdrm.so.*|libgbm.so.*|libwayland-*.so.*|\
    libX11.so.*|libX11-xcb.so.*|libxcb.so.*|libxcb-dri*.so.*|libxcb-glx.so.*|\
    libXau.so.*|libXdmcp.so.*)
      return 0 ;;
    # Core desktop / audio / font / GLib / host-plugin-coupled base libraries
    libasound.so.*|libpipewire-0.3.so.*|libfontconfig.so.*|libfreetype.so.*|\
    libexpat.so.*|libz.so.*|\
    libglib-2.0.so.*|libgobject-2.0.so.*|libgio-2.0.so.*|libgmodule-2.0.so.*|\
    libdbus-1.so.*|libudev.so.*|libsystemd.so.*|libselinux.so.*|\
    libmount.so.*|libblkid.so.*|libuuid.so.*|libgpg-error.so.*|libgcrypt.so.*|\
    libpcre*.so.*|libffi.so.*|libthai.so.*|libharfbuzz.so.*|libpango*.so.*|\
    libgdk_pixbuf*.so.*|libgtk*.so.*|libgdk*.so.*|libcairo*.so.*|libatk*.so.*)
      return 0 ;;
  esac
  return 1
}

read_elf_needed() {
  LC_ALL=C readelf -d "$1" 2>/dev/null | sed -n 's/.*(NEEDED)[[:space:]]*Shared library: \[\([^]]*\)\].*/\1/p'
}

resolve_host_lib() {
  local soname="$1"
  local d p ldcfg
  if [ -n "${ROOFTOP_BUNDLE_LIB_DIR:-}" ] && [ -r "${ROOFTOP_BUNDLE_LIB_DIR}/$soname" ] && \
     LC_ALL=C readelf -h "${ROOFTOP_BUNDLE_LIB_DIR}/$soname" 2>/dev/null | grep -q 'ELF64'; then
    printf '%s\n' "${ROOFTOP_BUNDLE_LIB_DIR}/$soname"
    return 0
  fi
  if [ -n "${LD_LIBRARY_PATH:-}" ]; then
    local old_ifs="$IFS"
    IFS=':'
    for d in $LD_LIBRARY_PATH; do
      if [ -n "$d" ] && [ -r "$d/$soname" ] && LC_ALL=C readelf -h "$d/$soname" 2>/dev/null | grep -q 'ELF64'; then
        IFS="$old_ifs"
        printf '%s\n' "$d/$soname"
        return 0
      fi
    done
    IFS="$old_ifs"
  fi
  ldcfg="$(command -v ldconfig 2>/dev/null || true)"
  if [ -z "$ldcfg" ]; then
    for d in /sbin/ldconfig /usr/sbin/ldconfig; do
      [ -x "$d" ] && { ldcfg="$d"; break; }
    done
  fi
  if [ -n "$ldcfg" ]; then
    while IFS= read -r p; do
      if [ -n "$p" ] && [ -r "$p" ] && LC_ALL=C readelf -h "$p" 2>/dev/null | grep -q 'ELF64'; then
        printf '%s\n' "$p"
        return 0
      fi
    done < <(LC_ALL=C "$ldcfg" -p 2>/dev/null | awk -v l="$soname" '$1 == l && index($0, "x86-64") > 0 { sub(/^.*=>[[:space:]]*/, ""); print }')
  fi
  for d in /usr/lib/x86_64-linux-gnu /lib/x86_64-linux-gnu /usr/lib64 /lib64 /usr/lib; do
    if [ -r "$d/$soname" ] && LC_ALL=C readelf -h "$d/$soname" 2>/dev/null | grep -q 'ELF64'; then
      printf '%s\n' "$d/$soname"
      return 0
    fi
  done
  return 1
}

bundle_non_core_libs() {
  local root_elf="$1"
  local lib_dir="$2"
  if ! command -v readelf >/dev/null 2>&1; then
    echo "[dist-linux] ERROR: readelf (binutils) is required to inspect and bundle non-core shared libraries." >&2
    exit 1
  fi
  mkdir -p "$lib_dir"

  local queue=()
  local dep
  while IFS= read -r dep; do
    [ -n "$dep" ] && queue+=("$dep")
  done < <(read_elf_needed "$root_elf")

  local seen="|"
  local bundled=()
  local idx=0
  while [ "$idx" -lt "${#queue[@]}" ]; do
    local soname="${queue[$idx]}"
    idx=$((idx + 1))
    case "$seen" in
      *"|$soname|"*) continue ;;
    esac
    seen="${seen}${soname}|"

    if is_excluded_lib "$soname"; then
      continue
    fi

    local resolved=""
    if ! resolved="$(resolve_host_lib "$soname")"; then
      echo "[dist-linux] ERROR: unable to locate 64-bit shared library '$soname' on build host for AppImage bundling." >&2
      exit 1
    fi

    local dst="$lib_dir/$soname"
    cp -L "$resolved" "$dst"
    chmod 0644 "$dst"
    check_elf_glibc "$dst" "bundled library ($soname from $resolved)" bundled
    bundled+=("$soname")

    while IFS= read -r dep; do
      [ -n "$dep" ] && queue+=("$dep")
    done < <(read_elf_needed "$dst")
  done

  if [ "${#bundled[@]}" -gt 0 ]; then
    echo "[dist-linux] Bundled non-core shared libraries into AppDir/usr/lib: ${bundled[*]}"
  else
    echo "[dist-linux] No non-core shared libraries needed bundling."
  fi
}

# 1. Portable tar.gz (always produced)
TAR_NAME="rooftop-${VERSION}-linux-x86_64.tar.gz"
TAR_PATH="$OUT/$TAR_NAME"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp "$BIN" "$STAGE/rooftop-native"
chmod 0755 "$STAGE/rooftop-native"
mkdir -p "$STAGE/licenses"
cp "$ROOT/LICENSE" "$ROOT/NOTICE" "$ROOT/LICENSES/Apache-2.0.txt" "$ROOT/LICENSES/MIT.txt" "$ROOT/LICENSES/LGPL-2.1-or-later.txt" "$ROOT/clients/desktop/assets/fonts/OFL-1.1.txt" "$STAGE/licenses/"
cp "$ROOT/clients/desktop/patches/webrtc-sys/NOTICE.md" "$STAGE/licenses/webrtc-sys-NOTICE.md"
cp "$ROOT/clients/desktop/patches/webrtc-sys/src/lazy_load_deps_for/LICENSE.txt" "$STAGE/licenses/implib-LICENSE.txt"
cp "$ROOT/clients/desktop/patches/zed-xim/LICENSE" "$STAGE/licenses/zed-xim-LICENSE.txt"
NOTICE_ARGS=(--target desktop --out "$STAGE/licenses/THIRD-PARTY-LICENSES.txt")
if [ "${ROOFTOP_ALLOW_NO_CARGO_NOTICES:-0}" != "1" ]; then
  NOTICE_ARGS+=(--require-cargo)
fi
if command -v node >/dev/null 2>&1; then
  node "$ROOT/tools/generate-third-party-notices.mjs" "${NOTICE_ARGS[@]}"
elif command -v bun >/dev/null 2>&1; then
  bun "$ROOT/tools/generate-third-party-notices.mjs" "${NOTICE_ARGS[@]}"
else
  echo "[dist-linux] ERROR: node or bun is required to generate THIRD-PARTY-LICENSES.txt" >&2
  exit 1
fi
tar -C "$STAGE" -czf "$TAR_PATH" rooftop-native licenses

PRIMARY_FILE="$TAR_NAME"
PRIMARY_PATH="$TAR_PATH"

# 2. AppImage (compatible with existing AppImage fleet auto-update!)
APPDIR="$STAGE/Rooftop.AppDir"
mkdir -p "$APPDIR/usr/bin" "$APPDIR/usr/lib" "$APPDIR/usr/share/doc/rooftop"
cp "$BIN" "$APPDIR/usr/bin/rooftop"
chmod 0755 "$APPDIR/usr/bin/rooftop"
cp "$STAGE/licenses/"* "$APPDIR/usr/share/doc/rooftop/"

bundle_non_core_libs "$APPDIR/usr/bin/rooftop" "$APPDIR/usr/lib"

# Executable POSIX AppRun: prefer host system libraries when every bundled library is already
# installed on the host, and append $HERE/usr/lib as a fallback when any bundled library is
# missing (e.g. libxkbcommon-x11.so.0 / libxcb-xkb.so.1 on fresh vanilla Ubuntu 26.04).
cat > "$APPDIR/AppRun" <<'EOF'
#!/bin/sh
set -e
HERE="$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)"
if [ -d "$HERE/usr/lib" ]; then
  NEED_BUNDLED=0
  if [ "${ROOFTOP_FORCE_BUNDLED_LIBS:-0}" = "1" ]; then
    NEED_BUNDLED=1
  else
    LDCONFIG="$(command -v ldconfig 2>/dev/null || true)"
    if [ -z "$LDCONFIG" ]; then
      for cand in /sbin/ldconfig /usr/sbin/ldconfig; do
        if [ -x "$cand" ]; then
          LDCONFIG="$cand"
          break
        fi
      done
    fi
    if [ -n "$LDCONFIG" ] && command -v awk >/dev/null 2>&1 && LDCACHE="$(LC_ALL=C "$LDCONFIG" -p 2>/dev/null)" && [ -n "$LDCACHE" ]; then
      for lib in "$HERE/usr/lib"/*.so*; do
        [ -e "$lib" ] || continue
        soname="${lib##*/}"
        found=0
        while IFS= read -r hit; do
          if [ -n "$hit" ] && [ -r "$hit" ]; then
            found=1
            break
          fi
        done <<EOF_HITS
$(printf '%s\n' "$LDCACHE" | ROOFTOP_SONAME="$soname" awk '$1 == ENVIRON["ROOFTOP_SONAME"] && index($0, "x86-64") > 0 { sub(/^.*=>[[:space:]]*/, ""); print }')
EOF_HITS
        if [ "$found" -eq 0 ]; then
          NEED_BUNDLED=1
          break
        fi
      done
    else
      NEED_BUNDLED=1
    fi
  fi
  if [ "$NEED_BUNDLED" -eq 1 ]; then
    export LD_LIBRARY_PATH="${LD_LIBRARY_PATH:+$LD_LIBRARY_PATH:}$HERE/usr/lib"
  fi
fi
exec "$HERE/usr/bin/rooftop" "$@"
EOF
chmod 0755 "$APPDIR/AppRun"

for sz in 32x32 48x48 64x64 128x128 256x256 512x512; do
  if [ -f "$ROOT/resources/icons/${sz}.png" ]; then
    mkdir -p "$APPDIR/usr/share/icons/hicolor/${sz}/apps"
    cp "$ROOT/resources/icons/${sz}.png" "$APPDIR/usr/share/icons/hicolor/${sz}/apps/gg.rooftop.Rooftop.png"
  fi
done
if [ -f "$ROOT/resources/icons/512x512.png" ]; then
  cp "$ROOT/resources/icons/512x512.png" "$APPDIR/gg.rooftop.Rooftop.png"
  cp "$ROOT/resources/icons/512x512.png" "$APPDIR/.DirIcon"
elif [ -f "$ROOT/resources/icon.png" ]; then
  mkdir -p "$APPDIR/usr/share/icons/hicolor/512x512/apps"
  cp "$ROOT/resources/icon.png" "$APPDIR/gg.rooftop.Rooftop.png"
  cp "$ROOT/resources/icon.png" "$APPDIR/.DirIcon"
  cp "$ROOT/resources/icon.png" "$APPDIR/usr/share/icons/hicolor/512x512/apps/gg.rooftop.Rooftop.png"
fi

cat > "$APPDIR/gg.rooftop.Rooftop.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Rooftop
Comment=Voice, chat and 1440p60 screen share with your friends
Exec=rooftop %U
Icon=gg.rooftop.Rooftop
Categories=Network;Chat;AudioVideo;Game;
StartupWMClass=gg.rooftop.Rooftop
MimeType=x-scheme-handler/rooftop;
Terminal=false
EOF

# Normalize permissions before packing SquashFS (-root-owned sets uid=0/gid=0 inside the image,
# so a restrictive builder umask like 0077 would otherwise make dirs/icons unreadable to non-root users).
chmod -R a+rX "$APPDIR"

APPIMAGE_NAME="rooftop-${VERSION}.AppImage"
APPIMAGE_PATH="$OUT/$APPIMAGE_NAME"

EB_APPIMAGE_DIR="$(find "${XDG_CACHE_HOME:-$HOME/.cache}/electron-builder" -maxdepth 3 -type f -name 'runtime-x64' -printf '%h\n' 2>/dev/null | head -n1 || true)"

MKSQUASHFS="$(command -v mksquashfs 2>/dev/null || true)"
if [ -z "$MKSQUASHFS" ] && [ -n "$EB_APPIMAGE_DIR" ] && [ -x "$EB_APPIMAGE_DIR/linux-x64/mksquashfs" ]; then
  MKSQUASHFS="$EB_APPIMAGE_DIR/linux-x64/mksquashfs"
fi

verify_sha256() {
  local file="$1"
  local expected="$2"
  local actual=""
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  elif command -v openssl >/dev/null 2>&1; then
    actual="$(openssl dgst -sha256 "$file" | awk '{print $NF}')"
  else
    return 1
  fi
  [ "$actual" = "$expected" ]
}

resolve_type2_runtime() {
  local cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/rooftop/appimage"
  local cached="$cache_dir/runtime-x86_64-${TYPE2_RUNTIME_TAG}"
  if [ -r "$cached" ] && verify_sha256 "$cached" "$TYPE2_RUNTIME_SHA256"; then
    printf '%s\n' "$cached"
    return 0
  fi
  if [ "${CARGO_NET_OFFLINE:-false}" != "true" ] && [ "${CARGO_NET_OFFLINE:-0}" != "1" ] && command -v curl >/dev/null 2>&1; then
    mkdir -p "$cache_dir"
    local tmp_rt
    tmp_rt="$(mktemp "$cache_dir/.runtime.XXXXXX")"
    if curl -fsSL --connect-timeout 15 --max-time 60 "$TYPE2_RUNTIME_URL" -o "$tmp_rt" 2>/dev/null && \
       verify_sha256 "$tmp_rt" "$TYPE2_RUNTIME_SHA256"; then
      chmod 0755 "$tmp_rt"
      mv -f "$tmp_rt" "$cached"
      printf '%s\n' "$cached"
      return 0
    fi
    rm -f "$tmp_rt"
  fi
  return 1
}

if [ -n "${ROOFTOP_APPIMAGE_RUNTIME:-}" ]; then
  if [ ! -r "$ROOFTOP_APPIMAGE_RUNTIME" ]; then
    echo "[dist-linux] ERROR: ROOFTOP_APPIMAGE_RUNTIME is not readable: $ROOFTOP_APPIMAGE_RUNTIME" >&2
    exit 1
  fi
  TYPE2_RUNTIME="$ROOFTOP_APPIMAGE_RUNTIME"
else
  TYPE2_RUNTIME="$(resolve_type2_runtime || true)"
fi

if command -v appimagetool >/dev/null 2>&1; then
  if [ -n "$TYPE2_RUNTIME" ]; then
    ARCH=x86_64 appimagetool --no-appstream --runtime-file "$TYPE2_RUNTIME" "$APPDIR" "$APPIMAGE_PATH"
  else
    if [ "${ROOFTOP_REQUIRE_FUSE3_RUNTIME:-0}" = "1" ]; then
      echo "[dist-linux] ERROR: ROOFTOP_REQUIRE_FUSE3_RUNTIME=1 set, but static FUSE3 runtime could not be resolved." >&2
      exit 1
    fi
    ARCH=x86_64 appimagetool --no-appstream "$APPDIR" "$APPIMAGE_PATH"
  fi
  if [ "${ROOFTOP_REQUIRE_FUSE3_RUNTIME:-0}" = "1" ] && head -c 1048576 "$APPIMAGE_PATH" | LC_ALL=C grep -a -F -q "libfuse.so.2"; then
    echo "[dist-linux] ERROR: generated AppImage runtime still links legacy libfuse.so.2." >&2
    exit 1
  fi
  chmod 0755 "$APPIMAGE_PATH"
  PRIMARY_FILE="$APPIMAGE_NAME"
  PRIMARY_PATH="$APPIMAGE_PATH"
elif [ -n "$MKSQUASHFS" ] && [ -n "$TYPE2_RUNTIME" ]; then
  echo "[dist-linux] Building Type-2 static FUSE3 AppImage using runtime $TYPE2_RUNTIME..."
  "$MKSQUASHFS" "$APPDIR" "$STAGE/app.squashfs" \
    -root-owned -noappend -comp gzip -quiet
  cat "$TYPE2_RUNTIME" "$STAGE/app.squashfs" > "$APPIMAGE_PATH"
  if [ "${ROOFTOP_REQUIRE_FUSE3_RUNTIME:-0}" = "1" ] && head -c 1048576 "$APPIMAGE_PATH" | LC_ALL=C grep -a -F -q "libfuse.so.2"; then
    echo "[dist-linux] ERROR: generated AppImage runtime still links legacy libfuse.so.2." >&2
    exit 1
  fi
  chmod 0755 "$APPIMAGE_PATH"
  PRIMARY_FILE="$APPIMAGE_NAME"
  PRIMARY_PATH="$APPIMAGE_PATH"
elif [ -n "$EB_APPIMAGE_DIR" ] && [ -x "$EB_APPIMAGE_DIR/linux-x64/mksquashfs" ] && [ "${ROOFTOP_REQUIRE_FUSE3_RUNTIME:-0}" != "1" ]; then
  echo "[dist-linux] WARNING: falling back to legacy electron-builder FUSE2 runtime ($EB_APPIMAGE_DIR/runtime-x64); requires libfuse2 on Ubuntu 22.04+." >&2
  "$EB_APPIMAGE_DIR/linux-x64/mksquashfs" "$APPDIR" "$STAGE/app.squashfs" \
    -root-owned -noappend -comp gzip -quiet
  cat "$EB_APPIMAGE_DIR/runtime-x64" "$STAGE/app.squashfs" > "$APPIMAGE_PATH"
  chmod 0755 "$APPIMAGE_PATH"
  PRIMARY_FILE="$APPIMAGE_NAME"
  PRIMARY_PATH="$APPIMAGE_PATH"
elif [ "${ROOFTOP_ALLOW_TARBALL_FEED:-0}" != "1" ]; then
  echo "[dist-linux] ERROR: appimagetool (and mksquashfs + AppImage runtime) not found." >&2
  echo "[dist-linux] Refusing to publish a .tar.gz in latest-linux.yml because the AppImage fleet requires an .AppImage." >&2
  echo "[dist-linux] Install appimagetool or squashfs-tools (or pass ROOFTOP_ALLOW_TARBALL_FEED=1 for Rust-only tarball feed testing)." >&2
  exit 1
fi

sha512_b64() {
  openssl dgst -sha512 -binary "$1" | openssl base64 -A
}

file_size() {
  stat -c%s "$1" 2>/dev/null || stat -f%z "$1"
}

SHA="$(sha512_b64 "$PRIMARY_PATH")"
SIZE="$(file_size "$PRIMARY_PATH")"
RELEASE_DATE="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"

cat > "$OUT/latest-linux.yml" <<EOF
version: ${VERSION}
files:
  - url: ${PRIMARY_FILE}
    sha512: ${SHA}
    size: ${SIZE}
path: ${PRIMARY_FILE}
sha512: ${SHA}
releaseDate: '${RELEASE_DATE}'
EOF

echo "[dist-linux] Built $PRIMARY_PATH ($SIZE bytes)"
echo "[dist-linux] Manifest: $OUT/latest-linux.yml"
