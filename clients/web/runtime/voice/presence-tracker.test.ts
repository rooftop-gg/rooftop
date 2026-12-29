import { describe, expect, test } from 'bun:test'
import { VoicePresenceTracker } from './presence-tracker'

const peers = (...names: string[]) => new Map(names.map((n) => [n.toLowerCase(), { name: n }]))

describe('VoicePresenceTracker', () => {
  test('emits normal join and leave diffs while online', () => {
    const tracker = new VoicePresenceTracker()
    expect(tracker.update('room:nuts:lounge', peers('Heri'), 1000)).toEqual({ joined: [], left: [] })
    expect(tracker.update('room:nuts:lounge', peers('Heri', 'Mat'), 2000)).toEqual({
      joined: [{ id: 'mat', name: 'Mat' }],
      left: [],
    })
    expect(tracker.update('room:nuts:lounge', peers('Mat'), 3000)).toEqual({
      joined: [],
      left: [{ id: 'heri', name: 'Heri' }],
    })
  })

  test('suppresses false leave/join chimes across a signaling WS drop and server restart', () => {
    const tracker = new VoicePresenceTracker()
    tracker.update('room:nuts:lounge', peers('Heri', 'Mat'), 1000)

    // Server restarts and drops WS -> client goes offline, then receives empty Welcome, then peers trickle back.
    tracker.markOffline()
    expect(tracker.update('room:nuts:lounge', peers(), 2000)).toEqual({ joined: [], left: [] })
    expect(tracker.update('room:nuts:lounge', peers('Heri'), 2500)).toEqual({ joined: [], left: [] })
    // A brand-new peer arriving during the reconnect window still chimes normally.
    expect(tracker.update('room:nuts:lounge', peers('Heri', 'Alice'), 2700)).toEqual({
      joined: [{ id: 'alice', name: 'Alice' }],
      left: [],
    })
    // Mat returns from the pre-restart session -> still silent.
    expect(tracker.update('room:nuts:lounge', peers('Heri', 'Alice', 'Mat'), 3100)).toEqual({ joined: [], left: [] })
    // Genuine leave after reconnect still fires.
    expect(tracker.update('room:nuts:lounge', peers('Alice', 'Mat'), 3500)).toEqual({
      joined: [],
      left: [{ id: 'heri', name: 'Heri' }],
    })
  })

  test('expires quiet suppression after quietMs so late returns chime again', () => {
    const tracker = new VoicePresenceTracker()
    tracker.update('room:nuts:lounge', peers('Heri'), 1000)
    tracker.markOffline()
    expect(tracker.update('room:nuts:lounge', peers(), 2000, 3000)).toEqual({ joined: [], left: [] })
    expect(tracker.update('room:nuts:lounge', peers('Heri'), 6000, 3000)).toEqual({
      joined: [{ id: 'heri', name: 'Heri' }],
      left: [],
    })
  })
})
