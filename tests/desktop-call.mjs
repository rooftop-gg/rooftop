// The desktop app in a call with the web, through what breaks calls: an update of the server, its sudden death, the
// media server's, both at once. After each, everyone hears everyone again, with nothing pressed.
// The app is this machine's (`cargo build -p rooftop-native`), or one on a Windows PC or a Mac: see `tests/desktop.mjs`.
import { until, wait } from './harness.mjs'
import { startDesktop } from './desktop.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { caller, checks, enter, hears, longestSilence, orders, steadily } from './calls.mjs'

const { check, finish } = checks()
// Through the server's own door, as on a server that is not ours: gone, it takes the way to the media server with it.
const r = await startDesktop({ apart: { door: true }, desktopArgs: ['--test-tone'] })
const { desk } = r
const seconds = (since) => `${((Date.now() - since) / 1000).toFixed(1)} s`

/**
 * What the app hears, asked ten times a second: decrypted and decoded, or it counts for nothing. It answers with the
 * loudest since it was last asked, so an answer that is late is no silence: only the answers that heard nothing are.
 */
const ear = { heardAt: 0, quietSince: null, worst: 0, asked: Date.now(), busy: false }
const LOUD = 300
const listening = setInterval(async () => {
  if (ear.busy) return
  ear.busy = true
  const { heard } = await desk.state()
  ear.busy = false
  const now = Date.now()
  if (heard > LOUD) { ear.heardAt = now; ear.quietSince = null } else if (ear.heardAt) {
    ear.quietSince ??= ear.asked
    ear.worst = Math.max(ear.worst, now - ear.quietSince)
  }
  ear.asked = now
}, 100)
const deskSilence = () => { const { worst } = ear; ear.worst = 0; return worst }

try {
  await desk.signIn('Bureau')
  await desk.click({ id: 'flc-skip' }, 5000).catch(() => undefined)
  const [nina, ben] = [await caller(r, 'Nina'), await caller(r, 'Ben')]
  await desk.click({ id: 'rail-space-hub' })
  await enter(r, nina)
  const room = await nina.page.evaluate(() => window.__rooftop.voice.channel)
  if (!await desk.until((s) => s.channels.some((c) => c.id === room))) throw new Error('the room is not on the desktop')
  await desk.click({ id: `room-row-${room}` })
  const me = await desk.until((s) => s.voice === room && s.me)
  await enter(r, ben)

  const bureau = { name: 'the desktop', placeId: me }
  const web = [nina, ben]
  /** Everyone hears everyone: the web each voice by its owner, the desktop the sum of the others, with the keys of all. */
  const all = async (ms = 20_000) => {
    const since = Date.now()
    const missing = await steadily(async () => {
      const now = []
      for (const one of web) {
        for (const other of [bureau, ...web]) if (other !== one && !await hears(one, other.placeId)) now.push(`${one.name} does not hear ${other.name}`)
        if (!await one.page.evaluate(() => window.__rooftop.voiceNet.status === 'online')) now.push(`${one.name} is not back at the server`)
      }
      const { voice, connected, voice_e2ee: keys } = await desk.state()
      if (connected !== 'Online') now.push(`the desktop is not back at the server: ${connected}`)
      if (voice !== room) now.push('the desktop is out of the call')
      if (Date.now() - ear.heardAt > 700) now.push('the desktop hears nobody')
      if (keys?.status !== 'active' || keys.verifiedMembers?.length !== 3) now.push(`the desktop's keys: ${keys?.status} ${keys?.verifiedMembers?.length}`)
      return now
    }, ms)
    return { ok: !missing.length, took: seconds(since + 2000), missing: missing.join(', ') }
  }
  /** The longest anyone went without the others, since last asked, and who. */
  const silence = async () => {
    let worst = { ms: deskSilence(), who: 'the desktop heard nobody' }
    for (const one of web) for (const other of [bureau, ...web]) if (other !== one) {
      const ms = await longestSilence(one, other.placeId)
      if (ms > worst.ms) worst = { ms, who: `${one.name} did not hear ${other.name}` }
    }
    return worst
  }
  const said = (now) => (now.ok ? now.took : `${now.took}: ${now.missing}`)

  let now = await all(30_000)
  check('the desktop and the web hear each other', now.ok, said(now))

  await silence()
  await r.restartServer()
  now = await all()
  let gap = await silence()
  check('the server updated: the voices never stopped', now.ok && gap.ms < 1200, `${said(now)}, longest silence ${gap.ms} ms, ${gap.who}`)

  await silence()
  const crash = Date.now()
  await r.restartServer({ down: 8000, signal: 'SIGKILL' })
  now = await all(30_000)
  gap = await silence()
  check('the server dead for 8 s: everyone hears everyone again', now.ok, said(now))
  // Until the keys of after are everyone's: each is back within a second of the first, who makes new ones.
  check('and the voices stopped less than 3 s', gap.ms < 3000, `${gap.ms} ms, ${gap.who}`)
  if (gap.ms >= 3000) console.log([`     the web's orders about the keys, in seconds after the crash (the desktop is ${me}, Nina ${nina.placeId}, Ben ${ben.placeId}):`, ...await orders(web, crash)].join('\n     '))

  await r.restartMedia({ down: 5000 })
  now = await all(30_000)
  check('the media server dead for 5 s: everyone hears everyone again', now.ok, said(now))

  await Promise.all([r.restartServer({ down: 4000, signal: 'SIGKILL' }), r.restartMedia({ down: 6000 })])
  now = await all(45_000)
  check('both dead at once: everyone hears everyone again', now.ok, said(now))

  // What one does while the server is away is done as soon as it is back.
  const back = r.restartServer({ down: 5000, signal: 'SIGKILL' })
  await wait(1000)
  await desk.click({ id: 'udock-leave' })
  await back
  check('left while the server was away: out for the others too', !!await until(() => nina.page.evaluate((id) => window.__rooftop.voiceNet.status === 'online' && !window.__rooftop.voiceNet.members.get(id)?.voice, me), 20_000))
  const again = r.restartServer({ down: 5000, signal: 'SIGKILL' })
  await wait(1000)
  await desk.click({ id: `room-row-${room}` })
  await again
  now = await all(30_000)
  check('a room pressed while the server was away: in it once it is back', now.ok, said(now))
} catch (error) {
  check('ran to the end', false, `${error?.stack ?? error}\n${desk.log().slice(-1500)}`)
} finally {
  mkdirSync('dist/shots', { recursive: true })
  writeFileSync('dist/shots/desktop-call.log', desk.log())
  clearInterval(listening)
  await r.close()
}
finish()
