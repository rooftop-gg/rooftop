import {
  isValidMlsPayload,
  MLS_BATCH_MAX,
  VOICE_MLS_SUITE,
  type MlsClientOp,
  type MlsPendingPeer,
  type MlsServerOp,
} from '../../shared/mls'
import { isValidMlsWelcomeFrame } from '../crypto/e2ee-store'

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
 * Syntactically validate an RFC 9420 MLS `PrivateMessage` Commit frame for a voice group:
 * `version == mls10 (0x0001)`, `wire_format == mls_private_message (0x0002)`,
 * `group_id` starts with `rooftop-voice-v1:` (and matches `expectedRoomName` when supplied via the
 * length-prefixed `rooftop-voice-v1:<originBytes>:<origin>:<room>` format),
 * `epoch == expectedEpoch`, and `content_type == commit (0x03)`.
 */
export function isValidVoiceMlsCommitFrame(
  commitB64: string,
  expectedEpoch: number,
  expectedRoomName?: string,
): boolean {
  const buf = Buffer.from(commitB64, 'base64')
  if (buf.length < 28) return false
  if (buf.readUInt16BE(0) !== 0x0001) return false // ProtocolVersion::mls10
  if (buf.readUInt16BE(2) !== 0x0002) return false // WireFormat::mls_private_message
  const gid = readTlsVarint(buf, 4)
  if (!gid || gid.len < 16 || gid.next + gid.len + 9 > buf.length) return false
  const gidBytes = buf.subarray(gid.next, gid.next + gid.len)
  const prefix = 'rooftop-voice-v1:'
  if (gidBytes.length <= prefix.length || gidBytes.subarray(0, prefix.length).toString('utf8') !== prefix) {
    return false
  }
  const cleanExpectedRoom = expectedRoomName?.trim()
  if (cleanExpectedRoom) {
    // Parse exact UTF-8 byte length prefix: `rooftop-voice-v1:<originBytes>:<origin>:<room>`.
    const afterPrefix = gidBytes.subarray(prefix.length)
    const firstColon = afterPrefix.indexOf(0x3a) // ':'
    if (firstColon <= 0 || firstColon > 5) return false
    const lenStr = afterPrefix.subarray(0, firstColon).toString('ascii')
    if (!/^[1-9]\d*$/.test(lenStr)) return false
    const originBytes = Number(lenStr)
    const roomSepOffset = firstColon + 1 + originBytes
    if (!Number.isSafeInteger(originBytes) || roomSepOffset >= afterPrefix.length || afterPrefix[roomSepOffset] !== 0x3a) {
      return false
    }
    const actualRoom = afterPrefix.subarray(roomSepOffset + 1).toString('utf8')
    if (actualRoom !== cleanExpectedRoom) return false
  }
  const epochOff = gid.next + gid.len
  if (buf.readBigUInt64BE(epochOff) !== BigInt(expectedEpoch)) return false
  return buf[epochOff + 8] === 0x03 // ContentType::commit
}

interface MlsRoomState {
  epoch: number
  committer: string | null
  /** Identities that currently hold the room's active MLS group state (in-order). */
  inGroup: Set<string>
  /** Joining/re-keying identities waiting for the committer to include them in the next Welcome. */
  pending: Map<string, string>
  /** Monotonic timestamp + epoch at which each pending peer started waiting (for stalled-committer failover). */
  pendingSince: Map<string, { at: number; epoch: number }>
  /** Committers already rotated away from during the current epoch (never rotate back in the same epoch). */
  stalledCommitters: Set<string>
  /** Timestamp of the most recent full epoch-0 stall reset (prevents rapid DoS reset loops). */
  lastEpochResetAt: number
  /** Departed identities whose stale leaves still need cryptographic removal by the committer. */
  pendingRemoves: Set<string>
  /** Pending joiners that left while a committer's add commit could still be in flight. */
  recentlyLeftPending: Set<string>
  /** Pending joiners whose KeyPackage was replaced by a newer rekey before the current epoch advanced. */
  pendingSuperseded: Set<string>
  /** Seats restored from a graceful-restart snapshot whose clients still hold pre-restart epochs. */
  restored: Set<string>
  /** Seated members temporarily offline in the voice grace window (deprioritized as committer). */
  suspended: Set<string>
  /** Members of the group who were away when it moved on: the commit or their own Welcome never reached them. */
  behind: Set<string>
  /** The last thing each member asked, by its own number: said again in all we tell it (`ask` in shared/mls.ts). */
  asks: Map<string, number>
  /** Commits of the same committer refused in a row at the same epoch: past a few, it is going round in circles. */
  refused: { by: string; epoch: number; times: number }
  /** Who made the commit that opened the current epoch. */
  lastBy: string
  /** All currently seated voice participants (both E2EE and legacy), used to compute `legacyPeers`. */
  seated: Set<string>
}

export interface MlsDeliveryTransport {
  /** Deliver one MLS server event strictly to `memberId`'s active voice socket in `roomKey`. */
  send(roomKey: string, memberId: string, op: MlsServerOp): void
  /** Resolve the exact LiveKit room name bound inside `voiceMlsScope(origin, roomName)` for `roomKey`. */
  expectedRoomName?(roomKey: string): string
}

/** What a planned restart keeps of a room's group: public facts only (no key), enough for everyone to go on where they were. */
export interface MlsRoomSnapshot {
  key: string
  epoch: number
  committer: string | null
  inGroup: string[]
  pending: [string, string][]
  pendingRemoves: string[]
  behind: string[]
  asks: [string, number][]
  lastBy: string
}

