// An account deleted by someone who wrote a lot: everyone connected is told which messages went, and is still answered meanwhile.
import { Database } from 'bun:sqlite'
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import type { ServerWebSocket } from 'bun'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerMessage } from '../../shared/protocol'
import { folder, folders, forgetProof, FRONT, hosting, pass } from '../home/tests/kit'
import { person } from '../tests/e2e/kit'
import { sayMany } from './say-many'
import { openStore } from './store'
import type { Session } from './types'

setDefaultTimeout(30_000)
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const HUB = 'hub.places.test'
const gone = (message: number): ServerMessage => ({ t: 'unsaid', channel: 'c1', message })
/** A connection that keeps what it is told; `onSend` may cut it, or anyone else. */
const fake = (onSend: (told: number[]) => void = () => {}) => {
  const told: number[] = []
  const socket = {
    readyState: 1,
    cork: (during: () => void) => during(),
    send: (text: string) => { told.push((JSON.parse(text) as { message: number }).message); onSend(told) },
  }
  return { told, socket, ws: socket as unknown as ServerWebSocket<Session> }
}
const many = (count: number, from = 1): number[] => Array.from({ length: count }, (_, i) => from + i)

test('someone else is answered while thousands of messages are taken back, and every one of them is said', async () => {
  const MANY = 20_000, data = folder(), main = join(data, 'places', 'hub')
  mkdirSync(main, { recursive: true })
  const known = openStore(main, { hub: true })
  for (const id of ['ada', 'mat', 'lea']) known.admit(id, id, `${id}-acc`)
  known.close()
  const db = new Database(join(main, 'rooftop.db'))
  const room = (db.query("SELECT id FROM channels WHERE kind = 'text' LIMIT 1").get() as { id: string }).id
  const say = db.query('INSERT INTO messages (channel, author, text, at) VALUES (?, ?, ?, ?)')
  db.transaction(() => { for (const n of many(MANY)) say.run(room, 'lea', `w${n}`, n) })()
  db.close()

  const server = hosting(data, { main: 'hub' })
  try {
    const port = server.port!
    const comeIn = async (name: string) => {
      const one = await person(port, name, { host: HUB, account: await pass(`${name}-acc`, name, HUB) })
      await one.next('welcome')
      return one
    }
    const ada = await comeIn('ada'), others = [ada]
    for (let i = 0; i < 9; i += 1) others.push(await comeIn('mat'))
    const order: string[] = []
    let asked = false
    ada.socket.addEventListener('message', (event) => {
      const { t } = JSON.parse(String((event as MessageEvent).data)) as { t: string }
      if (t !== 'unsaid' && t !== 'pong') return
      order.push(t)
      if (!asked) { asked = true; ada.send({ t: 'ping' }) }
    })
    const answer = await fetch(`http://localhost:${port}/api/forget`, { method: 'POST', headers: { host: FRONT }, body: await forgetProof('lea-acc') })
    expect(answer.status).toBe(204)
    while (order.length < MANY + 1) await Bun.sleep(10)
    expect(order.filter((t) => t === 'unsaid')).toHaveLength(MANY)
    // Ada asked as soon as the first one came: answered before the end, not after everything.
    expect(order.indexOf('pong')).toBeLessThan(MANY)
  } finally { await server.stop() }
})

test('each one hears every line, in order, and two lists do not mix', async () => {
  const ada = fake(), mat = fake()
  const first = sayMany([ada.ws, mat.ws], many(1000).map(gone)), second = sayMany([ada.ws], many(5, 5000).map(gone))
  await Promise.all([first, second])
  expect(ada.told).toEqual([...many(1000), ...many(5, 5000)])
  expect(mat.told).toEqual(many(1000))
})

test('someone who leaves in the middle is told no more, and the others hear the rest', async () => {
  const leaving = fake((told) => { if (told.length === 150) leaving.socket.readyState = 3 }), staying = fake()
  await sayMany([leaving.ws, staying.ws], many(1000).map(gone))
  expect(leaving.told).toHaveLength(150)
  expect(staying.told).toEqual(many(1000))
})

