import { afterAll, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import type { HomeClient, HomeServer } from '../../shared/home'
import { PROTOCOL, tokenRoom, type ClientMessage, type PublicKey, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { startMedia, type Media, type MediaParticipant } from '../calls/media'
import { openStore } from './store'

setDefaultTimeout(30_000)

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-sync-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')

async function connectPlace(port: number, name: string, options: { pair?: CryptoKeyPair; host?: string; account?: string; admin?: string; invite?: string } = {}) {
  const pair = options.pair ?? await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x = '', y = '' } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const key: PublicKey = { kty: 'EC', crv: 'P-256', x, y }
  const socket = new WebSocket(`ws://localhost:${port}/ws`, options.host ? { headers: { host: options.host } } as unknown as string[] : undefined)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => {
    inbox.push(JSON.parse(String(event.data)) as ServerMessage)
    wake?.()
    wake = null
  }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Extract<ServerMessage, { t: T }>) => boolean = () => true, timeoutMs = 4000): Promise<Extract<ServerMessage, { t: T }>> => {
    const end = Date.now() + timeoutMs
    for (;;) {
      const at = inbox.findIndex((m) => m.t === kind && match(m as Extract<ServerMessage, { t: T }>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Extract<ServerMessage, { t: T }>
      if (Date.now() > end) throw new Error(`${name}: timed out waiting for ${kind}, inbox=${JSON.stringify(inbox)}`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 20) })
    }
  }
  const send = (message: ClientMessage): void => { socket.send(JSON.stringify(message)) }
  const challenge = await next('challenge')
  const resolvedAccount = options.account ?? await mintLocalPass(port, name, { host: options.host, pair })
  const signature = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce)))
  send({ t: 'hello', protocol: PROTOCOL, key, signature, name, ...(resolvedAccount ? { account: resolvedAccount } : {}), ...(options.admin ? { admin: options.admin } : {}), ...(options.invite ? { invite: options.invite } : {}) })
  return { socket, pair, send, next, inbox }
}

/** Deterministic in-memory Media double for testing grace windows, LiveKit tokens, and ghost eviction. */
function fakeMedia() {
  const rooms = new Map<string, MediaParticipant[]>()
  const removed: { room: string; id: string }[] = []
  const muted: { room: string; id: string; muted: boolean }[] = []
  const closed: string[] = []
  const spoke: { room: string; id: string; speak: boolean; stream: boolean }[] = []
  const media: Media = {
    on: true,
    external: false,
    words: 'fake media',
    pass(member, room, speak = true) {
      const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
      const body = b64(JSON.stringify({ sub: member.id, name: member.name, exp: Math.floor(Date.now() / 1000) + 900, video: { room, roomJoin: true, canPublish: speak, canSubscribe: true } }))
      return { url: '/media', token: `${head}.${body}.sig` }
    },
    remove(room, id) {
      removed.push({ room, id })
      const list = rooms.get(room)
      if (list) rooms.set(room, list.filter((one) => one.identity !== id))
    },
    speak(room, id, on, stream = true) {
      spoke.push({ room, id, speak: on, stream })
      if (!on) muted.push({ room, id, muted: true })
    },
    muteAudio(room, id, isMuted) {
      muted.push({ room, id, muted: isMuted })
    },
    close(room) { closed.push(room); rooms.delete(room) },
    async listRooms() { return [...rooms.keys()] },
    async listParticipants(room) { return rooms.get(room) ?? [] },
    async alive() { return true },
    target: () => null,
    stop() {},
  }
  return { media, rooms, removed, muted, closed, spoke }
}

test('tokenRoom extracts LiveKit video.room across standalone, hosted, and DM JWTs', () => {
  const makeJwt = (room: string): string => {
    const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
    const body = b64(JSON.stringify({ sub: 'u1', video: { room, roomJoin: true } }))
    return `${head}.${body}.sig`
  }
  expect(tokenRoom(makeJwt('5cb99d0c'))).toBe('5cb99d0c')
  expect(tokenRoom(makeJwt('ayk-s-server.5cb99d0c'))).toBe('ayk-s-server.5cb99d0c')
  expect(tokenRoom(makeJwt('call:0123456789abcdef01234567'))).toBe('call:0123456789abcdef01234567')
  expect(tokenRoom('not-a-jwt')).toBeNull()
})

