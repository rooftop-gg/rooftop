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

const { nicknameOf, setNickname, shownName } = await import('./nicknames')

test('no nickname yet', () => {
  expect(nicknameOf('a')).toBe('')
})

test('set, read back, and persisted under the key', () => {
  setNickname('a', 'Loulou')
  expect(nicknameOf('a')).toBe('Loulou')
  // Exact stored content, not just a parsed shape.
  expect(store.get('rooftop.friendNicknames')).toBe('{"a":"Loulou"}')
})

test('value is trimmed', () => {
  setNickname('b', '  Ti Paul  ')
  expect(nicknameOf('b')).toBe('Ti Paul')
})

test('32 characters max', () => {
  setNickname('c', 'x'.repeat(50))
  expect(nicknameOf('c')).toBe('x'.repeat(32))
})

test('an empty value removes the nickname', () => {
  setNickname('a', '')
  expect(nicknameOf('a')).toBe('')
  setNickname('b', '   ')
  expect(nicknameOf('b')).toBe('')
  // Only the untouched entries remain, stored exactly.
  expect(store.get('rooftop.friendNicknames')).toBe('{"c":"' + 'x'.repeat(32) + '"}')
})

test('shownName: nickname when there is one, else the name', () => {
  setNickname('d', 'Zaza')
  expect(shownName({ id: 'd', name: 'Didier' })).toBe('Zaza')
  expect(shownName({ id: 'e', name: 'Elise' })).toBe('Elise')
})

test('nicknamesSig changes when a nickname changes', async () => {
  const { nicknamesSig } = await import('./nicknames')
  const before = nicknamesSig()
  setNickname('sig-test', 'Bob')
  expect(nicknamesSig()).not.toBe(before)
  setNickname('sig-test', '')
})

test('prototype keys and malformed array storage never leak functions', () => {
  expect(nicknameOf('toString')).toBe('')
  expect(nicknameOf('constructor')).toBe('')
  expect(shownName({ id: 'toString', name: 'Safe' })).toBe('Safe')
  store.set('rooftop.friendNicknames', '["bad"]')
  expect(nicknameOf('0')).toBe('')
  store.delete('rooftop.friendNicknames')
})
