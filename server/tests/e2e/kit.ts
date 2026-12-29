// What the tests of a whole server share: a folder, someone at the door, an admin key, a signed Rooftop pass, a room given.
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { type ClientMessage, type PasskeyProof, PROTOCOL, type ServerMessage } from '../../../shared/protocol'
import { start } from '../../host/start'
import { mintLocalPass } from '../local-pass'
import { PATIENCE } from '../patience'

// Calls go through a media server. Here it is one that runs elsewhere and is never reached: the
// server's part is to say who may enter which room.
process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

export const folders: string[] = []
export const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-test-')); folders.push(dir); return dir }

export type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
export const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

const kitPairIds = new WeakMap<CryptoKeyPair, string>()
const linkedPairs = new WeakSet<CryptoKeyPair>()
let kitPairSeq = 0
function kitPairSub(pair: CryptoKeyPair): string {
  let id = kitPairIds.get(pair)
  if (!id) { id = `a-kit-${++kitPairSeq}`; kitPairIds.set(pair, id) }
  return id
}

/** Someone at a server's door: their own key, a socket, and what the server told them. */
export async function person(port: number, name: string, extra: { password?: string; admin?: string; pair?: CryptoKeyPair; forge?: boolean; passkey?: (nonce: string) => PasskeyProof; code?: string; host?: string; invite?: string; account?: string; asGuest?: boolean; rejoin?: true } = {}) {
  const pair = extra.pair ?? await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  if (extra.passkey || extra.code !== undefined) linkedPairs.add(pair)
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const aud = (extra.host ?? 'localhost').split(':')[0] || 'localhost'
  const resolvedAccount = extra.account ?? (
    extra.asGuest || extra.passkey || extra.code !== undefined || linkedPairs.has(pair)
      ? undefined
      : (await mintLocalPass(port, name, { host: extra.host, pair })) ?? await pass(kitPairSub(pair), name, { aud })
  )
  // A place among several on one server is reached by its own address: the name the request asks for.
  const socket = extra.host ? new WebSocket(`ws://localhost:${port}/ws`, { headers: { host: extra.host } }) : new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  /** The next message of a kind not read yet; fails when none came for long (a busy machine is not a failure). */
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + PATIENCE
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 50) })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(extra.forge ? 'another nonce' : challenge.nonce))
  send({ t: 'hello', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: Buffer.from(signed).toString('base64url'), name, ...(extra.password ? { password: extra.password } : {}), ...(extra.invite ? { invite: extra.invite } : {}), ...(resolvedAccount ? { account: resolvedAccount } : {}), ...(extra.admin ? { admin: extra.admin } : {}), ...(extra.passkey ? { passkey: extra.passkey(challenge.nonce) } : {}), ...(extra.code !== undefined ? { code: extra.code } : {}), ...(extra.rejoin ? { rejoin: true as const } : {}) })
  // In, or turned away, before the next one knocks: the first in a new place owns it. Two people let in side by side once
  // came in the other order (CI runner, 2026-12-26): the test waited 15 s for what the server had refused the second one.
  const heard = inbox.length, end = Date.now() + PATIENCE
  while (inbox.length === heard && socket.readyState === WebSocket.OPEN && Date.now() < end) await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 50) })
  return { socket, next, send, pair, inbox }
}
export const adminKey = (server: ReturnType<typeof start>): string => {
  server.store.setSetting('admin_key', 'the-key')
  return 'the-key'
}

/** A voice room of a member's own on the hub: members make none (20 Dec. 2026), so the staff makes it and gives it. */
export async function giveRoom(staff: Awaited<ReturnType<typeof person>>, member: Awaited<ReturnType<typeof person>>, memberId: string, name: string, extra: Partial<Extract<ClientMessage, { t: 'channel' }>> = {}) {
  staff.send({ t: 'channel', op: 'create', name, kind: 'voice', ephemeral: false, ...extra } as ClientMessage)
  const made = (await staff.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === name))).channels.find((c) => c.kind === 'voice' && c.name === name)!
  staff.send({ t: 'room', op: 'transfer', channel: made.id, member: memberId })
  return (await member.next('channels', (m) => m.channels.find((c) => c.id === made.id)?.owner === memberId)).channels.find((c) => c.id === made.id)!
}

/** A real picture, as small as one gets: a 1 x 1 PNG. */
export const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
export const post = (port: number, token: string | null, body: Uint8Array | string, query = '') =>
  fetch(`http://localhost:${port}/api/files${query}`, { method: 'POST', body, headers: token ? { authorization: `Bearer ${token}` } : {} })

// ---- the Rooftop account: a pass signed by the account service says who this is

const passes = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
const { kty, crv, x: passX, y: passY } = await crypto.subtle.exportKey('jwk', passes.publicKey)
export const passKey = { kty: kty!, crv: crv!, x: passX!, y: passY! }
const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
export async function pass(sub: string, name: string, { aud = 'localhost', exp = Date.now() / 1000 + 300, key = passes.privateKey, cat, act }: { aud?: string; exp?: number; key?: CryptoKey; cat?: number; act?: 'forget' } = {}): Promise<string> {
  const body = `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub, name, aud, exp, ...(cat !== undefined ? { cat } : {}), ...(act ? { act } : {}) })}`
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body))
  return `${body}.${Buffer.from(signed).toString('base64url')}`
}
export async function forgetProof(sub: string, { aud = 'localhost', exp = Date.now() / 1000 + 60, key = passes.privateKey }: { aud?: string; exp?: number; key?: CryptoKey } = {}): Promise<string> {
  const body = `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub, act: 'account-deleted', aud, exp })}`
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(body))
  return `${body}.${Buffer.from(signed).toString('base64url')}`
}
export const welcomeOf = async (who: Awaited<ReturnType<typeof person>>) => {
  const welcome = await who.next('welcome')
  return { id: welcome.me, member: welcome.members.find((one) => one.id === welcome.me)! }
}
