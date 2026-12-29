// Reports: what is kept, who is rung, decisions carried out, and how long a report is kept.
import { afterAll, expect, setDefaultTimeout, setSystemTime, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { start } from '../../host/start'
import { openReports } from '../../admin/reports'
import { adminKey, folder, folders, pass, passKey, person } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('a report keeps what was said, rings whoever runs the server, and their decision is carried out at once', async () => {
  const lines: { title: string; level: string; message: string; fields: { label: string; value: string }[] }[] = []
  const zenhook = Bun.serve({ port: 0, fetch: async (request) => { lines.push(await request.json() as (typeof lines)[number]); return new Response('ok') } })
  const before = process.env.ZENHOOK_URL
  process.env.ZENHOOK_URL = `http://localhost:${zenhook.port}/in`
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, decideEvery: 50, reportCooldownMs: 0 })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const bork = await person(server.port, 'y', { account: await pass('a-2', 'Bork') })
  const [l, b] = [await lea.next('welcome'), await bork.next('welcome')]
  const general = l.channels.find((channel) => channel.kind === 'text')!.id
  bork.send({ t: 'say', channel: general, text: 'something nobody should read' })
  const said = (await lea.next('message')).message

  // Never about oneself, never for a reason the rules do not name.
  lea.send({ t: 'report', why: 'hate', member: l.me })
  expect((await lea.next('error')).code).toBe('bad')
  lea.send({ t: 'report', why: 'boring' as never, message: said.id })
  expect((await lea.next('error')).code).toBe('bad')
  lea.send({ t: 'report', why: 'hate', message: said.id })
  await lea.next('reported')
  const [kept] = server.reports.list()
  expect(kept).toMatchObject({ why: 'hate', by: 'a-1', byName: 'Lea', about: 'a-2', aboutMember: b.me, aboutName: 'Bork', message: said.id, text: 'something nobody should read', state: 'open' })
  for (let wait = 0; !lines.length && wait < 120; wait += 1) await Bun.sleep(25)
  expect(lines[0]).toMatchObject({ title: 'Rooftop · User report', level: 'warning', message: `[hate] Report #${kept!.id} filed in hub. Open admin to review.` })
  expect(lines[0]!.fields).toContainEqual({ label: 'Act', value: `rooftop reports ${kept!.id} remove | bar | close | abuse` })

  // Taken back: gone for everyone in the place, and the report still says what it was.
  server.reports.ask(kept!.id, 'remove')
  expect((await bork.next('unsaid')).message).toBe(said.id)
  expect(server.store.history(general).messages).toHaveLength(0)
  expect(server.reports.get(kept!.id)).toMatchObject({ state: 'removed', asked: null, text: 'something nobody should read' })

  // Barred: out now, and turned away on any computer, until it is lifted.
  lea.send({ t: 'report', why: 'violence', member: b.me, detail: 'threatened in voice' })
  await lea.next('reported')
  const person2 = server.reports.list()[0]!
  expect(person2.text).toBe('threatened in voice')
  server.reports.ask(person2.id, 'bar')
  expect((await bork.next('refused')).reason).toBe('banned')
  expect((await (await person(server.port, 'z', { account: await pass('a-2', 'Bork') })).next('refused')).reason).toBe('banned')
  server.reports.ask(person2.id, 'lift')
  for (let wait = 0; server.reports.barred('a-2') && wait < 120; wait += 1) await Bun.sleep(25)
  await (await person(server.port, 'z', { account: await pass('a-2', 'Bork') })).next('welcome')

  // Twenty a day from one established person: enough for a bad evening, not enough to drown the ones who read them.
  // Written straight in: sent in one burst, they would meet the socket's own budget first (20 at once, then 10 a second).
  for (let n = server.reports.list(true).length; n < 20; n += 1) server.reports.add({ ...person2, why: 'spam', message: 9000 + n, files: [] })
  lea.send({ t: 'report', why: 'violence', member: b.me, detail: 'another threat' })
  expect((await lea.next('error')).code).toBe('slow_down')
  await server.stop()
  zenhook.stop()
  process.env.ZENHOOK_URL = before
})

