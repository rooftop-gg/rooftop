import { describe, expect, test } from 'bun:test'
import { VOICE_MLS_SUITE } from '../../../../shared/mls'
import type { ServerMessage } from '../../../../shared/protocol'
import { deriveVoiceMediaState, openMedia, pageWords } from './media'
import type { Call } from './types'

describe('voice media connection state', () => {
  test('returns idle when not in a voice call or channel', () => {
    expect(deriveVoiceMediaState({ on: false, resuming: false, roomConnected: false, lineOnline: true })).toBe('idle')
    expect(deriveVoiceMediaState({ on: false, resuming: true, roomConnected: true, lineOnline: false })).toBe('idle')
  })

  test('returns connecting while on=true before LiveKit room reaches connected state', () => {
    expect(deriveVoiceMediaState({ on: true, resuming: false, roomConnected: false, lineOnline: true })).toBe('connecting')
  })

  test('returns connected only once LiveKit room is genuinely connected and signalling is online', () => {
    expect(deriveVoiceMediaState({ on: true, resuming: false, roomConnected: true, lineOnline: true })).toBe('connected')
  })

  test('returns reconnecting when LiveKit is resuming or signalling dropped mid-call', () => {
    expect(deriveVoiceMediaState({ on: true, resuming: true, roomConnected: false, lineOnline: true })).toBe('reconnecting')
    expect(deriveVoiceMediaState({ on: true, resuming: true, roomConnected: true, lineOnline: true })).toBe('reconnecting')
    expect(deriveVoiceMediaState({ on: true, resuming: false, roomConnected: true, lineOnline: false })).toBe('reconnecting')
  })
})

describe('a room that refuses us', () => {
  /** A call going into `den`, before or after its media is there; what the server says is given by hand. */
  const joining = (room: unknown = null) => {
    let say: (message: ServerMessage) => void = () => undefined
    const ended: boolean[] = []
    const placeLine = {}
    const call = {
      on: true, channel: 'den', line: placeLine, placeLine, room, mediaAsked: false,
      net: { on: (handler: typeof say) => { say = handler }, onStatus: () => undefined },
      seat: { end: (tell: boolean) => { ended.push(tell); call.on = false; call.channel = null }, announce: () => undefined },
    } as unknown as Call
    openMedia(call)
    return { call, ended, say: (message: ServerMessage) => say(message) }
  }

  test('a hidden room, a ban or guests turned away: out of the call at once, and the server told, so no seat is left behind', () => {
    for (const code of ['private_room', 'banned_room', 'no_guests'] as const) {
      const { call, ended, say } = joining()
      say({ t: 'error', code })
      expect(call.channel).toBeNull()
      expect(ended).toEqual([true])
    }
  })

  test('a message refused elsewhere, or a refusal once connected, leaves the call alone', () => {
    const going = joining()
    going.say({ t: 'error', code: 'private_room', nonce: 'n1' })
    expect(going.call.channel).toBe('den')
    const live = joining({})
    live.say({ t: 'error', code: 'private_room' })
    expect(live.call.channel).toBe('den')
  })
})

test('a report on the keys says how long the server said nothing, and whether the page was hidden', () => {
  expect(pageWords({ heardAt: 1_000 }, 12_400.4, true)).toBe('line=11400ms hidden=yes')
  expect(pageWords({ heardAt: 0 }, 12_400, false)).toBe('line=never hidden=no')
})

test('a voice that cannot be read for want of its key has the line of the call checked, another trouble or our own does not', async () => {
  const heard = new Map<string, (...said: unknown[]) => void>()
  const us = { identity: 'zoe' }
  const kit = {
    Room: class {
      localParticipant = us
      remoteParticipants = new Map()
      on(event: string, run: (...said: unknown[]) => void) { heard.set(event, run); return this }
      connect() { return new Promise(() => undefined) }
    },
    RoomEvent: new Proxy({}, { get: (_, name) => name }), DisconnectReason: {}, LogLevel: {}, LoggerNames: {},
    isE2EESupported: () => true, setLogLevel: () => undefined, BaseKeyProvider: class {},
  }
  let checked = 0
  let say: (message: ServerMessage) => void = () => undefined
  const placeLine = { me: 'zoe', base: 'https://place.test', online: true, sendMls: () => true, check: () => { checked += 1 } }
  const call = {
    on: true, channel: 'den', line: placeLine, placeLine, room: null, kit, callGen: 1, livePeers: new Map(), viewers: new Map(), peers: new Map(),
    net: { on: (handler: typeof say) => { say = handler }, onStatus: () => undefined }, people: {}, changed: () => undefined,
  } as unknown as Call
  const real = globalThis.Worker
  globalThis.Worker = class { terminate() {} } as unknown as typeof Worker
  try {
    openMedia(call)
    say({ t: 'media', url: 'wss://media.test', token: 'pass', channel: 'den', e2eeSuite: VOICE_MLS_SUITE } as ServerMessage)
    for (let i = 0; i < 100 && !heard.has('EncryptionError'); i += 1) await new Promise((done) => setTimeout(done, 1))
    const fails = heard.get('EncryptionError')!
    fails(new Error('encryption state unknown for track TR_1, dropping frame'), { identity: 'bob' })
    fails(new Error('missing key at index 2 for participant zoe'), us)
    expect(checked).toBe(0)
    fails(new Error('missing key at index 2 for participant bob'), { identity: 'bob' })
    expect(checked).toBe(1)
  } finally {
    call.mlsController?.dispose()
    globalThis.Worker = real
  }
})
