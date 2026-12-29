import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { openStore } from './store'

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-watch-persist-'))
  folders.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

async function connect(port: number, name: string, extra: { pair?: CryptoKeyPair; admin?: string } = {}) {
  const keys = extra.pair ?? (await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify']))
  const { x, y } = await crypto.subtle.exportKey('jwk', keys.publicKey)
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => {
    inbox.push(JSON.parse(String(event.data)) as ServerMessage)
    wake?.()
  }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 40)
      })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const account = await mintLocalPass(port, name, { pair: keys })
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(challenge.nonce))
  send({
    t: 'hello',
    protocol: PROTOCOL,
    key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
    signature: Buffer.from(signed).toString('base64url'),
    name,
    ...(account ? { account } : {}),
    ...(extra.admin ? { admin: extra.admin } : {}),
  })
  const welcome = await next('welcome')
  return { socket, next, send, pair: keys, welcome }
}

test('active Watch Together session, queue, position, and Radio survive a server restart and clear on stop', async () => {
  const data = folder()
  const server1 = start({ port: 0, data, quiet: true })
  server1.store.setSetting('admin_key', 'test-admin-key')
  let voiceA = ''
  let voiceB = ''
  let pair: CryptoKeyPair
  try {
    const ada = await connect(server1.port, 'Ada', { admin: 'test-admin-key' })
    pair = ada.pair
    voiceA = ada.welcome.channels.find((c) => c.kind === 'voice')!.id
    ada.send({ t: 'channel', op: 'create', name: 'Radio Room', kind: 'voice' })
    const chans = await ada.next('channels', (m) => m.channels.some((c) => c.name === 'Radio Room'))
    voiceB = chans.channels.find((c) => c.name === 'Radio Room')!.id

    ada.send({ t: 'watch', channel: voiceA, op: 'start', videoId: '2g5Hz17C4is', title: 'Track 1' })
    await ada.next('watch', (m) => m.channel === voiceA && m.watch?.videoId === '2g5Hz17C4is')
    ada.send({ t: 'watch', channel: voiceA, op: 'queue_add', videoId: 'M7lc1UVf-VE', title: 'Track 2' })
    await ada.next('watch', (m) => m.channel === voiceA && m.watch?.queue.length === 1)
    ada.send({ t: 'watch', channel: voiceA, op: 'queue_add', videoId: 'dQw4w9WgXcQ', title: 'Track 3' })
    const started = await ada.next('watch', (m) => m.channel === voiceA && m.watch?.queue.length === 2)
    expect(started.watch?.queue.map((q) => q.videoId)).toEqual(['M7lc1UVf-VE', 'dQw4w9WgXcQ'])

    ada.send({ t: 'watch', channel: voiceA, op: 'seek', atMs: 45_000 })
    const sought = await ada.next('watch', (m) => m.channel === voiceA && m.watch?.atMs === 45_000)
    expect(sought.watch?.playing).toBe(true)

    ada.send({ t: 'radio', channel: voiceB, op: 'start', url: 'https://ice1.somafm.com/groovesalad-128-mp3', title: 'Groove Salad' })
    const radioOn = await ada.next('radio', (m) => m.channel === voiceB && m.radio?.title === 'Groove Salad')
    expect(radioOn.radio?.url).toBe('https://ice1.somafm.com/groovesalad-128-mp3')
    ada.socket.close()
  } finally {
    await server1.stop()
  }

  // Restart server on the same data directory (simulates a live deploy restart)
  const server2 = start({ port: 0, data, quiet: true })
  try {
    const ada2 = await connect(server2.port, 'Ada', { pair: pair! })
    const restoredWatch = ada2.welcome.channels.find((c) => c.id === voiceA)?.watch
    expect(restoredWatch?.videoId).toBe('2g5Hz17C4is')
    expect(restoredWatch?.title).toBe('Track 1')
    expect(restoredWatch?.playing).toBe(true)
    expect(restoredWatch?.atMs).toBeGreaterThanOrEqual(45_000)
    expect(restoredWatch?.atMs).toBeLessThan(48_000)
    expect(restoredWatch?.queue.map((q) => q.videoId)).toEqual(['M7lc1UVf-VE', 'dQw4w9WgXcQ'])

    const restoredRadio = ada2.welcome.channels.find((c) => c.id === voiceB)?.radio
    expect(restoredRadio?.title).toBe('Groove Salad')
    expect(restoredRadio?.url).toBe('https://ice1.somafm.com/groovesalad-128-mp3')

    // Explicitly stopping Watch and Radio clears persistence so they do not resurrect on the next restart.
    ada2.send({ t: 'watch', channel: voiceA, op: 'stop' })
    await ada2.next('watch', (m) => m.channel === voiceA && m.watch === null)
    ada2.send({ t: 'radio', channel: voiceB, op: 'stop' })
    await ada2.next('radio', (m) => m.channel === voiceB && m.radio === null)
    ada2.socket.close()
  } finally {
    await server2.stop()
  }

  const server3 = start({ port: 0, data, quiet: true })
  try {
    const ada3 = await connect(server3.port, 'Ada', { pair: pair! })
    expect(ada3.welcome.channels.find((c) => c.id === voiceA)?.watch ?? null).toBeNull()
    expect(ada3.welcome.channels.find((c) => c.id === voiceB)?.radio ?? null).toBeNull()
    ada3.socket.close()
  } finally {
    await server3.stop()
  }
})

