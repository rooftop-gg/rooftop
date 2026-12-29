// The server is replaced many times a day, and each time people are talking. As in production the media server is a
// program of its own: the server gone, the voices go on; the media server gone, they come back by themselves.
import { startRooftop, until, wait } from './harness.mjs'
import { allHear, caller, checks, enter, longestSilence } from './calls.mjs'

const { check, finish } = checks()
const r = await startRooftop({ apart: true })
try {
  const [ana, bob, cleo] = [await caller(r, 'Ana'), await caller(r, 'Bob'), await caller(r, 'Cleo')]
  const inCall = [ana, bob]
  for (const one of inCall) await enter(r, one)
  const room = await ana.page.evaluate(() => window.__rooftop.voice.channel)
  check('two people hear each other', (await allHear(inCall)).length === 0)

  const silences = async (people) => {
    let worst = 0
    for (const one of people) for (const other of people) if (one !== other) worst = Math.max(worst, await longestSilence(one, other.placeId))
    return worst
  }
  /** Still in the same room, online, seen there by the others with nothing pending; what they do there reaches them. */
  const settled = (people) => until(async () => {
    for (const one of people) {
      if (!await one.page.evaluate((room) => { const w = window.__rooftop; return w.voiceNet.status === 'online' && w.voice.channel === room && w.voice.mediaState === 'connected' && w.voice.e2ee.status === 'active' }, room)) return false
      for (const other of people) if (one !== other && !await one.page.evaluate(([id, room]) => { const seat = window.__rooftop.voiceNet.members.get(id)?.voice; return seat?.channel === room && !seat.reconnecting }, [other.placeId, room])) return false
    }
    return true
  }, 30_000)
  const described = async (people) => (await Promise.all(people.map((one) => one.page.evaluate((name) => { const { voiceNet, voice } = window.__rooftop; return `${name}: ${voiceNet.status} ${voice.channel ? 'in' : 'OUT'} ${voice.mediaState} ${voice.e2ee.status}${voice.e2ee.warningReason ? `/${voice.e2ee.warningReason}` : ''} ${voice.e2ee.verifiedMembers.length}` }, one.name)))).join('; ')

  // ---- 1. An update of the server: nobody hears anything of it.
  await silences(inCall)
  await r.restartServer()
  check('server updated: everyone back in their seat', !!await settled(inCall), await described(inCall))
  let gap = await silences(inCall)
  check('server updated: the voices never stopped', gap < 1000, `longest silence ${gap} ms`)
  await ana.page.evaluate(() => window.__rooftop.voice.mute(true))
  check('and what one does is seen by the other', !!await until(() => bob.page.evaluate((id) => window.__rooftop.voiceNet.members.get(id)?.voice?.muted, ana.placeId), 5000))
  await ana.page.evaluate(() => window.__rooftop.voice.mute(false))
  check('unmuted, heard again', (await allHear(inCall)).length === 0)

  // ---- 2. Someone comes in just after: the server knows nothing of the keys agreed before it started.
  await enter(r, cleo)
  const three = [ana, bob, cleo]
  let missing = await allHear(three, 25_000)
  check('someone who comes in after the update hears and is heard', missing.length === 0, `${missing.join(', ')} ${await described(three)}`)

  // ---- 3. Updates in a burst, one on the heels of the other.
  await silences(three)
  for (let i = 0; i < 3; i += 1) { await r.restartServer({ down: 500 }); await wait(1500) }
  check('three updates in a row: everyone in their seat', !!await settled(three), await described(three))
  missing = await allHear(three)
  gap = await silences(three)
  check('three updates in a row: the voices never stopped', !missing.length && gap < 1000, `longest silence ${gap} ms ${missing.join(', ')}`)

  // ---- 4. The server dies without a word, and stays away longer.
  await r.restartServer({ down: 8000, signal: 'SIGKILL' })
  check('server away 8 s: everyone in their seat', !!await settled(three), await described(three))
  missing = await allHear(three)
  gap = await silences(three)
  // It forgot the call's keys: the first one back speaks with new ones, which the others get as they come back, each
  // second (clients/web/runtime/comeback.ts).
  check('server away 8 s: the voices stop less than 2 s', !missing.length && gap < 2000, `longest silence ${gap} ms ${missing.join(', ')}`)

  // ---- 5. The media server dies: the voices stop, and come back by themselves.
  await r.restartMedia()
  // The last words heard are not yet old: the silence first, then the voices back.
  await wait(1500)
  missing = await allHear(three, 30_000)
  gap = await silences(three)
  check('media server restarted: the voices come back by themselves', !missing.length, `${missing.join(', ')} ${await described(three)}`)
  check('within 10 s', gap < 10_000, `longest silence ${gap} ms`)

  // ---- 6. The whole machine restarts.
  await Promise.all([r.restartMedia({ down: 5000 }), r.restartServer({ down: 6000, signal: 'SIGKILL' })])
  await wait(1500)
  missing = await allHear(three, 45_000)
  gap = await silences(three)
  check('everything restarted: the voices come back by themselves', !missing.length, `${missing.join(', ')} ${await described(three)}`)
  check('within 20 s', gap < 20_000, `longest silence ${gap} ms`)
  const errors = three.flatMap((one) => one.errors.map((e) => `${one.name}: ${e}`)).filter((one) => !/roomID: RM_/.test(one))
  check('no page error', !errors.length, errors.slice(0, 4).join(' | '))
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close() }
finish()
