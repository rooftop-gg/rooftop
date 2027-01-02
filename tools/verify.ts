#!/usr/bin/env bun
/**
 * Canonical cross-platform verification gate for Rooftop (open-core contributors & self-hosted release runners).
 *
 * Modes:
 *   bun tools/verify.ts               Fast local/CI gate: typecheck + parity/protocol contracts + screens map + all Bun tests + web/server build,
 *                                     plus `cargo check` of the desktop app when `clients/desktop/` or `shared/` differ from origin/main,
 *                                     and the browser tests of the calls when a change touches them
 *   bun tools/verify.ts --full        Full cross-platform gate: fast gate + Playwright Desktop/Mobile E2E + Rust native `cargo test`
 *   bun tools/verify.ts --web-only    Web release gate: typecheck + parity/protocol/notes/unit tests + web build (+ --e2e for Playwright)
 *   bun tools/verify.ts --server-only Server release gate: typecheck + parity/protocol/unit + server tests + server build
 *   bun tools/verify.ts --native-only Native desktop gate: parity/protocol tests + `cargo test` inside `clients/desktop/`
 *   bun tools/verify.ts --elsewhere   The fast gate on a small machine: the calls and the desktop build are asked of another one, a line
 *                                     `ELSEWHERE calls` or `ELSEWHERE native` for each a change needs (read by remote merge verification)
 *   bun tools/verify.ts --e2e         Include Playwright Desktop & Mobile E2E matrix
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { resolve } from 'node:path'
import { CALL_FILES, cannotRun, passedAlready } from './call-tests'

const ROOT = resolve(import.meta.dir, '..')
const args = new Set(process.argv.slice(2))

const full = args.has('--full')
const webOnly = args.has('--web-only')
const serverOnly = args.has('--server-only')
const nativeOnly = args.has('--native-only')
const runE2e = full || args.has('--e2e')
const runNative = full || nativeOnly || args.has('--native')
const runBuild = !args.has('--no-build')
const elsewhere = args.has('--elsewhere')

interface Step {
  name: string
  cmd: string[]
  cwd?: string
  env?: Record<string, string>
}

// TypeScript 7 checks both projects in 3 s where 6 took 30. 6 stays installed for its API, which 7 does not have:
// tools/lang.ts and three tests read source files with it.
const tsc = 'node node_modules/@typescript/native/bin/tsc'
/** Test files side by side. One core stays free, and four at most: several sessions share a machine. A dedicated runner
 * where nobody else works gives its own number: one for each core. More, and the tests that measure a time fail. */
const AT_ONCE = Number(process.env.ROOFTOP_TESTS_AT_ONCE) || Math.max(1, Math.min(4, availableParallelism() - 1))
const bunTest = (...where: string[]): string[] => ['bun', 'test', `--parallel=${AT_ONCE}`, ...where]
const steps: Step[] = []

if (!nativeOnly) {
  steps.push({
    name: 'TypeScript typecheck (web, server, worker, tools, cli)',
    cmd: ['sh', '-c', `${tsc} --noEmit -p . && ${tsc} --noEmit -p server && ${tsc} --noEmit -p worker && ${tsc} --noEmit -p tools`],
  })
}

const depLicenseCmd = !webOnly && !serverOnly && !elsewhere && Boolean(Bun.which('cargo'))
  ? 'node tools/check-dep-licenses.mjs --require-cargo'
  : 'node tools/check-dep-licenses.mjs'

steps.push({
  name: 'Parity, glyph sizing, protocol TS<->Rust, changelog, dependency licenses, dead-code gate, modal safety, 0-click media & WebRTC patch contract tests',
  cmd: ['sh', '-c', `node tools/check-web-gate.mjs && node tools/check-glyph-parity.mjs && ${depLicenseCmd} && node tools/check-changelog.mjs && node tools/check-readme-shots.mjs && bun tools/check-dead-code.ts && bun test shared/parity.test.ts shared/zero-click-media-guard.test.ts server/tests/notes.test.ts tools/check-live-versions.test.ts tools/check-glyph-parity.test.ts tools/changelog.test.ts tools/check-dep-licenses.test.ts tools/check-dead-code.test.ts tools/check-readme-shots.test.ts tools/web-headers.test.ts`],
})

