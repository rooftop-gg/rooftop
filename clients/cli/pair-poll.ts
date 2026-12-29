/** Device-code pairing poll cadence and HTTP 429/5xx backoff (RFC 8628 style). */

export const DEFAULT_PAIR_POLL_MS = 5000
export const MAX_PAIR_BACKOFF_MS = 30_000
export const MAX_RETRY_AFTER_MS = 60_000

export function parseRetryAfterSec(header: string | null, bodyRetryAfter?: unknown, nowMs = Date.now()): number | null {
  if (header) {
    const trimmed = header.trim()
    if (/^\d+$/.test(trimmed)) {
      const sec = Number(trimmed)
      if (Number.isFinite(sec) && sec > 0) return sec
    } else {
      const target = Date.parse(trimmed)
      if (Number.isFinite(target)) {
        const deltaSec = Math.ceil((target - nowMs) / 1000)
        if (deltaSec > 0) return deltaSec
      }
    }
  }
  const fromBody = Number(bodyRetryAfter)
  if (Number.isFinite(fromBody) && fromBody > 0) return fromBody
  return null
}

export function resolveBasePollMs(serverIntervalSec: unknown, envOverride?: string): number {
  const rawEnv = (envOverride ?? '').trim()
  if (rawEnv) {
    const parsed = Number(rawEnv)
    if (Number.isFinite(parsed) && parsed > 0) return Math.max(50, Math.round(parsed))
  }
  const sec = Number(serverIntervalSec)
  if (Number.isFinite(sec) && sec > 0) return Math.max(DEFAULT_PAIR_POLL_MS, Math.round(sec * 1000))
  return DEFAULT_PAIR_POLL_MS
}

export function nextPollDelayMs(opts: {
  baseMs: number
  currentMs: number
  status: number
  ok: boolean
  retryAfterSec?: number | null
  maxBackoffMs?: number
}): number {
  if (opts.ok) return opts.baseMs
  const cap = opts.maxBackoffMs ?? Math.max(opts.baseMs * 8, MAX_PAIR_BACKOFF_MS)
  if (opts.status === 429) {
    const doubled = Math.min(Math.max(opts.baseMs, opts.currentMs) * 2, cap)
    const retryMs = opts.retryAfterSec && opts.retryAfterSec > 0 ? Math.min(opts.retryAfterSec * 1000, MAX_RETRY_AFTER_MS) : 0
    return Math.max(doubled, retryMs)
  }
  if (opts.status === 0 || opts.status >= 500) {
    return Math.min(Math.max(opts.baseMs, opts.currentMs) * 2, cap)
  }
  return opts.baseMs
}
