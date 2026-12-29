// Presence and wizz: connected or away, busy, personal messages, the grace after a drop, and who the team sees here.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { start } from '../../host/start'
import type { PushWords } from '../../services/push'
import { accountKey, device, folder, folders, friends, FRONT, heard, hosting, nap, pass, three, until } from './kit'

// These start real servers: on a busy machine five seconds is not a failure, and this gate holds a deploy.
setDefaultTimeout(60_000)

afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

test('a wizz shakes a friend, one every ten seconds from one to another, never from a stranger', async () => {
  const server = hosting()
  const [ada, mat] = await friends(server.port)
  ada.send({ t: 'wizz', to: 'mat-id' })
  expect(await mat.next('wizz')).toEqual({ t: 'wizz', with: 'ada-id' })
  // Written in the conversation for both, as MSN wrote it.
  const written = mat.inbox.find((message) => message.t === 'note')
  expect(written).toMatchObject({ t: 'note', with: 'ada-id', note: { from: 'ada-id', wizz: true } })
  expect((await ada.next('note')).note.wizz).toBe(true)
  ada.send({ t: 'wizz', to: 'mat-id' })
  mat.send({ t: 'wizz', to: 'ada-id' })
  expect(await ada.next('wizz')).toEqual({ t: 'wizz', with: 'mat-id' })
  await nap(200)
  expect(mat.inbox.filter((message) => message.t === 'wizz')).toEqual([])
  const eve = await device(server.port, 'eve-id', 'Eve')
  await eve.next('welcome')
  eve.send({ t: 'wizz', to: 'ada-id' })
  expect((await eve.next('error')).code).toBe('friends')
  await nap(100)
  expect(ada.inbox.filter((message) => message.t === 'wizz')).toEqual([])
  await server.stop()
})

test('a wizz between friends is written before it shakes, tells their phone, waits as unread, and stops at a block', async () => {
  const told: ({ token: string } & PushWords)[] = []
  const push = { send: async (device: { token: string }, words: PushWords) => { told.push({ token: device.token, ...words }); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const [ada, mat] = await friends(server.port)
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: false, sandbox: false })
  mat.send({ t: 'looking', on: false })
  await heard(mat)
  ada.send({ t: 'wizz', to: 'mat-id' })
  await until('the wizz', () => mat.inbox.some((message) => message.t === 'wizz'))
  expect(mat.inbox.filter((message) => message.t === 'note' || message.t === 'wizz').map((message) => message.t)).toEqual(['note', 'wizz'])
  await until('the push', () => told.length > 0)
  expect(told).toEqual([{ token: 'mat-phone', key: 'dm:ada-id', title: 'Ada', body: "t'a envoyé un wizz", kind: 'dm', badge: 1 }])
  // Unread for Mat, read already by Ada.
  mat.close()
  ada.close()
  await nap()
  const matBack = await device(server.port, 'mat-id', 'Mat')
  expect((await matBack.next('welcome')).friends[0]).toMatchObject({ id: 'ada-id', unread: 1 })
  const adaBack = await device(server.port, 'ada-id', 'Ada')
  expect((await adaBack.next('welcome')).friends[0]).toMatchObject({ id: 'mat-id', unread: 0 })
  // Blocked: refused, nothing written, nobody shaken.
  matBack.send({ t: 'block', id: 'ada-id', on: true })
  await heard(matBack)
  adaBack.send({ t: 'wizz', to: 'mat-id' })
  expect((await adaBack.next('error')).code).toBe('friends')
  await nap(100)
  expect(matBack.inbox.filter((message) => message.t === 'wizz' || message.t === 'note')).toEqual([])
  expect(told.length).toBe(1)
  await server.stop()
})

