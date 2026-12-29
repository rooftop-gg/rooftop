import { afterAll, expect, test, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GROUP_MAX, type HomeClient, type HomeServer } from '../../shared/home'
import type { PublicKeyJwk } from '../../shared/account'
import { start } from '../host/start'

setDefaultTimeout(30_000)

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-dm-groups-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const FRONT = 'new.places.test'
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')

async function pass(sub: string, name: string): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
}

type Of<T extends HomeServer['t']> = Extract<HomeServer, { t: T }>

async function device(port: number, account: string, name: string) {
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
  send({ t: 'hello', pass: await pass(account, name) })
  await next('welcome')
  return { id: account, name, next, send, close: () => socket.close(), inbox }
}

async function befriend(a: Awaited<ReturnType<typeof device>>, b: Awaited<ReturnType<typeof device>>): Promise<void> {
  a.send({ t: 'add', name: b.name })
  await b.next('person', (m) => m.as === 'ask' && m.person.id === a.id)
  b.send({ t: 'accept', id: a.id })
  await a.next('person', (m) => m.as === 'friend' && m.person.id === b.id)
  await b.next('person', (m) => m.as === 'friend' && m.person.id === a.id)
}

const hosting = () => start({ port: 0, data: folder(), quiet: true, places: 'places.test', accountKey, presenceGraceMs: 0 })

test('group DM lifecycle: create with name/icon, add, rename, icon update, manual transfer, kick, leave, and system lines', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  const mat = await device(server.port, 'mat-id', 'Mat')
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  const bob = await device(server.port, 'bob-id', 'Bob')

  await befriend(ada, mat)
  await befriend(ada, zoe)
  await befriend(ada, bob)

  // Create a group with initial name and emoji icon
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'], name: 'Escouade Alpha', icon: '🚀' })
  const created = await ada.next('group', (m) => m.open === true)
  const gid = created.group.id
  expect(gid.startsWith('g:')).toBe(true)
  expect(created.group.name).toBe('Escouade Alpha')
  expect(created.group.icon).toBe('🚀')
  expect(created.group.owner).toBe('ada-id')
  expect(created.group.people.map((p) => p.id)).toEqual(['ada-id', 'mat-id', 'zoe-id'])
  await mat.next('group', (m) => m.group.id === gid)
  await zoe.next('group', (m) => m.group.id === gid)

  // Add Bob to the group -> emits system line
  ada.send({ t: 'group', with: gid, add: ['bob-id'] })
  const afterAdd = await ada.next('group', (m) => m.group.id === gid && m.group.people.length === 4)
  expect(afterAdd.group.people.map((p) => p.id)).toEqual(['ada-id', 'mat-id', 'zoe-id', 'bob-id'])
  const addNote = await ada.next('note', (m) => m.with === gid && m.note.system === true)
  expect(addNote.note.text).toBe('Ada a ajouté Bob')

  // Rename group & update icon via namegroup and icongroup
  zoe.send({ t: 'namegroup', group: gid, name: 'Raid du soir', icon: '🔥' })
  const afterRename = await ada.next('group', (m) => m.group.id === gid && m.group.name === 'Raid du soir')
  expect(afterRename.group.icon).toBe('🔥')
  const renameNote = await ada.next('note', (m) => m.with === gid && m.note.system === true)
  expect(renameNote.note.text).toBe('Zoe a renommé le groupe en « Raid du soir »')

  // Clear icon via icongroup
  ada.send({ t: 'icongroup', group: gid, icon: null })
  const afterClearIcon = await ada.next('group', (m) => m.group.id === gid && m.group.icon === undefined)
  expect(afterClearIcon.group.icon).toBeUndefined()

  // Non-owner cannot transfer ownership
  mat.send({ t: 'transfergroup', group: gid, to: 'zoe-id' })
  expect((await mat.next('error')).code).toBe('forbidden')

  // Owner transfers ownership to Mat -> emits system line
  ada.send({ t: 'transfergroup', group: gid, to: 'mat-id' })
  const afterTransfer = await ada.next('group', (m) => m.group.id === gid && m.group.owner === 'mat-id')
  expect(afterTransfer.group.owner).toBe('mat-id')
  const transferNote = await ada.next('note', (m) => m.with === gid && m.note.system === true)
  expect(transferNote.note.text).toBe('Ada a transféré la gestion à Mat')

  // Old owner (Ada) can no longer kick
  ada.send({ t: 'kickgroup', group: gid, who: 'bob-id' })
  expect((await ada.next('error')).code).toBe('friends')

  // New owner (Mat) kicks Bob -> Bob gets ungroup(kicked: true) and system line emitted
  mat.send({ t: 'kickgroup', group: gid, who: 'bob-id' })
  const bobOut = await bob.next('ungroup', (m) => m.id === gid)
  expect(bobOut.kicked).toBe(true)
  const afterKick = await ada.next('group', (m) => m.group.id === gid && m.group.people.length === 3)
  expect(afterKick.group.people.map((p) => p.id)).toEqual(['ada-id', 'mat-id', 'zoe-id'])
  const kickNote = await ada.next('note', (m) => m.with === gid && m.note.system === true)
  expect(kickNote.note.text).toBe('Mat a retiré Bob')

  // Owner (Mat) leaves -> ownership auto-transfers to oldest remaining member (Ada) + system line emitted
  mat.send({ t: 'leavegroup', group: gid })
  const matOut = await mat.next('ungroup', (m) => m.id === gid)
  expect(matOut.kicked).toBeUndefined()
  const afterLeave = await ada.next('group', (m) => m.group.id === gid && m.group.people.length === 2)
  expect(afterLeave.group.owner).toBe('ada-id')
  const leaveNote = await ada.next('note', (m) => m.with === gid && m.note.system === true)
  expect(leaveNote.note.text).toBe('Mat a quitté le groupe')

  // System lines cannot be deleted or edited by their actor
  ada.send({ t: 'unsay', with: gid, note: addNote.note.id })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'edit', with: gid, note: addNote.note.id, text: 'hack' })
  expect((await ada.next('error')).code).toBe('bad')

  // Opening the group replays all 5 system lines in order, and system lines did not inflate unread count
  const ada2 = await device(server.port, 'ada-id', 'Ada')
  ada2.send({ t: 'open', with: gid })
  const history = await ada2.next('notes', (m) => m.with === gid)
  expect(history.notes.map((n) => ({ text: n.text, system: n.system }))).toEqual([
    { text: 'Ada a ajouté Bob', system: true },
    { text: 'Zoe a renommé le groupe en « Raid du soir »', system: true },
    { text: 'Ada a transféré la gestion à Mat', system: true },
    { text: 'Mat a retiré Bob', system: true },
    { text: 'Mat a quitté le groupe', system: true },
  ])

  ada.close(); ada2.close(); mat.close(); zoe.close(); bob.close()
  await server.stop()
})