test('dropping /ws keeps voice seat visible during grace, reclaims cleanly on reconnect, and removes UI + LiveKit atomically on expiry', async () => {
  const fake = fakeMedia()
  const server = start({ port: 0, data: folder(), quiet: true, media: fake.media, voiceGraceMs: 220, reconcileEvery: 0 })
  const lounge = server.store.channels().find((c) => c.kind === 'voice')!.id
  const heri = await connectPlace(server.port, 'Heri')
  const heriId = (await heri.next('welcome')).me
  const ayk = await connectPlace(server.port, 'Ayk')
  await ayk.next('welcome')

  // Heri joins voice.
  heri.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await heri.next('media')
  const joined = await ayk.next('member', (m) => m.member.id === heriId && m.member.voice?.channel === lounge)
  expect(joined.member.online).toBe(true)
  expect(joined.member.voice?.reconnecting).toBeUndefined()

  // 1. Abrupt /ws drop: Heri MUST remain visible during grace (no invisible speaker) and LiveKit remove MUST NOT fire yet.
  heri.socket.close()
  const grace = await ayk.next('member', (m) => m.member.id === heriId && m.member.voice?.reconnecting === true)
  expect(grace.member.online).toBe(true)
  expect(grace.member.voice?.channel).toBe(lounge)
  expect(fake.removed).toEqual([])

  // 2. Heri reconnects /ws within grace and re-announces voice: reconnecting clears, media.remove NEVER fires.
  const heriBack = await connectPlace(server.port, 'Heri', { pair: heri.pair })
  await heriBack.next('welcome')
  heriBack.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await heriBack.next('media')
  const reclaimed = await ayk.next('member', (m) => m.member.id === heriId && m.member.voice?.channel === lounge && !m.member.voice?.reconnecting)
  expect(reclaimed.member.online).toBe(true)
  await Bun.sleep(280)
  expect(fake.removed).toEqual([])

  // 3. Heri drops again and stays gone past grace: UI removal and media.remove happen atomically together.
  heriBack.socket.close()
  await ayk.next('member', (m) => m.member.id === heriId && m.member.voice?.reconnecting === true)
  expect(fake.removed).toEqual([])
  const expired = await ayk.next('member', (m) => m.member.id === heriId && !m.member.voice)
  expect(expired.member.online).toBe(false)
  expect(fake.removed).toEqual([{ room: lounge, id: heriId }])

  ayk.socket.close()
  await server.stop()
})

