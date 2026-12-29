import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createRadioEngine } from './radio-engine'
import type { Channel, RadioState } from '../../shared/protocol'

class FakeAudio {
  src = ''
  preload = ''
  volume = 1
  muted = false
  paused = true
  playCalls = 0
  pauseCalls = 0
  private listeners = new Map<string, Array<() => void>>()
  addEventListener(ev: string, fn: () => void) {
    const list = this.listeners.get(ev) ?? []
    list.push(fn)
    this.listeners.set(ev, list)
  }
  play() {
    this.playCalls += 1
    this.paused = false
    for (const fn of this.listeners.get('playing') ?? []) fn()
    return Promise.resolve()
  }
  pause() {
    this.pauseCalls += 1
    this.paused = true
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = ''
  }
  load() {}
}

const origAudio = globalThis.Audio

const lofi: RadioState = {
  url: 'https://play.streamafrica.net/lofiradio',
  presetId: 'lofi',
  title: 'Lo-Fi Radio · Chill Beats',
  genre: 'Lo-Fi',
  by: 'Alex',
  hostOnly: true,
  startedAt: 1,
}

const fip: RadioState = {
  url: 'https://icecast.radiofrance.fr/fip-midfi.mp3',
  presetId: 'fip',
  title: 'FIP · Radio France',
  genre: 'Éclectique',
  by: 'Alex',
  hostOnly: true,
  startedAt: 2,
}

const mkRoom = (id: string, name: string, radio?: RadioState): Channel => ({
  id,
  name,
  kind: 'voice',
  position: 0,
  ...(radio ? { radio } : {}),
})

describe('web createRadioEngine stop & opt-out safeguards', () => {
  beforeEach(() => {
    ;(globalThis as unknown as { Audio: typeof Audio }).Audio = FakeAudio as unknown as typeof Audio
  })
  afterEach(() => {
    ;(globalThis as unknown as { Audio: typeof Audio }).Audio = origAudio
  })

  test('strictly opt-in: joining voice or peeking never auto-tunes radio until user clicks Listen', () => {
    const engine = createRadioEngine(() => {})
    const rooms = [mkRoom('A', 'Chill', lofi), mkRoom('B', 'Study', fip)]
    engine.syncRooms(rooms, null, false)
    expect(engine.snapshot().roomId).toBeNull()
    engine.syncRooms(rooms, 'A', false)
    expect(engine.snapshot().roomId).toBeNull()
    engine.syncRooms(rooms, 'B', false)
    expect(engine.snapshot().roomId).toBeNull()
  })

  test('leaving a voice room stops that room radio immediately after explicit opt-in', () => {
    const engine = createRadioEngine(() => {})
    const rooms = [mkRoom('A', 'Chill', lofi)]
    engine.syncRooms(rooms, 'A', false)
    expect(engine.snapshot().roomId).toBeNull()
    engine.tune('A', 'Chill', lofi, true)
    expect(engine.snapshot().roomId).toBe('A')
    expect(engine.snapshot().status).toBe('playing')

    // Disconnecting from voice MUST stop the room's radio
    engine.syncRooms(rooms, null, false)
    expect(engine.snapshot().roomId).toBeNull()
    expect(engine.snapshot().status).toBe('idle')
  })

  test('disconnectLocal opt-out stays off even when host switches stations in the same room', () => {
    const engine = createRadioEngine(() => {})
    engine.syncRooms([mkRoom('A', 'Chill', lofi)], 'A', false)
    engine.tune('A', 'Chill', lofi, true)
    expect(engine.snapshot().roomId).toBe('A')

    engine.disconnectLocal()
    expect(engine.snapshot().roomId).toBeNull()

    // Host switches from Lo-Fi to FIP: opted-out listener must stay silent
    engine.syncRooms([mkRoom('A', 'Chill', fip)], 'A', false)
    expect(engine.snapshot().roomId).toBeNull()

    // Explicit click on Listen opts back in cleanly
    engine.tune('A', 'Chill', fip, true)
    expect(engine.snapshot().roomId).toBe('A')
    expect(engine.snapshot().radio?.url).toBe(fip.url)
  })

  test('stopRoom stops immediately even during the 3s optimistic start window', () => {
    const engine = createRadioEngine(() => {})
    engine.tune('A', 'Chill', lofi, true)
    expect(engine.snapshot().roomId).toBe('A')

    engine.stopRoom('A')
    expect(engine.snapshot().roomId).toBeNull()
    expect(engine.snapshot().status).toBe('idle')
  })

  test('explicit background listening to room B survives staying in or leaving voice room A', () => {
    const engine = createRadioEngine(() => {})
    const rooms = [mkRoom('A', 'Gaming'), mkRoom('B', 'Music', fip)]
    engine.syncRooms(rooms, 'A', false)
    engine.tune('B', 'Music', fip, true)
    engine.syncRooms(rooms, 'A', false)
    expect(engine.snapshot().roomId).toBe('B')

    // Leaving room A voice does not kill explicitly chosen background radio from room B
    engine.syncRooms(rooms, null, false)
    expect(engine.snapshot().roomId).toBe('B')
  })
})
