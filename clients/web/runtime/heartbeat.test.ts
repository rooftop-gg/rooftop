import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHome } from './home'
import type { Identity } from './identity'
import { createNet, WS_PING_EVERY_MS, WS_PONG_TIMEOUT_MS } from './net'

test('Web WebSocket heartbeat detects silent disconnects strictly within 20 seconds', () => {
  // Worst-case silent disconnect detection = one ping interval + one pong timeout.
  expect(WS_PING_EVERY_MS).toBeGreaterThanOrEqual(5_000)
  expect(WS_PONG_TIMEOUT_MS).toBeGreaterThanOrEqual(3_000)
  expect(WS_PING_EVERY_MS + WS_PONG_TIMEOUT_MS).toBeLessThan(20_000)

  // Both place (`net.ts`) and home (`home.ts`) sockets must arm pong detection immediately on heartbeat start.
  const homeSrc = readFileSync(join(import.meta.dir, 'home.ts'), 'utf8')
  const netSrc = readFileSync(join(import.meta.dir, 'net.ts'), 'utf8')
  const homePing = Number(homeSrc.match(/PING_EVERY\s*=\s*([0-9_]+)/)?.[1]?.replace(/_/g, ''))
  const homePong = Number(homeSrc.match(/PONG_TIMEOUT\s*=\s*([0-9_]+)/)?.[1]?.replace(/_/g, ''))
  expect(homePing + homePong).toBeLessThan(20_000)
  expect(netSrc).toContain('pongSupported = true')
  expect(homeSrc).toContain('pongSupported = true')
  expect(netSrc).toContain("addEventListener('visibilitychange'")
  expect(homeSrc).toContain("addEventListener('visibilitychange'")
})

/** A socket whose server answers pings after `slow` ms, or never. */
class Line {
  static OPEN = 1
  static CLOSED = 3
  static last: Line
  readyState = Line.OPEN
  slow: number | null = 0
  pings = 0
  closedAt: number | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev: { code?: number }) => void) | null = null
  constructor(public url: string) { Line.last = this }
  hears(message: object): void { this.onmessage?.({ data: JSON.stringify(message) }) }
  send(text: string): void {
    if ((JSON.parse(text) as { t: string }).t !== 'ping') return
    this.pings += 1
    if (this.slow !== null) setTimeout(() => this.hears({ t: 'pong' }), this.slow)
  }
  close(): void { if (this.readyState !== Line.CLOSED) { this.readyState = Line.CLOSED; this.closedAt = Date.now() } }
}
const settled = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }
/** Time goes by in small steps, what was promised kept on the way. */
const pass = async (ms: number): Promise<void> => { for (let gone = 0; gone < ms; gone += 100) { jest.advanceTimersByTime(100); await settled() } }

const places = {
  net: () => {
    const net = createNet({ key: 'k', sign: async () => 's' } as unknown as Identity)
    net.connect('https://place.test', { name: 'Zoe' })
    return { check: () => net.check(), welcome: { t: 'welcome', me: 'zoe', info: { name: 'Place' }, channels: [], members: [{ id: 'zoe', name: 'Zoe' }] } }
  },
  home: () => {
    const home = createHome('https://home.test', async () => 'pass')
    home.start()
    return { check: () => home.check(), welcome: { t: 'welcome', me: 'zoe', upload: '', friends: [], asks: [], asked: [], blocked: [], groups: [], sounds: [] } }
  },
}
describe.each(['net', 'home'] as const)('the line checked when voices cannot be read: %s', (which) => {
  const real = { ws: globalThis.WebSocket, fetch: globalThis.fetch }
  beforeEach(() => {
    jest.useFakeTimers()
    globalThis.WebSocket = Line as unknown as typeof WebSocket
    globalThis.fetch = (async () => { throw new Error('no network') }) as unknown as typeof fetch
  })
  afterEach(() => {
    jest.useRealTimers()
    globalThis.WebSocket = real.ws
    globalThis.fetch = real.fetch
  })
  /** In, the first two pings answered: the next one is due in 7 s. */
  const comeIn = async () => {
    const { check, welcome } = places[which]()
    await settled()
    const line = Line.last
    line.hears(welcome)
    await pass(13_000)
    expect(line.pings).toBe(2)
    return { check, line }
  }

  test('a dead line is let go 6 s later, not at the next ping and its wait', async () => {
    const { check, line } = await comeIn()
    line.slow = null
    const from = Date.now()
    check()
    await pass(16_000)
    expect(line.closedAt! - from).toBeLessThanOrEqual(WS_PONG_TIMEOUT_MS + 100)
  })

  test('asked again and again, it asks once at a time, and leaves a slow line and the usual pings alone', async () => {
    const { check, line } = await comeIn()
    line.slow = 5_500
    for (let i = 0; i < 5; i += 1) { check(); await pass(1_000) }
    expect(line.pings).toBe(3)
    await pass(60_000)
    expect(line.pings).toBe(9)
    expect(line.closedAt).toBeNull()
  })
})
