/**
 * Synchronized Watch Together (YouTube IFrame Player API + official Twitch Embedded Player) shared protocol helpers.
 * Strictly follows YouTube API Developer Policies AND Twitch Developer Services Agreement / Embedded Experiences:
 * official visible players only (YouTube >= 200x200, Twitch >= 400x300 unobstructed with exact `parent` domain),
 * individual client playback, zero HLS scraping, zero ad blocking, zero paywall, zero server-side restreaming.
 */

export const WATCH_QUEUE_MAX = 100
export const WATCH_TITLE_MAX = 140
export const WATCH_DRIFT_SEEK_MS = 1_500

export type WatchProvider = 'youtube' | 'twitch'
export type WatchMediaKind = 'live' | 'vod' | 'clip'

export interface WatchQueueItem {
  id: string
  /** YouTube 11-char video ID, Twitch channel login, Twitch VOD numeric ID, or Twitch clip slug. */
  videoId: string
  /** Provider (`youtube` when omitted for backward compatibility). */
  provider?: WatchProvider
  /** Twitch media kind (`live` | `vod` | `clip`); omitted for YouTube. */
  kind?: WatchMediaKind
  title: string
  addedBy: string
  live?: boolean
}

export interface WatchState {
  videoId: string
  /** Provider (`youtube` when omitted for backward compatibility). */
  provider?: WatchProvider
  /** Twitch media kind (`live` | `vod` | `clip`); omitted for YouTube. */
  kind?: WatchMediaKind
  title: string
  playing: boolean
  /** Playback position in milliseconds at `updatedAt`. Always 0 for livestreams (`live: true`). */
  atMs: number
  /** Server wall-clock timestamp (ms) when `atMs` was recorded. */
  updatedAt: number
  /** Livestream flag (hides timeline scrubber and syncs to live edge). */
  live?: boolean
  /** Display name of whoever started or last controlled playback. */
  by: string
  /** When true, only room owner / room mods / server admins can control playback & queue. */
  hostOnly?: boolean
  /** Up to WATCH_QUEUE_MAX upcoming YouTube or Twitch items. */
  queue: WatchQueueItem[]
}

export type WatchClientOp =
  | { op: 'start'; videoId: string; provider?: WatchProvider; kind?: WatchMediaKind; title?: string; live?: boolean }
  | { op: 'play'; atMs?: number }
  | { op: 'pause'; atMs?: number }
  | { op: 'seek'; atMs: number }
  | { op: 'queue_add'; videoId: string; provider?: WatchProvider; kind?: WatchMediaKind; title?: string; live?: boolean }
  | { op: 'queue_remove'; itemId: string }
  | { op: 'next'; videoId?: string }
  | { op: 'stop' }
  | { op: 'policy'; hostOnly: boolean }

export interface WatchPreset {
  videoId: string
  labelFr: string
  labelEn: string
  title: string
  category: 'lofi' | 'synthwave' | 'jazz' | 'ambient' | 'focus'
  live: boolean
}

/** Curated official 24/7 YouTube Music / Lo-Fi / Study livestreams (official embeddable players). */
export const WATCH_PRESETS: readonly WatchPreset[] = [
  {
    videoId: 'rFZHOHl-L8A',
    labelFr: 'Lofi Girl · Study',
    labelEn: 'Lofi Girl · Study',
    title: 'lofi hip hop radio - beats to relax/study to',
    category: 'lofi',
    live: true,
  },
  {
    videoId: '4xDzrJKXOOY',
    labelFr: 'Synthwave Radio',
    labelEn: 'Synthwave Radio',
    title: 'synthwave radio - beats to chill/game to',
    category: 'synthwave',
    live: true,
  },
  {
    videoId: '5yx6BWlEVcY',
    labelFr: 'Chillhop Radio',
    labelEn: 'Chillhop Radio',
    title: 'Chillhop Radio - jazzy & lofi hip hop beats',
    category: 'lofi',
    live: true,
  },
  {
    videoId: 'Dx5qFachd3A',
    labelFr: 'Jazz Café',
    labelEn: 'Jazz Cafe',
    title: 'Relaxing Jazz Piano Radio - Coffee Shop Music',
    category: 'jazz',
    live: true,
  },
  {
    videoId: 'S_MOd40zlYU',
    labelFr: 'Dark Ambient · Focus',
    labelEn: 'Dark Ambient · Focus',
    title: 'dark ambient radio - music to escape/dream to',
    category: 'ambient',
    live: true,
  },
  {
    videoId: 'mIYzp5rcTvU',
    labelFr: 'Piano Classique',
    labelEn: 'Classical Piano',
    title: 'Classical Music for Studying & Brain Power',
    category: 'focus',
    live: false,
  },
]

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
const TWITCH_CHANNEL_RE = /^[a-z0-9_]{2,32}$/
const TWITCH_VOD_RE = /^\d{5,15}$/
const TWITCH_CLIP_RE = /^[A-Za-z0-9_-]{4,120}$/
const TWITCH_RESERVED = new Set([
  'directory', 'downloads', 'settings', 'p', 'search', 'videos', 'clip', 'clips', 'jobs', 'turbo',
  'prime', 'bits', 'wallet', 'subscriptions', 'inventory', 'drops', 'friends', 'messages', 'login',
  'signup', 'moderator', 'popout', 'embed', 'u', 'team', 'communities', 'collections', 'store',
])

