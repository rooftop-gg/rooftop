import { deskHoldsUntil } from '../../shared/desk'
import type { DeviceRow, Home, HomeSession } from './types'

/** Reaching someone on their phone, or waiting when they are at their computer. */
export const openPushes = (home: Home) => {
  const { db, sockets, heldPushes, roomPushAt } = home
  const { push, deskHold, onPushFailed } = home.given

  /** Per-(account, room) burst cooldown for opt-in webhook room pushes so automated CI/deploy bursts buzz once instead of spamming phones. */
  const ROOM_PUSH_COOLDOWN_MS = 30_000
  const ROOM_PUSH_COOLDOWN_MAX = 20_000
  /** The last hand seen on one of someone's computers (server time): a push held for later that it came after is seen. */
  const deskSeen = new Map<string, number>()
  /** When a room last rang someone's phone: what follows within ROOM_RING_GAP updates that notification without a sound. */
  const roomRang = new Map<string, number>()
  const ROOM_RING_GAP = 2 * 60_000
  /** A computer said something new (locked, gone): what it held is weighed again now, not at the end of the old wait. */
  const reweighHeld = (account: string): void => {
    for (const [slot, held] of [...heldPushes]) {
      if (!slot.startsWith(`${account}\n`)) continue
      clearTimeout(held.timer)
      heldPushes.delete(slot)
      held.again()
    }
  }
  const isPhone = (one: HomeSession): boolean => one.device?.kind === 'ios' || one.device?.kind === 'android' || !!one.pushToken
  const phonesOf = (account: string) => [...(sockets.get(account) ?? [])].filter((ws) => isPhone(ws.data))
  /**
   * What waited for the phone was read on it: it no longer rings. Only a phone in hand is sure: a computer left on a
   * conversation, or a phone out of sight, marks it read with nobody there. A computer one comes back to is `deskSeen`.
   */
  const dropHeld = (account: string, read: (key: string) => boolean): void => {
    for (const [slot, held] of heldPushes) {
      if (!slot.startsWith(`${account}\n`) || !read(slot.slice(account.length + 1))) continue
      clearTimeout(held.timer)
      heldPushes.delete(slot)
    }
  }
  /** Until when someone's computers keep the phone quiet (0: they do not): the one that knows best wins. */
  const deskQuietUntil = (account: string): number => {
    let until = 0
    for (const ws of sockets.get(account) ?? []) if (ws.data.desk) until = Math.max(until, deskHoldsUntil(ws.data.desk.state, ws.data.desk.since, deskHold))
    return until
  }
  /**
   * The phone, as Slack rings it: quiet while one is at a computer; it rings 1 min after the computer is locked,
   * or 10 min after the last hand on it, unless one came back to it meanwhile (then it was seen there). A computer that
   * cannot tell does not hold it. `always`: a call rings everywhere at once.
   */
  /** Exact authoritative unread count (0..999) for silent cross-device badge clear pushes.
   * Counts ONLY visible, non-muted spaces and non-muted/non-hidden DMs so the OS app badge
   * never drifts above what the user actually sees highlighted inside the app.
   */
  const exactBadgeCountFor = (account: string): number => {
    try {
      const now = Date.now()
      const asks = (db.query('SELECT COUNT(*) AS n FROM links WHERE (one = ? OR other = ?) AND asked_by IS NOT NULL AND asked_by != ?').get(account, account, account) as { n: number } | null)?.n ?? 0
      let spacesUnread = 0
      for (const sp of home.spaces.spacesOf(account, now)) {
        if (!sp.unread || sp.unread <= 0) continue
        if (home.spaces.isSpaceMuted(account, sp.slug)) continue
        spacesUnread += sp.unread
      }
      const peers = db.query('SELECT CASE WHEN one = ? THEN other ELSE one END AS peer FROM links WHERE (one = ? OR other = ?) AND asked_by IS NULL').all(account, account, account) as { peer: string }[]
      const groups = db.query('SELECT grp AS id FROM group_members WHERE account = ?').all(account) as { id: string }[]
      let dmUnread = 0
      for (const p of peers) {
        if (home.prefs.isDmMutedOrHidden(account, p.peer, now)) continue
        dmUnread += home.notes.unread(account, p.peer)
      }
      for (const g of groups) {
        if (home.prefs.isDmMutedOrHidden(account, g.id, now)) continue
        dmUnread += home.notes.unread(account, g.id)
      }
      return Math.min(999, Math.max(0, asks + spacesUnread + dmUnread))
    } catch {
      return 0
    }
  }
  /** Authoritative unread badge count for alert pushes (always >= 1 while a new alert is arriving). */
  const badgeCountFor = (account: string): number => Math.max(1, exactBadgeCountFor(account))

  /**
   * Silently dismiss notifications already read on another device (PC/Web/other phone) and sync
   * the exact OS badge count even while the target phone's app is suspended or background-parked.
   */
  const clearOnPhones = (account: string, keys: readonly string[]): void => {
    if (!push?.clear || !keys.length) return
    const clean = [...new Set(keys.map((k) => k.trim()).filter(Boolean))]
    if (!clean.length) return
    const devices = db.query('SELECT token, platform, key, lang, text, sandbox, voip_token FROM devices WHERE account = ?').all(account) as DeviceRow[]
    if (!devices.length) return
    const badge = exactBadgeCountFor(account)
    for (const device of devices) {
      void push.clear(
        { token: device.token, platform: device.platform, key: device.key, lang: device.lang, sandbox: !!device.sandbox, ...(device.voip_token ? { voipToken: device.voip_token } : {}) },
        { keys: clean, badge },
      ).then(({ result, why }) => {
        if (result === 'gone') {
          console.warn(`[push] pruning gone ${device.platform} token on clear (${device.token.slice(0, 8)}...): ${why ?? 'gone'}`)
          db.query('DELETE FROM devices WHERE token = ?').run(device.token)
          home.devices.tellPushPhones(account)
        }
      })
    }
  }
  function reach(
    account: string,
    key: string,
    title: string,
    say: (device: DeviceRow) => string,
    always = false,
    heldAt = 0,
    cooldownSlot?: string,
    /** `before`: done just before a phone is sent it, and only then (not when it is held, then dropped). */
    meta?: { senderId?: string; senderName?: string; avatar?: string; before?: () => void },
  ): void {
    if (!push) return
    const devices = db.query('SELECT token, platform, key, lang, text, sandbox, voip_token FROM devices WHERE account = ?').all(account) as DeviceRow[]
    if (!devices.length) return
    const kind = key.split(':')[0] || 'msg'
    const tag = account.slice(-6)
    const phoneLooking = phonesOf(account).some((ws) => ws.data.looking)
    if (home.presence.effectiveStatus(account) === 'busy') {
      console.log(`[push] skipped (${tag}) kind=${kind} reason=busy`)
      return
    }
    if (phoneLooking) {
      console.log(`[push] skipped (${tag}) kind=${kind} reason=phone_looking`)
      return
    }
    if (heldAt && (deskSeen.get(account) ?? 0) > heldAt) {
      console.log(`[push] skipped (${tag}) kind=${kind} reason=desk_seen`)
      return
    }
    const quietUntil = always ? 0 : deskQuietUntil(account)
    const now = Date.now()
    if (quietUntil > now) {
      const slot = `${account}\n${key}`
      clearTimeout(heldPushes.get(slot)?.timer)
      const at = heldAt || now
      const again = (): void => { if (!home.shutDown) reach(account, key, title, say, false, at, cooldownSlot, meta) }
      const waitMs = quietUntil - now + 20
      heldPushes.set(slot, { timer: setTimeout(() => { heldPushes.delete(slot); again() }, waitMs), again })
      console.log(`[push] held (${tag}) kind=${kind} wait=${waitMs}ms`)
      return
    }
    // An opt-in webhook burst in a room buzzes once per cooldown: what follows within it is dropped.
    let stampedAt = 0
    if (cooldownSlot) {
      const lastPush = roomPushAt.get(cooldownSlot) ?? 0
      if (now - lastPush < ROOM_PUSH_COOLDOWN_MS) return
      if (roomPushAt.size >= ROOM_PUSH_COOLDOWN_MAX) {
        for (const [k, at] of roomPushAt) if (now - at >= ROOM_PUSH_COOLDOWN_MS) roomPushAt.delete(k)
        if (roomPushAt.size >= ROOM_PUSH_COOLDOWN_MAX) roomPushAt.clear()
      }
      stampedAt = now
      roomPushAt.set(cooldownSlot, stampedAt)
    }
    // A burst in a room rings once, then the same notification (same tag, same collapse id) updates quietly.
    let hush = false
    const ringSlot = `${account}\n${key}`
    if (kind === 'room') {
      hush = now - (roomRang.get(ringSlot) ?? 0) < ROOM_RING_GAP
      if (!hush) {
        if (roomRang.size > 10_000) for (const [one, at] of roomRang) if (now - at >= ROOM_RING_GAP) roomRang.delete(one)
        roomRang.set(ringSlot, now)
      }
    }
    // A push no phone got hushes nothing and starts no cooldown: the next message of the room rings.
    let waiting = devices.length
    let delivered = false
    const settled = (sent: boolean): void => {
      delivered ||= sent
      if (--waiting > 0 || delivered) return
      if (kind === 'room' && !hush && roomRang.get(ringSlot) === now) roomRang.delete(ringSlot)
      if (cooldownSlot && roomPushAt.get(cooldownSlot) === stampedAt) roomPushAt.delete(cooldownSlot)
    }
    meta?.before?.()
    const badge = badgeCountFor(account)
    const pushKind = (kind === 'dm' || kind === 'call' || kind === 'tag' || kind === 'room' || kind === 'ask' || kind === 'friend' || kind === 'test') ? kind : undefined
    for (const device of devices) {
      void push.send(
        { token: device.token, platform: device.platform, key: device.key, lang: device.lang, sandbox: !!device.sandbox, ...(device.voip_token ? { voipToken: device.voip_token } : {}) },
        {
          key,
          title,
          body: say(device),
          ...(pushKind ? { kind: pushKind } : {}),
          badge,
          ...(hush ? { quiet: true as const } : {}),
          ...(meta?.senderId ? { senderId: meta.senderId } : {}),
          ...(meta?.senderName ? { senderName: meta.senderName } : {}),
          ...(meta?.avatar ? { avatar: meta.avatar } : {}),
        },
      ).then(({ result, why, endpoint }) => {
        settled(result === 'sent')
        if (result === 'sent') {
          console.log(`[push] sent ${device.platform} (${device.token.slice(0, 8)}..., ${endpoint ?? 'default'}) kind=${kind}`)
        } else if (result === 'gone') {
          console.warn(`[push] pruning gone ${device.platform} token (${device.token.slice(0, 8)}...): ${why ?? 'gone'}`)
          db.query('DELETE FROM devices WHERE token = ?').run(device.token)
          home.devices.tellPushPhones(account)
        } else if (result === 'failed') {
          console.warn(`[push] failed ${device.platform} (${device.token.slice(0, 8)}..., ${endpoint ?? 'default'}): ${why ?? 'unknown'}`)
          onPushFailed?.(device.platform, why ?? 'unknown')
        }
      })
    }
  }

  return { isPhone, deskSeen, reweighHeld, dropHeld, reach, clearOnPhones }
}
