import { describe, expect, test } from 'bun:test'
import {
  MAX_RECENT_EMAILS,
  RECENT_EMAILS_KEY,
  forgetRecentEmail,
  loadRecentEmails,
  normalizeRecentEmail,
  parseRecentEmails,
  rememberRecentEmail,
  removeRecentEmail,
  saveRecentEmail,
  type KeyValueStorage,
} from './recent-emails'

function memStorage(): KeyValueStorage {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v) },
    removeItem: (k) => { map.delete(k) },
  }
}

describe('recent-emails', () => {
  test('normalizes valid emails and rejects invalid input', () => {
    expect(normalizeRecentEmail('  Alice@Example.COM  ')).toBe('alice@example.com')
    expect(normalizeRecentEmail('')).toBeNull()
    expect(normalizeRecentEmail('not-an-email')).toBeNull()
    expect(normalizeRecentEmail('a@b')).toBeNull()
    expect(normalizeRecentEmail('a b@c.com')).toBeNull()
  })

  test('deduplicates, moves most recent first, and bounds to MAX_RECENT_EMAILS', () => {
    let list: string[] = []
    list = rememberRecentEmail(list, 'one@gmail.com')
    list = rememberRecentEmail(list, 'two@outlook.com')
    list = rememberRecentEmail(list, 'three@icloud.com')
    list = rememberRecentEmail(list, 'four@proton.me')
    expect(list).toEqual(['four@proton.me', 'three@icloud.com', 'two@outlook.com'])
    expect(list.length).toBe(MAX_RECENT_EMAILS)

    list = rememberRecentEmail(list, 'TWO@outlook.com')
    expect(list).toEqual(['two@outlook.com', 'four@proton.me', 'three@icloud.com'])
  })

  test('removes matching email case-insensitively', () => {
    const next = removeRecentEmail(['alice@gmail.com', 'bob@proton.me'], 'ALICE@GMAIL.COM')
    expect(next).toEqual(['bob@proton.me'])
  })

  test('parses malformed JSON gracefully and bounds parsed entries', () => {
    expect(parseRecentEmails(null)).toEqual([])
    expect(parseRecentEmails('{bad json')).toEqual([])
    expect(parseRecentEmails(JSON.stringify(['A@B.CO', 'a@b.co', 'bad', 'c@d.co', 'e@f.co', 'g@h.co']))).toEqual([
      'a@b.co',
      'c@d.co',
      'e@f.co',
    ])
  })

  test('storage helpers save, load, and clear key when last email is forgotten', () => {
    const store = memStorage()
    saveRecentEmail(store, 'Alex@Rooftop.gg')
    expect(loadRecentEmails(store)).toEqual(['alex@rooftop.gg'])
    forgetRecentEmail(store, 'alex@rooftop.gg')
    expect(loadRecentEmails(store)).toEqual([])
    expect(store.getItem(RECENT_EMAILS_KEY)).toBeNull()
  })
})
