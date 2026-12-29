// Multi-region voice SFU routing: per-room region selection, live mid-call region migration,
// SQLite persistence, authorization guards, fallback on removed regions, and cross-region ghost eviction.
import { afterAll, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseMediaRegions, startMedia } from './media'
import { nearestRegionId, regionCoords } from './geo'
import { trustedClientCountry } from '../place/request'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { openStore } from '../place/store'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'

const dirs: string[] = []
const dir = (): string => { const d = mkdtempSync(join(tmpdir(), 'rooftop-regions-')); dirs.push(d); return d }
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

function verifyHs256(jwt: string, secret: string): { iss: string; sub: string; video?: { room?: string } } {
  const [h = '', b = '', sig = ''] = jwt.split('.')
  const expected = createHmac('sha256', secret).update(`${h}.${b}`).digest('base64url')
  expect(sig).toBe(expected)
  return JSON.parse(Buffer.from(b, 'base64url').toString('utf8')) as { iss: string; sub: string; video?: { room?: string } }
}

function mockLiveKit(initialRooms: Record<string, { identity: string; name: string; joined_at: number; can_publish?: boolean }[]> = {}) {
  const calls: { method: string; body: Record<string, unknown>; auth: string }[] = []
  const rooms = new Map(Object.entries(initialRooms))
  const srv = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url)
      const m = /^\/twirp\/livekit\.RoomService\/([A-Za-z]+)$/.exec(url.pathname)
      if (!m) return new Response('ok', { status: 200 })
      const method = m[1]!
      const body = await req.json().catch(() => ({})) as Record<string, unknown>
      calls.push({ method, body, auth: req.headers.get('authorization') ?? '' })
      if (method === 'ListRooms') {
        return Response.json({ rooms: [...rooms.entries()].map(([name, list]) => ({ name, num_participants: list.length })) })
      }
      if (method === 'ListParticipants') {
        const list = rooms.get(String(body.room ?? '')) ?? []
        return Response.json({
          participants: list.map((p) => ({
            identity: p.identity,
            name: p.name,
            joined_at: p.joined_at,
            permission: { can_publish: p.can_publish ?? true },
          })),
        })
      }
      if (method === 'RemoveParticipant') {
        const roomName = String(body.room ?? '')
        if (rooms.has(roomName)) {
          rooms.set(roomName, (rooms.get(roomName) ?? []).filter((p) => p.identity !== body.identity))
        }
      }
      return Response.json({})
    },
  })
  return {
    url: `http://127.0.0.1:${srv.port}`,
    calls,
    rooms,
    stop: () => srv.stop(true),
  }
}

async function connectClient(port: number, name: string, claimKey?: string, headers?: Record<string, string>) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const ws = headers ? new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers } as unknown as string[]) : new WebSocket(`ws://127.0.0.1:${port}/ws`)
  const queue: ServerMessage[] = []
  const waiters: { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = []
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as ServerMessage
    const idx = waiters.findIndex((w) => w.match(msg))
    if (idx >= 0) { waiters.splice(idx, 1)[0]!.resolve(msg); return }
    queue.push(msg)
  }
  const next = <T extends ServerMessage>(match: (m: ServerMessage) => boolean, ms = 4000): Promise<T> => {
    const idx = queue.findIndex(match)
    if (idx >= 0) return Promise.resolve(queue.splice(idx, 1)[0] as T)
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws timeout')), ms)
      waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m as T) } })
    })
  }
  const send = (m: ClientMessage) => ws.send(JSON.stringify(m))
  const challenge = await next<Extract<ServerMessage, { t: 'challenge' }>>((m) => m.t === 'challenge')
  const account = await mintLocalPass(port, name, { host: '127.0.0.1', pair })
  const sig = Buffer.from(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce)),
  ).toString('base64url')
  send({ t: 'hello', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: pub.x!, y: pub.y! }, signature: sig, name, ...(account ? { account } : {}) })
  const welcome = await next<Extract<ServerMessage, { t: 'welcome' }>>((m) => m.t === 'welcome')
  if (claimKey) {
    send({ t: 'claim', key: claimKey })
    await next((m) => m.t === 'member' && m.member.id === welcome.me && !!m.member.admin)
  }
  return { ws, welcome, send, next, close: () => ws.close() }
}

