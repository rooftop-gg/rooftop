import { opensInTime, whenBack } from './comeback'
import { createHeldActions, SHORT_CUT } from './held-actions'
import {
  PROTOCOL, replySnippet,
  type Category, type Channel, type ChannelRead, type ClientMessage, type CustomEmoji, type ErrorCode, type FileAttachmentMeta, type FileRef, type Member, type Message, type PasskeyRef, type PlaceCapabilities, type Refusal, type Role, type ServerEvent, type ServerInfo, type ServerMessage, type VoiceState,
} from '../../../shared/protocol'
import { presetAvatarIndex, type MessagePersona } from '../../../shared/profiles'
import type { E2eeServerOp, EncryptedMessageEnvelope, PlaceE2eeClientOp } from '../../../shared/e2ee'
import type { SearchSort } from '../../../shared/search'
import type { Identity } from './identity'
import type { PasskeyProof } from '../../../shared/protocol'
import { canOfferPasskey, makePasskey, provePasskey } from './passkey'
import { createSealing, seals } from './seal'
import { askedAgain, fileUrl, refusalOf, sendEncryptedFile, sendFile } from './upload'

/**
 * The connection to one server and what it has told us: who is there, the channels, what was
 * written. It comes back by itself when it drops; being turned away at the door does not.
 */
/** `door`: the server answered and waits to hear who we are (knock), before anyone is let in. */
export type Status = 'idle' | 'connecting' | 'door' | 'online' | 'offline' | 'refused'
/** What the server says about an email or the code mailed to it. */
export type MailState = Extract<ServerMessage, { t: 'email' }>['state']

/** What we hold of a text channel. */
export interface Log {
  messages: Message[]
  /** Older messages exist on the server. */
  more: boolean
  loaded: boolean
  asking: 'latest' | 'older' | 'around' | 'newer' | null
  unread: number
  /** Not at the present: a page around a message (a link, a result), newer lines on the server. */
  newer?: boolean
  /** The message a page was asked around, and whether it was there (false: deleted). */
  around?: { id: number; found: boolean }
}

/**
 * A message of ours the server has not written yet: shown greyed « Sending… » under the others, sent again when the
 * connection comes back, « Retry » when the server refused it or never answered. Kept on this device until it is written.
 */
export interface Pending {
  nonce: string
  channel: string
  text: string
  files?: string[]
  fileMeta?: Record<string, FileAttachmentMeta>
  reply?: number
  /** A reply that does not tell the one it answers. */
  quiet?: true
  persona?: MessagePersona
  e2ee?: EncryptedMessageEnvelope
  at: number
  state: 'sending' | 'failed'
  /** Why the server said no. Failed without it: no answer came, and it goes again when the connection comes back. */
  refused?: string
  /** Who wrote it (our id on that server, or on the front desk): another account never sends it. */
  me?: string
}

export interface SayExtras {
  fileMeta?: Record<string, FileAttachmentMeta>
  e2ee?: EncryptedMessageEnvelope
  /** The name it already has (a message whose files went first): never a second one. */
  nonce?: string
}
/** How long a send over an open connection waits for its message before it says « not sent ». */
export const SEND_WAIT = 15_000

/**
 * What we come to the door with. A name makes a new member (or says who this device already
 * is); `passkey` or `code` come into an account that exists, and the name is then the account's.
 */
export interface Credentials { name: string; password?: string; admin?: string; invite?: string; account?: string; /** Fails when a pass is due and could not be had; undefined for who has no account. */ refreshAccount?: () => Promise<string | undefined>; /** Nobody comes in there without an account. */ accountOnly?: boolean; passkey?: boolean; code?: string; email?: string; emailCode?: string; rejoin?: boolean }

