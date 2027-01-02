// How a search in the channels reads the messages: it stops at a full page, and finds what reading them all would find.
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SEARCH_PAGE } from '../../../shared/search'
import { openStore } from '../store'

const folders: string[] = []
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })
const open = () => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-search-test-')); folders.push(dir); return openStore(dir) }
type Store = ReturnType<typeof open>
type Query = Parameters<Store['search']>[1]
type Sort = 'newest' | 'oldest'
type Row = { id: number; channel: string; author: string; text: string; at: number; files: string | null; kind: string | null }

const CHANNELS = Array.from({ length: 12 }, (_, i) => `c${i}`)
const TEXTS = [
  'see you tomorrow', 'tomorrow then', 'nothing here', 'https://example.com tomorrow', 'WWW.Example.com', 'wwwhat', 'HTTP://LOUD.example',
  'http://plain.example', 'hello @Name3', '', '100% sure', 'été demain',
]
const FILES = [null, null, null, '[]', '', '[{"id":"a","type":"image/webp","width":1,"height":1}]', '[{"id":"b","type":"video/mp4","width":1,"height":1}]']
/** Messages spread over the channels, always the same ones. The last channels hold very few. */
function filled(count = 1500): Store {
  const store = open()
  let seed = 11
  const pick = (n: number): number => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n }
  const write = store.db.query('INSERT INTO messages (channel, author, text, at, files, kind) VALUES (?, ?, ?, ?, ?, ?)')
  const pin = store.db.query('INSERT INTO room_pins (channel, message, at) VALUES (?, ?, 1)')
  store.db.transaction(() => {
    for (let i = 0; i < 8; i++) store.db.query('INSERT INTO members (id, name, joined) VALUES (?, ?, 1)').run(`m${i}`, `Name${i}`)
    for (let i = 0; i < count; i++) {
      const channel = i % 50 === 0 ? CHANNELS[9 + pick(3)]! : CHANNELS[pick(9)]!
      const { lastInsertRowid } = write.run(channel, `m${pick(7)}`, TEXTS[pick(TEXTS.length)]!, 1000 + i, FILES[pick(FILES.length)]!, pick(40) === 0 ? 'wizz' : null)
      if (pick(20) === 0) pin.run(channel, lastInsertRowid)
      // The same message pinned in two rooms is still found once.
      if (pick(60) === 0) { pin.run('other', lastInsertRowid); pin.run('another', lastInsertRowid) }
    }
  })()
  return store
}
const all = (store: Store): Row[] => store.db.query('SELECT id, channel, author, text, at, files, kind FROM messages ORDER BY id').all() as Row[]
const pinned = (store: Store): Set<number> => new Set((store.db.query('SELECT message FROM room_pins').all() as { message: number }[]).map((one) => one.message))
/** The same search, the long way: every message looked at. */
function theLongWay(store: Store, channels: readonly string[], query: Query, sort: Sort): number[] {
  const pins = pinned(store)
  const found = all(store).filter((m) => channels.includes(m.channel) && m.kind === null
    && (!query.authors || query.authors.includes(m.author))
    && (query.pinned === undefined || pins.has(m.id) === query.pinned)
    && (query.has !== 'image' || !!m.files?.includes('"type":"image/'))
    && (query.has !== 'video' || !!m.files?.includes('"type":"video/'))
    && (query.has !== 'file' || (!!m.files && m.files !== '[]'))
    && (query.has !== 'link' || m.text.includes('http://') || m.text.includes('https://') || m.text.toLowerCase().includes('www.'))
    && (query.since === undefined || m.at >= query.since) && (query.until === undefined || m.at < query.until)
    && query.words.every((word) => m.text.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((one) => one.startsWith(word)))
    && (!query.mentions || m.text.includes(`@${query.mentions}`))).map((m) => m.id)
  return sort === 'oldest' ? found : found.reverse()
}
/** Every page of a search, one after the other, with something done between two pages. */
function everyPage(store: Store, channels: readonly string[], query: Query, sort: Sort, between: () => void = () => {}): number[] {
  const ids: number[] = []
  for (let page = 0; page < 200; page++) {
    const found = store.search(channels, query, ids.at(-1), sort)
    ids.push(...found.messages.map((one) => one.id))
    if (!found.more) return ids
    expect(found.messages).toHaveLength(SEARCH_PAGE)
    between()
  }
  throw new Error('the pages never end')
}
/** How SQLite reads for a search: the plan of each statement that fetches messages. */
function plansOf(store: Store, channels: readonly string[], query: Query): string {
  const { db } = store, real = db.query, plans: string[] = []
  db.query = ((sql: string) => {
    const statement = real.call(db, sql)
    if (!sql.includes('ORDER BY m.id')) return statement
    return { all: (...args: never[]) => {
      plans.push(...(real.call(db, `EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map((one) => one.detail))
      return statement.all(...args)
    } }
  }) as never
  try { store.search(channels, query) } finally { db.query = real }
  expect(plans.length).toBeGreaterThan(0)
  return plans.join('\n')
}

const QUERIES: [string, Query][] = [
  ['from someone', { words: [], authors: ['m3'] }],
  ['from several people', { words: [], authors: ['m1', 'm2', 'm5'] }],
  ['from someone who never wrote', { words: [], authors: ['m7'] }],
  ['with a picture', { words: [], has: 'image' }],
  ['with a video, from someone', { words: [], has: 'video', authors: ['m2'] }],
  ['with a file', { words: [], has: 'file' }],
  ['with a link', { words: [], has: 'link' }],
  ['pinned', { words: [], pinned: true }],
  ['not pinned', { words: [], pinned: false }],
  ['between two moments', { words: [], since: 1400, until: 1700 }],
  ['a word', { words: ['tomorrow'] }],
  ['a word with a link', { words: ['tomorrow'], has: 'link' }],
  ['a word, pinned', { words: ['tomorrow'], pinned: true }],
  ['naming someone', { words: [], mentions: 'Name3' }],
]

test('a search never fetches and sorts every message of the channels before its first page', () => {
  const store = filled()
  for (const channels of [CHANNELS, CHANNELS.slice(0, 5)]) {
    for (const [name, query] of QUERIES) {
      const plan = plansOf(store, channels, query)
      expect(plan, `${name}, ${channels.length} channels`).not.toContain('TEMP B-TREE FOR ORDER BY')
      expect(plan, `${name}, ${channels.length} channels`).not.toContain('messages_by_channel')
    }
  }
  store.close()
})

test('channels that hold little of what was written are still read by channel', () => {
  const store = filled()
  expect(plansOf(store, CHANNELS.slice(9), { words: [], has: 'image' })).toContain('messages_by_channel')
  expect(plansOf(store, ['c1'], { words: [], has: 'image' })).toContain('messages_by_channel')
  store.close()
})

test('the same messages are found as by looking at each one, page after page, both ways', () => {
  const store = filled()
  for (const channels of [CHANNELS, CHANNELS.slice(0, 2), CHANNELS.slice(9), ['c4'], ['c4', 'gone']]) {
    for (const [name, query] of QUERIES) {
      for (const sort of ['newest', 'oldest'] as const) {
        expect(everyPage(store, channels, query, sort), `${name}, ${channels.join(' ')}, ${sort}`).toEqual(theLongWay(store, channels, query, sort))
      }
    }
  }
  store.close()
})

test('bad timing: messages come and go between two pages, and the way of reading changes, none lost or shown twice', () => {
  const store = filled()
  const few = CHANNELS.slice(0, 3), query: Query = { words: [], authors: ['m1', 'm2', 'm3', 'm4', 'm5'] }
  const before = theLongWay(store, few, query, 'newest')
  expect(before.length).toBeGreaterThan(SEARCH_PAGE * 4)
  expect(plansOf(store, few, query)).not.toContain('messages_by_channel')
  const taken = new Set<number>()
  let page = 0
  const ids = everyPage(store, few, query, 'newest', () => {
    page += 1
    // Someone writes here, and a lot is said elsewhere: these channels now hold less than a fifth.
    store.write('c0', 'm1', 'just now')
    if (page === 1) store.db.transaction(() => { for (let i = 0; i < 4000; i++) store.write('c8', 'm6', 'elsewhere') })()
    // And the oldest message still to come is taken back.
    const gone = before[before.length - page]!
    store.db.query('DELETE FROM messages WHERE id = ?').run(gone)
    taken.add(gone)
  })
  expect(plansOf(store, few, query)).toContain('messages_by_channel')
  expect(ids).toEqual(before.filter((id) => !taken.has(id)))
  store.close()
})

test('rare cases: nothing written, everything taken back, a channel that is not there, a cursor at either end', () => {
  const store = open()
  const nothing = { messages: [], more: false }
  const query: Query = { words: [], has: 'image' }
  expect(store.search(['a', 'b'], query)).toEqual(nothing)
  expect(store.search([], query)).toEqual(nothing)
  const ids = Array.from({ length: 30 }, () => store.write('a', 'm1', '', [{ id: 'a', type: 'image/webp', width: 1, height: 1 }]).id)
  expect(store.search(['a', 'b'], query).more).toBe(true)
  expect(store.search(['x', 'y'], query)).toEqual(nothing)
  expect(store.search(['a', 'b'], query, ids[0])).toEqual(nothing)
  expect(store.search(['a', 'b'], query, ids.at(-1), 'oldest')).toEqual(nothing)
  // Exactly a page left: no « more ».
  store.db.query('DELETE FROM messages WHERE id > ?').run(ids[SEARCH_PAGE - 1]!)
  expect(store.search(['a', 'b'], query)).toMatchObject({ more: false, messages: { length: SEARCH_PAGE } })
  store.db.exec('DELETE FROM messages')
  expect(store.search(['a', 'b'], query)).toEqual(nothing)
  store.close()
})
