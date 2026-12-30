/**
 * SSRF-safe server-side link unfurler for Rooftop chat (`/api/preview?url=...`).
 *
 * Resolves rich metadata for X/Twitter (tweets & profiles), YouTube (videos, shorts & channels),
 * Twitch (live status + live 16:9 frame + offline channel profile), Spotify, GitHub, Steam,
 * direct images, and generic OpenGraph / Twitter Card pages.
 *
 * Security: blocks private/loopback/link-local/CGNAT IPs before every fetch and redirect hop,
 * streams HTML with strict byte budgets, deduplicates concurrent fetches, rate-limits per IP,
 * and keeps a bounded in-memory TTL cache.
 */
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import {
  classifyLink,
  formatCompactCount,
  isAllowedEmbedUrl,
  isSafeHttpUrl,
  isXMediaUrl,
  type LinkPreview,
} from '../../shared/links'

const CACHE_TTL_OK = 30 * 60_000
const CACHE_TTL_LIVE = 2 * 60_000
const CACHE_TTL_MISS = 3 * 60_000
const CACHE_MAX = 2000
const PER_MINUTE = 90
const MAX_REDIRECTS = 4
const FETCH_TIMEOUT_MS = 4500
const HTML_MAX_BYTES = 512 * 1024
const HTML_MAX_BYTES_LARGE = 1_500_000

const BOT_UA = 'Mozilla/5.0 (compatible; RooftopBot/1.0; +https://rooftop.gg)'
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const BOILERPLATE_DESC = new Set([
  'share your videos with friends, family, and the world',
  'enjoy the videos and music you love, upload original content, and share it all with friends, family, and the world on youtube.',
  "twitch is the world's leading video platform and community for gamers.",
])

export interface HtmlMeta {
  title?: string
  description?: string
  siteName?: string
  type?: string
  card?: string
  image?: string
  imageWidth?: number
  imageHeight?: number
  favicon?: string
  themeColor?: string
}

/** Decode common HTML entities (named + decimal + hex) safely for plain-text metadata fields. */
export function decodeEntities(raw: string): string {
  return raw
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip|rsquo|lsquo|rdquo|ldquo);/gi, (full, body: string) => {
      const low = body.toLowerCase()
      if (low === 'amp') return '&'
      if (low === 'lt') return '<'
      if (low === 'gt') return '>'
      if (low === 'quot') return '"'
      if (low === 'apos') return "'"
      if (low === 'nbsp') return ' '
      if (low === 'mdash') return '-'
      if (low === 'ndash') return '-'
      if (low === 'hellip') return '…'
      if (low === 'rsquo' || low === 'lsquo') return "'"
      if (low === 'rdquo' || low === 'ldquo') return '"'
      if (low.startsWith('#x')) {
        const cp = Number.parseInt(low.slice(2), 16)
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
      }
      if (low.startsWith('#')) {
        const cp = Number.parseInt(low.slice(1), 10)
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full
      }
      return full
    })
    .replace(/\s+/g, ' ')
    .trim()
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b, c] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT / Tailscale
  if (a === 169 && b === 254) return true // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

/** Expand any valid IPv6 literal (including `::` and dotted-quad IPv4 suffix) into 8 big-endian 16-bit words. */
function parseIpv6Words(ip: string): number[] | null {
  let work = ip
  const lastColon = work.lastIndexOf(':')
  if (lastColon >= 0 && work.slice(lastColon + 1).includes('.')) {
    const v4 = work.slice(lastColon + 1).split('.').map(Number)
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16)
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16)
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  const halves = work.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (groups.length !== 8) return null
  const words: number[] = []
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
    words.push(Number.parseInt(g, 16))
  }
  return words
}

/** True if an IPv4 or IPv6 literal belongs to any private, loopback, link-local, CGNAT, or reserved range. */
export function isPrivateIp(raw: string): boolean {
  const ip = raw.trim().replace(/^\[|\]$/g, '').split('%')[0]!.toLowerCase()
  const kind = isIP(ip)
  if (kind === 4) return isPrivateIpv4(ip)
  if (kind !== 6) return true
  const w = parseIpv6Words(ip)
  if (!w) return true
  const [w0, w1, w2, w3, w4, w5, w6, w7] = w as [number, number, number, number, number, number, number, number]
  const v4Tail = (): boolean => isPrivateIpv4(`${(w6 >> 8) & 255}.${w6 & 255}.${(w7 >> 8) & 255}.${w7 & 255}`)
  // Loopback ::1, unspecified ::, IPv4-compatible ::/96, IPv4-mapped ::ffff:0:0/96, and SIIT ::ffff:0:0:0/96
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0) {
    if (w4 === 0 && (w5 === 0 || w5 === 0xffff)) return (w5 === 0 && w6 === 0 && w7 <= 1) ? true : v4Tail()
    if (w4 === 0xffff && w5 === 0) return v4Tail()
    return true
  }
  // NAT64 64:ff9b::/96 & 64:ff9b:1::/48
  if (w0 === 0x0064 && w1 === 0xff9b && ((w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) || w2 === 0x0001)) return true
  // Only allow Global Unicast 2000::/3 (blocks ULA fc00::/7, link-local fe80::/10, multicast ff00::/8, discard 100::/64, etc.)
  if ((w0 & 0xe000) !== 0x2000) return true
  // Block special-purpose ranges inside 2000::/3: Teredo (2001::/32), benchmarking (2001:2::/48),
  // ORCHID (2001:10::/28, 2001:20::/28), documentation (2001:db8::/32), and 6to4 (2002::/16).
  if (w0 === 0x2002) return true
  if (w0 === 0x2001 && (w1 === 0 || w1 === 0x0002 || w1 === 0x0db8 || (w1 & 0xfff0) === 0x0010 || (w1 & 0xfff0) === 0x0020)) return true
  return false
}

function isBlockedHostname(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa')) return true
  if (isIP(h)) return isPrivateIp(h)
  return !h.includes('.')
}

type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family?: number }>>

const defaultDnsLookup: DnsLookupFn = (hostname) => lookup(hostname, { all: true, verbatim: true })

export interface SafeResolvedUrl {
  url: URL
  ip: string | null
  family: 4 | 6 | null
}

