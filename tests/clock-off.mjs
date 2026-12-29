// People whose computers do not agree on what time it is: one lives an hour and a half late, another nine hours ahead
// (a PC that also runs another system, a flat battery). They hear each other all the same.
import { startRooftop } from './harness.mjs'
import { allHear, caller, checks, enter } from './calls.mjs'

const HOUR = 3_600_000
const { check, finish } = checks()
/** The page's clock, `off` milliseconds away from the real one. Its timers are left alone. */
const clock = (off) => (context) => context.addInitScript((off) => {
  const Real = Date
  const now = () => Real.now() + off
  window.Date = class extends Real {
    constructor(...given) { super(...(given.length ? given : [now()])) }
    static now() { return now() }
  }
}, off)

const r = await startRooftop({ apart: true })
try {
  const people = []
  for (const [name, off] of [['Ana', -1.5 * HOUR], ['Bob', 0], ['Cleo', 9 * HOUR]]) people.push(await caller(r, name, { context: clock(off) }))
  const said = await Promise.all(people.map((one) => one.page.evaluate(() => Date.now())))
  check('their clocks are hours apart', said[2] - said[0] > 10 * HOUR)
  // Each in turn opens the call and lets the others in: it is their clock that reads the others' dates.
  for (let first = 0; first < people.length; first += 1) {
    const order = [...people.slice(first), ...people.slice(0, first)]
    for (const one of order) await enter(r, one)
    const missing = await allHear(people)
    const kept = await Promise.all(people.map((one) => one.page.evaluate(() => window.__rooftop.voice.e2ee.status)))
    check(`${order[0].name} opens the call: everyone hears everyone, encrypted`, !missing.length && kept.every((one) => one === 'active'), [...missing, ...kept].join(', '))
    for (const one of people) await one.page.evaluate(() => window.__rooftop.voice.leave())
    await new Promise((done) => setTimeout(done, 1000))
  }
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close() }
finish()