test('nobody there, nothing to say, or a connection that breaks: the next list still goes', async () => {
  const quiet = console.error
  console.error = () => {}
  try {
    await sayMany([], many(10).map(gone))
    await sayMany([fake().ws], [])
    await sayMany([fake(() => { throw new Error('cut') }).ws], many(10).map(gone))
  } finally { console.error = quiet }
  const ada = fake()
  await sayMany([ada.ws], [gone(7)])
  expect(ada.told).toEqual([7])
})

/** A place where Lea wrote `hers` messages with a word of her own, and Mat `his`. */
const twoWriters = (hers: number, his: number): { dir: string; file: string } => {
  const dir = folder(), store = openStore(dir)
  for (const id of ['lea', 'mat']) store.admit(id, id, `${id}-acc`)
  store.close()
  const file = join(dir, 'rooftop.db'), db = new Database(file)
  const say = db.query('INSERT INTO messages (channel, author, text, at) VALUES (?, ?, ?, ?)')
  db.transaction(() => {
    for (const n of many(his)) say.run('c1', 'mat', `bonsoir à tous ${n}`, n)
    for (const n of many(hers)) say.run('c1', 'lea', `xylographe ${n}`, n)
  })()
  db.close()
  return { dir, file }
}
/** What the search index is made of, once Lea is gone. */
const indexOf = (file: string) => {
  const db = new Database(file), one = (sql: string) => (db.query(sql).get() as { n: number }).n
  try {
    db.exec("INSERT INTO messages_fts (messages_fts, rank) VALUES ('integrity-check', 1)")
    return {
      written: one("SELECT COUNT(*) AS n FROM messages_fts_data WHERE instr(block, CAST('xylographe' AS BLOB)) > 0"),
      his: one("SELECT COUNT(*) AS n FROM messages_fts WHERE messages_fts MATCH 'bonsoir'"),
      secure: one("SELECT v AS n FROM messages_fts_config WHERE k = 'secure-delete'"),
    }
  } finally { db.close() }
}

test('none of their words stays in the search, however much they wrote, and the others are still found', () => {
  // A few among many, one in a few, nobody else but them.
  for (const [hers, his] of [[3, 1500], [150, 600], [300, 0]] as const) {
    const { dir, file } = twoWriters(hers, his), store = openStore(dir)
    expect(store.forgetMember('lea').said).toHaveLength(hers)
    store.close()
    expect(indexOf(file)).toEqual({ written: 0, his, secure: 1 })
  }
})

test('a message taken back after that still leaves nothing in the search', () => {
  const { dir, file } = twoWriters(150, 10), store = openStore(dir)
  store.forgetMember('lea')
  const db = new Database(file)
  db.query("INSERT INTO messages (channel, author, text, at) VALUES ('c1', 'mat', 'xylographe', 1)").run()
  const { id } = db.query('SELECT MAX(id) AS id FROM messages').get() as { id: number }
  db.close()
  store.unsay(id)
  store.close()
  expect(indexOf(file)).toEqual({ written: 0, his: 10, secure: 1 })
})

test('someone who wrote a lot has the index made again once, not taken apart message by message', () => {
  const asked = (hers: number, his: number): boolean => {
    const { dir } = twoWriters(hers, his), store = openStore(dir), real = Database.prototype.query
    const said: string[] = []
    Database.prototype.query = function (this: Database, sql: string) { said.push(sql); return real.call(this, sql) } as typeof real
    try { store.forgetMember('lea') } finally { Database.prototype.query = real; store.close() }
    return said.some((sql) => sql.includes("'rebuild'"))
  }
  expect(asked(150, 600)).toBe(true)
  // For a few messages, a big index is not made again.
  expect(asked(3, 1500)).toBe(false)
})
