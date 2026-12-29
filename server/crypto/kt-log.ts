/**
 * Embedded SQLite RFC 6962 / RFC 9162 Key Transparency Append-Only Log (`rooftop-kt-v1`).
 *
 * Every E2EE device identity publish/rotation/revocation appends an immutable leaf committed into
 * a SHA-256 binary Merkle tree and signed with the server's Ed25519 Key Transparency keypair.
 * Clients and external auditors verify:
 * 1. Signed Tree Head (STH) Ed25519 signature bound to the canonical server origin.
 * 2. Append-only consistency proofs between pinned historical checkpoints and the current STH.
 * 3. Merkle inclusion proofs proving every served device key is committed in the signed root.
 *
 * Zero external SaaS dependencies: works identically on hosted and self-hosted Rooftop servers.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Database } from 'bun:sqlite'
import type { KtLogLeaf, KtProofBundle, KtSignedTreeHead } from '../../shared/e2ee'

const MAX_OWNER_LEAVES = 512

export function normalizeKtOrigin(origin: string): string {
  const trimmed = origin.trim()
  if (!trimmed) return ''
  const withScheme = trimmed.includes('://') ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(withScheme)
    if (!parsed.hostname) return ''
    const scheme = parsed.protocol.toLowerCase()
    const host = parsed.hostname.toLowerCase()
    const defaultPort =
      (scheme === 'https:' && parsed.port === '443')
      || (scheme === 'http:' && parsed.port === '80')
    const port = parsed.port && !defaultPort ? `:${parsed.port}` : ''
    return `${scheme}//${host}${port}`
  } catch {
    return ''
  }
}

export function ktLeafPreimage(
  origin: string,
  leafIndex: number,
  ts: number,
  event: 'publish' | 'revoke',
  ownerId: string,
  deviceId: string,
  identityPub: string,
): Buffer {
  const norm = normalizeKtOrigin(origin)
  const s =
    `rooftop-kt-leaf-v1:${Buffer.byteLength(norm, 'utf8')}:${norm}`
    + `:${leafIndex}:${ts}:${event}`
    + `:${Buffer.byteLength(ownerId, 'utf8')}:${ownerId}`
    + `:${Buffer.byteLength(deviceId, 'utf8')}:${deviceId}`
    + `:${Buffer.byteLength(identityPub, 'utf8')}:${identityPub}`
  return Buffer.from(s, 'utf8')
}

export function ktSthTranscript(
  origin: string,
  treeSize: number,
  timestamp: number,
  rootHashHex: string,
): Buffer {
  const norm = normalizeKtOrigin(origin)
  const s = `rooftop-kt-sth-v1:${Buffer.byteLength(norm, 'utf8')}:${norm}:${treeSize}:${timestamp}:${rootHashHex.toLowerCase()}`
  return Buffer.from(s, 'utf8')
}

const EMPTY_TREE_HASH = createHash('sha256').digest()

export function merkleLeafHash(preimage: Buffer): Buffer {
  return createHash('sha256').update(Buffer.from([0x00])).update(preimage).digest()
}

export function merkleNodeHash(left: Buffer, right: Buffer): Buffer {
  return createHash('sha256').update(Buffer.from([0x01])).update(left).update(right).digest()
}

function largestPow2LessThan(n: number): number {
  let k = 1
  while (k * 2 < n) k *= 2
  return k
}

function mthSlice(
  leaves: readonly Buffer[],
  start: number,
  end: number,
  persistentCache?: Map<string, Buffer>,
  localMemo?: Map<string, Buffer>,
): Buffer {
  const len = end - start
  if (len <= 0) return EMPTY_TREE_HASH
  if (len === 1) return leaves[start]!
  const isCompleteAligned = (len & (len - 1)) === 0 && (start & (len - 1)) === 0
  const key = `${start}:${end}`
  if (isCompleteAligned) {
    const hit = persistentCache?.get(key)
    if (hit) return hit
  } else {
    const hit = localMemo?.get(key)
    if (hit) return hit
  }
  const k = largestPow2LessThan(len)
  const left = mthSlice(leaves, start, start + k, persistentCache, localMemo)
  const right = mthSlice(leaves, start + k, end, persistentCache, localMemo)
  const out = merkleNodeHash(left, right)
  if (isCompleteAligned) {
    persistentCache?.set(key, out)
  } else {
    localMemo?.set(key, out)
  }
  return out
}

function inclusionSlice(
  m: number,
  leaves: readonly Buffer[],
  start: number,
  end: number,
  out: string[],
  persistentCache?: Map<string, Buffer>,
  localMemo?: Map<string, Buffer>,
): void {
  const len = end - start
  if (len <= 1) return
  const k = largestPow2LessThan(len)
  if (m < k) {
    inclusionSlice(m, leaves, start, start + k, out, persistentCache, localMemo)
    out.push(mthSlice(leaves, start + k, end, persistentCache, localMemo).toString('hex'))
  } else {
    inclusionSlice(m - k, leaves, start + k, end, out, persistentCache, localMemo)
    out.push(mthSlice(leaves, start, start + k, persistentCache, localMemo).toString('hex'))
  }
}

function consistencySlice(
  m: number,
  leaves: readonly Buffer[],
  start: number,
  end: number,
  b: boolean,
  out: string[],
  persistentCache?: Map<string, Buffer>,
  localMemo?: Map<string, Buffer>,
): void {
  const len = end - start
  if (m === len) {
    if (!b) out.push(mthSlice(leaves, start, end, persistentCache, localMemo).toString('hex'))
    return
  }
  const k = largestPow2LessThan(len)
  if (m <= k) {
    consistencySlice(m, leaves, start, start + k, b, out, persistentCache, localMemo)
    out.push(mthSlice(leaves, start + k, end, persistentCache, localMemo).toString('hex'))
  } else {
    consistencySlice(m - k, leaves, start + k, end, false, out, persistentCache, localMemo)
    out.push(mthSlice(leaves, start, start + k, persistentCache, localMemo).toString('hex'))
  }
}

export function initKtTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS e2ee_kt_meta (
      key TEXT PRIMARY KEY,
      val TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS e2ee_kt_log (
      leaf_index INTEGER PRIMARY KEY,
      ts INTEGER NOT NULL,
      owner_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      event TEXT NOT NULL CHECK (event IN ('publish', 'revoke')),
      identity_pub TEXT NOT NULL,
      leaf_hash TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS e2ee_kt_log_by_owner ON e2ee_kt_log (owner_id, leaf_index ASC);
  `)
}

export interface KtLogOptions {
  db: Database
  /** Static canonical server origin (e.g. `https://new.rooftop.gg`) when known at boot. */
  origin?: string
  /** Optional `0600` filesystem path to persist the Ed25519 KT signing key outside SQLite backups. */
  keyPath?: string
}

