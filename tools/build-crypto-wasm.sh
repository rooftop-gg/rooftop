#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/clients/web/runtime/crypto/wasm"

command -v cargo >/dev/null || { echo "cargo is required" >&2; exit 1; }
command -v wasm-bindgen >/dev/null || { echo "wasm-bindgen CLI (matching clients/desktop/Cargo.lock) is required" >&2; exit 1; }

# Pin wasm-bindgen CLI version strictly against clients/desktop/Cargo.lock so every machine produces identical glue & WASM.
EXPECTED_WB="$(awk '/^name = "wasm-bindgen"$/{f=1;next} f && /^version = "/{gsub(/"/,"",$3); print $3; exit}' "$ROOT/clients/desktop/Cargo.lock")"
if [ -z "$EXPECTED_WB" ]; then
  echo "failed to read wasm-bindgen version from clients/desktop/Cargo.lock" >&2
  exit 1
fi
ACTUAL_WB="$(wasm-bindgen --version | awk '{print $2}')"
if [ "$ACTUAL_WB" != "$EXPECTED_WB" ]; then
  echo "wasm-bindgen CLI version mismatch: expected $EXPECTED_WB (from clients/desktop/Cargo.lock), found $ACTUAL_WB" >&2
  exit 1
fi

echo "[rooftop-crypto] building wasm32-unknown-unknown (deterministic, wasm-bindgen $ACTUAL_WB)..."
(
  cd "$ROOT/clients/desktop"
  CARGO_DIR="${CARGO_HOME:-$HOME/.cargo}"
  # rustc applies --remap-path-prefix with the LAST matching rule winning:
  # list broadest ($HOME) first and most specific ($CARGO_DIR, $ROOT) last, encoded via \x1f to support spaces.
  SEP=$'\x1f'
  REMAPS="--remap-path-prefix=${HOME}=/build${SEP}--remap-path-prefix=${CARGO_DIR}=/cargo${SEP}--remap-path-prefix=${ROOT}=/src"
  if [ -n "${CARGO_ENCODED_RUSTFLAGS:-}" ]; then
    ENCODED_FLAGS="${CARGO_ENCODED_RUSTFLAGS}${SEP}${REMAPS}"
  elif [ -n "${RUSTFLAGS:-}" ]; then
    # Preserve caller-supplied RUSTFLAGS alongside deterministic path remaps (disable globbing while splitting).
    set -f
    # shellcheck disable=SC2086
    USER_ENCODED="$(printf "%s${SEP}" $RUSTFLAGS)"
    set +f
    ENCODED_FLAGS="${USER_ENCODED}${REMAPS}"
  else
    ENCODED_FLAGS="${REMAPS}"
  fi
  CARGO_ENCODED_RUSTFLAGS="$ENCODED_FLAGS" \
  cargo build --locked -p rooftop-crypto --target wasm32-unknown-unknown --features wasm --release \
    --config 'profile.release.strip="none"'
)

TARGET_DIR="$(cd "$ROOT/clients/desktop" && cargo metadata --no-deps --format-version 1 | python3 -c 'import json,sys; print(json.load(sys.stdin)["target_directory"])' 2>/dev/null || echo "$ROOT/clients/desktop/target")"
WASM="$TARGET_DIR/wasm32-unknown-unknown/release/rooftop_crypto.wasm"
if [ ! -f "$WASM" ]; then
  echo "expected WASM artifact not found at $WASM" >&2
  exit 1
fi

mkdir -p "$OUT"
# Stage inside $OUT so atomic `mv` stays on the same filesystem and existing artifacts survive failures.
TMP="$(mktemp -d "$OUT/.staging.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

wasm-bindgen --target web --out-dir "$TMP" "$WASM"
rm -f "$TMP/.gitignore"

for f in "$TMP"/rooftop_crypto*; do
  mv -f "$f" "$OUT/$(basename "$f")"
done

# Record exact toolchain versions and SHA-256 digests required for independent byte-for-byte WASM verification.
RUSTC_VER="$(rustc --version)"
CARGO_VER="$(cargo --version)"
python3 - "$OUT" "$RUSTC_VER" "$CARGO_VER" "$ACTUAL_WB" <<'PY'
import hashlib, json, pathlib, sys
out, rustc_v, cargo_v, wb_v = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
files = [
    "rooftop_crypto_bg.wasm",
    "rooftop_crypto.js",
    "rooftop_crypto.d.ts",
    "rooftop_crypto_bg.wasm.d.ts",
]
sha256 = {name: hashlib.sha256((out / name).read_bytes()).hexdigest() for name in files}
info = {
    "source_crate": "clients/desktop/crates/rooftop-crypto",
    "build_script": "tools/build-crypto-wasm.sh",
    "rustc": rustc_v,
    "cargo": cargo_v,
    "wasm_bindgen": wb_v,
    "target": "wasm32-unknown-unknown",
    "features": "wasm",
    "locked": True,
    "sha256": sha256,
}
(out / "BUILD_INFO.json").write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
PY

if command -v node >/dev/null 2>&1; then
  node "$ROOT/tools/generate-third-party-notices.mjs" --target wasm-crypto --require-cargo --out "$OUT/THIRD-PARTY-LICENSES.txt"
elif command -v bun >/dev/null 2>&1; then
  bun "$ROOT/tools/generate-third-party-notices.mjs" --target wasm-crypto --require-cargo --out "$OUT/THIRD-PARTY-LICENSES.txt"
else
  echo "node or bun is required to generate $OUT/THIRD-PARTY-LICENSES.txt" >&2
  exit 1
fi

ls -lh "$OUT"
