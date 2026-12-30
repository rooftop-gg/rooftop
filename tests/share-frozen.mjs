// « The screen no longer goes out » is reported once, when it is true: not for a share nobody watches (the media library
// pauses it by itself), but for one that is watched and gives no more pictures.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const viewport = { width: 1280, height: 800 }

const r = await startRooftop()
/** Someone whose screen is a picture that moves until `freeze()`, and what the app reports of it. */
async function person(name) {
  const reports = []
  const one = await r.person(name, viewport, { context: async (context) => {
    await context.route('**/api/report', (route) => { reports.push(JSON.parse(route.request().postData()).message); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }) })
    await context.addInitScript(() => {
      const links = [], Real = window.RTCPeerConnection
      window.RTCPeerConnection = class extends Real { constructor(...all) { super(...all); links.push(this) } }
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }), paint = canvas.getContext('2d')
        // Noise: more than the connection takes at first, so the pictures are limited by it.
        const moves = setInterval(() => { for (let i = 0; i < 400; i += 1) { paint.fillStyle = `hsl(${Math.random() * 360} 80% 50%)`; paint.fillRect(Math.random() * 1920, Math.random() * 1080, 90, 60) } }, 40)
        window.freeze = () => clearInterval(moves)
        return canvas.captureStream(25)
      }
      window.sending = async () => {
        const sender = links.flatMap((link) => link.getSenders()).find((one) => one.track?.kind === 'video')
        const out = [...(await sender?.getStats() ?? new Map()).values()].filter((one) => one.type === 'outbound-rtp')
        return { frames: out.reduce((sum, one) => sum + one.framesEncoded, 0), limit: out.map((one) => one.qualityLimitationReason).find((one) => one !== 'none') ?? 'none', asked: !!sender?.getParameters().encodings.some((one) => one.active) }
      }
    })
  } })
  return { ...one, frozen: () => reports.filter((one) => one.startsWith('stream_tx_freeze')), sending: () => one.page.evaluate(() => window.sending()) }
}
const watch = (one, id) => until(() => one.page.evaluate((who) => { const button = document.querySelector(`[data-watch="${who}"]`); button?.click(); return !!button }, id), 8000)
const placeId = (one) => one.page.evaluate(() => window.__rooftop.net.me)

try {
  const [ana, bob, cleo] = await Promise.all(['Ana', 'Bob', 'Cleo'].map(person))
  for (const one of [ana, bob, cleo]) { await r.talk(one); await until(() => one.page.evaluate(() => window.__rooftop.voice.mediaLive)) }
  await Promise.all([ana, cleo].map((one) => one.page.evaluate(() => window.__rooftop.voice.share())))
  const start = Date.now()

  // Bob watches Cleo, whose picture then stops; nobody watches Ana.
  await watch(bob, await placeId(cleo))
  await until(async () => (await cleo.sending()).limit !== 'none' && (await cleo.sending()).frames > 30, 10_000)
  await cleo.page.evaluate(() => window.freeze())
  check('watched, and no more pictures: reported', !!(await until(() => Promise.resolve(cleo.frozen().length), 28_000)), `${cleo.frozen()[0]} ${JSON.stringify(await cleo.sending())}`)
  check('with what helps to understand it', /limit (bandwidth|cpu|other), (1_99|100\+) sent before, watched by 1, layers \d\/\d, captured .*, network (lt100k|lt1m|1m\+)/.test(cleo.frozen()[0] ?? ''))

  await wait(Math.max(0, 32_000 - (Date.now() - start)))
  const alone = await ana.sending()
  check('watched by nobody, the share is paused', !alone.asked && alone.frames > 0, JSON.stringify(alone))
  check('and nothing is reported', !ana.frozen().length, ana.frozen().join(' | '))
  await watch(bob, await placeId(ana))
  check('someone comes: the pictures go out again', !!(await until(async () => (await ana.sending()).frames > alone.frames + 10, 8000)), JSON.stringify(await ana.sending()))
  const errors = [ana, bob, cleo].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
