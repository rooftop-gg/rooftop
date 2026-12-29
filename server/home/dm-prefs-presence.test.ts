import { afterAll, expect, test, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HomeClient, HomeServer } from '../../shared/home'
import type { PublicKeyJwk } from '../../shared/account'
import { start } from '../host/start'

setDefaultTimeout(30_000)

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-dmprefs-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const FRONT = 'new.places.test'
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
async function pass(sub: string, name: string, sid?: string): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, ...(sid ? { sid } : {}), exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
}

type Of<T extends HomeServer['t']> = Extract<HomeServer, { t: T }>
async function device(port: number, account: string, name = account, sid?: string) {
  const socket = new WebSocket(`ws://localhost:${port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  const inbox: HomeServer[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as HomeServer); wake?.() }
  await new Promise((resolve) => { socket.onopen = resolve })
  const send = (message: HomeClient): void => socket.send(JSON.stringify(message))
  const next = async <T extends HomeServer['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came, only ${JSON.stringify(inbox)}`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 20) })
    }
  }
  send({ t: 'hello', pass: await pass(account, name, sid) })
  return { next, send, close: () => socket.close(), inbox }
}

const nap = (ms = 80): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function makeFriends(port: number) {
  const ada = await device(port, 'ada-id', 'Ada')
  await ada.next('welcome')
  const mat = await device(port, 'mat-id', 'Mat')
  await mat.next('welcome')
  ada.send({ t: 'add', name: 'Mat' })
  await mat.next('person', (m) => m.as === 'ask')
  mat.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend')
  await mat.next('person', (m) => m.as === 'friend')
  return [ada, mat] as const
}

const ACCOUNTS = ['Ada', 'Mat', 'Zoe']
const accountNamed = async (name: string): Promise<string | null> =>
  ACCOUNTS.find((one) => one.toLowerCase() === name.toLowerCase()) ?? null

const hosting = (data = folder(), extra: Partial<Parameters<typeof start>[0]> = {}) =>
  start({ port: 0, data, quiet: true, places: 'places.test', accountKey, accountNamed, presenceGraceMs: 0, ...extra })

test('block/unblock persists in welcome.blocked and syncs live across all devices', async () => {
  const data = folder()
  const server = hosting(data)
  const [ada, mat] = await makeFriends(server.port)
  const adaPhone = await device(server.port, 'ada-id', 'Ada')
  const phoneWelcome = await adaPhone.next('welcome')
  expect(phoneWelcome.blocked).toEqual([])

  // Block Mat on Ada desktop -> both Ada devices receive updated blocked list, Mat is removed as friend.
  ada.send({ t: 'block', id: 'mat-id', on: true })
  const blkDesktop = await ada.next('blocked')
  const blkPhone = await adaPhone.next('blocked')
  expect(blkDesktop.blocked.map((p) => p.id)).toEqual(['mat-id'])
  expect(blkDesktop.blocked[0]?.name).toBe('Mat')
  expect(blkPhone.blocked.map((p) => p.id)).toEqual(['mat-id'])
  await mat.next('gone', (m) => m.id === 'ada-id')

  // Reconnecting restores blocked list in welcome.blocked.
  ada.close()
  const adaBack = await device(server.port, 'ada-id', 'Ada')
  const backWelcome = await adaBack.next('welcome')
  expect(backWelcome.blocked?.map((p) => p.id)).toEqual(['mat-id'])

  // Unblock Mat on one device -> syncs empty blocked list to all devices and persists.
  adaBack.send({ t: 'block', id: 'mat-id', on: false })
  expect((await adaBack.next('blocked')).blocked).toEqual([])
  expect((await adaPhone.next('blocked')).blocked).toEqual([])

  adaBack.close()
  adaPhone.close()
  mat.close()
  const adaCheck = await device(server.port, 'ada-id', 'Ada')
  expect((await adaCheck.next('welcome')).blocked).toEqual([])
  adaCheck.close()
  await server.stop()
})

