// Spaces on the hub: many places, read from the index, counted live, closed when nobody is in.
import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spaceNotifyKey, type HomeClient, type HomeServer } from '../../shared/home'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'

setDefaultTimeout(30_000)
process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-spaces-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const passes = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
const { kty, crv, x: passX, y: passY } = await crypto.subtle.exportKey('jwk', passes.publicKey)
export const passKey = { kty: kty!, crv: crv!, x: passX!, y: passY! }
const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
/** A Rooftop account's pass, for an address. */
export async function pass(sub: string, name: string, aud: string): Promise<string> {
  const body = `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub, name, aud, exp: Date.now() / 1000 + 300 })}`
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, passes.privateKey, new TextEncoder().encode(body))
  return `${body}.${Buffer.from(signed).toString('base64url')}`
}

/** Someone at a place's door, on a host of places. */
async function person(port: number, host: string, name: string, extra: { account?: string; invite?: string; admin?: string; rejoin?: true } = {}) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const socket = new WebSocket(`ws://localhost:${port}/ws`, { headers: { host } })
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 50) })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce))
  send({ t: 'hello', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: Buffer.from(signed).toString('base64url'), name, ...(extra.account ? { account: extra.account } : {}), ...(extra.invite ? { invite: extra.invite } : {}), ...(extra.admin ? { admin: extra.admin } : {}), ...(extra.rejoin ? { rejoin: true as const } : {}) })
  return { socket, next, send }
}

/** One device on the front desk (home): what it is told of one's spaces. */
async function homeOf(port: number, account: string, device?: { kind: 'desktop' }) {
  const socket = new WebSocket(`ws://localhost:${port}/api/home`, { headers: { host: 'new.places.test' } } as unknown as string[])
  const inbox: HomeServer[] = []
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as HomeServer) }
  await new Promise((resolve) => { socket.onopen = resolve })
  const send = (message: HomeClient): void => socket.send(JSON.stringify(message))
  send({ t: 'hello', pass: await pass(account, account, 'new.places.test'), ...(device ? { device } : {}) })
  /** The list as last said, once it says what is wanted. */
  const spaces = async (wanted: (list: { slug: string; kind: string; name?: string; icon?: string; access?: string; owner?: boolean; unread?: number; mentions?: number }[]) => boolean): Promise<{ slug: string; kind: string; name?: string; icon?: string; access?: string; owner?: boolean; unread?: number; mentions?: number }[]> => {
    const end = Date.now() + 3000
    for (;;) {
      const last = [...inbox].reverse().find((message) => message.t === 'spaces' || message.t === 'welcome')
      const list = last?.t === 'spaces' ? last.list : last?.t === 'welcome' ? last.spaces ?? [] : null
      if (list && wanted(list)) return list
      if (Date.now() > end) throw new Error(`no such list: ${JSON.stringify(list)}`)
      await Bun.sleep(30)
    }
  }
  const activity = async (wanted: (msg: Extract<HomeServer, { t: 'space_activity' }>) => boolean): Promise<Extract<HomeServer, { t: 'space_activity' }>> => {
    const end = Date.now() + 3000
    for (;;) {
      const hit = inbox.find((m): m is Extract<HomeServer, { t: 'space_activity' }> => m.t === 'space_activity' && wanted(m))
      if (hit) return hit
      if (Date.now() > end) throw new Error(`no space_activity in ${JSON.stringify(inbox.map((m) => m.t))}`)
      await Bun.sleep(30)
    }
  }
  return { send, spaces, activity, inbox, close: () => socket.close() }
}

function hub(more: Parameters<typeof start>[0] = {}) {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey, ...more })
  const at = (host: string, path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`http://localhost:${server.port}${path}`, { ...init, headers: { host: `${host}:${server.port}`, ...(init.headers as Record<string, string> | undefined) } })
  const create = async (name: string, account = 'a-owner', access: 'public' | 'private' | 'link' = 'public', lang?: string): Promise<{ address: string; admin: string }> => {
    const answer = await at('new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await pass(account, 'Owner', 'new.places.test')}`, 'x-forwarded-for': `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, body: JSON.stringify({ name, access, ...(lang ? { lang } : {}) }) })
    return await answer.json() as { address: string; admin: string }
  }
  const directory = async (): Promise<{ slug: string; name?: string; icon?: string; voice: number; online: number }[]> => ((await (await at('new.places.test', '/api/places')).json()) as { places: { slug: string; name?: string; icon?: string; voice: number; online: number }[] }).places
  return { server, at, create, directory }
}

test('three people go into voice in a space: it comes first in the directory', async () => {
  const { server, create, directory, at } = hub()
  await create('Alpha')
  await create('Beta')
  const host = 'beta.places.test'
  const people = []
  for (const [i, who] of ['Ann', 'Bob', 'Cid'].entries()) {
    const one = await person(server.port, host, who, { account: await pass(`a-${i}`, who, host) })
    const welcome = await one.next('welcome')
    const lounge = welcome.channels.find((channel) => channel.kind === 'voice')!.id
    one.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
    await one.next('media')
    people.push(one)
  }
  const listed = await directory()
  expect(listed[0]).toMatchObject({ slug: 'beta', voice: 3, online: 3 })
  // The space says it too, for the apps' list of one's spaces.
  expect(await (await at(host, '/api/info')).json()).toMatchObject({ online: 3, voice: 3 })
  for (const one of people) one.socket.close()
  await server.stop()
})

test('a space nobody came to for a while closes, base and all, and opens again intact at the next visit', async () => {
  const { server, create, at } = hub({ spaceIdleMs: 400 })
  await create('Quiet')
  const host = 'quiet.places.test'
  const ann = await person(server.port, host, 'Ann', { account: await pass('a-1', 'Ann', host) })
  const welcome = await ann.next('welcome')
  const text = welcome.channels.find((channel) => channel.kind === 'text')!.id
  ann.send({ t: 'say', channel: text, text: 'still here' })
  await ann.next('message')
  // Someone in: it stays open, however long.
  await Bun.sleep(1300)
  expect(server.openSpaces()).toContain('quiet')
  ann.socket.close()
  const closed = Date.now()
  while (server.openSpaces().includes('quiet') && Date.now() - closed < 4000) await Bun.sleep(100)
  expect(server.openSpaces()).not.toContain('quiet')
  // The place everyone shares never closes.
  expect((await at('hub.places.test', '/api/info')).status).toBe(200)
  // Back: opened again, with what was said.
  const back = await person(server.port, host, 'Ann', { account: await pass('a-1', 'Ann', host) })
  const again = await back.next('welcome')
  expect(server.openSpaces()).toContain('quiet')
  back.send({ t: 'history', channel: text })
  const history = await back.next('history')
  expect(history.messages.map((message) => message.text)).toContain('still here')
  expect(again.members.map((member) => member.name)).toEqual(['Ann'])
  back.socket.close()
  await server.stop()
})

