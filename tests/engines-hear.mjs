// Chrome, Firefox and Safari's engine in one call: everyone hears everyone, encrypted, both ways.
// Usage: node tests/engines-hear.mjs [firefox] [webkit]     webkit: with ROOFTOP_WEBKIT, a Mac's (tests/calls.mjs)
import { startRooftop } from './harness.mjs'
import { allHear, caller, checks, elsewhere, engine, enter } from './calls.mjs'

const { check, finish } = checks()
const asked = process.argv.slice(2)
const names = asked.length ? asked : ['firefox', 'webkit']
const r = await startRooftop(elsewhere())
const browsers = []
try {
  const people = [await caller(r, 'Chrome'), await caller(r, 'Chrome2')]
  for (const name of names) {
    const browser = await engine(name)
    browsers.push(browser)
    const one = await caller(r, name, { browser })
    const [can, seals] = await one.page.evaluate(() => [typeof RTCPeerConnection, 'RTCRtpScriptTransform' in window || 'createEncodedStreams' in (window.RTCRtpSender?.prototype ?? {})])
    console.log(`     ${name} ${browser.version()}: calls ${can}, encrypts them ${seals}`)
    if (check(`${name}: has calls, and encrypts them`, can === 'function' && seals)) people.push(one)
  }
  for (const one of people) await enter(r, one)
  const missing = await allHear(people, 40_000)
  check('everyone hears everyone, both ways', missing.length === 0, missing.join(', '))
  for (const one of people) {
    const { status, verifiedMembers } = await one.page.evaluate(() => { const { status, verifiedMembers } = window.__rooftop.voice.e2ee; return { status, verifiedMembers: verifiedMembers.length } })
    check(`${one.name}: encrypted, with everyone counted`, status === 'active' && verifiedMembers === people.length, `${status}, ${verifiedMembers} of ${people.length}`)
  }
  const errors = people.flatMap((one) => one.errors.map((e) => `${one.name}: ${e}`))
  check('no page error', !errors.length, errors.slice(0, 4).join(' | '))
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { for (const one of browsers) await one.close().catch(() => undefined); await r.close() }
finish()