// The screens map (tools/screens) reads the code of the four apps, so any change to one can put it out of step. Always run,
// never by what changed. The release gates of a single app start from a main that already passed here.
if (!webOnly && !serverOnly && !nativeOnly) {
  steps.push({ name: 'Screens map: every screen of the four apps, its photo, and no app that takes from it', cmd: ['bun', 'test', 'tools/screens/'] })
}

// The Linux package (AppImage) is built on Linux only, and its test needs a Linux C toolchain and xkbcommon.
if (process.platform === 'linux' && !webOnly) {
  steps.push({ name: 'Linux package script (AppImage bundling, AppRun, manifest)', cmd: ['bash', 'clients/desktop/tools/test-dist-linux.sh'] })
} else if (!webOnly) {
  console.log('Linux package script test: runs on Linux only, not on this machine.')
}

if (webOnly) {
  steps.push({ name: 'Shared & Web unit tests', cmd: bunTest('shared', 'clients/web') })
  if (runBuild) steps.push({ name: 'Production Web build', cmd: ['node', 'tools/build-web.mjs', 'web'] })
  if (runE2e && runBuild) steps.push({ name: 'Server build for Playwright E2E', cmd: ['bun', 'tools/build-server.ts'] })
} else if (serverOnly) {
  steps.push({ name: 'Ensure local LiveKit media binary', cmd: ['bun', 'tools/media.ts', '--ensure'] })
  steps.push({ name: 'Shared, Web & Server unit tests', cmd: bunTest('shared', 'clients/web', 'server') })
  if (runBuild) steps.push({ name: 'Production Server build', cmd: ['bun', 'tools/build-server.ts'] })
} else if (!nativeOnly) {
  steps.push({ name: 'Ensure local LiveKit media binary', cmd: ['bun', 'tools/media.ts', '--ensure'] })
  steps.push({ name: 'All Bun tests (shared, web, cli, worker, server)', cmd: bunTest('shared', 'clients/web', 'clients/cli', 'worker/app.test.ts', 'worker/media.test.ts', 'server') })
  if (runBuild) {
    steps.push({ name: 'Production Web build', cmd: ['node', 'tools/build-web.mjs', 'web'] })
    steps.push({ name: 'Production Server build', cmd: ['bun', 'tools/build-server.ts'] })
  }
}