test('the numbers say how the machine holds: spaces open, files, memory, lateness, people in voice', async () => {
  const { server, create, at } = hub({ placesKey: 'the-key' })
  const read = async () => ((await (await at('new.places.test', '/api/numbers', { headers: { authorization: 'Bearer the-key' } })).json()) as { live: { files: number; heapMb: number; lagMs: number; online: number; rssMb: number; spacesKept: number; spacesOpen: number; voice: number } }).live
  const before = await read()
  expect(Object.keys(before).sort()).toEqual(['files', 'heapMb', 'lagMs', 'online', 'rssMb', 'spacesKept', 'spacesOpen', 'voice'])
  await create('Gamma')
  const host = 'gamma.places.test'
  const ann = await person(server.port, host, 'Ann', { account: await pass('a-1', 'Ann', host) })
  const lounge = (await ann.next('welcome')).channels.find((channel) => channel.kind === 'voice')!.id
  ann.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await ann.next('media')
  const after = await read()
  expect(after.spacesKept).toBe(before.spacesKept + 1)
  expect(after.spacesOpen).toBeGreaterThan(before.spacesOpen)
  expect(after.voice).toBe(1)
  expect(after.online).toBe(1)
  expect(after.files).toBeGreaterThan(0)
  expect(after.rssMb).toBeGreaterThan(0)
  ann.socket.close()
  await server.stop()
})

test('creating asks for an account, enforces the per-account server cap, reclaims slots on delete, and stops at the host\'s total', async () => {
  const { server, at, create } = hub({ placesMost: 7, placesPerAccount: 5 })
  // The place everyone shares counts as one of them.
  await at('hub.places.test', '/api/info')
  const none = await at('new.places.test', '/api/places', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Nobody' }) })
  expect(none.status).toBe(401)
  for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) expect((await create(name, 'a-same')).address).toContain(name.toLowerCase())
  // 6th server for the same account is blocked by per-account quota even though the host still has room.
  const sixthRes = await at('new.places.test', '/api/places', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await pass('a-same', 'Owner', 'new.places.test')}` },
    body: JSON.stringify({ name: 'Sixth' }),
  })
  expect(sixthRes.status).toBe(403)
  expect(await sixthRes.json()).toEqual({ error: 'limit', max: 5 })
  // Another user can still use the remaining host slot, and then the host cap applies.
  expect((await create('OtherOne', 'a-other')).address).toContain('otherone')
  expect(await create('OtherTwo', 'a-other')).toEqual({ error: 'full' } as never)
  // Deleting one of a-same's servers immediately frees both their quota slot and the host slot.
  const ownerWs = await person(server.port, 'one.places.test', 'Owner', { account: await pass('a-same', 'Owner', 'one.places.test') })
  await ownerWs.next('welcome')
  ownerWs.send({ t: 'server', remove: true })
  await ownerWs.next('refused')
  ownerWs.socket.close()
  expect((await create('Reclaimed', 'a-same')).address).toContain('reclaimed')
  await server.stop()
})

test('whoever creates a space leads it by their account, from any of their devices, with no key to keep', async () => {
  const { server, create, directory } = hub()
  await create('Den', 'a-lea', 'private')
  const host = 'den.places.test'
  // Private: not in the directory, and nobody else comes in without the link.
  expect((await directory()).map((one) => one.slug)).not.toContain('den')
  expect((await (await person(server.port, host, 'Ben', { account: await pass('a-ben', 'Ben', host) })).next('refused')).reason).toBe('invite')
  for (const device of ['desk', 'phone']) {
    const lea = await person(server.port, host, device, { account: await pass('a-lea', 'Lea', host) })
    const welcome = await lea.next('welcome')
    expect(welcome.members.find((member) => member.id === welcome.me)).toMatchObject({ name: 'Lea', admin: true })
    lea.socket.close()
  }
  await server.stop()
})

for (const [lang, words] of [['fr', { cats: ['Salons texte', 'Salons vocaux'], text: 'général', voice: 'Vocal général' }], ['en', { cats: ['Text channels', 'Voice channels'], text: 'general', voice: 'General voice' }]] as const) {
  test(`a new space starts with two categories and their channels, in its creator's language (${lang}), and the Rooftop hub gets none of them, only its Lobby`, async () => {
    const { server, create } = hub()
    await create('Seed', 'a-seed', 'private', lang)
    const host = 'seed.places.test'
    const owner = await person(server.port, host, 'desk', { account: await pass('a-seed', 'Seed', host) })
    const welcome = await owner.next('welcome')
    const cats = welcome.categories ?? []
    expect(cats.map((one) => one.name)).toEqual([...words.cats])
    const [textCat, voiceCat] = cats
    expect(welcome.channels.every((one) => one.textId === undefined)).toBe(true)
    expect(welcome.channels.map((one) => ({ name: one.name, kind: one.kind, categoryId: one.categoryId, owner: one.owner }))).toEqual([
      { name: words.text, kind: 'text', categoryId: textCat!.id, owner: undefined },
      { name: words.voice, kind: 'voice', categoryId: voiceCat!.id, owner: undefined },
    ])
    owner.socket.close()
    // The place everyone shares gets no first categories: its Lobby voice and standalone Lobby text, never paired.
    const hubbed = await person(server.port, 'hub.places.test', 'Ann', { account: await pass('a-ann', 'Ann', 'hub.places.test') })
    const hubWelcome = await hubbed.next('welcome')
    expect(hubWelcome.categories ?? []).toEqual([])
    const hubVoice = hubWelcome.channels.filter((one) => one.kind === 'voice')
    expect(hubVoice.map((one) => one.name)).toEqual(['Lobby'])
    expect(hubVoice[0]!.textId).toBeUndefined()
    expect(hubWelcome.channels.filter((one) => one.kind === 'text').map((one) => one.name)).toEqual(['Lobby'])
    hubbed.socket.close()
    await server.stop()
  })
}

test('two choices only: public is listed, private and an old « on a link » are not, and read private', async () => {
  const { server, create, at, directory } = hub()
  await create('Open', 'a-1', 'public')
  await create('Hidden', 'a-1', 'private')
  await create('Linked', 'a-1', 'link')
  expect(await (await at('linked.places.test', '/api/info')).json()).toMatchObject({ access: 'private' })
  expect(await (await at('hidden.places.test', '/api/info')).json()).toMatchObject({ access: 'private' })
  const listed = (await directory()).map((one) => one.slug)
  expect(listed).toContain('open')
  expect(listed).not.toContain('hidden')
  expect(listed).not.toContain('linked')
  await server.stop()
})

