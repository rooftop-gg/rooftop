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

const { noteOf, setNote } = await import('./friend-notes')

test('no note yet', () => {
  expect(noteOf('a')).toBe('')
})

test('set, read back, and persisted under the key', () => {
  setNote('a', 'Loulou est mon voisin de palier')
  expect(noteOf('a')).toBe('Loulou est mon voisin de palier')
  // Exact stored content, not just a parsed shape.
  expect(store.get('rooftop.friendNotes')).toBe('{"a":"Loulou est mon voisin de palier"}')
})

test('value is trimmed', () => {
  setNote('b', '  Ti Paul  ')
  expect(noteOf('b')).toBe('Ti Paul')
})

test('200 characters max', () => {
  setNote('c', 'x'.repeat(300))
  expect(noteOf('c')).toBe('x'.repeat(200))
})

test('an empty value removes the note', () => {
  setNote('a', '')
  expect(noteOf('a')).toBe('')
  setNote('b', '   ')
  expect(noteOf('b')).toBe('')
  // Only the untouched entries remain, stored exactly.
  expect(store.get('rooftop.friendNotes')).toBe('{"c":"' + 'x'.repeat(200) + '"}')
})

test('the friend menu wires the private note form right after the nickname form', async () => {
  const src = await Bun.file(new URL('./person-menus.ts', import.meta.url)).text()
  const nick = src.indexOf("tr('Surnom', 'Nickname')")
  const note = src.indexOf("tr('Note privée', 'Private note')")
  expect(nick).toBeGreaterThan(-1)
  // The note form exists and comes right after the nickname form.
  expect(note).toBeGreaterThan(nick)
  expect(src.slice(nick, note)).toContain('maxLength: 32')
  expect(src.slice(note)).toContain('maxLength: 200')
  expect(src.slice(note)).toContain('setNote(friend.id, value)')
  expect(src).toContain("import { noteOf, setNote } from './friend-notes'")
})

test('prototype keys and malformed array storage never leak functions', () => {
  expect(noteOf('toString')).toBe('')
  expect(noteOf('constructor')).toBe('')
  store.set('rooftop.friendNotes', '["bad"]')
  expect(noteOf('0')).toBe('')
  store.delete('rooftop.friendNotes')
})

test('leaveNothing clears private local friend keys on logout/account switch', async () => {
  const routesSrc = await Bun.file(new URL('../routes.ts', import.meta.url)).text()
  const idx = routesSrc.indexOf('export function leaveNothing')
  expect(idx).toBeGreaterThan(-1)
  const block = routesSrc.slice(idx, idx + 1200)
  expect(block).toContain('FRIEND_NICKNAMES_KEY')
  expect(block).toContain('FRIEND_NOTES_KEY')
  expect(block).toContain('IGNORED_KEY')
  expect(block).toContain("'rooftop.blocked'")
})
