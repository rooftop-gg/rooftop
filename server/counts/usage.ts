import type { CountKind } from './individual-activity'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { RATE_REASONS, RATE_TEXT_MAX, type RateClient, type RateReason, type RateServer } from '../../shared/protocol'
import { early26EligibleAccounts, early26VoiceTotals } from '../../shared/badges'
import { openUsageMetrics, platformOf, platformFromUA } from './usage-metrics'

/**
 * Who is in voice, where, and with whom: written by the server itself as it happens, so the
 * numbers that matter (people spending time together) need nothing from the apps.
 *
 *   voice_spans  one person in one room, from the moment they sit to the moment they leave
 *   together     a room with two or more people in it, one row per unchanged set of people
 *   app_days     which version of the app an account opened, each day
 *   hub_activity latest open and post per pseudonymous account, purged after seven days
 *   ratings      the 0-5 note asked after time in voice with others: every ask, answered or not
 *
 * A person is an account id (or a hashed guest id), a room the hash of a room or a call: no
 * name, no address, nothing anyone said. Rows still open are pushed forward every minute and
 * closed when the server starts again, so a crash loses at most a minute. Spans and moments
 * together are kept KEEP_RAW_DAYS, the app days and the ratings KEEP_APP_DAYS.
 */
export const SECOND = 1000
export const MINUTE = 60 * SECOND
export const DAY = 86_400_000
export const WEEK = 7 * DAY
/** Time a group must spend together in a week to count for the North Star, and a room to count as active in a day or a week. */
export const TOGETHER_MIN = 10 * MINUTE
export const KEEP_RAW_DAYS = 120
export const KEEP_APP_DAYS = 400
/** Weeks the page shows. */
export const WEEKS = 12
/** A voice session asks for a note only after this long with at least one other person: short, to hear from who leaves fast because it went badly. Alone, never. */
export const RATE_MIN = 10 * SECOND
/** An account is asked at most once in this long (rolling, from its last ask, answered or not). */
export const RATE_EVERY = DAY
/** An ask is answered within this, or not at all. */
export const RATE_ANSWER_WITHIN = DAY
/** Out of voice this long, the next seat starts a new session. */
export const SESSION_GAP = MINUTE

export const roomHash = (room: string): string => createHash('sha256').update(room).digest('hex').slice(0, 24)
export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10)
/** Monday 00:00 UTC of the week `at` is in. */
export const weekOf = (at: number): number => {
  const midnight = Math.floor(at / DAY) * DAY
  return midnight - ((new Date(midnight).getUTCDay() + 6) % 7) * DAY
}

export interface Moment { started: number; ended: number; accounts: string }

/** What an account did in voice in the seven days after it signed up, and whether it opened the app once they were over. */
export interface FirstWeek { voice: boolean; togetherMs: number; back: boolean }

export interface RoomVoiceStats {
  /** Total multi-user (2+) voice milliseconds in the queried window. */
  voiceMs: number
  /** Total screen-share milliseconds in multi-user calls in the queried window. */
  streamMs: number
  /** Peak simultaneous participants observed in a 2+ call. */
  peakPeople: number
  /** Distinct UTC calendar days (YYYY-MM-DD) with a 2+ call. */
  days: Set<string>
  /** Most recent 2+ call end timestamp (ms). */
  lastAt: number
}

/**
 * The North Star of a period: people linked by at least TOGETHER_MIN in voice together (two at a time,
 * summed over the period), and the groups they form. Two people are in the same group when they spent
 * ten minutes together, or both did with a third: a group of five friends is one group, not ten pairs.
 */
export function groupsOf(moments: Moment[], from: number, to: number): { groups: number; people: number } {
  const pairs = new Map<string, number>()
  for (const moment of moments) {
    const ms = Math.min(moment.ended, to) - Math.max(moment.started, from)
    if (ms <= 0) continue
    const people = moment.accounts.split(',').filter(Boolean)
    for (let i = 0; i < people.length; i++) for (let j = i + 1; j < people.length; j++) {
      const key = `${people[i]}\n${people[j]}`
      pairs.set(key, (pairs.get(key) ?? 0) + ms)
    }
  }
  const parent = new Map<string, string>()
  const root = (one: string): string => {
    let at = one
    while (parent.get(at) !== at) at = parent.get(at)!
    parent.set(one, at)
    return at
  }
  for (const [key, ms] of pairs) {
    if (ms < TOGETHER_MIN) continue
    const [a, b] = key.split('\n') as [string, string]
    if (!parent.has(a)) parent.set(a, a)
    if (!parent.has(b)) parent.set(b, b)
    parent.set(root(a), root(b))
  }
  const roots = new Set<string>()
  for (const one of parent.keys()) roots.add(root(one))
  return { groups: roots.size, people: parent.size }
}

