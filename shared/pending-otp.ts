import { emailFits, normalizeEmail } from './sign-in'

/** Matches the server's 10-minute OTP validity window so stale drafts never resurrect on reload. */
export const PENDING_OTP_TTL_MS = 10 * 60_000
export const PENDING_OTP_KEY = 'rooftop.pendingOtp'

export interface PendingOtp {
  email: string
  sentAt: number
  cooldownUntil: number
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** Save a pending sign-in OTP step in tab-scoped storage so mobile app-switching or tab reloads return to the 6-digit code screen. */
export function savePendingOtp(
  storage: StorageLike | null | undefined,
  entry: PendingOtp,
  streamerMode = false,
): void {
  if (!storage) return
  if (streamerMode) {
    clearPendingOtp(storage)
    return
  }
  const email = normalizeEmail(entry.email)
  if (!emailFits(email) || !Number.isFinite(entry.sentAt) || entry.sentAt <= 0) {
    clearPendingOtp(storage)
    return
  }
  const cooldownUntil = Number.isFinite(entry.cooldownUntil) && entry.cooldownUntil > entry.sentAt
    ? Math.floor(entry.cooldownUntil)
    : Math.floor(entry.sentAt)
  try {
    storage.setItem(PENDING_OTP_KEY, JSON.stringify({ email, sentAt: Math.floor(entry.sentAt), cooldownUntil }))
  } catch { /* private browsing quota or blocked storage */ }
}

/** Restore a non-expired pending OTP step, clearing stale/corrupt entries automatically. */
export function loadPendingOtp(
  storage: StorageLike | null | undefined,
  now = Date.now(),
  streamerMode = false,
): PendingOtp | null {
  if (!storage || streamerMode) return null
  let raw: string | null = null
  try { raw = storage.getItem(PENDING_OTP_KEY) } catch { return null }
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<PendingOtp> | null
    const email = typeof parsed?.email === 'string' ? normalizeEmail(parsed.email) : ''
    const sentAt = typeof parsed?.sentAt === 'number' ? parsed.sentAt : 0
    const cooldownUntil = typeof parsed?.cooldownUntil === 'number' ? parsed.cooldownUntil : sentAt
    if (!emailFits(email) || !Number.isFinite(sentAt) || sentAt <= 0 || now < sentAt - 60_000 || now - sentAt >= PENDING_OTP_TTL_MS) {
      clearPendingOtp(storage)
      return null
    }
    return { email, sentAt, cooldownUntil: Math.max(sentAt, cooldownUntil) }
  } catch {
    clearPendingOtp(storage)
    return null
  }
}

export function clearPendingOtp(storage: StorageLike | null | undefined): void {
  if (!storage) return
  try { storage.removeItem(PENDING_OTP_KEY) } catch { /* ignore */ }
}
