# AGENTS.md (Rooftop Engineering & Release Guide)

Ground-truth rules and workflows for engineers and AI agents working in `rooftop-gg/rooftop`.

## 1. Repository Layout

- `clients/desktop/`: native Rust desktop app (GPUI + LiveKit WebRTC + DeepFilterNet3) and shared post-quantum crypto crate (`clients/desktop/crates/rooftop-crypto`). This is the **only** desktop app (Electron was retired). See `clients/desktop/README.md` for build traps.
- `clients/ios/`: native SwiftUI iOS app (`RooftopApp`), linked directly to `rooftop-crypto` via C-FFI (`RooftopCrypto.xcframework`).
- `clients/android/`: native Kotlin and Jetpack Compose Android app, linked directly to `rooftop-crypto` via JNI (`librooftop_crypto.so`).
- `clients/web/`: browser web client (`rooftop.gg/app/`).
  - Styles: one file per subject, beside its code when it has one (`app/chat/lines.css`), loaded in the order of `index.html`. A later rule wins over an earlier one: a rule goes in its subject's file, never at the end of another.
  - `runtime/voice/`: calls, put together by `voice.ts`, one file for each subject (microphone, camera, screen, hearing, the room…). What changes during a call is in `call` (`state.ts`): read it there each time, never copy it at the top of a file.
  - The back office is not in the apps: it is one auth-gated page, `/admin` (`server/admin/ui/`), and the apps open it, on someone's file with `/admin#user=<account or name>`.
  - `watch-ui.ts` (watching together, radio) puts its screen together from the folder of the same name, one file per tab or piece: a piece takes by name what it uses, and what it holds between two paints is one object, `s`.
- `server/`: Bun voice/chat room server (`new.rooftop.gg`, `hub.rooftop.gg`). `main.ts` is the command alone; `host/start.ts` puts a server together.
  - `host/`: one server: its accounts, the places it opens, the one port (`listen.ts`), and what the front desk answers (`front/`).
  - `place/`: one place, put together by `place.ts`: its state, rights, rooms, voice, moderation, door. A message someone sends is a function in `messages/`, a request a function in `answers/`. A new kind of message has no handler until it is added there, and does not compile before. What a place keeps is `store.ts`, one part for each subject in `store/` (members, rooms, roles, messages, webhooks…): a part takes what it uses of the parts before it, by name.
  - `home/`: friends and private messages, put together by `home.ts`, one file for each subject (friends, groups, notes, calls, presence, spaces…). What someone sends is read in `messages.ts`.
  - `admin/`: the instance back office, put together by `admin.ts`, one file for each subject (team, sanctions, accounts alike, reports…) plus an optional runtime plugin hook (`extension.ts`, `ROOFTOP_ADMIN_EXTENSION`). What its page asks is a function in `answers/`, the auth-gated page itself is in `ui/`. `calls/`: the media server. `counts/`: usage numbers. `files/`: uploads. `services/`: what is asked elsewhere (mail, push, GIFs, translation, optional operator alert webhooks).
  - A part takes from `host` only what is set before it opens (`host/start.test.ts` says so when it is not).
  - Tests that start a whole server are in `tests/e2e/`, those of friends and private messages in `home/tests/`: one file per subject, and a `kit.ts` beside them for what several share. A test file registers its own `afterAll`: one in a kit runs for the first file alone.
- `shared/`: shared protocol, banners, translations (`shared/lang/`), per-commit 11-locale release note fragments (`shared/changelog/*.json`), and the frozen historical notes archive (`shared/notes.ts`, up to `3906`). `protocol.ts` holds the messages themselves and exports everything; each subject (files, invites, rooms, members…) is a file in `protocol/`.
- `worker/`: Cloudflare Worker serving `rooftop.gg/app/`, `/i/*`, and permanent 301 redirect `/patch-notes` -> `/changelog`.
- `deploy/`: self-hosting Docker stack (`deploy/Dockerfile`, `deploy/docker-compose.yml`) and Caddy config (`deploy/Caddyfile`).
- `LICENSES/`: canonical REUSE 3.3 SPDX license texts (`REUSE.toml`).
- `tools/`: version sync (`tools/version.mjs`), changelog builder and gate (`tools/build-notes.mjs`, `tools/check-changelog.mjs`), web/server build, icons, and sound tools.
- `docs/`: canonical documentation folder (`docs/README.md`), using lowercase `kebab-case.md` filenames. Every file in `docs/` must be listed in both `docs/README.md` and the Documentation Index below (enforced by `tools/check-web-gate.mjs`).

