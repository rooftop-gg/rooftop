import { test, expect } from 'bun:test'

// A fake localStorage, in place BEFORE the module is imported (it reads storage lazily, but keep it clean).
const store = new Map<string, string>()
;(globalThis as { localStorage?: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size },
} as Storage

const { setNickname, matchesFriend } = await import('./nicknames')

const fold = (s: string) => s.toLowerCase()

test('matchesFriend: found by the name', () => {
  expect(matchesFriend({ id: 'mf-1', name: 'Marcel' }, 'mar', fold)).toBe(true)
  expect(matchesFriend({ id: 'mf-1', name: 'Marcel' }, 'cel', fold)).toBe(true)
})

test('matchesFriend: found by the nickname', () => {
  setNickname('mf-2', 'Loulou')
  expect(matchesFriend({ id: 'mf-2', name: 'Robert' }, 'loul', fold)).toBe(true)
  expect(matchesFriend({ id: 'mf-2', name: 'Robert' }, 'bob', fold)).toBe(false)
})

test('matchesFriend: not found when neither the name nor the nickname matches', () => {
  setNickname('mf-3', 'Zaza')
  expect(matchesFriend({ id: 'mf-3', name: 'Didier' }, 'aza', fold)).toBe(true)
  expect(matchesFriend({ id: 'mf-3', name: 'Didier' }, 'xx', fold)).toBe(false)
  // A friend without a nickname only matches on their name.
  expect(matchesFriend({ id: 'mf-4', name: 'Elise' }, 'zz', fold)).toBe(false)
})
