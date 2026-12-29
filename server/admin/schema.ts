import { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { EARLY_26_BADGE, EARLY_26_CRATE, O4B_BADGE, O4B_CRATE, WEREWOLF_BADGE, WEREWOLF_CRATE } from '../../shared/badges'

/** The back office's file (admin.db): its tables, and what each version moved in them. */
export const openSchema = (dbPath: string): Database => {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new Database(dbPath, { create: true })
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -8000;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_roles (
      account TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'user',
      permissions TEXT NOT NULL DEFAULT '{}',
      updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shadowbans (
      account TEXT PRIMARY KEY,
      reason TEXT,
      by_account TEXT NOT NULL,
      at INTEGER NOT NULL,
      until INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS isolations (
      a TEXT NOT NULL,
      b TEXT NOT NULL,
      reason TEXT,
      by_account TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (a, b)
    );
    CREATE TABLE IF NOT EXISTS account_signals (
      account TEXT NOT NULL,
      kind TEXT NOT NULL,
      hash TEXT NOT NULL,
      seen INTEGER NOT NULL,
      PRIMARY KEY (account, kind, hash)
    );
    CREATE INDEX IF NOT EXISTS account_signals_hash ON account_signals (kind, hash);
    CREATE TABLE IF NOT EXISTS account_first_seen (
      account TEXT PRIMARY KEY,
      first_seen INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_profiles (
      account TEXT PRIMARY KEY,
      email TEXT,
      canonical_email TEXT,
      created_at INTEGER NOT NULL DEFAULT 0,
      location TEXT,
      os TEXT,
      updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS account_profiles_canon ON account_profiles (canonical_email);
    CREATE INDEX IF NOT EXISTS account_profiles_created ON account_profiles (created_at DESC);
    CREATE TABLE IF NOT EXISTS account_ips (
      account TEXT NOT NULL,
      ip TEXT NOT NULL,
      subnet TEXT NOT NULL DEFAULT '',
      first_seen INTEGER NOT NULL,
      last_seen INTEGER NOT NULL,
      hits INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (account, ip)
    );
    CREATE INDEX IF NOT EXISTS account_ips_ip ON account_ips (ip);
    CREATE INDEX IF NOT EXISTS account_ips_subnet ON account_ips (subnet);
    CREATE TABLE IF NOT EXISTS account_handle_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account TEXT NOT NULL,
      old_handle TEXT NOT NULL,
      new_handle TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS account_handle_history_acc ON account_handle_history (account, at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS account_handle_history_old ON account_handle_history (old_handle COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS admin_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_sessions (
      key TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      sid TEXT NOT NULL,
      proved_at INTEGER,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS admin_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_account TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      target_account TEXT,
      target_name TEXT,
      reason TEXT,
      meta TEXT,
      created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS admin_audit_created ON admin_audit (created DESC);
    CREATE TABLE IF NOT EXISTS auto_shield_exempt (
      account TEXT PRIMARY KEY,
      by_account TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS account_badges (
      account TEXT NOT NULL,
      badge TEXT NOT NULL,
      earned_at INTEGER NOT NULL,
      equipped INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (account, badge)
    );
    CREATE TABLE IF NOT EXISTS account_loot (
      id TEXT PRIMARY KEY,
      account TEXT NOT NULL,
      kind TEXT NOT NULL,
      reward_type TEXT NOT NULL,
      reward_id TEXT NOT NULL,
      granted_at INTEGER NOT NULL,
      opened_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS account_loot_unique ON account_loot (account, kind, reward_id);
    CREATE INDEX IF NOT EXISTS account_loot_account ON account_loot (account, opened_at);
    CREATE TABLE IF NOT EXISTS game_submissions (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      handle TEXT NOT NULL,
      slug TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT NOT NULL,
      revision INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      history TEXT NOT NULL,
      UNIQUE (owner, slug)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS game_submissions_published ON game_submissions (slug) WHERE status = 'published';
    CREATE INDEX IF NOT EXISTS game_submissions_updated ON game_submissions (updated DESC);
  `)
  if (!db.query("SELECT 1 FROM pragma_table_info('shadowbans') WHERE name = 'until'").get()) {
    db.exec('ALTER TABLE shadowbans ADD COLUMN until INTEGER NOT NULL DEFAULT 0')
  }
  if (!db.query("SELECT 1 FROM pragma_table_info('account_badges') WHERE name = 'equipped'").get()) {
    db.exec('ALTER TABLE account_badges ADD COLUMN equipped INTEGER NOT NULL DEFAULT 1')
  }
  // One-time migration: convert early26 badges granted directly before the Lootbox system existed
  // into unopened Early Adopter '26 crates so every early adopter gets to unbox their reward.
  if (!db.query("SELECT 1 FROM admin_settings WHERE key = 'loot_early26_migrated_v1'").get()) {
    db.transaction(() => {
      const legacy = db.query('SELECT account, earned_at FROM account_badges WHERE badge = ?').all(EARLY_26_BADGE) as { account: string; earned_at: number }[]
      const ins = db.query(
        'INSERT OR IGNORE INTO account_loot (id, account, kind, reward_type, reward_id, granted_at, opened_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      )
      const del = db.query('DELETE FROM account_badges WHERE account = ? AND badge = ?')
      for (const row of legacy) {
        ins.run(`crate_${randomBytes(8).toString('hex')}`, row.account, EARLY_26_CRATE, 'badge', EARLY_26_BADGE, row.earned_at)
        del.run(row.account, EARLY_26_BADGE)
      }
      db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('loot_early26_migrated_v1', '1')").run()
    })()
  }
  // One-time migration: convert game badges (Out 4 Blood, Werewolf) granted directly before they
  // used collector crates into unopened crates so every achiever experiences opening them in Rooftop.
  if (!db.query("SELECT 1 FROM admin_settings WHERE key = 'loot_game_badges_migrated_v1'").get()) {
    db.transaction(() => {
      const ins = db.query(
        'INSERT OR IGNORE INTO account_loot (id, account, kind, reward_type, reward_id, granted_at, opened_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      )
      const del = db.query('DELETE FROM account_badges WHERE account = ? AND badge = ?')
      const hasOpened = db.query('SELECT 1 FROM account_loot WHERE account = ? AND reward_id = ? AND opened_at IS NOT NULL LIMIT 1')
      for (const { badgeId, crateKind } of [
        { badgeId: O4B_BADGE, crateKind: O4B_CRATE },
        { badgeId: WEREWOLF_BADGE, crateKind: WEREWOLF_CRATE },
      ]) {
        const legacy = db.query('SELECT account, earned_at FROM account_badges WHERE badge = ?').all(badgeId) as { account: string; earned_at: number }[]
        for (const row of legacy) {
          if (hasOpened.get(row.account, badgeId)) continue
          ins.run(`crate_${randomBytes(8).toString('hex')}`, row.account, crateKind, 'badge', badgeId, row.earned_at)
          del.run(row.account, badgeId)
        }
      }
      db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('loot_game_badges_migrated_v1', '1')").run()
    })()
  }
  return db
}
