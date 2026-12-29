// At the computer or not: what a page says, and when an app tells the server again.
import { expect, test } from 'bun:test'
import { DESK_HOLD, deskHoldsUntil, deskNews, pageDesk } from './desk'

test('a page in sight and in focus is active since its last input; out of sight it does not know', () => {
  expect(pageDesk(true, true, 4200)).toEqual({ state: 'active', ago: 4200 })
  expect(pageDesk(true, false, 0)).toEqual({ state: 'unknown', ago: 0 })
  expect(pageDesk(false, true, 0)).toEqual({ state: 'unknown', ago: 0 })
})

test('active holds the phone 10 min after the last hand, locked 1 min, unknown not at all', () => {
  expect(deskHoldsUntil('active', 1000)).toBe(1000 + DESK_HOLD.idle)
  expect(deskHoldsUntil('locked', 1000)).toBe(1000 + 60_000)
  expect(deskHoldsUntil('unknown', 1000)).toBe(0)
})

test('told again on a new state, or a hand seen again more than 30 s later', () => {
  expect(deskNews(null, { state: 'unknown', since: 0 })).toBe(true)
  expect(deskNews({ state: 'active', since: 0 }, { state: 'locked', since: 5 })).toBe(true)
  expect(deskNews({ state: 'active', since: 0 }, { state: 'active', since: 20_000 })).toBe(false)
  expect(deskNews({ state: 'active', since: 0 }, { state: 'active', since: 31_000 })).toBe(true)
  expect(deskNews({ state: 'locked', since: 0 }, { state: 'locked', since: 90_000 })).toBe(false)
})
