import { describe, expect, test } from 'bun:test'
import {
  buildCalendarFeedIcs, buildEventIcs, buildEventRrule, eventShareUrl, googleCalendarEventUrl,
  googleCalendarSubscribeUrl, outlookCalendarEventUrl, webcalUrl,
} from './events'
import {
  computeEventOccurrences, inviteInLink, nextEventOccurrence, type ServerEvent,
} from './protocol'

const BASE_EVENT: ServerEvent = {
  id: 'abcdef0123456789',
  title: 'Réunion Squad Hebdo',
  description: 'Point produit, démo & prochaines étapes.',
  startAt: Date.UTC(2026, 11, 28, 19, 30, 0),
  endAt: Date.UTC(2026, 11, 28, 20, 30, 0),
  locationKind: 'voice',
  channelId: 'v1',
  recurrence: { freq: 'weekly', count: 5 },
  status: 'scheduled',
  createdBy: 'm1',
  createdAt: Date.UTC(2026, 11, 28, 12, 0, 0),
  invitedMemberIds: ['m2'],
  invitedRoleIds: [],
  rsvps: [{ memberId: 'm1', status: 'going', at: Date.UTC(2026, 11, 28, 12, 0, 0) }],
}

describe('shared/events recurrence, iCalendar & external calendar links', () => {
  test('computes weekly, biweekly, monthly occurrences and skips cancelled dates', () => {
    const occs = computeEventOccurrences(BASE_EVENT, 0, 10)
    expect(occs).toHaveLength(5)
    expect(occs[0]!.startAt).toBe(BASE_EVENT.startAt)
    expect(occs[1]!.startAt).toBe(BASE_EVENT.startAt + 7 * 86_400_000)

    // Cancel the second occurrence
    const withCancel: ServerEvent = {
      ...BASE_EVENT,
      recurrence: { ...BASE_EVENT.recurrence!, cancelledDates: [occs[1]!.startAt] },
    }
    const filtered = computeEventOccurrences(withCancel, 0, 10)
    expect(filtered).toHaveLength(4)
    expect(filtered.some((o) => o.startAt === occs[1]!.startAt)).toBe(false)

    // Monthly clamping: Jan 31 -> Feb 28 (2027 is not a leap year)
    const monthly: ServerEvent = {
      ...BASE_EVENT,
      startAt: Date.UTC(2027, 0, 31, 18, 0, 0),
      endAt: Date.UTC(2027, 0, 31, 19, 0, 0),
      recurrence: { freq: 'monthly', count: 3 },
    }
    const mOccs = computeEventOccurrences(monthly, 0, 5)
    expect(mOccs.map((o) => new Date(o.startAt).toISOString())).toEqual([
      '2027-01-31T18:00:00.000Z',
      '2027-02-28T18:00:00.000Z',
      '2027-03-31T18:00:00.000Z',
    ])

    // Next occurrence after the first ended
    const next = nextEventOccurrence(BASE_EVENT, BASE_EVENT.endAt + 1000)
    expect(next?.startAt).toBe(BASE_EVENT.startAt + 7 * 86_400_000)
  })

  test('builds valid RFC 5545 .ics single event and subscription feeds with RRULE, EXDATE, VALARM', () => {
    expect(buildEventRrule({ freq: 'biweekly', count: 4 })).toBe('FREQ=WEEKLY;INTERVAL=2;COUNT=4')
    const ics = buildEventIcs(BASE_EVENT, {
      placeName: 'Night Squad',
      placeSlug: 'squad',
      channelName: 'Vocal général',
      eventUrl: 'https://rooftop.gg/i/squad#e=abcdef0123456789',
      nowMs: Date.UTC(2026, 11, 28, 12, 0, 0),
    })
    expect(ics).toContain('BEGIN:VCALENDAR\r\n')
    expect(ics).toContain('BEGIN:VEVENT\r\n')
    expect(ics).toContain('UID:rooftop-event-abcdef0123456789@squad.rooftop.gg')
    expect(ics).toContain('DTSTART:20261228T193000Z')
    expect(ics).toContain('DTEND:20261228T203000Z')
    expect(ics).toContain('RRULE:FREQ=WEEKLY;COUNT=5')
    expect(ics).toContain('TRIGGER:-PT15M')
    expect(ics).toContain('END:VCALENDAR\r\n')

    const feed = buildCalendarFeedIcs([BASE_EVENT], {
      calendarName: 'Night Squad (Rooftop)',
      placeName: 'Night Squad',
      placeSlug: 'squad',
      channelNameOf: () => 'Vocal général',
    })
    expect(feed).toContain('X-WR-CALNAME:Night Squad (Rooftop)')
    expect(feed).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT15M')
  })

  test('generates Google Calendar, Outlook, webcal:// subscription links and parses event share links', () => {
    const gcal = googleCalendarEventUrl(BASE_EVENT, {
      placeName: 'Night Squad',
      channelName: 'Vocal général',
      eventUrl: 'https://rooftop.gg/i/squad#e=abcdef0123456789',
    })
    expect(gcal).toContain('https://calendar.google.com/calendar/render?')
    expect(gcal).toContain('action=TEMPLATE')
    expect(gcal).toContain('RRULE%3AFREQ%3DWEEKLY%3BCOUNT%3D5')

    const outlook = outlookCalendarEventUrl(BASE_EVENT, { placeName: 'Night Squad' })
    expect(outlook).toContain('https://outlook.live.com/calendar/0/action/compose?')

    const icsUrl = 'https://squad.rooftop.gg/api/calendar/me.ics?token=abc123'
    expect(webcalUrl(icsUrl)).toBe('webcal://squad.rooftop.gg/api/calendar/me.ics?token=abc123')
    expect(googleCalendarSubscribeUrl(icsUrl)).toContain('https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2F')

    const share = eventShareUrl({ base: 'https://squad.rooftop.gg', placeSlug: 'squad', site: 'https://rooftop.gg', eventId: BASE_EVENT.id })
    expect(share).toBe('https://rooftop.gg/i/squad#e=abcdef0123456789')
    const parsed = inviteInLink(share)
    expect(parsed?.kind).toBe('event')
    expect(parsed?.eventId).toBe(BASE_EVENT.id)
    expect(parsed?.place).toBe('squad')
  })
})
