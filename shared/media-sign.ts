// Shared contract between rooftop-server (signer) and the media.rooftop.gg Edge Worker (verifier).
// Pure TypeScript with zero platform-specific imports so Bun, Node, and Cloudflare Workers share one source of truth.

/** Strict allowlist for R2 object keys served by media.rooftop.gg. Never allows traversal, listing, or arbitrary prefixes. */
export const MEDIA_KEY_RE = /^(?:home|places\/[a-zA-Z0-9_-]{1,64})\/[a-f0-9]{32}\.[a-z0-9]{1,8}$/

/** Strict base64url HMAC-SHA256 digest length (32 bytes = 43 base64url chars without padding). */
export const MEDIA_HMAC_RE = /^[A-Za-z0-9_-]{43}$/

/** Defense-in-depth ceiling on signed URL lifetimes so a bug can never mint an immortal link. */
export const MEDIA_MAX_TTL_SEC = 7 * 86_400

/** Private DM / home media lifetime (1 h, quantized to 15-min buckets -> valid 60-75 min). */
export const MEDIA_HOME_TTL_SEC = 3_600
export const MEDIA_HOME_BUCKET_SEC = 900

/** Room media lifetime (6 h, quantized to 1-hour buckets -> valid 6-7 h; maximizes Cloudflare Edge Cache HITs). */
export const MEDIA_PLACE_TTL_SEC = 6 * 3_600
export const MEDIA_PLACE_BUCKET_SEC = 3_600

/** Forced attachment download lifetime (1 h, quantized to 15-min buckets, redirect never cached). */
export const MEDIA_DOWNLOAD_TTL_SEC = 3_600
export const MEDIA_DOWNLOAD_BUCKET_SEC = 900

/** Quantize expiry upward to a fixed time boundary so peers requesting the same object share the same signed URL. */
export function quantizeExpiry(nowSec: number, ttlSec: number, bucketSec: number): number {
  const safeNow = Math.max(0, Math.floor(nowSec))
  const safeTtl = Math.max(60, Math.min(MEDIA_MAX_TTL_SEC, Math.floor(ttlSec)))
  const safeBucket = Math.max(1, Math.floor(bucketSec))
  return Math.ceil((safeNow + safeTtl) / safeBucket) * safeBucket
}

/** Strip path separators, quotes, and control characters from a signed download filename. */
export function sanitizeDownloadFilename(raw: string): string {
  return raw
    .replace(/[\x00-\x1f\x7f"\\/;]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

/** Canonical v1 HMAC message binding key, expiry, forced-download flag, and filename together. */
export function mediaCanonicalPayload(key: string, ex: number, dl: boolean, fn: string): string {
  return `v1\n${key}\n${ex}\n${dl ? '1' : '0'}\n${fn}`
}

export type ParsedByteRange =
  | { kind: 'ok'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  | { kind: 'invalid' }

const SINGLE_RANGE_RE = /^bytes=(?:(\d+)-(\d*)|-(\d+))$/i

/** Strict RFC 9110 single byte-range parser (multi-range headers return `invalid` so callers serve 200 cleanly). */
export function parseSingleByteRange(header: string, totalSize: number): ParsedByteRange {
  const match = SINGLE_RANGE_RE.exec(header.trim())
  if (!match) return { kind: 'invalid' }
  if (!Number.isFinite(totalSize) || totalSize <= 0) return { kind: 'unsatisfiable' }
  const [, rawStart, rawEnd, rawSuffix] = match
  if (rawSuffix !== undefined) {
    const suffix = Number(rawSuffix)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' }
    const start = Math.max(0, totalSize - suffix)
    return { kind: 'ok', start, end: totalSize - 1 }
  }
  const start = Number(rawStart)
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) return { kind: 'unsatisfiable' }
  const end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : totalSize - 1
  if (!Number.isSafeInteger(end) || end < start) return { kind: 'unsatisfiable' }
  return { kind: 'ok', start, end }
}
