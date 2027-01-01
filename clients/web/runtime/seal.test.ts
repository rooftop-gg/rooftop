import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type { EncryptedMessageEnvelope } from '../../../shared/e2ee'
import { createHome } from './home'
import type { Identity } from './identity'
import { createNet } from './net'
import { seals } from './seal'

class FakeWebSocket {
  static OPEN = 1
  static CLOSED = 3
  static last: FakeWebSocket
  readyState = FakeWebSocket.OPEN
  sent: string[] = []
  onopen: ((ev: unknown) => void) | null = null
  onmessage: ((ev: { data: string }) => void) | null = null
  onclose: ((ev: unknown) => void) | null = null
  onerror: ((ev: unknown) => void) | null = null
  private opened: Array<() => void> = []
  constructor(public url: string) {
    FakeWebSocket.last = this
    queueMicrotask(() => { this.onopen?.({}); for (const one of this.opened) one() })
  }
  addEventListener(type: string, cb: () => void) { if (type === 'open') this.opened.push(cb) }
  send(raw: string) { this.sent.push(raw) }
  close() { this.readyState = FakeWebSocket.CLOSED; this.onclose?.({ code: 1006 }) }
  receive(msg: unknown) { this.onmessage?.({ data: JSON.stringify(msg) }) }
  /** The messages said, as the server reads them. */
  get says(): { text: string; e2ee?: unknown; files?: string[] }[] {
    return this.sent.map((raw) => JSON.parse(raw)).filter((one) => one.t === 'say')
  }
}

const sleep = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const envelopeOf = (text: string) => ({ v: 1, ct_b64: `sealed(${text.length})` }) as unknown as EncryptedMessageEnvelope
const welcome = (dmE2ee: string[]) => ({
  t: 'welcome', me: 'acc-me', upload: 'tok', friends: [{ id: 'acc-ana', name: 'Ana', online: true, unread: 0 }],
  asks: [], asked: [], blocked: [], groups: [], sounds: [], dmE2ee,
})

const real = { ws: globalThis.WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, 'location') }
beforeEach(() => {
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { protocol: 'https:', host: 'rooftop.gg', origin: 'https://rooftop.gg' } })
  seals.dm = async (_to, text) => envelopeOf(text)
  seals.room = async (_base, _channel, text) => envelopeOf(text)
})
afterEach(() => {
  globalThis.WebSocket = real.ws
  if (real.location) Object.defineProperty(globalThis, 'location', real.location)
  else delete (globalThis as { location?: unknown }).location
  seals.dm = null
  seals.room = null
})

