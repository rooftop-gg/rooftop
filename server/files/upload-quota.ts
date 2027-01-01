import {
  UPLOAD_MAX,
  UPLOAD_MEMBER_BYTES_10M,
  UPLOAD_MEMBER_BYTES_24H as PROTOCOL_MEMBER_BYTES_24H,
  UPLOAD_MEMBER_BYTES_30D as PROTOCOL_MEMBER_BYTES_30D,
} from '../../shared/protocol'

export const UPLOAD_MEMBER_FILES_10M = 30
export const UPLOAD_WINDOW_10M_MS = 600_000
export const UPLOAD_MEMBER_BYTES_24H = PROTOCOL_MEMBER_BYTES_24H
export const UPLOAD_WINDOW_24H_MS = 24 * 3600 * 1000
export const UPLOAD_MEMBER_BYTES_30D = PROTOCOL_MEMBER_BYTES_30D
export const UPLOAD_WINDOW_30D_MS = 30 * 24 * 3600 * 1000
export const UPLOAD_IP_BYTES_24H = 10 * 1024 * 1024 * 1024

export interface UploadQuotaReservation {
  /** Finalize the actual stored byte count once upload completes. */
  commit(actualBytes: number): void
  /** Release the in-flight reservation when an upload fails or is rejected. */
  release(): void
  /** Re-verify after reading the full body (when Content-Length was omitted or understated). */
  checkActual(actualBytes: number): { ok: true } | { ok: false; error: string }
}

export interface UploadQuotaOptions {
  maxFiles10m?: number
  maxBytes10m?: number
  maxBytes24h?: number
  maxBytes30d?: number
  maxIpBytes24h?: number
  /** Optional resolver for the server's configured max file size so self-hosted caps > 1100 MiB scale rolling budgets cleanly. */
  getMaxFileBytes?: () => number
  /** Optional persistent reader returning bytes uploaded by `member` in the last 30 days (survives restarts). */
  readUsed30d?: (member: string, sinceMs: number) => number
  now?: () => number
}

interface MemberBucket {
  entries: { at: number; bytes: number }[]
  inflightFiles: number
  inflightBytes: number
}

/**
 * Atomic per-member (and optional per-IP) upload quota tracker with synchronous in-flight reservation.
 *
 * Prevents concurrent-request TOCTOU races where N parallel uploads all observe zero
 * prior bytes before `request.arrayBuffer()` resolves and overwrite each other's history.
 */
export class UploadQuotaTracker {
  private readonly buckets = new Map<string, MemberBucket>()
  private readonly ipBuckets = new Map<string, MemberBucket>()
  private readonly maxFiles10m: number
  private readonly maxBytes10m: number
  private readonly maxBytes24h: number
  private readonly maxBytes30d: number
  private readonly maxIpBytes24h: number
  private readonly getMaxFileBytes?: () => number
  private readonly readUsed30d?: (member: string, sinceMs: number) => number
  private readonly clock: () => number

  constructor(opts: UploadQuotaOptions = {}) {
    this.maxFiles10m = opts.maxFiles10m ?? UPLOAD_MEMBER_FILES_10M
    this.maxBytes10m = opts.maxBytes10m ?? UPLOAD_MEMBER_BYTES_10M
    this.maxBytes24h = opts.maxBytes24h ?? UPLOAD_MEMBER_BYTES_24H
    this.maxBytes30d = opts.maxBytes30d ?? UPLOAD_MEMBER_BYTES_30D
    this.maxIpBytes24h = opts.maxIpBytes24h ?? UPLOAD_IP_BYTES_24H
    this.getMaxFileBytes = opts.getMaxFileBytes
    this.readUsed30d = opts.readUsed30d
    this.clock = opts.now ?? Date.now
  }

  private effectiveLimits(): { maxSingle: number; max10m: number; max24h: number; max30d: number; maxIp24h: number } {
    const configured = this.getMaxFileBytes?.() ?? 0
    if (!Number.isFinite(configured) || configured <= UPLOAD_MAX) {
      return {
        maxSingle: UPLOAD_MAX,
        max10m: this.maxBytes10m,
        max24h: this.maxBytes24h,
        max30d: this.maxBytes30d,
        maxIp24h: this.maxIpBytes24h,
      }
    }
    const maxSingle = Math.floor(configured)
    return {
      maxSingle,
      max10m: Math.max(this.maxBytes10m, maxSingle),
      max24h: Math.max(this.maxBytes24h, maxSingle * 4),
      max30d: Math.max(this.maxBytes30d, maxSingle * 20),
      maxIp24h: Math.max(this.maxIpBytes24h, maxSingle * 5),
    }
  }