async function assertSafeUrl(raw: string, allowPrivate: boolean, resolveDns: DnsLookupFn = defaultDnsLookup): Promise<SafeResolvedUrl> {
  if (raw.length > 2048) throw new Error('url_too_long')
  const u = new URL(raw)
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad_scheme')
  if (u.username || u.password) throw new Error('auth_url')
  if (!allowPrivate && u.port && u.port !== '80' && u.port !== '443') throw new Error('bad_port')
  if (allowPrivate) return { url: u, ip: null, family: null }
  if (isBlockedHostname(u.hostname)) throw new Error('private_host')
  const bareHost = u.hostname.replace(/^\[|\]$/g, '')
  const literalFamily = isIP(bareHost)
  if (literalFamily === 4 || literalFamily === 6) {
    if (isPrivateIp(bareHost)) throw new Error('private_ip')
    return { url: u, ip: bareHost, family: literalFamily }
  }
  const records = await resolveDns(u.hostname)
  if (!records.length) throw new Error('no_dns')
  for (const rec of records) {
    if (isPrivateIp(rec.address)) throw new Error('private_ip')
  }
  const chosen = records.find((r) => r.family === 4) ?? records[0]!
  const fam = chosen.family === 6 || isIP(chosen.address) === 6 ? 6 : 4
  return { url: u, ip: chosen.address, family: fam }
}

/**
 * Connect directly to the pre-validated IP address without performing a second DNS lookup,
 * defeating TTL=0 DNS rebinding while preserving HTTP `Host` and TLS SNI / certificate verification.
 */
function pinnedHttpFetch(
  target: URL,
  pinnedIp: string,
  family: 4 | 6,
  reqHeaders: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const isHttps = target.protocol === 'https:'
    const port = target.port ? Number(target.port) : (isHttps ? 443 : 80)
    const mod = isHttps ? https : http
    let settled = false
    const onAbort = (): void => {
      req.destroy(new Error('aborted'))
      if (!settled) {
        settled = true
        reject(new Error('aborted'))
      }
    }
    if (signal.aborted) {
      reject(new Error('aborted'))
      return
    }
    const req = mod.request(
      {
        host: pinnedIp,
        port,
        family,
        agent: false,
        method: 'GET',
        path: `${target.pathname || '/'}${target.search}`,
        headers: { ...reqHeaders, Host: target.host },
        ...(isHttps ? { servername: target.hostname } : {}),
      },
      (res) => {
        const peer = res.socket?.remoteAddress
        if (peer && isPrivateIp(peer)) {
          res.destroy()
          signal.removeEventListener('abort', onAbort)
          if (!settled) {
            settled = true
            reject(new Error('private_ip'))
          }
          return
        }
        if (settled) {
          res.destroy()
          return
        }
        settled = true
        const headers = new Headers()
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue
          if (Array.isArray(v)) {
            for (const item of v) headers.append(k, item)
          } else {
            headers.set(k, v)
          }
        }
        const status = res.statusCode ?? 502
        const noBody = status === 204 || status === 304 || (status >= 300 && status < 400)
        if (noBody) {
          res.resume()
          signal.removeEventListener('abort', onAbort)
          resolve(new Response(null, { status, headers }))
          return
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            res.on('data', (chunk: Buffer | Uint8Array) => {
              try {
                controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk))
              } catch {
                res.destroy()
              }
            })
            res.on('end', () => {
              signal.removeEventListener('abort', onAbort)
              try { controller.close() } catch { /* already closed */ }
            })
            res.on('error', (err) => {
              signal.removeEventListener('abort', onAbort)
              try { controller.error(err) } catch { /* already closed */ }
            })
          },
          cancel() {
            signal.removeEventListener('abort', onAbort)
            res.destroy()
          },
        })
        resolve(new Response(stream, { status, headers }))
      },
    )
    signal.addEventListener('abort', onAbort, { once: true })
    req.on('socket', (sock) => {
      sock.on('connect', () => {
        const peer = sock.remoteAddress
        if (peer && isPrivateIp(peer)) {
          req.destroy(new Error('private_ip'))
        }
      })
    })
    req.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      if (!settled) {
        settled = true
        reject(err)
      }
    })
    req.end()
  })
}

function resolveSafeAsset(raw: string | undefined, base: string): string | undefined {
  if (!raw) return undefined
  try {
    const u = new URL(raw.trim(), base)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
    if (isBlockedHostname(u.hostname) && !base.startsWith('http://127.0.0.1') && !base.startsWith('http://localhost')) return undefined
    return u.toString()
  } catch {
    return undefined
  }
}

function cleanColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const t = raw.trim()
  if (/^#[0-9a-f]{3}$/i.test(t) || /^#[0-9a-f]{6}$/i.test(t)) return t
  return undefined
}

function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let m: RegExpExecArray | null
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? ''
  }
  return attrs
}

/** Extract OpenGraph, Twitter Card, title, description, theme-color, and icon tags from HTML. */
export function parseHtmlMeta(html: string, baseUrl: string): HtmlMeta {
  const og: Record<string, string> = {}
  const tw: Record<string, string> = {}
  const named: Record<string, string> = {}
  let favicon: string | undefined

  const metaRe = /<meta\b[^>]*>/gi
  let m: RegExpExecArray | null
  while ((m = metaRe.exec(html)) !== null) {
    const attrs = parseAttrs(m[0])
    const content = attrs.content ? decodeEntities(attrs.content) : ''
    if (!content) continue
    const prop = (attrs.property || '').toLowerCase()
    const name = (attrs.name || '').toLowerCase()
    if (prop.startsWith('og:')) og[prop] ??= content
    else if (prop.startsWith('twitter:')) tw[prop] ??= content
    if (name.startsWith('twitter:')) tw[name] ??= content
    else if (name.startsWith('og:')) og[name] ??= content
    else if (name) named[name] ??= content
  }

  const linkRe = /<link\b[^>]*>/gi
  while ((m = linkRe.exec(html)) !== null) {
    const attrs = parseAttrs(m[0])
    const rel = (attrs.rel || '').toLowerCase()
    if (!attrs.href) continue
    if (rel === 'apple-touch-icon' || rel === 'icon' || rel === 'shortcut icon' || rel.split(/\s+/).includes('icon')) {
      const resolved = resolveSafeAsset(attrs.href, baseUrl)
      if (resolved && (!favicon || rel === 'apple-touch-icon')) favicon = resolved
    }
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const docTitle = titleMatch ? decodeEntities(titleMatch[1]!) : undefined

  const rawTitle = og['og:title'] || tw['twitter:title'] || docTitle
  const rawDesc = og['og:description'] || tw['twitter:description'] || named.description
  const rawImg = og['og:image:secure_url'] || og['og:image'] || tw['twitter:image'] || tw['twitter:image:src']
  const imgW = Number(og['og:image:width']) || 0
  const imgH = Number(og['og:image:height']) || 0

  return {
    title: rawTitle ? rawTitle.slice(0, 180) : undefined,
    description: rawDesc ? rawDesc.slice(0, 340) : undefined,
    siteName: (og['og:site_name'] || undefined)?.slice(0, 80),
    type: og['og:type']?.toLowerCase(),
    card: tw['twitter:card']?.toLowerCase(),
    image: resolveSafeAsset(rawImg, baseUrl),
    ...(imgW > 0 ? { imageWidth: imgW } : {}),
    ...(imgH > 0 ? { imageHeight: imgH } : {}),
    favicon,
    themeColor: cleanColor(named['theme-color']),
  }
}

async function readJsonBounded<T>(response: Response, maxBytes = HTML_MAX_BYTES): Promise<T | null> {
  if (!response.body) return null
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done || !value) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  const merged = Buffer.concat(chunks)
  try {
    return JSON.parse(merged.toString('utf8')) as T
  } catch {
    return null
  }
}

