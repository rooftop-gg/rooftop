/** WebSocket message handlers for scheduled server events. */

import {
  clampEventTimes, cleanEventDescription, cleanEventIdList, cleanEventLocation, cleanEventRecurrence,
  cleanEventTitle, EVENT_CANCELLED_DATES_MAX, EVENT_INVITE_MEMBERS_MAX, EVENT_INVITE_ROLES_MAX, EVENTS_MAX,
  isEventRsvpStatus, isEventStatus, nextEventOccurrence, type EventLocationKind,
} from '../../../shared/protocol'
import type { Handlers, Place } from '../types'

type EventHandlers = Pick<
  Handlers,
  'events' | 'event_create' | 'event_update' | 'event_delete' | 'event_rsvp' | 'event_invite' | 'event_calendar_token'
>

export const eventsMessages = (place: Place): EventHandlers => {
  const { given, store, tell, fail } = place

  const canManage = (memberId: string): boolean => Boolean(place.rights.placeCaps(memberId).manageEvents)

  return {
    events({ ws, id }) {
      tell(ws, { t: 'events', events: place.events.visibleEventsFor(id) })
    },

    event_create({ ws, id }, message) {
      if (!canManage(id)) return fail(ws, 'forbidden')
      if (store.eventCount() >= EVENTS_MAX) return fail(ws, 'events_max')
      const title = cleanEventTitle(message.title)
      if (!title) return fail(ws, 'bad')
      const times = clampEventTimes(message.startAt, message.endAt)
      if (!times) return fail(ws, 'bad')
      const locationKind: EventLocationKind = message.locationKind === 'external' ? 'external' : 'voice'
      let channelId: string | undefined
      let location: string | undefined
      if (locationKind === 'voice') {
        const ch = message.channelId ? store.channel(message.channelId) : store.channels().find((c) => c.kind === 'voice')
        if (!ch || ch.kind !== 'voice' || !place.rights.mayIn(id, ch.id)) return fail(ws, 'bad')
        channelId = ch.id
      } else {
        location = cleanEventLocation(message.location)
        if (!location) return fail(ws, 'bad')
      }
      const description = cleanEventDescription(message.description)
      const recurrence = cleanEventRecurrence(message.recurrence)
      const invitedMemberIds = cleanEventIdList(message.invitedMemberIds, EVENT_INVITE_MEMBERS_MAX)
      const invitedRoleIds = cleanEventIdList(message.invitedRoleIds, EVENT_INVITE_ROLES_MAX)
      const created = store.createEvent({
        title,
        description,
        startAt: times.startAt,
        endAt: times.endAt,
        locationKind,
        channelId,
        location,
        recurrence,
        createdBy: id,
        invitedMemberIds,
        invitedRoleIds,
      })
      place.events.broadcastEvents()
      if (invitedMemberIds.length || invitedRoleIds.length) {
        const targets = place.events.resolveTargets(created, invitedMemberIds, invitedRoleIds, id)
        if (targets.length) {
          const occStart = nextEventOccurrence(created)?.startAt ?? created.startAt
          place.events.notifyMembers(created, targets, 'invited', occStart, id)
        }
      }
      if (message.shareChannelId) {
        place.events.shareInChannel(created, message.shareChannelId, id, ws.data.origin)
      }
      given.onTelemetry?.('feat_event', 'event_create')
    },

    event_update({ ws, id }, message) {
      if (!canManage(id)) return fail(ws, 'forbidden')
      const existing = store.event(message.id)
      if (!existing) return fail(ws, 'bad')

      // Cancel a single occurrence of a recurring series without deleting the series.
      if (typeof message.cancelOccurrenceAt === 'number' && Number.isFinite(message.cancelOccurrenceAt)) {
        if (!existing.recurrence || existing.recurrence.freq === 'none') {
          store.updateEvent(existing.id, { status: 'cancelled' })
          place.events.broadcastEvents()
          return
        }
        const dates = new Set(existing.recurrence.cancelledDates ?? [])
        dates.add(Math.floor(message.cancelOccurrenceAt))
        const sorted = [...dates].sort((a, b) => a - b).slice(0, EVENT_CANCELLED_DATES_MAX)
        store.updateEvent(existing.id, { recurrence: { ...existing.recurrence, cancelledDates: sorted } })
        place.events.broadcastEvents()
        return
      }

      const patch: Parameters<typeof store.updateEvent>[1] = {}
      if (message.title !== undefined) {
        const title = cleanEventTitle(message.title)
        if (!title) return fail(ws, 'bad')
        patch.title = title
      }
      if (message.description !== undefined) patch.description = cleanEventDescription(message.description)
      if (message.startAt !== undefined || message.endAt !== undefined) {
        const times = clampEventTimes(message.startAt ?? existing.startAt, message.endAt ?? existing.endAt)
        if (!times) return fail(ws, 'bad')
        patch.startAt = times.startAt
        patch.endAt = times.endAt
      }
      const nextLocationKind: EventLocationKind = message.locationKind !== undefined
        ? (message.locationKind === 'external' ? 'external' : 'voice')
        : existing.locationKind
      if (message.locationKind !== undefined) patch.locationKind = nextLocationKind
      if (nextLocationKind === 'voice') {
        if (message.channelId !== undefined || message.locationKind === 'voice') {
          const cid = message.channelId ?? existing.channelId
          const ch = cid ? store.channel(cid) : store.channels().find((c) => c.kind === 'voice')
          if (!ch || ch.kind !== 'voice' || !place.rights.mayIn(id, ch.id)) return fail(ws, 'bad')
          patch.channelId = ch.id
          patch.location = ''
        }
      } else {
        if (message.location !== undefined || message.locationKind === 'external') {
          const loc = cleanEventLocation(message.location ?? existing.location)
          if (!loc) return fail(ws, 'bad')
          patch.location = loc
          patch.channelId = null
        }
      }
      if (message.recurrence === null) {
        patch.recurrence = null
      } else if (message.recurrence !== undefined) {
        patch.recurrence = cleanEventRecurrence(message.recurrence) ?? null
      }
      if (message.status !== undefined) {
        if (!isEventStatus(message.status)) return fail(ws, 'bad')
        patch.status = message.status
      }
      if (message.invitedMemberIds !== undefined) {
        patch.invitedMemberIds = cleanEventIdList(message.invitedMemberIds, EVENT_INVITE_MEMBERS_MAX)
      }
      if (message.invitedRoleIds !== undefined) {
        patch.invitedRoleIds = cleanEventIdList(message.invitedRoleIds, EVENT_INVITE_ROLES_MAX)
      }
      store.updateEvent(existing.id, patch)
      place.events.broadcastEvents()
    },

    event_delete({ ws, id }, message) {
      if (!canManage(id)) return fail(ws, 'forbidden')
      if (!store.deleteEvent(message.id)) return fail(ws, 'bad')
      place.events.broadcastEvents()
    },

    event_rsvp({ ws, id }, message) {
      const existing = store.event(message.id)
      if (!existing || !place.events.canViewEvent(id, existing)) return fail(ws, 'bad')
      if (message.status !== 'none' && !isEventRsvpStatus(message.status)) return fail(ws, 'bad')
      store.setEventRsvp(existing.id, id, message.status)
      place.events.broadcastEvents()
      given.onTelemetry?.('feat_event', 'event_rsvp')
    },

    event_invite({ ws, id }, message) {
      const existing = store.event(message.id)
      if (!existing || !place.events.canViewEvent(id, existing)) return fail(ws, 'bad')
      // Any member who can view the event may share it in a writable text channel; targeted member/role invites require staff.
      if (message.channelId) {
        const ok = place.events.shareInChannel(existing, message.channelId, id, ws.data.origin)
        if (!ok) return fail(ws, 'forbidden')
        given.onTelemetry?.('feat_event', 'event_share')
      }
      const addMembers = cleanEventIdList(message.memberIds, EVENT_INVITE_MEMBERS_MAX)
      const addRoles = cleanEventIdList(message.roleIds, EVENT_INVITE_ROLES_MAX)
      if (addMembers.length || addRoles.length) {
        if (!canManage(id)) return fail(ws, 'forbidden')
        const mergedMembers = cleanEventIdList([...existing.invitedMemberIds, ...addMembers], EVENT_INVITE_MEMBERS_MAX)
        const mergedRoles = cleanEventIdList([...existing.invitedRoleIds, ...addRoles], EVENT_INVITE_ROLES_MAX)
        const updated = store.updateEvent(existing.id, { invitedMemberIds: mergedMembers, invitedRoleIds: mergedRoles })
        place.events.broadcastEvents()
        if (updated) {
          const targets = place.events.resolveTargets(updated, addMembers, addRoles, id)
          if (targets.length) {
            const occStart = nextEventOccurrence(updated)?.startAt ?? updated.startAt
            place.events.notifyMembers(updated, targets, 'invited', occStart, id)
          }
        }
        given.onTelemetry?.('feat_event', 'event_invite')
      }
    },

    event_calendar_token({ ws, id }, message) {
      const urls = place.events.calendarUrlsFor(id, ws.data.origin, Boolean(message.rotate))
      tell(ws, { t: 'event_calendar', ...urls })
      given.onTelemetry?.('feat_event', 'event_calendar')
    },
  }
}
