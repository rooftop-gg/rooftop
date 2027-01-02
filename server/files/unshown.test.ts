// Someone leaves for good: their files go with them, except those something still shows, and the server reads what was said once.
import { Database } from 'bun:sqlite'
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { device, folder, folders, forgetProof, friends, FRONT, hosting } from '../home/tests/kit'
import { openStore, type Store } from '../place/store'

// Some of these start a real server.
setDefaultTimeout(60_000)

const dirs: string[] = []
afterAll(() => { for (const dir of [...dirs, ...folders]) rmSync(dir, { recursive: true, force: true }) })
const place = (): Store => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-unshown-')); dirs.push(dir); return openStore(dir) }
const hex = (n: number): string => n.toString(16).padStart(32, '0')
const picture = (n: number) => ({ id: hex(n), type: 'image/png', width: 1, height: 1 })

/** How many times the messages (or notes) were asked for while this ran. */
async function readsOf(table: string, run: () => unknown): Promise<number> {
  const real = Database.prototype.query
  let reads = 0
  Database.prototype.query = function (this: Database, sql: string) {
    if (new RegExp(`\\bFROM ${table}\\b`).test(sql)) reads += 1
    return real.call(this, sql)
  } as typeof real
  try { await run() } finally { Database.prototype.query = real }
  return reads
}

test('a deleted account costs a server as many reads with a hundred pictures as with two', async () => {
  const cost = async (pictures: number): Promise<number> => {
    const store = place()
    store.admit('m-1', 'Ada')
    const room = store.createChannel('general', 'text')
    for (let n = 1; n <= pictures; n += 1) { store.addFile(picture(n), 10, 'm-1'); store.write(room.id, 'm-1', 'look', [picture(n)]) }
    let went = 0
    const reads = await readsOf('messages', () => { went = store.forgetMember('m-1').files.length })
    expect(went).toBe(pictures)
    store.close()
    return reads
  }
  expect(await cost(100)).toBe(await cost(2))
})

test('a deleted account costs private messages as many reads with a hundred pictures as with two', async () => {
  const cost = async (pictures: number): Promise<number> => {
    const data = folder()
    const server = hosting(data)
    const [ada, mat] = await friends(server.port)
    const db = new Database(join(data, 'home', 'home.db'))
    for (let n = 1; n <= pictures; n += 1) {
      db.query("INSERT INTO files (id, type, width, height, author, at) VALUES (?, 'image/png', 1, 1, 'ada-id', 1)").run(hex(n))
      db.query("INSERT INTO notes (one, other, author, text, files, at) VALUES ('ada-id', 'mat-id', 'ada-id', '', ?, 1)").run(JSON.stringify([hex(n)]))
    }
    const reads = await readsOf('notes', async () => {
      expect((await fetch(`http://localhost:${server.port}/api/forget`, { method: 'POST', headers: { host: FRONT }, body: await forgetProof('ada-id') })).status).toBe(204)
    })
    expect(db.query('SELECT COUNT(*) AS n FROM files').get()).toEqual({ n: 0 })
    db.close(); ada.close(); mat.close()
    await server.stop()
    return reads
  }
  expect(await cost(100)).toBe(await cost(2))
})

const say = (store: Store, column: string, value: string): void => { store.db.query(`INSERT INTO messages (channel, author, text, at, ${column}) VALUES ('c', 'm-2', '', 1, ?)`).run(value) }
const SHOWN_BY: Record<string, (store: Store, id: string) => void> = {
  'another message': (store, id) => say(store, 'files', JSON.stringify([{ ...picture(0), id }])),
  'words with quotes in them around it': (store, id) => say(store, 'files', JSON.stringify([{ id: hex(9), type: 'image/png', name: 'a "strange\\" one', width: 1, height: 1 }, { ...picture(0), id }])),
  'the character of a message': (store, id) => say(store, 'persona', JSON.stringify({ name: 'Zed', avatar: id })),
  'a card in a message': (store, id) => say(store, 'embeds', JSON.stringify([{ title: 'x', image: id }])),
  'the face of a webhook message': (store, id) => say(store, 'hook_avatar', id),
  'a face': (store, id) => store.setAvatar('m-2', id),
  'a second face': (store, id) => store.setPersonaAvatar('m-2', id),
  'a room': (store, id) => store.setImage(store.createChannel('Squad', 'voice').id, id),
  'the banner of a room': (store, id) => store.setRoomBanner(store.createChannel('Squad', 'voice').id, id),
  'the icon of the server': (store, id) => store.setSetting('icon', id),
  'the banner of the server': (store, id) => store.setSetting('banner', id),
  'an emoji': (store, id) => { store.addCustomEmoji('zed', id, 'm-2') },
  'a webhook': (store, id) => { store.db.query("INSERT INTO webhooks (id, channel, name, avatar, token_hash, token_hint, created_by, created_at) VALUES ('w', 'c', 'w', ?, 'h', 'h', 'm-2', 1)").run(id) },
  'a video, as its poster': (store, id) => store.addFile({ id: hex(8), type: 'video/mp4', width: 1, height: 1, poster: id }, 10, 'm-2'),
}
for (const [what, show] of Object.entries(SHOWN_BY)) {
  test(`a picture stays while it is shown by ${what}, when its author leaves as when it is taken off`, () => {
    const store = place()
    store.admit('m-1', 'Ada'); store.admit('m-2', 'Mat')
    store.addFile(picture(1), 10, 'm-1'); store.addFile(picture(2), 10, 'm-1')
    show(store, hex(1))
    expect(store.letGoFile(hex(1))).toBe(false)
    expect(store.forgetMember('m-1').files).toEqual([hex(2)])
    expect(store.file(hex(1))).not.toBeNull()
    store.close()
  })
}