async function readHtmlPrefix(response: Response, maxBytes: number, allowLateOg: boolean): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let out = ''
  let bytes = 0
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read()
      if (done || !value) break
      bytes += value.byteLength
      out += decoder.decode(value, { stream: true })
      const lower = out.toLowerCase()
      const hasHeadEnd = lower.includes('</head>')
      if (hasHeadEnd && !allowLateOg) break
      if (allowLateOg && lower.includes('og:title') && lower.includes('og:image')) {
        // Grab a small tail after og:image so the closing meta tag is complete
        if (bytes > 20_000 && lower.indexOf('og:image') < out.length - 512) break
      }
    }
    out += decoder.decode()
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return out
}

export interface PreviewOptions {
  /** Test-only escape hatch to allow fetching local mock servers on 127.0.0.1. */
  allowPrivate?: boolean
  /** Injectable fetch function for deterministic unit tests. */
  fetcher?: typeof fetch
  /** Override DNS lookup (for tests). */
  dnsLookup?: DnsLookupFn
  /** Override pinned-IP HTTP transport (for tests). */
  pinnedFetch?: (target: URL, pinnedIp: string, family: 4 | 6, headers: Record<string, string>, signal: AbortSignal) => Promise<Response>
  /** Override base URL for FxTwitter API (defaults to https://api.fxtwitter.com). */
  fxApi?: string
  /** Override base URL for X/Twitter official oEmbed fallback (defaults to https://publish.twitter.com/oembed). */
  xOembed?: string
  /** Override base URL for YouTube oEmbed (defaults to https://www.youtube.com/oembed). */
  ytOembed?: string
  /** Override base URL for Spotify oEmbed (defaults to https://open.spotify.com/oembed). */
  spotifyOembed?: string
  /** Override base URL for TikTok oEmbed fallback (defaults to https://www.tiktok.com/oembed). */
  tiktokOembed?: string
  /** Override template for Twitch live preview frame probe. */
  twitchLiveFrame?: (channel: string) => string
}

function parseXPostInfo(u: URL): { user: string; id: string } | null {
  const segs = u.pathname.replace(/\/+$/, '').split('/').filter(Boolean)
  if (segs[0] && segs[1] === 'status' && segs[2] && /^\d+$/.test(segs[2])) {
    return { user: segs[0], id: segs[2] }
  }
  if (segs[0] === 'i' && segs[1] === 'web' && segs[2] === 'status' && segs[3] && /^\d+$/.test(segs[3])) {
    return { user: 'i', id: segs[3] }
  }
  return null
}

function extractTweetTextFromOembedHtml(html: string | undefined): string | undefined {
  if (!html) return undefined
  const match = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(html)
  if (!match) return undefined
  const plain = decodeEntities(
    match[1]!
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ''),
  )
  return plain ? plain.slice(0, 380) : undefined
}

function isYouTubeConsentTitle(title: string | undefined): boolean {
  if (!title) return true
  const low = title.toLowerCase()
  return low === 'youtube' || low.includes('before you continue') || low.includes('avant d’accéder') || low.includes("avant d'accéder")
}

function isGenericXShellTitle(title: string | undefined): boolean {
  if (!title) return true
  const low = title.trim().toLowerCase()
  return low === 'x' || low === 'twitter' || low.startsWith('log in to x') || low.includes('javascript is not available')
}

function isGenericTikTokTitle(title: string | undefined): boolean {
  if (!title) return true
  const low = title.trim().toLowerCase()
  return low === 'tiktok'
    || low.startsWith('tiktok - make your day')
    || low.startsWith('visit tiktok to discover')
    || low.startsWith('watch, follow, and discover')
}

async function readTikTokHtml(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let out = ''
  let bytes = 0
  const marker = '__UNIVERSAL_DATA_FOR_REHYDRATION__'
  try {
    while (bytes < maxBytes) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      bytes += value.byteLength
      out += decoder.decode(value, { stream: true })
      const at = out.indexOf(marker)
      if (at >= 0 && out.indexOf('</script>', at) >= 0) break
    }
    out += decoder.decode()
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  return out
}

