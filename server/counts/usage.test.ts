import { Database } from 'bun:sqlite'
import { afterAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import type { AdminUsage } from '../admin/types'
import { start } from '../host/start'
import { DAY, MINUTE, Seats, WEEK, dayOf, groupsOf, openUsage, weekOf } from './usage'

const HOUR = 60 * MINUTE

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-usage-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

// A Wednesday, noon UTC.
const T = Date.parse('2026-12-09T12:00:00Z')

test('a seat in voice is written from entry to exit, and time together only while two are there', () => {
  const dir = folder()
  const usage = openUsage(dir, T)
  usage.enter('acc-a', 'place:hub/lobby', T)
  usage.enter('acc-a', 'place:hub/lobby', T + MINUTE) // said again: still the same seat
  usage.enter('acc-b', 'place:hub/lobby', T + 2 * MINUTE)
  usage.leave('acc-b', 'place:hub/lobby', T + 14 * MINUTE)
  usage.leave('acc-a', 'place:hub/lobby', T + 20 * MINUTE)
  usage.leave('acc-a', 'place:hub/lobby', T + 30 * MINUTE) // already out
  usage.close(T + 31 * MINUTE)
  const db = new Database(join(dir, 'usage.db'), { readonly: true })
  const spans = db.query('SELECT person, room, started, ended, live FROM voice_spans ORDER BY id').all() as { person: string; room: string; started: number; ended: number; live: number }[]
  expect(spans.map((one) => [one.person, one.ended - one.started, one.live])).toEqual([['acc-a', 20 * MINUTE, 0], ['acc-b', 12 * MINUTE, 0]])
  // The room is a hash, never its name.
  expect(spans[0]!.room).toMatch(/^[0-9a-f]{24}$/)
  const together = db.query('SELECT started, ended, people, accounts FROM together').all() as { started: number; ended: number; people: number; accounts: string }[]
  expect(together).toEqual([{ started: T + 2 * MINUTE, ended: T + 14 * MINUTE, people: 2, accounts: 'acc-a,acc-b' }])
  db.close()
})

test('a server that dies leaves its open rows ended at the last minute it was alive', () => {
  const dir = folder()
  // Use a real child process: exiting releases the OS handles without running usage.close(),
  // and leaves the live rows on disk exactly as an abrupt server exit would.
  const crash = Bun.spawnSync({
    cmd: [process.execPath, '-e', `
      import { openUsage, MINUTE } from ${JSON.stringify(new URL('./usage.ts', import.meta.url).href)}
      const at = ${T}
      const usage = openUsage(${JSON.stringify(dir)}, at)
      usage.enter('acc-a', 'call:x', at)
      usage.enter('acc-b', 'call:x', at)
      usage.tick(at + MINUTE)
      usage.tick(at + 12 * MINUTE)
      process.exit(0)
    `],
    stdout: 'pipe', stderr: 'pipe', timeout: 5000,
  })
  expect(crash.exitCode, crash.stderr.toString()).toBe(0)
  // Next start closes what it finds open.
  const again = openUsage(dir, T + 60 * MINUTE)
  const db = new Database(join(dir, 'usage.db'), { readonly: true })
  expect(db.query('SELECT count(*) AS n FROM voice_spans WHERE live = 1').get()).toEqual({ n: 0 })
  expect(db.query('SELECT ended FROM voice_spans').all()).toEqual([{ ended: T + 12 * MINUTE }, { ended: T + 12 * MINUTE }])
  expect(db.query('SELECT ended, live FROM together').all()).toEqual([{ ended: T + 12 * MINUTE, live: 0 }])
  expect(db.query('SELECT ended, live FROM metric_seats ORDER BY id').all()).toEqual([{ ended: T + 12 * MINUTE, live: 0 }, { ended: T + 12 * MINUTE, live: 0 }])
  db.close()
  // What was together before the crash still counts.
  const week = again.report(T + 61 * MINUTE).weeks.at(-1)!
  expect(week).toMatchObject({ groups: 1, people: 2, minutes: 24, voicers: 2, rooms: 1 })
  again.close(T + 61 * MINUTE)
})

test('a seat open right now counts until now', () => {
  const usage = openUsage(folder(), T)
  usage.enter('acc-a', 'place:hub/r', T)
  usage.enter('acc-b', 'place:hub/r', T)
  const report = usage.report(T + 11 * MINUTE)
  expect(report.live).toEqual({ people: 2, rooms: 1 })
  expect(report.weeks.at(-1)).toMatchObject({ groups: 1, people: 2, minutes: 22 })
  expect(report.days.at(-1)).toMatchObject({ day: '2026-12-09', minutes: 22, voicers: 2, rooms: 1 })
  usage.close(T + 11 * MINUTE)
})

test('North Star: groups linked by ten minutes together in the week', () => {
  const from = weekOf(T)
  const to = from + WEEK
  const at = (minutes: number): number => from + DAY + minutes * MINUTE
  const moments = [
    // Five friends in one room for 30 min: one group of five, not ten pairs.
    { started: at(0), ended: at(30), accounts: 'a,b,c,d,e' },
    // Two who only crossed for 6 min, then 3 more min another day: 9 min, not enough.
    { started: at(100), ended: at(106), accounts: 'f,g' },
    { started: at(2000), ended: at(2003), accounts: 'f,g' },
    // Two who spent 4 + 7 min in two different calls: 11 min, a group.
    { started: at(200), ended: at(204), accounts: 'h,i' },
    { started: at(3000), ended: at(3007), accounts: 'h,i' },
    // Already counted with the first group: j joins it through e.
    { started: at(400), ended: at(420), accounts: 'e,j' },
    // Before the week: it does not count, and the part inside is too short.
    { started: from - 30 * MINUTE, ended: from + 5 * MINUTE, accounts: 'k,l' },
  ]
  expect(groupsOf(moments, from, to)).toEqual({ groups: 2, people: 8 })
  expect(groupsOf([], from, to)).toEqual({ groups: 0, people: 0 })
})

test('the first week of a sign-up: voice, time with someone and coming back, nothing from after it', () => {
  const dir = folder()
  const usage = openUsage(dir, T)
  // Met for 30 minutes, of which 20 in the first week of `late`.
  const late = T - 7 * DAY + 20 * MINUTE
  usage.enter('late', 'call:x', T)
  usage.enter('friend', 'call:x', T)
  usage.leave('late', 'call:x', T + 30 * MINUTE)
  usage.leave('friend', 'call:x', T + 30 * MINUTE)
  usage.enter('alone', 'call:y', T)
  usage.leave('alone', 'call:y', T + MINUTE)
  usage.enter('after', 'call:z', T + 60 * MINUTE)
  usage.leave('after', 'call:z', T + 61 * MINUTE)
  const db = new Database(join(dir, 'usage.db'))
  const opened = db.query("INSERT INTO app_days VALUES (?, ?, '1', 'web')")
  opened.run('friend', new Date(T + 7 * DAY).toISOString().slice(0, 10))
  opened.run('alone', new Date(T + 6 * DAY).toISOString().slice(0, 10))
  db.close()
  const { since, weeks } = usage.firstWeeks([
    { account: 'late', at: late }, { account: 'friend', at: T }, { account: 'alone', at: T },
    { account: 'after', at: T - 7 * DAY }, { account: 'never', at: T },
  ], T + 8 * DAY)
  expect(since).toBe(T)
  expect(Object.fromEntries(weeks)).toEqual({
    late: { voice: true, togetherMs: 20 * MINUTE, back: false },
    friend: { voice: true, togetherMs: 30 * MINUTE, back: true },
    alone: { voice: true, togetherMs: 0, back: false },
    after: { voice: false, togetherMs: 0, back: false },
    never: { voice: false, togetherMs: 0, back: false },
  })
  usage.close(T + 8 * DAY)
  const fresh = openUsage(folder(), T)
  expect(fresh.firstWeeks([], T)).toEqual({ since: null, weeks: new Map() })
  fresh.close(T)
})

test('the weekly report: groups, minutes, active rooms, and versions', () => {
  const usage = openUsage(folder(), T)
  const monday = weekOf(T)
  // Last week: a pair for 15 minutes.
  usage.enter('a', 'call:ab', monday - 2 * DAY)
  usage.enter('b', 'call:ab', monday - 2 * DAY)
  usage.leave('a', 'call:ab', monday - 2 * DAY + 15 * MINUTE)
  usage.leave('b', 'call:ab', monday - 2 * DAY + 15 * MINUTE)
  // This week: a trio for 20 minutes, someone alone for an hour.
  for (const one of ['c', 'd', 'e']) usage.enter(one, 'place:hub/x', monday + 60 * MINUTE)
  for (const one of ['c', 'd', 'e']) usage.leave(one, 'place:hub/x', monday + 80 * MINUTE)
  usage.enter('f', 'place:hub/y', monday)
  usage.leave('f', 'place:hub/y', monday + 60 * MINUTE)
  usage.appDay('c', '655.0.0', 'desktop-rust', T)
  usage.appDay('c', '655.0.0', 'desktop-rust', T)
  usage.appDay('d', '655.0.0', 'desktop-rust', T)
  usage.appDay('e', '', 'web', T)
  const report = usage.report(T)
  expect(report.weeks).toHaveLength(12)
  expect(report.weeks.at(-1)).toMatchObject({ week: '2026-12-07', groups: 1, people: 3, minutes: 120, voicers: 4, rooms: 1 })
  expect(report.weeks.at(-2)).toMatchObject({ week: '2026-11-30', groups: 1, people: 2, minutes: 30, voicers: 2, rooms: 1 })
  expect(report.versions).toEqual([{ version: '655.0.0', platform: 'desktop-rust', people: 2 }, { version: '?', platform: 'web', people: 1 }])
  expect(report.since).toBe('2026-12-05')
  usage.close(T)
})

test('raw rows older than the keeping time are purged', () => {
  const dir = folder()
  const usage = openUsage(dir, T)
  usage.enter('a', 'call:old', T)
  usage.leave('a', 'call:old', T + MINUTE)
  usage.appDay('a', '1', 'web', T)
  usage.close(T)
  openUsage(dir, T + 500 * DAY).close(T + 500 * DAY)
  const db = new Database(join(dir, 'usage.db'), { readonly: true })
  expect(db.query('SELECT (SELECT count(*) FROM voice_spans) + (SELECT count(*) FROM app_days) AS n').get()).toEqual({ n: 0 })
  db.close()
})

test('Seats says every move, whatever way a seat is taken or let go', () => {
  const moves: [string, string | null, string | null][] = []
  const seats = new Seats<{ channel: string; muted?: boolean }>((id, from, to) => moves.push([id, from, to]))
  seats.set('m1', { channel: 'a' })
  seats.set('m1', { channel: 'a', muted: true }) // a mute is not a move
  seats.set('m1', { channel: 'b' })
  seats.set('m2', { channel: 'b' })
  seats.delete('m1')
  seats.delete('m1')
  seats.clear()
  expect(moves).toEqual([['m1', null, 'a'], ['m1', 'a', 'b'], ['m2', null, 'b'], ['m1', 'b', null], ['m2', 'b', null]])
  expect(seats.size).toBe(0)
})

test('the Usage tab: staff only, with retention J1/J7 by week of first day', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
  const b64 = (data: string): string => Buffer.from(data).toString('base64url')
  const pass = async (sub: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name: sub, aud: 'new.places.test', exp: Date.now() / 1000 + 300 }))}`
    return `${body}.${Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body))).toString('base64url')}`
  }
  // Days the front desk already counted: someone there from the first day (not new), and three who came 10 days ago.
  const data = folder()
  mkdirSync(join(data, 'home'), { recursive: true })
  const seed = new Database(join(data, 'home', 'home.db'), { create: true })
  seed.exec('CREATE TABLE activity_days (account TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (account, day))')
  const now = Date.now()
  const ago = (days: number): string => dayOf(now - days * DAY)
  const rows: [string, number][] = [['old', 30], ['old', 9], ['a1', 10], ['a1', 9], ['a1', 3], ['a2', 10], ['a3', 10], ['a3', 9]]
  for (const [account, days] of rows) seed.query('INSERT INTO activity_days VALUES (?, ?)').run(account, ago(days))
  seed.close()
  const server = start({
    port: 0,
    data,
    quiet: true,
    media: false,
    places: 'places.test',
    accountKey,
    reconcileEvery: 0,
    adminExtension: ({ office, helpers }) => ({
      ui: {
        hash: 'usage-test',
        subtabsHtml: { metrics: '<button type="button" class="chip" data-tab="usage">Usage</button>' },
      },
      route: ({ url, actor, json }, path) => {
        if (path !== '/api/admin/usage') return null
        if (!office.team.hasPermission(actor, 'users.view')) return json({ error: 'forbidden' }, 403)
        const view = url.searchParams.get('view')
        if (view === 'individual') {
          if (!office.team.hasPermission(actor, 'roles.manage')) return json({ error: 'forbidden' }, 403)
          const q = helpers.metricQuery(url.searchParams.get('platform'), url.searchParams.get('period'))
          if (!q || q.period === 'live') return json({ error: 'invalid' }, 400)
          const nowTs = Date.now()
          const days = q.period === '7d' ? 7 : q.period === '30d' ? 30 : 365
          const raw = office.hooks.individualUsage?.(q.platform as 'all' | 'desktop' | 'web' | 'ios' | 'android', nowTs - days * DAY, nowTs)
          const individual = raw ? { ...raw, users: raw.users.map(({ account, ...rest }) => ({ name: office.hooks.nameOf(account) || account, ...rest })) } : null
          return json({ individual })
        }
        if (url.searchParams.has('platform') || url.searchParams.has('period')) {
          const q = helpers.metricQuery(url.searchParams.get('platform'), url.searchParams.get('period'))
          if (!q) return json({ error: 'invalid' }, 400)
          return json({ filtered: office.hooks.filteredUsage?.(q.platform as 'all' | 'desktop' | 'web' | 'ios' | 'android', q.period as 'live' | '24h' | '7d' | '30d' | '90d' | '1y' | 'total') })
        }
        return json({ usage: office.hooks.usage?.() })
      },
    }),
  })
  const known = new Database(join(data, 'home', 'home.db'))
  for (const account of ['old', 'a1', 'a2', 'a3']) known.query('INSERT INTO people (account, name, name_key, seen) VALUES (?1, ?1, ?1, ?2)').run(account, now)
  known.query("UPDATE people SET name='Ada' WHERE account='a1'").run()
  known.close()
  server.admin.setRole('system', 'acc-boss', 'team')
  const ask = async (who: string): Promise<Response | null> => server.admin.handle(
    new Request('https://new.places.test/api/admin/usage', { headers: { authorization: `Bearer ${await pass(who)}` } }),
    new URL('https://new.places.test/api/admin/usage'),
  )
  expect((await ask('acc-nobody'))?.status).toBe(403)
  const answer = await ask('acc-boss')
  expect(answer?.status).toBe(200)
  const filtered = async (who: string, search: string) => {
    const url = new URL('https://new.places.test/api/admin/usage?' + search)
    return server.admin.handle(new Request(url.toString(), { headers: { authorization: 'Bearer ' + await pass(who) } }), url)
  }
  expect((await filtered('acc-nobody','platform=all&period=7d'))?.status).toBe(403)
  expect((await filtered('acc-boss','platform=invalid&period=7d'))?.status).toBe(400)
  expect((await filtered('acc-boss','view=individual&period=7d'))?.status).toBe(403)
  server.admin.setRole('system', 'acc-owner-activity', 'owner')
  expect((await filtered('acc-owner-activity','view=individual&period=live'))?.status).toBe(400)
  const personal = await filtered('acc-owner-activity','view=individual&platform=all&period=30d')
  expect(personal?.status).toBe(200)
  const individualBody=await personal!.json() as {individual:{users:object[];platform:string}}
  expect(individualBody.individual.platform).toBe('all')
  expect(individualBody.individual.users).toContainEqual(expect.objectContaining({name:'Ada'}))
  expect(individualBody.individual.users.every(r=>!('account' in r))).toBe(true)
  const newReport = await filtered('acc-boss','platform=desktop&period=30d')
  expect(newReport?.status).toBe(200)
  const body = await newReport!.json() as { filtered: { platform:string; period:string; partial:{active:boolean} } }
  expect(body.filtered).toMatchObject({platform:'desktop',period:'30d',partial:{active:true}})
  const { usage } = await answer!.json() as { usage: AdminUsage }
  expect(usage.weeks).toHaveLength(12)
  expect(usage.activity?.since).toBe(ago(30))
  const cohort = usage.activity!.weeks.find((week) => week.week === dayOf(weekOf(now - 10 * DAY)))!
  // a1 came back the day after and on the 7th day, a3 only the day after, a2 never; "old" is not new.
  expect(cohort).toMatchObject({ fresh: 3, d1: 67, d7: 33 })
  expect(usage.numbers).toMatchObject({ dau: 0, mau: 4 })
  // The page has its tab, for staff, and auth-gates /admin/admin.js.
  const page = await server.admin.handle(new Request('https://new.places.test/admin', { headers: { authorization: `Bearer ${await pass('acc-boss')}` } }), new URL('https://new.places.test/admin'))
  const html = await page!.text()
  expect(html).toContain('data-tab="usage"')
  expect((await server.admin.handle(new Request('https://new.places.test/admin/admin.js'), new URL('https://new.places.test/admin/admin.js')))?.status).toBe(401)
  const scriptRes = await server.admin.handle(new Request('https://new.places.test/admin/admin.js', { headers: { authorization: `Bearer ${await pass('acc-boss')}` } }), new URL('https://new.places.test/admin/admin.js'))
  expect(scriptRes?.status).toBe(200)
  expect(usage.ratings).toEqual({ week: { avg: null, count: 0, asks: 0 }, prev: { avg: null, count: 0, asks: 0 }, dist: [0, 0, 0, 0, 0, 0], words: [], versions: [] })
  // The page's own script is valid JavaScript.
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) expect(() => new Function(code!)).not.toThrow()
  await server.stop()
})

test('graceful hosted server shutdown immediately releases SQLite files, including the account service', async () => {
  const data = folder()
  const server = start({ port: 0, data, quiet: true, media: false, places: 'shutdown.places.test', accountService: true, reconcileEvery: 0 })
  try {
    server.admin.setRole('system', 'acc-shutdown-test', 'team')
    server.admin.recordSignal('acc-shutdown-test', 'ip', '192.0.2.10')
    expect(server.admin.effectiveRole('acc-shutdown-test')).toBe('team')
  } finally {
    await server.stop()
  }
  // Don't skip Windows, force GC or retry: outstanding handles must be gone when stop resolves.
  expect(() => rmSync(data, { recursive: true, force: true })).not.toThrow()
})

test('the note is asked after 10 s in voice with someone, never alone, and the session is used once', () => {
  const S = 1000
  const usage = openUsage(folder(), T)
  usage.appDay('acc-a', '655', 'desktop-rust', T)
  // Alone for 10 min: never.
  usage.enter('acc-a', 'place:hub/r', T)
  usage.leave('acc-a', 'place:hub/r', T + 10 * MINUTE)
  expect(usage.voiceLeft('acc-a', T + 10 * MINUTE)).toBeNull()
  // With someone for 9 s, then alone: not enough.
  usage.enter('acc-a', 'place:hub/r', T + 20 * MINUTE)
  usage.enter('acc-b', 'place:hub/r', T + 20 * MINUTE)
  usage.leave('acc-b', 'place:hub/r', T + 20 * MINUTE + 9 * S)
  usage.leave('acc-a', 'place:hub/r', T + 25 * MINUTE)
  expect(usage.voiceLeft('acc-a', T + 25 * MINUTE)).toBeNull()
  // 6 s in one room, then 4 more in a call, moving between them: one session, 10 s with others, asked (left fast: that is the point).
  usage.enter('acc-a', 'place:hub/r', T + 30 * MINUTE)
  usage.enter('acc-b', 'place:hub/r', T + 30 * MINUTE)
  usage.leave('acc-a', 'place:hub/r', T + 30 * MINUTE + 6 * S)
  usage.enter('acc-a', 'call:x', T + 30 * MINUTE + 8 * S)
  usage.enter('acc-c', 'call:x', T + 30 * MINUTE + 8 * S)
  usage.leave('acc-a', 'call:x', T + 30 * MINUTE + 12 * S)
  const ask = usage.voiceLeft('acc-a', T + 30 * MINUTE + 12 * S)
  expect(ask).toMatch(/^[\w-]{22}$/)
  // Signing out right after: that session already decided.
  expect(usage.rateCheck('acc-a', T + 31 * MINUTE)).toBeNull()
  // Still seated, 10 s with someone: closing the app now asks, once.
  usage.enter('acc-d', 'call:v', T + 40 * MINUTE)
  usage.enter('acc-e', 'call:v', T + 40 * MINUTE)
  expect(usage.rateCheck('acc-d', T + 40 * MINUTE + 10 * S)).not.toBeNull()
  expect(usage.rateCheck('acc-d', T + 40 * MINUTE + 10 * S)).toBeNull()
  usage.leave('acc-d', 'call:v', T + 45 * MINUTE)
  expect(usage.voiceLeft('acc-d', T + 45 * MINUTE)).toBeNull()
  const report = usage.report(T + 50 * MINUTE).ratings
  expect(report.week).toEqual({ avg: null, count: 0, asks: 2 })
  usage.close(T + 50 * MINUTE)
})

test('the note: asked to everyone after 10 s with someone, at most once in 24 h, again the next day; a guest keeps company', () => {
  const usage = openUsage(folder(), T)
  const together = (at: number, other = 'acc-b'): void => {
    usage.enter('acc-a', 'call:y', at)
    usage.enter(other, 'call:y', at)
    usage.leave(other, 'call:y', at + 5 * MINUTE)
    usage.leave('acc-a', 'call:y', at + 5 * MINUTE)
  }
  // With a guest (no account): that is company, and every eligible session asks, no draw.
  together(T, 'guest:abc')
  expect(usage.voiceLeft('acc-a', T + 5 * MINUTE)).not.toBeNull()
  // A second session the same day: ignored or not, the first ask counts, nothing more.
  together(T + 2 * HOUR)
  expect(usage.voiceLeft('acc-a', T + 2 * HOUR + 5 * MINUTE)).toBeNull()
  usage.enter('acc-a', 'call:y', T + 23 * HOUR)
  usage.enter('acc-b', 'call:y', T + 23 * HOUR)
  expect(usage.rateCheck('acc-a', T + 23 * HOUR + 5 * MINUTE - 1)).toBeNull()
  usage.leave('acc-b', 'call:y', T + 23 * HOUR + 5 * MINUTE)
  usage.leave('acc-a', 'call:y', T + 23 * HOUR + 5 * MINUTE)
  // The next day, 24 h after the last ask: asked again, whatever the version.
  together(T + DAY)
  expect(usage.voiceLeft('acc-a', T + DAY + 5 * MINUTE)).not.toBeNull()
  usage.close(T + 2 * DAY)
})

test('a note: checked, the ask its own account\'s, used once, and in the Usage numbers', () => {
  const usage = openUsage(folder(), T, { rateAlways: true })
  const ask = (account: string, version: string, at: number): string => {
    usage.appDay(account, version, 'desktop-rust', at)
    usage.enter(account, 'call:w', at)
    usage.enter('friend', 'call:w', at)
    usage.leave('friend', 'call:w', at + MINUTE)
    usage.leave(account, 'call:w', at + MINUTE)
    return usage.voiceLeft(account, at + MINUTE)!
  }
  const first = ask('acc-a', '655', T)
  expect(first).toBeTruthy()
  // Back in voice within the minute, still the same session: it asked already, whatever the setting.
  usage.enter('acc-a', 'call:w', T + MINUTE + 5000)
  usage.enter('friend', 'call:w', T + MINUTE + 5000)
  expect(usage.rateCheck('acc-a', T + 2 * MINUTE)).toBeNull()
  usage.leave('friend', 'call:w', T + 2 * MINUTE)
  usage.leave('acc-a', 'call:w', T + 2 * MINUTE)
  // Off: no score, out of range, not a whole number, unknown reason, reasons with a good score, too long a text.
  for (const raw of [{}, { score: 6 }, { score: -1 }, { score: 2.5 }, { score: '3' }, { score: 1, reasons: ['meh'] }, { score: 4, reasons: ['sound'] }, { score: 3, text: 'x'.repeat(1001) }, { score: 1, reasons: 'sound' }]) {
    expect(usage.rate('acc-a', first, raw, T + 2 * MINUTE)).toBe(false)
  }
  // Someone else's ask, or none.
  expect(usage.rate('acc-b', first, { score: 5 }, T + 2 * MINUTE)).toBe(false)
  expect(usage.rate('acc-a', 'nope', { score: 5 }, T + 2 * MINUTE)).toBe(false)
  expect(usage.rate('acc-a', first, { score: 1, reasons: ['sound', 'crash', 'sound'], text: '  le son coupe  ' }, T + 2 * MINUTE)).toBe(true)
  // Once only, a skip too.
  expect(usage.rate('acc-a', first, { score: 5 }, T + 3 * MINUTE)).toBe(false)
  expect(usage.rateSkip('acc-a', first, T + 3 * MINUTE)).toBe(false)
  // Skipped, it can no longer be answered; too old, neither.
  const skipped = ask('acc-a', '655', T + 10 * MINUTE)
  expect(skipped).toBeTruthy()
  expect(usage.rateSkip('acc-a', skipped, T + 12 * MINUTE)).toBe(true)
  expect(usage.rate('acc-a', skipped, { score: 4 }, T + 12 * MINUTE)).toBe(false)
  const late = ask('acc-a', '655', T + 20 * MINUTE)
  expect(usage.rate('acc-a', late, { score: 4 }, T + 20 * MINUTE + DAY + MINUTE)).toBe(false)
  // Last week: two notes on 652; this week: 1, 4 and 5, with words.
  const before = ask('acc-c', '652', T - 9 * DAY)
  usage.rate('acc-c', before, { score: 3 }, T - 9 * DAY)
  const before2 = ask('acc-c', '652', T - 8 * DAY)
  usage.rate('acc-c', before2, { score: 4, text: 'bien' }, T - 8 * DAY)
  const good = ask('acc-d', '656', T + HOUR)
  usage.rate('acc-d', good, { score: 4, reasons: [] }, T + HOUR + MINUTE)
  const best = ask('acc-e', '656', T + 2 * HOUR)
  usage.rate('acc-e', best, { score: 5, text: 'nickel' }, T + 2 * HOUR + MINUTE)
  const report = usage.report(T + 3 * HOUR).ratings
  // This week: 5 asked (first, skipped and late for acc-a, then d and e), 3 answered.
  expect(report.week).toEqual({ avg: 3.3, count: 3, asks: 5 })
  expect(report.prev).toEqual({ avg: 3.5, count: 2, asks: 2 })
  expect(report.dist).toEqual([0, 1, 0, 0, 1, 1])
  expect(report.words.map((one) => [one.score, one.text, one.reasons, one.version])).toEqual([[5, 'nickel', [], '656'], [1, 'le son coupe', ['sound', 'crash'], '655'], [4, 'bien', [], '652']])
  expect(report.versions).toEqual([{ version: '656', count: 2, avg: 4.5 }, { version: '655', count: 1, avg: 1 }])
  usage.close(T + 3 * HOUR)
})

test('streamCalls: solo user streaming does not count as a stream call', () => {
  const dir = folder()
  const usage = openUsage(dir, T)
  usage.enter('acc-a', 'place:hub/lobby', T)
  usage.stream('hub', 'lobby', true, T + 10_000)
  usage.stream('hub', 'lobby', false, T + 4 * MINUTE)
  usage.leave('acc-a', 'place:hub/lobby', T + 5 * MINUTE)
  expect(usage.report(T + 6 * MINUTE).streamCalls).toEqual({
    day: 0,
    week: 0,
    totalCallsDay: 0,
    totalCallsWeek: 0,
    streamMinutesWeek: 0,
  })
  usage.close(T + 6 * MINUTE)
  const db = new Database(join(dir, 'usage.db'), { readonly: true })
  expect(db.query('SELECT count(*) AS n FROM together').get()).toEqual({ n: 0 })
  db.close()
})

test('streamCalls: user A streaming before user B joins marks had_stream and accumulates stream_seconds', () => {
  const dir = folder()
  const usage = openUsage(dir, T)
  usage.enter('acc-a', 'place:hub/lobby', T)
  usage.stream('hub', 'lobby', true, T + MINUTE)
  // User B joins while A is already streaming: together starts at T + 2 min with had_stream = 1.
  usage.enter('acc-b', 'place:hub/lobby', T + 2 * MINUTE)
  // Live report while both are in voice and A is still streaming (3 min together streaming).
  expect(usage.report(T + 5 * MINUTE).streamCalls).toEqual({
    day: 1,
    week: 1,
    totalCallsDay: 1,
    totalCallsWeek: 1,
    streamMinutesWeek: 3,
  })
  // B leaves at T + 5 min -> together closes with 180 stream_seconds.
  usage.leave('acc-b', 'place:hub/lobby', T + 5 * MINUTE)
  usage.stream('hub', 'lobby', false, T + 6 * MINUTE)
  usage.leave('acc-a', 'place:hub/lobby', T + 7 * MINUTE)
  usage.close(T + 8 * MINUTE)
  const db = new Database(join(dir, 'usage.db'), { readonly: true })
  const rows = db.query('SELECT started, ended, had_stream, stream_seconds FROM together').all() as { started: number; ended: number; had_stream: number; stream_seconds: number }[]
  expect(rows).toEqual([{ started: T + 2 * MINUTE, ended: T + 5 * MINUTE, had_stream: 1, stream_seconds: 180 }])
  db.close()
})

test('streamCalls: start/stop streaming in 2+ voice, day vs week windows, DM calls, and rounding', () => {
  const dir = folder()
  const usage = openUsage(dir, T - 10 * DAY)

  // 9 days ago (> 7d): ignored by week and day windows.
  usage.enter('acc-a', 'place:hub/old', T - 9 * DAY)
  usage.enter('acc-b', 'place:hub/old', T - 9 * DAY)
  usage.stream('hub', 'old', true, T - 9 * DAY)
  usage.stream('hub', 'old', false, T - 9 * DAY + 10 * MINUTE)
  usage.leave('acc-b', 'place:hub/old', T - 9 * DAY + 10 * MINUTE)
  usage.leave('acc-a', 'place:hub/old', T - 9 * DAY + 10 * MINUTE)

  // 3 days ago (in 7d, outside 24h): 1 call with 2.5 min stream (150 s) in a DM call.
  usage.enter('acc-a', 'call:dm1', T - 3 * DAY)
  usage.enter('acc-b', 'call:dm1', T - 3 * DAY)
  usage.stream('home', 'call:dm1', true, T - 3 * DAY + MINUTE)
  usage.stream('home', 'call:dm1', false, T - 3 * DAY + 3 * MINUTE + 30_000)
  usage.leave('acc-b', 'call:dm1', T - 3 * DAY + 5 * MINUTE)
  usage.leave('acc-a', 'call:dm1', T - 3 * DAY + 5 * MINUTE)

  // 2 days ago (in 7d, outside 24h): 1 call WITHOUT stream.
  usage.enter('acc-c', 'place:hub/talk', T - 2 * DAY)
  usage.enter('acc-d', 'place:hub/talk', T - 2 * DAY)
  usage.leave('acc-d', 'place:hub/talk', T - 2 * DAY + 10 * MINUTE)
  usage.leave('acc-c', 'place:hub/talk', T - 2 * DAY + 10 * MINUTE)

  // Today (in 24h & 7d): 2 users in voice, A starts streaming for 90 s, stops, then streams 60 s more -> 150 s total.
  usage.enter('acc-a', 'place:hub/live', T - 2 * HOUR)
  usage.enter('acc-b', 'place:hub/live', T - 2 * HOUR)
  usage.stream('hub', 'live', true, T - 2 * HOUR + MINUTE)
  usage.stream('hub', 'live', false, T - 2 * HOUR + 2 * MINUTE + 30_000)
  usage.stream('hub', 'live', true, T - 2 * HOUR + 4 * MINUTE)
  usage.stream('hub', 'live', false, T - 2 * HOUR + 5 * MINUTE)
  usage.leave('acc-b', 'place:hub/live', T - 2 * HOUR + 6 * MINUTE)
  usage.leave('acc-a', 'place:hub/live', T - 2 * HOUR + 6 * MINUTE)

  // Today (in 24h & 7d): 1 call WITHOUT stream.
  usage.enter('acc-e', 'place:hub/chat', T - HOUR)
  usage.enter('acc-f', 'place:hub/chat', T - HOUR)
  usage.leave('acc-f', 'place:hub/chat', T - HOUR + 4 * MINUTE)
  usage.leave('acc-e', 'place:hub/chat', T - HOUR + 4 * MINUTE)

  // Total in 24h: 2 calls, 1 with stream.
  // Total in 7d: 4 calls, 2 with stream, 150s + 150s = 300s = 5 min.
  expect(usage.report(T).streamCalls).toEqual({
    day: 1,
    week: 2,
    totalCallsDay: 2,
    totalCallsWeek: 4,
    streamMinutesWeek: 5,
  })
  usage.close(T)
})

test('streamCalls: idempotent PRAGMA table_info migration on legacy usage.db', () => {
  const dir = folder()
  const legacy = new Database(join(dir, 'usage.db'), { create: true })
  legacy.exec(`
    CREATE TABLE voice_spans (id INTEGER PRIMARY KEY, person TEXT NOT NULL, room TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE together (id INTEGER PRIMARY KEY, room TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 1, people INTEGER NOT NULL, accounts TEXT NOT NULL);
    INSERT INTO together (room, started, ended, live, people, accounts) VALUES ('abc', ${T - HOUR}, ${T - 50 * MINUTE}, 0, 2, 'a,b');
  `)
  legacy.close()

  const usage = openUsage(dir, T)
  expect(usage.report(T).streamCalls).toEqual({
    day: 0,
    week: 0,
    totalCallsDay: 1,
    totalCallsWeek: 1,
    streamMinutesWeek: 0,
  })
  usage.close(T)

  // Opening a second time is idempotent.
  const again = openUsage(dir, T + MINUTE)
  again.close(T + MINUTE)
})

test('silent Hub readers are unique per rolling window and a later read never hides a post', () => {
  const dir = folder()
  const u = openUsage(dir, T - WEEK)
  u.hubActivity('expired', false, T - WEEK)
  u.hubActivity('older', false, T - DAY)
  u.hubActivity('recent', false, T - HOUR)
  u.hubActivity('recent', false, T)
  u.hubActivity('writer', true, T - HOUR)
  u.hubActivity('writer', false, T)
  u.hubActivity('yesterday', true, T - DAY)
  u.hubActivity('yesterday', false, T)
  expect(u.report(T).silentHub).toEqual({ day: 2, week: 2 })
  u.forget('recent')
  expect(u.report(T).silentHub).toEqual({ day: 1, week: 1 })
  u.close(T)
  const reopened = openUsage(dir, T + MINUTE)
  expect(reopened.report(T + MINUTE).silentHub).toEqual({ day: 1, week: 1 })
  reopened.tick(T + WEEK + HOUR)
  reopened.close(T + WEEK + HOUR)
  const db = new Database(join(dir, 'usage.db'), { readonly: true })
  expect(db.query('SELECT count(*) AS n FROM hub_activity').get()).toEqual({ n: 0 })
  db.close()
})
