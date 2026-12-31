/**
 * Pure, zero-PII 4-step invite funnel helper shared across Web and tests:
 *   1. copied_server | copied_room | copied_friend
 *   2. opened (even before account creation)
 *   3. signup (brand-new account completed after opening an invite link)
 *   4. joined_server -> joined_voice (invitee entered the invited server / voice room)
 *
 * All deduplication keys live strictly in local session storage and are never sent to the server.
 */

export type InviteCopyDetail = 'copied_server' | 'copied_room' | 'copied_friend'

export interface InviteFunnelStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface InviteFunnelState {
  kind: 'server' | 'friend'
  base: string
  openedKey: string
  signedUp: boolean
  joinedServer: boolean
  joinedVoice: boolean
  at: number
}

import { isValidSpaceSlug } from './spaces'

const STORAGE_KEY = 'rooftop.invite_funnel.v1'
export const INVITE_FUNNEL_TTL_MS = 30 * 60_000

/** Classifies a copied Rooftop invite URL into a low-cardinality funnel bucket without keeping any target ID. */
export function classifyInviteCopyLink(rawLink: string): InviteCopyDetail {
  const trimmed = rawLink.trim()
  if (!trimmed) return 'copied_server'
  try {
    const normalized = /^https?:|^rooftop:/i.test(trimmed) ? trimmed.replace(/^rooftop:/i, 'https:') : `https://${trimmed}`
    const url = new URL(normalized)
    if (/^\/i\/(?:@|%40)[^/]+\/?$/i.test(url.pathname)) return 'copied_friend'
    if (url.searchParams.get('r')) return 'copied_room'
    const hash = url.hash.replace(/^#/, '')
    if (hash.includes('=')) {
      const hashParams = new URLSearchParams(hash)
      if (hashParams.get('r')) return 'copied_room'
    }
    return 'copied_server'
  } catch {
    if (/\/i\/(?:@|%40)/i.test(trimmed)) return 'copied_friend'
    if (/[?#&]r=/.test(trimmed)) return 'copied_room'
    return 'copied_server'
  }
}

/** Normalizes a server base URL to a stable lowercase origin key for matching welcome/voice events. */
function normalizeBase(base: string): string {
  const trimmed = base.trim()
  if (!trimmed) return ''
  try {
    return new URL(trimmed).origin.toLowerCase()
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase()
  }
}

/** Computes a local-only dedup key for an opened invite link (never transmitted). */
export function inviteTargetKey(rawLink: string, resolvedBase = ''): string {
  const trimmed = rawLink.trim()
  try {
    const normalized = /^https?:|^rooftop:/i.test(trimmed) ? trimmed.replace(/^rooftop:/i, 'https:') : `https://${trimmed}`
    const url = new URL(normalized)
    const friend = /^\/i\/(?:@|%40)([^/]+)\/?$/i.exec(url.pathname)?.[1]
    if (friend) return `friend:${decodeURIComponent(friend).toLowerCase()}`
    const rawSlug = /^\/i\/([^/]+)\/?$/i.exec(url.pathname)?.[1]
    if (rawSlug && isValidSpaceSlug(rawSlug)) return `server:${rawSlug.toLowerCase()}`
    if (resolvedBase) return `server:${normalizeBase(resolvedBase)}`
    return `server:${url.origin.toLowerCase()}`
  } catch {
    return resolvedBase ? `server:${normalizeBase(resolvedBase)}` : `raw:${trimmed.slice(0, 64).toLowerCase()}`
  }
}

export function createInviteFunnelTracker(
  storage?: InviteFunnelStorage | null,
  now: () => number = () => Date.now(),
) {
  let mem: InviteFunnelState | null = null

  const read = (): InviteFunnelState | null => {
    let cur = mem
    if (!cur && storage) {
      try {
        const raw = storage.getItem(STORAGE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<InviteFunnelState>
          if (
            parsed &&
            (parsed.kind === 'server' || parsed.kind === 'friend') &&
            typeof parsed.openedKey === 'string' &&
            typeof parsed.at === 'number'
          ) {
            cur = {
              kind: parsed.kind,
              base: typeof parsed.base === 'string' ? parsed.base : '',
              openedKey: parsed.openedKey,
              signedUp: Boolean(parsed.signedUp),
              joinedServer: Boolean(parsed.joinedServer),
              joinedVoice: Boolean(parsed.joinedVoice),
              at: parsed.at,
            }
            mem = cur
          }
        }
      } catch {
        cur = null
      }
    }
    if (cur && now() - cur.at > INVITE_FUNNEL_TTL_MS) {
      clear()
      return null
    }
    return cur
  }

  const write = (next: InviteFunnelState): void => {
    mem = next
    if (!storage) return
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch { /* private browsing or quota full: keep in-memory state */ }
  }

  const clear = (): void => {
    mem = null
    if (!storage) return
    try {
      storage.removeItem(STORAGE_KEY)
    } catch { /* ignore */ }
  }

  /** Records an invite link open once per target within the session TTL. Returns true when telemetry should fire. */
  const recordOpened = (rawLink: string, kind: 'server' | 'friend', resolvedBase = ''): boolean => {
    const openedKey = inviteTargetKey(rawLink, resolvedBase)
    const base = kind === 'server' ? normalizeBase(resolvedBase) : ''
    const existing = read()
    if (existing && existing.openedKey === openedKey) {
      if (base && !existing.base) write({ ...existing, base })
      return false
    }
    write({
      kind,
      base,
      openedKey,
      signedUp: false,
      joinedServer: false,
      joinedVoice: false,
      at: now(),
    })
    return true
  }

  /** Records a brand-new signup attributed to an active opened invite link (once). */
  const recordSignup = (): boolean => {
    const existing = read()
    if (!existing || existing.signedUp) return false
    write({ ...existing, signedUp: true })
    return true
  }

  /** Records entering the invited server after opening its link (once). */
  const recordJoinedServer = (serverBase: string): boolean => {
    const existing = read()
    if (!existing || existing.kind !== 'server' || existing.joinedServer) return false
    const norm = normalizeBase(serverBase)
    if (!norm || !existing.base || existing.base !== norm) return false
    write({ ...existing, joinedServer: true })
    return true
  }

  /** Records joining a voice room inside the invited server (once). */
  const recordJoinedVoice = (serverBase: string): boolean => {
    const existing = read()
    if (!existing || existing.kind !== 'server' || existing.joinedVoice) return false
    const norm = normalizeBase(serverBase)
    if (!norm || !existing.base || existing.base !== norm) return false
    write({ ...existing, joinedVoice: true })
    return true
  }

  return {
    recordOpened,
    recordSignup,
    recordJoinedServer,
    recordJoinedVoice,
    peek: read,
    clear,
  }
}