test('a group wizz shakes every member but its author and whoever blocked them, one every ten seconds per person, never from outside', async () => {
  const told: ({ token: string } & PushWords)[] = []
  const push = { send: async (device: { token: string }, words: PushWords) => { told.push({ token: device.token, ...words }); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const { ada, mat, zoe } = await three(server.port)
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const id = (await ada.next('group')).group.id
  await mat.next('group')
  await zoe.next('group')
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  await heard(mat)
  ada.send({ t: 'wizz', to: id })
  expect(await mat.next('wizz')).toEqual({ t: 'wizz', with: id, from: 'ada-id' })
  expect(await zoe.next('wizz')).toEqual({ t: 'wizz', with: id, from: 'ada-id' })
  // Written in the group for all three, the author included, who is not shaken.
  for (const one of [ada, mat, zoe]) expect(await one.next('note', (message) => message.with === id)).toMatchObject({ note: { from: 'ada-id', wizz: true } })
  await until('the push', () => told.length > 0)
  expect(ada.inbox.filter((message) => message.t === 'wizz')).toEqual([])
  expect(told).toEqual([{ token: 'mat-phone', key: `dm:${id}`, title: 'Ada, Zoe', body: 'Ada a envoyé un wizz', kind: 'dm', badge: 1 }])
  // One every ten seconds from one person to a group; another member still may, and whoever blocked them is not shaken.
  zoe.send({ t: 'block', id: 'mat-id', on: true })
  await heard(zoe)
  ada.send({ t: 'wizz', to: id })
  mat.send({ t: 'wizz', to: id })
  expect(await ada.next('wizz')).toEqual({ t: 'wizz', with: id, from: 'mat-id' })
  await zoe.next('note', (message) => message.note.from === 'mat-id' && !!message.note.wizz)
  await nap(200)
  expect(mat.inbox.filter((message) => message.t === 'wizz')).toEqual([])
  expect(zoe.inbox.filter((message) => message.t === 'wizz')).toEqual([])
  // Outside the group: refused, nobody shaken.
  const eve = await device(server.port, 'eve-id', 'Eve')
  await eve.next('welcome')
  eve.send({ t: 'wizz', to: id })
  expect((await eve.next('error')).code).toBe('friends')
  await nap(100)
  expect(ada.inbox.filter((message) => message.t === 'wizz')).toEqual([])
  await server.stop()
})

test('MSN-style presence: away, busy (blocks wizz), personal message persisted, and multi-device auto-away', async () => {
  const told: ({ token: string } & PushWords)[] = []
  const push = { send: async (device: { token: string }, words: PushWords) => { told.push({ token: device.token, ...words }); return { result: 'sent' as const } } }
  const data = folder()
  const server = start({ port: 0, data, quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const [ada, mat] = await friends(server.port)
  const adaPhone = await device(server.port, 'ada-id', 'Ada')
  const phoneWelcome = await adaPhone.next('welcome')
  expect(phoneWelcome.status).toBe('online')
  expect(phoneWelcome.manual).toBe('online')
  adaPhone.send({ t: 'device', token: 'ada-phone', platform: 'android', key: Buffer.alloc(32, 9).toString('base64'), lang: 'fr', text: true, sandbox: false })
  ada.send({ t: 'looking', on: false })
  adaPhone.send({ t: 'looking', on: false })
  await nap()

  // Reject invalid status values cleanly.
  ada.send({ t: 'presence', status: 'bogus' as never })
  expect((await ada.next('error')).code).toBe('bad')

  // Manual Away: sets both status:'away' and afk:true for backwards compat, and syncs to all own devices.
  ada.send({ t: 'presence', status: 'away' })
  expect(await adaPhone.next('self', (m) => m.status === 'away')).toMatchObject({ status: 'away', manual: 'away' })
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.status === 'away')).person).toMatchObject({ online: true, status: 'away', afk: true })

  // Personal message (mood): whitespace normalized, synced across devices, broadcast to friends.
  ada.send({ t: 'presence', mood: '  Pause café\n☕  ' })
  expect(await adaPhone.next('self', (m) => m.mood === 'Pause café ☕')).toMatchObject({ status: 'away', manual: 'away', mood: 'Pause café ☕' })
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.mood === 'Pause café ☕')).person).toMatchObject({ online: true, status: 'away', mood: 'Pause café ☕' })

  // Busy mode: blocks wizz completely (no note, no shake, no push, no cooldown consumed).
  ada.send({ t: 'presence', status: 'busy' })
  expect(await adaPhone.next('self', (m) => m.status === 'busy')).toMatchObject({ status: 'busy', manual: 'busy', mood: 'Pause café ☕' })
  const busySeen = (await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.status === 'busy')).person
  expect(busySeen).toMatchObject({ online: true, status: 'busy', mood: 'Pause café ☕' })
  expect(busySeen.afk).toBeUndefined()
  ada.inbox.length = 0
  adaPhone.inbox.length = 0
  mat.inbox.length = 0
  mat.send({ t: 'wizz', to: 'ada-id' })
  await nap(120)
  expect(ada.inbox.filter((m) => m.t === 'wizz' || m.t === 'note')).toEqual([])
  expect(adaPhone.inbox.filter((m) => m.t === 'wizz' || m.t === 'note')).toEqual([])
  expect(mat.inbox.filter((m) => m.t === 'note')).toEqual([])
  expect(told).toEqual([])

  // Auto-away never overrides manual Busy; once back Online, auto-away only triggers when ALL devices are idle.
  ada.send({ t: 'presence', status: 'away', auto: true })
  await nap(80)
  expect(adaPhone.inbox.filter((m) => m.t === 'self')).toEqual([])

  ada.send({ t: 'presence', status: 'online' })
  expect(await adaPhone.next('self', (m) => m.status === 'online')).toMatchObject({ status: 'online', manual: 'online' })
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.status === 'online')).person.status).toBe('online')

  // Returning online: the blocked busy wizz consumed no cooldown, so a wizz passes immediately.
  mat.send({ t: 'wizz', to: 'ada-id' })
  expect(await ada.next('wizz')).toEqual({ t: 'wizz', with: 'mat-id' })
  expect((await ada.next('note', (m) => !!m.note.wizz)).note.wizz).toBe(true)
  expect((await mat.next('note', (m) => !!m.note.wizz)).note.wizz).toBe(true)
  await nap()
  expect(told).toEqual([{ token: 'ada-phone', key: 'dm:mat-id', title: 'Mat', body: "t'a envoyé un wizz", kind: 'dm', badge: 1 }])

  // Only Ada desktop goes auto-away while phone is active: stays online.
  ada.send({ t: 'presence', status: 'away', auto: true })
  await nap(80)
  expect(mat.inbox.filter((m) => m.t === 'person' && m.person.id === 'ada-id' && m.person.status === 'away')).toEqual([])

  // Now Ada phone also goes auto-away: effective status switches to away while manual stays online.
  adaPhone.send({ t: 'presence', status: 'away', auto: true })
  expect(await ada.next('self', (m) => m.status === 'away')).toMatchObject({ status: 'away', manual: 'online' })
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.status === 'away')).person).toMatchObject({ online: true, status: 'away', afk: true })

  // Closing both devices resets status to offline (no mood/status leaked), and reconnecting restores persisted mood as online.
  ada.close()
  adaPhone.close()
  const off = (await mat.next('person', (m) => m.person.id === 'ada-id' && !m.person.online)).person
  expect(off.status).toBeUndefined()
  expect(off.mood).toBeUndefined()

  const adaBack = await device(server.port, 'ada-id', 'Ada')
  const backWelcome = await adaBack.next('welcome')
  expect(backWelcome.status).toBe('online')
  expect(backWelcome.manual).toBe('online')
  expect(backWelcome.mood).toBe('Pause café ☕')
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.online)).person).toMatchObject({ online: true, status: 'online', mood: 'Pause café ☕' })

  // Clearing mood with empty string removes it cleanly.
  adaBack.send({ t: 'presence', mood: '   ' })
  expect((await adaBack.next('self')).mood).toBeUndefined()
  expect((await mat.next('person', (m) => m.person.id === 'ada-id' && !m.person.mood)).person.mood).toBeUndefined()
  await server.stop()
})

