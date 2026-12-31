import { describe, expect, test } from 'bun:test'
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