function parseTikTokRehydration(html: string): {
  kind: 'post' | 'profile'
  author?: string
  handle?: string
  avatar?: string
  description?: string
  image?: string
  badge?: string
  stats?: string[]
} | null {
  const match = /<script\s+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)
  if (!match?.[1]) return null
  try {
    const data = JSON.parse(match[1]) as {
      __DEFAULT_SCOPE__?: {
        'webapp.video-detail'?: {
          itemInfo?: {
            itemStruct?: {
              desc?: string
              author?: { nickname?: string; uniqueId?: string; avatarMedium?: string; avatarLarger?: string; avatarThumb?: string }
              video?: { cover?: string; originCover?: string; dynamicCover?: string }
              imagePost?: { images?: Array<{ imageURL?: { urlList?: string[] } }> }
              stats?: { diggCount?: number | string; commentCount?: number | string; shareCount?: number | string }
            }
          }
        }
        'webapp.user-detail'?: {
          userInfo?: {
            user?: { nickname?: string; uniqueId?: string; signature?: string; avatarLarger?: string; avatarMedium?: string }
          }
        }
      }
    }
    const scope = data.__DEFAULT_SCOPE__
    const item = scope?.['webapp.video-detail']?.itemInfo?.itemStruct
    if (item && (item.desc || item.author || item.video || item.imagePost)) {
      const photos = (item.imagePost?.images ?? [])
        .map((im) => im.imageURL?.urlList?.find((u) => isSafeHttpUrl(u)))
        .filter((u): u is string => Boolean(u))
      const rawCover = photos[0] ?? item.video?.cover ?? item.video?.originCover ?? item.video?.dynamicCover
      const rawAvatar = item.author?.avatarMedium ?? item.author?.avatarLarger ?? item.author?.avatarThumb
      const stats: string[] = []
      const likes = Number(item.stats?.diggCount ?? 0)
      const comments = Number(item.stats?.commentCount ?? 0)
      if (Number.isFinite(likes) && likes > 0) stats.push(`♥ ${formatCompactCount(likes)}`)
      if (Number.isFinite(comments) && comments > 0) stats.push(`💬 ${formatCompactCount(comments)}`)
      const uniqueId = item.author?.uniqueId?.trim()
      return {
        kind: 'post',
        author: (item.author?.nickname?.trim() || (uniqueId ? `@${uniqueId}` : undefined))?.slice(0, 80),
        handle: uniqueId ? `@${uniqueId}` : undefined,
        avatar: isSafeHttpUrl(rawAvatar) ? rawAvatar : undefined,
        description: item.desc?.trim().slice(0, 380) || undefined,
        image: isSafeHttpUrl(rawCover) ? rawCover : undefined,
        badge: photos.length > 1 ? `${photos.length} PHOTOS` : photos.length === 1 ? 'PHOTO' : 'VIDEO',
        ...(stats.length ? { stats } : {}),
      }
    }
    const user = scope?.['webapp.user-detail']?.userInfo?.user
    if (user && (user.nickname || user.uniqueId)) {
      const rawAvatar = user.avatarLarger ?? user.avatarMedium
      const uniqueId = user.uniqueId?.trim()
      return {
        kind: 'profile',
        author: (user.nickname?.trim() || (uniqueId ? `@${uniqueId}` : undefined))?.slice(0, 80),
        handle: uniqueId ? `@${uniqueId}` : undefined,
        avatar: isSafeHttpUrl(rawAvatar) ? rawAvatar : undefined,
        description: user.signature?.trim().slice(0, 260) || undefined,
      }
    }
  } catch { /* ignore malformed JSON */ }
  return null
}

