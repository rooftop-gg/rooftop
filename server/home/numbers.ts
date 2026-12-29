import { DAY } from './keys'
import { SOMEONE } from './people'
import type { Home } from './types'

/** The days people were here. A deleted account, a test or a bot can still leave a day: it is nobody. */
const DAYS = `(SELECT account, day FROM activity_days WHERE account IN (SELECT account FROM people WHERE ${SOMEONE}))`

/** The numbers of the day: never who, never what. */
export const numbersOf = (home: Home) => {
  const { db } = home

  return {
    /** For the day's numbers (including unique DAU/WAU/MAU/YAU, stickiness %, and desktop Rust vs Electron counts): never who, never what. */
    numbers(now = Date.now()): { friendships: number; messages: number; phones: number; dau: number; wau: number; mau: number; yau: number; stickiness: number; accounts: number; rustDesktop: number; electronDesktop: number } {
      const count = (query: string): number => (db.query(query).get() as { n: number }).n
      const activeSince = (days: number): number =>
        (db.query(`SELECT COUNT(DISTINCT account) AS n FROM ${DAYS} WHERE day >= ?`).get(home.people.utcDay(now - (days - 1) * DAY)) as { n: number }).n
      const dau = activeSince(1)
      const wau = activeSince(7)
      const mau = activeSince(30)
      const yau = activeSince(365)
      const rustDesktop = count("SELECT COUNT(*) AS n FROM desktop_clients WHERE engine = 'rust'")
      const electronDesktop = count("SELECT COUNT(*) AS n FROM desktop_clients WHERE engine = 'electron'")
      return {
        friendships: count('SELECT COUNT(*) AS n FROM links WHERE asked_by IS NULL'),
        messages: count('SELECT COUNT(*) AS n FROM notes'),
        phones: count('SELECT COUNT(*) AS n FROM devices'),
        dau,
        wau,
        mau,
        yau,
        stickiness: mau > 0 ? Math.round((100 * dau) / mau) : 0,
        accounts: count(`SELECT COUNT(DISTINCT account) AS n FROM ${DAYS}`),
        rustDesktop,
        electronDesktop,
      }
    },
    /** Each of the last `days` days: accounts active that day, over the 7 and the 30 days ending with it. */
    rolling(now = Date.now(), days = 30): { at: string; dau: number; wau: number; mau: number }[] {
      const last = home.people.utcDay(now)
      return db.query(`
        WITH RECURSIVE span(at, n) AS (SELECT ?1, 1 UNION ALL SELECT date(at, '-1 day'), n + 1 FROM span WHERE n < ?2)
        SELECT span.at AS at,
          COUNT(DISTINCT CASE WHEN a.day = span.at THEN a.account END) AS dau,
          COUNT(DISTINCT CASE WHEN a.day > date(span.at, '-7 day') THEN a.account END) AS wau,
          COUNT(DISTINCT a.account) AS mau
        FROM span LEFT JOIN ${DAYS} a ON a.day > date(span.at, '-30 day') AND a.day <= span.at
        GROUP BY span.at ORDER BY span.at`).all(last, days) as { at: string; dau: number; wau: number; mau: number }[]
    },
    desktopFleet: home.devices.desktopFleetCounts,
    metricHistory: (from: string) => db.query(`SELECT account,day FROM ${DAYS} WHERE day>=?`).all(from) as { account: string; day: string }[],
    /** An account of ours: the days it left before we said so are nobody's. */
    uncount: (account: string): void => { db.query('DELETE FROM activity_days WHERE account = ?').run(account) },
    /** Active today, for something done elsewhere than here (a server's room). */
    active: (account: string, at = Date.now()): void => home.people.touch(account, at),
    /**
     * Active accounts by day over `days` days (oldest first), by calendar week (Monday, UTC) over `weeks`
     * weeks, and how many of those first seen each week came back the day after (J1) and on the 7th day (J7).
     * Only days already over are judged, and the very first day counted is left out: who was already
     * there before anything was counted is not new.
     */
    activity(now = Date.now(), days = 14, weeks = 12): { since: string | null; days: { day: string; active: number }[]; weeks: { week: string; active: number; fresh: number; d1: number | null; d7: number | null }[] } {
      const today = Math.floor(now / DAY) * DAY
      const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY
      const since = (db.query(`SELECT min(day) AS day FROM ${DAYS}`).get() as { day: string | null }).day
      const byDay = new Map((db.query(`SELECT day, COUNT(*) AS n FROM ${DAYS} WHERE day >= ? GROUP BY day`).all(home.people.utcDay(today - (days - 1) * DAY)) as { day: string; n: number }[]).map((one) => [one.day, one.n]))
      const dayRows: { day: string; active: number }[] = []
      for (let at = today - (days - 1) * DAY; at <= today; at += DAY) dayRows.push({ day: home.people.utcDay(at), active: byDay.get(home.people.utcDay(at)) ?? 0 })
      const from = monday - (weeks - 1) * 7 * DAY
      const firsts = db.query(`
        WITH firsts AS (SELECT account, MIN(day) AS first FROM ${DAYS} GROUP BY account)
        SELECT first,
          EXISTS (SELECT 1 FROM ${DAYS} a WHERE a.account = f.account AND a.day = date(f.first, '+1 day')) AS d1,
          EXISTS (SELECT 1 FROM ${DAYS} a WHERE a.account = f.account AND a.day = date(f.first, '+7 day')) AS d7
        FROM firsts f WHERE first >= ? AND first > ?
      `).all(home.people.utcDay(from), since ?? '') as { first: string; d1: number; d7: number }[]
      const weekRows: { week: string; active: number; fresh: number; d1: number | null; d7: number | null }[] = []
      for (let at = from; at <= monday; at += 7 * DAY) {
        const start = home.people.utcDay(at)
        const stop = home.people.utcDay(at + 7 * DAY)
        const active = (db.query(`SELECT COUNT(DISTINCT account) AS n FROM ${DAYS} WHERE day >= ? AND day < ?`).get(start, stop) as { n: number }).n
        const fresh = firsts.filter((one) => one.first >= start && one.first < stop)
        // Judged only for those whose day after (or 7th day) is over.
        const share = (after: number, came: 'd1' | 'd7'): number | null => {
          const known = fresh.filter((one) => Date.parse(`${one.first}T00:00:00Z`) + (after + 1) * DAY <= today)
          return known.length ? Math.round((100 * known.filter((one) => one[came]).length) / known.length) : null
        }
        weekRows.push({ week: start, active, fresh: fresh.length, d1: share(1, 'd1'), d7: share(7, 'd7') })
      }
      return { since, days: dayRows, weeks: weekRows }
    },
  }
}
