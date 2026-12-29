import { expect, test } from 'bun:test'
import { fromMachine } from './webhooks'

test("a webhook's card and a bot's line are a machine's: no chat sound, only a tag rings", () => {
  expect(fromMachine({ author: 'webhook:abc', webhook: { id: 'abc' } })).toBe(true)
  expect(fromMachine({ author: 'bot:support' })).toBe(true)
  expect(fromMachine({ author: 'hook:abc' })).toBe(true)
  expect(fromMachine({ author: 'm-1234' })).toBe(false)
})
