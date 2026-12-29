import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { WEBHOOK_ID_RE, WEBHOOK_MAX_BODY_BYTES, WEBHOOK_TOKEN_RE } from '../../shared/webhooks'

/** Strict security headers returned on every incoming webhook response (no wildcard CORS, no caching, no referrer leak). */
export const WEBHOOK_SECURITY_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store, max-age=0',
  'Pragma': 'no-cache',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
}

export function webhookJson(status: number, body: unknown, extraHeaders?: Record<string, string>): Response {
  return Response.json(body, {
    status,
    headers: { ...WEBHOOK_SECURITY_HEADERS, ...extraHeaders },
  })
}

export function webhookEmpty(status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(null, {
    status,
    headers: { ...WEBHOOK_SECURITY_HEADERS, ...extraHeaders },
  })
}

/** Generate an unguessable webhook id (`wh_` + 16 base64url chars = 96 bits). */
export function generateWebhookId(): string {
  return `wh_${randomBytes(12).toString('base64url')}`
}

/** Generate a 256-bit cryptographically random secret token (43 base64url chars). */
export function generateWebhookToken(): string {
  return randomBytes(32).toString('base64url')
}

/** SHA-256 hex digest of a 256-bit high-entropy token (never store plaintext tokens in SQLite). */
export function hashWebhookToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** Constant-time verification of a candidate webhook token against its stored SHA-256 hex digest. */
export function verifyWebhookToken(candidate: string, storedHashHex: string): boolean {
  if (!WEBHOOK_TOKEN_RE.test(candidate) || !/^[0-9a-f]{64}$/.test(storedHashHex)) return false
  const got = createHash('sha256').update(candidate, 'utf8').digest()
  const expected = Buffer.from(storedHashHex, 'hex')
  if (got.length !== expected.length) return false
  return timingSafeEqual(got, expected)
}

/**
 * Load or generate a 32-byte AES-256-GCM key alongside the place DB (`0600`) to encrypt optional
 * GitHub HMAC secrets at rest so SQLite backups never expose raw HMAC keys.
 */
