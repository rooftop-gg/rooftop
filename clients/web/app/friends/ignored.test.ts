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

const { isIgnored, setIgnored, isMemberIgnored, setMemberIgnored } = await import('./ignored')

test('nobody ignored by default', () => {
  expect(isIgnored('Alice')).toBe(false)
})

test('ignore, then stop ignoring, stored exactly under the key', () => {
  setIgnored('Alice', true)
  expect(isIgnored('Alice')).toBe(true)
  // Exact stored content: a JSON array of normalized names.
  expect(store.get('rooftop.ignored')).toBe('["alice"]')
  setIgnored('Alice', false)
  expect(isIgnored('Alice')).toBe(false)
  expect(store.get('rooftop.ignored')).toBe('[]')
})

test('case and spaces do not matter', () => {
  setIgnored('  Bob Smith  ', true)
  expect(isIgnored('bob smith')).toBe(true)
  expect(isIgnored('BOB SMITH')).toBe(true)
  expect(isIgnored(' Bob Smith ')).toBe(true)
  setIgnored('Bob Smith', false)
  expect(isIgnored('bob smith')).toBe(false)
})

test('an empty name is never ignored', () => {
  setIgnored('', true)
  setIgnored('   ', true)
  expect(isIgnored('')).toBe(false)
  expect(isIgnored('   ')).toBe(false)
})

test('member ignore keys by stable member ID so renames, departures, and other users with the same name behave correctly', () => {
  store.clear()
  setMemberIgnored('m-42', 'Troll', true)
  // Still ignored after display-name change and after leaving the server (name unknown).
  expect(isMemberIgnored('m-42', 'Troll')).toBe(true)
  expect(isMemberIgnored('m-42', 'InnocentName')).toBe(true)
  expect(isMemberIgnored('m-42', undefined)).toBe(true)
  // Another member with the same display name is NOT falsely ignored.
  expect(isMemberIgnored('m-99', 'Troll')).toBe(false)
  // Un-ignoring clears the member ID cleanly.
  setMemberIgnored('m-42', 'InnocentName', false)
  expect(isMemberIgnored('m-42', 'InnocentName')).toBe(false)
})

test('legacy plain-name entries still match and get migrated/cleared when toggled by member ID', () => {
  store.clear()
  setIgnored('OldTroll', true)
  expect(isMemberIgnored('m-77', 'OldTroll')).toBe(true)
  // Un-ignoring removes the legacy name entry too.
  setMemberIgnored('m-77', 'OldTroll', false)
  expect(isMemberIgnored('m-77', 'OldTroll')).toBe(false)
  expect(isIgnored('OldTroll')).toBe(false)
})
