// Friends: passes at the front desk, asking and saying yes, pseudos, removing and blocking, deleted accounts, groups.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { openStore } from '../../place/store'
import { start } from '../../host/start'
import { pseudoIn } from '../../../shared/home'
import {
  accountKey, accountNamed, accountService, device, folder, folders, forgetProof, friends, FRONT, hosting, nap, pass, three,
} from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('only a pass signed for the front desk comes in', async () => {
  const server = hosting()
  const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const forged = await device(server.port, null)
  forged.send({ t: 'hello', pass: await pass('eve', 'Eve', FRONT, other.privateKey) })
  await forged.next('refused')
  const elsewhere = await device(server.port, null)
  elsewhere.send({ t: 'hello', pass: await pass('eve', 'Eve', 'night.places.test') })
  await elsewhere.next('refused')
  // Nothing is answered to someone who did not say who they are.
  const silent = await device(server.port, null)
  silent.send({ t: 'add', name: 'Ada' })
  await nap()
  expect(silent.inbox).toEqual([])
  const ada = await device(server.port, 'ada-id', 'Ada')
  expect((await ada.next('welcome')).me).toBe('ada-id')
  await server.stop()
})

test('a friend is someone who said yes, and only a friend can be written to', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  ada.send({ t: 'add', name: 'Nobody' })
  expect((await ada.next('error')).code).toBe('nobody')
  ada.send({ t: 'add', name: 'ADA' })
  expect((await ada.next('error')).code).toBe('self')

  const mat = await device(server.port, 'mat-id', 'Mat')
  await mat.next('welcome')
  ada.send({ t: 'say', to: 'mat-id', text: 'hello stranger' })
  expect((await ada.next('error')).code).toBe('friends')
  ada.send({ t: 'add', name: 'mat' })
  expect((await ada.next('person', (message) => message.as === 'asked')).person.name).toBe('Mat')
  const asked = await mat.next('person', (message) => message.as === 'ask')
  // Asking shows no state: a request is not a window on someone.
  expect(asked.person).toMatchObject({ id: 'ada-id', name: 'Ada', online: false })
  ada.send({ t: 'say', to: 'mat-id', text: 'hello again' })
  expect((await ada.next('error')).code).toBe('friends')

  // The request waits for them on another day.
  mat.close()
  await nap()
  const back = await device(server.port, 'mat-id', 'Mat')
  expect((await back.next('welcome')).asks.map((person) => person.id)).toEqual(['ada-id'])
  back.send({ t: 'accept', id: 'ada-id' })
  expect((await ada.next('person', (message) => message.as === 'friend')).person).toMatchObject({ name: 'Mat', online: true })
  expect((await back.next('person', (message) => message.as === 'friend')).person).toMatchObject({ name: 'Ada', online: true })

  // Both asking is a yes.
  const bob = await device(server.port, 'bob-id', 'Bob')
  await bob.next('welcome')
  ada.send({ t: 'add', name: 'Bob' })
  await bob.next('person', (message) => message.as === 'ask')
  bob.send({ t: 'add', name: 'Ada' })
  expect((await bob.next('person', (message) => message.as === 'friend')).person.name).toBe('Ada')
  await server.stop()
})

test('connected or not, AFK at most, and a room only on a server both are on', async () => {
  const data = folder()
  const server = hosting(data)
  expect((await fetch(`http://localhost:${server.port}/api/places`, { method: 'POST', headers: { host: FRONT, 'content-type': 'application/json', authorization: `Bearer ${await pass('a-maker', 'Maker')}` }, body: JSON.stringify({ name: 'Night' }) })).status).toBe(200)
  const [ada, mat] = await friends(server.port)
  // Ada is on Night, Mat is not yet: Mat learns she is connected and nothing else.
  const place = openStore(join(data, 'places', 'night'))
  const join_ = (id: string, name: string, account: string): void => { place.admit(id, name); place.tieAccount(id, account) }
  join_('member-ada', 'Ada', 'ada-id')
  const lobby = place.channels()[0]!
  ada.send({ t: 'where', base: 'http://night.places.test', room: lobby.id })
  const blind = await mat.next('person', (message) => message.person.id === 'ada-id')
  expect(blind.person.where).toBeUndefined()
  join_('member-mat', 'Mat', 'mat-id')
  ada.send({ t: 'where', base: 'http://night.places.test', room: lobby.id })
  const shared = await mat.next('person', (message) => !!message.person.where)
  expect(shared.person.where).toEqual({ base: 'http://night.places.test', server: 'Night', room: lobby.name, roomId: lobby.id })
  // Coming to a server, you see who is already on it.
  mat.send({ t: 'where', base: 'http://night.places.test', room: lobby.id })
  expect((await mat.next('person', (message) => message.person.id === 'ada-id' && !!message.person.where)).person.where?.room).toBe(lobby.name)
  // A room that is not one is not said.
  ada.send({ t: 'where', base: 'http://night.places.test', room: 'Nowhere' })
  const named = await mat.next('person', (message) => message.person.where?.room === undefined && !!message.person.where)
  expect(named.person.where?.server).toBe('Night')
  ada.send({ t: 'where', afk: true })
  expect((await mat.next('person', (message) => !!message.person.afk)).person).toMatchObject({ online: true, afk: true })
  ada.close()
  expect((await mat.next('person', (message) => !message.person.online)).person.afk).toBeUndefined()
  await server.stop()
})

