// The servers column kept on the account: its order and folders, the same on every device.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { SPACE_LAYOUT_MAX, type HomeClient } from '../../../shared/home'
import { openHome } from '../home'
import { device, folder, folders, forgetProof, FRONT, hosting, nap } from './kit'

setDefaultTimeout(60_000)
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const games = { id: 'k3x', name: 'Games', color: '#2EE69C', slugs: ['b', 'c'] }
const layout = (order: unknown, kept: unknown): HomeClient => ({ t: 'space_layout', order, folders: kept }) as HomeClient

test('the servers column is saved on the account, reaches every device of it and nobody else, and the last write wins', async () => {
  const data = folder()
  const server = hosting(data)
  const ada = await device(server.port, 'ada-id', 'Ada')
  // Never saved: said, so that an app knows this server keeps it.
  expect((await ada.next('welcome')).spaceLayout).toEqual({ order: [], folders: [], at: 0 })
  const phone = await device(server.port, 'ada-id', 'Ada')
  await phone.next('welcome')
  const mat = await device(server.port, 'mat-id', 'Mat')
  await mat.next('welcome')

  ada.send(layout(['a', 'b', 'c'], [games]))
  const first = await ada.next('space_layout')
  expect(first).toEqual({ t: 'space_layout', order: ['a', 'b', 'c'], folders: [games], at: first.at })
  expect(first.at).toBeGreaterThan(1_700_000_000_000)
  expect(await phone.next('space_layout')).toEqual(first)

  // Two devices at once: both hear the same two answers in the same order, and the later one is what is kept.
  ada.send(layout(['c', 'b', 'a'], []))
  phone.send(layout(['b', 'a', 'c'], [{ ...games, name: 'Phone' }]))
  const heard = [await ada.next('space_layout'), await ada.next('space_layout')]
  expect([await phone.next('space_layout'), await phone.next('space_layout')]).toEqual(heard)
  expect(first.at).toBeLessThan(heard[0]!.at)
  expect(heard[0]!.at).toBeLessThan(heard[1]!.at)
  const { t: _, ...last } = heard[1]!
  ada.close()
  await nap()
  const back = await device(server.port, 'ada-id', 'Ada')
  expect((await back.next('welcome')).spaceLayout).toEqual(last)

  // Emptied is a choice, not « never saved »; and it outlives the server.
  back.send(layout([], []))
  const empty = await back.next('space_layout')
  expect(empty.at).toBeGreaterThan(last.at)
  expect(mat.inbox.some((message) => message.t === 'space_layout')).toBe(false)
  await server.stop()
  const again = hosting(data)
  expect((await (await device(again.port, 'ada-id', 'Ada')).next('welcome')).spaceLayout).toEqual({ order: [], folders: [], at: empty.at })
  expect((await (await device(again.port, 'mat-id', 'Mat')).next('welcome')).spaceLayout?.at).toBe(0)
  await again.stop()
})

test('a later write is always later, even after the clock went back', async () => {
  const data = folder()
  const server = hosting(data)
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  ada.send(layout(['a'], []))
  await ada.next('space_layout')
  const ahead = Date.now() + 3600_000
  const db = new Database(join(data, 'home', 'home.db'))
  db.query("UPDATE space_folders SET at = ? WHERE account = 'ada-id'").run(ahead)
  db.close()
  ada.send(layout(['b'], []))
  expect(await ada.next('space_layout')).toEqual({ t: 'space_layout', order: ['b'], folders: [], at: ahead + 1 })
  await server.stop()
})

test('an app that knows no folders changes the order and never the folders, and both kinds of app hear the same column', async () => {
  const server = hosting()
  const old = await device(server.port, 'ada-id', 'Ada')
  await old.next('welcome')
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')

  // Only an order so far: the folders were never saved, so an app may still bring its own.
  old.send({ t: 'space_order', order: ['c', 'a', 'b', 'd'] })
  expect((await old.next('spaces')).spaceOrder).toEqual(['c', 'a', 'b', 'd'])
  expect(await ada.next('space_layout')).toEqual({ t: 'space_layout', order: ['c', 'a', 'b', 'd'], folders: [], at: 0 })
  await ada.next('spaces')
  const first = await (await device(server.port, 'ada-id', 'Ada')).next('welcome')
  expect([first.spaceOrder, first.spaceLayout]).toEqual([['c', 'a', 'b', 'd'], { order: ['c', 'a', 'b', 'd'], folders: [], at: 0 }])

  // A layout reaches the app without folders by the words it knows.
  ada.send(layout(['a', 'b', 'c', 'd'], [games]))
  const saved = await ada.next('space_layout')
  expect(saved.at).toBeGreaterThan(0)
  expect((await ada.next('spaces')).spaceOrder).toEqual(['a', 'b', 'c', 'd'])
  expect((await old.next('spaces')).spaceOrder).toEqual(['a', 'b', 'c', 'd'])

  // It moves one server of the folder away from the other: the folder goes there whole, where its first one is.
  old.send({ t: 'space_order', order: ['c', 'd', 'a', 'b'] })
  const moved = await ada.next('space_layout')
  expect(moved).toEqual({ t: 'space_layout', order: ['c', 'b', 'd', 'a'], folders: [{ ...games, slugs: ['c', 'b'] }], at: moved.at })
  expect(moved.at).toBeGreaterThan(saved.at)
  expect((await ada.next('spaces')).spaceOrder).toEqual(moved.order)
  expect((await old.next('spaces')).spaceOrder).toEqual(moved.order)

  // An order without them, or none at all, loses no folder either.
  old.send({ t: 'space_order', order: ['d', 'a'] })
  expect(await ada.next('space_layout')).toMatchObject({ order: ['d', 'a'], folders: [games] })
  old.send({ t: 'space_order', order: [] })
  const none = await ada.next('space_layout')
  expect(none).toMatchObject({ order: [], folders: [games] })
  const { t: _, ...last } = none
  const back = await (await device(server.port, 'ada-id', 'Ada')).next('welcome')
  expect([back.spaceOrder, back.spaceLayout]).toEqual([undefined, last])
  await server.stop()
})