export function openPreviews(options: PreviewOptions = {}) {
  const allowPrivate = !!options.allowPrivate
  const doFetch = options.fetcher ?? fetch
  const dnsLookup = options.dnsLookup ?? defaultDnsLookup
  const doPinnedFetch = options.pinnedFetch ?? pinnedHttpFetch
  const usePinnedTransport = !options.fetcher || Boolean(options.pinnedFetch)
  const fxApi = (options.fxApi ?? 'https://api.fxtwitter.com').replace(/\/+$/, '')
  const xOembed = options.xOembed ?? 'https://publish.twitter.com/oembed'
  const ytOembed = options.ytOembed ?? 'https://www.youtube.com/oembed'
  const spotifyOembed = options.spotifyOembed ?? 'https://open.spotify.com/oembed'
  const tiktokOembed = options.tiktokOembed ?? 'https://www.tiktok.com/oembed'
  const twitchLiveFrame = options.twitchLiveFrame ?? ((ch: string) => `https://static-cdn.jtvnw.net/previews-ttv/live_user_${ch}-640x360.jpg`)

  const cache = new Map<string, { at: number; ttl: number; body: string }>()
  const inflight = new Map<string, Promise<{ preview: LinkPreview | null; ttl: number }>>()
  const asked = new Map<string, number[]>()

  const headers = (ttlSec: number): Record<string, string> => ({
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': ttlSec > 0 ? `public, max-age=${ttlSec}` : 'no-store',
  })

  async function safeFetch(
    startUrl: string,
    ua: string,
    extraHeaders: Record<string, string> = {},
    initial?: SafeResolvedUrl,
  ): Promise<{ response: Response; finalUrl: string }> {
    let current = startUrl
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const resolved = hop === 0 && initial && current === initial.url.toString()
        ? initial
        : await assertSafeUrl(current, allowPrivate, dnsLookup)
      const reqHeaders: Record<string, string> = {
        'User-Agent': ua,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
        'Accept-Language': 'en-US,en;q=0.9,fr;q=0.8',
        ...extraHeaders,
      }
      const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
      const res = !allowPrivate && usePinnedTransport && resolved.ip && resolved.family
        ? await doPinnedFetch(resolved.url, resolved.ip, resolved.family, reqHeaders, signal)
        : await doFetch(current, {
            method: 'GET',
            redirect: 'manual',
            signal,
            headers: reqHeaders,
          })
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location')
        await res.body?.cancel().catch(() => undefined)
        if (!loc || hop === MAX_REDIRECTS) throw new Error('redirect_limit')
        current = new URL(loc, current).toString()
        continue
      }
      return { response: res, finalUrl: current }
    }
    throw new Error('redirect_limit')
  }

  async function resolveX(href: string, u: URL): Promise<{ preview: LinkPreview | null; ttl: number } | null> {
    const segs = u.pathname.replace(/\/+$/, '').split('/').filter(Boolean)
    const hint = classifyLink(href)
    // Tweet: /<user>/status/<id> or /i/web/status/<id>
    const post = parseXPostInfo(u)
    if (post) {
      try {
        const { response: res } = await safeFetch(`${fxApi}/${encodeURIComponent(post.user)}/status/${post.id}`, BOT_UA, { Accept: 'application/json' })
        if (res.ok) {
          const data = await readJsonBounded<{
            tweet?: {
              text?: string
              created_at?: string
              likes?: number
              retweets?: number
              replies?: number
              author?: { name?: string; screen_name?: string; avatar_url?: string }
              quote?: { text?: string; author?: { name?: string; screen_name?: string } }
              media?: { photos?: { url?: string }[]; videos?: { url?: string; thumbnail_url?: string }[] }
            }
          }>(res)
          const tw = data?.tweet
          if (tw?.author) {
            const photos = [...new Set((tw.media?.photos ?? []).map(p => p?.url)
              .filter((url): url is string => isXMediaUrl(url, 'photo')))].slice(0, 4)
            const videos = tw.media?.videos ?? []
            const clip = videos.find(v => isXMediaUrl(v?.url, 'video'))
            const poster = (clip ?? videos[0])?.thumbnail_url
            const img = photos[0] ?? (isXMediaUrl(poster, 'photo') ? poster : undefined)
            const quoted = tw.quote
            const text = quoted?.text?.trim().slice(0, 380)
            const author = quoted?.author?.name || (quoted?.author?.screen_name ? '@' + quoted.author.screen_name : '')
            const stats: string[] = []
            if (typeof tw.likes === 'number' && tw.likes > 0) stats.push(`♥ ${formatCompactCount(tw.likes)}`)
            if (typeof tw.retweets === 'number' && tw.retweets > 0) stats.push(`↻ ${formatCompactCount(tw.retweets)}`)
            const avatar = tw.author.avatar_url?.replace('_normal.', '_400x400.')
            return {
              ttl: CACHE_TTL_OK,
              preview: {
                url: href,
                domain: 'x.com',
                siteName: 'X',
                brand: 'x',
                layout: 'post',
                author: tw.author.name || `@${tw.author.screen_name ?? post.user}`,
                handle: tw.author.screen_name ? `@${tw.author.screen_name}` : hint.handle,
                avatar: isSafeHttpUrl(avatar) ? avatar : undefined,
                description: tw.text?.trim().slice(0, 380) || undefined,
                image: isSafeHttpUrl(img) ? img : undefined,
                ...(photos.length ? { photos } : {}),
                ...(clip ? { video: clip.url } : {}),
                ...(text && author ? { quote: { author: author.slice(0, 100), text } } : {}),
                badge: videos.length ? 'VIDEO' : photos.length > 1 ? `${photos.length} PHOTOS` : undefined,
                ...(stats.length ? { stats } : {}),
                accent: hint.accent,
              },
            }
          }
        }
      } catch { /* fall through to official X oEmbed */ }
      // Official publish.twitter.com oEmbed fallback (reliable even when FxTwitter is degraded/rate-limited)
      try {
        const canonical = `https://x.com/${encodeURIComponent(post.user)}/status/${post.id}`
        const { response: res } = await safeFetch(`${xOembed}?url=${encodeURIComponent(canonical)}&omit_script=true`, BOT_UA, { Accept: 'application/json' })
        if (res.ok) {
          const data = await readJsonBounded<{ author_name?: string; author_url?: string; html?: string }>(res)
          if (data) {
            const text = extractTweetTextFromOembedHtml(data.html)
            let handle = post.user !== 'i' ? `@${post.user}` : hint.handle
            if (data.author_url) {
              try {
                const au = new URL(data.author_url)
                const hSeg = au.pathname.replace(/^\/+|\/+$/g, '').split('/')[0]
                if (hSeg) handle = `@${hSeg}`
              } catch { /* ignore */ }
            }
            if (data.author_name || text) {
              return {
                ttl: CACHE_TTL_OK,
                preview: {
                  url: href,
                  domain: 'x.com',
                  siteName: 'X',
                  brand: 'x',
                  layout: 'post',
                  author: data.author_name?.trim().slice(0, 120) || handle || 'X',
                  handle,
                  description: text,
                  accent: hint.accent,
                },
              }
            }
          }
        }
      } catch { /* fall through to HTML OG / structured fallback */ }
      return null
    }
    // Profile: /<user>
    if (hint.layout === 'profile' && segs[0]) {
      try {
        const { response: res } = await safeFetch(`${fxApi}/${encodeURIComponent(segs[0])}`, BOT_UA, { Accept: 'application/json' })
        if (res.ok) {
          const data = await readJsonBounded<{
            user?: {
              name?: string
              screen_name?: string
              description?: string
              avatar_url?: string
              banner_url?: string
            }
          }>(res)
          const user = data?.user
          if (user?.screen_name) {
            const avatar = user.avatar_url?.replace('_normal.', '_400x400.')
            return {
              ttl: CACHE_TTL_OK,
              preview: {
                url: href,
                domain: 'x.com',
                siteName: 'X',
                brand: 'x',
                layout: 'profile',
                title: user.name || `@${user.screen_name}`,
                handle: `@${user.screen_name}`,
                description: user.description?.trim().slice(0, 260) || undefined,
                avatar: isSafeHttpUrl(avatar) ? avatar : undefined,
                banner: isSafeHttpUrl(user.banner_url) ? user.banner_url : undefined,
                accent: hint.accent,
              },
            }
          }
        }
      } catch { /* fall through to HTML OG */ }
    }
    return null
  }

  async function resolveYouTube(href: string): Promise<{ preview: LinkPreview | null; ttl: number } | null> {
    const hint = classifyLink(href)
    // Videos / Shorts / Live via fast YouTube oEmbed
    if (hint.videoId) {
      try {
        const canonical = `https://www.youtube.com/watch?v=${hint.videoId}`
        const { response: res } = await safeFetch(`${ytOembed}?url=${encodeURIComponent(canonical)}&format=json`, BOT_UA, { Accept: 'application/json' })
        if (res.ok) {
          const data = await readJsonBounded<{ title?: string; author_name?: string; thumbnail_url?: string }>(res)
          if (data) {
            const image = isSafeHttpUrl(data.thumbnail_url) ? data.thumbnail_url : hint.thumb
            return {
              ttl: CACHE_TTL_OK,
              preview: {
                url: href,
                domain: 'youtube.com',
                siteName: hint.siteName,
                brand: 'youtube',
                layout: 'video',
                title: data.title?.slice(0, 180) || hint.label,
                author: data.author_name?.slice(0, 80),
                image,
                embedUrl: isAllowedEmbedUrl(hint.embedUrl) ? hint.embedUrl : undefined,
                badge: hint.badge,
                aspect: hint.aspect,
                accent: hint.accent,
              },
            }
          }
        }
        // Embed-disabled or transient oEmbed error: fall back to HTML OG metadata when the page stays on this video.
        const fetched = await safeFetch(canonical, BROWSER_UA).catch(() => null)
        if (fetched) {
          if (!fetched.response.ok || classifyLink(fetched.finalUrl).videoId !== hint.videoId) {
            await fetched.response.body?.cancel().catch(() => undefined)
          } else {
            const html = await readHtmlPrefix(fetched.response, HTML_MAX_BYTES_LARGE, true)
            const meta = parseHtmlMeta(html, fetched.finalUrl)
            const title = meta.title?.replace(/\s*-\s*YouTube$/i, '').trim()
            if ((title && !isYouTubeConsentTitle(title)) || meta.image) {
              return {
                ttl: CACHE_TTL_OK,
                preview: {
                  url: href,
                  domain: 'youtube.com',
                  siteName: hint.siteName,
                  brand: 'youtube',
                  layout: 'video',
                  title: (!isYouTubeConsentTitle(title) ? title! : hint.label).slice(0, 180),
                  image: isSafeHttpUrl(meta.image) ? meta.image : hint.thumb,
                  embedUrl: res.status === 401 || res.status === 403 ? undefined : (isAllowedEmbedUrl(hint.embedUrl) ? hint.embedUrl : undefined),
                  badge: hint.badge,
                  aspect: hint.aspect,
                  accent: hint.accent,
                },
              }
            }
          }
        }
      } catch { /* fall through to deterministic YouTube thumbnail fallback */ }
      // Never return an empty/consent card for a valid YouTube video ID: i.ytimg.com thumbnail is deterministic.
      return {
        ttl: CACHE_TTL_MISS,
        preview: {
          url: href,
          domain: 'youtube.com',
          siteName: hint.siteName,
          brand: 'youtube',
          layout: 'video',
          title: hint.label,
          image: hint.thumb,
          embedUrl: isAllowedEmbedUrl(hint.embedUrl) ? hint.embedUrl : undefined,
          badge: hint.badge,
          aspect: hint.aspect,
          accent: hint.accent,
        },
      }
    }
    // Channels & handles: YouTube places og:title / og:image late in the document (~915 KB)
    try {
      const { response, finalUrl } = await safeFetch(href, BROWSER_UA)
      if (!response.ok) return null
      const html = await readHtmlPrefix(response, HTML_MAX_BYTES_LARGE, true)
      const meta = parseHtmlMeta(html, finalUrl)
      if (!meta.title && !meta.image) return null
      const cleanDesc = meta.description && !BOILERPLATE_DESC.has(meta.description.toLowerCase()) ? meta.description : undefined
      const pathSegs = new URL(href).pathname.replace(/\/+$/, '').split('/').filter(Boolean)
      const tab = pathSegs[0]?.startsWith('@') ? pathSegs[1]?.toLowerCase() : undefined
      const tabBadge = tab === 'videos' ? 'VIDEOS' : tab === 'shorts' ? 'SHORTS' : tab === 'streams' ? 'LIVE' : tab === 'playlists' ? 'PLAYLISTS' : undefined
      return {
        ttl: CACHE_TTL_OK,
        preview: {
          url: href,
          finalUrl,
          domain: 'youtube.com',
          siteName: 'YouTube',
          brand: 'youtube',
          layout: 'profile',
          title: meta.title?.replace(/\s*-\s*YouTube$/i, '').trim() || hint.label,
          handle: hint.handle,
          description: cleanDesc,
          avatar: meta.image,
          ...(tabBadge ? { badge: tabBadge } : {}),
          accent: hint.accent,
        },
      }
    } catch {
      return null
    }
  }

  async function resolveTwitch(href: string): Promise<{ preview: LinkPreview | null; ttl: number } | null> {
    const hint = classifyLink(href)
    if (!hint.channel || hint.layout !== 'profile') return null
    const channelUrl = `https://www.twitch.tv/${encodeURIComponent(hint.channel)}`
    const frameUrl = twitchLiveFrame(hint.channel)
    const [pageRes, liveRes] = await Promise.all([
      safeFetch(channelUrl, BOT_UA).catch(() => null),
      doFetch(frameUrl, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2500) }).catch(() => null),
    ])
    let meta: HtmlMeta = {}
    if (pageRes && pageRes.response.ok) {
      const html = await readHtmlPrefix(pageRes.response, HTML_MAX_BYTES, false)
      meta = parseHtmlMeta(html, pageRes.finalUrl)
    }
    const ogSaysLive = /-\s*Live on Twitch$/i.test(meta.title ?? '')
    const frameLive = liveRes?.status === 200
    const isLive = frameLive || ogSaysLive
    const cleanTitle = (meta.title ?? '')
      .replace(/\s*-\s*Live on Twitch$/i, '')
      .replace(/\s*-\s*Twitch$/i, '')
      .trim()
    const isGeneric = !cleanTitle || cleanTitle.toLowerCase() === 'twitch'
    const cleanDesc = meta.description && !BOILERPLATE_DESC.has(meta.description.toLowerCase()) ? meta.description : undefined
    const avatar = meta.image && !meta.image.includes('twitch_logo') ? meta.image : undefined

    if (isGeneric && !avatar && !isLive) return null
    return {
      ttl: isLive ? CACHE_TTL_LIVE : CACHE_TTL_OK,
      preview: {
        url: href,
        domain: 'twitch.tv',
        siteName: 'Twitch',
        brand: 'twitch',
        layout: isLive ? 'video' : 'profile',
        title: isGeneric ? hint.label : cleanTitle,
        handle: `twitch.tv/${hint.channel}`,
        description: cleanDesc,
        avatar,
        ...(isLive && frameLive ? { image: `${frameUrl}?t=${Math.floor(Date.now() / 60_000)}` } : {}),
        live: isLive,
        badge: isLive ? 'LIVE' : undefined,
        accent: hint.accent,
      },
    }
  }

  async function resolveSpotify(href: string): Promise<{ preview: LinkPreview | null; ttl: number } | null> {
    const hint = classifyLink(href)
    try {
      const { response: res } = await safeFetch(`${spotifyOembed}?url=${encodeURIComponent(href)}`, BOT_UA, { Accept: 'application/json' })
      if (!res.ok) return null
      const data = await readJsonBounded<{ title?: string; thumbnail_url?: string }>(res)
      if (!data) return null
      return {
        ttl: CACHE_TTL_OK,
        preview: {
          url: href,
          domain: 'open.spotify.com',
          siteName: 'Spotify',
          brand: 'spotify',
          layout: 'audio',
          title: data.title?.slice(0, 180) || hint.label,
          image: isSafeHttpUrl(data.thumbnail_url) ? data.thumbnail_url : undefined,
          embedUrl: isAllowedEmbedUrl(hint.embedUrl) ? hint.embedUrl : undefined,
          accent: hint.accent,
        },
      }
    } catch {
      return null
    }
  }

  async function resolveGeneric(href: string, initial?: SafeResolvedUrl): Promise<{ preview: LinkPreview | null; ttl: number }> {
    const hint = classifyLink(href)
    let fetched = await safeFetch(href, BOT_UA, {}, initial).catch(() => null)
    // Retry once with standard browser UA when a site blocks bots with 403/406/503
    if (fetched && (fetched.response.status === 403 || fetched.response.status === 406 || fetched.response.status === 503)) {
      await fetched.response.body?.cancel().catch(() => undefined)
      fetched = await safeFetch(href, BROWSER_UA, {}, initial).catch(() => null)
    }
    if (!fetched || !fetched.response.ok) return { preview: null, ttl: CACHE_TTL_MISS }
    const { response, finalUrl } = fetched
    const ct = (response.headers.get('content-type') ?? '').toLowerCase()
    if (ct.startsWith('image/') && !ct.includes('svg')) {
      await response.body?.cancel().catch(() => undefined)
      return {
        ttl: CACHE_TTL_OK,
        preview: {
          url: href,
          finalUrl,
          domain: hint.domain,
          siteName: hint.siteName,
          brand: hint.brand,
          layout: 'image',
          image: finalUrl,
          title: hint.label,
        },
      }
    }
    if (!ct.includes('text/html') && !ct.includes('application/xhtml+xml')) {
      await response.body?.cancel().catch(() => undefined)
      return { preview: null, ttl: CACHE_TTL_MISS }
    }
    const html = await readHtmlPrefix(response, HTML_MAX_BYTES, false)
    const meta = parseHtmlMeta(html, finalUrl)
    if (!meta.title && !meta.description && !meta.image) return { preview: null, ttl: CACHE_TTL_MISS }

    const cleanDesc = meta.description && !BOILERPLATE_DESC.has(meta.description.toLowerCase()) ? meta.description : undefined
    let cleanTitle = meta.title || hint.label
    let finalDesc = cleanDesc
    if (hint.brand === 'github' && cleanTitle.startsWith('GitHub - ')) {
      cleanTitle = cleanTitle.slice('GitHub - '.length)
      const colon = cleanTitle.indexOf(': ')
      if (colon > 0 && finalDesc && finalDesc.toLowerCase().startsWith(cleanTitle.slice(colon + 2, colon + 26).toLowerCase())) {
        cleanTitle = cleanTitle.slice(0, colon)
      }
      if (finalDesc && finalDesc.endsWith(` - ${cleanTitle}`)) {
        finalDesc = finalDesc.slice(0, -(` - ${cleanTitle}`).length)
      }
    }
    if (hint.brand === 'x') {
      cleanTitle = cleanTitle.replace(/\s*\(@[A-Za-z0-9_]+\)\s*(?:on X|\/\s*X)$/i, '').replace(/\s*(?:on X|\/\s*X)$/i, '').trim() || cleanTitle
      // Avoid returning an empty "X" JS-wall shell when X blocks generic HTML scraping.
      if (isGenericXShellTitle(cleanTitle) && !finalDesc && !meta.image) {
        return {
          ttl: CACHE_TTL_MISS,
          preview: {
            url: href,
            domain: 'x.com',
            siteName: 'X',
            brand: 'x',
            layout: hint.layout,
            ...(hint.layout === 'post'
              ? { author: hint.handle || hint.label, handle: hint.handle }
              : { title: hint.handle || hint.label, handle: hint.handle }),
            accent: hint.accent,
          },
        }
      }
    }
    const isProfile = meta.type === 'profile' || hint.layout === 'profile'
    const isWide = meta.card === 'summary_large_image'
      || (meta.imageWidth && meta.imageHeight ? meta.imageWidth >= 400 && meta.imageWidth / meta.imageHeight >= 1.2 : false)
      || (hint.layout === 'hero' && !!meta.image)
    const layout = isProfile ? 'profile' : isWide && meta.image ? 'hero' : 'compact'

    return {
      ttl: CACHE_TTL_OK,
      preview: {
        url: href,
        finalUrl,
        domain: hint.domain,
        siteName: meta.siteName || hint.siteName,
        brand: hint.brand,
        layout,
        title: cleanTitle,
        description: finalDesc,
        ...(isProfile ? { avatar: meta.image, handle: hint.handle } : { image: meta.image }),
        favicon: meta.favicon,
        accent: hint.accent || meta.themeColor,
      },
    }
  }

  async function resolveTikTok(href: string, initial: SafeResolvedUrl): Promise<{ preview: LinkPreview | null; ttl: number } | null> {
    let finalUrl = href
    let html = ''
    try {
      const fetched = await safeFetch(href, BROWSER_UA, {}, initial)
      finalUrl = fetched.finalUrl
      if (fetched.response.ok) {
        const ct = (fetched.response.headers.get('content-type') ?? '').toLowerCase()
        if (ct.includes('text/html') || ct.includes('application/xhtml') || !ct) {
          html = await readTikTokHtml(fetched.response, HTML_MAX_BYTES_LARGE)
        } else {
          await fetched.response.body?.cancel().catch(() => undefined)
        }
      } else {
        await fetched.response.body?.cancel().catch(() => undefined)
      }
    } catch { /* fall through to oEmbed */ }

    const hint = classifyLink(finalUrl)
    const parsed = html ? parseTikTokRehydration(html) : null
    if (parsed) {
      if (parsed.kind === 'profile') {
        return {
          ttl: CACHE_TTL_OK,
          preview: {
            url: href,
            finalUrl,
            domain: 'tiktok.com',
            siteName: 'TikTok',
            brand: 'tiktok',
            layout: 'profile',
            title: parsed.author || parsed.handle || hint.label,
            handle: parsed.handle || hint.handle,
            description: parsed.description,
            avatar: parsed.avatar,
            accent: hint.accent,
          },
        }
      }
      return {
        ttl: CACHE_TTL_OK,
        preview: {
          url: href,
          finalUrl,
          domain: 'tiktok.com',
          siteName: 'TikTok',
          brand: 'tiktok',
          layout: 'post',
          author: parsed.author || parsed.handle || hint.label,
          handle: parsed.handle || hint.handle,
          avatar: parsed.avatar,
          description: parsed.description,
          image: parsed.image,
          badge: parsed.badge || 'VIDEO',
          ...(parsed.stats?.length ? { stats: parsed.stats } : {}),
          accent: hint.accent,
        },
      }
    }

    // Fallback 1: official TikTok oEmbed endpoint
    try {
      const { response: res } = await safeFetch(`${tiktokOembed}?url=${encodeURIComponent(finalUrl)}`, BOT_UA, { Accept: 'application/json' })
      if (res.ok) {
        const data = await readJsonBounded<{ title?: string; author_name?: string; author_url?: string; thumbnail_url?: string }>(res)
        if (data && (data.title || data.author_name || data.thumbnail_url)) {
          let handle = hint.handle
          if (!handle && data.author_url) {
            try {
              const seg = new URL(data.author_url).pathname.replace(/^\/+|\/+$/g, '').split('/')[0]
              if (seg?.startsWith('@')) handle = seg
            } catch { /* ignore */ }
          }
          const cleanTitle = !isGenericTikTokTitle(data.title) ? data.title?.trim().slice(0, 380) : undefined
          if (cleanTitle || data.author_name || isSafeHttpUrl(data.thumbnail_url)) {
            return {
              ttl: CACHE_TTL_OK,
              preview: {
                url: href,
                finalUrl,
                domain: 'tiktok.com',
                siteName: 'TikTok',
                brand: 'tiktok',
                layout: 'post',
                author: data.author_name?.trim().slice(0, 80) || handle || 'TikTok',
                handle,
                description: cleanTitle,
                image: isSafeHttpUrl(data.thumbnail_url) ? data.thumbnail_url : undefined,
                badge: 'VIDEO',
                accent: hint.accent,
              },
            }
          }
        }
      }
    } catch { /* fall through to OG meta */ }

    // Fallback 2: non-boilerplate OpenGraph tags from fetched HTML
    if (html) {
      const meta = parseHtmlMeta(html, finalUrl)
      const cleanTitle = !isGenericTikTokTitle(meta.title) ? meta.title : undefined
      const cleanDesc = !isGenericTikTokTitle(meta.description) ? meta.description : undefined
      if (cleanTitle || cleanDesc) {
        return {
          ttl: CACHE_TTL_OK,
          preview: {
            url: href,
            finalUrl,
            domain: 'tiktok.com',
            siteName: 'TikTok',
            brand: 'tiktok',
            layout: 'post',
            author: hint.handle || 'TikTok',
            handle: hint.handle,
            title: cleanTitle,
            description: cleanDesc,
            image: isSafeHttpUrl(meta.image) && !meta.image.includes('tiktok-logo/poster-square') ? meta.image : undefined,
            badge: 'VIDEO',
            accent: hint.accent,
          },
        }
      }
    }
    return {
      ttl: CACHE_TTL_MISS,
      preview: {
        url: href,
        finalUrl,
        domain: 'tiktok.com',
        siteName: 'TikTok',
        brand: 'tiktok',
        layout: hint.layout,
        ...(hint.layout === 'profile'
          ? { title: hint.handle || 'TikTok', handle: hint.handle }
          : { author: hint.handle || 'TikTok', handle: hint.handle, badge: 'VIDEO' }),
        accent: hint.accent,
      },
    }
  }

  async function resolve(href: string): Promise<{ preview: LinkPreview | null; ttl: number }> {
    let initial: SafeResolvedUrl
    try {
      initial = await assertSafeUrl(href, allowPrivate, dnsLookup)
    } catch {
      return { preview: null, ttl: CACHE_TTL_MISS }
    }
    const u = initial.url
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    if (host === 'x.com' || host === 'twitter.com' || host === 'mobile.x.com' || host === 'mobile.twitter.com' || host === 'fxtwitter.com' || host === 'vxtwitter.com') {
      const hit = await resolveX(href, u)
      if (hit) return hit
    } else if (host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const hit = await resolveYouTube(href)
      if (hit) return hit
    } else if (host === 'twitch.tv' || host === 'm.twitch.tv') {
      const hit = await resolveTwitch(href)
      if (hit) return hit
    } else if (host === 'open.spotify.com') {
      const hit = await resolveSpotify(href)
      if (hit) return hit
    } else if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
      const hit = await resolveTikTok(href, initial)
      if (hit) return hit
    }
    return resolveGeneric(href, initial)
  }

  return {
    /** Test helper to resolve a URL directly without HTTP wrapping. */
    resolve,

    async handle(url: URL, from: string): Promise<Response> {
      const now = Date.now()
      const recent = (asked.get(from) ?? []).filter((at) => now - at < 60_000)
      if (recent.length >= PER_MINUTE) return new Response(JSON.stringify({ preview: null }), { status: 429, headers: headers(0) })
      asked.set(from, [...recent, now])
      if (asked.size > 10_000) {
        for (const [k, times] of asked) if (times.every((at) => now - at >= 60_000)) asked.delete(k)
      }

      const raw = (url.searchParams.get('url') ?? '').trim()
      if (!raw || raw.length > 2048 || !isSafeHttpUrl(raw)) {
        return new Response(JSON.stringify({ preview: null }), { status: 400, headers: headers(0) })
      }
      // Normalize URL string for cache key
      const key = new URL(raw).toString()
      const cached = cache.get(key)
      if (cached && now - cached.at < cached.ttl) {
        return new Response(cached.body, { status: 200, headers: headers(Math.max(30, Math.floor((cached.ttl - (now - cached.at)) / 1000))) })
      }

      let job = inflight.get(key)
      if (!job) {
        job = resolve(key).finally(() => inflight.delete(key))
        inflight.set(key, job)
      }
      const { preview, ttl } = await job
      const body = JSON.stringify({ preview })
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!)
      cache.set(key, { at: Date.now(), ttl, body })
      return new Response(body, { status: 200, headers: headers(preview ? Math.floor(ttl / 1000) : 60) })
    },
  }
}
