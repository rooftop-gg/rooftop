import { afterEach, describe, expect, test } from 'bun:test'
import { createHome } from './home'

class FakeWebSocket {
  static OPEN = 1
  static CONNECTING = 0
  static CLOSING = 2
  static CLOSED = 3
  static instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.OPEN
  sent: string[] = []
  onopen: ((ev: { data?: string }) => void) | null = null
  onmessage: ((ev: { data?: string }) => void) | null = null
  onclose: ((ev: { data?: string }) => void) | null = null
  onerror: ((ev: { data?: string }) => void) | null = null
  private listeners = new Map<string, Array<(ev: { data?: string }) => void>>()

  constructor(public url: string) {
    FakeWebSocket.instances.push(this)
    queueMicrotask(() => this.emit('open', {}))
  }

  addEventListener(type: string, cb: (ev: { data?: string }) => void) {
    const list = this.listeners.get(type) ?? []
    list.push(cb)
    this.listeners.set(type, list)
  }

  send(raw: string) {
    this.sent.push(raw)
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED
    this.emit('close', {})
  }

  emit(type: string, ev: { data?: string }) {
    if (type === 'open') this.onopen?.(ev)
    else if (type === 'message') this.onmessage?.(ev)
    else if (type === 'close') this.onclose?.(ev)
    else if (type === 'error') this.onerror?.(ev)
    for (const cb of this.listeners.get(type) ?? []) cb(ev)
  }

  receive(msg: unknown) {
    this.emit('message', { data: JSON.stringify(msg) })
  }
}