test('one\'s spaces, kept on the hub: the last where one talked first, a public one come into with them, leaving takes it off', async () => {
  const { server, create } = hub()
  const home = await homeOf(server.port, 'a-lea')
  await home.spaces((list) => list.length === 0)
  // Created: one's own.
  await create('Bravo', 'a-lea', 'private')
  await create('Alpha', 'a-lea', 'private')
  await home.spaces((list) => list.length === 2)
  const talk = async (slug: string) => {
    const host = `${slug}.places.test`
    const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
    const lounge = (await lea.next('welcome')).channels.find((channel) => channel.kind === 'voice')!.id
    lea.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
    await lea.next('media')
    return lea
  }
  // Talked in Bravo, then Alpha: Alpha, Bravo.
  ;(await talk('bravo')).socket.close()
  ;(await talk('alpha')).socket.close()
  expect((await home.spaces((list) => list[0]?.slug === 'alpha')).map((one) => one.slug)).toEqual(['alpha', 'bravo'])
  // Someone else's public space where she talked last: hers like the others, and first.
  await create('Open Mic', 'a-ben', 'public')
  const there = await talk('open-mic')
  expect(await home.spaces((list) => list.length === 3 && list[0]?.slug === 'open-mic')).toMatchObject([{ slug: 'open-mic', kind: 'mine' }, { slug: 'alpha', kind: 'mine' }, { slug: 'bravo', kind: 'mine' }])
  // She leaves it: off the list.
  const left = await fetch(`http://localhost:${server.port}/api/leave`, { method: 'POST', headers: { host: 'open-mic.places.test' }, body: await pass('a-lea', 'Lea', 'open-mic.places.test') })
  expect(left.status).toBe(204)
  expect((await home.spaces((list) => list.length === 2)).map((one) => one.slug)).toEqual(['alpha', 'bravo'])
  // Dropped by hand, from any device.
  home.send({ t: 'space_drop', slug: 'bravo' })
  expect((await home.spaces((list) => list.length === 1)).map((one) => one.slug)).toEqual(['alpha'])
  there.socket.close()
  home.close()
  await server.stop()
})

/** Lea and her phone, and Ben's public server: what her phone is told of it, and what her list says. */
async function phoneAndPublic(run: (with_: {
  at: ReturnType<typeof hub>['at']
  home: Awaited<ReturnType<typeof homeOf>>
  host: string
  dir: string
  ben: Awaited<ReturnType<typeof person>>
  /** Lea's computer, open too. */
  desk: () => Promise<Awaited<ReturnType<typeof homeOf>>>
  /** Lea comes in, and goes: her member id there. */
  visit: () => Promise<string>
  heard: (word: string) => Promise<string[]>
  told: string[]
  db: <T>(use: (db: Database) => T) => T
}) => Promise<void>, more: Parameters<typeof hub>[0] = {}): Promise<void> {
  const told: string[] = []
  const dir = folder()
  const one = hub({ ...more, data: dir, presenceGraceMs: 0, push: { send: async (_device, words) => { told.push(words.body); return { result: 'sent' as const } } } })
  const open: { close: () => void }[] = []
  try {
    const home = await homeOf(one.server.port, 'a-lea')
    open.push(home)
    await home.spaces(() => true)
    home.send({ t: 'device', token: 'lea-phone', platform: 'android', key: Buffer.alloc(32, 7).toString('base64'), lang: 'en', text: true, sandbox: false })
    home.send({ t: 'looking', on: false })
    await one.create('Open Mic', 'a-ben', 'public')
    const host = 'open-mic.places.test'
    const enter = async (account: string, name: string) => {
      const who = await person(one.server.port, host, name, { account: await pass(account, name, host) })
      open.push(who.socket)
      return { who, welcome: await who.next('welcome') }
    }
    const { who: ben, welcome } = await enter('a-ben', 'Ben')
    const text = welcome.channels.find((channel) => channel.kind === 'text')!.id
    const visit = async (): Promise<string> => {
      const { who, welcome } = await enter('a-lea', 'Lea')
      who.socket.close()
      return welcome.me
    }
    /** Ben says it: what reached her phone. */
    const heard = async (word: string): Promise<string[]> => {
      ben.send({ t: 'say', channel: text, text: word })
      await ben.next('message', (m) => m.message.text === word)
      await Bun.sleep(150)
      return told.filter((line) => line === word)
    }
    const db = <T>(use: (db: Database) => T): T => {
      const kept = new Database(join(dir, 'home', 'home.db'), { readwrite: true })
      try { return use(kept) } finally { kept.close() }
    }
    const desk = async () => {
      const it = await homeOf(one.server.port, 'a-lea', { kind: 'desktop' })
      open.push(it)
      await it.spaces(() => true)
      return it
    }
    await run({ at: one.at, desk, home, host, dir, ben, visit, heard, told, db })
  } finally {
    for (const it of open) it.close()
    await one.server.stop()
  }
}
const DAY = 24 * 3600 * 1000

test('a public server one joins is on one\'s list, which is where it is left from, and then it rings no more', () => phoneAndPublic(async ({ at, home, host, visit, heard }) => {
  await visit()
  expect(await home.spaces((list) => list.length === 1)).toMatchObject([{ slug: 'open-mic', kind: 'mine' }])
  expect(await heard('hello')).toEqual(['hello'])
  expect(await heard('@Lea hello')).toEqual(['@Lea hello'])
  expect((await at(host, '/api/leave', { method: 'POST', body: await pass('a-lea', 'Lea', host) })).status).toBe(204)
  await home.spaces((list) => list.length === 0)
  expect(await heard('gone')).toEqual([])
  expect(await heard('@Lea gone')).toEqual([])
  await home.spaces((list) => list.length === 0)
}))

for (const [what, word] of [['a message', 'still there'], ['a tag', '@Lea still there']] as const) {
  test(`${what} from a server off one's list still rings, and puts it back on the list, counted once`, () => phoneAndPublic(async ({ home, visit, heard }) => {
    await visit()
    // « Remove from list », as the apps installed before say it: one is still a member.
    home.send({ t: 'space_drop', slug: 'open-mic' })
    await home.spaces((list) => list.length === 0)
    expect(await heard(word)).toEqual([word])
    expect(await home.spaces((list) => list[0]?.unread === 1 || home.inbox.some((m) => m.t === 'space_activity'))).toMatchObject([{ slug: 'open-mic', kind: 'mine' }])
    const activity = await home.activity((m) => m.slug === 'open-mic')
    expect(activity).toMatchObject({ unread: 1, mentions: word.startsWith('@') ? 1 : 0 })
    // Already there: the next ones write and say no list again.
    const lists = home.inbox.filter((m) => m.t === 'spaces').length
    await heard(`${word} again`)
    expect(home.inbox.filter((m) => m.t === 'spaces').length).toBe(lists)
  }))
}

test('with the app closed, the phone alone is enough to put the server on the list, with its count', () => phoneAndPublic(async ({ home, visit, heard, db }) => {
  await visit()
  home.send({ t: 'space_drop', slug: 'open-mic' })
  await home.spaces((list) => list.length === 0)
  home.close()
  await Bun.sleep(100)
  expect(await heard('@Lea knock')).toEqual(['@Lea knock'])
  expect(db((it) => it.query("SELECT kind, unread, mentions FROM spaces WHERE account = 'a-lea' AND slug = 'open-mic'").get())).toEqual({ kind: 'mine', unread: 1, mentions: 1 })
}))

test('a Récent of 31 days ago is on the list again as soon as one comes back, or is notified', () => phoneAndPublic(async ({ home, visit, heard, db }) => {
  await visit()
  const old = (): unknown => db((it) => it.run("UPDATE spaces SET kind = 'recent', talked = ? WHERE account = 'a-lea' AND slug = 'open-mic'", [Date.now() - 31 * DAY]))
  const mine = (list: { slug: string; kind: string }[]): boolean => list.some((one) => one.slug === 'open-mic' && one.kind === 'mine')
  for (const again of [visit, () => heard('any news?')]) {
    old()
    home.inbox.length = 0
    await again()
    await home.spaces(mine)
  }
}))