test('ping/pong application heartbeat works on both /ws and /api/home', async () => {
  const keys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
  const server = start({ port: 0, data: folder(), quiet: true, media: false, places: 'places.test', accountKey })

  // Place /ws ping/pong
  const placeBody = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub: 'acc-1', name: 'Ada', aud: 'localhost', exp: Math.floor(Date.now() / 1000) + 300 }))}`
  const placePass = `${placeBody}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(placeBody)))}`
  const ada = await connectPlace(server.port, 'Ada', { account: placePass })
  await ada.next('welcome')
  ada.send({ t: 'ping' })
  expect(await ada.next('pong')).toEqual({ t: 'pong' })
  ada.socket.close()

  // Home /api/home ping/pong
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub: 'acc-1', name: 'Ada', aud: 'new.places.test', exp: Math.floor(Date.now() / 1000) + 300 }))}`
  const pass = `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  const ws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: 'new.places.test' } } as unknown as string[])
  const inbox: HomeServer[] = []
  let wake: (() => void) | null = null
  ws.onmessage = (e) => { inbox.push(JSON.parse(String(e.data)) as HomeServer); wake?.(); wake = null }
  await new Promise<void>((resolve) => { ws.onopen = () => resolve() })
  ws.send(JSON.stringify({ t: 'hello', pass } satisfies HomeClient))
  const waitFor = async (t: HomeServer['t']): Promise<HomeServer> => {
    const end = Date.now() + 4000
    for (;;) {
      const i = inbox.findIndex((m) => m.t === t)
      if (i >= 0) return inbox.splice(i, 1)[0]!
      if (Date.now() > end) throw new Error(`timeout waiting for home ${t}`)
      await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
    }
  }
  await waitFor('welcome')
  ws.send(JSON.stringify({ t: 'ping' } satisfies HomeClient))
  expect(await waitFor('pong')).toEqual({ t: 'pong' })
  ws.close()
  await server.stop()
})

test('authoritative LiveKit reconciler evicts ghost speakers while preserving active and grace-held members', async () => {
  const fake = fakeMedia()
  const server = start({ port: 0, data: folder(), quiet: true, media: fake.media, voiceGraceMs: 5000, reconcileEvery: 0 })
  const lounge = server.store.channels().find((c) => c.kind === 'voice')!.id

  const ayk = await connectPlace(server.port, 'Ayk')
  const aykId = (await ayk.next('welcome')).me
  const mat = await connectPlace(server.port, 'MaT')
  const matId = (await mat.next('welcome')).me

  ayk.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await ayk.next('media')
  mat.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await mat.next('media')

  // MaT drops /ws (still inside 5s grace window -> STILL authorized & visible).
  mat.socket.close()
  await ayk.next('member', (m) => m.member.id === matId && m.member.voice?.reconnecting === true)

  // LiveKit reports Ayk (active), MaT (grace-held), and a Ghost (stale token auto-reconnected, NOT in voices!).
  const oldJoin = Math.floor(Date.now() / 1000) - 30
  fake.rooms.set(lounge, [
    { identity: aykId, name: 'Ayk', joinedAt: oldJoin, publish: { speak: true, stream: true } },
    { identity: matId, name: 'MaT', joinedAt: oldJoin, publish: { speak: true, stream: true } },
    { identity: 'ghost-heri-id', name: 'Heri', joinedAt: oldJoin, publish: { speak: true, stream: true } },
  ])

  await server.reconcileMedia()

  // Only the ghost was evicted; Ayk and grace-held MaT stay untouched.
  expect(fake.removed).toEqual([{ room: lounge, id: 'ghost-heri-id' }])
  expect(fake.rooms.get(lounge)?.map((p) => p.identity)).toEqual([aykId, matId])

  ayk.socket.close()
  await server.stop()
})

test('media.pass issues short 15-minute join JWT and media.remove retries transient 503 failures', async () => {
  let removeAttempts = 0
  const stub = Bun.serve({
    port: 0,
    fetch(req) {
      if (req.url.endsWith('/twirp/livekit.RoomService/RemoveParticipant')) {
        removeAttempts += 1
        if (removeAttempts === 1) return new Response('busy', { status: 503 })
        return Response.json({})
      }
      return new Response('ok')
    },
  })
  const prevUrl = process.env.ROOFTOP_MEDIA_URL
  const prevKey = process.env.ROOFTOP_MEDIA_KEY
  const prevSecret = process.env.ROOFTOP_MEDIA_SECRET
  process.env.ROOFTOP_MEDIA_URL = `ws://127.0.0.1:${stub.port}`
  process.env.ROOFTOP_MEDIA_KEY = 'k1'
  process.env.ROOFTOP_MEDIA_SECRET = 'super-secret-value-for-test-only'
  const dir = folder()
  const store = openStore(dir)
  const media = startMedia({ data: dir, store, quiet: true })
  try {
    const issued = media.pass({ id: 'u1', name: 'Heri' }, 'ayk-s-server.5cb99d0c', true)!
    const claims = JSON.parse(Buffer.from(issued.token.split('.')[1]!, 'base64url').toString()) as { exp: number; nbf: number }
    const ttl = claims.exp - (claims.nbf + 10)
    expect(ttl).toBeGreaterThanOrEqual(890)
    expect(ttl).toBeLessThanOrEqual(910)

    media.remove('ayk-s-server.5cb99d0c', 'u1')
    const deadline = Date.now() + 3000
    while (removeAttempts < 2 && Date.now() < deadline) await Bun.sleep(40)
    expect(removeAttempts).toBe(2)
  } finally {
    media.stop()
    store.close()
    await stub.stop(true)
    if (prevUrl === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevUrl
    if (prevKey === undefined) delete process.env.ROOFTOP_MEDIA_KEY; else process.env.ROOFTOP_MEDIA_KEY = prevKey
    if (prevSecret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET; else process.env.ROOFTOP_MEDIA_SECRET = prevSecret
  }
})

