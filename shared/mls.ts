/**
 * Wire protocol for Rooftop SOTA 2027 Voice/Video/Screen E2EE:
 * OpenMLS (RFC 9420) + Post-Quantum Hybrid X-Wing (X25519 + ML-KEM-768) + LiveKit SFrame.
 *
 * The server operates strictly as an untrusted MLS Delivery Service (DS) enforcing total commit
 * ordering via optimistic compare-and-swap (CAS) on `epoch` without ever holding media keys or
 * private identity material.
 */

export const VOICE_MLS_SUITE = 'mls-xwing-sframe-v1' as const
export type VoiceMlsSuite = typeof VOICE_MLS_SUITE

/** Max Base64 character length for one MLS payload (256 KiB decoded). */
export const MLS_PAYLOAD_MAX_B64 = 350_000
/** Max queued KeyPackages or member operations in a single commit. */
export const MLS_BATCH_MAX = 64
/** LiveKit SFrame key ring size (`DEFAULT_KEY_RING_SIZE = 16`). */
export const VOICE_SFRAME_KEY_RING_SIZE = 16
/** Canonical LiveKit SFrame HKDF salt matching both `livekit-client` JS and `livekit` Rust. */
export const VOICE_SFRAME_RATCHET_SALT = 'LKFrameEncryptionKey'

/**
 * Domain-separated MLS group ID binding the server origin and exact LiveKit room name so
 * cross-server or cross-room Welcome replays are cryptographically rejected by clients.
 */
export function voiceMlsScope(serverOrigin: string, roomName: string): string {
  const trimmed = serverOrigin.trim()
  let normalizedOrigin = trimmed.toLowerCase().replace(/\/+$/, '')
  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.origin && parsed.origin !== 'null') {
        normalizedOrigin = parsed.origin.toLowerCase()
      } else if (parsed.host) {
        normalizedOrigin = `${parsed.protocol}//${parsed.host}`.toLowerCase()
      }
    } catch {
      // Keep sanitized lowercase origin when URL parsing fails on custom identifiers.
    }
  }
  const cleanRoom = roomName.trim()
  const originBytes = new TextEncoder().encode(normalizedOrigin).length
  return `rooftop-voice-v1:${originBytes}:${normalizedOrigin}:${cleanRoom}`
}

export interface MlsPendingPeer {
  id: string
  keyPackage: string
}

/**
 * `ask` numbers what a client asks (`join`, `rekey`): any number it has not used yet. The server says it again in all it
 * tells that member, from the moment it has read it. What comes with another number answers what the client was before
 * it asked, and is to be ignored: taken for an answer, it puts the client in a group nobody else is in.
 * Absent when either side is older.
 */
export type MlsClientOp =
  | { op: 'join'; suite: VoiceMlsSuite; keyPackage: string; ask?: number }
  | {
      op: 'commit'
      epoch: number
      commit: string
      welcome?: string
      added?: string[]
      removed?: string[]
      rejected?: string[]
    }
  | { op: 'reject'; rejected: string[] }
  | { op: 'rekey'; suite: VoiceMlsSuite; keyPackage: string; ask?: number }

export type MlsServerOp = { ask?: number } & (
  | {
      op: 'state'
      suite: VoiceMlsSuite
      epoch: number
      committer: string
      inGroup: string[]
      pending: MlsPendingPeer[]
      pendingRemoves: string[]
      legacyPeers: string[]
      /** True when the room restarted at epoch 0 (e.g. previous sole committer dropped). */
      reset?: true
    }
  | { op: 'pending'; id: string; keyPackage: string }
  | { op: 'left'; id: string }
  | { op: 'commit_ack'; epoch: number }
  | { op: 'commit'; epoch: number; commit: string; from: string }
  | { op: 'welcome'; epoch: number; welcome: string; from: string }
  | { op: 'cas_conflict'; epoch: number }
  | { op: 'rejected'; reason: string }
  | { op: 'legacy_peers'; legacyPeers: string[] }
)

export interface VoiceE2eeState {
  /** 'off' (unsupported or legacy-only room), 'negotiating' (awaiting MLS epoch), 'active' (X-Wing SFrame active), 'warning' (ghost peer or downgrade attempt detected). */
  status: 'off' | 'negotiating' | 'active' | 'warning'
  suite: VoiceMlsSuite | null
  epoch: number
  /** Out-of-band 6x5 human-verifiable Voice Privacy Code (`epoch_authenticator`). */
  privacyCode: string
  /** Authenticated MLS leaf roster (participant identities). */
  verifiedMembers: string[]
  /** LiveKit participants NOT present in the verified MLS tree (ghost/SFU injection warning). */
  unverifiedPeers: string[]
  /** Older clients in the room that did not advertise `mls-xwing-sframe-v1`. */
  legacyPeers: string[]
  /** Optional non-empty security reason when `status === 'warning'`. */
  warningReason?: 'ghost_peer' | 'downgrade_blocked' | 'legacy_mixed' | 'e2ee_unavailable'
}

export const EMPTY_VOICE_E2EE_STATE: VoiceE2eeState = {
  status: 'off',
  suite: null,
  epoch: 0,
  privacyCode: '',
  verifiedMembers: [],
  unverifiedPeers: [],
  legacyPeers: [],
}

/** Validate a Base64 MLS payload string from an untrusted client. */
export function isValidMlsPayload(raw: unknown): raw is string {
  return (
    typeof raw === 'string'
    && raw.length >= 16
    && raw.length <= MLS_PAYLOAD_MAX_B64
    && /^[A-Za-z0-9+/=_-]+$/.test(raw)
  )
}