export interface UsageWeek {
  /** Its Monday, YYYY-MM-DD (UTC). */
  week: string
  groups: number
  people: number
  /** Minutes in voice that week, everyone summed. */
  minutes: number
  /** Accounts and guests who were in voice at least once. */
  voicers: number
  /** Rooms where two or more people spent TOGETHER_MIN together. */
  rooms: number
}
export interface UsageDay { day: string; minutes: number; voicers: number; rooms: number }
export interface StreamCallsReport {
  day: number
  week: number
  totalCallsDay: number
  totalCallsWeek: number
  streamMinutesWeek: number
}
export interface UsageReport {
  silentHub: { day: number; week: number }
  at: number
  /** In voice this instant. */
  live: { people: number; rooms: number }
  /** The last WEEKS weeks, oldest first; the last one is the week in progress. */
  weeks: UsageWeek[]
  /** The last 14 days, oldest first; the last one is today. */
  days: UsageDay[]
  /** Versions opened in the last 7 days, by how many accounts. */
  versions: { version: string; platform: string; people: number }[]
  /** The first day anything was written here. */
  since: string | null
  ratings: RatingsReport
  streamCalls: StreamCallsReport
}
export interface RatingsWeek { avg: number | null; count: number; asks: number }
export interface RatingsReport {
  /** The last 7 days, and the 7 before. */
  week: RatingsWeek
  prev: RatingsWeek
  /** How many 0, 1 … 5 in the last 7 days. */
  dist: number[]
  /** The last words left, newest first. */
  words: { at: number; score: number; reasons: RateReason[]; text: string; version: string }[]
  /** The last 7 days, by app version. */
  versions: { version: string; count: number; avg: number }[]
}
export interface RateInput { score: number; reasons: RateReason[]; text: string }

/** A `rate` message as it came, checked: null when anything in it is off. Reasons only say what went wrong, so only with 0 to 2. */
export function rateInput(raw: { score?: unknown; reasons?: unknown; text?: unknown }): RateInput | null {
  const score = raw.score
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 5) return null
  let reasons: RateReason[] = []
  if (raw.reasons !== undefined) {
    if (!Array.isArray(raw.reasons) || raw.reasons.length > RATE_REASONS.length) return null
    if (!raw.reasons.every((one): one is RateReason => (RATE_REASONS as readonly unknown[]).includes(one))) return null
    reasons = [...new Set(raw.reasons)]
    if (reasons.length && score > 2) return null
  }
  let text = ''
  if (raw.text !== undefined) {
    if (typeof raw.text !== 'string' || raw.text.length > RATE_TEXT_MAX) return null
    text = raw.text.trim()
  }
  return { score, reasons, text }
}

export interface UsageOptions {
  /** Test setting only: any time with someone asks, every time. */
  rateAlways?: boolean
  metricsDisabled?: boolean
  metricsExcludedAccounts?: string[]
  /** Our own accounts: they count nowhere (`internal.ts`). */
  internal?: (account: string) => boolean
}

export type Usage = ReturnType<typeof openUsage>

/** What asks for the 0-5 note after voice and keeps the answers, on either connection: usage.db's. */
export type Rating = Pick<Usage, 'voiceLeft' | 'rateCheck' | 'rate' | 'rateSkip'>
/** A `rate_check`, `rate` or `rate_skip` from a signed-in account, the same on a place's connection and the front desk's: what to answer, if anything. */
export function rateMessage(rating: Rating | undefined, account: string, message: RateClient): RateServer | null {
  if (message.t === 'rate_check') {
    const ask = rating?.rateCheck(account) ?? null
    return ask ? { t: 'rate_ask', ask, ctx: 'leave' } : { t: 'rate_none' }
  }
  if (message.t === 'rate') rating?.rate(account, message.ask, message)
  else rating?.rateSkip(account, message.ask)
  return null
}