test('startMedia boots LiveKit 1.13.11 with batch_io, enlarged packet buffers, active RED, and dynacast tuning', async () => {
  const dir = folder()
  const store = openStore(dir)
  // Seed multiple voice rooms with permissions to verify batched channels() preserves every room list accurately.
  const r1 = store.createChannel('Studio', 'voice', 'm1')
  const r2 = store.createChannel('Stage', 'voice', 'm2')
  store.setRoomMod(r1.id, 'm2', true)
  store.setRoomBanned(r2.id, 'm4', true)
  const loaded = store.channels()
  expect(loaded.find((c) => c.id === r1.id)).toMatchObject({ mods: ['m2'] })
  expect(loaded.find((c) => c.id === r2.id)).toMatchObject({ bans: ['m4'] })

  const prevUrl = process.env.ROOFTOP_MEDIA_URL
  const prevUdp = process.env.ROOFTOP_MEDIA_UDP
  const prevTcp = process.env.ROOFTOP_MEDIA_TCP
  const prevIp = process.env.ROOFTOP_MEDIA_IP
  delete process.env.ROOFTOP_MEDIA_URL
  process.env.ROOFTOP_MEDIA_UDP = '47882'
  process.env.ROOFTOP_MEDIA_TCP = '47881'
  process.env.ROOFTOP_MEDIA_IP = '127.0.0.1'
  const media = startMedia({ data: dir, store, quiet: true })
  try {
    expect(media.on).toBe(true)
    const deadline = Date.now() + 8000
    let up = false
    while (Date.now() < deadline) {
      if (await media.alive()) { up = true; break }
      await Bun.sleep(60)
    }
    expect(up).toBe(true)
    const yaml = readFileSync(join(dir, 'media.yaml'), 'utf8')
    expect(yaml).toContain('packet_buffer_size_video: 3000')
    expect(yaml).toContain('packet_buffer_size_audio: 500')
    expect(yaml).toContain('batch_size: 128')
    expect(yaml).toContain('max_flush_interval: 2ms')
    expect(yaml).toContain('active_red_encoding: true')
    expect(yaml).toContain('dynacast_pause_delay: 3s')
  } finally {
    media.stop()
    store.close()
    if (prevUrl === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevUrl
    if (prevUdp === undefined) delete process.env.ROOFTOP_MEDIA_UDP; else process.env.ROOFTOP_MEDIA_UDP = prevUdp
    if (prevTcp === undefined) delete process.env.ROOFTOP_MEDIA_TCP; else process.env.ROOFTOP_MEDIA_TCP = prevTcp
    if (prevIp === undefined) delete process.env.ROOFTOP_MEDIA_IP; else process.env.ROOFTOP_MEDIA_IP = prevIp
  }
})

test('one account cannot hold two voice seats simultaneously across two places or across a place and a DM call', async () => {
  const keys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
  const signPass = async (sub: string, name: string, aud: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud, exp: Math.floor(Date.now() / 1000) + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }
  const fake = fakeMedia()
  const server = start({ port: 0, data: folder(), quiet: true, media: fake.media, places: 'places.test', main: 'hub', accountKey, reconcileEvery: 0 })

  // Create a second hosted place beside hub.
  const created = await fetch(`http://localhost:${server.port}/api/places`, {
    method: 'POST',
    headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await signPass('acc-ayk', 'Ayk', 'new.places.test')}` },
    body: JSON.stringify({ name: 'Squad' }),
  })
  const { address, admin } = await created.json() as { address: string; admin: string }
  const secondHost = new URL(address).hostname

  const hubConn = await connectPlace(server.port, 'Ayk', { host: 'hub.places.test', account: await signPass('acc-ayk', 'Ayk', 'hub.places.test') })
  const hubWelcome = await hubConn.next('welcome')
  const hubRoom = hubWelcome.channels.find((c) => c.kind === 'voice')!.id

  const secondConn = await connectPlace(server.port, 'Ayk', { host: secondHost, account: await signPass('acc-ayk', 'Ayk', secondHost), admin })
  const secondWelcome = await secondConn.next('welcome')
  const secondRoom = secondWelcome.channels.find((c) => c.kind === 'voice')!.id

  // 1. Join hub voice room, then join second place voice room -> hub seat MUST be evicted with call_moved + media.remove.
  hubConn.send({ t: 'voice', state: { channel: hubRoom, muted: false, deafened: false } })
  await hubConn.next('media')
  secondConn.send({ t: 'voice', state: { channel: secondRoom, muted: false, deafened: false } })
  await secondConn.next('media')
  expect((await hubConn.next('error')).code).toBe('call_moved')
  expect(fake.removed.some((r) => r.room === `hub.${hubRoom}` && r.id === hubWelcome.me)).toBe(true)

  // 2. Now connect Home WS for Ayk + friend Heri and enter a DM call -> second place seat MUST be evicted!
  const openHomeWs = async (sub: string, name: string) => {
    const pass = await signPass(sub, name, 'new.places.test')
    const ws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: 'new.places.test' } } as unknown as string[])
    const inbox: HomeServer[] = []
    let wake: (() => void) | null = null
    ws.onmessage = (e) => { inbox.push(JSON.parse(String(e.data)) as HomeServer); wake?.(); wake = null }
    await new Promise<void>((resolve) => { ws.onopen = () => resolve() })
    ws.send(JSON.stringify({ t: 'hello', pass } satisfies HomeClient))
    const waitFor = async <T extends HomeServer['t']>(kind: T, match: (m: HomeServer) => boolean = () => true): Promise<Extract<HomeServer, { t: T }>> => {
      const end = Date.now() + 4000
      for (;;) {
        const i = inbox.findIndex((m) => m.t === kind && match(m))
        if (i >= 0) return inbox.splice(i, 1)[0] as Extract<HomeServer, { t: T }>
        if (Date.now() > end) throw new Error(`${name}: timeout waiting for home ${kind}`)
        await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
      }
    }
    await waitFor('welcome')
    return { ws, waitFor, send: (m: HomeClient) => ws.send(JSON.stringify(m)) }
  }
  const homeAyk = await openHomeWs('acc-ayk', 'Ayk')
  const homeHeri = await openHomeWs('acc-heri', 'Heri')
  homeAyk.send({ t: 'add', name: 'Heri' })
  await homeHeri.waitFor('person')
  homeHeri.send({ t: 'accept', id: 'acc-ayk' })
  await homeAyk.waitFor('person', (m) => m.t === 'person' && m.as === 'friend' && m.person.id === 'acc-heri')

  homeAyk.send({ t: 'voice', with: 'acc-heri', muted: false, deafened: false })
  await homeAyk.waitFor('media')
  expect((await secondConn.next('error')).code).toBe('call_moved')
  expect(fake.removed.some((r) => r.room.endsWith(`.${secondRoom}`) && r.id === secondWelcome.me)).toBe(true)

  // 3. Re-entering hub voice room MUST evict the active DM call with `moved`!
  hubConn.send({ t: 'voice', state: { channel: hubRoom, muted: false, deafened: false } })
  await hubConn.next('media')
  expect((await homeAyk.waitFor('moved')).with).toBe('acc-heri')

  homeAyk.ws.close()
  homeHeri.ws.close()
  hubConn.socket.close()
  secondConn.socket.close()
  await server.stop()
})

test('room mod mute and voice mute enforce SFU-level LiveKit track mute and unmute cleanly', async () => {
  const fake = fakeMedia()
  const server = start({ port: 0, data: folder(), quiet: true, media: fake.media, reconcileEvery: 0 })
  const lounge = server.store.channels().find((c) => c.kind === 'voice')!.id
  const adminKey = 'test-admin-key-123'
  server.store.setSetting('admin_key', adminKey)

  const admin = await connectPlace(server.port, 'Ayk', { admin: adminKey })
  await admin.next('welcome')
  const patrick = await connectPlace(server.port, 'Patrick')
  const patrickId = (await patrick.next('welcome')).me

  admin.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await admin.next('media')
  patrick.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await patrick.next('media')
  await admin.next('member', (m) => m.member.id === patrickId && m.member.voice?.channel === lounge && m.member.voice?.muted === false)

  // Moderator mutes Patrick -> server MUST call media.muteAudio(room, patrick, true) immediately.
  fake.muted.length = 0
  admin.send({ t: 'room', op: 'mute', channel: lounge, member: patrickId })
  await patrick.next('room_muted')
  await admin.next('member', (m) => m.member.id === patrickId && m.member.voice?.muted === true)
  expect(fake.muted).toContainEqual({ room: lounge, id: patrickId, muted: true })

  // Patrick's app asks for the mic again: the mute holds, the server keeps it off.
  fake.muted.length = 0
  patrick.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await admin.next('member', (m) => m.member.id === patrickId && m.member.voice?.muted === true)
  expect(fake.muted).not.toContainEqual({ room: lounge, id: patrickId, muted: false })

  // The mod lifts it: Patrick is told, and his mic goes on when he says so.
  admin.send({ t: 'room', op: 'unmute', channel: lounge, member: patrickId })
  await patrick.next('room_unmuted')
  patrick.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await admin.next('member', (m) => m.member.id === patrickId && m.member.voice?.muted === false)
  expect(fake.muted).toContainEqual({ room: lounge, id: patrickId, muted: false })

  admin.socket.close()
  patrick.socket.close()
  await server.stop()
})

test('usage.db: the server writes who sat where and with whom, in rooms and calls, ending a dropped seat at the end of its grace', async () => {
  const keys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
  const signPass = async (sub: string, name: string, aud: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud, exp: Math.floor(Date.now() / 1000) + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }
  const data = folder()
  const server = start({ port: 0, data, quiet: true, media: fakeMedia().media, places: 'places.test', main: 'hub', accountKey, reconcileEvery: 0, voiceGraceMs: 150 })
  const ayk = await connectPlace(server.port, 'Ayk', { host: 'hub.places.test', account: await signPass('acc-ayk', 'Ayk', 'hub.places.test') })
  const room = (await ayk.next('welcome')).channels.find((c) => c.kind === 'voice')!.id
  const heri = await connectPlace(server.port, 'Heri', { host: 'hub.places.test', account: await signPass('acc-heri', 'Heri', 'hub.places.test') })
  await heri.next('welcome')
  ayk.send({ t: 'voice', state: { channel: room, muted: false, deafened: false } })
  await ayk.next('media')
  heri.send({ t: 'voice', state: { channel: room, muted: false, deafened: false } })
  await heri.next('media')
  expect(server.usage!.report().live).toEqual({ people: 2, rooms: 1 })
  // Heri's connection drops: the seat is still theirs during the grace, then it ends.
  heri.socket.close()
  await Bun.sleep(60)
  expect(server.usage!.report().live.people).toBe(2)
  await Bun.sleep(250)
  expect(server.usage!.report().live).toEqual({ people: 1, rooms: 1 })
  // Ayk leaves by their own hand.
  ayk.send({ t: 'voice', state: null } as unknown as ClientMessage)
  await Bun.sleep(60)
  expect(server.usage!.report().live).toEqual({ people: 0, rooms: 0 })
  ayk.socket.close()
  await server.stop()

  const { Database } = await import('bun:sqlite')
  const db = new Database(join(data, 'places', 'usage.db'), { readonly: true })
  const spans = db.query('SELECT person, started, ended, live FROM voice_spans ORDER BY started').all() as { person: string; started: number; ended: number; live: number }[]
  expect(spans.map((one) => one.person)).toEqual(['acc-ayk', 'acc-heri'])
  expect(spans.every((one) => one.live === 0 && one.ended > one.started)).toBe(true)
  // Heri's seat lasted until the grace ran out, not until the connection dropped.
  expect(spans[1]!.ended - spans[1]!.started).toBeGreaterThanOrEqual(150)
  expect(db.query('SELECT people, accounts, live FROM together').all()).toEqual([{ people: 2, accounts: 'acc-ayk,acc-heri', live: 0 }])
  db.close()
  // Entering a server's room counts as active that day.
  const home = new Database(join(data, 'home', 'home.db'), { readonly: true })
  expect(home.query('SELECT account FROM activity_days ORDER BY account').all()).toEqual([{ account: 'acc-ayk' }, { account: 'acc-heri' }])
  home.close()
})

test('usage.db: a call between friends is written, and the version the app said at hello', async () => {
  const keys = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
  const signPass = async (sub: string, name: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: 'new.places.test', exp: Math.floor(Date.now() / 1000) + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }
  const data = folder()
  const server = start({ port: 0, data, quiet: true, media: fakeMedia().media, places: 'places.test', accountKey, reconcileEvery: 0 })
  const open = async (sub: string, name: string) => {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: 'new.places.test' } } as unknown as string[])
    const inbox: HomeServer[] = []
    ws.onmessage = (e) => { inbox.push(JSON.parse(String(e.data)) as HomeServer) }
    await new Promise<void>((resolve) => { ws.onopen = () => resolve() })
    ws.send(JSON.stringify({ t: 'hello', pass: await signPass(sub, name), device: { kind: 'desktop', os: 'Linux', version: '655.0.0', engine: 'rust' } } as unknown as HomeClient))
    const waitFor = async (kind: HomeServer['t'], match: (m: HomeServer) => boolean = () => true): Promise<void> => {
      const wanted = (m: HomeServer): boolean => m.t === kind && match(m)
      const end = Date.now() + 4000
      while (!inbox.some(wanted)) { if (Date.now() > end) throw new Error(`${name}: no ${kind}`); await Bun.sleep(20) }
      inbox.splice(inbox.findIndex(wanted), 1)
    }
    await waitFor('welcome')
    return { ws, waitFor, send: (m: HomeClient) => ws.send(JSON.stringify(m)) }
  }
  const ayk = await open('acc-ayk', 'Ayk')
  const heri = await open('acc-heri', 'Heri')
  ayk.send({ t: 'add', name: 'Heri' })
  await heri.waitFor('person')
  heri.send({ t: 'accept', id: 'acc-ayk' })
  await ayk.waitFor('person', (m) => m.t === 'person' && m.as === 'friend' && m.person.id === 'acc-heri')
  ayk.send({ t: 'voice', with: 'acc-heri', muted: false, deafened: false })
  await ayk.waitFor('media')
  heri.send({ t: 'voice', with: 'acc-ayk', muted: false, deafened: false })
  await heri.waitFor('media')
  expect(server.usage!.report().live).toEqual({ people: 2, rooms: 1 })
  heri.send({ t: 'voice', with: null })
  await Bun.sleep(80)
  expect(server.usage!.report().live).toEqual({ people: 1, rooms: 1 })
  // The server stops with Ayk still in the call: the seat is closed, not left open.
  await server.stop()
  ayk.ws.close()
  heri.ws.close()
  const { Database } = await import('bun:sqlite')
  const db = new Database(join(data, 'places', 'usage.db'), { readonly: true })
  expect(db.query('SELECT count(*) AS n FROM voice_spans WHERE live = 0').get()).toEqual({ n: 2 })
  expect(db.query('SELECT accounts FROM together').all()).toEqual([{ accounts: 'acc-ayk,acc-heri' }])
  expect(db.query('SELECT account, version, platform FROM app_days ORDER BY account').all()).toEqual([
    { account: 'acc-ayk', version: '655.0.0', platform: 'desktop-rust' },
    { account: 'acc-heri', version: '655.0.0', platform: 'desktop-rust' },
  ])
  db.close()
})

test('the reconciler sets again what someone may send out when the media server applies something else (R3)', async () => {
  const fake = fakeMedia()
  const server = start({ port: 0, data: folder(), quiet: true, media: fake.media, reconcileEvery: 0 })
  server.store.setSetting('admin_key', 'k')
  const lounge = server.store.channels().find((c) => c.kind === 'voice')!.id
  const ayk = await connectPlace(server.port, 'Ayk', { admin: 'k' })
  await ayk.next('welcome')
  const mat = await connectPlace(server.port, 'MaT')
  const matId = (await mat.next('welcome')).me
  mat.send({ t: 'voice', state: { channel: lounge, muted: false, deafened: false } })
  await mat.next('media')
  // « Partager l'écran » unticked for members: told to the media server, which lost it.
  ayk.send({ t: 'role', op: 'cell', channel: lounge, targetId: 'member', perm: 1 << 9, on: false })
  await mat.next('channels', (m) => (m.channels.find((c) => c.id === lounge)?.overrides ?? []).some((o) => o.targetId === 'member'))
  fake.rooms.set(lounge, [{ identity: matId, name: 'MaT', joinedAt: Math.floor(Date.now() / 1000) - 30, publish: { speak: true, stream: true } }])
  fake.spoke.length = 0
  await server.reconcileMedia()
  expect(fake.spoke).toEqual([{ room: lounge, id: matId, speak: true, stream: false }])
  // As it should be: nothing asked again.
  fake.rooms.set(lounge, [{ identity: matId, name: 'MaT', joinedAt: Math.floor(Date.now() / 1000) - 30, publish: { speak: true, stream: false } }])
  fake.spoke.length = 0
  await server.reconcileMedia()
  expect(fake.spoke).toEqual([])
  await server.stop()
})

test('a connection gone before its key was read leaves nobody online', async () => {
  const server = start({ port: 0, data: folder(), quiet: true })
  const online = async (): Promise<number> => (await (await fetch(`http://localhost:${server.port}/api/info`)).json() as { online: number }).online
  const ada = await connectPlace(server.port, 'Ada')
  await ada.next('welcome')
  expect(await online()).toBe(1)
  for (let i = 0; i < 5; i++) (await connectPlace(server.port, `Bob${i}`)).socket.close()
  await new Promise((resolve) => setTimeout(resolve, 250))
  expect(await online()).toBe(1)
  ada.socket.close()
  await server.stop()
})
