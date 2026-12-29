import { SUPPORT_BOT_ID, type DeviceKind, type PresenceStatus } from '../../shared/home'
import { PRESENCE_SNAPSHOT_KEY, PRESENCE_SNAPSHOT_MAX } from './keys'
import type { Home, HomeSession } from './types'

/** Who is here, what others see of it, and the wait before someone is said to be gone. */
export const openPresence = (home: Home) => {
  const { db, sockets, graceMs, pendingOffline, standing, manualStatus, uploads, tell, tellAll } = home
  const { onPresence, onStatus, barred } = home.given
  /** The status last said to the places for each account showing one. */
  const placeStatus = new Map<string, 'away' | 'busy'>()

  const hasPresenceSocket = (account: string): boolean => {
    const mine = sockets.get(account)
    if (!mine) return false
    for (const ws of mine) if (!ws.data.silent) return true
    return false
  }
  const isPresent = (account: string): boolean => hasPresenceSocket(account) || pendingOffline.has(account)
  const clearPendingOffline = (account: string): boolean => {
    const entry = pendingOffline.get(account)
    if (!entry) return false
    clearTimeout(entry.timer)
    pendingOffline.delete(account)
    return true
  }
  const effectiveStatus = (account: string): PresenceStatus => {
    let manual = manualStatus.get(account)
    if (!manual) {
      try {
        const saved = home.people.row(account)?.status
        if (saved === 'invisible' || saved === 'busy' || saved === 'away') manual = saved
      } catch { /* closing */ }
    }
    manual ??= 'online'
    if (manual === 'invisible') return 'invisible'
    if (manual === 'busy') return 'busy'
    if (manual === 'away') return 'away'
    if (standing.get(account)?.afk) return 'away'
    const mine = sockets.get(account)
    const active = mine ? [...mine].filter((ws) => !ws.data.silent) : []
    if (active.length && active.every((ws) => ws.data.autoAway)) return 'away'
    return 'online'
  }
  /** What others see of the status of someone here: away or busy, nothing when simply online, invisible or gone. */
  const shownStatus = (account: string): 'away' | 'busy' | undefined => {
    if (!isPresent(account)) return undefined
    const status = effectiveStatus(account)
    return status === 'away' || status === 'busy' ? status : undefined
  }
  const tellSelf = (account: string): void => {
    const found = home.people.row(account)
    const activeMood = home.people.activeMoodOf(found)
    tellAll(account, {
      t: 'self',
      status: effectiveStatus(account),
      manual: manualStatus.get(account) ?? 'online',
      ...(activeMood.mood ? { mood: activeMood.mood } : {}),
      ...(activeMood.moodEmoji ? { moodEmoji: activeMood.moodEmoji } : {}),
      ...(activeMood.moodUntil ? { moodUntil: activeMood.moodUntil } : {}),
      avatar: found?.avatar ?? null,
    })
  }
  const finishOffline = (account: string): void => {
    clearPendingOffline(account)
    if (hasPresenceSocket(account)) return
    standing.delete(account)
    manualStatus.delete(account)
    if (!home.shutDown) {
      spread(account)
      onPresence?.(account, false)
    }
  }
  const scheduleOffline = (account: string, delayMs: number): void => {
    clearPendingOffline(account)
    if (home.shutDown || hasPresenceSocket(account)) return
    if (delayMs <= 0) { finishOffline(account); return }
    const until = Date.now() + delayMs
    const timer = setTimeout(() => {
      pendingOffline.delete(account)
      finishOffline(account)
    }, delayMs)
    pendingOffline.set(account, { timer, until })
  }
  const forceOffline = (account: string, code: number, refuse = false): void => {
    const mine = sockets.get(account)
    sockets.delete(account)
    const wasHeld = clearPendingOffline(account)
    const wasPresent = !!mine || wasHeld
    if (mine) {
      for (const ws of mine) {
        uploads.delete(ws.data.upload)
        if (refuse) try { tell(ws, { t: 'refused' }) } catch { /* closing */ }
        ws.close(code)
      }
    }
    standing.delete(account)
    manualStatus.delete(account)
    if (wasPresent && !home.shutDown) {
      spread(account)
      onPresence?.(account, false)
    }
  }
  /** Everyone who may know how this person is doing, told. */
  const spread = (account: string): void => {
    for (const found of home.friends.linksOf(account)) {
      if (found.asked_by) continue
      const friend = home.friends.otherOf(found, account)
      const seen = sockets.has(friend) ? home.people.seenBy(account, friend, true, false) : null
      if (seen) tellAll(friend, { t: 'person', as: 'friend', person: seen })
    }
    // The members of its servers wear the same status: said again there when it changed.
    const shown = shownStatus(account)
    if (placeStatus.get(account) !== shown) {
      if (shown) placeStatus.set(account, shown)
      else placeStatus.delete(account)
      onStatus?.(account)
    }
  }
  /** Restore online accounts saved right before a recent graceful shutdown so staggered reconnects stay silent. */
  const restore = (): void => {
    const snap = db.query('SELECT value FROM home_meta WHERE key = ?').get(PRESENCE_SNAPSHOT_KEY) as { value: string } | null
    if (snap?.value) {
      db.query('DELETE FROM home_meta WHERE key = ?').run(PRESENCE_SNAPSHOT_KEY)
      if (graceMs > 0) {
        try {
          const parsed = JSON.parse(snap.value) as { at?: number; accounts?: { id?: string; manual?: PresenceStatus }[] }
          const elapsed = typeof parsed.at === 'number' && Number.isFinite(parsed.at) ? Math.max(0, Date.now() - parsed.at) : Infinity
          const remaining = graceMs - elapsed
          if (remaining > 0 && Array.isArray(parsed.accounts)) {
            for (const entry of parsed.accounts.slice(0, PRESENCE_SNAPSHOT_MAX)) {
              if (!entry?.id || typeof entry.id !== 'string' || !home.people.row(entry.id) || barred?.(entry.id)) continue
              if (entry.manual === 'away' || entry.manual === 'busy' || entry.manual === 'invisible') manualStatus.set(entry.id, entry.manual)
              scheduleOffline(entry.id, remaining)
              // Places already show this restored status: remember it, so going back to « online » is told to them.
              const shown = shownStatus(entry.id)
              if (shown) placeStatus.set(entry.id, shown)
            }
          }
        } catch { /* ignore malformed snapshot */ }
      }
    }
  }

  return { hasPresenceSocket, isPresent, clearPendingOffline, effectiveStatus, shownStatus, tellSelf, finishOffline, scheduleOffline, forceOffline, spread, restore }
}

