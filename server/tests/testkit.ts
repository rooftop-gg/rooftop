// What the role and moderation tests share: a folder, a signed Rooftop pass, someone at the door, and a hub to try them on.
import { afterAll } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from './local-pass'
import { PATIENCE } from './patience'

process.env.ROOFTOP_MEDIA_URL ||= 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY ||= 'testkey'
process.env.ROOFTOP_MEDIA_SECRET ||= 'a secret shared with the media server'

const folders: string[] = []
export const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-test-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

const passes = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
const { kty, crv, x: passX, y: passY } = await crypto.subtle.exportKey('jwk', passes.publicKey)
export const passKey = { kty: kty!, crv: crv!, x: passX!, y: passY! }
const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url')
export async function pass(sub: string, name: string, aud = 'localhost'): Promise<string> {
  const body = `${part({ alg: 'ES256', typ: 'JWT' })}.${part({ sub, name, aud, exp: Date.now() / 1000 + 300 })}`
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, passes.privateKey, new TextEncoder().encode(body))
  return `${body}.${Buffer.from(signed).toString('base64url')}`
}

const tkPairIds = new WeakMap<CryptoKeyPair, string>()
let tkPairSeq = 0
function tkPairSub(pair: CryptoKeyPair): string {
  let id = tkPairIds.get(pair)
  if (!id) { id = `a-tk-${++tkPairSeq}`; tkPairIds.set(pair, id) }
  return id
}

/** Someone at a server's door, with their own key; on an account when `account` is given. */
export async function person(port: number, name: string, extra: { host?: string; account?: string; invite?: string; admin?: string; code?: string; pair?: CryptoKeyPair; asGuest?: boolean } = {}) {
  const pair = extra.pair ?? await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const aud = (extra.host ?? 'localhost').split(':')[0] || 'localhost'
  const resolvedAccount = extra.account ?? (
    extra.asGuest || extra.code
      ? undefined
      : (await mintLocalPass(port, name, { host: extra.host, pair })) ?? await pass(tkPairSub(pair), name, aud)
  )
  const socket = extra.host ? new WebSocket(`ws://localhost:${port}/ws`, { headers: { host: extra.host } }) : new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true, wait = PATIENCE): Promise<Of<T>> => {
    const end = Date.now() + wait
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 50) })
    }
  }
  /** Nothing of this kind comes within a short while. */
  const none = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true, wait = 300): Promise<boolean> => {
    try { await next(kind, match, wait); return false } catch { return true }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce))
  send({ t: 'hello', protocol: PROTOCOL, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: Buffer.from(signed).toString('base64url'), name, ...(extra.invite ? { invite: extra.invite } : {}), ...(extra.code ? { code: extra.code } : {}), ...(resolvedAccount ? { account: resolvedAccount } : {}), ...(extra.admin ? { admin: extra.admin } : {}) })
  /** The error the server answers the last thing with. */
  const refused = async (): Promise<string> => (await next('error')).code
  return { socket, next, none, send, pair, inbox, refused }
}

type Someone = Awaited<ReturnType<typeof person>> & { id: string }

/**
 * A voice room of `member`'s own on the hub: members make none (20 Dec. 2026), so `staff` makes it and gives it to them.
 * `staff` stays a mod of it.
 */
export async function roomFor(staff: Someone, member: Someone, name: string) {
  staff.send({ t: 'channel', op: 'create', name, kind: 'voice', ephemeral: false })
  const made = (await staff.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === name))).channels.find((c) => c.kind === 'voice' && c.name === name)!
  staff.send({ t: 'room', op: 'transfer', channel: made.id, member: member.id })
  return (await member.next('channels', (m) => m.channels.find((c) => c.id === made.id)?.owner === member.id)).channels.find((c) => c.id === made.id)!
}

/**
 * The hub, with its people: Lea runs the hub (the first account), Heri owns the room « Squad » and named Nora its mod,
 * Liam is a member, Tom another member, Lou a guest; everyone sits in Squad's call.
 */
export async function hubWithSquad({ legacyRoomKeys = false } = {}) {
  const server = start({ legacyRoomKeys, port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', main: 'hub', reportCooldownMs: 0 })
  const host = 'hub.places.test'
  const join = async (name: string, account?: string) => {
    const who = await person(server.port, account ? 'x' : name, { host, ...(account ? { account: await pass(account, name, host) } : {}) })
    const welcome = await who.next('welcome')
    return Object.assign(who, { id: welcome.me, welcome })
  }
  const lea = await join('Lea', 'a-lea')
  const heri = await join('Heri', 'a-heri')
  lea.send({ t: 'role', op: 'assign', member: heri.id, roleIds: ['admin'] })
  await heri.next('member', (m) => m.member.id === heri.id && !!m.member.roleIds?.includes('admin'))
  const nora = await join('Nora', 'a-nora')
  const liam = await join('Liam', 'a-liam')
  const tom = await join('Tom', 'a-tom')
  const lou = await join('Lou', 'a-lou')
  heri.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'voice', ephemeral: false })
  const room = (await heri.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Squad'))).channels.find((c) => c.kind === 'voice' && c.name === 'Squad')!
  heri.send({ t: 'channel', op: 'create', name: 'Squad', kind: 'text' })
  const text = (await heri.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'Squad'))).channels.find((c) => c.kind === 'text' && c.name === 'Squad')!
  lea.send({ t: 'room', op: 'transfer', channel: text.id, member: heri.id })
  await heri.next('channels', (m) => m.channels.find((c) => c.id === text.id)?.owner === heri.id)
  heri.send({ t: 'room', op: 'mod', channel: room.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.mods?.includes(nora.id))
  const lobby = lea.welcome.channels.find((c) => c.kind === 'voice' && c.name === 'Lobby')!
  const lobbyText = lea.welcome.channels.find((c) => c.kind === 'text' && c.name === 'Lobby')!
  for (const one of [lea, heri, nora, liam, tom, lou]) {
    one.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
    await one.next('media')
  }
  return { server, host, lea, heri, nora, liam, tom, lou, room, text, lobby, lobbyText, join }
}
