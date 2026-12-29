/**
 * Scheduled server events lifecycle:
 * - Visibility filtering (respects private voice channel access)
 * - Real-time broadcasts, targeted member/role invitations, and chat share announcements
 * - Periodic reminder sweep (15 min before occurrence + live start + automatic end)
 * - Personal & server-wide iCalendar feed URL generation (zero OAuth, 100% self-hosted)
 */

import { eventShareUrl } from '../../shared/events'
import {
  nextEventOccurrence, withNextOccurrence, type EventReminderPhase, type ServerEvent, type ServerMessage,
} from '../../shared/protocol'
import type { Place } from './types'

const REMINDER_SOON_MS = 15 * 60_000
const EVENTS_CHECK_EVERY_MS = 30_000

export const openEvents = (place: Place) => {
  const { given, store, sockets, tell } = place
  const clockNow = given.now ?? Date.now

  const canViewEvent = (memberId: string, ev: ServerEvent): boolean => {
    if (ev.locationKind === 'voice' && ev.channelId) {
      const ch = store.channel(ev.channelId)
      if (ch && !place.rights.mayIn(memberId, ch.id)) return false
    }
    return true
  }

  /** Visible events for `memberId`, enriched with `nextStartAt`/`nextEndAt` and sorted live-first then chronological. */
  const visibleEventsFor = (memberId: string): ServerEvent[] => {
    const now = clockNow()
    const list = store
      .events()
      .filter((ev) => canViewEvent(memberId, ev))
      .map((ev) => withNextOccurrence(ev, now))
    list.sort((a, b) => {
      const aLive = a.status === 'live' ? 0 : (a.status === 'scheduled' ? 1 : 2)
      const bLive = b.status === 'live' ? 0 : (b.status === 'scheduled' ? 1 : 2)
      if (aLive !== bLive) return aLive - bLive
      const aAt = a.nextStartAt ?? a.startAt
      const bAt = b.nextStartAt ?? b.startAt
      return aAt - bAt
    })
    return list
  }

  /** Push fresh event lists to every connected socket (each filtered to its viewer's channel access). */
  const broadcastEvents = (): void => {
    for (const [memberId, theirs] of sockets) {
      const payload = JSON.stringify({ t: 'events', events: visibleEventsFor(memberId) } satisfies ServerMessage)
      for (const socket of theirs) {
        try { socket.send(payload) } catch { /* closing */ }
      }
    }
  }

  /** Resolve all active non-banned member IDs targeted by explicit member IDs + role IDs. */
  const resolveTargets = (ev: ServerEvent, memberIds: readonly string[], roleIds: readonly string[], excludeMemberId?: string): string[] => {
    const targetSet = new Set<string>()
    for (const mid of memberIds) {
      const row = store.member(mid)
      if (row && !row.banned && !row.left) targetSet.add(mid)
    }
    if (roleIds.length) {
      for (const rid of roleIds) {
        for (const mid of store.membersWithRole(rid)) {
          const row = store.member(mid)
          if (row && !row.banned && !row.left) targetSet.add(mid)
        }
      }
    }
    if (excludeMemberId) targetSet.delete(excludeMemberId)
    return [...targetSet].filter((mid) => canViewEvent(mid, ev))
  }

  /** Compute the public base URL of this place for calendar feeds and share links. */
  const publicBase = (origin?: string): string => {
    const raw = (given.url || given.address || origin || '').trim().replace(/\/$/, '')
    return raw
  }

  /** Generate or fetch a member's server-wide and personal `.ics` subscription feed URLs. */
  const calendarUrlsFor = (memberId: string, origin?: string, rotate = false): { url: string; personalUrl: string } => {
    const token = store.calendarTokenFor(memberId, rotate)
    const base = publicBase(origin)
    const q = encodeURIComponent(token)
    return {
      url: `${base}/api/calendar/server.ics?token=${q}`,
      personalUrl: `${base}/api/calendar/me.ics?token=${q}`,
    }
  }

  /** Build the canonical Rooftop share link for an event. */
  const shareUrlFor = (ev: ServerEvent, origin?: string): string => {
    const base = publicBase(origin)
    const inviteKey = place.door.invite() || undefined
    return eventShareUrl({
      base,
      ...(given.slug && base.includes(`.${given.slug}`) ? {} : {}),
      inviteKey,
      eventId: ev.id,
    })
  }

  /** Notify targeted members via live WS `event_reminder` + front-desk push (`given.tagged`) when offline/backgrounded. */
  const notifyMembers = (
    ev: ServerEvent,
    targetMemberIds: readonly string[],
    phase: EventReminderPhase,
    occurrenceStartAt: number,
    actorId?: string,
  ): number => {
    const now = clockNow()
    const enriched = withNextOccurrence(ev, now)
    const actor = actorId ? store.member(actorId) : null
    const fromAccount = actorId ? (store.accountOfMember(actorId) ?? '') : ''
    const placeName = place.page.info().name
    const fallbackChannel = ev.channelId || store.channels().find((c) => c.kind === 'text')?.id || ''
    const fallbackRoomName = (ev.channelId ? store.channel(ev.channelId)?.name : null) || placeName
    let delivered = 0
    for (const mid of targetMemberIds) {
      if (actorId && mid === actorId) continue
      const theirs = sockets.get(mid)
      let isViewing = false
      if (theirs && theirs.size > 0) {
        for (const ws of theirs) {
          tell(ws, { t: 'event_reminder', event: enriched, phase, occurrenceStartAt })
          if (ws.data.viewing !== false) isViewing = true
        }
        delivered += 1
      }
      if (given.tagged && given.address) {
        const account = store.accountOfMember(mid)
        if (!account) continue
        if (fromAccount && given.hiddenFrom?.(fromAccount, account)) continue
        const label = phase === 'invited'
          ? `Invitation : ${ev.title}`
          : phase === 'soon'
            ? `Dans 15 min : ${ev.title}`
            : `En cours : ${ev.title}`
        given.tagged(account, {
          base: given.address,
          server: placeName,
          room: fallbackRoomName,
          roomId: fallbackChannel,
          channel: fallbackChannel,
          message: 0,
          from: actor?.name || placeName,
          fromAccount,
          text: label.slice(0, 180),
          ...(isViewing ? { present: true as const } : {}),
        })
      }
    }
    return delivered
  }

  /** Post a shareable event announcement message in a readable/writable text channel. */
  const shareInChannel = (ev: ServerEvent, channelId: string, actorId: string, origin?: string): boolean => {
    const ch = store.channel(channelId)
    const me = place.members.roleOf(actorId)
    if (!ch || ch.kind !== 'text' || !me || !place.rights.mayWrite(ch, me)) return false
    const link = shareUrlFor(ev, origin)
    const text = `${ev.title}\n${link}`
    const said = store.write(ch.id, actorId, text, [])
    place.rooms.toWhoMay(ch.id, { t: 'message', message: said }, actorId)
    place.notify.tellRoomMessage(said, new Set())
    return true
  }

  /** Determine whether a member should be included in their personal calendar feed (`going`, `interested`, or invited). */
  const isPersonalEventFor = (memberId: string, ev: ServerEvent, memberRoleIds: readonly string[]): boolean => {
    const rsvp = ev.rsvps.find((r) => r.memberId === memberId)
    if (rsvp?.status === 'declined') return false
    if (rsvp?.status === 'going' || rsvp?.status === 'interested') return true
    if (ev.invitedMemberIds.includes(memberId)) return true
    if (ev.invitedRoleIds.some((rid) => memberRoleIds.includes(rid))) return true
    return false
  }

  /** Periodic sweep: send 15-min reminders, flip live occurrences, and mark finished single/completed series as ended. */
  const checkEvents = (): number => {
    if (place.shutDown) return 0
    const now = clockNow()
    let changed = false
    let reminders = 0
    for (const ev of store.events()) {
      if (ev.status === 'cancelled' || ev.status === 'ended') continue
      const occ = nextEventOccurrence(ev, now)
      if (!occ) {
        store.updateEvent(ev.id, { status: 'ended' })
        changed = true
        continue
      }
      const recipients = (): string[] => {
        const set = new Set<string>()
        for (const r of ev.rsvps) {
          if (r.status === 'going' || r.status === 'interested') {
            const row = store.member(r.memberId)
            if (row && !row.banned && !row.left && canViewEvent(r.memberId, ev)) set.add(r.memberId)
          }
        }
        for (const mid of resolveTargets(ev, ev.invitedMemberIds, ev.invitedRoleIds)) {
          const declined = ev.rsvps.some((r) => r.memberId === mid && r.status === 'declined')
          if (!declined) set.add(mid)
        }
        return [...set]
      }
      // 15 minutes before start
      const untilStart = occ.startAt - now
      if (untilStart > 0 && untilStart <= REMINDER_SOON_MS && !store.hasReminderSent(ev.id, occ.startAt, 'soon')) {
        store.markReminderSent(ev.id, occ.startAt, 'soon', now)
        const targets = recipients()
        if (targets.length) reminders += notifyMembers(ev, targets, 'soon', occ.startAt)
      }
      // Currently live
      if (now >= occ.startAt && now < occ.endAt) {
        if (ev.status !== 'live') {
          store.updateEvent(ev.id, { status: 'live' })
          changed = true
        }
        if (!store.hasReminderSent(ev.id, occ.startAt, 'live')) {
          store.markReminderSent(ev.id, occ.startAt, 'live', now)
          const targets = recipients()
          if (targets.length) reminders += notifyMembers(ev, targets, 'live', occ.startAt)
        }
      } else if (ev.status === 'live') {
        // Occurrence finished, but another occurrence remains in the series -> back to scheduled.
        store.updateEvent(ev.id, { status: 'scheduled' })
        changed = true
      }
    }
    if (changed) broadcastEvents()
    return reminders
  }

  const checkEvery = given.afkCheckIntervalMs === 0 ? 0 : EVENTS_CHECK_EVERY_MS
  const eventsTimer = checkEvery > 0 ? setInterval(() => { checkEvents() }, checkEvery) : null
  eventsTimer?.unref?.()

  return {
    canViewEvent,
    visibleEventsFor,
    broadcastEvents,
    resolveTargets,
    calendarUrlsFor,
    shareUrlFor,
    notifyMembers,
    shareInChannel,
    isPersonalEventFor,
    checkEvents,
    eventsTimer,
  }
}