export interface ParsedWatchTarget {
  provider: WatchProvider
  kind?: WatchMediaKind
  videoId: string
  live: boolean
  defaultTitle?: string
}

/** Validates a hostname acceptable for Twitch's strict `parent` embed parameter (HTTPS domain or localhost/127.0.0.1). */
export function isValidTwitchParent(host: unknown): host is string {
  if (typeof host !== 'string') return false
  const h = host.trim().toLowerCase()
  if (!h || h.length > 253) return false
  if (h === 'localhost' || h === '127.0.0.1') return true
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(h)
}

/** Strictly parses a Twitch live channel, VOD, or clip URL (or `twitch:<channel>` shorthand). */
export function parseTwitchTarget(raw: unknown): ParsedWatchTarget | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (!s || s.length > 512) return null

  const shorthand = /^twitch:\/?\/?@?([a-zA-Z0-9_]{2,32})$/i.exec(s)
  if (shorthand) {
    const login = shorthand[1]!.toLowerCase()
    if (TWITCH_RESERVED.has(login)) return null
    return { provider: 'twitch', kind: 'live', videoId: login, live: true, defaultTitle: `${shorthand[1]!} · Twitch` }
  }

  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const segs = url.pathname.split('/').filter(Boolean)

  if (host === 'clips.twitch.tv' || ((host === 'twitch.tv' || host === 'm.twitch.tv') && segs[1] === 'clip' && segs[2])) {
    const slug = (host === 'clips.twitch.tv' ? segs[0] : segs[2]) ?? ''
    if (!TWITCH_CLIP_RE.test(slug)) return null
    const ch = host === 'clips.twitch.tv' ? '' : (segs[0] ?? '').toLowerCase()
    const validCh = TWITCH_CHANNEL_RE.test(ch) && !TWITCH_RESERVED.has(ch) ? ch : ''
    return {
      provider: 'twitch',
      kind: 'clip',
      videoId: slug,
      live: false,
      defaultTitle: validCh ? `${validCh} · Clip Twitch` : 'Clip Twitch',
    }
  }
  if (host === 'twitch.tv' || host === 'm.twitch.tv') {
    if (segs[0] === 'videos' && segs[1] && TWITCH_VOD_RE.test(segs[1])) {
      return {
        provider: 'twitch',
        kind: 'vod',
        videoId: segs[1],
        live: false,
        defaultTitle: `Twitch VOD #${segs[1]}`,
      }
    }
    const login = segs[0]?.toLowerCase() ?? ''
    if (TWITCH_CHANNEL_RE.test(login) && !TWITCH_RESERVED.has(login)) {
      return {
        provider: 'twitch',
        kind: 'live',
        videoId: login,
        live: true,
        defaultTitle: `${segs[0]!} · Twitch`,
      }
    }
  }
  return null
}

/** Strictly extracts a valid 11-character YouTube video ID from a URL or bare ID; null for anything else. */
export function parseYouTubeVideoId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (!s || s.length > 512) return null
  if (VIDEO_ID_RE.test(s)) return s
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '')
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0] ?? ''
    return VIDEO_ID_RE.test(id) ? id : null
  }
  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
    const v = url.searchParams.get('v')
    if (v && VIDEO_ID_RE.test(v)) return v
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts.length >= 2 && (parts[0] === 'embed' || parts[0] === 'live' || parts[0] === 'shorts' || parts[0] === 'v')) {
      const id = parts[1] ?? ''
      return VIDEO_ID_RE.test(id) ? id : null
    }
  }
  return null
}