test('an event one is invited to puts its server on the list too', () => phoneAndPublic(async ({ home, ben, visit, told }) => {
  const lea = await visit()
  home.send({ t: 'space_drop', slug: 'open-mic' })
  await home.spaces((list) => list.length === 0)
  ben.send({ t: 'event_create', title: 'Jam', startAt: Date.now() + 2 * 3600_000, locationKind: 'external', location: 'The bar', invitedMemberIds: [lea] })
  await home.spaces((list) => list.length === 1)
  await Bun.sleep(100)
  expect(told.some((line) => line.includes('Jam'))).toBe(true)
}))

test('an event of a server with voice rooms only, held for the phone, does not ring once one has left, nor puts it back', () => phoneAndPublic(async ({ at, desk, home, host, dir, ben, visit, told }) => {
  const lea = await visit()
  await home.spaces((list) => list.length === 1)
  // No text room to tell it in.
  const place = new Database(join(dir, 'places', 'open-mic', 'rooftop.db'), { readwrite: true })
  place.run("DELETE FROM channels WHERE kind = 'text'")
  place.close()
  const invite = (title: string): void => ben.send({ t: 'event_create', title, startAt: Date.now() + 2 * 3600_000, locationKind: 'external', location: 'The bar', invitedMemberIds: [lea] })
  // At her computer, the phone waits, then rings.
  const computer = await desk()
  computer.send({ t: 'desk', state: 'active', ago: 0 })
  await Bun.sleep(50)
  invite('Jam')
  await Bun.sleep(150)
  expect(told.some((line) => line.includes('Jam'))).toBe(false)
  await Bun.sleep(600)
  expect(told.some((line) => line.includes('Jam'))).toBe(true)
  // The same, left meanwhile.
  computer.send({ t: 'desk', state: 'active', ago: 0 })
  await Bun.sleep(50)
  invite('Encore')
  await Bun.sleep(150)
  expect((await at(host, '/api/leave', { method: 'POST', body: await pass('a-lea', 'Lea', host) })).status).toBe(204)
  await Bun.sleep(700)
  expect(told.some((line) => line.includes('Encore'))).toBe(false)
  await home.spaces((list) => list.length === 0)
}, { deskHold: { locked: 100, idle: 500 } }))

for (const op of ['ban', 'remove'] as const) {
  test(`after a ${op}, a server never comes back on the list, and leaving takes it off without undoing the ${op}`, () => phoneAndPublic(async ({ at, home, host, dir, ben, visit, heard }) => {
    const lea = await visit()
    await home.spaces((list) => list.length === 1)
    ben.send({ t: 'moderate', op, member: lea })
    await ben.next('member', (m) => m.member.id === lea && !!(m.member.banned || m.member.left))
    const standing = (): unknown => {
      const place = new Database(join(dir, 'places', 'open-mic', 'rooftop.db'), { readwrite: true })
      try { return place.query('SELECT banned, "left" FROM members WHERE id = ?').get(lea) } finally { place.close() }
    }
    const before = standing()
    const leave = async (account: string, name: string) => at(host, '/api/leave', { method: 'POST', body: await pass(account, name, host) })
    const left = await leave('a-lea', 'Lea')
    expect([left.status, await left.text()]).toEqual([204, ''])
    await home.spaces((list) => list.length === 0)
    expect(standing()).toEqual(before)
    // Neither a line, a tag nor an event puts it back.
    ben.send({ t: 'event_create', title: 'Jam', startAt: Date.now() + 2 * 3600_000, locationKind: 'external', location: 'The bar', invitedMemberIds: [lea] })
    expect(await heard('gone')).toEqual([])
    expect(await heard('@Lea gone')).toEqual([])
    await home.spaces((list) => list.length === 0)
    // Someone who never came gets the same answer; whoever runs it is still refused.
    expect((await leave('a-tom', 'Tom')).status).toBe(204)
    expect((await leave('a-ben', 'Ben')).status).toBe(403)
  }))
}

test('who is not notified gets nothing on the list: a muted server, no phone and no app open', () => phoneAndPublic(async ({ home, visit, heard, db }) => {
  await visit()
  home.send({ t: 'roompref', room: spaceNotifyKey('open-mic'), notify: 'muted' })
  home.send({ t: 'space_drop', slug: 'open-mic' })
  await home.spaces((list) => list.length === 0)
  expect(await heard('@Lea muted')).toEqual([])
  expect(await heard('muted')).toEqual([])
  await home.spaces((list) => list.length === 0)
  home.send({ t: 'roompref', room: spaceNotifyKey('open-mic'), notify: 'all' })
  await Bun.sleep(50)
  home.close()
  await Bun.sleep(100)
  db((it) => it.run("DELETE FROM devices WHERE account = 'a-lea'"))
  await heard('@Lea nobody')
  await heard('nobody')
  expect(db((it) => it.query("SELECT 1 FROM spaces WHERE account = 'a-lea' AND slug = 'open-mic'").get())).toBeNull()
}))