if (runE2e) {
  steps.push(
    { name: 'Playwright E2E: feedback dialog', cmd: ['node', 'tests/feedback-dialog.mjs'] },
    { name: 'Playwright E2E: mobile feedback & iOS scroll lock', cmd: ['node', 'tests/mobile-feedback-ios.mjs'] },
    { name: 'Playwright E2E: mobile profile, notes, and voice controls', cmd: ['node', 'tests/board-mobile.mjs'] },
    { name: 'Playwright E2E: Home shell & voice banner', cmd: ['node', 'tests/home.mjs'] },
    { name: 'Playwright E2E: emerald voice return banner & OS safe areas', cmd: ['node', 'tests/voice-banner.mjs'] },
    { name: 'Playwright E2E: cross-platform layout & regression guardrails', cmd: ['node', 'tests/e2e-guardrails.mjs'] },
    { name: 'Playwright E2E: jump-to-message centering & reaction layout/dismissal guardrails', cmd: ['node', 'tests/chat-jump-reactions.mjs'] },
    { name: 'Playwright E2E: cross-screen scroll stability frame-trace guardrails', cmd: ['node', 'tests/scroll-stability.mjs'] },
    { name: 'Playwright E2E: Ambiances presets in Appearance, custom auto-contrast & mobile containment', cmd: ['node', 'tests/ambiances.mjs'] },
    { name: 'Playwright E2E: open-core chat translation (desktop, mobile, SQLite cache)', cmd: ['node', 'tests/translate-e2e.mjs'] },
    { name: 'Playwright E2E: a wizz is a line of the room chat', cmd: ['node', 'tests/wizz-line.mjs'] },
    { name: 'Playwright E2E: web client entry, place and rooms', cmd: ['node', 'tests/web.mjs'] },
    { name: 'Playwright E2E: sounds and release notes come after the first screen', cmd: ['node', 'tests/first-screen.mjs'] },
    { name: 'Playwright E2E: changelog quality, filters, languages and zero empty cards', cmd: ['node', 'tests/changelog.mjs'] },
    { name: 'Playwright E2E: the sign-in form stays put and keeps what is typed', cmd: ['node', 'tests/sign-in-form.mjs'] },
    { name: 'Playwright E2E: the sign-in is one screen, its logo still, from the address to the name', cmd: ['node', 'tests/sign-in-steps.mjs'] },
    { name: 'Playwright E2E: the profile changes in its own card, photo, frame, colour, name and status', cmd: ['node', 'tests/profile-card.mjs'] },
    { name: 'Playwright E2E: a server with thousands of members', cmd: ['node', 'tests/many-members.mjs'] },
    { name: 'Playwright E2E: someone who comes from Discord, link to second day', cmd: ['node', 'tests/from-discord.mjs'] },
    { name: 'Playwright E2E: adding a server, first launch included', cmd: ['node', 'tests/add-server.mjs'] },
    { name: 'Playwright E2E: room chat between two people', cmd: ['node', 'tests/chat.mjs'] },
    { name: 'Playwright E2E: no GIF button nor tab without a GIF service', cmd: ['node', 'tests/gifs.mjs'] },
    { name: 'Playwright E2E: mentions and their sounds', cmd: ['node', 'tests/mentions-and-sounds.mjs'] },
    { name: 'Playwright E2E: what is begun in a chat bubble goes to that conversation or to no one', cmd: ['node', 'tests/dm-bubble-keep.mjs'] },
    { name: 'Playwright E2E: one bar to write in, the same on every screen', cmd: ['node', 'tests/bar.mjs'] },
    { name: 'Playwright E2E: a chat bubble does what Messages does', cmd: ['node', 'tests/dm-bubble-say.mjs'] },
    { name: 'Playwright E2E: Escape, pins, reading and languages in a chat bubble', cmd: ['node', 'tests/dm-bubble-rules.mjs'] },
    { name: 'Playwright E2E: where the keyboard and the search go beside a chat bubble', cmd: ['node', 'tests/dm-bubble-target.mjs'] },
    { name: 'Playwright E2E: chat bubbles leave the bar free', cmd: ['node', 'tests/dm-bubble-floor.mjs'] },
    { name: 'Playwright E2E: nothing goes to anyone but the person of the screen one wrote on', cmd: ['node', 'tests/dm-right-person.mjs'] },
    { name: 'Playwright E2E: what is sent, changed or read during a cut', cmd: ['node', 'tests/dm-cut.mjs'] },
    { name: 'Playwright E2E: small windows: a room, a category, a group left, a crate, an image described', cmd: ['node', 'tests/small-windows.mjs'] },
    { name: 'Playwright E2E: menus, camera and recording', cmd: ['node', 'tests/sota-menus-cam-rec.mjs'] },
    { name: "Playwright E2E: the team's page", cmd: ['node', 'tests/admin-page.mjs'] },
    { name: 'Playwright E2E: administration on a self-hosted server', cmd: ['node', 'tests/self-hosted-admin.mjs'] },
    { name: 'Playwright E2E: leaving any server, from its menu and from Discover', cmd: ['node', 'tests/leave-server.mjs'] },
    { name: 'Playwright E2E: account deletion end to end', cmd: ['node', 'tests/delete-account.mjs'] },
    { name: 'Playwright E2E: agent pairing card stays pinned and anchored on load', cmd: ['node', 'tests/agent-pairing-ui.mjs'] },
    { name: 'Playwright E2E: the AI suppression comes once signed in, not with the first screen', cmd: ['node', 'tests/ai-files-later.mjs'] },
  )
}

