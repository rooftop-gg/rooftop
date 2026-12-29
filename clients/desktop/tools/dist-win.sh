#!/usr/bin/env bash
# Build native Rust Rooftop for Windows x64 and produce:
#   - dist/native/rooftop-<version>-windows-setup.exe (NSIS silent-upgrade installer, drop-in over Electron!)
#   - dist/native/latest.yml (compatible with BOTH Electron electron-updater AND Rust native updater)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
NATIVE="$ROOT/clients/desktop"
OUT="${ROOFTOP_DIST_DIR:-$ROOT/dist/native}"
VERSION="$(awk -F'"' '/^version =/{print $2; exit}' "$NATIVE/Cargo.toml")"
TARGET="${ROOFTOP_WIN_TARGET:-x86_64-pc-windows-msvc}"

mkdir -p "$OUT"

echo "[dist-win] Building rooftop-native $VERSION for $TARGET..."
if [ -n "${ROOFTOP_WIN_BIN:-}" ]; then
  BIN="$ROOFTOP_WIN_BIN"
elif [ "$(uname -s)" = "Linux" ]; then
  echo "[dist-win] Note: GPUI DirectX (DXBC) release shaders require compiling on a Windows host." >&2
  echo "[dist-win] Running Windows MSVC check-only verification via cargo-xwin (pass ROOFTOP_WIN_BIN=/path/to/rooftop-native.exe to package on Linux)..." >&2
  (cd "$NATIVE" && GPUI_RENDER_ALLOW_MISSING_DXBC=1 cargo xwin check --locked --target "$TARGET")
  exit 0
else
  TARGET_DIR="${CARGO_TARGET_DIR:-$NATIVE/target}"
  case "$TARGET_DIR" in /*|[A-Za-z]:/*|[A-Za-z]:\\*) ;; *) TARGET_DIR="$NATIVE/$TARGET_DIR" ;; esac
  SEP=$'\x1f'
  ENCODED_FLAGS="-C${SEP}target-feature=+crt-static${SEP}--remap-path-prefix=${ROOT}=/rooftop${SEP}--remap-path-prefix=${HOME}=/build"
  if [ -n "${CARGO_HOME:-}" ]; then
    ENCODED_FLAGS="${ENCODED_FLAGS}${SEP}--remap-path-prefix=${CARGO_HOME}=/cargo"
  fi
  (cd "$NATIVE" && CARGO_ENCODED_RUSTFLAGS="${CARGO_ENCODED_RUSTFLAGS:-$ENCODED_FLAGS}" cargo build --locked --release --target "$TARGET")
  BIN="$TARGET_DIR/$TARGET/release/rooftop-native.exe"
fi
if [ ! -f "$BIN" ]; then
  echo "[dist-win] Missing compiled binary at $BIN" >&2
  exit 1
fi

# Optionally Authenticode-sign the inner executable before wrapping in NSIS (same ROOFTOP_SIGN env var as tools/sign-win.mjs)
if [ -n "${ROOFTOP_SIGN:-}" ] && [ -f "$ROOT/tools/sign-win.mjs" ]; then
  node --input-type=module -e "import sign from 'file://$ROOT/tools/sign-win.mjs'; await sign({ path: process.argv[1] });" "$BIN"
fi

EXE_NAME="rooftop-${VERSION}-windows-setup.exe"
EXE_PATH="$OUT/$EXE_NAME"

MAKENSIS="$(command -v makensis || true)"
NSIS_ROOT=""
if [ -z "$MAKENSIS" ]; then
  NSIS_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/electron-builder"
  if [ "$(uname -s)" = "Linux" ]; then
    MAKENSIS="$(find "$NSIS_CACHE" -maxdepth 4 -type f -path '*/linux/makensis' 2>/dev/null | head -n1 || true)"
    [ -n "$MAKENSIS" ] && NSIS_ROOT="$(dirname "$(dirname "$MAKENSIS")")"
  elif [ "$(uname -s)" = "Darwin" ]; then
    MAKENSIS="$(find "$NSIS_CACHE" -maxdepth 4 -type f -path '*/mac/makensis' 2>/dev/null | head -n1 || true)"
    [ -n "$MAKENSIS" ] && NSIS_ROOT="$(dirname "$(dirname "$MAKENSIS")")"
  fi
fi
if [ -z "$MAKENSIS" ]; then
  echo "[dist-win] makensis not found; install NSIS to produce $EXE_NAME" >&2
  exit 1
fi

THIRD_PARTY_LICENSES="$OUT/THIRD-PARTY-LICENSES.txt"
if command -v node >/dev/null 2>&1; then
  node "$ROOT/tools/generate-third-party-notices.mjs" --target desktop --require-cargo --out "$THIRD_PARTY_LICENSES"
elif command -v bun >/dev/null 2>&1; then
  bun "$ROOT/tools/generate-third-party-notices.mjs" --target desktop --require-cargo --out "$THIRD_PARTY_LICENSES"
else
  echo "[dist-win] ERROR: node or bun is required to generate THIRD-PARTY-LICENSES.txt" >&2
  exit 1
fi

if [ -n "$NSIS_ROOT" ]; then
  export NSISDIR="$NSIS_ROOT"
fi
"$MAKENSIS" \
  -DVERSION="$VERSION" \
  -DBINARY_PATH="$BIN" \
  -DICON_PATH="$ROOT/resources/icon.ico" \
  -DROOT_DIR="$ROOT" \
  -DTHIRD_PARTY_LICENSES="$THIRD_PARTY_LICENSES" \
  -DOUT_FILE="$EXE_PATH" \
  "$NATIVE/tools/installer.nsi"
rm -f "$THIRD_PARTY_LICENSES"

if [ -n "${ROOFTOP_SIGN:-}" ] && [ -f "$ROOT/tools/sign-win.mjs" ]; then
  node --input-type=module -e "import sign from 'file://$ROOT/tools/sign-win.mjs'; await sign({ path: process.argv[1] });" "$EXE_PATH"
  node "$ROOT/tools/check-signed.mjs" "$BIN" "$EXE_PATH"
fi
# Keep the signed inner binary beside the installer so publish.sh --native verifies both PEs fail-closed.
[ "$BIN" -ef "$OUT/rooftop-native.exe" ] || cp -f "$BIN" "$OUT/rooftop-native.exe"

SHA="$(openssl dgst -sha512 -binary "$EXE_PATH" | openssl base64 -A)"
SIZE="$(stat -c%s "$EXE_PATH" 2>/dev/null || stat -f%z "$EXE_PATH")"
RELEASE_DATE="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"

cat > "$OUT/latest.yml" <<EOF
version: ${VERSION}
files:
  - url: ${EXE_NAME}
    sha512: ${SHA}
    size: ${SIZE}
path: ${EXE_NAME}
sha512: ${SHA}
releaseDate: '${RELEASE_DATE}'
EOF

echo "[dist-win] Built $EXE_PATH ($SIZE bytes)"
echo "[dist-win] Manifest: $OUT/latest.yml"
