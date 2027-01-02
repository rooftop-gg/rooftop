import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test'
import { OPENS_WITHIN } from './comeback'
import { createHome } from './home'
import type { Identity } from './identity'
import { createNet } from './net'

/** A line that opens only when told to, as on a network that swallows the request. */
class Line {
  static OPEN = 1
  static CLOSED = 3
  static all: Line[] = []
  readyState = 0
  closes = 0
  onopen: (() => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev: { code?: number }) => void) | null = null
  private opening: (() => void)[] = []
  constructor(public url: string) { Line.all.push(this) }
  addEventListener(name: string, run: () => void): void { if (name === 'open') this.opening.push(run) }
  opens(): void { this.readyState = Line.OPEN; for (const run of this.opening) run(); this.onopen?.() }
  hears(message: object): void { this.onmessage?.({ data: JSON.stringify(message) }) }
  send(text: string): void { if ((JSON.parse(text) as { t: string }).t === 'ping') queueMicrotask(() => this.hears({ t: 'pong' })) }
  /** The browser says it closed a little later, never at once. */
  close(): void { this.closes += 1; this.readyState = 2; setTimeout(() => { this.readyState = Line.CLOSED; this.onclose?.({ code: 1006 }) }, 300) }
}
const settled = async (): Promise<void> => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }
const pass = async (ms: number): Promise<void> => { for (let gone = 0; gone < ms; gone += 100) { jest.advanceTimersByTime(100); await settled() } }
const place = (base: string) => {
  const net = createNet({ key: 'k', sign: async () => 's' } as unknown as Identity)
  net.connect(base, { name: 'Zoe' })
  return net
}
const kinds = {
  net: () => {
    const net = place('https://place.test')
    return { up: () => net.status === 'online', stop: () => net.disconnect(), welcome: { t: 'welcome', me: 'zoe', info: { name: 'Place' }, channels: [], members: [{ id: 'zoe', name: 'Zoe' }] } }
  },
  home: () => {
    const home = createHome('https://home.test', async () => 'pass')
    home.start()
    return { up: () => home.connected, stop: () => home.stop(), welcome: { t: 'welcome', me: 'zoe', upload: '', friends: [], asks: [], asked: [], blocked: [], groups: [], sounds: [] } }
  },
}

const real = { ws: globalThis.WebSocket, fetch: globalThis.fetch }
beforeEach(() => {
  jest.useFakeTimers()
  Line.all = []
  globalThis.WebSocket = Line as unknown as typeof WebSocket
  globalThis.fetch = (async () => new Response('{}')) as unknown as typeof fetch
})
afterEach(() => {
  jest.useRealTimers()
  globalThis.WebSocket = real.ws
  globalThis.fetch = real.fetch
})

describe.each(['net', 'home'] as const)('a line that does not open: %s', (which) => {
  test('is let go after 15 s, and the next one comes in', async () => {
    const { up, welcome } = kinds[which]()
    await settled()
    await pass(OPENS_WITHIN - 200)
    expect(Line.all).toHaveLength(1)
    expect(Line.all[0]!.closes).toBe(0)
    await pass(2000)
    expect(Line.all[0]!.closes).toBe(1)
    expect(Line.all).toHaveLength(2)
    Line.all[1]!.opens()
    Line.all[1]!.hears(welcome)
    await pass(60_000)
    expect(up()).toBe(true)
    expect(Line.all).toHaveLength(2)
  })

  test('opened at the last moment, it is kept', async () => {
    const { up, welcome } = kinds[which]()
    await settled()
    await pass(OPENS_WITHIN - 100)
    Line.all[0]!.opens()
    await pass(1000)
    Line.all[0]!.hears(welcome)
    await pass(60_000)
    expect(up()).toBe(true)
    expect(Line.all).toHaveLength(1)
    expect(Line.all[0]!.closes).toBe(0)
  })

  test('left meanwhile, nothing is tried again', async () => {
    const { stop } = kinds[which]()
    await settled()
    await pass(5000)
    stop()
    await pass(60_000)
    expect(Line.all).toHaveLength(1)
    expect(Line.all[0]!.closes).toBe(1)
  })
})

test('another server chosen meanwhile has its own 15 s', async () => {
  const net = place('https://one.test')
  await pass(10_000)
  net.connect('https://two.test', { name: 'Zoe' })
  await pass(10_000)
  expect(Line.all.map((line) => line.closes)).toEqual([1, 0])
  expect(net.status).toBe('connecting')
  net.disconnect()
})

test('nine servers on a very slow network, opened one after the other by the browser: none is let go', async () => {
  const nets = Array.from({ length: 9 }, (_, at) => place(`https://place${at}.test`))
  for (const line of [...Line.all]) { await pass(6000); line.opens() }
  expect(Line.all).toHaveLength(9)
  expect(Line.all.every((line) => line.closes === 0)).toBe(true)
  for (const net of nets) net.disconnect()
})
