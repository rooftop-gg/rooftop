#!/usr/bin/env bash
# Build native Rust Rooftop for macOS (arm64, plus optional x86_64) on a Mac and produce:
#   - dist/native/rooftop-<version>-mac-<arch>.zip (auto-update payload for BOTH Electron & Rust)
#   - dist/native/rooftop-<version>-mac-<arch>.dmg (direct website installer)
#   - dist/native/latest-mac.yml (SHA-512 manifest naming the .zip payloads)
#
# Optional signing & notarization (identical env vars to tools/dist-mac.sh):
#   CSC_NAME                                          Developer ID Application identity name
#   APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER App Store Connect API key (.p8) + IDs
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
NATIVE="$ROOT/clients/desktop"
OUT="${ROOFTOP_DIST_DIR:-$ROOT/dist/native}"
VERSION="$(awk -F'"' '/^version =/{print $2; exit}' "$NATIVE/Cargo.toml")"
ARCHS="${ROOFTOP_MAC_ARCHS:-arm64 x64}"

mkdir -p "$OUT"

sha512_b64() {
  openssl dgst -sha512 -binary "$1" | openssl base64 -A
}

file_size() {
  stat -f%z "$1"
}

build_icon_icns() {
  local src_png="$ROOT/resources/icon.png"
  local dst_icns="$1"
  if [ ! -f "$src_png" ] || ! command -v iconutil >/dev/null 2>&1; then
    return 0
  fi
  local iconset
  iconset="$(mktemp -d)/AppIcon.iconset"
  mkdir -p "$iconset"
  for sz in 16 32 64 128 256 512; do
    sips -z "$sz" "$sz" "$src_png" --out "$iconset/icon_${sz}x${sz}.png" >/dev/null
    local dbl=$((sz * 2))
    sips -z "$dbl" "$dbl" "$src_png" --out "$iconset/icon_${sz}x${sz}@2x.png" >/dev/null
  done
  iconutil -c icns "$iconset" -o "$dst_icns"
  rm -rf "$(dirname "$iconset")"
}

YAML_FILES=""
FIRST_ZIP=""
FIRST_SHA=""