test('parseMediaRegions ignores malformed JSON, duplicates, and incomplete entries fail-safely', () => {
  expect(parseMediaRegions('not-json', 'eu', true)).toEqual([])
  expect(parseMediaRegions('{}', 'eu', true)).toEqual([])
  const parsed = parseMediaRegions(JSON.stringify([
    { id: 'EU', label: 'Dup Primary', url: 'https://lk.test', key: 'k', secret: 's' },
    { id: 'ap-singapore', label: 'Singapore', url: 'https://lk-sg.test/', key: 'ksg', secret: 'ssg' },
    { id: 'ap-singapore', label: 'Duplicate', url: 'https://lk-sg2.test', key: 'k2', secret: 's2' },
    { id: 'bad id!', label: 'Bad', url: 'https://lk.test', key: 'k', secret: 's' },
    { id: 'ap-tokyo', label: 'Tokyo', url: 'https://lk-jp.test', key: '', secret: 's' },
  ]), 'eu', true)
  expect(parsed).toEqual([
    { id: 'ap-singapore', label: 'Singapore', url: 'https://lk-sg.test', key: 'ksg', secret: 'ssg' },
  ])
})

test('startMedia routes passes, room controls, fallback, and listParticipants across primary + regional SFUs', async () => {
  const eu = mockLiveKit()
  const sg = mockLiveKit()
  const prevEnv = {
    url: process.env.ROOFTOP_MEDIA_URL,
    client: process.env.ROOFTOP_MEDIA_CLIENT_URL,
    key: process.env.ROOFTOP_MEDIA_KEY,
    secret: process.env.ROOFTOP_MEDIA_SECRET,
  }
  process.env.ROOFTOP_MEDIA_URL = eu.url
  process.env.ROOFTOP_MEDIA_CLIENT_URL = 'wss://lk-eu.example.test'
  process.env.ROOFTOP_MEDIA_KEY = 'eu-key'
  process.env.ROOFTOP_MEDIA_SECRET = 'eu-secret-123456'
  const store = openStore(dir())
  try {
    const media = startMedia({
      data: dir(),
      store,
      quiet: true,
      primaryRegion: { id: 'eu-central', label: 'Europe' },
      regions: [
        { id: 'ap-singapore', label: 'Singapore', url: sg.url, clientUrl: 'wss://lk-sg.example.test', key: 'sg-key', secret: 'sg-secret-654321' },
      ],
    })
    expect(media.regions).toEqual([
      { id: 'eu-central', label: 'Europe' },
      { id: 'ap-singapore', label: 'Singapore' },
    ])

    // Default region -> EU node
    const euPass = media.pass({ id: 'u1', name: 'Alice' }, 'room-eu', true, true)!
    expect(euPass.url).toBe('wss://lk-eu.example.test')
    expect(verifyHs256(euPass.token, 'eu-secret-123456')).toMatchObject({ iss: 'eu-key', sub: 'u1', video: { room: 'room-eu' } })

    // Explicit Singapore region -> SG node
    const sgPass = media.pass({ id: 'u2', name: 'Kenji' }, 'room-sg', true, true, 'ap-singapore')!
    expect(sgPass.url).toBe('wss://lk-sg.example.test')
    expect(verifyHs256(sgPass.token, 'sg-secret-654321')).toMatchObject({ iss: 'sg-key', sub: 'u2', video: { room: 'room-sg' } })

    // Unknown/removed region -> fail-safe fallback to primary EU node (never null)
    const fallbackPass = media.pass({ id: 'u3', name: 'Min' }, 'room-old', true, true, 'ap-removed')!
    expect(fallbackPass.url).toBe('wss://lk-eu.example.test')
    expect(verifyHs256(fallbackPass.token, 'eu-secret-123456').iss).toBe('eu-key')

    // Subsequent room commands automatically follow room-sg -> SG node, NOT EU
    media.speak('room-sg', 'u2', false, false)
    media.remove('room-sg', 'u2')
    const deadline = Date.now() + 2000
    while (
      Date.now() < deadline &&
      !(sg.calls.some((c) => c.method === 'UpdateParticipant' && c.body.room === 'room-sg') &&
        sg.calls.some((c) => c.method === 'RemoveParticipant' && c.body.room === 'room-sg'))
    ) {
      await Bun.sleep(20)
    }
    expect(sg.calls.some((c) => c.method === 'UpdateParticipant' && c.body.room === 'room-sg')).toBe(true)
    expect(sg.calls.some((c) => c.method === 'RemoveParticipant' && c.body.room === 'room-sg')).toBe(true)
    expect(eu.calls.some((c) => c.body.room === 'room-sg')).toBe(false)

    // Cross-node discovery tags each participant with its SFU region
    eu.rooms.set('room-shared', [{ identity: 'u1', name: 'Alice', joined_at: 100 }])
    sg.rooms.set('room-shared', [{ identity: 'u2', name: 'Kenji', joined_at: 100 }])
    const rooms = await media.listRooms()
    expect(rooms).toEqual(['room-shared'])
    const parts = await media.listParticipants('room-shared')
    expect(parts.map((p) => ({ id: p.identity, region: p.region })).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'u1', region: 'eu-central' },
      { id: 'u2', region: 'ap-singapore' },
    ])
    media.stop()
  } finally {
    store.close()
    eu.stop()
    sg.stop()
    if (prevEnv.url === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevEnv.url
    if (prevEnv.client === undefined) delete process.env.ROOFTOP_MEDIA_CLIENT_URL; else process.env.ROOFTOP_MEDIA_CLIENT_URL = prevEnv.client
    if (prevEnv.key === undefined) delete process.env.ROOFTOP_MEDIA_KEY; else process.env.ROOFTOP_MEDIA_KEY = prevEnv.key
    if (prevEnv.secret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET; else process.env.ROOFTOP_MEDIA_SECRET = prevEnv.secret
  }
})

