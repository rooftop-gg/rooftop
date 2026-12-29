import { expect, test } from 'bun:test'
import { STREAMS_AT_ONCE } from './multiscreen'

test('supports up to 9 simultaneous streams', () => {
  expect(STREAMS_AT_ONCE).toBe(9)
})
