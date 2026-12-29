#!/usr/bin/env bash
# Build the shared Post-Quantum OpenMLS Rust static library into an iOS XCFramework
# (device arm64 + Apple Silicon simulator arm64) consumed by the native SwiftUI iOS app.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NATIVE="$ROOT/clients/desktop"
TARGET_DIR="${CARGO_TARGET_DIR:-$NATIVE/target}"
OUT="$ROOT/clients/ios/App/RooftopApp/Frameworks/RooftopCrypto.xcframework"
HEADERS="$NATIVE/crates/rooftop-crypto/include"

export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.0}"

cargo build \
  --manifest-path "$NATIVE/Cargo.toml" \
  -p rooftop-crypto \
  --release \
  --locked \
  --target aarch64-apple-ios

cargo build \
  --manifest-path "$NATIVE/Cargo.toml" \
  -p rooftop-crypto \
  --release \
  --locked \
  --target aarch64-apple-ios-sim

rm -rf "$OUT"
mkdir -p "$(dirname "$OUT")"

xcodebuild -create-xcframework \
  -library "$TARGET_DIR/aarch64-apple-ios/release/librooftop_crypto.a" \
  -headers "$HEADERS" \
  -library "$TARGET_DIR/aarch64-apple-ios-sim/release/librooftop_crypto.a" \
  -headers "$HEADERS" \
  -output "$OUT"

echo "Built $OUT"
