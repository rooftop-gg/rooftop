// The desktop app shares its screen, by the share window as anyone does, and turns the sharing off: the web sees the
// picture soon, whatever the graphics card answers. One that announces an encoder and refuses to open it (none left, a
// chip without one, a driver too old) must cost nobody a black screen.
// With an NVIDIA card and ffmpeg, the test takes the card's encoders for itself, then shares; elsewhere it shares once.
import { execFileSync, spawn } from 'node:child_process'
import { until, wait } from './harness.mjs'
import { startDesktop } from './desktop.mjs'
import { caller, checks, enter } from './calls.mjs'

const { check, finish } = checks()
const r = await startDesktop({ apart: true, desktopArgs: ['--test-tone'] })
const { desk } = r

/** A small video encoded on the card for as long as it lives: one encoder less for the others. */
const encoder = () => spawn('ffmpeg', ['-nostdin', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=256x256:rate=5', '-c:v', 'h264_nvenc', '-f', 'null', '-'], { stdio: 'ignore' })
/** A card and an ffmpeg to take its encoders with. */
const hasNvidia = () => { try { execFileSync('nvidia-smi', { stdio: 'ignore' }); execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } }
/** Takes encoders until the card refuses one more, then gives `left` back. None: no such card here. */
async function takeEncoders(left) {
  const held = []
  if (!hasNvidia()) return held
  for (let refused = false; !refused && held.length < 40;) {
    const one = encoder()
    refused = await Promise.race([new Promise((done) => { one.on('exit', () => done(true)); one.on('error', () => done(true)) }), wait(1200).then(() => false)])
    if (!refused) held.push(one)
  }
  for (const one of held.splice(0, left)) one.kill()
  await wait(500)
  return held
}

try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const nina = await caller(r, 'Nina', { context: (context) => context.addInitScript(() => {
    const Line = window.RTCPeerConnection
    window.lines = []
    window.RTCPeerConnection = class extends Line { constructor(...args) { super(...args); window.lines.push(this) } }
  }) })
  await desk.click({ id: 'rail-space-hub' })
  await enter(r, nina)
  const room = await nina.page.evaluate(() => window.__rooftop.voice.channel)
  if (!await desk.until((s) => s.channels.some((c) => c.id === room))) throw new Error('the room is not on the desktop')
  await desk.click({ id: `room-row-${room}` })
  const me = await desk.until((s) => s.voice === room && s.me)
  await desk.until((s) => s.voice_e2ee?.status === 'active')

  /** The picture Nina has of the desktop, that of an earlier share left out: how many images she decoded, and their size. */
  const seen = (old = []) => nina.page.evaluate(async (old) => {
    const best = { width: 0, height: 0, frames: 0, all: [] }
    for (const line of window.lines) {
      if (line.connectionState !== 'connected') continue
      for (const one of (await line.getStats()).values()) if (one.type === 'inbound-rtp' && one.kind === 'video') {
        best.all.push(one.ssrc)
        if (!old.includes(one.ssrc) && one.framesDecoded > best.frames) Object.assign(best, { width: one.frameWidth, height: one.frameHeight, frames: one.framesDecoded })
      }
    }
    return best
  }, old)
  const share = async (what, most) => {
    const before = desk.log().length, { all: old } = await seen()
    await desk.click({ id: 'udock-share' })
    await desk.click({ id: 'pick-q-1080' })
    await desk.click({ id: 'pick-fps-60' })
    await desk.click({ id: 'pick-go' })
    const since = Date.now()
    if (!await until(() => nina.page.evaluate((who) => { const button = document.querySelector(`[data-watch="${who}"]`); button?.click(); return !!button }, me), 15_000)) throw new Error('nobody is told of the share')
    const first = await until(async () => { const now = await seen(old); return now.frames > 0 && now }, 20_000)
    const took = Date.now() - since
    const said = desk.log().slice(before)
    const how = [...said.matchAll(/hardware encoders "\w+" (?:open|refused) in \d+ ms|livekit screen published sid=\S+ (codec=\S+ backend=\S+)|livekit screen watchdog[^\n]*/g)].map((one) => one[1] ?? one[0]).join(', ')
    check(`${what}: the picture is there soon`, !!first && took < most, `${first ? `${(took / 1000).toFixed(1)} s, ${first.width}x${first.height}` : 'black'}; ${how}`)
    check(`${what}: nobody saw it start again on another encoder`, !said.includes('livekit screen watchdog'))
    await desk.click({ id: 'udock-share' })
    await until(() => nina.page.evaluate((who) => !document.querySelector(`[data-watch="${who}"], #screenview .tile[data-id="${who}"]`), me), 10_000)
    await wait(1000)
    return how
  }

  await share('a share as usual', 5000)
  // Built without NVIDIA's headers, the app never asks the card: say so, rather than that it refused.
  const blind = hasNvidia() && /hardware video encoders: .*hw_h264=false/.test(desk.log())
  if (blind) check('the app sees the encoders of this NVIDIA card', false, 'most likely built without cuda.h: see Requirements in clients/desktop/README.md')
  for (const left of blind ? [] : [1, 0]) {
    const held = await takeEncoders(left)
    if (!held.length) { console.log('no NVIDIA card here: only the share as usual was tried'); break }
    try {
      // The card's last answer is good for 20 s.
      await wait(21_000)
      const how = await share(left ? 'one encoder left on the graphics card' : 'none left', 5000)
      check(left ? 'it takes that one' : 'the processor does it', how.includes(`backend=${left ? 'Hardware' : 'Software'}`), how)
    } finally { for (const one of held) one.kill() }
  }
} catch (error) { check('ran to the end', false, `${error.stack}\n${desk.log().slice(-3000)}`) } finally { await r.close() }
finish()
