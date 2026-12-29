// When each conversation last had a note, said at the door: as the history shows it, a sound played to a call apart.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import type { ServerWebSocket } from 'bun'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { SUPPORT_BOT_ID, type HomeClient, type HomeServer } from '../../../shared/home'
import { openHome } from '../home'
import type { HomeSession } from '../types'
import { accountKey, folder, folders, FRONT, nap, pass, type Of } from './kit'

setDefaultTimeout(60_000)
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

/** Home alone, with what a test writes straight in its file, and its doors without a network. */
function alone(hidden: (author: string, viewer: string) => boolean = () => false) {
  const dir = join(folder(), 'home')
  mkdirSync(dir, { recursive: true })
  const home = openHome({ folder: dir, address: FRONT, places: {}, accountKey, hiddenFrom: hidden, presenceGraceMs: 0 } as unknown as Parameters<typeof openHome>[0])
  const db = new Database(join(dir, 'home.db'))
  const person = db.query('INSERT INTO people (account, name, name_key, seen) VALUES (?1, ?1, ?1, 0)')
  const link = db.query('INSERT INTO links (one, other, asked_by, at) VALUES (?, ?, NULL, 0)')
  const member = db.query('INSERT INTO group_members (grp, account, at) VALUES (?, ?, 0)')
  const note = db.query('INSERT INTO notes (one, other, author, text, at, kind) VALUES (?, ?, ?, ?, ?, ?)')
  const two = (a: string, b: string): [string, string] => (b.startsWith('g:') ? [b, b] : a < b ? [a, b] : [b, a])
  return {
    home, db,
    people: (...names: string[]) => { for (const name of names) person.run(name) },
    friends: (a: string, b: string) => link.run(...two(a, b)),
    group: (id: string, ...people: string[]) => { db.query('INSERT INTO groups (id, name, at) VALUES (?, ?, 0)').run(id, id); for (const one of people) member.run(id, one) },
    write: (author: string, to: string, at: number, kind: string | null = null) => Number(note.run(...two(author, to), author, 'words', at, kind).lastInsertRowid),
    async come(account: string) {
      const inbox: HomeServer[] = []
      const ws = { data: home.session(), readyState: WebSocket.OPEN, send: (raw: string) => { inbox.push(JSON.parse(raw) as HomeServer) }, close() {} } as unknown as ServerWebSocket<HomeSession>
      const send = (message: HomeClient): void => home.message(ws, JSON.stringify(message))
      const said = <T extends HomeServer['t']>(kind: T): Of<T> | undefined => inbox.findLast((message): message is Of<T> => message.t === kind)
      send({ t: 'hello', pass: await pass(account, account) })
      for (let i = 0; i < 200 && !said('welcome'); i += 1) await nap(5)
      const welcome = said('welcome')!
      const times = Object.fromEntries([...welcome.friends, ...welcome.groups ?? []].map((one) => [one.id, one.lastAt]))
      // The same for every conversation: its history, opened.
      for (const [id, at] of Object.entries(times)) {
        send({ t: 'open', with: id })
        expect([id, said('notes')!.notes.at(-1)?.at]).toEqual([id, at])
      }
      return { welcome, times }
    },
    end: () => { db.close(); home.shut() },
  }
}

test('the last note of each friend and group is said at the door, whoever wrote it, and nothing where there is none', async () => {
  const one = alone()
  one.people('ada', 'mat', 'zoe', 'leo', 'kim')
  for (const friend of ['mat', 'zoe', 'leo']) one.friends('ada', friend)
  one.group('g:both', 'ada', 'mat', 'zoe')
  one.group('g:quiet', 'ada', 'mat')
  one.group('g:others', 'mat', 'zoe')
  one.write('mat', 'ada', 100)
  one.write('ada', 'mat', 200)
  one.write('zoe', 'ada', 300)
  one.write('mat', 'g:both', 400)
  one.write('mat', 'g:others', 900)
  one.write('mat', 'zoe', 950)
  const ada = await one.come('ada')
  expect(ada.times).toEqual({ mat: 200, zoe: 300, leo: undefined, 'g:both': 400, 'g:quiet': undefined })
  expect('lastAt' in ada.welcome.friends.find((friend) => friend.id === 'leo')!).toBe(false)
  expect((await one.come('mat')).times).toEqual({ ada: 200, 'g:both': 400, 'g:quiet': undefined, 'g:others': 900 })
  // Someone with nobody.
  expect((await one.come('kim')).times).toEqual({})
  one.end()
})

