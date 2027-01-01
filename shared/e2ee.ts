/**
 * Canonical wire protocol for Rooftop Post-Quantum End-to-End Encrypted Messaging:
 * 1:1 DMs, Group DMs, Opt-in Encrypted Private Channels, Client-Side Encrypted Attachments,
 * and Zero-Knowledge Account Key Vaults (WebAuthn PRF Passkey + 256-bit Recovery Key).
 *
 * Mirrored 1:1 in Rust at `clients/desktop/crates/rooftop-core/src/e2ee.rs`.
 */

import { isValidMlsPayload, MLS_PAYLOAD_MAX_B64 } from './mls'

export const DM_MLS_SUITE = 'mls-xwing-dm-v1' as const
export type DmMlsSuite = typeof DM_MLS_SUITE

/** Max active E2EE devices per account/member on one server. */
export const E2EE_MAX_DEVICES_PER_OWNER = 16
/** Max queued one-time KeyPackages stored per device (bounded to keep home.db compact with PQ X-Wing KPs). */
export const E2EE_MAX_KPS_PER_DEVICE = 8
/** Remaining KeyPackage count at or below which the Delivery Service pushes `kp_low` so online devices refill promptly. */
export const E2EE_KP_LOW_THRESHOLD = 2
/** Max KeyPackages published in a single frame. */
export const E2EE_PUBLISH_KP_BATCH_MAX = 16
/** Max encrypted message ciphertext length (Base64 chars, ~96 KiB decoded). */
export const E2EE_MSG_CT_MAX_B64 = 132_000
/** Max serialized encrypted keyring blob size in Base64 chars (~576 KiB decoded). */
export const E2EE_VAULT_BLOB_MAX_B64 = 768_000
/** Max serialized wrapped-AMK blob size in Base64 chars (32-byte key + 16-byte tag = 64 chars; 1024 caps full E2eeVaultRecord well below the 1 MiB WS frame limit). */
export const E2EE_VAULT_WRAP_MAX_B64 = 1_024

const DEVICE_ID_RE = /^[A-Za-z0-9_-]{4,64}$/
const B64_RE = /^[A-Za-z0-9+/=_-]+$/

function normalizeOrigin(serverOrigin: string): string {
  const trimmed = serverOrigin.trim()
  if (!trimmed) return ''
  const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`
  try {
    const parsed = new URL(candidate)
    if (parsed.hostname) {
      const scheme = parsed.protocol.toLowerCase()
      const host = parsed.hostname.toLowerCase()
      const defaultPort =
        (scheme === 'https:' && parsed.port === '443')
        || (scheme === 'http:' && parsed.port === '80')
      const port = parsed.port && !defaultPort ? `:${parsed.port}` : ''
      return `${scheme}//${host}${port}`
    }
  } catch {
    // Keep sanitized lowercase identifier for custom non-URL test origins.
  }
  return trimmed.toLowerCase().replace(/\/+$/, '')
}

function utf8ByteLen(s: string): number {
  return new TextEncoder().encode(s).length
}

function compareUtf8Bytes(a: string, b: string): number {
  const ab = new TextEncoder().encode(a)
  const bb = new TextEncoder().encode(b)
  const len = Math.min(ab.length, bb.length)
  for (let i = 0; i < len; i += 1) {
    if (ab[i] !== bb[i]) return ab[i]! - bb[i]!
  }
  return ab.length - bb.length
}

/**
 * Origin-bound, length-prefixed MLS group scope for a 1:1 DM (`sorted pair a:b`; account IDs
 * contain no colons) or Group DM (`g:...`).
 * Matches `clients/desktop/crates/rooftop-core/src/e2ee.rs::dm_mls_scope` byte-for-byte.
 */
export function dmMlsScope(serverOrigin: string, convKey: string): string {
  const cleanOrigin = normalizeOrigin(serverOrigin)
  const cleanConv = convKey.trim()
  return `rooftop-dm-v1:${utf8ByteLen(cleanOrigin)}:${cleanOrigin}:${cleanConv}`
}

