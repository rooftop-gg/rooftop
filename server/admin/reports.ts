import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ReportWhy } from '../../shared/protocol'

/**
 * What people report to whoever runs the server: a message or a person, why, and what it was at that moment, so that
 * taking it back hides nothing. One SQLite file in the data folder (reports.db), beside the places it speaks of.
 *
 * Whoever runs the server decides with `rooftop reports`, from another process: the decision is written here, and the
 * server that runs reads it every few seconds and carries it out (`asked`, then `state`). An account barred here comes
 * into none of the places and not to the front desk.
 */
export interface Report {
  id: number
  at: number
  why: ReportWhy
  /** Who reports: their account when they have one, their name as shown. */
  by: string
  byName: string
  /** The place's address, or `home` for friends and their private messages. */
  place: string
  /** Who it is about: their account when they have one, their member id in that place, their name as shown. */
  about: string | null
  aboutMember: string | null
  aboutName: string
  /** The message reported, in the place (`message`) or between two friends (`note`). */
  message: number | null
  note: number | null
  /** What it said, and the addresses of its pictures, as it was when reported. */
  text: string
  files: string[]
  state: ReportState
  asked: Asked | null
}

/** A report as a place or the front desk hands it over. */
export type ReportInput = Omit<Report, 'id' | 'at' | 'state' | 'asked'>

/** What whoever runs the server may decide about a report. `abuse` marks a false/troll report, muting the reporter and barring on repeat; `lift` undoes `bar` or `abuse`. */
export type Asked = 'remove' | 'bar' | 'close' | 'lift' | 'abuse'
export type ReportState = 'open' | 'removed' | 'barred' | 'closed' | 'lifted' | 'abusive' | 'muted'

/** Reports one person can make in a day: enough for a bad evening, tightened during the first 24 h to stop throwaway-account trolls. */
export const REPORTS_PER_DAY = 20
export const NEW_ACCOUNT_REPORTS_PER_DAY = 2
export const NEW_ACCOUNT_AGE_MS = 24 * 3600 * 1000
/** Minimum delay between two distinct reports from the same non-staff reporter (anti-burst). */
export const DEFAULT_REPORT_COOLDOWN_MS = 30_000
/** Sliding window to coalesce burst/brigade alerts on the exact same target. */
export const TARGET_BURST_WINDOW_MS = 10 * 60_000
/** Distinct reporters on the same target within the burst window that triggers one summary alert. */
export const TARGET_BURST_SUMMARY_AT = 3
/** Confirmed abusive reports from the same reporter before automatic platform bar. */
export const ABUSE_BAR_STRIKES = 2
const DAY = 24 * 3600 * 1000
/** Rolling window for abuse strikes and silent reporter mute (strictly bounded within the 365-day privacy retention). */
export const ABUSE_STRIKE_TTL_MS = 90 * DAY
/** How long a report is kept, as the privacy page says; the one that closed an account stays while it is closed. */
const KEPT = 365 * DAY

