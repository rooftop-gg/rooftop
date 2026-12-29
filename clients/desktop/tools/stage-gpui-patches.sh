#!/usr/bin/env bash
# Stage patched gpui-ce and gpui_ce_render sources from the local Cargo registry
# cache so builds apply rounded-corner ContentMask clipping without vendoring
# the full crates into git.
#
# Usage:
#   native/tools/stage-gpui-patches.sh [OUT_DIR]
#   native/tools/stage-gpui-patches.sh --print-cargo-args [OUT_DIR]
#
# Note: Cargo rewrites the patched packages' `source` fields in Cargo.lock when
# `--config patch.crates-io.*.path=...` is passed. Run `cargo fetch --locked`
# before staging, build with `--offline` (without `--locked`), and do not commit
# the rewritten `native/Cargo.lock`.
#
# Environment:
#   CARGO_HOME   Cargo cache containing registry/src (default: $HOME/.cargo)
set -euo pipefail

PRINT_ARGS=0
REQUIRE_WINDOWS=0
while [ $# -gt 0 ]; do
  case "$1" in
    --print-cargo-args) PRINT_ARGS=1; shift ;;
    --require-windows) REQUIRE_WINDOWS=1; shift ;;
    *) break ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
NATIVE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
PATCH_DIR="$NATIVE_DIR/patches"
LOCK_FILE="$NATIVE_DIR/Cargo.lock"
OUT_DIR="${1:-$NATIVE_DIR/target/gpui-patches}"
case "$OUT_DIR" in
  /*) ;;
  *) OUT_DIR="$(pwd)/$OUT_DIR" ;;
esac
case "$OUT_DIR" in
  *'"'*|*'\'*|*$'\n'*|*' '*|*$'\t'*) echo "error: OUT_DIR contains unsupported characters or whitespace" >&2; exit 1 ;;
esac
CARGO_HOME_DIR="${CARGO_HOME:-$HOME/.cargo}"

lock_version() {
  local name="$1"
  local matches count
  matches="$(awk -v pkg="$name" '
    $0 == "name = \"" pkg "\"" {
      if (getline > 0) {
        gsub(/^version = "|"/, "")
        print
      }
    }
  ' "$LOCK_FILE")"
  count="$(printf '%s\n' "$matches" | awk 'NF { c++ } END { print c + 0 }')"
  if [ "$count" -eq 0 ]; then
    echo "error: $name version not found in $LOCK_FILE" >&2
    exit 1
  fi
  if [ "$count" -gt 1 ]; then
    echo "error: multiple $name versions in $LOCK_FILE: $(printf '%s' "$matches" | tr '\n' ' ')" >&2
    exit 1
  fi
  printf '%s\n' "$matches"
}

stage_crate() {
  local name="$1"
  local suffix="${2:-rounded-mask}"
  local ver patch_file src_dir dst_dir
  ver="$(lock_version "$name")"
  [ -n "$ver" ] || { echo "error: $name version not found in $LOCK_FILE" >&2; exit 1; }

  patch_file="$PATCH_DIR/${name}-${ver}-${suffix}.patch"
  [ -f "$patch_file" ] || { echo "error: missing patch $patch_file for $name $ver" >&2; exit 1; }

  src_dir=""
  for candidate in "$CARGO_HOME_DIR"/registry/src/*/"${name}-${ver}"; do
    if [ -d "$candidate" ]; then
      src_dir="$candidate"
      break
    fi
  done
  if [ -z "$src_dir" ]; then
    echo "error: ${name}-${ver} not found under $CARGO_HOME_DIR/registry/src (run 'cargo fetch --locked' first)" >&2
    exit 1
  fi

  dst_dir="$OUT_DIR/$name"
  rm -rf "$dst_dir"
  mkdir -p "$OUT_DIR"
  cp -R "$src_dir" "$dst_dir"
  chmod -R u+w "$dst_dir"
  patch -d "$dst_dir" -p1 --batch --quiet < "$patch_file"
}

find_crate_src() {
  local name="$1" ver="$2"
  for candidate in "$CARGO_HOME_DIR"/registry/src/*/"${name}-${ver}"; do
    if [ -d "$candidate" ]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

WIN_PATCH_CFG=""
win_ver="$(lock_version gpui_ce_windows)"
win_patch="$PATCH_DIR/gpui_ce_windows-${win_ver}-hidpi-swapchain.patch"
[ -f "$win_patch" ] || { echo "error: missing patch $win_patch for gpui_ce_windows $win_ver" >&2; exit 1; }
case "$(uname -s 2>/dev/null || true)" in
  MINGW*|MSYS*|CYGWIN*) REQUIRE_WINDOWS=1 ;;
esac
win_src="$(find_crate_src gpui_ce_windows "$win_ver" || true)"
if [ -n "$win_src" ]; then
  WIN_PATCH_CFG=" --config patch.crates-io.gpui_ce_windows.path=\"$OUT_DIR/gpui_ce_windows\""
elif [ "$REQUIRE_WINDOWS" = 1 ]; then
  echo "error: gpui_ce_windows-${win_ver} not found under $CARGO_HOME_DIR/registry/src (run 'cargo fetch --locked' first)" >&2
  exit 1
fi

if [ "$PRINT_ARGS" = 0 ]; then
  command -v patch >/dev/null 2>&1 || { echo "error: 'patch' command is required to stage GPUI patches" >&2; exit 1; }
  stage_crate gpui-ce rounded-mask
  stage_crate gpui_ce_render rounded-mask
  if [ -n "$WIN_PATCH_CFG" ]; then
    stage_crate gpui_ce_windows hidpi-swapchain
  fi
fi

printf -- '--config patch.crates-io.gpui-ce.path="%s/gpui-ce" --config patch.crates-io.gpui_ce_render.path="%s/gpui_ce_render"%s\n' "$OUT_DIR" "$OUT_DIR" "$WIN_PATCH_CFG"
