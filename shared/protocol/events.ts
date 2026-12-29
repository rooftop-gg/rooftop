/** Scheduled server events: types, bounds, sanitization, and recurring occurrence computation. */

export const EVENTS_MAX = 100
export const EVENT_TITLE_MAX = 100
export const EVENT_DESC_MAX = 1000
export const EVENT_LOCATION_MAX = 200
export const EVENT_DURATION_MIN_MS = 5 * 60_000
export const EVENT_DURATION_DEFAULT_MS = 60 * 60_000
export const EVENT_DURATION_MAX_MS = 7 * 24 * 60 * 60_000
export const EVENT_RECURRENCE_COUNT_MAX = 100
export const EVENT_INVITE_MEMBERS_MAX = 200
export const EVENT_INVITE_ROLES_MAX = 32
export const EVENT_CANCELLED_DATES_MAX = 120

export type EventLocationKind = 'voice' | 'external'
export type EventRecurrenceFreq = 'none' | 'daily' | 'weekly' | 'biweekly' | 'monthly'
export type EventStatus = 'scheduled' | 'live' | 'ended' | 'cancelled'
export type EventRsvpStatus = 'going' | 'interested' | 'declined'
export type EventReminderPhase = 'invited' | 'soon' | 'live'

export interface EventRecurrence {
  freq: EventRecurrenceFreq
  /** Optional inclusive end timestamp (ms) after which no new occurrence starts. */
  until?: number
  /** Optional maximum total number of occurrences (1..EVENT_RECURRENCE_COUNT_MAX). */
  count?: number
  /** Timestamps (`startAt` ms) of individually cancelled occurrences within this series. */
  cancelledDates?: number[]
}

export interface EventRsvp {
  memberId: string
  status: EventRsvpStatus
  at: number
}

export interface ServerEvent {
  id: string
  title: string
  description: string
  /** Base start timestamp (ms) of the event (or first occurrence of a recurring series). */
  startAt: number
  /** Base end timestamp (ms) of the first occurrence (`endAt - startAt` is the occurrence duration). */
  endAt: number
  locationKind: EventLocationKind
  /** Voice channel ID when `locationKind === 'voice'`. */
  channelId?: string
  /** External address or URL when `locationKind === 'external'`. */
  location?: string
  /** Optional recurrence rule for a series of occurrences. */
  recurrence?: EventRecurrence
  status: EventStatus
  createdBy: string
  createdAt: number
  /** Explicitly invited member IDs (notified on invite & reminders). */
  invitedMemberIds: string[]
  /** Explicitly invited role IDs (their members are notified on invite & reminders). */
  invitedRoleIds: string[]
  /** Member RSVP responses (`going`, `interested`, `declined`). */
  rsvps: EventRsvp[]
  /** Computed next active or upcoming occurrence start timestamp (ms), when applicable. */
  nextStartAt?: number
  /** Computed next active or upcoming occurrence end timestamp (ms), when applicable. */
  nextEndAt?: number
}

export interface EventOccurrence {
  startAt: number
  endAt: number
  index: number
}

const VALID_FREQS = new Set<EventRecurrenceFreq>(['none', 'daily', 'weekly', 'biweekly', 'monthly'])
const VALID_RSVP = new Set<EventRsvpStatus>(['going', 'interested', 'declined'])
const VALID_STATUS = new Set<EventStatus>(['scheduled', 'live', 'ended', 'cancelled'])

export function isEventRecurrenceFreq(raw: unknown): raw is EventRecurrenceFreq {
  return typeof raw === 'string' && VALID_FREQS.has(raw as EventRecurrenceFreq)
}

export function isEventRsvpStatus(raw: unknown): raw is EventRsvpStatus {
  return typeof raw === 'string' && VALID_RSVP.has(raw as EventRsvpStatus)
}

export function isEventStatus(raw: unknown): raw is EventStatus {
  return typeof raw === 'string' && VALID_STATUS.has(raw as EventStatus)
}

export function cleanEventTitle(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, EVENT_TITLE_MAX)
}

export function cleanEventDescription(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .slice(0, EVENT_DESC_MAX)
}

export function cleanEventLocation(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, EVENT_LOCATION_MAX)
}

export function cleanEventIdList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || id.length > 64 || seen.has(id)) continue
    seen.add(id)
    out.push(id)
    if (out.length >= max) break
  }
  return out
}

export function cleanEventRecurrence(raw: unknown): EventRecurrence | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const freq = isEventRecurrenceFreq(obj.freq) ? obj.freq : 'none'
  if (freq === 'none') return undefined
  const out: EventRecurrence = { freq }
  if (typeof obj.until === 'number' && Number.isFinite(obj.until) && obj.until > 0) {
    out.until = Math.floor(obj.until)
  }
  if (typeof obj.count === 'number' && Number.isFinite(obj.count) && obj.count >= 1) {
    out.count = Math.min(EVENT_RECURRENCE_COUNT_MAX, Math.max(1, Math.floor(obj.count)))
  }
  if (Array.isArray(obj.cancelledDates)) {
    const dates: number[] = []
    const seen = new Set<number>()
    for (const d of obj.cancelledDates) {
      if (typeof d !== 'number' || !Number.isFinite(d) || d <= 0) continue
      const n = Math.floor(d)
      if (seen.has(n)) continue
      seen.add(n)
      dates.push(n)
      if (dates.length >= EVENT_CANCELLED_DATES_MAX) break
    }
    dates.sort((a, b) => a - b)
    if (dates.length) out.cancelledDates = dates
  }
  return out
}