function loadOrCreateSigningKey(db: Database, keyPath?: string): { priv: KeyObject; pubB64: string } {
  let pkcs8B64: string | null = null
  if (keyPath && existsSync(keyPath)) {
    const raw = readFileSync(keyPath, 'utf8').trim()
    if (raw) pkcs8B64 = raw
  }
  if (!pkcs8B64) {
    const row = db
      .query("SELECT val FROM e2ee_kt_meta WHERE key = 'kt_priv_pkcs8_b64'")
      .get() as { val: string } | null
    if (row?.val) pkcs8B64 = row.val
  }
  let priv: KeyObject
  if (pkcs8B64) {
    priv = createPrivateKey({
      key: Buffer.from(pkcs8B64, 'base64'),
      format: 'der',
      type: 'pkcs8',
    })
  } else {
    const pair = generateKeyPairSync('ed25519')
    priv = pair.privateKey
    const der = priv.export({ format: 'der', type: 'pkcs8' }) as Buffer
    pkcs8B64 = der.toString('base64')
    if (keyPath) {
      mkdirSync(dirname(keyPath), { recursive: true })
      writeFileSync(keyPath, `${pkcs8B64}\n`, { mode: 0o600 })
      try { chmodSync(keyPath, 0o600) } catch { /* ignore on non-unix */ }
    } else {
      db.query("INSERT OR REPLACE INTO e2ee_kt_meta (key, val) VALUES ('kt_priv_pkcs8_b64', ?)").run(pkcs8B64)
    }
  }
  const spki = createPublicKey(priv).export({ format: 'der', type: 'spki' }) as Buffer
  if (spki.length !== 44) {
    throw new Error(`unexpected ed25519 spki length: ${spki.length}`)
  }
  const pubB64 = spki.subarray(spki.length - 32).toString('base64')
  db.query("INSERT OR REPLACE INTO e2ee_kt_meta (key, val) VALUES ('kt_pub_b64', ?)").run(pubB64)
  return { priv, pubB64 }
}