## 1.1 Documentation Index (`docs/`)

Read the matching guide before modifying its domain:

| Document | Read when… |
| --- | --- |
| `docs/README.md` | Navigating the full documentation tree. |
| `docs/design.md` | Changing navigation, layout, presence, cold start, rooms, or core UX flows. |
| `docs/artistic-direction.md` | Creating or changing visual assets, themes, ambiances, typography, 3D, icons, sound, or motion. |
| `docs/accessibility.md` | Wiring or testing native desktop AccessKit roles, labels, and live regions. |
| `docs/cryptography.md` | Touching OpenMLS X-Wing, SFrame voice E2EE, encrypted DMs/channels, vault, or Key Transparency. |
| `docs/reproducible-builds.md` | Touching WASM/server deterministic builds or Key Transparency auditing endpoints. |
| `docs/self-hosting.md` | Touching standalone Docker Compose, SMTP, login methods, multi-region voice, regional hosts, or `/admin#nodes`. |
| `docs/calls.md` | Fixing or testing voice/call reliability regressions (every fix adds a row + regression test). |
| `docs/voice-and-live.md` | Working on voice, camera, overlays, recording, clips, or screen-share streaming. |
| `docs/noise-suppression.md` | Touching DeepFilterNet3 or microphone noise filtering paths. |
| `docs/sending.md` | Touching message/file upload outboxes, retry states, or offline queues across any client. |
| `docs/bots-and-migration.md` | Touching webhooks, scoped agent REST API, or MCP tools. |
| `docs/privacy.md` | Touching client/server diagnostics, privacy boundaries, or optional operator alert webhooks. |

## 2. Versioning, Multi-Platform Compatibility & Release Lifecycle

Maintainers build and publish releases directly from `main` (no GitHub Actions).

### Single-Integer Versioning & 3-Ring Lifecycle

- **Single integer everywhere (`Rooftop N`, tag `vN`)**: users see one whole integer (`Rooftop 2845`), manifests stay locked to `N.0.0` (`package.json`, `package-lock.json`, `clients/desktop/Cargo.toml`, `clients/desktop/Cargo.lock`), Android derives `versionCode = N + 1000` and `versionName = "N"` from `package.json`, and iOS stamps `MARKETING_VERSION = N` at archive time. Verified mechanically by `node tools/version.mjs --check` (inside `tools/check-web-gate.mjs`).
- **Ring 1 (Continuous `main`)**: every change reaches `main` through a pull request and GitHub's merge queue, which runs the checks on the change together with those ahead of it (status `checks/merge-queue`); a direct push is refused for everyone. Regular feature/fix changes go in after passing `npm run verify`, **without** hand-bumping versions or editing frozen `shared/notes.ts`. Every user-visible app commit includes its own 11-locale fragment under `shared/changelog/<slug>.json` (or a per-commit `Changelog: none (<reason>)` trailer if truly internal). Every build compiles `main` with all commits since the last live version (newer queued builds supersede older ones cleanly).
- **Ring 2 (Internal Preview / Canary)**: maintainer desktop preview, iOS internal TestFlight, and Android internal testing validate real end-user journeys before broad stable rollout.
- **Ring 3 (Tagged Stable Releases `vN` + GitHub Release)**: calm stable cadence (1 to 2x/week, plus immediate hotfixes) cut by maintainers via `node tools/version.mjs --next` (never editing frozen `shared/notes.ts`; notes come from `shared/changelog/*.json`), immutable Git tag `vN` (enforced by `.githooks/pre-push`), GitHub Release with SHA-256 checksums / reproducible build check (`node tools/verify-reproducible.mjs`), and server packages/containers tagged `vN` + `latest`.

### Multi-Platform Version Skew & Expand-then-Contract