/**
 * Parses either a YouTube link/ID or a Twitch live/VOD/clip URL (or explicit `{ provider, kind, videoId }` wire fields).
 * Rejects any other provider or malformed identifier.
 */
export function parseWatchTarget(
  raw: unknown,
  provider?: WatchProvider,
  kind?: WatchMediaKind,
): ParsedWatchTarget | null {
  if (provider === 'twitch') {
    if (typeof raw !== 'string') return null
    const s = raw.trim()
    if (!s || s.length > 512) return null
    const fromUrl = parseTwitchTarget(s)
    if (fromUrl) return fromUrl
    const effectiveKind: WatchMediaKind = kind === 'vod' || kind === 'clip' ? kind : 'live'
    if (effectiveKind === 'live') {
      const login = s.replace(/^@/, '').toLowerCase()
      if (!TWITCH_CHANNEL_RE.test(login) || TWITCH_RESERVED.has(login)) return null
      return { provider: 'twitch', kind: 'live', videoId: login, live: true, defaultTitle: `${s.replace(/^@/, '')} · Twitch` }
    }
    if (effectiveKind === 'vod') {
      const id = s.replace(/^v/i, '')
      if (!TWITCH_VOD_RE.test(id)) return null
      return { provider: 'twitch', kind: 'vod', videoId: id, live: false, defaultTitle: `Twitch VOD #${id}` }
    }
    if (!TWITCH_CLIP_RE.test(s)) return null
    return { provider: 'twitch', kind: 'clip', videoId: s, live: false, defaultTitle: 'Clip Twitch' }
  }
  if (provider === 'youtube') {
    const vid = parseYouTubeVideoId(raw)
    if (!vid) return null
    return { provider: 'youtube', videoId: vid, live: false }
  }
  // Auto-detect: try Twitch URLs first, then YouTube URLs / 11-char video IDs.
  const twitch = parseTwitchTarget(raw)
  if (twitch) return twitch
  const vid = parseYouTubeVideoId(raw)
  if (!vid) return null
  return { provider: 'youtube', videoId: vid, live: false }
}

/** Sanitizes a watch item title to a single clean line bounded by WATCH_TITLE_MAX. */
export function cleanWatchTitle(
  raw: unknown,
  videoId: string,
  provider: WatchProvider = 'youtube',
  kind?: WatchMediaKind,
): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, WATCH_TITLE_MAX)
    if (cleaned) return cleaned
  }
  if (provider === 'twitch') {
    if (kind === 'vod') return `Twitch VOD #${videoId}`
    if (kind === 'clip') return 'Clip Twitch'
    return `${videoId} · Twitch`
  }
  const preset = WATCH_PRESETS.find((p) => p.videoId === videoId)
  return preset ? preset.title : `YouTube (${videoId})`
}

/** Computes the expected live playback position in milliseconds at `now`. */
export function watchPositionMs(watch: Pick<WatchState, 'playing' | 'atMs' | 'updatedAt' | 'live'>, now = Date.now()): number {
  if (watch.live) return 0
  const base = Number.isFinite(watch.atMs) && watch.atMs > 0 ? Math.floor(watch.atMs) : 0
  if (!watch.playing) return base
  const elapsed = Math.max(0, Math.floor(now - watch.updatedAt))
  return base + elapsed
}

/**
 * Initial embed `start` offset in seconds when mounting a Watch Together player.
 * Brand-new tracks starting within the first 2 seconds omit `&start=` so playback always
 * begins cleanly at 0:00 instead of clipping the opening.
 */
export function watchMountStartSec(expectedSec: number, live?: boolean): number {
  if (live || !Number.isFinite(expectedSec) || expectedSec < 2) return 0
  return Math.floor(expectedSec)
}

/**
 * Detects an intentional user scrub/seek on the embedded player by comparing the reported
 * playback position against wall-clock progression since the previous tick.
 * Catches backward rewinds (including returning to 0:00 from a few seconds in) as well as
 * forward jumps while ignoring normal continuous playback jitter or buffering stalls.
 */
export function detectWatchScrub(args: {
  prevSec: number
  nextSec: number
  elapsedMs: number
  playing: boolean
}): boolean {
  const { prevSec, nextSec, elapsedMs, playing } = args
  if (!Number.isFinite(prevSec) || !Number.isFinite(nextSec) || nextSec < 0) return false
  if (nextSec < prevSec - 0.8) return true
  if (nextSec <= 0.5 && prevSec >= 1.2) return true
  const elapsedSec = Math.max(0, Math.min(30, elapsedMs / 1000))
  const predicted = playing ? prevSec + elapsedSec : prevSec
  return nextSec - predicted > 2.0
}

