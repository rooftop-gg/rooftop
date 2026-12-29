import { UPLOAD_MAX, UPLOAD_MEMBER_BYTES_10M } from '../../shared/protocol'

export const UPLOAD_MEMBER_FILES_10M = 30
export const UPLOAD_WINDOW_10M_MS = 600_000
export const UPLOAD_MEMBER_BYTES_24H = 500 * 1024 * 1024
export const UPLOAD_WINDOW_24H_MS = 24 * 3600 * 1000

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
  now?: () => number
}

interface MemberBucket {
  entries: { at: number; bytes: number }[]
  inflightFiles: number
  inflightBytes: number
}

/**
 * Atomic per-member upload quota tracker with synchronous in-flight reservation.
 *
 * Prevents concurrent-request TOCTOU races where N parallel uploads all observe zero
 * prior bytes before `request.arrayBuffer()` resolves and overwrite each other's history.
 */
export class UploadQuotaTracker {
  private readonly buckets = new Map<string, MemberBucket>()
  private readonly maxFiles10m: number
  private readonly maxBytes10m: number
  private readonly maxBytes24h: number
  private readonly clock: () => number

  constructor(opts: UploadQuotaOptions = {}) {
    this.maxFiles10m = opts.maxFiles10m ?? UPLOAD_MEMBER_FILES_10M
    this.maxBytes10m = opts.maxBytes10m ?? UPLOAD_MEMBER_BYTES_10M
    this.maxBytes24h = opts.maxBytes24h ?? UPLOAD_MEMBER_BYTES_24H
    this.clock = opts.now ?? Date.now
  }

  private getOrCreate(member: string, now: number): MemberBucket {
    let b = this.buckets.get(member)
    if (!b) {
      b = { entries: [], inflightFiles: 0, inflightBytes: 0 }
      this.buckets.set(member, b)
    } else {
      b.entries = b.entries.filter((e) => now - e.at < UPLOAD_WINDOW_24H_MS)
    }
    if (this.buckets.size > 5000) {
      for (const [k, v] of this.buckets) {
        if (k === member || v.inflightFiles > 0) continue
        const fresh = v.entries.filter((e) => now - e.at < UPLOAD_WINDOW_24H_MS)
        if (!fresh.length) this.buckets.delete(k)
        else v.entries = fresh
      }
    }
    return b
  }

  private totals(b: MemberBucket, now: number): { files10m: number; bytes10m: number; bytes24h: number } {
    let files10m = b.inflightFiles
    let bytes10m = b.inflightBytes
    let bytes24h = b.inflightBytes
    for (const e of b.entries) {
      const age = now - e.at
      if (age < UPLOAD_WINDOW_24H_MS) {
        bytes24h += e.bytes
        if (age < UPLOAD_WINDOW_10M_MS) {
          files10m += 1
          bytes10m += e.bytes
        }
      }
    }
    return { files10m, bytes10m, bytes24h }
  }

  /**
   * Synchronously reserve upload budget BEFORE reading request body bytes.
   */
  reserve(member: string, declaredBytes: number): { ok: true; lease: UploadQuotaReservation } | { ok: false; error: string } {
    const now = this.clock()
    const b = this.getOrCreate(member, now)
    const reserved = declaredBytes > 0 ? Math.min(declaredBytes, UPLOAD_MAX) : UPLOAD_MAX
    const { files10m, bytes10m, bytes24h } = this.totals(b, now)
    if (files10m >= this.maxFiles10m) return { ok: false, error: 'too many files, wait a little' }
    if (bytes10m + reserved > this.maxBytes10m) return { ok: false, error: 'upload quota reached, wait a little' }
    if (bytes24h + reserved > this.maxBytes24h) return { ok: false, error: 'daily upload quota reached, try again later' }

    b.inflightFiles += 1
    b.inflightBytes += reserved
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
          held = actualBytes
          return { ok: true }
        }
        const cur = this.totals(b, checkNow)
        if (cur.bytes10m + delta > this.maxBytes10m) return { ok: false, error: 'upload quota reached, wait a little' }
        if (cur.bytes24h + delta > this.maxBytes24h) return { ok: false, error: 'daily upload quota reached, try again later' }
        b.inflightBytes += delta
        held = actualBytes
        return { ok: true }
      },
      commit: (actualBytes: number) => {
        if (settled) return
        settled = true
        const commitNow = this.clock()
        b.inflightFiles = Math.max(0, b.inflightFiles - 1)
        b.inflightBytes = Math.max(0, b.inflightBytes - held)
        b.entries = b.entries.filter((e) => commitNow - e.at < UPLOAD_WINDOW_24H_MS)
        b.entries.push({ at: commitNow, bytes: Math.max(0, actualBytes) })
      },
      release: () => {
        if (settled) return
        settled = true
        b.inflightFiles = Math.max(0, b.inflightFiles - 1)
        b.inflightBytes = Math.max(0, b.inflightBytes - held)
        if (b.inflightFiles === 0 && b.entries.length === 0) this.buckets.delete(member)
      },
    }

    return { ok: true, lease }
  }

  /** Non-reserving preflight check used before minting a presigned direct-to-R2 PUT URL. */
  canReserve(member: string, declaredBytes: number): { ok: true } | { ok: false; error: string } {
    const res = this.reserve(member, declaredBytes)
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
