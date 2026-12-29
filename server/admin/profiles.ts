import { createHmac } from 'node:crypto'
import { canonicalEmail, IP_TTL_MS, RECENT_ACCOUNT_MS } from './keys'
import type { IpRow, Office, ProfileRow } from './types'

/** What is known of an account: its e-mail, when it was made, where it connects from. */
export const openProfiles = (office: Office) => {
  const { db, salt } = office

  function profileOf(account: string): ProfileRow | null {
    return db.query('SELECT account, email, canonical_email, created_at, location, os, updated FROM account_profiles WHERE account = ?').get(account) as ProfileRow | null
  }

  function accountCreatedAt(account: string): number | null {
    const prof = profileOf(account)
    return prof?.created_at && prof.created_at > 0 ? prof.created_at : null
  }

  function ipsOf(account: string, limit = 10): { ip: string; subnet: string; firstSeen: number; lastSeen: number; hits: number }[] {
    const cutoff = Date.now() - IP_TTL_MS
    const rows = db.query(
      'SELECT ip, subnet, first_seen, last_seen, hits FROM account_ips WHERE account = ? AND last_seen >= ? ORDER BY last_seen DESC LIMIT ?',
    ).all(account, cutoff, limit) as IpRow[]
    return rows.map((r) => ({ ip: r.ip, subnet: r.subnet, firstSeen: r.first_seen, lastSeen: r.last_seen, hits: r.hits }))
  }

  function recordProfile(
    account: string,
    info: { email?: string | null; createdAt?: number | null; location?: string | null; os?: string | null },
  ): void {
    if (!account) return
    const now = Date.now()
    const cleanEmail = typeof info.email === 'string' && info.email.includes('@') ? info.email.trim().toLowerCase().slice(0, 254) : null
    const canon = cleanEmail ? canonicalEmail(cleanEmail) : null
    const createdAt = typeof info.createdAt === 'number' && Number.isFinite(info.createdAt) && info.createdAt > 0 ? Math.floor(info.createdAt) : 0
    const location = typeof info.location === 'string' && info.location.trim() ? info.location.trim().slice(0, 64) : null
    const os = typeof info.os === 'string' && info.os.trim() ? info.os.trim().slice(0, 32) : null
    db.query(
      `INSERT INTO account_profiles (account, email, canonical_email, created_at, location, os, updated)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (account) DO UPDATE SET
         email = COALESCE(excluded.email, account_profiles.email),
         canonical_email = COALESCE(excluded.canonical_email, account_profiles.canonical_email),
         created_at = CASE WHEN excluded.created_at > 0 THEN excluded.created_at ELSE account_profiles.created_at END,
         location = COALESCE(excluded.location, account_profiles.location),
         os = COALESCE(excluded.os, account_profiles.os),
         updated = excluded.updated`,
    ).run(account, cleanEmail, canon, createdAt, location, os, now)
    if (canon) {
      const hash = createHmac('sha256', salt).update(`email_canon:${canon}`).digest('hex').slice(0, 32)
      db.query('INSERT OR REPLACE INTO account_signals (account, kind, hash, seen) VALUES (?, ?, ?, ?)').run(account, 'email_canon', hash, now)
    }
  }

  function isRecentAccount(account: string, now = Date.now(), prof?: ProfileRow | null): boolean {
    const p = prof !== undefined ? prof : profileOf(account)
    if (p?.created_at && p.created_at > 0) return now - p.created_at < RECENT_ACCOUNT_MS
    return false
  }

  return { profileOf, accountCreatedAt, recordProfile, ipsOf, isRecentAccount }
}
