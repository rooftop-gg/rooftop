import { useRoleRooms } from './store/role-rooms'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ServerWebSocket } from 'bun'
import {
  WATCH_QUEUE_MAX, watchPositionMs,
  type ErrorCode, type RadioState, type Refusal, type ServerMessage, type VoiceState, type WatchState,
} from '../../shared/protocol'
import { openMlsDeliveryService } from '../calls/mls-ds'
import { Seats } from '../counts/usage'
import type { Given, Session } from './types'

const WATCH_PERSIST_KEY = 'watch_sessions_v1'
const RADIO_PERSIST_KEY = 'radio_sessions_v1'
const WATCH_RESTORE_MAX_AGE_MS = 6 * 3600_000
const WATCH_DEPLOY_GRACE_MS = 120_000
const LIVE_RESTORE_MAX_AGE_MS = 24 * 3600_000

interface PersistedWatchEntry {
  state: WatchState
  touchedAt: number
}

function loadPersistedWatchSessions(
  raw: string | null,
  voiceChannelIds: ReadonlySet<string>,
  now = Date.now(),
): { sessions: Map<string, WatchState>; touchedAt: Map<string, number> } {
  const sessions = new Map<string, WatchState>()
  const touchedAt = new Map<string, number>()
  if (!raw) return { sessions, touchedAt }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { sessions, touchedAt }
    const wrapper = parsed as { savedAt?: unknown; sessions?: unknown }
    const hasWrapper = typeof wrapper.savedAt === 'number' && Number.isFinite(wrapper.savedAt) && wrapper.savedAt > 0
      && wrapper.sessions && typeof wrapper.sessions === 'object' && !Array.isArray(wrapper.sessions)
    const savedAt = hasWrapper ? Math.floor(wrapper.savedAt as number) : 0
    const entries = (hasWrapper ? wrapper.sessions : parsed) as Record<string, unknown>
    for (const [channelId, rawEntry] of Object.entries(entries)) {
      if (!voiceChannelIds.has(channelId) || !rawEntry || typeof rawEntry !== 'object') continue
      const wrapped = rawEntry as Partial<PersistedWatchEntry>
      const isWrappedEntry = Boolean(wrapped.state && typeof wrapped.state === 'object' && typeof wrapped.touchedAt === 'number')
      const w = (isWrappedEntry ? wrapped.state : rawEntry) as Partial<WatchState>
      if (typeof w.videoId !== 'string' || !w.videoId.trim()) continue
      if (typeof w.title !== 'string' || typeof w.by !== 'string') continue
      if (typeof w.playing !== 'boolean') continue
      if (typeof w.atMs !== 'number' || !Number.isFinite(w.atMs) || w.atMs < 0) continue
      if (typeof w.updatedAt !== 'number' || !Number.isFinite(w.updatedAt) || w.updatedAt <= 0) continue
      const sessionTouchedAt = isWrappedEntry && Number.isFinite(wrapped.touchedAt!) && wrapped.touchedAt! > 0
        ? Math.floor(wrapped.touchedAt!)
        : Math.floor(w.updatedAt)
      // Expiry is strictly per-session based on its last real op, never extended by shutdowns, heartbeats, or other rooms.
      const maxAge = w.live ? LIVE_RESTORE_MAX_AGE_MS : WATCH_RESTORE_MAX_AGE_MS
      if (now - sessionTouchedAt > maxAge) continue
      const queue = Array.isArray(w.queue)
        ? w.queue.filter((q): q is WatchState['queue'][number] => Boolean(q && typeof q === 'object' && typeof q.id === 'string' && typeof q.videoId === 'string' && typeof q.title === 'string' && typeof q.addedBy === 'string')).slice(0, WATCH_QUEUE_MAX)
        : []
      const refAt = savedAt > 0 ? savedAt : Math.floor(w.updatedAt)
      const downtimeMs = Math.max(0, now - refAt)
      const longOutagePause = !w.live && w.playing && downtimeMs > WATCH_DEPLOY_GRACE_MS
      const baseState = { playing: w.playing, atMs: Math.floor(w.atMs), updatedAt: Math.floor(w.updatedAt), ...(w.live ? { live: true } : {}) }
      const restoredAtMs = longOutagePause ? watchPositionMs(baseState, refAt) : Math.floor(w.atMs)
      sessions.set(channelId, {
        videoId: w.videoId,
        ...(w.provider === 'youtube' || w.provider === 'twitch' ? { provider: w.provider } : {}),
        ...(w.kind === 'live' || w.kind === 'vod' || w.kind === 'clip' ? { kind: w.kind } : {}),
        title: w.title,
        playing: longOutagePause ? false : w.playing,
        atMs: restoredAtMs,
        updatedAt: longOutagePause ? now : Math.floor(w.updatedAt),
        ...(w.live ? { live: true } : {}),
        by: w.by,
        ...(w.hostOnly ? { hostOnly: true } : {}),
        queue,
      })
      touchedAt.set(channelId, sessionTouchedAt)
    }
  } catch { /* ignore corrupt persisted snapshot */ }
  return { sessions, touchedAt }
}