export function loadOrCreateWebhookKey(dbPath: string): Buffer {
  if (!dbPath || dbPath === ':memory:') return randomBytes(32)
  const keyPath = join(dirname(dbPath), '.webhook.key')
  try {
    if (existsSync(keyPath)) {
      const raw = readFileSync(keyPath, 'utf8').trim()
      if (/^[0-9a-f]{64}$/.test(raw)) return Buffer.from(raw, 'hex')
    }
    mkdirSync(dirname(keyPath), { recursive: true })
    const key = randomBytes(32)
    writeFileSync(keyPath, key.toString('hex') + '\n', { mode: 0o600 })
    try { chmodSync(keyPath, 0o600) } catch { /* Windows / restricted FS */ }
    return key
  } catch {
    return randomBytes(32)
  }
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${enc.toString('base64url')}`
}

export function decryptSecret(encoded: string, key: Buffer): string | null {
  const parts = encoded.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') return null
  try {
    const iv = Buffer.from(parts[1]!, 'base64url')
    const tag = Buffer.from(parts[2]!, 'base64url')
    const enc = Buffer.from(parts[3]!, 'base64url')
    if (iv.length !== 12 || tag.length !== 16) return null
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/** Verify GitHub's `X-Hub-Signature-256: sha256=<hex>` header in constant time over the exact raw request bytes. */
export function verifyGithubSignature(secret: string, rawBody: Uint8Array, header: string | null): boolean {
  if (!header) return false
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header.trim())
  if (!m) return false
  const expected = createHmac('sha256', secret).update(rawBody).digest()
  const got = Buffer.from(m[1]!, 'hex')
  if (got.length !== expected.length) return false
  return timingSafeEqual(got, expected)
}

export type WebhookRoute =
  | { kind: 'execute'; id: string; token: string }
  | { kind: 'github'; id: string; token: string }
  | { kind: 'message'; id: string; token: string; messageId: number }

/** Strictly parse `/api/webhooks/:id/:token[/github|/messages/:msgId]`. Returns null if malformed. */
export function parseWebhookRoute(pathname: string): WebhookRoute | null {
  if (!pathname.startsWith('/api/webhooks/')) return null
  const parts = pathname.slice('/api/webhooks/'.length).split('/')
  if (parts.length < 2 || parts.length > 4) return null
  const [id, token, sub, subArg] = parts
  if (!id || !token || !WEBHOOK_ID_RE.test(id) || !WEBHOOK_TOKEN_RE.test(token)) return null
  if (parts.length === 2) return { kind: 'execute', id, token }
  if (parts.length === 3 && sub === 'github') return { kind: 'github', id, token }
  if (parts.length === 4 && sub === 'messages' && subArg && /^[1-9]\d{0,15}$/.test(subArg)) {
    const messageId = Number(subArg)
    if (Number.isSafeInteger(messageId) && messageId > 0) {
      return { kind: 'message', id, token, messageId }
    }
  }
  return null
}

/**
 * Stream-read an HTTP body with a hard byte abort BEFORE parsing JSON so forged or omitted
 * Content-Length headers cannot cause memory exhaustion.
 */
export async function readBoundedBody(
  request: Request,
  maxBytes = WEBHOOK_MAX_BODY_BYTES,
): Promise<{ ok: true; bytes: Uint8Array; text: string } | { ok: false; status: 413 | 400; error: string }> {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: 'Payload too large' }
  }
  const body = request.body
  if (!body) return { ok: false, status: 400, error: 'Empty body' }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        try { await reader.cancel() } catch { /* ignore */ }
        return { ok: false, status: 413, error: 'Payload too large' }
      }
      chunks.push(value)
    }
  } catch {
    return { ok: false, status: 400, error: 'Could not read body' }
  }
  if (total === 0) return { ok: false, status: 400, error: 'Empty body' }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: merged, text: new TextDecoder('utf-8', { fatal: false }).decode(merged) }
}

export interface RateLimitResult {
  allowed: boolean
  retryAfterSec: number
  remaining: number
}

/**
 * Multi-layer in-memory rate limiter for incoming webhooks:
 * - Per-webhook burst (5 / 5s) + sustained (30 / 60s)
 * - Per-IP global cap (60 / 60s)
 * - Per-IP invalid-auth lockout (20 failed attempts / 5m)
 * Bounded maps prevent memory exhaustion from spoofed/distributed IPs.
 */
export class WebhookRateLimiter {
  private readonly hookBurst = new Map<string, number[]>()
  private readonly hookMinute = new Map<string, number[]>()
  private readonly ipMinute = new Map<string, number[]>()
  private readonly ipFails = new Map<string, number[]>()
  private readonly maxEntries: number

  constructor(
    readonly opts: {
      burstMax?: number
      burstWindowMs?: number
      minuteMax?: number
      ipMinuteMax?: number
      failMax?: number
      failWindowMs?: number
      maxEntries?: number
    } = {},
  ) {
    this.maxEntries = opts.maxEntries ?? 4096
  }

  private prune(map: Map<string, number[]>, key: string, cutoff: number, protectThreshold = 0): number[] {
    if (map.size > this.maxEntries) {
      // Sweep expired entries first; never wipe active lockouts/buckets via map.clear().
      for (const [k, times] of map) {
        if (!times.length || times[times.length - 1]! <= cutoff) map.delete(k)
      }
      if (map.size > this.maxEntries) {
        let toDrop = map.size - Math.floor(this.maxEntries * 0.75)
        // Prefer evicting non-locked entries before touching actively locked entries so an IP spray
        // cannot evict an active brute-force lockout.
        if (protectThreshold > 0) {
          for (const [k, times] of map) {
            if (k === key) continue
            let active = 0
            for (const t of times) if (t > cutoff) active += 1
            if (active < protectThreshold) {
              map.delete(k)
              if (--toDrop <= 0) break
            }
          }
        }
        if (toDrop > 0) {
          for (const k of map.keys()) {
            if (k === key) continue
            map.delete(k)
            if (--toDrop <= 0) break
          }
        }
      }
    }
    const list = map.get(key)
    if (!list) return []
    const fresh = list.filter((t) => t > cutoff)
    if (fresh.length) map.set(key, fresh)
    else map.delete(key)
    return fresh
  }

  /** Check whether an IP is currently locked out for excessive failed webhook auth attempts. */
  checkAuthLock(ip: string, now = Date.now()): RateLimitResult {
    const failWin = this.opts.failWindowMs ?? 5 * 60_000
    const failMax = this.opts.failMax ?? 20
    const key = ip || 'unknown'
    const fails = this.prune(this.ipFails, key, now - failWin, failMax)
    if (fails.length >= failMax) {
      const retryAfterSec = Math.max(1, Math.ceil((fails[0]! + failWin - now) / 1000))
      return { allowed: false, retryAfterSec, remaining: 0 }
    }
    return { allowed: true, retryAfterSec: 0, remaining: failMax - fails.length }
  }

  recordAuthFailure(ip: string, now = Date.now()): void {
    const failWin = this.opts.failWindowMs ?? 5 * 60_000
    const failMax = this.opts.failMax ?? 20
    const key = ip || 'unknown'
    const fails = this.prune(this.ipFails, key, now - failWin, failMax)
    fails.push(now)
    this.ipFails.set(key, fails)
  }

  /** Check and consume a valid webhook request against IP and per-webhook burst + sustained limits. */
  consume(hookId: string, ip: string, now = Date.now()): RateLimitResult {
    const burstWin = this.opts.burstWindowMs ?? 5_000
    const burstMax = this.opts.burstMax ?? 8
    const minWin = 60_000
    const minMax = this.opts.minuteMax ?? 30
    const ipMax = this.opts.ipMinuteMax ?? 60
    const ipKey = ip || 'unknown'

    const ipHits = this.prune(this.ipMinute, ipKey, now - minWin)
    if (ipHits.length >= ipMax) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((ipHits[0]! + minWin - now) / 1000)), remaining: 0 }
    }
    const burstHits = this.prune(this.hookBurst, hookId, now - burstWin)
    if (burstHits.length >= burstMax) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((burstHits[0]! + burstWin - now) / 1000)), remaining: 0 }
    }
    const minHits = this.prune(this.hookMinute, hookId, now - minWin)
    if (minHits.length >= minMax) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((minHits[0]! + minWin - now) / 1000)), remaining: 0 }
    }

    ipHits.push(now)
    burstHits.push(now)
    minHits.push(now)
    this.ipMinute.set(ipKey, ipHits)
    this.hookBurst.set(hookId, burstHits)
    this.hookMinute.set(hookId, minHits)
    return { allowed: true, retryAfterSec: 0, remaining: Math.min(burstMax - burstHits.length, minMax - minHits.length) }
  }
}
