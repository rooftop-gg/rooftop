import {
  MEDIA_HMAC_RE,
  MEDIA_KEY_RE,
  MEDIA_MAX_TTL_SEC,
  mediaCanonicalPayload,
  parseSingleByteRange,
  sanitizeDownloadFilename,
} from '../shared/media-sign'
import { downloadDisposition, isAudioType, isVideoType } from '../shared/protocol'

export interface R2HttpMetadataLike {
  contentType?: string
  contentDisposition?: string
  cacheControl?: string
}

export interface R2ObjectLike {
  key: string
  size: number
  etag: string
  httpEtag?: string
  uploaded?: Date
  httpMetadata?: R2HttpMetadataLike
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream<Uint8Array> | null
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectLike | null>
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<R2ObjectBodyLike | null>
}

export interface MediaEnv {
  MEDIA: R2BucketLike
  SIGNING_KEY: string
  SIGNING_KEY_PREV?: string
}

export interface WorkerExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void
}

const SANDBOX_CSP = "default-src 'none'; sandbox"
// Browsers render top-level inline video/audio in a synthetic <video>/<audio> document whose <source>
// is governed by `media-src`. Paired with `Access-Control-Allow-Origin: *` and `nosniff`, allowing
// `media-src 'self'` keeps full `sandbox` isolation (opaque origin, zero scripts) while letting direct
// opens (such as the desktop app's external-player fallback) load and play the file.
const INLINE_MEDIA_CSP = "default-src 'none'; media-src 'self'; sandbox"

function mediaCsp(contentType: string, inline: boolean): string {
  if (!inline) return SANDBOX_CSP
  const mime = contentType.split(';')[0]!.trim().toLowerCase()
  return isVideoType(mime) || isAudioType(mime) ? INLINE_MEDIA_CSP : SANDBOX_CSP
}

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': SANDBOX_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'cross-origin',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'ETag, Content-Length, Content-Range, Accept-Ranges, Content-Disposition',
}

const encoder = new TextEncoder()
const keyCache = new Map<string, Promise<CryptoKey>>()

function importHmacKey(secret: string): Promise<CryptoKey> {
  const existing = keyCache.get(secret)
  if (existing) return existing
  if (keyCache.size >= 4) keyCache.clear()
  const promise = crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  )
  keyCache.set(secret, promise)
  return promise
}

function decodeBase64Url(input: string): Uint8Array | null {
  if (!MEDIA_HMAC_RE.test(input)) return null
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='
  try {
    const bin = atob(padded)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
    return out.length === 32 ? out : null
  } catch {
    return null
  }
}

async function verifySignature(payload: string, hm: string, env: MediaEnv): Promise<boolean> {
  const sig = decodeBase64Url(hm)
  if (!sig) return false
  const secrets = [env.SIGNING_KEY?.trim(), env.SIGNING_KEY_PREV?.trim()].filter((s): s is string => !!s)
  if (!secrets.length) return false
  const data = encoder.encode(payload)
  for (const secret of secrets) {
    try {
      const cryptoKey = await importHmacKey(secret)
      const sigBuf = new Uint8Array(sig)
      if (await crypto.subtle.verify('HMAC', cryptoKey, sigBuf, data)) return true
    } catch {
      // Try fallback key if configured.
    }
  }
  return false
}

function formatEtag(obj: R2ObjectLike): string {
  if (obj.httpEtag) return obj.httpEtag
  const raw = obj.etag.replace(/^"+|"+$/g, '')
  return `"${raw}"`
}

function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false
  const target = etag.replace(/^W\//i, '').trim()
  for (const part of ifNoneMatch.split(',')) {
    const clean = part.trim()
    if (clean === '*' || clean.replace(/^W\//i, '') === target) return true
  }
  return false
}

function fail(status: number, body: string, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'Cache-Control': 'no-store',
      'Content-Type': 'text/plain; charset=utf-8',
      ...extra,
    },
  })
}

const ACTIVE_WEB_MIME = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml)/i