export interface Net {
  readonly status: Status
  /** Offline for long enough to be said: an update of the server is over before. */
  readonly lost: boolean
  readonly refusal: Refusal | undefined
  readonly base: string
  readonly info: ServerInfo | null
  readonly me: string | undefined
  /** True when the signed-in account belongs to the Rooftop platform team. */
  readonly staff: boolean
  /** Server-authoritative place-wide capabilities pushed on welcome and live `caps` updates. */
  readonly caps: PlaceCapabilities | null
  /** The key an invitation to this server carries, where people come by invitation: for the link we send. */
  readonly invite: string
  readonly channels: Channel[]
  readonly categories: Category[]
  readonly roles: Role[]
  readonly emojis: CustomEmoji[]
  readonly events: ServerEvent[]
  readonly members: ReadonlyMap<string, Member>
  /** The address this server's passkeys are tied to, the passkeys of our account, and the code we asked for. */
  readonly rp: string | undefined
  readonly passkeys: PasskeyRef[] | null
  /** The email our account is known by here, when it has one. */
  readonly email: string | undefined
  /** Stand at a server's door without coming in: what it is, and a way to ask it things first. */
  knock(base: string): void
  /** Ask for a code by mail, or (with the code) what it is worth. At the door or once in. */
  mail(email: string, code?: string): Promise<MailState>
  /** At the door, let the browser offer a passkey from the email field, and come in if one is picked. */
  offerPasskey(): void
  /** At the door: the pass to show as a QR code, for a device already in to scan. Asked for with askQr(). */
  readonly qr: { pass: string; until: number } | null
  askQr(password?: string): void
  /** Once in: let the device that shows this pass into our account. */
  approve(pass: string): Promise<boolean>
  readonly code: { code: string; until: number } | null
  /** Make a passkey on this device and hand it to the server. Rejects when the device or the person says no. */
  addPasskey(): Promise<void>
  removePasskey(id: string): void
  /** Ask for a code that lets one more device into this account. */
  askCode(): void
  connect(base: string, credentials: Credentials): void
  disconnect(): void
  log(channel: string): Log
  /** The text channel on screen: its messages are read as they come. */
  watch(channel: string | null): void
  older(channel: string): void
  /** Search the texts one may read: the answer comes as `found`. */
  search(q: string, before?: number, sort?: SearchSort): void
  /** The page around a message, unless it is already held. */
  around(channel: string, id: number): void
  /** The next page toward the present, when not at it. */
  newer(channel: string): void
  /** Back to the latest lines. */
  present(channel: string): void
  /** `quiet`: a reply that does not tell the one it answers (« @ prévenir » turned off). */
  say(channel: string, text: string, files?: string[], reply?: number, quiet?: boolean, persona?: MessagePersona, extras?: SayExtras): void
  setProfile(profile: { name?: string; avatar?: string | null; mood?: string | null; color?: string | null }): void
  /** Where we stopped reading a text channel, as the server keeps it for all our devices (none before it said). */
  readOf(channel: string): ChannelRead | undefined
  /** Read up to this message: said to the server when the mark moves forward, or rewound when `rewind` is true. */
  markRead(channel: string, upTo: number, rewind?: boolean): void
  /** Every text channel of this place read (« Tout marquer comme lu »). */
  markAllRead(): void
  /** Our messages of a channel not written yet, oldest first. */
  pending(channel: string): Pending[]
  /** A message not sent, sent again; or let go. */
  retry(nonce: string): void
  drop(nonce: string): void
  /** The server said it took this message of ours (lately). */
  taken(nonce: string): boolean
  /** Put an emoji under a message, or take yours back. */
  react(message: number, emoji: string): void
  /** Say that we are writing in a channel; at most once every few seconds. */
  writing(channel: string): void
  /** Who is writing in a channel right now, ourselves left out. */
  typing(channel: string): string[]
  /** Post a picture to the server; what comes back names it in a message or as a photo. */
  upload(picture: Blob, width: number, height: number): Promise<FileRef>
  /** Post a document or media attachment to the server; what comes back names it in a message. */
  uploadFile(file: Blob, name: string, width?: number, height?: number, onProgress?: (percent: number) => void): Promise<FileRef>
  /** Post an opaque client-side encrypted blob (`?encrypted=1`) for an encrypted private channel. */
  uploadEncrypted(ciphertext: Blob, onProgress?: (percent: number) => void): Promise<FileRef>
  /** Send one persistent E2EE Delivery Service op on this place server (vault ops stay on Home). */
  e2ee(op: PlaceE2eeClientOp): boolean
  /** Subscribe to incoming persistent E2EE Delivery Service events from this place server. */
  onE2ee(handler: (op: E2eeServerOp) => void): () => void
  /** Where a kept picture is served. */
  file(id: string): string
  /** Upload a lightweight live JPEG preview of our active screen share for sidebar hover cards. */
  postStreamPreview(channelId: string, jpeg: Blob): Promise<boolean>
  /** Fetch a member's latest screen-share hover preview JPEG (returns null if unavailable). */
  fetchStreamPreview(channelId: string, memberId: string): Promise<Blob | null>
  /** `resume`: where we already were, said again; it never takes the call from another device of ours. */
  voice(state: VoiceState | null, resume?: boolean): void
  send(message: ClientMessage): void
  /** Send a message and report whether the WebSocket was actually OPEN when queued. */
  trySend(message: ClientMessage): boolean
  /** Make sure the server still answers, without waiting for the next ping. */
  check(): void
  /** When the server last said anything, by `performance.now()`; 0 before it did. */
  readonly heardAt: number
  on(handler: (message: ServerMessage) => void): () => void
  onStatus(handler: (status: Status) => void): () => void
  onChange(handler: () => void): () => void
}

/** On a new connection: what was on its way, and what no answer came for. After a day, only a tap sends it. */
export const goesAgain = (one: Pending, now = Date.now()): boolean => one.state === 'sending' || (!one.refused && now - one.at < 24 * 3_600_000)