/** Canonical DM conversation key for a 1:1 pair (`[a,b]` sorted by UTF-8 bytes) or group (`g:...`). */
export function canonicalDmConvKey(a: string, bOrGroup: string): string {
  if (a.startsWith('g:')) return a
  if (bOrGroup.startsWith('g:')) return bOrGroup
  return compareUtf8Bytes(a, bOrGroup) <= 0 ? `${a}:${bOrGroup}` : `${bOrGroup}:${a}`
}

/**
 * Collision-free, length-prefixed MLS group scope for an opt-in Encrypted Private Channel on a Place server.
 * Matches `clients/desktop/crates/rooftop-core/src/e2ee.rs::channel_mls_scope` byte-for-byte.
 */
export function channelMlsScope(serverOrigin: string, channelId: string): string {
  const cleanOrigin = normalizeOrigin(serverOrigin)
  const cleanCh = channelId.trim()
  return `rooftop-ch-v1:${utf8ByteLen(cleanOrigin)}:${cleanOrigin}:${cleanCh}`
}

/**
 * Collision-free multi-device OpenMLS BasicCredential string matching `rooftop-crypto::messaging::encode_device_credential`.
 */
export function encodeDeviceCredential(ownerId: string, deviceId: string): string {
  return `${utf8ByteLen(ownerId)}:${ownerId}:${utf8ByteLen(deviceId)}:${deviceId}`
}

export function isValidDeviceId(raw: unknown): raw is string {
  return typeof raw === 'string' && DEVICE_ID_RE.test(raw)
}

export function isValidScope(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length >= 16 && raw.length <= 384 && raw.trim() === raw
}

const CANONICAL_LEN_RE = /^[1-9]\d{0,2}$/

/**
 * Verify that `scope` strictly matches `<prefix>:<originByteLen>:<origin>:<expectedTail>` using a
 * canonical decimal length prefix (no leading zeros, signs, whitespace, or hex) and, when
 * `expectedOrigin` is supplied, matches the server's normalized origin byte-for-byte.
 */
export function scopeMatchesTail(
  scope: string,
  prefix: 'rooftop-dm-v1' | 'rooftop-ch-v1',
  expectedTail: string,
  expectedOrigin?: string,
): boolean {
  const lead = `${prefix}:`
  if (!scope.startsWith(lead)) return false
  const afterLead = scope.slice(lead.length)
  const colonIdx = afterLead.indexOf(':')
  if (colonIdx <= 0) return false
  const lenToken = afterLead.slice(0, colonIdx)
  if (!CANONICAL_LEN_RE.test(lenToken)) return false
  const originBytes = Number(lenToken)
  if (!Number.isSafeInteger(originBytes) || originBytes <= 0 || originBytes > 256) return false
  const rest = afterLead.slice(colonIdx + 1)
  const buf = new TextEncoder().encode(rest)
  if (buf.length < originBytes + 2 || buf[originBytes] !== 0x3a) return false
  let originStr: string
  let tail: string
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true })
    originStr = decoder.decode(buf.subarray(0, originBytes))
    tail = decoder.decode(buf.subarray(originBytes + 1))
  } catch {
    return false
  }
  if (normalizeOrigin(originStr) !== originStr) return false
  if (expectedOrigin !== undefined && originStr !== normalizeOrigin(expectedOrigin)) return false
  return tail === expectedTail
}

/** Opaque AES-256-GCM sealed vault payload stored on the untrusted Home server. */
export interface SealedVaultBlob {
  v: 1
  iv_b64: string
  ct_b64: string
}

export function isValidSealedVaultBlob(raw: unknown, maxCtB64 = E2EE_VAULT_BLOB_MAX_B64): raw is SealedVaultBlob {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  return (
    obj.v === 1
    && typeof obj.iv_b64 === 'string'
    && obj.iv_b64.length >= 16
    && obj.iv_b64.length <= 24
    && B64_RE.test(obj.iv_b64)
    && typeof obj.ct_b64 === 'string'
    && obj.ct_b64.length >= 20
    && obj.ct_b64.length <= maxCtB64
    && B64_RE.test(obj.ct_b64)
  )
}

/** Encrypted message envelope persisted on the server (`text` stays empty on server). */
export interface EncryptedMessageEnvelope {
  v: 1
  suite: DmMlsSuite
  epoch: number
  sender_device: string
  iv_b64: string
  ct_b64: string
  sig_b64: string
}