function buildMediaHeaders(
  obj: R2ObjectLike,
  key: string,
  dl: boolean,
  fn: string,
  remainingSec: number,
  extra: Record<string, string> = {},
): Headers {
  const rawType = obj.httpMetadata?.contentType || 'application/octet-stream'
  const unsafeActive = ACTIVE_WEB_MIME.test(rawType)
  const contentType = unsafeActive ? 'application/octet-stream' : rawType
  const isHome = key.startsWith('home/')
  let cacheControl: string
  if (dl || unsafeActive) {
    cacheControl = 'no-store'
  } else if (isHome) {
    // Private DM / home media stays out of shared Cloudflare edge cache; browser may cache briefly.
    cacheControl = `private, max-age=${Math.max(1, Math.min(remainingSec, 600))}`
  } else {
    cacheControl = `public, max-age=${Math.max(1, Math.min(remainingSec, 3600))}, immutable`
  }

  let disposition: string
  if (dl || unsafeActive) {
    const ext = key.slice(key.lastIndexOf('.'))
    const cleanName = sanitizeDownloadFilename(fn) || `file${ext}`
    disposition = downloadDisposition(cleanName, contentType, 'attachment')
  } else {
    disposition = obj.httpMetadata?.contentDisposition || downloadDisposition('', contentType, 'inline')
  }

  const isInline = !dl && !unsafeActive && !disposition.trim().toLowerCase().startsWith('attachment')
  const headers = new Headers({
    ...SECURITY_HEADERS,
    'Content-Security-Policy': mediaCsp(contentType, isInline),
    'Content-Type': contentType,
    'Content-Disposition': disposition,
    'Cache-Control': cacheControl,
    'Accept-Ranges': 'bytes',
    ETag: formatEtag(obj),
    ...extra,
  })
  if (obj.uploaded) headers.set('Last-Modified', obj.uploaded.toUTCString())
  return headers
}

interface EdgeCacheLike {
  match(request: Request): Promise<Response | undefined>
  put(request: Request, response: ReturnType<Response['clone']>): Promise<void>
}

function getEdgeCache(): EdgeCacheLike | null {
  const globalCaches = (globalThis as { caches?: { default?: EdgeCacheLike } }).caches
  return globalCaches?.default ?? null
}