test('wizz is blocked for offline and busy recipients in DMs and groups, without consuming cooldown', async () => {
  const told: ({ token: string } & PushWords)[] = []
  const push = { send: async (device: { token: string }, words: PushWords) => { told.push({ token: device.token, ...words }); return { result: 'sent' as const } } }
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, push, presenceGraceMs: 0 })
  const { ada, mat, zoe } = await three(server.port)
  mat.send({ t: 'device', token: 'mat-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  zoe.send({ t: 'device', token: 'zoe-phone', platform: 'android', key: Buffer.alloc(32, 8).toString('base64'), lang: 'fr', text: true, sandbox: false })
  mat.send({ t: 'looking', on: false })
  zoe.send({ t: 'looking', on: false })
  await nap()

  // 1. DM to an offline friend: no note, no wizz, no push, unread: 0 on reconnect, no cooldown consumed.
  mat.close()
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'mat-id' && !m.person.online)
  ada.inbox.length = 0
  ada.send({ t: 'wizz', to: 'mat-id' })
  await nap(120)
  expect(ada.inbox.filter((m) => m.t === 'note' || m.t === 'wizz')).toEqual([])
  expect(told).toEqual([])

  const matBack = await device(server.port, 'mat-id', 'Mat')
  const matWelcome = await matBack.next('welcome')
  expect(matWelcome.friends.find((f) => f.id === 'ada-id')).toMatchObject({ id: 'ada-id', unread: 0 })
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'mat-id' && m.person.online)
  matBack.send({ t: 'looking', on: false })
  await nap()

  // Cooldown was not consumed while Mat was offline, so Ada's wizz passes immediately.
  ada.send({ t: 'wizz', to: 'mat-id' })
  expect(await matBack.next('wizz')).toEqual({ t: 'wizz', with: 'ada-id' })
  expect((await matBack.next('note', (m) => !!m.note.wizz)).note.wizz).toBe(true)
  await nap()
  expect(told).toEqual([{ token: 'mat-phone', key: 'dm:ada-id', title: 'Ada', body: "t'a envoyé un wizz", kind: 'dm', badge: 1 }])
  told.length = 0

  // 2. Group where all other members are offline or busy: no note, no wizz, no push, no cooldown consumed.
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'] })
  const groupId = (await ada.next('group')).group.id
  await matBack.next('group')
  await zoe.next('group')

  matBack.close()
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'mat-id' && !m.person.online)
  zoe.send({ t: 'presence', status: 'busy' })
  await ada.next('person', (m) => m.person.id === 'zoe-id' && m.person.status === 'busy')

  ada.inbox.length = 0
  zoe.inbox.length = 0
  ada.send({ t: 'wizz', to: groupId })
  await nap(120)
  expect(ada.inbox.filter((m) => m.t === 'note' || m.t === 'wizz')).toEqual([])
  expect(zoe.inbox.filter((m) => m.t === 'note' || m.t === 'wizz')).toEqual([])
  expect(told).toEqual([])

  // 3. Mixed group (Mat online, Zoe busy): wizz passes immediately (no cooldown consumed), shakes and pushes ONLY Mat.
  const matOnline = await device(server.port, 'mat-id', 'Mat')
  await matOnline.next('welcome')
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'mat-id' && m.person.online)
  matOnline.send({ t: 'looking', on: false })
  await nap()
  zoe.inbox.length = 0

  ada.send({ t: 'wizz', to: groupId })
  expect(await matOnline.next('wizz')).toEqual({ t: 'wizz', with: groupId, from: 'ada-id' })
  expect((await matOnline.next('note', (m) => m.with === groupId && !!m.note.wizz)).note.wizz).toBe(true)
  expect((await ada.next('note', (m) => m.with === groupId && !!m.note.wizz)).note.wizz).toBe(true)
  await nap(120)
  expect(zoe.inbox.filter((m) => m.t === 'wizz')).toEqual([])
  expect(told).toEqual([{ token: 'mat-phone', key: `dm:${groupId}`, title: 'Ada, Zoe', body: 'Ada a envoyé un wizz', kind: 'dm', badge: 2 }])
  await server.stop()
})

