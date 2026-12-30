// A screen watched whose pictures do not come: « connecting » stays over it, it is asked again three times at most, never
// while the page is hidden; once it has played, a still one is left alone and never covered, and one whose pictures stop
// while its data comes is asked again.
import { startRooftop, until, wait } from './harness.mjs'

const failures = []
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`); if (!ok) failures.push(name) }
const viewport = { width: 1280, height: 800 }

const r = await startRooftop()
const reports = []
const person = (name) => r.person(name, viewport, { context: async (context) => {
  await context.route('**/api/report', (route) => { reports.push(JSON.parse(route.request().postData()).message); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }) })
  await context.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 }), paint = canvas.getContext('2d')
      let n = 0
      const moves = setInterval(() => { paint.fillStyle = `hsl(${(n += 7) % 360} 80% 50%)`; paint.fillRect(0, 0, 1280, 720) }, 40)
      window.freeze = () => clearInterval(moves)
      return canvas.captureStream(25)
    }
    // Blind: what arrives is never decoded, as with a key that is missing.
    window.blind = false
    // Stuck: it gave pictures, its data still comes, and none is decoded any more.
    window.stuck = false
    const stats = RTCRtpReceiver.prototype.getStats
    RTCRtpReceiver.prototype.getStats = async function () {
      const all = await stats.call(this)
      return window.blind || window.stuck ? new Map([...all].map(([id, one]) => [id, one.type === 'inbound-rtp' ? { ...one, framesDecoded: window.blind ? 0 : 40 } : one])) : all
    }
    const width = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth')
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get() { return window.blind ? 0 : width.get.call(this) } })
    window.away = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.away })
    window.setAway = (away) => { window.away = away; document.dispatchEvent(new Event('visibilitychange')) }
    // Each time a screen arrives, its picture is a new one.
    window.arrivals = (id) => { const video = window.__rooftop.voice.screens.get(id); if (video && video !== window.lastVideo) { window.lastVideo = video; window.arrived = (window.arrived ?? 0) + 1 } return window.arrived ?? 0 }
  })
} })
const watch = (one, id) => until(() => one.page.evaluate((who) => { const button = document.querySelector(`[data-watch="${who}"]`); button?.click(); return !!button }, id), 8000)
const covered = (one, id) => one.page.evaluate((who) => { const coming = document.querySelector(`#screenview .tile[data-id="${who}"] .coming`); return coming ? !coming.hidden : null }, id)
/** How many pictures arrived in so long, looked at often enough to miss none. */
const arrivalsIn = async (one, id, ms) => { const end = Date.now() + ms; let n = 0; while (Date.now() < end) { n = await one.page.evaluate((who) => window.arrivals(who), id); await wait(100) } return n }

try {
  const [ana, bob] = await Promise.all(['Ana', 'Bob'].map(person))
  for (const one of [ana, bob]) { await r.talk(one); await until(() => one.page.evaluate(() => window.__rooftop.voice.mediaLive)) }
  const anaId = await ana.page.evaluate(() => window.__rooftop.net.me)
  await bob.page.evaluate(() => { window.blind = true })
  await ana.page.evaluate(() => window.__rooftop.voice.share())
  await watch(bob, anaId)
  await until(() => bob.page.evaluate((id) => window.arrivals(id), anaId))
  check('no picture yet: « connecting » covers it', (await covered(bob, anaId)) === true)

  await bob.page.evaluate(() => window.setAway(true))
  check('page hidden: not asked again', (await arrivalsIn(bob, anaId, 12_000)) === 1)
  await bob.page.evaluate(() => window.setAway(false))
  const asked = await arrivalsIn(bob, anaId, 32_000)
  check('page back: asked again three times, no more', asked === 4, `${asked} arrivals`)
  check('still covered', (await covered(bob, anaId)) === true)
  const black = reports.filter((one) => one.startsWith('stream_rx_black'))
  check('reported with what helps', /never started, data 4k\+, frames \S+, .*key trouble \S+, asked again [1-3]\b/.test(black[0] ?? ''), black.join(' | '))

  await bob.page.evaluate(() => { window.blind = false; window.__rooftop.voice.watch([]) })
  await until(() => bob.page.evaluate((id) => !window.__rooftop.voice.screens.has(id), anaId), 5000)
  check('watched again, its first picture uncovers it by itself', !!(await until(async () => (await covered(bob, anaId)) === false)))
  const played = await arrivalsIn(bob, anaId, 6000)
  await bob.page.evaluate(() => { window.stuck = true })
  const again = await arrivalsIn(bob, anaId, 19_000)
  await bob.page.evaluate(() => { window.stuck = false })
  check('it played and its pictures stop while its data comes: asked again once', again === played + 1, `${played} → ${again}`)
  check('and it plays', !!(await until(async () => (await covered(bob, anaId)) === false, 8000)))
  const before = await bob.page.evaluate((id) => window.arrivals(id), anaId)
  await ana.page.evaluate(() => window.freeze())
  await wait(3000)
  await bob.page.evaluate(() => { window.uncovered = true; new MutationObserver(() => { const c = document.querySelector('#screenview .coming'); if (c && !c.hidden) window.uncovered = false }).observe(document.querySelector('#screenview'), { subtree: true, childList: true, attributes: true }) })
  const after = await arrivalsIn(bob, anaId, 17_000)
  check('a still screen is left alone', after === before, `${before} → ${after}`)
  await bob.page.evaluate(() => window.setAway(true))
  await wait(6000)
  await bob.page.evaluate(() => window.setAway(false))
  const back = await arrivalsIn(bob, anaId, 11_000)
  check('nor asked again after the page was hidden', back === before, `${before} → ${back}`)
  check('and never covered again', (await bob.page.evaluate(() => window.uncovered)) && (await covered(bob, anaId)) === false)
  const errors = [ana, bob].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