export function clampEventTimes(startAtRaw: unknown, endAtRaw: unknown): { startAt: number; endAt: number } | null {
  const startAt = typeof startAtRaw === 'number' && Number.isFinite(startAtRaw) ? Math.floor(startAtRaw) : NaN
  if (!Number.isFinite(startAt) || startAt <= 0) return null
  let endAt = typeof endAtRaw === 'number' && Number.isFinite(endAtRaw) ? Math.floor(endAtRaw) : startAt + EVENT_DURATION_DEFAULT_MS
  const duration = endAt - startAt
  if (duration < EVENT_DURATION_MIN_MS) endAt = startAt + EVENT_DURATION_MIN_MS
  else if (duration > EVENT_DURATION_MAX_MS) endAt = startAt + EVENT_DURATION_MAX_MS
  return { startAt, endAt }
}

/** Add `months` calendar months in UTC, clamping the day-of-month to the target month's length (e.g. Jan 31 -> Feb 28). */
function addMonthsUtc(baseMs: number, months: number): number {
  const base = new Date(baseMs)
  const targetYear = base.getUTCFullYear() + Math.floor((base.getUTCMonth() + months) / 12)
  const targetMonth = ((base.getUTCMonth() + months) % 12 + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  const day = Math.min(base.getUTCDate(), lastDay)
  return Date.UTC(
    targetYear,
    targetMonth,
    day,
    base.getUTCHours(),
    base.getUTCMinutes(),
    base.getUTCSeconds(),
    base.getUTCMilliseconds(),
  )
}

function occurrenceStartAt(baseStartAt: number, freq: EventRecurrenceFreq, index: number): number {
  if (index <= 0 || freq === 'none') return baseStartAt
  const DAY = 86_400_000
  if (freq === 'daily') return baseStartAt + index * DAY
  if (freq === 'weekly') return baseStartAt + index * 7 * DAY
  if (freq === 'biweekly') return baseStartAt + index * 14 * DAY
  return addMonthsUtc(baseStartAt, index)
}

/**
 * Compute up to `limit` non-cancelled occurrences whose `endAt > afterMs` (default: all from the beginning).
 * Always bounded so infinite series never hang.
 */
export function computeEventOccurrences(
  ev: Pick<ServerEvent, 'startAt' | 'endAt' | 'recurrence' | 'status'>,
  afterMs = 0,
  limit = 10,
): EventOccurrence[] {
  if (ev.status === 'cancelled') return []
  const duration = Math.max(EVENT_DURATION_MIN_MS, ev.endAt - ev.startAt)
  const rec = ev.recurrence
  if (!rec || rec.freq === 'none') {
    if (ev.endAt > afterMs) return [{ startAt: ev.startAt, endAt: ev.startAt + duration, index: 0 }]
    return []
  }
  const cancelled = new Set(rec.cancelledDates ?? [])
  const maxCount = rec.count ?? EVENT_RECURRENCE_COUNT_MAX * 4
  const until = rec.until
  const out: EventOccurrence[] = []
  let startIndex = 0
  // Fast-forward index when the series started well before `afterMs`.
  if (afterMs > ev.startAt + duration && rec.freq !== 'monthly') {
    const stepMs = rec.freq === 'daily' ? 86_400_000 : rec.freq === 'weekly' ? 7 * 86_400_000 : 14 * 86_400_000
    startIndex = Math.max(0, Math.floor((afterMs - ev.startAt - duration) / stepMs))
  } else if (afterMs > ev.startAt + duration && rec.freq === 'monthly') {
    const base = new Date(ev.startAt)
    const after = new Date(afterMs - duration)
    startIndex = Math.max(0, (after.getUTCFullYear() - base.getUTCFullYear()) * 12 + (after.getUTCMonth() - base.getUTCMonth()) - 1)
  }
  const hardCap = Math.min(maxCount, startIndex + Math.max(limit * 4, 200))
  for (let idx = startIndex; idx < hardCap && out.length < limit; idx += 1) {
    const s = occurrenceStartAt(ev.startAt, rec.freq, idx)
    if (until !== undefined && s > until) break
    const e = s + duration
    if (e <= afterMs) continue
    if (cancelled.has(s)) continue
    out.push({ startAt: s, endAt: e, index: idx })
  }
  return out
}

/** Return the currently live or next upcoming occurrence of an event, or null if none remain. */
export function nextEventOccurrence(
  ev: Pick<ServerEvent, 'startAt' | 'endAt' | 'recurrence' | 'status'>,
  nowMs = Date.now(),
): EventOccurrence | null {
  if (ev.status === 'cancelled' || ev.status === 'ended') return null
  return computeEventOccurrences(ev, nowMs, 1)[0] ?? null
}

/** Populate `nextStartAt` / `nextEndAt` on an event snapshot for a given reference time. */
export function withNextOccurrence(ev: ServerEvent, nowMs = Date.now()): ServerEvent {
  const next = nextEventOccurrence(ev, nowMs)
  if (!next) {
    const { nextStartAt: _s, nextEndAt: _e, ...rest } = ev
    return rest
  }
  return { ...ev, nextStartAt: next.startAt, nextEndAt: next.endAt }
}

/** True when the event is scheduled or currently live with an active/future occurrence. */
export function isEventUpcomingOrLive(ev: ServerEvent, nowMs = Date.now()): boolean {
  if (ev.status === 'cancelled' || ev.status === 'ended') return false
  if (ev.status === 'live') return true
  return nextEventOccurrence(ev, nowMs) !== null
}
