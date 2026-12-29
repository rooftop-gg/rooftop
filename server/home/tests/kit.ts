// What the tests of friends and private messages share: a folder, a signed pass, a device at the front desk, two friends, a host.
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { PublicKeyJwk } from '../../../shared/account'
import type { HomeClient, HomeServer } from '../../../shared/home'
import { start } from '../../host/start'
import { PROTOCOL } from '../../../shared/protocol'
import { opened, PATIENCE } from '../../tests/patience'

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

export const folders: string[] = []
export const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-home-')); folders.push(dir); return dir }

export const FRONT = 'new.places.test'
export const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
export const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
export const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
export async function pass(sub: string, name: string, aud = FRONT, key: CryptoKey = keys.privateKey, sid?: string, act?: 'forget'): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud, ...(sid ? { sid } : {}), ...(act ? { act } : {}), exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body)))}`
}
export async function forgetProof(sub: string, aud = FRONT, key: CryptoKey = keys.privateKey): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, act: 'account-deleted', aud, exp: Date.now() / 1000 + 60 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body)))}`
}

export type Of<T extends HomeServer['t']> = Extract<HomeServer, { t: T }>
/** One device of someone: a socket on the front desk and what it was told. */
export async function device(port: number, account: string | null, name = account ?? '', sid?: string): Promise<{ next: <T extends HomeServer['t']>(kind: T, match?: (message: Of<T>) => boolean) => Promise<Of<T>>; send: (message: HomeClient) => void; close: () => void; inbox: HomeServer[] }> {
  const socket = new WebSocket(`ws://localhost:${port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  const inbox: HomeServer[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as HomeServer); wake?.() }
  await opened(socket)
  const send = (message: HomeClient): void => socket.send(JSON.stringify(message))
  const next = async <T extends HomeServer['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + PATIENCE
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came, only ${JSON.stringify(inbox)}`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 20) })
    }
  }
  if (account) send({ t: 'hello', pass: await pass(account, name, FRONT, keys.privateKey, sid) })
  return { next, send, close: () => socket.close(), inbox }
}
/** Once everything this device sent has been read: the desk answers in order, however busy the machine is. */
export const heard = async (one: { send: (message: HomeClient) => void; next: Awaited<ReturnType<typeof device>>['next'] }): Promise<void> => { one.send({ t: 'ping' }); await one.next('pong') }
/** Waits for something that must come true, no longer than for a message. */
export const until = async (what: string, ready: () => boolean): Promise<void> => {
  for (const end = Date.now() + PATIENCE; !ready(); await nap(10)) if (Date.now() > end) throw new Error(`never came: ${what}`)
}
export const nap = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** Two people who said yes to each other. */
export async function friends(port: number): Promise<[Awaited<ReturnType<typeof device>>, Awaited<ReturnType<typeof device>>]> {
  const ada = await device(port, 'ada-id', 'Ada')
  await ada.next('welcome')
  const mat = await device(port, 'mat-id', 'Mat')
  await mat.next('welcome')
  ada.send({ t: 'add', name: 'mat' })
  await mat.next('person', (message) => message.as === 'ask')
  mat.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (message) => message.as === 'friend')
  await mat.next('person', (message) => message.as === 'friend')
  return [ada, mat]
}
/** The accounts the account service knows, as it spells them: having one does not mean having opened the app. */
const ACCOUNTS = ['Ada', 'Mat', 'Zoe', 'MaT2']
/** The account service, as these tests need it: answering, or not. */
export const accountService = { down: false }
export const accountNamed = async (name: string): Promise<string | null> => {
  if (accountService.down) throw new Error('down')
  return ACCOUNTS.find((one) => one.toLowerCase() === name.toLowerCase()) ?? null
}
export const hosting = (data = folder(), extra: Partial<Parameters<typeof start>[0]> = {}) => start({ port: 0, data, quiet: true, places: 'places.test', accountKey, accountNamed, presenceGraceMs: 0, ...extra })

/** Three friends of Ada's: Mat and Zoe are not each other's. */
export async function three(port: number) {
  const [ada, mat] = await friends(port)
  const zoe = await device(port, 'zoe-id', 'Zoe')
  await zoe.next('welcome')
  ada.send({ t: 'add', name: 'zoe' })
  await zoe.next('person', (message) => message.as === 'ask')
  zoe.send({ t: 'accept', id: 'ada-id' })
  await ada.next('person', (message) => message.as === 'friend' && message.person.id === 'zoe-id')
  return { ada, mat, zoe }
}

export async function placeSocket(port: number, host: string, account: string, name: string, sid?: string, invite?: string, app?: string) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { host, ...(app ? { 'user-agent': app } : {}) } } as unknown as string[])
  const inbox: Record<string, unknown>[] = []
  let wake: (() => void) | null = null
  let closedCode = 0
  ws.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as Record<string, unknown>); wake?.() }
  ws.onclose = (event) => { closedCode = event.code; wake?.() }
  const next = async (kind: string, match: (m: Record<string, unknown>) => boolean = () => true) => {
    const end = Date.now() + 4000
    for (;;) {
      const at = inbox.findIndex((m) => m.t === kind && match(m))
      if (at >= 0) return inbox.splice(at, 1)[0]!
      if (Date.now() > end) throw new Error(`${name}@${host}: no « ${kind} », got ${JSON.stringify(inbox)}`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 20) })
    }
  }
  const ch = await next('challenge')
  const sig = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(String(ch.nonce))))
  ws.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL, name, key: { kty: pub.kty, crv: pub.crv, x: pub.x, y: pub.y }, signature: sig, account: await pass(account, name, host, keys.privateKey, sid), ...(invite ? { invite } : {}) }))
  const welcome = await next('welcome')
  return {
    welcome,
    send: (m: Record<string, unknown>) => ws.send(JSON.stringify(m)),
    next,
    closed: async () => {
      const end = Date.now() + 4000
      while (!closedCode && Date.now() < end) await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
      return closedCode
    },
    close: () => ws.close(),
  }
}
