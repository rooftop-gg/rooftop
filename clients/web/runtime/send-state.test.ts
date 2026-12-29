import { expect, test } from 'bun:test'
import { ALONE, changesIn, type Course, LASTS, leavesAlone, lookOf, QUIET, tapped, troubled, verdictOf, waitBefore } from './send-state'

const course = (): Course => ({ from: 0, tries: 0 })

test('the wait doubles from 2 s to 60 s, drawn between half and all of it', () => {
  expect([1, 2, 3, 4, 5, 6, 20].map((n) => waitBefore(n, () => 1))).toEqual([2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000])
  expect([1, 6].map((n) => waitBefore(n, () => 0))).toEqual([1000, 30_000])
  const drawn = new Set(Array.from({ length: 50 }, () => waitBefore(6)))
  expect(drawn.size).toBeGreaterThan(10)
})

test('a file refused for what it is is never asked again, the rest is', () => {
  for (const status of [413, 415, 422]) expect(verdictOf({ status })).toBe('file')
  expect(verdictOf({ status: 400, code: 'file_empty' })).toBe('file')
  for (const status of [401, 408, 429, 500, 502, 503]) expect(verdictOf({ status })).toBe('again')
  expect(verdictOf({ status: 503, code: 'scan_unavailable' })).toBe('again')
  expect(verdictOf(new Error('network error'))).toBe('again')
  expect(verdictOf({ status: 403 })).toBe('tap')
})

test('ours: silent for 10 s, then waiting, then not sent after 60 s, and it still leaves by itself', () => {
  const one = course()
  expect(lookOf(one, 0)).toBe('sending')
  troubled(one, 'ours', 1000)
  troubled(one, 'ours', 5000)
  expect(one.tries).toBe(2)
  expect(lookOf(one, 1000 + QUIET - 1)).toBe('sending')
  expect(changesIn(one, 1000)).toBe(QUIET)
  expect(lookOf(one, 1000 + QUIET)).toBe('ours')
  expect(changesIn(one, 1000 + QUIET)).toBe(LASTS - QUIET)
  expect(lookOf(one, 1000 + LASTS)).toBe('failed')
  expect(changesIn(one, 1000 + LASTS)).toBeNull()
  expect(leavesAlone(one, 1000 + LASTS)).toBe(true)
})

test('offline is said at once and never becomes not sent', () => {
  const one = course()
  troubled(one, 'ours', 0)
  troubled(one, 'offline', 5000)
  expect(lookOf(one, 5000)).toBe('offline')
  expect(lookOf(one, 5000 + 10 * LASTS)).toBe('offline')
  // Back, and the server cannot take it: the 10 s start then.
  troubled(one, 'ours', 900_000)
  expect(lookOf(one, 900_000)).toBe('sending')
})

test('after 24 h it waits for a tap, which starts it again', () => {
  const one = course()
  expect(leavesAlone(one, ALONE - 1)).toBe(true)
  expect(leavesAlone(one, ALONE)).toBe(false)
  one.held = true
  troubled(one, 'ours', ALONE)
  expect(lookOf(one, ALONE)).toBe('failed')
  tapped(one, ALONE)
  expect(lookOf(one, ALONE)).toBe('sending')
  expect(leavesAlone(one, ALONE + 1)).toBe(true)
  expect(one.tries).toBe(0)
})
