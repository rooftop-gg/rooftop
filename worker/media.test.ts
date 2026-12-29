import { describe, expect, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import { mediaCanonicalPayload, parseSingleByteRange, quantizeExpiry } from '../shared/media-sign'
import { handleMediaRequest, type MediaEnv, type R2BucketLike, type R2ObjectBodyLike, type R2ObjectLike } from './media'

function makeMemoryR2(entries: Record<string, { bytes: Uint8Array; contentType: string; contentDisposition?: string; etag?: string }>): R2BucketLike {
  const uploaded = new Date('2026-12-12T16:00:00Z')
  const meta = (key: string): R2ObjectLike | null => {
    const item = entries[key]
    if (!item) return null
    const etag = item.etag ?? 'abc123'
    return {
      key,
      size: item.bytes.byteLength,
      etag,
      httpEtag: `"${etag}"`,
      uploaded,
      httpMetadata: {
        contentType: item.contentType,
        ...(item.contentDisposition ? { contentDisposition: item.contentDisposition } : {}),
      },
    }
  }
  return {
    async head(key) {
      return meta(key)
    },
    async get(key, options): Promise<R2ObjectBodyLike | null> {
      const m = meta(key)
      const item = entries[key]
      if (!m || !item) return null
      const slice = options?.range
        ? item.bytes.subarray(options.range.offset, options.range.offset + options.range.length)
        : item.bytes
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(slice)
          controller.close()
        },
      })
      return { ...m, body }
    },
  }
}

function signUrl(secret: string, key: string, ex: number, opts: { dl?: boolean; fn?: string } = {}): string {
  const dl = !!opts.dl
  const fn = dl ? (opts.fn ?? '') : ''
  const hm = createHmac('sha256', secret).update(mediaCanonicalPayload(key, ex, dl, fn)).digest('base64url')
  const params = new URLSearchParams({ ex: String(ex) })
  if (dl) {
    params.set('dl', '1')
    if (fn) params.set('fn', fn)
  }
  params.set('hm', hm)
  return `https://media.rooftop.gg/${key}?${params.toString()}`
}