describe('home runtime DM notes sync', () => {
  const prevWs = globalThis.WebSocket
  const prevLoc = (globalThis as { location?: unknown }).location

  afterEach(() => {
    FakeWebSocket.instances = []
    globalThis.WebSocket = prevWs
    if (prevLoc === undefined) delete (globalThis as { location?: unknown }).location
    else (globalThis as { location?: unknown }).location = prevLoc
  })

  test('fresh open replaces stale/shadowbanned notes while older() merges pagination cleanly', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    ;(globalThis as { location?: unknown }).location = { protocol: 'https:', host: 'rooftop.gg', origin: 'https://rooftop.gg' }

    const h = createHome('https://new.rooftop.gg', async () => 'fake-pass')
    h.start()
    await new Promise((r) => setTimeout(r, 15))
    const ws = FakeWebSocket.instances[0]!
    expect(ws).toBeDefined()

    ws.receive({
      t: 'welcome',
      me: 'acc-ayk',
      upload: 'tok',
      friends: [{ id: 'acc-troll', name: '906642', online: false, unread: 0 }],
      asks: [],
      asked: [],
      blocked: [],
      groups: [],
      sounds: [],
    })

    // 1. Open DM and receive two notes (simulating insults before shadowban)
    h.open('acc-troll')
    ws.receive({
      t: 'notes',
      with: 'acc-troll',
      more: true,
      notes: [
        { id: 10, from: 'acc-troll', text: 'insult 1', at: 1000 },
        { id: 11, from: 'acc-troll', text: 'insult 2', at: 2000 },
      ],
    })
    expect(h.talk('acc-troll').notes.map((n) => n.id)).toEqual([10, 11])

    // 2. Race (gap prevention): open() is in flight with cached [10, 11] and user triggers older(before: 10).
    // Open reply jumps to a much newer page [51, 52] (`more: true`). The stale older(before: 10) reply [1, 2]
    // with `more: false` MUST be discarded so it never creates a permanent [3..50] hole or clears `more`.
    h.open('acc-troll')
    h.older('acc-troll')
    expect(h.talk('acc-troll').asking).toBe(true)
    ws.receive({
      t: 'notes',
      with: 'acc-troll',
      more: true,
      notes: [
        { id: 51, from: 'acc-ayk', text: 'newer 1', at: 5000 },
        { id: 52, from: 'acc-ayk', text: 'newer 2', at: 6000 },
      ],
    })
    expect(h.talk('acc-troll').notes.map((n) => n.id)).toEqual([51, 52])
    expect(h.talk('acc-troll').more).toBe(true)
    expect(h.talk('acc-troll').asking).toBe(true)
    ws.receive({
      t: 'notes',
      with: 'acc-troll',
      more: false,
      before: 10,
      notes: [
        { id: 1, from: 'acc-troll', text: 'stale older 1', at: 100 },
        { id: 2, from: 'acc-ayk', text: 'stale older 2', at: 200 },
      ],
    })
    expect(h.talk('acc-troll').notes.map((n) => n.id)).toEqual([51, 52])
    expect(h.talk('acc-troll').more).toBe(true)
    expect(h.talk('acc-troll').asking).toBe(false)

    // 2b. Contiguous older() (matching current oldest 51) merges cleanly, and legacy fallback without `before` works too
    h.older('acc-troll')
    expect(h.talk('acc-troll').asking).toBe(true)
    ws.receive({
      t: 'notes',
      with: 'acc-troll',
      more: true,
      before: 51,
      notes: [
        { id: 49, from: 'acc-ayk', text: 'prev 1', at: 4800 },
        { id: 50, from: 'acc-ayk', text: 'prev 2', at: 4900 },
      ],
    })
    expect(h.talk('acc-troll').notes.map((n) => n.id)).toEqual([49, 50, 51, 52])
    expect(h.talk('acc-troll').asking).toBe(false)

    h.older('acc-troll')
    ws.receive({
      t: 'notes',
      with: 'acc-troll',
      more: false,
      notes: [{ id: 48, from: 'acc-ayk', text: 'legacy older', at: 4700 }],
    })
    expect(h.talk('acc-troll').notes.map((n) => n.id)).toEqual([48, 49, 50, 51, 52])
    expect(h.talk('acc-troll').asking).toBe(false)

    // 3. Re-opening the DM after acc-troll is shadowbanned returns empty notes -> MUST replace (not keep stale notes)
    h.open('acc-troll')
    ws.receive({
      t: 'notes',
      with: 'acc-troll',
      more: false,
      notes: [],
    })
    expect(h.talk('acc-troll').notes).toEqual([])

    h.stop()
  })

  test('hasPendingAdd tracks explicit friend-add requests and clears on person/stop/clearPendingAdd', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    ;(globalThis as { location?: unknown }).location = { protocol: 'https:', host: 'rooftop.gg', origin: 'https://rooftop.gg' }

    const h = createHome('https://new.rooftop.gg', async () => 'fake-pass')
    h.start()
    await new Promise((r) => setTimeout(r, 15))
    const ws = FakeWebSocket.instances[0]!
    ws.receive({ t: 'welcome', me: 'acc-taj', upload: 'tok', friends: [], asks: [], asked: [], blocked: [], groups: [], sounds: [] })

    expect(h.hasPendingAdd).toBe(false)
    h.add('Castella')
    expect(h.hasPendingAdd).toBe(true)
    ws.receive({ t: 'person', as: 'asked', person: { id: 'acc-cas', name: 'Castella', online: false, unread: 0 } })
    expect(h.hasPendingAdd).toBe(false)

    h.add('Nobody')
    expect(h.hasPendingAdd).toBe(true)
    h.clearPendingAdd()
    expect(h.hasPendingAdd).toBe(false)

    h.add('Queued')
    expect(h.hasPendingAdd).toBe(true)
    h.stop()
    expect(h.hasPendingAdd).toBe(false)

    // Queued offline add is stamped fresh when welcome flushes `waiting` (even after >15s offline).
    const h2 = createHome('https://new.rooftop.gg', async () => 'fake-pass')
    h2.add('DelayedFriend')
    expect(h2.hasPendingAdd).toBe(false)
    h2.start()
    await new Promise((r) => setTimeout(r, 15))
    const ws2 = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!
    ws2.receive({ t: 'welcome', me: 'acc-taj', upload: 'tok', friends: [], asks: [], asked: [], blocked: [], groups: [], sounds: [] })
    expect(h2.hasPendingAdd).toBe(true)
    h2.stop()
  })

  test('the pins of a conversation follow its edits, deletions and a pin on a note not held here', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    ;(globalThis as { location?: unknown }).location = { protocol: 'https:', host: 'rooftop.gg', origin: 'https://rooftop.gg' }
    const h = createHome('https://new.rooftop.gg', async () => 'fake-pass')
    h.start()
    await new Promise((r) => setTimeout(r, 15))
    const ws = FakeWebSocket.instances[0]!
    const texts = (): string[] => h.pinnedNotes('acc-ben').map((n) => n.text)
    ws.receive({ t: 'welcome', me: 'acc-ada', upload: 'tok', friends: [{ id: 'acc-ben', name: 'Ben', online: true, unread: 0 }], asks: [], asked: [], blocked: [], groups: [], sounds: [] })
    ws.receive({ t: 'dm_pins', with: 'acc-ben', notes: [{ id: 5, from: 'acc-ben', text: 'rdv 21h', at: 5, pinned: true }, { id: 4, from: 'acc-ben', text: 'porte B', at: 4, pinned: true }] })
    expect(texts()).toEqual(['rdv 21h', 'porte B'])

    const before = h.pinnedNotes('acc-ben')
    ws.receive({ t: 'edited', with: 'acc-ben', note: { id: 9, from: 'acc-ben', text: 'autre', at: 9, edited: 10 } })
    expect(h.pinnedNotes('acc-ben')).toBe(before)
    ws.receive({ t: 'edited', with: 'acc-ben', note: { id: 5, from: 'acc-ben', text: 'rdv 22h', at: 5, edited: 11, pinned: true } })
    expect(texts()).toEqual(['rdv 22h', 'porte B'])
    ws.receive({ t: 'unnoted', with: 'acc-ben', id: 4 })
    expect(texts()).toEqual(['rdv 22h'])

    ws.sent.length = 0
    ws.receive({ t: 'dm_pinned', with: 'acc-ben', id: 1, on: true })
    expect(ws.sent.map((raw) => JSON.parse(raw) as unknown)).toEqual([{ t: 'dm_pins', with: 'acc-ben' }])
    h.stop()
  })

  test('DM around jump handles older Home server fallback and deleted targets without blanking notes', async () => {
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    ;(globalThis as { location?: unknown }).location = { protocol: 'https:', host: 'rooftop.gg', origin: 'https://rooftop.gg' }
    const h = createHome('https://new.rooftop.gg', async () => 'fake-pass')
    h.start()
    await new Promise((r) => setTimeout(r, 15))
    const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1]!
    ws.receive({ t: 'welcome', me: 'acc-ada', upload: 'tok', friends: [{ id: 'acc-ben', name: 'Ben', online: true, unread: 0 }], asks: [], asked: [], blocked: [], groups: [], sounds: [] })

    // 1. Older Home server without `around`: replies with plain `notes` (no `around` field) when no plain open was queued.
    ws.sent.length = 0
    h.around('acc-ben', 5)
    expect(h.talk('acc-ben').asking).toBe(true)
    ws.receive({
      t: 'notes',
      with: 'acc-ben',
      notes: [
        { id: 90, from: 'acc-ben', text: 'n90', at: 90 },
        { id: 91, from: 'acc-ben', text: 'n91', at: 91 },
      ],
      more: true,
    })
    expect(h.talk('acc-ben').asking).toBe(false)
    expect(h.talk('acc-ben').notes.map((n) => n.id)).toEqual([90, 91])

    // 2. Deleted target `around` reply (empty notes) MUST NOT wipe previously loaded notes.
    h.around('acc-ben', 12)
    ws.receive({ t: 'notes', with: 'acc-ben', around: 12, notes: [], more: false, newer: false })
    expect(h.talk('acc-ben').notes.map((n) => n.id)).toEqual([90, 91])
    expect(h.talk('acc-ben').around).toEqual({ id: 12, found: false })

    // 3. Deleted target `around` on a cold uncached DM immediately requests latest page instead of staying blank.
    ws.sent.length = 0
    h.around('acc-cold', 77)
    ws.sent.length = 0
    ws.receive({ t: 'notes', with: 'acc-cold', around: 77, notes: [], more: false, newer: false })
    expect(ws.sent.map((raw) => JSON.parse(raw) as unknown)).toEqual([{ t: 'open', with: 'acc-cold' }])
    h.stop()
  })
})
