# Reproducible Open-Source Builds

Rooftop ships a shared Rust cryptographic core (`clients/desktop/crates/rooftop-crypto`) compiled natively for Desktop, iOS (`RooftopCrypto.xcframework`), Android (`librooftop_crypto.so`), and WebAssembly (`clients/web/runtime/crypto/wasm/`) for Web, paired with a standalone single-binary open-core server (`dist/rooftop-server`).

**Current reproducibility scope:** deterministic byte-for-byte verification covers all 3 committed `rooftop-crypto` binaries (WebAssembly `rooftop_crypto_bg.wasm` plus Android `arm64-v8a` and `x86_64` `librooftop_crypto.so`) and the self-hosted web client bundle (`dist/server-web`). Hosted web builds (`dist/web/app`), native desktop installers (AppImage/NSIS/macOS DMG), iOS App Store archives, and Android Play bundles are built from the same pinned lockfiles (`clients/desktop/Cargo.lock`, `package-lock.json`) but are not yet bit-for-bit reproducible across independent build hosts.

## Prebuilt Cryptographic Artifacts Committed in Git

Only 3 compiled binaries are tracked in this repository (enforced by `tools/check-web-gate.mjs`, alongside Android's standard `gradle-wrapper.jar`). Every one of them compiles deterministically from `clients/desktop/crates/rooftop-crypto` and is locked by SHA-256 in its sibling `BUILD_INFO.json`:

| Artifact | Why it is committed | Rebuild script & provenance |
| --- | --- | --- |
| `clients/web/runtime/crypto/wasm/rooftop_crypto_bg.wasm` | Lets JS/TS contributors and self-hosted Docker builds (`oven/bun`) run `npm run build:web`, `npm run build:server`, and unit tests without installing Rust or `wasm-bindgen`. | `tools/build-crypto-wasm.sh` · `clients/web/runtime/crypto/wasm/BUILD_INFO.json` |
| `clients/android/app/src/main/jniLibs/arm64-v8a/librooftop_crypto.so` | Lets Android contributors and offline Gradle sandboxes build and test the APK without installing Rust + Android NDK. | `clients/android/tools/build-crypto-jni.sh` · `clients/android/app/src/main/jniLibs/BUILD_INFO.json` |
| `clients/android/app/src/main/jniLibs/x86_64/librooftop_crypto.so` | Same as above for x86_64 Android emulators and Chromebooks. | `clients/android/tools/build-crypto-jni.sh` · `clients/android/app/src/main/jniLibs/BUILD_INFO.json` |

iOS does not commit prebuilt binaries: `tools/build-ios-crypto.sh` compiles `RooftopCrypto.xcframework` directly from source during Xcode builds.

## 1. Cryptographic WebAssembly (`rooftop-crypto`)

`tools/build-crypto-wasm.sh` enforces deterministic builds:
- Passes `--locked` to `cargo build`, pins the `wasm-bindgen` CLI version strictly to the exact version locked in `clients/desktop/Cargo.lock`, and records exact `rustc`, `cargo`, `wasm-bindgen`, and per-file SHA-256 digests in `clients/web/runtime/crypto/wasm/BUILD_INFO.json`.
- Applies `--remap-path-prefix` for `$HOME`, `$CARGO_HOME`, and the repository root so no local paths or usernames leak into the `.wasm` binary.
- Preserves `--config 'profile.release.strip="none"'` so the output matches `wasm-bindgen`'s deterministic section layout.

To rebuild and verify byte-for-byte SHA-256 identity against the committed artifacts:

```bash
node tools/verify-reproducible.mjs
```

This script:
1. Checks committed SHA-256 digests in both `BUILD_INFO.json` manifests (WebAssembly and Android JNI).
2. Rebuilds `rooftop-crypto` WASM with `SOURCE_DATE_EPOCH`, `TZ=UTC`, and `LC_ALL=C`, then verifies **byte-for-byte SHA-256 equality** across `rooftop_crypto_bg.wasm`, `rooftop_crypto.js`, `rooftop_crypto.d.ts`, and `rooftop_crypto_bg.wasm.d.ts`.
3. Builds the self-hosted web bundle (`dist/server-web`) twice cleanly and verifies **self-consistent deterministic file hashes** and **zero external analytics scripts**.

## 2. Android JNI Cryptographic Libraries (`librooftop_crypto.so`)

`clients/android/tools/build-crypto-jni.sh` builds both `aarch64-linux-android` and `x86_64-linux-android` with `--locked`, `--remap-path-prefix`, `-ffile-prefix-map`, 16 KB ELF page alignment, `llvm-strip --strip-unneeded`, and writes exact toolchain versions + SHA-256 digests to `clients/android/app/src/main/jniLibs/BUILD_INFO.json`.

To rebuild and verify byte-for-byte SHA-256 identity on a host with the matching Rust toolchain and Android NDK:

```bash
node tools/verify-reproducible.mjs --android
```

## 3. Standalone Self-Hosted Server

Build the single-file server binary (with the self-hosted web client embedded in deterministic sorted order):

```bash
npm ci
bun run build:server
```

Verify zero outbound phone-home requests and zero external SaaS dependencies:

```bash
bun test server/host/selfhost-isolation.test.ts
```

## 4. Native Desktop & Mobile Builds

Desktop compiles from pinned `clients/desktop/Cargo.lock` dependencies (`--locked`):

```bash
cd clients/desktop
cargo test --locked -p rooftop-crypto -p rooftop-core -p rooftop-net -p rooftop-platform
cargo build --locked --release -p rooftop-native
```

## 5. Key Transparency External Auditing

Any third party can publicly audit a Rooftop Home server's Key Transparency log append-only STH and consistency proofs (`rooftop-kt-v1`, RFC 6962 SHA-256 Merkle tree signed with Ed25519), while authenticated account sessions can fetch per-account inclusion proofs:

- Current Signed Tree Head (STH, public): `GET /api/kt/sth`
- Append-only consistency proof from `from` to `to` (public; defaults to current tree size; response includes the current STH): `GET /api/kt/consistency?from=<oldSize>&to=<newSize>`
- Per-account inclusion + consistency proofs (authenticated WS for own account or authorized peers): `{ "t": "e2ee", "op": "kt_proof", "ownerId": "<id>", "fromTreeSize": <pinned> }`

All proofs are verified by the open-source pure-Rust verifier in `clients/desktop/crates/rooftop-crypto/src/kt.rs`.