test('presence grace holds transient drops, survives graceful restart, expires absent users, and drops stale snapshots', async () => {
  const { Database } = await import('bun:sqlite')
  const data = folder()
  const server = hosting(data, { presenceGraceMs: 300 })
  const [ada, mat] = await friends(server.port)
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  await zoe.next('welcome')
  ada.send({ t: 'add', name: 'zoe' })
  await zoe.next('person', (m) => m.as === 'ask')
  zoe.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'zoe-id')
  await zoe.next('person', (m) => m.as === 'friend')

  // 1. Transient drop + reconnect within grace: zero offline/online flap sent to Ada.
  ada.inbox.length = 0
  mat.close()
  await nap(80)
  const matBack = await device(server.port, 'mat-id', 'Mat')
  await matBack.next('welcome')
  await nap(80)
  expect(ada.inbox.filter((m) => m.t === 'person' && m.person.id === 'mat-id')).toEqual([])

  // 2. Preserve manual busy (but NOT autoAway) across a graceful restart.
  matBack.send({ t: 'presence', status: 'busy' })
  await ada.next('person', (m) => m.person.id === 'mat-id' && m.person.status === 'busy')
  zoe.send({ t: 'presence', status: 'away', auto: true })
  await ada.next('person', (m) => m.person.id === 'zoe-id' && m.person.status === 'away')
  await server.stop()

  // The window runs from the stop: it must outlast the restart itself, slow on a busy machine (25 s in real life).
  const restarted = hosting(data, { presenceGraceMs: 3000 })
  const ada2 = await device(restarted.port, 'ada-id', 'Ada')
  const wAda = await ada2.next('welcome')
  expect(wAda.friends.find((f) => f.id === 'mat-id')).toMatchObject({ online: true, status: 'busy' })
  // Zoe was autoAway (not manual), so she stays online without sticky manual away.
  expect(wAda.friends.find((f) => f.id === 'zoe-id')).toMatchObject({ online: true, status: 'online' })

  // Mat reconnects within grace -> keeps manual busy and triggers NO duplicate friend-online event.
  ada2.inbox.length = 0
  const mat2 = await device(restarted.port, 'mat-id', 'Mat')
  const wMat = await mat2.next('welcome')
  expect(wMat.manual).toBe('busy')
  await nap(80)
  expect(ada2.inbox.filter((m) => m.t === 'person' && m.person.id === 'mat-id')).toEqual([])

  // Zoe never reconnects -> drops offline once the grace window expires.
  const zoeOff = await ada2.next('person', (m) => m.person.id === 'zoe-id' && !m.person.online)
  expect(zoeOff.person.online).toBe(false)

  // Mat disconnects and stays away -> drops offline after grace expires.
  mat2.close()
  await nap(80)
  expect(ada2.inbox.filter((m) => m.t === 'person' && m.person.id === 'mat-id' && !m.person.online)).toEqual([])
  const matOff = await ada2.next('person', (m) => m.person.id === 'mat-id' && !m.person.online)
  expect(matOff.person.online).toBe(false)

  ada2.close()
  await restarted.stop()

  // 3. Stale restart snapshot (older than graceMs) is ignored on boot.
  const homeDb = new Database(join(data, 'home', 'home.db'))
  homeDb.query("INSERT OR REPLACE INTO home_meta (key, value) VALUES ('presence_grace_snapshot', ?)").run(
    JSON.stringify({ at: Date.now() - 10_000, accounts: [{ id: 'mat-id', manual: 'busy' }] }),
  )
  homeDb.close()
  const cold = hosting(data, { presenceGraceMs: 400 })
  const ada3 = await device(cold.port, 'ada-id', 'Ada')
  const wCold = await ada3.next('welcome')
  expect(wCold.friends.find((f) => f.id === 'mat-id')?.online).toBe(false)
  ada3.close()
  await cold.stop()
})

