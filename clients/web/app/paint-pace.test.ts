import { afterEach, beforeEach, expect, jest, test } from 'bun:test'
import { DRAW_EVERY, pace } from './paint-pace'

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

/** A drawing that says when it was made, and takes `cost` ms. */
function drawing(cost = 0) {
  const seen = { time: 0, drawn: [] as number[] }
  const one = pace(() => seen.time)
  const paint = (): void => { one.started(); seen.drawn.push(seen.time); seen.time += cost; one.ended() }
  const pass = (ms: number): void => { for (let i = 0; i < ms; i++) { seen.time += 1; jest.advanceTimersByTime(1) } }
  return { seen, paint, pass, soon: () => one.soon(paint) }
}

test('something alone is drawn right away', () => {
  const { seen, soon, pass } = drawing()
  soon()
  pass(1)
  expect(seen.drawn).toEqual([1])
  pass(1000)
  soon()
  pass(1)
  expect(seen.drawn).toEqual([1, 1002])
})

test('a hundred people back within a second: a dozen drawings at most, the last one after everybody', () => {
  const { seen, soon, pass } = drawing()
  for (let i = 0; i < 100; i++) { soon(); pass(10) }
  const lastBack = 990
  pass(DRAW_EVERY + 1)
  expect(seen.drawn.length).toBeLessThanOrEqual(12)
  expect(seen.drawn.at(-1)!).toBeGreaterThanOrEqual(lastBack)
  const count = seen.drawn.length
  pass(1000)
  expect(seen.drawn.length).toBe(count)
})

test('after a slow drawing, what waited in line is drawn once, together', () => {
  const { seen, soon, pass } = drawing(300)
  soon()
  pass(1)
  seen.time += 200
  for (let i = 0; i < 30; i++) soon()
  expect(seen.drawn.length).toBe(1)
  pass(1)
  expect(seen.drawn.length).toBe(2)
  pass(1000)
  expect(seen.drawn.length).toBe(2)
})

test('a drawing asked by a press takes with it what was waiting', () => {
  const { seen, soon, paint, pass } = drawing()
  soon()
  pass(1)
  soon()
  pass(20)
  paint()
  expect(seen.drawn.length).toBe(2)
  pass(1000)
  expect(seen.drawn.length).toBe(2)
})