for arch in $ARCHS; do
  if [ "$arch" = "arm64" ]; then
    RUST_TARGET="aarch64-apple-darwin"
  else
    RUST_TARGET="x86_64-apple-darwin"
  fi

  echo "[dist-mac] Building rooftop-native $VERSION for $RUST_TARGET..."
  if command -v rustup >/dev/null 2>&1; then
    rustup target list --installed | grep -qx "$RUST_TARGET" || rustup target add "$RUST_TARGET"
  fi
  TARGET_DIR="${CARGO_TARGET_DIR:-$NATIVE/target}"
  case "$TARGET_DIR" in /*) ;; *) TARGET_DIR="$NATIVE/$TARGET_DIR" ;; esac
  SEP=$'\x1f'
  ENCODED_FLAGS="--remap-path-prefix=${ROOT}=/rooftop${SEP}--remap-path-prefix=${HOME}=/build"
  if [ -n "${CARGO_HOME:-}" ]; then
    ENCODED_FLAGS="${ENCODED_FLAGS}${SEP}--remap-path-prefix=${CARGO_HOME}=/cargo"
  fi
  if [ -n "${CARGO_ENCODED_RUSTFLAGS:-}" ]; then
    ENCODED_FLAGS="${CARGO_ENCODED_RUSTFLAGS}${SEP}${ENCODED_FLAGS}"
  fi
  (cd "$NATIVE" && CARGO_ENCODED_RUSTFLAGS="${ENCODED_FLAGS}" cargo build --locked --release --target "$RUST_TARGET")
  BIN="$TARGET_DIR/$RUST_TARGET/release/rooftop-native"

  STAGE="$(mktemp -d)"
  APP="$STAGE/Rooftop.app"
  mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$APP/Contents/Resources/licenses"
  cp "$BIN" "$APP/Contents/MacOS/Rooftop"
  chmod +x "$APP/Contents/MacOS/Rooftop"
  cp "$ROOT/LICENSE" "$ROOT/NOTICE" "$ROOT/LICENSES/Apache-2.0.txt" "$ROOT/LICENSES/MIT.txt" "$ROOT/LICENSES/LGPL-2.1-or-later.txt" "$ROOT/clients/desktop/assets/fonts/OFL-1.1.txt" "$APP/Contents/Resources/licenses/"
  cp "$ROOT/clients/desktop/patches/webrtc-sys/NOTICE.md" "$APP/Contents/Resources/licenses/webrtc-sys-NOTICE.md"
  cp "$ROOT/clients/desktop/patches/webrtc-sys/src/lazy_load_deps_for/LICENSE.txt" "$APP/Contents/Resources/licenses/implib-LICENSE.txt"
  cp "$ROOT/clients/desktop/patches/zed-xim/LICENSE" "$APP/Contents/Resources/licenses/zed-xim-LICENSE.txt"
  if command -v node >/dev/null 2>&1; then
    node "$ROOT/tools/generate-third-party-notices.mjs" --target desktop --require-cargo --out "$APP/Contents/Resources/licenses/THIRD-PARTY-LICENSES.txt"
  elif command -v bun >/dev/null 2>&1; then
    bun "$ROOT/tools/generate-third-party-notices.mjs" --target desktop --require-cargo --out "$APP/Contents/Resources/licenses/THIRD-PARTY-LICENSES.txt"
  else
    echo "[dist-mac] ERROR: node or bun is required to generate THIRD-PARTY-LICENSES.txt" >&2
    exit 1
  fi
  build_icon_icns "$APP/Contents/Resources/AppIcon.icns"

  cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>fr</string>
  <key>CFBundleExecutable</key><string>Rooftop</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>gg.rooftop.Rooftop</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Rooftop</string>
  <key>CFBundleDisplayName</key><string>Rooftop</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.social-networking</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Rooftop utilise le microphone quand tu parles dans un salon ou un appel.</string>
  <key>NSCameraUsageDescription</key><string>Rooftop utilise la caméra quand tu actives la vidéo dans un salon ou un appel.</string>
  <key>NSScreenCaptureUsageDescription</key><string>Rooftop utilise la capture d'écran quand tu partages ton écran dans un salon ou un appel.</string>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>Rooftop Protocol</string>
      <key>CFBundleURLSchemes</key>
      <array>
        <string>rooftop</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
EOF

  ENTITLEMENTS="$ROOT/resources/entitlements.mac.plist"
  if [ -n "${CSC_NAME:-}" ]; then
    SIGN_ARGS=(--force --options runtime --timestamp --deep --sign "Developer ID Application: $CSC_NAME")
    if [ -f "$ENTITLEMENTS" ]; then
      SIGN_ARGS+=(--entitlements "$ENTITLEMENTS")
    fi
    codesign "${SIGN_ARGS[@]}" "$APP"
    codesign --verify --strict --deep "$APP"
  fi

  ZIP_NAME="rooftop-${VERSION}-mac-${arch}.zip"
  ZIP_PATH="$OUT/$ZIP_NAME"
  rm -f "$ZIP_PATH"
  ditto -c -k --keepParent "$APP" "$ZIP_PATH"

  # Notarize and staple the .app BEFORE re-zipping so the auto-update .zip payload itself is notarized + stapled
  if [ -n "${APPLE_API_KEY:-}" ] && [ -n "${CSC_NAME:-}" ]; then
    xcrun notarytool submit "$ZIP_PATH" \
      --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait
    xcrun stapler staple -q "$APP"
    xcrun stapler validate -q "$APP"
    spctl --assess --type exec --context context:primary-signature "$APP"
    rm -f "$ZIP_PATH"
    ditto -c -k --keepParent "$APP" "$ZIP_PATH"
  fi

  DMG_NAME="rooftop-${VERSION}-mac-${arch}.dmg"
  DMG_PATH="$OUT/$DMG_NAME"
  rm -f "$DMG_PATH"
  ln -s /Applications "$STAGE/Applications"
  hdiutil create -volname "Rooftop" -srcfolder "$STAGE" -ov -format UDZO "$DMG_PATH" >/dev/null

  if [ -n "${CSC_NAME:-}" ]; then
    codesign --force --timestamp --sign "Developer ID Application: $CSC_NAME" "$DMG_PATH"
  fi

  if [ -n "${APPLE_API_KEY:-}" ] && [ -n "${CSC_NAME:-}" ]; then
    xcrun notarytool submit "$DMG_PATH" \
      --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" --wait
    xcrun stapler staple -q "$DMG_PATH"
    xcrun stapler validate -q "$DMG_PATH"
    spctl --assess --type open --context context:primary-signature "$DMG_PATH"
  fi

  SHA="$(sha512_b64 "$ZIP_PATH")"
  SIZE="$(file_size "$ZIP_PATH")"
  YAML_FILES="${YAML_FILES}  - url: ${ZIP_NAME}\n    sha512: ${SHA}\n    size: ${SIZE}\n"
  if [ -z "$FIRST_ZIP" ]; then
    FIRST_ZIP="$ZIP_NAME"
    FIRST_SHA="$SHA"
  fi

  rm -rf "$STAGE"
  echo "[dist-mac] Built $ZIP_PATH ($SIZE bytes) + $DMG_PATH"
done

RELEASE_DATE="$(date -u +%Y-%m-%dT%H:%M:%S.000Z)"
{
  printf "version: %s\n" "$VERSION"
  printf "files:\n"
  printf "%b" "$YAML_FILES"
  printf "path: %s\n" "$FIRST_ZIP"
  printf "sha512: %s\n" "$FIRST_SHA"
  printf "releaseDate: '%s'\n" "$RELEASE_DATE"
} > "$OUT/latest-mac.yml"

echo "[dist-mac] Manifest: $OUT/latest-mac.yml"