test('long-running video preserves exact elapsed position across deploy restart and pauses at shutdown position after long outage', async () => {
  const data = folder()
  const server1 = start({ port: 0, data, quiet: true })
  server1.store.setSetting('admin_key', 'test-admin-key')
  let voiceA = ''
  let pair: CryptoKeyPair
  try {
    const ada = await connect(server1.port, 'Ada', { admin: 'test-admin-key' })
    pair = ada.pair
    voiceA = ada.welcome.channels.find((c) => c.kind === 'voice')!.id
    ada.socket.close()
  } finally {
    await server1.stop()
  }

  // Case 1: Quick deploy restart (< 2 min downtime) keeps a 50-minute movie playing at ~50:00 (NOT paused at 0:00!)
  const fiftyMinAgo = Date.now() - 50 * 60_000
  const seed1 = openStore(data)
  seed1.setSetting(
    'watch_sessions_v1',
    JSON.stringify({
      savedAt: Date.now(),
      sessions: {
        [voiceA]: {
          videoId: '2g5Hz17C4is',
          title: 'Long Movie',
          playing: true,
          atMs: 0,
          updatedAt: fiftyMinAgo,
          by: 'Ada',
          queue: [],
        },
      },
    }),
  )
  seed1.close()

  const server2 = start({ port: 0, data, quiet: true })
  try {
    const ada2 = await connect(server2.port, 'Ada', { pair: pair! })
    const restored = ada2.welcome.channels.find((c) => c.id === voiceA)?.watch
    expect(restored?.playing).toBe(true)
    expect(restored?.updatedAt).toBe(fiftyMinAgo)
    ada2.socket.close()
  } finally {
    await server2.stop()
  }

  // Case 2: Long server outage (> 2 min downtime) pauses at the 50:00 shutdown position instead of rewinding to 0:00.
  const tenMinAgo = Date.now() - 10 * 60_000
  const seed2 = openStore(data)
  seed2.setSetting(
    'watch_sessions_v1',
    JSON.stringify({
      savedAt: tenMinAgo,
      sessions: {
        [voiceA]: {
          videoId: '2g5Hz17C4is',
          title: 'Long Movie',
          playing: true,
          atMs: 0,
          updatedAt: tenMinAgo - 50 * 60_000,
          by: 'Ada',
          queue: [],
        },
      },
    }),
  )
  seed2.close()

  const server4 = start({ port: 0, data, quiet: true })
  try {
    const ada4 = await connect(server4.port, 'Ada', { pair: pair! })
    const paused = ada4.welcome.channels.find((c) => c.id === voiceA)?.watch
    expect(paused?.playing).toBe(false)
    expect(paused?.atMs).toBe(50 * 60_000)
    ada4.socket.close()
  } finally {
    await server4.stop()
  }

  // Case 3: Per-session touchedAt expiry drops an orphaned >6h session even when wrapper savedAt is fresh (recent deploy/other room).
  const eightHoursAgo = Date.now() - 8 * 3600_000
  const seed3 = openStore(data)
  seed3.setSetting(
    'watch_sessions_v1',
    JSON.stringify({
      savedAt: Date.now(),
      sessions: {
        [voiceA]: {
          touchedAt: eightHoursAgo,
          state: {
            videoId: '2g5Hz17C4is',
            title: 'Orphaned Track',
            playing: true,
            atMs: 0,
            updatedAt: Date.now(),
            by: 'Ada',
            queue: [],
          },
        },
      },
    }),
  )
  seed3.close()

  const server5 = start({ port: 0, data, quiet: true })
  try {
    const ada5 = await connect(server5.port, 'Ada', { pair: pair! })
    expect(ada5.welcome.channels.find((c) => c.id === voiceA)?.watch ?? null).toBeNull()
    ada5.socket.close()
  } finally {
    await server5.stop()
  }
})
