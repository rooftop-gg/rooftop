# Contributing to Rooftop

Thank you for your interest in contributing to [Rooftop](https://rooftop.gg), our voice, chat, and up to 1440p 60 fps screen sharing app.

## Repository Layout

- `clients/desktop/`: native Rust desktop app (GPUI + LiveKit WebRTC + DeepFilterNet3) for Windows, macOS, and Linux, plus the shared post-quantum crypto crate (`clients/desktop/crates/rooftop-crypto`).
- `clients/web/`: browser web client (`rooftop.gg/app/`).
- `server/`: Bun voice, chat, auth, and E2EE delivery server.
- `shared/`: shared protocol, types, translations (`shared/lang/`), per-commit 11-locale release note fragments (`shared/changelog/*.json`), and frozen historical notes archive (`shared/notes.ts`, up to `3906`).
- `worker/`: Cloudflare Workers for the web app and signed media delivery.
- `clients/ios/`: native SwiftUI iOS app (`RooftopApp`), linked directly to `rooftop-crypto` via C-FFI.
- `clients/android/`: native Kotlin and Jetpack Compose Android app, linked directly to `rooftop-crypto` via JNI.
- `clients/cli/`: command-line client and agent pairing tool.
- `deploy/`: self-hosting Docker stack (`Dockerfile`, `docker-compose.yml`) and Caddy reverse-proxy config.
- `LICENSES/`: canonical REUSE 3.3 SPDX license texts (`REUSE.toml`).

## Local Development & Tests

Requirements: Node.js, [Bun](https://bun.sh), and Rust (`cargo`) for `clients/desktop/`.

```sh
npm install
npm run hooks            # Optional local pre-push check (.githooks/pre-push)
npm run verify           # Fast gate: TypeScript + parity/protocol contracts + all Bun tests + web/server build
npm run verify:full      # Full cross-platform gate: fast gate + Playwright Desktop/Mobile E2E + Rust cargo test
npm run dev:server       # Local voice/chat server on port 4301
npm run screens          # Every screen of the four apps on one page: http://127.0.0.1:4190/
```

## Versioning, Multi-Platform Compatibility & Release Lifecycle

Rooftop ships one monorepo across six surfaces (Server, Web, macOS, Windows, Linux, iOS, Android) and supports self-hosted servers. Every contributor and maintainer follows these rules (enforced automatically by `tools/check-web-gate.mjs`, `tools/check-changelog.mjs`, `tools/version.mjs --check`, `server/tests/notes.test.ts`, and `.githooks/pre-push`):

### 1. Single-Integer Monotonic Versioning (`Rooftop N`, tag `vN`)

- Users see one whole integer everywhere (`Rooftop 3673` in the bottom-right corner), never SemVer minor/patch strings or `-alpha`/`-beta`/`-rc` suffixes.
- Repository manifests stay strictly locked to `N.0.0` (`package.json`, `package-lock.json`, `clients/desktop/Cargo.toml`, `clients/desktop/Cargo.lock`), Android derives `versionCode = N + 1000` and `versionName = "N"` directly from `package.json`, iOS stamps `MARKETING_VERSION = N` at archive time, and stable Git tags use immutable `vN` (e.g. `v3673`).
- **Contributors must not bump versions or edit frozen `shared/notes.ts` on feature or fix PRs.** Keep `package.json`, `clients/desktop/Cargo.toml`, and `shared/notes.ts` untouched; instead, add one small fragment in `shared/changelog/<slug>.json` (see `shared/changelog/README.md`) in the same commit as any user-visible app change, or add a `Changelog: none (<concrete reason>)` commit trailer for truly internal app changes. For external PRs, filling `en` (and `fr` if you speak it) is enough to open the PR — maintainers will help complete the remaining locales before merge.

### 2. Three-Ring Release Lifecycle

1. **Ring 1 (Continuous `main`)**: daily reviewed PRs merge into `main` once `npm run verify` (plus clients/desktop/mobile checks for touched targets) passes, with zero version-bump churn. Editing `shared/changelog/*.json` updates `dl.rooftop.gg/notes.json` alone in seconds and never retriggers Desktop, Web, iOS, or Android app rebuilds.
2. **Ring 2 (Internal Preview / Canary)**: maintainer desktop preview builds, iOS TestFlight internal testing, and Android internal testing verify real end-user flows before broad stable rollout.
3. **Ring 3 (Tagged Stable Releases `vN` + GitHub Release)**: calm cadence (1 to 2 releases per week, plus immediate security or crash hotfixes) cut via `node tools/version.mjs --next` (with release notes built automatically from `shared/changelog/*.json` and computed git versions, never generic `"improvements and fixes"` filler), immutable tag `vN`, GitHub Release with SHA-256 checksums / reproducible build verification (`node tools/verify-reproducible.mjs`), and server packages/containers tagged `vN` and `latest`.

### 3. Multi-Platform Version Skew & Expand-then-Contract

Platforms release on different clocks: Web and Server ship in minutes, Desktop in minutes, Google Play in hours, Apple App Store in hours to a day, and self-hosted servers on their operator's schedule. Different `N` versions always coexist in production.

- **Expand-then-Contract is mandatory**: ship additive, backward-compatible server support first (optional fields, capability negotiation via `welcome`/`caps`, safe fallbacks for older clients). Never require or enforce a breaking client behavior before mobile store builds are approved and live.
- **Keep `PROTOCOL` frozen**: `PROTOCOL` is locked to the same integer across Web (`shared/protocol.ts`), Desktop (`clients/desktop/crates/rooftop-core/src/protocol/mod.rs`), iOS (`ProtocolModels.swift`), and Android (`Models.kt`), enforced by `tools/check-web-gate.mjs`. Never bump `PROTOCOL` for additive features; only bump on a coordinated breaking wire change.
- **Mobile store builds ship only when mobile changed**: never submit an iOS or Android store release solely to match a Desktop or Web `N` number. Mobile builds are submitted only when `clients/ios/`, `clients/android/`, or shared crypto code changed.

## Key Invariants

1. **Web <-> Native parity contract (`shared/parity.json`):** every user-facing feature must be registered in `shared/parity.json`, bound via `data-feature="<id>"` in `clients/web/`, and listed in `clients/desktop/src/parity.rs`. Any intentional platform asymmetry requires a `reason`, an `owner`, and a non-expired `expires` date (`YYYY-MM-DD`); expired asymmetries fail `npm run verify`.
2. **Shared golden fixtures & 4-platform wire protocol contract:** cross-client pure view-models use shared vectors in `shared/fixtures/*.json` executed by both `bun test` and `cargo test`, `shared/parity.test.ts` blocks undocumented drift between `shared/protocol.ts` and `clients/desktop/crates/rooftop-core/src/protocol/`, and `tools/check-web-gate.mjs` locks `PROTOCOL` across Web, Desktop, iOS, and Android.
3. **One regression test per production bug:** every bug fix ships with an executable test (unit, server, Rust native, or Playwright geometric E2E) that fails before the fix and runs in `npm run verify:full`.
4. **Never test against production:** never point tests at `https://new.rooftop.gg` or `https://hub.rooftop.gg`; use `npm run dev:server` or local throwaway test servers.
5. **Keep lockfiles synchronized:** whenever `clients/desktop/Cargo.toml` changes, keep `clients/desktop/Cargo.lock` in sync so offline `--locked` builds succeed.
6. **Per-commit 11-locale release notes & single-integer version sync:** `node tools/check-changelog.mjs` and `node tools/version.mjs --check` (run automatically inside `npm run verify` and `.githooks/pre-push`) enforce that every user-visible app commit ships a matching `shared/changelog/<slug>.json` fragment (all 11 locales, under 120 chars per FR/EN bullet, zero em/en dashes, zero generic filler) or a per-commit `Changelog: none (<reason>)` trailer, while `shared/notes.ts` stays frozen at `3906` and manifests stay locked to `N.0.0`.
7. **No GitHub Actions:** do not add `.github/workflows/` files (blocked by `tools/check-web-gate.mjs` and `.githooks/pre-push`).
8. **No secrets or personal paths:** never commit credentials, private keys, internal IPs, or personal machine hostnames.
9. **Keep Rooftop strictly standalone:** never document, link, or require external proprietary studio tools, private task trackers, or third-party admin endpoints in Rooftop docs or code.
10. **The screens map follows the apps (`tools/screens/`):** a screen added, merged, renamed or removed on web, desktop, iPhone or Android updates `tools/screens/rooftop-screens.ts` and its photo (`tools/screens/shots/<app>/<id>.webp`) in the same commit. `npm run verify` fails otherwise, and when an app imports from this folder.

## Pull Request Guidelines

- Fork the repository or branch from `main`, install hooks (`npm run hooks`), and always `git pull --rebase origin main` right before pushing.
- Do not bump versions or edit frozen `shared/notes.ts` in regular feature or fix PRs. **External contributors do not need to write 11-locale changelog fragments or capture multi-OS screenshots:** describe the user-visible change in plain English (or French) in your PR summary (use `Changelog: none (external PR)` on your commit if pushing with hooks), and maintainers will add the 11-locale fragment and screenshots on merge.
- Run `npm run verify` (and `npm run verify:full` / `cd clients/desktop && cargo test` when touching UI, layout, protocol, audio/video, or `clients/desktop/`).
- Follow Expand-then-Contract for any protocol, server, or state change so older clients and self-hosted servers never break.
- For new UI strings, adding English is enough for an external PR; maintainers will sync the remaining 10 locales and `shared/parity.json` before merge.
- Include before/after screenshots or short clips for UI or audio/video changes, and a short design note for changes exceeding 500 lines in one file.

## Licensing & Contributions

This repository uses an open-core split license (see [LICENSE](../LICENSE)):

- **Clients, shared protocol, tools, and docs** (`clients/desktop/`, `clients/web/`, `shared/`, `clients/android/`, `clients/ios/`, `clients/cli/`, `tools/`, `tests/`, `docs/`, `deploy/`, `resources/`): [Apache License, Version 2.0](../LICENSES/Apache-2.0.txt) (`Apache-2.0`).
- **Server and edge workers** (`server/`, `worker/`): [GNU Affero General Public License, Version 3.0 only](../LICENSES/AGPL-3.0-only.txt) (`AGPL-3.0-only`).

### Client, Shared & Tooling Contributions (`Apache-2.0`)

In accordance with Section 5 of the Apache License 2.0, unless you explicitly state otherwise, any contribution you intentionally submit to Apache-2.0 parts of this repository (via pull request, patch, issue, or other communication) is licensed under the Apache License 2.0, without any additional terms or conditions (no CLA required).

### Server & Worker Contributions (`AGPL-3.0-only` + Contributor License Agreement / Dual Commercial Grant)

Because Solar Beam SAS also offers managed hosting and commercial licenses for `server/` and `worker/`, every pull request touching `server/` or `worker/` requires signing our lightweight on-PR **Contributor License Agreement (CLA)** (an explicit, recorded dual commercial license grant) before merge:

1. You license your `server/` and `worker/` contributions under both `AGPL-3.0-only` and a perpetual, worldwide, non-exclusive, royalty-free, irrevocable, transferable license to Solar Beam SAS and its affiliates, successors, and assigns to use, reproduce, modify, sublicense, and distribute your contribution under commercial terms as well.
2. **Mandatory on-PR confirmation**: before a maintainer merges any pull request touching `server/` or `worker/`, the author must explicitly confirm this grant on the pull request by checking the dedicated `Server/worker dual commercial grant` checkbox in the PR template or by posting this confirmation comment verbatim on the PR:
   > `I confirm that my contributions to server/ and worker/ in this pull request are licensed under AGPL-3.0-only and the commercial license grant in CONTRIBUTING.md, and that I have full authority to grant these rights.`
3. Maintainers will not merge pull requests touching `server/` or `worker/` on an implicit grant alone.

By submitting any contribution, you represent that:
- You are the original author of the contribution, or you have the necessary rights to submit it under the terms above.
- If your contribution was created as part of employment or on behalf of a company, you have permission from your employer or company to submit it under the terms above.