test('standalone text channel syncs exact unread across reconnect, close, read, and space_read', async () => {
  const { server, create } = hub({ legacyRoomKeys: true })
  const leaHome = await homeOf(server.port, 'a-lea')
  await create('Team', 'a-lea', 'private')
  const host = 'team.places.test'
  const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  const leaWelcome = await lea.next('welcome')
  const key = leaWelcome.invite
  // Create standalone text-only channels (no matching voice room)
  lea.send({ t: 'channel', op: 'create', name: 'updates', kind: 'text' })
  const chMsg = await lea.next('channels')
  const updates = chMsg.channels.find((c) => c.kind === 'text' && c.name === 'updates')
  expect(updates).toBeDefined()
  expect(chMsg.channels.some((c) => c.kind === 'voice' && c.name === 'updates')).toBe(false)
  lea.send({ t: 'channel', op: 'create', name: 'random', kind: 'text' })
  const chMsgR = await lea.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'random'))
  const random = chMsgR.channels.find((c) => c.kind === 'text' && c.name === 'random')!
  // Private standalone text channel refuses non-keyed non-owner
  lea.send({ t: 'channel', op: 'create', name: 'secret', kind: 'text', closed: true })
  const chMsg2 = await lea.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'secret'))
  const secret = chMsg2.channels.find((c) => c.kind === 'text' && c.name === 'secret')!
  // Ben joins via invite
  const ben = await person(server.port, host, 'Ben', { account: await pass('a-ben', 'Ben', host), ...(key ? { invite: key } : {}) })
  await ben.next('welcome')
  ben.send({ t: 'say', channel: secret.id, text: 'sneak' })
  const err = await ben.next('error')
  expect(err.code).toBe('private_room')
  // While Lea is connected to this space, messages and mentions must not bump away-space badges
  ben.send({ t: 'say', channel: updates!.id, text: 'while present @Lea' })
  const presentMsg = await lea.next('message')
  await Bun.sleep(80)
  expect(leaHome.inbox.some((m) => m.t === 'space_activity')).toBe(false)
  lea.send({ t: 'read', channel: updates!.id, upTo: presentMsg.message.id })
  await lea.next('read')
  // Once Lea leaves this space's socket, away messages and mentions emit space_activity and persist
  lea.socket.close()
  await Bun.sleep(100)
  ben.send({ t: 'say', channel: updates!.id, text: 'hello team' })
  const act1 = await leaHome.activity((m) => m.slug === 'team' && m.unread === 1)
  expect(act1.roomId).toBe(updates!.id)
  expect(act1.mentions).toBe(0)
  ben.send({ t: 'say', channel: updates!.id, text: 'ping @Lea' })
  const act2 = await leaHome.activity((m) => m.slug === 'team' && m.mentions === 1)
  expect(act2.unread).toBe(2)
  ben.send({ t: 'say', channel: random.id, text: 'in random' })
  await leaHome.activity((m) => m.slug === 'team' && m.unread === 3)
  // Persisted unread/mention counters survive on a fresh home session
  const leaHome2 = await homeOf(server.port, 'a-lea')
  const stillUnread = await leaHome2.spaces((list) => list.some((s) => s.slug === 'team' && s.unread === 3 && s.mentions === 1))
  expect(stillUnread.find((s) => s.slug === 'team')).toMatchObject({ unread: 3, mentions: 1 })
  // Reconnecting to the space preserves unread counters until channels are actually read
  const leaBack = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  await leaBack.next('welcome')
  await leaBack.next('reads')
  await Bun.sleep(80)
  const leaHome3 = await homeOf(server.port, 'a-lea')
  const afterJoin = await leaHome3.spaces((list) => list.some((s) => s.slug === 'team' && s.unread === 3 && s.mentions === 1))
  expect(afterJoin.find((s) => s.slug === 'team')).toMatchObject({ unread: 3, mentions: 1 })
  // Reading only updates leaves random's unread intact
  leaBack.send({ t: 'read', channel: updates!.id, upTo: Number.MAX_SAFE_INTEGER })
  await leaBack.next('read')
  const partial = await leaHome.spaces((list) => list.some((s) => s.slug === 'team' && s.unread === 1 && !s.mentions))
  expect(partial.find((s) => s.slug === 'team')?.unread).toBe(1)
  // Leaving the space syncs unread messages received while connected
  ben.send({ t: 'say', channel: random.id, text: 'while connected' })
  await leaBack.next('message', (m) => m.message.channel === random.id)
  leaBack.socket.close()
  const afterClose = await leaHome.spaces((list) => list.some((s) => s.slug === 'team' && s.unread === 2 && !s.mentions))
  expect(afterClose.find((s) => s.slug === 'team')?.unread).toBe(2)
  // space_read clears an inactive space and advances channel read cursors on disk
  leaHome.send({ t: 'space_read', slug: 'team' })
  const cleared = await leaHome.spaces((list) => list.some((s) => s.slug === 'team' && !s.unread && !s.mentions))
  expect(cleared.find((s) => s.slug === 'team')?.unread).toBeUndefined()
  const leaCheck = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  await leaCheck.next('welcome')
  const checkReads = await leaCheck.next('reads')
  expect(checkReads.reads.find((r) => r.channel === random.id)?.unread).toBe(0)
  leaCheck.socket.close()
  ben.socket.close()
  leaHome3.close()
  leaHome2.close()
  leaHome.close()
  await server.stop()
})

test('public hub mentions-default channel still bumps away-space unread badge', async () => {
  const { server } = hub()
  const leaHome = await homeOf(server.port, 'a-lea')
  const host = 'hub.places.test'
  const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  const welcome = await lea.next('welcome')
  const textCh = welcome.channels.find((c) => c.kind === 'text' && !c.ephemeral)!
  expect(textCh).toBeDefined()
  await lea.next('reads')
  lea.socket.close()
  await Bun.sleep(100)
  const ben = await person(server.port, host, 'Ben', { account: await pass('a-ben', 'Ben', host) })
  await ben.next('welcome')
  ben.send({ t: 'say', channel: textCh.id, text: 'hello hub' })
  const act = await leaHome.activity((m) => m.slug === 'hub' && m.unread === 1)
  expect(act.mentions).toBe(0)
  // Second message in a mentions-only channel must not emit duplicate space_activity pushes (binary latch 0 -> 1)
  const countBefore = leaHome.inbox.filter((m) => m.t === 'space_activity' && m.slug === 'hub').length
  ben.send({ t: 'say', channel: textCh.id, text: 'hello hub 2' })
  await Bun.sleep(100)
  expect(leaHome.inbox.filter((m) => m.t === 'space_activity' && m.slug === 'hub').length).toBe(countBefore)
  ben.socket.close()
  leaHome.close()
  await server.stop()
})

test('global front-desk presence keeps members online across spaces without opening each space', async () => {
  const { server, create } = hub({ presenceGraceMs: 0 })
  await create('Guild', 'a-lea', 'private')
  const host = 'guild.places.test'
  const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  const key = (await lea.next('welcome')).invite
  const ben = await person(server.port, host, 'Ben', { account: await pass('a-ben', 'Ben', host), ...(key ? { invite: key } : {}) })
  await ben.next('welcome')
  const nextLea = async () => {
    for (;;) {
      const msg = await ben.next('member')
      if (msg.member.name === 'Lea') return msg.member
    }
  }
  // Lea closes her Guild socket while keeping no home socket -> offline in Guild
  lea.socket.close()
  expect((await nextLea()).online).toBe(false)
  // Lea opens only her global home socket (e.g. on Home or Hub) -> immediately online in Guild
  const leaHome = await homeOf(server.port, 'a-lea')
  expect((await nextLea()).online).toBe(true)
  // Lea also joins Guild then closes Guild while staying on home -> stays online
  const leaGuild = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  await leaGuild.next('welcome')
  expect((await nextLea()).online).toBe(true)
  leaGuild.socket.close()
  expect((await nextLea()).online).toBe(true)
  // Lea closes her last home socket -> immediately offline in Guild
  leaHome.close()
  expect((await nextLea()).online).toBe(false)
  ben.socket.close()
  await server.stop()
})

