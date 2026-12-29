#!/usr/bin/env bash
# Deterministic verification tests for clients/desktop/tools/dist-linux.sh:
#   1. bash -n syntax check on dist-linux.sh
#   2. Packages a synthetic ELF linked against libxkbcommon-x11 (and libc/libxcb/libxkbcommon)
#   3. Verifies ONLY non-core missing libs (libxkbcommon-x11.so.0 + transitive libxcb-xkb.so.1) are bundled
#   4. Verifies ZERO core/excluded OS/driver libs are bundled
#   5. Verifies bundled .so glibc compatibility (no GLIBC_2.36+ symbols)
#   6. Verifies AppRun is an executable POSIX script (sh -n) that:
#      - leaves LD_LIBRARY_PATH untouched when host ldconfig has all bundled x86-64 libs
#      - appends $HERE/usr/lib to LD_LIBRARY_PATH when any bundled lib is missing on host
#      - preserves pre-existing LD_LIBRARY_PATH entries ahead of $HERE/usr/lib
#      - rejects 32-bit-only ldconfig entries and unreadable stale ldconfig paths
#      - preserves positional arguments containing spaces
#   7. Verifies latest-linux.yml SHA-512 and size match the generated AppImage
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DIST_SCRIPT="$ROOT/clients/desktop/tools/dist-linux.sh"