  private getOrCreate(map: Map<string, MemberBucket>, key: string, now: number, windowMs: number): MemberBucket {
    let b = map.get(key)
    if (!b) {
      b = { entries: [], inflightFiles: 0, inflightBytes: 0 }
      map.set(key, b)
    } else {
      b.entries = b.entries.filter((e) => now - e.at < windowMs)
    }
    if (map.size > 5000) {
      for (const [k, v] of map) {
        if (k === key || v.inflightFiles > 0) continue
        const fresh = v.entries.filter((e) => now - e.at < windowMs)
        if (!fresh.length) map.delete(k)
        else v.entries = fresh
      }
    }
    return b
  }

  private totals(b: MemberBucket, member: string, now: number): { files10m: number; bytes10m: number; bytes24h: number; bytes30d: number } {
    let files10m = b.inflightFiles
    let bytes10m = b.inflightBytes
    let bytes24h = b.inflightBytes
    let mem30d = 0
    for (const e of b.entries) {
      const age = now - e.at
      if (age < UPLOAD_WINDOW_30D_MS) {
        mem30d += e.bytes
        if (age < UPLOAD_WINDOW_24H_MS) {
          bytes24h += e.bytes
          if (age < UPLOAD_WINDOW_10M_MS) {
            files10m += 1
            bytes10m += e.bytes
          }
        }
      }
    }
    const persisted30d = this.readUsed30d ? Math.max(0, this.readUsed30d(member, now - UPLOAD_WINDOW_30D_MS)) : 0
    const bytes30d = Math.max(mem30d, persisted30d) + b.inflightBytes
    return { files10m, bytes10m, bytes24h, bytes30d }
  }

  private ipBytes24h(ipBucket: MemberBucket, now: number): number {
    let bytes = ipBucket.inflightBytes
    for (const e of ipBucket.entries) {
      if (now - e.at < UPLOAD_WINDOW_24H_MS) bytes += e.bytes
    }
    return bytes
  }

  /**
   * Synchronously reserve upload budget BEFORE reading request body bytes.
   */
  reserve(
    member: string,
    declaredBytes: number,
    ipKey?: string,
  ): { ok: true; lease: UploadQuotaReservation } | { ok: false; error: string } {
    const now = this.clock()
    const b = this.getOrCreate(this.buckets, member, now, UPLOAD_WINDOW_30D_MS)
    const cleanIp = ipKey?.trim() || ''
    const ipB = cleanIp ? this.getOrCreate(this.ipBuckets, cleanIp, now, UPLOAD_WINDOW_24H_MS) : null
    const limits = this.effectiveLimits()
    const reserved = declaredBytes > 0 ? Math.min(declaredBytes, limits.maxSingle) : limits.maxSingle
    const { files10m, bytes10m, bytes24h, bytes30d } = this.totals(b, member, now)
    if (files10m >= this.maxFiles10m) return { ok: false, error: 'too many files, wait a little' }
    if (bytes10m + reserved > limits.max10m) return { ok: false, error: 'upload quota reached, wait a little' }
    if (bytes24h + reserved > limits.max24h) return { ok: false, error: 'daily upload quota reached, try again later' }
    if (bytes30d + reserved > limits.max30d) return { ok: false, error: 'monthly upload quota reached, try again later' }
    if (ipB && this.ipBytes24h(ipB, now) + reserved > limits.maxIp24h) {
      return { ok: false, error: 'network daily upload quota reached, try again later' }
    }

    b.inflightFiles += 1
    b.inflightBytes += reserved
    if (ipB) {
      ipB.inflightFiles += 1
      ipB.inflightBytes += reserved
    }
    let held = reserved
    let settled = false

    const lease: UploadQuotaReservation = {
      checkActual: (actualBytes: number) => {
        if (settled) return { ok: true }
        const checkNow = this.clock()
        const delta = actualBytes - held
        if (delta <= 0) {
          // Shrink reservation immediately when actual body is smaller than worst-case estimate.
          b.inflightBytes = Math.max(0, b.inflightBytes + delta)
          if (ipB) ipB.inflightBytes = Math.max(0, ipB.inflightBytes + delta)
          held = actualBytes
          return { ok: true }
        }
        const cur = this.totals(b, member, checkNow)
        const curLimits = this.effectiveLimits()
        if (cur.bytes10m + delta > curLimits.max10m) return { ok: false, error: 'upload quota reached, wait a little' }
        if (cur.bytes24h + delta > curLimits.max24h) return { ok: false, error: 'daily upload quota reached, try again later' }
        if (cur.bytes30d + delta > curLimits.max30d) return { ok: false, error: 'monthly upload quota reached, try again later' }
        if (ipB && this.ipBytes24h(ipB, checkNow) + delta > curLimits.maxIp24h) {
          return { ok: false, error: 'network daily upload quota reached, try again later' }
        }
        b.inflightBytes += delta
        if (ipB) ipB.inflightBytes += delta
        held = actualBytes
        return { ok: true }
      },
      commit: (actualBytes: number) => {
        if (settled) return
        settled = true
        const commitNow = this.clock()
        const committed = Math.max(0, actualBytes)
        b.inflightFiles = Math.max(0, b.inflightFiles - 1)
        b.inflightBytes = Math.max(0, b.inflightBytes - held)
        b.entries = b.entries.filter((e) => commitNow - e.at < UPLOAD_WINDOW_30D_MS)
        b.entries.push({ at: commitNow, bytes: committed })
        if (ipB) {
          ipB.inflightFiles = Math.max(0, ipB.inflightFiles - 1)
          ipB.inflightBytes = Math.max(0, ipB.inflightBytes - held)
          ipB.entries = ipB.entries.filter((e) => commitNow - e.at < UPLOAD_WINDOW_24H_MS)
          ipB.entries.push({ at: commitNow, bytes: committed })
        }
      },
      release: () => {
        if (settled) return
        settled = true
        b.inflightFiles = Math.max(0, b.inflightFiles - 1)
        b.inflightBytes = Math.max(0, b.inflightBytes - held)
        if (b.inflightFiles === 0 && b.entries.length === 0) this.buckets.delete(member)
        if (ipB) {
          ipB.inflightFiles = Math.max(0, ipB.inflightFiles - 1)
          ipB.inflightBytes = Math.max(0, ipB.inflightBytes - held)
          if (ipB.inflightFiles === 0 && ipB.entries.length === 0) this.ipBuckets.delete(cleanIp)
        }
      },
    }

    return { ok: true, lease }
  }

