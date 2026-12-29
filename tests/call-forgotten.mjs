// The media server restarts and knows nobody any more. It says « start over » and hangs up at once: Firefox, at times,
// tells the page only of the hanging up. The page must start over all the same, not ask on and on for a call that is no
// more. Here one page never hears of an opening when it takes its call up again, as the unlucky Firefox.
import { startRooftop } from './harness.mjs'
import { allHear, caller, checks, enter } from './calls.mjs'

const { check, finish } = checks()
const r = await startRooftop({ apart: true })
const deaf = (context) => context.addInitScript(() => {
  const Line = window.WebSocket
  window.WebSocket = class extends Line {
    constructor(url, ...rest) {
      super(url, ...rest)
      if (!/[?&]reconnect=1/.test(String(url))) return
      window.missed = (window.missed ?? 0) + 1
      for (const told of ['onopen', 'onmessage']) Object.defineProperty(this, told, { set() { /* never told */ }, get: () => null })
    }
  }
})
try {
  const [ana, bob] = [await caller(r, 'Ana'), await caller(r, 'Bob', { context: deaf })]
  await enter(r, ana)
  await enter(r, bob)
  check('both hear each other', (await allHear([ana, bob])).length === 0)
  for (const down of [500, 4000]) {
    await r.restartMedia({ down })
    const from = Date.now()
    const missing = await allHear([ana, bob], 60_000)
    const took = Date.now() - from - 2000
    check(`the media server away for ${down / 1000} s: both hear each other again soon`, !missing.length && took < 12_000, missing.join(', ') || `${(took / 1000).toFixed(1)} s`)
  }
  check('the page did miss openings', await bob.page.evaluate(() => window.missed > 0))
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close() }
finish()