test('one alert per reporter and thing until it is decided, except a report about a child', async () => {
  const lines: { title: string; fields: { label: string; value: string }[] }[] = []
  const zenhook = Bun.serve({ port: 0, fetch: async (request) => { lines.push(await request.json() as (typeof lines)[number]); return new Response('ok') } })
  const before = process.env.ZENHOOK_URL
  process.env.ZENHOOK_URL = `http://localhost:${zenhook.port}/in`
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, decideEvery: 50, reportCooldownMs: 0 })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const bork = await person(server.port, 'y', { account: await pass('a-2', 'Bork') })
  const [, b] = [await lea.next('welcome'), await bork.next('welcome')]
  const sent = async (why: string): Promise<void> => { lea.send({ t: 'report', why: why as never, member: b.me }); await lea.next('reported') }
  const rung = async (n: number): Promise<void> => { for (let wait = 0; lines.length < n && wait < 120; wait += 1) await Bun.sleep(25); await Bun.sleep(100) }

  // Six reasons in a row about the same person: thanked each time, one report and one alert (spam and other stay in
  // the place, with its owner and mods).
  for (const why of ['hate', 'sexual', 'violence', 'spam', 'other']) await sent(why)
  await rung(1)
  expect(server.reports.list()).toHaveLength(1)
  expect(lines).toHaveLength(1)
  // A child is never folded into another reason; a second one about a child is.
  await sent('child')
  await sent('child')
  await rung(2)
  expect(server.reports.list().map((one) => one.why)).toEqual(['child', 'hate'])
  expect(lines).toHaveLength(2)
  // Decided: the same person can be reported again.
  const [child, first] = server.reports.list()
  server.reports.ask(first!.id, 'close')
  server.reports.ask(child!.id, 'close')
  for (let wait = 0; server.reports.list().length && wait < 120; wait += 1) await Bun.sleep(25)
  await sent('hate')
  await rung(3)
  expect(lines).toHaveLength(3)
  await server.stop()
  zenhook.stop()
  process.env.ZENHOOK_URL = before
})

test('a fresh standalone account requires a short reason on profile reports and can be barred from the place', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, decideEvery: 50 })
  const ada = await person(server.port, 'Ada', { admin: adminKey(server) })
  const eve = await person(server.port, 'Eve')
  const [, e] = [await ada.next('welcome'), await eve.next('welcome')]
  ada.send({ t: 'report', why: 'violence', member: e.me, detail: '' })
  expect((await ada.next('error')).code).toBe('detail_required')
  ada.send({ t: 'report', why: 'violence', member: e.me, detail: 'no' })
  expect((await ada.next('error')).code).toBe('detail_required')
  ada.send({ t: 'report', why: 'violence', member: e.me, detail: 'threats in voice channel' })
  await ada.next('reported')
  const [kept] = server.reports.list()
  expect(kept).toMatchObject({ aboutMember: e.me, aboutName: 'Eve', text: 'threats in voice channel' })
  expect(kept!.about).toBeTruthy()
  server.reports.ask(kept!.id, 'bar')
  expect((await eve.next('refused')).reason).toBe('banned')
  expect(server.reports.barred(kept!.about!)).toBe(true)
  await server.stop()
})

const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; !ok() && i < 120; i += 1) await Bun.sleep(25)
}
async function withAlerts(
  fn: (server: ReturnType<typeof start>, lines: { title: string; level: string; message: string; fields: { label: string; value: string }[] }[]) => Promise<void>,
): Promise<void> {
  const lines: { title: string; level: string; message: string; fields: { label: string; value: string }[] }[] = []
  const zh = Bun.serve({ port: 0, fetch: async (req) => { lines.push(await req.json() as (typeof lines)[number]); return new Response('ok') } })
  const before = process.env.ZENHOOK_URL
  process.env.ZENHOOK_URL = `http://localhost:${zh.port}/in`
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, decideEvery: 50, reportCooldownMs: 0 })
  try { await fn(server, lines) } finally { await server.stop(); zh.stop(); process.env.ZENHOOK_URL = before }
}

