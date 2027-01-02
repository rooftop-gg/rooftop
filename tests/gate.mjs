// An update of the server, with the doorkeeper in front: nobody is cut, nobody is seen leaving, and what is done meanwhile arrives.
// `--without` runs it with no doorkeeper, to see it fail.
import { createServer } from 'node:http'
import { startRooftop, until, wait } from './harness.mjs'
import { allHear, caller, checks, enter, longestSilence } from './calls.mjs'

const { check, finish } = checks()
// People have been there for hours when an update comes: the pass they came in by ran out long ago.
const PASS_SECONDS = 15
// What whoever runs the server would be told.
const told = []
const channel = createServer((request, response) => { let body = ''; request.on('data', (part) => { body += part }); request.on('end', () => { try { told.push(JSON.parse(body).title) } catch {} response.end('ok') }) })
await new Promise((done) => channel.listen(0, '127.0.0.1', done))
const outages = () => told.filter((title) => title?.endsWith('outage'))
const r = await startRooftop({ serverEnv: { ZENHOOK_ERRORS_URL: `http://127.0.0.1:${channel.address().port}/` }, apart: true, passSeconds: PASS_SECONDS, gate: !process.argv.includes('--without') })
try {
  const [ana, bob, cleo] = [await caller(r, 'Ana'), await caller(r, 'Bob'), await caller(r, 'Cleo')]
  const all = [ana, bob, cleo]
  const inPage = (one, fn, arg) => one.page.evaluate(fn, arg)
  for (const one of [ana, bob]) await enter(r, one)
  check('two people hear each other', (await allHear([ana, bob])).length === 0)
  const room = await inPage(ana, () => window.__rooftop.net.channels.find((c) => c.kind === 'text' && !c.encrypted)?.id)
  for (const one of all) await inPage(one, (id) => window.__rooftop.net.watch(id), room)
  const count = (one, text) => inPage(one, ([id, text]) => window.__rooftop.net.log(id).messages.filter((m) => m.text === text).length, [room, text])

  for (const one of all) one.placeId = await inPage(one, () => window.__rooftop.net.me)
  // Everything that would tell someone of it, noted all along.
  for (const one of all) await inPage(one, (others) => {
    const { net, home } = window.__rooftop
    const seen = window.__seen = new Set()
    window.__look = setInterval(() => {
      if (net.status !== 'online') seen.add(`place ${net.status}`)
      if (!home.live) seen.add('friends away')
      for (const [id, name] of others) { const m = net.members.get(id); if (!m?.online) seen.add(`${name} gone`) }
      const offer = document.querySelector('#sbcheck')?.textContent; if (offer) seen.add(`bar: ${offer}`)
    }, 15)
  }, all.filter((other) => other !== one).map((other) => [other.placeId, other.name]))
  const seenBy = async (one) => inPage(one, () => { const all = [...window.__seen]; window.__seen.clear(); return all })
  const silence = async () => Math.max(await longestSilence(ana, bob.placeId), await longestSilence(bob, ana.placeId))
  await silence()
  await wait(300)
  for (const one of all) await seenBy(one)

  await wait(PASS_SECONDS * 1000 + 1500)
  for (const turn of [1, 2, 3]) {
    // Reactions are not said twice by the app as words are: one lost at the instant the server stops would stay lost.
    const marks = await inPage(bob, async ([id, turn]) => { const { net } = window.__rooftop; const first = `marks ${turn}`; net.say(id, first); for (let i = 0; i < 100 && !net.log(id).messages.some((m) => m.text === first && m.id > 0); i++) await new Promise((done) => setTimeout(done, 50)); return net.log(id).messages.find((m) => m.text === first).id }, [room, turn])
    const faces = ['👍', '❤️', '😂', '😮', '😢', '🎉', '🔥', '👀']
    const tapping = inPage(bob, async ([id, faces]) => { for (const face of faces) { window.__rooftop.net.react(id, face); await new Promise((done) => setTimeout(done, 45)) } }, [marks, faces])
    const back = r.restartServer({ down: 1500 })
    await wait(700)
    const text = `said during ${turn}`
    await inPage(cleo, ([id, text]) => window.__rooftop.net.say(id, text), [room, text])
    const at = Date.now()
    await back
    const there = await until(async () => await count(ana, text) >= 1, 15_000)
    console.log(`     arrived ${Date.now() - at} ms after it was said`)
    await wait(2500)
    check(`update ${turn}: what was said meanwhile arrives, once`, there && await count(ana, text) === 1 && await count(cleo, text) === 1, `${await count(ana, text)}, ${await count(cleo, text)}`)
    await tapping
    const kept = await inPage(ana, ([id, mark]) => window.__rooftop.net.log(id).messages.find((m) => m.id === mark)?.reactions?.length ?? 0, [room, marks])
    check(`update ${turn}: every reaction made as it stopped is there`, kept === faces.length, `${kept} of ${faces.length}`)
    for (const one of all) { const seen = (await seenBy(one)).filter((line) => line !== 'bar: Connecté'); check(`update ${turn}: ${one.name} saw nothing`, seen.length === 0, seen.join('; ')) }
    const quiet = await silence()
    check(`update ${turn}: the voices never stopped`, quiet < 1000, `${quiet} ms`)
    check(`update ${turn}: and they still hear each other`, (await allHear([ana, bob])).length === 0)
    const seats = await inPage(cleo, (ids) => ids.map((id) => !!window.__rooftop.net.members.get(id)?.voice), [ana.placeId, bob.placeId])
    check(`update ${turn}: both still in their seat`, seats.every(Boolean), JSON.stringify(seats))
  }
  if (r.gatePort) {
  const health = await (await fetch(`http://127.0.0.1:${r.gatePort}/gate/health`)).json()
  check('every line was held, none was dropped', health.dropped === 0 && health.waiting === 0 && health.resumed >= 18, JSON.stringify(health))
  }
  check('nobody is told of an update that cut no one', outages().length === 0, outages().join('; '))
  await r.restartServer({ down: 500, signal: 'SIGKILL' })
  check('a server that dies is said', await until(async () => outages().join() === 'Rooftop · Server outage', 10_000), outages().join('; '))
  for (const one of all) check(`no page error for ${one.name}`, one.errors.length === 0, one.errors.join('; '))
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close(); channel.close() }
finish()