test('DM prefs pin, hide + auto-unhide on message, and mute/snooze push suppression', async () => {
  const pushed: { token: string; key: string; title: string; body: string }[] = []
  const push = {
    async send(deviceInfo: { token: string }, note: { key: string; title: string; body: string }) {
      pushed.push({ token: deviceInfo.token, ...note })
      return { result: 'sent' as const }
    },
  }
  const server = hosting(folder(), { push })
  const [ada, mat] = await makeFriends(server.port)
  const adaPhone = await device(server.port, 'ada-id', 'Ada')
  await adaPhone.next('welcome')
  adaPhone.send({ t: 'device', token: 'ada-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'fr', text: true, sandbox: false })
  ada.send({ t: 'looking', on: false })
  adaPhone.send({ t: 'looking', on: false })
  await nap()

  // Pin DM -> synced to second device and persisted in welcome.dmPrefs.
  ada.send({ t: 'dm_pref', with: 'mat-id', pinned: true })
  expect((await ada.next('dm_pref')).pref).toEqual({ with: 'mat-id', pinned: true })
  expect((await adaPhone.next('dm_pref')).pref).toEqual({ with: 'mat-id', pinned: true })

  // Mute DM permanently -> push notifications for Mat's DM are suppressed.
  ada.send({ t: 'dm_pref', with: 'mat-id', muted: true })
  expect((await ada.next('dm_pref')).pref).toEqual({ with: 'mat-id', pinned: true, muted: true })
  await adaPhone.next('dm_pref')
  mat.send({ t: 'say', to: 'ada-id', text: 'Muted message' })
  await ada.next('note', (m) => m.note.text === 'Muted message')
  await nap(100)
  expect(pushed).toEqual([])

  // Timed mute (snooze) in the future also suppresses push notifications.
  const futureUntil = Date.now() + 60_000
  ada.send({ t: 'dm_pref', with: 'mat-id', muted: false })
  await ada.next('dm_pref')
  await adaPhone.next('dm_pref')
  ada.send({ t: 'dm_pref', with: 'mat-id', mutedUntil: futureUntil })
  const snoozed = await ada.next('dm_pref')
  expect(snoozed.pref.mutedUntil).toBe(futureUntil)
  await adaPhone.next('dm_pref')
  mat.send({ t: 'say', to: 'ada-id', text: 'Snoozed message' })
  await ada.next('note', (m) => m.note.text === 'Snoozed message')
  await nap(100)
  expect(pushed).toEqual([])

  // Unmute -> push notifications resume immediately.
  ada.send({ t: 'dm_pref', with: 'mat-id', muted: false, mutedUntil: null })
  await ada.next('dm_pref')
  await adaPhone.next('dm_pref')
  mat.send({ t: 'say', to: 'ada-id', text: 'Unmuted message' })
  await ada.next('note', (m) => m.note.text === 'Unmuted message')
  await nap(100)
  expect(pushed.length).toBe(1)
  expect(pushed[0]?.body).toBe('Unmuted message')

  // Hide (close) DM -> persisted in welcome, then automatically unhidden when a new message arrives!
  ada.send({ t: 'dm_pref', with: 'mat-id', hidden: true })
  expect((await ada.next('dm_pref')).pref).toEqual({ with: 'mat-id', hidden: true })
  await adaPhone.next('dm_pref')

  ada.close()
  const adaBack = await device(server.port, 'ada-id', 'Ada')
  const backWelcome = await adaBack.next('welcome')
  expect(backWelcome.dmPrefs).toEqual([{ with: 'mat-id', hidden: true }])

  mat.send({ t: 'say', to: 'ada-id', text: 'Bring it back!' })
  const unhiddenPref = await adaBack.next('dm_pref', (m) => m.pref.with === 'mat-id')
  expect(unhiddenPref.pref.hidden).toBeUndefined()
  await adaBack.next('note', (m) => m.note.text === 'Bring it back!')

  adaBack.close()
  adaPhone.close()
  mat.close()
  await server.stop()
})

test('invisible status persists across reconnect, hides online/where from friends, receives messages, and mood emoji/expiry auto-clears', async () => {
  const server = hosting(folder())
  const [ada, mat] = await makeFriends(server.port)

  // Set invisible status + mood with emoji and short expiry.
  const soon = Date.now() + 250
  ada.send({ t: 'presence', status: 'invisible', mood: 'Mode furtif', moodEmoji: '👻', moodUntil: soon })
  const selfInv = await ada.next('self', (m) => m.status === 'invisible')
  expect(selfInv).toMatchObject({ status: 'invisible', manual: 'invisible', mood: 'Mode furtif', moodEmoji: '👻', moodUntil: soon })

  // Mat sees Ada as offline (with no status, no mood, no where).
  const matSees = (await mat.next('person', (m) => m.person.id === 'ada-id' && !m.person.online)).person
  expect(matSees.online).toBe(false)
  expect(matSees.status).toBeUndefined()
  expect(matSees.where).toBeUndefined()
  expect(matSees.mood).toBeUndefined()

  // Ada still receives DMs normally while invisible.
  mat.send({ t: 'say', to: 'ada-id', text: 'Are you there?' })
  expect((await ada.next('note', (m) => m.note.text === 'Are you there?')).note.text).toBe('Are you there?')

  // Disconnect and reconnect Ada: invisible status persists across reconnect!
  ada.close()
  await nap(300) // also lets `soon` mood expiry pass!
  const adaBack = await device(server.port, 'ada-id', 'Ada')
  const backWelcome = await adaBack.next('welcome')
  expect(backWelcome.status).toBe('invisible')
  expect(backWelcome.manual).toBe('invisible')
  // Expired mood has been automatically cleared.
  expect(backWelcome.mood).toBeUndefined()
  expect(backWelcome.moodEmoji).toBeUndefined()
  expect(backWelcome.moodUntil).toBeUndefined()

  // Mat still sees Ada as offline on reconnect (no online flash).
  await nap(80)
  expect(mat.inbox.filter((m) => m.t === 'person' && m.person.id === 'ada-id' && m.person.online)).toEqual([])

  // Switching back to online makes Ada visible with a fresh emoji + mood.
  const later = Date.now() + 60_000
  adaBack.send({ t: 'presence', status: 'online', mood: 'De retour', moodEmoji: '🔥', moodUntil: later })
  const selfBack = await adaBack.next('self', (m) => m.status === 'online')
  expect(selfBack).toMatchObject({ status: 'online', manual: 'online', mood: 'De retour', moodEmoji: '🔥', moodUntil: later })
  const matSeesBack = (await mat.next('person', (m) => m.person.id === 'ada-id' && m.person.online)).person
  expect(matSeesBack).toMatchObject({ online: true, status: 'online', mood: 'De retour', moodEmoji: '🔥', moodUntil: later })

  adaBack.close()
  mat.close()
  await server.stop()
})

test('a connection gone before its pass was read, or that said two accounts, leaves nobody online', async () => {
  const server = hosting()
  const [ada, mat] = await makeFriends(server.port)
  ada.close()
  await mat.next('person', (m) => m.person.id === 'ada-id' && !m.person.online)
  const raw = async (...passes: string[]): Promise<WebSocket> => {
    const socket = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
    await new Promise((resolve) => { socket.onopen = resolve })
    for (const one of passes) socket.send(JSON.stringify({ t: 'hello', pass: one }))
    return socket
  }
  const online = async (): Promise<boolean | undefined> => {
    const look = await device(server.port, 'mat-id', 'Mat')
    const seen = (await look.next('welcome')).friends.find((one) => one.id === 'ada-id')?.online
    look.close()
    return seen
  }
  const hers = await pass('ada-id', 'Ada'), another = await pass('zoe-id', 'Zoe')
  for (let i = 0; i < 5; i++) (await raw(hers)).close()
  await nap(200)
  expect(await online()).toBe(false)
  const both = await raw(hers, another)
  await nap(200)
  both.close()
  await nap(200)
  expect(await online()).toBe(false)
  mat.close()
  await server.stop()
})

test('a mood that ended stays gone whatever is saved next, and a new one shows', async () => {
  const data = folder()
  const server = hosting(data)
  const [ada, mat] = await makeFriends(server.port)
  ada.send({ t: 'presence', mood: 'En réunion', moodEmoji: '📅', moodUntil: Date.now() + 200 })
  await mat.next('person', (m) => m.person.mood === 'En réunion')
  await nap(260)

  // Ended: a name saved does not bring it back, and the profile does not offer it any more.
  ada.send({ t: 'profile_save', profile: { id: 'default', name: 'Ada L' } })
  expect((await ada.next('profiles', (m) => m.profiles[0]?.name === 'Ada L')).profiles[0]?.mood).toBeUndefined()
  expect((await mat.next('person', (m) => m.person.displayName === 'Ada L')).person.mood).toBeUndefined()

  // Put on again from the profile page, the same words or others, it is seen, with no end any more.
  mat.inbox.length = 0
  ada.send({ t: 'profile_save', profile: { id: 'default', mood: 'En réunion' } })
  expect((await mat.next('person', (m) => m.person.mood === 'En réunion')).person.moodUntil).toBeUndefined()
  ada.send({ t: 'profile_save', profile: { id: 'default', mood: 'Disponible' } })
  expect((await mat.next('person', (m) => m.person.mood === 'Disponible')).person.moodEmoji).toBeUndefined()
  ada.close()
  mat.close()
  await server.stop()
})

test('a new name that someone had already asked for: the request shows at once, without coming back', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  await ada.next('welcome')
  const bob = await device(server.port, 'bob-id', 'Bob')
  await bob.next('welcome')
  // Zoe has an account and never opened the app: the request waits for that name.
  ada.send({ t: 'add', name: 'Zoe' })
  await ada.next('person', (m) => m.as === 'asked')
  bob.send({ t: 'hello', pass: await pass('bob-id', 'Zoe') })
  expect((await bob.next('person', (m) => m.as === 'ask')).person).toMatchObject({ id: 'ada-id', name: 'Ada', online: false })
  ada.close()
  bob.close()
  await server.stop()
})

test('welcome includes lastPreview for DMs, groups, wizz, and E2EE (zero plaintext), and read { unread: true } marks latest incoming unread', async () => {
  const data = folder()
  const server = hosting(data)
  const [ada, mat] = await makeFriends(server.port)
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  await zoe.next('welcome')
  ada.send({ t: 'add', name: 'Zoe' })
  await zoe.next('person', (m) => m.as === 'ask')
  zoe.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (m) => m.as === 'friend' && m.person.id === 'zoe-id')
  await zoe.next('person', (m) => m.as === 'friend' && m.person.id === 'ada-id')

  // 1. Plaintext DM + read { unread: true } even after self replied.
  mat.send({ t: 'say', to: 'ada-id', text: 'On lance ce soir ?\nVers 21h' })
  const matNote = (await ada.next('note', (m) => m.with === 'mat-id')).note
  ada.send({ t: 'say', to: 'mat-id', text: 'Chaud !' })
  await ada.next('note', (m) => m.with === 'mat-id' && m.note.from === 'ada-id')
  await mat.next('note', (m) => m.with === 'ada-id' && m.note.from === 'ada-id')

  // Ada marks Mat's conversation unread even though Ada sent the very last note.
  ada.send({ t: 'read', with: 'mat-id', unread: true })
  const markedUnread = await ada.next('read', (m) => m.with === 'mat-id')
  expect(markedUnread.unread).toBe(1)
  expect(markedUnread.upTo).toBe(matNote.id - 1)

  // Reconnecting welcome carries collapsed single-line lastPreview + unread=1.
  const adaCheck1 = await device(server.port, 'ada-id', 'Ada')
  const w1 = await adaCheck1.next('welcome')
  const matInW1 = w1.friends.find((f) => f.id === 'mat-id')
  expect(matInW1?.unread).toBe(1)
  expect(matInW1?.lastPreview).toMatchObject({
    from: 'ada-id',
    fromName: 'Ada',
    text: 'Chaud !',
    kind: 'text',
  })
  expect(matInW1?.lastAt).toBe(matInW1?.lastPreview?.at)
  adaCheck1.close()

  // Mark read clears unread back to 0.
  ada.send({ t: 'read', with: 'mat-id' })
  expect((await ada.next('read', (m) => m.with === 'mat-id')).unread).toBe(0)

  // 2. Group chat lastPreview carries author name & wizz kind.
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'], name: 'Escouade' })
  const grp = (await ada.next('group')).group
  await mat.next('group')
  await zoe.next('group')
  zoe.send({ t: 'say', to: grp.id, text: 'Salut la team' })
  await ada.next('note', (m) => m.with === grp.id)

  const adaCheck2 = await device(server.port, 'ada-id', 'Ada')
  const w2 = await adaCheck2.next('welcome')
  const grpInW2 = w2.groups?.find((g) => g.id === grp.id)
  expect(grpInW2?.lastPreview).toMatchObject({
    from: 'zoe-id',
    fromName: 'Zoe',
    text: 'Salut la team',
    kind: 'text',
  })
  adaCheck2.close()

  // 3. E2EE DM note: server sends kind='e2ee', empty text, and the wire envelope (zero plaintext).
  ada.send({
    t: 'e2ee',
    op: 'publish_device',
    deviceId: 'ada-dev-1',
    identityPub: 'A'.repeat(44),
    keyPackages: ['B'.repeat(64)],
  })
  await ada.next('e2ee', (m) => m.op === 'device_published')
  ada.send({ t: 'dm_e2ee', with: 'zoe-id', enabled: true })
  await ada.next('dm_e2ee', (m) => m.with === 'zoe-id' && m.enabled)
  const env = {
    v: 1 as const,
    suite: 'mls-xwing-dm-v1' as const,
    epoch: 1,
    sender_device: 'ada-dev-1',
    iv_b64: 'A'.repeat(16),
    ct_b64: 'B'.repeat(32),
    sig_b64: 'C'.repeat(88),
  }
  ada.send({ t: 'say', to: 'zoe-id', text: '', e2ee: env })
  await ada.next('note', (m) => m.with === 'zoe-id')
  await zoe.next('note', (m) => m.with === 'ada-id')

  const zoeCheck = await device(server.port, 'zoe-id', 'Zoe')
  const wz = await zoeCheck.next('welcome')
  const adaInWz = wz.friends.find((f) => f.id === 'ada-id')
  expect(adaInWz?.lastPreview).toMatchObject({
    from: 'ada-id',
    text: '',
    kind: 'e2ee',
    e2ee: env,
  })
  zoeCheck.close()

  // 4. Deleting the latest note refreshes unnoted.lastPreview to the previous note (or null when empty).
  ada.send({ t: 'say', to: 'mat-id', text: 'A supprimer' })
  const tempNote = (await ada.next('note', (m) => m.with === 'mat-id' && m.note.text === 'A supprimer')).note
  await mat.next('note', (m) => m.with === 'ada-id' && m.note.id === tempNote.id)
  ada.send({ t: 'unsay', with: 'mat-id', note: tempNote.id })
  const unnotedAda = await ada.next('unnoted', (m) => m.with === 'mat-id' && m.id === tempNote.id)
  expect(unnotedAda.lastPreview).toMatchObject({ text: 'Chaud !', from: 'ada-id', kind: 'text' })

  // 5. Presence updates (spread) omit lastPreview so E2EE/text previews are never re-broadcast on status changes.
  mat.send({ t: 'presence', status: 'away' })
  const presenceUpdate = await ada.next('person', (m) => m.person.id === 'mat-id')
  expect(presenceUpdate.person.lastPreview).toBeUndefined()

  // 6. Stale markUnread never shrinks unread > 1 down to 1.
  mat.send({ t: 'say', to: 'ada-id', text: 'msg 1' })
  await ada.next('note', (m) => m.with === 'mat-id' && m.note.text === 'msg 1')
  mat.send({ t: 'say', to: 'ada-id', text: 'msg 2' })
  await ada.next('note', (m) => m.with === 'mat-id' && m.note.text === 'msg 2')
  ada.send({ t: 'read', with: 'mat-id', unread: true })
  const keptTwo = await ada.next('read', (m) => m.with === 'mat-id')
  expect(keptTwo.unread).toBe(2)

  // 7. Oversized E2EE envelope (> 4 KB) is omitted from welcome lastPreview while keeping kind='e2ee'.
  const bigEnv = { ...env, ct_b64: 'B'.repeat(5000) }
  ada.send({ t: 'say', to: 'zoe-id', text: '', e2ee: bigEnv })
  await ada.next('note', (m) => m.with === 'zoe-id')
  await zoe.next('note', (m) => m.with === 'ada-id')
  const zoeBig = await device(server.port, 'zoe-id', 'Zoe')
  const wzBig = await zoeBig.next('welcome')
  const adaBig = wzBig.friends.find((f) => f.id === 'ada-id')
  expect(adaBig?.lastPreview).toMatchObject({ from: 'ada-id', text: '', kind: 'e2ee' })
  expect(adaBig?.lastPreview?.e2ee).toBeUndefined()
  zoeBig.close()

  ada.close()
  mat.close()
  zoe.close()
  await server.stop()
})