export function openReports(folder: string) {
  mkdirSync(folder, { recursive: true })
  const db = new Database(join(folder, 'reports.db'), { create: true })
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;')
  // The command and the server write the same file: one waits for the other.
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec(`
    CREATE TABLE IF NOT EXISTS reports (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, why TEXT NOT NULL, by TEXT NOT NULL, by_name TEXT NOT NULL,
      place TEXT NOT NULL, about TEXT, about_member TEXT, about_name TEXT NOT NULL, message INTEGER, note INTEGER, text TEXT NOT NULL, files TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open', asked TEXT, decided INTEGER);
    CREATE INDEX IF NOT EXISTS reports_by ON reports (by, at);
    CREATE TABLE IF NOT EXISTS barred (account TEXT PRIMARY KEY, at INTEGER NOT NULL, report INTEGER);
    CREATE TABLE IF NOT EXISTS bar_causes (account TEXT NOT NULL, report INTEGER NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (account, report));
    CREATE INDEX IF NOT EXISTS bar_causes_acc ON bar_causes (account);
    INSERT OR IGNORE INTO bar_causes (account, report, kind, at) SELECT account, report, 'violation', at FROM barred WHERE report IS NOT NULL;
    CREATE TABLE IF NOT EXISTS report_abuse_events (report INTEGER PRIMARY KEY, account TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS report_abuse_by ON report_abuse_events (account);
  `)
  type Row = { id: number; at: number; why: ReportWhy; by: string; by_name: string; place: string; about: string | null; about_member: string | null; about_name: string; message: number | null; note: number | null; text: string; files: string; state: ReportState; asked: Asked | null }
  const toReport = (row: Row): Report => ({
    id: row.id, at: row.at, why: row.why, by: row.by, byName: row.by_name, place: row.place, about: row.about, aboutMember: row.about_member, aboutName: row.about_name,
    message: row.message, note: row.note, text: row.text, files: JSON.parse(row.files) as string[], state: row.state, asked: row.asked,
  })
  const forget = (now = Date.now()): void => {
    db.query('DELETE FROM report_abuse_events WHERE at < ?').run(now - ABUSE_STRIKE_TTL_MS)
    db.query("DELETE FROM bar_causes WHERE account LIKE '%#%' AND at < ?").run(now - KEPT)
    db.query("DELETE FROM barred WHERE account LIKE '%#%' AND at < ?").run(now - KEPT)
    db.query(
      `DELETE FROM reports WHERE at < ?
       AND id NOT IN (SELECT report FROM barred WHERE report IS NOT NULL)
       AND id NOT IN (SELECT report FROM bar_causes)
       AND id NOT IN (SELECT report FROM report_abuse_events)`,
    ).run(now - KEPT)
  }
  forget()
  const get = (id: number): Report | null => { const row = db.query('SELECT * FROM reports WHERE id = ?').get(id) as Row | null; return row ? toReport(row) : null }

  return {
    /** A report, kept with what it was about; null when this person reported too much today. */
    add(given: ReportInput, opts?: { maxPerDay?: number; now?: number; countWhyOnly?: boolean }): Report | null {
      const now = opts?.now ?? Date.now()
      forget(now)
      const limit = opts?.maxPerDay ?? REPORTS_PER_DAY
      const totalToday = (db.query("SELECT COUNT(*) AS n FROM reports WHERE by = ? AND state <> 'muted' AND at > ?").get(given.by, now - DAY) as { n: number }).n
      if (totalToday >= REPORTS_PER_DAY) return null
      if (opts?.countWhyOnly) {
        if ((db.query("SELECT COUNT(*) AS n FROM reports WHERE by = ? AND why = ? AND state <> 'muted' AND at > ?").get(given.by, given.why, now - DAY) as { n: number }).n >= limit) return null
      } else if (totalToday >= limit) {
        return null
      }
      const { lastInsertRowid } = db.query('INSERT INTO reports (at, why, by, by_name, place, about, about_member, about_name, message, note, text, files) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(now, given.why, given.by, given.byName, given.place, given.about, given.aboutMember, given.aboutName, given.message, given.note, given.text.slice(0, 4000), JSON.stringify(given.files.slice(0, 8)))
      return get(Number(lastInsertRowid))
    },
    /** Archive up to 2/24h child-safety reports from a directly muted reporter as closed `'muted'` for compliance review without alerting moderation. */
    addMuted(given: ReportInput, opts?: { now?: number }): Report | null {
      const now = opts?.now ?? Date.now()
      forget(now)
      if ((db.query("SELECT COUNT(*) AS n FROM reports WHERE by = ? AND state = 'muted' AND at > ?").get(given.by, now - DAY) as { n: number }).n >= NEW_ACCOUNT_REPORTS_PER_DAY) return null
      const { lastInsertRowid } = db.query("INSERT INTO reports (at, why, by, by_name, place, about, about_member, about_name, message, note, text, files, state, decided) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'muted', ?)")
        .run(now, given.why, given.by, given.byName, given.place, given.about, given.aboutMember, given.aboutName, given.message, given.note, given.text.slice(0, 4000), JSON.stringify(given.files.slice(0, 8)), now)
      return get(Number(lastInsertRowid))
    },
    get,
    /**
     * The report still open that this person already made about the same thing (the same message, or the same person
     * in the same place), if any. Their next ones are not a second alert: one person reported a server's owner under
     * six reasons in four minutes, eight alerts in all (2026-11-22). Once it is decided, they can report it again. A
     * report about a child is never folded into one made for another reason.
     */
    same(given: ReportInput): Report | null {
      const row = db.query(`SELECT * FROM reports WHERE by = ? AND place = ? AND state = 'open' AND asked IS NULL AND message IS ? AND note IS ?
        AND COALESCE(about, about_member, about_name) IS COALESCE(?, ?, ?) AND (why = 'child' OR ? <> 'child') ORDER BY id LIMIT 1`)
        .get(given.by, given.place, given.message, given.note, given.about, given.aboutMember, given.aboutName, given.why) as Row | null
      return row ? toReport(row) : null
    },
    /** Newest first: those still open, or all of them. */
    list: (all = false): Report[] => (db.query(`SELECT * FROM reports ${all ? '' : "WHERE state = 'open' OR asked IS NOT NULL"} ORDER BY id DESC LIMIT 200`).all() as Row[]).map(toReport),
    /** A decision, for the server that runs to carry out. */
    ask(id: number, asked: Asked): boolean { return db.query('UPDATE reports SET asked = ? WHERE id = ?').run(asked, id).changes > 0 },
    /** Decisions not carried out yet, oldest first. */
    pending: (): Report[] => (db.query('SELECT * FROM reports WHERE asked IS NOT NULL ORDER BY id').all() as Row[]).map(toReport),
    done(id: number, state: ReportState): void { db.query('UPDATE reports SET state = ?, asked = NULL, decided = ? WHERE id = ?').run(state, Date.now(), id) },
    bar(account: string, report: number, kind: 'violation' | 'abuse' = 'violation'): void {
      const now = Date.now()
      db.query('INSERT OR IGNORE INTO bar_causes (account, report, kind, at) VALUES (?, ?, ?, ?)').run(account, report, kind, now)
      if (!account.includes('#')) db.query('INSERT OR IGNORE INTO barred (account, at, report) VALUES (?, ?, ?)').run(account, now, report)
    },
    lift(account: string): void {
      db.query('DELETE FROM bar_causes WHERE account = ?').run(account)
      db.query('DELETE FROM barred WHERE account = ?').run(account)
    },
    barred: (account: string): boolean => !!db.query('SELECT 1 FROM barred WHERE account = ?').get(account),
    hasBarCause: (account: string, report: number): boolean =>
      !!db.query('SELECT 1 FROM bar_causes WHERE account = ? AND report = ?').get(account, report)
      || !!db.query('SELECT 1 FROM barred WHERE account = ? AND report = ?').get(account, report),
    /** True when removing this specific report bar cause would leave zero other bar causes for `account`. */
    onlyBarCause: (account: string, report: number): boolean =>
      !!db.query('SELECT 1 FROM bar_causes WHERE account = ? AND report = ?').get(account, report)
      && !db.query('SELECT 1 FROM bar_causes WHERE account = ? AND report <> ? LIMIT 1').get(account, report),
    /** True when `account` has an abuse-strike bar cause and zero violation bar causes. */
    onlyAbuseBars: (account: string): boolean =>
      !!db.query("SELECT 1 FROM bar_causes WHERE account = ? AND kind = 'abuse' LIMIT 1").get(account)
      && !db.query("SELECT 1 FROM bar_causes WHERE account = ? AND kind <> 'abuse' LIMIT 1").get(account),
    /** Remove this specific report bar cause; returns true (safe to unban) only when zero other bar causes remain. */
    liftBarCause(account: string, report: number): boolean {
      const removed = db.query('DELETE FROM bar_causes WHERE account = ? AND report = ?').run(account, report).changes > 0
      const remaining = db.query('SELECT report FROM bar_causes WHERE account = ? ORDER BY at DESC LIMIT 1').get(account) as { report: number } | null
      if (remaining) {
        if (!account.includes('#')) db.query('INSERT OR REPLACE INTO barred (account, at, report) VALUES (?, ?, ?)').run(account, Date.now(), remaining.report)
        return false
      }
      if (!removed && !db.query('SELECT 1 FROM barred WHERE account = ? AND (report = ? OR report IS NULL)').get(account, report)) return false
      db.query('DELETE FROM barred WHERE account = ?').run(account)
      return true
    },
    /** Remove abuse-strike bar causes when active strikes drop below threshold; returns true (safe to unban) only when zero violation bar causes remain. */
    liftAbuseBars(account: string): boolean {
      const removed = db.query("DELETE FROM bar_causes WHERE account = ? AND kind = 'abuse'").run(account).changes > 0
      if (!removed) return false
      const remaining = db.query('SELECT report FROM bar_causes WHERE account = ? ORDER BY at DESC LIMIT 1').get(account) as { report: number } | null
      if (remaining) {
        if (!account.includes('#')) db.query('INSERT OR REPLACE INTO barred (account, at, report) VALUES (?, ?, ?)').run(account, Date.now(), remaining.report)
        return false
      }
      db.query('DELETE FROM barred WHERE account = ?').run(account)
      return true
    },
    /** Timestamp (ms) of the latest report filed by this reporter, or null if none. */
    lastReportAt(by: string): number | null {
      const row = db.query('SELECT MAX(at) AS at FROM reports WHERE by = ?').get(by) as { at: number | null } | null
      return row?.at ?? null
    },
    /** Open reports targeting the same account/member within `windowMs`, for brigading/burst alert coalescing. */
    recentOpenOnTarget(
      target: { about: string | null; aboutMember: string | null; place: string },
      windowMs = TARGET_BURST_WINDOW_MS,
      now = Date.now(),
    ): { openCount: number; reporters: number } {
      const since = now - windowMs
      const row = target.about
        ? db.query("SELECT COUNT(*) AS openCount, COUNT(DISTINCT by) AS reporters FROM reports WHERE state = 'open' AND asked IS NULL AND about = ? AND at > ?").get(target.about, since)
        : target.aboutMember
          ? db.query("SELECT COUNT(*) AS openCount, COUNT(DISTINCT by) AS reporters FROM reports WHERE state = 'open' AND asked IS NULL AND place = ? AND about_member = ? AND at > ?").get(target.place, target.aboutMember, since)
          : null
      const typed = row as { openCount: number; reporters: number } | null
      return { openCount: typed?.openCount ?? 0, reporters: typed?.reporters ?? 0 }
    },
    /** Record a confirmed abusive report against its author (idempotent per report ID) and return active strikes within TTL. */
    markAbuse(account: string, report: number, now = Date.now()): number {
      db.query('DELETE FROM report_abuse_events WHERE at < ?').run(now - ABUSE_STRIKE_TTL_MS)
      db.query('INSERT OR IGNORE INTO report_abuse_events (report, account, at) VALUES (?, ?, ?)').run(report, account, now)
      return (db.query('SELECT COUNT(*) AS n FROM report_abuse_events WHERE account = ? AND at > ?').get(account, now - ABUSE_STRIKE_TTL_MS) as { n: number }).n
    },
    /** Undo a single abusive-report strike (only for `report`, preserving any other active strikes) and return remaining strikes. */
    undoAbuse(account: string, report: number, now = Date.now()): number {
      db.query('DELETE FROM report_abuse_events WHERE report = ? AND account = ?').run(report, account)
      return (db.query('SELECT COUNT(*) AS n FROM report_abuse_events WHERE account = ? AND at > ?').get(account, now - ABUSE_STRIKE_TTL_MS) as { n: number }).n
    },
    /** True when this reporter's future reports are silently discarded (active confirmed troll/abuse strike within 90d TTL). */
    isMutedReporter: (account: string, now = Date.now()): boolean =>
      !!db.query('SELECT 1 FROM report_abuse_events WHERE account = ? AND at > ? LIMIT 1').get(account, now - ABUSE_STRIKE_TTL_MS),
    /** Active confirmed abuse strikes recorded for this reporter within the 90d rolling TTL. */
    abuseStrikes: (account: string, now = Date.now()): number =>
      (db.query('SELECT COUNT(*) AS n FROM report_abuse_events WHERE account = ? AND at > ?').get(account, now - ABUSE_STRIKE_TTL_MS) as { n: number }).n,
    close: (): void => db.close(),
  }
}