test('new accounts (<24h) are capped at 2 reports/day, must explain profile reports, and low-trust profile alerts are downgraded', () => withAlerts(async (server, lines) => {
  const now = Date.now()
  const [fresh, fresh2, veteran, bork, cara] = await Promise.all([
    person(server.port, 'Fresh', { account: await pass('new-1', 'Fresh', { cat: now - 60_000 }) }),
    person(server.port, 'Fresh2', { account: await pass('new-2', 'Fresh2', { cat: now - 60_000 }) }),
    person(server.port, 'Vet', { account: await pass('vet-1', 'Vet', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'Bork', { account: await pass('tgt-1', 'Bork', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'Cara', { account: await pass('tgt-2', 'Cara', { cat: now - 48 * 3600_000 }) }),
  ])
  const [f1, , , b, c] = await Promise.all([fresh.next('welcome'), fresh2.next('welcome'), veteran.next('welcome'), bork.next('welcome'), cara.next('welcome')])
  bork.send({ t: 'say', channel: f1.channels.find((ch) => ch.kind === 'text')!.id, text: 'hello room' })
  const said = (await fresh.next('message')).message

  fresh.send({ t: 'report', why: 'hate', member: b.me, detail: '' })
  expect((await fresh.next('error')).code).toBe('detail_required')
  fresh.send({ t: 'report', why: 'child', member: b.me, detail: '   ok  ' })
  expect((await fresh.next('error')).code).toBe('detail_required')
  expect(server.reports.list()).toHaveLength(0)

  // Legacy omitted detail on child is accepted within 2/day cap and downgraded to low-trust warning.
  fresh.send({ t: 'report', why: 'child', member: b.me })
  await fresh.next('reported')
  await until(() => lines.length >= 1)
  expect(lines[0]).toMatchObject({ title: 'Rooftop · Low-trust report', level: 'warning' })
  expect(lines[0]!.fields).toContainEqual({ label: 'Trust', value: 'New account (<24h), profile-only (no message/media)' })

  fresh.send({ t: 'report', why: 'hate', member: c.me, detail: 'rude in voice room' })
  await fresh.next('reported')
  await until(() => lines.length >= 2)
  expect(lines[1]).toMatchObject({ title: 'Rooftop · Low-trust report', level: 'info' })

  // Third non-child report in 24h hits the 2/day cap, while `child` still has its own 2/day safety budget.
  fresh.send({ t: 'report', why: 'violence', message: said.id })
  expect((await fresh.next('error')).code).toBe('slow_down')
  fresh.send({ t: 'report', why: 'child', message: said.id })
  await fresh.next('reported')
  await until(() => lines.length >= 3)
  expect(lines[2]).toMatchObject({ title: 'Rooftop · User report', level: 'error' })
  // Third `child` report in 24h from a <24h account hits the 2/day child cap.
  fresh.send({ t: 'report', why: 'child', member: c.me, detail: 'third child report capped' })
  expect((await fresh.next('error')).code).toBe('slow_down')
  expect(server.reports.list()).toHaveLength(3)

  // High-trust `child` report on a message ALWAYS pages (never coalesced even during an active burst).
  fresh2.send({ t: 'report', why: 'child', message: said.id })
  await fresh2.next('reported')
  await until(() => lines.length >= 4)
  expect(lines[3]).toMatchObject({ title: 'Rooftop · Target report burst', level: 'error' })

  veteran.send({ t: 'report', why: 'child', member: c.me, detail: 'verified concern on profile' })
  await veteran.next('reported')
  await until(() => lines.length >= 5)
  expect(lines[4]).toMatchObject({ title: 'Rooftop · Target report burst', level: 'error' })
}))

test('abuse decision silently mutes reporter on strike 1, auto-bars on strike 2, and lift restores them', () => withAlerts(async (server, lines) => {
  const [troll, bork, cara, dave] = await Promise.all([
    person(server.port, 'Troll', { account: await pass('troll-1', 'Troll') }),
    person(server.port, 'Bork', { account: await pass('a-2', 'Bork') }),
    person(server.port, 'Cara', { account: await pass('a-3', 'Cara') }),
    person(server.port, 'Dave', { account: await pass('a-4', 'Dave') }),
  ])
  const [, b, c, d] = await Promise.all([troll.next('welcome'), bork.next('welcome'), cara.next('welcome'), dave.next('welcome')])

  troll.send({ t: 'report', why: 'child', member: b.me, detail: 'false accusation one' })
  await troll.next('reported')
  troll.send({ t: 'report', why: 'hate', member: c.me, detail: 'false accusation two' })
  await troll.next('reported')
  await until(() => lines.length >= 2)
  const [rep2, rep1] = server.reports.list()

  // Strike 1: silently mutes without barring; idempotent on repeat.
  server.reports.ask(rep1!.id, 'abuse')
  await until(() => server.reports.get(rep1!.id)?.state === 'abusive')
  expect(server.reports.isMutedReporter('troll-1')).toBe(true)
  expect(server.reports.abuseStrikes('troll-1')).toBe(1)
  expect(server.reports.barred('troll-1')).toBe(false)
  server.reports.ask(rep1!.id, 'abuse')
  await until(() => server.reports.get(rep1!.id)?.asked === null)
  expect(server.reports.abuseStrikes('troll-1')).toBe(1)

  // Muted reporter gets `reported`, 0 open rows, 0 room spam, 0 alerts; child archived silently as `muted` (capped at 2/24h).
  const openBefore = server.reports.list().length
  const roomBefore = server.store.roomReports('').length
  troll.send({ t: 'report', why: 'child', member: d.me, detail: 'trying to spam alerts' })
  await troll.next('reported')
  troll.send({ t: 'report', why: 'child', member: d.me, detail: 'second muted child spam' })
  await troll.next('reported')
  troll.send({ t: 'report', why: 'child', member: d.me, detail: 'third muted child spam capped' })
  await troll.next('reported')
  troll.send({ t: 'report', why: 'spam', member: d.me, detail: 'trying to spam room queue' })
  await troll.next('reported')
  await Bun.sleep(100)
  expect(server.reports.list().length).toBe(openBefore)
  expect(server.reports.list(true).filter((r) => r.state === 'muted' && r.by === 'troll-1')).toHaveLength(2)
  expect(server.store.roomReports('').length).toBe(roomBefore)
  expect(lines).toHaveLength(2)

  // Strike 2: auto-bars and kicks live sockets; lifting strike #1 drops strikes below 2 and lifts the abuse bar while keeping strike #2 mute.
  server.reports.ask(rep2!.id, 'abuse')
  expect((await troll.next('refused')).reason).toBe('banned')
  expect(server.reports.abuseStrikes('troll-1')).toBe(2)
  expect(server.reports.barred('troll-1')).toBe(true)
  expect((await (await person(server.port, 'TrollAgain', { account: await pass('troll-1', 'Troll') })).next('refused')).reason).toBe('banned')

  server.reports.ask(rep1!.id, 'lift')
  await until(() => !server.reports.barred('troll-1'))
  expect(server.reports.abuseStrikes('troll-1')).toBe(1)
  expect(server.reports.isMutedReporter('troll-1')).toBe(true)
  await (await person(server.port, 'TrollBack', { account: await pass('troll-1', 'Troll') })).next('welcome')

  server.reports.ask(rep2!.id, 'lift')
  await until(() => !server.reports.isMutedReporter('troll-1'))
  expect(server.reports.abuseStrikes('troll-1')).toBe(0)

  // Lifting an abusive report never lifts an unrelated bar; poller `abuse` never overwrites `barred`.
  const unrelatedBar = server.reports.add({ why: 'violence', by: 'a-2', byName: 'Bork', place: 'home', about: 'troll-1', aboutMember: null, aboutName: 'Troll', message: null, note: null, text: 'real violation', files: [] })!
  server.reports.bar('troll-1', unrelatedBar.id)
  const ownAbuse = server.reports.add({ why: 'hate', by: 'troll-1', byName: 'Troll', place: 'home', about: 'a-3', aboutMember: null, aboutName: 'Cara', message: null, note: null, text: 'false report', files: [] })!
  server.reports.ask(ownAbuse.id, 'abuse')
  await until(() => server.reports.get(ownAbuse.id)?.state === 'abusive')
  server.reports.ask(ownAbuse.id, 'lift')
  await until(() => server.reports.get(ownAbuse.id)?.state === 'lifted')
  expect(server.reports.barred('troll-1')).toBe(true)

  server.reports.done(unrelatedBar.id, 'barred')
  server.reports.ask(unrelatedBar.id, 'abuse')
  await until(() => server.reports.get(unrelatedBar.id)?.asked === null)
  expect(server.reports.get(unrelatedBar.id)?.state).toBe('barred')

  // Platform staff are never muted or auto-barred.
  server.admin.setRole('system', 'staff-1', 'team')
  const staffRep = server.reports.add({ why: 'hate', by: 'staff-1', byName: 'Mod', place: 'home', about: 'a-2', aboutMember: null, aboutName: 'Bork', message: null, note: null, text: 'mistaken report', files: [] })!
  server.reports.ask(staffRep.id, 'abuse')
  await until(() => server.reports.get(staffRep.id)?.state === 'abusive')
  expect(server.reports.isMutedReporter('staff-1')).toBe(false)
  expect(server.reports.barred('staff-1')).toBe(false)
}))

test('a report is kept a year, abuse strikes expire after 90 days, and barred reports stay protected from pruning', () => {
  const reports = openReports(folder())
  const about = { why: 'spam' as const, byName: 'Lea', place: 'home', aboutMember: null, aboutName: 'Bork', message: null, note: null, text: '', files: [] }
  setSystemTime(new Date('2026-01-01T12:00:00Z'))
  const old = reports.add({ ...about, by: 'a-1', about: 'a-2' })!
  const barring = reports.add({ ...about, by: 'a-1', about: 'a-3' })!
  const abusive = reports.add({ ...about, by: 'troll-9', about: 'a-5' })!
  reports.bar('a-3', barring.id)
  reports.markAbuse('troll-9', abusive.id)
  expect(reports.isMutedReporter('troll-9')).toBe(true)
  setSystemTime(new Date('2026-04-02T12:00:00Z'))
  expect(reports.isMutedReporter('troll-9')).toBe(false)
  expect(reports.abuseStrikes('troll-9')).toBe(0)
  setSystemTime(new Date('2027-01-02T12:00:00Z'))
  reports.add({ ...about, by: 'a-1', about: 'a-4' })
  expect(reports.get(old.id)).toBeNull()
  expect(reports.get(abusive.id)).toBeNull()
  expect(reports.get(barring.id)?.about).toBe('a-3')
  setSystemTime()
  reports.close()
})

test('default 30s anti-burst cooldown rejects rapid distinct reports with wait, while duplicates stay accepted', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, decideEvery: 50 })
  const [lea, bork, cara] = await Promise.all([
    person(server.port, 'Lea', { account: await pass('a-1', 'Lea') }),
    person(server.port, 'Bork', { account: await pass('a-2', 'Bork') }),
    person(server.port, 'Cara', { account: await pass('a-3', 'Cara') }),
  ])
  const [, b, c] = await Promise.all([lea.next('welcome'), bork.next('welcome'), cara.next('welcome')])
  lea.send({ t: 'report', why: 'hate', member: b.me, detail: 'first legitimate report', nonce: 'rep-1' })
  expect((await lea.next('reported')).nonce).toBe('rep-1')
  lea.send({ t: 'report', why: 'violence', member: b.me, detail: 'same incident repeated' })
  await lea.next('reported')
  // Distinct non-child target within 30s hits cooldown with wait and echoed nonce.
  lea.send({ t: 'report', why: 'hate', member: c.me, detail: 'second rapid report', nonce: 'rep-2' })
  const err = await lea.next('error')
  expect(err.code).toBe('slow_down')
  expect(err.nonce).toBe('rep-2')
  expect(err.wait).toBeGreaterThanOrEqual(1)
  expect(err.wait).toBeLessThanOrEqual(30)
  // `child` safety reports bypass the 30s anti-burst cooldown.
  lea.send({ t: 'report', why: 'child', member: c.me, detail: 'urgent child safety report', nonce: 'rep-3' })
  expect((await lea.next('reported')).nonce).toBe('rep-3')
  expect(server.reports.list()).toHaveLength(2)
  await server.stop()
})

test('linked-alt mute propagation silences <24h same-IP alts and same-device/email alts without muting established shared-IP peers', () => withAlerts(async (server, lines) => {
  const now = Date.now()
  const [troll, freshAlt, deviceAlt, roommate, victim] = await Promise.all([
    person(server.port, 'Troll', { account: await pass('troll-main', 'Troll', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'FreshAlt', { account: await pass('troll-alt', 'FreshAlt', { cat: now - 60_000 }) }),
    person(server.port, 'DevAlt', { account: await pass('troll-dev-alt', 'DevAlt', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'Roommate', { account: await pass('roommate-1', 'Roommate', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'Victim', { account: await pass('victim-1', 'Victim', { cat: now - 48 * 3600_000 }) }),
  ])
  const [, , , , v] = await Promise.all([troll.next('welcome'), freshAlt.next('welcome'), deviceAlt.next('welcome'), roommate.next('welcome'), victim.next('welcome')])
  server.admin.recordSignal('troll-main', 'ip', '198.51.100.7')
  server.admin.recordSignal('troll-alt', 'ip', '198.51.100.7')
  server.admin.recordSignal('roommate-1', 'ip', '198.51.100.7')
  server.admin.recordSignal('troll-main', 'device', 'dev-shared-xyz')
  server.admin.recordSignal('troll-dev-alt', 'device', 'dev-shared-xyz')

  troll.send({ t: 'report', why: 'hate', member: v.me, detail: 'bogus troll report' })
  await troll.next('reported')
  await until(() => lines.length >= 1)
  const [rep] = server.reports.list()
  server.reports.ask(rep!.id, 'abuse')
  await until(() => server.reports.get(rep!.id)?.state === 'abusive')

  freshAlt.send({ t: 'report', why: 'hate', member: v.me, detail: 'fresh IP alt evasion' })
  await freshAlt.next('reported')
  deviceAlt.send({ t: 'report', why: 'hate', member: v.me, detail: 'same device alt non-child evasion' })
  await deviceAlt.next('reported')
  await Bun.sleep(100)
  expect(server.reports.list()).toHaveLength(0)
  expect(lines).toHaveLength(1)

  // Shared-device alt filing a `child` report is NOT silently dropped; it is stored as low-trust warning.
  deviceAlt.send({ t: 'report', why: 'child', member: v.me, detail: 'shared device child safety report' })
  await deviceAlt.next('reported')
  await until(() => lines.length >= 2)
  expect(lines[1]).toMatchObject({ title: 'Rooftop · Low-trust report', level: 'warning' })

  server.reports.bar('unrelated-banned', 999)
  server.admin.recordSignal('unrelated-banned', 'ip', '198.51.100.7')
  roommate.send({ t: 'report', why: 'hate', member: v.me, detail: 'legitimate report from roommate' })
  await roommate.next('reported')
  await until(() => lines.length >= 3)
  expect(server.reports.list()).toHaveLength(2)
}))

test('target burst coalescing keeps all reports in DB, suppresses duplicate pings, and sends one burst summary at 3 reporters', () => withAlerts(async (server, lines) => {
  const now = Date.now()
  const [r1, r2, r3, r4, target] = await Promise.all([
    person(server.port, 'R1', { account: await pass('rep-1', 'R1', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'R2', { account: await pass('rep-2', 'R2', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'R3', { account: await pass('rep-3', 'R3', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'R4', { account: await pass('rep-4', 'R4', { cat: now - 48 * 3600_000 }) }),
    person(server.port, 'Target', { account: await pass('tgt-brigade', 'Target', { cat: now - 48 * 3600_000 }) }),
  ])
  const [, , , , tgt] = await Promise.all([r1.next('welcome'), r2.next('welcome'), r3.next('welcome'), r4.next('welcome'), target.next('welcome')])
  for (const who of [r1, r2, r3, r4]) { who.send({ t: 'report', why: 'hate', member: tgt.me, detail: 'brigade report on target' }); await who.next('reported') }
  await until(() => lines.length >= 2)
  await Bun.sleep(100)
  expect(server.reports.list()).toHaveLength(4)
  expect(lines).toHaveLength(2)
  expect(lines[0]!.title).toBe('Rooftop · User report')
  expect(lines[1]!.title).toBe('Rooftop · Target report burst')
  expect(lines[1]!.fields).toContainEqual({ label: 'Burst', value: '3 distinct reporters on same target in 10 min' })

  const [fresh, tgt2] = await Promise.all([
    person(server.port, 'FreshBurst', { account: await pass('fresh-b', 'FreshBurst', { cat: now - 60_000 }) }),
    person(server.port, 'Target2', { account: await pass('tgt-esc', 'Target2', { cat: now - 48 * 3600_000 }) }),
  ])
  const [, t2] = await Promise.all([fresh.next('welcome'), tgt2.next('welcome')])
  fresh.send({ t: 'report', why: 'hate', member: t2.me, detail: 'low trust profile report' })
  await fresh.next('reported')
  await until(() => lines.length >= 3)
  expect(lines[2]!.level).toBe('info')
  r1.send({ t: 'report', why: 'hate', member: t2.me, detail: 'established hate report' })
  await r1.next('reported')
  await until(() => lines.length >= 4)
  expect(lines[3]!.level).toBe('warning')
  r2.send({ t: 'report', why: 'violence', member: t2.me, detail: 'credible established violence escalation' })
  await r2.next('reported')
  await until(() => lines.length >= 5)
  expect(lines[4]!.level).toBe('warning')
}))

test('the reasons an old iPhone app sends are taken, in a channel and in private', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, decideEvery: 50, reportCooldownMs: 0 })
  const lea = await person(server.port, 'x', { account: await pass('a-1', 'Lea'), admin: adminKey(server) })
  const bork = await person(server.port, 'y', { account: await pass('a-2', 'Bork') })
  const general = (await lea.next('welcome')).channels.find((channel) => channel.kind === 'text')!.id
  await bork.next('welcome')
  for (const [sent, kept] of [['harassment', 'hate'], ['abuse', 'other']] as const) {
    bork.send({ t: 'say', channel: general, text: `bad words, ${sent}` })
    const said = (await lea.next('message', (m) => m.message.text === `bad words, ${sent}`)).message
    lea.send({ t: 'report', why: sent as never, channel: general, message: said.id, member: said.author })
    await lea.next('reported')
    expect(server.store.roomReports(general).find((one) => one.message === said.id)?.why).toBe(kept)
  }
  await server.stop()
})