test('removing and blocking end it, both ways', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'remove', id: 'ada-id' })
  expect((await ada.next('gone')).id).toBe('mat-id')
  ada.send({ t: 'say', to: 'mat-id', text: 'ok ?' })
  expect((await ada.next('error')).code).toBe('friends')

  // Someone blocked can ask again and nothing shows: to them it is a request not answered yet.
  mat.send({ t: 'block', id: 'ada-id', on: true })
  await nap()
  ada.send({ t: 'add', name: 'Mat' })
  await ada.next('person', (message) => message.as === 'asked')
  await nap()
  expect(mat.inbox.filter((message) => message.t === 'person' && message.as === 'ask')).toEqual([])
  mat.close()
  await nap()
  const back = await device(server.port, 'mat-id', 'Mat')
  expect((await back.next('welcome')).asks).toEqual([])
  await server.stop()
})

test('an account deleted by its owner: its friends see it go, and neither side of a conversation stays, nor its pictures', async () => {
  const data = folder()
  const server = hosting(data)
  const [ada, mat] = await friends(server.port)
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  await zoe.next('welcome')
  zoe.send({ t: 'block', id: 'ada-id', on: true })
  const gif = new Uint8Array([71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 33, 249, 4, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0, 59])
  ada.close()
  await nap()
  const back = await device(server.port, 'ada-id', 'Ada')
  const { upload } = await back.next('welcome')
  const file = await (await fetch(`http://localhost:${server.port}/api/home/files?w=1&h=1`, { method: 'POST', headers: { host: FRONT, authorization: `Bearer ${upload}` }, body: gif })).json() as { id: string }
  back.send({ t: 'say', to: 'mat-id', text: 'a picture', files: [file.id] })
  await mat.next('note')
  mat.send({ t: 'say', to: 'ada-id', text: 'nice' })
  await back.next('note')

  const forget = (body: string): Promise<Response> => fetch(`http://localhost:${server.port}/api/forget`, { method: 'POST', headers: { host: FRONT }, body })
  // Regular user passes MUST NOT trigger /api/forget (prevents self-unban / block-wipe without deleting the account).
  expect((await forget(await pass('ada-id', 'Ada'))).status).toBe(403)
  expect((await forget(await pass('ada-id', 'Ada', 'elsewhere.test'))).status).toBe(403)
  expect((await forget(await forgetProof('ada-id', 'elsewhere.test'))).status).toBe(403)
  // Conversely, an act='forget' pass cannot open a Home WebSocket session.
  const forgetSock = await device(server.port, null)
  forgetSock.send({ t: 'hello', pass: await pass('ada-id', 'Ada', FRONT, undefined, undefined, 'forget') })
  await forgetSock.next('refused')
  forgetSock.close()
  expect((await forget(await forgetProof('ada-id'))).status).toBe(204)
  expect((await mat.next('gone')).id).toBe('ada-id')
  expect((await fetch(`http://localhost:${server.port}/home/files/${file.id}`, { headers: { host: FRONT } })).status).toBe(404)
  await server.stop()
  const { Database } = await import('bun:sqlite')
  const db = new Database(join(data, 'home', 'home.db'))
  for (const [table, where] of [['people', 'account'], ['links', 'one'], ['links', 'other'], ['notes', 'author'], ['blocks', 'whom'], ['files', 'author']] as const) {
    expect(db.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where} = 'ada-id'`).get()).toEqual({ n: 0 })
  }
  expect(db.query('SELECT COUNT(*) AS n FROM notes').get()).toEqual({ n: 0 })
  db.close()
  // The same pseudo, the same account id: someone new, with nobody.
  const again = start({ port: 0, data, quiet: true, places: 'places.test', accountKey, accountNamed })
  const fresh = await device(again.port, 'ada-id', 'Ada')
  expect(await fresh.next('welcome')).toMatchObject({ friends: [], asks: [], asked: [] })
  await again.stop()
})

test('someone with an account who never opened the app can be asked, in any case, and hears of it at their first opening', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  ada.send({ t: 'add', name: 'zOE' })
  const asked = await ada.next('person', (message) => message.as === 'asked')
  expect(asked.person.name).toBe('Zoe')
  expect(asked.person.online).toBe(false)

  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  const welcome = await zoe.next('welcome')
  expect(welcome.asks.map((one) => one.id)).toEqual(['ada-id'])
  // Ada's list now holds the person, not their pseudo.
  await ada.next('gone', (message) => message.id === asked.person.id)
  const real = await ada.next('person', (message) => message.as === 'asked')
  expect(real.person.id).toBe('zoe-id')

  zoe.send({ t: 'accept', id: 'ada-id' })
  const friend = await ada.next('person', (message) => message.as === 'friend' && message.person.id === 'zoe-id')
  expect(friend.person.online).toBe(true)
  ada.send({ t: 'say', to: 'zoe-id', text: 'te voilà', files: [] })
  expect((await zoe.next('note')).note.text).toBe('te voilà')
  server.stop()
})

test('an account service that does not answer never says nobody, and a pseudo nobody has does', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  accountService.down = true
  ada.send({ t: 'add', name: 'Zoe' })
  expect((await ada.next('error')).code).toBe('unsure')
  accountService.down = false
  ada.send({ t: 'add', name: 'Personne' })
  expect((await ada.next('error')).code).toBe('nobody')
  ada.send({ t: 'add', name: '   ' })
  expect((await ada.next('error')).code).toBe('nobody')
  ada.send({ t: 'add', name: 'aDa' })
  expect((await ada.next('error')).code).toBe('self')
  server.stop()
})

test('a pseudo comes as typed or pasted: with an @, in a link, or on a page of the site', async () => {
  expect(pseudoIn(' MaT ')).toBe('MaT')
  expect(pseudoIn('@MaT')).toBe('MaT')
  expect(pseudoIn('https://rooftop.gg/i/@MaT?lang=fr')).toBe('MaT')
  expect(pseudoIn('rooftop.gg/i/%40MaT')).toBe('MaT')
  expect(pseudoIn('https://rooftop.gg/player/MaT')).toBe('MaT')
  // A server's link is not a person's: it stays what it was, and the account service says nobody has that name.
  expect(pseudoIn('https://rooftop.gg/i/ayk-s-server#i=x')).toBe('https://rooftop.gg/i/ayk-s-server#i=x')
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  ada.send({ t: 'add', name: 'https://rooftop.gg/i/@mat' })
  expect((await ada.next('person', (message) => message.as === 'asked')).person.name).toBe('Mat')
  server.stop()
})

test('a request to someone who never came can be taken back, and leaves nothing', async () => {
  const data = folder()
  const server = hosting(data)
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  ada.send({ t: 'add', name: 'Zoe' })
  const asked = await ada.next('person', (message) => message.as === 'asked')
  ada.send({ t: 'remove', id: asked.person.id })
  await ada.next('gone')
  // Zoe comes: nobody is asking her anything.
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  expect((await zoe.next('welcome')).asks).toEqual([])
  server.stop()
})

test('two people who asked each other before either came are friends at the first yes', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  ada.send({ t: 'add', name: 'Mat' })
  await ada.next('person', (message) => message.as === 'asked')
  const mat = await device(server.port, 'mat-id', 'Mat')
  await mat.next('welcome')
  mat.send({ t: 'add', name: 'Ada' })
  await mat.next('person', (message) => message.as === 'friend' && message.person.id === 'ada-id')
  await ada.next('person', (message) => message.as === 'friend' && message.person.id === 'mat-id')
  server.stop()
})

test('looking people up is bounded: forty a day, then it says so', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  for (let i = 0; i < 40; i += 1) { ada.send({ t: 'add', name: `nobody${i}` }); expect((await ada.next('error')).code).toBe('nobody'); await nap(110) }
  ada.send({ t: 'add', name: 'Zoe' })
  expect((await ada.next('error')).code).toBe('slow')
  server.stop()
})

test('the reasons an old iPhone app sends are taken for a private message', async () => {
  for (const [sent, kept] of [['harassment', 'hate'], ['abuse', 'other']] as const) {
    const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, accountNamed, reportCooldownMs: 0 })
    const [ada, mat] = await friends(server.port)
    ada.send({ t: 'say', to: 'mat-id', text: 'bad words' })
    const note = (await mat.next('note')).note
    mat.send({ t: 'report', why: sent as never, with: 'ada-id', note: note.id })
    await mat.next('reported')
    expect(server.reports.list().map((one) => [one.why, one.note])).toEqual([[kept, note.id]])
    await server.stop()
  }
})

test('a private message reported is kept as it was, taken back for both, and a barred account comes in no more', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, accountNamed, decideEvery: 50, reportCooldownMs: 0 })
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'say', to: 'mat-id', text: 'a threat' })
  const note = (await mat.next('note')).note
  // Only what they wrote to me: not mine, not someone else's conversation.
  mat.send({ t: 'report', why: 'violence', with: 'ada-id', note: note.id + 1 })
  expect((await mat.next('error')).code).toBe('bad')
  ada.send({ t: 'report', why: 'violence', with: 'mat-id', note: note.id })
  expect((await ada.next('error')).code).toBe('bad')
  mat.send({ t: 'report', why: 'violence', with: 'ada-id', note: note.id })
  await mat.next('reported')
  const [kept] = server.reports.list()
  expect(kept).toMatchObject({ place: 'home', by: 'mat-id', byName: 'Mat', about: 'ada-id', aboutName: 'Ada', note: note.id, text: 'a threat' })

  // Profile-only DM report with explicit too-short detail is rejected; valid detail is stored.
  mat.send({ t: 'report', why: 'hate', with: 'ada-id', detail: 'no' })
  expect((await mat.next('error')).code).toBe('detail_required')
  mat.send({ t: 'report', why: 'hate', with: 'ada-id', detail: 'repeated voice harassment' })
  await mat.next('reported')
  expect(server.reports.list()[0]).toMatchObject({ place: 'home', by: 'mat-id', about: 'ada-id', note: null, text: 'repeated voice harassment' })

  server.reports.ask(kept!.id, 'remove')
  expect(await ada.next('unnoted')).toMatchObject({ t: 'unnoted', with: 'mat-id', id: note.id, lastAt: 0, lastPreview: null })
  expect(await mat.next('unnoted')).toMatchObject({ t: 'unnoted', with: 'ada-id', id: note.id, lastAt: 0, lastPreview: null })
  mat.send({ t: 'open', with: 'ada-id' })
  expect((await mat.next('notes')).notes).toEqual([])

  server.reports.ask(kept!.id, 'bar')
  await ada.next('refused')
  await (await device(server.port, 'ada-id', 'Ada')).next('refused')
  await server.stop()
})

test('a group: made from a conversation with one friend and another, everyone in it writes, reacts and reads; one leaves', async () => {
  const server = hosting()
  const { ada, mat, zoe } = await three(server.port)
  // Only one's own friends: Mat cannot put Zoe in a group.
  mat.send({ t: 'group', with: 'ada-id', add: ['zoe-id'] })
  expect((await mat.next('error')).code).toBe('friends')
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const made = await ada.next('group')
  expect(made.open).toBe(true)
  expect(made.group.people.map((one) => one.name)).toEqual(['Ada', 'Mat', 'Zoe'])
  const id = made.group.id
  expect(id.startsWith('g:')).toBe(true)
  expect((await mat.next('group')).open).toBeUndefined()
  await zoe.next('group')
  // Zoe writes to the group: all three hear it under the group's id, Mat and Zoe without being friends.
  zoe.send({ t: 'say', to: id, text: 'salut les deux' })
  const heard = await mat.next('note', (message) => message.with === id)
  expect(heard.note.from).toBe('zoe-id')
  await ada.next('note', (message) => message.with === id)
  await zoe.next('note', (message) => message.with === id)
  mat.send({ t: 'react', with: id, note: heard.note.id, emoji: '🔥' })
  expect((await zoe.next('reactions', (message) => message.with === id)).reactions).toEqual([{ emoji: '🔥', by: ['mat-id'] }])
  // Unread for the others, read for her; opened, it is all there.
  const again = await device(server.port, 'ada-id', 'Ada')
  const welcome = await again.next('welcome')
  expect(welcome.groups?.find((one) => one.id === id)?.unread).toBe(1)
  again.send({ t: 'open', with: id })
  expect((await again.next('notes', (message) => message.with === id)).notes.map((note) => note.text)).toEqual(['salut les deux'])
  // Someone outside the group reads nothing of it.
  const eve = await device(server.port, 'eve-id', 'Eve')
  await eve.next('welcome')
  eve.send({ t: 'open', with: id })
  eve.send({ t: 'say', to: id, text: 'hello?' })
  expect((await eve.next('error')).code).toBe('friends')
  // A name for it, then Mat leaves: the two others see three become two.
  zoe.send({ t: 'namegroup', group: id, name: '  Raid   du soir ' })
  expect((await ada.next('group', (message) => message.group.name !== '')).group.name).toBe('Raid du soir')
  mat.send({ t: 'leavegroup', group: id })
  const matUngroup = await mat.next('ungroup')
  expect(matUngroup.id).toBe(id)
  expect(matUngroup.kicked).toBeUndefined()
  expect((await zoe.next('group', (message) => message.group.people.length === 2)).group.people.map((one) => one.id)).toEqual(['ada-id', 'zoe-id'])
  await server.stop()
})

test('group owner can remove members (dropping them from active call) and ownership transfers when owner leaves', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const bob = await device(server.port, 'bob-id', 'Bob')
  await bob.next('welcome')
  ada.send({ t: 'add', name: 'Bob' })
  await bob.next('person', (m) => m.as === 'ask' && m.person.id === 'ada-id')
  bob.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'bob-id')

  ada.send({ t: 'group', with: 'mat-id', add: ['bob-id'] })
  const made = await ada.next('group')
  const gid = made.group.id
  expect(made.group.owner).toBe('ada-id')
  await mat.next('group')
  await bob.next('group')

  // Non-owner cannot kick another member
  mat.send({ t: 'kickgroup', group: gid, who: 'bob-id' })
  expect((await mat.next('error')).code).toBe('friends')

  // Owner kicks Bob: Bob gets ungroup immediately with kicked: true, Ada and Mat see updated 2-member group
  ada.send({ t: 'kickgroup', group: gid, who: 'bob-id' })
  const bobUngroup = await bob.next('ungroup')
  expect(bobUngroup.id).toBe(gid)
  expect(bobUngroup.kicked).toBe(true)
  const afterKick = await ada.next('group', (m) => m.group.id === gid && m.group.people.length === 2)
  expect(afterKick.group.people.map((p) => p.id)).toEqual(['ada-id', 'mat-id'])
  expect(afterKick.group.owner).toBe('ada-id')

  // Owner leaves: ownership transfers cleanly to Mat
  ada.send({ t: 'leavegroup', group: gid })
  expect((await ada.next('ungroup')).id).toBe(gid)
  const transferred = await mat.next('group', (m) => m.group.id === gid && m.group.people.length === 1)
  expect(transferred.group.owner).toBe('mat-id')

  ada.close(); mat.close(); bob.close()
  await server.stop()
})

test('server syncs custom space_order and real DM/group lastAt timestamps across devices', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  const bob = await device(server.port, 'bob-id', 'Bob')
  await bob.next('welcome')
  ada.send({ t: 'add', name: 'bob' })
  await bob.next('person', (m) => m.as === 'ask')
  bob.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'bob-id')

  // Ada creates a group with Mat & Bob and writes in Bob DM, then in Mat DM later.
  ada.send({ t: 'group', with: 'mat-id', add: ['bob-id'] })
  const made = await ada.next('group')
  const gid = made.group.id
  ada.send({ t: 'say', to: 'bob-id', text: 'first to bob' })
  const bobNote = await ada.next('note', (m) => m.with === 'bob-id')
  await nap(25)
  ada.send({ t: 'say', to: gid, text: 'second to group' })
  const grpNote = await ada.next('note', (m) => m.with === gid)
  await nap(25)
  ada.send({ t: 'say', to: 'mat-id', text: 'latest to mat' })
  const matNote = await ada.next('note', (m) => m.with === 'mat-id')

  // Ada saves a custom server order from desktop; a brand-new mobile device connecting immediately sees it + exact lastAt timestamps.
  ada.send({ t: 'space_order', order: ['alpha', 'beta', 'hub'] })
  await ada.next('spaces')

  const phone = await device(server.port, 'ada-id', 'Ada')
  const w = await phone.next('welcome')
  expect(w.spaceOrder).toEqual(['alpha', 'beta', 'hub'])
  const matEntry = w.friends.find((f) => f.id === 'mat-id')
  const bobEntry = w.friends.find((f) => f.id === 'bob-id')
  const grpEntry = (w.groups ?? []).find((g) => g.id === gid)
  expect(matEntry?.lastAt).toBe(matNote.note.at)
  expect(bobEntry?.lastAt).toBe(bobNote.note.at)
  expect(grpEntry?.lastAt).toBe(grpNote.note.at)
  expect((matEntry?.lastAt ?? 0) > (grpEntry?.lastAt ?? 0)).toBe(true)
  expect((grpEntry?.lastAt ?? 0) > (bobEntry?.lastAt ?? 0)).toBe(true)

  phone.close(); ada.close(); mat.close(); bob.close()
  await server.stop()
})
