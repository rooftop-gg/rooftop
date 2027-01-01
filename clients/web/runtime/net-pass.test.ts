import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Identity } from './identity'
import { createNet } from './net'

class Line {
  static OPEN = 1
  static all: Line[] = []
  readyState = Line.OPEN
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: (() => void) | null = null
  /** How the server answers a hello, by the pass it came with. */
  static answers: ((pass: string | undefined) => object) | null = null
  said: { t: string; account?: string }[] = []
  constructor(public url: string) {
    Line.all.push(this)
    if (Line.answers) queueMicrotask(() => this.hears({ t: 'challenge', nonce: 'n', info: { name: 'Place' } }))
  }
  hears(message: object): void { this.onmessage?.({ data: JSON.stringify(message) }) }
  send(text: string): void {
    const message = JSON.parse(text) as { t: string; account?: string }
    this.said.push(message)
    if (message.t === 'ping') { queueMicrotask(() => this.hears({ t: 'pong' })); return }
    if (message.t === 'hello' && Line.answers) this.hears(Line.answers(message.account))
  }
  close(): void { this.readyState = 3; this.onclose?.() }
}

const real = { ws: globalThis.WebSocket, fetch: globalThis.fetch, timer: globalThis.setTimeout }
let waited: number[] = []
const me = { key: 'k', sign: async () => 's' } as unknown as Identity
const welcome = { t: 'welcome', me: 'zoe', info: { name: 'Place' }, channels: [], members: [{ id: 'zoe', name: 'Zoe' }] }
const refused = (reason: string): object => ({ t: 'refused', reason })
const hellos = (): (string | undefined)[] => Line.all.flatMap((line) => line.said.filter((one) => one.t === 'hello').map((one) => one.account))
beforeEach(() => {
  Line.all = []
  Line.answers = null
  waited = []
  globalThis.WebSocket = Line as unknown as typeof WebSocket
  globalThis.fetch = (async () => new Response('{}')) as unknown as typeof fetch
  // The waits between two tries pass at once.
  globalThis.setTimeout = ((run: () => void, ms = 0) => { waited.push(ms); return real.timer(run, 0) }) as unknown as typeof setTimeout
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

test('a device the server knows comes in while the account service is down', async () => {
  Line.answers = () => welcome
  const net = createNet(me)
  let asked = 0
  net.connect('https://place.test', { name: 'Zoe', refreshAccount: async () => { asked += 1; throw new Error('no pass') }, accountOnly: true })
  await until(() => net.status === 'online')
  expect([net.status, asked]).toEqual(['online', 4])
  expect(hellos()).toEqual([undefined])
  net.disconnect()
})

test('one it does not know waits at leisure, shown no refusal, and comes in with the pass', async () => {
  Line.answers = (pass) => pass ? welcome : refused('identity')
  const net = createNet(me)
  let asked = 0
  let back = false
  net.connect('https://place.test', { name: 'Zoe', refreshAccount: async () => {
    asked += 1
    if (!back) throw new Error('no pass')
    return 'pass'
  }, accountOnly: true })
  await until(() => Line.all.length > 0)
  waited = []
  const from = asked
  await until(() => asked >= from + 20 || net.status === 'refused')
  expect(net.status).not.toBe('refused')
  expect(net.refusal).toBeUndefined()
  // Came once without a pass, never again; and nearly fifteen seconds between two tries.
  expect(hellos()).toEqual([undefined])
  const slow = waited.filter((ms) => ms >= 11_000).length
  expect(slow).toBeGreaterThanOrEqual(asked - from - 1)
  back = true
  await until(() => net.status === 'online')
  expect(net.status).toBe('online')
  expect(hellos()).toEqual([undefined, 'pass'])
  net.disconnect()
})

test('any other refusal is said at once, and so is this one when the session is over', async () => {
  for (const reason of ['banned', 'left', 'invite']) {
    Line.answers = () => refused(reason)
    const net = createNet(me)
    net.connect('https://place.test', { name: 'Zoe', refreshAccount: async () => { throw new Error('no pass') }, accountOnly: true })
    await until(() => net.status === 'refused')
    expect([net.status, net.refusal as string]).toEqual(['refused', reason])
    net.disconnect()
  }
  Line.all = []
  Line.answers = () => refused('identity')
  const net = createNet(me)
  let asked = 0
  net.connect('https://place.test', { name: 'Zoe', refreshAccount: async () => { asked += 1; if (asked < 10) throw new Error('no pass'); return undefined }, accountOnly: true })
  await until(() => net.status === 'refused')
  expect([net.status, net.refusal as string, asked]).toEqual(['refused', 'identity', 10])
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

test('a short cut is not shown, and what was done meanwhile goes once the server is back', async () => {
  Line.answers = () => welcome
  const net = createNet(me)
  net.connect('https://place.test', { name: 'Zoe' })
  await until(() => net.status === 'online')
  const clock = Date.now
  Line.all.at(-1)!.close()
  expect([net.status, net.lost]).toEqual(['offline', false])
  Date.now = () => clock() + 9000
  expect(net.lost).toBe(true)
  Date.now = clock
  net.react(7, 'x')
  await until(() => net.status === 'online')
  const back = Line.all.at(-1)!.said.map((one) => one.t)
  expect(Line.all.length).toBeGreaterThan(1)
  expect(back.indexOf('react')).toBeGreaterThan(back.indexOf('hello'))
  expect(back.filter((t) => t === 'react')).toHaveLength(1)
  expect(net.lost).toBe(false)
  net.disconnect()
})
