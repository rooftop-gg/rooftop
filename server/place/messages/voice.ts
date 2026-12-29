import { VOICE_MLS_SUITE } from '../../../shared/mls'
import { CALL_MAX, mayTalk, type VoiceState } from '../../../shared/protocol'
import { stepIn } from '../../../shared/roles'
import { cleanLayers } from '../../../shared/screen-quality'
import { isStarter, ROOM_SOUND_EVERY, SOUND_NAME_MAX, type Played } from '../../../shared/soundbox'
import type { Handlers, Place } from '../types'

/** The layers a screen goes out in, written again by the server or left out. */
const layersOf = (raw: unknown): { layers?: string } => { const layers = cleanLayers(raw); return layers ? { layers } : {} }
const voiceFrom = (raw: unknown): VoiceState | null => {
  if (!raw || typeof raw !== 'object') return null
  const state = raw as Record<string, unknown>
  if (typeof state.channel !== 'string') return null
  return { channel: state.channel, muted: !!state.muted, deafened: !!state.deafened, ...(state.listen ? { listen: true } : {}), ...(state.cam ? { cam: true } : {}), ...(state.screen ? { screen: true, ...layersOf(state.layers) } : {}), ...(state.noClips ? { noClips: true as const } : {}), ...(state.recording ? { recording: true as const } : {}) }
}