// The calls (docs/calls.md), when a change touches them: what is built is what is tried, so both are built first.
if (!nativeOnly) {
  const diff = spawnSync('git', ['diff', '--name-only', 'origin/main'], { cwd: ROOT, encoding: 'utf8' })
  const touched = diff.status !== 0 || diff.stdout.split('\n').some((f) => CALL_FILES.test(f))
  if (elsewhere) { if (touched) console.log('ELSEWHERE calls') }
  else if (runE2e || touched) {
    const why = await cannotRun()
    if (passedAlready()) console.log('The browser tests of the calls already passed on this very code.')
    else if (why) console.log(`NOT RUN: the browser tests of the calls (${why}): bun tools/call-tests.ts`)
    else {
      const built = (name: string): boolean => steps.some((step) => step.name.startsWith(name))
      if (!built('Production Web build')) steps.push({ name: 'Production Web build', cmd: ['node', 'tools/build-web.mjs', 'web'] })
      if (!built('Production Server build') && !built('Server build')) steps.push({ name: 'Server build for the calls', cmd: ['bun', 'tools/build-server.ts'] })
      steps.push({ name: 'Calls: cuts, restarts, microphones, screens, between real browsers', cmd: ['bun', 'tools/call-tests.ts'] })
    }
  }
}

// Uploads through a real ClamAV, as production has it, when a change touches their path. No other test sets ROOFTOP_CLAMD.
if (!webOnly && !nativeOnly) {
  const diff = spawnSync('git', ['diff', '--name-only', 'origin/main'], { cwd: ROOT, encoding: 'utf8' })
  const touched = diff.status !== 0 || diff.stdout.split('\n').some((f) => /^(server\/files\/|server\/(place|home)\/files\.ts|tests\/upload-clamav|tools\/upload-smoke)/.test(f))
  if (full || touched) {
    const docker = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0
    if (docker) steps.push({ name: 'Uploads through a real ClamAV', cmd: ['npm', 'run', '-s', 'test:clamav'] })
    else console.log('NOT RUN: uploads through a real ClamAV (no Docker here): npm run test:clamav')
  }
}

// The desktop app is built for macOS, Windows and Linux after the push: a change to `clients/desktop/` or `shared/` that does not
// compile breaks that build for everyone. `cargo check` catches it in about a minute. A Linux machine without the
// libraries the full build needs (recent clang, PipeWire) checks the Windows target instead, in check-only mode.
const changedFilesSinceMain = (): string[] | null => {
  const diff = spawnSync('git', ['diff', '--name-only', 'origin/main'], { cwd: ROOT, encoding: 'utf8' })
  if (diff.status !== 0) return null
  const untracked = spawnSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
  return `${diff.stdout}\n${untracked.stdout ?? ''}`.split('\n').filter(Boolean)
}
const touchesNative = (): boolean => {
  const files = changedFilesSinceMain()
  if (files === null) return true
  return files.some((f) => f.startsWith('clients/desktop/') || (f.startsWith('shared/') && !f.startsWith('shared/changelog/') && f !== 'shared/notes.ts' && f !== 'shared/notes-lang.json'))
}
const touchesIos = (): boolean => {
  const files = changedFilesSinceMain()
  if (files === null) return true
  return files.some((f) => f.startsWith('clients/ios/') || f.startsWith('clients/desktop/crates/rooftop-crypto/'))
}
const touchesAndroid = (): boolean => {
  const files = changedFilesSinceMain()
  if (files === null) return true
  return files.some((f) => f.startsWith('clients/android/'))
}
if (elsewhere) {
  if (touchesNative()) console.log('ELSEWHERE native')
  if (touchesIos()) console.log('ELSEWHERE ios')
  if (touchesAndroid()) console.log('ELSEWHERE android')
}
else if (!runNative && !webOnly && !serverOnly && touchesNative()) {
  const targets = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' }).stdout ?? ''
  const crossWindows = process.platform === 'linux' && targets.includes('x86_64-pc-windows-gnu') && Boolean(Bun.which('x86_64-w64-mingw32-gcc')) // without its C compiler, this machine checks its own target
  steps.push({
    name: crossWindows ? 'Native desktop compiles (cargo check, Windows target from Linux)' : 'Native desktop compiles (cargo check)',
    cmd: crossWindows ? ['cargo', 'check', '--target', 'x86_64-pc-windows-gnu'] : ['cargo', 'check'],
    cwd: resolve(ROOT, 'clients/desktop'),
    env: crossWindows ? { DOCS_RS: '1', GPUI_RENDER_ALLOW_MISSING_DXBC: '1' } : {},
  })
}