test('the status chosen on the account (away, busy) shows on its member in every space, live', async () => {
  const { server, create } = hub({ presenceGraceMs: 0 })
  await create('Guild', 'a-lea', 'private')
  const host = 'guild.places.test'
  const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  const key = (await lea.next('welcome')).invite
  const ben = await person(server.port, host, 'Ben', { account: await pass('a-ben', 'Ben', host), ...(key ? { invite: key } : {}) })
  await ben.next('welcome')
  const leaHome = await homeOf(server.port, 'a-lea')
  await leaHome.spaces(() => true)
  const nextLea = async () => {
    for (;;) {
      const msg = await ben.next('member')
      if (msg.member.name === 'Lea') return msg.member
    }
  }
  // Busy, though her Guild socket is open: Ben sees it at once.
  leaHome.send({ t: 'presence', status: 'busy' })
  expect((await nextLea()).status).toBe('busy')
  leaHome.send({ t: 'presence', status: 'away' })
  expect((await nextLea()).status).toBe('away')
  // Back to simply online: no status any more.
  leaHome.send({ t: 'presence', status: 'online' })
  const back = await nextLea()
  expect(back.online).toBe(true)
  expect(back.status).toBeUndefined()
  // Invisible: hidden in server too (online=false, no status), never leaks a green dot while browsing a server.
  leaHome.send({ t: 'presence', status: 'busy' })
  expect((await nextLea()).status).toBe('busy')
  leaHome.send({ t: 'presence', status: 'invisible' })
  const invFromBusy = await nextLea()
  expect(invFromBusy.online).toBe(false)
  expect(invFromBusy.status).toBeUndefined()
  // Back to online directly from invisible (while Guild socket stays open): online flips true immediately.
  leaHome.send({ t: 'presence', status: 'online' })
  const backFromInv = await nextLea()
  expect(backFromInv.online).toBe(true)
  expect(backFromInv.status).toBeUndefined()
  // Direct online -> invisible transition (no busy/away step): online flips false immediately and mood stays hidden.
  leaHome.send({ t: 'presence', status: 'invisible', mood: 'Stealth mode' })
  const invFromOnline = await nextLea()
  expect(invFromOnline.online).toBe(false)
  expect(invFromOnline.status).toBeUndefined()
  expect(invFromOnline.mood).toBeUndefined()
  lea.socket.close()
  ben.socket.close()
  leaHome.close()
  await server.stop()
})

test('invisible account stays offline in server welcome and online count even when reconnecting to a server first', async () => {
  const { server, create } = hub({ presenceGraceMs: 0 })
  await create('Guild', 'a-lea', 'private')
  const host = 'guild.places.test'
  const leaHome = await homeOf(server.port, 'a-lea')
  await leaHome.spaces(() => true)
  leaHome.send({ t: 'presence', status: 'invisible', mood: 'Hidden' })
  const end = Date.now() + 3000
  while (!leaHome.inbox.some((m) => m.t === 'self' && m.status === 'invisible')) {
    if (Date.now() > end) throw new Error('Lea never got self invisible confirmation')
    await Bun.sleep(20)
  }
  leaHome.close()

  // Lea connects to Guild while persisted invisible (even with no open Home socket).
  const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  const leaWelcome = await lea.next('welcome')
  const ben = await person(server.port, host, 'Ben', {
    account: await pass('a-ben', 'Ben', host),
    ...(leaWelcome.invite ? { invite: leaWelcome.invite } : {}),
  })
  const benWelcome = await ben.next('welcome')
  const leaSeen = benWelcome.members.find((m) => m.name === 'Lea')
  expect(leaSeen?.online).toBe(false)
  expect(leaSeen?.status).toBeUndefined()
  expect(leaSeen?.mood).toBeUndefined()
  // Online count excludes invisible Lea (only Ben counts as visible online).
  expect(benWelcome.info.online).toBe(1)

  lea.socket.close()
  ben.socket.close()
  await server.stop()
})

test('server icon, name, and access changes push live spaces to absent members and expose icon in directory', async () => {
  const { server, create, at, directory } = hub()
  await create('Guild', 'a-lea', 'private')
  const host = 'guild.places.test'
  const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  const leaWelcome = await lea.next('welcome')
  const invite = leaWelcome.invite!
  const benHome = await homeOf(server.port, 'a-ben')
  const benGuild = await person(server.port, host, 'Ben', { account: await pass('a-ben', 'Ben', host), invite })
  await benGuild.next('welcome')
  await benHome.spaces((list) => list.some((s) => s.slug === 'guild'))
  // Ben leaves the Guild socket while staying connected on home (e.g. viewing another server).
  benGuild.socket.close()

  // Lea uploads a valid 1x1 PNG and updates icon, name, and access.
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2c8AAAAASUVORK5CYII=', 'base64')
  const up = await at(host, '/api/files?w=1&h=1', {
    method: 'POST',
    headers: { authorization: `Bearer ${leaWelcome.upload}`, 'content-type': 'image/png' },
    body: tinyPng,
  })
  expect(up.status).toBe(200)
  const { id: fid } = await up.json() as { id: string }

  lea.send({ t: 'server', icon: fid, name: 'Guild Prime', access: 'public' })
  const updated = await benHome.spaces((list) => {
    const g = list.find((s) => s.slug === 'guild')
    return g?.icon === fid && g?.name === 'Guild Prime' && g?.access === 'public'
  })
  expect(updated.find((s) => s.slug === 'guild')?.icon).toBe(fid)

  const dir = await directory()
  expect(dir.find((p) => p.slug === 'guild')?.icon).toBe(fid)

  // About-only change must not broadcast a redundant spaces list.
  const beforeCount = benHome.inbox.filter((m) => m.t === 'spaces').length
  lea.send({ t: 'server', about: 'Late night raids' })
  await lea.next('info', (m) => m.info.about === 'Late night raids')
  await Bun.sleep(100)
  expect(benHome.inbox.filter((m) => m.t === 'spaces').length).toBe(beforeCount)

  // Removing the icon broadcasts the cleared icon to Ben immediately.
  lea.send({ t: 'server', icon: null })
  await benHome.spaces((list) => {
    const g = list.find((s) => s.slug === 'guild')
    return !!g && !g.icon
  })

  benHome.close()
  lea.socket.close()
  await server.stop()
})