/** Going into voice and what is done there: the seat, the microphone, the wizz and the sounds. */
export const voiceMessages = (place: Place) => {
  const { given, store, media, voices, holders, lastVoiceActiveAt, pendingLeave, serverMuted, voiceStartedAt, tell, fail } = place
  /** A wizz in a room's call: one every ten seconds from one person in one room, and more say nothing. */
  const WIZZ_EVERY = 10_000
  const wizzed = new Map<string, number>()
  /** A sound played to a room's call, written in its text: one every two seconds from one person in one room, the
   * network given a fifth of a second; more play but write nothing. */
  const sounded = new Map<string, number>()
  return {
    voice({ ws, id, me }, message) {
      const before = voices.get(id)
      // The call is on one device: this one, or it moves here.
      const mine = holders.get(id) === ws
      // Saying again where one is (back from a dropped connection, a mute) never takes the call back from another
      // device of theirs that holds it now: only walking in does, so two devices never pass it back and forth.
      // The same device back on a new connection is still that device, even before its old one is seen gone.
      const holder = holders.get(id)
      if (message.resume && message.state && holder && holder !== ws && holder.data.key !== ws.data.key && holder.readyState === WebSocket.OPEN) return tell(ws, { t: 'error', code: 'call_moved' })
      const next = voiceFrom(message.state)
      if (!next) {
        if (mine || (!holders.has(id) && pendingLeave.has(id))) {
          place.voice.leave(id, true)
          // Out of voice by their own hand: maybe the moment to ask how it went.
          const account = before ? store.accountOfMember(id) : null
          const ask = account ? given.rating?.voiceLeft(account) : null
          if (ask) tell(ws, { t: 'rate_ask', ask, ctx: 'voice' })
        }
        return
      }
      const targetRoom = store.channel(next.channel)
      if (targetRoom?.kind !== 'voice') return fail(ws, 'bad')
      if (!place.rights.mayIn(id, next.channel)) {
        if (mine || (!holders.has(id) && pendingLeave.has(id))) place.voice.leave(id, true)
        return fail(ws, place.rights.keptOut(id, next.channel))
      }
      if (!place.rights.maySpeak(id, targetRoom)) {
        if (mine || (!holders.has(id) && pendingLeave.has(id))) place.voice.leave(id, true)
        return fail(ws, 'forbidden')
      }
      // « Partager l'écran » unticked for them there: their screen and camera stay off, the call goes on.
      if ((next.screen || next.cam) && !place.rights.mayStream(id, targetRoom)) {
        delete next.screen
        delete next.layers
        delete next.cam
        tell(ws, { t: 'error', code: 'forbidden', channel: targetRoom.id })
      }
      // AFK: in it, heard by nobody.
      // Silenced, server-deafened, or paused there by a mod: the mic stays off, whatever the app asks.
      const srvDeaf = place.moderation.isServerDeafened(next.channel, id)
      const speaks = place.voice.speaksIn(next.channel, id)
      if (!speaks) next.muted = true
      if (srvDeaf) {
        next.deafened = true
        next.serverDeafened = true
      } else {
        delete next.serverDeafened
      }
      if (!media.on) return fail(ws, 'no_media')
      const entering = !mine || before?.channel !== next.channel
      // Walking back into a room where a mod cut one's mic or deafened them: told again, so the app holds it off.
      if (entering && place.moderation.isHushed(next.channel, id)) tell(ws, { t: 'room_muted', channel: next.channel })
      if (entering && srvDeaf) tell(ws, { t: 'room_deafened', channel: next.channel })
      let others = 0
      for (const [other, voice] of voices) if (other !== id && voice.channel === next.channel) others += 1
      const maxCall = given.callMax ?? CALL_MAX
      if (entering && others >= maxCall) {
        if (mine) place.voice.leave(id, true)
        return fail(ws, 'call_full')
      }
      const earlier = holders.get(id)
      if (earlier && earlier !== ws) tell(earlier, { t: 'error', code: 'call_moved' })
      if (before && before.channel !== next.channel) { place.mls.seatLeft(before.channel, id); place.watch.clearStreamPreview(before.channel, id); media.remove(before.channel, id); serverMuted.delete(id) }
      if (!next.screen) place.watch.clearStreamPreview(next.channel, id)
      place.voice.cancelLeave(id)
      const now = place.voice.clockNow()
      const startedNewVoiceSession = !voiceStartedAt.has(next.channel) || (others === 0 && before?.channel !== next.channel)
      if (startedNewVoiceSession) voiceStartedAt.set(next.channel, now)
      try { given.onMetricSeat?.(store.accountOfMember(id) ?? null, id, next.channel, ws.data.sid, ws.data.metricUA ?? '', !!next.screen, !!next.cam) } catch { /* telemetry must not block calls */ }
      voices.set(id, next)
      holders.set(id, ws)
      if (
        entering
        || (before && before.muted && !next.muted)
        || (before && before.deafened && !next.deafened)
        || next.screen
        || next.cam
        || !lastVoiceActiveAt.has(id)
      ) {
        lastVoiceActiveAt.set(id, now)
      }
      place.rooms.keepAlive(next.channel)
      let broadcastDone = false
      if (before && before.channel !== next.channel) {
        broadcastDone = place.voice.clearIfEmpty(before.channel)
      }
      if (startedNewVoiceSession && !broadcastDone) {
        place.rooms.broadcastChannels()
      }
      if (entering) {
        place.rooms.recordRoomVisit(next.channel, id)
        if (!(message.resume && before?.channel === next.channel)) {
          given.onTelemetry?.('feat_voice_join', 'room')
        }
        const account = store.accountOfMember(id)
        if (account) given.onVoiceEntered?.(account)
      }
      if (entering && others > 0) given.reached?.('call')
      // Re-sync MLS Delivery Service on fresh entry, socket reattach, OR explicit `resume`
      // (so a resuming client always receives its MLS `state` reply instead of timing out with `mls_back_unanswered`).
      const reattached = !entering && earlier !== ws
      if (entering || reattached || message.resume) {
        place.mls.seatEntered(next.channel, id, !!message.resume, ws.data.phone)
      }
      if (entering) {
        const pass = media.pass(
          { id, name: me.name },
          next.channel,
          speaks,
          place.voice.streamsIn(next.channel, id),
          undefined,
          { country: ws.data.country, fresh: startedNewVoiceSession },
        )
        if (pass) tell(ws, { t: 'media', channel: next.channel, ...pass, e2eeSuite: VOICE_MLS_SUITE })
      }
      // Keep LiveKit SFU track mute aligned on AFK rooms and when lifting a prior server-side mute.
      if (!speaks) {
        serverMuted.add(id)
        media.muteAudio(next.channel, id, true)
      } else if (!next.muted && !next.deafened && serverMuted.delete(id)) {
        media.muteAudio(next.channel, id, false)
      }
      place.members.announce(id)
    },
    voice_activity({ id }) {
      if (voices.has(id)) lastVoiceActiveAt.set(id, place.voice.clockNow())
    },
    media({ ws, id, me }) {
      const mine = holders.get(id) === ws ? voices.get(id) : undefined
      const pass = mine
        ? media.pass(
            { id, name: me.name },
            mine.channel,
            place.voice.speaksIn(mine.channel, id),
            place.voice.streamsIn(mine.channel, id),
            undefined,
            { country: ws.data.country, fresh: false },
          )
        : null
      return pass && mine ? tell(ws, { t: 'media', channel: mine.channel, ...pass, e2eeSuite: VOICE_MLS_SUITE }) : fail(ws, media.on ? 'bad' : 'no_media')
    },
    mls({ ws, id }, message) {
      const channel = typeof message.channel === 'string' ? message.channel : ''
      if (!channel || holders.get(id) !== ws || voices.get(id)?.channel !== channel) return fail(ws, 'bad')
      const { t: _t, channel: _ch, ...op } = message
      if (!place.mls.handle(channel, id, op)) fail(ws, 'bad')
    },
    // MSN's wizz in a room's call: whoever is in it shakes everyone else in it, never writing into any text channel.
    wizz({ ws, id, me }, message) {
      const room = store.channel(String(message.channel ?? ''))
      if (room?.kind !== 'voice' || place.voice.isAfk(room)) return fail(ws, 'bad')
      if (stepIn(room, me) === 'guest') return fail(ws, 'forbidden')
      if (voices.get(id)?.channel !== room.id || !place.rights.mayIn(id, room.id)) return fail(ws, 'forbidden')
      // Who may not talk there, or was silenced/deafened there by whoever leads it, does not shake it either.
      if (!mayTalk(room, me) || !place.rights.maySpeak(id, room) || place.moderation.isHushed(room.id, id) || place.moderation.isServerDeafened(room.id, id)) return fail(ws, 'forbidden')
      if (place.moderation.pausedIn(room.id, id)) return fail(ws, 'paused')
      const key = `${room.id}:${id}`
      const now = Date.now()
      if (now - (wizzed.get(key) ?? 0) < WIZZ_EVERY) return
      if (wizzed.size > 10_000) for (const [one, at] of wizzed) if (now - at >= WIZZ_EVERY) wizzed.delete(one)
      wizzed.set(key, now)
      given.onTelemetry?.('feat_wizz', 'room')
      for (const [member, voice] of voices) {
        if (member === id || voice.channel !== room.id || place.members.isHiddenMember(id, member)) continue
        const holder = holders.get(member)
        if (holder) tell(holder, { t: 'wizz', channel: room.id, from: id })
      }
    },
    // A sound of the soundbox goes to the call through the media server; through here, to those in the call.
    sound({ ws, id, me }, message) {
      const room = store.channel(String(message.channel ?? ''))
      if (room?.kind !== 'voice' || place.voice.isAfk(room)) return fail(ws, 'bad')
      const asked = (message.sound ?? {}) as { box?: unknown; file?: unknown; name?: unknown }
      const cleaned = (said: unknown): string => typeof said === 'string' ? said.replace(/\s+/g, ' ').trim().slice(0, SOUND_NAME_MAX) : ''
      // One's own: with the front desk here, one still kept by one's account, under the name kept there; else as said.
      const file = typeof asked.file === 'string' && /^[a-f0-9]{32}$/.test(asked.file) ? asked.file : ''
      const kept = file ? given.ownSound?.(store.accountOfMember(id) ?? '', file) : undefined
      const name = cleaned(kept === undefined ? asked.name : kept?.name)
      const played: Played | null = isStarter(asked.box) ? { box: asked.box } : file && name ? { file, name } : null
      if (!played) return fail(ws, 'bad')
      // Who may not talk in the call writes or casts no sound there either.
      if (voices.get(id)?.channel !== room.id || !place.rights.mayIn(id, room.id)) return fail(ws, 'forbidden')
      if (!mayTalk(room, me) || place.moderation.isHushed(room.id, id)) return fail(ws, 'forbidden')
      if (place.moderation.pausedIn(room.id, id)) return fail(ws, 'paused')
      const key = `${room.id}:${id}`
      const now = Date.now()
      if (now - (sounded.get(key) ?? 0) < ROOM_SOUND_EVERY - 100) return
      if (sounded.size > 10_000) for (const [one, at] of sounded) if (now - at >= ROOM_SOUND_EVERY) sounded.delete(one)
      sounded.set(key, now)
      given.onTelemetry?.('feat_soundbox', 'room')
      // Heard in the call and seen on whoever played it, never written in the room's text: it would bury what is said there.
      // When `streamed: true`, audio is already cast live over LiveKit WebRTC so emit `sound_ui` (UI toast/badge only)
      // to avoid double-playing on older clients; otherwise emit legacy `sound` so peers play it locally over WS relay.
      const relayType = message.streamed === true ? 'sound_ui' : 'sound'
      for (const [member, voice] of voices) {
        if (member === id || voice.channel !== room.id || place.members.isHiddenMember(id, member)) continue
        const holder = holders.get(member)
        if (holder) tell(holder, { t: relayType, channel: room.id, from: id, sound: played })
      }
    },
  } satisfies Partial<Handlers>
}
