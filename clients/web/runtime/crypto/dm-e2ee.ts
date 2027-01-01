/**
 * Post-Quantum E2EE Messaging, Multi-Device Key Vault, and Client-Side Encrypted Attachment
 * controller for Web (1:1 DMs, Group DMs, and Opt-in Encrypted Private Channels).
 *
 * Uses the exact same Rust `rooftop-crypto` OpenMLS (`MLS_128_MLKEM768X25519_AES256GCM_SHA384_Ed25519`)
 * engine compiled to WebAssembly, with zero external SaaS dependencies and strict origin-scoped keys
 * so hosted and self-hosted servers work identically.
 *
 * Local persistence note: browser IndexedDB stores the local AMK copy alongside the serialized
 * MLS state inside origin-isolated browser storage and deletes both databases on explicit logout.
 */

import {
  encodeDeviceCredential,
  isValidEncryptedEnvelope,
  type E2eeAttachmentDescriptor,
  type E2eeClientOp,
  type E2eeDecryptedMessage,
  type E2eeDeviceBundle,
  type E2eeMlsStoredEvent,
  type E2eeServerOp,
  type E2eeVaultRecord,
  type EncryptedMessageEnvelope,
  type SealedVaultBlob,
} from '../../../../shared/e2ee'
import type { MessagePersona } from '../../../../shared/profiles'
import type { FileRef } from '../../../../shared/protocol'
import { evaluatePasskeyPrf } from '../passkey'
import { cleanAppearance } from './appearance'
import { LocalDecryptedSearchIndex } from './local-search'
import { ensureVoiceCryptoWasm } from './voice-mls'
import {
  decryptAttachment,
  encryptAttachment,
  generateAmkB64,
  generateRecoveryKey,
  openVaultBlobBytes,
  parseRecoveryKeyB64,
  prfEvalSaltBytes,
  sealVaultBlobJson,
  unwrapAmkB64,
  WasmMessagingMlsClient,
  verifyKtProofBundleJson,
  wrapAmkJson,
} from './wasm/rooftop_crypto'

const STATE_DB_PREFIX = 'rooftop-e2ee-state-v1:'
const STATE_STORE = 'kv'
const MAX_TAB_SLOTS = 8
const KP_BATCH_SIZE = 6
const KP_REFILL_THRESHOLD = 4
const MAX_OBJECT_URLS = 128
const MAX_DECRYPT_CACHE = 4000
const CAS_MAX_RETRIES = 4
const SYNC_MAX_PAGES = 16
const OP_TIMEOUT_MS = 10_000

/** Typed transient transport/timeout error so server-controlled device IDs can never spoof transient KT failures. */
class KtTransientError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KtTransientError'
  }
}

export type VaultUnlockState = 'initializing' | 'ready' | 'locked'

export type E2eeUnreadableReason =
  | 'syncing'
  | 'pre_join_vault_locked'
  | 'pre_join_no_key'
  | 'waiting_for_peer_invite'
  | 'store_unavailable'

export interface MessagingGroupSnapshot {
  scope: string
  epoch: number
  safety_code: string
  members: string[]
  devices: string[]
  deviceKeys: Record<string, string>
}

export interface DmE2eeSessionInfo {
  scope: string
  active: boolean
  epoch: number
  safetyCode: string
  members: string[]
  devices: string[]
  newlyAddedDevices: string[]
}

export interface KtCheckpoint {
  ktPubB64: string
  treeSize: number
  rootHashHex: string
  timestamp?: number
}

export interface KtVerificationStatus {
  status: 'verified' | 'pending' | 'mismatch'
  treeSize: number
  ktPubB64?: string
  consistencyVerified: boolean
  verifiedDevices: Record<string, string>
  reason?: string
}

export interface DmE2eeTransport {
  readonly origin: string
  readonly ownerId: string
  /** True on Home (hosts per-account AMK vault); false on Place (encrypted private channels only). */
  readonly withVault: boolean
  sendE2ee(op: E2eeClientOp): boolean
  uploadEncrypted(ciphertext: Blob, onProgress?: (pct: number) => void): Promise<FileRef>
  fileUrl(id: string): string
  onChange?(): void
  onDeviceNotice?(scope: string, target: string, newCredentials: string[]): void
  onKtMismatch?(ownerId: string, reason: string): void
}

interface PersistedLocalBundle {
  deviceId: string
  amkB64: string
  sealedClientJson: string
  recoveryKey?: string
  vaultVersion: number
  vaultUnlocked?: boolean
}

function hasIdb(): boolean {
  return typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function'
}

function openStateDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STATE_STORE)) {
        req.result.createObjectStore(STATE_STORE)
      }
    }
    req.onsuccess = () => {
      const db = req.result
      db.onversionchange = () => {
        try { db.close() } catch { /* ignore */ }
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error ?? new Error('failed to open e2ee state idb'))
    req.onblocked = () => reject(new Error('e2ee state idb blocked by another tab'))
  })
}

type IdbReadResult<T> = { ok: true; value: T | null } | { ok: false; error: unknown; permanent: boolean }

type WebLockManager = {
  request: <T>(
    name: string,
    optionsOrCb: { ifAvailable?: boolean } | ((lock: unknown) => Promise<T>),
    cb?: (lock: unknown) => Promise<T>,
  ) => Promise<T>
}

function getWebLocks(): WebLockManager | undefined {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: WebLockManager }) : undefined
  return nav?.locks && typeof nav.locks.request === 'function' ? nav.locks : undefined
}

function isPermanentStorageUnavailable(err: unknown): boolean {
  if (!hasIdb()) return true
  const name = typeof err === 'object' && err !== null && 'name' in err ? String((err as { name?: unknown }).name) : ''
  const msg = String(err ?? '').toLowerCase()
  // Note: do NOT treat transient Chromium `backing store` I/O errors as permanent unavailability.
  return (
    name === 'SecurityError'
    || name === 'InvalidStateError'
    || name === 'NotAllowedError'
    || msg.includes('securityerror')
    || msg.includes('access is denied')
    || msg.includes('indexeddb is disabled')
  )
}

function logoutGenKey(dbName: string): string {
  return `rooftop.e2eeLogoutGen:${dbName}`
}

function readLogoutGen(dbName: string): number {
  if (typeof localStorage === 'undefined') return 0
  try {
    return Number(localStorage.getItem(logoutGenKey(dbName)) ?? '0') || 0
  } catch {
    return 0
  }
}

function bumpLogoutGen(dbName: string): number {
  const next = readLogoutGen(dbName) + 1
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(logoutGenKey(dbName), String(next))
    } catch { /* ignore */ }
  }
  return next
}

async function withStorageLock<R>(lockName: string, fn: () => Promise<R>): Promise<R> {
  const locks = getWebLocks()
  if (locks) {
    return locks.request(`rooftop-e2ee:${lockName}`, () => fn())
  }
  return fn()
}

/** Safe inline preview MIME types permitted on same-origin `blob:` URLs (strictly excludes HTML/SVG/JS to prevent same-origin XSS stealing IndexedDB keys). */
const SAFE_PREVIEW_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/bmp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'audio/flac',
  'audio/mp4',
  'audio/webm',
  'audio/opus',
  'application/pdf',
  'text/plain',
])

function safeBlobMime(rawMime: string | undefined): string {
  const base = (rawMime ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return SAFE_PREVIEW_MIMES.has(base) ? base : 'application/octet-stream'
}

/**
 * Acquire an exclusive per-tab persistence slot (`0..MAX_TAB_SLOTS-1`) held until `release()` runs.
 * Uses Web Locks on secure origins (HTTPS / localhost), and falls back on plain-HTTP self-hosted
 * origins to a long-TTL localStorage lease with storage-conflict detection (switching to isolated
 * ephemeral memory if another tab claims the slot) so concurrent tabs never overwrite each other's MLS state.
 */
async function acquireTabSlot(
  dbName: string,
  tabId: string,
  onLeaseLost: () => void,
): Promise<{ slot: number; memoryOnly: boolean; release: () => void }> {
  const locks = getWebLocks()
  if (locks) {
    for (let slot = 0; slot < MAX_TAB_SLOTS; slot += 1) {
      let releaseLock: (() => void) | null = null
      const acquired = await new Promise<boolean>((resolve) => {
        void locks
          .request(`rooftop-e2ee-slot:${dbName}:${slot}`, { ifAvailable: true }, (lock) => {
            if (!lock) {
              resolve(false)
              return Promise.resolve()
            }
            resolve(true)
            return new Promise<void>((done) => {
              releaseLock = done
            })
          })
          .catch(() => resolve(false))
      })
      if (acquired) {
        return {
          slot,
          memoryOnly: false,
          release: () => {
            releaseLock?.()
            releaseLock = null
          },
        }
      }
    }
    return { slot: -1, memoryOnly: true, release: () => undefined }
  }
  // Plain-HTTP self-hosted fallback (no `navigator.locks`): long-TTL lease (3 min > Chrome's 60s
  // hidden-tab timer throttle) + settle yield + live `storage` conflict listener.
  if (typeof localStorage !== 'undefined') {
    const LEASE_TTL_MS = 180_000
    const HEARTBEAT_MS = 30_000
    const now = Date.now()
    for (let slot = 0; slot < MAX_TAB_SLOTS; slot += 1) {
      const leaseKey = `rooftop.e2eeSlotLease:${dbName}:${slot}`
      try {
        const raw = localStorage.getItem(leaseKey)
        const parsed = raw ? (JSON.parse(raw) as { id?: string; exp?: number }) : null
        if (parsed && parsed.id !== tabId && typeof parsed.exp === 'number' && parsed.exp > now) {
          continue
        }
        localStorage.setItem(leaseKey, JSON.stringify({ id: tabId, exp: now + LEASE_TTL_MS }))
        // Yield briefly so two tabs opening at the same instant observe each other's claim.
        await new Promise((r) => setTimeout(r, 40))
        const verify = JSON.parse(localStorage.getItem(leaseKey) ?? 'null') as { id?: string } | null
        if (verify?.id !== tabId) continue
        let lost = false
        const renew = () => {
          if (lost) return
          try {
            const cur = JSON.parse(localStorage.getItem(leaseKey) ?? 'null') as { id?: string } | null
            if (cur?.id === tabId) {
              localStorage.setItem(leaseKey, JSON.stringify({ id: tabId, exp: Date.now() + LEASE_TTL_MS }))
            } else {
              lost = true
              clearInterval(timer)
              onLeaseLost()
            }
          } catch { /* ignore */ }
        }
        const timer = setInterval(renew, HEARTBEAT_MS)
        const onStorage = (ev: StorageEvent) => {
          if (ev.key !== leaseKey || lost) return
          try {
            const cur = ev.newValue ? (JSON.parse(ev.newValue) as { id?: string }) : null
            if (cur?.id !== tabId) {
              lost = true
              clearInterval(timer)
              onLeaseLost()
            }
          } catch { /* ignore */ }
        }
        const onVis = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') renew()
        }
        const onUnload = () => {
          try {
            const cur = JSON.parse(localStorage.getItem(leaseKey) ?? 'null') as { id?: string } | null
            if (cur?.id === tabId) localStorage.removeItem(leaseKey)
          } catch { /* ignore */ }
        }
        if (typeof window !== 'undefined') {
          window.addEventListener('storage', onStorage)
          window.addEventListener('pagehide', onUnload)
          window.addEventListener('beforeunload', onUnload)
        }
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', onVis)
        }
        return {
          slot,
          memoryOnly: false,
          release: () => {
            lost = true
            clearInterval(timer)
            if (typeof window !== 'undefined') {
              window.removeEventListener('storage', onStorage)
              window.removeEventListener('pagehide', onUnload)
              window.removeEventListener('beforeunload', onUnload)
            }
            if (typeof document !== 'undefined') {
              document.removeEventListener('visibilitychange', onVis)
            }
            onUnload()
          },
        }
      } catch {
        break
      }
    }
  }
  // All persistent tab slots busy or storage unavailable: run cleanly in isolated ephemeral memory.
  return { slot: -1, memoryOnly: true, release: () => undefined }
}

async function idbGet<T>(dbName: string, key: string): Promise<IdbReadResult<T>> {
  if (!hasIdb()) return { ok: false, error: new Error('indexedDB unavailable'), permanent: true }
  try {
    const db = await openStateDb(dbName)
    return await new Promise<IdbReadResult<T>>((resolve) => {
      try {
        const tx = db.transaction(STATE_STORE, 'readonly')
        const req = tx.objectStore(STATE_STORE).get(key)
        req.onsuccess = () => { db.close(); resolve({ ok: true, value: (req.result as T | undefined) ?? null }) }
        req.onerror = () => {
          const err = req.error ?? new Error('idb get failed')
          db.close()
          resolve({ ok: false, error: err, permanent: isPermanentStorageUnavailable(err) })
        }
      } catch (err) {
        try { db.close() } catch { /* ignore */ }
        resolve({ ok: false, error: err, permanent: isPermanentStorageUnavailable(err) })
      }
    })
  } catch (error) {
    return { ok: false, error, permanent: isPermanentStorageUnavailable(error) }
  }
}

async function idbPut<T>(dbName: string, key: string, value: T, shouldAbort?: () => boolean): Promise<boolean> {
  if (!hasIdb() || shouldAbort?.()) return false
  try {
    const db = await openStateDb(dbName)
    if (shouldAbort?.()) {
      db.close()
      return false
    }
    return await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(STATE_STORE, 'readwrite')
        tx.objectStore(STATE_STORE).put(value, key)
        tx.oncomplete = () => { db.close(); resolve(true) }
        tx.onerror = () => { db.close(); resolve(false) }
        tx.onabort = () => { db.close(); resolve(false) }
      } catch {
        try { db.close() } catch { /* ignore */ }
        resolve(false)
      }
    })
  } catch {
    return false
  }
}

async function idbDeleteDb(dbName: string): Promise<boolean> {
  if (!hasIdb()) return true
  return new Promise<boolean>((resolve) => {
    let done = false
    const finish = (ok: boolean) => { if (!done) { done = true; clearTimeout(timer); resolve(ok) } }
    const timer = setTimeout(() => finish(false), 2000)
    try {
      const req = indexedDB.deleteDatabase(dbName)
      req.onsuccess = () => finish(true)
      req.onerror = () => finish(false)
      req.onblocked = () => { /* wait briefly for other tabs' onversionchange handlers to close */ }
    } catch {
      finish(false)
    }
  })
}