/** A send's own name: random, so two devices never pick the same. */
export const newNonce = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`

/** WebSocket liveness probe cadence & timeout: worst-case silent drop detection <= 16 s (< 20 s). */
export const WS_PING_EVERY_MS = 10_000
export const WS_PONG_TIMEOUT_MS = 6_000
/** How many times a pass is asked again before going in without it. */
const PASS_TRIES = 3

const PING_EVERY = WS_PING_EVERY_MS
const PONG_TIMEOUT = WS_PONG_TIMEOUT_MS
const fileRefused = (): string => 'the file was refused'

export function createNet(identity: Identity): Net {
  let socket: WebSocket | null = null
  let status: Status = 'idle'
  let refusal: Refusal | undefined
  let base = ''
  let credentials: Credentials = { name: '' }
  let info: ServerInfo | null = null
  let me: string | undefined
  let staff = false
  let caps: PlaceCapabilities | null = null
  let invite = ''
  let channels: Channel[] = []
  let categories: Category[] = []
  let roles: Role[] = []
  let emojis: CustomEmoji[] = []
  let events: ServerEvent[] = []
  const members = new Map<string, Member>()
  const logs = new Map<string, Log>()
  let watched: string | null = null
  /** What lets this connection post pictures. */
  let ticket = ''
  let rp: string | undefined
  let passkeys: PasskeyRef[] | null = null
  let code: { code: string; until: number } | null = null
  let email: string | undefined
  /** At the door: we knocked, and hold what the server gave us to sign until we come in. */
  let knocking = false
  let nonce = ''
  let mailWait: ((state: MailState) => void) | null = null
  let offering: AbortController | null = null
  let qr: { pass: string; until: number } | null = null
  let asking = false
  /** Our messages not written yet, kept on this device per server: a dropped connection or a reload does not lose them. */
  let outbox: Pending[] = []
  /** Where we stopped reading each text channel, as the server said it. */
  const reads = new Map<string, ChannelRead>()
  const waits = new Map<string, ReturnType<typeof setTimeout>>()
  const outboxKey = (): string => `rooftop.outbox:${base}`
  const keepOutbox = (): void => {
    if (!base || typeof localStorage === 'undefined') return
    // Strip E2EE plaintext preview and sensitive metadata before persisting to localStorage so zero plaintext touches disk.
    const serialized = outbox.map((one) => (one.e2ee ? { ...one, text: '🔒', fileMeta: undefined, persona: undefined } : one))
    try { if (serialized.length) localStorage.setItem(outboxKey(), JSON.stringify(serialized)); else localStorage.removeItem(outboxKey()) } catch { /* full or closed: memory still has it */ }
  }
  const loadOutbox = (): void => {
    outbox = []
    if (!base || typeof localStorage === 'undefined') return
    try {
      const kept = JSON.parse(localStorage.getItem(outboxKey()) ?? '[]') as Pending[]
      if (Array.isArray(kept)) outbox = kept.filter((one) => one && typeof one.nonce === 'string' && typeof one.channel === 'string' && typeof one.text === 'string')
    } catch { /* not ours */ }
  }
  let approval: ((ok: boolean) => void) | null = null
  /** Who waits for the server's word about our account: the question for a new passkey, then its keeping. */
  let waiting: { resolve: (challenge: string | undefined) => void; reject: (error: Error) => void } | null = null
  /** Who is writing where, and until when we believe it without hearing again. */
  const writers = new Map<string, Map<string, ReturnType<typeof setTimeout>>>()
  let wrote = 0
  const tries = { count: 0 }
  let stopWaiting = (): void => {}
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let probeTimer: ReturnType<typeof setTimeout> | null = null
  let pongTimer: ReturnType<typeof setTimeout> | null = null
  let pongSupported = false
  let heardAt = 0
  const clearHeartbeat = (): void => {
    if (pingTimer) clearInterval(pingTimer)
    if (probeTimer) clearTimeout(probeTimer)
    if (pongTimer) clearTimeout(pongTimer)
    pingTimer = null
    probeTimer = null
    pongTimer = null
    pongSupported = false
  }
  const clearPong = (): void => {
    if (pongTimer) { clearTimeout(pongTimer); pongTimer = null }
  }
  /**
   * A connection that stopped answering is let go at once. The browser's own close waits for the other side to agree,
   * a minute or more on a connection the network dropped (Wi-Fi changed, a sleep): reconnecting only then left the
   * call's place to the server's grace and the call cut.
   */
  const abandon = (ws: WebSocket): void => {
    // Already closed: its own close, with its code, is on its way.
    if (ws.readyState === WebSocket.CLOSED) return
    const lost = ws.onclose
    ws.close()
    lost?.call(ws, new Event('close') as CloseEvent)
  }
  const sendPing = (ws: WebSocket): void => {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(JSON.stringify({ t: 'ping' } satisfies ClientMessage))
    } catch {
      abandon(ws)
      return
    }
    if (pongSupported && !pongTimer) {
      pongTimer = setTimeout(() => {
        pongTimer = null
        if (socket === ws) abandon(ws)
      }, PONG_TIMEOUT)
    }
  }
  /** One question at a time, the usual ping's included: a slow line keeps the whole wait it was given. */
  const check = (): void => { if (socket && pongSupported && !pongTimer) sendPing(socket) }
  const startHeartbeat = (ws: WebSocket): void => {
    clearHeartbeat()
    pongSupported = true
    probeTimer = setTimeout(() => { probeTimer = null; sendPing(ws) }, 2000)
    pingTimer = setInterval(() => sendPing(ws), PING_EVERY)
  }
  const messageHandlers = new Set<(message: ServerMessage) => void>()
  const e2eeHandlers = new Set<(op: E2eeServerOp) => void>()
  const statusHandlers = new Set<(status: Status) => void>()
  const changeHandlers = new Set<() => void>()

  const changed = (): void => { for (const handler of changeHandlers) handler() }
  let lostAt = 0
  let lostTimer: ReturnType<typeof setTimeout> | undefined
  const setStatus = (next: Status): void => {
    if (status === next) return
    const before = status
    status = next
    if (before === 'online' && (next === 'offline' || next === 'connecting')) {
      lostAt = Date.now()
      lostTimer = setTimeout(() => changed(), SHORT_CUT)
    } else if (next !== 'offline' && next !== 'connecting') {
      lostAt = 0
      clearTimeout(lostTimer)
    }
    for (const handler of statusHandlers) handler(next)
    changed()
  }
  const trySend = (message: ClientMessage): boolean => {
    if (socket?.readyState !== WebSocket.OPEN) return false
    socket.send(JSON.stringify(message))
    return true
  }
  const held = createHeldActions()
  const send = (message: ClientMessage): void => {
    if (base && status !== 'online' && held.keep(message)) return
    void trySend(message)
  }
  const sealFirst = createSealing({
    seal: () => seals.room && ((channel, text, persona) => seals.room!(base, channel, text, persona)),
    held: (one) => outbox.includes(one) && one.me === me,
    sealed: (one) => { keepOutbox(); if (one.state === 'sending') post(one); changed() },
    failed: (one) => { one.state = 'failed'; keepOutbox(); changed() },
  })
  /** A pending message on its way: over an open connection it waits for its message, else it waits for the connection. */
  const post = (one: Pending): void => {
    clearTimeout(waits.get(one.nonce))
    waits.delete(one.nonce)
    if (status !== 'online' || socket?.readyState !== WebSocket.OPEN) return
    if (!one.e2ee && channels.some((channel) => channel.id === one.channel && channel.encrypted)) { sealFirst(one); return }
    if (one.e2ee) {
      send({ t: 'say', channel: one.channel, text: '', nonce: one.nonce, ...(one.files?.length ? { files: one.files } : {}), ...(one.reply ? { reply: one.reply, ...(one.quiet ? { quiet: true as const } : {}) } : {}), e2ee: one.e2ee })
    } else {
      send({ t: 'say', channel: one.channel, text: one.text, nonce: one.nonce, ...(one.files?.length ? { files: one.files } : {}), ...(one.fileMeta && Object.keys(one.fileMeta).length ? { fileMeta: one.fileMeta } : {}), ...(one.reply ? { reply: one.reply, ...(one.quiet ? { quiet: true as const } : {}) } : {}), ...(one.persona ? { persona: one.persona } : {}) })
    }
    waits.set(one.nonce, setTimeout(() => {
      waits.delete(one.nonce)
      if (one.state !== 'sending' || !outbox.includes(one)) return
      one.state = 'failed'
      keepOutbox()
      changed()
    }, SEND_WAIT))
  }
  const settle = (nonce: string): void => {
    clearTimeout(waits.get(nonce))
    waits.delete(nonce)
    const before = outbox.length
    outbox = outbox.filter((one) => one.nonce !== nonce)
    if (outbox.length !== before) keepOutbox()
  }
  /** The nonces the server said it took, the last ones (« Envoyer à… » waits on its word). */
  const heard = new Set<string>()
  const took = (nonce: string): void => {
    heard.add(nonce)
    if (heard.size > 200) heard.delete(heard.values().next().value as string)
    settle(nonce)
  }
  const log = (channel: string): Log => {
    let found = logs.get(channel)
    if (!found) { found = { messages: [], more: false, loaded: false, asking: null, unread: 0 }; logs.set(channel, found) }
    return found
  }
  const ask = (channel: string): void => {
    const held = log(channel)
    if (held.loaded || held.asking || status !== 'online') return
    held.asking = 'latest'
    send({ t: 'history', channel })
  }

  const stopped = (channel: string, member: string): void => {
    const here = writers.get(channel)
    clearTimeout(here?.get(member))
    here?.delete(member)
  }

  async function receive(message: ServerMessage): Promise<void> {
    if (!message || typeof message !== 'object' || typeof (message as { t?: unknown }).t !== 'string') return
    clearPong()
    heardAt = performance.now()
    if (message.t === 'pong') { pongSupported = true; return }
    switch (message.t) {
      case 'challenge': {
        info = message.info
        rp = message.rp
        // Knocking: the door is open, nobody came in yet. What it gave us to sign is kept for when we do.
        if (knocking) { nonce = message.nonce; qr = null; asking = false; setStatus('door'); changed(); return }
        await hello(message.nonce)
        changed()
        return
      }
      case 'welcome': {
        me = message.me
        staff = Boolean(message.staff)
        caps = message.caps ?? null
        info = message.info
        invite = message.invite ?? ''
        channels = message.channels
        categories = message.categories ?? []
        roles = message.roles ?? []
        emojis = message.emojis ?? []
        events = message.events ?? []
        ticket = message.upload ?? ''
        members.clear()
        for (const member of message.members) members.set(member.id, member)
        tries.count = 0
        // The admin key is used once: a reconnection does not send it again. Nor a passkey, code, or explicit hub rejoin:
        // a sleep/wake reconnect must never silently undo a Hub leave performed on another device.
        delete credentials.admin
        delete credentials.passkey
        delete credentials.code
        delete credentials.email
        delete credentials.emailCode
        delete credentials.rejoin
        credentials.name = members.get(message.me)?.name ?? credentials.name
        code = null
        knocking = false
        nonce = ''
        qr = null
        asking = false
        // What was missed while away is read again from the server.
        for (const held of logs.values()) { held.loaded = false; held.asking = null }
        if (socket) startHeartbeat(socket)
        setStatus('online')
        if (watched) ask(watched)
        for (const action of held.take()) send(action)
        // What we wrote while the connection was down goes now; a channel gone takes its messages with it.
        outbox = outbox.filter((one) => one.me === me && channels.some((channel) => channel.id === one.channel))
        keepOutbox()
        for (const one of outbox) if (goesAgain(one)) { one.state = 'sending'; post(one) }
        break
      }
      case 'refused': {
        // Nobody could say who this is while the account service is down: no answer yet, a pass will tell.
        if (message.reason === 'identity' && bare && credentials.accountOnly) {
          turnedAway = true
          const previous = socket
          socket = null
          previous?.close()
          open(true)
          break
        }
        refusal = message.reason
        setStatus('refused')
        break
      }
      case 'email': mailWait?.(message.state); mailWait = null; break
      case 'qr': {
        // Waiting with a code spent what the door gave us to sign: it comes with something new.
        qr = { pass: message.pass, until: message.until }
        nonce = message.nonce
        asking = false
        offering?.abort()
        offering = null
        break
      }
      case 'approved': approval?.(message.ok); approval = null; break
      case 'account': {
        passkeys = message.passkeys
        email = message.email
        waiting?.resolve(message.challenge)
        waiting = null
        break
      }
      case 'code': code = { code: message.code, until: message.until }; break
      case 'taken': took(message.nonce); break
      case 'error': {
        const refused = message.nonce ? outbox.find((one) => one.nonce === message.nonce) : undefined
        if (refused) {
          clearTimeout(waits.get(refused.nonce))
          waits.delete(refused.nonce)
          refused.state = 'failed'
          refused.refused = message.code
          keepOutbox()
          break
        }
        if (message.code === 'bad') waiting?.reject(new Error('the server did not take it'))
        waiting = null
        break
      }
      case 'member': {
        if (message.member.left) members.delete(message.member.id)
        else members.set(message.member.id, message.member)
        break
      }
      case 'invite': invite = message.invite; break
      case 'staff': staff = Boolean(message.staff); break
      case 'caps': caps = message.caps; break
      case 'channels': {
        channels = message.channels
        if (message.categories) categories = message.categories
        for (const id of [...logs.keys()]) if (!channels.some((channel) => channel.id === id)) logs.delete(id)
        break
      }
      case 'categories': {
        categories = message.categories
        break
      }
      case 'roles': {
        roles = message.roles
        break
      }
      case 'watch': {
        channels = channels.map((ch) => {
          if (ch.id !== message.channel) return ch
          if (message.watch) return { ...ch, watch: message.watch }
          const { watch: _drop, ...rest } = ch
          return rest
        })
        break
      }
      case 'radio': {
        channels = channels.map((ch) => {
          if (ch.id !== message.channel) return ch
          if (message.radio) return { ...ch, radio: message.radio }
          const { radio: _drop, ...rest } = ch
          return rest
        })
        break
      }
      case 'info': info = message.info; break
      case 'numbers': if (info) info = { ...info, online: message.online, members: message.members, voice: message.voice }; break
      case 'emojis': emojis = message.emojis; break
      case 'events': events = message.events; break
      case 'message': {
        const held = log(message.message.channel)
        stopped(message.message.channel, message.message.author)
        if (message.message.nonce && message.message.author === me) took(message.message.nonce)
        // Our send said again: the server answers with the message it already wrote.
        if (held.messages.some((item) => item.id === message.message.id)) break
        // Away from the present (a page around a message): the line waits on the server, under « Jump to present ».
        if (held.loaded && !held.newer) held.messages.push(message.message)
        // Someone else's words after our mark wait to be read (sound and system event lines never do).
        const mark = reads.get(message.message.channel)
        if (mark && message.message.author !== me && !message.message.sound && !message.message.event && message.message.id > mark.upTo) mark.unread += 1
        if (message.message.author !== me && !message.message.sound && !message.message.event && (watched !== message.message.channel || document.hidden)) held.unread += 1
        break
      }
      case 'reads': {
        reads.clear()
        for (const one of message.reads) reads.set(one.channel, { ...one })
        break
      }
      case 'read': {
        const { t: _, rewind, ...mark } = message
        const known = reads.get(mark.channel)
        // An answer older than what this device already marked does not take it back, unless explicitly rewound.
        if (!known || rewind || mark.upTo >= known.upTo) reads.set(mark.channel, mark)
        break
      }
      case 'reactions': {
        const said = logs.get(message.channel)?.messages.find((item) => item.id === message.message)
        if (said) said.reactions = message.reactions
        break
      }
      case 'edited': {
        const held = logs.get(message.channel)
        if (held) held.messages = held.messages.map((item) => {
          if (item.id === message.message.id) return message.message
          if (!item.reply || item.reply.gone || item.reply.id !== message.message.id || message.message.e2ee) return item
          return { ...item, reply: { ...item.reply, text: replySnippet(message.message.text, message.message.files, message.message.embeds) } }
        })
        break
      }
      case 'unsaid': {
        const held = logs.get(message.channel)
        if (held) held.messages = held.messages.filter((item) => item.id !== message.message)
        break
      }
      case 'webhooks': {
        const byId = new Map(message.hooks.map((h) => [h.id, h]))
        for (const held of logs.values()) {
          let dirty = false
          const next = held.messages.map((item) => {
            if (!item.webhook) return item
            const h = byId.get(item.webhook.id)
            if (!h || item.webhook.avatar === h.avatar) return item
            dirty = true
            const { avatar: _old, ...rest } = item.webhook
            return { ...item, webhook: h.avatar ? { ...rest, avatar: h.avatar } : rest }
          })
          if (dirty) held.messages = next
        }
        break
      }
      case 'webhook_avatar': {
        const nextAvatar = message.avatar ?? undefined
        for (const held of logs.values()) {
          let dirty = false
          const next = held.messages.map((item) => {
            if (!item.webhook || item.webhook.id !== message.id || item.webhook.avatar === nextAvatar) return item
            dirty = true
            const { avatar: _old, ...rest } = item.webhook
            return { ...item, webhook: nextAvatar ? { ...rest, avatar: nextAvatar } : rest }
          })
          if (dirty) held.messages = next
        }
        break
      }
      case 'typing': {
        if (message.member === me) break
        const here = writers.get(message.channel) ?? new Map<string, ReturnType<typeof setTimeout>>()
        writers.set(message.channel, here)
        clearTimeout(here.get(message.member))
        // Believed for six seconds: someone still writing says so again before that.
        here.set(message.member, setTimeout(() => { stopped(message.channel, message.member); changed() }, 6000))
        break
      }
      case 'history': {
        const held = log(message.channel)
        if (message.around) {
          const foundTarget = message.messages.some((one) => one.id === message.around)
          if (foundTarget || message.messages.length > 0) {
            held.messages = message.messages
            held.newer = !!message.newer
            held.more = message.more
          } else if (held.messages.length === 0) {
            send({ t: 'history', channel: message.channel })
          }
          held.around = { id: message.around, found: foundTarget }
          if (held.asking === 'around') held.asking = null
        } else if (message.after) {
          const have = new Set(held.messages.map((one) => one.id))
          held.messages = [...held.messages, ...message.messages.filter((one) => !have.has(one.id))]
          held.newer = !!message.newer
          held.more = message.more
          if (held.asking === 'newer') held.asking = null
        } else if (typeof message.before === 'number' || held.asking === 'older') {
          if (typeof message.before !== 'number' || held.messages[0]?.id === message.before) {
            const have = new Set(held.messages.map((one) => one.id))
            held.messages = [...message.messages.filter((one) => !have.has(one.id)), ...held.messages].sort((a, b) => a.id - b.id)
            held.more = message.more
          }
          if (held.asking === 'older') held.asking = null
        } else {
          // Never let a stale latest-page reply clobber an in-flight `around` jump.
          if (held.asking === 'around') break
          held.messages = message.messages
          held.newer = false
          held.more = message.more
          if (held.asking === 'latest') held.asking = null
        }
        held.loaded = true
        break
      }
      case 'e2ee': {
        const { t: _t, ...op } = message
        for (const handler of e2eeHandlers) handler(op)
        return
      }
      default: break
    }
    for (const handler of messageHandlers) handler(message)
    changed()
  }

  /** Say who we are over what the server gave us to sign, with whatever we come with. */
  async function hello(given: string, ready?: PasskeyProof): Promise<void> {
    offering?.abort()
    offering = null
    const signature = await identity.sign(given)
    let proof = ready
    if (!proof && credentials.passkey) {
      try { proof = await provePasskey(given, rp ?? '') } catch {
        // The person closed the question. With a name, this device comes in as itself; without, back to the door.
        delete credentials.passkey
        if (!credentials.name) { const previous = socket; socket = null; previous?.close(); setStatus('idle'); return }
      }
    }
    send({ t: 'hello', protocol: PROTOCOL, key: identity.key, signature, name: proof || credentials.code ? '' : credentials.name, ...(credentials.password ? { password: credentials.password } : {}), ...(credentials.admin ? { admin: credentials.admin } : {}), ...(credentials.invite ? { invite: credentials.invite } : {}), ...(credentials.account ? { account: credentials.account } : {}), ...(proof ? { passkey: proof } : {}), ...(credentials.code ? { code: credentials.code } : {}), ...(credentials.email ? { email: credentials.email, emailCode: credentials.emailCode ?? '' } : {}), ...(credentials.rejoin ? { rejoin: true as const } : {}) })
  }

  /** A new place, or the same one: what was true of another is forgotten. */
  const turnTo = (nextBase: string): void => {
    const target = nextBase.replace(/\/$/, '')
    if (target !== base) {
      held.clear()
      info = null
      me = undefined
      staff = false
      caps = null
      channels = []
      categories = []
      roles = []
      emojis = []
      events = []
      ticket = ''
      rp = undefined
      passkeys = null
      email = undefined
      code = null
      members.clear()
      logs.clear()
      reads.clear()
      writers.clear()
      watched = null
      for (const wait of waits.values()) clearTimeout(wait)
      waits.clear()
    }
    const turned = target !== base
    base = target
    if (turned) loadOutbox()
  }

  let openSeq = 0
  /** Passes asked in a row that the account service did not give to someone signed in. */
  let passless = 0
  /** Came to the door without the pass that was due. */
  let bare = false
  /** Not known there without a pass: only one opens the door now. */
  let turnedAway = false
  function startOver(): void {
    passless = 0
    bare = false
    turnedAway = false
  }
  function open(isReconnect = false): void {
    clearHeartbeat()
    stopWaiting()
    const seq = ++openSeq
    bare = false
    setStatus('connecting')
    const launch = (): void => {
      if (seq !== openSeq || !base) return
      const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`)
      socket = ws
      opensInTime(ws, () => { if (socket === ws) abandon(ws) })
      let queue = Promise.resolve()
      ws.onmessage = (event) => {
        if (socket !== ws) return
        // One at a time, in order: signing the nonce is asynchronous.
        queue = queue.then(() => receive(JSON.parse(String(event.data)) as ServerMessage)).catch((error) => console.warn('[net]', error))
      }
      ws.onclose = () => {
        if (socket !== ws) return
        clearHeartbeat()
        socket = null
        // What was on its way waits for the next connection, which sends it again, rather than for an answer.
        for (const wait of waits.values()) clearTimeout(wait)
        waits.clear()
        if (status === 'refused' || status === 'idle') return
        setStatus('offline')
        stopWaiting = whenBack(base, tries, () => open(true))
      }
    }
    if (!knocking && (isReconnect || !credentials.account) && credentials.refreshAccount) {
      const refresh = credentials.refreshAccount
      void refresh().then((fresh) => {
        if (seq !== openSeq) return
        startOver()
        if (fresh) credentials.account = fresh
        else delete credentials.account
        launch()
      }, () => {
        if (seq !== openSeq) return
        delete credentials.account
        // Going in without it, someone signed in may be turned away: asked again first. Then once without, for a device
        // the server knows by itself. Turned away, it is asked at leisure (`comeBackIn`) until it comes.
        if (turnedAway || passless < PASS_TRIES) {
          passless += 1
          setStatus('offline')
          stopWaiting = whenBack(base, turnedAway ? { count: 45 } : tries, () => open(true))
          return
        }
        passless = 0
        bare = true
        launch()
      })
      return
    }
    launch()
  }
  if (typeof addEventListener === 'function') {
    addEventListener('online', () => {
      if (status === 'offline' && base) { tries.count = 0; open(true) }
      else if (status === 'online' && socket?.readyState === WebSocket.OPEN) sendPing(socket)
    })
    addEventListener('offline', () => {
      if (status === 'online' && socket?.readyState === WebSocket.OPEN) sendPing(socket)
    })
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return
      if (status === 'offline' && base) { tries.count = 0; open(true) }
      else if (status === 'online' && socket?.readyState === WebSocket.OPEN) sendPing(socket)
    })
  }

  return {
    get status() { return status },
    get lost() { return status === 'offline' && Date.now() - lostAt >= SHORT_CUT },
    get refusal() { return refusal },
    get base() { return base },
    get info() { return info },
    get me() { return me },
    get staff() { return staff },
    get caps() { return caps },
    get invite() { return invite },
    get channels() { return channels },
    get categories() { return categories },
    get roles() { return roles },
    get emojis() { return emojis },
    get events() { return events },
    members,
    get rp() { return rp },
    get passkeys() { return passkeys },
    get email() { return email },
    get code() { return code && code.until > Date.now() ? code : null },
    async addPasskey() {
      const answer = (): Promise<string | undefined> => new Promise((resolve, reject) => {
        waiting = { resolve, reject }
        setTimeout(() => reject(new Error('the server did not answer')), 8000)
      })
      const self = me ? members.get(me) : undefined
      if (!self || !rp) throw new Error('not connected')
      const asked = answer()
      send({ t: 'passkey', op: 'begin' })
      const challenge = await asked
      if (!challenge) throw new Error('the server did not answer')
      const made = await makePasskey({ challenge, rp, place: info?.name ?? rp, id: self.id, name: self.name, held: (passkeys ?? []).map((item) => item.id) })
      const kept = answer()
      send({ t: 'passkey', op: 'add', made })
      await kept
    },
    removePasskey(id) { send({ t: 'passkey', op: 'remove', id }) },
    askCode() { send({ t: 'device', op: 'code' }) },
    connect(nextBase, nextCredentials) {
      startOver()
      const target = nextBase.replace(/\/$/, '')
      // Already at this door: come in through it, with what it gave us to sign.
      if (target === base && knocking && nonce && socket?.readyState === WebSocket.OPEN) {
        openSeq += 1
        credentials = { ...nextCredentials }
        refusal = undefined
        knocking = false
        const given = nonce
        nonce = ''
        setStatus('connecting')
        void hello(given)
        return
      }
      turnTo(nextBase)
      credentials = { ...nextCredentials }
      knocking = false
      nonce = ''
      refusal = undefined
      tries.count = 0
      const previous = socket
      socket = null
      previous?.close()
      open()
    },
    knock(nextBase) {
      const target = nextBase.replace(/\/$/, '')
      if (target === base && knocking && socket && status !== 'refused') return
      turnTo(nextBase)
      startOver()
      credentials = { name: '' }
      knocking = true
      nonce = ''
      refusal = undefined
      tries.count = 0
      const previous = socket
      socket = null
      previous?.close()
      open()
    },
    mail(address, given) {
      return new Promise<MailState>((resolve) => {
        mailWait?.('bad')
        mailWait = resolve
        send({ t: 'email', email: address, lang: document.documentElement.lang === 'fr' ? 'fr' : 'en', ...(given === undefined ? {} : { code: given }) })
        setTimeout(() => { if (mailWait === resolve) { mailWait = null; resolve('bad') } }, 15_000)
      })
    },
    get qr() { return qr && qr.until > Date.now() ? qr : null },
    askQr(password) {
      if (status !== 'door' || !nonce || asking) return
      asking = true
      const given = nonce
      nonce = ''
      offering?.abort()
      offering = null
      void identity.sign(given).then((signature) => send({ t: 'qr', protocol: PROTOCOL, key: identity.key, signature, ...(password ? { password } : {}) }))
      setTimeout(() => { asking = false }, 8000)
    },
    approve(pass) {
      return new Promise<boolean>((resolve) => {
        approval?.(false)
        approval = resolve
        send({ t: 'approve', pass })
        setTimeout(() => { if (approval === resolve) { approval = null; resolve(false) } }, 8000)
      })
    },
    offerPasskey() {
      if (status !== 'door' || !nonce || offering) return
      const mine = new AbortController()
      offering = mine
      const given = nonce
      void canOfferPasskey(rp).then(async (can) => {
        if (!can || offering !== mine) return
        const proof = await provePasskey(given, rp ?? '', mine.signal)
        // Picked from the field: that is coming in.
        if (offering !== mine || nonce !== given || status !== 'door') return
        offering = null
        knocking = false
        nonce = ''
        credentials = { name: '', ...(credentials.password ? { password: credentials.password } : {}), ...(credentials.invite ? { invite: credentials.invite } : {}) }
        setStatus('connecting')
        await hello(given, proof)
      }).catch(() => { if (offering === mine) offering = null })
    },
    disconnect() {
      startOver()
      openSeq += 1
      clearHeartbeat()
      stopWaiting()
      knocking = false
      nonce = ''
      offering?.abort()
      offering = null
      const previous = socket
      socket = null
      previous?.close()
      setStatus('idle')
    },
    log,
    watch(channel) {
      watched = channel
      if (!channel) return
      log(channel).unread = 0
      ask(channel)
      changed()
    },
    search(q, before, sort) {
      if (status === 'online') send({ t: 'search', q, ...(before ? { before } : {}), ...(sort ? { sort } : {}) })
    },
    around(channel, id) {
      const held = log(channel)
      if (held.messages.some((one) => one.id === id) || status !== 'online') { held.around = { id, found: held.messages.some((one) => one.id === id) }; changed(); return }
      held.asking = 'around'
      send({ t: 'history', channel, around: id })
    },
    newer(channel) {
      const held = log(channel)
      const last = held.messages.at(-1)
      if (!held.newer || held.asking || !last || status !== 'online') return
      held.asking = 'newer'
      send({ t: 'history', channel, after: last.id })
    },
    present(channel) {
      const held = log(channel)
      if (status !== 'online') return
      held.asking = 'latest'
      held.around = undefined
      send({ t: 'history', channel })
    },
    older(channel) {
      const held = log(channel)
      const first = held.messages[0]
      if (!held.more || held.asking || !first) return
      held.asking = 'older'
      send({ t: 'history', channel, before: first.id })
    },
    say(channel, text, files, reply, quiet, persona, extras) {
      wrote = 0
      const one: Pending = { nonce: extras?.nonce ?? newNonce(), channel, text: extras?.e2ee ? (text || '🔒') : text, ...(files?.length ? { files } : {}), ...(extras?.fileMeta && Object.keys(extras.fileMeta).length ? { fileMeta: extras.fileMeta } : {}), ...(reply ? { reply, ...(quiet ? { quiet: true as const } : {}) } : {}), ...(persona ? { persona } : {}), ...(extras?.e2ee ? { e2ee: extras.e2ee } : {}), at: Date.now(), state: 'sending', me: me ?? '' }
      outbox.push(one)
      keepOutbox()
      post(one)
      changed()
    },
    setProfile(profile) { send({ t: 'profile', ...profile }) },
    pending(channel) { return outbox.filter((one) => one.channel === channel) },
    readOf(channel) { return reads.get(channel) },
    markRead(channel, upTo, rewind) {
      // A channel come after the welcome has no mark yet: the server starts one.
      const mark = reads.get(channel) ?? (channels.some((one) => one.id === channel && one.kind === 'text') ? { channel, upTo: 0, unread: 0, tagged: 0 } : undefined)
      if (!mark || (!rewind && upTo <= mark.upTo) || status !== 'online') return
      // Read here at once; the server's answer says what is left and tells our other devices.
      if (rewind) {
        reads.set(channel, { channel, upTo, unread: Math.max(mark.unread, 1), tagged: mark.tagged })
      } else {
        reads.set(channel, { channel, upTo, unread: 0, tagged: 0 })
      }
      send({ t: 'read', channel, upTo, ...(rewind ? { rewind: true } : {}) })
      changed()
    },
    markAllRead() {
      if (status !== 'online') return
      for (const mark of reads.values()) { mark.unread = 0; mark.tagged = 0 }
      send({ t: 'readall' })
      changed()
    },
    retry(nonce) {
      const one = outbox.find((item) => item.nonce === nonce)
      if (!one) return
      delete one.refused
      one.state = 'sending'
      keepOutbox()
      post(one)
      changed()
    },
    drop(nonce) { settle(nonce); changed() },
    taken: (nonce) => heard.has(nonce),
    react(message, emoji) { send({ t: 'react', message, emoji }) },
    writing(channel) {
      if (Date.now() - wrote < 3000) return
      wrote = Date.now()
      send({ t: 'typing', channel })
    },
    typing(channel) { return [...(writers.get(channel)?.keys() ?? [])] },
    upload: (picture, width, height) => askedAgain(async () => {
      const response = await fetch(`${base}/api/files?w=${Math.round(width)}&h=${Math.round(height)}`, { method: 'POST', body: picture, headers: { authorization: `Bearer ${ticket}`, 'content-type': picture.type || 'application/octet-stream' } })
      if (!response.ok) throw await refusalOf(response, 'the picture was refused')
      return (await response.json()) as FileRef
    }),
    uploadFile: (file, name, width, height, onProgress) =>
      sendFile(fileUrl(`${base}/api/files`, name, width, height), ticket, file, file.type || 'application/octet-stream', fileRefused, onProgress),
    uploadEncrypted: (ciphertext, onProgress) =>
      sendEncryptedFile(`${base}/api/files`, ticket, ciphertext, fileRefused, onProgress),
    e2ee(op) { return trySend({ t: 'e2ee', ...op }) },
    onE2ee(handler) { e2eeHandlers.add(handler); return () => { e2eeHandlers.delete(handler) } },
    file(id) {
      const preset = presetAvatarIndex(id)
      return preset !== null ? `assets/avatars/${preset}.webp` : `${base}/files/${id}`
    },

    async postStreamPreview(channelId, jpeg) {
      if (!base || !ticket) return false
      try {
        const res = await fetch(`${base}/api/stream-preview/${encodeURIComponent(channelId)}`, {
          method: 'POST',
          body: jpeg,
          headers: { authorization: `Bearer ${ticket}`, 'content-type': 'image/jpeg' },
        })
        return res.ok
      } catch {
        return false
      }
    },
    async fetchStreamPreview(channelId, memberId) {
      if (!base || !ticket) return null
      try {
        const res = await fetch(`${base}/api/stream-preview/${encodeURIComponent(channelId)}/${encodeURIComponent(memberId)}`, {
          headers: { authorization: `Bearer ${ticket}` },
        })
        if (!res.ok) return null
        return await res.blob()
      } catch {
        return null
      }
    },
    voice(state, resume) { send({ t: 'voice', state, ...(resume ? { resume: true } : {}) }) },
    send,
    trySend,
    check,
    get heardAt() { return heardAt },
    on(handler) { messageHandlers.add(handler); return () => messageHandlers.delete(handler) },
    onStatus(handler) { statusHandlers.add(handler); return () => statusHandlers.delete(handler) },
    onChange(handler) { changeHandlers.add(handler); return () => changeHandlers.delete(handler) },
  }
}

export type { ErrorCode }
