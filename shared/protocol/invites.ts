/** Invitation links: reading one in a message and naming where it leads. */

import { isValidSpaceSlug } from '../spaces'
import { cleanMessageText } from './text'

/** A Rooftop invite link carried in a message (room, server, or friend profile), parsed for native card rendering. */
export interface InviteRef {
  kind: 'room' | 'server' | 'friend' | 'event'
  href: string
  place?: string
  key?: string
  roomId?: string
  roomKey?: string
  eventId?: string
  pseudo?: string
  roomName?: string
  serverName?: string
  /** A link to one message of the room's text (« Copier le lien du message »): it opens the room there, it invites no one. */
  messageId?: number
}

export interface InviteHostScope {
  site?: string
  front?: string
  servers?: readonly string[]
}

const INVITE_URL_SCAN = /https?:\/\/[^\s<>"']+/g

const INVITE_ROOM_FR = /^Viens dans (.+?), sur (.+?)\s*:$/

const INVITE_ROOM_EN = /^Come to (.+?), on (.+?)\s*:$/

const INVITE_SERVER_FR = /^Viens sur (.+?)\s*:$/

const INVITE_SERVER_EN = /^Come to (.+?)\s*:$/

function isInviteHost(url: URL, scope?: InviteHostScope): boolean {
  const host = url.host.toLowerCase()
  const hostname = url.hostname.toLowerCase()
  if (hostname === 'rooftop.gg' || hostname === 'www.rooftop.gg' || hostname.endsWith('.rooftop.gg')) return true
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1') return true
  if (scope?.site) {
    try { if (new URL(scope.site).host.toLowerCase() === host) return true } catch { /* ignore */ }
  }
  if (scope?.front) {
    try {
      const places = new URL(scope.front).host.toLowerCase().replace(/^new\./, '')
      if (host === places || host.endsWith(`.${places}`)) return true
    } catch { /* ignore */ }
  }
  if (scope?.servers) {
    for (const base of scope.servers) {
      try { if (new URL(base).host.toLowerCase() === host) return true } catch { /* ignore */ }
    }
  }
  return false
}

function parseInviteHash(hash: string): { key?: string; roomId?: string; roomKey?: string; eventId?: string; messageId?: number } {
  const rest = hash.replace(/^#/, '')
  if (!rest) return {}
  if (!rest.includes('=')) {
    try { return { key: decodeURIComponent(rest) } } catch { return { key: rest } }
  }
  const params = new URLSearchParams(rest)
  const key = params.get('i') || undefined
  const roomId = params.get('r') || undefined
  const roomKey = params.get('rk') || undefined
  const eventId = params.get('e') || undefined
  const messageId = Number(params.get('m'))
  return { ...(key ? { key } : {}), ...(roomId ? { roomId } : {}), ...(roomKey ? { roomKey } : {}), ...(eventId ? { eventId } : {}), ...(roomId && Number.isSafeInteger(messageId) && messageId > 0 ? { messageId } : {}) }
}

/** Parse one URL as a Rooftop invite (room, server, event, or friend handle), or null for normal web links. */
export function inviteInLink(href: string, scope?: InviteHostScope): InviteRef | null {
  try {
    const url = new URL(href)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (!isInviteHost(url, scope)) return null
    const path = url.pathname.replace(/\/$/, '')
    const friend = /^(?:\/i\/(?:@|%40)|\/u\/(?:@|%40)?)([^/]+)$/i.exec(path)?.[1]
    if (friend) {
      let pseudo = ''
      try { pseudo = decodeURIComponent(friend).replace(/^@/, '').trim() } catch { return null }
      if (!pseudo || pseudo.includes('/') || pseudo.includes('\\')) return null
      return { kind: 'friend', href, pseudo }
    }
    const rawPlace = /^\/i\/([^/]+)$/i.exec(path)?.[1]?.toLowerCase()
    const place = rawPlace && isValidSpaceSlug(rawPlace) ? rawPlace : undefined
    if (place) {
      const { key, roomId, roomKey, eventId, messageId } = parseInviteHash(url.hash)
      return { kind: eventId ? 'event' : roomId ? 'room' : 'server', href, place, ...(key ? { key } : {}), ...(roomId ? { roomId } : {}), ...(roomKey ? { roomKey } : {}), ...(eventId ? { eventId } : {}), ...(messageId ? { messageId } : {}) }
    }
    if (path === '/join') {
      const { key, roomId, eventId, messageId } = parseInviteHash(url.hash)
      return { kind: eventId ? 'event' : roomId ? 'room' : 'server', href, ...(key ? { key } : {}), ...(roomId ? { roomId } : {}), ...(eventId ? { eventId } : {}), ...(messageId ? { messageId } : {}) }
    }
    return null
  } catch { return null }
}

/** Split Rooftop invite links out of message text so the UI can render native cards without raw URLs or boilerplate. */
export function extractInvites(raw: string, scope?: InviteHostScope): { text: string; invites: InviteRef[] } {
  const text = raw.replace(/\r\n?/g, '\n')
  const invites: InviteRef[] = []
  const seen = new Set<string>()
  const spans: { start: number; end: number }[] = []
  for (const found of text.matchAll(INVITE_URL_SCAN)) {
    const href = found[0].replace(/[.,;:!?)\]]+$/, '')
    const parsed = inviteInLink(href, scope)
    // A link to a message stays a link in the text: it opens the room there, it is no invitation card.
    if (!parsed || parsed.messageId) continue
    spans.push({ start: found.index, end: found.index + href.length })
    if (!seen.has(href) && invites.length < 3) {
      seen.add(href)
      invites.push(parsed)
    }
  }
  if (!spans.length) return { text, invites }
  let out = ''
  let at = 0
  for (const span of spans) {
    let head = text.slice(at, span.start)
    const after = text[span.end] ?? ''
    // Collapse a lone space before the removed link when it sat inline between words or at line end.
    if (head.endsWith(' ') && (after === '' || after === '\n' || after === ' ')) head = head.slice(0, -1)
    out += head
    at = span.end
  }
  out += text.slice(at)
  const cleaned = cleanMessageText(out)
  if (invites.length === 1 && cleaned && !cleaned.includes('\n')) {
    const invite = invites[0]!
    const roomMatch = INVITE_ROOM_FR.exec(cleaned) ?? INVITE_ROOM_EN.exec(cleaned)
    if (roomMatch && invite.kind === 'room') {
      invite.roomName = roomMatch[1]!.trim()
      invite.serverName = roomMatch[2]!.trim()
      return { text: '', invites }
    }
    const serverMatch = INVITE_SERVER_FR.exec(cleaned) ?? INVITE_SERVER_EN.exec(cleaned)
    if (serverMatch && invite.kind === 'server') {
      invite.serverName = serverMatch[1]!.trim()
      return { text: '', invites }
    }
  }
  return { text: cleaned, invites }
}

/** Clean short label for an invite (used in reply previews and notifications instead of raw invite URLs). */
export function inviteTargetName(invite: InviteRef): string {
  if (invite.kind === 'friend') return `@${invite.pseudo ?? ''}`
  if (invite.roomName) return invite.roomName
  if (invite.serverName) return invite.serverName
  if (invite.place && invite.place !== 'hub') return invite.place
  return 'Rooftop'
}