const RATE_WINDOW_MS = 10_000
const RATE_MAX_OPS = 30
const REFUSED_MAX = 6
/** If a pending peer still waits after this duration on an unchanged epoch and rekeys, rotate/reset a stalled committer. */
const COMMITTER_STALL_MS = 8_000
/** Minimum interval between full epoch-0 stall resets per room so a flapping peer cannot thrash an active group. */
const EPOCH_RESET_COOLDOWN_MS = 15_000

/**
 * Untrusted MLS Delivery Service (DS) for active voice/video rooms (Place voice channels & Home calls).
 *
 * Security invariants:
 * - Zero private keys or media encryption keys ever touch this service.
 * - Strict optimistic CAS on `epoch` guarantees total commit ordering across concurrent joiners.
 * - Deterministic committer election + instant handoff on disconnect prevents deadlocks.
 * - Tracks non-E2EE `legacyPeers` explicitly so clients never silently downgrade an active call.
 */
export function openMlsDeliveryService(transport: MlsDeliveryTransport, now: () => number = Date.now) {
  const rooms = new Map<string, MlsRoomState>()
  const rateHits = new Map<string, number[]>()

  const tell = (roomKey: string, memberId: string, op: MlsServerOp): void => {
    const ask = rooms.get(roomKey)?.asks.get(memberId)
    transport.send(roomKey, memberId, ask === undefined ? op : { ...op, ask })
  }

  const getOrCreate = (roomKey: string): MlsRoomState => {
    let room = rooms.get(roomKey)
    if (!room) {
      room = {
        epoch: 0,
        committer: null,
        inGroup: new Set(),
        pending: new Map(),
        pendingSince: new Map(),
        stalledCommitters: new Set(),
        lastEpochResetAt: 0,
        pendingRemoves: new Set(),
        recentlyLeftPending: new Set(),
        pendingSuperseded: new Set(),
        restored: new Set(),
        suspended: new Set(),
        behind: new Set(),
        asks: new Map(),
        refused: { by: '', epoch: 0, times: 0 },
        lastBy: '',
        seated: new Set(),
      }
      rooms.set(roomKey, room)
    }
    return room
  }

  const checkRate = (roomKey: string, memberId: string): boolean => {
    const key = `${roomKey}:${memberId}`
    const ts = now()
    const cutoff = ts - RATE_WINDOW_MS
    const list = (rateHits.get(key) ?? []).filter((t) => t > cutoff)
    if (list.length >= RATE_MAX_OPS) {
      rateHits.set(key, list)
      return false
    }
    list.push(ts)
    rateHits.set(key, list)
    if (rateHits.size > 5_000) {
      for (const [k, v] of rateHits) {
        if (!v.length || v[v.length - 1]! <= cutoff) rateHits.delete(k)
      }
    }
    return true
  }

  const legacyPeersOf = (room: MlsRoomState): string[] => {
    const out: string[] = []
    for (const id of room.seated) {
      if (!room.inGroup.has(id) && !room.pending.has(id)) out.push(id)
    }
    out.sort()
    return out
  }

  const pendingListOf = (room: MlsRoomState): MlsPendingPeer[] =>
    [...room.pending.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, keyPackage]) => ({ id, keyPackage }))

  /** A commit refused after its committer was told what it lacked: it may stage again. */
  function bounce(roomKey: string, room: MlsRoomState, memberId: string): void {
    const again = room.refused.by === memberId && room.refused.epoch === room.epoch
    room.refused = { by: memberId, epoch: room.epoch, times: again ? room.refused.times + 1 : 1 }
    if (room.refused.times > REFUSED_MAX) {
      replaceCommitter(roomKey, room, memberId)
      return
    }
    tell(roomKey, memberId, { op: 'cas_conflict', epoch: room.epoch })
    // An iPhone (every version out at the end of 2026) only commits again when told of a joiner after the conflict.
    // Told of itself, it commits everyone it waits for and drops itself as invalid; the others ignore their own id.
    // Not a real joiner's KeyPackage nor a `state`: both would set the others off a second time.
    tell(roomKey, memberId, { op: 'pending', id: memberId, keyPackage: '' })
  }

  /** It sends the same refused commit over and over, and nobody gets in meanwhile: someone else commits. */
  function replaceCommitter(roomKey: string, room: MlsRoomState, memberId: string): void {
    room.refused.times = 0
    if (room.inGroup.size > 1) {
      room.stalledCommitters.add(memberId)
      room.committer = electCommitter(room, memberId) ?? electCommitter(room)
      for (const target of new Set([...room.inGroup, ...room.pending.keys()])) emitState(roomKey, room, target)
      return
    }
    startOver(roomKey, room, [...room.pending.keys()].filter((id) => !room.suspended.has(id)).sort()[0] ?? memberId)
    if (!room.inGroup.has(memberId)) emitState(roomKey, room, memberId, true)
  }

  const emitState = (roomKey: string, room: MlsRoomState, toMember: string, reset?: true): void => {
    if (!room.committer) return
    tell(roomKey, toMember, {
      op: 'state',
      suite: VOICE_MLS_SUITE,
      epoch: room.epoch,
      committer: room.committer,
      inGroup: [...room.inGroup].sort(),
      pending: toMember === room.committer ? pendingListOf(room) : [],
      pendingRemoves: toMember === room.committer ? [...room.pendingRemoves].sort() : [],
      legacyPeers: legacyPeersOf(room),
      ...(reset ? { reset: true } : {}),
    })
  }

  /** Always delivers `state { reset: true }` to a returning member, even when `room.committer` is empty. */
  const emitResetState = (roomKey: string, room: MlsRoomState, toMember: string): void => {
    tell(roomKey, toMember, {
      op: 'state',
      suite: VOICE_MLS_SUITE,
      epoch: room.epoch,
      committer: room.committer ?? '',
      inGroup: [...room.inGroup].sort(),
      pending: [],
      pendingRemoves: [],
      legacyPeers: legacyPeersOf(room),
      reset: true,
    })
  }

  const broadcastLegacyPeers = (roomKey: string, room: MlsRoomState): void => {
    const legacyPeers = legacyPeersOf(room)
    for (const id of new Set([...room.inGroup, ...room.pending.keys()])) {
      tell(roomKey, id, { op: 'legacy_peers', legacyPeers })
    }
  }

  const electCommitter = (room: MlsRoomState, avoid?: string | null): string | null => {
    if (!room.inGroup.size) return null
    const sorted = [...room.inGroup].sort()
    const eligible = (id: string) => id !== avoid && !room.stalledCommitters.has(id)
    // Prefer an online non-stalled member other than `avoid` (used when rotating past a stalled committer).
    if (avoid && sorted.length > 1) {
      const idx = sorted.indexOf(avoid)
      const rotated = idx >= 0 ? [...sorted.slice(idx + 1), ...sorted.slice(0, idx)] : sorted
      const onlineOther = rotated.find((id) => eligible(id) && !room.suspended.has(id))
      if (onlineOther) return onlineOther
      const anyOther = rotated.find((id) => eligible(id))
      return anyOther ?? null
    }
    // Prefer an online non-stalled member over suspended or previously stalled members.
    return sorted.find((id) => !room.suspended.has(id) && !room.stalledCommitters.has(id))
      ?? sorted.find((id) => !room.suspended.has(id))
      ?? sorted[0]
      ?? null
  }

  /**
   * Record that `memberId` took a voice seat in `roomKey` (before or without sending an MLS join).
   *
   * When called for an already-seated member who is in `inGroup` or `pending` (e.g. voice grace
   * reconnect or multi-device call takeover), clears any suspension flag, evicts any stale leaf
   * into `pendingRemoves`, hands off the committer role if needed, and pushes `state { reset: true }`
   * so the reattached socket cleanly re-keys without relying on messages dropped while offline.
   *
   * `resumed`: the same device says again where it is (its connection dropped, or this server restarted). It still
   * holds the group, and its voice still goes out under the current keys: it is told where the group stands.
   * Starting it over would cut a call that never stopped. Only who missed something while away starts over, and who
   * comes back to a server that lost everything: it holds keys nobody else has any more, and nothing shows it.
   *
   * `phone`: up to the end of 2026 the phone apps leave the call and enter it again on their own at each return, with
   * nothing left of the group. Those that keep it number what they ask.
   */
  function seatEntered(roomKey: string, memberId: string, resumed = false, phone = false): void {
    const room = getOrCreate(roomKey)
    if (phone && !room.asks.has(memberId)) resumed = false
    const wasSeated = room.seated.has(memberId)
    const wasRestored = room.restored.delete(memberId)
    room.seated.add(memberId)
    room.suspended.delete(memberId)
    const missed = room.behind.delete(memberId)
    if (resumed && wasSeated && !missed && room.inGroup.has(memberId)) {
      // The committer is not back yet: someone who is takes over, so that nobody waits at the door for it.
      if (!room.committer || (room.committer !== memberId && room.suspended.has(room.committer))) {
        room.committer = electCommitter(room)
        for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
          if (target !== memberId && !room.suspended.has(target)) emitState(roomKey, room, target)
        }
      }
      // Its commit went through and the answer may have been lost with its connection. Heard twice, it changes nothing.
      if (room.epoch > 0 && room.lastBy === memberId) tell(roomKey, memberId, { op: 'commit_ack', epoch: room.epoch })
      if (room.committer) emitState(roomKey, room, memberId)
      else emitResetState(roomKey, room, memberId)
      return
    }
    // Do NOT clear `recentlyLeftPending` here: if a pending joiner left and rapidly re-entered
    // within the same epoch while a committer's add-commit for its old KeyPackage is still in
    // flight, preserving `recentlyLeftPending` lets `join` flag `pendingSuperseded` (bouncing the
    // stale Welcome via `cas_conflict`) and lets an early commit queue `ghostAdded` cleanly.
    if ((wasRestored || resumed) && !room.inGroup.has(memberId) && !room.pending.has(memberId)) {
      // Taken out of the group while away, and what told it so was lost with its connection: said again, always.
      // Or this server crashed and has no group left at all.
      // Or returning after a graceful server restart: the client still holds its pre-restart epoch
      // while this fresh DS started empty. Push `state { reset: true }` (even when `committer` is
      // empty so the first returning client immediately sends `rekey` to bootstrap post-restart epoch 0).
      emitResetState(roomKey, room, memberId)
      return
    }
    if (wasSeated && room.inGroup.has(memberId)) {
      if (room.inGroup.size === 1) {
        // Never keep a reattached socket as sole committer before it proves MLS support (e.g. a
        // legacy device taking over an active E2EE session would otherwise deadlock waiting joiners
        // and hide itself from `legacyPeers`). Promote any waiting E2EE peer, or clear to empty so
        // an E2EE reattach re-bootstraps via `rekey`/`join` while a legacy takeover stays unprivileged.
        room.inGroup.delete(memberId)
        room.epoch = 0
        room.stalledCommitters.clear()
        room.pendingRemoves.clear()
        room.recentlyLeftPending.clear()
        room.pendingSuperseded.clear()
        const nextPending = [...room.pending.keys()].sort()[0]
        if (nextPending) {
          room.pending.delete(nextPending)
          room.pendingSince.delete(nextPending)
          room.inGroup.add(nextPending)
          room.committer = nextPending
          for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
            emitState(roomKey, room, target, true)
          }
          emitState(roomKey, room, memberId, true)
        } else {
          room.committer = null
          tell(roomKey, memberId, {
            op: 'state',
            suite: VOICE_MLS_SUITE,
            epoch: 0,
            committer: '',
            inGroup: [],
            pending: [],
            pendingRemoves: [],
            legacyPeers: legacyPeersOf(room),
            reset: true,
          })
        }
        return
      }
      room.inGroup.delete(memberId)
      room.pendingRemoves.add(memberId)
      const committerChanged = room.committer === memberId
      if (committerChanged) {
        room.committer = electCommitter(room)
      }
      if (room.committer) {
        if (committerChanged) {
          for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
            emitState(roomKey, room, target)
          }
        } else {
          tell(roomKey, room.committer, { op: 'left', id: memberId })
          broadcastLegacyPeers(roomKey, room)
        }
        emitState(roomKey, room, memberId, true)
      } else {
        emitResetState(roomKey, room, memberId)
      }
      return
    }
    if (wasSeated && room.pending.has(memberId)) {
      // Drop the previous socket's pending KeyPackage immediately so a reload or multi-device
      // takeover can never receive a Welcome encrypted to a lost init private key (or hide a
      // legacy takeover device from `legacyPeers`).
      room.pending.delete(memberId)
      room.pendingSince.delete(memberId)
      room.pendingSuperseded.delete(memberId)
      room.recentlyLeftPending.add(memberId)
      if (room.recentlyLeftPending.size > MLS_BATCH_MAX * 4) {
        const oldest = room.recentlyLeftPending.values().next().value
        if (oldest !== undefined) room.recentlyLeftPending.delete(oldest)
      }
      if (room.committer && room.committer !== memberId) {
        tell(roomKey, room.committer, { op: 'left', id: memberId })
      }
      broadcastLegacyPeers(roomKey, room)
      if (room.committer) {
        emitState(roomKey, room, memberId, true)
      } else {
        emitResetState(roomKey, room, memberId)
      }
      return
    }
    if (!wasSeated && (room.inGroup.size > 0 || room.pending.size > 0)) {
      broadcastLegacyPeers(roomKey, room)
    }
    if (resumed) {
      // A resuming client always waits for a `state` reply (`mls_back_unanswered` otherwise):
      // if its seat was cleared while away yet it lingered in `pending`/`inGroup`, evict stale
      // pending state and send a clean reset so it re-keys immediately instead of timing out.
      room.pending.delete(memberId)
      room.pendingSince.delete(memberId)
      room.pendingSuperseded.delete(memberId)
      emitResetState(roomKey, room, memberId)
    }
  }

  /**
   * Register a voice seat restored from a graceful server restart snapshot: marks the seat as
   * both suspended (offline until the client reconnects) and `restored` so its first reattach
   * triggers `state { reset: true }` to rebuild a clean post-restart MLS epoch.
   */
  function seatRestored(roomKey: string, memberId: string): void {
    const room = getOrCreate(roomKey)
    room.seated.add(memberId)
    room.suspended.add(memberId)
    room.restored.add(memberId)
  }

  /** The groups as they stand, for the next start of this server. */
  function saved(): MlsRoomSnapshot[] {
    return [...rooms].filter(([, room]) => room.inGroup.size > 0).map(([key, room]) => ({
      key,
      epoch: room.epoch,
      committer: room.committer,
      inGroup: [...room.inGroup],
      pending: [...room.pending],
      pendingRemoves: [...room.pendingRemoves],
      behind: [...room.behind],
      asks: [...room.asks],
      lastBy: room.lastBy,
    }))
  }

  /**
   * Take the groups up where the last start left them, once the seats are restored. Whoever has no seat any more is to
   * be removed from the group. A group that does not read whole is left out: its people then start it over.
   */
  function restoreGroups(raw: unknown): void {
    if (!Array.isArray(raw)) return
    const ids = (list: unknown): string[] => (Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string' && !!one) : [])
    for (const one of raw as Partial<MlsRoomSnapshot>[]) {
      const room = typeof one?.key === 'string' ? rooms.get(one.key) : undefined
      if (!room || room.inGroup.size || typeof one.epoch !== 'number' || !Number.isSafeInteger(one.epoch) || one.epoch < 0) continue
      const members = ids(one.inGroup)
      const here = members.filter((id) => room.seated.has(id))
      if (!here.length) continue
      room.epoch = one.epoch
      if (typeof one.lastBy === 'string') room.lastBy = one.lastBy
      for (const id of here) room.inGroup.add(id)
      for (const id of ids(one.behind)) if (room.inGroup.has(id)) room.behind.add(id)
      for (const entry of Array.isArray(one.asks) ? one.asks : []) {
        const [id, ask] = Array.isArray(entry) ? entry : []
        if (typeof id === 'string' && room.seated.has(id) && Number.isSafeInteger(ask)) room.asks.set(id, ask as number)
      }
      for (const id of [...ids(one.pendingRemoves), ...members.filter((id) => !room.seated.has(id))]) room.pendingRemoves.add(id)
      for (const entry of Array.isArray(one.pending) ? one.pending : []) {
        const [id, keyPackage] = Array.isArray(entry) ? entry : []
        if (typeof id !== 'string' || !room.seated.has(id) || room.inGroup.has(id) || !isValidMlsPayload(keyPackage)) continue
        room.pending.set(id, keyPackage)
        room.pendingSince.set(id, { at: now(), epoch: room.epoch })
      }
      room.committer = typeof one.committer === 'string' && room.inGroup.has(one.committer) ? one.committer : electCommitter(room)
    }
  }

  /**
   * Mark `memberId` as temporarily disconnected during a voice grace window: if they were the
   * active committer and another online member is in the group, immediately hand off committer
   * duties so pending joiners never stall waiting on an offline socket.
   */
  function seatSuspended(roomKey: string, memberId: string): void {
    const room = rooms.get(roomKey)
    if (!room || !room.seated.has(memberId)) return
    room.suspended.add(memberId)
    if (room.committer === memberId && room.inGroup.size > 1) {
      const next = electCommitter(room)
      if (next && next !== memberId) {
        room.committer = next
        for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
          if (target !== memberId) emitState(roomKey, room, target)
        }
      }
      return
    }
    // Alone in the group and gone: those who wait at the door would wait for nobody. They start their own.
    const next = room.committer === memberId ? [...room.pending.keys()].filter((id) => !room.suspended.has(id)).sort()[0] : undefined
    if (next) startOver(roomKey, room, next)
  }

  /** A new group around someone who was waiting, the last member of the old one being gone. */
  function startOver(roomKey: string, room: MlsRoomState, first: string): void {
    room.epoch = 0
    room.inGroup.clear()
    room.behind.clear()
    room.stalledCommitters.clear()
    room.pendingRemoves.clear()
    room.recentlyLeftPending.clear()
    room.pending.delete(first)
    room.pendingSince.delete(first)
    room.inGroup.add(first)
    room.committer = first
    for (const target of new Set([...room.inGroup, ...room.pending.keys()])) emitState(roomKey, room, target)
  }

  /** Record that `memberId` left `roomKey`: evicts from MLS roster, triggers committer removal & handoff. */
  function seatLeft(roomKey: string, memberId: string): void {
    const room = rooms.get(roomKey)
    if (!room) return
    const wasSeated = room.seated.delete(memberId)
    const wasPending = room.pending.delete(memberId)
    room.pendingSince.delete(memberId)
    const wasInGroup = room.inGroup.delete(memberId)
    room.stalledCommitters.delete(memberId)
    room.suspended.delete(memberId)
    room.restored.delete(memberId)
    room.behind.delete(memberId)
    room.asks.delete(memberId)
    room.pendingSuperseded.delete(memberId)

    if (!room.seated.size && !room.inGroup.size && !room.pending.size) {
      rooms.delete(roomKey)
      return
    }

    if (wasInGroup) {
      if (room.inGroup.size === 0) {
        // Every active MLS member departed; if E2EE joiners were still waiting in `pending`,
        // promote the first pending joiner as a fresh epoch-0 committer so the room never deadlocks.
        const nextPending = [...room.pending.keys()].sort()[0]
        if (nextPending) {
          startOver(roomKey, room, nextPending)
        } else {
          room.epoch = 0
          room.stalledCommitters.clear()
          room.committer = null
          room.pendingRemoves.clear()
          room.recentlyLeftPending.clear()
        }
        return
      }

      // Active MLS members remain: queue cryptographic leaf removal and elect a new committer if needed.
      room.pendingRemoves.add(memberId)
      const committerChanged = room.committer === memberId
      if (committerChanged) {
        room.committer = electCommitter(room)
      }
      if (room.committer) {
        if (committerChanged) {
          for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
            emitState(roomKey, room, target)
          }
        } else {
          tell(roomKey, room.committer, { op: 'left', id: memberId })
        }
      }
      return
    }

    // If a pending joiner (or rekeying member with an existing stale leaf in `pendingRemoves`) departs
    // before being committed, notify the committer so it immediately drops the cached KeyPackage and
    // record `recentlyLeftPending` so any already-in-flight commit adding that leaf still queues removal.
    if (wasPending) {
      room.recentlyLeftPending.add(memberId)
      if (room.recentlyLeftPending.size > MLS_BATCH_MAX * 4) {
        const oldest = room.recentlyLeftPending.values().next().value
        if (oldest !== undefined) room.recentlyLeftPending.delete(oldest)
      }
      if (room.committer && room.committer !== memberId) {
        tell(roomKey, room.committer, { op: 'left', id: memberId })
      }
      broadcastLegacyPeers(roomKey, room)
      return
    }

    if (wasSeated && (room.inGroup.size > 0 || room.pending.size > 0)) {
      broadcastLegacyPeers(roomKey, room)
    }
  }

  /** Clear all MLS state when a voice room is closed/deleted. */
  function clearRoom(roomKey: string): void {
    rooms.delete(roomKey)
  }

  /** Process one untrusted client MLS Delivery Service message from a seated voice participant. */
  function handle(roomKey: string, memberId: string, msg: MlsClientOp): boolean {
    // Fail closed before mutating `rooms`: caller MUST hold an active seat registered via `seatEntered`.
    const room = rooms.get(roomKey)
    if (!room || !room.seated.has(memberId)) return false
    if ((msg.op === 'join' || msg.op === 'rekey') && Number.isSafeInteger(msg.ask)) room.asks.set(memberId, msg.ask!)
    if (!checkRate(roomKey, memberId)) {
      // Never leave an elected committer's staged pending commit dangling without a terminal CAS event.
      if (msg.op === 'commit' && room.committer === memberId) {
        tell(roomKey, memberId, { op: 'cas_conflict', epoch: room.epoch })
      }
      return false
    }

    if (msg.op === 'join' || msg.op === 'rekey') {
      if (msg.suite !== VOICE_MLS_SUITE || !isValidMlsPayload(msg.keyPackage)) return false
      room.suspended.delete(memberId)
      room.restored.delete(memberId)
      room.behind.delete(memberId)

      // Check pending-queue cap BEFORE mutating `inGroup`/`pendingRemoves`/`committer` so an
      // over-capacity join or rekey never evicts an active member or drops a joiner without a terminal event.
      const wouldQueuePending = room.inGroup.size > 0 && !(room.inGroup.size === 1 && room.inGroup.has(memberId))
      if (wouldQueuePending && room.pending.size >= MLS_BATCH_MAX && !room.pending.has(memberId)) {
        tell(roomKey, memberId, { op: 'rejected', reason: 'pending_full' })
        return false
      }

      let evictedOldLeaf = false
      if (room.inGroup.has(memberId)) {
        // Solo member re-joining / re-keying resets cleanly at epoch 0.
        if (room.inGroup.size === 1) {
          room.epoch = 0
          room.stalledCommitters.clear()
          room.pendingRemoves.clear()
          room.recentlyLeftPending.clear()
          room.pendingSuperseded.clear()
          room.pending.delete(memberId)
          room.pendingSince.delete(memberId)
          room.committer = memberId
          // Without `reset`: whoever has just asked holds nothing to throw away. Asked twice in a row, it already began
          // its group on the first answer: told to begin again, it would mix up the commits of the two.
          for (const target of [memberId, ...room.pending.keys()]) emitState(roomKey, room, target)
          return true
        }
        // Non-solo member re-joining / re-keying: drop from `inGroup`, queue old-leaf removal
        // (prevents stale device key-scope leak even if new KeyPackage is later rejected), and
        // immediately notify a newly elected committer + all peers when the committer changed.
        room.inGroup.delete(memberId)
        room.pendingRemoves.add(memberId)
        evictedOldLeaf = true
        const committerChanged = room.committer === memberId
        if (committerChanged) {
          room.committer = electCommitter(room)
          if (room.committer) {
            for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
              emitState(roomKey, room, target)
            }
          }
        }
      }

      // The only one in the group is away: nobody to be let in by, and nobody to be cut from.
      const [only] = room.inGroup
      if (only !== undefined && room.inGroup.size === 1 && only !== memberId && room.suspended.has(only)) {
        room.inGroup.clear()
        room.behind.clear()
      }

      if (room.inGroup.size === 0) {
        // First E2EE participant in the room becomes the epoch-0 committer immediately.
        room.epoch = 0
        room.stalledCommitters.clear()
        room.pendingRemoves.clear()
        room.recentlyLeftPending.clear()
        room.pendingSuperseded.clear()
        room.pending.delete(memberId)
        room.pendingSince.delete(memberId)
        room.inGroup.add(memberId)
        room.committer = memberId
        emitState(roomKey, room, memberId)
        broadcastLegacyPeers(roomKey, room)
        return true
      }

      const hadLeftPendingThisEpoch = room.recentlyLeftPending.delete(memberId)
      const prevPendingKp = room.pending.get(memberId)
      if (hadLeftPendingThisEpoch || (prevPendingKp !== undefined && prevPendingKp !== msg.keyPackage)) {
        // Pending peer replaced its KeyPackage (directly or via leave + quick rejoin within the
        // same epoch) before being committed: bounce any in-flight commit built against its old KP.
        room.pendingSuperseded.add(memberId)
      }
      room.pending.set(memberId, msg.keyPackage)
      const waitInfo = room.pendingSince.get(memberId)
      const stalledSameEpoch = Boolean(
        msg.op === 'rekey'
        && waitInfo
        && waitInfo.epoch === room.epoch
        && now() - waitInfo.at >= COMMITTER_STALL_MS,
      )
      if (!waitInfo || waitInfo.epoch !== room.epoch) {
        room.pendingSince.set(memberId, { at: now(), epoch: room.epoch })
      }
      // If a pending joiner timed out waiting on the current committer (>= 8s with zero epoch
      // progress), fail over to another online committer or reset a dead sole committer (e.g.
      // crashed/backgrounded mobile client) so the room never deadlocks in `mls_handshake_timeout`.
      if (stalledSameEpoch && room.committer && room.committer !== memberId) {
        const stalled = room.committer
        room.stalledCommitters.add(stalled)
        const nextCommitter = room.inGroup.size > 1 ? electCommitter(room, stalled) : null
        if (nextCommitter && nextCommitter !== stalled) {
          room.committer = nextCommitter
          // Reset stall timers for ALL pending peers so another concurrent pending rekey cannot
          // immediately double-rotate before the newly elected committer has a chance to commit.
          const rotatedAt = now()
          for (const pendingId of room.pending.keys()) {
            room.pendingSince.set(pendingId, { at: rotatedAt, epoch: room.epoch })
          }
          for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
            emitState(roomKey, room, target)
          }
          broadcastLegacyPeers(roomKey, room)
          return true
        }
        // Every remaining inGroup member stalled on this epoch (or sole committer stalled):
        // reset to epoch 0 with the waiting joiner as fresh committer and notify previous members to rekey,
        // subject to per-room cooldown so a flapping peer cannot repeatedly thrash an active group.
        const resetAt = now()
        if (room.lastEpochResetAt > 0 && resetAt - room.lastEpochResetAt < EPOCH_RESET_COOLDOWN_MS) {
          room.pendingSince.set(memberId, { at: resetAt, epoch: room.epoch })
          emitState(roomKey, room, memberId)
          return true
        }
        const evictedGroup = [...room.inGroup]
        room.inGroup.clear()
        room.stalledCommitters.clear()
        room.lastEpochResetAt = resetAt
        room.epoch = 0
        room.pendingRemoves.clear()
        room.recentlyLeftPending.clear()
        room.pendingSuperseded.clear()
        room.pending.delete(memberId)
        room.pendingSince.clear()
        room.inGroup.add(memberId)
        room.committer = memberId
        for (const other of room.pending.keys()) {
          room.pendingSince.set(other, { at: resetAt, epoch: 0 })
        }
        for (const target of [memberId, ...room.pending.keys()]) emitState(roomKey, room, target)
        for (const target of evictedGroup) if (target !== memberId) emitState(roomKey, room, target, true)
        broadcastLegacyPeers(roomKey, room)
        return true
      }
      // NEVER delete `pendingRemoves` here: if `seatEntered` or `rekey` queued an old-device leaf
      // removal for `memberId`, that removal MUST stay pending until a committed `removed` confirms it.
      emitState(roomKey, room, memberId)
      if (room.committer && room.committer !== memberId) {
        if (evictedOldLeaf) {
          tell(roomKey, room.committer, { op: 'left', id: memberId })
        }
        tell(roomKey, room.committer, { op: 'pending', id: memberId, keyPackage: msg.keyPackage })
      }
      broadcastLegacyPeers(roomKey, room)
      return true
    }

    if (msg.op === 'reject') {
      if (room.committer !== memberId || !room.inGroup.has(memberId)) return false
      const rejected = Array.isArray(msg.rejected)
        ? [...new Set(msg.rejected.filter((id): id is string => typeof id === 'string' && room.pending.has(id)))].slice(0, MLS_BATCH_MAX)
        : []
      for (const rejId of rejected) {
        room.pending.delete(rejId)
        room.pendingSince.delete(rejId)
        tell(roomKey, rejId, { op: 'rejected', reason: 'invalid_key_package' })
      }
      if (rejected.length > 0) broadcastLegacyPeers(roomKey, room)
      return true
    }

    if (msg.op === 'commit') {
      // Strictly authorize ONLY the elected committer to advance the room's epoch.
      if (room.committer !== memberId || !room.inGroup.has(memberId)) return false
      if (!isValidMlsPayload(msg.commit)) return false
      if (msg.welcome !== undefined && !isValidMlsPayload(msg.welcome)) return false
      if (typeof msg.epoch !== 'number' || !Number.isSafeInteger(msg.epoch) || msg.epoch < 0) return false

      // Optimistic CAS: reject any commit built on a stale epoch so all peers see one strict total order.
      if (msg.epoch !== room.epoch) {
        tell(roomKey, memberId, { op: 'cas_conflict', epoch: room.epoch })
        return true
      }
      // Syntactically validate RFC 9420 PrivateMessage Commit & Welcome framing before advancing the room epoch.
      if (!isValidVoiceMlsCommitFrame(msg.commit, room.epoch, transport.expectedRoomName?.(roomKey))) return false
      if (msg.welcome !== undefined && !isValidMlsWelcomeFrame(msg.welcome)) return false

      const rawAdded = Array.isArray(msg.added)
        ? [...new Set(msg.added.filter((id): id is string => typeof id === 'string'))].slice(0, MLS_BATCH_MAX)
        : []
      const added: string[] = []
      const ghostAdded: string[] = []
      for (const id of rawAdded) {
        if (room.pending.has(id)) {
          added.push(id)
        } else if (room.recentlyLeftPending.has(id)) {
          // Pending peer departed while this commit adding its leaf was in flight:
          // accept the valid epoch transition without sending Welcome and immediately queue leaf removal.
          ghostAdded.push(id)
        } else {
          // Joiner is no longer pending (e.g. departed beyond recentlyLeftPending window or invalid add):
          // emit a terminal `cas_conflict` + fresh `state` so the committer never hangs on a staged commit.
          emitState(roomKey, room, memberId)
          bounce(roomKey, room, memberId)
          return false
        }
      }

      const rawRemoved = Array.isArray(msg.removed)
        ? [...new Set(msg.removed.filter((id): id is string => typeof id === 'string'))].slice(0, MLS_BATCH_MAX)
        : []
      // Only allow removing identities authorized by `pendingRemoves` (departed, rekeyed, or ghost leaves):
      // prevents a rogue committer from silently evicting an active seated participant.
      if (rawRemoved.some((id) => id === memberId || !room.pendingRemoves.has(id))) {
        emitState(roomKey, room, memberId)
        bounce(roomKey, room, memberId)
        return false
      }
      const removed = rawRemoved
      const removedSet = new Set(removed)

      // An identity with an un-evicted stale leaf (`pendingRemoves`) MUST either have its old leaf
      // evicted beforehand or be atomically replaced (`removed` + `added` in the same commit) so
      // `inGroup` can never be corrupted by a later delayed eviction of the old leaf.
      if (added.some((id) => room.pendingRemoves.has(id) && !removedSet.has(id))) {
        emitState(roomKey, room, memberId)
        bounce(roomKey, room, memberId)
        return false
      }

      // If any joiner replaced its pending KeyPackage while this commit may have been in flight,
      // bounce via `cas_conflict` and re-deliver their fresh KeyPackage so we never send a stale Welcome.
      const superseded = added.filter((id) => room.pendingSuperseded.has(id))
      if (superseded.length > 0) {
        for (const id of superseded) room.pendingSuperseded.delete(id)
        // The KeyPackages go first, while the committer still waits: after `cas_conflict`, web, desktop and Android
        // queue them behind the commit that already adds them, then re-add a member the room refuses, in a loop.
        // Everyone the refused commit was adding is named, not only who changed key: an iPhone forgets them all.
        for (const id of added) {
          const latestKp = room.pending.get(id)
          if (latestKp) tell(roomKey, memberId, { op: 'pending', id, keyPackage: latestKp })
        }
        bounce(roomKey, room, memberId)
        return true
      }

      const rejected = Array.isArray(msg.rejected)
        ? [...new Set(msg.rejected.filter((id): id is string => typeof id === 'string' && room.pending.has(id)))].slice(0, MLS_BATCH_MAX)
        : []

      if (rawAdded.length > 0 && !msg.welcome) {
        emitState(roomKey, room, memberId)
        bounce(roomKey, room, memberId)
        return false
      }

      const previousMembers = [...room.inGroup]
      room.epoch += 1
      room.lastBy = memberId
      room.stalledCommitters.clear()

      let committerRemoved = false
      for (const id of removed) {
        room.pendingRemoves.delete(id)
        room.inGroup.delete(id)
        if (room.committer === id) committerRemoved = true
      }
      for (const id of rejected) {
        room.pending.delete(id)
        room.pendingSince.delete(id)
      }
      for (const id of added) {
        room.pending.delete(id)
        room.pendingSince.delete(id)
        // Do NOT clear `pendingRemoves` here: only an explicit `removed` entry confirms old-leaf eviction.
        room.inGroup.add(id)
      }
      for (const id of room.inGroup) if (id !== memberId && room.suspended.has(id)) room.behind.add(id)
      // Refresh stall timers for any remaining pending peers now that the committer actively advanced the epoch.
      for (const remainingPending of room.pending.keys()) {
        room.pendingSince.set(remainingPending, { at: now(), epoch: room.epoch })
      }
      for (const id of ghostAdded) {
        room.recentlyLeftPending.delete(id)
        room.pendingRemoves.add(id)
      }
      // Epoch advanced: stale KeyPackages from prior epochs can no longer match current CAS epoch.
      room.recentlyLeftPending.clear()
      if (committerRemoved) {
        room.committer = electCommitter(room)
      }

      // 1. Confirm CAS acceptance to committer so it merges its staged pending commit.
      tell(roomKey, memberId, { op: 'commit_ack', epoch: room.epoch })

      // 2. Deliver the ordered MLS PrivateMessage commit to all other pre-existing group members
      //    (including still-seated removed members so they observe RemovedFromGroup and can cleanly rekey).
      for (const existingId of previousMembers) {
        if (existingId === memberId) continue
        if (!room.inGroup.has(existingId) && !room.seated.has(existingId)) continue
        tell(roomKey, existingId, {
          op: 'commit',
          epoch: room.epoch,
          commit: msg.commit,
          from: memberId,
        })
      }

      // 3. Deliver the MLS Welcome message strictly to newly added peers still in the room.
      if (msg.welcome) {
        for (const newId of added) {
          tell(roomKey, newId, {
            op: 'welcome',
            epoch: room.epoch,
            welcome: msg.welcome,
            from: memberId,
          })
        }
      }

      // 4. Notify the committer immediately of any ghost leaves admitted in a race with `seatLeft`.
      if (ghostAdded.length > 0 && room.committer) {
        for (const ghostId of ghostAdded) {
          tell(roomKey, room.committer, { op: 'left', id: ghostId })
        }
      }

      // 5. Notify rejected peers explicitly instead of silently stalling them in `negotiating`.
      for (const rejId of rejected) {
        tell(roomKey, rejId, { op: 'rejected', reason: 'invalid_key_package' })
      }
      if (committerRemoved && room.committer) {
        for (const target of new Set([...room.inGroup, ...room.pending.keys()])) {
          emitState(roomKey, room, target)
        }
      }

      if (rejected.length > 0 || removed.some((id) => room.seated.has(id))) {
        broadcastLegacyPeers(roomKey, room)
      }
      return true
    }

    return false
  }

  /** Read-only snapshot for tests and telemetry (contains zero secrets). */
  function inspect(roomKey: string): { epoch: number; committer: string | null; inGroup: string[]; pending: string[]; pendingRemoves: string[]; legacyPeers: string[] } | null {
    const room = rooms.get(roomKey)
    if (!room) return null
    return {
      epoch: room.epoch,
      committer: room.committer,
      inGroup: [...room.inGroup].sort(),
      pending: [...room.pending.keys()].sort(),
      pendingRemoves: [...room.pendingRemoves].sort(),
      legacyPeers: legacyPeersOf(room),
    }
  }

  return { seatEntered, seatRestored, seatSuspended, seatLeft, clearRoom, handle, inspect, saved, restoreGroups }
}
