// An update of the server, with the doorkeeper in front, as private conversations live it: the one being read stays on screen
// as it was, what is said meanwhile arrives once and in order, and someone being called still is.
import { startRooftop, until, wait } from './harness.mjs'
import { checks } from './calls.mjs'

const { check, finish } = checks()
const PASS_SECONDS = 15
const r = await startRooftop({ apart: true, gate: true, passSeconds: PASS_SECONDS })
try {
  const [ana, bob] = await Promise.all([r.person('Ana'), r.person('Bob')])
  const began = Date.now()
  await r.befriend(ana, bob)
  const inPage = (one, fn, arg) => one.page.evaluate(fn, arg)
  const texts = (one, other) => inPage(one, (id) => window.__rooftop.home.talk(id).notes.map((note) => note.text), other.id)
  const LINES = 65
  for (let i = 1; i <= LINES; i++) { await inPage(bob, ([id, i]) => window.__rooftop.home.say(id, `line ${i}`), [ana.id, i]); await wait(60) }
  await inPage(ana, (id) => window.__rooftop.home.open(id), bob.id)
  await until(async () => (await texts(ana, bob)).at(-1) === `line ${LINES}`)
  // Asked again until it is there: while the first page is on its way, asking for the one before does nothing.
  check('Ana reads back to the first line', await until(async () => { await inPage(ana, (id) => window.__rooftop.home.older(id), bob.id); return (await texts(ana, bob)).includes('line 1') }, 10_000))
  const before = (await texts(ana, bob)).length
  // Bob calls: Ana is being rung as the server goes.
  await wait(Math.max(0, PASS_SECONDS * 1000 + 1500 - (Date.now() - began)))
  await inPage(bob, (id) => window.__rooftop.home.voice(id, { muted: false, deafened: false }), ana.id)
  check('Ana is being called', await until(() => inPage(ana, (id) => window.__rooftop.home.rings.has(id), bob.id), 5000))
  await inPage(ana, (id) => {
    const { home } = window.__rooftop
    window.__least = Infinity; window.__away = 0
    setInterval(() => { window.__least = Math.min(window.__least, home.talk(id).notes.length); if (!home.live) window.__away++ }, 10)
  }, bob.id)
  const back = r.restartServer({ down: 1500 })
  await wait(600)
  // More than a place takes at once, and than what a person types: a paste, a bot, a game.
  await inPage(bob, (id) => { for (let i = 1; i <= 25; i++) window.__rooftop.home.say(id, `meanwhile ${i}`) }, ana.id)
  await back
  const wanted = Array.from({ length: 25 }, (_, i) => `meanwhile ${i + 1}`)
  const said = async () => (await texts(ana, bob)).filter((text) => text.startsWith('meanwhile'))
  await until(async () => (await said()).length >= 25, 15_000).catch(() => null)
  await wait(2000)
  check('what was said meanwhile arrives, once, in order', JSON.stringify(await said()) === JSON.stringify(wanted), (await said()).join(', ').slice(0, 200))
  const { least, away } = await inPage(ana, () => ({ least: window.__least, away: window.__away }))
  check('the conversation being read never emptied nor lost its past', least >= before && (await texts(ana, bob)).includes('line 1'), `${least} of ${before}`)
  check('friends never went away', away === 0, `${away}`)
  check('Ana is still being called', await inPage(ana, (id) => window.__rooftop.home.rings.has(id), bob.id))
  const health = await (await fetch(`http://127.0.0.1:${r.gatePort}/gate/health`)).json()
  check('every line was held', health.dropped === 0 && health.waiting === 0 && health.resumed >= 4, JSON.stringify(health))
  for (const one of [ana, bob]) check(`no page error for ${one.name}`, one.errors.length === 0, one.errors.join('; '))
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close() }
finish()