  /** Non-reserving preflight check used before minting a presigned direct-to-R2 PUT URL. */
  canReserve(member: string, declaredBytes: number, ipKey?: string): { ok: true } | { ok: false; error: string } {
    const res = this.reserve(member, declaredBytes, ipKey)
    if (!res.ok) return res
    res.lease.release()
    return { ok: true }
  }
}

export const STORAGE_WARN_RATIO = 0.8
const STORAGE_ALERT_COOLDOWN_MS = 6 * 3600 * 1000

/**
 * Storage cap guard for per-server and global object storage budgets.
 * - `limitBytes === 0` means uncapped (typical self-hosted deployment without an explicit cap env).
 * - Fires `onWarn` once per 6 h when usage crosses 80% of `limitBytes`.
 * - Rejects new uploads with `{ ok: false, error }` once usage + incoming exceeds `limitBytes`.
 */
export class StorageCapGuard {
  private readonly limitBytes: number
  private readonly readTotalBytes: () => number
  private readonly onWarn?: (usedBytes: number, limitBytes: number) => void
  private readonly clock: () => number
  private lastWarnAt = 0

  constructor(opts: {
    limitBytes: number
    readTotalBytes: () => number
    onWarn?: (usedBytes: number, limitBytes: number) => void
    now?: () => number
  }) {
    this.limitBytes = Math.max(0, Math.floor(opts.limitBytes))
    this.readTotalBytes = opts.readTotalBytes
    this.onWarn = opts.onWarn
    this.clock = opts.now ?? Date.now
  }

  check(incomingBytes: number): { ok: true } | { ok: false; error: string } {
    if (this.limitBytes <= 0) return { ok: true }
    const used = Math.max(0, this.readTotalBytes())
    const projected = used + Math.max(0, incomingBytes)
    if (projected > this.limitBytes) {
      this.maybeWarn(used)
      return { ok: false, error: 'server storage limit reached' }
    }
    if (projected >= this.limitBytes * STORAGE_WARN_RATIO) {
      this.maybeWarn(projected)
    }
    return { ok: true }
  }

  private maybeWarn(usedBytes: number): void {
    if (!this.onWarn) return
    const now = this.clock()
    if (this.lastWarnAt > 0 && now - this.lastWarnAt < STORAGE_ALERT_COOLDOWN_MS) return
    this.lastWarnAt = now
    this.onWarn(usedBytes, this.limitBytes)
  }
}

export function storageCapBytesFromEnv(key: string, env: Record<string, string | undefined> = process.env): number {
  const raw = Number(env[key] ?? 0)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
}
