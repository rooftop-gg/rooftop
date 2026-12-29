import type { ServerInfo } from './protocol'

/** Safe server icon file identifier (hex digest on hosted places; alnum/_/- elsewhere). */
const SAFE_ICON_ID = /^[a-zA-Z0-9_-]{1,128}$/

export interface InvitedCounts {
  online?: number
  voice?: number
  members?: number
}

export interface InviteDoorStat {
  kind: 'online' | 'offline' | 'voice' | 'members'
  label: string
}

export interface InviteDoorWords {
  hereNow: (count: number) => string
  inVoiceCount: (count: number) => string
  members: (count: number) => string
}

const nonNegativeInt = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : undefined

/** Extract sanitized online, voice, and member counts from an unauthenticated `/api/info` payload. */
export function readInvitedCounts(info: Partial<ServerInfo>): InvitedCounts {
  const online = nonNegativeInt(info.online)
  const voice = nonNegativeInt(info.voice)
  const members = nonNegativeInt(info.members)
  return {
    ...(online === undefined ? {} : { online }),
    ...(voice === undefined ? {} : { voice }),
    ...(members === undefined ? {} : { members }),
  }
}

/** Resolve the server icon URL for the invite door, or `undefined` to fall back to an initial plate. */
export function inviteIconUrl(base: string, icon: unknown, isHub: boolean, hubMark: string): string | undefined {
  const id = typeof icon === 'string' ? icon.trim() : ''
  if (id && SAFE_ICON_ID.test(id)) {
    try {
      const parsed = new URL(base.trim())
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password && !parsed.search && !parsed.hash) {
        const cleanPath = parsed.pathname.replace(/\/+$/, '')
        return `${parsed.origin}${cleanPath}/files/${id}`
      }
    } catch { /* fall through */ }
  }
  return isHub ? hubMark : undefined
}

/** Build the ordered presence/size pills shown beneath a server invite heading. */
export function inviteDoorStats(counts: InvitedCounts, words: InviteDoorWords): InviteDoorStat[] {
  const out: InviteDoorStat[] = []
  if (typeof counts.online === 'number') {
    out.push({ kind: counts.online > 0 ? 'online' : 'offline', label: words.hereNow(counts.online) })
  }
  if (typeof counts.voice === 'number' && counts.voice > 0) {
    out.push({ kind: 'voice', label: words.inVoiceCount(counts.voice) })
  }
  if (typeof counts.members === 'number' && counts.members > 0) {
    out.push({ kind: 'members', label: words.members(counts.members) })
  }
  return out
}
