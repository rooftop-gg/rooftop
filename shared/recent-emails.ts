/** Bounded local list of recently used sign-in emails on this device. */

export const RECENT_EMAILS_KEY = 'rooftop.recentEmails'
export const MAX_RECENT_EMAILS = 3

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normalizeRecentEmail(raw: string): string | null {
  const clean = raw.trim().toLowerCase()
  if (!clean || clean.length > 254 || !BASIC_EMAIL_RE.test(clean)) return null
  return clean
}

export function parseRecentEmails(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const norm = normalizeRecentEmail(item)
      if (!norm || out.includes(norm)) continue
      out.push(norm)
      if (out.length >= MAX_RECENT_EMAILS) break
    }
    return out
  } catch {
    return []
  }
}

export function rememberRecentEmail(list: readonly string[], raw: string): string[] {
  const norm = normalizeRecentEmail(raw)
  const clean = list
    .map(normalizeRecentEmail)
    .filter((v): v is string => v !== null)
  const deduped: string[] = []
  if (norm) deduped.push(norm)
  for (const item of clean) {
    if (!deduped.includes(item)) deduped.push(item)
    if (deduped.length >= MAX_RECENT_EMAILS) break
  }
  return deduped
}

export function removeRecentEmail(list: readonly string[], raw: string): string[] {
  const target = normalizeRecentEmail(raw) ?? raw.trim().toLowerCase()
  return list
    .map(normalizeRecentEmail)
    .filter((v): v is string => v !== null && v !== target)
    .slice(0, MAX_RECENT_EMAILS)
}

export interface KeyValueStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function loadRecentEmails(storage?: KeyValueStorage | null): string[] {
  if (!storage) return []
  try {
    return parseRecentEmails(storage.getItem(RECENT_EMAILS_KEY))
  } catch {
    return []
  }
}

export function saveRecentEmail(storage: KeyValueStorage | null | undefined, email: string): string[] {
  const next = rememberRecentEmail(loadRecentEmails(storage), email)
  if (!storage) return next
  try {
    if (next.length > 0) storage.setItem(RECENT_EMAILS_KEY, JSON.stringify(next))
    else storage.removeItem(RECENT_EMAILS_KEY)
  } catch {
    /* ignore storage quota / private mode errors */
  }
  return next
}

export function forgetRecentEmail(storage: KeyValueStorage | null | undefined, email: string): string[] {
  const next = removeRecentEmail(loadRecentEmails(storage), email)
  if (!storage) return next
  try {
    if (next.length > 0) storage.setItem(RECENT_EMAILS_KEY, JSON.stringify(next))
    else storage.removeItem(RECENT_EMAILS_KEY)
  } catch {
    /* ignore storage quota / private mode errors */
  }
  return next
}
