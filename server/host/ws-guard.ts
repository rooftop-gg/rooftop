/**
 * In-memory DoS protection primitives for Rooftop server:
 * 1. Per-IP and global concurrent WebSocket connection caps (`WsConnectionGuard`).
 * 2. Bounded sliding-window per-key rate limiter (`SlidingWindowLimiter`).
 */

const isLoopbackIp = (ip: string): boolean =>
  ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === 'localhost'

export interface WsGuardOptions {
  /** Max simultaneous WebSockets per non-loopback IP (default 64, env `ROOFTOP_MAX_WS_PER_IP`). */
  maxPerIp?: number
  /** Max simultaneous WebSockets for loopback IPs so local E2E/integration tests stay unblocked (default 256). */
  maxPerLoopback?: number
  /** Global max simultaneous WebSockets across all IPs (default 8000). */
  maxTotal?: number
}

export class WsConnectionGuard {
  private readonly counts = new Map<string, number>()
  private total = 0
  private readonly maxPerIp: number
  private readonly maxPerLoopback: number
  private readonly maxTotal: number

  constructor(opts: WsGuardOptions = {}) {
    const envMax = Number(process.env.ROOFTOP_MAX_WS_PER_IP ?? '')
    const fallbackPerIp = Number.isFinite(envMax) && envMax > 0 ? Math.floor(envMax) : 64
    this.maxPerIp = opts.maxPerIp ?? fallbackPerIp
    this.maxPerLoopback = opts.maxPerLoopback ?? Math.max(256, this.maxPerIp)
    this.maxTotal = opts.maxTotal ?? 8000
  }

  acquire(rawIp: string): boolean {
    const ip = rawIp.trim() || 'unknown'
    if (this.total >= this.maxTotal) return false
    const cap = isLoopbackIp(ip) ? this.maxPerLoopback : this.maxPerIp
    const cur = this.counts.get(ip) ?? 0
    if (cur >= cap) return false
    this.counts.set(ip, cur + 1)
    this.total += 1
    return true
  }

  release(rawIp: string): void {
    const ip = rawIp.trim() || 'unknown'
    const cur = this.counts.get(ip) ?? 0
    if (cur <= 1) this.counts.delete(ip)
    else this.counts.set(ip, cur - 1)
    if (this.total > 0) this.total -= 1
  }

  activeCount(rawIp?: string): number {
    if (rawIp === undefined) return this.total
    return this.counts.get(rawIp.trim() || 'unknown') ?? 0
  }
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>()
  private readonly maxHits: number
  private readonly windowMs: number
  private readonly maxKeys: number
  private readonly clock: () => number

  constructor(maxHits: number, windowMs: number, opts: { maxKeys?: number; now?: () => number } = {}) {
    this.maxHits = maxHits
    this.windowMs = windowMs
    this.maxKeys = opts.maxKeys ?? 10_000
    this.clock = opts.now ?? Date.now
  }

  allow(rawKey: string): boolean {
    const key = rawKey.trim() || 'unknown'
    const now = this.clock()
    const cutoff = now - this.windowMs
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff)
    if (recent.length >= this.maxHits) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > this.maxKeys) {
      for (const [k, times] of this.hits) {
        if (times.every((t) => t <= cutoff)) this.hits.delete(k)
      }
      if (this.hits.size > this.maxKeys) {
        const first = this.hits.keys().next().value
        if (first !== undefined) this.hits.delete(first)
      }
    }
    return true
  }
}