test('a deleted note no longer counts, and a line of the conversation itself does, as in the history', async () => {
  const one = alone()
  one.people('ada', 'mat', 'zoe')
  one.friends('ada', 'mat')
  one.friends('ada', 'zoe')
  one.group('g:both', 'ada', 'mat')
  one.write('mat', 'ada', 100)
  one.home.dropNote(one.write('mat', 'ada', 200))
  one.home.dropNote(one.write('zoe', 'ada', 300))
  one.write('mat', 'g:both', 400)
  one.write('mat', 'g:both', 500, 'system')
  expect((await one.come('ada')).times).toEqual({ mat: 100, zoe: undefined, 'g:both': 500 })
  one.write('mat', 'ada', 600, 'call')
  expect((await one.come('ada')).times.mat).toBe(600)
  one.end()
})

test('what someone hidden wrote never moves a conversation, except for themselves', async () => {
  const banned = new Set(['mat', 'ivy'])
  // Zoe is hidden from Ada alone.
  const one = alone((author, viewer) => banned.has(author) || (author === 'zoe' && viewer === 'ada'))
  one.people('ada', 'mat', 'zoe', 'ivy', 'leo')
  for (const friend of ['mat', 'zoe', 'ivy', 'leo']) one.friends('ada', friend)
  one.group('g:all', 'ada', 'mat', 'zoe', 'ivy', 'leo')
  one.group('g:gone', 'ada', 'leo')
  one.write('ada', 'mat', 100)
  one.write('mat', 'ada', 200)
  one.write('zoe', 'ada', 250)
  one.write('leo', 'g:all', 300)
  one.write('zoe', 'g:all', 400)
  one.write('mat', 'g:all', 500)
  one.write('ivy', 'g:all', 600)
  // Ivy left this one: what she wrote there is hidden all the same.
  one.write('ivy', 'g:gone', 700)
  expect((await one.come('ada')).times).toEqual({ mat: 100, zoe: undefined, ivy: undefined, leo: undefined, 'g:all': 300, 'g:gone': undefined })
  expect((await one.come('leo')).times).toEqual({ ada: undefined, 'g:all': 400, 'g:gone': undefined })
  expect((await one.come('ivy')).times).toEqual({ ada: undefined, 'g:all': 600 })
  one.end()
})

test('the support and an accepted request say theirs, and someone blocked is no conversation', async () => {
  const one = alone()
  one.people('ada', 'mat', 'zoe', 'leo')
  one.db.query("INSERT INTO blocks (who, whom) VALUES ('ada', 'mat')").run()
  one.db.query("INSERT INTO dm_requests (from_id, to_id, status, at) VALUES ('zoe', 'ada', 'accepted', 0), ('mat', 'ada', 'accepted', 0), ('leo', 'ada', 'pending', 0)").run()
  one.write('mat', 'ada', 100)
  one.write('zoe', 'ada', 200)
  one.write('leo', 'ada', 300)
  one.write(SUPPORT_BOT_ID, 'ada', 400)
  const { times } = await one.come('ada')
  expect(times).toEqual({ zoe: 200, [SUPPORT_BOT_ID]: 400 })
  one.end()
})

test('a large account still comes in at once', async () => {
  // One friend in five is hidden and was never answered, which is the longest way there is.
  const one = alone((author) => /^f\d*[05]$/.test(author))
  const names = Array.from({ length: 500 }, (_, i) => `f${i}`)
  one.people('ada', ...names)
  one.db.transaction(() => {
    for (const name of names) one.friends('ada', name)
    for (let i = 0; i < 50; i += 1) one.group(`g:${i}`, 'ada', ...names.slice(i, i + 9))
    for (let i = 0; i < 200; i += 1) for (const name of names) one.write(name, 'ada', i + 1)
    for (let i = 0; i < 400; i += 1) for (let g = 0; g < 50; g += 1) one.write(names[g]!, `g:${g}`, i + 1)
    // All read: what is not read is counted apart, and is not measured here.
    one.db.exec("INSERT INTO reads (who, other, up_to) SELECT 'ada', author, MAX(id) FROM notes WHERE one != other GROUP BY author; INSERT INTO reads (who, other, up_to) SELECT 'ada', one, MAX(id) FROM notes WHERE one = other GROUP BY one")
  })()
  const start = performance.now()
  const ws = { data: one.home.session(), readyState: WebSocket.OPEN, close() {} } as unknown as ServerWebSocket<HomeSession>
  const welcome = await new Promise<Of<'welcome'>>((resolve) => {
    ws.send = ((raw: string) => { const message = JSON.parse(raw) as HomeServer; if (message.t === 'welcome') resolve(message); return 0 }) as typeof ws.send
    void pass('ada', 'ada').then((mine) => one.home.message(ws, JSON.stringify({ t: 'hello', pass: mine })))
  })
  const took = performance.now() - start
  expect(welcome.friends.length + welcome.groups!.length).toBe(550)
  expect(welcome.friends.filter((friend) => friend.lastAt === 200).length).toBe(400)
  // Well under half a second; going through every note for each conversation would take many.
  expect(took).toBeLessThan(2000)
  one.end()
})
