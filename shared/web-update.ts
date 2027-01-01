/**
 * Lightweight version check for long-lived Web tabs (`rooftop.gg/app/version.json`).
 * Keeps browser tabs opened for days from staying stranded on stale bundles without interrupting calls.
 */

export function parseWebVersion(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object') return null
  const value = (raw as { version?: unknown }).version
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return /^\d+(?:\.\d+){0,2}$/.test(clean) ? clean : null
}

/** Positive when `remote` is strictly newer than `current`. */
export function compareWebVersion(remote: string, current: string): number {
  const parts = (v: string): number[] => v.trim().split('.').map((p) => Number(p) || 0)
  const a = parts(remote)
  const b = parts(current)
  for (let i = 0; i < 3; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

export function isNewerWebVersion(remote: string | null | undefined, current: string | null | undefined): boolean {
  if (!remote || !current) return false
  if (!/^\d+(?:\.\d+){0,2}$/.test(remote.trim()) || !/^\d+(?:\.\d+){0,2}$/.test(current.trim())) return false
  return compareWebVersion(remote, current) > 0
}

/** Returns `/app/version.json` only on hosted `rooftop.gg` domains (or an explicit test override). */
export function webVersionUrl(hostname: string, override?: string): string | null {
  if (override && override.trim()) return override.trim()
  const host = hostname.trim().toLowerCase()
  if (host === 'rooftop.gg' || host.endsWith('.rooftop.gg')) return '/app/version.json'
  return null
}
