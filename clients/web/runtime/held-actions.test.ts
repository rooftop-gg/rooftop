import { expect, test } from 'bun:test'
import { createHeldActions } from './held-actions'

test('a reaction, a deletion and a read wait for the server; a call, a search or sealed words do not', () => {
  const held = createHeldActions()
  expect(held.keep({ t: 'react', message: 1, emoji: 'x' })).toBe(true)
  expect(held.keep({ t: 'unsay', message: 2 })).toBe(true)
  expect(held.keep({ t: 'read', channel: 'a', upTo: 3 })).toBe(true)
  expect(held.keep({ t: 'voice', state: null })).toBe(false)
  expect(held.keep({ t: 'search', q: 'x' })).toBe(false)
  expect(held.keep({ t: 'edit', message: 1, text: '', e2ee: {} } as never)).toBe(false)
  expect(held.take().map((one) => one.t)).toEqual(['react', 'unsay', 'read'])
  expect(held.take()).toEqual([])
})

test('what was done too long ago is not done by surprise, and the list is bounded', () => {
  let now = 0
  const held = createHeldActions(() => now)
  held.keep({ t: 'unsay', message: 1 })
  now = 14_000
  held.keep({ t: 'unsay', message: 2 })
  now = 16_000
  expect(held.take()).toEqual([{ t: 'unsay', message: 2 }])
  for (let i = 0; i < 100; i++) held.keep({ t: 'unsay', message: i })
  expect(held.take()).toHaveLength(48)
})
