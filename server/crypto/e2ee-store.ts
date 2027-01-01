/**
 * Shared SQLite Persistent E2EE Delivery Service, Device KeyPackage Pool, and Opaque Account Vault.
 *
 * Used identically by:
 * - Home (`home.db`): 1:1 DMs, Group DMs, and per-account encrypted Key Vaults (`withVault: true`)
 * - Place (`place.db`): Opt-in Encrypted Private Channels (`withVault: false`)
 *
 * Zero external SaaS dependencies: 100% embedded SQLite, works identically on hosted and self-hosted servers.
 */

import type { Database } from 'bun:sqlite'
import {
  E2EE_KP_LOW_THRESHOLD,
  E2EE_MAX_DEVICES_PER_OWNER,
  E2EE_MAX_KPS_PER_DEVICE,
  E2EE_VAULT_WRAP_MAX_B64,
  encodeDeviceCredential,
  isValidCommitPayload,
  isValidDeviceId,
  isValidIdentityPub,
  isValidKeyPackageList,
  isValidScope,
  isValidSealedVaultBlob,
  type E2eeClientOp,
  type E2eeDeviceBundle,
  type E2eeMlsStoredEvent,
  type E2eeServerOp,
  type E2eeVaultRecord,
  type SealedVaultBlob,
} from '../../shared/e2ee'
import { openKtLog } from './kt-log'

const RATE_WINDOW_MS = 10_000
const RATE_MAX_OPS = 40
const KT_PROOF_RATE_MAX = 15
const SYNC_EVENTS_CAP = 200
const MAX_COMMITS_PER_SCOPE = 2000
const CRED_LIST_MAX = 64
const KP_LEASE_TTL_MS = 30_000
const KP_POP_WINDOW_MS = 60_000
const KP_POP_LIMIT_MEMBER = 6
const KP_POP_WINDOW_LIMITED_MS = 5 * 60_000
const KP_POP_LIMIT_LIMITED = 1
const KP_IDLE_DEVICE_MS = 30 * 86_400_000
const KP_IDLE_DEVICE_KEEP = 2
const KP_VACUUM_THRESHOLD = 500

/**
 * Reclaim excess and stale X-Wing KeyPackages across `e2ee_key_packages`:
 * - Deletes rows belonging to deleted or revoked devices.
 * - Trims every device above `E2EE_MAX_KPS_PER_DEVICE` to its newest rows.
 * - Trims devices idle for > 30 days down to `KP_IDLE_DEVICE_KEEP` newest rows (keeping offline invites intact).
 */
export function pruneKeyPackages(db: Database, now = Date.now(), allowVacuum = false): number {
  let deleted = 0
  db.transaction(() => {
    deleted += db
      .query(
        `DELETE FROM e2ee_key_packages
         WHERE NOT EXISTS (
           SELECT 1 FROM e2ee_devices d
           WHERE d.owner_id = e2ee_key_packages.owner_id AND d.device_id = e2ee_key_packages.device_id
         )
         OR EXISTS (
           SELECT 1 FROM e2ee_revoked_devices r
           WHERE r.owner_id = e2ee_key_packages.owner_id AND r.device_id = e2ee_key_packages.device_id
         )`,
      )
      .run().changes

    const hasChannels = !!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='channels'").get()
    if (hasChannels) {
      const chCols = db.query('PRAGMA table_info(channels)').all() as { name: string }[]
      const hasEncryptedCol = chCols.some((c) => c.name === 'encrypted')
      const hasEncryptedChannel = hasEncryptedCol
        ? !!db.query('SELECT 1 FROM channels WHERE encrypted = 1 LIMIT 1').get()
        : false
      const hasE2eeGroup = !!db.query('SELECT 1 FROM e2ee_groups LIMIT 1').get()
      if (!hasEncryptedChannel && !hasE2eeGroup) {
        deleted += db.query('DELETE FROM e2ee_key_packages').run().changes
      }
    }

    const overActive = db
      .query(
        `SELECT owner_id, device_id, COUNT(*) AS n
         FROM e2ee_key_packages
         GROUP BY owner_id, device_id
         HAVING n > ?`,
      )
      .all(E2EE_MAX_KPS_PER_DEVICE) as { owner_id: string; device_id: string; n: number }[]
    const trimStmt = db.query(
      `DELETE FROM e2ee_key_packages WHERE id IN (
         SELECT id FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ? ORDER BY id ASC LIMIT ?
       )`,
    )
    for (const row of overActive) {
      deleted += trimStmt.run(row.owner_id, row.device_id, row.n - E2EE_MAX_KPS_PER_DEVICE).changes
    }

    const idleCutoff = now - KP_IDLE_DEVICE_MS
    const overIdle = db
      .query(
        `SELECT kp.owner_id, kp.device_id, COUNT(*) AS n
         FROM e2ee_key_packages kp
         INNER JOIN e2ee_devices d ON d.owner_id = kp.owner_id AND d.device_id = kp.device_id
         WHERE d.updated_at < ?
         GROUP BY kp.owner_id, kp.device_id
         HAVING n > ?`,
      )
      .all(idleCutoff, KP_IDLE_DEVICE_KEEP) as { owner_id: string; device_id: string; n: number }[]
    for (const row of overIdle) {
      deleted += trimStmt.run(row.owner_id, row.device_id, row.n - KP_IDLE_DEVICE_KEEP).changes
    }
  })()
  if (allowVacuum) {
    if (deleted >= KP_VACUUM_THRESHOLD) {
      try {
        db.exec('VACUUM')
      } catch {
        // Non-fatal if another transaction holds a read snapshot during startup.
      }
    }
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // Non-fatal if another connection holds a WAL read mark during startup.
    }
  }
  return deleted
}

export function initE2eeTables(db: Database, withVault: boolean): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS e2ee_devices (
      owner_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      identity_pub TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, device_id)
    );
    CREATE INDEX IF NOT EXISTS e2ee_devices_by_owner ON e2ee_devices (owner_id);

    CREATE TABLE IF NOT EXISTS e2ee_key_packages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      kp_b64 TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS e2ee_kps_by_device ON e2ee_key_packages (owner_id, device_id, id);

    CREATE TABLE IF NOT EXISTS e2ee_groups (
      scope TEXT PRIMARY KEY,
      epoch INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      canonical_key TEXT,
      ledger_tracked INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS e2ee_mls_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scope TEXT NOT NULL,
      epoch INTEGER NOT NULL,
      kind TEXT NOT NULL,
      sender_owner TEXT NOT NULL,
      sender_device TEXT NOT NULL,
      payload_b64 TEXT NOT NULL,
      target_credential TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS e2ee_events_by_scope_epoch ON e2ee_mls_events (scope, epoch, id);
    CREATE INDEX IF NOT EXISTS e2ee_events_by_target ON e2ee_mls_events (scope, target_credential, id);

    CREATE TABLE IF NOT EXISTS e2ee_group_members (
      scope TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      PRIMARY KEY (scope, owner_id, device_id)
    );
    CREATE INDEX IF NOT EXISTS e2ee_group_members_by_owner ON e2ee_group_members (owner_id, device_id);

    CREATE TABLE IF NOT EXISTS e2ee_pending_revocations (
      scope TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      device_id TEXT NOT NULL DEFAULT '*',
      reason TEXT NOT NULL DEFAULT 'revoke',
      created_at INTEGER NOT NULL,
      PRIMARY KEY (scope, owner_id, device_id)
    );

    CREATE TABLE IF NOT EXISTS e2ee_revoked_devices (
      owner_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      revoked_at INTEGER NOT NULL,
      PRIMARY KEY (owner_id, device_id)
    );
  `)
  const grpCols = db.query('PRAGMA table_info(e2ee_groups)').all() as { name: string }[]
  if (!grpCols.some((c) => c.name === 'canonical_key')) {
    db.exec('ALTER TABLE e2ee_groups ADD COLUMN canonical_key TEXT')
  }
  if (!grpCols.some((c) => c.name === 'ledger_tracked')) {
    db.exec('ALTER TABLE e2ee_groups ADD COLUMN ledger_tracked INTEGER NOT NULL DEFAULT 0')
  }
  const pendCols = db.query('PRAGMA table_info(e2ee_pending_revocations)').all() as { name: string }[]
  if (pendCols.length > 0 && !pendCols.some((c) => c.name === 'device_id')) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE e2ee_pending_revocations_v2 (
          scope TEXT NOT NULL,
          owner_id TEXT NOT NULL,
          device_id TEXT NOT NULL DEFAULT '*',
          reason TEXT NOT NULL DEFAULT 'revoke',
          created_at INTEGER NOT NULL,
          PRIMARY KEY (scope, owner_id, device_id)
        );
        INSERT OR IGNORE INTO e2ee_pending_revocations_v2 (scope, owner_id, device_id, reason, created_at)
        SELECT scope, owner_id, '*', 'revoke', created_at FROM e2ee_pending_revocations;
        DROP TABLE e2ee_pending_revocations;
        ALTER TABLE e2ee_pending_revocations_v2 RENAME TO e2ee_pending_revocations;
      `)
    })()
  } else if (pendCols.length > 0 && !pendCols.some((c) => c.name === 'reason')) {
    db.exec("ALTER TABLE e2ee_pending_revocations ADD COLUMN reason TEXT NOT NULL DEFAULT 'revoke'")
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS e2ee_groups_by_canonical_key ON e2ee_groups (canonical_key) WHERE canonical_key IS NOT NULL')
  if (withVault) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS e2ee_vaults (
        account TEXT PRIMARY KEY,
        version INTEGER NOT NULL DEFAULT 0,
        prf_cred_id TEXT,
        wrapped_prf TEXT,
        wrapped_recovery TEXT,
        keyring TEXT,
        updated_at INTEGER NOT NULL
      );
    `)
  }
  pruneKeyPackages(db, Date.now(), true)
}

export interface E2eeScopeAuth {
  /** Authorized owner IDs (account IDs on Home, member IDs on Place) belonging to this conversation/channel. */
  members: string[]
  /** Strict expected scope string bound to the server's origin, preventing scope forking. */
  expectedScope?: string
  /** True ONLY when `expectedScope` came from a statically configured server origin (e.g. `ROOFTOP_URL`), never an HTTP `Host` header. */
  authoritativeScope?: boolean
  /** Canonical conversation/channel key preventing a malicious client from forking one target into parallel scope chains. */
  canonicalKey?: string
  /** True when the caller is a non-friend (e.g. DM request): enforces strict 1-KP-per-5m anti-drain quota. */
  limited?: boolean
  /** Target identifier shown to `recipientOwner` (e.g. peer account ID for 1:1 DM, group/channel ID otherwise). */
  targetFor(recipientOwner: string): string
}

export interface E2eeStoreOptions<Ctx> {
  db: Database
  withVault: boolean
  authorizeScope(ctx: Ctx, callerOwner: string, scope: string, target: string): E2eeScopeAuth | null
  sendDirect(ctx: Ctx, op: E2eeServerOp): void
  sendToOwner(ownerId: string, op: E2eeServerOp): void
  /** Lookup of the caller's active deviceId bound to `ctx` (required for `commit`). */
  deviceOf?(ctx: Ctx): string | null
  /** Optional static canonical origin for Key Transparency STHs/leaves (e.g. `https://new.rooftop.gg`). */
  ktOrigin?: string
  /** Optional `0600` keyfile path for persisting the Ed25519 Key Transparency signing key outside SQLite. */
  ktKeyPath?: string
  /** Resolve the authoritative server origin for a live connection when `ktOrigin` is dynamic (local dev/tests). */
  originOf?(ctx: Ctx): string | undefined
  /** Authorize whether `callerOwner` may fetch Key Transparency proofs for `targetOwner` (defaults to self-only if omitted). */
  authorizeKtOwner?(ctx: Ctx, callerOwner: string, targetOwner: string): boolean
  /** Invoked ONLY after `publish_device` passes validation, rate limits, and per-owner device cap. */
  onDevicePublished?(ctx: Ctx, deviceId: string): void
  /** Invoked when a device is revoked so live sockets clear `e2eeDeviceId`. */
  onDeviceRevoked?(ownerId: string, deviceId: string): void
  /** When false (e.g. a plain Place server with zero encrypted channels), skip storing KeyPackages while preserving device/KT registration. */
  acceptKeyPackages?(): boolean
}