test('a video takes its poster with it, unless another video has the same one', () => {
  const store = place()
  store.admit('m-1', 'Ada'); store.admit('m-2', 'Mat')
  // Posters first, as they were kept: the videos still have to go before them.
  for (const n of [1, 2]) store.addFile(picture(n), 10, 'm-1')
  for (const [id, poster, who] of [[3, 1, 'm-1'], [4, 1, 'm-1'], [5, 2, 'm-1'], [6, 2, 'm-2']] as const) store.addFile({ id: hex(id), type: 'video/mp4', width: 1, height: 1, poster: hex(poster) }, 10, who)
  expect(store.forgetMember('m-1').files.sort()).toEqual([hex(1), hex(3), hex(4), hex(5)])
  expect(store.file(hex(2))).not.toBeNull()
  store.close()
})

test('two accounts deleted one right after the other: a picture both sent is never taken from the second', () => {
  const store = place()
  store.admit('m-1', 'Ada'); store.admit('m-2', 'Mat'); store.admit('m-3', 'Zoe')
  const room = store.createChannel('general', 'text')
  store.addFile(picture(1), 10, 'm-1'); store.addFile(picture(2), 10, 'm-2')
  store.write(room.id, 'm-1', '', [picture(1)]); store.write(room.id, 'm-2', '', [picture(1), picture(2)])
  expect(store.forgetMember('m-1').files).toEqual([])
  expect(store.file(hex(1))).not.toBeNull()
  expect(store.forgetMember('m-2').files).toEqual([hex(2)])
  // Someone who never sent anything.
  expect(store.forgetMember('m-3')).toEqual({ said: [], files: [], removed: [] })
  store.close()
})

test('a picture sent again to someone else while its author deletes their account is never left broken', async () => {
  const data = folder()
  const server = hosting(data)
  const [ada, mat] = await friends(server.port)
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  await zoe.next('welcome')
  mat.send({ t: 'add', name: 'zoe' })
  await zoe.next('person', (message) => message.as === 'ask')
  zoe.send({ t: 'accept', id: 'mat-id' })
  await mat.next('person', (message) => message.as === 'friend' && message.person.id === 'zoe-id')
  const db = new Database(join(data, 'home', 'home.db'))
  for (let n = 1; n <= 20; n += 1) db.query("INSERT INTO files (id, type, width, height, author, at) VALUES (?, 'image/png', 1, 1, 'ada-id', 1)").run(hex(n))
  const proof = await forgetProof('ada-id')
  for (let n = 1; n <= 10; n += 1) mat.send({ t: 'say', to: 'zoe-id', text: `${n}`, files: [hex(n)] })
  const gone = fetch(`http://localhost:${server.port}/api/forget`, { method: 'POST', headers: { host: FRONT }, body: proof })
  for (let n = 11; n <= 20; n += 1) mat.send({ t: 'say', to: 'zoe-id', text: `${n}`, files: [hex(n)] })
  expect((await gone).status).toBe(204)
  mat.send({ t: 'ping' }); await mat.next('pong')
  const sent = (db.query('SELECT files FROM notes WHERE files IS NOT NULL').all() as { files: string }[]).flatMap((note) => JSON.parse(note.files) as string[])
  const kept = new Set((db.query('SELECT id FROM files').all() as { id: string }[]).map((one) => one.id))
  expect(sent.length).toBeGreaterThan(0)
  expect(sent.filter((id) => !kept.has(id))).toEqual([])
  expect(kept.size).toBe(new Set(sent).size)
  db.close(); ada.close(); mat.close(); zoe.close()
  await server.stop()
})
