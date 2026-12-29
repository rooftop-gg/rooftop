// The server is replaced many times a day. Someone who presses a room, another room or « call » in those seconds is not
// ignored: the app says it is connecting, and they are in as soon as the server is back.
import { startRooftop, until, wait } from './harness.mjs'
import { allHear, caller, checks, enter, listen, placeId } from './calls.mjs'

const { check, finish } = checks()
const r = await startRooftop({ apart: true })
const seen = (one) => one.page.evaluate(() => { const { voiceNet, voice, home } = window.__rooftop; return { room: voice.channel, call: voice.call, net: voiceNet.status, home: home.connected, media: voice.mediaState, keys: voice.e2ee.status } })
try {
  const [ana, bob] = [await caller(r, 'Ana'), await caller(r, 'Bob')]
  await r.befriend(ana, bob)
  const lines = []
  ana.page.on('websocket', (line) => { if (/\/rtc\b/.test(line.url())) lines.push(new URL(line.url()).pathname) })
  await enter(r, ana)
  const room = (await seen(ana)).room
  const other = await ana.page.evaluate((room) => window.__rooftop.net.channels.find((c) => c.kind === 'voice' && c.id !== room)?.id, room)
  await bob.page.click('#spacerail [data-space-slug="hub"]')
  /** Pressed as one does, in the list of rooms. */
  const press = async (id) => {
    const name = await bob.page.evaluate((id) => window.__rooftop.net.channels.find((c) => c.id === id).name, id)
    await bob.page.locator('#contactbook .cb-room:not(.text-only) .cb-room-go', { hasText: name }).first().click()
  }

  /** The server goes away for 4 s, and `press` is done in the middle. */
  const whileAway = async (one, press) => {
    const back = r.restartServer({ down: 4000 })
    await until(async () => { const now = await seen(one); return now.net !== 'online' && !now.home }, 4000)
    await press()
    const during = await seen(one)
    await back
    return during
  }

  let during = await whileAway(bob, () => press(room))
  check('a room pressed while the server is away: connecting, not ignored', during.room === room && during.media !== 'connected', JSON.stringify(during))
  check('in the room once it is back', !!await until(async () => { const now = await seen(bob); return now.room === room && now.media === 'connected' && now.keys === 'active' }, 15_000), JSON.stringify(await seen(bob)))
  bob.placeId = await placeId(bob); await listen(bob)
  let missing = await allHear([ana, bob])
  check('and both hear each other', !missing.length, missing.join(', '))

  if (other) {
    during = await whileAway(bob, async () => {
      await press(other)
    })
    check('another room pressed while away: moved there', !!await until(async () => { const now = await seen(bob); return now.room === other && now.media === 'connected' }, 15_000), JSON.stringify(await seen(bob)))
    check('and seen there by the others, no longer in the first', !!await until(() => ana.page.evaluate(([id, other]) => window.__rooftop.voiceNet.members.get(id)?.voice?.channel === other, [bob.placeId, other]), 8000))
  } else console.log('one voice room only: moving is not tried')

  // Out of it while away: nobody is left there as a ghost once it is back.
  await whileAway(bob, () => bob.page.evaluate(() => window.__rooftop.voice.leave()))
  check('left while away: out for the others too', !!await until(() => ana.page.evaluate((id) => !window.__rooftop.voiceNet.members.get(id)?.voice?.channel, bob.placeId), 8000))

  await ana.page.evaluate(() => window.__rooftop.voice.leave())
  await wait(500)
  const started = Date.now()
  await bob.page.click('#spacerail .sr-dm')
  await bob.page.click(`#contactbook [data-friend="${ana.id}"]`)
  await whileAway(bob, () => bob.page.click('#call'))
  const rang = await until(() => ana.page.isVisible('#ringcard .answer'), 15_000)
  check('a friend called while the server is away: it rings once it is back', !!rang, `${((Date.now() - started) / 1000).toFixed(1)} s ${JSON.stringify(await seen(bob))}`)
  if (rang) {
    await ana.page.click('#ringcard .answer')
    check('and the call opens', !!await until(async () => { const [a, b] = [await seen(ana), await seen(bob)]; return a.media === 'connected' && b.media === 'connected' && a.keys === 'active' && b.keys === 'active' }, 20_000), `${JSON.stringify(await seen(ana))} ${JSON.stringify(await seen(bob))}`)
  }
  check('each way in to the sound is one the server opens', lines.length > 0 && lines.every((path) => !path.includes('/v1')), lines.join(' '))
  const errors = [ana, bob].flatMap((one) => one.errors.map((e) => `${one.name}: ${e}`)).filter((one) => !/roomID: RM_/.test(one))
  check('no page error', !errors.length, errors.slice(0, 4).join(' | '))
} catch (error) { check('ran to the end', false, String(error?.stack ?? error)) } finally { await r.close() }
finish()
