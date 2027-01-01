// A search through years of private messages: everyone else is answered meanwhile, and only what is still wanted and still there comes back.
import { Database } from 'bun:sqlite'
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { folder, folders, friends, heard, hosting, three } from './kit'

setDefaultTimeout(30_000)
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

/** Written straight in the file home keeps: `many` messages of each friend, none with the words searched here. */
const years = (data: string, others: string[], many = 6000): Database => {
  const db = new Database(join(data, 'home', 'home.db'))
  db.exec('PRAGMA busy_timeout = 5000')
  const one = db.query('INSERT INTO notes (one, other, author, text, at) VALUES (?, ?, ?, ?, ?)')
  db.transaction(() => {
    for (const other of others) {
      const [a, b] = ['ada-id', other].sort() as [string, string]
      for (let i = 0; i < many; i += 1) one.run(a, b, i % 2 ? 'ada-id' : other, `on se voit après le dîner, comme d’habitude, numéro ${i}`, 1000 + i)
    }
  })()
  return db
}
/** One message put before all the others of a conversation, so that a search reaches it last. */
const first = (db: Database, other: string, text: string, author = other): number => {
  const [a, b] = ['ada-id', other].sort() as [string, string]
  const { id } = db.query('SELECT MIN(id) AS id FROM notes WHERE one = ? AND other = ?').get(a, b) as { id: number }
  db.query('UPDATE notes SET text = ?, author = ? WHERE id = ?').run(text, author, id)
  return id
}

test('the server answers others while a long search runs', async () => {
  const data = folder(), server = hosting(data)
  const { ada, mat } = await three(server.port)
  const db = years(data, ['mat-id', 'zoe-id'])
  first(db, 'mat-id', 'rendez-vous au Château')
  // The same connection is answered in the order things are done: the ping after the search is the one that says who waited.
  ada.send({ t: 'search_all', q: 'chateau', scope: 'dms' })
  ada.send({ t: 'ping' })
  await ada.next('pong')
  expect(ada.inbox.some((m) => m.t === 'search_all_results')).toBe(false)
  await heard(mat)
  expect((await ada.next('search_all_results')).results.map((hit) => hit.text)).toEqual(['rendez-vous au Château'])
  db.close()
  await server.stop()
})

test('typing on leaves only the last search', async () => {
  const data = folder(), server = hosting(data)
  const { ada } = await three(server.port)
  const db = years(data, ['mat-id', 'zoe-id'])
  first(db, 'zoe-id', 'le château')
  for (const q of ['cha', 'chat', 'chateau']) ada.send({ t: 'search_all', q, scope: 'dms' })
  expect((await ada.next('search_all_results')).q).toBe('chateau')
  // Another kind of search replaces it too, and an empty one answers at once.
  ada.send({ t: 'search_all', q: 'chateau', scope: 'dms' })
  ada.send({ t: 'search_dm', with: 'zoe-id', q: '' })
  expect((await ada.next('dm_search_results')).results).toEqual([])
  ada.send({ t: 'search_dm', with: 'zoe-id', q: 'chateau' })
  expect((await ada.next('dm_search_results')).results).toHaveLength(1)
  expect(ada.inbox.filter((m) => m.t === 'search_all_results')).toEqual([])
  db.close()
  await server.stop()
})

test('what is taken back, changed or left during a search is not in its answer as it was', async () => {
  const data = folder(), server = hosting(data)
  const { ada, mat } = await three(server.port)
  const db = years(data, ['mat-id', 'zoe-id'])
  const [one, two] = ['ada-id', 'mat-id'] as const
  const ids = (db.query('SELECT id FROM notes WHERE one = ? AND other = ? ORDER BY id DESC LIMIT 2').all(one, two) as { id: number }[]).map((row) => row.id)
  // Newest first: these two are found at once, long before the search ends.
  for (const id of ids) db.query("UPDATE notes SET text = 'le château secret', author = 'ada-id' WHERE id = ?").run(id)
  first(db, 'zoe-id', 'un autre château')
  ada.send({ t: 'search_all', q: 'chateau', scope: 'dms' })
  ada.send({ t: 'unsay', with: 'mat-id', note: ids[0]! })
  ada.send({ t: 'edit', with: 'mat-id', note: ids[1]!, text: 'le château ouvert' })
  await mat.next('unnoted')
  expect(ada.inbox.some((m) => m.t === 'search_all_results')).toBe(false)
  expect((await ada.next('search_all_results')).results.map((hit) => hit.text).sort()).toEqual(['le château ouvert', 'un autre château'])
  // Someone blocked while it runs: nothing of that conversation.
  ada.send({ t: 'search_all', q: 'chateau', scope: 'dms' })
  ada.send({ t: 'block', id: 'zoe-id', on: true })
  expect((await ada.next('search_all_results')).results.map((hit) => hit.text)).toEqual(['le château ouvert'])
  db.close()
  await server.stop()
})

test('the best of several conversations comes in order, each with where it was said', async () => {
  const data = folder(), server = hosting(data)
  const { ada } = await three(server.port)
  const db = years(data, ['mat-id', 'zoe-id'], 40)
  db.query("UPDATE notes SET text = 'château ' || at WHERE at >= 1000").run()
  ada.send({ t: 'search_dm', with: '*', q: 'chateau', limit: 5 })
  const newest = (await ada.next('dm_search_results')).results as { with?: string; at: number }[]
  expect(newest.map((one) => one.at)).toEqual([1039, 1039, 1038, 1038, 1037])
  expect(new Set(newest.map((one) => one.with))).toEqual(new Set(['mat-id', 'zoe-id']))
  ada.send({ t: 'search_all', q: 'chateau', scope: 'dms', sort: 'oldest', limit: 3 })
  const oldest = (await ada.next('search_all_results')).results
  expect(oldest.map((one) => one.at)).toEqual([1000, 1000, 1001])
  expect(oldest.map((one) => one.chatName).sort()).toEqual(expect.arrayContaining(['Mat', 'Zoe']))
  db.close()
  await server.stop()
})

test('leaving, or the server stopping, in the middle of a search breaks nothing', async () => {
  const data = folder(), server = hosting(data)
  const [ada, mat] = await friends(server.port)
  const db = years(data, ['mat-id'], 20_000)
  db.close()
  ada.send({ t: 'search_all', q: 'chateau', scope: 'dms' })
  await heard(ada)
  ada.close()
  await heard(mat)
  mat.send({ t: 'search_dm', with: 'ada-id', q: 'chateau' })
  await heard(mat)
  // An error of the search left behind would fail this test: the database is closed under it.
  await server.stop()
  await new Promise((resolve) => setTimeout(resolve, 100))
})