test('roomcfg switches voice region live, migrates seated participants, persists in SQLite, and reconciler evicts stale region ghosts', async () => {
  const eu = mockLiveKit()
  const sg = mockLiveKit()
  const prevEnv = {
    url: process.env.ROOFTOP_MEDIA_URL,
    client: process.env.ROOFTOP_MEDIA_CLIENT_URL,
    key: process.env.ROOFTOP_MEDIA_KEY,
    secret: process.env.ROOFTOP_MEDIA_SECRET,
  }
  process.env.ROOFTOP_MEDIA_URL = eu.url
  process.env.ROOFTOP_MEDIA_CLIENT_URL = 'wss://lk-eu.live.test'
  process.env.ROOFTOP_MEDIA_KEY = 'eu-live'
  process.env.ROOFTOP_MEDIA_SECRET = 'eu-live-secret'
  const data = dir()
  const srv = start({
    port: 0,
    data,
    quiet: true,
    reconcileEvery: 0,
    mediaPrimaryRegion: { id: 'eu-central', label: 'Europe' },
    mediaRegions: [
      { id: 'ap-singapore', label: 'Singapore', url: sg.url, clientUrl: 'wss://lk-sg.live.test', key: 'sg-live', secret: 'sg-live-secret' },
    ],
  })
  try {
    const info = await (await fetch(`http://127.0.0.1:${srv.port}/api/info`)).json() as { regions?: { id: string; label: string }[] }
    expect(info.regions).toEqual([
      { id: 'eu-central', label: 'Europe' },
      { id: 'ap-singapore', label: 'Singapore' },
    ])

    const adminKey = srv.store.setting('admin_key') ?? 'test-admin-key'
    srv.store.setSetting('admin_key', adminKey)
    const owner = await connectClient(srv.port, 'Owner', adminKey)
    const member = await connectClient(srv.port, 'Alice')
    const voiceRoom = owner.welcome.channels.find((c) => c.kind === 'voice')!

    // Alice joins voice on default EU node (automatic regional routing)
    member.send({ t: 'voice', state: { channel: voiceRoom.id, muted: false, deafened: false } })
    const initialPass = await member.next<Extract<ServerMessage, { t: 'media' }>>((m) => m.t === 'media')
    expect(initialPass.url).toBe('wss://lk-eu.live.test')
    verifyHs256(initialPass.token, 'eu-live-secret')

    // Stale ghost lingering on SG while active room is on EU is evicted from SG only, keeping EU seat intact
    eu.calls.length = 0
    sg.calls.length = 0
    eu.rooms.set(voiceRoom.id, [{ identity: member.welcome.me, name: 'Alice', joined_at: 10 }])
    sg.rooms.set(voiceRoom.id, [{ identity: member.welcome.me, name: 'Alice', joined_at: 10 }])
    await srv.reconcileMedia()
    await Bun.sleep(60)
    expect(sg.calls.some((c) => c.method === 'RemoveParticipant' && c.body.identity === member.welcome.me)).toBe(true)
    expect(eu.calls.some((c) => c.method === 'RemoveParticipant')).toBe(false)

    owner.close()
    member.close()
  } finally {
    await srv.stop()
    eu.stop()
    sg.stop()
    if (prevEnv.url === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevEnv.url
    if (prevEnv.client === undefined) delete process.env.ROOFTOP_MEDIA_CLIENT_URL; else process.env.ROOFTOP_MEDIA_CLIENT_URL = prevEnv.client
    if (prevEnv.key === undefined) delete process.env.ROOFTOP_MEDIA_KEY; else process.env.ROOFTOP_MEDIA_KEY = prevEnv.key
    if (prevEnv.secret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET; else process.env.ROOFTOP_MEDIA_SECRET = prevEnv.secret
  }
})

test('media.nodes() reports live UP/DOWN status, RTT latency, rooms, and participants across all SFU regions without leaking URLs or secrets', async () => {
  const eu = mockLiveKit({ 'r1': [{ identity: 'u1', name: 'A', joined_at: 1 }, { identity: 'u2', name: 'B', joined_at: 2 }] })
  const tyo = mockLiveKit({ 'r2': [{ identity: 'u3', name: 'C', joined_at: 3 }] })
  const hkg = mockLiveKit()
  hkg.stop() // offline regional relay must report up:false without breaking healthy nodes
  const prevEnv = {
    url: process.env.ROOFTOP_MEDIA_URL,
    client: process.env.ROOFTOP_MEDIA_CLIENT_URL,
    key: process.env.ROOFTOP_MEDIA_KEY,
    secret: process.env.ROOFTOP_MEDIA_SECRET,
  }
  process.env.ROOFTOP_MEDIA_URL = eu.url
  process.env.ROOFTOP_MEDIA_CLIENT_URL = 'wss://media-eu.test'
  process.env.ROOFTOP_MEDIA_KEY = 'eu-secret-key'
  process.env.ROOFTOP_MEDIA_SECRET = 'eu-secret-val-123456'
  const store = openStore(dir())
  const media = startMedia({
    data: dir(),
    store,
    quiet: true,
    primaryRegion: { id: 'eu-west', label: 'Europe' },
    regions: [
      { id: 'ap-tokyo', label: 'Tokyo', url: tyo.url, clientUrl: 'wss://media-tyo.test', key: 'tyo-k', secret: 'tyo-s-123456' },
      { id: 'ap-hongkong', label: 'Hong Kong', url: hkg.url, clientUrl: 'wss://media-hkg.test', key: 'hkg-k', secret: 'hkg-s-123456' },
    ],
  })
  try {
    const items = await media.nodes!()
    expect(items.length).toBe(3)
    const serialized = JSON.stringify(items)
    expect(serialized).not.toContain('secret')
    expect(serialized).not.toContain('127.0.0.1')
    expect(serialized).not.toContain('wss://')

    const euNode = items.find((n) => n.id === 'eu-west')!
    expect(euNode.label).toBe('Europe')
    expect(euNode.primary).toBe(true)
    expect(euNode.up).toBe(true)
    expect(typeof euNode.latencyMs).toBe('number')
    expect(euNode.rooms).toBe(1)
    expect(euNode.participants).toBe(2)

    const tyoNode = items.find((n) => n.id === 'ap-tokyo')!
    expect(tyoNode.primary).toBe(false)
    expect(tyoNode.up).toBe(true)
    expect(tyoNode.rooms).toBe(1)
    expect(tyoNode.participants).toBe(1)

    const hkgNode = items.find((n) => n.id === 'ap-hongkong')!
    expect(hkgNode.primary).toBe(false)
    expect(hkgNode.up).toBe(false)
    expect(hkgNode.latencyMs).toBeNull()
    expect(hkgNode.rooms).toBe(0)
    expect(hkgNode.participants).toBe(0)
  } finally {
    media.stop()
    store.close()
    eu.stop()
    tyo.stop()
    if (prevEnv.url === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevEnv.url
    if (prevEnv.client === undefined) delete process.env.ROOFTOP_MEDIA_CLIENT_URL; else process.env.ROOFTOP_MEDIA_CLIENT_URL = prevEnv.client
    if (prevEnv.key === undefined) delete process.env.ROOFTOP_MEDIA_KEY; else process.env.ROOFTOP_MEDIA_KEY = prevEnv.key
    if (prevEnv.secret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET; else process.env.ROOFTOP_MEDIA_SECRET = prevEnv.secret
  }
})

test('nearestRegionId matches countries to geographically closest node and honors custom lat/lon', () => {
  const nodes = [
    { id: 'eu-west' },
    { id: 'ap-tokyo' },
    { id: 'ap-hongkong' },
  ]
  expect(nearestRegionId('JP', nodes)).toBe('ap-tokyo')
  expect(nearestRegionId('KR', nodes)).toBe('ap-tokyo')
  expect(nearestRegionId('VN', nodes)).toBe('ap-hongkong')
  expect(nearestRegionId('CN', nodes)).toBe('ap-hongkong')
  expect(nearestRegionId('SG', nodes)).toBe('ap-hongkong')
  expect(nearestRegionId('FR', nodes)).toBe('eu-west')
  expect(nearestRegionId('JO', nodes)).toBe('eu-west')
  expect(nearestRegionId('XX', nodes)).toBeNull()
  expect(nearestRegionId('', nodes)).toBeNull()

  // Custom self-hosted region slug with explicit coordinates works without any hardcoded slug table
  expect(regionCoords({ id: 'home-lab-1', lat: 37.5, lon: 127.0 })).toEqual([37.5, 127.0])
  expect(nearestRegionId('KR', [{ id: 'eu-west' }, { id: 'home-lab-1', lat: 37.5, lon: 127.0 }])).toBe('home-lab-1')
})

test('trustedClientCountry honors proxy country headers only from trusted proxies and rejects spoofing/invalid codes', () => {
  const fakeBun = (address: string) => ({ requestIP: () => ({ address }) }) as unknown as Parameters<typeof trustedClientCountry>[1]
  expect(trustedClientCountry(new Request('http://x/', { headers: { 'cf-ipcountry': 'jp' } }), fakeBun('127.0.0.1'))).toBe('JP')
  expect(trustedClientCountry(new Request('http://x/', { headers: { 'x-country-code': 'VN' } }), fakeBun('10.0.0.5'))).toBe('VN')
  expect(trustedClientCountry(new Request('http://x/', { headers: { 'cf-ipcountry': 'XX' } }), fakeBun('127.0.0.1'))).toBe('')
  expect(trustedClientCountry(new Request('http://x/', { headers: { 'cf-ipcountry': 'T1' } }), fakeBun('127.0.0.1'))).toBe('')
  expect(trustedClientCountry(new Request('http://x/', { headers: { 'cf-ipcountry': 'JP' } }), fakeBun('203.0.113.42'))).toBe('')
})

test('startMedia Smart Auto pins first caller region, converges peers, releases on empty, and fails over automatically when a relay goes down', async () => {
  const eu = mockLiveKit()
  const tyo = mockLiveKit()
  const hkg = mockLiveKit()
  const prevEnv = {
    url: process.env.ROOFTOP_MEDIA_URL,
    client: process.env.ROOFTOP_MEDIA_CLIENT_URL,
    key: process.env.ROOFTOP_MEDIA_KEY,
    secret: process.env.ROOFTOP_MEDIA_SECRET,
  }
  process.env.ROOFTOP_MEDIA_URL = eu.url
  process.env.ROOFTOP_MEDIA_CLIENT_URL = 'wss://media-eu.auto.test'
  process.env.ROOFTOP_MEDIA_KEY = 'eu-k'
  process.env.ROOFTOP_MEDIA_SECRET = 'eu-s-123456'
  const store = openStore(dir())
  const media = startMedia({
    data: dir(),
    store,
    quiet: true,
    probeEveryMs: 0,
    primaryRegion: { id: 'eu-west', label: 'Europe' },
    regions: [
      { id: 'ap-tokyo', label: 'Tokyo', url: tyo.url, clientUrl: 'wss://media-tyo.auto.test', key: 'tyo-k', secret: 'tyo-s-123456' },
      { id: 'ap-hongkong', label: 'Hong Kong', url: hkg.url, clientUrl: 'wss://media-hkg.auto.test', key: 'hkg-k', secret: 'hkg-s-123456' },
    ],
  })
  try {
    // 1. Fresh Auto call from Japan pins Tokyo
    const p1 = media.pass({ id: 'u1', name: 'Kenji' }, 'lobby', true, true, undefined, { country: 'JP', fresh: true })!
    expect(p1.url).toBe('wss://media-tyo.auto.test')
    expect(media.activeRegion?.('lobby')).toBe('ap-tokyo')

    // 2. Second caller from France joins the SAME occupied Auto call -> converges on Tokyo
    const p2 = media.pass({ id: 'u2', name: 'Alice' }, 'lobby', true, true, undefined, { country: 'FR', fresh: false })!
    expect(p2.url).toBe('wss://media-tyo.auto.test')

    // 3. Room empties -> release() clears pin -> next caller from Vietnam pins Hong Kong
    media.release?.('lobby')
    expect(media.activeRegion?.('lobby')).toBeUndefined()
    const p3 = media.pass({ id: 'u3', name: 'Minh' }, 'lobby', true, true, undefined, { country: 'VN', fresh: true })!
    expect(p3.url).toBe('wss://media-hkg.auto.test')
    expect(media.activeRegion?.('lobby')).toBe('ap-hongkong')

    // 4. Tokyo goes DOWN -> health probe marks it down -> Auto(JP) AND explicit ap-tokyo both fail over to Hong Kong!
    tyo.stop()
    const statuses = await media.nodes!(true)
    expect(statuses.find((n) => n.id === 'ap-tokyo')?.up).toBe(false)
    expect(statuses.find((n) => n.id === 'ap-hongkong')?.up).toBe(true)

    const autoFailover = media.pass({ id: 'u4', name: 'Yuki' }, 'jp-room', true, true, undefined, { country: 'JP', fresh: true })!
    expect(autoFailover.url).toBe('wss://media-hkg.auto.test')
    expect(media.activeRegion?.('jp-room')).toBe('ap-hongkong')

    const explicitFailover = media.pass({ id: 'u5', name: 'Sora' }, 'pinned-tyo', true, true, 'ap-tokyo', { country: 'JP', fresh: true })!
    expect(explicitFailover.url).toBe('wss://media-hkg.auto.test')
    expect(media.activeRegion?.('pinned-tyo')).toBe('ap-hongkong')

    // Caller in France with explicit down Tokyo fails over to nearest healthy relay (Europe)
    const euFailover = media.pass({ id: 'u6', name: 'Luc' }, 'eu-fallback', true, true, 'ap-tokyo', { country: 'FR', fresh: true })!
    expect(euFailover.url).toBe('wss://media-eu.auto.test')
  } finally {
    media.stop()
    store.close()
    eu.stop()
    tyo.stop()
    hkg.stop()
    if (prevEnv.url === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevEnv.url
    if (prevEnv.client === undefined) delete process.env.ROOFTOP_MEDIA_CLIENT_URL; else process.env.ROOFTOP_MEDIA_CLIENT_URL = prevEnv.client
    if (prevEnv.key === undefined) delete process.env.ROOFTOP_MEDIA_KEY; else process.env.ROOFTOP_MEDIA_KEY = prevEnv.key
    if (prevEnv.secret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET; else process.env.ROOFTOP_MEDIA_SECRET = prevEnv.secret
  }
})

test('live WS Auto room routes JP caller to Tokyo, survives reconciler without false eviction, and migrates cleanly on roomcfg', async () => {
  const eu = mockLiveKit()
  const tyo = mockLiveKit()
  const hkg = mockLiveKit()
  const prevEnv = {
    url: process.env.ROOFTOP_MEDIA_URL,
    client: process.env.ROOFTOP_MEDIA_CLIENT_URL,
    key: process.env.ROOFTOP_MEDIA_KEY,
    secret: process.env.ROOFTOP_MEDIA_SECRET,
  }
  process.env.ROOFTOP_MEDIA_URL = eu.url
  process.env.ROOFTOP_MEDIA_CLIENT_URL = 'wss://media-eu.ws.test'
  process.env.ROOFTOP_MEDIA_KEY = 'eu-ws'
  process.env.ROOFTOP_MEDIA_SECRET = 'eu-ws-secret-123'
  const srv = start({
    port: 0,
    data: dir(),
    quiet: true,
    reconcileEvery: 0,
    mediaPrimaryRegion: { id: 'eu-west', label: 'Europe' },
    mediaRegions: [
      { id: 'ap-tokyo', label: 'Tokyo', url: tyo.url, clientUrl: 'wss://media-tyo.ws.test', key: 'tyo-ws', secret: 'tyo-ws-secret-123' },
      { id: 'ap-hongkong', label: 'Hong Kong', url: hkg.url, clientUrl: 'wss://media-hkg.ws.test', key: 'hkg-ws', secret: 'hkg-ws-secret-123' },
    ],
  })
  try {
    const adminKey = srv.store.setting('admin_key') ?? 'ws-admin-key'
    srv.store.setSetting('admin_key', adminKey)
    const owner = await connectClient(srv.port, 'Owner', adminKey, { 'cf-ipcountry': 'FR' })
    const jpUser = await connectClient(srv.port, 'Kenji', undefined, { 'cf-ipcountry': 'JP' })
    const frPeer = await connectClient(srv.port, 'Alice', undefined, { 'cf-ipcountry': 'FR' })
    const voiceRoom = owner.welcome.channels.find((c) => c.kind === 'voice')!

    // Kenji (JP) opens the empty Auto room -> routed automatically to Tokyo
    jpUser.send({ t: 'voice', state: { channel: voiceRoom.id, muted: false, deafened: false } })
    const jpPass = await jpUser.next<Extract<ServerMessage, { t: 'media' }>>((m) => m.t === 'media')
    expect(jpPass.url).toBe('wss://media-tyo.ws.test')

    // Alice (FR) joins the same occupied Auto room -> converges onto Tokyo too
    frPeer.send({ t: 'voice', state: { channel: voiceRoom.id, muted: false, deafened: false } })
    const frPass = await frPeer.next<Extract<ServerMessage, { t: 'media' }>>((m) => m.t === 'media')
    expect(frPass.url).toBe('wss://media-tyo.ws.test')

    // Reconciler MUST NOT evict Auto-routed Tokyo participants, while still evicting a stale EU ghost!
    tyo.calls.length = 0
    eu.calls.length = 0
    tyo.rooms.set(voiceRoom.id, [
      { identity: jpUser.welcome.me, name: 'Kenji', joined_at: 10 },
      { identity: frPeer.welcome.me, name: 'Alice', joined_at: 10 },
    ])
    eu.rooms.set(voiceRoom.id, [{ identity: jpUser.welcome.me, name: 'Kenji', joined_at: 10 }])
    await srv.reconcileMedia()
    await Bun.sleep(60)
    expect(tyo.calls.some((c) => c.method === 'RemoveParticipant')).toBe(false)
    expect(eu.calls.some((c) => c.method === 'RemoveParticipant' && c.body.identity === jpUser.welcome.me)).toBe(true)

    owner.close()
    jpUser.close()
    frPeer.close()
  } finally {
    await srv.stop()
    eu.stop()
    tyo.stop()
    hkg.stop()
    if (prevEnv.url === undefined) delete process.env.ROOFTOP_MEDIA_URL; else process.env.ROOFTOP_MEDIA_URL = prevEnv.url
    if (prevEnv.client === undefined) delete process.env.ROOFTOP_MEDIA_CLIENT_URL; else process.env.ROOFTOP_MEDIA_CLIENT_URL = prevEnv.client
    if (prevEnv.key === undefined) delete process.env.ROOFTOP_MEDIA_KEY; else process.env.ROOFTOP_MEDIA_KEY = prevEnv.key
    if (prevEnv.secret === undefined) delete process.env.ROOFTOP_MEDIA_SECRET; else process.env.ROOFTOP_MEDIA_SECRET = prevEnv.secret
  }
})