test('server owner can transfer ownership to a member with an account, updating roles, card, spaces list, and leave permissions', async () => {
  const { server, at, create } = hub()
  const created = await create('Citadel', 'a-lea', 'private')
  const host = 'citadel.places.test'
  const leaHome = await homeOf(server.port, 'a-lea')
  const benHome = await homeOf(server.port, 'a-ben')

  const lea = await person(server.port, host, 'Lea', { account: await pass('a-lea', 'Lea', host) })
  const leaW = await lea.next('welcome')
  const ben = await person(server.port, host, 'Ben', { account: await pass('a-ben', 'Ben', host), invite: leaW.invite })
  const benW = await ben.next('welcome')
  // Unauthenticated guests are refused at the door even with a valid invite link.
  const guest = await person(server.port, host, 'Guest', { invite: leaW.invite })
  expect((await guest.next('refused')).reason).toBe('identity')
  guest.socket.close()

  // Non-owner cannot transfer ownership.
  ben.send({ t: 'moderate', op: 'transfer', member: benW.me })
  expect((await ben.next('error')).code).toBe('forbidden')
  // Owner cannot transfer to self.
  lea.send({ t: 'moderate', op: 'transfer', member: leaW.me })
  expect((await lea.next('error')).code).toBe('forbidden')

  // Owner transfers ownership to Ben.
  lea.send({ t: 'moderate', op: 'transfer', member: benW.me })
  const leaUpdated = await lea.next('member', (m) => m.member.id === leaW.me && !m.member.admin)
  const benUpdated = await ben.next('member', (m) => m.member.id === benW.me && m.member.admin)
  expect(leaUpdated.member.admin).toBe(false)
  expect(leaUpdated.member.roleIds).toContain('admin')
  expect(leaUpdated.member.roleIds).not.toContain('owner')
  expect(benUpdated.member.admin).toBe(true)
  expect(benUpdated.member.roleIds).toContain('owner')

  // Home space lists reflect the new owner flag immediately (and Ben has it as `mine`).
  await benHome.spaces((list) => list.some((s) => s.slug === 'citadel' && s.owner === true && s.kind === 'mine'))
  await leaHome.spaces((list) => list.some((s) => s.slug === 'citadel' && !s.owner))

  // Old owner can no longer transfer, ban the new owner, or use the original admin key on a fresh device.
  lea.send({ t: 'moderate', op: 'transfer', member: leaW.me })
  expect((await lea.next('error')).code).toBe('forbidden')
  lea.send({ t: 'moderate', op: 'ban', member: benW.me })
  expect((await lea.next('error')).code).toBe('forbidden')
  const leaRetry = await person(server.port, host, 'Lea2', { account: await pass('a-lea', 'Lea', host), admin: created.admin })
  const leaRetryW = await leaRetry.next('welcome')
  expect(leaRetryW.members.find((m) => m.id === leaW.me)?.admin).toBe(false)

  // New owner can enter without an invite key from a brand-new device and cannot leave; old owner can now leave.
  const benFresh = await person(server.port, host, 'Ben2', { account: await pass('a-ben', 'Ben', host) })
  const benFreshW = await benFresh.next('welcome')
  expect(benFreshW.members.find((m) => m.id === benW.me)?.admin).toBe(true)
  expect((await at(host, '/api/leave', { method: 'POST', body: await pass('a-ben', 'Ben', host) })).status).toBe(403)
  expect((await at(host, '/api/leave', { method: 'POST', body: await pass('a-lea', 'Lea', host) })).status).toBe(204)

  // Shared public hub never allows transferring server ownership.
  const hubHost = 'hub.places.test'
  const hLea = await person(server.port, hubHost, 'Lea', { account: await pass('a-lea', 'Lea', hubHost) })
  await hLea.next('welcome')
  const hBen = await person(server.port, hubHost, 'Ben', { account: await pass('a-ben', 'Ben', hubHost) })
  const hBenW = await hBen.next('welcome')
  hLea.send({ t: 'moderate', op: 'transfer', member: hBenW.me })
  expect((await hLea.next('error')).code).toBe('forbidden')

  hLea.socket.close()
  hBen.socket.close()
  benFresh.socket.close()
  leaRetry.socket.close()
  guest.socket.close()
  ben.socket.close()
  lea.socket.close()
  benHome.close()
  leaHome.close()
  await server.stop()
})

test('whoever owns a server cannot leave it: by its owner role, or Rooftop itself for its platform owner, come in or not', async () => {
  const dir = folder()
  const { server, at, create } = hub({ data: dir })
  server.admin.setRole('system', 'a-boss', 'owner')
  const leave = async (host: string, account: string, name: string) => (await at(host, '/api/leave', { method: 'POST', body: await pass(account, name, host) })).status
  const hubHost = 'hub.places.test'
  // The first one in administers the hub: its platform owner is neither its `admin` nor even a member.
  const lea = await person(server.port, hubHost, 'Lea', { account: await pass('a-lea', 'Lea', hubHost) })
  await lea.next('welcome')
  expect(await leave(hubHost, 'a-boss', 'Boss')).toBe(403)
  const boss = await person(server.port, hubHost, 'Boss', { account: await pass('a-boss', 'Boss', hubHost) })
  await boss.next('welcome')
  expect(await leave(hubHost, 'a-boss', 'Boss')).toBe(403)
  // Elsewhere, they leave like anyone; whoever holds the owner role does not.
  await create('Open Mic', 'a-ben', 'public')
  const host = 'open-mic.places.test'
  const inIt = await person(server.port, host, 'Boss', { account: await pass('a-boss', 'Boss', host) })
  await inIt.next('welcome')
  const tom = await person(server.port, host, 'Tom', { account: await pass('a-tom', 'Tom', host) })
  const { me } = await tom.next('welcome')
  const place = new Database(join(dir, 'places', 'open-mic', 'rooftop.db'), { readwrite: true })
  place.run("INSERT INTO member_roles (member_id, role_id) VALUES (?, 'owner')", [me])
  place.close()
  expect(await leave(host, 'a-tom', 'Tom')).toBe(403)
  expect(await leave(host, 'a-boss', 'Boss')).toBe(204)
  for (const one of [lea, boss, inIt, tom]) one.socket.close()
  await server.stop()
})

