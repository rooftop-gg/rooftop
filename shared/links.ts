/**
 * Smart URL detection, provider classification, and clean display formatting shared by the app, web client, and server.
 *
 * Handles http(s):// and bare www. links, balanced parentheses (Wikipedia), <url> preview suppression,
 * tracking-parameter cleanup for display, and zero-latency provider hints (YouTube, Twitch, X, Spotify, GitHub, Steam…).
 */
import { gifIn, inviteInLink, type InviteHostScope } from './protocol'

export type LinkBrand =
  | 'youtube'
  | 'twitch'
  | 'x'
  | 'spotify'
  | 'github'
  | 'steam'
  | 'reddit'
  | 'tiktok'
  | 'instagram'
  | 'kick'
  | 'wikipedia'
  | 'soundcloud'
  | 'figma'
  | 'linear'
  | 'notion'
  | 'web'

export type LinkLayout = 'hero' | 'compact' | 'profile' | 'video' | 'post' | 'audio' | 'image'

export interface LinkHint {
  href: string
  domain: string
  brand: LinkBrand
  siteName: string
  layout: LinkLayout
  /** Human-readable short title/handle shown immediately before server metadata arrives. */
  label: string
  /** Clean display URL (no protocol, no www., no tracking query noise). */
  displayUrl: string
  /** Provider accent hex color for subtle card identity. */
  accent?: string
  /** Deterministic thumbnail URL when known purely from the URL (e.g. YouTube video). */
  thumb?: string
  /** Strict-allowlisted click-to-play embed URL (YouTube nocookie / Spotify). */
  embedUrl?: string
  /** Short format tag (e.g. SHORT, VIDEO, CLIP, VOD, LIVE). */
  badge?: string
  videoId?: string
  channel?: string
  handle?: string
  aspect?: '16:9' | '9:16'
}

export interface LinkPreview {
  url: string
  finalUrl?: string
  domain: string
  siteName?: string
  brand?: LinkBrand
  layout: LinkLayout
  title?: string
  description?: string
  author?: string
  handle?: string
  avatar?: string
  image?: string
  photos?: string[]
  video?: string
  quote?: { author: string; text: string }
  banner?: string
  favicon?: string
  accent?: string
  live?: boolean
  badge?: string
  stats?: string[]
  embedUrl?: string
  aspect?: '16:9' | '9:16'
  publishedAt?: string
}

export interface TextSegment {
  type: 'text' | 'link'
  text: string
  href?: string
  display?: string
  suppressed?: boolean
}

export interface ParsedMessageLinks {
  segments: TextSegment[]
  /** Up to 3 unique previewable external links in message order. */
  links: LinkHint[]
  /** True when the message contains only previewable external link(s) and no prose. */
  linksOnly: boolean
}

export const LINKS_MAX = 3