/** And what the rest of the server asks of it. */
export const presenceOf = (home: Home) => {
  const { sockets, tellAll } = home

  return {
    /** True when the account currently holds at least one open front-desk socket and is not invisible. */
    isOnline(account: string): boolean {
      return home.presence.isPresent(account) && home.presence.effectiveStatus(account) !== 'invisible'
    },
    /** True when the account explicitly chose invisible mode (live or persisted) so servers never show a green online dot. */
    isInvisible(account: string): boolean {
      if (home.shutDown) return false
      if (home.presence.isPresent(account)) {
        return home.presence.effectiveStatus(account) === 'invisible'
      }
      try {
        return home.people.row(account)?.status === 'invisible'
      } catch {
        return false
      }
    },
    /** The status others see while the account is online: away or busy, nothing otherwise. */
    shownStatus(account: string): 'away' | 'busy' | undefined {
      return home.presence.shownStatus(account)
    },
    /** Banned from a room, or no longer: where one's friends are is said again to them, that room said or not. */
    reseen(account: string): void {
      if (!sockets.has(account)) return
      for (const found of home.friends.linksOf(account)) {
        if (found.asked_by) continue
        const seen = home.people.seenBy(home.friends.otherOf(found, account), account, true)
        if (seen) tellAll(account, { t: 'person', as: 'friend', person: seen })
      }
    },
    /** An account barred from all of it: every device of theirs is closed here. */
    putOut(account: string): void {
      const key = home.call.seatOf(account)
      if (key) home.call.unseat(key, account)
      home.presence.forceOffline(account, 4001, true)
    },
    /** Live connected Home accounts with effective status and latest client hint (no email, IP, or location; includes invisible for studio admins). */
    livePresence(): { account: string; name: string; status: PresenceStatus; kind?: DeviceKind; os?: string; version?: string }[] {
      const out: { account: string; name: string; status: PresenceStatus; kind?: DeviceKind; os?: string; version?: string }[] = []
      for (const [account, set] of sockets) {
        if (!set.size || account === SUPPORT_BOT_ID || account === 'bot:mod' || account.startsWith('pseudo:')) continue
        const found = home.people.row(account)
        let bestDev: HomeSession['device'] = null
        for (const ws of set) {
          const d = ws.data.device
          if (!d) continue
          if (!bestDev || d.connectedAt > bestDev.connectedAt || (d.connectedAt === bestDev.connectedAt && d.kind === 'desktop' && bestDev.kind !== 'desktop')) {
            bestDev = d
          }
        }
        const os = bestDev?.os ? home.devices.normalizeOs(bestDev.os) : ''
        out.push({
          account,
          name: found?.name ?? account,
          status: home.presence.effectiveStatus(account),
          ...(bestDev?.kind ? { kind: bestDev.kind } : {}),
          ...(os ? { os } : {}),
          ...(bestDev?.version ? { version: bestDev.version } : {}),
        })
      }
      return out
    },
  }
}