function readTlsVarint(buf: Buffer, offset: number): { len: number; next: number } | null {
  if (offset >= buf.length) return null
  const first = buf[offset]!
  const prefix = first >> 6
  if (prefix === 0) return { len: first & 0x3f, next: offset + 1 }
  if (prefix === 1) {
    if (offset + 2 > buf.length) return null
    return { len: ((first & 0x3f) << 8) | buf[offset + 1]!, next: offset + 2 }
  }
  if (prefix === 2) {
    if (offset + 4 > buf.length) return null
    const val = (((first & 0x3f) * 0x1000000) + ((buf[offset + 1]! << 16) | (buf[offset + 2]! << 8) | buf[offset + 3]!)) >>> 0
    return { len: val, next: offset + 4 }
  }
  return null
}

/**
 * Syntactically validate the RFC 9420 MLS `PrivateMessage` Commit header at the Delivery Service
 * (`version == mls10 (0x0001)`, `wire_format == mls_private_message (0x0002)`, `group_id == scope`,
 * `epoch == expectedEpoch`, `content_type == commit (0x03)`). Because commits use pure ciphertext
 * (`PrivateMessage`), the untrusted DS cannot cryptographically verify encrypted commit interiors
 * (only group members can); this header check rejects obvious garbage, wrong-scope, or wrong-epoch
 * submissions before advancing the epoch counter.
 */
export function isValidMlsPrivateCommitFrame(
  commitB64: string,
  expectedScope: string,
  expectedEpoch: number,
): boolean {
  const buf = Buffer.from(commitB64, 'base64')
  if (buf.length < 18) return false
  if (buf.readUInt16BE(0) !== 0x0001) return false // ProtocolVersion::mls10
  if (buf.readUInt16BE(2) !== 0x0002) return false // WireFormat::mls_private_message
  const gid = readTlsVarint(buf, 4)
  if (!gid || gid.next + gid.len + 9 > buf.length) return false
  const scopeBytes = Buffer.from(expectedScope, 'utf8')
  if (gid.len !== scopeBytes.length) return false
  if (!buf.subarray(gid.next, gid.next + gid.len).equals(scopeBytes)) return false
  const epochOff = gid.next + gid.len
  const epochBig = buf.readBigUInt64BE(epochOff)
  if (epochBig !== BigInt(expectedEpoch)) return false
  const contentType = buf[epochOff + 8]!
  return contentType === 0x03 // ContentType::commit
}

/** Structurally validate RFC 9420 MLS `Welcome` framing (`mls10`, `wire_format == 0x0003`). */
export function isValidMlsWelcomeFrame(welcomeB64: string): boolean {
  const buf = Buffer.from(welcomeB64, 'base64')
  if (buf.length < 16) return false
  return buf.readUInt16BE(0) === 0x0001 && buf.readUInt16BE(2) === 0x0003
}

function parseCredentialPair(cred: string): { ownerId: string; deviceId: string } | null {
  const idx = cred.indexOf(':')
  if (idx <= 0) return null
  const accLen = Number(cred.slice(0, idx))
  if (!Number.isSafeInteger(accLen) || accLen <= 0 || accLen > 128) return null
  const buf = new TextEncoder().encode(cred.slice(idx + 1))
  if (buf.length < accLen + 3 || buf[accLen] !== 0x3a) return null
  const ownerId = new TextDecoder().decode(buf.subarray(0, accLen))
  const afterAcc = new TextDecoder().decode(buf.subarray(accLen + 1))
  const idx2 = afterAcc.indexOf(':')
  if (idx2 <= 0) return null
  const devLen = Number(afterAcc.slice(0, idx2))
  if (!Number.isSafeInteger(devLen) || devLen <= 0 || devLen > 128) return null
  const devBuf = new TextEncoder().encode(afterAcc.slice(idx2 + 1))
  if (devBuf.length !== devLen) return null
  return { ownerId, deviceId: new TextDecoder().decode(devBuf) }
}

function parseCredentialOwner(cred: string): string | null {
  return parseCredentialPair(cred)?.ownerId ?? null
}