- Platforms ship at different speeds (Web and Server in minutes, Desktop in minutes, Android Play in hours, iOS App Store in hours to a day, self-hosted servers on operator cadence). Different `N` versions always coexist in production.
- **Expand-then-Contract is mandatory**: always ship additive, backward-compatible server support first (optional fields, capability negotiation via `welcome`/`caps`, safe fallbacks for older clients). Never force breaking client behavior before mobile store builds are live.
- **Keep `PROTOCOL` frozen**: `PROTOCOL` is locked to the same integer across `shared/protocol.ts`, `clients/desktop/crates/rooftop-core/src/protocol/mod.rs`, `clients/ios/.../ProtocolModels.swift`, and `clients/android/.../Models.kt` (enforced by `tools/check-web-gate.mjs`). Never bump `PROTOCOL` for additive features.

### Platform Rollout Rules

- **Desktop App (`dl.rooftop.gg`: macOS signed & notarized, Windows NSIS, Linux AppImage)**:
  - Unbumped pushes touching `clients/desktop/`, `shared/` (excluding `shared/changelog/*`, `shared/notes.ts`, `shared/notes-lang.json`), or `resources/` are auto-batched (5-minute quiet window, auto-stamped monotonic build number without mutating git).
  - Named stable releases bump all 4 manifests via `node tools/version.mjs --next` and tag `vN`.
- **Web App (`clients/web/` & `worker/`)**: built via `npm run build:web` from `clients/web/`, `shared/`, `worker/`, and `resources/`.
- **Voice & Account Server (`server/` & self-hosted)**: maintain backward compatibility with previous client releases across server upgrades; self-hosted operators upgrade on tagged `vN` releases.
- **Native Mobile Apps (iOS App Store / TestFlight & Android Google Play)**: packaged and submitted natively **only when `clients/ios/`, `clients/android/`, or shared crypto code changed** and real platform release notes exist since the live store version (never submit a store build solely to match a Desktop/Web `N` number, and never submit generic filler notes).
- **Release Notes (`dl.rooftop.gg/notes.json`)**: editing `shared/changelog/*.json` triggers **zero** Desktop, Web, iOS, or Android rebuilds; a lightweight publisher rebuilds and uploads `notes.json` alone in seconds.

#### How to cut and ship a named stable release `vN` (zero concurrency conflicts)

```sh
# 1. Always rebase on latest origin/main right before bumping to avoid version collisions
git pull --rebase origin main

# 2. Bump version manifests together (package.json, package-lock.json, clients/desktop/Cargo.toml, clients/desktop/Cargo.lock)
node tools/version.mjs --next

# 3. Verify EVERY target locally before pushing (including changelog fragments)
npm run verify
node tools/verify-reproducible.mjs
cd clients/desktop && cargo test && cd ../..

# 4. Commit the version bump, send it through the merge queue, then tag what came out on main (do NOT edit frozen shared/notes.ts)
git add package.json package-lock.json clients/desktop/Cargo.toml clients/desktop/Cargo.lock
git commit -m "<N>: release Rooftop <N>"
# open a pull request with this commit, put it in the queue, and once it is merged:
git fetch origin && git tag -a v<N> -m "Rooftop <N>" origin/main
git push origin v<N>
```

### Store & Live-Version Guardrail Before Replying to Users

Never tell a user a fix is available, ask them to update, or close a bug report as shipped before proving two things:

1. **The exact version is publicly downloadable right now** on the user's target store or download channel:
   ```sh
   node tools/check-live-versions.mjs
   node tools/check-live-versions.mjs --assert ios 2792
   node tools/check-live-versions.mjs --assert android 2843
   node tools/check-live-versions.mjs --check-reply "<draft>" --platform android --closing
   ```
   A build that is only on `main`, uploaded, or `WAITING_FOR_REVIEW` / in review is **not** live.
2. **The fix commit is actually inside that live store build** (compare the commit against the live build version/SHA; never assume a fix merged after the store archive timestamp is in the live store app).

## 3. Platform Parity & Verification

Multiple engineers and AI agents work on `main` concurrently. Follow these rules on every task:

