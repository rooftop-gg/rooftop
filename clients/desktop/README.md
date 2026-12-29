# Rooftop Native (Rust + GPUI)

Native Rust desktop client for Rooftop (zero Chromium) on macOS, Windows, and Linux:

- **GPU-Accelerated UI (`gpui-ce` + `wgpu`)**: native Wayland/X11, macOS Metal, and Windows DX12/Vulkan rendering with bundled Barlow / Barlow Condensed / Anton fonts, vector UI icons, brand SVGs, and 32 preset avatars.
- **Themes & Localization**: dark (`Obsidian`, `Onyx`, `Sumi`, `Ruri`, `Hinoki`) and light (`Paper`) themes, profile ambiances, and 11 locales synced from `shared/lang/`.
- **Account, Friends & DMs**: email OTP, email + password (Argon2id), and passkey auth, `/api/home` WebSocket (Online/Away/Busy + mood, Auto-Away, friends, DMs, opt-in post-quantum E2EE, incoming calls, reactions, Wizz, Soundbox), and multi-server rail with isolated credentials for self-hosted servers.
- **Rooms & Voice**: Rooftop Room WS v2, voice-to-text channel pairing, inline topic editing, moderation, replies, reactions, uploads, link previews, and media viewer.
- **Media Engine**: LiveKit Rust SDK (`libwebrtc`, Opus 96 kbps, `dtx: false`, `red: true`), `cpal` / PipeWire 48 kHz audio, local neural noise suppression (DeepFilterNet3 + RNNoise fallback), per-peer 0-200% volume + soft limiter, HearSelf mic test, Push-to-Talk, and bundled audio cues (`symphonia`).
- **Screen Share, Clips & Overlay**: screen/window picker with thumbnails (`xcap`), up to 1440p 60 fps presets, hardware encoder preference, SIMD `libyuv` conversion into GPU textures, rolling instant clips, and transparent GPUI voice overlay (`LayerShell` on Wayland).
- **OS Shell**: single-instance IPC, `rooftop://` deep links, system tray, native notifications, native file dialogs, and AccessKit accessibility labels.

## Build & Test

Requirements:
- **Rust 1.85+** (`edition = "2024"` in `Cargo.toml`) and C/C++ build tools (`clang` / `cmake` for native audio/WebRTC bindings).
- **Linux system libraries**: `libasound2-dev`, `libpipewire-0.3-dev`, `libxkbcommon-dev`, `libxkbcommon-x11-dev`, `libwayland-dev`, `libxcb1-dev`, `libvulkan-dev` (or distro equivalents).
- **GPU requirement**: GPUI renders via DirectX 12 / Vulkan (Windows), Metal (macOS), or Vulkan (Linux Wayland/X11). On older GPUs or headless/software-rendered VMs without Vulkan/DX12 support, use the browser client instead.
- **Hardware video encoders (Linux)**: they are compiled in only when their headers are there, otherwise the build merely warns and the app encodes on the processor, whatever the graphics card.
  - NVIDIA: `cuda.h`, found in `/usr/local/cuda`, `/opt/cuda` (Arch `cuda`), `/usr` (Debian/Ubuntu `nvidia-cuda-dev`), or the folder named by `CUDA_HOME` (the one that holds `include/cuda.h`: that single file is enough, for example from the `nvidia-cuda-runtime` Python wheel).
  - AMD and Intel: `libva-dev` and `libdrm-dev`.
  - Cargo does not notice headers installed after a first build: run `cargo clean -p webrtc-sys`, then build again (a new `CUDA_HOME` is noticed). To check a binary: `grep -c NvEncoderCuda target/debug/rooftop-native` must not say 0.
- **Note on `libwebrtc`**: `cargo build` fetches prebuilt LiveKit `libwebrtc` static archives (see `NOTICE` for LGPL-2.1-or-later FFmpeg relinking details).

```sh
cd clients/desktop
cargo test --locked
cargo build --locked --release

# Launch against a local dev server (never test against production)
./target/release/rooftop-native --server http://127.0.0.1:4301 --name Alice --connect
```

## Local Voice & Screen-Share End-to-End Tests

Run the debug desktop client against a local throwaway server and a real browser peer (see `docs/calls.md`):

```sh
node tests/desktop-call.mjs
node tests/desktop-share.mjs
```

On a machine with an NVIDIA card, `desktop-share` also checks that the app encodes on the card: it needs `ffmpeg` with `h264_nvenc`, and an app built with `cuda.h` (see Requirements).

## Platform Notes

- **macOS WebRTC linking**: `build.rs` passes `-ObjC` so WebRTC Objective-C categories link cleanly (prevents `+[NSString stringForStdString:]: unrecognized selector` when joining calls).
- **Multiple local Linux instances**: set a distinct short `XDG_RUNTIME_DIR` (Unix socket paths over 108 bytes fail) and `HOME` per test client.
- **Linux window controls in tests**: set `ROOFTOP_WINDOW_BUTTONS=':minimize,maximize,close'` to pin a deterministic titlebar button layout regardless of the host desktop environment.
