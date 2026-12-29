/**
 * Calendar interoperability for Rooftop server events:
 * - RFC 5545 iCalendar (`.ics`) single-event and live subscription feed generator (`webcal://`)
 * - One-click external calendar links (Google Calendar, Outlook Web, Apple/webcal) with zero OAuth dependency
 * - Shareable event deep-links (`/i/<place>#e=<eventId>` or `/join#e=<eventId>`)
 */

import type { EventRecurrence, ServerEvent } from './protocol/events'

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** Format epoch ms as UTC iCalendar timestamp `YYYYMMDDTHHMMSSZ`. */
export function formatIcsUtc(ms: number): string {
  const d = new Date(ms)
  return (
    `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`
    + `T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`
  )
}

/** Escape text values per RFC 5545 Section 3.3.11. */
export function escapeIcsText(raw: string): string {
  return raw
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n')
}

/** Fold long iCalendar content lines at 75 octets using CRLF + single space per RFC 5545 Section 3.1. */
function foldIcsLine(line: string): string {
  if (line.length <= 75) return line
  const parts: string[] = []
  let rest = line
  let first = true
  while (rest.length > 0) {
    const max = first ? 75 : 74
    parts.push((first ? '' : ' ') + rest.slice(0, max))
    rest = rest.slice(max)
    first = false
  }
  return parts.join('\r\n')
}

/** Build an RFC 5545 RRULE value (without the `RRULE:` prefix), or null for non-recurring events. */
export function buildEventRrule(rec: EventRecurrence | undefined): string | null {
  if (!rec || rec.freq === 'none') return null
  const parts: string[] = []
  if (rec.freq === 'daily') parts.push('FREQ=DAILY')
  else if (rec.freq === 'weekly') parts.push('FREQ=WEEKLY')
  else if (rec.freq === 'biweekly') parts.push('FREQ=WEEKLY', 'INTERVAL=2')
  else if (rec.freq === 'monthly') parts.push('FREQ=MONTHLY')
  if (rec.until !== undefined && Number.isFinite(rec.until) && rec.until > 0) {
    parts.push(`UNTIL=${formatIcsUtc(rec.until)}`)
  } else if (rec.count !== undefined && rec.count >= 1) {
    parts.push(`COUNT=${Math.floor(rec.count)}`)
  }
  return parts.join(';')
}

export interface EventIcsContext {
  placeName: string
  placeSlug?: string
  /** Resolved voice channel name when `locationKind === 'voice'`. */
  channelName?: string
  /** Optional deep-link URL back to the event in Rooftop. */
  eventUrl?: string
  nowMs?: number
}

function eventLocationLabel(ev: ServerEvent, ctx: EventIcsContext): string {
  if (ev.locationKind === 'voice') {
    const ch = ctx.channelName?.trim()
    return ch ? `${ctx.placeName} · ${ch}` : ctx.placeName
  }
  return ev.location?.trim() || ctx.placeName
}

function buildVeventLines(ev: ServerEvent, ctx: EventIcsContext): string[] {
  const now = ctx.nowMs ?? Date.now()
  const host = (ctx.placeSlug?.replace(/[^a-z0-9-]/gi, '') || 'server') + '.rooftop.gg'
  const lines: string[] = [
    'BEGIN:VEVENT',
    `UID:rooftop-event-${ev.id}@${host}`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART:${formatIcsUtc(ev.startAt)}`,
    `DTEND:${formatIcsUtc(ev.endAt)}`,
    `SUMMARY:${escapeIcsText(ev.title)}`,
  ]
  const descParts: string[] = []
  if (ev.description.trim()) descParts.push(ev.description.trim())
  if (ctx.eventUrl) descParts.push(ctx.eventUrl)
  if (descParts.length) lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n\n'))}`)
  const loc = eventLocationLabel(ev, ctx)
  if (loc) lines.push(`LOCATION:${escapeIcsText(loc)}`)
  if (ctx.eventUrl) lines.push(`URL:${ctx.eventUrl}`)
  lines.push(`STATUS:${ev.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`)
  const rrule = buildEventRrule(ev.recurrence)
  if (rrule) lines.push(`RRULE:${rrule}`)
  if (ev.recurrence?.cancelledDates?.length) {
    const exdates = ev.recurrence.cancelledDates.map((d) => formatIcsUtc(d)).join(',')
    lines.push(`EXDATE:${exdates}`)
  }
  // 15-minute built-in reminder for native calendar apps (Apple, Google, Outlook, Thunderbird).
  if (ev.status !== 'cancelled') {
    lines.push(
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'TRIGGER:-PT15M',
      `DESCRIPTION:${escapeIcsText(ev.title)}`,
      'END:VALARM',
    )
  }
  lines.push('END:VEVENT')
  return lines
}

