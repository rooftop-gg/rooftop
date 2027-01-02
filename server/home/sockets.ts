import type { ServerWebSocket } from 'bun'
import { deviceOut, seatLost } from '../host/cut-watch'
import type { PresenceStatus } from '../../shared/home'
import { PRESENCE_SNAPSHOT_KEY, PRESENCE_SNAPSHOT_MAX } from './keys'
import type { Home, HomeSession } from './types'

/** A device that drops keeps its seat this long: it comes back into the same call, which neither ends nor rings again. */
const SEAT_HELD = 20_000

/** The connections to home, from the first to the last, and home closing. */
export const socketsOf = (home: Home) => {
  const { db, sockets, graceMs, pendingOffline, standing, manualStatus, uploads, calls, ringing, heldPushes } = home

  return {
    /** A new connection, before it says who it is. */
    session: (): HomeSession => ({ home: true, account: null, sid: null, device: null, upload: crypto.randomUUID().replaceAll('-', ''), stamp: performance.now(), tokens: 60, looking: true, autoAway: false }),
    close(ws: ServerWebSocket<HomeSession>): void {
      uploads.delete(ws.data.upload)
      const me = ws.data.account
      // A call's seat is kept a moment for the device that dropped: back in time, it sits again in the same call.
      const key = me ? home.call.seatOf(me) : null
      const seat = key && me ? calls.get(key)?.get(me) : undefined
      if (key && me && seat?.ws === ws && !home.shutDown) {
        seat.ws = null
        home.call.suspendSeat(key, me)
        seat.left = setTimeout(() => { seatLost(me); home.call.unseat(key, me) }, SEAT_HELD)
      }
      const mine = me ? sockets.get(me) : undefined
      if (!me || !mine) return
      const prevStatus = home.presence.effectiveStatus(me)
      if (!mine.delete(ws)) return
      if (!mine.size) sockets.delete(me)
      // Background one-shot sockets (e.g. push quick-reply/mark-read) never alter presence or schedule offline grace.
      if (ws.data.silent) return
      if (!home.shutDown) deviceOut({ account: me, sid: ws.data.sid })
      // A computer gone: what it held for the phone is weighed again without it.
      if (ws.data.desk) home.push.reweighHeld(me)
      if (home.presence.hasPresenceSocket(me)) {
        if (home.presence.effectiveStatus(me) !== prevStatus) { home.presence.tellSelf(me); home.presence.spread(me) }
        home.devices.tellDevices(me)
        return
      }
      if (home.shutDown) {
        home.presence.clearPendingOffline(me)
        standing.delete(me)
        manualStatus.delete(me)
        return
      }
      if (graceMs > 0) {
        home.presence.scheduleOffline(me, graceMs)
        return
      }
      home.presence.finishOffline(me)
    },
    announceReboot(at: number, seconds: number, reason?: string): number {
      if (home.shutDown) return 0
      const payload = JSON.stringify({ t: 'server_reboot', at, seconds, ...(reason ? { reason } : {}) })
      let sent = 0
      for (const theirs of sockets.values()) {
        for (const socket of theirs) {
          try { socket.send(payload); sent += 1 } catch { /* closing */ }
        }
      }
      return sent
    },
    shut(): void {
      // Closed, nothing waits to run on the database: no seat held, no ring to stop.
      home.shutDown = true
      if (graceMs > 0) {
        const now = Date.now()
        const kept = new Map<string, PresenceStatus | undefined>()
        for (const account of sockets.keys()) if (home.presence.hasPresenceSocket(account)) kept.set(account, manualStatus.get(account))
        for (const [account, entry] of pendingOffline) {
          if (entry.until > now && !kept.has(account)) kept.set(account, manualStatus.get(account))
        }
        if (kept.size > 0) {
          const payload = JSON.stringify({
            at: now,
            accounts: [...kept.entries()].slice(0, PRESENCE_SNAPSHOT_MAX).map(([id, manual]) => (manual === 'away' || manual === 'busy' || manual === 'invisible' ? { id, manual } : { id })),
          })
          db.query('INSERT OR REPLACE INTO home_meta (key, value) VALUES (?, ?)').run(PRESENCE_SNAPSHOT_KEY, payload)
        } else {
          db.query('DELETE FROM home_meta WHERE key = ?').run(PRESENCE_SNAPSHOT_KEY)
        }
      } else {
        db.query('DELETE FROM home_meta WHERE key = ?').run(PRESENCE_SNAPSHOT_KEY)
      }
      try { home.call.saveSnapshot() } catch (err) { console.warn('[home] failed to save call restart snapshot:', err) }
      for (const entry of pendingOffline.values()) clearTimeout(entry.timer)
      pendingOffline.clear()
      for (const held of heldPushes.values()) clearTimeout(held.timer)
      heldPushes.clear()
      for (const seats of calls.values()) for (const seat of seats.values()) clearTimeout(seat.left)
      for (const rung of ringing.values()) clearTimeout(rung.timer)
      for (const theirs of sockets.values()) for (const socket of theirs) socket.close(1001)
      db.close()
    },
  }
}
