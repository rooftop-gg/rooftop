// The parts of the app a call needs (the media library, the AI noise suppression) are loaded apart, after the first screen.
// The network loses them: the call gets its sound all the same, with nothing to reload and nothing to press.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const viewport = { width: 1280, height: 800 }
const PARTS = /assets\/(livekit-client|deepfilternet|df_bg|DeepFilterNet3)[^/]*\.js/

const r = await startRooftop()
/** Someone whose network refuses these parts while `lost()` says so. */
async function person(name, lost) {
  const refused = new Set()
  let asked = 0
  const one = await r.person(name, viewport, { context: async (context) => {
    // `cut(true)`: the connection to the server drops too, and does not open again before `cut(false)`.
    await context.addInitScript(() => {
      const sockets = [], Real = window.WebSocket
      let down = false
      window.WebSocket = class extends Real { constructor(address, ...more) { super(down ? 'ws://127.0.0.1:9' : address, ...more); sockets.push(this) } }
      window.cut = (now) => { down = now; if (now) for (const one of sockets.splice(0)) one.close() }
    })
    await context.route(PARTS, (route) => {
      const part = PARTS.exec(route.request().url())[1]
      if (part === 'livekit-client') asked += 1
      if (!lost(part, refused)) return route.continue()
      refused.add(part)
      return route.abort()
    })
  } })
  return { ...one, refused, asked: () => asked, live: () => one.page.evaluate(() => window.__rooftop.voice.mediaLive) }
}
const hears = (one, other) => one.page.evaluate((id) => window.__rooftop.voice.speaking(id), other)
const placeId = (one) => one.page.evaluate(() => window.__rooftop.net.me)
/** The gate open and the AI off, which takes the made-up microphone's beep for noise. */
const open = (one) => one.page.evaluate(() => window.__rooftop.voice.setSettings({ noise: 'off', autoSensitivity: false, gate: -100 }))

try {
  const ana = await person('Ana', () => false)
  await r.talk(ana)
  check('a call as usual has its sound', !!(await until(ana.live, 10_000)))
  check('its media library asked once', ana.asked() === 1, String(ana.asked()))

  // Each part lost once, as when the network blinks.
  const bob = await person('Bob', (part, refused) => !refused.has(part))
  await until(() => Promise.resolve(bob.refused.size >= 2), 8000)
  await r.talk(bob)
  check('lost once, the call has its sound', !!(await until(bob.live, 10_000)), [...bob.refused].join(' '))
  const sent = await until(() => bob.page.evaluate(() => { const one = window.__rooftop.voice.recordingSources().localMic?.label; return one === 'MediaStreamAudioDestinationNode' && one }), 8000)
  check('through the AI noise suppression, lost once too', !!sent, `${sent} ${await bob.page.evaluate(() => window.__rooftop.voice.noiseTrouble)}`)
  const bobId = await placeId(bob)
  await open(bob)
  check('and the other one hears', !!(await until(() => hears(ana, bobId), 10_000)))

  // Gone for several seconds, while the rest of the connection holds.
  let down = true
  const cleo = await person('Cleo', () => down)
  await r.talk(cleo)
  await wait(5000)
  check('lost for five seconds: in the room, held, without sound', !(await cleo.live()) && await cleo.page.evaluate(() => !!window.__rooftop.voice.channel && window.__rooftop.voice.mediaState === 'reconnecting'), await cleo.page.evaluate(() => window.__rooftop.voice.mediaState))
  down = false
  check('back, the sound comes by itself', !!(await until(cleo.live, 10_000)), `asked ${cleo.asked()} times`)
  const cleoId = await placeId(cleo)
  await open(cleo)
  check('and the others hear', !!(await until(() => hears(ana, cleoId), 10_000)))

  // The whole connection goes with it: the try falls in the middle of the cut.
  down = true
  const eve = await person('Eve', () => down)
  await r.talk(eve)
  await wait(600)
  await eve.page.evaluate(() => window.cut(true))
  await wait(4000)
  down = false
  await eve.page.evaluate(() => window.cut(false))
  check('the connection lost too, then back: the sound comes by itself', !!(await until(eve.live, 25_000)), `asked ${eve.asked()} times`)

  // Left while it was missing and in again at once: one try at a time. Left for good: nothing brings the call back.
  down = true
  const dan = await person('Dan', () => down)
  for (let i = 0; i < 4; i += 1) { await r.talk(dan); await wait(250); await dan.page.evaluate(() => window.__rooftop.voice.leave()) }
  await r.talk(dan)
  await wait(3000)
  const before = dan.asked()
  await wait(5000)
  check('in and out five times, the tries do not pile up', dan.asked() - before <= 3, `${dan.asked() - before} in 5 s`)
  await dan.page.evaluate(() => window.__rooftop.voice.leave())
  down = false
  await wait(4000)
  check('left meanwhile, one stays out', await dan.page.evaluate(() => !window.__rooftop.voice.channel && !window.__rooftop.voice.mediaLive))
  const errors = [ana, bob, cleo, eve, dan].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