test('the list of servers itself follows the folders', () => {
  const card = (slug: string) => ({ name: slug, access: 'public' })
  const dir = join(folder(), 'home')
  mkdirSync(dir)
  const home = openHome({ folder: dir, address: FRONT, places: { card } } as unknown as Parameters<typeof openHome>[0])
  const db = new Database(join(dir, 'home.db'))
  db.exec("INSERT INTO people (account, name, name_key, seen) VALUES ('ada', 'Ada', 'ada', 0)")
  // The last added comes first when no order was saved.
  for (const [at, slug] of ['a', 'b', 'c', 'd'].entries()) home.spaceAdded('ada', slug, at + 1)
  const slugs = (): string[] => home.spacesOf('ada').map((one) => one.slug)
  expect(slugs()).toEqual(['d', 'c', 'b', 'a'])
  db.query("INSERT INTO space_folders (account, folders, at) VALUES ('ada', ?, 1)").run(JSON.stringify([{ ...games, slugs: ['a', 'c', 'left'] }]))
  expect(slugs()).toEqual(['d', 'c', 'a', 'b'])
  db.exec(`UPDATE people SET space_order = '["b","a","d","c"]'`)
  expect(slugs()).toEqual(['b', 'a', 'c', 'd'])
  db.close()
  home.shut()
})

test('what is not a layout is not kept, and what is one is bounded', async () => {
  const server = hosting()
  // Nobody yet: nothing is saved nor answered.
  const nobody = await device(server.port, null)
  nobody.send(layout(['a'], []))
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  for (const [order, kept] of [[undefined, []], [['a'], undefined], ['a', []], [{ 0: 'a' }, []], [['a'], { 0: games }], [null, null]] as const) ada.send(layout(order, kept))
  ada.send({ t: 'ping' })
  await ada.next('pong')
  expect([...ada.inbox, ...nobody.inbox].filter((message) => message.t === 'space_layout')).toEqual([])

  ada.send(layout(
    // A server left since is kept: only what cannot be one goes.
    ['a', 'left-long-ago', 'a', '', 3, null, 'No Slug', '../etc', 'x'.repeat(65), 'b'],
    [
      null, 'folder', { id: '', slugs: ['a'] }, { id: 'x'.repeat(65), slugs: ['a'] }, { id: 'half\ud83d', slugs: ['a'] }, { id: 'none', slugs: [] }, { id: 'bad', slugs: 'a' },
      { id: 'one', name: `  ${'🎮'.repeat(40)}`, color: 'red', slugs: ['a', 'a', 7, 'b'], open: true },
      { id: 'one', name: 'the same id', color: '', slugs: ['c'] },
      { id: 'two', name: 'Half \ud83d', color: '#2ee69c', slugs: ['b', 'c'] },
      { id: 'three', name: 'its servers are in others', color: '', slugs: ['a', 'b', 'c'] },
      { id: 'four', name: 4, color: 4, slugs: ['d'] },
    ],
  ))
  const { order, folders: kept } = await ada.next('space_layout')
  // A folder's servers follow each other.
  expect(order).toEqual(['a', 'b', 'left-long-ago'])
  expect(kept).toEqual([
    { id: 'one', name: '🎮'.repeat(32), color: '', slugs: ['a', 'b'] },
    { id: 'two', name: 'Half', color: '#2ee69c', slugs: ['c'] },
    { id: 'four', name: '', color: '', slugs: ['d'] },
  ])

  const many = Array.from({ length: 1000 }, (_, i) => `${i}-`.padEnd(64, 'x'))
  ada.send(layout(many, many.map((slug, i) => ({ id: `${i}-`.padEnd(64, 'i'), name: '🎮'.repeat(32), color: '#000000', slugs: [slug] }))))
  const most = await ada.next('space_layout')
  expect(most.order).toEqual(many.slice(0, SPACE_LAYOUT_MAX))
  expect(most.folders.length).toBe(SPACE_LAYOUT_MAX)
  ada.send(layout([], [{ ...games, slugs: many }]))
  expect((await ada.next('space_layout')).folders[0]!.slugs.length).toBe(SPACE_LAYOUT_MAX)
  // The largest one there can be stays far under what a socket carries.
  expect(Buffer.byteLength(JSON.stringify(most))).toBeLessThan(100_000)
  await server.stop()
})

test('a deleted or purged account leaves no layout behind', async () => {
  const data = folder()
  const server = hosting(data)
  for (const [account, name] of [['ada-id', 'Ada'], ['mat-id', 'Mat'], ['zoe-id', 'Zoe']] as const) {
    const one = await device(server.port, account, name)
    await one.next('welcome')
    one.send(layout(['b', 'c'], [games]))
    await one.next('space_layout')
  }
  const gone = await fetch(`http://localhost:${server.port}/api/forget`, { method: 'POST', headers: { host: FRONT }, body: await forgetProof('ada-id') })
  expect(gone.status).toBe(204)
  await server.stop()
  const home = openHome({ folder: join(data, 'home'), address: FRONT, places: {} } as unknown as Parameters<typeof openHome>[0])
  home.purgeAccountKeepNotes('mat-id')
  home.shut()
  const db = new Database(join(data, 'home', 'home.db'))
  expect(db.query('SELECT account FROM space_folders').all()).toEqual([{ account: 'zoe-id' }])
  db.close()
})
