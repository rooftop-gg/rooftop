import { describe, expect, test } from 'bun:test'
import { spaceLink } from './space-search'

describe('the link of a space', () => {
  test('the link: a public space\'s alone, a private one\'s only with its key', () => {
    expect(spaceLink('https://rooftop.gg/', 'squad', 'public')).toBe('https://rooftop.gg/i/squad')
    expect(spaceLink('https://rooftop.gg', 'jdr', 'private')).toBeNull()
    expect(spaceLink('https://rooftop.gg', 'jdr', 'private', 'k3y')).toBe('https://rooftop.gg/i/jdr#k3y')
  })
})
