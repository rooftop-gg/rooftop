import { createHmac } from 'node:crypto'
import { hashIpToken, hashSubnetToken, IP_TTL_MS, normalizeIp, subnetOf } from './keys'
import type { Office } from './types'

const NEW_ACCOUNT_MS = 86400_000

/** What a connection leaves (salted IP/network fingerprint, device), and Auto-Shield: a new account that shares one with someone sanctioned is hidden. */
export const openSignals = (office: Office) => {
  const { db, hooks, salt, ipKeys, shadowMap, exemptSet } = office

  function recordSignal(account: string, kind: 'ip' | 'device', rawValue: string | null | undefined): { autoShadowbanned: boolean } {
    const clean = kind === 'ip' ? normalizeIp(rawValue ?? '') : (rawValue ?? '').trim()
    if (!account || !clean) return { autoShadowbanned: false }
    const now = Date.now()
    const persistedFirst = db.query('SELECT first_seen FROM account_first_seen WHERE account = ?').get(account) as { first_seen: number } | null
    const sigFirst = db.query('SELECT MIN(seen) AS first_seen FROM account_signals WHERE account = ?').get(account) as { first_seen: number | null } | null
    const prof = office.profiles.profileOf(account)
    const firstCandidates = [
      persistedFirst?.first_seen,
      sigFirst?.first_seen,
      prof?.created_at && prof.created_at > 0 ? prof.created_at : null,
    ].filter((v): v is number => typeof v === 'number' && v > 0)
    const firstSeen = firstCandidates.length > 0 ? Math.min(...firstCandidates) : now
    db.query(
      `INSERT INTO account_first_seen (account, first_seen) VALUES (?, ?)
       ON CONFLICT (account) DO UPDATE SET first_seen = MIN(account_first_seen.first_seen, excluded.first_seen)`,
    ).run(account, firstSeen)
    let matchHashes: string[]
    if (kind === 'ip') {
      const keys = ipKeys(now)
      const rawSubnet = subnetOf(clean)
      matchHashes = keys.active.map((k) => createHmac('sha256', k).update(`ip:${clean}`).digest('hex').slice(0, 32))
      const insSig = db.query('INSERT OR REPLACE INTO account_signals (account, kind, hash, seen) VALUES (?, ?, ?, ?)')
      for (const h of matchHashes) insSig.run(account, 'ip', h, now)
      if (rawSubnet) {
        // Also record subnet signals across current + overlap keys so /24 & /64 alt links survive epoch boundaries.
        for (const k of keys.active) {
          const sh = createHmac('sha256', k).update(`subnet:${rawSubnet}`).digest('hex').slice(0, 32)
          insSig.run(account, 'subnet', sh, now)
        }
      }
      const ipToken = hashIpToken(clean, keys.current)
      const subnetToken = hashSubnetToken(rawSubnet, keys.current)
      db.query(
        `INSERT INTO account_ips (account, ip, subnet, first_seen, last_seen, hits)
         VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT (account, ip) DO UPDATE SET
           subnet = CASE WHEN excluded.subnet != '' THEN excluded.subnet ELSE account_ips.subnet END,
           last_seen = excluded.last_seen,
           hits = account_ips.hits + 1`,
      ).run(account, ipToken, subnetToken, now, now)
      if (now % 50 === 0) {
        const cutoff = now - IP_TTL_MS
        db.query('DELETE FROM account_ips WHERE last_seen < ?').run(cutoff)
        db.query("DELETE FROM account_signals WHERE kind IN ('ip', 'subnet') AND seen < ?").run(cutoff)
      }
    } else {
      const hash = createHmac('sha256', salt).update(`${kind}:${clean}`).digest('hex').slice(0, 32)
      matchHashes = [hash]
      db.query('INSERT OR REPLACE INTO account_signals (account, kind, hash, seen) VALUES (?, ?, ?, ?)').run(
        account,
        kind,
        hash,
        now,
      )
    }

    if (office.sanctions.isShadowbanned(account) || exemptSet.has(account) || office.team.effectiveRole(account) !== 'user' || !office.sanctions.getAutoShield()) {
      return { autoShadowbanned: false }
    }
    // Composite SOTA rule: IP-only auto-shadowban applies only to accounts created/first-seen within the last 24h.
    if (kind === 'ip' && now - firstSeen >= NEW_ACCOUNT_MS) {
      return { autoShadowbanned: false }
    }
    const minSeen = kind === 'ip' ? now - IP_TTL_MS : 0
    const placeholders = matchHashes.map(() => '?').join(', ')
    const peers = db.query(
      `SELECT DISTINCT account FROM account_signals WHERE kind = ? AND hash IN (${placeholders}) AND account <> ? AND seen >= ?`,
    ).all(kind, ...matchHashes, account, minSeen) as { account: string }[]
    const sanctioned = peers.find((p) => hooks.isBarred(p.account) || office.sanctions.isShadowbanned(p.account))
    if (!sanctioned) return { autoShadowbanned: false }

    const linkedName = hooks.nameOf(sanctioned.account) || sanctioned.account
    const reason = `Auto-Shield: signal ${kind} lie a ${linkedName}`
    db.query('INSERT OR REPLACE INTO shadowbans (account, reason, by_account, at, until) VALUES (?, ?, ?, ?, 0)').run(
      account,
      reason,
      'system',
      now,
    )
    shadowMap.set(account, 0)
    office.audit.recordAudit('system', 'user.auto_shadowban', account, reason, { kind, linkedTo: sanctioned.account })
    hooks.onShadowbanChanged?.(account, true)
    return { autoShadowbanned: true }
  }

  return { recordSignal }
}