test('regular account can leave the shared official hub, stays off spaces and catchup across reconnect, and can rejoin anytime', async () => {
  const { server, at } = hub()
  const hubHost = 'hub.places.test'
  const leaHome = await homeOf(server.port, 'a-lea')
  const benHome = await homeOf(server.port, 'a-ben')

  // First account in Hub becomes Hub admin; second is a regular member.
  const leaHub = await person(server.port, hubHost, 'Lea', { account: await pass('a-lea', 'Lea', hubHost) })
  const leaW = await leaHub.next('welcome')
  const benHub = await person(server.port, hubHost, 'Ben', { account: await pass('a-ben', 'Ben', hubHost) })
  const benW = await benHub.next('welcome')
  await benHome.spaces((list) => list.some((s) => s.slug === 'hub'))

  // Direct WS space_drop cannot bypass /api/leave for the shared hub.
  const beforeDropLen = benHome.inbox.length
  benHome.send({ t: 'space_drop', slug: 'hub' })
  await Bun.sleep(60)
  expect(benHome.inbox.slice(beforeDropLen).some((m) => m.t === 'spaces' && m.hubLeft === true)).toBe(false)
  expect((await benHome.spaces((list) => list.some((s) => s.slug === 'hub'))).some((s) => s.slug === 'hub')).toBe(true)

  // Hub admin cannot leave; regular member leaves cleanly (204), gets evicted from Hub, and receives hubLeft: true.
  expect((await at(hubHost, '/api/leave', { method: 'POST', body: await pass('a-lea', 'Lea', hubHost) })).status).toBe(403)
  const beforeLeaveLen = benHome.inbox.length
  expect((await at(hubHost, '/api/leave', { method: 'POST', body: await pass('a-ben', 'Ben', hubHost) })).status).toBe(204)
  expect((await benHub.next('refused')).reason).toBe('left')
  expect((await leaHub.next('member', (m) => m.member.id === benW.me && !!m.member.left)).member.id).toBe(benW.me)
  await benHome.spaces((list) => !list.some((s) => s.slug === 'hub'))
  expect(benHome.inbox.slice(beforeLeaveLen).some((m) => m.t === 'spaces' && m.hubLeft === true && !m.list.some((s) => s.slug === 'hub'))).toBe(true)

  // Departed members cannot inspect Hub via HTTP (prevents per-room ban bypass) and unattended reconnects (without `rejoin: true`) are refused with `left`.
  expect((await at(hubHost, '/api/who', { method: 'POST', body: await pass('a-ben', 'Ben', hubHost) })).status).toBe(403)
  const benUnattended = await person(server.port, hubHost, 'Ben', { account: await pass('a-ben', 'Ben', hubHost) })
  expect((await benUnattended.next('refused')).reason).toBe('left')
  benUnattended.socket.close()

  // Fresh Home connection remembers hubLeft: true so clients never auto-rejoin or synthesize the hub tile.
  const benHome2 = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: 'new.places.test' } })
  const benWelcome2 = await new Promise<Extract<HomeServer, { t: 'welcome' }>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('welcome2 timeout')), 3000)
    benHome2.onopen = async () => benHome2.send(JSON.stringify({ t: 'hello', pass: await pass('a-ben', 'Ben', 'new.places.test') }))
    benHome2.onmessage = (event) => {
      const m = JSON.parse(String(event.data)) as HomeServer
      if (m.t === 'welcome') { clearTimeout(timer); resolve(m) }
    }
  })
  expect(benWelcome2.hubLeft).toBe(true)
  expect((benWelcome2.spaces ?? []).some((s) => s.slug === 'hub')).toBe(false)

  // Activity posted in Hub while Ben is away never shows up in Ben's Home Catch-up.
  const hubText = leaW.channels.find((c) => c.kind === 'text')!
  leaHub.send({ t: 'say', channel: hubText.id, text: 'hello hub after ben left' })
  await leaHub.next('message', (m) => m.message.channel === hubText.id)
  const catchupRes = await at('new.places.test', '/api/home/catchup', {
    headers: { authorization: `Bearer ${await pass('a-ben', 'Ben', 'new.places.test')}` },
  })
  expect(catchupRes.status).toBe(200)
  const catchup = await catchupRes.json() as { servers: { slug: string }[]; items: { serverSlug: string }[] }
  expect(catchup.servers.some((s) => s.slug === 'hub')).toBe(false)
  expect(catchup.items.some((i) => i.serverSlug === 'hub')).toBe(false)

  // A signed-in user who never even entered Hub WS can still leave Hub cleanly (idempotent 204 + hubLeft: true).
  expect((await at(hubHost, '/api/leave', { method: 'POST', body: await pass('a-never', 'Never', hubHost) })).status).toBe(204)
  const neverHome = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: 'new.places.test' } })
  const neverWelcome = await new Promise<Extract<HomeServer, { t: 'welcome' }>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('never welcome timeout')), 3000)
    neverHome.onopen = async () => neverHome.send(JSON.stringify({ t: 'hello', pass: await pass('a-never', 'Never', 'new.places.test') }))
    neverHome.onmessage = (event) => {
      const m = JSON.parse(String(event.data)) as HomeServer
      if (m.t === 'welcome') { clearTimeout(timer); resolve(m) }
    }
  })
  expect(neverWelcome.hubLeft).toBe(true)

  // Ben can walk right back into Hub later with explicit `rejoin: true` (no invite key needed): hubLeft clears and Hub reappears on spaces & catchup.
  const beforeRejoinLen = benHome.inbox.length
  const benRejoin = await person(server.port, hubHost, 'Ben', { account: await pass('a-ben', 'Ben', hubHost), rejoin: true })
  expect((await benRejoin.next('welcome')).me).toBe(benW.me)
  await benHome.spaces((list) => list.some((s) => s.slug === 'hub'))
  expect(benHome.inbox.slice(beforeRejoinLen).some((m) => m.t === 'spaces' && !m.hubLeft && m.list.some((s) => s.slug === 'hub'))).toBe(true)
  const catchupAfter = await (await at('new.places.test', '/api/home/catchup', {
    headers: { authorization: `Bearer ${await pass('a-ben', 'Ben', 'new.places.test')}` },
  })).json() as { servers: { slug: string }[] }
  expect(catchupAfter.servers.some((s) => s.slug === 'hub')).toBe(true)

  neverHome.close()
  benHome2.close()
  benRejoin.socket.close()
  benHub.socket.close()
  leaHub.socket.close()
  benHome.close()
  leaHome.close()
  await server.stop()
})

test('warm pooled socket with viewing=false still triggers space_activity while viewing=true suppresses it', async () => {
  const { server, create } = hub()
  await create('Alpha', 'a-ann', 'private')
  const host = 'alpha.places.test'

  const ann = await person(server.port, host, 'Ann', { account: await pass('a-ann', 'Ann', host) })
  const annW = await ann.next('welcome')
  const room = annW.channels.find((c) => c.kind === 'text')!.id

  const bob = await person(server.port, host, 'Bob', {
    account: await pass('a-bob', 'Bob', host),
    ...(annW.invite ? { invite: annW.invite } : {}),
  })
  await bob.next('welcome')
  const bobHome = await homeOf(server.port, 'a-bob')
  await bobHome.spaces((list) => list.some((s) => s.slug === 'alpha'))

  // Bob parks Alpha into his foreground warm pool (`viewing: false`): socket stays open, unread & mention badges must still fire!
  bob.send({ t: 'viewing', on: false })
  await Bun.sleep(40)
  const beforeLen = bobHome.inbox.length
  ann.send({ t: 'say', channel: room, text: 'hello while warm @Bob' })
  await bob.next('message', (m) => m.message.text === 'hello while warm @Bob')
  const act = await bobHome.activity((m) => m.slug === 'alpha' && m.unread >= 1 && m.mentions >= 1)
  expect(act.unread).toBeGreaterThanOrEqual(1)
  expect(act.mentions).toBeGreaterThanOrEqual(1)

  // Bob switches back to Alpha (`viewing: true`): active view now owns unread directly, no new space_activity push.
  bob.send({ t: 'viewing', on: true })
  await Bun.sleep(40)
  const afterViewingLen = bobHome.inbox.length
  ann.send({ t: 'say', channel: room, text: 'hello while viewing' })
  await bob.next('message', (m) => m.message.text === 'hello while viewing')
  await Bun.sleep(150)
  const extraActivity = bobHome.inbox.slice(afterViewingLen).filter((m) => m.t === 'space_activity' && m.slug === 'alpha' && m.unread > 0)
  expect(extraActivity.length).toBe(0)
  expect(bobHome.inbox.length).toBeGreaterThan(beforeLen)

  bobHome.close()
  bob.socket.close()
  ann.socket.close()
  await server.stop()
})

test('home space_join adds public servers immediately and ignores private servers', async () => {
  const { server, create } = hub()
  await create('Open Mic', 'a-ben', 'public')
  await create('Secret Club', 'a-ben', 'private')
  const leaHome = await homeOf(server.port, 'a-lea')
  await leaHome.spaces(() => true)
  leaHome.send({ t: 'space_join', slug: 'secret-club' })
  leaHome.send({ t: 'space_join', slug: 'open-mic' })
  const list = await leaHome.spaces((spaces) => spaces.some((s) => s.slug === 'open-mic'))
  expect(list.some((s) => s.slug === 'open-mic' && s.kind === 'mine')).toBe(true)
  expect(list.some((s) => s.slug === 'secret-club')).toBe(false)
  leaHome.close()
  await server.stop()
})
