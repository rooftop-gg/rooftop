// The desktop app (clients/desktop/, Rust + GPUI) for end-to-end tests: a throwaway server and account service
// (tests/harness.mjs), the app on its own virtual screen (Xvfb, Vulkan on the processor through lavapipe,
// never a GPU), and Chromium without GPU in front. The app is read and clicked through its test door
// (`ROOFTOP_TEST_DRIVE`, clients/desktop/src/ui/test_drive.rs) and typed into through xdotool, on that screen only.
import { spawn, execFileSync } from 'node:child_process'
import { createConnection, createServer } from 'node:net'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startRooftop, until, wait } from './harness.mjs'
import { far, soundFor, startFar } from './desktop-far.mjs'
import { CODE } from './account-service.mjs'

const root = new URL('..', import.meta.url).pathname
const bin = process.env.ROOFTOP_NATIVE_BIN ?? join(process.env.CARGO_TARGET_DIR ?? join(root, 'clients/desktop', 'target'), 'debug', 'rooftop-native')

const hasBin = (name) => {
  try { execFileSync('which', [name], { stdio: 'ignore' }); return true } catch { return false }
}

/** A virtual screen of our own: Xvfb when installed, else headless cage + Xwayland at 1440x900. */
async function virtualScreen(work) {
  if (hasBin('Xvfb')) {
    const xvfb = spawn('Xvfb', ['-displayfd', '1', '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    xvfb.stdout.on('data', (d) => { out += d })
    const n = await until(async () => /^\d+\n/.test(out) && out.trim(), 10_000)
    if (!n) { xvfb.kill(); throw new Error('Xvfb did not start') }
    return { display: `:${n}`, stop: () => { try { xvfb.kill() } catch {} } }
  }
  if (hasBin('cage') && hasBin('Xwayland')) {
    const cageRun = join(work, 'cage-run')
    mkdirSync(cageRun, { recursive: true, mode: 0o700 })
    const dispFile = join(cageRun, 'xwayland.display')
    const childCmd = `wlr-randr --output HEADLESS-1 --custom-mode 1440x900 >/dev/null 2>&1 || true; Xwayland -geometry 1440x900 -nolisten tcp -displayfd 3 3>"$XW_DF" & XPID=$!; trap 'kill $XPID 2>/dev/null || true; exit 0' TERM INT; while [ ! -s "$XW_DF" ]; do sleep 0.05; done; printf "DISPLAY=:%s\\n" "$(cat "$XW_DF")"; wait $XPID`
    const cage = spawn('cage', ['-d', '--', 'sh', '-c', childCmd], {
      env: {
        PATH: process.env.PATH,
        HOME: work,
        XDG_RUNTIME_DIR: cageRun,
        XW_DF: dispFile,
        WLR_BACKENDS: 'headless',
        WLR_LIBINPUT_NO_DEVICES: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    cage.stdout.on('data', (d) => { out += d })
    cage.stderr.on('data', (d) => { err += d })
    const display = await until(async () => /^DISPLAY=(:\d+)/m.exec(out)?.[1] ?? null, 10_000)
    if (!display) { cage.kill('SIGKILL'); throw new Error(`headless cage did not start Xwayland\n${err.slice(-1500)}`) }
    return {
      display,
      stop: () => { try { cage.kill('SIGTERM') } catch {} },
    }
  }
  throw new Error('neither Xvfb nor cage+Xwayland is installed for virtualScreen')
}

/** One line of JSON asked through the door (a socket's path, or a port), one line back. */
function door(at) {
  const socket = createConnection(at)
  let buffer = ''
  const waiting = []
  socket.on('data', (d) => {
    buffer += d
    let i
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      waiting.shift()?.(JSON.parse(line))
    }
  })
  return {
    ready: new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) }),
    ask: (op) => new Promise((resolve) => { waiting.push(resolve); socket.write(`${JSON.stringify(op)}\n`) }),
    close: () => socket.destroy(),
  }
}

/** Every node of the screen-reader tree, flat, with its label and where it is drawn. */
const flatten = (tree) => Object.values(tree?.nodes ?? {}).map((n) => ({
  id: n.accesskit_id,
  role: n.aria?.role,
  label: n.aria?.label ?? '',
  value: n.aria?.value,
  element: /^Name\("(.*)"\)$/.exec(n.element_id ?? '')?.[1] ?? n.element_id ?? '',
  bounds: n.bounds,
}))

/** A card, by its own name or by its cross's (`ui/app/render/toasts.rs`, `ui/dm_dock.rs`). */
const CARD = /toast|^dm-dock-tip|^friend-voice-(x|join)-|^mic-switch-undo|^rejoin-voice|^call-take-back/

/** The app read and used through its door `d`; `keyboard` is how it is typed into. */
function hands(d, keyboard) {
  const nodes = async () => flatten(await d.ask({ op: 'tree' }))
  const desk = {
    ask: (op) => d.ask(op),
    state: () => d.ask({ op: 'state' }),
    nodes,
    /** The first node that passes `match`: `{ id }` is its element id, a string a part of its label, a RegExp tests its label. */
    async find(match, ms = 15_000) {
      const ok = (n) => (match?.id ? n.element === match.id : typeof match === 'string' ? n.label.includes(match) : typeof match === 'function' ? match(n) : match.test(n.label))
      return until(async () => (await nodes()).find(ok), ms)
    },
    /** A click as a screen reader asks it: the app synthesizes the pointer click at the node's place. */
    async click(match, ms) {
      const node = await desk.find(match, ms)
      if (!node) throw new Error(`nothing to click for ${match}`)
      await d.ask({ op: 'click', node: node.id })
      await wait(150)
      return node
    },
    /** Letters and keys, as a keyboard types them, into the app's window on its own screen. */
    ...keyboard,
    async until(fn, ms = 20_000) { return until(async () => fn(await desk.state()), ms) },
    /** The cards that come and go in the corner, and a bubble's first line, are no longer on screen (`cardsGone` for a page). */
    cardsGone: () => until(async () => !(await nodes()).some((n) => CARD.test(n.element)), 20_000),
    /** Signs in through the door of the app, as a person does: email, the code, a name. */
    async signIn(name) {
      await desk.click({ id: 'door-email' }, 60_000)
      await desk.type(`${name.toLowerCase()}@example.com`)
      await desk.key('Return')
      await desk.click({ id: 'door-otp' })
      await desk.type(CODE)
      await desk.key('Return')
      const step = await until(async () => ((await desk.state()).me ? 'in' : (await nodes()).some((n) => n.element === 'door-pseudo') ? 'pseudo' : null), 30_000)
      if (step === 'pseudo') {
        await desk.click({ id: 'door-pseudo' })
        await desk.type(name)
        await desk.key('Return')
      }
      if (!(await desk.until((s) => s.view !== 'door' && s.me, 30_000))) throw new Error(`${name} did not get in on the desktop app`)
    },
  }
  return desk
}

/** What the app says, with the second it says it at, without the media library's thousand lines a minute. */
const journal = () => {
  const [lines, from] = [[], Date.now()]
  let carry = ''
  return {
    push: (said) => {
      const got = (carry + said).split('\n')
      carry = got.pop() ?? ''
      for (const line of got) if (line && !/WARN:libwebrtc/.test(line)) lines.push(`${((Date.now() - from) / 1000).toFixed(2)} ${line}`)
      if (lines.length > 5000) lines.splice(0, 1000)
    },
    join: () => [...lines, carry].join('\n'),
  }
}

/** The same app on the Windows PC or the Mac named by ROOFTOP_DESKTOP_AT (tests/desktop-far.mjs), typed into through its door. */
async function startDesktopFar(opts) {
  const rooftop = await startRooftop({ ...opts, apart: soundFor() })
  const at = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
  const log = journal()
  const app = await startFar({
    bin: process.env.ROOFTOP_NATIVE_BIN,
    args: ['--ephemeral', ...(opts.desktopArgs ?? [])],
    env: { ROOFTOP_HUB: `http://127.0.0.1:${rooftop.port}`, ROOFTOP_FRONT: rooftop.front, ROOFTOP_ACCOUNT: rooftop.accounts.url, ROOFTOP_UPDATES: 'http://127.0.0.1:9', ROOFTOP_SKIP_STARTUP_UPDATE: '1', ROOFTOP_TEST_DRIVE: `tcp:${at}`, RUST_BACKTRACE: '1', ...(opts.desktopEnv ?? {}) },
    ports: [...new Set([rooftop.port, Number(new URL(rooftop.accounts.url).port)])],
    door: at,
    log: (said) => log.push(said),
  })
  // The line to it opens before the app does: the door is there once it answers.
  let d
  const opened = await until(async () => {
    d = door(at)
    const said = await Promise.race([d.ready.then(() => d.ask({ op: 'state' })), wait(3000)]).catch(() => null)
    if (!said) d.close()
    return said
  }, 90_000)
  const close = async () => { d?.close(); await app.stop(); await rooftop.close() }
  if (!opened) { await close(); throw new Error(`the desktop app did not open its test door\n${log.join().slice(-4000)}`) }
  const desk = Object.assign(hands(d, {
    type: (text) => d.ask({ op: 'type', text }),
    key: async (...keys) => { for (const key of keys) await d.ask({ op: 'key', key: key === 'Return' ? 'enter' : key.toLowerCase().replaceAll('+', '-') }) },
  }), { log: () => log.join() })
  return { ...rooftop, desk, close }
}

export async function startDesktop(opts = {}) {
  if (far) return startDesktopFar(opts)
  if (!existsSync(bin)) throw new Error(`no desktop app at ${bin}: build it (cargo build -p rooftop-native) or set ROOFTOP_NATIVE_BIN`)
  const rooftop = await startRooftop(opts)
  const screen = await virtualScreen(rooftop.work)
  const { display } = screen
  const home = join(rooftop.work, 'desktop-home')
  const run = join(rooftop.work, 'desktop-run')
  mkdirSync(home, { recursive: true })
  mkdirSync(run, { recursive: true, mode: 0o700 })
  // No sound device of the machine: ALSA's default is a null one, and no PipeWire or Pulse is reachable.
  writeFileSync(join(home, '.asoundrc'), 'pcm.!default { type null }\nctl.!default { type hw card 0 }\n')
  const sock = join(run, 'drive.sock')
  const log = journal()
  const e2eeLog = []
  // Only what the app needs: no Wayland, no session bus, no real screen, no real home.
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    XDG_RUNTIME_DIR: run,
    TMPDIR: run,
    DISPLAY: display,
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nonexistent',
    ...(existsSync('/usr/share/vulkan/icd.d/lvp_icd.json') ? {
      VK_ICD_FILENAMES: '/usr/share/vulkan/icd.d/lvp_icd.json',
      LIBGL_ALWAYS_SOFTWARE: '1',
    } : {}),
    ROOFTOP_HUB: `http://127.0.0.1:${rooftop.port}`,
    ROOFTOP_FRONT: rooftop.front,
    ROOFTOP_ACCOUNT: rooftop.accounts.url,
    ROOFTOP_UPDATES: 'http://127.0.0.1:9',
    ROOFTOP_SKIP_STARTUP_UPDATE: '1',
    ROOFTOP_TEST_DRIVE: sock,
    RUST_BACKTRACE: '1',
    ...(opts.desktopEnv ?? {}),
  }
  // The machine's microphones, speakers and cameras are out of its reach: in a namespace of its own, /dev/snd is an
  // empty folder and every /dev/video* is /dev/null (it would otherwise listen to a real microphone to suggest it).
  const empty = join(rooftop.work, 'no-devices')
  mkdirSync(empty, { recursive: true })
  const hide = [`mount --bind ${empty} /dev/snd`, ...readdirSync('/dev').filter((f) => /^video\d+$/.test(f)).map((f) => `mount --bind /dev/null /dev/${f}`)].join(' && ')
  const app = spawn('unshare', ['--user', '--map-root-user', '--mount', 'sh', '-c', `${hide} && exec "$0" "$@"`, bin, '--ephemeral', ...(opts.desktopArgs ?? [])], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of [app.stdout, app.stderr]) {
    let carry = ''
    s.on('data', (d) => {
      const chunk = String(d)
      log.push(chunk)
      const lines = (carry + chunk).split('\n')
      carry = lines.pop() ?? ''
      for (const line of lines) {
        if (line.includes('voice e2ee') || line.includes('DecryptionFailed') || line.includes('remote audio first frame')) {
          e2eeLog.push(line)
        }
      }
    })
    s.on('end', () => {
      if (carry && (carry.includes('voice e2ee') || carry.includes('DecryptionFailed') || carry.includes('remote audio first frame'))) {
        e2eeLog.push(carry)
      }
      carry = ''
    })
  }
  let exited = null
  app.on('exit', (code, signal) => { exited = { code, signal } })
  if (!(await until(async () => existsSync(sock) || exited, 120_000)) || exited) throw new Error(`the desktop app did not open its test door ${JSON.stringify(exited)}\n${log.join().slice(-4000)}`)
  const d = door(sock)
  await d.ready

  const hasXdotool = hasBin('xdotool')
  const xdo = (...args) => execFileSync('xdotool', args, { env: { PATH: process.env.PATH, DISPLAY: display }, encoding: 'utf8' })
  const desk = Object.assign(hands(d, hasXdotool ? {
    type(text) { xdo('type', '--delay', '20', text) },
    key(...keys) { xdo('key', ...keys) },
  } : {
    type: (text) => d.ask({ op: 'type', text }),
    key: async (...keys) => {
      for (const key of keys) {
        const mapped = key === 'Return' ? 'enter' : key === 'BackSpace' ? 'backspace' : key === 'Escape' ? 'escape' : key.toLowerCase().replaceAll('+', '-')
        await d.ask({ op: 'key', key: mapped })
      }
    },
  }), {
    display,
    log: () => log.join(),
    e2eeLog: () => e2eeLog.join('\n'),
    /** A picture of the virtual screen (never the real one). */
    shot(file) { execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', '1440x900', '-i', display, '-frames:v', '1', file], { env: { PATH: process.env.PATH } }) },
    /** The virtual screen as raw RGB, 3 bytes a pixel, 1440 × 900. */
    pixels() { return execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'x11grab', '-video_size', '1440x900', '-i', display, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { env: { PATH: process.env.PATH }, maxBuffer: 1 << 24 }) },
  })
  async function close() {
    d.close()
    app.kill()
    await until(async () => exited, 5000)
    if (!exited) app.kill('SIGKILL')
    screen.stop()
    await rooftop.close()
  }
  return { ...rooftop, desk, close }
}
