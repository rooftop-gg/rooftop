/** A message of a room's text: its words, replies, forwards, reactions, threads and system lines. */

import type { Played } from '../soundbox'
import type { MessagePersona } from '../profiles'
import type { EncryptedMessageEnvelope } from '../e2ee'
import { fileBadge, type FileRef, isImageType } from './files'
import type { WebhookEmbed, WebhookMeta } from './webhooks'
import { extractInvites, inviteTargetName } from './invites'

export const MESSAGE_MAX = 4000

/** The most messages one `/delete N` takes away at once. */
export const PURGE_MAX = 100

/**
 * `/delete N` typed in a text channel: N when it is the command (0 when N is missing or not 1 to PURGE_MAX), null when
 * the words are not the command and go as a message.
 */
export const parseDeleteCommand = (text: string): number | null => {
  const m = /^\/delete(?:\s+(\S+))?\s*$/i.exec(text.trim())
  if (!m) return null
  const n = m[1] && /^\d{1,3}$/.test(m[1]) ? Number(m[1]) : 0
  return n >= 1 && n <= PURGE_MAX ? n : 0
}

export const HISTORY_PAGE = 50

/** Pinned messages a room keeps at most. */
export const PINS_MAX = 50

/** Different emoji under one message. */
export const REACTIONS_MAX = 20

/** A GIF of the GIF board, as the server hands it: what a message shows, what the board shows, its size. */
export interface Gif { url: string; preview: string; width: number; height: number; title: string }

/** A GIF sent is its address on KLIPY's media hosts, alone in the message, its size after « # » so its line holds its
 * place while it loads; an app that does not know GIFs shows the link. */
export const gifText = (gif: Pick<Gif, 'url' | 'width' | 'height'>): string => `${gif.url}#${gif.width}x${gif.height}`