interface PersistedRadioEntry {
  state: RadioState
  touchedAt: number
}

function loadPersistedRadioSessions(
  raw: string | null,
  voiceChannelIds: ReadonlySet<string>,
  now = Date.now(),
): { sessions: Map<string, RadioState>; touchedAt: Map<string, number> } {
  const sessions = new Map<string, RadioState>()
  const touchedAt = new Map<string, number>()
  if (!raw) return { sessions, touchedAt }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { sessions, touchedAt }
    for (const [channelId, rawEntry] of Object.entries(parsed as Record<string, unknown>)) {
      if (!voiceChannelIds.has(channelId) || !rawEntry || typeof rawEntry !== 'object') continue
      const wrapped = rawEntry as Partial<PersistedRadioEntry>
      const isWrapped = Boolean(wrapped.state && typeof wrapped.state === 'object' && typeof wrapped.touchedAt === 'number')
      const r = (isWrapped ? wrapped.state : rawEntry) as Partial<RadioState>
      if (typeof r.url !== 'string' || !r.url.startsWith('https://')) continue
      if (typeof r.title !== 'string' || typeof r.by !== 'string') continue
      if (typeof r.startedAt !== 'number' || !Number.isFinite(r.startedAt) || r.startedAt <= 0) continue
      const sessionTouchedAt = isWrapped && Number.isFinite(wrapped.touchedAt!) && wrapped.touchedAt! > 0
        ? Math.floor(wrapped.touchedAt!)
        : Math.floor(r.startedAt)
      if (now - sessionTouchedAt > LIVE_RESTORE_MAX_AGE_MS) continue
      sessions.set(channelId, {
        url: r.url,
        ...(typeof r.presetId === 'string' ? { presetId: r.presetId } : {}),
        title: r.title,
        ...(typeof r.genre === 'string' ? { genre: r.genre } : {}),
        by: r.by,
        ...(r.hostOnly ? { hostOnly: true } : {}),
        startedAt: Math.floor(r.startedAt),
      })
      touchedAt.set(channelId, sessionTouchedAt)
    }
  } catch { /* ignore corrupt persisted snapshot */ }
  return { sessions, touchedAt }
}

