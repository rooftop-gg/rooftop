import { seatLost } from '../host/cut-watch'
import { createHash } from 'node:crypto'
import type { ServerWebSocket } from 'bun'
import { isGroupId, SUPPORT_BOT_ID, type HomeClient, type InCall } from '../../shared/home'
import { VOICE_MLS_SUITE } from '../../shared/mls'
import { cleanLayers } from '../../shared/screen-quality'
import { openMlsDeliveryService } from '../calls/mls-ds'
import { wordsFor } from '../services/push'
import { CALL_SNAPSHOT_KEY, pair } from './keys'
import type { CallMeta, Home, HomeSession } from './types'

/** Restored DM/group call seats after a graceful server restart stay held this long for silent reconnects. */
const CALL_RESTART_GRACE_MS = 30_000

const cleanRestoredInCall = (account: string, raw: unknown): InCall | null => {
  if (!raw || typeof raw !== 'object') return null
  const state = raw as Record<string, unknown>
  return {
    id: account,
    muted: !!state.muted,
    deafened: !!state.deafened,
    ...(state.listen ? { listen: true } : {}),
    ...(state.cam ? { cam: true } : {}),
    ...(state.screen ? { screen: true, ...layersOf(state.layers) } : {}),
    ...(state.noClips ? { noClips: true as const } : {}),
    ...(state.recording ? { recording: true as const } : {}),
  }
}

/** The layers a screen goes out in, written again by the server or left out. */
const layersOf = (raw: unknown): { layers?: string } => { const layers = cleanLayers(raw); return layers ? { layers } : {} }

/** A call rings this long, then the one who called waits alone. */
const RING_FOR = 45_000
/** After a restart, for everyone to be back before a ring that ran out meanwhile ends. */
const RING_END = 4000

/** Minimum interval between manual re-rings in an active DM/group call. */
const RING_COOLDOWN = 15_000

/** A call holds as many as a room's do. */
const CALL_MAX = 25

