// The system gives the browser no loudspeaker for a while: the browser says it plays the voices, nothing comes out, and it
// never tries again. The app notices, and the voices come back by themselves.
import { startRooftop, until, wait } from './harness.mjs'
import { allHear, caller, checks, engine, enter, hears, wayIn } from './calls.mjs'

/**
 * A browser without a loudspeaker, as Chromium was seen to be once fifty sounds were open: `play()` succeeds, the clock
 * stands at zero, and what was given then stays silent, even once there is one again. Opening them all for real would
 * go through the sound of the machine that runs the test.
 */
const loudspeaker = () => {
  const media = HTMLMediaElement.prototype
  const [stream, clock, paused, { play }] = [...['srcObject', 'currentTime', 'paused'].map((name) => Object.getOwnPropertyDescriptor(media, name)), media]
  const silent = new WeakMap()
  const lie = (name, real, said) => Object.defineProperty(media, name, { ...real, get() { return silent.has(this) ? said(this) : real.get.call(this) } })
  lie('currentTime', clock, () => 0)
  lie('paused', paused, () => false)
  Object.defineProperty(media, 'srcObject', { ...stream, get() { return silent.get(this) ?? stream.get.call(this) }, set(given) {
    const refused = window.noLoudspeaker && given && this instanceof HTMLAudioElement
    if (refused) silent.set(this, given); else silent.delete(this)
    stream.set.call(this, refused ? null : given)
  } })
  media.play = function () { return silent.has(this) ? Promise.resolve() : play.call(this) }
}

const { check, finish } = checks()
const r = await startRooftop()
const firefox = await engine('firefox')
try {
  const told = []
  const hearReports = (context) => context.route('**/api/report', (route) => { told.push(JSON.parse(route.request().postData()).message); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }) })
  const ana = await caller(r, 'Ana', { browser: firefox, context: hearReports })
  const bob = await caller(r, 'Bob', { context: async (context) => { await context.addInitScript(loudspeaker); await hearReports(context) } })
  await enter(r, bob)
  await bob.page.evaluate(() => { window.noLoudspeaker = true })
  await enter(r, ana)
  await wait(8000)
  check('no loudspeaker: her voice comes and is not heard', !await hears(bob, ana.placeId), (await wayIn([bob])).filter((line) => line.includes('packets')).join(' | '))

  await bob.page.evaluate(() => { window.noLoudspeaker = false })
  const from = Date.now()
  const back = await until(() => hears(bob, ana.placeId), 40_000)
  check('a loudspeaker again: she is heard, by itself', !!back, `${((Date.now() - from) / 1000).toFixed(1)} s`)
  check('and he never stopped being heard', await hears(ana, bob.placeId))
  check('reported once, without a name', told.filter((one) => one.includes('voice_no_loudspeaker')).length === 1 && !told.some((one) => one.includes('Ana')), told.join(' | ').slice(0, 300))

  // Nobody speaks: that is no trouble, in any browser.
  told.length = 0
  for (const one of [ana, bob]) await one.page.evaluate(() => window.__rooftop.voice.mute(true))
  await wait(16_000)
  check('a silence is left alone', !told.some((one) => one.includes('voice_')), told.join(' | ').slice(0, 300))
  for (const one of [ana, bob]) await one.page.evaluate(() => window.__rooftop.voice.mute(false))
  check('and they hear each other after it', (await allHear([ana, bob])).length === 0)
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await firefox.close().catch(() => undefined); await r.close() }
finish()