/** « [https://a](https://a) » is two links: the first one stops before « ](https:// ». */
const RAW_URL_SCAN = /(?:<)?(?:https?:\/\/|www\.)(?:(?!\]\(<?(?:https?:\/\/|www\.))[^\s<>'"])+(?:>)?/gi
const TRACKING_PARAMS = new Set([
  'si', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id', 'utm_name',
  'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid', 'igsh', 'ref', 'ref_src',
  'ref_url', 's', 'feature', 'pp', 'ab_channel', 'spm', 'share_id', 'mibextid',
])
const DIRECT_IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|avif)$/i
const TWITCH_RESERVED = new Set([
  'directory', 'downloads', 'settings', 'p', 'search', 'videos', 'clip', 'clips', 'jobs', 'turbo',
  'prime', 'bits', 'wallet', 'subscriptions', 'inventory', 'drops', 'friends', 'messages', 'login',
  'signup', 'moderator', 'popout', 'embed', 'u', 'team', 'communities', 'collections', 'store',
])
const X_RESERVED = new Set([
  'home', 'explore', 'search', 'i', 'settings', 'messages', 'notifications', 'compose', 'login',
  'signup', 'intent', 'share', 'hashtag', 'tos', 'privacy', 'about', 'download', 'jobs', 'lists',
  'bookmarks', 'communities', 'premium', 'verified',
])

/** Check whether a URL uses a safe http/https scheme. */
export function isSafeHttpUrl(raw: string | undefined | null): raw is string {
  if (!raw) return false
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

/** Check whether an embed iframe URL belongs to our strict privacy-safe allowlist. */
export function isAllowedEmbedUrl(raw: string | undefined | null): raw is string {
  if (!raw) return false
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:') return false
    if (u.hostname === 'www.youtube-nocookie.com' && /^\/embed\/[A-Za-z0-9_-]{11}$/.test(u.pathname)) return true
    if (u.hostname === 'open.spotify.com' && /^\/embed\/(track|album|playlist|episode|show|artist)\/[A-Za-z0-9]+$/.test(u.pathname)) return true
    return false
  } catch {
    return false
  }
}

/** Parse YouTube timestamp values like `90`, `1m30s`, `1h2m3s` into integer seconds. */
export function parseYouTubeStart(raw: string | null): number {
  if (!raw) return 0
  const trimmed = raw.trim()
  if (/^\d+$/.test(trimmed)) return Math.min(86400, Number(trimmed))
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(trimmed)
  if (!m || (!m[1] && !m[2] && !m[3])) return 0
  return Math.min(86400, (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0))
}

function safeDecode(text: string): string {
  try { return decodeURIComponent(text) } catch { return text }
}

/** Clean display version of a URL: strips protocol, www., trailing slash, and noisy tracking params. */
export function formatLinkDisplay(href: string, maxLen = 52): string {
  try {
    const u = new URL(href)
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const path = safeDecode(u.pathname).replace(/\/+$/, '')
    const kept = new URLSearchParams()
    for (const [k, v] of u.searchParams) {
      if (!TRACKING_PARAMS.has(k.toLowerCase())) kept.append(k, v)
    }
    const qs = kept.toString()
    const full = `${host}${path}${qs ? `?${qs}` : ''}`
    const fullChars = Array.from(full)
    if (fullChars.length <= maxLen) return full
    return `${fullChars.slice(0, Math.max(0, maxLen - 1)).join('')}…`
  } catch {
    const rawChars = Array.from(href)
    return rawChars.length <= maxLen ? href : `${rawChars.slice(0, Math.max(0, maxLen - 1)).join('')}…`
  }
}

/** The link of « [title](link)rest »: it ends where the Markdown parenthesis closes. */
function untilClosingParen(token: string): string {
  let open = 0
  for (let i = 0; i < token.length; i++) {
    if (token[i] === '(') open++
    else if (token[i] === ')' && --open < 0) return token.slice(0, i)
  }
  return token
}

/** Trim trailing sentence punctuation while preserving balanced parentheses (e.g. Wikipedia URLs). */
function trimMatchedUrl(token: string): { raw: string; suppressed: boolean } {
  const suppressed = token.startsWith('<') && token.endsWith('>') && token.length > 2
  let body = suppressed ? token.slice(1, -1) : token
  if (body.startsWith('<')) body = body.slice(1)
  while (body.length > 0) {
    const last = body[body.length - 1]!
    if (/[.,;:!?'"»\]}>]/.test(last)) {
      body = body.slice(0, -1)
      continue
    }
    if (last === ')') {
      let open = 0
      let close = 0
      for (const ch of body) {
        if (ch === '(') open++
        else if (ch === ')') close++
      }
      if (close > open) {
        body = body.slice(0, -1)
        continue
      }
    }
    break
  }
  return { raw: body, suppressed }
}

function normalizeHref(raw: string): string | null {
  const candidate = /^https?:\/\//i.test(raw) ? raw : /^www\./i.test(raw) ? `https://${raw}` : ''
  if (!candidate) return null
  try {
    const u = new URL(candidate)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (!u.hostname || !u.hostname.includes('.')) return null
    return u.toString()
  } catch {
    return null
  }
}

/** Zero-latency provider classifier from URL alone so cards render crisply on frame 0. */
export function classifyLink(href: string): LinkHint {
  const u = new URL(href)
  const host = u.hostname.toLowerCase().replace(/^www\./, '')
  const path = u.pathname.replace(/\/+$/, '')
  const segs = path.split('/').filter(Boolean).map(safeDecode)
  const displayUrl = formatLinkDisplay(href)

  // Direct image URLs
  if (DIRECT_IMAGE_EXT.test(u.pathname)) {
    const fileName = segs[segs.length - 1] || host
    return {
      href, domain: host, brand: 'web', siteName: host, layout: 'image',
      label: fileName, displayUrl, thumb: href,
    }
  }

  // YouTube (videos, shorts, live, channels)
  if (host === 'youtu.be' || host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    let videoId = ''
    let isShort = false
    let isLive = false
    if (host === 'youtu.be' && segs[0] && /^[A-Za-z0-9_-]{11}$/.test(segs[0])) {
      videoId = segs[0]
    } else if (segs[0] === 'watch' && /^[A-Za-z0-9_-]{11}$/.test(u.searchParams.get('v') ?? '')) {
      videoId = u.searchParams.get('v')!
    } else if ((segs[0] === 'shorts' || segs[0] === 'live' || segs[0] === 'embed') && segs[1] && /^[A-Za-z0-9_-]{11}$/.test(segs[1])) {
      videoId = segs[1]
      isShort = segs[0] === 'shorts'
      isLive = segs[0] === 'live'
    }
    if (videoId) {
      const start = parseYouTubeStart(u.searchParams.get('t') ?? u.searchParams.get('start'))
      const embedUrl = `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0${start ? `&start=${start}` : ''}`
      return {
        href, domain: 'youtube.com', brand: 'youtube', siteName: host === 'music.youtube.com' ? 'YouTube Music' : 'YouTube',
        layout: 'video', label: displayUrl, displayUrl, accent: '#FF0033',
        thumb: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        embedUrl, videoId,
        badge: isShort ? 'SHORT' : isLive ? 'LIVE' : 'VIDEO',
        aspect: isShort ? '9:16' : '16:9',
      }
    }
    const handle = segs[0]?.startsWith('@') ? segs[0] : undefined
    const section = handle && segs[1] ? segs[1].charAt(0).toUpperCase() + segs[1].slice(1) : undefined
    return {
      href, domain: 'youtube.com', brand: 'youtube', siteName: 'YouTube',
      layout: 'profile',
      label: handle ? (section ? `${handle} · ${section}` : handle) : (segs[0] || 'YouTube'),
      displayUrl, accent: '#FF0033', handle,
    }
  }

  // Twitch (channels, VODs, clips)
  if (host === 'twitch.tv' || host === 'm.twitch.tv' || host === 'clips.twitch.tv') {
    if (host === 'clips.twitch.tv' || (segs[1] === 'clip' && segs[2])) {
      const slug = host === 'clips.twitch.tv' ? segs[0] : segs[2]
      return {
        href, domain: 'twitch.tv', brand: 'twitch', siteName: 'Twitch',
        layout: 'video', label: slug || 'Twitch Clip', displayUrl, accent: '#9146FF',
        badge: 'CLIP', channel: host === 'clips.twitch.tv' ? undefined : segs[0]?.toLowerCase(),
      }
    }
    if (segs[0] === 'videos' && segs[1]) {
      return {
        href, domain: 'twitch.tv', brand: 'twitch', siteName: 'Twitch',
        layout: 'video', label: `VOD #${segs[1]}`, displayUrl, accent: '#9146FF', badge: 'VOD',
      }
    }
    const login = segs[0]?.toLowerCase()
    if (login && /^[a-z0-9_]{2,32}$/.test(login) && !TWITCH_RESERVED.has(login)) {
      return {
        href, domain: 'twitch.tv', brand: 'twitch', siteName: 'Twitch',
        layout: 'profile', label: segs[0]!, displayUrl, accent: '#9146FF', channel: login, handle: `@${login}`,
      }
    }
    return {
      href, domain: 'twitch.tv', brand: 'twitch', siteName: 'Twitch',
      layout: 'compact', label: displayUrl, displayUrl, accent: '#9146FF',
    }
  }

  // X / Twitter (posts & profiles)
  if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com' || host === 'mobile.x.com' || host === 'fxtwitter.com' || host === 'vxtwitter.com') {
    if (segs[0] && segs[1] === 'status' && segs[2] && /^\d+$/.test(segs[2])) {
      return {
        href, domain: 'x.com', brand: 'x', siteName: 'X',
        layout: 'post', label: `@${segs[0]}`, displayUrl, accent: '#E7E9EA', handle: `@${segs[0]}`,
      }
    }
    const user = segs[0]
    if (user && /^[A-Za-z0-9_]{1,20}$/.test(user) && !X_RESERVED.has(user.toLowerCase())) {
      return {
        href, domain: 'x.com', brand: 'x', siteName: 'X',
        layout: 'profile', label: `@${user}`, displayUrl, accent: '#E7E9EA', handle: `@${user}`,
      }
    }
    return {
      href, domain: 'x.com', brand: 'x', siteName: 'X',
      layout: 'compact', label: displayUrl, displayUrl, accent: '#E7E9EA',
    }
  }

  // Spotify
  if (host === 'open.spotify.com') {
    const cleanSegs = segs[0]?.startsWith('intl-') ? segs.slice(1) : segs
    const kind = cleanSegs[0]
    const id = cleanSegs[1]
    if (kind && id && /^(track|album|playlist|episode|show|artist)$/.test(kind) && /^[A-Za-z0-9]+$/.test(id)) {
      return {
        href, domain: 'open.spotify.com', brand: 'spotify', siteName: 'Spotify',
        layout: 'audio', label: `${kind.charAt(0).toUpperCase() + kind.slice(1)}`, displayUrl,
        accent: '#1DB954', embedUrl: `https://open.spotify.com/embed/${kind}/${id}`,
      }
    }
    return { href, domain: 'open.spotify.com', brand: 'spotify', siteName: 'Spotify', layout: 'compact', label: displayUrl, displayUrl, accent: '#1DB954' }
  }

  // GitHub
  if (host === 'github.com' || host === 'gist.github.com') {
    const repo = segs.length >= 2 ? `${segs[0]}/${segs[1]}` : segs[0] || 'GitHub'
    const tail = segs.length >= 4 && (segs[2] === 'issues' || segs[2] === 'pull') ? ` #${segs[3]}` : ''
    return {
      href, domain: host, brand: 'github', siteName: 'GitHub',
      layout: segs.length >= 2 ? 'hero' : 'profile',
      label: `${repo}${tail}`, displayUrl, accent: '#8B949E',
    }
  }

  // Steam
  if (host === 'store.steampowered.com' || host === 'steamcommunity.com') {
    const slug = segs[0] === 'app' && segs[2] ? segs[2].replace(/_/g, ' ') : displayUrl
    return {
      href, domain: host, brand: 'steam', siteName: 'Steam',
      layout: segs[0] === 'app' ? 'hero' : 'compact',
      label: slug, displayUrl, accent: '#66C0F4',
    }
  }

  // Reddit
  if (host === 'reddit.com' || host === 'old.reddit.com' || host.endsWith('.reddit.com')) {
    const sub = segs[0] === 'r' && segs[1] ? `r/${segs[1]}` : displayUrl
    return { href, domain: 'reddit.com', brand: 'reddit', siteName: 'Reddit', layout: 'compact', label: sub, displayUrl, accent: '#FF4500' }
  }

  // Kick
  if (host === 'kick.com') {
    return {
      href, domain: 'kick.com', brand: 'kick', siteName: 'Kick',
      layout: segs[0] ? 'profile' : 'compact', label: segs[0] || 'Kick', displayUrl, accent: '#53FC18',
      channel: segs[0]?.toLowerCase(),
    }
  }

  // TikTok / Instagram / Wikipedia / SoundCloud / Figma / Linear / Notion
  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    const handle = segs[0]?.startsWith('@') ? segs[0] : undefined
    const isPost = (segs[1] === 'video' || segs[1] === 'photo') && !!segs[2] && /^\d+$/.test(segs[2])
    const isShort = host === 'vm.tiktok.com' || host === 'vt.tiktok.com' || segs[0] === 't'
    const isProfile = !!handle && !isPost && !isShort && segs.length === 1
    return {
      href,
      domain: 'tiktok.com',
      brand: 'tiktok',
      siteName: 'TikTok',
      layout: isProfile ? 'profile' : 'post',
      label: handle || 'TikTok',
      ...(handle ? { handle } : {}),
      ...(isPost || isShort ? { badge: segs[1] === 'photo' ? 'PHOTOS' : 'VIDEO' } : {}),
      displayUrl,
      accent: '#FE2C55',
    }
  }
  if (host === 'instagram.com') {
    return { href, domain: 'instagram.com', brand: 'instagram', siteName: 'Instagram', layout: 'compact', label: segs[0] ? `@${segs[0]}` : 'Instagram', displayUrl, accent: '#E1306C' }
  }
  if (host === 'wikipedia.org' || host.endsWith('.wikipedia.org')) {
    const article = segs[0] === 'wiki' && segs[1] ? segs[1].replace(/_/g, ' ') : displayUrl
    return { href, domain: host, brand: 'wikipedia', siteName: 'Wikipedia', layout: 'compact', label: article, displayUrl, accent: '#A2A9B1' }
  }
  if (host === 'soundcloud.com') {
    return { href, domain: 'soundcloud.com', brand: 'soundcloud', siteName: 'SoundCloud', layout: 'audio', label: segs.slice(0, 2).join(' / ') || 'SoundCloud', displayUrl, accent: '#FF5500' }
  }
  if (host === 'figma.com') {
    return { href, domain: 'figma.com', brand: 'figma', siteName: 'Figma', layout: 'hero', label: segs[2]?.replace(/-/g, ' ') || 'Figma', displayUrl, accent: '#A259FF' }
  }
  if (host === 'linear.app') {
    return { href, domain: 'linear.app', brand: 'linear', siteName: 'Linear', layout: 'compact', label: segs.slice(0, 3).join(' / ') || 'Linear', displayUrl, accent: '#5E6AD2' }
  }
  if (host === 'notion.so' || host.endsWith('.notion.site')) {
    return { href, domain: host, brand: 'notion', siteName: 'Notion', layout: 'compact', label: displayUrl, displayUrl, accent: '#9B9A97' }
  }

  // Generic web link
  const fallbackLabel = segs.length > 0
    ? segs[segs.length - 1]!.replace(/[-_]+/g, ' ').replace(/\.\w{2,5}$/, '').trim() || host
    : host
  return {
    href, domain: host, brand: 'web', siteName: host, layout: 'compact',
    label: fallbackLabel.length > 64 ? `${fallbackLabel.slice(0, 63)}…` : fallbackLabel,
    displayUrl,
  }
}

