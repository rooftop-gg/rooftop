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
    // Each time a screen arrives, asked again or not.
    window.arrived = 0
    const Link = window.RTCPeerConnection
    window.RTCPeerConnection = class extends Link { constructor(...all) { super(...all); this.addEventListener('track', (event) => { if (event.track.kind === 'video') window.arrived += 1 }) } }
    window.setStuck = (stuck) => { window.stuck = stuck; window.stuckAt = window.arrived }
    const stats = RTCRtpReceiver.prototype.getStats
    RTCRtpReceiver.prototype.getStats = async function () {
      const all = await stats.call(this)
      // Asked again, what comes counts its pictures from zero.
      const decoded = window.blind || window.arrived !== window.stuckAt ? 0 : 40
      return window.blind || window.stuck ? new Map([...all].map(([id, one]) => [id, one.type === 'inbound-rtp' ? { ...one, framesDecoded: decoded } : one])) : all
    }
    const width = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'videoWidth')
    Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', { configurable: true, get() { return window.blind ? 0 : width.get.call(this) } })
    window.away = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => window.away })
    window.setAway = (away) => { window.away = away; document.dispatchEvent(new Event('visibilitychange')) }
  })
} })
const watch = (one, id) => until(() => one.page.evaluate((who) => { const button = document.querySelector(`[data-watch="${who}"]`); button?.click(); return !!button }, id), 8000)
const covered = (one, id) => one.page.evaluate((who) => { const coming = document.querySelector(`#screenview .tile[data-id="${who}"] .coming`); return coming ? !coming.hidden : null }, id)
/** How many times a screen has arrived, so long from now. */
const arrivalsIn = async (one, ms) => { await wait(ms); return one.page.evaluate(() => window.arrived) }

try {
  const [ana, bob] = await Promise.all(['Ana', 'Bob'].map(person))
  for (const one of [ana, bob]) { await r.talk(one); await until(() => one.page.evaluate(() => window.__rooftop.voice.mediaLive)) }
  const anaId = await ana.page.evaluate(() => window.__rooftop.net.me)
  await bob.page.evaluate(() => { window.blind = true })
  await ana.page.evaluate(() => window.__rooftop.voice.share())
  await watch(bob, anaId)
  await until(() => bob.page.evaluate((id) => window.arrived && window.__rooftop.voice.screens.has(id), anaId))
  check('no picture yet: « connecting » covers it', (await covered(bob, anaId)) === true)

  await bob.page.evaluate(() => window.setAway(true))
  check('page hidden: not asked again', (await arrivalsIn(bob, 12_000)) === 1)
  await bob.page.evaluate(() => window.setAway(false))
  const asked = await arrivalsIn(bob, 32_000)
  check('page back: asked again three times, no more', asked === 4, `${asked} arrivals`)
  check('still covered', (await covered(bob, anaId)) === true)
  const black = reports.filter((one) => one.startsWith('stream_rx_black'))
  check('reported with what helps', /never started, data 4k\+, frames \S+, .*key trouble \S+, asked again [1-3]\b/.test(black[0] ?? ''), black.join(' | '))

  await bob.page.evaluate(() => { window.blind = false; window.__rooftop.voice.watch([]) })
  await until(() => bob.page.evaluate((id) => !window.__rooftop.voice.screens.has(id), anaId), 5000)
  check('watched again, its first picture uncovers it by itself', !!(await until(async () => (await covered(bob, anaId)) === false)))
  // Another share: what was asked of the first one no longer counts.
  await ana.page.evaluate(() => window.__rooftop.voice.unshare())
  await until(() => bob.page.evaluate((id) => !window.__rooftop.voice.screens.has(id), anaId), 8000)
  await ana.page.evaluate(() => window.__rooftop.voice.share())
  await watch(bob, anaId)
  await until(async () => (await covered(bob, anaId)) === false, 8000)
  const played = await arrivalsIn(bob, 6000)
  const place = () => bob.page.evaluate((id) => { const tile = document.fullscreenElement, video = window.__rooftop.voice.screens.get(id); return { full: !!tile?.matches('.tile') && tile.contains(video), pip: !!video && document.pictureInPictureElement === video, video: video?.srcObject?.active === true } }, anaId)
  await bob.page.evaluate((id) => document.querySelector(`#screenview .tile[data-id="${id}"]`).requestFullscreen(), anaId)
  const pip = await bob.page.evaluate((id) => window.__rooftop.voice.screens.get(id).requestPictureInPicture().then(() => true, (error) => String(error)), anaId)
  const placed = await place()
  await bob.page.evaluate((id) => {
    window.kept = window.__rooftop.voice.screens.get(id); window.left = 0
    new MutationObserver((all) => { for (const one of all) for (const node of one.removedNodes) if (node === window.kept || node.contains(window.kept)) window.left += 1 }).observe(document.body, { subtree: true, childList: true })
  }, anaId)
  await bob.page.evaluate(() => { window.setStuck(true) })
  // The first time comes 5 to 10 s after, the second 20 s later, not 5.
  const again = await arrivalsIn(bob, 22_000)
  await bob.page.evaluate(() => { window.setStuck(false) })
  check('it played and its pictures stop while its data comes: asked again once', again === played + 1, `${played} → ${again}`)
  check('and it plays', !!(await until(async () => (await covered(bob, anaId)) === false, 8000)))
  const replaced = await place()
  check('in the same place: full screen and picture-in-picture stay', placed.full && replaced.full && replaced.video && replaced.pip === placed.pip, JSON.stringify([pip, placed, replaced]))
  const kept = await bob.page.evaluate((id) => ({ same: window.__rooftop.voice.screens.get(id) === window.kept, inPage: window.kept.isConnected, left: window.left }), anaId)
  check('the same video, which never left the page', kept.same && kept.inPage && kept.left === 0, JSON.stringify(kept))
  await bob.page.evaluate(() => document.exitFullscreen())
  const before = await bob.page.evaluate(() => window.arrived)
  await ana.page.evaluate(() => window.freeze())
  await wait(3000)
  await bob.page.evaluate(() => { window.uncovered = true; new MutationObserver(() => { const c = document.querySelector('#screenview .coming'); if (c && !c.hidden) window.uncovered = false }).observe(document.querySelector('#screenview'), { subtree: true, childList: true, attributes: true }) })
  const after = await arrivalsIn(bob, 17_000)
  check('a still screen is left alone', after === before, `${before} → ${after}`)
  await bob.page.evaluate(() => window.setAway(true))
  await wait(6000)
  await bob.page.evaluate(() => window.setAway(false))
  const back = await arrivalsIn(bob, 11_000)
  check('nor asked again after the page was hidden', back === before, `${before} → ${back}`)
  check('and never covered again', (await bob.page.evaluate(() => window.uncovered)) && (await covered(bob, anaId)) === false)
  const errors = [ana, bob].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.join(' | '))
} catch (error) { check('ran to the end', false, error.stack) } finally { await r.close() }
console.log(failures.length ? `\n${failures.length} FAILED:\n${failures.join('\n')}` : '\nall passed')
process.exit(failures.length ? 1 : 0)