1. **Web <-> Desktop <-> Mobile parity**: never ship a user-facing feature on Web only (or Desktop only) without checking `shared/parity.json`, `clients/web/` (`data-feature`), and `clients/desktop/src/parity.rs`. Any temporary gap requires `reason`, `owner`, and a non-expired `expires` date (`YYYY-MM-DD`). A phone set to `true` carries its `proof`, the place in its code where the feature is seen and the one where it is sent (`file#words found there`): `shared/parity.test.ts` fails when either is gone, or when a `false` has one.
2. **Verify every touched target before pushing**: install hooks once (`npm run hooks`), run `npm run verify` before pushing, `npm run build:web` when touching `clients/web/`, and `cd clients/desktop && cargo test` when touching `clients/desktop/` or `shared/`. Always `git pull --rebase origin main` right before pushing.
3. **Every UI language ships with the text that adds it**: French and English live in the code (`tr('fr','en')` on web, `.t("fr","en")` on desktop); every other language is a file in `shared/lang/`. A commit that adds or changes a UI text also adds its translation to every file there: `bun tools/lang.ts todo <code>` lists what is missing, `bun tools/lang.ts` must show 100 % for each language, and `clients/web/lang.test.ts` fails otherwise. Keep each language's established words and register (look at its file first). Plurals are two whole sentences, never a hole for an "s".