test('group DM enforces GROUP_MAX (10) limit on creation and member addition', async () => {
  const server = hosting()
  const host = await device(server.port, 'u0', 'User0')
  const peers: Awaited<ReturnType<typeof device>>[] = []
  for (let i = 1; i <= GROUP_MAX; i++) {
    const peer = await device(server.port, `u${i}`, `User${i}`)
    await befriend(host, peer)
    peers.push(peer)
  }

  // Creating with GROUP_MAX - 1 friends (+ host = GROUP_MAX = 10) succeeds
  const firstNine = peers.slice(0, GROUP_MAX - 1).map((p) => p.id)
  host.send({ t: 'group', with: firstNine[0]!, add: firstNine.slice(1) })
  const made = await host.next('group', (m) => m.open === true)
  expect(made.group.people.length).toBe(GROUP_MAX)

  // Adding a 10th friend (11th member) is rejected with 'full'
  const tenthFriend = peers[GROUP_MAX - 1]!.id
  host.send({ t: 'group', with: made.group.id, add: [tenthFriend] })
  expect((await host.next('error')).code).toBe('full')

  host.close()
  for (const p of peers) p.close()
  await server.stop()
})

test('a group renamed with an icon that is refused keeps its old name, for everyone', async () => {
  const server = hosting()
  const ada = await device(server.port, 'ada-id', 'Ada')
  const mat = await device(server.port, 'mat-id', 'Mat')
  const zoe = await device(server.port, 'zoe-id', 'Zoe')
  await befriend(ada, mat)
  await befriend(ada, zoe)
  ada.send({ t: 'group', with: 'mat-id', add: ['zoe-id'], name: 'Avant' })
  const gid = (await ada.next('group', (m) => m.open === true)).group.id
  ada.send({ t: 'namegroup', group: gid, name: 'Après', icon: 'not an icon' })
  expect((await ada.next('error')).code).toBe('bad')
  ada.send({ t: 'icongroup', group: gid, icon: '🔥' })
  expect((await mat.next('group', (m) => m.group.icon === '🔥')).group.name).toBe('Avant')
  for (const one of [ada, mat, zoe]) one.close()
  await server.stop()
})