/** Calls between friends and in groups: ringing, sitting, leaving, and the line a call leaves. */
export const openCalls = (home: Home) => {
  const { db, calls, callMeta, ringing, tell, tellAll } = home
  const { onVoiceEntered, onSeat, onStream, rating, onTelemetry, media } = home.given

  const reRungAt = new Map<string, number>()
  /** A call's own key: the group's id, or the two accounts. */
  const callKey = (me: string, other: string): string => (isGroupId(other) ? other : pair(me, other).join('|'))
  const peopleOfCall = (key: string): string[] => (isGroupId(key) ? home.groups.membersOf(key) : key.split('|'))
  const knownAs = (key: string, viewer: string): string => (isGroupId(key) ? key : key.split('|').find((one) => one !== viewer) ?? key)
  const roomOfCall = (key: string): string => `call:${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
  const mls = openMlsDeliveryService({
    send(key, account, op) {
      const ws = calls.get(key)?.get(account)?.ws
      if (ws && ws.readyState === WebSocket.OPEN) {
        tell(ws, { t: 'mls', with: knownAs(key, account), ...op })
      }
    },
    expectedRoomName: (key) => (media?.roomName ? media.roomName(roomOfCall(key)) : roomOfCall(key)),
  })
  const callOf = (key: string): InCall[] => [...(calls.get(key)?.values() ?? [])].map((seat) => seat.state)
  const hasStreamer = (key: string): boolean => {
    const seats = calls.get(key)
    if (!seats) return false
    for (const seat of seats.values()) if (seat.state.screen === true) return true
    return false
  }
  const callStartedAt = (key: string): number | undefined => {
    const meta = callMeta.get(key)
    return meta ? (meta.answeredAt ?? meta.startedAt) : undefined
  }
  const callChanged = (key: string): void => {
    const people = callOf(key)
    const startedAt = people.length ? callStartedAt(key) : undefined
    for (const one of peopleOfCall(key)) tellAll(one, { t: 'call', with: knownAs(key, one), people, ...(startedAt ? { startedAt } : {}) })
  }
  const broadcastCallNote = (meta: CallMeta): void => {
    const raw = db.query('SELECT id, author, text, files, at, kind, sound, reply, edited, persona, silent, forwarded, file_meta, call_duration, call_missed FROM notes WHERE id = ?').get(meta.noteId) as Parameters<typeof home.notes.noteOf>[0] | null
    if (!raw) return
    const note = home.notes.noteOf(raw, home.notes.reactionsOf([raw.id]).get(raw.id))
    home.rights.tellIn(meta.caller, meta.other, (known) => ({ t: 'edited', with: known, note }))
  }
  const finalizeCallNote = (key: string): void => {
    const meta = callMeta.get(key)
    if (!meta || meta.finalized) return
    meta.finalized = true
    if (meta.answered) {
      const durSec = Math.max(1, Math.round((Date.now() - (meta.answeredAt ?? meta.startedAt)) / 1000))
      db.query('UPDATE notes SET call_duration = ?, call_missed = NULL WHERE id = ?').run(durSec, meta.noteId)
    } else {
      db.query('UPDATE notes SET call_missed = 1, call_duration = NULL WHERE id = ?').run(meta.noteId)
    }
    broadcastCallNote(meta)
  }
  function stopRinging(key: string, only?: string): void {
    const rings = ringing.get(key)
    if (!rings) return
    for (const one of only ? [only] : [...rings.to]) { if (rings.to.delete(one)) tellAll(one, { t: 'unring', with: knownAs(key, one) }) }
    if (only && rings.to.size) return
    clearTimeout(rings.timer)
    ringing.delete(key)
    // Nobody rung any more: the one who called hears it stop.
    tellAll(rings.from, { t: 'unring', with: knownAs(key, rings.from) })
    const meta = callMeta.get(key)
    if (meta && !meta.answered) finalizeCallNote(key)
  }
  function ring(key: string, from: string, to: string[]): void {
    // Respect Do Not Disturb ('busy'): never send WS ring alerts or call push notifications to busy recipients.
    const rung = to.filter((one) => !home.friends.blocked(one, from) && home.presence.effectiveStatus(one) !== 'busy')
    if (!rung.length) return
    const prev = ringing.get(key)
    if (prev) clearTimeout(prev.timer)
    // Whoever was ringing and is not rung again still hears it end.
    ringing.set(key, { from, to: new Set([...(prev?.to ?? []), ...rung]), until: Date.now() + RING_FOR, timer: setTimeout(() => stopRinging(key), RING_FOR) })
    const conv = knownAs(key, from)
    const callerRow = home.people.row(from)
    const callerName = home.people.shownName(from)
    for (const one of rung) {
      tellAll(one, { t: 'ring', with: knownAs(key, one), from })
      home.push.reach(
        one,
        `call:${knownAs(key, one)}`,
        home.say.titleOf(from, conv, one),
        (device) => `${isGroupId(conv) ? `${callerName} ` : ''}${wordsFor(device.lang).calls}`,
        true,
        0,
        undefined,
        { senderId: from, senderName: callerName, ...(callerRow?.avatar ? { avatar: callerRow.avatar } : {}) },
      )
    }
  }
  function reRing(ws: ServerWebSocket<HomeSession>, me: string, other: string, target?: string): void {
    if (other === SUPPORT_BOT_ID) return tell(ws, { t: 'error', code: 'bad' })
    const key = callKey(me, other)
    const seats = calls.get(key)
    if (!seats?.has(me)) return tell(ws, { t: 'error', code: 'bad' })
    const reached = home.rights.othersIn(me, other)
    if (!reached) return tell(ws, { t: 'error', code: 'friends' })
    const now = Date.now()
    const cdKey = `${key}:${me}`
    if (now - (reRungAt.get(cdKey) ?? 0) < RING_COOLDOWN) return tell(ws, { t: 'error', code: 'slow' })
    const targets = reached.filter((one) => !seats.has(one) && !home.friends.blocked(one, me) && home.presence.effectiveStatus(one) !== 'busy' && (!target || one === target))
    if (!targets.length) return
    reRungAt.set(cdKey, now)
    if (reRungAt.size > 5000) for (const [k, at] of reRungAt) if (now - at >= RING_COOLDOWN) reRungAt.delete(k)
    ring(key, me, targets)
  }
  /** Out of a call: its room lets go of the device, and a call nobody is in is over. */
  function unseat(key: string, account: string): void {
    const seats = calls.get(key)
    const seat = seats?.get(account)
    if (!seats || !seat) return
    clearTimeout(seat.left)
    seats.delete(account)
    mls.seatLeft(key, account)
    onStream?.(roomOfCall(key), hasStreamer(key))
    onSeat?.(account, roomOfCall(key), false)
    media?.remove(roomOfCall(key), account)
    stopRinging(key, account)
    if (!seats.size) {
      calls.delete(key)
      mls.clearRoom(key)
      stopRinging(key)
      finalizeCallNote(key)
      // Final status only when the room empties. A missed ring may still be answered.
      const lastCall=callMeta.get(key)
      if(lastCall&&!isGroupId(key))try {
        const duration=lastCall.answered?Math.max(1,Math.round((Date.now()-(lastCall.answeredAt??lastCall.startedAt))/1000)):0
        home.given.onCallEndMetric?.(lastCall.caller,Number(lastCall.noteId),duration)
      } catch { /* analytics cannot interrupt cleanup */ }
      callMeta.delete(key)
      media?.close(roomOfCall(key))
    } else if (ringing.get(key)?.from === account && ![...seats.keys()].some((one) => one !== account)) stopRinging(key)
    callChanged(key)
  }
  const seatOf = (account: string): string | null => { for (const [key, seats] of calls) if (seats.has(account)) return key; return null }
  function leaveCallOf(account: string, other: string): void { const key = callKey(account, other); if (calls.get(key)?.has(account)) unseat(key, account) }
  function sit(ws: ServerWebSocket<HomeSession>, me: string, message: Extract<HomeClient, { t: 'voice' }>): void {
    if (typeof message.with !== 'string') {
      const key = seatOf(me)
      const seat = key ? calls.get(key)?.get(me) : undefined
      if (!key || !seat || (seat.ws !== ws && seat.ws !== null)) return
      unseat(key, me)
      // Out of the call by their own hand: maybe the moment to ask how it went.
      const ask = rating?.voiceLeft(me)
      if (ask) tell(ws, { t: 'rate_ask', ask, ctx: 'voice' })
      return
    }
    const other = message.with
    if (other === SUPPORT_BOT_ID) return tell(ws, { t: 'error', code: 'bad' })
    if (!media?.on) return tell(ws, { t: 'error', code: 'no_media' })
    const reached = home.rights.othersIn(me, other)
    if (!reached) return tell(ws, { t: 'error', code: 'friends' })
    const key = callKey(me, other)
    // Saying again where one is never takes the call back from another device of theirs that holds it now.
    // The same device back on a new connection carries the same session, and keeps its call.
    const holding = calls.get(key)?.get(me)?.ws
    if (message.resume && holding && holding !== ws && holding.data.sid !== ws.data.sid && holding.readyState === WebSocket.OPEN) return tell(ws, { t: 'moved', with: other })
    // One call at a time: walking into this one leaves the other.
    const before = seatOf(me)
    if (before && before !== key) unseat(before, me)
    let seats = calls.get(key)
    const starting = !seats?.size
    if (!seats) calls.set(key, seats = new Map())
    const mine = seats.get(me)
    if (!mine && seats.size >= CALL_MAX) return tell(ws, { t: 'error', code: 'full' })
    if (mine?.ws && mine.ws !== ws) tell(mine.ws, { t: 'moved', with: other })
    clearTimeout(mine?.left)
    const state: InCall = { id: me, muted: !!message.muted, deafened: !!message.deafened, ...(message.listen ? { listen: true } : {}), ...(message.cam ? { cam: true } : {}), ...(message.screen ? { screen: true, ...layersOf(message.layers) } : {}), ...(message.noClips ? { noClips: true as const } : {}), ...(message.recording ? { recording: true as const } : {}) }
    home.people.touch(me)
    seats.set(me, { ws, state })
    try { home.given.onMetricSeat?.(me, roomOfCall(key), ws.data.metricPlatform ?? 'unknown', !!state.screen, ws.data.device?.version, !!state.cam, isGroupId(key)?'multi':'duo') } catch { /* telemetry must not block calls */ }
    if (!mine) onSeat?.(me, roomOfCall(key), true)
    onStream?.(roomOfCall(key), hasStreamer(key))
    if (mine?.ws !== ws || before !== key) {
      onVoiceEntered?.(me)
    }
    if (mine?.ws !== ws || message.resume) {
      mls.seatEntered(key, me, !!message.resume, /^Rooftop(?:Android|IOS)\//.test(ws.data.ua ?? ''))
    }
    if (mine?.ws !== ws) {
      const pass = media.pass({ id: me, name: home.people.shownName(me) }, roomOfCall(key), true, true, undefined, { country: ws.data.country, fresh: starting })
      if (pass) tell(ws, { t: 'media', with: other, ...pass, e2eeSuite: VOICE_MLS_SUITE })
    }
    if (starting) {
      // Written in the conversation: who called, and when.
      const callNote = home.say.post(me, other, { text: '📞', kind: 'call' })
      const startedAt=Date.now()
      callMeta.set(key, { noteId: callNote.id, caller: me, other, startedAt, answeredAt: null, answered: false, finalized: false })
      if(!isGroupId(key))try {
        home.given.onCallStartMetric?.(me,other,Number(callNote.id),ws.data.metricPlatform??'unknown',startedAt)
      } catch { /* analytics cannot interrupt a call */ }
      onTelemetry?.('feat_dm_call', 'dm')
      ring(key, me, reached)
    } else {
      const meta = callMeta.get(key)
      if (meta && me !== meta.caller && !meta.answered) {
        meta.answered = true
        meta.answeredAt = Date.now()
        if (meta.finalized) {
          meta.finalized = false
          db.query('UPDATE notes SET call_missed = NULL WHERE id = ?').run(meta.noteId)
          broadcastCallNote(meta)
        }
      }
      stopRinging(key, me)
    }
    callChanged(key)
  }

  /** Persist active DM/group calls and their timers right before a graceful server restart. */
  const saveSnapshot = (): void => {
    if (calls.size === 0) {
      db.query('DELETE FROM home_meta WHERE key = ?').run(CALL_SNAPSHOT_KEY)
      return
    }
    const entries = [...calls.entries()].map(([key, seats]) => ({
      key,
      meta: callMeta.get(key) ?? null,
      seats: [...seats.entries()].map(([account, seat]) => ({ account, state: seat.state })),
    }))
    db.query('INSERT OR REPLACE INTO home_meta (key, value) VALUES (?, ?)').run(
      CALL_SNAPSHOT_KEY,
      JSON.stringify({ at: Date.now(), calls: entries, rings: [...ringing].map(([key, { from, to, until }]) => ({ key, from, to: [...to], until })), mls: mls.saved() }),
    )
  }
  /** Restore active DM/group calls saved right before a recent graceful restart so reconnects never re-ring or reset timers. */
  const restore = (): number => {
    const snap = db.query('SELECT value FROM home_meta WHERE key = ?').get(CALL_SNAPSHOT_KEY) as { value: string } | null
    if (!snap?.value) return 0
    db.query('DELETE FROM home_meta WHERE key = ?').run(CALL_SNAPSHOT_KEY)
    try {
      const parsed = JSON.parse(snap.value) as {
        at?: unknown
        calls?: {
          key?: unknown
          meta?: Partial<CallMeta> | null
          seats?: { account?: unknown; state?: unknown }[]
        }[]
        rings?: { key?: unknown; from?: unknown; to?: unknown; until?: unknown }[]
        mls?: unknown
      }
      const now = Date.now()
      const elapsed = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? Math.max(0, now - parsed.at) : Infinity
      const remaining = CALL_RESTART_GRACE_MS - elapsed
      if (remaining <= 0 || !Array.isArray(parsed.calls)) return 0
      let restored = 0
      for (const entry of parsed.calls) {
        const key = typeof entry?.key === 'string' ? entry.key : ''
        if (!key || !Array.isArray(entry.seats) || entry.seats.length === 0) continue
        let validMembers: Set<string>
        if (isGroupId(key)) {
          validMembers = new Set(home.groups.membersOf(key))
        } else {
          const parts = key.split('|').filter(Boolean)
          if (parts.length !== 2 || !home.rights.othersIn(parts[0]!, parts[1]!)) continue
          validMembers = new Set(parts)
        }
        if (validMembers.size === 0) continue
        const restoredSeats = new Map<string, { ws: ServerWebSocket<HomeSession> | null; state: InCall; left?: ReturnType<typeof setTimeout> }>()
        for (const one of entry.seats.slice(0, CALL_MAX)) {
          const account = typeof one?.account === 'string' ? one.account : ''
          if (!account || !validMembers.has(account) || !home.people.row(account) || home.given.barred?.(account)) continue
          const state = cleanRestoredInCall(account, one.state)
          if (!state) continue
          const left = setTimeout(() => { seatLost(account); unseat(key, account) }, remaining)
          left.unref?.()
          restoredSeats.set(account, { ws: null, state, left })
        }
        if (restoredSeats.size === 0) continue
        calls.set(key, restoredSeats)
        const m = entry.meta
        if (
          m
          && typeof m.noteId === 'number' && Number.isFinite(m.noteId)
          && db.query('SELECT 1 FROM notes WHERE id = ?').get(m.noteId)
          && typeof m.caller === 'string' && typeof m.other === 'string'
          && typeof m.startedAt === 'number' && Number.isFinite(m.startedAt) && m.startedAt > 0 && m.startedAt <= now + 5_000
        ) {
          callMeta.set(key, {
            noteId: m.noteId,
            caller: m.caller,
            other: m.other,
            startedAt: m.startedAt,
            answeredAt: typeof m.answeredAt === 'number' && Number.isFinite(m.answeredAt) && m.answeredAt > 0 && m.answeredAt <= now + 5_000 ? m.answeredAt : null,
            answered: !!m.answered,
            finalized: !!m.finalized,
          })
        }
        for (const account of restoredSeats.keys()) {
          mls.seatRestored(key, account)
          onSeat?.(account, roomOfCall(key), true)
          restored += 1
        }
        onStream?.(roomOfCall(key), hasStreamer(key))
      }
      // Who was being rung still is, for what was left of it: long enough at least to be told it ended.
      for (const rung of Array.isArray(parsed.rings) ? parsed.rings : []) {
        const key = typeof rung?.key === 'string' ? rung.key : ''
        const [from, left] = [String(rung?.from ?? ''), Math.min(RING_FOR, Math.max(RING_END, Number(rung?.until) - now))]
        const members = isGroupId(key) ? home.groups.membersOf(key) : key.split('|')
        const to = Array.isArray(rung?.to) ? rung.to.filter((one): one is string => typeof one === 'string' && members.includes(one) && !calls.get(key)?.has(one)) : []
        if (!calls.get(key)?.has(from) || !to.length || !(left > 0)) continue
        const timer = setTimeout(() => stopRinging(key), left)
        timer.unref?.()
        ringing.set(key, { from, to: new Set(to), until: now + left, timer })
      }
      mls.restoreGroups(parsed.mls)
      return restored
    } catch {
      return 0
    }
  }

  function suspendSeat(key: string, account: string): void {
    mls.seatSuspended(key, account)
  }

  function handleMls(ws: ServerWebSocket<HomeSession>, me: string, message: Extract<HomeClient, { t: 'mls' }>): void {
    const other = typeof message.with === 'string' ? message.with : ''
    if (!other || other === SUPPORT_BOT_ID) return tell(ws, { t: 'error', code: 'bad' })
    const key = callKey(me, other)
    if (calls.get(key)?.get(me)?.ws !== ws) return tell(ws, { t: 'error', code: 'bad' })
    const { t: _t, with: _w, ...op } = message
    if (!mls.handle(key, me, op)) tell(ws, { t: 'error', code: 'bad' })
  }

  return { callKey, peopleOfCall, knownAs, roomOfCall, callOf, callStartedAt, stopRinging, reRing, unseat, seatOf, leaveCallOf, sit, saveSnapshot, restore, suspendSeat, handleMls }
}

/** And what the rest of the server asks of it. */
export const callsOf = (home: Home) => {
  const { calls, tell } = home

  return {
    /** Whether an account is currently seated in the call mapped to a given LiveKit room name. */
    inCallRoom(roomName: string, account: string): boolean {
      const key = home.call.seatOf(account)
      return !!key && home.call.roomOfCall(key) === roomName
    },
    /** This account entered a voice room on a server place: end any active DM/group call seat immediately. */
    evictCall(account: string): void {
      const key = home.call.seatOf(account)
      if (!key) return
      const seat = calls.get(key)?.get(account)
      if (seat?.ws) tell(seat.ws, { t: 'moved', with: home.call.knownAs(key, account) })
      home.call.unseat(key, account)
    },
  }
}
