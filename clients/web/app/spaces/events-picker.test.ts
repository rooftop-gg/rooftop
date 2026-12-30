import { expect, test } from 'bun:test'
import {
  calendarDaysInMonth,
  calendarFirstDowMon0,
  formatYmd,
  isOffQuarterHour,
  isPastCalendarDay,
  localTodayYmd,
  parseLocalDateTimeMs,
  parseYmd,
} from './events-picker'

test('off-15-minute event times like 21:10 are detected and preserved cleanly', () => {
  expect(isOffQuarterHour('21:10')).toBe(true)
  expect(isOffQuarterHour('00:01')).toBe(true)
  expect(isOffQuarterHour('23:59')).toBe(true)
  expect(isOffQuarterHour('21:00')).toBe(false)
  expect(isOffQuarterHour('21:15')).toBe(false)
  expect(isOffQuarterHour('21:30')).toBe(false)
  expect(isOffQuarterHour('21:45')).toBe(false)
  expect(isOffQuarterHour('')).toBe(false)
  expect(isOffQuarterHour('25:10')).toBe(false)

  const ms = parseLocalDateTimeMs('2026-12-30', '21:10')
  expect(ms).not.toBeNull()
  const roundTrip = new Date(ms!)
  expect(roundTrip.getFullYear()).toBe(2026)
  expect(roundTrip.getMonth()).toBe(11)
  expect(roundTrip.getDate()).toBe(30)
  expect(roundTrip.getHours()).toBe(21)
  expect(roundTrip.getMinutes()).toBe(10)
})

test('past-day disabling uses pure civil dates across DST transitions and month/year boundaries', () => {
  // Spring-forward & fall-back DST boundaries (Europe + US)
  for (const [today, yesterday, tomorrow] of [
    ['2026-03-29', '2026-03-28', '2026-03-30'],
    ['2026-10-25', '2026-10-24', '2026-10-26'],
    ['2026-03-08', '2026-03-07', '2026-03-09'],
    ['2026-11-01', '2026-10-31', '2026-11-02'],
    ['2027-01-01', '2026-12-31', '2027-01-02'],
    ['2028-02-29', '2028-02-28', '2028-03-01'],
  ] as const) {
    expect(isPastCalendarDay(yesterday, today)).toBe(true)
    expect(isPastCalendarDay(today, today)).toBe(false)
    expect(isPastCalendarDay(tomorrow, today)).toBe(false)
  }

  // Late-night local time still maps to its local civil day
  const lateNight = new Date(2026, 2, 29, 23, 59, 59, 999)
  expect(localTodayYmd(lateNight)).toBe('2026-03-29')
  const earlyMorning = new Date(2026, 2, 29, 0, 0, 0, 1)
  expect(localTodayYmd(earlyMorning)).toBe('2026-03-29')
})

test('civil calendar helpers validate dates and handle leap years cleanly', () => {
  expect(formatYmd(2026, 3, 8)).toBe('2026-03-08')
  expect(parseYmd('2026-02-31')).toBeNull()
  expect(parseYmd('2028-02-29')).toEqual({ year: 2028, month: 2, day: 29 })
  expect(calendarDaysInMonth(2026, 1)).toBe(28)
  expect(calendarDaysInMonth(2028, 1)).toBe(29)
  expect(calendarFirstDowMon0(2024, 0)).toBe(0) // 2024-01-01 is Monday
})