/**
 * Split message text into text & link segments and collect up to LINKS_MAX previewable external links.
 * Call this on the text remaining after `extractInvites()` so Rooftop invite cards are never duplicated.
 */
export function parseMessageLinks(text: string, scope?: InviteHostScope): ParsedMessageLinks {
  const segments: TextSegment[] = []
  const links: LinkHint[] = []
  const seen = new Set<string>()
  let at = 0
  let hasProse = false
  let previewableCount = 0

  for (const found of text.matchAll(RAW_URL_SCAN)) {
    const matchIndex = found.index
    const token = found[0]
    // Bare www. must start at a word/punctuation boundary, never inside foo.www.bar
    if (/^www\./i.test(token) && matchIndex > 0 && /[\w./@-]/.test(text[matchIndex - 1]!)) continue
    const { raw, suppressed: enclosed } = trimMatchedUrl(text.endsWith('](', matchIndex) ? untilClosingParen(token) : token)
    const href = normalizeHref(raw)
    if (!href) continue
    // Calculate exact matched span inside `text`
    const endIndex = matchIndex + raw.length + (enclosed ? 2 : 0)
    // « [link](<link>) » turns the card off for its title too.
    const suppressed = enclosed || text.startsWith('](<', endIndex)
    if (matchIndex > at) {
      const before = text.slice(at, matchIndex)
      if (before.trim()) hasProse = true
      segments.push({ type: 'text', text: before })
    }
    const display = formatLinkDisplay(href)
    segments.push({ type: 'link', text: raw, href, display, suppressed })
    at = endIndex

    if (!suppressed && !inviteInLink(href, scope) && !gifIn(href)) {
      previewableCount++
      if (!seen.has(href) && links.length < LINKS_MAX) {
        seen.add(href)
        links.push(classifyLink(href))
      }
    } else if (suppressed) {
      hasProse = true
    }
  }

  if (at < text.length) {
    const tail = text.slice(at)
    if (tail.trim()) hasProse = true
    segments.push({ type: 'text', text: tail })
  }

  return {
    segments,
    links,
    linksOnly: !hasProse && previewableCount > 0 && links.length > 0 && previewableCount <= LINKS_MAX,
  }
}

/** Format large engagement/follower counters cleanly (e.g. 12400 -> "12.4K", 1500000 -> "1.5M"). */
export function formatCompactCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) {
    const v = n / 1000
    return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))}K`
  }
  const v = n / 1_000_000
  return `${v >= 100 ? Math.round(v) : Number(v.toFixed(1))}M`
}

export function isXMediaUrl(raw: unknown, type: 'photo' | 'video'): raw is string {
  if (typeof raw !== 'string' || raw.length > 2048) return false
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      (type === 'photo' ? u.hostname === 'pbs.twimg.com' :
        u.hostname === 'video.twimg.com' && u.pathname.toLowerCase().endsWith('.mp4'))
  } catch { return false }
}
