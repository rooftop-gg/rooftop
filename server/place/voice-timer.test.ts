import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { pass, passKey } from '../tests/testkit'
import type { Media } from '../calls/media'

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

function fakeMedia(): Media {
  return {
    on: true,
    external: false,
    pass: ({ id }, channel) => ({ url: 'ws://fake-media', token: `${id}:${channel}` }),
    remove: () => undefined,
    close: () => undefined,
    muteAudio: () => undefined,
    words: '',
    speak: () => undefined,
    listRooms: async () => [],
    listParticipants: async () => [],
    alive: async () => true,
    target: () => null,
    stop: () => undefined,
  }
}

async function person(port: number, name: string, extra: { admin?: string; pair?: CryptoKeyPair; host?: string; account?: string } = {}) {
  const pair = extra.pair ?? await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const account = extra.account ?? await mintLocalPass(port, name, { host: extra.host, pair })
  const socket = extra.host
    ? new WebSocket(`ws://localhost:${port}/ws`, { headers: { host: extra.host } } as unknown as string[])
    : new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => {
    inbox.push(JSON.parse(String(event.data)) as ServerMessage)
    wake?.()
  }
  const next = async <T extends ServerMessage['t']>(
    kind: T,
    match: (message: Of<T>) => boolean = () => true,
    timeoutMs = 3000,
  ): Promise<Of<T>> => {
    const end = Date.now() + timeoutMs
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no "${kind}" came`)
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 20)
      })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    pair.privateKey,
    new TextEncoder().encode(challenge.nonce),
  )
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
  return { socket, next, send, welcome, pair }
}

describe('voice channel live session timer (voiceStartedAt)', () => {
  test('starts on first occupant, persists across joins/leaves, switches cleanly, and resets when empty', async () => {
    const data = mkdtempSync(join(tmpdir(), 'rooftop-vtimer-'))
    let fakeNow = 1_750_000_000_000
    const server = start({
      port: 0,
      data,
      media: fakeMedia(),
      quiet: true,
      afkCheckIntervalMs: 0,
      now: () => fakeNow,
      voiceGraceMs: 120,
    })
    server.store.setSetting('admin_key', 'k')
    try {
      const alice = await person(server.port, 'Alice', { admin: 'k' })
      const bob = await person(server.port, 'Bob')

      // Create a second voice room so we can test room-to-room switching.
      alice.send({ t: 'channel', op: 'create', kind: 'voice', name: 'Squad' })
      const created = await alice.next('channels', (m) => m.channels.some((c) => c.name === 'Squad'))
      const voiceRooms = created.channels.filter((c) => c.kind === 'voice')
      expect(voiceRooms.length).toBeGreaterThanOrEqual(2)
      const roomA = voiceRooms[0]!
      const roomB = voiceRooms.find((c) => c.name === 'Squad')!

      // Empty voice rooms never advertise voiceStartedAt.
      expect(roomA.voiceStartedAt).toBeUndefined()
      expect(roomB.voiceStartedAt).toBeUndefined()

      // 1. Alice joins roomA at t0 -> voiceStartedAt = t0 broadcast to everyone.
      const t0 = fakeNow
      alice.send({ t: 'voice', state: { channel: roomA.id, muted: false, deafened: false } })
      const chAfterAlice = await bob.next('channels', (m) => m.channels.some((c) => c.id === roomA.id && c.voiceStartedAt === t0))
      expect(chAfterAlice.channels.find((c) => c.id === roomA.id)?.voiceStartedAt).toBe(t0)
      expect(chAfterAlice.channels.find((c) => c.id === roomB.id)?.voiceStartedAt).toBeUndefined()

      // 2. Bob joins roomA 30s later -> roomA keeps original t0 (does NOT reset).
      fakeNow += 30_000
      bob.send({ t: 'voice', state: { channel: roomA.id, muted: false, deafened: false } })
      await alice.next('member', (m) => m.member.id === bob.welcome.me && m.member.voice?.channel === roomA.id)

      // A third viewer connecting mid-session receives the original t0 in welcome.channels.
      const charlie = await person(server.port, 'Charlie')
      expect(charlie.welcome.channels.find((c) => c.id === roomA.id)?.voiceStartedAt).toBe(t0)

      // 3. Alice leaves roomA while Bob stays -> timer stays at t0.
      fakeNow += 15_000
      alice.send({ t: 'voice', state: null })
      await bob.next('member', (m) => m.member.id === alice.welcome.me && !m.member.voice)
      const dave = await person(server.port, 'Dave')
      expect(dave.welcome.channels.find((c) => c.id === roomA.id)?.voiceStartedAt).toBe(t0)

      // 4. Bob switches directly from roomA (now empty) to empty roomB at t1 -> roomA clears, roomB starts at t1.
      fakeNow += 20_000
      const t1 = fakeNow
      bob.send({ t: 'voice', state: { channel: roomB.id, muted: false, deafened: false } })
      const chAfterSwitch = await charlie.next(
        'channels',
        (m) => m.channels.find((c) => c.id === roomA.id)?.voiceStartedAt === undefined
          && m.channels.find((c) => c.id === roomB.id)?.voiceStartedAt === t1,
      )
      expect(chAfterSwitch.channels.find((c) => c.id === roomA.id)?.voiceStartedAt).toBeUndefined()
      expect(chAfterSwitch.channels.find((c) => c.id === roomB.id)?.voiceStartedAt).toBe(t1)

      // 5. Bob's socket drops -> grace window holds voiceStartedAt until grace expires, then clears it.
      bob.socket.close()
      const chAfterGrace = await charlie.next(
        'channels',
        (m) => m.channels.find((c) => c.id === roomB.id)?.voiceStartedAt === undefined,
        3000,
      )
      expect(chAfterGrace.channels.find((c) => c.id === roomB.id)?.voiceStartedAt).toBeUndefined()

      alice.socket.close()
      charlie.socket.close()
      dave.socket.close()
    } finally {
      server.stop()
      rmSync(data, { recursive: true, force: true })
    }
  })

  test('graceful restart preserves active voice seats, room timer, status, and expires non-returning seats', async () => {
    const data = mkdtempSync(join(tmpdir(), 'rooftop-vrestart-'))
    let fakeNow = 1_750_000_000_000
    let server = start({
      port: 0,
      data,
      quiet: true,
      media: fakeMedia(),
      voiceGraceMs: 450,
      now: () => fakeNow,
      afkCheckIntervalMs: 0,
      reconcileEvery: 0,
    })
    try {
      const alice = await person(server.port, 'Alice')
      const bob = await person(server.port, 'Bob')
      const room = alice.welcome.channels.find((c) => c.kind === 'voice')!
      const t0 = fakeNow

      alice.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
      await bob.next('channels', (m) => m.channels.some((c) => c.id === room.id && c.voiceStartedAt === t0))
      fakeNow += 45_000
      bob.send({ t: 'voice', state: { channel: room.id, muted: true, deafened: false } })
      await alice.next('member', (m) => m.member.id === bob.welcome.me && m.member.voice?.channel === room.id)

      // Graceful server restart 2 minutes into the session.
      fakeNow += 120_000
      await server.stop()
      fakeNow += 100
      server = start({
        port: 0,
        data,
        quiet: true,
        media: fakeMedia(),
        voiceGraceMs: 450,
        now: () => fakeNow,
        afkCheckIntervalMs: 0,
        reconcileEvery: 0,
      })

      // Alice reconnects with her same device key: Welcome already shows both seats (no reconnecting flicker) and original t0!
      const aliceBack = await person(server.port, 'Alice', { pair: alice.pair })
      const restoredRoom = aliceBack.welcome.channels.find((c) => c.id === room.id)
      expect(restoredRoom?.voiceStartedAt).toBe(t0)
      const aliceMember = aliceBack.welcome.members.find((m) => m.id === alice.welcome.me)
      const bobMember = aliceBack.welcome.members.find((m) => m.id === bob.welcome.me)
      expect(aliceMember?.voice?.channel).toBe(room.id)
      expect(aliceMember?.voice?.reconnecting).toBeUndefined()
      expect(bobMember?.voice?.channel).toBe(room.id)
      expect(bobMember?.voice?.reconnecting).toBeUndefined()

      // Alice resumes her voice seat -> voiceStartedAt MUST stay at t0 (never reset!).
      fakeNow += 50
      aliceBack.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false }, resume: true })
      await aliceBack.next('media')

      // Bob never reconnects -> after grace expires, Bob leaves cleanly while Alice keeps t0!
      const bobLeft = await aliceBack.next('member', (m) => m.member.id === bob.welcome.me && !m.member.voice, 3000)
      expect(bobLeft.member.voice).toBeUndefined()
      const charlie = await person(server.port, 'Charlie')
      expect(charlie.welcome.channels.find((c) => c.id === room.id)?.voiceStartedAt).toBe(t0)

      // Once Alice leaves too, voiceStartedAt clears normally.
      aliceBack.send({ t: 'voice', state: null })
      const cleared = await charlie.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.voiceStartedAt === undefined)
      expect(cleared.channels.find((c) => c.id === room.id)?.voiceStartedAt).toBeUndefined()

      aliceBack.socket.close()
      charlie.socket.close()
    } finally {
      await server.stop()
      rmSync(data, { recursive: true, force: true })
    }
  })

  test('hosted spaces with active voice rooms eagerly restore seats and voiceStartedAt across restart', async () => {
    const data = mkdtempSync(join(tmpdir(), 'rooftop-hrestart-'))
    const DOMAIN = 'places.test'
    const HUB = `hub.${DOMAIN}`
    let fakeNow = 1_750_000_000_000
    let server = start({
      port: 0,
      data,
      quiet: true,
      media: fakeMedia(),
      places: DOMAIN,
      main: 'hub',
      accountKey: passKey,
      voiceGraceMs: 2000,
      now: () => fakeNow,
      afkCheckIntervalMs: 0,
      reconcileEvery: 0,
    })
    try {
      const alice = await person(server.port, 'Alice', { host: HUB, account: await pass('a-alice', 'Alice', HUB) })
      const room = alice.welcome.channels.find((c) => c.kind === 'voice')!
      const t0 = fakeNow
      alice.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
      await alice.next('media')
      fakeNow += 90_000

      await server.stop()
      fakeNow += 100
      server = start({
        port: 0,
        data,
        quiet: true,
        media: fakeMedia(),
        places: DOMAIN,
        main: 'hub',
        accountKey: passKey,
        voiceGraceMs: 2000,
        now: () => fakeNow,
        afkCheckIntervalMs: 0,
        reconcileEvery: 0,
      })

      // Hub was eagerly reopened at boot before any socket reconnected!
      expect(server.openSpaces()).toContain('hub')
      const viewer = await person(server.port, 'Viewer', { host: HUB, account: await pass('a-viewer', 'Viewer', HUB) })
      expect(viewer.welcome.channels.find((c) => c.id === room.id)?.voiceStartedAt).toBe(t0)
      expect(viewer.welcome.members.find((m) => m.id === alice.welcome.me)?.voice?.channel).toBe(room.id)
      viewer.socket.close()
    } finally {
      await server.stop()
      rmSync(data, { recursive: true, force: true })
    }
  })
})