test('who is here, for the team: one line per person, invisible included, without e-mail or IP', async () => {
  const prevOwners = process.env.ROOFTOP_OWNER_ACCOUNTS
  process.env.ROOFTOP_OWNER_ACCOUNTS = 'ada-id'
  const server = hosting()
  try {
    const live = async (who?: string) => fetch(`http://localhost:${server.port}/api/admin/live`, { headers: { host: FRONT, ...(who ? { authorization: `Bearer ${await pass(who, who)}` } : {}) } })
    expect((await live()).status).toBe(401)
    expect((await live('mat-id')).status).toBe(403)

    const ada = await device(server.port, 'ada-id', 'Ada')
    await ada.next('welcome')
    ada.send({ t: 'presence', status: 'invisible' })
    await ada.next('self', (m) => m.status === 'invisible')

    const res = await live('ada-id')
    expect(res.status).toBe(200)
    const { live: body } = (await res.json()) as { live: { totals: { users: number; voice: number }; users: Record<string, unknown>[] } }
    expect(body.totals).toMatchObject({ users: 1, voice: 0 })
    expect(body.users[0]).toMatchObject({ id: 'ada-id', name: 'Ada', status: 'invisible', guest: false })
    expect(Object.keys(body.users[0]!)).not.toContain('email')
    expect(Object.keys(body.users[0]!)).not.toContain('ip')
    ada.close()
  } finally {
    if (prevOwners === undefined) delete process.env.ROOFTOP_OWNER_ACCOUNTS
    else process.env.ROOFTOP_OWNER_ACCOUNTS = prevOwners
    await server.stop()
  }
})

