/**
 * Pure, DOM-free multi-server Home Catch-up (« Rattrapage ») types, sorting, and filtering.
 * Shared across server (`GET /api/home/catchup`), web, mobile, and mirrored in Rust (`clients/desktop/crates/rooftop-net/src/account.rs`).
 */

export type CatchupMediaKind = 'image' | 'video' | 'audio' | 'file'

export interface CatchupLiveMember {
  name: string
  avatar?: string
}

export interface CatchupChannelItem {
  serverSlug: string
  serverName: string
  serverIcon?: string
  channelId: string
  textChannelId: string
  channelName: string
  channelKind: 'text' | 'voice'
  unread: number
  mentions: number
  muted?: boolean
  lastMessageId?: number
  lastAt: number
  lastAuthor?: string
  lastAuthorAvatar?: string
  lastAuthorIsWebhook?: boolean
  lastAuthorColor?: string
  lastSnippet?: string
  lastMediaKind?: CatchupMediaKind
  lastMediaUrl?: string
  lastMediaCount?: number
  unreadAuthors?: number
  liveCount: number
  liveMembers?: CatchupLiveMember[]
}

export interface CatchupServerSummary {
  slug: string
  name: string
  icon?: string
  unread: number
  mentions: number
  liveCount: number
}

export interface HomeCatchupResponse {
  items: CatchupChannelItem[]
  servers: CatchupServerSummary[]
  totalUnread: number
  totalMentions: number
  generatedAt: number
}

const IMAGE_URL_RE = /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif)(?:\?\S*)?|https?:\/\/(?:media\.tenor\.com|c\.tenor\.com|media\d*\.giphy\.com|i\.giphy\.com)\//i
const VIDEO_URL_RE = /https?:\/\/\S+\.(?:mp4|webm|mov)(?:\?\S*)?/i
const MARKDOWN_IMAGE_TEST_RE = /!\[[^\]]*\]\([^)]+\)/
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\([^)]+\)/g
const MARKDOWN_LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g
const CODE_FENCE_RE = /```[\s\S]*?```/g

/** Infer media kind from raw message metadata (`files`, `kind`, or inline media URLs). */
export function detectCatchupMediaKind(input: {
  text?: string | null
  kind?: string | null
  files?: readonly { type?: string | null }[] | null
}): CatchupMediaKind | undefined {
  if (input.kind === 'voice_note' || input.kind === 'audio') return 'audio'
  if (input.files && input.files.length > 0) {
    let hasVideo = false
    let hasAudio = false
    let hasImage = false
    for (const f of input.files) {
      const mime = (f.type ?? '').toLowerCase()
      if (mime.startsWith('video/')) hasVideo = true
      else if (mime.startsWith('audio/')) hasAudio = true
      else if (mime.startsWith('image/')) hasImage = true
    }
    if (hasVideo) return 'video'
    if (hasImage) return 'image'
    if (hasAudio) return 'audio'
    return 'file'
  }
  const raw = input.text ?? ''
  if (VIDEO_URL_RE.test(raw)) return 'video'
  if (IMAGE_URL_RE.test(raw) || MARKDOWN_IMAGE_TEST_RE.test(raw)) return 'image'
  return undefined
}

const SAFE_FILE_ID_RE = /^[a-zA-Z0-9_-]+$/
const MARKDOWN_HTTPS_IMAGE_RE = /!\[[^\]]*\]\((https:\/\/[^)\s]+)\)/i

/** Extract the first previewable image (place file ID or direct HTTPS image URL) and image count for Catch-up cards. */
export function extractCatchupMediaPreview(input: {
  text?: string | null
  files?: readonly { id?: string | null; type?: string | null }[] | null
}): { url: string; count: number } | undefined {
  if (input.files && input.files.length > 0) {
    const images = input.files.filter((f) => {
      const mime = (f.type ?? '').toLowerCase()
      const id = (f.id ?? '').trim()
      return mime.startsWith('image/') && SAFE_FILE_ID_RE.test(id)
    })
    if (images.length > 0) {
      return { url: images[0]!.id!.trim(), count: images.length }
    }
  }
  const raw = input.text ?? ''
  const mdMatch = raw.match(MARKDOWN_HTTPS_IMAGE_RE)
  if (mdMatch?.[1]) return { url: mdMatch[1], count: 1 }
  const urlMatch = raw.match(IMAGE_URL_RE)
  if (urlMatch?.[0] && /^https:\/\//i.test(urlMatch[0])) {
    return { url: urlMatch[0].replace(/[),.;!?]+$/, ''), count: 1 }
  }
  return undefined
}

/** Collapse a chat message into a clean single-line catch-up snippet (max 220 chars). */
export function cleanCatchupSnippet(rawText: string | null | undefined, maxChars = 220): string {
  const raw = (rawText ?? '')
    .replace(CODE_FENCE_RE, ' [code] ')
    .replace(MARKDOWN_IMAGE_RE, '')
    .replace(MARKDOWN_LINK_RE, '$1')
    .replace(/[*_~`>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!raw) return ''
  if (raw.length <= maxChars) return raw
  return `${raw.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

/**
 * Priority order for Home Catch-up rows:
 * 1. Channels with unread @mentions (most recent first)
 * 2. Channels with unread messages (most recent first)
 * 3. Channels with live voice participants (busiest, then most recent)
 * 4. Recently active channels (most recent first, muted channels sunk below non-muted)
 */
export function sortCatchupItems<T extends Pick<CatchupChannelItem, 'mentions' | 'unread' | 'liveCount' | 'muted' | 'lastAt' | 'serverSlug' | 'channelName'>>(
  items: readonly T[],
): T[] {
  const tier = (it: T): number => {
    if (it.mentions > 0) return 0
    if (it.unread > 0 && !it.muted) return 1
    if (it.liveCount > 0) return 2
    if (it.muted) return 4
    return 3
  }
  return [...items].sort((a, b) =>
    tier(a) - tier(b)
    || (tier(a) === 2 ? b.liveCount - a.liveCount : 0)
    || b.lastAt - a.lastAt
    || a.serverSlug.localeCompare(b.serverSlug)
    || a.channelName.localeCompare(b.channelName),
  )
}

/** Filter Catch-up items by optional server slug, hidden servers (in "All"), and unread-only toggle. */
export function filterCatchupItems<T extends Pick<CatchupChannelItem, 'serverSlug' | 'unread' | 'mentions' | 'liveCount'>>(
  items: readonly T[],
  serverSlug: string | null,
  unreadOnly = false,
  excludedServers?: ReadonlySet<string>,
): T[] {
  return items.filter((item) => {
    if (serverSlug) {
      if (item.serverSlug !== serverSlug) return false
    } else if (excludedServers && excludedServers.has(item.serverSlug)) {
      return false
    }
    if (unreadOnly && item.unread <= 0 && item.mentions <= 0) return false
    return true
  })
}