function randomDeviceId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return 'web-' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function encodeBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function decodeBytes(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

interface PendingWaiter<T extends E2eeServerOp['op']> {
  ops: T[]
  match: (op: Extract<E2eeServerOp, { op: T }>) => boolean
  resolve: (op: Extract<E2eeServerOp, { op: T }>) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout>
}

type KtDeviceLeaf = { event: string; deviceId: string; identityPub: string }

/**
 * What a conversation holds of a device, next to what the log says of it (`kt_member` in `kt.rs`): its key of today, one
 * it had before the app was installed again, one of a device that is gone, or a key the log never had for it.
 * `leaves` and `active` come from the same verified proof.
 */
export function ktMember(
  leaves: readonly KtDeviceLeaf[],
  active: Record<string, string>,
  deviceId: string,
  key: string,
): 'current' | 'replaced' | 'revoked' | 'unknown' {
  const now = active[deviceId]
  if (now === key) return 'current'
  if (!leaves.some((l) => l.event === 'publish' && l.deviceId === deviceId && l.identityPub === key)) return 'unknown'
  return now ? 'replaced' : 'revoked'
}

export class DmE2eeController {
  private readonly transport: DmE2eeTransport
  private readonly stateDbName: string
  readonly searchIndex: LocalDecryptedSearchIndex
  private readonly tabChannel: BroadcastChannel | null = null
  private readonly tabId = randomDeviceId()
  private readonly logoutGen: number
  private tabSlot = 0
  private tabSlotRelease: (() => void) | null = null
  private memoryOnly = false

  private client: WasmMessagingMlsClient | null = null
  private deviceId = ''
  private amkB64 = ''
  private recoveryKey: string | null = null
  private remoteVault: E2eeVaultRecord | null = null
  private vaultState: VaultUnlockState = 'initializing'
  private started = false
  private disposed = false
  private startPromise: Promise<void> | null = null

  private readonly waiters: Array<PendingWaiter<E2eeServerOp['op']>> = []
  private readonly scopeLocks = new Map<string, Promise<unknown>>()
  private readonly decryptCache = new Map<string, E2eeDecryptedMessage>()
  private readonly syncingScopes = new Set<string>()
  private readonly syncedScopes = new Set<string>()
  private readonly lastSyncAt = new Map<string, number>()
  private readonly scopeTargets = new Map<string, string>()
  private readonly knownDevicesByScope = new Map<string, Map<string, string>>()
  private readonly seenEnvelopeMsgIds = new Map<string, number>()
  private readonly newlyAddedByScope = new Map<string, string[]>()
  private readonly rejoinCredsByScope = new Map<string, Set<string>>()
  private readonly pendingCommits = new Map<string, { target: string; expectedEpoch: number; isBootstrap: boolean }>()
  private readonly attachmentUrls = new Map<string, string>()
  private readonly attachmentInflight = new Map<string, Promise<string | null>>()
  private persistTimer: ReturnType<typeof setTimeout> | null = null
  private persistChain: Promise<boolean> = Promise.resolve(true)
  private vaultChain: Promise<unknown> = Promise.resolve()
  private vaultInitTimer: ReturnType<typeof setTimeout> | null = null
  private vaultInitRetries = 0
  private vaultInitExhausted = false
  private cloudSyncTimer: ReturnType<typeof setTimeout> | null = null
  private cloudSyncRetries = 0
  private cloudSyncDirty = false
  private needsUnlockCheck = false

  constructor(transport: DmE2eeTransport) {
    this.transport = transport
    this.stateDbName = `${STATE_DB_PREFIX}${transport.origin.trim().toLowerCase()}:${transport.ownerId}`
    this.logoutGen = readLogoutGen(this.stateDbName)
    this.searchIndex = new LocalDecryptedSearchIndex(transport.origin, transport.ownerId)
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.tabChannel = new BroadcastChannel(`rooftop-e2ee:${this.stateDbName}`)
        this.tabChannel.onmessage = (ev: MessageEvent) => {
          const msg = ev.data as {
            type?: string
            from?: string
            keyringJson?: string
            amkB64?: string
            recoveryKey?: string
          } | null
          if (!msg || msg.from === this.tabId || this.disposed) return
          if (msg.type === 'logout') {
            // Release all IndexedDB handles and tab slot lock so sibling tab's logout wipe is never blocked.
            this.dispose()
          } else if (msg.type === 'amk_request' && this.vaultState === 'ready' && this.amkB64 && this.client) {
            // Share unlocked AMK + keyring with newly opened sibling tabs in the same browser origin
            // so extra tabs unlock seamlessly without re-prompting for the Recovery Key.
            try {
              this.tabChannel?.postMessage({
                type: 'amk',
                from: this.tabId,
                amkB64: this.amkB64,
                ...(this.recoveryKey ? { recoveryKey: this.recoveryKey } : {}),
                keyringJson: this.client.exportKeyringJson(),
              })
            } catch { /* ignore */ }
          } else if (msg.type === 'amk' && typeof msg.amkB64 === 'string' && this.vaultState === 'locked' && this.client) {
            void this.applyUnlockedAmk(msg.amkB64, msg.recoveryKey, true, msg.keyringJson).catch(() => undefined)
          } else if (msg.type === 'keyring' && typeof msg.keyringJson === 'string' && this.client) {
            try {
              const inserted = this.client.mergeKeyringJson(msg.keyringJson)
              if (inserted > 0) {
                this.decryptCache.clear()
                this.transport.onChange?.()
              }
            } catch { /* ignore */ }
          }
        }
      } catch {
        this.tabChannel = null
      }
    }
  }

  private lastKpLowRefillAt = 0
  private ktStatusByOwner = new Map<string, KtVerificationStatus>()
  /** Consecutive server `rate_limited` answers per owner: bounded so a malicious server cannot hide tamper forever. */
  private ktRateLimitStreak = new Map<string, number>()
  private ktInflight = new Map<string, Promise<KtVerificationStatus>>()

  private ktPinKey(): string {
    return `rooftop.ktPin:${this.transport.origin.trim().toLowerCase().replace(/\/+$/, '')}`
  }

  private ktSelfDevicesKey(): string {
    return `rooftop.ktSelfDevs:${this.transport.origin.trim().toLowerCase().replace(/\/+$/, '')}:${this.transport.ownerId}`
  }

  private readKnownSelfDevices(): Record<string, string> | null {
    if (typeof localStorage === 'undefined') return null
    try {
      const raw = localStorage.getItem(this.ktSelfDevicesKey())
      if (!raw) return null
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, string>
      }
    } catch { /* ignore */ }
    return null
  }

  private writeKnownSelfDevices(devs: Record<string, string>): void {
    if (typeof localStorage === 'undefined') return
    try {
      localStorage.setItem(this.ktSelfDevicesKey(), JSON.stringify(devs))
    } catch { /* ignore */ }
  }

  /** Build a credential -> verified Ed25519 identity pubkey JSON map from all KT-verified owners (always non-null). */
  private ktCredentialMapJson(): string {
    const map: Record<string, string> = {}
    for (const [owner, st] of this.ktStatusByOwner) {
      if (st.status !== 'verified') continue
      for (const [devId, pub] of Object.entries(st.verifiedDevices)) {
        map[encodeDeviceCredential(owner, devId)] = pub
      }
    }
    return JSON.stringify(map)
  }

  /** Extract account IDs requested by a Rust `KtVerificationRequired` error string. */
  private parseKtRequiredOwners(err: unknown): string[] {
    const msg = err instanceof Error ? err.message : String(err ?? '')
    const marker = 'kt_verification_required:'
    const idx = msg.indexOf(marker)
    if (idx < 0) return []
    return msg
      .slice(idx + marker.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  }

  /** A device no message may reach any more: `ensureSession` is not done while it is still in the conversation. */
  private markToLeave(scope: string, cred: string): void {
    this.rejoinCredsByScope.set(scope, (this.rejoinCredsByScope.get(scope) ?? new Set<string>()).add(cred))
  }

  /** Forgets the marked devices that have left the conversation, and says if one is still there. */
  private markedStillThere(scope: string): boolean {
    const marked = this.rejoinCredsByScope.get(scope)
    if (!marked) return false
    const members = new Set(this.snapshot(scope)?.devices ?? [])
    for (const cred of [...marked]) if (!members.has(cred)) marked.delete(cred)
    if (marked.size === 0) this.rejoinCredsByScope.delete(scope)
    return marked.size > 0
  }

  /** Cross-check all active MLS groups against a newly verified owner's KT device keys. */
  private auditActiveGroupsAgainstKt(
    ownerId: string,
    verifiedDevices: Record<string, string>,
    leaves: readonly KtDeviceLeaf[],
  ): string | null {
    if (!this.client) return null
    const prefix = `${new TextEncoder().encode(ownerId).length}:${ownerId}:`
    for (const scope of this.scopeTargets.keys()) {
      const snap = this.snapshot(scope)
      if (!snap) continue
      for (const [cred, sigKey] of Object.entries(snap.deviceKeys)) {
        if (!cred.startsWith(prefix) || cred === this.client.ownCredential) continue
        const rest = cred.slice(prefix.length)
        const colonIdx = rest.indexOf(':')
        const devId = colonIdx > 0 ? rest.slice(colonIdx + 1) : ''
        if (!devId) continue
        const member = ktMember(leaves, verifiedDevices, devId, sigKey)
        if (member === 'unknown') {
          return `MLS group leaf ${ownerId}/${devId} was never in the Key Transparency log`
        }
        // The next sync takes it out, even when a commit is in flight now.
        if (member !== 'current') this.markToLeave(scope, cred)
      }
    }
    return null
  }

  /** Sign an opt-in DM E2EE toggle using this device's MLS Ed25519 leaf key. */
  signDmToggle(scope: string, enabled: boolean, ts = Date.now()): { deviceId: string; ts: number; sig: string } | null {
    if (!this.client || !this.deviceId || this.disposed) return null
    try {
      const sig = this.client.signDmToggle(scope, enabled, ts)
      return { deviceId: this.deviceId, ts, sig }
    } catch {
      return null
    }
  }

  /** Verify a participant's Ed25519 signature over a DM E2EE toggle against MLS group keys or KT-verified keys. */
  verifyDmToggle(
    scope: string,
    actorAccount: string,
    actorDevice: string,
    enabled: boolean,
    ts: number,
    sigB64: string,
  ): boolean {
    if (!this.client || this.disposed || !actorDevice || !sigB64) return false
    const ktStatus = this.ktStatusByOwner.get(actorAccount)
    const ktPub = ktStatus?.status === 'verified' ? (ktStatus.verifiedDevices[actorDevice] ?? null) : null
    try {
      return this.client.verifyDmToggle(scope, actorAccount, actorDevice, enabled, ts, sigB64, ktPub)
    } catch {
      return false
    }
  }

  private readKtPin(): KtCheckpoint | null {
    if (typeof localStorage === 'undefined') return null
    try {
      const raw = localStorage.getItem(this.ktPinKey())
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<KtCheckpoint>
      if (
        typeof parsed.ktPubB64 === 'string'
        && typeof parsed.treeSize === 'number'
        && typeof parsed.rootHashHex === 'string'
      ) {
        return {
          ktPubB64: parsed.ktPubB64,
          treeSize: parsed.treeSize,
          rootHashHex: parsed.rootHashHex,
          ...(typeof parsed.timestamp === 'number' && Number.isFinite(parsed.timestamp) && parsed.timestamp >= 0
            ? { timestamp: parsed.timestamp }
            : {}),
        }
      }
    } catch { /* ignore */ }
    return null
  }

  private writeKtPin(cp: KtCheckpoint): void {
    if (typeof localStorage === 'undefined') return
    try {
      const cur = this.readKtPin()
      if (cur && cur.ktPubB64 === cp.ktPubB64 && cur.treeSize > cp.treeSize) return
      localStorage.setItem(this.ktPinKey(), JSON.stringify(cp))
    } catch { /* ignore */ }
  }

  getKtStatus(ownerId: string): KtVerificationStatus | null {
    return this.ktStatusByOwner.get(ownerId) ?? null
  }

  /**
   * Fetch and cryptographically verify an RFC 6962 Key Transparency proof bundle (Ed25519 STH +
   * append-only consistency proof + Merkle inclusion proofs) via the shared Rust WASM verifier.
   */
  verifyOwnerKt(
    ownerId: string,
    expectedDevices?: ReadonlyArray<{ deviceId: string; identityPub: string }>,
  ): Promise<KtVerificationStatus> {
    if (!ownerId || this.disposed) {
      return Promise.resolve({ status: 'pending', treeSize: 0, consistencyVerified: false, verifiedDevices: {} })
    }
    const validateExpected = (st: KtVerificationStatus): KtVerificationStatus => {
      if (st.status !== 'verified' || !expectedDevices?.length) return st
      for (const d of expectedDevices) {
        const committed = st.verifiedDevices[d.deviceId]
        if (!committed || committed !== d.identityPub) {
          const reason = `device ${d.deviceId} key not committed in Key Transparency log`
          const bad: KtVerificationStatus = {
            status: 'mismatch',
            treeSize: st.treeSize,
            consistencyVerified: st.consistencyVerified,
            verifiedDevices: {},
            reason,
          }
          this.ktStatusByOwner.set(ownerId, bad)
          this.transport.onKtMismatch?.(ownerId, reason)
          this.transport.onChange?.()
          return bad
        }
      }
      return st
    }
    const existing = this.ktInflight.get(ownerId)
    if (existing) {
      return existing.then((st) => validateExpected(st))
    }
    const task = (async (): Promise<KtVerificationStatus> => {
      try {
        await ensureVoiceCryptoWasm()
        if (this.disposed) {
          return { status: 'pending', treeSize: 0, consistencyVerified: false, verifiedDevices: {} }
        }
        const pinned = this.readKtPin()
        const resp = await this.requestOp<'kt_proof' | 'e2ee_error'>(
          {
            op: 'kt_proof',
            ownerId,
            ...(pinned && pinned.treeSize > 0 ? { fromTreeSize: pinned.treeSize } : {}),
          },
          ['kt_proof', 'e2ee_error'],
          (m) =>
            (m.op === 'kt_proof' && m.ownerId === ownerId)
            || (m.op === 'e2ee_error' && !m.scope && m.opName === 'kt_proof'),
        )
        if (resp.op !== 'kt_proof') {
          if (resp.code === 'rate_limited') {
            const existingMismatch = this.ktStatusByOwner.get(ownerId)
            if (existingMismatch?.status === 'mismatch') return existingMismatch
            const streak = (this.ktRateLimitStreak.get(ownerId) ?? 0) + 1
            this.ktRateLimitStreak.set(ownerId, streak)
            if (streak <= 3) {
              throw new KtTransientError('Key Transparency proof temporarily rate-limited')
            }
          }
          const reason = `Key Transparency proof refused by server (${resp.code})`
          const bad: KtVerificationStatus = {
            status: 'mismatch',
            treeSize: pinned?.treeSize ?? 0,
            consistencyVerified: false,
            verifiedDevices: {},
            reason,
          }
          this.ktStatusByOwner.set(ownerId, bad)
          this.transport.onKtMismatch?.(ownerId, reason)
          this.transport.onChange?.()
          return bad
        }
        const bundle = {
          ownerId: resp.ownerId,
          sth: resp.sth,
          ...(resp.fromTreeSize !== undefined ? { fromTreeSize: resp.fromTreeSize } : {}),
          consistencyProof: resp.consistencyProof,
          leaves: resp.leaves,
        }
        const verified = JSON.parse(
          verifyKtProofBundleJson(
            this.transport.origin,
            ownerId,
            JSON.stringify(bundle),
            pinned ? JSON.stringify(pinned) : undefined,
          ),
        ) as {
          checkpoint: KtCheckpoint
          activeDevices: Record<string, string>
          consistencyVerified: boolean
        }
        if (expectedDevices && expectedDevices.length > 0) {
          for (const d of expectedDevices) {
            const committed = verified.activeDevices[d.deviceId]
            if (!committed || committed !== d.identityPub) {
              throw new Error(`device ${d.deviceId} key not committed in Key Transparency log`)
            }
          }
        }
        const groupAuditErr = this.auditActiveGroupsAgainstKt(ownerId, verified.activeDevices, resp.leaves)
        if (groupAuditErr) {
          throw new Error(groupAuditErr)
        }
        // Self-monitoring: detect any unexpected extra device added to our own account in the KT log.
        if (ownerId === this.transport.ownerId) {
          const prevSelf = this.readKnownSelfDevices()
          if (prevSelf) {
            const unknownSelf: string[] = []
            for (const [devId, pub] of Object.entries(verified.activeDevices)) {
              if (devId === this.deviceId) continue
              if (prevSelf[devId] !== pub) {
                unknownSelf.push(encodeDeviceCredential(ownerId, devId))
              }
            }
            if (unknownSelf.length > 0) {
              this.transport.onDeviceNotice?.('self', ownerId, unknownSelf)
            }
          }
          this.writeKnownSelfDevices(verified.activeDevices)
        }
        this.writeKtPin(verified.checkpoint)
        const ok: KtVerificationStatus = {
          status: 'verified',
          treeSize: verified.checkpoint.treeSize,
          ktPubB64: verified.checkpoint.ktPubB64,
          consistencyVerified: verified.consistencyVerified,
          verifiedDevices: verified.activeDevices,
        }
        this.ktRateLimitStreak.delete(ownerId)
        this.ktStatusByOwner.set(ownerId, ok)
        this.transport.onChange?.()
        return ok
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        // Only treat typed transport/timeout/disposed errors as transient so a server-controlled
        // deviceId (e.g. "offline-1") can NEVER suppress a real cryptographic mismatch alert.
        if (err instanceof KtTransientError) {
          // A real cryptographic mismatch is sticky: a later timeout or rate-limit NEVER clears it.
          const prev = this.ktStatusByOwner.get(ownerId)
          if (prev?.status === 'mismatch') return prev
          // Never return a stale cached `verified` status on timeout/transient error when
          // `expectedDevices` includes any device/key not already present in that verified snapshot!
          const prevCoversExpected =
            prev?.status === 'verified'
            && (!expectedDevices?.length
              || expectedDevices.every((d) => prev.verifiedDevices[d.deviceId] === d.identityPub))
          if (prevCoversExpected && prev) return prev
          return {
            status: 'pending',
            treeSize: this.readKtPin()?.treeSize ?? 0,
            consistencyVerified: false,
            verifiedDevices: {},
          }
        }
        const bad: KtVerificationStatus = {
          status: 'mismatch',
          treeSize: this.readKtPin()?.treeSize ?? 0,
          consistencyVerified: false,
          verifiedDevices: {},
          reason,
        }
        this.ktStatusByOwner.set(ownerId, bad)
        this.transport.onKtMismatch?.(ownerId, reason)
        this.transport.onChange?.()
        return bad
      } finally {
        this.ktInflight.delete(ownerId)
      }
    })()
    this.ktInflight.set(ownerId, task)
    return task
  }

  private isLogoutFenced(): boolean {
    return this.disposed || readLogoutGen(this.stateDbName) !== this.logoutGen
  }

  private bundleKey(): string {
    return `bundle:${this.tabSlot}`
  }

  get isReady(): boolean {
    return this.started && !this.disposed && this.client !== null
  }

  get currentDeviceId(): string {
    return this.deviceId
  }

  get currentVaultState(): VaultUnlockState {
    return this.vaultState
  }

  get isVaultInitExhausted(): boolean {
    return this.vaultInitExhausted && this.vaultState === 'initializing'
  }

  get hasPrfPasskeyLinked(): boolean {
    return Boolean(this.remoteVault?.prfCredId && this.remoteVault?.wrappedByPrf)
  }

  get currentRecoveryKey(): string | null {
    return this.recoveryKey
  }

  get currentVaultRecord(): E2eeVaultRecord | null {
    return this.remoteVault
  }

  /**
   * Zero-friction bootstrap: restores sealed local MLS state (or generates fresh X-Wing device + AMK),
   * publishes KeyPackages to the server, and synchronizes the Account Key Vault on Home.
   */
  async start(): Promise<void> {
    if (this.disposed) return
    if (this.startPromise) return this.startPromise
    this.startPromise = (async () => {
      await ensureVoiceCryptoWasm()
      await this.searchIndex.open()
      if (this.isLogoutFenced()) return

      // Acquire an exclusive per-tab slot so concurrent browser tabs never share a `deviceId`/MLS leaf.
      if (!this.tabSlotRelease) {
        const acquired = await acquireTabSlot(this.stateDbName, this.tabId, () => {
          // If another plain-HTTP tab claims our localStorage lease after background timer throttling,
          // stop persisting to this slot immediately so two tabs never overwrite each other's MLS state.
          this.memoryOnly = true
        })
        if (this.isLogoutFenced()) {
          acquired.release()
          return
        }
        this.tabSlot = acquired.slot
        this.tabSlotRelease = acquired.release
        this.memoryOnly = acquired.memoryOnly || !hasIdb()
      }

      let saved: PersistedLocalBundle | null = null
      if (!this.memoryOnly) {
        const loaded = await withStorageLock(this.stateDbName, async () => {
          const slotRead = await idbGet<PersistedLocalBundle>(this.stateDbName, this.bundleKey())
          if (!slotRead.ok || slotRead.value !== null || this.tabSlot !== 0) return slotRead
          // Slot 0 migrates legacy single-key `'bundle'` snapshot transparently.
          return idbGet<PersistedLocalBundle>(this.stateDbName, 'bundle')
        })
        if (this.isLogoutFenced()) return
        if (!loaded.ok) {
          if (loaded.permanent) {
            // Permanent storage unavailability (private browsing / disabled IDB): operate cleanly in memory.
            this.memoryOnly = true
          } else {
            // NEVER treat a transient IndexedDB read failure as a brand-new device: abort start() cleanly
            // so we never overwrite an existing device's MLS state, KeyPackages, or AMK.
            throw new Error(`e2ee local state read failed: ${String(loaded.error)}`)
          }
        } else {
          saved = loaded.value
        }
      }
      let droppedScopes: string[] = []
      if (saved && saved.deviceId && saved.amkB64 && saved.sealedClientJson) {
        try {
          this.client = WasmMessagingMlsClient.importEncryptedState(
            this.transport.origin,
            this.transport.ownerId,
            saved.deviceId,
            saved.amkB64,
            saved.sealedClientJson,
          )
          this.deviceId = saved.deviceId
          this.amkB64 = saved.amkB64
          this.recoveryKey = saved.recoveryKey ?? null
          try {
            droppedScopes = JSON.parse(this.client.takeDroppedScopesJson()) as string[]
          } catch {
            droppedScopes = []
          }
        } catch {
          // Corrupted/upgraded sealed MLS snapshot: PRESERVE `saved.amkB64` and `saved.recoveryKey`
          // so the cloud vault & historical DM keyring still unlock automatically with zero data loss!
          this.client = null
          this.amkB64 = saved.amkB64
          this.recoveryKey = saved.recoveryKey ?? null
        }
      }

      const freshDevice = !this.client
      const hadUnlockedVault = Boolean(saved?.vaultUnlocked)
      this.needsUnlockCheck = (freshDevice && !this.amkB64) || !hadUnlockedVault
      if (!this.client) {
        this.deviceId = randomDeviceId()
        if (!this.amkB64) this.amkB64 = generateAmkB64()
        this.client = new WasmMessagingMlsClient(this.transport.ownerId, this.deviceId)
      }

      this.started = true
      await this.publishDeviceKeyPackages(KP_BATCH_SIZE)
      for (const scope of droppedScopes) {
        const tail = scope.split(':').slice(3).join(':')
        const target = tail.startsWith('g:')
          ? tail
          : tail.includes(':')
            ? (tail.split(':').find((p) => p !== this.transport.ownerId) ?? '')
            : tail
        if (target) this.scheduleSyncScope(scope, target, true)
      }

      if (this.transport.withVault) {
        await this.syncVaultOnStart(this.needsUnlockCheck)
      } else {
        this.vaultState = 'ready'
      }

      await this.persistLocalNow()
      this.transport.onChange?.()
    })().catch((err) => {
      this.startPromise = null
      throw err
    })
    return this.startPromise
  }

  /** Re-publish KeyPackages after a WebSocket reconnect so the server binds `e2eeDeviceId` to the new socket. */
  async onReconnect(): Promise<void> {
    if (!this.client || this.disposed) return
    await this.publishDeviceKeyPackages(4)
    // Reconcile any commit left pending across a network drop immediately.
    for (const [scope, meta] of this.pendingCommits) {
      this.scheduleSyncScope(scope, meta.target, true)
    }
    if (this.transport.withVault && this.vaultState === 'initializing') {
      if (this.vaultInitTimer) {
        clearTimeout(this.vaultInitTimer)
        this.vaultInitTimer = null
      }
      this.vaultInitRetries = 0
      this.vaultInitExhausted = false
      await this.syncVaultOnStart(this.needsUnlockCheck)
      await this.persistLocalNow()
      this.transport.onChange?.()
    } else if (this.transport.withVault && this.vaultState === 'ready' && this.cloudSyncDirty) {
      void this.flushKeyringSync()
    }
  }

  /** Manual retry hook when vault initialization exhausted retries while offline. */
  async retryVaultSync(): Promise<void> {
    if (!this.transport.withVault || this.disposed || this.vaultState !== 'initializing') return
    if (this.vaultInitTimer) {
      clearTimeout(this.vaultInitTimer)
      this.vaultInitTimer = null
    }
    this.vaultInitRetries = 0
    this.vaultInitExhausted = false
    await this.syncVaultOnStart(this.needsUnlockCheck)
    await this.persistLocalNow()
    this.transport.onChange?.()
  }

  /**
   * Classify why an E2EE envelope is currently unreadable so the UI never displays
   * an endless syncing spinner for pre-join history or offline-peer welcomes.
   */
  classifyUnreadable(scope: string, envelopeEpoch: number): E2eeUnreadableReason {
    const curEpoch = this.snapshot(scope)?.epoch
    const vaultLoading = this.transport.withVault && this.vaultState === 'initializing' && !this.vaultInitExhausted
    const vaultLocked = this.transport.withVault && this.vaultState === 'locked'
    const syncInflight = this.syncingScopes.has(scope)
    const scopeSynced = this.syncedScopes.has(scope)

    if (curEpoch !== undefined && envelopeEpoch <= curEpoch) {
      if (vaultLoading) return 'syncing'
      return vaultLocked ? 'pre_join_vault_locked' : 'pre_join_no_key'
    }
    if (curEpoch !== undefined) {
      if (syncInflight || !scopeSynced || vaultLoading) return 'syncing'
      return vaultLocked ? 'pre_join_vault_locked' : 'pre_join_no_key'
    }
    if (syncInflight || !scopeSynced || vaultLoading) return 'syncing'
    return vaultLocked ? 'pre_join_vault_locked' : 'waiting_for_peer_invite'
  }

  /** Flush any pending encrypted keyring upload deterministically to the server vault. */
  async flushKeyringSync(): Promise<boolean> {
    if (!this.transport.withVault || this.vaultState !== 'ready' || this.disposed) return false
    if (this.cloudSyncTimer) {
      clearTimeout(this.cloudSyncTimer)
      this.cloudSyncTimer = null
    }
    const keyring = this.sealCurrentKeyring()
    if (!keyring) return false
    const ok = await this.pushVaultUpdate({ keyring })
    if (ok) {
      this.cloudSyncDirty = false
      this.cloudSyncRetries = 0
      await this.persistLocalNow()
    }
    return ok
  }

  /** Route every incoming `{ t: 'e2ee', ... }` server frame into this controller. */
  handleServerOp(op: E2eeServerOp): void {
    if (this.disposed) return

    // Wake any pending request/response waiter matching this frame first.
    for (let i = 0; i < this.waiters.length; i += 1) {
      const w = this.waiters[i]!
      if (w.ops.includes(op.op) && w.match(op as never)) {
        this.waiters.splice(i, 1)
        clearTimeout(w.timer)
        w.resolve(op as never)
        break
      }
    }

    switch (op.op) {
      case 'device_published': {
        if (op.remainingKps < KP_REFILL_THRESHOLD && this.client) {
          void this.publishDeviceKeyPackages(KP_BATCH_SIZE)
        }
        break
      }
      case 'kp_low': {
        if (
          op.deviceId === this.deviceId
          && this.client
          && Date.now() - this.lastKpLowRefillAt > 5_000
        ) {
          this.lastKpLowRefillAt = Date.now()
          void this.publishDeviceKeyPackages(KP_BATCH_SIZE)
        }
        break
      }
      case 'commit': {
        if (!this.client) return
        if (op.senderOwner === this.transport.ownerId && op.senderDevice === this.deviceId) {
          const pending = this.pendingCommits.get(op.scope)
          if (pending && pending.expectedEpoch + 1 === op.epoch && this.client.hasPendingCommit(op.scope)) {
            void this.withScopeLock(op.scope, async () => {
              const p = this.pendingCommits.get(op.scope)
              if (p && p.expectedEpoch + 1 === op.epoch && this.client?.hasPendingCommit(op.scope)) {
                this.client.commitConfirmedJson(op.scope)
                this.pendingCommits.delete(op.scope)
                this.recordKnownDevices(op.scope, op.target)
                this.decryptCache.clear()
                this.schedulePersistAndVaultSync()
                this.transport.onChange?.()
              }
            })
          }
          return
        }
        void this.withScopeLock(op.scope, async () => {
          await this.applyStoredEvents(op.scope, op.target, [
            {
              id: 0,
              scope: op.scope,
              epoch: op.epoch,
              kind: 'commit',
              senderOwner: op.senderOwner,
              senderDevice: op.senderDevice,
              payload: op.commit,
              createdAt: Date.now(),
            },
          ])
        })
        break
      }
      case 'welcome': {
        if (!this.client) return
        if (op.targetCredential !== this.client.ownCredential) return
        void this.withScopeLock(op.scope, async () => {
          await this.applyStoredEvents(op.scope, op.target, [
            {
              id: 0,
              scope: op.scope,
              epoch: op.epoch,
              kind: 'welcome',
              senderOwner: op.senderOwner,
              senderDevice: op.senderDevice,
              payload: op.welcome,
              createdAt: Date.now(),
            },
          ])
        })
        break
      }
      case 'vault': {
        // Merge any peer-uploaded keyring epochs BEFORE updating `remoteVault.version` so our next
        // optimistic CAS `vault_put` never overwrites another device's newly persisted epoch keys.
        if (op.vault?.keyring && this.vaultState === 'ready' && this.client && this.amkB64) {
          try {
            const bytes = openVaultBlobBytes(
              this.transport.origin,
              this.transport.ownerId,
              'keyring-v1',
              this.amkB64,
              JSON.stringify(op.vault.keyring),
            )
            const inserted = this.client.mergeKeyringJson(decodeBytes(bytes))
            if (inserted > 0) {
              this.decryptCache.clear()
              void this.persistLocalNow()
            }
          } catch {
            // Keep remoteVault updated; conflict/unlock paths handle AMK mismatch cleanly.
          }
        }
        this.remoteVault = op.vault
        this.transport.onChange?.()
        break
      }
      case 'rejoin_requested': {
        if (!this.client) return
        if (op.ownerId === this.transport.ownerId && op.deviceId === this.deviceId) return
        if (this.client.hasGroup(op.scope)) {
          const cred = encodeDeviceCredential(op.ownerId, op.deviceId)
          let set = this.rejoinCredsByScope.get(op.scope)
          if (!set) {
            set = new Set()
            this.rejoinCredsByScope.set(op.scope, set)
          }
          set.add(cred)
          this.scopeTargets.set(op.scope, op.target)
          void this.ensureSession(op.scope, op.target, { requireE2ee: true }).catch(() => undefined)
        }
        break
      }
      case 'device_revoked': {
        if (!this.client) return
        if (op.scope) {
          const target = this.scopeTargets.get(op.scope)
          if (target && this.client.hasGroup(op.scope)) {
            void this.ensureSession(op.scope, target, { requireE2ee: true }).catch(() => undefined)
          }
        } else {
          for (const [scope, target] of this.scopeTargets) {
            if (this.client.hasGroup(scope)) {
              const snap = this.snapshot(scope)
              const affected = (snap?.devices ?? []).filter((cred) =>
                op.deviceId === '*'
                  ? cred.startsWith(`${new TextEncoder().encode(op.ownerId).length}:${op.ownerId}:`)
                  : cred === encodeDeviceCredential(op.ownerId, op.deviceId),
              )
              for (const cred of affected) if (cred !== this.client.ownCredential) this.markToLeave(scope, cred)
              if (affected.length > 0) {
                void this.ensureSession(scope, target, { requireE2ee: true }).catch(() => undefined)
              }
            }
          }
        }
        break
      }
      default:
        break
    }
  }

  /**
   * Ensure the MLS X-Wing group for `(scope, target)` exists and includes every authorized device.
   * Returns `'ready'` when E2EE encryption is active, or `'legacy_plaintext'` when no peer device
   * exists yet and `requireE2ee` is false.
   */
  async ensureSession(
    scope: string,
    target: string,
    opts?: { requireE2ee?: boolean },
  ): Promise<'ready' | 'legacy_plaintext'> {
    await this.start()
    if (!this.client) throw new Error('e2ee client unavailable')
    this.scopeTargets.set(scope, target)

    return this.withScopeLock(scope, async () => {
      // If a previous commit timed out while offline, reconcile it authoritatively with the server first.
      const priorPending = this.pendingCommits.get(scope)
      if (priorPending) {
        const syncResp = await this.requestOp<'sync_events' | 'e2ee_error'>(
          {
            op: 'sync',
            scope,
            target,
            afterEpoch: priorPending.isBootstrap ? -1 : priorPending.expectedEpoch,
            deviceId: this.deviceId,
          },
          ['sync_events', 'e2ee_error'],
          (m) =>
            (m.op === 'sync_events' && m.scope === scope)
            || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'sync'))),
        )
        if (syncResp.op === 'sync_events') {
          await this.reconcilePendingCommitFromSync(scope, target, syncResp.events)
        }
      }
      for (let attempt = 0; attempt < CAS_MAX_RETRIES; attempt += 1) {
        const devResp = await this.requestOp<'devices' | 'e2ee_error'>(
          { op: 'fetch_devices', scope, target },
          ['devices', 'e2ee_error'],
          (m) =>
            (m.op === 'devices' && m.scope === scope)
            || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'fetch_devices'))),
        )
        if (devResp.op === 'e2ee_error') {
          throw new Error(`e2ee fetch_devices failed: ${devResp.code}`)
        }

        const otherDevices = devResp.devices.filter((d) => d.ownerId !== this.transport.ownerId)
        // Fail-closed Key Transparency gate: await cryptographic verification of every owner in
        // `devResp.devices` BEFORE replaying Welcomes/Commits, admitting any KeyPackage, or encrypting.
        const verifiedPubByOwnerDev = new Map<string, string>()
        if (devResp.devices.length > 0) {
          const byOwner = new Map<string, Array<{ deviceId: string; identityPub: string }>>()
          for (const d of devResp.devices) {
            const list = byOwner.get(d.ownerId) ?? []
            list.push({ deviceId: d.deviceId, identityPub: d.identityPub })
            byOwner.set(d.ownerId, list)
          }
          const ktChecks = await Promise.all(
            [...byOwner.entries()].map(async ([owner, devs]) => ({
              owner,
              status: await this.verifyOwnerKt(owner, devs),
            })),
          )
          for (const { owner, status } of ktChecks) {
            if (status.status !== 'verified') {
              throw new Error(`Key Transparency verification failed for ${owner}: ${status.reason ?? status.status}`)
            }
            for (const [devId, pub] of Object.entries(status.verifiedDevices)) {
              verifiedPubByOwnerDev.set(`${owner}:${devId}`, pub)
            }
          }
        }

        // Now replay any commits/Welcomes persisted on the server with 100% KT-verified member keys!
        await this.applyStoredEvents(scope, target, devResp.events)
        if (devResp.hasMore) {
          for (let page = 0; page < SYNC_MAX_PAGES; page += 1) {
            const beforeEp = this.snapshot(scope)?.epoch ?? -1
            const pageResp = await this.requestOp<'sync_events' | 'e2ee_error'>(
              { op: 'sync', scope, target, afterEpoch: beforeEp, deviceId: this.deviceId },
              ['sync_events', 'e2ee_error'],
              (m) =>
                (m.op === 'sync_events' && m.scope === scope)
                || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'sync'))),
            )
            if (pageResp.op !== 'sync_events') break
            await this.applyStoredEvents(scope, target, pageResp.events)
            const afterEp = this.snapshot(scope)?.epoch ?? -1
            if (!pageResp.hasMore || afterEp <= beforeEp) break
          }
        }
        const hasGroup = this.client!.hasGroup(scope)
        if (otherDevices.length === 0 && !opts?.requireE2ee && !hasGroup && devResp.groupEpoch === null) {
          return 'legacy_plaintext'
        }

        if (!hasGroup && devResp.groupEpoch === null) {
          // Bootstrap new epoch-0 group and bind every KeyPackage's leaf Ed25519 key strictly to its
          // KT-verified pubkey (never fall back to server-supplied `d.identityPub`).
          const toAdd = devResp.devices
            .filter(
              (d): d is E2eeDeviceBundle & { keyPackage: string } =>
                Boolean(d.keyPackage)
                && !(d.ownerId === this.transport.ownerId && d.deviceId === this.deviceId),
            )
            .map((d) => {
              const verifiedPub = verifiedPubByOwnerDev.get(`${d.ownerId}:${d.deviceId}`)
              if (!verifiedPub) {
                throw new Error(`device ${d.deviceId} key missing from verified Key Transparency log`)
              }
              return {
                account_id: d.ownerId,
                device_id: d.deviceId,
                key_package: d.keyPackage,
                expected_identity_pub: verifiedPub,
              }
            })
          if (otherDevices.length > 0 && toAdd.length === 0) {
            throw new Error('peer devices have no available key packages yet')
          }

          this.client!.createGroupJson(scope)
          let commitPayload: {
            expected_epoch: number
            commit_b64: string
            welcome_b64: string | null
            added_credentials: string[]
          }
          if (toAdd.length > 0) {
            const staged = JSON.parse(
              this.client!.stageSyncDevicesJson(scope, JSON.stringify(toAdd), '[]'),
            ) as {
              commit: {
                expected_epoch: number
                commit_b64: string
                welcome_b64: string | null
                added_credentials: string[]
              } | null
              rejected_credentials?: string[]
            }
            if (staged.rejected_credentials && staged.rejected_credentials.length > 0) {
              this.client!.dropGroup(scope)
              const reason = `KeyPackage leaf signature key mismatch against Key Transparency (${staged.rejected_credentials.join(', ')})`
              this.transport.onKtMismatch?.(target, reason)
              throw new Error(reason)
            }
            if (!staged.commit) {
              this.client!.dropGroup(scope)
              throw new Error('failed to stage bootstrap commit for peer devices')
            }
            commitPayload = staged.commit
          } else {
            // Single-member bootstrap (e.g., creator alone in a newly created Encrypted Private Channel).
            commitPayload = JSON.parse(this.client!.stageSelfUpdateJson(scope)) as {
              expected_epoch: number
              commit_b64: string
              welcome_b64: string | null
              added_credentials: string[]
            }
          }

          const ack = await this.submitCommit(scope, target, {
            expectedEpoch: commitPayload.expected_epoch,
            commit: commitPayload.commit_b64,
            welcome: commitPayload.welcome_b64 ?? undefined,
            addedCredentials: commitPayload.added_credentials,
            isBootstrap: true,
          })
          if (ack === 'ok') {
            this.recordKnownDevices(scope, target)
            return 'ready'
          }
          // CAS conflict: another peer bootstrapped concurrently; loop & sync their Welcome!
          continue
        }

        if (!hasGroup && devResp.groupEpoch !== null) {
          // Group already exists on server: force a fresh sync(-1) to claim any pending Welcome
          // and trigger a durable peer re-Welcome request if this is a fresh/reinstalled device.
          try {
            const syncResp = await this.requestOp<'sync_events' | 'e2ee_error'>(
              { op: 'sync', scope, target, afterEpoch: -1, deviceId: this.deviceId },
              ['sync_events', 'e2ee_error'],
              (m) =>
                (m.op === 'sync_events' && m.scope === scope)
                || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'sync'))),
            )
            if (syncResp.op === 'sync_events') {
              await this.applyStoredEvents(scope, target, syncResp.events)
              this.syncedScopes.add(scope)
              if (this.client!.hasGroup(scope)) continue
            }
          } catch {
            // Fall through to brief live Welcome wait or fail-closed error.
          }
          // Wait briefly for an online peer/device reacting to the server's durable invite signal.
          try {
            const liveWelcome = await new Promise<Extract<E2eeServerOp, { op: 'welcome' }> | null>((resolve) => {
              const timer = setTimeout(() => {
                const idx = this.waiters.indexOf(waiter)
                if (idx >= 0) this.waiters.splice(idx, 1)
                resolve(null)
              }, 3_000)
              const waiter: PendingWaiter<E2eeServerOp['op']> = {
                ops: ['welcome'],
                match: (m) =>
                  m.op === 'welcome'
                  && m.scope === scope
                  && m.targetCredential === this.client?.ownCredential,
                resolve: (m) => resolve(m as Extract<E2eeServerOp, { op: 'welcome' }>),
                reject: () => resolve(null),
                timer,
              }
              this.waiters.push(waiter)
            })
            if (liveWelcome && this.client && !this.disposed) {
              await this.applyStoredEvents(scope, target, [
                {
                  id: 0,
                  scope: liveWelcome.scope,
                  epoch: liveWelcome.epoch,
                  kind: 'welcome',
                  senderOwner: liveWelcome.senderOwner,
                  senderDevice: liveWelcome.senderDevice,
                  payload: liveWelcome.welcome,
                  createdAt: Date.now(),
                },
              ])
              if (this.client.hasGroup(scope)) continue
            }
          } catch {
            // Ignore and fail closed below.
          }
          // NEVER silently downgrade to plaintext on a fresh/reinstalled device.
          throw new Error('waiting for group key invite from another member')
        }

        // We are in the group: check if any authorized device needs to be added or revoked/rejoining device removed.
        const snap = this.snapshot(scope)
        const currentCreds = new Set(snap?.devices ?? [])
        const authorizedCreds = new Set(devResp.devices.map((d) => encodeDeviceCredential(d.ownerId, d.deviceId)))
        const rejoinSet = this.rejoinCredsByScope.get(scope)
        const credsWithFreshKp = new Set(
          devResp.devices
            .filter((d) => Boolean(d.keyPackage))
            .map((d) => encodeDeviceCredential(d.ownerId, d.deviceId)),
        )
        // Installed again: its old key goes out now, even when the new one has no KeyPackage to come back with yet.
        // Otherwise the next message would still be readable with the old key.
        const replaced = devResp.devices
          .filter((d) => {
            const key = snap?.deviceKeys[encodeDeviceCredential(d.ownerId, d.deviceId)]
            const verifiedPub = verifiedPubByOwnerDev.get(`${d.ownerId}:${d.deviceId}`)
            return Boolean(key && verifiedPub && key !== verifiedPub)
          })
          .map((d) => encodeDeviceCredential(d.ownerId, d.deviceId))
        // Only evict any other leaf for rejoin when the server still confirms a pending rejoin
        // (by serving a fresh KeyPackage); if an earlier commit already added this device, skip eviction.
        const rejoinToRemove = [
          ...new Set([...replaced, ...[...(rejoinSet ?? [])].filter((cred) => credsWithFreshKp.has(cred))]),
        ].filter((cred) => cred !== this.client!.ownCredential && currentCreds.has(cred))

        const missingDevices = devResp.devices
          .filter((d): d is E2eeDeviceBundle & { keyPackage: string } => {
            const cred = encodeDeviceCredential(d.ownerId, d.deviceId)
            return !currentCreds.has(cred) && Boolean(d.keyPackage)
          })
          .map((d) => {
            const verifiedPub = verifiedPubByOwnerDev.get(`${d.ownerId}:${d.deviceId}`)
            if (!verifiedPub) {
              throw new Error(`device ${d.deviceId} key missing from verified Key Transparency log`)
            }
            return {
              account_id: d.ownerId,
              device_id: d.deviceId,
              key_package: d.keyPackage,
              expected_identity_pub: verifiedPub,
            }
          })

        const staleCreds = [
          ...new Set([
            ...[...currentCreds].filter(
              (cred) => cred !== this.client!.ownCredential && !authorizedCreds.has(cred),
            ),
            ...rejoinToRemove,
          ]),
        ]

        if (missingDevices.length === 0 && staleCreds.length === 0) {
          this.rejoinCredsByScope.delete(scope)
          this.recordKnownDevices(scope, target)
          return 'ready'
        }

        const staged = JSON.parse(
          this.client!.stageSyncDevicesJson(
            scope,
            JSON.stringify(missingDevices),
            JSON.stringify(staleCreds),
          ),
        ) as {
          commit: {
            expected_epoch: number
            commit_b64: string
            welcome_b64: string | null
            added_credentials: string[]
            removed_credentials: string[]
          } | null
          rejected_credentials?: string[]
        }
        if (staged.rejected_credentials && staged.rejected_credentials.length > 0) {
          if (this.client!.hasPendingCommit(scope)) {
            try { this.client!.clearPendingCommit(scope) } catch { /* ignore */ }
          }
          const reason = `KeyPackage leaf signature key mismatch against Key Transparency (${staged.rejected_credentials.join(', ')})`
          this.transport.onKtMismatch?.(target, reason)
          throw new Error(reason)
        }
        if (!staged.commit) {
          if (staleCreds.length > 0) {
            throw new Error('failed to stage removal of revoked device(s)')
          }
          this.recordKnownDevices(scope, target)
          return 'ready'
        }

        // It comes in with this commit: only a mark set from now on would ask for more.
        for (const cred of staged.commit.added_credentials) this.rejoinCredsByScope.get(scope)?.delete(cred)
        const ack = await this.submitCommit(scope, target, {
          expectedEpoch: staged.commit.expected_epoch,
          commit: staged.commit.commit_b64,
          welcome: staged.commit.welcome_b64 ?? undefined,
          addedCredentials: staged.commit.added_credentials,
          removedCredentials: staged.commit.removed_credentials,
        })
        if (ack === 'ok') {
          // A device marked while the commit was in flight is still there: its turn now, before any message.
          const stillThere = this.markedStillThere(scope)
          // If we just evicted a lagging authorized leaf for compaction rejoin, loop once to re-add it with a fresh Welcome!
          if (stillThere || rejoinToRemove.length > 0) continue
          this.recordKnownDevices(scope, target)
          return 'ready'
        }
      }
      throw new Error('e2ee commit cas retries exhausted')
    })
  }

  /** Encrypt an outgoing message (body + optional encrypted attachment descriptors) into a wire envelope. */
  async encryptOutgoing(
    scope: string,
    target: string,
    text: string,
    attachments: E2eeAttachmentDescriptor[] = [],
    opts?: { requireE2ee?: boolean; editMsgId?: number; persona?: Pick<MessagePersona, 'color' | 'style'> },
  ): Promise<EncryptedMessageEnvelope | null> {
    const mode = await this.ensureSession(scope, target, opts)
    if (mode !== 'ready' || !this.client) return null
    const appearance = cleanAppearance(opts?.persona)
    const payload: E2eeDecryptedMessage = {
      v: 1,
      text,
      ...(appearance ? { appearance } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(opts?.editMsgId !== undefined ? { edit_msg_id: opts.editMsgId } : {}),
    }
    const envJson = this.client.encryptMessageJson(scope, JSON.stringify(payload))
    return JSON.parse(envJson) as EncryptedMessageEnvelope
  }

  /**
   * Synchronously decrypt an E2EE envelope (using O(1) cache + local epoch keyring).
   * Enforces live revocation checks (`decryptMessageLive`) on real-time arrivals, anti-replay
   * binding of `(scope, epoch, sender_device, iv_b64)` to a single `msgId`, and anti-edit-swap checks.
   * If local MLS state lags behind `envelope.epoch`, schedules a background `sync` and returns `null`
   * until the missing commit/Welcome arrives and triggers `onChange()`.
   */
  decryptEnvelope(
    scope: string,
    target: string,
    senderOwner: string,
    envelope: EncryptedMessageEnvelope,
    meta?: { msgId: number; name: string; at: number; isLive?: boolean; isEdit?: boolean },
  ): E2eeDecryptedMessage | null {
    if (!isValidEncryptedEnvelope(envelope)) return null
    const replayKey = `${scope}:${envelope.epoch}:${envelope.sender_device}:${envelope.iv_b64}`
    if (meta) {
      const boundMsgId = this.seenEnvelopeMsgIds.get(replayKey)
      if (boundMsgId !== undefined && boundMsgId !== meta.msgId) {
        return null
      }
    }
    const cacheKey = `${scope}:${senderOwner}:${meta?.msgId ?? 0}:${meta?.isEdit ? 'e' : 'n'}:${envelope.epoch}:${envelope.iv_b64}`
    const cached = this.decryptCache.get(cacheKey)
    if (cached) return cached

    if (!this.client) return null
    try {
      const raw = meta?.isLive
        ? this.client.decryptMessageLive(scope, senderOwner, JSON.stringify(envelope))
        : this.client.decryptMessage(scope, senderOwner, JSON.stringify(envelope))
      const parsed = JSON.parse(raw) as E2eeDecryptedMessage
      if (!parsed || typeof parsed.text !== 'string') return null
      // Anti-edit-swap:
      // - A live edit event (`isLive && isEdit`) MUST carry `edit_msg_id === meta.msgId`.
      // - A brand-new live message (`isLive && !isEdit`) MUST NOT carry `edit_msg_id`.
      // - Historical scrollback (`!isLive`, including pre-upgrade edits) accepts `undefined` or `meta.msgId`,
      //   never another message's ID.
      const editBindingOk = meta?.isLive && meta?.isEdit
        ? parsed.edit_msg_id === meta.msgId
        : meta?.isLive
          ? parsed.edit_msg_id === undefined
          : parsed.edit_msg_id === undefined || parsed.edit_msg_id === meta?.msgId
      if (!editBindingOk) return null
      if (meta) {
        if (this.seenEnvelopeMsgIds.size >= MAX_DECRYPT_CACHE) {
          const oldest = this.seenEnvelopeMsgIds.keys().next().value
          if (oldest !== undefined) this.seenEnvelopeMsgIds.delete(oldest)
        }
        this.seenEnvelopeMsgIds.set(replayKey, meta.msgId)
      }
      this.cacheDecrypted(cacheKey, parsed)
      if (meta) {
        this.searchIndex.indexMessage({
          scope,
          target,
          msgId: meta.msgId,
          author: senderOwner,
          name: meta.name,
          text: parsed.text,
          at: meta.at,
          attachmentNames: (parsed.attachments ?? []).map((a) => a.name),
        })
      }
      return parsed
    } catch {
      const curEpoch = this.snapshot(scope)?.epoch
      // Forward MLS Sync can never recover keys for epochs <= our current joined epoch.
      if (curEpoch === undefined || envelope.epoch > curEpoch) {
        this.scheduleSyncScope(scope, target)
      }
      return null
    }
  }

  /** Encrypt a file client-side (AES-256-GCM + SHA-256), upload as opaque blob, and return its descriptor. */
  async encryptAndUploadFile(
    blob: Blob,
    meta: { name: string; mime: string; width?: number; height?: number; spoiler?: boolean; alt?: string },
    onProgress?: (pct: number) => void,
  ): Promise<{ fileRef: FileRef; descriptor: E2eeAttachmentDescriptor }> {
    await ensureVoiceCryptoWasm()
    const rawBytes = new Uint8Array(await blob.arrayBuffer())
    const encrypted = encryptAttachment(rawBytes)
    const ctCopy = new Uint8Array(encrypted.ciphertext)
    const encMeta = JSON.parse(encrypted.metaJson) as {
      key_b64: string
      iv_b64: string
      sha256_hex: string
      plaintext_size: number
    }
    encrypted.free()

    const fileRef = await this.transport.uploadEncrypted(
      new Blob([ctCopy], { type: 'application/octet-stream' }),
      onProgress,
    )
    const descriptor: E2eeAttachmentDescriptor = {
      id: fileRef.id,
      key_b64: encMeta.key_b64,
      iv_b64: encMeta.iv_b64,
      sha256_hex: encMeta.sha256_hex,
      name: meta.name,
      mime: meta.mime || blob.type || 'application/octet-stream',
      size: encMeta.plaintext_size,
      ...(meta.width ? { width: meta.width } : {}),
      ...(meta.height ? { height: meta.height } : {}),
      ...(meta.spoiler ? { spoiler: true } : {}),
      ...(meta.alt ? { alt: meta.alt } : {}),
    }
    return { fileRef, descriptor }
  }

  /** Download an opaque encrypted blob, verify SHA-256 + AES-256-GCM tag, and return a cached Object URL. */
  decryptAttachmentUrl(descriptor: E2eeAttachmentDescriptor): Promise<string | null> {
    const cacheKey = `${descriptor.id}:${descriptor.sha256_hex}`
    const existing = this.attachmentUrls.get(cacheKey)
    if (existing) return Promise.resolve(existing)
    const inflight = this.attachmentInflight.get(cacheKey)
    if (inflight) return inflight

    const task = (async () => {
      try {
        if (this.disposed) return null
        await ensureVoiceCryptoWasm()
        if (this.disposed) return null
        const res = await fetch(this.transport.fileUrl(descriptor.id))
        if (!res.ok || this.disposed) return null
        const ctBytes = new Uint8Array(await res.arrayBuffer())
        if (this.disposed) return null
        const plain = decryptAttachment(ctBytes, descriptor.key_b64, descriptor.iv_b64, descriptor.sha256_hex)
        if (this.disposed) return null
        const copy = new Uint8Array(plain.byteLength)
        copy.set(plain)
        const url = URL.createObjectURL(new Blob([copy], { type: safeBlobMime(descriptor.mime) }))
        if (this.disposed) {
          try { URL.revokeObjectURL(url) } catch { /* ignore */ }
          return null
        }
        this.putAttachmentUrl(cacheKey, url)
        this.transport.onChange?.()
        return url
      } catch {
        return null
      } finally {
        this.attachmentInflight.delete(cacheKey)
      }
    })()
    this.attachmentInflight.set(cacheKey, task)
    return task
  }

  /** Return cached Object URL synchronously if already decrypted. */
  cachedAttachmentUrl(descriptor: E2eeAttachmentDescriptor): string | undefined {
    return this.attachmentUrls.get(`${descriptor.id}:${descriptor.sha256_hex}`)
  }

  /** Read live E2EE session state + 30-digit Safety Code for UI badges and DM/Channel info panels. */
  getSessionInfo(scope: string): DmE2eeSessionInfo | null {
    const snap = this.snapshot(scope)
    if (!snap) return null
    return {
      scope,
      active: true,
      epoch: snap.epoch,
      safetyCode: snap.safety_code,
      members: snap.members,
      devices: snap.devices,
      newlyAddedDevices: this.newlyAddedByScope.get(scope) ?? [],
    }
  }

  /** Link a WebAuthn PRF Passkey (Touch ID / Face ID / Windows Hello) to wrap AMK for 1-click zero-friction unlock. */
  async linkPasskeyPrf(rp: string, allowCredentialId?: string): Promise<boolean> {
    if (!this.transport.withVault || !this.amkB64 || this.vaultState !== 'ready') return false
    await ensureVoiceCryptoWasm()
    const salt = prfEvalSaltBytes(this.transport.origin, this.transport.ownerId)
    const prf = await evaluatePasskeyPrf(rp, salt, allowCredentialId)
    if (!prf) return false
    const wrapped = JSON.parse(
      wrapAmkJson(this.transport.origin, this.transport.ownerId, 'prf', prf.prfSecretB64, this.amkB64),
    ) as SealedVaultBlob
    const saved = await this.pushVaultUpdate({ prfCredId: prf.credId, wrappedByPrf: wrapped })
    if (!saved) return false
    this.transport.onChange?.()
    return true
  }

  /** 1-click unlock of an existing cloud vault on a new device via WebAuthn PRF Passkey. */
  async unlockWithPasskeyPrf(rp: string): Promise<boolean> {
    if (!this.remoteVault?.wrappedByPrf) return false
    try {
      await ensureVoiceCryptoWasm()
      const salt = prfEvalSaltBytes(this.transport.origin, this.transport.ownerId)
      const prf = await evaluatePasskeyPrf(rp, salt, this.remoteVault.prfCredId)
      if (!prf) return false
      const unwrappedAmk = unwrapAmkB64(
        this.transport.origin,
        this.transport.ownerId,
        'prf',
        prf.prfSecretB64,
        JSON.stringify(this.remoteVault.wrappedByPrf),
      )
      await this.applyUnlockedAmk(unwrappedAmk)
      return true
    } catch {
      return false
    }
  }

  /** Unlock an existing cloud vault on a new device using the offline 256-bit Recovery Key. */
  async unlockWithRecoveryKey(input: string): Promise<boolean> {
    if (!this.remoteVault?.wrappedByRecovery) return false
    try {
      await ensureVoiceCryptoWasm()
      const recSecretB64 = parseRecoveryKeyB64(input)
      const unwrappedAmk = unwrapAmkB64(
        this.transport.origin,
        this.transport.ownerId,
        'recovery',
        recSecretB64,
        JSON.stringify(this.remoteVault.wrappedByRecovery),
      )
      await this.applyUnlockedAmk(unwrappedAmk, input.trim().toUpperCase())
      return true
    } catch {
      return false
    }
  }

  /** Generate & upload a fresh 256-bit Recovery Key wrapping the current AMK (only when vault is unlocked/ready). */
  async ensureRecoveryKey(opts?: { rotate?: boolean }): Promise<string> {
    await this.start()
    if (!this.transport.withVault) {
      throw new Error('recovery key is only managed on the Home vault')
    }
    if (this.vaultState !== 'ready') {
      throw new Error('vault is locked: unlock existing vault before generating a new recovery key')
    }
    if (this.recoveryKey && !opts?.rotate) return this.recoveryKey
    if (this.remoteVault?.wrappedByRecovery && !opts?.rotate) {
      throw new Error('recovery key already exists on server; pass rotate:true to replace it')
    }
    const formatted = generateRecoveryKey()
    const recSecretB64 = parseRecoveryKeyB64(formatted)
    const wrapped = JSON.parse(
      wrapAmkJson(this.transport.origin, this.transport.ownerId, 'recovery', recSecretB64, this.amkB64),
    ) as SealedVaultBlob
    // Persist the new Recovery Key locally BEFORE uploading the replacement wrap so an ambiguous
    // timeout after the server commits can never discard the user's only Recovery Key.
    const prevRecoveryKey = this.recoveryKey
    this.recoveryKey = formatted
    const localSaved = await this.persistLocalNow()
    if (!localSaved && !this.memoryOnly) {
      this.recoveryKey = prevRecoveryKey
      throw new Error('failed to persist recovery key locally before vault upload')
    }
    const status = await this.pushVaultUpdateDetailed({ wrappedByRecovery: wrapped })
    if (status === 'rejected') {
      this.recoveryKey = prevRecoveryKey
      await this.persistLocalNow()
      throw new Error('failed to persist recovery key wrap to vault')
    }
    if (status === 'ambiguous') {
      // Keep `formatted` persisted locally so the user can view/retry without losing recovery if the
      // server committed the wrap before the response dropped.
      this.transport.onChange?.()
      throw new Error('recovery key vault update timed out; saved locally pending confirmation')
    }
    await this.persistLocalNow()
    this.transport.onChange?.()
    return formatted
  }

  /** Explicitly reset a locked remote vault when the user lost their old Recovery Key:
   *  rotates to a fresh 256-bit AMK + Recovery Key, clears stale Passkey PRF slots,
   *  seals this device's current keyring, and commits atomically via CAS `vault_put`. */
  async resetVault(): Promise<string> {
    await this.start()
    if (!this.transport.withVault) {
      throw new Error('vault reset is only managed on the Home vault')
    }
    await ensureVoiceCryptoWasm()
    const prevAmk = this.amkB64
    const prevRecovery = this.recoveryKey
    const prevState = this.vaultState

    const nextAmk = generateAmkB64()
    const formatted = generateRecoveryKey()
    const recSecretB64 = parseRecoveryKeyB64(formatted)
    const wrapped = JSON.parse(
      wrapAmkJson(this.transport.origin, this.transport.ownerId, 'recovery', recSecretB64, nextAmk),
    ) as SealedVaultBlob

    this.amkB64 = nextAmk
    this.recoveryKey = formatted
    this.vaultState = 'ready'
    const keyring = this.sealCurrentKeyring()
    const localSaved = await this.persistLocalNow()
    if (!localSaved && !this.memoryOnly) {
      this.amkB64 = prevAmk
      this.recoveryKey = prevRecovery
      this.vaultState = prevState
      throw new Error('failed to persist reset vault locally before upload')
    }

    const status = await this.pushVaultUpdateDetailed({
      prfCredId: null,
      wrappedByPrf: null,
      wrappedByRecovery: wrapped,
      keyring: keyring ?? null,
    })
    if (status === 'rejected') {
      this.amkB64 = prevAmk
      this.recoveryKey = prevRecovery
      this.vaultState = prevState
      await this.persistLocalNow()
      throw new Error('failed to commit reset vault to server')
    }
    if (status === 'ambiguous') {
      this.transport.onChange?.()
      throw new Error('vault reset timed out; saved locally pending confirmation')
    }
    await this.persistLocalNow()
    this.transport.onChange?.()
    return formatted
  }

  /** Permanently wipe all local keys, serialized MLS state, object URLs, and decrypted search index on explicit logout. Returns true only when all local stores were deleted. */
  async clearOnLogout(): Promise<boolean> {
    // Fence all sibling tabs synchronously BEFORE posting BroadcastChannel logout so no tab can
    // open or write IndexedDB after deletion starts.
    bumpLogoutGen(this.stateDbName)
    try { this.tabChannel?.postMessage({ type: 'logout', from: this.tabId }) } catch { /* ignore */ }
    this.dispose({ forLogout: true })
    // Wait for our own in-flight IndexedDB write, then serialize deletion behind the shared storage lock
    // so any sibling tab currently inside `idbPut` completes cleanly before the DB is removed.
    await this.persistChain.catch(() => false)
    const [dbOk, searchOk] = await withStorageLock(this.stateDbName, () =>
      Promise.all([idbDeleteDb(this.stateDbName), this.searchIndex.clearAll()]),
    )
    return dbOk && searchOk
  }

  dispose(opts?: { forLogout?: boolean }): void {
    const forLogout = Boolean(opts?.forLogout)
    const wasMemoryOnly = this.memoryOnly
    const devToRevoke = this.deviceId
    // Flush any debounced local state or dirty keyring synchronously BEFORE freeing the WASM client
    // on normal dispose/server-switch (never on logout, which deletes IndexedDB immediately).
    if (!forLogout && !this.isLogoutFenced() && this.client && this.amkB64) {
      const needsLocalFlush = this.persistTimer !== null && !this.memoryOnly
      const needsCloudFlush = this.cloudSyncDirty && this.transport.withVault && this.vaultState === 'ready'
      if (needsLocalFlush) {
        try {
          const sealedClientJson = this.client.exportEncryptedStateJson(this.transport.origin, this.amkB64)
          const bundle: PersistedLocalBundle = {
            deviceId: this.deviceId,
            amkB64: this.amkB64,
            sealedClientJson,
            ...(this.recoveryKey ? { recoveryKey: this.recoveryKey } : {}),
            vaultVersion: this.remoteVault?.version ?? 0,
            vaultUnlocked: this.vaultState === 'ready',
          }
          const dbName = this.stateDbName
          const key = this.bundleKey()
          const expectedGen = this.logoutGen
          const flush = this.persistChain.then(
            () =>
              withStorageLock(dbName, () =>
                idbPut(dbName, key, bundle, () => readLogoutGen(dbName) !== expectedGen),
              ),
            () =>
              withStorageLock(dbName, () =>
                idbPut(dbName, key, bundle, () => readLogoutGen(dbName) !== expectedGen),
              ),
          )
          this.persistChain = flush.catch(() => false)
        } catch { /* ignore */ }
      }
      if (needsCloudFlush) {
        try {
          const keyring = this.sealCurrentKeyring()
          if (keyring) {
            this.transport.sendE2ee({
              op: 'vault_put',
              expectedVersion: this.remoteVault?.version ?? 0,
              keyring,
            })
          }
        } catch { /* ignore */ }
      }
    }
    this.disposed = true
    if (wasMemoryOnly && devToRevoke) {
      // Ephemeral memory-only tabs cannot persist their MLS keys across reloads: revoke our
      // temporary device on dispose so ghost leaves never accumulate in peer MLS groups.
      try { this.transport.sendE2ee({ op: 'revoke_device', deviceId: devToRevoke }) } catch { /* ignore */ }
    }
    this.tabSlotRelease?.()
    this.tabSlotRelease = null
    try { this.tabChannel?.close() } catch { /* ignore */ }
    if (this.persistTimer) { clearTimeout(this.persistTimer); this.persistTimer = null }
    if (this.cloudSyncTimer) { clearTimeout(this.cloudSyncTimer); this.cloudSyncTimer = null }
    if (this.vaultInitTimer) { clearTimeout(this.vaultInitTimer); this.vaultInitTimer = null }
    for (const w of this.waiters) {
      clearTimeout(w.timer)
      w.reject(new Error('e2ee controller disposed'))
    }
    this.waiters.length = 0
    for (const url of this.attachmentUrls.values()) {
      try { URL.revokeObjectURL(url) } catch { /* ignore */ }
    }
    this.attachmentUrls.clear()
    this.attachmentInflight.clear()
    this.decryptCache.clear()
    this.searchIndex.dispose()
    if (this.client) {
      try { this.client.free() } catch { /* ignore */ }
      this.client = null
    }
  }

  // ---- internals

  private snapshot(scope: string): MessagingGroupSnapshot | null {
    if (!this.client || !this.client.hasGroup(scope)) return null
    try {
      const raw = JSON.parse(this.client.snapshotJson(scope)) as {
        scope?: unknown
        epoch?: unknown
        safety_code?: unknown
        accounts?: unknown
        members?: unknown
        devices?: Array<string | { credential?: string; signature_key_b64?: string }>
      }
      if (
        typeof raw.scope !== 'string'
        || typeof raw.epoch !== 'number'
        || typeof raw.safety_code !== 'string'
      ) {
        return null
      }
      const devices: string[] = []
      const deviceKeys: Record<string, string> = {}
      for (const d of raw.devices ?? []) {
        if (typeof d === 'string') {
          if (d.length > 0) devices.push(d)
        } else if (d && typeof d.credential === 'string' && d.credential.length > 0) {
          devices.push(d.credential)
          if (typeof d.signature_key_b64 === 'string' && d.signature_key_b64.length > 0) {
            deviceKeys[d.credential] = d.signature_key_b64
          }
        }
      }
      const accs = Array.isArray(raw.accounts)
        ? raw.accounts.filter((x): x is string => typeof x === 'string')
        : []
      const mems = Array.isArray(raw.members)
        ? raw.members.filter((x): x is string => typeof x === 'string')
        : []
      return {
        scope: raw.scope,
        epoch: raw.epoch,
        safety_code: raw.safety_code,
        members: accs.length > 0 ? accs : mems,
        devices,
        deviceKeys,
      }
    } catch {
      return null
    }
  }

  private async publishDeviceKeyPackages(count: number): Promise<void> {
    if (!this.client || this.isLogoutFenced()) return
    const kps = JSON.parse(this.client.generateKeyPackagesJson(count)) as string[]
    // Persist the generated KeyPackage private keys to IndexedDB BEFORE publishing them to the server;
    // abort publish if persistence failed on a persistent tab so peers never Welcome unreachable keys.
    const persisted = await this.persistLocalNow()
    if (!persisted && !this.memoryOnly) return
    if (!this.client || this.isLogoutFenced()) return
    try {
      const pubResp = await this.requestOp<'device_published' | 'e2ee_error'>(
        {
          op: 'publish_device',
          deviceId: this.deviceId,
          identityPub: this.client.identityPubB64,
          keyPackages: kps,
        },
        ['device_published', 'e2ee_error'],
        (m) =>
          (m.op === 'device_published' && m.deviceId === this.deviceId)
          || (m.op === 'e2ee_error' && !m.scope && m.opName === 'publish_device'),
      )
      if (pubResp.op === 'device_published' && this.client && !this.disposed) {
        // Self-monitoring: verify our own published identity key is committed in the KT Merkle tree.
        void this.verifyOwnerKt(this.transport.ownerId, [
          { deviceId: this.deviceId, identityPub: this.client.identityPubB64 },
        ])
      }
    } catch {
      // Transient offline state: will re-publish on reconnect.
    }
  }

  private scheduleVaultInitRetry(): void {
    if (this.disposed || !this.transport.withVault || this.vaultState !== 'initializing') return
    if (this.vaultInitTimer) return
    if (this.vaultInitRetries >= 5) {
      this.vaultInitExhausted = true
      this.transport.onChange?.()
      return
    }
    const delayMs = Math.min(30_000, 5_000 * 2 ** this.vaultInitRetries)
    this.vaultInitRetries += 1
    this.vaultInitTimer = setTimeout(() => {
      this.vaultInitTimer = null
      if (this.disposed || this.vaultState !== 'initializing') return
      void this.syncVaultOnStart(this.needsUnlockCheck).then(async () => {
        if (this.vaultState !== 'initializing') {
          this.vaultInitRetries = 0
          this.vaultInitExhausted = false
          await this.persistLocalNow()
          this.transport.onChange?.()
        }
      })
    }, delayMs)
  }

  private async syncVaultOnStart(needsUnlockCheck: boolean): Promise<void> {
    try {
      const resp = await this.requestOp<'vault' | 'e2ee_error'>(
        { op: 'vault_get' },
        ['vault', 'e2ee_error'],
        (m) => m.op === 'vault' || (m.op === 'e2ee_error' && !m.scope && m.opName === 'vault_get'),
      )
      if (resp.op !== 'vault') {
        // Transient error: keep 'initializing' and schedule bounded retry on the live socket.
        this.vaultState = needsUnlockCheck ? 'initializing' : 'ready'
        if (this.vaultState === 'initializing') this.scheduleVaultInitRetry()
        return
      }
      this.remoteVault = resp.vault
      if (!resp.vault) {
        // First device ever for this account: generate & persist the Recovery Key BEFORE pushing v1
        // so a timeout/disconnect after the server commits v1 can never discard the only Recovery Key!
        const recKey = this.recoveryKey ?? generateRecoveryKey()
        const recSecretB64 = parseRecoveryKeyB64(recKey)
        const wrappedByRecovery = JSON.parse(
          wrapAmkJson(this.transport.origin, this.transport.ownerId, 'recovery', recSecretB64, this.amkB64),
        ) as SealedVaultBlob
        this.recoveryKey = recKey
        await this.persistLocalNow()
        const keyringBlob = this.sealCurrentKeyring()
        const saved = await this.pushVaultUpdate({ wrappedByRecovery, keyring: keyringBlob })
        if (saved) {
          this.vaultState = 'ready'
          this.needsUnlockCheck = false
          this.vaultInitRetries = 0
        } else if (this.remoteVault) {
          // Another device won v1 concurrently (or our own v1 landed before a conflict): verify AMK match!
          if (this.tryAdoptOwnRemoteVault(this.remoteVault)) {
            this.vaultState = 'ready'
            this.needsUnlockCheck = false
            this.vaultInitRetries = 0
          } else {
            this.recoveryKey = null
            this.vaultState = 'locked'
            this.requestSiblingTabAmk()
          }
        } else {
          // Transient timeout without response: keep persisted `this.recoveryKey` + `this.amkB64` and retry.
          this.vaultState = 'initializing'
          this.scheduleVaultInitRetry()
        }
        return
      }
      // First check whether this device's own local AMK / recovery key already opens `resp.vault`
      // (covers first-device timeout recovery after server committed v1 as well as normal reload!).
      if (this.tryAdoptOwnRemoteVault(resp.vault)) {
        this.vaultState = 'ready'
        this.needsUnlockCheck = false
        this.vaultInitRetries = 0
        return
      }
      if (resp.vault.wrappedByPrf || resp.vault.wrappedByRecovery) {
        // New browser/tab/device joining an account whose vault was created under another AMK.
        this.recoveryKey = null
        this.vaultState = 'locked'
        this.vaultInitRetries = 0
        this.requestSiblingTabAmk()
        return
      }
      this.vaultState = 'ready'
      this.needsUnlockCheck = false
      this.vaultInitRetries = 0
    } catch {
      this.vaultState = needsUnlockCheck ? 'initializing' : 'ready'
      if (this.vaultState === 'initializing') this.scheduleVaultInitRetry()
    }
  }

  private tryAdoptOwnRemoteVault(vault: E2eeVaultRecord): boolean {
    if (!this.amkB64) return false
    if (vault.keyring) {
      try {
        const bytes = openVaultBlobBytes(
          this.transport.origin,
          this.transport.ownerId,
          'keyring-v1',
          this.amkB64,
          JSON.stringify(vault.keyring),
        )
        this.client?.mergeKeyringJson(decodeBytes(bytes))
        return true
      } catch {
        return false
      }
    }
    if (this.recoveryKey && vault.wrappedByRecovery) {
      try {
        const recSecretB64 = parseRecoveryKeyB64(this.recoveryKey)
        const unwrapped = unwrapAmkB64(
          this.transport.origin,
          this.transport.ownerId,
          'recovery',
          recSecretB64,
          JSON.stringify(vault.wrappedByRecovery),
        )
        return unwrapped === this.amkB64
      } catch {
        return false
      }
    }
    return false
  }

  private requestSiblingTabAmk(): void {
    if (!this.tabChannel || this.isLogoutFenced()) return
    try {
      this.tabChannel.postMessage({ type: 'amk_request', from: this.tabId })
    } catch { /* ignore */ }
  }

  private async applyUnlockedAmk(
    unwrappedAmk: string,
    recoveryKey?: string,
    fromSiblingTab = false,
    siblingKeyringJson?: string,
  ): Promise<void> {
    // Validate and merge remote keyring BEFORE mutating `this.amkB64` / `this.recoveryKey` / `vaultState`
    // so a keyring decrypt failure never leaves a half-mutated AMK that seals future local state.
    if (this.remoteVault?.keyring && this.client) {
      const bytes = openVaultBlobBytes(
        this.transport.origin,
        this.transport.ownerId,
        'keyring-v1',
        unwrappedAmk,
        JSON.stringify(this.remoteVault.keyring),
      )
      this.client.mergeKeyringJson(decodeBytes(bytes))
    }
    if (siblingKeyringJson && this.client) {
      try { this.client.mergeKeyringJson(siblingKeyringJson) } catch { /* ignore */ }
    }
    this.amkB64 = unwrappedAmk
    if (recoveryKey) this.recoveryKey = recoveryKey
    this.vaultState = 'ready'
    this.needsUnlockCheck = false
    this.vaultInitRetries = 0
    this.vaultInitExhausted = false
    this.decryptCache.clear()
    await this.persistLocalNow()
    if (!fromSiblingTab && this.tabChannel && !this.isLogoutFenced()) {
      try {
        this.tabChannel.postMessage({
          type: 'amk',
          from: this.tabId,
          amkB64: this.amkB64,
          ...(this.recoveryKey ? { recoveryKey: this.recoveryKey } : {}),
        })
      } catch { /* ignore */ }
    }
    this.transport.onChange?.()
  }

  private sealCurrentKeyring(): SealedVaultBlob | undefined {
    if (!this.client || !this.amkB64) return undefined
    const raw = this.client.exportKeyringJson()
    return JSON.parse(
      sealVaultBlobJson(this.transport.origin, this.transport.ownerId, 'keyring-v1', this.amkB64, encodeBytes(raw)),
    ) as SealedVaultBlob
  }

  private pushVaultUpdate(patch: {
    prfCredId?: string | null
    wrappedByPrf?: SealedVaultBlob | null
    wrappedByRecovery?: SealedVaultBlob | null
    keyring?: SealedVaultBlob | null
  }): Promise<boolean> {
    return this.pushVaultUpdateDetailed(patch).then((s) => s === 'ok')
  }

  private pushVaultUpdateDetailed(patch: {
    prfCredId?: string | null
    wrappedByPrf?: SealedVaultBlob | null
    wrappedByRecovery?: SealedVaultBlob | null
    keyring?: SealedVaultBlob | null
  }): Promise<'ok' | 'rejected' | 'ambiguous'> {
    const run = this.vaultChain.then(
      () => this.pushVaultUpdateSerial(patch),
      () => this.pushVaultUpdateSerial(patch),
    )
    this.vaultChain = run.then((s) => s === 'ok', () => false)
    return run
  }

  private async pushVaultUpdateSerial(patch: {
    prfCredId?: string | null
    wrappedByPrf?: SealedVaultBlob | null
    wrappedByRecovery?: SealedVaultBlob | null
    keyring?: SealedVaultBlob | null
  }): Promise<'ok' | 'rejected' | 'ambiguous'> {
    if (!this.transport.withVault || this.disposed) return 'rejected'
    for (let attempt = 0; attempt < CAS_MAX_RETRIES; attempt += 1) {
      const expectedVersion = this.remoteVault?.version ?? 0
      let resp: Extract<E2eeServerOp, { op: 'vault' | 'vault_conflict' | 'e2ee_error' }>
      try {
        resp = await this.requestOp<'vault' | 'vault_conflict' | 'e2ee_error'>(
          {
            op: 'vault_put',
            expectedVersion,
            ...(patch.prfCredId !== undefined ? { prfCredId: patch.prfCredId } : {}),
            ...(patch.wrappedByPrf !== undefined ? { wrappedByPrf: patch.wrappedByPrf } : {}),
            ...(patch.wrappedByRecovery !== undefined ? { wrappedByRecovery: patch.wrappedByRecovery } : {}),
            ...(patch.keyring !== undefined ? { keyring: patch.keyring } : {}),
          },
          ['vault', 'vault_conflict', 'e2ee_error'],
          (m) => {
            if (m.op === 'vault' && m.vault !== null && m.vault.version === expectedVersion + 1) {
              if (patch.keyring && m.vault.keyring?.iv_b64 !== patch.keyring.iv_b64) return false
              if (patch.wrappedByRecovery && m.vault.wrappedByRecovery?.iv_b64 !== patch.wrappedByRecovery.iv_b64) return false
              if (patch.wrappedByPrf && m.vault.wrappedByPrf?.iv_b64 !== patch.wrappedByPrf.iv_b64) return false
              return true
            }
            return (
              m.op === 'vault_conflict'
              || (m.op === 'e2ee_error' && !m.scope && m.opName === 'vault_put')
            )
          },
        )
      } catch {
        // Timeout or dropped response is ambiguous: probe `vault_get` once to see if the server
        // already committed our exact blob before declaring failure.
        try {
          const check = await this.requestOp<'vault' | 'e2ee_error'>(
            { op: 'vault_get' },
            ['vault', 'e2ee_error'],
            (m) => m.op === 'vault' || (m.op === 'e2ee_error' && !m.scope && m.opName === 'vault_get'),
          )
          if (check.op === 'vault' && check.vault) {
            this.remoteVault = check.vault
            const matches =
              (!patch.keyring || check.vault.keyring?.iv_b64 === patch.keyring.iv_b64)
              && (!patch.wrappedByRecovery || check.vault.wrappedByRecovery?.iv_b64 === patch.wrappedByRecovery.iv_b64)
              && (!patch.wrappedByPrf || check.vault.wrappedByPrf?.iv_b64 === patch.wrappedByPrf.iv_b64)
            if (matches) return 'ok'
            return 'rejected'
          }
        } catch { /* still offline -> ambiguous */ }
        return 'ambiguous'
      }
      if (resp.op === 'vault') {
        this.remoteVault = resp.vault
        return 'ok'
      }
      if (resp.op === 'vault_conflict') {
        this.remoteVault = resp.vault
        // Merge remote keyring before retrying CAS so zero historical epochs are ever overwritten.
        if (patch.keyring && resp.vault.keyring && this.client && this.amkB64) {
          try {
            const remoteBytes = openVaultBlobBytes(
              this.transport.origin,
              this.transport.ownerId,
              'keyring-v1',
              this.amkB64,
              JSON.stringify(resp.vault.keyring),
            )
            this.client.mergeKeyringJson(decodeBytes(remoteBytes))
            patch = { ...patch, keyring: this.sealCurrentKeyring() }
          } catch {
            return 'rejected'
          }
        }
        continue
      }
      return 'rejected'
    }
    return 'rejected'
  }

  private async submitCommit(
    scope: string,
    target: string,
    params: {
      expectedEpoch: number
      commit: string
      welcome?: string
      addedCredentials?: string[]
      removedCredentials?: string[]
      isBootstrap?: boolean
    },
  ): Promise<'ok' | 'conflict'> {
    this.pendingCommits.set(scope, {
      target,
      expectedEpoch: params.expectedEpoch,
      isBootstrap: Boolean(params.isBootstrap),
    })
    let resp: Extract<E2eeServerOp, { op: 'commit_ack' | 'cas_conflict' | 'e2ee_error' }>
    try {
      resp = await this.requestOp<'commit_ack' | 'cas_conflict' | 'e2ee_error'>(
        {
          op: 'commit',
          scope,
          target,
          expectedEpoch: params.expectedEpoch,
          commit: params.commit,
          ...(params.welcome ? { welcome: params.welcome } : {}),
          ...(params.addedCredentials?.length ? { addedCredentials: params.addedCredentials } : {}),
          ...(params.removedCredentials?.length ? { removedCredentials: params.removedCredentials } : {}),
          ...(params.isBootstrap ? { isBootstrap: true } : {}),
        },
        ['commit_ack', 'cas_conflict', 'e2ee_error'],
        (m) =>
          ((m.op === 'commit_ack' || m.op === 'cas_conflict') && m.scope === scope)
          || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'commit'))),
      )
    } catch (err) {
      // Timeout or transport drop is ambiguous: inspect server epoch via `sync` before deciding
      // whether our commit was accepted (confirm locally) vs rejected/lost (clear & rollback).
      try {
        const afterEpoch = params.isBootstrap ? -1 : params.expectedEpoch
        const syncResp = await this.requestOp<'sync_events' | 'e2ee_error'>(
          { op: 'sync', scope, target, afterEpoch, deviceId: this.deviceId },
          ['sync_events', 'e2ee_error'],
          (m) =>
            (m.op === 'sync_events' && m.scope === scope)
            || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'sync'))),
        )
        if (syncResp.op === 'sync_events') {
          const confirmed = await this.reconcilePendingCommitFromSync(scope, target, syncResp.events)
          return confirmed ? 'ok' : 'conflict'
        }
      } catch {
        // Still offline: keep pendingCommits metadata so the next sync or reconnect reconciles it cleanly.
      }
      this.scheduleSyncScope(scope, target, true)
      throw err
    }
    this.pendingCommits.delete(scope)
    if (resp.op === 'commit_ack') {
      if (this.client?.hasPendingCommit(scope)) {
        this.client.commitConfirmedJson(scope)
        this.schedulePersistAndVaultSync()
        this.transport.onChange?.()
      }
      return 'ok'
    }
    if (this.client?.hasPendingCommit(scope)) {
      this.client.clearPendingCommit(scope)
    }
    if (params.isBootstrap && (this.snapshot(scope)?.epoch ?? 0) === 0) {
      this.client?.dropGroup(scope)
    }
    if (resp.op === 'cas_conflict') {
      await this.applyStoredEvents(scope, target, resp.events)
      if (resp.hasMore) {
        for (let page = 0; page < SYNC_MAX_PAGES; page += 1) {
          const beforeEp = this.snapshot(scope)?.epoch ?? -1
          const pageResp = await this.requestOp<'sync_events' | 'e2ee_error'>(
            { op: 'sync', scope, target, afterEpoch: beforeEp, deviceId: this.deviceId },
            ['sync_events', 'e2ee_error'],
            (m) =>
              (m.op === 'sync_events' && m.scope === scope)
              || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'sync'))),
          )
          if (pageResp.op !== 'sync_events') break
          await this.applyStoredEvents(scope, target, pageResp.events)
          const afterEp = this.snapshot(scope)?.epoch ?? -1
          if (!pageResp.hasMore || afterEp <= beforeEp) break
        }
      }
      return 'conflict'
    }
    throw new Error(`e2ee commit failed: ${resp.code}`)
  }

  private async reconcilePendingCommitFromSync(
    scope: string,
    target: string,
    events: readonly E2eeMlsStoredEvent[],
  ): Promise<boolean> {
    const pending = this.pendingCommits.get(scope)
    if (!pending) {
      await this.applyStoredEvents(scope, target, events)
      return false
    }
    this.pendingCommits.delete(scope)
    const ourCommit = events.find(
      (ev) =>
        ev.kind === 'commit'
        && ev.epoch === pending.expectedEpoch + 1
        && ev.senderOwner === this.transport.ownerId
        && ev.senderDevice === this.deviceId,
    )
    if (ourCommit && this.client?.hasPendingCommit(scope)) {
      this.client.commitConfirmedJson(scope)
      this.recordKnownDevices(scope, target)
      this.decryptCache.clear()
      await this.applyStoredEvents(
        scope,
        target,
        events.filter((ev) => ev.epoch > pending.expectedEpoch + 1),
      )
      this.schedulePersistAndVaultSync()
      this.transport.onChange?.()
      return true
    }
    try { this.client?.clearPendingCommit(scope) } catch { /* ignore */ }
    if (pending.isBootstrap) {
      try { this.client?.dropGroup(scope) } catch { /* ignore */ }
    }
    await this.applyStoredEvents(scope, target, events)
    return false
  }

  private async applyStoredEvents(scope: string, target: string, events: readonly E2eeMlsStoredEvent[]): Promise<boolean> {
    if (!this.client || !events.length) return false

    let changed = false
    const sorted = [...events].sort((a, b) => a.epoch - b.epoch || (a.kind === 'welcome' ? -1 : 1))
    const tryApplyOne = async (
      kind: 'welcome' | 'commit',
      payload: string,
    ): Promise<boolean> => {
      if (!this.client || this.disposed) return false
      const run = (): void => {
        if (!this.client) throw new Error('client disposed')
        const ktJson = this.ktCredentialMapJson()
        if (kind === 'welcome') {
          this.client.joinFromWelcomeVerifiedJson(scope, payload, ktJson)
        } else {
          this.client.processCommitVerifiedJson(scope, payload, ktJson)
        }
      }
      try {
        run()
        return true
      } catch (err) {
        const missingOwners = this.parseKtRequiredOwners(err)
        if (missingOwners.length > 0 && !this.disposed) {
          // Force a fresh KT proof for EVERY account referenced inside the MLS payload itself
          // (never trusting server-supplied `senderOwner` metadata).
          const statuses = await Promise.all(missingOwners.map((owner) => this.verifyOwnerKt(owner)))
          if (this.disposed || !this.client) return false
          if (statuses.every((st) => st.status === 'verified')) {
            try {
              run()
              return true
            } catch (retryErr) {
              const reason = `${kind === 'welcome' ? 'Welcome' : 'Commit'} rejected: leaf key missing or mismatched in Key Transparency (${retryErr instanceof Error ? retryErr.message : String(retryErr)})`
              this.transport.onKtMismatch?.(missingOwners[0] ?? target, reason)
              return false
            }
          }
          return false
        }
        const msg = err instanceof Error ? err.message : String(err ?? '')
        if (msg.includes('invalid or duplicate credentials')) {
          this.transport.onKtMismatch?.(
            target,
            `${kind === 'welcome' ? 'Welcome' : 'Commit'} rejected: MLS leaf key disagrees with Key Transparency`,
          )
        }
        return false
      }
    }

    for (const ev of sorted) {
      if (!this.client || this.disposed) break
      const curEpoch = this.snapshot(scope)?.epoch ?? -1
      if (ev.kind === 'welcome') {
        if (!this.client.hasGroup(scope) || ev.epoch > curEpoch) {
          if (await tryApplyOne('welcome', ev.payload)) {
            changed = true
          }
        }
      } else if (ev.kind === 'commit') {
        if (this.client.hasGroup(scope) && ev.epoch === curEpoch + 1) {
          if (await tryApplyOne('commit', ev.payload)) {
            changed = true
          }
        }
      }
    }
    if (changed) {
      this.recordKnownDevices(scope, target)
      this.decryptCache.clear()
      this.schedulePersistAndVaultSync()
      this.transport.onChange?.()
    }
    return changed
  }

  private recordKnownDevices(scope: string, target: string): void {
    this.scopeTargets.set(scope, target)
    const snap = this.snapshot(scope)
    if (!snap) return
    const prev = this.knownDevicesByScope.get(scope)
    const next = new Map<string, string>()
    for (const cred of snap.devices) {
      next.set(cred, snap.deviceKeys[cred] ?? '')
    }
    if (prev) {
      const added = snap.devices.filter(
        (c) =>
          c !== this.client?.ownCredential
          && (!prev.has(c) || (snap.deviceKeys[c] && prev.get(c) && prev.get(c) !== snap.deviceKeys[c])),
      )
      if (added.length) {
        this.newlyAddedByScope.set(scope, added)
        this.transport.onDeviceNotice?.(scope, target, added)
      }
    }
    this.knownDevicesByScope.set(scope, next)
  }

  private scheduleSyncScope(scope: string, target: string, force = false): void {
    if (this.syncingScopes.has(scope) || !this.client || this.disposed) return
    const now = Date.now()
    const prevSync = this.lastSyncAt.get(scope) ?? 0
    // Cooldown prevents undecryptable messages (e.g. locked vault or pre-join history) from
    // looping sync -> onChange -> re-render -> decrypt fail -> sync indefinitely.
    if (!force && !this.pendingCommits.has(scope) && now - prevSync < 15_000) return
    this.lastSyncAt.set(scope, now)
    this.syncingScopes.add(scope)
    void this.withScopeLock(scope, async () => {
      try {
        for (let page = 0; page < SYNC_MAX_PAGES; page += 1) {
          if (!this.client || this.isLogoutFenced()) break
          const pending = this.pendingCommits.get(scope)
          const beforeEpoch = this.snapshot(scope)?.epoch ?? -1
          const afterEpoch = pending
            ? (pending.isBootstrap ? -1 : pending.expectedEpoch)
            : beforeEpoch
          const resp = await this.requestOp<'sync_events' | 'e2ee_error'>(
            { op: 'sync', scope, target, afterEpoch, deviceId: this.deviceId },
            ['sync_events', 'e2ee_error'],
            (m) =>
              (m.op === 'sync_events' && m.scope === scope)
              || (m.op === 'e2ee_error' && (m.scope === scope || (!m.scope && m.opName === 'sync'))),
          )
          if (resp.op !== 'sync_events') break
          const hadSynced = this.syncedScopes.has(scope)
          let applied = false
          if (resp.epochGap && !this.pendingCommits.has(scope)) {
            // History compacted past our local epoch: drop stale MLS state so the server-triggered
            // fresh Welcome from an active peer can join cleanly.
            try { this.client?.dropGroup(scope) } catch { /* ignore */ }
            applied = (await this.applyStoredEvents(scope, target, resp.events)) || true
            if (!this.client?.hasGroup(scope)) {
              void this.publishDeviceKeyPackages(4)
            }
          } else if (this.pendingCommits.has(scope)) {
            applied = (await this.reconcilePendingCommitFromSync(scope, target, resp.events)) || true
          } else {
            applied = await this.applyStoredEvents(scope, target, resp.events)
          }
          this.syncedScopes.add(scope)
          if (applied || !hadSynced) {
            this.transport.onChange?.()
          }
          const afterApplyEpoch = this.snapshot(scope)?.epoch ?? -1
          if (!resp.hasMore || afterApplyEpoch <= beforeEpoch) break
        }
      } catch {
        // Ignore transient offline sync error.
      } finally {
        this.syncingScopes.delete(scope)
      }
    })
  }

  private schedulePersistAndVaultSync(): void {
    if (!this.persistTimer) {
      this.persistTimer = setTimeout(() => {
        this.persistTimer = null
        void this.persistLocalNow()
      }, 250)
    }
    if (this.transport.withVault && this.vaultState === 'ready') {
      this.cloudSyncDirty = true
      if (!this.cloudSyncTimer) {
        const delayMs = this.cloudSyncRetries === 0 ? 600 : Math.min(15_000, 1500 * 2 ** (this.cloudSyncRetries - 1))
        this.cloudSyncTimer = setTimeout(() => {
          this.cloudSyncTimer = null
          if (this.disposed || this.vaultState !== 'ready') return
          const keyring = this.sealCurrentKeyring()
          if (!keyring) return
          void this.pushVaultUpdate({ keyring }).then((ok) => {
            if (ok) {
              this.cloudSyncDirty = false
              this.cloudSyncRetries = 0
              void this.persistLocalNow()
            } else if (!this.disposed && this.cloudSyncRetries < 4) {
              this.cloudSyncRetries += 1
              this.schedulePersistAndVaultSync()
            }
          }).catch(() => {
            if (!this.disposed && this.cloudSyncRetries < 4) {
              this.cloudSyncRetries += 1
              this.schedulePersistAndVaultSync()
            }
          })
        }, delayMs)
      }
    }
  }

  private persistLocalNow(): Promise<boolean> {
    if (!this.client || !this.amkB64 || this.isLogoutFenced()) return Promise.resolve(false)
    const run = this.persistChain.then(async (): Promise<boolean> => {
      if (!this.client || !this.amkB64 || this.isLogoutFenced()) return false
      try {
        let wrote = this.memoryOnly
        if (!this.memoryOnly) {
          wrote = await withStorageLock(this.stateDbName, async () => {
            if (!this.client || !this.amkB64 || this.isLogoutFenced()) return false
            const sealedClientJson = this.client.exportEncryptedStateJson(this.transport.origin, this.amkB64)
            const bundle: PersistedLocalBundle = {
              deviceId: this.deviceId,
              amkB64: this.amkB64,
              sealedClientJson,
              ...(this.recoveryKey ? { recoveryKey: this.recoveryKey } : {}),
              vaultVersion: this.remoteVault?.version ?? 0,
              vaultUnlocked: this.vaultState === 'ready',
            }
            return idbPut(this.stateDbName, this.bundleKey(), bundle, () => this.isLogoutFenced())
          })
        }
        if (this.tabChannel && this.client && !this.isLogoutFenced()) {
          try {
            this.tabChannel.postMessage({
              type: 'keyring',
              from: this.tabId,
              keyringJson: this.client.exportKeyringJson(),
            })
          } catch { /* ignore */ }
        }
        return wrote
      } catch {
        return false
      }
    })
    this.persistChain = run.catch(() => false)
    return run
  }

  private cacheDecrypted(key: string, msg: E2eeDecryptedMessage): void {
    if (this.decryptCache.size >= MAX_DECRYPT_CACHE) {
      const oldest = this.decryptCache.keys().next().value
      if (oldest !== undefined) this.decryptCache.delete(oldest)
    }
    this.decryptCache.set(key, msg)
  }

  private putAttachmentUrl(key: string, url: string): void {
    if (this.attachmentUrls.size >= MAX_OBJECT_URLS) {
      const oldestKey = this.attachmentUrls.keys().next().value
      if (oldestKey !== undefined) {
        const oldUrl = this.attachmentUrls.get(oldestKey)
        this.attachmentUrls.delete(oldestKey)
        if (oldUrl) {
          try { URL.revokeObjectURL(oldUrl) } catch { /* ignore */ }
        }
      }
    }
    this.attachmentUrls.set(key, url)
  }

  private requestOp<T extends E2eeServerOp['op']>(
    clientOp: E2eeClientOp,
    ops: T[],
    match: (op: Extract<E2eeServerOp, { op: T }>) => boolean,
  ): Promise<Extract<E2eeServerOp, { op: T }>> {
    return new Promise((resolve, reject) => {
      if (this.disposed) return reject(new KtTransientError('e2ee controller disposed'))
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer)
        if (idx >= 0) this.waiters.splice(idx, 1)
        reject(new KtTransientError(`e2ee op timeout: ${clientOp.op}`))
      }, OP_TIMEOUT_MS)
      const waiter: PendingWaiter<E2eeServerOp['op']> = {
        ops,
        match: match as (op: E2eeServerOp) => boolean,
        resolve: resolve as (op: E2eeServerOp) => void,
        reject,
        timer,
      }
      this.waiters.push(waiter)
      if (!this.transport.sendE2ee(clientOp)) {
        const idx = this.waiters.indexOf(waiter)
        if (idx >= 0) this.waiters.splice(idx, 1)
        clearTimeout(timer)
        reject(new KtTransientError('e2ee transport offline'))
      }
    })
  }

  private async withScopeLock<R>(scope: string, fn: () => Promise<R>): Promise<R> {
    const prev = this.scopeLocks.get(scope) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((r) => { release = r })
    const chained = prev.then(() => current)
    this.scopeLocks.set(scope, chained)
    await prev
    try {
      return await fn()
    } finally {
      release()
      if (this.scopeLocks.get(scope) === chained) this.scopeLocks.delete(scope)
    }
  }
}
