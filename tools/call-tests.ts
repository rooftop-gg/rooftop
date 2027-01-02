#!/usr/bin/env bun
/**
 * Every browser test of the calls, two at a time, on throwaway servers (docs/calls.md says what each one keeps away).
 *
 *   bun tools/call-tests.ts                 all of them, on the web and server already built in dist/
 *   bun tools/call-tests.ts mic-cut stream  only these
 *
 * One that fails is played once more alone: a machine busy elsewhere may miss a deadline. Failing twice, it fails.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
/** No more: at three and at four, on 8 cores with nothing beside, a voice went silent 4 s where 1 s is allowed (2026-12-26). */
const AT_ONCE = 2
const LONGEST_MS = 240_000

/** The longest first: two lanes end together. */
export const CALL_TESTS: readonly string[] = [
  'call-survives-cut', 'desktop-call', 'desktop-share', 'call-survives-restart', 'share-frozen', 'call-part-lost', 'voice-handshake-timeout', 'share-black', 'join-while-away', 'voice-activity', 'quiet-voice',
  'dm-e2ee-interop', 'call-kept-elsewhere', 'voice-lost', 'mic-cut', 'mic-unplugged', 'voice-e2ee-interop', 'voice-crypto-reload', 'key-wrong', 'call-forgotten', 'no-loudspeaker', 'clock-off', 'quiet-update', 'gate', 'gate-talks', 'stream',
]

/** Those between the web and the desktop app: skipped, and said so, where it is not built (`cargo build -p rooftop-native`). */
const WITH_DESKTOP = ['desktop-call', 'desktop-share', 'dm-e2ee-interop', 'voice-e2ee-interop']
const DESKTOP = process.env.ROOFTOP_NATIVE_BIN ?? join(ROOT, 'clients/desktop', 'target', 'debug', process.platform === 'win32' ? 'rooftop-native.exe' : 'rooftop-native')

/** What a change must touch for these tests to be worth their minutes. */
export const CALL_FILES = /^(clients\/web\/runtime\/(voice|crypto)\/|clients\/web\/runtime\/(net|home|comeback)\.ts|package-lock\.json|server\/calls\/|server\/place\/messages\/voice|server\/home\/call|server\/gate\/|shared\/mls|clients\/desktop\/crates\/rooftop-(crypto|rtc|net)\/|clients\/desktop\/patches\/(livekit|webrtc-sys)|clients\/desktop\/src\/ui\/app\/window\.rs|tests\/(calls|harness|gate|desktop|desktop-call|desktop-share|key-wrong|call-forgotten|no-loudspeaker|clock-off)\.mjs|tools\/call-tests\.ts)/

/** Why they cannot run on this machine, if they cannot. */
export async function cannotRun(): Promise<string | null> {
  const media = process.env.ROOFTOP_MEDIA_BIN ?? join(ROOT, 'node_modules', '.cache', 'rooftop-media', `${process.platform}-${process.arch}`, 'livekit-server')
  if (!existsSync(media) && !Bun.which('livekit-server')) return 'no media server here'
  const { chromium } = await import('playwright')
  try { await (await chromium.launch()).close(); return null } catch { return 'no test browser here (npx playwright install chromium)' }
}

const LOGS = join(ROOT, 'dist', 'tmp', 'call-tests')
const PASSED = join(LOGS, 'passed')

/** What these tests try, as it is in the folder now, committed or not. */
function tried(): string | null {
  const git = (args: string[], index?: string) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, ...(index ? { GIT_INDEX_FILE: index } : {}) } })
  const held = git(['rev-parse', '--path-format=absolute', '--git-path', 'index']).stdout.trim()
  if (!held) return null
  mkdirSync(LOGS, { recursive: true })
  const index = join(LOGS, `index-${process.pid}`)
  try {
    copyFileSync(held, index)
    if (git(['add', '-A'], index).status !== 0) return null
    const files = git(['ls-files', '-s', '--', 'src', 'server', 'shared', 'resources', 'tests', 'tools', 'package-lock.json', 'vite.config.ts', 'clients/desktop/crates', 'clients/desktop/patches/livekit', 'clients/desktop/patches/webrtc-sys', 'clients/desktop/src', 'clients/desktop/Cargo.lock'], index)
    return files.status === 0 && files.stdout ? createHash('sha256').update(files.stdout).digest('hex') : null
  } finally { rmSync(index, { force: true }) }
}

/** All of them passed on this very code: `npm run verify`, then the push, which must not outlast its connection. */
export function passedAlready(): boolean {
  const now = tried()
  return !!now && existsSync(PASSED) && readFileSync(PASSED, 'utf8') === now
}

function play(name: string): Promise<{ ok: boolean; secs: number; said: string }> {
  const t0 = Date.now()
  return new Promise((done) => {
    const child = spawn('node', [`tests/${name}.mjs`], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let said = ''
    child.stdout.on('data', (part) => { said += part })
    child.stderr.on('data', (part) => { said += part })
    const late = setTimeout(() => { said += `\nFAIL still running after ${LONGEST_MS / 1000} s\n`; child.kill('SIGKILL') }, LONGEST_MS)
    child.on('close', (code) => {
      clearTimeout(late)
      writeFileSync(join(LOGS, `${name}.log`), said)
      done({ ok: code === 0, secs: Math.round((Date.now() - t0) / 1000), said })
    })
  })
}

const failedAt = (said: string): string => said.split('\n').filter((line) => /^FAIL|Error/.test(line)).slice(0, 12).join('\n')

if (import.meta.main) {
  const asked = process.argv.slice(2)
  const why = await cannotRun()
  if (why) { console.error(`NOT RUN: the browser tests of the calls: ${why}`); process.exit(1) }
  mkdirSync(LOGS, { recursive: true })
  const code = asked.length ? null : tried()
  const skipped = existsSync(DESKTOP) ? [] : WITH_DESKTOP
  const left = (asked.length ? asked : CALL_TESTS).filter((name) => !skipped.includes(name))
  // The app of this very code: one built last week would pass, or fail, for another.
  if (!skipped.length && !process.env.ROOFTOP_NATIVE_BIN && left.some((name) => WITH_DESKTOP.includes(name))) {
    const built = spawnSync('cargo', ['build', '-p', 'rooftop-native'], { cwd: join(ROOT, 'clients/desktop'), encoding: 'utf8', maxBuffer: 1 << 28 })
    if (built.status !== 0) { console.error(`NOT RUN: the desktop app does not build\n${(built.stderr ?? '').slice(-3000)}`); process.exit(1) }
  }
  if (skipped.length) console.log(`NOT RUN: ${skipped.join(', ')}: no desktop app at ${DESKTOP}`)
  const again: string[] = []
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let name = left.shift(); name; name = left.shift()) {
      const { ok, secs, said } = await play(name)
      console.log(`${ok ? 'PASS' : 'once more'} ${name} (${secs}s)`)
      if (ok) continue
      again.push(name)
      // What it said is wanted most when it passes the second time.
      copyFileSync(join(LOGS, `${name}.log`), join(LOGS, `${name}.failed-once.log`))
      console.log(failedAt(said))
    }
  }))
  let failed = 0
  for (const name of again) {
    const { ok, secs, said } = await play(name)
    console.log(`${ok ? 'PASS the second time' : 'FAILED twice'} ${name} (${secs}s)`)
    if (ok) continue
    failed += 1
    console.log(failedAt(said))
  }
  if (failed) { console.error(`${failed} test(s) of the calls failed; what they said: ${LOGS}`); process.exit(1) }
  if (code && code === tried()) writeFileSync(PASSED, code)
}