4. **One look, from one file**: colours and shared measures live in `shared/design/tokens.json`, and `npm run design` writes them into the web, desktop, iPhone and Android themes. Never edit those values in the themes. The desktop app is the reference: the web is brought to it, to the pixel (`npm run test:iso`); phones share colours, words, icons, rights and behaviour, and keep the navigation, sheets, menus and gestures of their system.
   - `shared/design.test.ts` fails when a theme is out of step, or when a file gains a colour written by hand or a text size or corner outside the scale. Take a token; when the value is truly a one-off (artwork, a brand), end its line with `design-ok: why`. After removing some, `bun tools/design-debt.ts` lowers the allowance.
   - The desktop's shared parts are in `clients/desktop/src/ui/pieces/`: `button.rs` (`button`, `text_button`, `sign_button`, `icon_button`), `modal.rs`, `badge.rs`, `settings.rs`. Use them wherever the look is the same; a place with a look of its own keeps its own code.
   - `shared/pieces.test.ts` fails when a file gains one drawn by hand; when its look is truly its own, write `div() // piece-ok: why`. After replacing some, `bun tools/pieces-debt.ts` lowers the allowance (`move <old path> <new paths>` after renaming or splitting a file).
   - The iPhone app writes in Barlow too: `.font(.ui(.caption, .semibold))` for a text (it follows the system's text size), `.font(.icon(…))` for a symbol. The same test refuses the system's font on a text, code excepted.
   - A control brought to the desktop's place gets its pair in `tests/iso.mjs`, in the same commit.
   - Each phone is compared with its own agreed photos (`tests/phones/`), never with the other: `ROOFTOP_APK=<debug apk> npm run test:phones -- android`, `ROOFTOP_APP=<App.app for the simulator> npm run test:phones -- ios` (on a Mac, or `ROOFTOP_MAC=<ssh name>`). It also makes a real call to a friend on the web: keys agreed on both sides, and each one hears the other. A debug Android app is `gg.rooftop.Rooftop.essai`, beside the one from the store; `--on=<serial>` makes the call from a real Android phone that is locked, and leaves it as it was. When a firewall lets a single port in, name it in `ROOFTOP_MEDIA_TCP`. Run it before a store build. A change you meant: look at `dist/shots/phones/`, then the same command with `--accept`, and commit the photos.
   - `ROOFTOP_APK=<debug apk> node tests/android-selfhost.mjs` walks the Android app through a self-hosted server as its people do, with no Rooftop account then with one (sign-up, message, wrong password, ended session, removal). Run it when touching the sign-in, the servers or `PlaceSocket.kt`.
   - `ROOFTOP_APK=<debug apk> ROOFTOP_TEST_APK=<androidTest apk> node tests/android-newest.mjs` opens the Android app on the newest Android (16 KB memory pages), fails on anything that system shows over it, and runs `clients/android/app/src/androidTest`.
5. **The screens map follows the apps** (`tools/screens/`, a local tool that never ships): `npm run screens` shows every screen of the four apps on `http://127.0.0.1:4190/`.
   - A screen added, merged, renamed or removed on web, desktop, iPhone or Android updates `tools/screens/rooftop-screens.ts` and its photo (`shots/<app>/<id>.webp`) in the same commit. `tools/verify.ts` runs `bun test tools/screens/` on every publication and refuses a gap, or an app that imports from this folder.

## 4. Release Notes Rules (`shared/changelog/*.json` + frozen archive `shared/notes.ts`)

Enforced automatically on every commit by `node tools/check-changelog.mjs` (inside `tools/verify.ts` and `.githooks/pre-push`):

- **Code and note travel together in the same commit**: never edit `shared/notes.ts` or `shared/notes-lang.json` for new changes (they are the frozen historical archive up to `3906`). Instead, add one small JSON file under `shared/changelog/<slug>.json` (for example `shared/changelog/2026-12-26-voice-volume.json`, see `shared/changelog/README.md`) in the exact same commit as your app change. Never hand-type a version or date; `tools/build-notes.mjs` computes both deterministically from git history (`BASE_OFFSET + rev-list --count`).
- **Exact fragment schema (all 11 locales required)**:
  ```json
  {
    "items": [
      {
        "on": "desktop web",
        "kind": "fixed",
        "fr": "Phrase courte pour les utilisateurs (moins de 120 caractères).",
        "en": "Short user-facing sentence (under 120 characters).",
        "es": "...", "es-419": "...", "pt": "...", "pt-PT": "...",
        "de": "...", "ja": "...", "zh-CN": "...", "zh-TW": "...", "ar": "..."
      }
    ]
  }
  ```
- **Truly internal app commits**: if a commit touches app files (`clients/web/`, `clients/desktop/`, `clients/ios/`, `clients/android/`, or client-shared `shared/`) with zero user-visible impact, add a per-commit trailer line `Changelog: none (<concrete reason, >= 8 chars>)` to that commit's message. It applies strictly to that single commit and never waives prior commits. Server-only, test-only, tool-only, or doc-only commits need neither.
- **Zero spurious rebuilds**: editing `shared/changelog/*.json` never triggers Desktop, Web, iOS, or Android app rebuilds; a lightweight notes publisher updates `dl.rooftop.gg/notes.json` directly in seconds for all 4 apps and `rooftop.gg/changelog`.
- Valid `kind` values are `new`, `better`, and `fixed`; `on` lists space-separated targets (`all`, `desktop`, `phones`, `web`, `windows`, `mac`, `linux`, `android`, `ios`) and must cover at least one platform touched by the commit.
- Every FR/EN bullet must be **under 120 characters**, written in plain user-facing language, with **zero em-dashes or en-dashes**, **zero generic filler** (`improvements and fixes`, `améliorations et correctifs`), no dev jargon, and all 11 locales filled.
- Mobile store updates aggregate cumulative platform notes strictly in `(liveStoreVersion, targetVersion]` and skip/refuse store submissions when zero real platform notes exist.
- « Latest » marks the newest real changelog entry already included in the running version (`currentBlock` in `shared/notes.ts`, `current_card` on desktop), never a blank placeholder card. Apps read live `notes.json` (with offline cache) and only auto-open What's New when at least one new note for that platform exists in `(last_seen, running]`.

## 5. Hard Invariants

1. **Never add `.github/workflows/`**: this repository does not use GitHub Actions.
2. **Never run tests against production** (`https://new.rooftop.gg`, `https://hub.rooftop.gg`): use `npm run dev:server` or local throwaway test servers.
3. **Keep lockfiles strictly synchronized**: whenever `clients/desktop/Cargo.toml` changes (version or dependencies), `clients/desktop/Cargo.lock` must stay in sync so `cargo fetch --locked` succeeds.
4. **Verify before pushing**:
   - JS/TS/Web/Server changes: `npm run check && npm run test:server && npm run test:unit` (plus `npm run build:web` when touching `clients/web/`).
   - Native changes: `cd clients/desktop && cargo test`.
   - A browser test fails: `node tools/e2e-compare.mjs [names]` first. It builds and runs your tree and `origin/main`, and says which failures are yours and whether the built web app changed at all. Never run more than 2 browser tests at once.
   - Uploads or their antivirus (`server/files/`, `server/place/files.ts`, `server/home/files.ts`): `npm run test:clamav` sends files through a real ClamAV in a container (needs Docker). Without `ROOFTOP_CLAMD` a server skips the antivirus, so no other test sees what production does. `npm run verify` runs it when a change touches these files. It also tries `tools/upload-smoke.mjs`, the one check meant for a server in service: whoever hosts Rooftop runs it after a deploy or a switchover; it sends one picture with a scoped token of an account of theirs, reads it back and takes it away. `tools/smoke-account.mjs` makes that account and its token, and renews it.
5. **Keep Rooftop strictly standalone and independent**: never add mandatory third-party SaaS dependencies, external proprietary studio tools, private task trackers, or unrelated organization links to Rooftop docs, SDKs, or contributor instructions.
6. **Verify CJK/glyph and micro-visual claims against a rendered reference**: never diagnose or sign off on small glyph differences (such as Japanese Kanji vs Chinese Hanzi variants in screenshots) by eyeballing a low-resolution crop; render a side-by-side reference with the candidate font faces and check both Web (`clients/web/style.css`, `shared/translate.ts`) and Native (`clients/desktop/crates/rooftop-core/src/theme.rs`) before concluding.
7. **Mobile screen sharing**: iOS (iOS 27+ in-process `ScreenCaptureKit`, no Broadcast Extension) and Android (`MediaProjection` through `CallService`, hardware H.264 even dimensions) both send and watch shared screens inside E2EE calls. Keep `AD_ID` and LiveKit's duplicate `ScreenCaptureService` removed from `AndroidManifest.xml` (verified by `shared/phones-do-not-share.test.ts`).
## 6. Privacy & Error Diagnostics

See `docs/privacy.md` for the privacy boundary between self-hosted containers and managed `rooftop.gg`.

1. **Zero third-party analytics SDKs** in any client build (Web, Desktop, iOS, Android) and **zero outbound calls** from standalone self-hosted servers by default.
2. **Scrubbed diagnostics only**: wire unexpected user-visible failures to `POST /api/report` with a normalized `where` tag and never attach raw secrets, emails, IPs, invite keys, or message content.

## 7. Contributor & Autonomous AI Agent Guardrails

1. **Pull Request workflow for contributors**: contributors without direct maintainer access work from their own fork and open a Pull Request into `main`. Maintainers review and merge. Never attempt to bypass review with unattended pushes to `main`.
2. **No unreviewed autonomous / local-LLM commits**: never ship unreviewed edits from an autonomous loop or local model (unreviewed generated commits, dummy `@local.com` emails, or tests that pass without the fix). Every PR must be read end-to-end by a human and backed by a test that fails before the fix and passes after.
3. **Zero failing tests on push**: never rationalize a failing check as "pre-existing" to push anyway. `npm run verify` (and `npm run test:guardrails` when changing `clients/web/` or `server/`, `cd clients/desktop && cargo test` when changing `clients/desktop/` or `shared/`) must exit 0 cleanly. If a failure genuinely exists on `main`, report it instead of pushing around it.
4. **Account isolation & server fan-out bounds**:
   - Any user-scoped `localStorage` key added under `clients/web/app/friends/` or `clients/web/app/chat/` must be cleared in `leaveNothing()` (`clients/web/app/routes.ts`) on sign-out/account switch (enforced by `tools/check-web-gate.mjs`).
   - Never call outbound `fetch()` or per-item enrichment inside a loop in WebSocket message handlers (`server/place/messages/`); use bounded caches, deduplication, and concurrency limits.
   - Always use `Object.hasOwn()` when indexing plain objects loaded from storage or JSON catalogs.
5. **Small, focused PRs without version churn**: one clear bug or feature per PR with Web + Desktop + Mobile compatibility checked (Expand-then-Contract, frozen `PROTOCOL`, no version bumps in regular PRs) before requesting review.
6. **Break your own change first**: before opening a PR, try to break your own change. Add one test for bad timing, one for a rare case, and check every other app that does the same thing.


## Additional Docs
- `docs/contributors.md`: Pre-open-source builders and GitHub acknowledgements.
- `docs/trademark.md`: Trademark usage rules for forks, hosting, and brand assets.
