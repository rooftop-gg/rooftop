import type { ModLogEntry, ServerMessage } from '../../shared/protocol'
import { owns, placeStaff } from '../../shared/roles'
import type { MemberRow } from './store'
import type { Place, RichMember } from './types'

export type AntiNukeKind = 'ban' | 'channel_delete' | 'role_delete' | 'purge' | 'msg_delete' | 'timeout'

const ANTI_NUKE_WINDOW_MS = 5 * 60_000
const ANTI_NUKE_FREEZE_MS = 24 * 3_600_000
const ANTI_NUKE_FRESH_ACCOUNT_MS = 3_600_000
const ANTI_NUKE_LIMITS: Record<string, number> = {
  ban_established: 5,
  ban_fresh: 50,
  channel_delete: 3,
  role_delete: 3,
  purge: 3,
  msg_delete: 30,
  timeout_established: 20,
  timeout_fresh: 50,
}

/** What a room's owner and mods do: mute, deafen, pause, and the log that keeps it. */
export const openModeration = (place: Place) => {
  const { store, media, sockets, voices, hushed, serverDeafened, serverMuted, tell } = place

  const hushKey = (roomId: string, memberId: string): string => `${roomId}\n${memberId}`
  const mutedBeforeHush = new Map<string, boolean>()
  const isHushed = (roomId: string, memberId: string): boolean => hushed.has(hushKey(roomId, memberId))
  const isServerDeafened = (roomId: string, memberId: string): boolean => serverDeafened.has(hushKey(roomId, memberId))
  const hush = (roomId: string, memberId: string): void => {
    const key = hushKey(roomId, memberId)
    const cur = voices.get(memberId)
    if (!hushed.has(key)) {
      mutedBeforeHush.set(key, Boolean(cur?.channel === roomId ? cur.muted : true))
    }
    hushed.add(key)
    if (cur && cur.channel === roomId) {
      voices.set(memberId, { ...cur, muted: true })
      serverMuted.add(memberId)
      media.speak(roomId, memberId, false, place.voice.streamsIn(roomId, memberId))
      media.muteAudio(roomId, memberId, true)
      place.members.announce(memberId)
    }
    for (const socket of sockets.get(memberId) ?? []) tell(socket, { t: 'room_muted', channel: roomId })
    place.rooms.broadcastChannels()
  }
  const unhush = (roomId: string, memberId: string): boolean => {
    const key = hushKey(roomId, memberId)
    if (!hushed.delete(key)) return false
    const wasSelfMuted = mutedBeforeHush.get(key) ?? true
    mutedBeforeHush.delete(key)
    const cur = voices.get(memberId)
    const canSpeak = place.voice.speaksIn(roomId, memberId)
    if (cur && cur.channel === roomId) {
      media.speak(roomId, memberId, canSpeak, place.voice.streamsIn(roomId, memberId))
    }
    for (const socket of sockets.get(memberId) ?? []) tell(socket, { t: 'room_unmuted', channel: roomId })
    if (cur && cur.channel === roomId && canSpeak) {
      serverMuted.delete(memberId)
      if (!cur.deafened && !wasSelfMuted) {
        voices.set(memberId, { ...cur, muted: false })
        media.muteAudio(roomId, memberId, false)
        place.members.announce(memberId)
      }
    }
    place.rooms.broadcastChannels()
    return true
  }
  const deafenInRoom = (roomId: string, memberId: string): void => {
    serverDeafened.add(hushKey(roomId, memberId))
    const cur = voices.get(memberId)
    if (cur && cur.channel === roomId) {
      voices.set(memberId, { ...cur, muted: true, deafened: true, serverDeafened: true })
      serverMuted.add(memberId)
      media.speak(roomId, memberId, false, place.voice.streamsIn(roomId, memberId))
      media.muteAudio(roomId, memberId, true)
      place.members.announce(memberId)
    }
    for (const socket of sockets.get(memberId) ?? []) tell(socket, { t: 'room_deafened', channel: roomId })
    place.rooms.broadcastChannels()
  }
  const undeafenInRoom = (roomId: string, memberId: string): boolean => {
    if (!serverDeafened.delete(hushKey(roomId, memberId))) return false
    const cur = voices.get(memberId)
    if (cur && cur.channel === roomId) {
      const canSpeak = place.voice.speaksIn(roomId, memberId)
      const { serverDeafened: _removed, ...rest } = cur
      voices.set(memberId, { ...rest, deafened: false, muted: canSpeak ? rest.muted : true })
      media.speak(roomId, memberId, canSpeak, place.voice.streamsIn(roomId, memberId))
      if (canSpeak && !rest.muted && serverMuted.delete(memberId)) {
        media.muteAudio(roomId, memberId, false)
      }
      place.members.announce(memberId)
    }
    for (const socket of sockets.get(memberId) ?? []) tell(socket, { t: 'room_undeafened', channel: roomId })
    place.rooms.broadcastChannels()
    return true
  }
  /**
   * A pause (10 min, 1 h, 1 day, 1 week): in that room, someone reads and sees, but neither writes nor talks; it lifts
   * itself at its end. Kept in the store, so a restart does not lift it.
   */
  const pauseTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** True when paused in `roomId` OR under a place-wide timed pause (`room === ''`). */
  const pausedIn = (roomId: string, memberId: string): boolean => !!store.pauseOf(roomId, memberId) || (roomId !== '' && !!store.pauseOf('', memberId))
  const timePause = (roomId: string, memberId: string, until: number): void => {
    const key = hushKey(roomId, memberId)
    const prev = pauseTimers.get(key)
    if (prev) clearTimeout(prev)
    // Timer expiry clears ONLY its own scope (`clearGlobal = false`) so a 10m room pause never cancels a 24h place-wide pause.
    const timer = setTimeout(() => { pauseTimers.delete(key); if (!place.shutDown) liftPause(roomId, memberId, false) }, Math.max(0, until - Date.now()))
    timer.unref?.()
    pauseTimers.set(key, timer)
  }
  const pause = (roomId: string, memberId: string, ms: number, reason: string, by: string | null): number => {
    const until = Date.now() + ms
    store.setPause(roomId, memberId, until, reason, by)
    timePause(roomId, memberId, until)
    const cur = voices.get(memberId)
    if (cur && (roomId === '' || cur.channel === roomId)) {
      voices.set(memberId, { ...cur, muted: true })
      serverMuted.add(memberId)
      media.speak(cur.channel, memberId, false, place.voice.streamsIn(cur.channel, memberId))
      media.muteAudio(cur.channel, memberId, true)
      place.members.announce(memberId)
    }
    for (const socket of sockets.get(memberId) ?? []) tell(socket, { t: 'paused', channel: roomId, until })
    place.rooms.broadcastChannels()
    return until
  }
  const liftPause = (roomId: string, memberId: string, clearGlobal = false): boolean => {
    const clearOne = (scope: string): boolean => {
      const key = hushKey(scope, memberId)
      const timer = pauseTimers.get(key)
      if (timer) { clearTimeout(timer); pauseTimers.delete(key) }
      return store.clearPause(scope, memberId)
    }
    const had = clearOne(roomId)
    // Only callers with verified place-level authority pass `clearGlobal = true` to also clear a place-wide pause (`''`).
    const hadGlobal = clearGlobal && roomId !== '' ? clearOne('') : false
    const curCh = voices.get(memberId)?.channel
    if (curCh && (roomId === '' || hadGlobal || curCh === roomId) && place.voice.speaksIn(curCh, memberId)) {
      media.speak(curCh, memberId, true, place.voice.streamsIn(curCh, memberId))
    }
    for (const socket of sockets.get(memberId) ?? []) {
      tell(socket, { t: 'paused', channel: roomId, until: null })
      if (hadGlobal) tell(socket, { t: 'paused', channel: '', until: null })
    }
    place.rooms.broadcastChannels()
    return had || hadGlobal
  }
  /** To whoever leads a room ('' for the place itself) and is here now: its log and its reports, as they change. */
  const toLeads = (roomId: string, message: ServerMessage): void => {
    const room = roomId ? store.channel(roomId) : null
    if (roomId && !room) return
    const curRoles = store.roles()
    const payload = JSON.stringify(message)
    for (const [memberId, theirs] of sockets) {
      const who = place.members.roleOf(memberId)
      const allowed = place.rights.leadsHere(room, who)
        || (room ? place.rights.channelCaps(memberId, room, { member: who, roles: curRoles }).moderate : placeStaff(who, curRoles))
      if (!allowed) continue
      for (const socket of theirs) socket.send(payload)
    }
  }
  const pushReports = (roomId: string): void => toLeads(roomId, { t: 'reports', channel: roomId, entries: store.roomReports(roomId) })
  /** The server-wide audit log to whoever reads it and is here now, each as they may read it (`serverAuditFor`). */
  const pushServerAudit = (): void => {
    let all: ModLogEntry[] | null = null
    for (const [memberId, theirs] of sockets) {
      if (!place.rights.canReadServerAudit(memberId, place.members.roleOf(memberId))) continue
      all ??= store.modLogAll(500)
      const payload = JSON.stringify({ t: 'modlog', channel: '', entries: place.rights.serverAuditFor(memberId, all) } satisfies ServerMessage)
      for (const socket of theirs) socket.send(payload)
    }
  }
  /** A line in the room's moderation log ('' for the place itself). Its owner and mods
   * here see it at once, and server leads receive the unified server audit log live. */
  const logMod = (roomId: string, actor: MemberRow | null, action: string, target?: MemberRow | null, detail?: string, reason?: string): void => {
    store.addModLog(roomId, {
      actor: actor?.id ?? 'system', actorName: actor?.name ?? 'System', action,
      ...(target ? { target: target.id, targetName: target.name } : {}),
      ...(detail ? { detail } : {}), ...(reason ? { reason } : {}),
    })
    if (roomId) {
      toLeads(roomId, { t: 'modlog', channel: roomId, entries: store.modLog(roomId) })
    }
    pushServerAudit()
  }
  /** A fun voice kick (non-outranking): one every ten seconds from one person in one room. */
  const KICK_EVERY = 10_000
  const kickedAt = new Map<string, number>()
  /** Notify peers in the affected voice call (excluding the target, who gets `room_kicked`/`refused`) and the actor so everyone hears the kick/ban cue. */
  const announceSanction = (kind: 'kick' | 'ban', memberId: string, channelId?: string, actorId?: string): void => {
    const payload: ServerMessage = {
      t: 'sanction',
      kind,
      ...(channelId ? { channel: channelId } : {}),
      member: memberId,
      ...(actorId ? { actor: actorId } : {}),
    }
    const notified = new Set<string>([memberId])
    if (channelId) {
      for (const [peerId, seat] of voices) {
        if (seat.channel !== channelId || notified.has(peerId)) continue
        notified.add(peerId)
        for (const socket of sockets.get(peerId) ?? []) tell(socket, payload)
      }
    }
    if (actorId && !notified.has(actorId)) {
      notified.add(actorId)
      for (const socket of sockets.get(actorId) ?? []) tell(socket, payload)
    }
  }

  /**
   * Anti-nuke circuit breaker: protects servers from compromised moderators or admins.
   * Server Owner / Platform Owner are never throttled. Fresh raid accounts (<1 h on server)
   * use a higher 50/5m quota so legitimate raid defense is never blocked.
   */
  type AntiNukeEvent = { at: number; key: string }
  const antiNukeBuckets = new Map<string, AntiNukeEvent[]>()
  const clearAntiNukeFreeze = (memberId: string): boolean => {
    for (const k of [...antiNukeBuckets.keys()]) {
      if (k.startsWith(`${memberId}\n`)) antiNukeBuckets.delete(k)
    }
    return store.clearAntiNukeFreeze(memberId)
  }
  const antiNukeFrozen = (memberId: string, now = Date.now()) => store.antiNukeFreezeOf(memberId, now)
  const guardAntiNuke = (
    actor: RichMember,
    kind: AntiNukeKind,
    opts?: { target?: MemberRow | null; count?: number; now?: number },
  ): { ok: true } | { ok: false; wait: number; reason: string } => {
    if (owns(null, actor)) return { ok: true }
    const now = opts?.now ?? Date.now()
    const frozen = store.antiNukeFreezeOf(actor.id, now)
    if (frozen) {
      return { ok: false, wait: Math.max(1, Math.ceil((frozen.until - now) / 1000)), reason: frozen.reason }
    }
    const isFresh = Boolean(opts?.target && opts.target.joined > now - ANTI_NUKE_FRESH_ACCOUNT_MS)
    const bucketName = kind === 'ban'
      ? (isFresh ? 'ban_fresh' : 'ban_established')
      : kind === 'timeout'
        ? (isFresh ? 'timeout_fresh' : 'timeout_established')
        : kind
    const limit = ANTI_NUKE_LIMITS[bucketName] ?? 5
    const key = `${actor.id}\n${bucketName}`
    const cutoff = now - ANTI_NUKE_WINDOW_MS
    const recent = (antiNukeBuckets.get(key) ?? []).filter((e) => e.at > cutoff)
    const weight = Math.max(1, opts?.count ?? 1)
    let used: number
    if ((kind === 'ban' || kind === 'timeout') && opts?.target) {
      const distinct = new Set(recent.map((e) => e.key))
      distinct.add(opts.target.id)
      used = distinct.size
    } else {
      used = recent.length + weight
    }
    if (used > limit) {
      const until = now + ANTI_NUKE_FREEZE_MS
      const reason = `${bucketName}:${used}/${limit}`
      store.setAntiNukeFreeze(actor.id, until, reason, now)
      logMod('', actor, 'anti_nuke', opts?.target ?? null, reason)
      return { ok: false, wait: Math.max(1, Math.ceil(ANTI_NUKE_FREEZE_MS / 1000)), reason }
    }
    const eventKey = opts?.target?.id ?? `${now}:${recent.length}`
    if (weight === 1) recent.push({ at: now, key: eventKey })
    else for (let i = 0; i < weight; i += 1) recent.push({ at: now, key: `${eventKey}:${i}` })
    antiNukeBuckets.set(key, recent)
    if (antiNukeBuckets.size > 5_000) {
      for (const [bk, list] of antiNukeBuckets) {
        if (!list.some((e) => e.at > cutoff)) antiNukeBuckets.delete(bk)
      }
    }
    return { ok: true }
  }

  return {
    hushKey, isHushed, isServerDeafened, hush, unhush, deafenInRoom, undeafenInRoom, pauseTimers, pausedIn, timePause, pause, liftPause, pushReports,
    logMod, announceSanction, KICK_EVERY, kickedAt,
    guardAntiNuke, clearAntiNukeFreeze, antiNukeFrozen,
  }
}