// The web beside the desktop app, to the pixel (tests/iso.mjs), when either screen changed. It needs a Linux machine with
// Xvfb and ffmpeg, and a desktop app already built once here: the first build is long, the next ones are not.
const touchesScreens = (): boolean => {
  const diff = spawnSync('git', ['diff', '--name-only', 'origin/main'], { cwd: ROOT, encoding: 'utf8' })
  return diff.status !== 0 || diff.stdout.split('\n').some((f) => /^(clients\/web\/|clients\/desktop\/src\/ui\/|clients\/desktop\/crates\/rooftop-core\/src\/theme|shared\/design\/|tests\/iso)/.test(f))
}
if (!webOnly && !serverOnly && !nativeOnly && (full || touchesScreens())) {
  const canDraw = process.platform === 'linux' && Boolean(Bun.which('Xvfb') && Bun.which('ffmpeg'))
  if (canDraw && (full || existsSync(resolve(ROOT, 'clients/desktop/target/debug/rooftop-native')))) {
    steps.push({ name: 'Web beside the desktop app, to the pixel', cmd: ['npm', 'run', '-s', 'test:iso'] })
  } else console.log('NOT RUN: web beside the desktop app (needs Linux, Xvfb, ffmpeg and a built desktop app): npm run test:iso')
}

// The phones against their agreed photos (tests/phones.mjs), when a screen of theirs changed. Each needs its debug build,
// too long to make here at each push: with ROOFTOP_APK or ROOFTOP_APP set it runs, else this says what was not looked at.
for (const [phone, screens, build] of [['android', /^clients\/android\/app\/src\/main\/(java\/.*\/ui\/|res\/)/, 'ROOFTOP_APK'], ['ios', /^clients\/ios\/App\/RooftopApp\/Sources\/RooftopApp\/(Views|Theme|Resources)\//, 'ROOFTOP_APP']] as const) {
  if (webOnly || serverOnly || nativeOnly) break
  const changed = spawnSync('git', ['diff', '--name-only', 'origin/main'], { cwd: ROOT, encoding: 'utf8' }).stdout ?? ''
  if (!changed.split('\n').some((f) => screens.test(f))) continue
  if (process.env[build]) steps.push({ name: `The ${phone} app as in its agreed photos`, cmd: ['node', 'tests/phones.mjs', phone] })
  else console.log(`NOT RUN: a screen of the ${phone} app changed, look at it before it goes to its store: ${build}=<debug build> npm run test:phones -- ${phone}`)
}

if (runNative) {
  steps.push({
    name: 'Native Rust desktop unit & WebRTC audio lifecycle tests (cargo test)',
    cmd: ['cargo', 'test'],
    cwd: resolve(ROOT, 'clients/desktop'),
  })
}

const started = Date.now()
for (let i = 0; i < steps.length; i++) {
  const step = steps[i]!
  const t0 = Date.now()
  console.log(`\n==> [${i + 1}/${steps.length}] ${step.name}`)
  const res = spawnSync(step.cmd[0]!, step.cmd.slice(1), {
    cwd: step.cwd ?? ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...step.env },
  })
  const secs = ((Date.now() - t0) / 1000).toFixed(1)
  if (res.status !== 0) {
    console.error(`\nFAILED [${i + 1}/${steps.length}] ${step.name} (${secs}s, exit=${res.status ?? 'signal'})`)
    process.exit(res.status ?? 1)
  }
  console.log(`PASS [${i + 1}/${steps.length}] ${step.name} (${secs}s)`)
}

const totalSecs = ((Date.now() - started) / 1000).toFixed(1)
console.log(`\nALL ${steps.length} VERIFICATION STAGES PASSED in ${totalSecs}s.`)