/** Generate a complete RFC 5545 `.ics` file for a single event. */
export function buildEventIcs(ev: ServerEvent, ctx: EventIcsContext): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Rooftop//Server Events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(ctx.placeName)}`,
    ...buildVeventLines(ev, ctx),
    'END:VCALENDAR',
  ]
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`
}

/** Generate a complete RFC 5545 `.ics` subscription feed for multiple events. */
export function buildCalendarFeedIcs(
  events: readonly ServerEvent[],
  opts: {
    calendarName: string
    placeName: string
    placeSlug?: string
    channelNameOf?: (channelId: string) => string | undefined
    eventUrlOf?: (ev: ServerEvent) => string | undefined
    nowMs?: number
  },
): string {
  const now = opts.nowMs ?? Date.now()
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Rooftop//Server Events//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(opts.calendarName)}`,
    'REFRESH-INTERVAL;VALUE=DURATION:PT15M',
    'X-PUBLISHED-TTL:PT15M',
  ]
  for (const ev of events) {
    const ctx: EventIcsContext = {
      placeName: opts.placeName,
      placeSlug: opts.placeSlug,
      channelName: ev.channelId ? opts.channelNameOf?.(ev.channelId) : undefined,
      eventUrl: opts.eventUrlOf?.(ev),
      nowMs: now,
    }
    lines.push(...buildVeventLines(ev, ctx))
  }
  lines.push('END:VCALENDAR')
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`
}

/** One-click "Add to Google Calendar" URL for a single event (supports recurring series via `recur=RRULE:...`, zero OAuth). */
export function googleCalendarEventUrl(ev: ServerEvent, ctx: EventIcsContext): string {
  const startAt = ev.nextStartAt ?? ev.startAt
  const endAt = ev.nextEndAt ?? ev.endAt
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: ev.title,
    dates: `${formatIcsUtc(startAt)}/${formatIcsUtc(endAt)}`,
  })
  const detailsParts: string[] = []
  if (ev.description.trim()) detailsParts.push(ev.description.trim())
  if (ctx.eventUrl) detailsParts.push(ctx.eventUrl)
  if (detailsParts.length) params.set('details', detailsParts.join('\n\n'))
  const loc = eventLocationLabel(ev, ctx)
  if (loc) params.set('location', loc)
  const rrule = buildEventRrule(ev.recurrence)
  if (rrule) params.set('recur', `RRULE:${rrule}`)
  return `https://calendar.google.com/calendar/render?${params.toString()}`
}

/** One-click "Add to Outlook.com Calendar" URL for a single event. */
export function outlookCalendarEventUrl(ev: ServerEvent, ctx: EventIcsContext): string {
  const startAt = ev.nextStartAt ?? ev.startAt
  const endAt = ev.nextEndAt ?? ev.endAt
  const params = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: ev.title,
    startdt: new Date(startAt).toISOString(),
    enddt: new Date(endAt).toISOString(),
  })
  const bodyParts: string[] = []
  if (ev.description.trim()) bodyParts.push(ev.description.trim())
  if (ctx.eventUrl) bodyParts.push(ctx.eventUrl)
  if (bodyParts.length) params.set('body', bodyParts.join('\n\n'))
  const loc = eventLocationLabel(ev, ctx)
  if (loc) params.set('location', loc)
  return `https://outlook.live.com/calendar/0/action/compose?${params.toString()}`
}

/** Convert an `https://` or `http://` `.ics` subscription feed URL into a `webcal://` URL (opens Apple Calendar, Outlook, Thunderbird…). */
export function webcalUrl(icsHttpUrl: string): string {
  return icsHttpUrl.replace(/^https?:\/\//i, 'webcal://')
}

/** One-click "Subscribe in Google Calendar" URL for a live `.ics` feed (uses the user's logged-in Google account, zero OAuth). */
export function googleCalendarSubscribeUrl(icsHttpUrl: string): string {
  return `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcalUrl(icsHttpUrl))}`
}

/** Build a canonical shareable deep-link to a server event (`/i/<place>#e=<id>` or `/join#e=<id>`). */
export function eventShareUrl(opts: { base: string; placeSlug?: string; inviteKey?: string; eventId: string; site?: string }): string {
  const params = new URLSearchParams()
  if (opts.inviteKey) params.set('i', opts.inviteKey)
  params.set('e', opts.eventId)
  const hash = `#${params.toString()}`
  if (opts.placeSlug && opts.site) {
    return `${opts.site.replace(/\/$/, '')}/i/${opts.placeSlug}${hash}`
  }
  return `${opts.base.replace(/\/$/, '')}/join${hash}`
}