describe('nothing leaves in clear for an encrypted conversation', () => {
  const open = async (dmE2ee: string[]) => {
    const home = createHome('https://new.rooftop.gg', async () => 'fake-pass')
    home.start()
    await sleep()
    FakeWebSocket.last.receive(welcome(dmE2ee))
    return home
  }
  const back = async (home: ReturnType<typeof createHome>, dmE2ee: string[]) => {
    home.stop()
    home.start()
    await sleep()
    FakeWebSocket.last.receive(welcome(dmE2ee))
    await sleep()
  }
  /** Written while the connection is cut, before it comes back. */
  const cut = (): void => { FakeWebSocket.last.readyState = FakeWebSocket.CLOSED; FakeWebSocket.last.onclose?.({ code: 1006 }) }

  test('said straight to it (an invite, a game link, « Envoyer à… »): encrypted first', async () => {
    const home = await open(['acc-ana'])
    home.say('acc-ana', 'mot secret')
    await sleep()
    const says = FakeWebSocket.last.says
    expect(says).toHaveLength(1)
    expect(says[0]!.text).toBe('')
    expect(says[0]!.e2ee).toEqual(envelopeOf('mot secret'))
    expect(FakeWebSocket.last.sent.join()).not.toContain('mot secret')
    // It is still readable here while it goes.
    expect(home.pending('acc-ana')[0]!.text).toBe('mot secret')
    home.stop()
  })

  test('its writing style is encrypted with it, and not said in clear', async () => {
    const styled: unknown[] = []
    seals.dm = async (_to, text, persona) => { styled.push(persona); return envelopeOf(text) }
    const home = await open(['acc-ana'])
    const persona = { name: 'Ada', color: '#F7419B', style: { bold: true } }
    home.say('acc-ana', 'mot secret', undefined, undefined, persona)
    await sleep()
    expect(styled).toEqual([persona])
    expect(FakeWebSocket.last.sent.join()).not.toContain('F7419B')
    home.stop()
  })

  test('written while cut, the other having turned the encryption on meanwhile: encrypted once back', async () => {
    const home = await open([])
    cut()
    home.say('acc-ana', 'mot secret')
    await back(home, ['acc-ana'])
    expect(FakeWebSocket.last.says.map((one) => [one.text, one.e2ee])).toEqual([['', envelopeOf('mot secret')]])
    home.stop()
  })

  test('in a conversation not encrypted it goes in clear, as before', async () => {
    const home = await open([])
    cut()
    home.say('acc-ana', 'bonjour')
    await back(home, [])
    expect(FakeWebSocket.last.says.map((one) => one.text)).toEqual(['bonjour'])
    home.stop()
  })

  test('it cannot be encrypted, or holds a file sent up in clear: not sent, kept to be tried again', async () => {
    seals.dm = async () => null
    const home = await open(['acc-ana'])
    home.say('acc-ana', 'mot secret')
    home.say('acc-ana', 'avec un fichier', ['f1'])
    await sleep()
    expect(FakeWebSocket.last.says).toEqual([])
    expect(home.pending('acc-ana').map((one) => [one.text, one.state])).toEqual([['mot secret', 'failed'], ['avec un fichier', 'failed']])
    seals.dm = async (_to, text) => envelopeOf(text)
    home.retry(home.pending('acc-ana')[0]!.nonce)
    await sleep()
    expect(FakeWebSocket.last.says.map((one) => one.e2ee)).toEqual([envelopeOf('mot secret')])
    home.stop()
  })

  test('a message from before the encryption is not rewritten in clear', async () => {
    const home = await open(['acc-ana'])
    expect(home.edit('acc-ana', 12, 'mot secret')).toBe(false)
    expect(FakeWebSocket.last.sent.join()).not.toContain('mot secret')
    home.stop()
  })

  test('an encrypted room, the same', async () => {
    const net = createNet({} as Identity)
    net.connect('https://nous.rooftop.gg', { name: 'Moi' })
    await sleep()
    FakeWebSocket.last.receive({
      t: 'welcome', me: 'm1', info: { name: 'Nous' }, members: [], messages: [],
      channels: [{ id: 'secret', name: 'secret', kind: 'text', encrypted: true }, { id: 'general', name: 'general', kind: 'text' }],
    })
    await sleep()
    net.say('secret', 'mot secret')
    net.say('general', 'bonjour')
    await sleep()
    expect(FakeWebSocket.last.says.map((one) => [one.text, one.e2ee]).sort()).toEqual([['', envelopeOf('mot secret')], ['bonjour', undefined]])
    net.disconnect()
  })

  test('unsigned remote dm_e2ee disable from compromised server is blocked and conversation stays encrypted', async () => {
    const home = await open(['acc-ana'])
    let blockedCount = 0
    home.onDmE2eeDowngradeBlocked(() => { blockedCount += 1 })
    // Compromised server tries to disable encryption without a participant signature.
    FakeWebSocket.last.receive({ t: 'dm_e2ee', with: 'acc-ana', enabled: false, by: 'acc-ana' })
    await sleep()
    expect(blockedCount).toBe(1)
    expect(home.isDmE2eeEnabled('acc-ana')).toBe(true)
    home.say('acc-ana', 'still encrypted')
    await sleep()
    expect(FakeWebSocket.last.says.map((one) => [one.text, one.e2ee])).toEqual([['', envelopeOf('still encrypted')]])

    // M1: Replaying an older signed disable after a newer enable MUST be rejected!
    const t1 = Date.now()
    const t2 = t1 + 1000
    home.setDmToggleVerifier((_with, _by, _enabled, proof) => proof?.sig === 'valid-sig')
    // Valid disable at t1 succeeds
    FakeWebSocket.last.receive({ t: 'dm_e2ee', with: 'acc-ana', enabled: false, by: 'acc-ana', deviceId: 'd1', ts: t1, sig: 'valid-sig' })
    await sleep()
    expect(home.isDmE2eeEnabled('acc-ana')).toBe(false)
    // Re-enable at t2
    FakeWebSocket.last.receive({ t: 'dm_e2ee', with: 'acc-ana', enabled: true, by: 'acc-ana', deviceId: 'd1', ts: t2, sig: 'valid-sig' })
    await sleep()
    expect(home.isDmE2eeEnabled('acc-ana')).toBe(true)
    // Compromised server replays the old t1 disable signature -> MUST be blocked!
    FakeWebSocket.last.receive({ t: 'dm_e2ee', with: 'acc-ana', enabled: false, by: 'acc-ana', deviceId: 'd1', ts: t1, sig: 'valid-sig' })
    await sleep()
    expect(blockedCount).toBe(2)
    expect(home.isDmE2eeEnabled('acc-ana')).toBe(true)

    // Unsigned server `gone` MUST NOT wipe the local client-side E2EE pin.
    FakeWebSocket.last.receive({ t: 'gone', id: 'acc-ana' })
    await sleep()
    expect(home.isDmE2eeEnabled('acc-ana')).toBe(true)
    home.stop()
  })
})