export function isValidEncryptedEnvelope(raw: unknown): raw is EncryptedMessageEnvelope {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  return (
    obj.v === 1
    && obj.suite === DM_MLS_SUITE
    && typeof obj.epoch === 'number'
    && Number.isSafeInteger(obj.epoch)
    && obj.epoch >= 0
    && isValidDeviceId(obj.sender_device)
    && typeof obj.iv_b64 === 'string'
    && obj.iv_b64.length >= 16
    && obj.iv_b64.length <= 24
    && B64_RE.test(obj.iv_b64)
    && typeof obj.ct_b64 === 'string'
    && obj.ct_b64.length >= 20
    && obj.ct_b64.length <= E2EE_MSG_CT_MAX_B64
    && B64_RE.test(obj.ct_b64)
    && typeof obj.sig_b64 === 'string'
    && obj.sig_b64.length >= 84
    && obj.sig_b64.length <= 128
    && B64_RE.test(obj.sig_b64)
  )
}

/** Client-side encrypted attachment descriptor carried strictly inside the encrypted MLS message JSON. */
export interface E2eeAttachmentDescriptor {
  id: string
  key_b64: string
  iv_b64: string
  sha256_hex: string
  name: string
  mime: string
  size: number
  width?: number
  height?: number
  spoiler?: boolean
  alt?: string
}

/** Decrypted plaintext JSON payload inside `EncryptedMessageEnvelope.ct_b64`. */
export interface E2eeDecryptedMessage {
  v: 1
  text: string
  /** Optional presentation inside the private message. Never includes identity fields. */
  appearance?: Pick<import('./profiles').MessagePersona, 'color' | 'style'>
  attachments?: E2eeAttachmentDescriptor[]
  /** When this ciphertext is an edit of an existing message ID, binds the target message ID inside AEAD. */
  edit_msg_id?: number
}

export interface E2eeDeviceBundle {
  ownerId: string
  deviceId: string
  identityPub: string
  keyPackage?: string
  remainingKps: number
}

export interface E2eeMlsStoredEvent {
  id: number
  scope: string
  epoch: number
  kind: 'commit' | 'welcome'
  senderOwner: string
  senderDevice: string
  payload: string
  createdAt: number
}

export interface E2eeVaultRecord {
  version: number
  prfCredId?: string
  wrappedByPrf?: SealedVaultBlob
  wrappedByRecovery?: SealedVaultBlob
  keyring?: SealedVaultBlob
  updatedAt: number
}

/** Ed25519-signed RFC 6962 Key Transparency Signed Tree Head (`rooftop-kt-v1`). */
export interface KtSignedTreeHead {
  v: 1
  origin: string
  treeSize: number
  rootHashHex: string
  timestamp: number
  ktPubB64: string
  sigB64: string
}

/** One append-only device identity leaf committed in the Key Transparency Merkle tree. */
export interface KtLogLeaf {
  leafIndex: number
  ts: number
  ownerId: string
  deviceId: string
  event: 'publish' | 'revoke'
  identityPub: string
  leafHashHex: string
  inclusionProof: string[]
}

/** Complete verifiable Key Transparency proof bundle (STH + consistency proof + owner inclusion proofs). */
export interface KtProofBundle {
  ownerId: string
  sth: KtSignedTreeHead
  fromTreeSize?: number
  consistencyProof: string[]
  leaves: KtLogLeaf[]
}

/** Client -> Server E2EE messaging & vault protocol operations. */
export type E2eeClientOp =
  | {
      op: 'publish_device'
      deviceId: string
      identityPub: string
      keyPackages: string[]
    }
  | {
      op: 'revoke_device'
      deviceId: string
    }
  | {
      op: 'fetch_devices'
      scope: string
      target: string
    }
  | {
      op: 'commit'
      scope: string
      target: string
      expectedEpoch: number
      commit: string
      welcome?: string
      addedCredentials?: string[]
      removedCredentials?: string[]
      isBootstrap?: boolean
    }
  | {
      op: 'sync'
      scope: string
      target: string
      afterEpoch: number
      deviceId?: string
    }
  | {
      op: 'vault_get'
    }
  | {
      op: 'vault_put'
      expectedVersion: number
      prfCredId?: string | null
      wrappedByPrf?: SealedVaultBlob | null
      wrappedByRecovery?: SealedVaultBlob | null
      keyring?: SealedVaultBlob | null
    }
  | {
      /** Request verifiable RFC 6962 Key Transparency proof bundle (STH + consistency + inclusion proofs) for `ownerId`. */
      op: 'kt_proof'
      ownerId: string
      fromTreeSize?: number
    }