/** What a place holds while it is open, kept in memory alone: who is connected, who is in voice, what is on. And how it speaks to them. */
export const openState = (given: Given) => {
  const { store, media, file, password } = given
  if (store.setting('voice_text_separated_v1') !== '1') store.separateVoiceText(!!given.open)
  const roleRooms = useRoleRooms(store, given.slug, given.roleRooms)
  const dataDir = given.data
  const filesDir = join(dataDir, 'files')
  mkdirSync(filesDir, { recursive: true })
  const voiceChannelIds = new Set(store.channels().filter((c) => c.kind === 'voice').map((c) => c.id))
  /**
   * Who is connected, from how many places, and who is in which voice channel: live, never
   * stored. Someone may be here from several devices at once; their call is on one of them.
   */
  const sockets = new Map<string, Set<ServerWebSocket<Session>>>()
  const voices = new Seats<VoiceState>(
    (id, from, to) => given.onSeat?.(store.accountOfMember(id) ?? null, id, from, to),
    (channel) => {
      if (!given.onStream) return
      let hasStreamer = false
      for (const [, voice] of voices) {
        if (voice.channel === channel && voice.screen === true) {
          hasStreamer = true
          break
        }
      }
      given.onStream(channel, hasStreamer)
    },
  )
  const holders = new Map<string, ServerWebSocket<Session>>()
  const lastVoiceActiveAt = new Map<string, number>()
  const pendingLeave = new Map<string, { channel: string; timer: ReturnType<typeof setTimeout>; restart?: boolean }>()
  /** Who may post pictures right now: one token per connection. And how many each has posted lately. */
  const uploads = new Map<string, string>()
  /** Every connection here, at the door or in: a place that is deleted leaves nobody talking to a closed file. */
  const open = new Set<ServerWebSocket<Session>>()
  const tell = (ws: ServerWebSocket<Session>, message: ServerMessage): void => { ws.send(JSON.stringify(message)) }
  /**
   * To every connected member, one socket after the other: what someone is told keeps the order
   * it happened in. A call depends on it: « Ada is in the channel » must reach Ben before Ada's
   * first signal does, and a broadcast channel beside direct sends does not promise that.
   */
  const everyone = (message: ServerMessage): void => {
    const text = JSON.stringify(message)
    for (const theirs of sockets.values()) for (const socket of theirs) socket.send(text)
  }
  /**
   * Who a room's mod silenced, room by room: their mic stays off there, and no wizz nor sound, whatever their app
   * says, leaving and coming back included, until a mod lifts it (the server never takes « mic on » for an answer).
   */
  const hushed = new Set<string>()
  /**
   * Who a room's mod server-deafened, room by room: both mic and incoming voice audio stay off until a mod lifts it.
   */
  const serverDeafened = new Set<string>()
  /** Epoch ms when the current voice session started per occupied voice channel ID (cleared when room empties). */
  const voiceStartedAt = new Map<string, number>()
  /** Live synchronized Watch Together sessions keyed by voice channel ID (persisted across restarts). */
  const restoredWatch = loadPersistedWatchSessions(store.setting(WATCH_PERSIST_KEY), voiceChannelIds)
  const watchSessions = restoredWatch.sessions
  const watchTouchedAt = restoredWatch.touchedAt
  /** Recent auto-advance deduplication (guards simultaneous viewer `ended` events even on duplicate back-to-back videoIds). */
  const watchLastAutoNext = new Map<string, { videoId: string; at: number }>()
  /** Live background Radio / Ambiance streams keyed by voice channel ID (persisted across restarts). */
  const restoredRadio = loadPersistedRadioSessions(store.setting(RADIO_PERSIST_KEY), voiceChannelIds)
  const radioSessions = restoredRadio.sessions
  const radioTouchedAt = restoredRadio.touchedAt
  let lastWatchTouchPersistAt = Date.now()
  let lastRadioTouchPersistAt = Date.now()
  const persistWatchSessions = (opts?: { touchedChannelId?: string; snapshotNow?: boolean }): void => {
    try {
      const now = Date.now()
      if (opts?.touchedChannelId) {
        if (watchSessions.has(opts.touchedChannelId)) watchTouchedAt.set(opts.touchedChannelId, now)
        else watchTouchedAt.delete(opts.touchedChannelId)
      }
      const sessions: Record<string, PersistedWatchEntry> = {}
      for (const [channelId, w] of watchSessions) {
        const state = opts?.snapshotNow && !w.live && w.playing
          ? { ...w, atMs: watchPositionMs(w, now), updatedAt: now }
          : w
        sessions[channelId] = { state, touchedAt: watchTouchedAt.get(channelId) ?? w.updatedAt }
      }
      store.setSetting(WATCH_PERSIST_KEY, JSON.stringify({ savedAt: now, sessions }))
      lastWatchTouchPersistAt = now
    } catch { /* ignore if database is closing */ }
  }
  const persistRadioSessions = (opts?: { touchedChannelId?: string }): void => {
    try {
      const now = Date.now()
      if (opts?.touchedChannelId) {
        if (radioSessions.has(opts.touchedChannelId)) radioTouchedAt.set(opts.touchedChannelId, now)
        else radioTouchedAt.delete(opts.touchedChannelId)
      }
      const sessions: Record<string, PersistedRadioEntry> = {}
      for (const [channelId, r] of radioSessions) {
        sessions[channelId] = { state: r, touchedAt: radioTouchedAt.get(channelId) ?? r.startedAt }
      }
      store.setSetting(RADIO_PERSIST_KEY, JSON.stringify(sessions))
      lastRadioTouchPersistAt = now
    } catch { /* ignore if database is closing */ }
  }
  // Periodic liveness heartbeat + in-memory TTL sweep:
  // - Keeps `savedAt` fresh (<= 30s) while any non-live Watch session plays so a crash/SIGKILL keeps position intact.
  // - Refreshes & persists per-session `touchedAt` while a room has voice occupants (without mutating protocol timestamps).
  // - Pauses restored unoccupied playing sessions after the deploy grace window and evicts expired empty-room sessions.
  const startedAt = Date.now()
  const TOUCH_PERSIST_INTERVAL_MS = 5 * 60_000
  const isRoomOccupied = (channelId: string): boolean => {
    for (const [, v] of voices) if (v.channel === channelId) return true
    return false
  }
  const sweepPersistedMedia = (now = Date.now()): { watchChanged: string[]; radioChanged: string[] } => {
    const watchChanged: string[] = []
    const radioChanged: string[] = []
    let anyPlaying = false
    let anyOccupiedWatch = false
    let anyOccupiedRadio = false
    for (const [channelId, w] of [...watchSessions]) {
      const occupied = isRoomOccupied(channelId)
      if (occupied) {
        watchTouchedAt.set(channelId, now)
        anyOccupiedWatch = true
      } else {
        const touched = watchTouchedAt.get(channelId) ?? w.updatedAt
        const maxAge = w.live ? LIVE_RESTORE_MAX_AGE_MS : WATCH_RESTORE_MAX_AGE_MS
        if (now - touched > maxAge) {
          watchSessions.delete(channelId)
          watchTouchedAt.delete(channelId)
          watchLastAutoNext.delete(channelId)
          watchChanged.push(channelId)
          continue
        }
        if (!w.live && w.playing && now - Math.max(startedAt, w.updatedAt) > WATCH_DEPLOY_GRACE_MS) {
          w.atMs = watchPositionMs(w, now)
          w.playing = false
          w.updatedAt = now
          watchChanged.push(channelId)
        }
      }
      if (!w.live && w.playing) anyPlaying = true
    }
    for (const [channelId, r] of [...radioSessions]) {
      if (isRoomOccupied(channelId)) {
        radioTouchedAt.set(channelId, now)
        anyOccupiedRadio = true
      } else {
        const touched = radioTouchedAt.get(channelId) ?? r.startedAt
        if (now - touched > LIVE_RESTORE_MAX_AGE_MS) {
          radioSessions.delete(channelId)
          radioTouchedAt.delete(channelId)
          radioChanged.push(channelId)
        }
      }
    }
    if (watchChanged.length === 0 && (anyPlaying || (anyOccupiedWatch && now - lastWatchTouchPersistAt >= TOUCH_PERSIST_INTERVAL_MS))) {
      persistWatchSessions()
    }
    if (radioChanged.length === 0 && anyOccupiedRadio && now - lastRadioTouchPersistAt >= TOUCH_PERSIST_INTERVAL_MS) {
      persistRadioSessions()
    }
    return { watchChanged, radioChanged }
  }
  /** Members whose LiveKit mic track was muted server-side (mod mute, AFK, or voice muted: true). */
  const serverMuted = new Set<string>()
  const fail = (ws: ServerWebSocket<Session>, code: ErrorCode): void => tell(ws, { t: 'error', code })
  const refuse = (ws: ServerWebSocket<Session>, reason: Refusal): void => {
    tell(ws, { t: 'refused', reason })
    ws.close(4000, reason)
  }
  /**
   * Devices waiting at the door with a QR code on screen: who they are (their key, proven) and
   * the pass the code carries. A device already in that scans it and approves lets them into
   * its account. Never stored; a pass lasts two minutes and the device asks for another.
   */
  const waiting = new Map<string, { ws: ServerWebSocket<Session>; device: string; until: number }>()
  /**
   * Untrusted MLS Delivery Service enforcing total commit order for active voice rooms (zero keys held).
   * While a seat is temporarily offline in the voice grace window (`holders.get(memberId)` unset),
   * `voice.ts` hands off the committer via `seatSuspended`, and socket reattach calls `seatEntered`
   * (`state { reset: true }`) to force an authoritative re-key instead of replaying stale frames.
   */
  const mls = openMlsDeliveryService({
    send(channel, memberId, op) {
      const ws = holders.get(memberId)
      if (ws && ws.readyState === WebSocket.OPEN && voices.get(memberId)?.channel === channel) {
        tell(ws, { t: 'mls', channel, ...op })
      }
    },
    expectedRoomName: (channel) => (media.roomName ? media.roomName(channel) : channel),
  })
  return {
    given, store, roleRooms, media, file, password, filesDir, sockets, voices, holders, lastVoiceActiveAt, pendingLeave, uploads, open, waiting, hushed,
    serverDeafened, serverMuted, voiceStartedAt, watchSessions, watchLastAutoNext, radioSessions,
    persistWatchSessions, persistRadioSessions, sweepPersistedMedia, mls, tell, everyone, fail, refuse, shutDown: false,
  }
}