export function openUsage(folder: string, at = Date.now(), options: UsageOptions = {}) {
  mkdirSync(folder, { recursive: true })
  const db = new Database(join(folder, 'usage.db'), { create: true })
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS voice_spans (id INTEGER PRIMARY KEY, person TEXT NOT NULL, room TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 1);
    CREATE INDEX IF NOT EXISTS voice_spans_by_end ON voice_spans (ended);
    CREATE TABLE IF NOT EXISTS together (id INTEGER PRIMARY KEY, room TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL, live INTEGER NOT NULL DEFAULT 1, people INTEGER NOT NULL, accounts TEXT NOT NULL, had_stream INTEGER NOT NULL DEFAULT 0, stream_seconds INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS together_by_end ON together (ended);
    CREATE TABLE IF NOT EXISTS hub_activity (visitor TEXT PRIMARY KEY, opened INTEGER NOT NULL, posted INTEGER);
    CREATE TABLE IF NOT EXISTS app_days (account TEXT NOT NULL, day TEXT NOT NULL, version TEXT NOT NULL, platform TEXT NOT NULL, PRIMARY KEY (account, day, version, platform));
    CREATE TABLE IF NOT EXISTS ratings (ask TEXT PRIMARY KEY, account TEXT NOT NULL, asked INTEGER NOT NULL, ctx TEXT NOT NULL, version TEXT NOT NULL, platform TEXT NOT NULL,
      answered INTEGER, skipped INTEGER NOT NULL DEFAULT 0, score INTEGER CHECK (score BETWEEN 0 AND 5), reasons TEXT NOT NULL DEFAULT '', text TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS ratings_by_account ON ratings (account, asked);
    CREATE INDEX IF NOT EXISTS ratings_by_asked ON ratings (asked);
  `)
  const togetherCols = new Set((db.query("PRAGMA table_info('together')").all() as { name: string }[]).map((col) => col.name))
  if (!togetherCols.has('had_stream')) db.exec('ALTER TABLE together ADD COLUMN had_stream INTEGER NOT NULL DEFAULT 0')
  if (!togetherCols.has('stream_seconds')) db.exec('ALTER TABLE together ADD COLUMN stream_seconds INTEGER NOT NULL DEFAULT 0')
  const ratingCols = new Set((db.query("PRAGMA table_info('ratings')").all() as {name:string}[]).map(r=>r.name))
  if (!ratingCols.has('metric_platform')) db.exec("ALTER TABLE ratings ADD COLUMN metric_platform TEXT NOT NULL DEFAULT 'unknown'")
  if (!ratingCols.has('metric_version')) db.exec("ALTER TABLE ratings ADD COLUMN metric_version TEXT NOT NULL DEFAULT '?'")
  const metricVoiceDevice = new Map<string,{platform:string;version:string}>()
  const metrics = openUsageMetrics(db, at, { disabled: options.metricsDisabled ?? (process.env.ROOFTOP_METRICS_MODE === 'off' || process.env.ROOFTOP_RATE_ALWAYS === '1'), excludedAccounts: options.metricsExcludedAccounts, internal: options.internal })
  const ours = (account: string): boolean => options.internal?.(account) ?? false
  const metricDevices = new Map<string, { platform: string; version:string; at: number }>()
  const platformForSession = (account: string | null, sid: string | null, ua = '') => {
    const known = account && sid ? metricDevices.get(account + '\n' + sid) : undefined
    return known ? platformOf(known.platform) : platformFromUA(ua)
  }
  // Left open by a server that stopped without saying so: they ended at the last minute it was seen alive.
  db.exec('UPDATE voice_spans SET live = 0 WHERE live = 1; UPDATE together SET live = 0 WHERE live = 1;')

  const versionForSession = (account:string|null,sid:string|null,ua='') => {
    const known=account&&sid?metricDevices.get(account+'\n'+sid):undefined
    return known?.version ?? (/^Rooftop(?:Android|IOS)\/([0-9.]+)/i.exec(ua)?.[1]?.slice(0,16) || '?')
  }

  interface OpenTogether {
    id: number
    started: number
    hadStream: boolean
    streamSeconds: number
    streamStartedAt: number | null
  }
  const spans = new Map<string, number>()
  const rooms = new Map<string, { people: Set<string>; together: OpenTogether | null; since: number }>()
  /** Rooms (by full room key) that currently have at least one active screen share/stream. */
  const activeStreams = new Set<string>()
  const streamRoomKey = (place: string, room: string): string => {
    if (!place || room.startsWith('call:') || room.startsWith('place:')) return room
    if (place.startsWith('place:')) return `${place}/${room}`
    return `place:${place}/${room}`
  }
  const persistStream = (open: OpenTogether, seconds = open.streamSeconds): void => {
    db.query('UPDATE together SET had_stream = ?, stream_seconds = ? WHERE id = ?').run(open.hadStream ? 1 : 0, seconds, open.id)
  }
  const liveStreamSeconds = (open: OpenTogether, now: number): number => (
    open.streamSeconds + (open.streamStartedAt !== null ? Math.max(0, Math.round((now - open.streamStartedAt) / SECOND)) : 0)
  )
  const finalizeStream = (open: OpenTogether, now: number): void => {
    if (open.streamStartedAt !== null) {
      open.streamSeconds += Math.max(0, Math.round((now - open.streamStartedAt) / SECOND))
      open.streamStartedAt = null
    }
    persistStream(open)
  }
  /** Each person's voice session: time spent with at least one other person, when they last got up (null while seated), and whether it asked already. */
  const sessions = new Map<string, { ms: number; left: number | null; asked: boolean }>()
  /** The version and platform each account last opened the app with: what its ratings are about. */
  const devices = new Map<string, { version: string; platform: string }>()
  let purged = 0

  const end = (table: 'voice_spans' | 'together', id: number, started: number, now: number): void => {
    // Nothing lasted: never written, so a burst of moves leaves no empty rows.
    if (now <= started) db.query(`DELETE FROM ${table} WHERE id = ?`).run(id)
    else db.query(`UPDATE ${table} SET ended = ?, live = 0 WHERE id = ?`).run(now, id)
  }
  /** Time with others so far in a room goes to each person's session: called before its people change. */
  const credit = (room: string, now: number): void => {
    const here = rooms.get(room)
    if (!here) return
    if (here.people.size >= 2 && now > here.since) {
      for (const person of here.people) {
        const session = sessions.get(person)
        if (session) session.ms += now - here.since
      }
    }
    here.since = now
  }
  /** The room's people changed: the moment together so far ends, and a new one starts with whoever is there now. */
  const regroup = (room: string, now: number): void => {
    const here = rooms.get(room)
    if (!here) return
    if (here.together) {
      finalizeStream(here.together, now)
      end('together', here.together.id, here.together.started, now)
    }
    here.together = null
    if (here.people.size >= 2) {
      const streaming = activeStreams.has(room)
      const row = db.query('INSERT INTO together (room, started, ended, people, accounts, had_stream, stream_seconds) VALUES (?, ?, ?, ?, ?, ?, 0)').run(
        roomHash(room), now, now, here.people.size, [...here.people].sort().join(','), streaming ? 1 : 0,
      )
      here.together = {
        id: Number(row.lastInsertRowid),
        started: now,
        hadStream: streaming,
        streamSeconds: 0,
        streamStartedAt: streaming ? now : null,
      }
    }
    if (!here.people.size) {
      rooms.delete(room)
      activeStreams.delete(room)
    }
  }
  const startedOf = new Map<number, number>()

  const purge = (now: number): void => {
    purged = now
    db.query('DELETE FROM hub_activity WHERE opened <= ?').run(now - WEEK)
    db.query('UPDATE hub_activity SET posted = NULL WHERE posted <= ?').run(now - WEEK)
    db.query('DELETE FROM voice_spans WHERE live = 0 AND ended < ?').run(now - KEEP_RAW_DAYS * DAY)
    db.query('DELETE FROM together WHERE live = 0 AND ended < ?').run(now - KEEP_RAW_DAYS * DAY)
    db.query('DELETE FROM app_days WHERE day < ?').run(dayOf(now - KEEP_APP_DAYS * DAY))
    db.query('DELETE FROM ratings WHERE asked < ?').run(now - KEEP_APP_DAYS * DAY)
  }
  /** Time with others in the person's voice session, open seats counted until now. A session over a day old is forgotten. */
  const togetherOf = (person: string, now: number): number => {
    const session = sessions.get(person)
    if (!session || (session.left !== null && now - session.left > DAY)) return 0
    let ms = session.ms
    for (const key of spans.keys()) {
      const [who, room] = key.split('\n') as [string, string]
      const here = who === person ? rooms.get(room) : undefined
      if (here && here.people.size >= 2 && now > here.since) ms += now - here.since
    }
    return ms
  }
  /** The session is used up by a decision to ask or not: whatever time with others follows starts from zero. */
  const spend = (person: string, now: number): void => {
    for (const key of spans.keys()) {
      const [who, room] = key.split('\n') as [string, string]
      if (who === person) credit(room, now)
    }
    const session = sessions.get(person)
    if (session) session.ms = 0
  }
  /**
   * Whether this account is asked for a note now, its voice session just over (ctx 'voice') or the app being left ('leave'):
   * enough time with someone, and not asked in the last RATE_EVERY (24 h rolling).
   * Deciding uses the session up, a session asks once at most, and an ask is written as asked even if it is never answered.
   */
  const decide = (account: string, ctx: 'voice' | 'leave', now: number): string | null => {
    const ms = togetherOf(account, now)
    spend(account, now)
    const session = sessions.get(account)
    if (!session || session.asked) return null
    if (options.rateAlways ? ms <= 0 : ms < RATE_MIN) return null
    const device = devices.get(account) ?? (db.query('SELECT version, platform FROM app_days WHERE account = ? ORDER BY day DESC LIMIT 1').get(account) as { version: string; platform: string } | null) ?? { version: '?', platform: '?' }
    if (!options.rateAlways) {
      const last = db.query('SELECT max(asked) AS at FROM ratings WHERE account = ?').get(account) as { at: number | null }
      if (last.at !== null && now - last.at < RATE_EVERY) return null
    }
    const ask = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')
    db.query('INSERT INTO ratings (ask, account, asked, ctx, version, platform, metric_platform, metric_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(ask, account, now, ctx, device.version, device.platform, metricVoiceDevice.get(account)?.platform ?? 'unknown', metricVoiceDevice.get(account)?.version ?? '?')
    session.asked = true
    return ask
  }
  const ratingsReport = (now: number): RatingsReport => {
    const weekOfRatings = (from: number, to: number): RatingsWeek => {
      const row = db.query('SELECT count(*) AS asks, count(score) AS count, avg(score) AS avg FROM ratings WHERE asked >= ? AND asked < ?').get(from, to) as { asks: number; count: number; avg: number | null }
      return { avg: row.avg === null ? null : Math.round(row.avg * 10) / 10, count: row.count, asks: row.asks }
    }
    const from = now - WEEK
    const dist = [0, 0, 0, 0, 0, 0]
    for (const row of db.query('SELECT score, count(*) AS n FROM ratings WHERE score IS NOT NULL AND asked >= ? GROUP BY score').all(from) as { score: number; n: number }[]) dist[row.score] = row.n
    const words = (db.query("SELECT answered AS at, score, reasons, text, version FROM ratings WHERE score IS NOT NULL AND (text != '' OR reasons != '') ORDER BY answered DESC LIMIT 10").all() as { at: number; score: number; reasons: string; text: string; version: string }[])
      .map((row) => ({ ...row, reasons: row.reasons ? row.reasons.split(',') as RateReason[] : [] }))
    const versions = (db.query('SELECT version, count(*) AS count, avg(score) AS avg FROM ratings WHERE score IS NOT NULL AND asked >= ? GROUP BY version ORDER BY max(asked) DESC LIMIT 12').all(from) as { version: string; count: number; avg: number }[])
      .map((row) => ({ ...row, avg: Math.round(row.avg * 10) / 10 }))
    return { week: weekOfRatings(from, now + 1), prev: weekOfRatings(from - WEEK, from), dist, words, versions }
  }
  const streamCallsReport = (now: number): StreamCallsReport => {
    const dayFrom = now - DAY
    const weekFrom = now - WEEK
    const openById = new Map<number, OpenTogether>()
    for (const here of rooms.values()) {
      if (here.together) openById.set(here.together.id, here.together)
    }
    const rows = db.query('SELECT id, CASE WHEN live = 1 THEN max(ended, ?1) ELSE ended END AS ended, live, had_stream, stream_seconds FROM together WHERE (live = 1 OR ended >= ?2) AND started <= ?1').all(now, weekFrom) as { id: number; ended: number; live: number; had_stream: number; stream_seconds: number }[]
    let day = 0
    let week = 0
    let totalCallsDay = 0
    let totalCallsWeek = 0
    let streamSecondsWeek = 0
    for (const row of rows) {
      if (row.ended < weekFrom) continue
      const open = row.live === 1 ? openById.get(row.id) : undefined
      const hadStream = open ? open.hadStream : row.had_stream === 1
      const streamSeconds = open ? liveStreamSeconds(open, now) : row.stream_seconds
      totalCallsWeek += 1
      if (hadStream) week += 1
      streamSecondsWeek += streamSeconds
      if (row.ended >= dayFrom) {
        totalCallsDay += 1
        if (hadStream) day += 1
      }
    }
    return {
      day,
      week,
      totalCallsDay,
      totalCallsWeek,
      streamMinutesWeek: Math.round(streamSecondsWeek / 60),
    }
  }
  purge(at)

  const usage = {
    metrics,
    platformForSession, versionForSession,
    metricSeat(person: string, room: string, platform: string, screen: boolean, now = Date.now(), version = '?', camera: boolean | null = null, callType?: 'duo'|'multi', sid?: string | null) {
      metrics.seat(person, room, platform, screen, now, true, camera, callType, sid ?? null)
      const p = platformOf(platform)
      const prevDev = metricVoiceDevice.get(person)
      if (p !== 'unknown' || !prevDev) metricVoiceDevice.set(person, { platform: p, version: version.slice(0, 16) || '?' })
    },
    metricAction(person: string, platform: string, kind: CountKind, key: string, now = Date.now()) { metrics.individual.action(person,platform,kind,key,now) },
    individualReport(platform: import('./usage-metrics').MetricPlatform, from: number, to = Date.now(), historical: import('./usage-metrics').HistoricalActivity[] = []) { return metrics.individualReport(platform,from,to,historical) },
    metricActivity(person: string, platform: string, now = Date.now()) { metrics.record(person, platform, 'active', '', now) },
    /** Someone sat down in a room (a server's room or a call): a no-op when they already are. */
    enter(person: string, room: string, now = Date.now()): void {
      const key = `${person}\n${room}`
      if (spans.has(key) || ours(person)) return
      metrics.seat(person, room, 'unknown', false, now, false)
      if (!metricVoiceDevice.has(person)) metricVoiceDevice.set(person,{platform:'unknown',version:'?'})
      const row = db.query('INSERT INTO voice_spans (person, room, started, ended) VALUES (?, ?, ?, ?)').run(person, roomHash(room), now, now)
      const id = Number(row.lastInsertRowid)
      spans.set(key, id)
      startedOf.set(id, now)
      const session = sessions.get(person)
      if (!session || (session.left !== null && now - session.left > SESSION_GAP)) sessions.set(person, { ms: 0, left: null, asked: false })
      else session.left = null
      credit(room, now)
      const here = rooms.get(room) ?? { people: new Set<string>(), together: null, since: now }
      rooms.set(room, here)
      here.people.add(person)
      regroup(room, now)
    },
    /** Someone left a room, by their own hand or once a dropped connection's grace ran out. */
    leave(person: string, room: string, now = Date.now()): void {
      const key = `${person}\n${room}`
      const id = spans.get(key)
      if (id === undefined) return
      metrics.leave(person, room, now)
      spans.delete(key)
      end('voice_spans', id, startedOf.get(id) ?? now, now)
      startedOf.delete(id)
      credit(room, now)
      const session = sessions.get(person)
      if (session) session.left = now
      const here = rooms.get(room)
      if (!here) return
      here.people.delete(person)
      regroup(room, now)
    },
    /** Whether at least one participant in `(place, room)` is actively sharing their screen / streaming. */
    stream(place: string, room: string, active: boolean, at = Date.now()): void {
      const key = streamRoomKey(place, room)
      const open = rooms.get(key)?.together ?? null
      if (active) {
        activeStreams.add(key)
        if (open && open.streamStartedAt === null) {
          open.hadStream = true
          open.streamStartedAt = at
          persistStream(open)
        }
      } else {
        activeStreams.delete(key)
        if (open && open.streamStartedAt !== null) {
          finalizeStream(open, at)
        }
      }
    },
    /** One row across all official channels. Posting implies reading. */
    hubActivity(account: string, posted: boolean, now = Date.now(), platform = 'unknown'): void {
      if (!account || ours(account)) return
      metrics.record(account, platform, posted ? 'hub-post' : 'hub-read', '', now)
      db.query(`INSERT INTO hub_activity (visitor, opened, posted) VALUES (?, ?, ?)
        ON CONFLICT(visitor) DO UPDATE SET opened = max(opened, excluded.opened),
        posted = CASE WHEN excluded.posted IS NULL THEN posted
                      WHEN posted IS NULL THEN excluded.posted ELSE max(posted, excluded.posted) END`)
        .run(roomHash('hub-visitor:' + account), now, posted ? now : null)
    },
    /** An account opened the app, in this version, on this platform. */
    appDay(account: string, version: string, platform: string, now = Date.now(), sid?: string | null, metricPlatform = platform): void {
      if (ours(account)) return
      if (sid) {
        const cleanVer = version.slice(0, 16) || '?'
        metricDevices.set(account + '\n' + sid, { platform: metricPlatform, version: cleanVer, at: now })
        if (metrics.resolveUnknownSession(account, sid, metricPlatform, now) && metricVoiceDevice.get(account)?.platform === 'unknown') {
          metricVoiceDevice.set(account, { platform: platformOf(metricPlatform), version: cleanVer })
        }
      }
      metrics.record(account, metricPlatform, 'active', '', now)
      metrics.record(account, metricPlatform, 'app', version.slice(0,16) || '?', now)
      const device = { version: version.slice(0, 16) || '?', platform: platform.slice(0, 24) || '?' }
      devices.set(account, device)
      db.query('INSERT OR IGNORE INTO app_days (account, day, version, platform) VALUES (?, ?, ?, ?)').run(account, dayOf(now), device.version, device.platform)
    },
    /** The account got up from voice by its own hand: the ask to send it, or null. */
    voiceLeft(account: string, now = Date.now()): string | null {
      return decide(account, 'voice', now)
    },
    /** The account is signing out or closing the app: the ask to show before it goes, or null. */
    rateCheck(account: string, now = Date.now()): string | null {
      return decide(account, 'leave', now)
    },
    /** A note for an ask of this account's, answered once: false when the ask is not its own, too old, already used, or the note is off. */
    rate(account: string, ask: unknown, raw: { score?: unknown; reasons?: unknown; text?: unknown }, now = Date.now()): boolean {
      const input = rateInput(raw)
      if (!input || typeof ask !== 'string') return false
      const done = db.query('UPDATE ratings SET answered = ?, score = ?, reasons = ?, text = ? WHERE ask = ? AND account = ? AND answered IS NULL AND skipped = 0 AND asked > ?')
        .run(now, input.score, input.reasons.join(','), input.text, ask, account, now - RATE_ANSWER_WITHIN)
      return done.changes === 1
    },
    /** The card was closed or let go without a note: the ask is used. */
    rateSkip(account: string, ask: unknown, now = Date.now()): boolean {
      if (typeof ask !== 'string') return false
      return db.query('UPDATE ratings SET skipped = 1 WHERE ask = ? AND account = ? AND answered IS NULL AND skipped = 0 AND asked > ?').run(ask, account, now - RATE_ANSWER_WITHIN).changes === 1
    },
    /** Every minute: what is still open has lasted until now. */
    tick(now = Date.now()): void {
      metrics.tick(now)
      for (const [key, value] of metricDevices) if (now-value.at>30*DAY) metricDevices.delete(key)
      db.query('UPDATE voice_spans SET ended = ? WHERE live = 1').run(now)
      db.query('UPDATE together SET ended = ? WHERE live = 1').run(now)
      for (const here of rooms.values()) {
        if (here.together && (here.together.hadStream || here.together.streamStartedAt !== null)) {
          persistStream(here.together, liveStreamSeconds(here.together, now))
        }
      }
      for (const [person, session] of sessions) if (session.left !== null && now - session.left > DAY) { sessions.delete(person); metricVoiceDevice.delete(person) }
      if (now - purged > 3_600_000) purge(now)
    },
    /** True while at least one room or call currently has two or more participants in voice. */
    hasTogetherRoom(): boolean {
      for (const here of rooms.values()) if (here.people.size >= 2) return true
      return false
    },
    /** Non-guest account IDs that reached at least `minMs` cumulative multi-user voice before `cutoffMs`. */
    togetherEligible(cutoffMs: number, minMs: number, now = Date.now()): string[] {
      const rows = db.query(
        'SELECT started, CASE WHEN live = 1 THEN max(ended, ?1) ELSE ended END AS ended, accounts FROM together WHERE started < ?2',
      ).all(now, cutoffMs) as Moment[]
      return early26EligibleAccounts(rows, cutoffMs, minMs)
    },
    /** Cumulative multi-user voice milliseconds for one account strictly before `cutoffMs` (for live progress UI). */
    togetherMsFor(account: string, cutoffMs: number, now = Date.now()): number {
      if (!account || account.startsWith('guest:')) return 0
      const rows = db.query(
        'SELECT started, CASE WHEN live = 1 THEN max(ended, ?1) ELSE ended END AS ended, accounts FROM together WHERE started < ?2 AND instr(accounts, ?3) > 0',
      ).all(now, cutoffMs, account) as Moment[]
      return early26VoiceTotals(rows, cutoffMs).get(account) ?? 0
    },
    /** The first week of each account given, and the first instant voice is still on record: before it, a first week is unknown. */
    firstWeeks(signups: readonly { account: string; at: number }[], now = Date.now()): { since: number | null; weeks: Map<string, FirstWeek> } {
      const since = (db.query('SELECT min(started) AS at FROM voice_spans').get() as { at: number | null }).at
      const signedUp = new Map(signups.map(({ account, at }) => [account, at]))
      const weeks = new Map<string, FirstWeek>(signups.map(({ account }) => [account, { voice: false, togetherMs: 0, back: false }]))
      for (const { person, started } of db.query('SELECT person, started FROM voice_spans').iterate() as Iterable<{ person: string; started: number }>) {
        const at = signedUp.get(person)
        if (at !== undefined && started < at + WEEK) weeks.get(person)!.voice = true
      }
      const moments = db.query('SELECT started, CASE WHEN live = 1 THEN max(ended, ?1) ELSE ended END AS ended, accounts FROM together').iterate(now) as Iterable<Moment>
      for (const { started, ended, accounts } of moments) {
        for (const person of accounts.split(',')) {
          const at = signedUp.get(person)
          if (at !== undefined) weeks.get(person)!.togetherMs += Math.max(0, Math.min(ended, at + WEEK) - started)
        }
      }
      for (const { account, day } of db.query('SELECT account, max(day) AS day FROM app_days GROUP BY account').iterate() as Iterable<{ account: string; day: string }>) {
        const at = signedUp.get(account)
        if (at !== undefined && day >= dayOf(at + WEEK)) weeks.get(account)!.back = true
      }
      return { since, weeks }
    },
    /** Per-room multi-user (2+) voice stats in `[from, to]`, including live active calls ticking up to `to`. */
    togetherByRoom(from = 0, to = Date.now()): Map<string, RoomVoiceStats> {
      const openById = new Map<number, OpenTogether>()
      for (const here of rooms.values()) {
        if (here.together) openById.set(here.together.id, here.together)
      }
      const rows = db.query(
        'SELECT id, room, started, CASE WHEN live = 1 THEN max(ended, ?1) ELSE ended END AS ended, live, people, stream_seconds FROM together WHERE (live = 1 OR ended >= ?2) AND started <= ?1',
      ).all(to, from) as { id: number; room: string; started: number; ended: number; live: number; people: number; stream_seconds: number }[]
      const out = new Map<string, RoomVoiceStats>()
      for (const row of rows) {
        const clampedStart = Math.max(row.started, from)
        const clampedEnd = Math.min(row.ended, to)
        const part = clampedEnd - clampedStart
        if (part <= 0) continue
        const totalDur = Math.max(1, row.ended - row.started)
        const open = row.live === 1 ? openById.get(row.id) : undefined
        const streamSec = open ? liveStreamSeconds(open, to) : row.stream_seconds
        const rawStreamMs = streamSec * SECOND
        const scaledStreamMs = clampedStart === row.started && clampedEnd === row.ended
          ? Math.min(part, rawStreamMs)
          : Math.min(part, Math.round(rawStreamMs * (part / totalDur)))
        let stats = out.get(row.room)
        if (!stats) {
          stats = { voiceMs: 0, streamMs: 0, peakPeople: 0, days: new Set<string>(), lastAt: 0 }
          out.set(row.room, stats)
        }
        stats.voiceMs += part
        stats.streamMs += scaledStreamMs
        if (row.people > stats.peakPeople) stats.peakPeople = row.people
        if (clampedEnd > stats.lastAt) stats.lastAt = clampedEnd
        const firstDay = Math.floor(clampedStart / DAY) * DAY
        const lastDay = Math.floor((clampedEnd - 1) / DAY) * DAY
        for (let d = firstDay; d <= lastDay; d += DAY) stats.days.add(dayOf(d))
      }
      return out
    },
    /** Everything open ends now: the server is stopping. */
    closeAll(now = Date.now()): void {
      for (const key of [...spans.keys()]) {
        const [person, room] = key.split('\n') as [string, string]
        usage.leave(person, room, now)
      }
      activeStreams.clear()
      metrics.close(now)
    },
    /** The versions and systems of the accounts seen in the last 7 days. */
    adoption(now = Date.now()): { versions: { value: string; count: number }[]; os: { value: string; count: number }[] } {
      const by = (what: 'version' | 'platform') => db.query(`SELECT ${what} AS value, COUNT(DISTINCT account) AS count FROM app_days WHERE day >= ? GROUP BY ${what} ORDER BY count DESC, value DESC LIMIT 12`)
        .all(dayOf(now - 6 * DAY)) as { value: string; count: number }[]
      return { versions: by('version'), os: by('platform') }
    },
    /** Exact count of distinct active accounts seen on a specific normalized build version over the last 7 days (never truncated by top-12 adoption). */
    activeAccountsOnVersion(normVersion: string, now = Date.now()): number {
      const clean = normVersion.trim()
      if (!clean) return 0
      const rows = db.query('SELECT version, account FROM app_days WHERE day >= ?').all(dayOf(now - 6 * DAY)) as { version: string; account: string }[]
      const seen = new Set<string>()
      const norm = (raw: string): string => {
        const m = /^v?(\d{1,9})(?:\.(\d{1,5}))?(?:\.(\d{1,5}))?$/i.exec(raw.trim())
        if (!m) return ''
        const maj = Number(m[1]), min = Number(m[2] ?? 0), pat = Number(m[3] ?? 0)
        return pat > 0 ? `${maj}.${min}.${pat}` : min > 0 ? `${maj}.${min}` : String(maj)
      }
      for (const r of rows) {
        if (norm(r.version) === clean) seen.add(r.account)
      }
      return seen.size
    },
    report(now = Date.now()): UsageReport {
      const thisWeek = weekOf(now)
      const from = thisWeek - (WEEKS - 1) * WEEK
      // An open row's end is at most a minute old: it has lasted until now.
      const moments = db.query('SELECT started, CASE WHEN live = 1 THEN max(ended, ?1) ELSE ended END AS ended, room, accounts FROM together WHERE ended >= ?2 AND started < ?1').all(now, from) as (Moment & { room: string })[]
      const voice = db.query('SELECT person, started, CASE WHEN live = 1 THEN max(ended, ?1) ELSE ended END AS ended FROM voice_spans WHERE ended >= ?2 AND started < ?1').all(now, from) as { person: string; started: number; ended: number }[]
      const within = (start: number, stop: number) => {
        let ms = 0
        const voicers = new Set<string>()
        for (const span of voice) {
          const part = Math.min(span.ended, stop) - Math.max(span.started, start)
          if (part <= 0) continue
          ms += part
          voicers.add(span.person)
        }
        const byRoom = new Map<string, number>()
        for (const moment of moments) {
          const part = Math.min(moment.ended, stop) - Math.max(moment.started, start)
          if (part > 0) byRoom.set(moment.room, (byRoom.get(moment.room) ?? 0) + part)
        }
        return { minutes: Math.round(ms / MINUTE), voicers: voicers.size, rooms: [...byRoom.values()].filter((total) => total >= TOGETHER_MIN).length }
      }
      const weeks: UsageWeek[] = []
      for (let start = from; start <= thisWeek; start += WEEK) weeks.push({ week: dayOf(start), ...groupsOf(moments, start, start + WEEK), ...within(start, start + WEEK) })
      const today = Math.floor(now / DAY) * DAY
      const days: UsageDay[] = []
      for (let start = today - 13 * DAY; start <= today; start += DAY) days.push({ day: dayOf(start), ...within(start, start + DAY) })
      const versions = db.query('SELECT version, platform, COUNT(DISTINCT account) AS people FROM app_days WHERE day >= ? GROUP BY version, platform ORDER BY people DESC, version DESC LIMIT 20').all(dayOf(now - 6 * DAY)) as UsageReport['versions']
      const first = db.query('SELECT min(started) AS at FROM voice_spans').get() as { at: number | null }
      const firstApp = db.query('SELECT min(day) AS day FROM app_days').get() as { day: string | null }
      const sinces = [first.at !== null ? dayOf(first.at) : null, firstApp.day].filter((one): one is string => !!one).sort()
      return {
        at: now,
        silentHub: db.query(`SELECT
          count(*) FILTER (WHERE opened > ?1 AND (posted IS NULL OR posted <= ?1)) AS day,
          count(*) FILTER (WHERE posted IS NULL OR posted <= ?2) AS week
          FROM hub_activity WHERE opened > ?2`).get(now - DAY, now - WEEK) as UsageReport['silentHub'],
        live: { people: new Set([...spans.keys()].map((key) => key.split('\n')[0])).size, rooms: rooms.size },
        weeks,
        days,
        versions,
        since: sinces[0] ?? null,
        ratings: ratingsReport(now),
        streamCalls: streamCallsReport(now),
      }
    },
    forget(account: string): void {
      if (!account) return
      const now = Date.now()
      metrics.forget(account)
      metricVoiceDevice.delete(account)
      for (const key of metricDevices.keys()) if (key.startsWith(account+'\n')) metricDevices.delete(key)
      for (const key of [...spans.keys()]) {
        const [person, room] = key.split('\n') as [string, string]
        if (person === account) usage.leave(person, room, now)
      }
      sessions.delete(account)
      devices.delete(account)
      db.transaction(() => {
        db.query('DELETE FROM voice_spans WHERE person = ?').run(account)
        db.query('DELETE FROM hub_activity WHERE visitor = ?').run(roomHash('hub-visitor:' + account))
        db.query('DELETE FROM app_days WHERE account = ?').run(account)
        db.query('DELETE FROM ratings WHERE account = ?').run(account)
        const rows = db.query('SELECT id, accounts FROM together WHERE instr(accounts, ?) > 0').all(account) as { id: number; accounts: string }[]
        for (const r of rows) {
          const kept = r.accounts.split(',').filter((a) => a && a !== account)
          if (kept.length < 2) db.query('DELETE FROM together WHERE id = ?').run(r.id)
          else db.query('UPDATE together SET accounts = ?, people = ? WHERE id = ?').run(kept.join(','), kept.length, r.id)
        }
      })()
    },
    close(now = Date.now()): void {
      usage.closeAll(now)
      db.close(true)
    },
  }
  return usage
}

/**
 * Who sits where, as a Map, saying every move: someone sat down (from null), moved, or got up (to null).
 * Every way a seat is taken or given up goes through set and delete, so nothing is missed.
 */
export class Seats<V extends { channel: string }> extends Map<string, V> {
  #moved: ((id: string, from: string | null, to: string | null) => void) | null = null
  #changed: ((channel: string) => void) | null = null
  constructor(moved: (id: string, from: string | null, to: string | null) => void, changed?: (channel: string) => void) {
    super()
    this.#moved = moved
    this.#changed = changed ?? null
  }
  override set(id: string, value: V): this {
    const was = super.get(id)?.channel ?? null
    super.set(id, value)
    if (was !== null && was !== value.channel) this.#changed?.(was)
    if (was !== value.channel) this.#moved?.(id, was, value.channel)
    this.#changed?.(value.channel)
    return this
  }
  override delete(id: string): boolean {
    const was = super.get(id)?.channel ?? null
    const had = super.delete(id)
    if (had && was !== null) {
      this.#changed?.(was)
      this.#moved?.(id, was, null)
    }
    return had
  }
  override clear(): void {
    for (const id of [...super.keys()]) this.delete(id)
  }
}
