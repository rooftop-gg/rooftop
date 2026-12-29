import { Database } from 'bun:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { sessionIdOf, tokenDigest } from './crypto'

/** How long an agent keeps the team's access before its owner is asked again. */
export const TEAM_AGENT_TTL = 30 * 24 * 3600 * 1000
/** How long an unverified password signup stays in `pending_signups` before auto-purge. */
export const PENDING_UNVERIFIED_TTL = 24 * 3600 * 1000
/** How long a mailbox-verified signup without a chosen username stays in `pending_signups` before auto-purge. */
export const PENDING_VERIFIED_TTL = 7 * 24 * 3600 * 1000
const RATE_TTL_MS = 24 * 3600 * 1000

/** Opens `${dataDir}/accounts.db` using the exact D1-compatible schema for zero-loss sovereign migration. */
export function openAccountDb(dbPath: string): Database {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath, { create: true })
  db.exec(
    'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000;',
  )
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT,
      name_key TEXT UNIQUE,
      lang TEXT,
      servers TEXT NOT NULL DEFAULT '[]',
      prefs TEXT,
      created_at INTEGER NOT NULL,
      utm_source TEXT,
      utm_medium TEXT,
      utm_campaign TEXT,
      password_hash TEXT,
      email_verified_at INTEGER,
      pair_revoked_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_account_users_name_key ON account_users (name_key);
    CREATE TABLE IF NOT EXISTS pending_signups (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      lang TEXT,
      servers TEXT NOT NULL DEFAULT '[]',
      prefs TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      utm_source TEXT,
      utm_medium TEXT,
      utm_campaign TEXT,
      password_hash TEXT,
      email_verified_at INTEGER,
      pair_revoked_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_pending_signups_expires ON pending_signups (expires_at);
    CREATE TABLE IF NOT EXISTS account_sessions (
      token TEXT PRIMARY KEY,
      id TEXT,
      user_id TEXT NOT NULL,
      label TEXT,
      kind TEXT,
      os TEXT,
      browser TEXT,
      version TEXT,
      location TEXT,
      scopes TEXT,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER,
      expires_at INTEGER NOT NULL,
      proved_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_account_sessions_user ON account_sessions (user_id);
    CREATE TABLE IF NOT EXISTS account_otps (
      email TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      sent_at INTEGER NOT NULL,
      prev_code TEXT,
      prev_expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS account_auth_events (
      day TEXT NOT NULL,
      event TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT '',
      lang TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, event, detail, platform, lang)
    );
    CREATE TABLE IF NOT EXISTS agent_pairings (
      poll_hash TEXT PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      scopes TEXT NOT NULL,
      status TEXT NOT NULL,
      approved_token TEXT,
      approved_sid TEXT,
      approved_user_id TEXT,
      approved_location TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_pending_deletes (
      account_id TEXT PRIMARY KEY,
      requested_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_rate_hits (
      key TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_account_rate_hits ON account_rate_hits (key, at);
    CREATE TABLE IF NOT EXISTS account_passkeys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      public_key TEXT NOT NULL,
      counter INTEGER NOT NULL DEFAULT 0,
      label TEXT,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      trusted INTEGER NOT NULL DEFAULT 0,
      created_sid TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_account_passkeys_user ON account_passkeys (user_id);
    CREATE TABLE IF NOT EXISTS account_passkey_challenges (
      challenge TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      user_id TEXT,
      rp_id TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );
  `)

  const addCol = (table: string, cols: Set<string>, col: string, def: string) => {
    if (cols.has(col)) return
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`)
  }
  const sessCols = new Set(
    (db.query("PRAGMA table_info('account_sessions')").all() as { name: string }[]).map((r) => r.name),
  )
  for (const [col, def] of [
    ['id', 'TEXT'],
    ['label', 'TEXT'],
    ['kind', 'TEXT'],
    ['os', 'TEXT'],
    ['browser', 'TEXT'],
    ['version', 'TEXT'],
    ['location', 'TEXT'],
    ['last_seen_at', 'INTEGER'],
    ['scopes', 'TEXT'],
    ['proved_at', 'INTEGER'],
  ] as const) {
    addCol('account_sessions', sessCols, col, def)
  }
  const pkCols = new Set((db.query("PRAGMA table_info('account_passkeys')").all() as { name: string }[]).map((r) => r.name))
  addCol('account_passkeys', pkCols, 'trusted', 'INTEGER NOT NULL DEFAULT 0')
  addCol('account_passkeys', pkCols, 'created_sid', 'TEXT')
  const userCols = new Set(
    (db.query("PRAGMA table_info('account_users')").all() as { name: string }[]).map((r) => r.name),
  )
  for (const [col, def] of [
    ['prefs', 'TEXT'],
    ['utm_source', 'TEXT'],
    ['utm_medium', 'TEXT'],
    ['utm_campaign', 'TEXT'],
    ['password_hash', 'TEXT'],
    ['email_verified_at', 'INTEGER'],
    ['pair_revoked_at', 'INTEGER NOT NULL DEFAULT 0'],
  ] as const) {
    addCol('account_users', userCols, col, def)
  }
  const pendingCols = new Set(
    (db.query("PRAGMA table_info('pending_signups')").all() as { name: string }[]).map((r) => r.name),
  )
  addCol('pending_signups', pendingCols, 'pair_revoked_at', 'INTEGER NOT NULL DEFAULT 0')
  const pairCols = new Set(
    (db.query("PRAGMA table_info('agent_pairings')").all() as { name: string }[]).map((r) => r.name),
  )
  for (const [col, def] of [
    ['approved_user_id', 'TEXT'],
    ['approved_location', 'TEXT'],
  ] as const) {
    addCol('agent_pairings', pairCols, col, def)
  }
  const otpCols = new Set(
    (db.query("PRAGMA table_info('account_otps')").all() as { name: string }[]).map((r) => r.name),
  )
  for (const [col, def] of [
    ['prev_code', 'TEXT'],
    ['prev_expires_at', 'INTEGER'],
  ] as const) {
    addCol('account_otps', otpCols, col, def)
  }

  // Startup hygiene: hash any legacy plaintext tokens in place and purge expired ephemeral rows.
  const now = Date.now()
  db.transaction(() => {
    // Existing OTP-only accounts created before `email_verified_at` existed were already mailbox-verified.
    db.query('UPDATE account_users SET email_verified_at = created_at WHERE email_verified_at IS NULL AND password_hash IS NULL').run()
    // An agent let in the team's work asks again every month, the ones connected before that rule too.
    db.query("UPDATE account_sessions SET expires_at = MIN(expires_at, created_at + ?) WHERE kind = 'agent' AND (',' || scopes || ',') LIKE '%,team,%'").run(TEAM_AGENT_TTL)
    const legacy = db
      .query("SELECT token, id FROM account_sessions WHERE token NOT LIKE 'sha256:%'")
      .all() as { token: string; id: string | null }[]
    const upd = db.query('UPDATE account_sessions SET token = ?, id = ? WHERE token = ?')
    const has = db.query('SELECT 1 AS ok FROM account_sessions WHERE token = ?')
    const del = db.query('DELETE FROM account_sessions WHERE token = ?')
    for (const row of legacy) {
      const hashed = tokenDigest(row.token)
      const sid = row.id || sessionIdOf(row.token)
      try {
        upd.run(hashed, sid, row.token)
      } catch {
        const exists = has.get(hashed) as { ok: number } | null
        if (exists?.ok === 1) del.run(row.token)
      }
    }
    // Migrate all legacy unnamed account_users rows into pending_signups with a fresh grace TTL
    // from startup (zero surprise data loss on deploy) and only delete after verified insertion.
    const unnamedRows = db
      .query(
        `SELECT u.id, u.email, u.lang, u.servers, u.prefs, u.created_at, u.utm_source, u.utm_medium, u.utm_campaign, u.password_hash, u.email_verified_at, COALESCE(u.pair_revoked_at, 0) AS pair_revoked_at
         FROM account_users u
         WHERE u.name IS NULL OR trim(u.name) = ''`,
      )
      .all() as {
      id: string
      email: string
      lang: string | null
      servers: string
      prefs: string | null
      created_at: number
      utm_source: string | null
      utm_medium: string | null
      utm_campaign: string | null
      password_hash: string | null
      email_verified_at: number | null
      pair_revoked_at: number
    }[]
    const insertPending = db.query(
      `INSERT OR IGNORE INTO pending_signups
       (id, email, lang, servers, prefs, created_at, expires_at, utm_source, utm_medium, utm_campaign, password_hash, email_verified_at, pair_revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    const deleteMovedUser = db.query('DELETE FROM account_users WHERE id = ?')
    for (const row of unnamedRows) {
      const ttl = row.email_verified_at != null ? PENDING_VERIFIED_TTL : PENDING_UNVERIFIED_TTL
      const expiresAt = now + ttl
      const res = insertPending.run(
        row.id,
        row.email,
        row.lang,
        row.servers || '[]',
        row.prefs,
        row.created_at,
        expiresAt,
        row.utm_source,
        row.utm_medium,
        row.utm_campaign,
        row.password_hash,
        row.email_verified_at,
        row.pair_revoked_at,
      )
      if (res.changes > 0) deleteMovedUser.run(row.id)
    }
    const expiredPending = db.query('SELECT id FROM pending_signups WHERE expires_at < ?').all(now) as { id: string }[]
    if (expiredPending.length > 0) {
      const delSess = db.query('DELETE FROM account_sessions WHERE user_id = ?')
      const delPk = db.query('DELETE FROM account_passkeys WHERE user_id = ?')
      const delCh = db.query('DELETE FROM account_passkey_challenges WHERE user_id = ?')
      const delPair = db.query('DELETE FROM agent_pairings WHERE approved_user_id = ?')
      const queueDel = db.query('INSERT OR IGNORE INTO account_pending_deletes (account_id, requested_at) VALUES (?, ?)')
      for (const p of expiredPending) {
        delSess.run(p.id)
        delPk.run(p.id)
        delCh.run(p.id)
        delPair.run(p.id)
        queueDel.run(p.id, now)
      }
      db.query('DELETE FROM pending_signups WHERE expires_at < ?').run(now)
    }
    db.query('DELETE FROM account_sessions WHERE expires_at < ?').run(now)
    db.query('DELETE FROM account_otps WHERE expires_at < ?').run(now)
    db.query('DELETE FROM agent_pairings WHERE expires_at < ?').run(now)
    db.query('DELETE FROM account_rate_hits WHERE at < ?').run(now - RATE_TTL_MS)
    const keepSinceDay = new Date(now - 90 * 24 * 3600 * 1000).toISOString().slice(0, 10)
    db.query('DELETE FROM account_auth_events WHERE day < ?').run(keepSinceDay)
  })()

  return db
}