/** Subset of `E2eeClientOp` permitted on Place servers (Account Key Vault ops belong strictly to Home). */
export type PlaceE2eeClientOp = Exclude<E2eeClientOp, { op: 'vault_get' | 'vault_put' }>

/** Server -> Client E2EE messaging & vault responses and push events. */
export type E2eeServerOp =
  | {
      op: 'device_published'
      deviceId: string
      remainingKps: number
    }
  | {
      /** Server push notifying an online device that its unconsumed KeyPackage pool dropped to `<= E2EE_KP_LOW_THRESHOLD` so it refills without reconnecting. */
      op: 'kp_low'
      deviceId: string
      remainingKps: number
    }
  | {
      op: 'device_revoked'
      ownerId: string
      deviceId: string
      /** Present when a member lost access to a specific encrypted channel/group scope and must be evicted via MLS Remove. */
      scope?: string
    }
  | {
      /** Server-driven recovery push when an authorized device fell behind compaction (`epochGap`) or joined fresh without a Welcome. */
      op: 'rejoin_requested'
      scope: string
      target: string
      ownerId: string
      deviceId: string
    }
  | {
      op: 'devices'
      scope: string
      target: string
      groupEpoch: number | null
      devices: E2eeDeviceBundle[]
      events: E2eeMlsStoredEvent[]
      /** True when more persisted commits exist beyond this page; client should paginate via `sync`. */
      hasMore?: boolean
    }
  | {
      op: 'commit_ack'
      scope: string
      target: string
      epoch: number
    }
  | {
      op: 'cas_conflict'
      scope: string
      target: string
      currentEpoch: number
      events: E2eeMlsStoredEvent[]
      /** True when more persisted commits exist beyond this page; client should paginate via `sync`. */
      hasMore?: boolean
    }
  | {
      op: 'commit'
      scope: string
      target: string
      epoch: number
      senderOwner: string
      senderDevice: string
      commit: string
    }
  | {
      op: 'welcome'
      scope: string
      target: string
      epoch: number
      senderOwner: string
      senderDevice: string
      welcome: string
      targetCredential: string
    }
  | {
      op: 'sync_events'
      scope: string
      target: string
      currentEpoch: number | null
      events: E2eeMlsStoredEvent[]
      /** True when more persisted commits exist after the last event in this page; client should issue another `sync`. */
      hasMore?: boolean
      /** True when compacted commit history starts after `afterEpoch + 1`; server emits `rejoin_requested` to active peers and client drops stale state to accept the fresh Welcome. */
      epochGap?: boolean
    }
  | {
      op: 'vault'
      vault: E2eeVaultRecord | null
    }
  | {
      op: 'vault_conflict'
      vault: E2eeVaultRecord
    }
  | ({
      op: 'kt_proof'
    } & KtProofBundle)
  | {
      op: 'e2ee_error'
      code: 'unauthorized' | 'bad_request' | 'rate_limited' | 'device_limit' | 'vault_conflict'
      detail?: string
      scope?: string
      opName?: string
    }

export function isValidKeyPackageList(raw: unknown): raw is string[] {
  return (
    Array.isArray(raw)
    && raw.length > 0
    && raw.length <= E2EE_PUBLISH_KP_BATCH_MAX
    && raw.every((kp) => isValidMlsPayload(kp))
  )
}

export function isValidIdentityPub(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length >= 32 && raw.length <= 256 && B64_RE.test(raw)
}

export function isValidCommitPayload(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length >= 16 && raw.length <= MLS_PAYLOAD_MAX_B64 && B64_RE.test(raw)
}
