import { seatLost } from '../host/cut-watch'
import { cleanAfkTimeoutSecs, isAfkChannel, mayTalk, watchPositionMs, type Channel, type Refusal, type VoiceState } from '../../shared/protocol'
import { cleanLayers } from '../../shared/screen-quality'
import type { Place } from './types'

const VOICE_RESTART_SNAPSHOT_KEY = 'voice_restart_snapshot_v1'
const VOICE_RESTART_MAX_SEATS = 2000

const cleanRestoredVoice = (raw: unknown): VoiceState | null => {
  if (!raw || typeof raw !== 'object') return null
  const state = raw as Record<string, unknown>
  if (typeof state.channel !== 'string' || !state.channel) return null
  const layers = cleanLayers(state.layers)
  return {
    channel: state.channel,
    muted: !!state.muted,
    deafened: !!state.deafened,
    ...(state.listen ? { listen: true } : {}),
    ...(state.cam ? { cam: true } : {}),
    ...(state.screen ? { screen: true, ...(layers ? { layers } : {}) } : {}),
    ...(state.noClips ? { noClips: true as const } : {}),
    ...(state.recording ? { recording: true as const } : {}),
  }
}

/** Sitting in a room in voice: the seat, its grace when a connection drops, and the move away of who went quiet. */
export const openVoice = (place: Place) => {
  const {
    given, store, media, sockets, voices, holders, lastVoiceActiveAt, pendingLeave, uploads, serverMuted, hushed, serverDeafened, voiceStartedAt, watchSessions, tell, refuse,
  } = place

  /** Dropped voice seats kept visible during the grace window so media and UI never desync. */
  const VOICE_GRACE_MS = given.voiceGraceMs ?? 20_000
  /** Restored voice seats after a graceful server restart get enough grace for clients to reconnect silently. */
  const RESTART_GRACE_MS = given.voiceGraceMs ?? 30_000
  const clockNow = given.now ?? Date.now
  const cancelLeave = (id: string): void => {
    const held = pendingLeave.get(id)
    if (!held) return
    clearTimeout(held.timer)
    pendingLeave.delete(id)
  }
  const afkChannelId = (): string | null => {
    const raw = store.setting('afk_channel_id')?.trim() || ''
    if (!raw) return null
    return store.channel(raw)?.kind === 'voice' ? raw : null
  }
  const afkTimeoutSecs = (): number => {
    const raw = store.setting('afk_timeout_secs')
    if (!raw) return 0
    return cleanAfkTimeoutSecs(Number(raw)) ?? 0
  }
  const isAfk = (room: Channel | null | undefined): boolean =>
    isAfkChannel(room, { afkChannelId: afkChannelId() })
  /** Sweep seated voice members and auto-move idle ones into `afkChannelId` (never moving active streamers/cameras, members in quiet `muteOnJoin` channels, or those already in AFK). */
  const checkAfk = (): number => {
    if (place.shutDown) return 0
    const targetId = afkChannelId()
    const timeoutSecs = afkTimeoutSecs()
    if (!targetId || timeoutSecs <= 0) return 0
    const timeoutMs = timeoutSecs * 1000
    const now = clockNow()
    let moved = 0
    for (const [memberId, voice] of [...voices]) {
      if (voice.channel === targetId) continue
      const ch = store.channel(voice.channel)
      if (ch?.muteOnJoin || ch?.micLocked) continue
      if (voice.screen || voice.cam) {
        lastVoiceActiveAt.set(memberId, now)
        continue
      }
      const last = lastVoiceActiveAt.get(memberId) ?? now
      if (now - last > timeoutMs) {
        lastVoiceActiveAt.set(memberId, now)
        const holder = holders.get(memberId)
        if (holder && holder.readyState === WebSocket.OPEN) {
          tell(holder, { t: 'move', channel: targetId, afk: true })
          moved += 1
        }
      }
    }
    return moved
  }
  const afkCheckEvery = given.afkCheckIntervalMs ?? 15_000
  const afkTimer = afkCheckEvery > 0 ? setInterval(() => { checkAfk() }, afkCheckEvery) : null
  afkTimer?.unref?.()
  /** Whether someone's voice may go out there: AFK, a mute, server deafen or a pause keep it in. */
  const speaksIn = (roomId: string, memberId: string): boolean => mayTalk(store.channel(roomId), null, { afkChannelId: afkChannelId() }) && !place.moderation.isHushed(roomId, memberId) && !place.moderation.isServerDeafened(roomId, memberId) && !place.moderation.pausedIn(roomId, memberId)
  /** Whether someone's screen and camera may go out there: « Partager l'écran » ticked for them in its « Accès ». */
  const streamsIn = (roomId: string, memberId: string): boolean => {
    const room = store.channel(roomId)
    return !!room && place.rights.mayStream(memberId, room)
  }
  /**
   * R3, after any change of rights (a box, who comes in, a role given or taken, a mod named or not, a key taken back):
   * whoever is in a call where they no longer see or speak leaves it, and what the others may send out follows, on
   * the media server too.
   */
  const recheck = (scope?: { channelId?: string; memberIds?: ReadonlySet<string> }): void => {
    for (const [mid, seat] of [...voices.entries()]) {
      if (scope?.channelId && seat.channel !== scope.channelId) continue
      if (scope?.memberIds && !scope.memberIds.has(mid)) continue
      const room = store.channel(seat.channel)
      if (!room) continue
      if (!place.rights.mayIn(mid, room.id) || !place.rights.maySpeak(mid, room)) {
        for (const s of sockets.get(mid) ?? []) tell(s, { t: 'room_kicked', channel: room.id })
        leave(mid, true)
        continue
      }
      const streams = place.rights.mayStream(mid, room)
      media.speak(room.id, mid, speaksIn(room.id, mid), streams)
      if (!streams && (seat.screen || seat.cam)) {
        const { screen: _s, layers: _l, cam: _c, ...rest } = seat
        voices.set(mid, rest)
        const ws=holders.get(mid)
        try { given.onMetricSeat?.(store.accountOfMember(mid) ?? null,mid,seat.channel,ws?.data.sid ?? null,ws?.data.metricUA ?? '',false,false) } catch { /* telemetry */ }
        place.members.announce(mid)
      }
    }
  }
  /** A room's live topic, status, and voice timer clear once everyone has left so yesterday's session never lingers. */
  const clearIfEmpty = (channelId: string): boolean => {
    for (const [, voice] of voices) if (voice.channel === channelId) return false
    const activeWatch = watchSessions.get(channelId)
    if (activeWatch && !activeWatch.live && activeWatch.playing) {
      const now = Date.now()
      activeWatch.atMs = watchPositionMs(activeWatch, now)
      activeWatch.playing = false
      activeWatch.updatedAt = now
      place.watch.broadcastWatch(channelId)
    }
    let changed = false
    try {
      const ch = store.channel(channelId)
      if (ch?.kind === 'voice' && ch.topic) {
        store.setTopic(channelId, '')
        changed = true
      }
      if (voiceStartedAt.delete(channelId)) changed = true
      media.release?.(channelId)
      place.mls.clearRoom(channelId)
      if (changed) place.rooms.broadcastChannels()
      place.rooms.expireIfEmpty(channelId)
    } catch { /* server stopped */ }
    return changed
  }
  const scheduleGraceLeave = (id: string, channelId: string, delayMs: number, restart = false): void => {
    const timer = setTimeout(() => {
      pendingLeave.delete(id)
      if (place.shutDown || holders.has(id) || voices.get(id)?.channel !== channelId) return
      seatLost(store.accountOfMember(id) ?? null)
      voices.delete(id)
      place.mls.seatLeft(channelId, id)
      place.watch.clearStreamPreview(channelId, id)
      lastVoiceActiveAt.delete(id)
      serverMuted.delete(id)
      place.members.announce(id)
      media.remove(channelId, id)
      clearIfEmpty(channelId)
    }, delayMs)
    timer.unref?.()
    pendingLeave.set(id, { channel: channelId, timer, ...(restart ? { restart: true } : {}) })
  }
  /**
   * Someone's place in a call ends. Told by them, they are out of the room at once. When their
   * connection just dropped, their seat stays visible and held in the room for the grace window:
   * a connection that comes back finds the call as it was, and if not, UI and media end together.
   */
  const leave = (id: string, now: boolean): void => {
    cancelLeave(id)
    const was = voices.get(id)
    holders.delete(id)
    if (!was) return
    if (now) {
      voices.delete(id)
      place.mls.seatLeft(was.channel, id)
      place.watch.clearStreamPreview(was.channel, id)
      lastVoiceActiveAt.delete(id)
      serverMuted.delete(id)
      place.members.announce(id)
      media.remove(was.channel, id)
      clearIfEmpty(was.channel)
    } else {
      // Hand off committer role if the dropped seat was the active MLS committer so pending joiners never stall.
      place.mls.seatSuspended(was.channel, id)
      scheduleGraceLeave(id, was.channel, VOICE_GRACE_MS)
      place.members.announce(id)
    }
  }
  /** Persist occupied voice seats and room timers right before a graceful server restart. */
  const saveSnapshot = (gone: boolean): void => {
    try {
      if (gone || voices.size === 0 || RESTART_GRACE_MS <= 0) {
        if (store.setting(VOICE_RESTART_SNAPSHOT_KEY)) store.setSetting(VOICE_RESTART_SNAPSHOT_KEY, '')
        return
      }
      // Skip unreturned seats still held from a prior restart so rapid consecutive restarts never extend ghosts.
      const seats = [...voices.entries()]
        .filter(([id]) => !pendingLeave.get(id)?.restart)
        .slice(0, VOICE_RESTART_MAX_SEATS)
        .map(([id, state]) => ({ id, state }))
      if (seats.length === 0) {
        if (store.setting(VOICE_RESTART_SNAPSHOT_KEY)) store.setSetting(VOICE_RESTART_SNAPSHOT_KEY, '')
        return
      }
      const occupied = new Set(seats.map((s) => s.state.channel))
      const payload = JSON.stringify({
        at: clockNow(),
        seats,
        startedAt: [...voiceStartedAt.entries()].filter(([ch]) => occupied.has(ch)),
        hushed: [...hushed],
        serverDeafened: [...serverDeafened],
        mls: place.mls.saved(),
      })
      store.setSetting(VOICE_RESTART_SNAPSHOT_KEY, payload)
    } catch { /* closing */ }
  }
  /** Restore voice seats and room timers saved right before a recent graceful restart so reconnects stay silent and never reset timers. */
  const restore = (): number => {
    const raw = store.setting(VOICE_RESTART_SNAPSHOT_KEY)
    if (!raw) return 0
    store.setSetting(VOICE_RESTART_SNAPSHOT_KEY, '')
    if (RESTART_GRACE_MS <= 0) return 0
    try {
      const parsed = JSON.parse(raw) as {
        at?: unknown
        seats?: { id?: unknown; state?: unknown }[]
        startedAt?: [unknown, unknown][]
        hushed?: unknown[]
        serverDeafened?: unknown[]
        mls?: unknown
      }
      const now = clockNow()
      const elapsed = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? Math.max(0, now - parsed.at) : Infinity
      const remaining = RESTART_GRACE_MS - elapsed
      if (remaining <= 0 || !Array.isArray(parsed.seats)) return 0
      const validVoiceKey = (entry: unknown): string | null => {
        if (typeof entry !== 'string') return null
        const sep = entry.indexOf('\n')
        if (sep <= 0 || sep >= entry.length - 1) return null
        const ch = store.channel(entry.slice(0, sep))
        const member = store.member(entry.slice(sep + 1))
        return ch?.kind === 'voice' && member && !member.banned && !member.left ? entry : null
      }
      if (Array.isArray(parsed.hushed)) {
        for (const entry of parsed.hushed) {
          const valid = validVoiceKey(entry)
          if (valid) hushed.add(valid)
        }
      }
      if (Array.isArray(parsed.serverDeafened)) {
        for (const entry of parsed.serverDeafened) {
          const valid = validVoiceKey(entry)
          if (valid) serverDeafened.add(valid)
        }
      }
      let restored = 0
      const occupied = new Set<string>()
      for (const entry of parsed.seats.slice(0, VOICE_RESTART_MAX_SEATS)) {
        const id = typeof entry?.id === 'string' ? entry.id : ''
        const next = cleanRestoredVoice(entry?.state)
        if (!id || !next) continue
        const member = store.member(id)
        const room = store.channel(next.channel)
        if (!member || member.banned || member.left || room?.kind !== 'voice') continue
        if (!place.rights.mayIn(id, next.channel) || !place.rights.maySpeak(id, room)) continue
        if ((next.screen || next.cam) && !place.rights.mayStream(id, room)) {
          delete next.screen
          delete next.layers
          delete next.cam
        }
        const srvDeaf = place.moderation.isServerDeafened(next.channel, id)
        if (!speaksIn(next.channel, id)) next.muted = true
        if (srvDeaf) {
          next.deafened = true
          next.serverDeafened = true
        } else {
          delete next.serverDeafened
        }
        voices.set(id, next)
        lastVoiceActiveAt.set(id, now)
        occupied.add(next.channel)
        place.mls.seatRestored(next.channel, id)
        scheduleGraceLeave(id, next.channel, remaining, true)
        restored += 1
      }
      place.mls.restoreGroups(parsed.mls)
      if (Array.isArray(parsed.startedAt)) {
        for (const pair of parsed.startedAt) {
          if (!Array.isArray(pair) || pair.length < 2) continue
          const [chId, ts] = pair
          if (typeof chId === 'string' && occupied.has(chId) && typeof ts === 'number' && Number.isFinite(ts) && ts > 0 && ts <= now + 5_000) {
            voiceStartedAt.set(chId, ts)
          }
        }
      }
      for (const chId of occupied) {
        if (!voiceStartedAt.has(chId)) voiceStartedAt.set(chId, now)
      }
      return restored
    } catch {
      return 0
    }
  }
  /** Out now, from every device, and out of the call they were in. */
  const putOut = (id: string, reason: Refusal): void => {
    const there = sockets.get(id)
    sockets.delete(id)
    leave(id, true)
    for (const socket of there ?? []) {
      uploads.delete(socket.data.upload)
      refuse(socket, reason)
    }
  }

  return { clockNow, cancelLeave, afkChannelId, afkTimeoutSecs, isAfk, checkAfk, speaksIn, streamsIn, recheck, clearIfEmpty, leave, saveSnapshot, restore, putOut, afkTimer }
}
