import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PROTOCOL,
  cleanAfkTimeoutSecs,
  isAfkChannel,
  type ClientMessage,
  type ServerMessage,
} from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import type { Media } from '../calls/media'

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

function fakeMedia(): Media {
  const muted: Array<{ room: string; id: string; muted: boolean }> = []
  return {
    on: true,
    external: false,
    pass: ({ id }, channel) => ({ url: 'ws://fake-media', token: `${id}:${channel}` }),
    remove: () => undefined,
    close: () => undefined,
    muteAudio: (room, id, m) => { muted.push({ room, id, muted: m }) },
    words: '',
    speak: () => undefined,
    listRooms: async () => [],
    listParticipants: async () => [],
    alive: async () => true,
    target: () => null,
    stop: () => undefined,
  }
}

async function person(port: number, name: string, extra: { admin?: string } = {}) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const account = await mintLocalPass(port, name, { pair })
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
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
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 20)
      })
    }
  }
  const has = (kind: ServerMessage['t']): boolean => inbox.some((m) => m.t === kind)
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
  return { socket, next, has, send, welcome }
}

describe('configurable server AFK channel & auto-move', () => {
  test('isAfkChannel matches configured afkChannelId OR legacy AFK name', () => {
    expect(isAfkChannel({ id: 'v1', name: 'AFK' }, null)).toBe(true)
    expect(isAfkChannel({ id: 'v2', name: 'Chill' }, { afkChannelId: 'v2' })).toBe(true)
    expect(isAfkChannel({ id: 'v3', name: 'Chill' }, { afkChannelId: 'v2' })).toBe(false)
    expect(isAfkChannel(null, { afkChannelId: 'v2' })).toBe(false)

    expect(cleanAfkTimeoutSecs(0)).toBe(0)
    expect(cleanAfkTimeoutSecs(300)).toBe(300)
    expect(cleanAfkTimeoutSecs(3600)).toBe(3600)
    expect(cleanAfkTimeoutSecs(42)).toBeNull()
    expect(cleanAfkTimeoutSecs('300')).toBeNull()
  })

  test('permissions, validation, persistence across restart, and channel deletion cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-afk-persist-'))
    let srv = start({ data: dir, port: 0, quiet: true, media: fakeMedia(), afkCheckIntervalMs: 0 })
    srv.store.setSetting('admin_key', 'k')
    try {
      const admin = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')

      // Create a custom voice channel named "Salle de pause" and a text channel
      admin.send({ t: 'channel', op: 'create', name: 'Salle de pause', kind: 'voice' })
      const chans1 = await admin.next('channels')
      const pauseRoom = chans1.channels.find((c) => c.kind === 'voice' && c.name === 'Salle de pause')!
      const textChan = chans1.channels.find((c) => c.kind === 'text')!
      expect(pauseRoom).toBeTruthy()
      expect(textChan).toBeTruthy()

      // Regular member cannot change AFK settings
      member.send({ t: 'settings', afkChannelId: pauseRoom.id, afkTimeoutSecs: 300 })
      expect((await member.next('error')).code).toBe('forbidden')

      // Invalid channel (text channel or missing) rejected
      admin.send({ t: 'settings', afkChannelId: textChan.id })
      expect((await admin.next('error')).code).toBe('bad')
      admin.send({ t: 'settings', afkChannelId: 'nonexistent-room' })
      expect((await admin.next('error')).code).toBe('bad')

      // Invalid timeout rejected
      admin.send({ t: 'settings', afkTimeoutSecs: 123 })
      expect((await admin.next('error')).code).toBe('bad')

      // Valid settings persist and broadcast to everyone
      admin.send({ t: 'settings', afkChannelId: pauseRoom.id, afkTimeoutSecs: 300 })
      const infoAdmin = await admin.next('info', (m) => m.info.afkChannelId === pauseRoom.id)
      const infoMember = await member.next('info', (m) => m.info.afkChannelId === pauseRoom.id)
      expect(infoAdmin.info.afkChannelId).toBe(pauseRoom.id)
      expect(infoAdmin.info.afkTimeoutSecs).toBe(300)
      expect(infoMember.info.afkChannelId).toBe(pauseRoom.id)
      expect(infoMember.info.afkTimeoutSecs).toBe(300)

      admin.socket.close()
      member.socket.close()
      await srv.stop()

      // Restart server on same data directory: AFK config must persist
      srv = start({ data: dir, port: 0, quiet: true, media: fakeMedia(), afkCheckIntervalMs: 0 })
      const rejoined = await person(srv.port, 'Charlie')
      expect(rejoined.welcome.info.afkChannelId).toBe(pauseRoom.id)
      expect(rejoined.welcome.info.afkTimeoutSecs).toBe(300)

      // Configured AFK channel force-mutes joining members even though its name isn't "AFK"
      rejoined.send({
        t: 'voice',
        state: { channel: pauseRoom.id, muted: false, deafened: false },
      })
      const seated = await rejoined.next(
        'member',
        (m) => m.member.id === rejoined.welcome.me && m.member.voice?.channel === pauseRoom.id,
      )
      expect(seated.member.voice?.muted).toBe(true)

      // Deleting the configured AFK channel clears afkChannelId automatically
      srv.store.setSetting('admin_key', 'k2')
      const admin2 = await person(srv.port, 'Alice2', { admin: 'k2' })
      admin2.send({ t: 'channel', op: 'delete', id: pauseRoom.id })
      const clearedInfo = await rejoined.next('info', (m) => !m.info.afkChannelId)
      expect(clearedInfo.info.afkChannelId).toBeUndefined()

      admin2.socket.close()
      rejoined.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('deterministic AFK auto-move moves idle users and spares active, streaming, camera, and already-AFK users', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-afk-automove-'))
    let fakeNow = 1_000_000
    const srv = start({
      data: dir,
      port: 0,
      quiet: true,
      media: fakeMedia(),
      now: () => fakeNow,
      afkCheckIntervalMs: 0,
    })
    srv.store.setSetting('admin_key', 'k')
    try {
      const admin = await person(srv.port, 'Admin', { admin: 'k' })
      const idleUser = await person(srv.port, 'IdleBob')
      const activeUser = await person(srv.port, 'ActiveCarol')
      const streamer = await person(srv.port, 'StreamDave')
      const camUser = await person(srv.port, 'CamEve')

      // Create main voice room + custom AFK room
      admin.send({ t: 'channel', op: 'create', name: 'Gaming', kind: 'voice' })
      const c1 = await admin.next('channels')
      const gaming = c1.channels.find((c) => c.kind === 'voice' && c.name === 'Gaming')!

      admin.send({ t: 'channel', op: 'create', name: 'Pause Café', kind: 'voice' })
      const c2 = await admin.next('channels')
      const afkRoom = c2.channels.find((c) => c.kind === 'voice' && c.name === 'Pause Café')!

      // Configure AFK channel + 60s timeout
      admin.send({ t: 'settings', afkChannelId: afkRoom.id, afkTimeoutSecs: 60 })
      await admin.next('info', (m) => m.info.afkChannelId === afkRoom.id && m.info.afkTimeoutSecs === 60)

      // Everyone joins Gaming at t = 1_000_000
      idleUser.send({ t: 'voice', state: { channel: gaming.id, muted: false, deafened: false } })
      await idleUser.next('media')

      activeUser.send({ t: 'voice', state: { channel: gaming.id, muted: false, deafened: false } })
      await activeUser.next('media')

      streamer.send({ t: 'voice', state: { channel: gaming.id, muted: false, deafened: false, screen: true } })
      await streamer.next('media')

      camUser.send({ t: 'voice', state: { channel: gaming.id, muted: false, deafened: false, cam: true } })
      await camUser.next('media')

      // Advance 30s (below 60s threshold): nobody moved
      fakeNow += 30_000
      expect(srv.checkAfk()).toBe(0)

      // ActiveCarol sends a voice_activity heartbeat at t + 45s
      fakeNow += 15_000
      activeUser.send({ t: 'voice_activity' })
      await new Promise((r) => setTimeout(r, 30))

      // Advance to t + 65s (IdleBob has been idle 65s > 60s; ActiveCarol only 20s; Dave streaming; Eve cam)
      fakeNow += 20_000
      const movedCount = srv.checkAfk()
      expect(movedCount).toBe(1)

      const moveMsg = await idleUser.next('move')
      expect(moveMsg.channel).toBe(afkRoom.id)
      expect(moveMsg.afk).toBe(true)

      // None of the other users received a move
      await new Promise((r) => setTimeout(r, 40))
      expect(activeUser.has('move')).toBe(false)
      expect(streamer.has('move')).toBe(false)
      expect(camUser.has('move')).toBe(false)

      // IdleBob walks into afkRoom; advancing another 120s should NOT move IdleBob again
      idleUser.send({ t: 'voice', state: { channel: afkRoom.id, muted: true, deafened: false } })
      await idleUser.next('media')

      fakeNow += 120_000
      // Now ActiveCarol (idle 140s) should be moved, while IdleBob (already in AFK), Dave (streaming), and Eve (cam) are untouched
      expect(srv.checkAfk()).toBe(1)
      const carolMove = await activeUser.next('move')
      expect(carolMove.channel).toBe(afkRoom.id)
      expect(carolMove.afk).toBe(true)

      await new Promise((r) => setTimeout(r, 40))
      expect(idleUser.has('move')).toBe(false)
      expect(streamer.has('move')).toBe(false)
      expect(camUser.has('move')).toBe(false)

      admin.socket.close()
      idleUser.socket.close()
      activeUser.socket.close()
      streamer.socket.close()
      camUser.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('exempts muteOnJoin ("Vocal calme") channels from AFK auto-move while still moving normal voice channels', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-afk-quiet-'))
    let fakeNow = 2_000_000
    const srv = start({
      data: dir,
      port: 0,
      quiet: true,
      media: fakeMedia(),
      now: () => fakeNow,
      afkCheckIntervalMs: 0,
    })
    srv.store.setSetting('admin_key', 'k')
    try {
      const admin = await person(srv.port, 'Admin', { admin: 'k' })
      const quietListener = await person(srv.port, 'ChillAlice')
      const normalIdle = await person(srv.port, 'NormalBob')

      // Create a normal voice channel, a "Vocal calme" (muteOnJoin) voice channel, and an AFK channel
      admin.send({ t: 'channel', op: 'create', name: 'Gaming', kind: 'voice' })
      const c1 = await admin.next('channels')
      const normalRoom = c1.channels.find((c) => c.kind === 'voice' && c.name === 'Gaming')!

      admin.send({ t: 'channel', op: 'create', name: 'Vocal calme', kind: 'voice', muteOnJoin: true })
      const c2 = await admin.next('channels')
      const quietRoom = c2.channels.find((c) => c.kind === 'voice' && c.name === 'Vocal calme')!
      expect(quietRoom.muteOnJoin).toBe(true)

      admin.send({ t: 'channel', op: 'create', name: 'Pause Café', kind: 'voice' })
      const c3 = await admin.next('channels')
      const afkRoom = c3.channels.find((c) => c.kind === 'voice' && c.name === 'Pause Café')!

      // Configure AFK channel + 60s timeout
      admin.send({ t: 'settings', afkChannelId: afkRoom.id, afkTimeoutSecs: 60 })
      await admin.next('info', (m) => m.info.afkChannelId === afkRoom.id && m.info.afkTimeoutSecs === 60)

      // ChillAlice joins the muteOnJoin channel; NormalBob joins the normal voice channel
      quietListener.send({ t: 'voice', state: { channel: quietRoom.id, muted: true, deafened: false } })
      await quietListener.next('media')

      normalIdle.send({ t: 'voice', state: { channel: normalRoom.id, muted: false, deafened: false } })
      await normalIdle.next('media')

      // Advance past the 60s AFK timeout
      fakeNow += 90_000
      expect(srv.checkAfk()).toBe(1)

      const moveMsg = await normalIdle.next('move')
      expect(moveMsg.channel).toBe(afkRoom.id)
      expect(moveMsg.afk).toBe(true)

      // ChillAlice in the muteOnJoin ("Vocal calme") channel must NOT be moved
      await new Promise((r) => setTimeout(r, 40))
      expect(quietListener.has('move')).toBe(false)

      // NormalBob walks into afkRoom; advancing another 5 minutes still leaves ChillAlice untouched in Vocal calme
      normalIdle.send({ t: 'voice', state: { channel: afkRoom.id, muted: true, deafened: false } })
      await normalIdle.next('media')

      fakeNow += 300_000
      expect(srv.checkAfk()).toBe(0)
      await new Promise((r) => setTimeout(r, 40))
      expect(quietListener.has('move')).toBe(false)

      admin.socket.close()
      quietListener.socket.close()
      normalIdle.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('micLocked Chill room forces muted voice, blocks unmute, exempts AFK auto-move, and keeps Radio/Watch working', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-chill-miclock-'))
    let fakeNow = 3_000_000
    const srv = start({
      data: dir,
      port: 0,
      quiet: true,
      media: fakeMedia(),
      now: () => fakeNow,
      afkCheckIntervalMs: 0,
    })
    srv.store.setSetting('admin_key', 'k')
    try {
      const admin = await person(srv.port, 'Admin', { admin: 'k' })
      const listener = await person(srv.port, 'ChillUser')

      admin.send({ t: 'channel', op: 'create', name: 'Chill Lo-Fi', kind: 'voice', micLocked: true })
      const c1 = await admin.next('channels')
      const chillRoom = c1.channels.find((c) => c.kind === 'voice' && c.name === 'Chill Lo-Fi')!
      expect(chillRoom.micLocked).toBe(true)
      expect(chillRoom.muteOnJoin).toBe(true)

      admin.send({ t: 'channel', op: 'create', name: 'AFK', kind: 'voice' })
      const c2 = await admin.next('channels')
      const afkRoom = c2.channels.find((c) => c.kind === 'voice' && c.name === 'AFK')!
      admin.send({ t: 'settings', afkChannelId: afkRoom.id, afkTimeoutSecs: 60 })
      await admin.next('info', (m) => m.info.afkChannelId === afkRoom.id)

      // Even if a client sends muted:false on join, the server enforces muted:true in a micLocked room.
      listener.send({ t: 'voice', state: { channel: chillRoom.id, muted: false, deafened: false } })
      await listener.next('media')
      const selfState = await admin.next('member', (m) => m.member.name === 'ChillUser' && m.member.voice?.channel === chillRoom.id)
      expect(selfState.member.voice?.muted).toBe(true)

      // Watch Together still works in a micLocked Chill room (unlike AFK).
      admin.send({ t: 'watch', channel: chillRoom.id, op: 'start', videoId: '2g5Hz17C4is', title: 'Chill Mix' })
      const started = await admin.next('watch', (m) => m.channel === chillRoom.id && m.watch?.videoId === '2g5Hz17C4is')
      expect(started.watch?.title).toBe('Chill Mix')

      // AFK auto-move must NOT evict listeners from a micLocked Chill room.
      fakeNow += 180_000
      expect(srv.checkAfk()).toBe(0)

      // Toggling micLocked on an active normal room immediately mutes seated speakers.
      admin.send({ t: 'channel', op: 'create', name: 'Lounge Live', kind: 'voice' })
      const c3 = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'Lounge Live'))
      const liveRoom = c3.channels.find((c) => c.kind === 'voice' && c.name === 'Lounge Live')!
      listener.send({ t: 'voice', state: { channel: liveRoom.id, muted: false, deafened: false } })
      await listener.next('media')
      const talking = await admin.next('member', (m) => m.member.name === 'ChillUser' && m.member.voice?.channel === liveRoom.id)
      expect(talking.member.voice?.muted).toBe(false)

      admin.send({ t: 'roomcfg', channel: liveRoom.id, micLocked: true })
      const lockedMember = await admin.next('member', (m) => m.member.name === 'ChillUser' && m.member.voice?.channel === liveRoom.id && m.member.voice?.muted === true)
      expect(lockedMember.member.voice?.muted).toBe(true)

      admin.socket.close()
      listener.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
