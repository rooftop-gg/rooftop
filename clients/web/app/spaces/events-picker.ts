/** Pure civil-date and time-slot helpers for the server events picker. */

export function formatYmd(year: number, month1: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function parseYmd(ymd: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1) return null
  if (day > calendarDaysInMonth(year, month - 1)) return null
  return { year, month, day }
}

export function parseHm(hm: string): { hours: number; minutes: number } | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hm.trim())
  if (!m) return null
  const hours = Number(m[1])
  const minutes = Number(m[2])
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
  return { hours, minutes }
}

/** True when a valid HH:MM value is not on a 15-minute slot boundary (e.g. 21:10). */
export function isOffQuarterHour(hm: string): boolean {
  const parsed = parseHm(hm)
  return parsed !== null && parsed.minutes % 15 !== 0
}

/** Local civil date string (YYYY-MM-DD) derived directly from local date components, avoiding midnight timestamps. */
export function localTodayYmd(now: Date = new Date()): string {
  return formatYmd(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

/** Pure civil-date comparison immune to DST spring-forward/fall-back midnight edge cases. */
export function isPastCalendarDay(ymd: string, todayYmd: string): boolean {
  const target = parseYmd(ymd)
  const today = parseYmd(todayYmd)
  if (!target || !today) return false
  const targetKey = target.year * 10000 + target.month * 100 + target.day
  const todayKey = today.year * 10000 + today.month * 100 + today.day
  return targetKey < todayKey
}

/** Number of days in a civil month (month0 is 0-indexed: 0 = Jan .. 11 = Dec). */
export function calendarDaysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate()
}

/** Day-of-week index of the 1st of a civil month (Mon = 0 .. Sun = 6). */
export function calendarFirstDowMon0(year: number, month0: number): number {
  return (new Date(Date.UTC(year, month0, 1)).getUTCDay() + 6) % 7
}

/** Parse a local YYYY-MM-DD + HH:MM pair into epoch ms, preserving arbitrary minutes like 21:10. */
export function parseLocalDateTimeMs(ymd: string, hm: string): number | null {
  const d = parseYmd(ymd)
  const t = parseHm(hm)
  if (!d || !t) return null
  const dt = new Date(d.year, d.month - 1, d.day, t.hours, t.minutes, 0, 0)
  if (Number.isNaN(dt.getTime())) return null
  if (dt.getFullYear() !== d.year || dt.getMonth() !== d.month - 1 || dt.getDate() !== d.day) return null
  return dt.getTime()
}
