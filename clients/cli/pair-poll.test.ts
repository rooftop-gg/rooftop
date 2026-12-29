import { expect, test } from 'bun:test'
import { DEFAULT_PAIR_POLL_MS, nextPollDelayMs, parseRetryAfterSec, resolveBasePollMs } from './pair-poll'

test('resolveBasePollMs defaults to 5s, honors server interval, and allows env override for tests', () => {
  expect(resolveBasePollMs(undefined)).toBe(DEFAULT_PAIR_POLL_MS)
  expect(resolveBasePollMs(2)).toBe(DEFAULT_PAIR_POLL_MS)
  expect(resolveBasePollMs(7)).toBe(7000)
  expect(resolveBasePollMs(5, '120')).toBe(120)
  expect(resolveBasePollMs(5, '10')).toBe(50)
})

test('parseRetryAfterSec parses integer seconds, HTTP-date headers, and JSON body fallback', () => {
  expect(parseRetryAfterSec('10')).toBe(10)
  const now = Date.UTC(2026, 11, 24, 10, 0, 0)
  const later = new Date(now + 12_000).toUTCString()
  expect(parseRetryAfterSec(later, undefined, now)).toBe(12)
  expect(parseRetryAfterSec(null, 8)).toBe(8)
  expect(parseRetryAfterSec('invalid', undefined, now)).toBeNull()
})

test('nextPollDelayMs backs off on HTTP 429 and 5xx/network errors and resets on 200', () => {
  const after429 = nextPollDelayMs({ baseMs: 5000, currentMs: 5000, status: 429, ok: false, retryAfterSec: 10 })
  expect(after429).toBe(10_000)
  const afterSecond429 = nextPollDelayMs({ baseMs: 5000, currentMs: after429, status: 429, ok: false, retryAfterSec: 10 })
  expect(afterSecond429).toBe(20_000)
  const afterHeader429 = nextPollDelayMs({ baseMs: 5000, currentMs: 5000, status: 429, ok: false, retryAfterSec: 25 })
  expect(afterHeader429).toBe(25_000)
  const after503 = nextPollDelayMs({ baseMs: 5000, currentMs: 5000, status: 503, ok: false })
  expect(after503).toBe(10_000)
  const afterNetErr = nextPollDelayMs({ baseMs: 5000, currentMs: 10_000, status: 0, ok: false })
  expect(afterNetErr).toBe(20_000)
  const afterOk = nextPollDelayMs({ baseMs: 5000, currentMs: 20_000, status: 200, ok: true })
  expect(afterOk).toBe(5000)
})
