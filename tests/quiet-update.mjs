// The server is replaced while people are there: for the few seconds it takes, the web app says nothing of it, and a
// reaction or a deletion made meanwhile goes once it is back. A server that stays away is said.
import { startRooftop, until, wait } from './harness.mjs'
import { caller, checks } from './calls.mjs'

const { check, finish } = checks()
const r = await startRooftop({ apart: true })
try {
  const [ana, bob] = [await caller(r, 'Ana'), await caller(r, 'Bob')]
  const inPage = (one, fn, arg) => one.page.evaluate(fn, arg)
  for (const one of [ana, bob]) await until(() => inPage(one, () => window.__rooftop.net.status === 'online'))
  const room = await inPage(ana, () => window.__rooftop.net.channels.find((c) => c.kind === 'text' && !c.encrypted)?.id)
  for (const one of [ana, bob]) await inPage(one, (id) => window.__rooftop.net.watch(id), room)
  const line = (one, text) => inPage(one, ([id, text]) => { const m = window.__rooftop.net.log(id).messages.find((m) => m.text === text); return m && { id: m.id, reactions: m.reactions?.length ?? 0 } }, [room, text])
  for (const text of ['kept', 'removed']) await inPage(bob, ([id, text]) => window.__rooftop.net.say(id, text), [room, text])
  check('two messages are there', !!await until(async () => await line(ana, 'kept') && await line(ana, 'removed'), 8000))
  const [kept, removed] = [await line(bob, 'kept'), await line(bob, 'removed')]

  // What the status bar says, all along.
  await inPage(bob, () => { window.__said = new Set(); window.__cut = false; window.__look = setInterval(() => { window.__said.add(document.querySelector('#sbcheck')?.textContent ?? 'no bar'); if (window.__rooftop.net.status !== 'online') window.__cut = true }, 20) })
  const back = r.restartServer({ down: 2500 })
  check('the server is gone', !!await until(() => inPage(bob, () => window.__rooftop.net.status !== 'online'), 8000))
  await inPage(bob, ([kept, removed]) => { const { net } = window.__rooftop; net.react(kept, '👍'); net.send({ t: 'unsay', message: removed }) }, [kept.id, removed.id])
  await back
  check('the reaction made meanwhile reaches the others', !!await until(async () => (await line(ana, 'kept'))?.reactions === 1, 15_000), JSON.stringify(await line(ana, 'kept')))
  check('and so does the deletion', !!await until(async () => !(await line(ana, 'removed')), 5000))
  const said = await inPage(bob, () => { clearInterval(window.__look); return { said: [...window.__said], cut: window.__cut } })
  check('the status bar said nothing of it', said.cut && said.said.length === 1, JSON.stringify(said))

  const long = r.restartServer({ down: 11_000 })
  await until(() => inPage(bob, () => window.__rooftop.net.status !== 'online'), 8000)
  const before = await inPage(bob, () => document.querySelector('#sbcheck')?.textContent)
  check('a server that stays away is said', !!await until(() => inPage(bob, (before) => window.__rooftop.net.status !== 'online' && document.querySelector('#sbcheck')?.textContent !== before, before), 11_000), before)
  await long
  check('and it is over once back', !!await until(() => inPage(bob, (before) => document.querySelector('#sbcheck')?.textContent === before, before), 15_000))
  await wait(0)
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close() }
finish()
