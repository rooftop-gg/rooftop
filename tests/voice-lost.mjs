// Someone's voice is lost on its way to us: they are in the room, seen by all, and one of us never hears them. Whatever
// lost it, the app notices that nothing plays it and takes it again by itself.
import { startRooftop, until } from './harness.mjs'
import { allHear, caller, checks, enter, hears } from './calls.mjs'

const { check, finish } = checks()
const r = await startRooftop()
try {
  const told = []
  const ana = await caller(r, 'Ana')
  // The browser says that a voice arrived, and the page never hears of it: twice, so that once asked again is not enough.
  const bob = await caller(r, 'Bob', { context: async (context) => {
    await context.route('**/api/report', (route) => { told.push(JSON.parse(route.request().postData()).message); return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } }) })
    await context.addInitScript(() => {
      const Line = window.RTCPeerConnection
      window.lost = 0
      window.RTCPeerConnection = class extends Line {
        get ontrack() { return super.ontrack }
        set ontrack(tell) { super.ontrack = tell && ((event) => { if (event.track.kind === 'audio' && window.lost < 2) { window.lost += 1; return } tell.call(this, event) }) }
      }
    })
  } })
  for (const one of [ana, bob]) await enter(r, one)
  check('Bob is heard', !!await until(() => hears(ana, bob.placeId), 15_000))
  check('Ana is not: her voice was lost', !await hears(bob, ana.placeId) && await bob.page.evaluate(() => window.lost) === 1)
  const missing = await allHear([ana, bob], 60_000)
  check('taken again until it plays', missing.length === 0, `lost ${await bob.page.evaluate(() => window.lost)} times ${missing.join(', ')}`)
  check('reported once, without a name', told.filter((one) => one.includes('voice_not_played')).length === 1 && !told.some((one) => one.includes('Ana')), told.join(' | ').slice(0, 300))
  const errors = [ana, bob].flatMap((one) => one.errors)
  check('no page error', !errors.length, errors.slice(0, 3).join(' | '))
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close() }
finish()