const GIF_SENT = /^https:\/\/static\d*\.klipy\.com\/[\w./%-]+(?:#(\d{1,4})x(\d{1,4}))?$/

export function gifIn(text: string): { url: string; width: number; height: number } | null {
  const said = text.trim()
  const found = GIF_SENT.exec(said)
  return found ? { url: said.replace(/#.*$/, ''), width: Number(found[1]) || 0, height: Number(found[2]) || 0 } : null
}

/** One emoji under a message, and who put it there. */
export interface Reaction {
  emoji: string
  by: string[]
}

/** Short preview of the message being replied to (self-contained so old or deleted originals still display cleanly). */
export interface ReplyRef {
  id: number
  author: string
  name: string
  text: string
  /** File id of the first non-spoiler image attachment on the replied message, for inline preview thumbnails. */
  image?: string
  /** True when the original message was deleted. */
  gone?: true
}

/** First non-spoiler image file id suitable for a compact reply thumbnail preview. */
export function replyImageId(files?: Pick<FileRef, 'id' | 'type' | 'spoiler'>[]): string | undefined {
  if (!files?.length) return undefined
  const img = files.find((f) => isImageType(f.type) && !f.spoiler && Boolean(f.id))
  return img?.id
}

/** One-line preview text for a reply quote (collapses newlines, falls back to embed / GIF / invite / file name). */
export function replySnippet(text: string, files?: Pick<FileRef, 'type' | 'name'>[], embeds?: WebhookEmbed[]): string {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (gifIn(clean)) return 'GIF'
  if (clean) {
    const { text: rest, invites } = extractInvites(text)
    if (invites.length && !rest) return `Invitation · ${inviteTargetName(invites[0]!)}`
    const flat = (invites.length ? rest : text).replace(/\s+/g, ' ').trim()
    if (flat) return flat.length > 140 ? `${flat.slice(0, 139)}…` : flat
  }
  if (embeds?.length) {
    const first = embeds[0]!
    const flat = (first.title || first.description || first.fields?.[0]?.value || '').replace(/\s+/g, ' ').trim()
    if (flat) return flat.length > 140 ? `${flat.slice(0, 139)}…` : flat
  }
  if (files?.length) {
    const doc = files.find((f) => !isImageType(f.type))
    if (doc) return doc.name || fileBadge(doc)
    return 'Image'
  }
  return ''
}

/** A discreet room system event line (voice join/leave, kick, ban, move, a message pinned). */
export type SystemEventKind = 'join' | 'leave' | 'kick' | 'ban' | 'move' | 'pin'

export interface SystemEvent {
  kind: SystemEventKind
  /** Display name of the member affected (who joined, left, or was kicked/banned/moved; who pinned, for `pin`). */
  target: string
  /** Display name of the moderator/member who performed the kick, ban, or move. */
  actor?: string
  /** Optional moderation reason (for kick/ban). */
  reason?: string
  /** Destination voice room name (for move). */
  to?: string
}

/** Format a room system event into a concise human-readable line (FR or EN). */
export function formatSystemEvent(ev: SystemEvent, lang: 'fr' | 'en' = 'fr'): string {
  const { kind, target, actor, reason, to } = ev
  const suffix = reason ? ` (${reason})` : ''
  switch (kind) {
    case 'join':
      return lang === 'fr' ? `${target} a rejoint le salon` : `${target} joined the room`
    case 'leave':
      return lang === 'fr' ? `${target} a quitté le salon` : `${target} left the room`
    case 'kick':
      return actor
        ? (lang === 'fr' ? `${actor} a expulsé ${target}${suffix}` : `${actor} kicked ${target}${suffix}`)
        : (lang === 'fr' ? `${target} a été expulsé${suffix}` : `${target} was kicked${suffix}`)
    case 'ban':
      return actor
        ? (lang === 'fr' ? `${actor} a banni ${target}${suffix}` : `${actor} banned ${target}${suffix}`)
        : (lang === 'fr' ? `${target} a été banni${suffix}` : `${target} was banned${suffix}`)
    case 'pin':
      return lang === 'fr' ? `${target} a épinglé un message.` : `${target} pinned a message.`
    case 'move':
      if (actor && to) return lang === 'fr' ? `${actor} a déplacé ${target} vers ${to}` : `${actor} moved ${target} to ${to}`
      if (to) return lang === 'fr' ? `${target} a été déplacé vers ${to}` : `${target} was moved to ${to}`
      return actor
        ? (lang === 'fr' ? `${actor} a déplacé ${target}` : `${actor} moved ${target}`)
        : (lang === 'fr' ? `${target} a été déplacé` : `${target} was moved`)
  }
}

export interface Message {
  id: number
  channel: string
  author: string
  /** The author's name when the message is read. */
  name: string
  text: string
  at: number
  files?: FileRef[]
  reactions?: Reaction[]
  reply?: ReplyRef
  /** A reply that does not tell the one it answers: « @ prévenir » turned off by its author. */
  quiet?: true
  /** A wizz sent in the room's call, written in its text: its words are for apps from before. */
  wizz?: true
  /** A sound of the soundbox played to the room's call, written in its text: its words are for apps from before. */
  sound?: Played
  /** A discreet system event in the room (voice join/leave, kick, ban, move): its text is a fallback for older apps. */
  event?: SystemEvent
  /** Structured rich cards posted by an incoming webhook (Discord-compatible subset, zero external image leaks). */
  embeds?: WebhookEmbed[]
  /** Unforgeable webhook sender badge metadata (absent for regular user messages). */
  webhook?: WebhookMeta
  /** When its author last changed its words (ms): shown as « edited ». Absent for a message never edited. */
  edited?: number
  /** The sender's `nonce` of the `say` that wrote it, on the live message only: their app knows its own send. */
  nonce?: string
  /** Frozen character/style snapshot at send time so switching profiles never rewrites RP history. */
  persona?: MessagePersona
  /** Post-quantum E2EE ciphertext envelope on opt-in encrypted private channels (`text` is `''` on the server). */
  e2ee?: EncryptedMessageEnvelope
}

/**
 * Where a member stopped reading a text channel, kept by the server for all their devices: the last message read, and
 * what came after it from others (sound lines left out), with how many of those tag them.
 */
export interface ChannelRead {
  channel: string
  upTo: number
  unread: number
  tagged: number
}
