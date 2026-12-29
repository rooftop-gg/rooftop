/** HTTP iCalendar (`.ics` / `webcal://`) endpoints for subscribing to server or personal Rooftop event feeds. */

import { buildCalendarFeedIcs, buildEventIcs } from '../../../shared/events'
import type { Place } from '../types'

const ICS_HEADERS = {
  'Content-Type': 'text/calendar; charset=utf-8',
  'Cache-Control': 'private, max-age=60',
  'Access-Control-Allow-Origin': '*',
}

export const calendarAnswers = (place: Place) => {
  const { store } = place

  const resolveMember = (url: URL): string | null => {
    const token = url.searchParams.get('token')?.trim() ?? ''
    if (!token) return null
    const memberId = store.memberForCalendarToken(token)
    if (!memberId) return null
    const row = store.member(memberId)
    if (!row || row.banned || row.left) return null
    return memberId
  }

  const calendar = (request: Request, url: URL, pathname: string): Response => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 })
    }
    const memberId = resolveMember(url)
    if (!memberId) return new Response('Unauthorized', { status: 401 })

    const origin = url.origin
    const placeName = place.page.info().name
    const placeSlug = place.given.slug
    const channelNameOf = (cid: string): string | undefined => store.channel(cid)?.name

    // Single event download: /api/events/<id>/calendar.ics?token=...
    const singleMatch = /^\/api\/events\/([a-f0-9]{8,32})\/calendar\.ics$/i.exec(pathname)
    if (singleMatch) {
      const ev = store.event(singleMatch[1]!)
      if (!ev || !place.events.canViewEvent(memberId, ev)) return new Response('Not found', { status: 404 })
      const ics = buildEventIcs(ev, {
        placeName,
        placeSlug,
        channelName: ev.channelId ? channelNameOf(ev.channelId) : undefined,
        eventUrl: place.events.shareUrlFor(ev, origin),
      })
      return new Response(request.method === 'HEAD' ? null : ics, {
        headers: {
          ...ICS_HEADERS,
          'Content-Disposition': `attachment; filename="rooftop-event-${ev.id}.ics"`,
        },
      })
    }

    // Feed endpoints: /api/calendar/server.ics or /api/calendar/me.ics
    const isPersonal = pathname === '/api/calendar/me.ics'
    if (!isPersonal && pathname !== '/api/calendar/server.ics') {
      return new Response('Not found', { status: 404 })
    }
    const visible = place.events.visibleEventsFor(memberId).filter((ev) => ev.status !== 'cancelled')
    const memberRoleIds = store.memberRoles(memberId)
    const filtered = isPersonal
      ? visible.filter((ev) => place.events.isPersonalEventFor(memberId, ev, memberRoleIds))
      : visible

    const calendarName = isPersonal ? `${placeName} (Rooftop · Mes événements)` : `${placeName} (Rooftop)`
    const ics = buildCalendarFeedIcs(filtered, {
      calendarName,
      placeName,
      placeSlug,
      channelNameOf,
      eventUrlOf: (ev) => place.events.shareUrlFor(ev, origin),
    })
    return new Response(request.method === 'HEAD' ? null : ics, {
      headers: {
        ...ICS_HEADERS,
        'Content-Disposition': `inline; filename="${isPersonal ? 'rooftop-my-events.ics' : 'rooftop-server-events.ics'}"`,
      },
    })
  }

  return { calendar }
}
