// A page holds a wrong key for everyone in the call: it hears nobody, asks for new keys by itself, and must hear them
// all again soon. Then its line to the server dies unseen while someone leaves and the keys change: found out at the first
// voice it cannot read, not at the next ping.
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
  const Socket = window.WebSocket
  const lines = []
  window.WebSocket = class extends Socket {
    constructor(...args) {
      super(...args)
      lines.push(this)
      this.addEventListener('message', (event) => { if (this.lost) event.stopImmediatePropagation(); else if (event.data === '{"t":"pong"}') this.answered?.() })
    }

    send(data) { if (!this.lost) super.send(data) }
  }
  /** Nothing passes any more on the line to this server, from just after a ping was answered: the next one is 10 s away. */
  window.loseLine = (base) => new Promise((done) => {
    const line = lines.findLast((one) => one.readyState === 1 && new URL(one.url).host === new URL(base).host)
    line.answered = () => { line.lost = true; done() }
  })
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
  // Whoever hands out the keys stays, with a line: without them no key would change.
  const orders = await people[0].page.evaluate(() => window.__orders)
  const giver = orders.flatMap((line) => /"committer":"([^"]+)"/.exec(line)?.[1] ?? []).at(-1)
  const [deaf, leaver, other] = people.filter((one) => one.placeId !== giver)
  const others = [other, people.find((one) => one.placeId === giver)]
  await deaf.page.evaluate(() => window.loseLine(window.__rooftop.voiceNet.base))
  const from = Date.now()
  await leaver.page.evaluate(() => window.__rooftop.voice.leave())
  const found = await until(() => deaf.page.evaluate(() => window.__rooftop.voiceNet.status !== 'online'), 20_000)
  check('a line dead unseen is found out at the first voice that cannot be read', found && Date.now() - from < 10_000, `${Date.now() - from} ms`)
  const again = await until(async () => (await Promise.all(others.map((other) => hears(deaf, other.placeId, 300)))).every(Boolean), 20_000)
  check('and those still there are heard again', again && Date.now() - from < 14_000, `${Date.now() - from} ms`)
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await firefox.close(); await r.close() }
finish()