describe('media.rooftop.gg Edge Worker', () => {
  const SECRET = 'super-secret-signing-key-32bytes-minimum'
  const OLD_SECRET = 'previous-rotated-signing-key-32bytes'
  const NOW = 1_797_110_000
  const HOME_KEY = `home/${'a'.repeat(32)}.wav`
  const PLACE_KEY = `places/ayk-s-server/${'b'.repeat(32)}.mp4`
  const IMG_KEY = `places/ayk-s-server/${'c'.repeat(32)}.png`
  const HTML_KEY = `places/ayk-s-server/${'d'.repeat(32)}.html`
  const WAV_BYTES = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 5, 6])
  const MP4_BYTES = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80])
  const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

  const env: MediaEnv = {
    MEDIA: makeMemoryR2({
      [HOME_KEY]: { bytes: WAV_BYTES, contentType: 'audio/wav', contentDisposition: 'inline; filename="clip.wav"', etag: 'etag-wav' },
      [PLACE_KEY]: { bytes: MP4_BYTES, contentType: 'video/mp4', contentDisposition: 'inline; filename="demo.mp4"', etag: 'etag-mp4' },
      [IMG_KEY]: { bytes: PNG_BYTES, contentType: 'image/png', contentDisposition: 'inline; filename="pic.png"', etag: 'etag-png' },
      [HTML_KEY]: { bytes: new TextEncoder().encode('<script>alert(1)</script>'), contentType: 'text/html', etag: 'etag-html' },
    }),
    SIGNING_KEY: SECRET,
    SIGNING_KEY_PREV: OLD_SECRET,
  }

  test('rejects unsigned, expired, far-future, tampered, and non-allowlisted requests', async () => {
    const validEx = NOW + 3600
    // Unsigned request -> 403
    expect((await handleMediaRequest(new Request(`https://media.rooftop.gg/${HOME_KEY}`), env, undefined, NOW)).status).toBe(403)
    // Expired -> 403
    expect((await handleMediaRequest(new Request(signUrl(SECRET, HOME_KEY, NOW - 1)), env, undefined, NOW)).status).toBe(403)
    // Far future (> 7 days) -> 403
    expect((await handleMediaRequest(new Request(signUrl(SECRET, HOME_KEY, NOW + 8 * 86_400)), env, undefined, NOW)).status).toBe(403)
    // Tampered filename on forced download -> 403
    const dlSigned = signUrl(SECRET, HOME_KEY, validEx, { dl: true, fn: 'clip.wav' })
    const tamperedFn = dlSigned.replace('clip.wav', 'evil.exe')
    expect((await handleMediaRequest(new Request(tamperedFn), env, undefined, NOW)).status).toBe(403)
    // Tampered key -> 403
    const swappedKey = signUrl(SECRET, HOME_KEY, validEx).replace(HOME_KEY, PLACE_KEY)
    expect((await handleMediaRequest(new Request(swappedKey), env, undefined, NOW)).status).toBe(403)
    // Unexpected fn without dl=1 -> 403
    const strayFn = `${signUrl(SECRET, HOME_KEY, validEx)}&fn=x.wav`
    expect((await handleMediaRequest(new Request(strayFn), env, undefined, NOW)).status).toBe(403)
    // Bucket listing / traversal -> 404
    expect((await handleMediaRequest(new Request('https://media.rooftop.gg/'), env, undefined, NOW)).status).toBe(404)
    expect((await handleMediaRequest(new Request('https://media.rooftop.gg/../secret.txt'), env, undefined, NOW)).status).toBe(404)
    // Non-GET/HEAD -> 405
    expect((await handleMediaRequest(new Request(signUrl(SECRET, HOME_KEY, validEx), { method: 'POST' }), env, undefined, NOW)).status).toBe(405)
    // Missing signing key fails closed -> 503
    expect((await handleMediaRequest(new Request(signUrl(SECRET, HOME_KEY, validEx)), { MEDIA: env.MEDIA, SIGNING_KEY: '' }, undefined, NOW)).status).toBe(503)
  })

  test('serves inline home/ as private cache and places/ as public cache with sandbox CSP', async () => {
    const ex = NOW + 3600
    const homeRes = await handleMediaRequest(new Request(signUrl(SECRET, HOME_KEY, ex)), env, undefined, NOW)
    expect(homeRes.status).toBe(200)
    expect(homeRes.headers.get('content-type')).toBe('audio/wav')
    expect(homeRes.headers.get('cache-control')).toBe('private, max-age=600')
    expect(homeRes.headers.get('content-security-policy')).toBe("default-src 'none'; media-src 'self'; sandbox")
    expect(homeRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(homeRes.headers.get('access-control-allow-origin')).toBe('*')
    expect(new Uint8Array(await homeRes.arrayBuffer())).toEqual(WAV_BYTES)

    const placeRes = await handleMediaRequest(new Request(signUrl(SECRET, PLACE_KEY, ex)), env, undefined, NOW)
    expect(placeRes.status).toBe(200)
    expect(placeRes.headers.get('cache-control')).toBe('public, max-age=3600, immutable')
    expect(placeRes.headers.get('content-security-policy')).toBe("default-src 'none'; media-src 'self'; sandbox")
    expect(new Uint8Array(await placeRes.arrayBuffer())).toEqual(MP4_BYTES)

    const imgRes = await handleMediaRequest(new Request(signUrl(SECRET, IMG_KEY, ex)), env, undefined, NOW)
    expect(imgRes.status).toBe(200)
    expect(imgRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")

    const htmlRes = await handleMediaRequest(new Request(signUrl(SECRET, HTML_KEY, ex)), env, undefined, NOW)
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('content-type')).toBe('application/octet-stream')
    expect(htmlRes.headers.get('content-disposition')).toContain('attachment;')
    expect(htmlRes.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
  })

  test('streams forced downloads (?dl=1) directly at edge with attachment disposition and no-store', async () => {
    const ex = NOW + 1800
    const url = signUrl(SECRET, HOME_KEY, ex, { dl: true, fn: 'clip-1797091557423.wav' })
    const res = await handleMediaRequest(new Request(url), env, undefined, NOW)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment; filename="clip-1797091557423.wav"')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-length')).toBe(String(WAV_BYTES.length))
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(WAV_BYTES)
  })

  test('supports dual-key rotation (SIGNING_KEY_PREV), HEAD, OPTIONS, 304 ETag, and strict Range 206/416', async () => {
    const ex = NOW + 3600
    // Previous key validates cleanly during rotation.
    const rotated = await handleMediaRequest(new Request(signUrl(OLD_SECRET, PLACE_KEY, ex)), env, undefined, NOW)
    expect(rotated.status).toBe(200)

    // OPTIONS preflight
    const opt = await handleMediaRequest(new Request(`https://media.rooftop.gg/${PLACE_KEY}`, { method: 'OPTIONS' }), env, undefined, NOW)
    expect(opt.status).toBe(204)
    expect(opt.headers.get('access-control-allow-methods')).toContain('GET')

    // HEAD
    const head = await handleMediaRequest(new Request(signUrl(SECRET, PLACE_KEY, ex), { method: 'HEAD' }), env, undefined, NOW)
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(MP4_BYTES.length))
    expect((await head.arrayBuffer()).byteLength).toBe(0)

    // 304 Not Modified on matching ETag
    const notMod = await handleMediaRequest(new Request(signUrl(SECRET, PLACE_KEY, ex), { headers: { 'If-None-Match': '"etag-mp4"' } }), env, undefined, NOW)
    expect(notMod.status).toBe(304)

    // Single byte range -> 206
    const ranged = await handleMediaRequest(new Request(signUrl(SECRET, PLACE_KEY, ex), { headers: { Range: 'bytes=2-5' } }), env, undefined, NOW)
    expect(ranged.status).toBe(206)
    expect(ranged.headers.get('content-range')).toBe('bytes 2-5/8')
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(new Uint8Array([30, 40, 50, 60]))

    // Out-of-bounds range -> 416
    const badRange = await handleMediaRequest(new Request(signUrl(SECRET, PLACE_KEY, ex), { headers: { Range: 'bytes=99-120' } }), env, undefined, NOW)
    expect(badRange.status).toBe(416)
    expect(badRange.headers.get('content-range')).toBe('bytes */8')

    // Multi-range -> ignored cleanly and returns full 200
    const multi = await handleMediaRequest(new Request(signUrl(SECRET, PLACE_KEY, ex), { headers: { Range: 'bytes=0-1,4-5' } }), env, undefined, NOW)
    expect(multi.status).toBe(200)
    expect(new Uint8Array(await multi.arrayBuffer())).toEqual(MP4_BYTES)
  })

  test('upgrades stale cached inline video/audio CSP headers without waiting for edge TTL', async () => {
    const ex = NOW + 3600
    const url = signUrl(SECRET, PLACE_KEY, ex)
    const stale = new Response(MP4_BYTES, {
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Disposition': 'inline; filename="demo.mp4"',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        ETag: '"etag-mp4"',
      },
    })
    const prevCaches = (globalThis as { caches?: unknown }).caches
    ;(globalThis as { caches?: unknown }).caches = {
      default: {
        async match() { return stale.clone() },
        async put() {},
      },
    }
    try {
      const hit = await handleMediaRequest(new Request(url), env, undefined, NOW)
      expect(hit.status).toBe(200)
      expect(hit.headers.get('content-security-policy')).toBe("default-src 'none'; media-src 'self'; sandbox")
      expect(new Uint8Array(await hit.arrayBuffer())).toEqual(MP4_BYTES)

      const notMod = await handleMediaRequest(new Request(url, { headers: { 'If-None-Match': '"etag-mp4"' } }), env, undefined, NOW)
      expect(notMod.status).toBe(304)
      expect(notMod.headers.get('content-security-policy')).toBe("default-src 'none'; media-src 'self'; sandbox")
    } finally {
      ;(globalThis as { caches?: unknown }).caches = prevCaches
    }
  })

  test('shared signing helpers quantize expiry and parse ranges deterministically', () => {
    expect(quantizeExpiry(1000, 3600, 900)).toBe(5400)
    expect(quantizeExpiry(1500, 3600, 900)).toBe(5400)
    expect(parseSingleByteRange('bytes=-4', 10)).toEqual({ kind: 'ok', start: 6, end: 9 })
    expect(parseSingleByteRange('bytes=0-1,3-4', 10)).toEqual({ kind: 'invalid' })
    expect(parseSingleByteRange('bytes=10-12', 10)).toEqual({ kind: 'unsatisfiable' })
  })
})
