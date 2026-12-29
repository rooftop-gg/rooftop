import { createHmac, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { hashIpToken, hashSubnetToken, IP_TTL_MS, isHashedIp, isHashedSubnet, pairKey, subnetOf } from './keys'
import { openSchema } from './schema'
import type { AdminHooks } from './types'

export interface ActiveIpKeys {
  current: string
  prev: string | null
  legacy: string | null
  active: string[]
}

/** What the back office holds while it is open: its file, and what every message sent has to check, kept in memory. */
export const openState = (dbPath: string, hooks: AdminHooks) => {
  const db = openSchema(dbPath)
  const loadOrCreateSalt = (): string => {
    const explicit = (hooks.signalSalt || process.env.ROOFTOP_ADMIN_SALT || '').trim()
    if (explicit) return explicit
    const legacyRow = db.query("SELECT value FROM admin_settings WHERE key = 'admin_salt'").get() as { value: string } | null
    if (dbPath !== ':memory:') {
      const keyFile = join(dirname(dbPath), '.admin.salt')
      if (existsSync(keyFile)) {
        const fromFile = readFileSync(keyFile, 'utf8').trim()
        if (fromFile) {
          if (legacyRow) db.query("DELETE FROM admin_settings WHERE key = 'admin_salt'").run()
          return fromFile
        }
      }
      const chosen = legacyRow?.value?.trim() || randomBytes(32).toString('hex')
      writeFileSync(keyFile, `${chosen}\n`, { mode: 0o600 })
      if (legacyRow) db.query("DELETE FROM admin_settings WHERE key = 'admin_salt'").run()
      return chosen
    }
    if (legacyRow?.value) return legacyRow.value
    const generated = randomBytes(32).toString('hex')
    db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('admin_salt', ?)").run(generated)
    return generated
  }
  const salt = loadOrCreateSalt()

  let ipEpochSecret = ''
  let ipEpochAt = 0
  let ipPrevSecret = ''
  let ipPrevAt = 0
  let legacySaltUntil = 0
  let epochLoaded = false

  const deriveEpochKey = (epochSecret: string): string =>
    createHmac('sha256', salt).update(`ip-epoch:${epochSecret}`).digest('hex')

  const backfillFirstSeen = () => {
    db.query(
      `INSERT INTO account_first_seen (account, first_seen)
       SELECT account, MIN(ts) FROM (
         SELECT account, MIN(seen) AS ts FROM account_signals GROUP BY account
         UNION ALL
         SELECT account, MIN(first_seen) AS ts FROM account_ips GROUP BY account
       )
       WHERE ts > 0
       GROUP BY account
       ON CONFLICT(account) DO UPDATE SET first_seen = MIN(account_first_seen.first_seen, excluded.first_seen)`,
    ).run()
  }

  /**
   * Rotating 14-day keyed HMAC secrets for IP and subnet anti-abuse fingerprints.
   * Combines the out-of-DB `salt` (`ROOFTOP_ADMIN_SALT` or 0600 `.admin.salt`) with an automatically rotated
   * 14-day epoch secret, retaining one previous-epoch overlap key until all rows hashed under it expire (>14d)
   * so boundary crossings never blind Auto-Shield, alt correlation, or Owner IP search.
   */
  const ipKeys = (now = Date.now()): ActiveIpKeys => {
    if (!epochLoaded) {
      const readSetting = (key: string): string =>
        ((db.query('SELECT value FROM admin_settings WHERE key = ?').get(key) as { value: string } | null)?.value ?? '').trim()
      ipEpochSecret = readSetting('ip_hmac_epoch')
      ipEpochAt = Number(readSetting('ip_hmac_epoch_at')) || 0
      ipPrevSecret = readSetting('ip_hmac_prev')
      ipPrevAt = Number(readSetting('ip_hmac_prev_at')) || 0
      legacySaltUntil = Number(readSetting('ip_legacy_salt_until')) || 0
      epochLoaded = true
    }
    if (!ipEpochSecret || !ipEpochAt) {
      // First boot with epoch rotation: if unexpired legacy static-salt IP signals exist, keep a 14-day read/bridge window.
      const hasLegacyIpSignals = !!db.query("SELECT 1 FROM account_signals WHERE kind = 'ip' AND seen >= ? LIMIT 1").get(now - IP_TTL_MS)
      ipEpochSecret = randomBytes(32).toString('hex')
      ipEpochAt = now
      db.transaction(() => {
        db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('ip_hmac_epoch', ?)").run(ipEpochSecret)
        db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('ip_hmac_epoch_at', ?)").run(String(ipEpochAt))
        if (hasLegacyIpSignals) {
          legacySaltUntil = now + IP_TTL_MS
          db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('ip_legacy_salt_until', ?)").run(String(legacySaltUntil))
        }
      })()
    } else if (now - ipEpochAt >= IP_TTL_MS) {
      ipPrevSecret = ipEpochSecret
      ipPrevAt = ipEpochAt
      ipEpochSecret = randomBytes(32).toString('hex')
      ipEpochAt = now
      db.transaction(() => {
        backfillFirstSeen()
        db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('ip_hmac_prev', ?)").run(ipPrevSecret)
        db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('ip_hmac_prev_at', ?)").run(String(ipPrevAt))
        db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('ip_hmac_epoch', ?)").run(ipEpochSecret)
        db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('ip_hmac_epoch_at', ?)").run(String(ipEpochAt))
        db.query('DELETE FROM account_ips WHERE last_seen < ?').run(now - IP_TTL_MS)
        db.query("DELETE FROM account_signals WHERE kind IN ('ip', 'subnet') AND seen < ?").run(now - IP_TTL_MS)
      })()
    }
    if (ipPrevSecret && (!ipPrevAt || now - ipPrevAt >= 2 * IP_TTL_MS)) {
      ipPrevSecret = ''
      ipPrevAt = 0
      db.transaction(() => {
        db.query("DELETE FROM admin_settings WHERE key IN ('ip_hmac_prev', 'ip_hmac_prev_at')").run()
      })()
    }
    if (legacySaltUntil && now >= legacySaltUntil) {
      legacySaltUntil = 0
      db.query("DELETE FROM admin_settings WHERE key = 'ip_legacy_salt_until'").run()
    }
    const current = deriveEpochKey(ipEpochSecret)
    const prev = ipPrevSecret ? deriveEpochKey(ipPrevSecret) : null
    const legacy = legacySaltUntil > now ? salt : null
    const active = [current, ...(prev ? [prev] : []), ...(legacy ? [legacy] : [])]
    return { current, prev, legacy, active }
  }
  const ipKey = (now = Date.now()): string => ipKeys(now).current

  // Preserve non-PII first-seen timestamps BEFORE any 14-day IP/signal purge runs (so veteran accounts without profiles never reset to <24h).
  backfillFirstSeen()

  // Startup privacy scrub: purge expired IP records (> 14d) and hash any legacy raw IP/subnet rows in place.
  const bootNow = Date.now()
  const activeIpKey = ipKey(bootNow)
  db.transaction(() => {
    const cutoff = bootNow - IP_TTL_MS
    db.query('DELETE FROM account_ips WHERE last_seen < ?').run(cutoff)
    db.query("DELETE FROM account_signals WHERE kind IN ('ip', 'subnet') AND seen < ?").run(cutoff)
    const legacyRows = db.query(
      "SELECT account, ip, subnet, first_seen, last_seen, hits FROM account_ips WHERE ip NOT LIKE 'ip#%' OR (subnet != '' AND subnet NOT LIKE 'net#%')",
    ).all() as { account: string; ip: string; subnet: string; first_seen: number; last_seen: number; hits: number }[]
    if (legacyRows.length > 0) {
      const del = db.query('DELETE FROM account_ips WHERE account = ? AND ip = ?')
      const upsert = db.query(
        `INSERT INTO account_ips (account, ip, subnet, first_seen, last_seen, hits)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (account, ip) DO UPDATE SET
           subnet = CASE WHEN excluded.subnet != '' THEN excluded.subnet ELSE account_ips.subnet END,
           first_seen = MIN(account_ips.first_seen, excluded.first_seen),
           last_seen = MAX(account_ips.last_seen, excluded.last_seen),
           hits = account_ips.hits + excluded.hits`,
      )
      for (const row of legacyRows) {
        del.run(row.account, row.ip)
        const hIp = isHashedIp(row.ip) ? row.ip : hashIpToken(row.ip, activeIpKey)
        if (!hIp) continue
        const rawNet = row.subnet || (isHashedIp(row.ip) ? '' : subnetOf(row.ip))
        const hNet = rawNet ? (isHashedSubnet(rawNet) ? rawNet : hashSubnetToken(rawNet, activeIpKey)) : ''
        upsert.run(row.account, hIp, hNet, row.first_seen, row.last_seen, row.hits)
      }
    }
  })()

  const shadowMap = new Map<string, number>(
    (db.query('SELECT account, until FROM shadowbans').all() as { account: string; until: number }[]).map((r) => [r.account, r.until || 0]),
  )
  const isolatedSet = new Set<string>(
    (db.query('SELECT a, b FROM isolations').all() as { a: string; b: string }[]).map((r) => pairKey(r.a, r.b)),
  )
  const exemptSet = new Set<string>(
    (db.query('SELECT account FROM auto_shield_exempt').all() as { account: string }[]).map((r) => r.account),
  )
  const badgeSet = new Set<string>(
    (db.query('SELECT account, badge FROM account_badges WHERE equipped = 1').all() as { account: string; badge: string }[]).map((r) => `${r.account}\0${r.badge}`),
  )
  const ownedBadgeSet = new Set<string>(
    (db.query('SELECT account, badge FROM account_badges').all() as { account: string; badge: string }[]).map((r) => `${r.account}\0${r.badge}`),
  )
  const lootKeySet = new Set<string>(
    (db.query('SELECT account, kind, reward_id FROM account_loot').all() as { account: string; kind: string; reward_id: string }[]).map((r) => `${r.account}\0${r.kind}\0${r.reward_id}`),
  )
  return { db, hooks, salt, ipKey, ipKeys, shadowMap, isolatedSet, exemptSet, badgeSet, ownedBadgeSet, lootKeySet }
}