export async function handleMediaRequest(
  request: Request,
  env: MediaEnv,
  ctx?: WorkerExecutionContextLike,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, If-None-Match',
        'Access-Control-Max-Age': '86400',
      },
    })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return fail(405, 'Method not allowed', { Allow: 'GET, HEAD, OPTIONS' })
  }

  const url = new URL(request.url)
  let key: string
  try {
    key = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
  } catch {
    return fail(400, 'Bad request')
  }
  if (!MEDIA_KEY_RE.test(key)) {
    return fail(404, 'Not found')
  }

  // Fail closed if signing key is missing.
  if (!env.SIGNING_KEY?.trim()) {
    return fail(503, 'Media signing unavailable')
  }

  const rawEx = url.searchParams.get('ex') ?? ''
  const rawHm = url.searchParams.get('hm') ?? ''
  const rawDl = url.searchParams.get('dl')
  const rawFn = url.searchParams.get('fn')

  if (!/^\d{1,12}$/.test(rawEx) || !rawHm) {
    return fail(403, 'Forbidden')
  }
  if (rawDl !== null && rawDl !== '1') {
    return fail(403, 'Forbidden')
  }
  const dl = rawDl === '1'
  if (!dl && rawFn !== null) {
    return fail(403, 'Forbidden')
  }
  const fn = dl ? (rawFn ?? '') : ''

  const ex = Number(rawEx)
  if (!Number.isSafeInteger(ex) || ex < nowSec || ex > nowSec + MEDIA_MAX_TTL_SEC) {
    return fail(403, 'Link expired')
  }

  const payload = mediaCanonicalPayload(key, ex, dl, fn)
  if (!(await verifySignature(payload, rawHm, env))) {
    return fail(403, 'Forbidden')
  }

  const remainingSec = Math.max(1, ex - nowSec)
  const isHome = key.startsWith('home/')
  const rangeHeader = request.method === 'GET' ? request.headers.get('range') : null
  const ifNoneMatch = request.headers.get('if-none-match')

  if (request.method === 'HEAD') {
    const head = await env.MEDIA.head(key)
    if (!head) return fail(404, 'Not found')
    const etag = formatEtag(head)
    const headers = buildMediaHeaders(head, key, dl, fn, remainingSec, {
      'Content-Length': String(head.size),
    })
    if (etagMatches(ifNoneMatch, etag)) {
      headers.delete('Content-Length')
      return new Response(null, { status: 304, headers })
    }
    return new Response(null, { status: 200, headers })
  }

  // Edge RAM cache lookup for public room media inline GETs (signature & expiry already verified above).
  const edgeCache = !dl && !isHome && !rangeHeader ? getEdgeCache() : null
  const cacheKey = edgeCache ? new Request(url.toString(), { method: 'GET' }) : null
  if (edgeCache && cacheKey) {
    const cached = await edgeCache.match(cacheKey).catch(() => undefined)
    if (cached) {
      const cachedType = cached.headers.get('content-type') ?? ''
      const cachedDisp = (cached.headers.get('content-disposition') ?? '').trim().toLowerCase()
      const expectedCsp = mediaCsp(cachedType, !dl && !cachedDisp.startsWith('attachment'))
      const cachedEtag = cached.headers.get('etag')
      if (cachedEtag && etagMatches(ifNoneMatch, cachedEtag)) {
        void cached.body?.cancel().catch(() => {})
        const headers = new Headers(cached.headers)
        headers.set('Content-Security-Policy', expectedCsp)
        headers.delete('Content-Length')
        return new Response(null, { status: 304, headers })
      }
      if (cached.headers.get('content-security-policy') !== expectedCsp) {
        const headers = new Headers(cached.headers)
        headers.set('Content-Security-Policy', expectedCsp)
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers })
      }
      return cached
    }
  }

  // Strict single byte-range GET support for video/audio seeking and resumable downloads.
  if (rangeHeader) {
    const head = await env.MEDIA.head(key)
    if (!head) return fail(404, 'Not found')
    const parsed = parseSingleByteRange(rangeHeader, head.size)
    if (parsed.kind === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Range': `bytes */${head.size}`,
          'Cache-Control': 'no-store',
        },
      })
    }
    if (parsed.kind === 'ok') {
      const length = parsed.end - parsed.start + 1
      const ranged = await env.MEDIA.get(key, { range: { offset: parsed.start, length } })
      if (!ranged) return fail(404, 'Not found')
      const headers = buildMediaHeaders(ranged, key, dl, fn, remainingSec, {
        'Content-Range': `bytes ${parsed.start}-${parsed.end}/${head.size}`,
        'Content-Length': String(length),
      })
      return new Response(ranged.body, { status: 206, headers })
    }
    // Invalid / multi-range Range header: ignore per RFC 9110 §14.2 and return full 200.
  }

  const obj = await env.MEDIA.get(key)
  if (!obj) return fail(404, 'Not found')
  const etag = formatEtag(obj)
  if (etagMatches(ifNoneMatch, etag)) {
    void obj.body?.cancel().catch(() => {})
    const headers = buildMediaHeaders(obj, key, dl, fn, remainingSec)
    return new Response(null, { status: 304, headers })
  }

  const headers = buildMediaHeaders(obj, key, dl, fn, remainingSec, {
    'Content-Length': String(obj.size),
  })
  const response = new Response(obj.body, { status: 200, headers })
  if (edgeCache && cacheKey && ctx) {
    ctx.waitUntil(edgeCache.put(cacheKey, response.clone()).catch(() => {}))
  }
  return response
}

export default {
  fetch(request: Request, env: MediaEnv, ctx?: WorkerExecutionContextLike): Promise<Response> {
    return handleMediaRequest(request, env, ctx)
  },
}