test('sending a DM to an invisible or offline friend and silent quick-reply sockets never flip presence to online', async () => {
  const server = hosting(undefined, { presenceGraceMs: 5_000 })
  try {
    const [ada, mat] = await friends(server.port)
    // 1. Ada switches to invisible: Mat immediately sees Ada offline.
    ada.send({ t: 'presence', status: 'invisible' })
    await ada.next('self', (m) => m.status === 'invisible')
    const offSeen = await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.online === false)
    expect(offSeen.person.online).toBe(false)

    // Mat sends a DM to invisible Ada; Ada opens & marks read -> Mat must NEVER receive online:true.
    mat.inbox.length = 0
    mat.send({ t: 'say', to: 'ada-id', text: 'Salut invisible ?' })
    await ada.next('note', (m) => m.with === 'mat-id')
    ada.send({ t: 'open', with: 'mat-id' })
    await ada.next('notes', (m) => m.with === 'mat-id')
    await nap(80)
    expect(mat.inbox.some((m) => m.t === 'person' && m.person.id === 'ada-id' && m.person.online)).toBe(false)

    // 2. Offline user performs a background silent one-shot socket (e.g. notification quick-reply/mark-read):
    // must NEVER flip them online for friends or trigger presence grace.
    ada.send({ t: 'presence', status: 'online' })
    await ada.next('self', (m) => m.status === 'online')
    await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.online === true)
    ada.close()
    // Start a fresh server with graceMs: 0 for deterministic offline silent-hello test
    mat.close()
  } finally {
    await server.stop()
  }

  const server2 = hosting(undefined, { presenceGraceMs: 0 })
  try {
    const [ada, mat] = await friends(server2.port)
    ada.close()
    await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.online === false)
    mat.inbox.length = 0

    // Open a silent one-shot socket as offline Ada and mark a DM read
    const ws = new WebSocket(`ws://localhost:${server2.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true })
      ws.addEventListener('error', () => reject(new Error('ws open failed')), { once: true })
    })
    const gotWelcome = new Promise<void>((resolve) => {
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data)) as { t?: string }
        if (msg.t === 'welcome') resolve()
      })
    })
    ws.send(JSON.stringify({ t: 'hello', pass: await pass('ada-id', 'Ada'), silent: true }))
    await gotWelcome
    ws.send(JSON.stringify({ t: 'read', with: 'mat-id' }))
    await nap(60)
    expect(mat.inbox.some((m) => m.t === 'person' && m.person.id === 'ada-id' && m.person.online)).toBe(false)
    ws.close()
    await nap(60)
    expect(mat.inbox.some((m) => m.t === 'person' && m.person.id === 'ada-id' && m.person.online)).toBe(false)
    mat.close()
  } finally {
    await server2.stop()
  }
})
