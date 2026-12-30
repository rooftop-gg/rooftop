import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Identity } from './identity'
import { createNet } from './net'

class Line {
  static OPEN = 1
  static all: Line[] = []
  readyState = Line.OPEN
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string) { Line.all.push(this) }
  send(): void { /* nobody listens */ }
  close(): void { this.readyState = 3; this.onclose?.() }
}

const real = { ws: globalThis.WebSocket, fetch: globalThis.fetch, timer: globalThis.setTimeout }
beforeEach(() => {
  Line.all = []
  globalThis.WebSocket = Line as unknown as typeof WebSocket
  globalThis.fetch = (async () => new Response('{}')) as unknown as typeof fetch
  // The waits between two tries pass at once.
  globalThis.setTimeout = ((run: () => void) => real.timer(run, 0)) as unknown as typeof setTimeout
})
afterEach(() => {
  globalThis.WebSocket = real.ws
  globalThis.fetch = real.fetch
  globalThis.setTimeout = real.timer
})
const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => real.timer(resolve, 2))
}

test('someone signed in waits for their pass instead of knocking without it', async () => {
  const net = createNet({} as Identity)
  let asked = 0
  let give = (_pass: string): void => undefined
  const given = new Promise<string>((resolve) => { give = resolve })
  net.connect('https://place.test', { name: 'Zoe', refreshAccount: async () => {
    asked += 1
    if (asked < 4) throw new Error('no pass')
    return given
  }, accountOnly: true })
  await until(() => asked === 4)
  expect(Line.all).toHaveLength(0)
  give('pass')
  await until(() => Line.all.length > 0)
  expect(asked).toBe(4)
  expect(Line.all).toHaveLength(1)
  net.disconnect()
})

test('where nobody comes in without an account, the pass is asked for as long as it takes', async () => {
  const net = createNet({} as Identity)
  let asked = 0
  net.connect('https://place.test', { name: 'Zoe', refreshAccount: async () => { asked += 1; throw new Error('no pass') }, accountOnly: true })
  await until(() => asked >= 40 || Line.all.length > 0)
  expect(asked).toBeGreaterThanOrEqual(40)
  expect(Line.all).toHaveLength(0)
  net.disconnect()
})

test('each time one asks to come in, the tries start over', async () => {
  const net = createNet({} as Identity)
  let asked = 0
  const refreshAccount = async (): Promise<string> => {
    asked += 1
    // The second click comes while the third pass is being asked.
    if (asked === 3) { net.connect('https://place.test', { name: 'Zoe', refreshAccount }) }
    throw new Error('no pass')
  }
  net.connect('https://place.test', { name: 'Zoe', refreshAccount })
  await until(() => Line.all.length > 0)
  expect(asked).toBe(3 + 4)
  net.disconnect()
})

test('elsewhere, a pass that never comes is asked again three times, then one goes in without it', async () => {
  const net = createNet({} as Identity)
  let asked = 0
  net.connect('https://place.test', { name: 'Zoe', refreshAccount: async () => { asked += 1; throw new Error('no pass') } })
  await until(() => Line.all.length > 0)
  expect(asked).toBe(4)
  expect(Line.all).toHaveLength(1)
  net.disconnect()
})

test('who has no account goes in at once', async () => {
  const net = createNet({} as Identity)
  let asked = 0
  net.connect('https://place.test', { name: 'Guest', refreshAccount: async () => { asked += 1; return undefined } })
  await until(() => Line.all.length > 0)
  expect([asked, Line.all.length]).toEqual([1, 1])
  net.disconnect()
})