export function youtubeThumbnailUrl(videoId: string): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`
}

export function twitchThumbnailUrl(videoId: string, kind: WatchMediaKind = 'live'): string | null {
  if (kind !== 'live') return null
  const login = videoId.trim().toLowerCase()
  if (!TWITCH_CHANNEL_RE.test(login) || TWITCH_RESERVED.has(login)) return null
  return `https://static-cdn.jtvnw.net/previews-ttv/live_user_${encodeURIComponent(login)}-320x180.jpg`
}

export function watchThumbnailUrl(item: Pick<WatchQueueItem, 'videoId' | 'provider' | 'kind'>): string | null {
  if (item.provider === 'twitch') return twitchThumbnailUrl(item.videoId, item.kind ?? 'live')
  return youtubeThumbnailUrl(item.videoId)
}

export function watchExternalUrl(item: Pick<WatchQueueItem, 'videoId' | 'provider' | 'kind'>): string {
  if (item.provider === 'twitch') {
    if (item.kind === 'vod') return `https://www.twitch.tv/videos/${encodeURIComponent(item.videoId)}`
    if (item.kind === 'clip') return `https://clips.twitch.tv/${encodeURIComponent(item.videoId)}`
    return `https://www.twitch.tv/${encodeURIComponent(item.videoId)}`
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(item.videoId)}`
}

function formatTwitchTime(seconds: number): string {
  const s = Math.max(0, Math.min(86400, Math.floor(seconds)))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rem = s % 60
  return `${h}h${m}m${rem}s`
}

/** Builds the official Twitch embed iframe URL (strictly requires a valid HTTPS or localhost/127.0.0.1 `parentHost`). */
export function twitchEmbedUrl(
  videoId: string,
  kind: WatchMediaKind = 'live',
  parentHost?: string | null,
  opts?: { autoplay?: boolean; muted?: boolean; startSec?: number },
): string | null {
  if (!isValidTwitchParent(parentHost)) return null
  const parent = parentHost.trim().toLowerCase()
  const autoplay = opts?.autoplay === false ? 'false' : 'true'
  const muted = opts?.muted ? 'true' : 'false'
  if (kind === 'clip') {
    if (!TWITCH_CLIP_RE.test(videoId)) return null
    const params = new URLSearchParams({ clip: videoId, parent, autoplay })
    return `https://clips.twitch.tv/embed?${params.toString()}`
  }
  if (kind === 'vod') {
    if (!TWITCH_VOD_RE.test(videoId)) return null
    const params = new URLSearchParams({ video: videoId, parent, autoplay, muted })
    if (opts?.startSec && opts.startSec > 1) params.set('time', formatTwitchTime(opts.startSec))
    return `https://player.twitch.tv/?${params.toString()}`
  }
  const login = videoId.trim().toLowerCase()
  if (!TWITCH_CHANNEL_RE.test(login) || TWITCH_RESERVED.has(login)) return null
  const params = new URLSearchParams({ channel: login, parent, autoplay, muted })
  return `https://player.twitch.tv/?${params.toString()}`
}

/** Builds the official Twitch dark-mode chat embed URL for a live channel. */
export function twitchChatEmbedUrl(channel: string, parentHost?: string | null): string | null {
  const login = channel.trim().toLowerCase()
  if (!TWITCH_CHANNEL_RE.test(login) || TWITCH_RESERVED.has(login)) return null
  if (!isValidTwitchParent(parentHost)) return null
  return `https://www.twitch.tv/embed/${encodeURIComponent(login)}/chat?parent=${encodeURIComponent(parentHost.trim().toLowerCase())}&darkpopout`
}

export function youtubeEmbedUrl(
  videoId: string,
  origin?: string,
  opts?: { autoplay?: boolean; startSec?: number; muted?: boolean; host?: 'youtube-nocookie' | 'youtube' },
): string {
  const params = new URLSearchParams({
    enablejsapi: '1',
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
  })
  if (opts?.autoplay) params.set('autoplay', '1')
  if (opts?.muted) params.set('mute', '1')
  if (opts?.startSec && opts.startSec > 0) params.set('start', String(Math.floor(opts.startSec)))
  if (origin) params.set('origin', origin)
  const host = opts?.host === 'youtube' ? 'www.youtube.com' : 'www.youtube-nocookie.com'
  return `https://${host}/embed/${encodeURIComponent(videoId)}?${params.toString()}`
}
