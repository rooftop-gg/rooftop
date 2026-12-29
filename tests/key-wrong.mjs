// A page holds a wrong key for everyone in the call: it hears nobody, asks for new keys by itself, and must hear them
// all again soon.
import { startRooftop, until, wait } from './harness.mjs'
import { allHear, caller, checks, engine, enter, hears } from './calls.mjs'

const { check, finish } = checks()
const r = await startRooftop({ apart: true })
const firefox = await engine('firefox')
/** Keeps the last key of each person on its way to the decoder, to put another in its place. */
const keys = (context) => context.addInitScript(() => {
  const post = Worker.prototype.postMessage
  const last = new Map()
  Worker.prototype.postMessage = function (message, ...rest) {
    if (message?.kind === 'setKey') last.set(message.data.participantIdentity, [this, message])
    return post.call(this, message, ...rest)
  }
  window.wrongKeys = (me) => { for (const [id, [worker, message]] of last) if (id !== me) post.call(worker, { ...message, data: { ...message.data, key: { __rooftopRawHkdfKey: crypto.getRandomValues(new Uint8Array(32)) } } }) }
})
try {
  const people = []
  for (const [name, browser] of [['Ana'], ['Bob'], ['Cleo', firefox], ['Dan']]) people.push(await caller(r, name, { browser, context: keys }))
  for (const one of people) await enter(r, one)
  for (const [one, where] of [[people[0], 'Chromium'], [people[2], 'Firefox'], [people[0], 'Chromium again'], [people[2], 'Firefox again']]) {
    check(`${where}: everyone hears everyone`, (await allHear(people)).length === 0)
    const others = people.filter((other) => other !== one)
    const heard = async () => (await Promise.all(others.map((other) => hears(one, other.placeId, 300)))).filter(Boolean).length
    const from = Date.now()
    await one.page.evaluate((me) => window.wrongKeys(me), one.placeId)
    // The app puts its keys right after four seconds: until then, and a busy machine takes its time to fall silent.
    const silent = await until(async () => await heard() === 0, 3500)
    check(`${where}: on wrong keys, nobody is heard`, silent, `${Date.now() - from} ms`)
    const back = await until(async () => await heard() === others.length, 40_000)
    const took = Date.now() - from
    check(`${where}: everyone is heard again soon, without a hand`, back && took < 8000, `${took} ms`)
    await wait(2000)
  }
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await firefox.close(); await r.close() }
finish()