export function openKtLog(opts: KtLogOptions) {
  const { db } = opts
  initKtTables(db)
  const { priv, pubB64 } = loadOrCreateSigningKey(db, opts.keyPath)

  const storedOriginRow = db
    .query("SELECT val FROM e2ee_kt_meta WHERE key = 'kt_origin'")
    .get() as { val: string } | null
  let lockedOrigin = normalizeKtOrigin(storedOriginRow?.val ?? opts.origin ?? '')
  if (lockedOrigin && !storedOriginRow) {
    db.query("INSERT OR REPLACE INTO e2ee_kt_meta (key, val) VALUES ('kt_origin', ?)").run(lockedOrigin)
  }

  // Transaction-safe cache of leaf hashes + immutable complete aligned power-of-2 subtree hashes:
  // synced lazily against SQLite row count so rolled-back SQLite transactions never pollute memory
  // and `buildOwnerProof` runs in O(log N) per leaf instead of recomputing full subtrees.
  const cachedLeafHashes: Buffer[] = []
  const subtreeCache = new Map<string, Buffer>()

  function ensureOriginInTx(candidateOrigin?: string): string {
    if (lockedOrigin) return lockedOrigin
    const norm = normalizeKtOrigin(candidateOrigin ?? opts.origin ?? process.env.ROOFTOP_URL ?? '') || 'https://rooftop.local'
    lockedOrigin = norm
    db.query("INSERT OR REPLACE INTO e2ee_kt_meta (key, val) VALUES ('kt_origin', ?)").run(norm)
    return norm
  }

  function syncCache(): Buffer[] {
    const row = db.query('SELECT COUNT(*) AS n FROM e2ee_kt_log').get() as { n: number }
    const count = row.n
    if (count < cachedLeafHashes.length) {
      cachedLeafHashes.length = 0
      subtreeCache.clear()
    }
    if (count > cachedLeafHashes.length) {
      const missing = db
        .query('SELECT leaf_index, leaf_hash FROM e2ee_kt_log WHERE leaf_index >= ? ORDER BY leaf_index ASC')
        .all(cachedLeafHashes.length) as { leaf_index: number; leaf_hash: string }[]
      for (const r of missing) {
        if (r.leaf_index !== cachedLeafHashes.length) {
          // Full reload if indices were non-contiguous.
          cachedLeafHashes.length = 0
          subtreeCache.clear()
          const all = db
            .query('SELECT leaf_hash FROM e2ee_kt_log ORDER BY leaf_index ASC')
            .all() as { leaf_hash: string }[]
          for (const a of all) cachedLeafHashes.push(Buffer.from(a.leaf_hash, 'hex'))
          break
        }
        cachedLeafHashes.push(Buffer.from(r.leaf_hash, 'hex'))
      }
    }
    return cachedLeafHashes
  }

  function appendLeafInTx(params: {
    ownerId: string
    deviceId: string
    event: 'publish' | 'revoke'
    identityPub: string
    ts: number
    originHint?: string
  }): number {
    const origin = ensureOriginInTx(params.originHint)
    const row = db
      .query('SELECT COALESCE(MAX(leaf_index), -1) AS last_idx FROM e2ee_kt_log')
      .get() as { last_idx: number }
    const leafIndex = row.last_idx + 1
    const pub = params.event === 'publish' ? params.identityPub : ''
    const preimage = ktLeafPreimage(origin, leafIndex, params.ts, params.event, params.ownerId, params.deviceId, pub)
    const leafHashHex = merkleLeafHash(preimage).toString('hex')
    db.query(
      `INSERT INTO e2ee_kt_log (leaf_index, ts, owner_id, device_id, event, identity_pub, leaf_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(leafIndex, params.ts, params.ownerId, params.deviceId, params.event, pub, leafHashHex)
    return leafIndex
  }

  // Upgrade backfill: if `e2ee_devices` already has devices from before Step 5 and the KT log is empty,
  // commit every existing active device cleanly into the initial Merkle tree once `origin` is known.
  function backfillExistingDevicesInTx(originHint?: string): void {
    const existingCount = (db.query('SELECT COUNT(*) AS n FROM e2ee_kt_log').get() as { n: number }).n
    if (existingCount > 0) return
    const devs = db
      .query('SELECT owner_id, device_id, identity_pub, updated_at FROM e2ee_devices ORDER BY updated_at ASC, owner_id ASC, device_id ASC')
      .all() as { owner_id: string; device_id: string; identity_pub: string; updated_at: number }[]
    if (!devs.length) return
    for (const d of devs) {
      appendLeafInTx({
        ownerId: d.owner_id,
        deviceId: d.device_id,
        event: 'publish',
        identityPub: d.identity_pub,
        ts: d.updated_at || Date.now(),
        originHint,
      })
    }
  }

  if (lockedOrigin) {
    db.transaction(() => backfillExistingDevicesInTx(lockedOrigin))()
  }

  let cachedSth: { origin: string; treeSize: number; at: number; sth: KtSignedTreeHead } | null = null
  const STH_CACHE_TTL_MS = 5_000

  function signSth(originHint?: string): KtSignedTreeHead {
    const origin = lockedOrigin || normalizeKtOrigin(originHint ?? opts.origin ?? '') || 'https://rooftop.local'
    const hashes = syncCache()
    const treeSize = hashes.length
    const now = Date.now()
    if (
      cachedSth
      && cachedSth.origin === origin
      && cachedSth.treeSize === treeSize
      && now - cachedSth.at < STH_CACHE_TTL_MS
    ) {
      return cachedSth.sth
    }
    const rootHashHex = mthSlice(hashes, 0, treeSize, subtreeCache).toString('hex')
    const timestamp = now
    const transcript = ktSthTranscript(origin, treeSize, timestamp, rootHashHex)
    const sigB64 = sign(null, transcript, priv).toString('base64')
    const sth: KtSignedTreeHead = {
      v: 1,
      origin,
      treeSize,
      rootHashHex,
      timestamp,
      ktPubB64: pubB64,
      sigB64,
    }
    cachedSth = { origin, treeSize, at: now, sth }
    return sth
  }

  function buildConsistencyProof(fromTreeSize: number, toTreeSize?: number, originHint?: string): {
    oldSize: number
    newSize: number
    sth: KtSignedTreeHead
    proof: string[]
  } | null {
    const sth = signSth(originHint)
    const hashes = syncCache()
    const targetSize = toTreeSize ?? hashes.length
    if (
      !Number.isSafeInteger(fromTreeSize)
      || !Number.isSafeInteger(targetSize)
      || fromTreeSize < 1
      || targetSize < fromTreeSize
      || targetSize > hashes.length
    ) {
      return null
    }
    const proof: string[] = []
    if (fromTreeSize < targetSize) {
      const localMemo = new Map<string, Buffer>()
      consistencySlice(fromTreeSize, hashes, 0, targetSize, true, proof, subtreeCache, localMemo)
    }
    return {
      oldSize: fromTreeSize,
      newSize: targetSize,
      sth,
      proof,
    }
  }

  function buildOwnerProof(ownerId: string, fromTreeSize?: number, originHint?: string): KtProofBundle {
    if (!lockedOrigin && originHint) {
      db.transaction(() => backfillExistingDevicesInTx(originHint))()
    }
    const hashes = syncCache()
    const treeSize = hashes.length
    const sth = signSth(originHint)
    const localMemo = new Map<string, Buffer>()
    const consistencyProof: string[] = []
    let validFrom: number | undefined
    if (
      typeof fromTreeSize === 'number'
      && Number.isSafeInteger(fromTreeSize)
      && fromTreeSize >= 1
      && fromTreeSize <= treeSize
    ) {
      validFrom = fromTreeSize
      if (fromTreeSize < treeSize) {
        consistencySlice(fromTreeSize, hashes, 0, treeSize, true, consistencyProof, subtreeCache, localMemo)
      }
    }
    // Guarantee the latest event per distinct device_id (up to MAX_OWNER_LEAVES most-recent devices)
    // plus remaining slots filled by the newest historical events, ordered strictly ascending so
    // high-churn accounts (>512 events) NEVER drop active device keys or recent revocations.
    const rows = db
      .query(
        `WITH latest_per_dev AS (
           SELECT MAX(leaf_index) AS leaf_index
           FROM e2ee_kt_log
           WHERE owner_id = ? AND leaf_index < ?
           GROUP BY device_id
           ORDER BY leaf_index DESC
           LIMIT ?
         ),
         recent_leaves AS (
           SELECT leaf_index
           FROM e2ee_kt_log
           WHERE owner_id = ? AND leaf_index < ?
             AND leaf_index NOT IN (SELECT leaf_index FROM latest_per_dev)
           ORDER BY leaf_index DESC
           LIMIT MAX(0, ? - (SELECT COUNT(*) FROM latest_per_dev))
         )
         SELECT leaf_index, ts, owner_id, device_id, event, identity_pub, leaf_hash
         FROM e2ee_kt_log
         WHERE leaf_index IN (
           SELECT leaf_index FROM latest_per_dev
           UNION ALL
           SELECT leaf_index FROM recent_leaves
         )
         ORDER BY leaf_index ASC`,
      )
      .all(ownerId, treeSize, MAX_OWNER_LEAVES, ownerId, treeSize, MAX_OWNER_LEAVES) as {
      leaf_index: number
      ts: number
      owner_id: string
      device_id: string
      event: 'publish' | 'revoke'
      identity_pub: string
      leaf_hash: string
    }[]
    const leaves: KtLogLeaf[] = rows.map((r) => {
      const inclusionProof: string[] = []
      inclusionSlice(r.leaf_index, hashes, 0, treeSize, inclusionProof, subtreeCache, localMemo)
      return {
        leafIndex: r.leaf_index,
        ts: r.ts,
        ownerId: r.owner_id,
        deviceId: r.device_id,
        event: r.event,
        identityPub: r.identity_pub,
        leafHashHex: r.leaf_hash,
        inclusionProof,
      }
    })
    return {
      ownerId,
      sth,
      ...(validFrom !== undefined ? { fromTreeSize: validFrom } : {}),
      consistencyProof,
      leaves,
    }
  }

  return {
    get ktPubB64() {
      return pubB64
    },
    get origin() {
      return lockedOrigin
    },
    appendLeafInTx,
    backfillExistingDevicesInTx,
    signSth,
    buildConsistencyProof,
    buildOwnerProof,
  }
}