function parseBlob(raw: string | null): SealedVaultBlob | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    return isValidSealedVaultBlob(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export function openE2eeStore<Ctx>(opts: E2eeStoreOptions<Ctx>) {
  const { db, withVault, authorizeScope, sendDirect, sendToOwner } = opts
  const ktLog = openKtLog({
    db,
    ...(opts.ktOrigin ? { origin: opts.ktOrigin } : {}),
    ...(opts.ktKeyPath ? { keyPath: opts.ktKeyPath } : {}),
  })
  const rateHits = new Map<string, number[]>()
  /** Short-lived KP lease cache so repeated `fetch_devices` calls for the same scope/device do not drain peers' pools. */
  const kpLeases = new Map<string, { kp: string; expiresAt: number }>()
  /** Per-(caller, targetOwner, targetDevice) pop timestamps to prevent KP pool drainage across scopes. */
  const kpPopHits = new Map<string, number[]>()

  function sendErr(
    ctx: Ctx,
    code: Extract<E2eeServerOp, { op: 'e2ee_error' }>['code'],
    optsErr?: { detail?: string; scope?: string; opName?: string },
  ): void {
    sendDirect(ctx, {
      op: 'e2ee_error',
      code,
      ...(optsErr?.detail ? { detail: optsErr.detail } : {}),
      ...(optsErr?.scope ? { scope: optsErr.scope } : {}),
      ...(optsErr?.opName ? { opName: optsErr.opName } : {}),
    })
  }

  function allowKpPop(callerOwner: string, targetOwner: string, targetDevice: string, limited: boolean): boolean {
    if (callerOwner === targetOwner) return true
    const now = Date.now()
    const win = limited ? KP_POP_WINDOW_LIMITED_MS : KP_POP_WINDOW_MS
    const lim = limited ? KP_POP_LIMIT_LIMITED : KP_POP_LIMIT_MEMBER
    const key = limited ? `lim|${callerOwner}|${targetOwner}` : `mem|${callerOwner}|${targetOwner}|${targetDevice}`
    const list = (kpPopHits.get(key) ?? []).filter((ts) => now - ts < win)
    if (list.length >= lim) {
      kpPopHits.set(key, list)
      return false
    }
    list.push(now)
    kpPopHits.set(key, list)
    if (kpPopHits.size > 5000) {
      for (const [k, v] of kpPopHits) {
        if (!v.length || now - v[v.length - 1]! >= KP_POP_WINDOW_LIMITED_MS) kpPopHits.delete(k)
      }
    }
    return true
  }

  function pruneKpLeases(now: number): void {
    if (kpLeases.size <= 5000) return
    for (const [k, v] of kpLeases) {
      if (v.expiresAt <= now) kpLeases.delete(k)
    }
  }

  /**
   * True when at least one currently active device among `members` belongs to `scope`'s persisted
   * membership ledger (`e2ee_group_members`). When `ledger_tracked = 1` on `e2ee_groups`, the ledger
   * is authoritative (even when empty after revocations or epoch gaps), preventing deadlocks. Only
   * pre-upgrade groups (`ledger_tracked = 0`) fall back to scanning surviving `e2ee_mls_events`.
   */
  function hasSurvivingGroupDevice(scope: string, members: string[]): boolean {
    if (!members.length) return false
    const inPlaceholders = members.map(() => '?').join(',')
    const ledgerHit = db
      .query(
        `SELECT 1 FROM e2ee_group_members m
         INNER JOIN e2ee_devices d ON d.owner_id = m.owner_id AND d.device_id = m.device_id
         WHERE m.scope = ? AND m.owner_id IN (${inPlaceholders})
         LIMIT 1`,
      )
      .get(scope, ...members)
    if (ledgerHit) return true
    const grpMeta = db
      .query('SELECT ledger_tracked FROM e2ee_groups WHERE scope = ?')
      .get(scope) as { ledger_tracked: number } | null
    if (grpMeta?.ledger_tracked === 1) return false
    const hasAnyLedger = db.query('SELECT 1 FROM e2ee_group_members WHERE scope = ? LIMIT 1').get(scope)
    if (hasAnyLedger) return false
    const active = db
      .query(`SELECT owner_id, device_id FROM e2ee_devices WHERE owner_id IN (${inPlaceholders})`)
      .all(...members) as { owner_id: string; device_id: string }[]
    if (!active.length) return false
    const activePairs = new Set(active.map((r) => `${r.owner_id}\0${r.device_id}`))
    const activeCreds = new Set(active.map((r) => encodeDeviceCredential(r.owner_id, r.device_id)))
    const rows = db
      .query('SELECT kind, sender_owner, sender_device, target_credential FROM e2ee_mls_events WHERE scope = ?')
      .all(scope) as { kind: string; sender_owner: string; sender_device: string; target_credential: string | null }[]
    for (const r of rows) {
      if (r.kind === 'commit' && activePairs.has(`${r.sender_owner}\0${r.sender_device}`)) return true
      if (r.kind === 'welcome' && r.target_credential && activeCreds.has(r.target_credential)) return true
    }
    return false
  }

  function allowRate(ownerId: string, maxOps = RATE_MAX_OPS): boolean {
    const now = Date.now()
    const list = (rateHits.get(ownerId) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS)
    if (list.length >= maxOps) {
      rateHits.set(ownerId, list)
      return false
    }
    list.push(now)
    rateHits.set(ownerId, list)
    if (rateHits.size > 5000) {
      for (const [k, v] of rateHits) {
        if (!v.length || now - v[v.length - 1]! >= RATE_WINDOW_MS) rateHits.delete(k)
      }
    }
    return true
  }

  /** Backfill `e2ee_group_members` from historical MLS events before upgrading a legacy `ledger_tracked = 0` group. */
  function backfillLedgerInTx(scope: string): void {
    const grp = db
      .query('SELECT ledger_tracked FROM e2ee_groups WHERE scope = ?')
      .get(scope) as { ledger_tracked: number } | null
    if (!grp || grp.ledger_tracked === 1) return
    const rows = db
      .query('SELECT kind, sender_owner, sender_device, target_credential FROM e2ee_mls_events WHERE scope = ?')
      .all(scope) as { kind: string; sender_owner: string; sender_device: string; target_credential: string | null }[]
    const ins = db.query(
      'INSERT OR IGNORE INTO e2ee_group_members (scope, owner_id, device_id) VALUES (?, ?, ?)',
    )
    for (const r of rows) {
      if (r.kind === 'commit' && isActiveDevice(r.sender_owner, r.sender_device)) {
        ins.run(scope, r.sender_owner, r.sender_device)
      } else if (r.kind === 'welcome' && r.target_credential) {
        const pair = parseCredentialPair(r.target_credential)
        if (pair && isActiveDevice(pair.ownerId, pair.deviceId)) {
          ins.run(scope, pair.ownerId, pair.deviceId)
        }
      }
    }
    db.query('UPDATE e2ee_groups SET ledger_tracked = 1 WHERE scope = ?').run(scope)
  }

  function readVaultChecked(
    account: string,
  ):
    | { kind: 'none' }
    | { kind: 'ok'; vault: E2eeVaultRecord }
    | { kind: 'corrupt'; version: number; corruptPrf: boolean; corruptRecovery: boolean; corruptKeyring: boolean } {
    if (!withVault) return { kind: 'none' }
    const row = db
      .query(
        'SELECT version, prf_cred_id, wrapped_prf, wrapped_recovery, keyring, updated_at FROM e2ee_vaults WHERE account = ?',
      )
      .get(account) as {
      version: number
      prf_cred_id: string | null
      wrapped_prf: string | null
      wrapped_recovery: string | null
      keyring: string | null
      updated_at: number
    } | null
    if (!row) return { kind: 'none' }
    const wrappedByPrf = parseBlob(row.wrapped_prf)
    const wrappedByRecovery = parseBlob(row.wrapped_recovery)
    const keyring = parseBlob(row.keyring)
    const corruptPrf = row.wrapped_prf !== null && !wrappedByPrf
    const corruptRecovery = row.wrapped_recovery !== null && !wrappedByRecovery
    const corruptKeyring = row.keyring !== null && !keyring
    if (corruptPrf || corruptRecovery || corruptKeyring) {
      return {
        kind: 'corrupt',
        version: row.version,
        corruptPrf,
        corruptRecovery,
        corruptKeyring,
      }
    }
    return {
      kind: 'ok',
      vault: {
        version: row.version,
        ...(row.prf_cred_id ? { prfCredId: row.prf_cred_id } : {}),
        ...(wrappedByPrf ? { wrappedByPrf } : {}),
        ...(wrappedByRecovery ? { wrappedByRecovery } : {}),
        ...(keyring ? { keyring } : {}),
        updatedAt: row.updated_at,
      },
    }
  }

  function targetFromScopeForOwner(scope: string, ownerId: string): string {
    const rest = scope.startsWith('rooftop-dm-v1:')
      ? scope.slice('rooftop-dm-v1:'.length)
      : scope.startsWith('rooftop-ch-v1:')
        ? scope.slice('rooftop-ch-v1:'.length)
        : ''
    if (!rest) return ''
    const colonIdx = rest.indexOf(':')
    if (colonIdx <= 0) return ''
    const len = Number(rest.slice(0, colonIdx))
    if (!Number.isSafeInteger(len) || len <= 0) return ''
    const afterLen = rest.slice(colonIdx + 1)
    const afterBytes = Buffer.from(afterLen, 'utf8')
    if (afterBytes.length < len + 2 || afterBytes[len] !== 0x3a) return ''
    const tail = afterBytes.subarray(len + 1).toString('utf8')
    if (scope.startsWith('rooftop-ch-v1:')) return tail
    if (tail.startsWith('g:')) return tail
    const parts = tail.split(':')
    if (parts.length === 2) {
      return parts[0] === ownerId ? parts[1]! : parts[0]!
    }
    return ''
  }

  function readVault(account: string): E2eeVaultRecord | null {
    const res = readVaultChecked(account)
    return res.kind === 'ok' ? res.vault : null
  }

  type RawEventRow = {
    id: number
    scope: string
    epoch: number
    kind: string
    sender_owner: string
    sender_device: string
    payload_b64: string
    target_credential: string | null
    created_at: number
  }

  function mapEventRow(r: RawEventRow): E2eeMlsStoredEvent {
    return {
      id: r.id,
      scope: r.scope,
      epoch: r.epoch,
      kind: r.kind === 'welcome' ? 'welcome' : 'commit',
      senderOwner: r.sender_owner,
      senderDevice: r.sender_device,
      payload: r.payload_b64,
      createdAt: r.created_at,
    }
  }

  function queryEventsForOwner(
    scope: string,
    ownerId: string,
    afterEpoch: number,
    deviceId?: string,
  ): E2eeMlsStoredEvent[] {
    const ownDevices = deviceId && isValidDeviceId(deviceId)
      ? [deviceId]
      : (db
          .query('SELECT device_id FROM e2ee_devices WHERE owner_id = ?')
          .all(ownerId) as { device_id: string }[]
        ).map((r) => r.device_id)
    const ownCreds = ownDevices.map((d) => encodeDeviceCredential(ownerId, d))

    // Initial bootstrap/join (`afterEpoch < 0`): fetch each own device's latest Welcome directly via
    // SQL (never starved behind 200+ commits or other devices' welcomes), then commits strictly after it.
    if (afterEpoch < 0) {
      const latestWelcomes: RawEventRow[] = []
      let minWelcomeEpoch: number | null = null
      for (const cred of ownCreds) {
        const w = db
          .query(
            `SELECT id, scope, epoch, kind, sender_owner, sender_device, payload_b64, target_credential, created_at
             FROM e2ee_mls_events
             WHERE scope = ? AND kind = 'welcome' AND target_credential = ?
             ORDER BY epoch DESC, id DESC
             LIMIT 1`,
          )
          .get(scope, cred) as RawEventRow | null
        if (w) {
          latestWelcomes.push(w)
          minWelcomeEpoch = minWelcomeEpoch === null ? w.epoch : Math.min(minWelcomeEpoch, w.epoch)
        }
      }
      const commitAfter = minWelcomeEpoch !== null ? minWelcomeEpoch : -1
      const commits = db
        .query(
          `SELECT id, scope, epoch, kind, sender_owner, sender_device, payload_b64, target_credential, created_at
           FROM e2ee_mls_events
           WHERE scope = ? AND kind = 'commit' AND epoch > ?
           ORDER BY epoch ASC, id ASC
           LIMIT ?`,
        )
        .all(scope, commitAfter, SYNC_EVENTS_CAP) as RawEventRow[]
      return [...latestWelcomes, ...commits]
        .sort((a, b) => a.epoch - b.epoch || a.id - b.id)
        .map(mapEventRow)
    }

    // Incremental sync (`afterEpoch >= 0`): filter welcomes by own credentials inside SQL BEFORE LIMIT
    // so a batch of 64 welcomes for other devices can never crowd out this device's welcome.
    const rows = ownCreds.length > 0
      ? (db
          .query(
            `SELECT id, scope, epoch, kind, sender_owner, sender_device, payload_b64, target_credential, created_at
             FROM e2ee_mls_events
             WHERE scope = ? AND epoch > ?
               AND (kind = 'commit' OR (kind = 'welcome' AND target_credential IN (${ownCreds.map(() => '?').join(',')})))
             ORDER BY epoch ASC, id ASC
             LIMIT ?`,
          )
          .all(scope, afterEpoch, ...ownCreds, SYNC_EVENTS_CAP) as RawEventRow[])
      : (db
          .query(
            `SELECT id, scope, epoch, kind, sender_owner, sender_device, payload_b64, target_credential, created_at
             FROM e2ee_mls_events
             WHERE scope = ? AND epoch > ? AND kind = 'commit'
             ORDER BY epoch ASC, id ASC
             LIMIT ?`,
          )
          .all(scope, afterEpoch, SYNC_EVENTS_CAP) as RawEventRow[])

    return rows.map(mapEventRow)
  }

  function clearScope(scope: string): void {
    db.transaction(() => {
      db.query('DELETE FROM e2ee_mls_events WHERE scope = ?').run(scope)
      db.query('DELETE FROM e2ee_group_members WHERE scope = ?').run(scope)
      db.query('DELETE FROM e2ee_pending_revocations WHERE scope = ?').run(scope)
      db.query('DELETE FROM e2ee_groups WHERE scope = ?').run(scope)
    })()
  }

  function clearScopesMatchingInTx(predicate: (scope: string) => boolean): void {
    const scopes = (db.query('SELECT scope FROM e2ee_groups').all() as { scope: string }[])
      .map((r) => r.scope)
      .filter(predicate)
    for (const s of scopes) {
      db.query('DELETE FROM e2ee_mls_events WHERE scope = ?').run(s)
      db.query('DELETE FROM e2ee_group_members WHERE scope = ?').run(s)
      db.query('DELETE FROM e2ee_pending_revocations WHERE scope = ?').run(s)
      db.query('DELETE FROM e2ee_groups WHERE scope = ?').run(s)
    }
  }

  function clearScopesMatching(predicate: (scope: string) => boolean): void {
    db.transaction(() => clearScopesMatchingInTx(predicate))()
  }

  function clearOwnerInTx(ownerId: string): { scope: string; peers: string[] }[] {
    const now = Date.now()
    const credPrefix = `${new TextEncoder().encode(ownerId).length}:${ownerId}:`
    const memberScopes = db
      .query('SELECT DISTINCT scope FROM e2ee_group_members WHERE owner_id = ?')
      .all(ownerId) as { scope: string }[]
    const affected: { scope: string; peers: string[] }[] = []
    const insRev = db.query(
      "INSERT OR REPLACE INTO e2ee_pending_revocations (scope, owner_id, device_id, reason, created_at) VALUES (?, ?, '*', 'revoke', ?)",
    )
    for (const { scope } of memberScopes) {
      backfillLedgerInTx(scope)
      insRev.run(scope, ownerId, now)
      const peers = (
        db
          .query('SELECT DISTINCT owner_id FROM e2ee_group_members WHERE scope = ? AND owner_id != ?')
          .all(scope, ownerId) as { owner_id: string }[]
      ).map((r) => r.owner_id)
      affected.push({ scope, peers })
    }
    const activeDevs = db
      .query('SELECT device_id FROM e2ee_devices WHERE owner_id = ?')
      .all(ownerId) as { device_id: string }[]
    for (const d of activeDevs) {
      ktLog.appendLeafInTx({
        ownerId,
        deviceId: d.device_id,
        event: 'revoke',
        identityPub: '',
        ts: now,
      })
    }
    db.query('DELETE FROM e2ee_key_packages WHERE owner_id = ?').run(ownerId)
    db.query('DELETE FROM e2ee_devices WHERE owner_id = ?').run(ownerId)
    db.query('DELETE FROM e2ee_revoked_devices WHERE owner_id = ?').run(ownerId)
    db.query('DELETE FROM e2ee_group_members WHERE owner_id = ?').run(ownerId)
    db.query("DELETE FROM e2ee_pending_revocations WHERE owner_id = ? AND reason = 'rejoin'").run(ownerId)
    db.query("DELETE FROM e2ee_mls_events WHERE kind = 'welcome' AND substr(target_credential, 1, ?) = ?").run(
      credPrefix.length,
      credPrefix,
    )
    if (withVault) db.query('DELETE FROM e2ee_vaults WHERE account = ?').run(ownerId)
    return affected
  }

  function clearOwner(ownerId: string): void {
    const affected = db.transaction(() => clearOwnerInTx(ownerId))()
    for (const { scope, peers } of affected) {
      for (const peerOwner of peers) {
        sendToOwner(peerOwner, { op: 'device_revoked', ownerId, deviceId: '*', scope })
      }
    }
  }

  /** Persist a durable pending MLS revocation or compaction rejoin request for `(scope, ownerId, deviceId)`. Returns true if newly recorded. */
  function recordPendingRevocation(
    scope: string,
    ownerId: string,
    deviceId = '*',
    reason: 'revoke' | 'rejoin' = 'revoke',
  ): boolean {
    const res = db
      .query(
        'INSERT OR IGNORE INTO e2ee_pending_revocations (scope, owner_id, device_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(scope, ownerId, deviceId, reason, Date.now())
    return res.changes > 0
  }

  function clearPendingRevocation(scope: string, ownerId: string, deviceId?: string): void {
    if (deviceId !== undefined) {
      db.query('DELETE FROM e2ee_pending_revocations WHERE scope = ? AND owner_id = ? AND device_id = ?').run(
        scope,
        ownerId,
        deviceId,
      )
    } else {
      db.query('DELETE FROM e2ee_pending_revocations WHERE scope = ? AND owner_id = ?').run(scope, ownerId)
    }
  }

  function pendingRevocationsForScope(scope: string): { ownerId: string; deviceId: string; reason: 'revoke' | 'rejoin' }[] {
    return (
      db
        .query('SELECT owner_id, device_id, reason FROM e2ee_pending_revocations WHERE scope = ?')
        .all(scope) as { owner_id: string; device_id: string; reason: string }[]
    ).map((r) => ({ ownerId: r.owner_id, deviceId: r.device_id, reason: r.reason === 'rejoin' ? 'rejoin' : 'revoke' }))
  }

  function allPendingRevocations(): { scope: string; ownerId: string; deviceId: string; reason: 'revoke' | 'rejoin' }[] {
    return (
      db
        .query('SELECT scope, owner_id, device_id, reason FROM e2ee_pending_revocations')
        .all() as { scope: string; owner_id: string; device_id: string; reason: string }[]
    ).map((r) => ({ scope: r.scope, ownerId: r.owner_id, deviceId: r.device_id, reason: r.reason === 'rejoin' ? 'rejoin' : 'revoke' }))
  }

  function pendingRevocationsForMember(memberOwnerId: string): { scope: string; ownerId: string; deviceId: string; reason: 'revoke' | 'rejoin' }[] {
    return (
      db
        .query(
          `SELECT DISTINCT p.scope, p.owner_id, p.device_id, p.reason
           FROM e2ee_pending_revocations p
           INNER JOIN e2ee_group_members m ON m.scope = p.scope AND m.owner_id = ?`,
        )
        .all(memberOwnerId) as { scope: string; owner_id: string; device_id: string; reason: string }[]
    ).map((r) => ({ scope: r.scope, ownerId: r.owner_id, deviceId: r.device_id, reason: r.reason === 'rejoin' ? 'rejoin' : 'revoke' }))
  }

  /** Remove pending Welcomes for `ownerId` inside matching scopes and return affected scope strings. */
  function clearMemberWelcomesForScopes(predicate: (scope: string) => boolean, ownerId: string): string[] {
    const scopes = (db.query('SELECT scope FROM e2ee_groups').all() as { scope: string }[])
      .map((r) => r.scope)
      .filter(predicate)
    if (!scopes.length) return []
    const credPrefix = `${new TextEncoder().encode(ownerId).length}:${ownerId}:`
    db.transaction(() => {
      for (const s of scopes) {
        db.query(
          "DELETE FROM e2ee_mls_events WHERE scope = ? AND kind = 'welcome' AND substr(target_credential, 1, ?) = ?",
        ).run(s, credPrefix.length, credPrefix)
      }
    })()
    return scopes
  }

  /** Return all distinct owner IDs that are recorded members (or ever committed/welcomed) in matching scopes. */
  function ownersInScopes(predicate: (scope: string) => boolean): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>()
    const scopes = (db.query('SELECT scope FROM e2ee_groups').all() as { scope: string }[])
      .map((r) => r.scope)
      .filter(predicate)
    for (const s of scopes) {
      const owners = new Set<string>()
      const memberRows = db
        .query('SELECT DISTINCT owner_id FROM e2ee_group_members WHERE scope = ?')
        .all(s) as { owner_id: string }[]
      for (const m of memberRows) owners.add(m.owner_id)
      const rows = db
        .query('SELECT sender_owner, target_credential FROM e2ee_mls_events WHERE scope = ?')
        .all(s) as { sender_owner: string; target_credential: string | null }[]
      for (const r of rows) {
        if (r.sender_owner) owners.add(r.sender_owner)
        if (r.target_credential) {
          const parsed = parseCredentialOwner(r.target_credential)
          if (parsed) owners.add(parsed)
        }
      }
      if (owners.size > 0) out.set(s, owners)
    }
    return out
  }

  function hasDevices(ownerId: string): boolean {
    return !!db.query('SELECT 1 FROM e2ee_devices WHERE owner_id = ? LIMIT 1').get(ownerId)
  }

  function isActiveDevice(ownerId: string, deviceId: string): boolean {
    if (!isValidDeviceId(deviceId)) return false
    return !!db.query('SELECT 1 FROM e2ee_devices WHERE owner_id = ? AND device_id = ? LIMIT 1').get(ownerId, deviceId)
  }

  function scopeBlockedByCanonicalKey(
    scope: string,
    canonicalKey?: string,
    expectedScope?: string,
    authoritativeScope?: boolean,
  ): boolean {
    if (!canonicalKey) return false
    if (authoritativeScope && expectedScope && expectedScope === scope) return false
    const existing = db
      .query('SELECT scope FROM e2ee_groups WHERE canonical_key = ?')
      .get(canonicalKey) as { scope: string } | null
    return existing !== null && existing.scope !== scope
  }

  function handle(ctx: Ctx, callerOwner: string, rawOp: E2eeClientOp): void {
    if (!rawOp || typeof rawOp !== 'object' || typeof rawOp.op !== 'string') {
      return sendErr(ctx, 'bad_request')
    }
    const opName = rawOp.op
    const opScope = 'scope' in rawOp && typeof rawOp.scope === 'string' ? rawOp.scope : undefined
    if (!allowRate(callerOwner)) {
      return sendErr(ctx, 'rate_limited', { scope: opScope, opName })
    }

    switch (rawOp.op) {
      case 'publish_device': {
        if (
          !isValidDeviceId(rawOp.deviceId)
          || !isValidIdentityPub(rawOp.identityPub)
          || !isValidKeyPackageList(rawOp.keyPackages)
        ) {
          return sendErr(ctx, 'bad_request', { detail: 'invalid device payload', opName })
        }
        const now = Date.now()
        const revoked = db
          .query('SELECT 1 FROM e2ee_revoked_devices WHERE owner_id = ? AND device_id = ? LIMIT 1')
          .get(callerOwner, rawOp.deviceId)
        if (revoked) {
          return sendErr(ctx, 'unauthorized', { detail: 'device_revoked', opName })
        }
        const originHint = opts.originOf?.(ctx)
        const result = db.transaction(() => {
          ktLog.backfillExistingDevicesInTx(originHint)
          const exists = db
            .query('SELECT identity_pub FROM e2ee_devices WHERE owner_id = ? AND device_id = ?')
            .get(callerOwner, rawOp.deviceId) as { identity_pub: string } | null
          if (!exists) {
            const cnt = (
              db
                .query('SELECT COUNT(*) AS n FROM e2ee_devices WHERE owner_id = ?')
                .get(callerOwner) as { n: number }
            ).n
            if (cnt >= E2EE_MAX_DEVICES_PER_OWNER) return null
          }
          const identityRotated = Boolean(exists && exists.identity_pub !== rawOp.identityPub)
          const shouldLogKt = !exists || identityRotated
          const rotatedScopes: { scope: string; owners: string[] }[] = []
          if (identityRotated) {
            // Reinstall reusing the same `deviceId` with a new signing key and lost MLS state:
            // purge stale KeyPackages, group membership rows, and old Welcomes, and record durable
            // `'rejoin'` notices so active peers evict the stale leaf and re-add the fresh device.
            const cred = encodeDeviceCredential(callerOwner, rawOp.deviceId)
            const scopeRows = db
              .query('SELECT DISTINCT scope FROM e2ee_group_members WHERE owner_id = ? AND device_id = ?')
              .all(callerOwner, rawOp.deviceId) as { scope: string }[]
            const insRejoin = db.query(
              "INSERT OR REPLACE INTO e2ee_pending_revocations (scope, owner_id, device_id, reason, created_at) VALUES (?, ?, ?, 'rejoin', ?)",
            )
            for (const { scope } of scopeRows) {
              backfillLedgerInTx(scope)
              insRejoin.run(scope, callerOwner, rawOp.deviceId, now)
              const owners = (
                db
                  .query('SELECT DISTINCT owner_id FROM e2ee_group_members WHERE scope = ?')
                  .all(scope) as { owner_id: string }[]
              ).map((r) => r.owner_id)
              rotatedScopes.push({ scope, owners })
            }
            db.query('DELETE FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ?').run(
              callerOwner,
              rawOp.deviceId,
            )
            db.query('DELETE FROM e2ee_group_members WHERE owner_id = ? AND device_id = ?').run(
              callerOwner,
              rawOp.deviceId,
            )
            db.query("DELETE FROM e2ee_mls_events WHERE kind = 'welcome' AND target_credential = ?").run(
              cred,
            )
          }
          db.query(
            `INSERT INTO e2ee_devices (owner_id, device_id, identity_pub, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (owner_id, device_id) DO UPDATE SET identity_pub = excluded.identity_pub, updated_at = excluded.updated_at`,
          ).run(callerOwner, rawOp.deviceId, rawOp.identityPub, now)
          if (shouldLogKt) {
            ktLog.appendLeafInTx({
              ownerId: callerOwner,
              deviceId: rawOp.deviceId,
              event: 'publish',
              identityPub: rawOp.identityPub,
              ts: now,
              ...(originHint ? { originHint } : {}),
            })
          }
          const storeKps = opts.acceptKeyPackages ? opts.acceptKeyPackages() : true
          let remainingKps: number
          if (storeKps) {
            const insertKp = db.query(
              'INSERT INTO e2ee_key_packages (owner_id, device_id, kp_b64, created_at) VALUES (?, ?, ?, ?)',
            )
            for (const kp of rawOp.keyPackages) {
              insertKp.run(callerOwner, rawOp.deviceId, kp, now)
            }
            // Enforce bounded FIFO pool per device by pruning oldest rows above E2EE_MAX_KPS_PER_DEVICE.
            const total = (
              db
                .query('SELECT COUNT(*) AS n FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ?')
                .get(callerOwner, rawOp.deviceId) as { n: number }
            ).n
            if (total > E2EE_MAX_KPS_PER_DEVICE) {
              const overflow = total - E2EE_MAX_KPS_PER_DEVICE
              db.query(
                `DELETE FROM e2ee_key_packages WHERE id IN (
                   SELECT id FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ? ORDER BY id ASC LIMIT ?
                 )`,
              ).run(callerOwner, rawOp.deviceId, overflow)
            }
            remainingKps = (
              db
                .query('SELECT COUNT(*) AS n FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ?')
                .get(callerOwner, rawOp.deviceId) as { n: number }
            ).n
          } else {
            // Plain Place server with zero encrypted channels: report a satisfied pool so legacy clients
            // with stale local pins never enter a refill loop while storing zero wasted PQ blobs.
            remainingKps = E2EE_MAX_KPS_PER_DEVICE
          }
          // Auto-enroll a newly added (or previously skipped) device into active groups where this
          // owner participates (either via another active device, or in a 1:1 DM where their prior
          // ephemeral/revoked device left only the peer in the group): record durable `'rejoin'`
          // notices so online peers (and this owner's other online devices) immediately Welcome it
          // before sending new messages, and offline peers do the same as soon as they reconnect.
          const newDeviceScopes: { scope: string; owners: string[] }[] = []
          if (storeKps && remainingKps > 0) {
            const cred = encodeDeviceCredential(callerOwner, rawOp.deviceId)
            const missingFromMembers = db
              .query(
                `SELECT DISTINCT m.scope
                 FROM e2ee_group_members m
                 INNER JOIN e2ee_groups g ON g.scope = m.scope
                 INNER JOIN e2ee_devices md ON md.owner_id = m.owner_id AND md.device_id = m.device_id
                 WHERE m.owner_id = ?
                   AND m.device_id != ?
                   AND NOT EXISTS (
                     SELECT 1 FROM e2ee_group_members self_m
                     WHERE self_m.scope = m.scope AND self_m.owner_id = ? AND self_m.device_id = ?
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM e2ee_mls_events w
                     WHERE w.scope = m.scope AND w.kind = 'welcome' AND w.target_credential = ?
                   )
                   AND NOT EXISTS (
                     SELECT 1 FROM e2ee_pending_revocations r
                     WHERE r.scope = m.scope AND r.owner_id = ? AND r.reason = 'revoke'
                       AND (r.device_id = '*' OR r.device_id = ?)
                   )
                 ORDER BY g.updated_at DESC
                 LIMIT 100`,
              )
              .all(
                callerOwner,
                rawOp.deviceId,
                callerOwner,
                rawOp.deviceId,
                cred,
                callerOwner,
                rawOp.deviceId,
              ) as { scope: string }[]
            const dmPrefixNeedle = `dm:${callerOwner}:`
            const dmSuffixNeedle = `:${callerOwner}`
            const missingFrom1on1 = withVault
              ? (
                  db
                    .query(
                      `SELECT g.scope, g.canonical_key
                       FROM e2ee_groups g
                       WHERE g.canonical_key IS NOT NULL
                         AND (
                           (length(g.canonical_key) > ? AND substr(g.canonical_key, 1, ?) = ?)
                           OR (substr(g.canonical_key, 1, 3) = 'dm:' AND length(g.canonical_key) > ? AND substr(g.canonical_key, -?) = ?)
                         )
                         AND EXISTS (
                           SELECT 1 FROM e2ee_group_members pm
                           INNER JOIN e2ee_devices pd ON pd.owner_id = pm.owner_id AND pd.device_id = pm.device_id
                           WHERE pm.scope = g.scope
                         )
                         AND NOT EXISTS (
                           SELECT 1 FROM e2ee_group_members self_m
                           WHERE self_m.scope = g.scope AND self_m.owner_id = ? AND self_m.device_id = ?
                         )
                         AND NOT EXISTS (
                           SELECT 1 FROM e2ee_mls_events w
                           WHERE w.scope = g.scope AND w.kind = 'welcome' AND w.target_credential = ?
                         )
                         AND NOT EXISTS (
                           SELECT 1 FROM e2ee_pending_revocations r
                           WHERE r.scope = g.scope AND r.owner_id = ? AND r.reason = 'revoke'
                             AND (r.device_id = '*' OR r.device_id = ?)
                         )
                       ORDER BY g.updated_at DESC
                       LIMIT 100`,
                    )
                    .all(
                      dmPrefixNeedle.length,
                      dmPrefixNeedle.length,
                      dmPrefixNeedle,
                      dmSuffixNeedle.length + 3,
                      dmSuffixNeedle.length,
                      dmSuffixNeedle,
                      callerOwner,
                      rawOp.deviceId,
                      cred,
                      callerOwner,
                      rawOp.deviceId,
                    ) as { scope: string; canonical_key: string }[]
                )
                  .filter(({ canonical_key }) => {
                    const tail = canonical_key.startsWith('dm:') ? canonical_key.slice(3) : ''
                    if (!tail || tail.startsWith('g:')) return false
                    const parts = tail.split(':')
                    return parts.length === 2 && (parts[0] === callerOwner || parts[1] === callerOwner)
                  })
                  .map(({ scope }) => ({ scope }))
              : []
            const candidateScopes = new Set<string>()
            for (const row of missingFromMembers) candidateScopes.add(row.scope)
            for (const row of missingFrom1on1) candidateScopes.add(row.scope)
            const insMissingRejoin = db.query(
              "INSERT OR IGNORE INTO e2ee_pending_revocations (scope, owner_id, device_id, reason, created_at) VALUES (?, ?, ?, 'rejoin', ?)",
            )
            for (const scope of candidateScopes) {
              backfillLedgerInTx(scope)
              const res = insMissingRejoin.run(scope, callerOwner, rawOp.deviceId, now)
              if (res.changes > 0) {
                const owners = (
                  db
                    .query('SELECT DISTINCT owner_id FROM e2ee_group_members WHERE scope = ?')
                    .all(scope) as { owner_id: string }[]
                ).map((r) => r.owner_id)
                if (owners.length > 0) newDeviceScopes.push({ scope, owners })
              }
            }
          }
          return { remainingKps, identityRotated, rotatedScopes, newDeviceScopes }
        })()
        if (result === null) {
          return sendErr(ctx, 'device_limit', { opName })
        }
        if (result.identityRotated) {
          // Evict any cached leases pointing to the old identity's KeyPackages.
          const suffix = `|${callerOwner}|${rawOp.deviceId}`
          for (const k of kpLeases.keys()) {
            if (k.endsWith(suffix)) kpLeases.delete(k)
          }
          for (const { scope, owners } of result.rotatedScopes) {
            for (const owner of owners) {
              const target = targetFromScopeForOwner(scope, owner)
              if (!target) continue
              sendToOwner(owner, {
                op: 'rejoin_requested',
                scope,
                target,
                ownerId: callerOwner,
                deviceId: rawOp.deviceId,
              })
            }
          }
        }
        opts.onDevicePublished?.(ctx, rawOp.deviceId)
        sendDirect(ctx, { op: 'device_published', deviceId: rawOp.deviceId, remainingKps: result.remainingKps })
        for (const { scope, owners } of result.newDeviceScopes) {
          for (const owner of owners) {
            const target = targetFromScopeForOwner(scope, owner)
            if (!target) continue
            sendToOwner(owner, {
              op: 'rejoin_requested',
              scope,
              target,
              ownerId: callerOwner,
              deviceId: rawOp.deviceId,
            })
          }
        }
        return
      }

      case 'revoke_device': {
        if (!isValidDeviceId(rawOp.deviceId)) {
          return sendErr(ctx, 'bad_request', { opName })
        }
        const revokedCred = encodeDeviceCredential(callerOwner, rawOp.deviceId)
        const now = Date.now()
        const affected = db.transaction(() => {
          const exists = db
            .query(
              `SELECT 1 AS ok FROM e2ee_devices WHERE owner_id = ? AND device_id = ?
               UNION ALL
               SELECT 1 AS ok FROM e2ee_group_members WHERE owner_id = ? AND device_id = ?
               LIMIT 1`,
            )
            .get(callerOwner, rawOp.deviceId, callerOwner, rawOp.deviceId) as { ok: number } | null
          if (!exists) return null
          const scopeRows = db
            .query('SELECT DISTINCT scope FROM e2ee_group_members WHERE owner_id = ? AND device_id = ?')
            .all(callerOwner, rawOp.deviceId) as { scope: string }[]
          // Remove any pending compaction rejoin rows for this device first so a revoked device
          // never leaves behind an un-clearable `rejoin_requested` row.
          db.query("DELETE FROM e2ee_pending_revocations WHERE owner_id = ? AND device_id = ? AND reason = 'rejoin'").run(
            callerOwner,
            rawOp.deviceId,
          )
          const peerNotify: { scope: string; owners: string[] }[] = []
          const insPend = db.query(
            "INSERT OR REPLACE INTO e2ee_pending_revocations (scope, owner_id, device_id, reason, created_at) VALUES (?, ?, ?, 'revoke', ?)",
          )
          for (const { scope } of scopeRows) {
            backfillLedgerInTx(scope)
            insPend.run(scope, callerOwner, rawOp.deviceId, now)
            const peerOwners = (
              db
                .query('SELECT DISTINCT owner_id FROM e2ee_group_members WHERE scope = ? AND owner_id != ?')
                .all(scope, callerOwner) as { owner_id: string }[]
            ).map((r) => r.owner_id)
            peerNotify.push({ scope, owners: peerOwners })
          }
          db.query(
            'INSERT OR REPLACE INTO e2ee_revoked_devices (owner_id, device_id, revoked_at) VALUES (?, ?, ?)',
          ).run(callerOwner, rawOp.deviceId, now)
          ktLog.appendLeafInTx({
            ownerId: callerOwner,
            deviceId: rawOp.deviceId,
            event: 'revoke',
            identityPub: '',
            ts: now,
            ...(opts.originOf?.(ctx) ? { originHint: opts.originOf(ctx) } : {}),
          })
          db.query('DELETE FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ?').run(
            callerOwner,
            rawOp.deviceId,
          )
          db.query('DELETE FROM e2ee_devices WHERE owner_id = ? AND device_id = ?').run(
            callerOwner,
            rawOp.deviceId,
          )
          db.query('DELETE FROM e2ee_group_members WHERE owner_id = ? AND device_id = ?').run(
            callerOwner,
            rawOp.deviceId,
          )
          db.query("DELETE FROM e2ee_mls_events WHERE kind = 'welcome' AND target_credential = ?").run(
            revokedCred,
          )
          return peerNotify
        })()
        if (!affected) {
          return sendErr(ctx, 'bad_request', { detail: 'unknown_device', opName })
        }
        opts.onDeviceRevoked?.(callerOwner, rawOp.deviceId)
        sendToOwner(callerOwner, { op: 'device_revoked', ownerId: callerOwner, deviceId: rawOp.deviceId })
        for (const { scope, owners } of affected) {
          for (const peerOwner of owners) {
            sendToOwner(peerOwner, { op: 'device_revoked', ownerId: callerOwner, deviceId: rawOp.deviceId, scope })
          }
        }
        return
      }

      case 'fetch_devices': {
        if (!isValidScope(rawOp.scope) || typeof rawOp.target !== 'string' || !rawOp.target) {
          return sendErr(ctx, 'bad_request', { scope: opScope, opName })
        }
        const auth = authorizeScope(ctx, callerOwner, rawOp.scope, rawOp.target)
        if (
          !auth
          || (auth.expectedScope && auth.expectedScope !== rawOp.scope)
          || scopeBlockedByCanonicalKey(rawOp.scope, auth.canonicalKey, auth.expectedScope, auth.authoritativeScope)
        ) {
          return sendErr(ctx, 'unauthorized', { scope: rawOp.scope, opName })
        }
        const callerDevice = opts.deviceOf?.(ctx) ?? null
        const now = Date.now()
        pruneKpLeases(now)
        const bundleResult = db.transaction(() => {
          const grp = db
            .query('SELECT epoch FROM e2ee_groups WHERE scope = ?')
            .get(rawOp.scope) as { epoch: number } | null
          const members = [...new Set(auth.members)]
          const effectiveEpoch = grp !== null && hasSurvivingGroupDevice(rawOp.scope, members) ? grp.epoch : null
          if (!members.length) {
            return {
              groupEpoch: effectiveEpoch,
              devices: [] as E2eeDeviceBundle[],
              lowKpAlerts: [] as { ownerId: string; deviceId: string; remainingKps: number }[],
            }
          }
          const devRows = db
            .query(
              `SELECT owner_id, device_id, identity_pub FROM e2ee_devices
               WHERE owner_id IN (${members.map(() => '?').join(',')})
               ORDER BY owner_id ASC, device_id ASC`,
            )
            .all(...members) as { owner_id: string; device_id: string; identity_pub: string }[]
          const devices: E2eeDeviceBundle[] = []
          const lowKpAlerts: { ownerId: string; deviceId: string; remainingKps: number }[] = []
          for (const d of devRows) {
            const kps = db
              .query(
                'SELECT id, kp_b64 FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ? ORDER BY id ASC LIMIT 2',
              )
              .all(d.owner_id, d.device_id) as { id: number; kp_b64: string }[]
            const total = (
              db
                .query('SELECT COUNT(*) AS n FROM e2ee_key_packages WHERE owner_id = ? AND device_id = ?')
                .get(d.owner_id, d.device_id) as { n: number }
            ).n
            const isSelfDevice = d.owner_id === callerOwner && callerDevice === d.device_id
            const alreadyInGroup =
              effectiveEpoch !== null
              && Boolean(
                db
                  .query('SELECT 1 FROM e2ee_group_members WHERE scope = ? AND owner_id = ? AND device_id = ? LIMIT 1')
                  .get(rawOp.scope, d.owner_id, d.device_id),
              )
            const needsRejoin =
              alreadyInGroup
              && Boolean(
                db
                  .query(
                    "SELECT 1 FROM e2ee_pending_revocations WHERE scope = ? AND owner_id = ? AND device_id = ? AND reason = 'rejoin' LIMIT 1",
                  )
                  .get(rawOp.scope, d.owner_id, d.device_id),
              )
            let poppedKp: string | undefined
            let remaining = total
            if (!isSelfDevice && (!alreadyInGroup || needsRejoin)) {
              if (kps.length > 0) {
                const leaseKey = `${rawOp.scope}|${callerOwner}|${callerDevice ?? ''}|${d.owner_id}|${d.device_id}`
                const existingLease = kpLeases.get(leaseKey)
                if (existingLease && existingLease.expiresAt > now) {
                  poppedKp = existingLease.kp
                } else if (allowKpPop(callerOwner, d.owner_id, d.device_id, auth.limited === true)) {
                  // Strictly consume one-time KeyPackages on pop so two distinct requesters can NEVER
                  // receive the same one-time KeyPackage and produce conflicting Welcomes.
                  poppedKp = kps[0]!.kp_b64
                  db.query('DELETE FROM e2ee_key_packages WHERE id = ?').run(kps[0]!.id)
                  remaining = total - 1
                  kpLeases.set(leaseKey, { kp: poppedKp, expiresAt: now + KP_LEASE_TTL_MS })
                }
              }
              if (remaining <= E2EE_KP_LOW_THRESHOLD) {
                lowKpAlerts.push({ ownerId: d.owner_id, deviceId: d.device_id, remainingKps: remaining })
              }
            }
            devices.push({
              ownerId: d.owner_id,
              deviceId: d.device_id,
              identityPub: d.identity_pub,
              ...(poppedKp ? { keyPackage: poppedKp } : {}),
              remainingKps: remaining,
            })
          }
          return { groupEpoch: effectiveEpoch, devices, lowKpAlerts }
        })()
        for (const alert of bundleResult.lowKpAlerts) {
          sendToOwner(alert.ownerId, {
            op: 'kp_low',
            deviceId: alert.deviceId,
            remainingKps: alert.remainingKps,
          })
        }
        const events = bundleResult.groupEpoch !== null
          ? queryEventsForOwner(rawOp.scope, callerOwner, -1, callerDevice ?? undefined)
          : []
        const lastEvEpoch = events.length ? events[events.length - 1]!.epoch : -1
        const hasMore =
          bundleResult.groupEpoch !== null
          && events.length >= SYNC_EVENTS_CAP
          && lastEvEpoch < bundleResult.groupEpoch
        return sendDirect(ctx, {
          op: 'devices',
          scope: rawOp.scope,
          target: rawOp.target,
          groupEpoch: bundleResult.groupEpoch,
          devices: bundleResult.devices,
          events,
          ...(hasMore ? { hasMore: true } : {}),
        })
      }

      case 'commit': {
        if (
          !isValidScope(rawOp.scope)
          || typeof rawOp.target !== 'string'
          || !rawOp.target
          || typeof rawOp.expectedEpoch !== 'number'
          || !Number.isSafeInteger(rawOp.expectedEpoch)
          || rawOp.expectedEpoch < 0
          || !isValidCommitPayload(rawOp.commit)
          || (rawOp.welcome !== undefined && !isValidCommitPayload(rawOp.welcome))
        ) {
          return sendErr(ctx, 'bad_request', { scope: opScope, opName })
        }
        const auth = authorizeScope(ctx, callerOwner, rawOp.scope, rawOp.target)
        if (
          !auth
          || (auth.expectedScope && auth.expectedScope !== rawOp.scope)
          || scopeBlockedByCanonicalKey(rawOp.scope, auth.canonicalKey, auth.expectedScope, auth.authoritativeScope)
        ) {
          return sendErr(ctx, 'unauthorized', { scope: rawOp.scope, opName })
        }
        const memberSet = new Set(auth.members)
        // Strictly validate addedCredentials / removedCredentials without silent truncation so
        // ledger rows, Welcome storage, and pending revocation clears always match the MLS tree 1:1.
        let addedCreds: string[] = []
        if (rawOp.addedCredentials !== undefined) {
          if (!Array.isArray(rawOp.addedCredentials)) {
            return sendErr(ctx, 'bad_request', { detail: 'invalid addedCredentials', scope: rawOp.scope, opName })
          }
          const uniq = new Set<string>()
          for (const c of rawOp.addedCredentials) {
            if (typeof c !== 'string' || c.length === 0 || c.length > 260) {
              return sendErr(ctx, 'bad_request', { detail: 'invalid addedCredentials entry', scope: rawOp.scope, opName })
            }
            uniq.add(c)
          }
          if (uniq.size > CRED_LIST_MAX) {
            return sendErr(ctx, 'bad_request', { detail: 'too many addedCredentials', scope: rawOp.scope, opName })
          }
          addedCreds = [...uniq]
        }
        // Strictly ensure every Welcome target credential belongs to an authorized member AND an active published device.
        for (const cred of addedCreds) {
          const parsed = parseCredentialPair(cred)
          if (!parsed || !memberSet.has(parsed.ownerId) || !isActiveDevice(parsed.ownerId, parsed.deviceId)) {
            return sendErr(ctx, 'unauthorized', { detail: 'added credential outside scope or inactive device', scope: rawOp.scope, opName })
          }
        }
        if (addedCreds.length > 0 && !rawOp.welcome) {
          return sendErr(ctx, 'bad_request', { detail: 'welcome required when adding devices', scope: rawOp.scope, opName })
        }
        if (!isValidMlsPrivateCommitFrame(rawOp.commit, rawOp.scope, rawOp.expectedEpoch)) {
          return sendErr(ctx, 'bad_request', { detail: 'invalid MLS private commit frame', scope: rawOp.scope, opName })
        }
        if (rawOp.welcome !== undefined && !isValidMlsWelcomeFrame(rawOp.welcome)) {
          return sendErr(ctx, 'bad_request', { detail: 'invalid MLS welcome frame', scope: rawOp.scope, opName })
        }
        let removedCreds: string[] = []
        if (rawOp.removedCredentials !== undefined) {
          if (!Array.isArray(rawOp.removedCredentials)) {
            return sendErr(ctx, 'bad_request', { detail: 'invalid removedCredentials', scope: rawOp.scope, opName })
          }
          const uniq = new Set<string>()
          for (const c of rawOp.removedCredentials) {
            if (typeof c !== 'string' || c.length === 0 || c.length > 260) {
              return sendErr(ctx, 'bad_request', { detail: 'invalid removedCredentials entry', scope: rawOp.scope, opName })
            }
            uniq.add(c)
          }
          if (uniq.size > CRED_LIST_MAX) {
            return sendErr(ctx, 'bad_request', { detail: 'too many removedCredentials', scope: rawOp.scope, opName })
          }
          removedCreds = [...uniq]
        }
        const senderDevice = opts.deviceOf?.(ctx) ?? null
        if (!senderDevice || !isActiveDevice(callerOwner, senderDevice)) {
          return sendErr(ctx, 'unauthorized', { detail: 'active published device required', scope: rawOp.scope, opName })
        }
        const now = Date.now()
        const tx = db.transaction(() => {
          const grp = db
            .query('SELECT epoch, ledger_tracked FROM e2ee_groups WHERE scope = ?')
            .get(rawOp.scope) as { epoch: number; ledger_tracked: number } | null
          if (rawOp.isBootstrap) {
            if (rawOp.expectedEpoch !== 0) {
              return { ok: false as const, currentEpoch: grp?.epoch ?? 0 }
            }
            if (grp !== null) {
              if (hasSurvivingGroupDevice(rawOp.scope, [...memberSet])) {
                return { ok: false as const, currentEpoch: grp.epoch }
              }
              // Deadlocked group (every prior participant device was revoked/removed): reset cleanly for fresh epoch-1 bootstrap.
              db.query('DELETE FROM e2ee_mls_events WHERE scope = ?').run(rawOp.scope)
              db.query('DELETE FROM e2ee_group_members WHERE scope = ?').run(rawOp.scope)
              db.query('DELETE FROM e2ee_pending_revocations WHERE scope = ?').run(rawOp.scope)
              db.query('DELETE FROM e2ee_groups WHERE scope = ?').run(rawOp.scope)
            }
            if (auth.canonicalKey) {
              const existingCanonical = db
                .query('SELECT scope FROM e2ee_groups WHERE canonical_key = ?')
                .get(auth.canonicalKey) as { scope: string } | null
              if (existingCanonical && existingCanonical.scope !== rawOp.scope) {
                if (auth.authoritativeScope && auth.expectedScope && auth.expectedScope === rawOp.scope) {
                  // Statically configured server origin migrated: replace obsolete origin scope with the server's new authoritative scope.
                  db.query('DELETE FROM e2ee_mls_events WHERE scope = ?').run(existingCanonical.scope)
                  db.query('DELETE FROM e2ee_group_members WHERE scope = ?').run(existingCanonical.scope)
                  db.query('DELETE FROM e2ee_pending_revocations WHERE scope = ?').run(existingCanonical.scope)
                  db.query('DELETE FROM e2ee_groups WHERE scope = ?').run(existingCanonical.scope)
                } else {
                  return { ok: false as const, currentEpoch: 0, forbidden: true as const }
                }
              }
            }
            db.query('INSERT INTO e2ee_groups (scope, epoch, updated_at, canonical_key, ledger_tracked) VALUES (?, 1, ?, ?, 1)').run(
              rawOp.scope,
              now,
              auth.canonicalKey ?? null,
            )
          } else {
            if (grp === null || grp.epoch !== rawOp.expectedEpoch) {
              return { ok: false as const, currentEpoch: grp?.epoch ?? 0 }
            }
            backfillLedgerInTx(rawOp.scope)
            const tracked = db
              .query('SELECT COUNT(*) AS n FROM e2ee_group_members WHERE scope = ?')
              .get(rawOp.scope) as { n: number }
            if (tracked.n > 0 || grp.ledger_tracked === 1) {
              const isMember = db
                .query('SELECT 1 FROM e2ee_group_members WHERE scope = ? AND owner_id = ? AND device_id = ? LIMIT 1')
                .get(rawOp.scope, callerOwner, senderDevice)
              if (!isMember) {
                return { ok: false as const, currentEpoch: grp.epoch, forbidden: true as const }
              }
            }
            // Validate removedCredentials before mutating epoch so a member cannot strip honest active
            // devices (or themselves) to empty the ledger and trigger a destructive epoch-1 reset.
            for (const cred of removedCreds) {
              const parsed = parseCredentialPair(cred)
              if (!parsed) {
                return { ok: false as const, currentEpoch: grp.epoch, forbidden: true as const }
              }
              if (parsed.ownerId === callerOwner && parsed.deviceId === senderDevice) {
                return { ok: false as const, currentEpoch: grp.epoch, forbidden: true as const }
              }
              const ownOtherDevice = parsed.ownerId === callerOwner
              const departedOwner = !memberSet.has(parsed.ownerId)
              const inactiveDevice = !isActiveDevice(parsed.ownerId, parsed.deviceId)
              const pendingRev = Boolean(
                db
                  .query(
                    `SELECT 1 FROM e2ee_pending_revocations
                     WHERE scope = ? AND owner_id = ? AND (device_id = ? OR device_id = '*')
                     LIMIT 1`,
                  )
                  .get(rawOp.scope, parsed.ownerId, parsed.deviceId),
              )
              if (!ownOtherDevice && !departedOwner && !inactiveDevice && !pendingRev) {
                return { ok: false as const, currentEpoch: grp.epoch, forbidden: true as const }
              }
            }
            db.query('UPDATE e2ee_groups SET epoch = ?, updated_at = ?, ledger_tracked = 1 WHERE scope = ?').run(
              grp.epoch + 1,
              now,
              rawOp.scope,
            )
          }
          const newEpoch = rawOp.expectedEpoch + 1
          db.query(
            `INSERT INTO e2ee_mls_events (scope, epoch, kind, sender_owner, sender_device, payload_b64, target_credential, created_at)
             VALUES (?, ?, 'commit', ?, ?, ?, NULL, ?)`,
          ).run(rawOp.scope, newEpoch, callerOwner, senderDevice, rawOp.commit, now)
          const insMem = db.query(
            'INSERT OR IGNORE INTO e2ee_group_members (scope, owner_id, device_id) VALUES (?, ?, ?)',
          )
          const delPendDev = db.query(
            'DELETE FROM e2ee_pending_revocations WHERE scope = ? AND owner_id = ? AND device_id = ?',
          )
          insMem.run(rawOp.scope, callerOwner, senderDevice)
          if (rawOp.welcome && addedCreds.length > 0) {
            const delOldW = db.query(
              `DELETE FROM e2ee_mls_events WHERE scope = ? AND kind = 'welcome' AND target_credential = ?`,
            )
            const insW = db.query(
              `INSERT INTO e2ee_mls_events (scope, epoch, kind, sender_owner, sender_device, payload_b64, target_credential, created_at)
               VALUES (?, ?, 'welcome', ?, ?, ?, ?, ?)`,
            )
            for (const cred of addedCreds) {
              delOldW.run(rawOp.scope, cred)
              insW.run(rawOp.scope, newEpoch, callerOwner, senderDevice, rawOp.welcome, cred, now)
              const parsed = parseCredentialPair(cred)
              if (parsed) {
                insMem.run(rawOp.scope, parsed.ownerId, parsed.deviceId)
                delPendDev.run(rawOp.scope, parsed.ownerId, parsed.deviceId)
              }
            }
          }
          if (removedCreds.length > 0) {
            const delMem = db.query(
              'DELETE FROM e2ee_group_members WHERE scope = ? AND owner_id = ? AND device_id = ?',
            )
            for (const cred of removedCreds) {
              const parsed = parseCredentialPair(cred)
              if (!parsed) continue
              delMem.run(rawOp.scope, parsed.ownerId, parsed.deviceId)
              delPendDev.run(rawOp.scope, parsed.ownerId, parsed.deviceId)
              const remaining = db
                .query('SELECT 1 FROM e2ee_group_members WHERE scope = ? AND owner_id = ? LIMIT 1')
                .get(rawOp.scope, parsed.ownerId)
              if (!remaining) delPendDev.run(rawOp.scope, parsed.ownerId, '*')
            }
          }
          // Compact unbounded commit history while preserving each device's latest welcome row.
          const commitCount = (
            db
              .query("SELECT COUNT(*) AS n FROM e2ee_mls_events WHERE scope = ? AND kind = 'commit'")
              .get(rawOp.scope) as { n: number }
          ).n
          if (commitCount > MAX_COMMITS_PER_SCOPE) {
            const overflow = commitCount - MAX_COMMITS_PER_SCOPE
            db.query(
              `DELETE FROM e2ee_mls_events WHERE id IN (
                 SELECT id FROM e2ee_mls_events WHERE scope = ? AND kind = 'commit' ORDER BY epoch ASC, id ASC LIMIT ?
               )`,
            ).run(rawOp.scope, overflow)
          }
          return { ok: true as const, newEpoch }
        })()

        if (!tx.ok) {
          if ('forbidden' in tx && tx.forbidden) {
            return sendErr(ctx, 'unauthorized', { scope: rawOp.scope, opName })
          }
          const missingEvents = queryEventsForOwner(
            rawOp.scope,
            callerOwner,
            rawOp.isBootstrap ? -1 : rawOp.expectedEpoch,
            opts.deviceOf?.(ctx) ?? undefined,
          )
          const lastEvEpoch = missingEvents.length ? missingEvents[missingEvents.length - 1]!.epoch : -1
          const hasMore = missingEvents.length >= SYNC_EVENTS_CAP && lastEvEpoch < tx.currentEpoch
          return sendDirect(ctx, {
            op: 'cas_conflict',
            scope: rawOp.scope,
            target: rawOp.target,
            currentEpoch: tx.currentEpoch,
            events: missingEvents,
            ...(hasMore ? { hasMore: true } : {}),
          })
        }

        // Invalidate KP leases for this scope now that the commit consumed them.
        const leasePrefix = `${rawOp.scope}|${callerOwner}|`
        for (const k of kpLeases.keys()) {
          if (k.startsWith(leasePrefix)) kpLeases.delete(k)
        }

        sendDirect(ctx, {
          op: 'commit_ack',
          scope: rawOp.scope,
          target: rawOp.target,
          epoch: tx.newEpoch,
        })

        for (const memberId of memberSet) {
          sendToOwner(memberId, {
            op: 'commit',
            scope: rawOp.scope,
            target: auth.targetFor(memberId),
            epoch: tx.newEpoch,
            senderOwner: callerOwner,
            senderDevice,
            commit: rawOp.commit,
          })
        }
        if (rawOp.welcome && addedCreds.length > 0) {
          for (const cred of addedCreds) {
            const credOwner = parseCredentialOwner(cred)
            if (!credOwner) continue
            sendToOwner(credOwner, {
              op: 'welcome',
              scope: rawOp.scope,
              target: auth.targetFor(credOwner),
              epoch: tx.newEpoch,
              senderOwner: callerOwner,
              senderDevice,
              welcome: rawOp.welcome,
              targetCredential: cred,
            })
          }
        }
        return
      }

      case 'sync': {
        if (
          !isValidScope(rawOp.scope)
          || typeof rawOp.target !== 'string'
          || !rawOp.target
          || typeof rawOp.afterEpoch !== 'number'
          || !Number.isSafeInteger(rawOp.afterEpoch)
          || rawOp.afterEpoch < -1
        ) {
          return sendErr(ctx, 'bad_request', { scope: opScope, opName })
        }
        const auth = authorizeScope(ctx, callerOwner, rawOp.scope, rawOp.target)
        if (
          !auth
          || (auth.expectedScope && auth.expectedScope !== rawOp.scope)
          || scopeBlockedByCanonicalKey(rawOp.scope, auth.canonicalKey, auth.expectedScope, auth.authoritativeScope)
        ) {
          return sendErr(ctx, 'unauthorized', { scope: rawOp.scope, opName })
        }
        const rawGrp = db
          .query('SELECT epoch FROM e2ee_groups WHERE scope = ?')
          .get(rawOp.scope) as { epoch: number } | null
        const syncMembers = [...new Set(auth.members)]
        // Match `fetch_devices`: treat a deadlocked group (zero surviving active devices) as absent
        // so fresh devices never stall on an unanswerable `rejoin` request.
        const grp =
          rawGrp !== null && hasSurvivingGroupDevice(rawOp.scope, syncMembers) ? rawGrp : null
        const targetDev = rawOp.deviceId ?? (opts.deviceOf?.(ctx) ?? undefined)
        let epochGap = false
        if (grp !== null && rawOp.afterEpoch >= 0) {
          const oldest = db
            .query("SELECT MIN(epoch) AS min_ep FROM e2ee_mls_events WHERE scope = ? AND kind = 'commit'")
            .get(rawOp.scope) as { min_ep: number | null } | null
          if (oldest?.min_ep !== null && oldest?.min_ep !== undefined && oldest.min_ep > rawOp.afterEpoch + 1) {
            epochGap = true
            // Only mutate pending rejoin & broadcast durable re-Welcome trigger for an active published device
            // while KEEPING its `e2ee_group_members` row intact so a subsequent `revoke_device` before
            // re-Welcome still discovers this scope and emits a scoped `device_revoked`.
            if (targetDev && isValidDeviceId(targetDev) && isActiveDevice(callerOwner, targetDev)) {
              const targetCred = encodeDeviceCredential(callerOwner, targetDev)
              const gapNow = Date.now()
              db.transaction(() => {
                db.query(
                  "DELETE FROM e2ee_mls_events WHERE scope = ? AND kind = 'welcome' AND target_credential = ? AND epoch < ?",
                ).run(rawOp.scope, targetCred, oldest.min_ep)
                backfillLedgerInTx(rawOp.scope)
                db.query(
                  "INSERT OR IGNORE INTO e2ee_pending_revocations (scope, owner_id, device_id, reason, created_at) VALUES (?, ?, ?, 'rejoin', ?)",
                ).run(rawOp.scope, callerOwner, targetDev, gapNow)
              })()
              for (const memberId of auth.members) {
                sendToOwner(memberId, {
                  op: 'rejoin_requested',
                  scope: rawOp.scope,
                  target: auth.targetFor(memberId),
                  ownerId: callerOwner,
                  deviceId: targetDev,
                })
              }
            }
          }
        }
        const events = grp !== null
          ? queryEventsForOwner(
              rawOp.scope,
              callerOwner,
              epochGap ? -1 : rawOp.afterEpoch,
              targetDev,
            )
          : []
        // Fresh/reinstalled active device syncing an existing group without a Welcome: record a
        // durable idempotent rejoin request and notify active group members once so they Welcome it.
        if (
          grp !== null
          && rawOp.afterEpoch === -1
          && targetDev
          && isValidDeviceId(targetDev)
          && isActiveDevice(callerOwner, targetDev)
        ) {
          const hasWelcome = events.some((ev) => ev.kind === 'welcome')
          const inLedger = Boolean(
            db
              .query('SELECT 1 FROM e2ee_group_members WHERE scope = ? AND owner_id = ? AND device_id = ? LIMIT 1')
              .get(rawOp.scope, callerOwner, targetDev),
          )
          if (!hasWelcome && !inLedger) {
            const newlyRecorded = recordPendingRevocation(rawOp.scope, callerOwner, targetDev, 'rejoin')
            if (newlyRecorded) {
              for (const memberId of auth.members) {
                sendToOwner(memberId, {
                  op: 'rejoin_requested',
                  scope: rawOp.scope,
                  target: auth.targetFor(memberId),
                  ownerId: callerOwner,
                  deviceId: targetDev,
                })
              }
            }
          }
        }
        const lastEvEpoch = events.length ? events[events.length - 1]!.epoch : -1
        const hasMore = grp !== null && events.length >= SYNC_EVENTS_CAP && lastEvEpoch < grp.epoch
        sendDirect(ctx, {
          op: 'sync_events',
          scope: rawOp.scope,
          target: rawOp.target,
          currentEpoch: grp?.epoch ?? null,
          events,
          ...(hasMore ? { hasMore: true } : {}),
          ...(epochGap ? { epochGap: true } : {}),
        })
        for (const rev of pendingRevocationsForScope(rawOp.scope)) {
          if (rev.ownerId === callerOwner && rev.deviceId === targetDev) continue
          if (rev.reason === 'rejoin') {
            sendDirect(ctx, {
              op: 'rejoin_requested',
              scope: rawOp.scope,
              target: rawOp.target,
              ownerId: rev.ownerId,
              deviceId: rev.deviceId,
            })
          } else {
            sendDirect(ctx, { op: 'device_revoked', ownerId: rev.ownerId, deviceId: rev.deviceId, scope: rawOp.scope })
          }
        }
        return
      }

      case 'vault_get': {
        if (!withVault) return sendErr(ctx, 'bad_request', { opName })
        const checked = readVaultChecked(callerOwner)
        if (checked.kind === 'corrupt') {
          return sendErr(ctx, 'bad_request', { detail: `vault_corrupt:${checked.version}`, opName })
        }
        return sendDirect(ctx, { op: 'vault', vault: checked.kind === 'ok' ? checked.vault : null })
      }

      case 'vault_put': {
        if (!withVault) return sendErr(ctx, 'bad_request', { opName })
        const existingCheck = readVaultChecked(callerOwner)
        if (existingCheck.kind === 'corrupt') {
          // Allow explicit vault recovery when every corrupt column is overwritten or cleared to null;
          // still reject partial updates that would preserve unparseable corrupt columns.
          const repairsAll =
            (!existingCheck.corruptPrf || rawOp.wrappedByPrf !== undefined)
            && (!existingCheck.corruptRecovery || rawOp.wrappedByRecovery !== undefined)
            && (!existingCheck.corruptKeyring || rawOp.keyring !== undefined)
          if (!repairsAll) {
            return sendErr(ctx, 'bad_request', { detail: 'vault_corrupt', opName })
          }
        }
        if (
          typeof rawOp.expectedVersion !== 'number'
          || !Number.isSafeInteger(rawOp.expectedVersion)
          || rawOp.expectedVersion < 0
        ) {
          return sendErr(ctx, 'bad_request', { opName })
        }
        if (
          rawOp.prfCredId !== undefined
          && rawOp.prfCredId !== null
          && (typeof rawOp.prfCredId !== 'string' || rawOp.prfCredId.length > 256)
        ) {
          return sendErr(ctx, 'bad_request', { opName })
        }
        if (rawOp.wrappedByPrf !== undefined && rawOp.wrappedByPrf !== null && !isValidSealedVaultBlob(rawOp.wrappedByPrf, E2EE_VAULT_WRAP_MAX_B64)) {
          return sendErr(ctx, 'bad_request', { opName })
        }
        if (rawOp.wrappedByRecovery !== undefined && rawOp.wrappedByRecovery !== null && !isValidSealedVaultBlob(rawOp.wrappedByRecovery, E2EE_VAULT_WRAP_MAX_B64)) {
          return sendErr(ctx, 'bad_request', { opName })
        }
        if (rawOp.keyring !== undefined && rawOp.keyring !== null && !isValidSealedVaultBlob(rawOp.keyring)) {
          return sendErr(ctx, 'bad_request', { opName })
        }
        const now = Date.now()
        const tx = db.transaction(() => {
          const cur = db
            .query(
              'SELECT version, prf_cred_id, wrapped_prf, wrapped_recovery, keyring, updated_at FROM e2ee_vaults WHERE account = ?',
            )
            .get(callerOwner) as {
            version: number
            prf_cred_id: string | null
            wrapped_prf: string | null
            wrapped_recovery: string | null
            keyring: string | null
            updated_at: number
          } | null
          const curVersion = cur?.version ?? 0
          if (curVersion !== rawOp.expectedVersion) {
            return { ok: false as const }
          }
          const nextPrfCred = rawOp.prfCredId === undefined ? (cur?.prf_cred_id ?? null) : rawOp.prfCredId
          const nextWrappedPrf =
            rawOp.wrappedByPrf === undefined
              ? (cur?.wrapped_prf ?? null)
              : rawOp.wrappedByPrf === null
                ? null
                : JSON.stringify(rawOp.wrappedByPrf)
          const nextWrappedRec =
            rawOp.wrappedByRecovery === undefined
              ? (cur?.wrapped_recovery ?? null)
              : rawOp.wrappedByRecovery === null
                ? null
                : JSON.stringify(rawOp.wrappedByRecovery)
          const nextKeyring =
            rawOp.keyring === undefined
              ? (cur?.keyring ?? null)
              : rawOp.keyring === null
                ? null
                : JSON.stringify(rawOp.keyring)
          const nextVersion = curVersion + 1
          db.query(
            `INSERT INTO e2ee_vaults (account, version, prf_cred_id, wrapped_prf, wrapped_recovery, keyring, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (account) DO UPDATE SET
               version = excluded.version,
               prf_cred_id = excluded.prf_cred_id,
               wrapped_prf = excluded.wrapped_prf,
               wrapped_recovery = excluded.wrapped_recovery,
               keyring = excluded.keyring,
               updated_at = excluded.updated_at`,
          ).run(callerOwner, nextVersion, nextPrfCred, nextWrappedPrf, nextWrappedRec, nextKeyring, now)
          return { ok: true as const }
        })()
        const latest = readVault(callerOwner)
        if (!tx.ok) {
          if (latest) {
            return sendDirect(ctx, { op: 'vault_conflict', vault: latest })
          }
          const detail = existingCheck.kind === 'corrupt' ? `vault_corrupt:${existingCheck.version}` : 'vault missing'
          return sendErr(ctx, 'vault_conflict', { detail, opName })
        }
        sendToOwner(callerOwner, { op: 'vault', vault: latest })
        return
      }

      case 'kt_proof': {
        if (!allowRate(`kt:${callerOwner}`, KT_PROOF_RATE_MAX)) {
          return sendErr(ctx, 'rate_limited', { opName })
        }
        const targetOwner = typeof rawOp.ownerId === 'string' ? rawOp.ownerId.trim() : ''
        if (!targetOwner || targetOwner.length > 128) {
          return sendErr(ctx, 'bad_request', { opName })
        }
        const allowed =
          targetOwner === callerOwner
          || Boolean(opts.authorizeKtOwner?.(ctx, callerOwner, targetOwner))
        if (!allowed) {
          return sendErr(ctx, 'unauthorized', { opName })
        }
        const fromSize =
          typeof rawOp.fromTreeSize === 'number'
          && Number.isSafeInteger(rawOp.fromTreeSize)
          && rawOp.fromTreeSize >= 1
            ? rawOp.fromTreeSize
            : undefined
        const bundle = ktLog.buildOwnerProof(targetOwner, fromSize, opts.originOf?.(ctx))
        return sendDirect(ctx, { op: 'kt_proof', ...bundle })
      }

      default:
        return sendErr(ctx, 'bad_request', { opName })
    }
  }

  return {
    handle,
    clearScope,
    clearScopesMatching,
    clearScopesMatchingInTx,
    clearOwner,
    clearOwnerInTx,
    clearMemberWelcomesForScopes,
    recordPendingRevocation,
    clearPendingRevocation,
    pendingRevocationsForScope,
    allPendingRevocations,
    pendingRevocationsForMember,
    ownersInScopes,
    hasDevices,
    isActiveDevice,
    readVault,
    ktLog,
    pruneKeyPackages: (now?: number) => pruneKeyPackages(db, now, false),
  }
}
