import { messageRefused } from '../host/cut-watch'
import { cleanNonce, type ClientMessage } from '../../shared/protocol'
import { serverError } from '../services/zenhook'
import { openReceive } from './messages/receive'
import type { Live, LivePlaceMember, Place } from './types'

/** The connections to a place, from the first word to the last, and the place closing. */
export const socketsOf = (place: Place) => {
  const { store, media, sockets, voices, holders, lastVoiceActiveAt, pendingLeave, uploads, open, waiting, tell, fail } = place
  const receive = openReceive(place)
  return {
    open(ws) {
      open.add(ws)
      tell(ws, { t: 'challenge', nonce: ws.data.nonce, info: place.page.info(), rp: ws.data.rp })
    },
    message(ws, raw) {
      let message: ClientMessage
      try { message = JSON.parse(String(raw)) as ClientMessage } catch { return }
      if (!message || typeof message.t !== 'string') return
      if (!place.door.allowed(ws.data)) {
        // A message refused for going too fast says which one, so it is « not sent » at once, not after the wait.
        if (message.t === 'say') messageRefused(ws.data.id ? store.accountOfMember(ws.data.id) ?? null : null)
        const nonce = message.t === 'say' ? cleanNonce(message.nonce) : undefined
        return tell(ws, { t: 'error', code: 'slow_down', ...(nonce ? { nonce } : {}) })
      }
      if (message.t === 'ping') { tell(ws, { t: 'pong' }); return }
      if (message.t === 'viewing') { ws.data.viewing = message.on !== false; return }
      if (message.t === 'hello') {
        if (!ws.data.id) void place.door.hello(ws, message)
        return
      }
      if (message.t === 'email') { void place.door.email(ws, message); return }
      if (message.t === 'qr') { if (!ws.data.id) void place.door.wait(ws, message); return }
      try { receive(ws, message) } catch (error) { console.error('[rooftop]', error); void serverError('socket', error); fail(ws, 'bad') }
    },
    close(ws) {
      open.delete(ws)
      waiting.delete(ws.data.pass)
      uploads.delete(ws.data.upload)
      if (place.shutDown) return
      const id = ws.data.id
      const mine = id ? sockets.get(id) : undefined
      if (!id || !mine?.delete(ws)) return
      if (mine.size === 0) { sockets.delete(id); store.setSeen(id); place.reads.syncAccountReads(id) }
      // Their call was on this device: keep their seat visible during the grace window, then end UI and media together.
      if (holders.get(id) === ws) place.voice.leave(id, false)
      else place.members.announce(id)
    },
    inVoice(channel, id) {
      return voices.get(id)?.channel === channel
    },
    publishIn(channel, id) {
      if (voices.get(id)?.channel !== channel) return null
      return { speak: place.voice.speaksIn(channel, id), stream: place.voice.streamsIn(channel, id) }
    },
    roomRegion(_channel) {
      return ''
    },
    people() {
      return { online: place.members.visibleOnlineCount(), voice: voices.size }
    },
    presence() {
      const chanNames = new Map(store.channels().map((c) => [c.id, c.name]))
      const out: LivePlaceMember[] = []
      for (const id of new Set([...sockets.keys(), ...voices.keys()])) {
        const member = store.member(id)
        if (!member) continue
        const seat = voices.get(id)
        out.push({
          id,
          account: member.account ?? null,
          name: member.name,
          guest: !member.account,
          ...(seat ? {
            voice: chanNames.get(seat.channel) ?? seat.channel,
            ...(seat.screen ? { screen: true } : {}),
            ...(seat.cam ? { cam: true } : {}),
          } : {}),
        })
      }
      return out
    },
    idle() {
      return open.size === 0 && voices.size === 0 && pendingLeave.size === 0
    },
    memberForUpload(token) {
      return token ? (uploads.get(token) ?? null) : null
    },
    sessionForUpload(token) {
      if (!token) return null
      const memberId = uploads.get(token)
      if (!memberId) return null
      const mine = sockets.get(memberId)
      if (!mine) return null
      for (const ws of mine) {
        if (ws.data.upload === token) {
          return { memberId, sid: ws.data.sid, accountAuthed: Boolean(ws.data.accountAuthed) }
        }
      }
      return null
    },
    evictVoice(account) {
      const found = store.memberOfAccount(account)
      if (!found || !voices.has(found.id)) return
      const holder = holders.get(found.id)
      if (holder) tell(holder, { t: 'error', code: 'call_moved' })
      place.voice.leave(found.id, true)
    },
    announceReboot(at, seconds, reason) {
      if (place.shutDown) return 0
      const payload = JSON.stringify({ t: 'server_reboot', at, seconds, ...(reason ? { reason } : {}) })
      let sent = 0
      for (const theirs of sockets.values()) {
        for (const socket of theirs) {
          try { socket.send(payload); sent += 1 } catch { /* closing */ }
        }
      }
      return sent
    },
    shut(gone = false) {
      if (place.shutDown) return
      place.shutDown = true
      place.watch.stopSweep()
      if (!gone) {
        place.persistWatchSessions({ snapshotNow: true })
        place.persistRadioSessions()
      }
      place.voice.saveSnapshot(gone)
      if (gone) {
        for (const channel of store.channels()) if (channel.kind === 'voice') media.close(channel.id)
        for (const memberId of [...sockets.keys()]) place.voice.putOut(memberId, 'gone')
      }
      if (place.voice.afkTimer) clearInterval(place.voice.afkTimer)
      if (place.events.eventsTimer) clearInterval(place.events.eventsTimer)
      place.page.stop()
      place.notify.stop()
      lastVoiceActiveAt.clear()
      for (const timer of place.moderation.pauseTimers.values()) clearTimeout(timer)
      for (const timer of place.rooms.expiring.values()) clearTimeout(timer)
      for (const timer of place.reads.readSyncTimers.values()) clearTimeout(timer)
      place.reads.readSyncTimers.clear()
      place.rooms.expiring.clear()
      for (const held of pendingLeave.values()) clearTimeout(held.timer)
      pendingLeave.clear()
      voices.clear()
      for (const theirs of sockets.values()) for (const socket of theirs) socket.close(1001)
      for (const socket of open) { try { socket.close(1001) } catch { /* closing */ } }
      open.clear()
      store.close()
    },
  } satisfies Partial<Live>
}