bash -n "$DIST_SCRIPT"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Build a tiny ELF64 binary linking libxkbcommon-x11.so.0 (matching rooftop-native's XKB link)
cat > "$TMP/probe.c" <<'EOF'
#include <stdio.h>
#include <stdlib.h>
#include <xkbcommon/xkbcommon-x11.h>

int main(int argc, char **argv) {
    /* Reference an xkbcommon-x11 symbol so the linker keeps DT_NEEDED even under --as-needed. */
    volatile void *sym = (void *)&xkb_x11_setup_xkb_extension;
    (void)sym;
    const char *ld = getenv("LD_LIBRARY_PATH");
    printf("LD_LIBRARY_PATH=%s\n", ld ? ld : "");
    for (int i = 1; i < argc; i++) {
        printf("ARG[%d]=%s\n", i, argv[i]);
    }
    return 0;
}
EOF

if command -v zig >/dev/null 2>&1; then
  # Compile against glibc 2.31 just like dist-linux.sh's cargo-zigbuild
  LIB_FLAGS=()
  for d in /usr/lib/x86_64-linux-gnu /usr/lib64 /usr/lib; do
    [ -d "$d" ] && LIB_FLAGS+=("-L$d")
  done
  zig cc -target x86_64-linux-gnu.2.31 -idirafter /usr/include "${LIB_FLAGS[@]}" "$TMP/probe.c" -o "$TMP/probe" \
    -Wl,--no-as-needed -lxkbcommon-x11 -lxkbcommon -lxcb -Wl,--allow-shlib-undefined
elif command -v cc >/dev/null 2>&1; then
  cc "$TMP/probe.c" -o "$TMP/probe" -Wl,--no-as-needed -lxkbcommon-x11 -lxkbcommon -lxcb
  export ROOFTOP_ALLOW_HIGH_GLIBC=1
else
  echo "[test-dist-linux] ERROR: neither zig nor cc found to build probe binary" >&2
  exit 1
fi

OUT_DIR="$TMP/out"
ALLOW_NO_CARGO_NOTICES=0
if ! command -v cargo >/dev/null 2>&1; then
  # In Node/Bun/C-only containers without Rust/Cargo, first prove dist-linux.sh fails closed by default,
  # then allow Cargo.lock fallback exclusively for this synthetic C probe test.
  if ROOFTOP_LINUX_BIN="$TMP/probe" \
     ROOFTOP_DIST_DIR="$TMP/out-nocargo" \
     ROOFTOP_ALLOW_NO_NVENC=1 \
     bash "$DIST_SCRIPT" >/dev/null 2>&1; then
    echo "[test-dist-linux] FAIL: dist-linux.sh did not fail closed without cargo" >&2
    exit 1
  fi
  ALLOW_NO_CARGO_NOTICES=1
fi
ROOFTOP_LINUX_BIN="$TMP/probe" \
ROOFTOP_DIST_DIR="$OUT_DIR" \
ROOFTOP_ALLOW_NO_NVENC=1 \
ROOFTOP_ALLOW_NO_CARGO_NOTICES="$ALLOW_NO_CARGO_NOTICES" \
  bash "$DIST_SCRIPT"

APPIMAGE="$(ls "$OUT_DIR"/rooftop-*.AppImage | head -n1)"
if [ ! -x "$APPIMAGE" ]; then
  echo "[test-dist-linux] FAIL: AppImage was not produced at $OUT_DIR" >&2
  exit 1
fi

# Verify latest-linux.yml matches the produced AppImage byte-for-byte
EXPECTED_SHA="$(openssl dgst -sha512 -binary "$APPIMAGE" | openssl base64 -A)"
EXPECTED_SIZE="$(stat -c%s "$APPIMAGE")"
grep -Fq "sha512: ${EXPECTED_SHA}" "$OUT_DIR/latest-linux.yml" || {
  echo "[test-dist-linux] FAIL: latest-linux.yml sha512 mismatch" >&2
  exit 1
}
grep -Fq "size: ${EXPECTED_SIZE}" "$OUT_DIR/latest-linux.yml" || {
  echo "[test-dist-linux] FAIL: latest-linux.yml size mismatch" >&2
  exit 1
}

# Extract AppImage (works without FUSE inside containers too; clear restrictive shell umask so stored modes show cleanly)
EXTRACT_DIR="$TMP/extract"
mkdir -p "$EXTRACT_DIR"
(umask 0022 && cd "$EXTRACT_DIR" && "$APPIMAGE" --appimage-extract >/dev/null)
SQ="$EXTRACT_DIR/squashfs-root"

# Check extracted AppDir includes generated third-party license notices (incl. WorkAdventure MIT notice)
if [ ! -s "$SQ/usr/share/doc/rooftop/THIRD-PARTY-LICENSES.txt" ] || \
   ! grep -Fq "WorkAdvetu.re" "$SQ/usr/share/doc/rooftop/THIRD-PARTY-LICENSES.txt"; then
  echo "[test-dist-linux] FAIL: AppDir missing generated THIRD-PARTY-LICENSES.txt notice" >&2
  exit 1
fi

# Check AppRun is a regular executable POSIX script (NOT a symlink)
if [ -L "$SQ/AppRun" ] || [ ! -f "$SQ/AppRun" ] || [ ! -x "$SQ/AppRun" ]; then
  echo "[test-dist-linux] FAIL: AppRun must be an executable regular file, not a symlink" >&2
  exit 1
fi
sh -n "$SQ/AppRun"

# Check required missing non-core libs ARE bundled (including ABI-paired libxkbcommon.so.0)
for req in libxkbcommon.so.0 libxkbcommon-x11.so.0 libxcb-xkb.so.1; do
  if [ ! -f "$SQ/usr/lib/$req" ]; then
    echo "[test-dist-linux] FAIL: expected bundled library missing: usr/lib/$req" >&2
    exit 1
  fi
done

# Check NO core/excluded libraries were bundled
for forbidden in \
  libc.so.6 libm.so.6 libdl.so.2 libpthread.so.0 librt.so.1 ld-linux-x86-64.so.2 \
  libgcc_s.so.1 libstdc++.so.6 libxcb.so.1 libX11.so.6 \
  libwayland-client.so.0 libGL.so.1 libEGL.so.1 libvulkan.so.1 libdrm.so.2 \
  libasound.so.2 libpipewire-0.3.so.0 libfontconfig.so.1 libfreetype.so.6 \
  libglib-2.0.so.0 libgobject-2.0.so.0 libgio-2.0.so.0; do
  if [ -e "$SQ/usr/lib/$forbidden" ]; then
    echo "[test-dist-linux] FAIL: forbidden core library was bundled: usr/lib/$forbidden" >&2
    exit 1
  fi
done

# Check libxkbcommon-x11.so.0 and libxcb-xkb.so.1 glibc symbols stay < 2.36
for so in "$SQ/usr/lib/libxkbcommon-x11.so.0" "$SQ/usr/lib/libxcb-xkb.so.1"; do
  high="$(LC_ALL=C objdump -T "$so" 2>/dev/null | grep -oE 'GLIBC_(2\.(3[6-9]|[4-9][0-9])|[3-9]\.[0-9]+)' | sort -Vu || true)"
  if [ -n "$high" ]; then
    echo "[test-dist-linux] FAIL: bundled $so requires high glibc symbols: $high" >&2
    exit 1
  fi
done

# Test AppRun runtime behavior using deterministic fake ldconfig stubs
STUB_HAVE="$TMP/stub-have"
STUB_MISSING="$TMP/stub-missing"
STUB_32BIT="$TMP/stub-32bit"
STUB_STALE="$TMP/stub-stale"
mkdir -p "$STUB_HAVE" "$STUB_MISSING" "$STUB_32BIT" "$STUB_STALE"

REAL_XKB_CORE="$(readlink -f "$SQ/usr/lib/libxkbcommon.so.0")"
REAL_XKB="$(readlink -f "$SQ/usr/lib/libxkbcommon-x11.so.0")"
REAL_XCB="$(readlink -f "$SQ/usr/lib/libxcb-xkb.so.1")"

cat > "$STUB_HAVE/ldconfig" <<EOF
#!/bin/sh
cat <<'OUT'
3 libs found in cache '/etc/ld.so.cache'
	libxkbcommon.so.0 (libc6,x86-64) => ${REAL_XKB_CORE}
	libxkbcommon-x11.so.0 (libc6,x86-64) => ${REAL_XKB}
	libxcb-xkb.so.1 (libc6,x86-64) => ${REAL_XCB}
OUT
EOF

cat > "$STUB_MISSING/ldconfig" <<EOF
#!/bin/sh
cat <<'OUT'
1 libs found in cache '/etc/ld.so.cache'
	libxkbcommon.so.0 (libc6,x86-64) => ${REAL_XKB_CORE}
OUT
EOF

cat > "$STUB_32BIT/ldconfig" <<EOF
#!/bin/sh
cat <<'OUT'
3 libs found in cache '/etc/ld.so.cache'
	libxkbcommon.so.0 (libc6,x86-64) => ${REAL_XKB_CORE}
	libxkbcommon-x11.so.0 (libc6) => ${REAL_XKB}
	libxcb-xkb.so.1 (libc6,x86-64) => ${REAL_XCB}
OUT
EOF

cat > "$STUB_STALE/ldconfig" <<EOF
#!/bin/sh
cat <<'OUT'
3 libs found in cache '/etc/ld.so.cache'
	libxkbcommon.so.0 (libc6,x86-64) => ${REAL_XKB_CORE}
	libxkbcommon-x11.so.0 (libc6,x86-64) => /nonexistent/libxkbcommon-x11.so.0
	libxcb-xkb.so.1 (libc6,x86-64) => ${REAL_XCB}
OUT
EOF

chmod +x "$STUB_HAVE/ldconfig" "$STUB_MISSING/ldconfig" "$STUB_32BIT/ldconfig" "$STUB_STALE/ldconfig"

# Case 1: Host has all bundled x86-64 libs -> LD_LIBRARY_PATH stays empty & args preserved
OUT1="$(env -u LD_LIBRARY_PATH PATH="$STUB_HAVE:$PATH" "$SQ/AppRun" "hello world" "--flag")"
printf '%s\n' "$OUT1" | grep -qx "LD_LIBRARY_PATH=" || {
  echo "[test-dist-linux] FAIL Case 1 (host has libs): expected empty LD_LIBRARY_PATH, got: $OUT1" >&2
  exit 1
}
printf '%s\n' "$OUT1" | grep -qx "ARG\[1\]=hello world" || {
  echo "[test-dist-linux] FAIL Case 1: arg with space corrupted: $OUT1" >&2
  exit 1
}

# Case 2: Host missing libxkbcommon-x11.so.0 -> AppRun appends $SQ/usr/lib after existing LD_LIBRARY_PATH
OUT2="$(LD_LIBRARY_PATH="/custom/first" PATH="$STUB_MISSING:$PATH" "$SQ/AppRun")"
printf '%s\n' "$OUT2" | grep -qx "LD_LIBRARY_PATH=/custom/first:${SQ}/usr/lib" || {
  echo "[test-dist-linux] FAIL Case 2 (missing lib): expected fallback append, got: $OUT2" >&2
  exit 1
}

# Case 3: Host only has 32-bit libxkbcommon-x11.so.0 -> AppRun falls back to bundled 64-bit libs
OUT3="$(env -u LD_LIBRARY_PATH PATH="$STUB_32BIT:$PATH" "$SQ/AppRun")"
printf '%s\n' "$OUT3" | grep -qx "LD_LIBRARY_PATH=${SQ}/usr/lib" || {
  echo "[test-dist-linux] FAIL Case 3 (32-bit only): expected fallback, got: $OUT3" >&2
  exit 1
}

# Case 4: Host ldconfig has stale unreadable path -> AppRun falls back to bundled libs
OUT4="$(env -u LD_LIBRARY_PATH PATH="$STUB_STALE:$PATH" "$SQ/AppRun")"
printf '%s\n' "$OUT4" | grep -qx "LD_LIBRARY_PATH=${SQ}/usr/lib" || {
  echo "[test-dist-linux] FAIL Case 4 (stale cache): expected fallback, got: $OUT4" >&2
  exit 1
}

# Case 5: Forced bundled libs override -> AppRun appends $SQ/usr/lib even when host has libs
OUT5="$(ROOFTOP_FORCE_BUNDLED_LIBS=1 LD_LIBRARY_PATH="/pre/existing" PATH="$STUB_HAVE:$PATH" "$SQ/AppRun")"
printf '%s\n' "$OUT5" | grep -qx "LD_LIBRARY_PATH=/pre/existing:${SQ}/usr/lib" || {
  echo "[test-dist-linux] FAIL Case 5 (force bundled): expected fallback append, got: $OUT5" >&2
  exit 1
}

# Case 6: Check AppImage header does NOT dynamically require libfuse.so.2 when static FUSE3 runtime was used
if head -c 1048576 "$APPIMAGE" | LC_ALL=C grep -a -F -q "libfuse.so.2"; then
  echo "[test-dist-linux] FAIL Case 6: AppImage runtime still requires legacy libfuse.so.2" >&2
  exit 1
fi

# Case 7: Check extracted AppDir dirs & files are world-readable (not locked 0700/0600 under -root-owned)
for p in "$SQ/usr" "$SQ/usr/bin" "$SQ/usr/lib" "$SQ/AppRun" "$SQ/usr/bin/rooftop" "$SQ/gg.rooftop.Rooftop.desktop"; do
  mode="$(stat -c '%a' "$p")"
  case "$mode" in
    *4|*5|*6|*7) ;;
    *)
      echo "[test-dist-linux] FAIL Case 7: $p has non-world-readable mode $mode" >&2
      exit 1
      ;;
  esac
done

# Case 8: Explicit unreadable ROOFTOP_APPIMAGE_RUNTIME must fail closed (never silently fall back)
if ROOFTOP_LINUX_BIN="$TMP/probe" \
   ROOFTOP_DIST_DIR="$TMP/out-bad-rt" \
   ROOFTOP_ALLOW_NO_NVENC=1 \
   ROOFTOP_APPIMAGE_RUNTIME="$TMP/does-not-exist-runtime" \
   bash "$DIST_SCRIPT" >/dev/null 2>&1; then
  echo "[test-dist-linux] FAIL Case 8: unreadable ROOFTOP_APPIMAGE_RUNTIME did not fail closed" >&2
  exit 1
fi

echo "[test-dist-linux] ALL CHECKS PASSED (AppImage=$APPIMAGE, bundled=$(ls "$SQ/usr/lib" | tr '\n' ' '))"
