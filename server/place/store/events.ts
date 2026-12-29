/** Scheduled server events, RSVPs, personal iCalendar tokens, and reminder deduplication in SQLite. */

import { createHash, randomBytes } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import {
  cleanEventIdList, cleanEventRecurrence, EVENT_INVITE_MEMBERS_MAX, EVENT_INVITE_ROLES_MAX, isEventRsvpStatus,
  isEventStatus, type EventLocationKind, type EventRecurrence, type EventReminderPhase, type EventRsvp,
  type EventRsvpStatus, type EventStatus, type ServerEvent,
} from '../../../shared/protocol'

interface EventDbRow {
  id: string
  title: string
  description: string
  start_at: number
  end_at: number
  location_kind: string
  channel_id: string | null
  location: string
  recurrence_json: string | null
  status: string
  created_by: string
  created_at: number
  invited_members_json: string
  invited_roles_json: string
}

interface RsvpDbRow {
  event_id: string
  member_id: string
  status: string
  at: number
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function parseJsonArray(raw: string | null | undefined, max: number): string[] {
  if (!raw) return []
  try { return cleanEventIdList(JSON.parse(raw), max) } catch { return [] }
}

function parseRecurrence(raw: string | null | undefined): EventRecurrence | undefined {
  if (!raw) return undefined
  try { return cleanEventRecurrence(JSON.parse(raw)) } catch { return undefined }
}

export interface EventCreateInput {
  title: string
  description: string
  startAt: number
  endAt: number
  locationKind: EventLocationKind
  channelId?: string
  location?: string
  recurrence?: EventRecurrence
  createdBy: string
  invitedMemberIds?: string[]
  invitedRoleIds?: string[]
  createdAt?: number
}

export interface EventUpdatePatch {
  title?: string
  description?: string
  startAt?: number
  endAt?: number
  locationKind?: EventLocationKind
  channelId?: string | null
  location?: string
  recurrence?: EventRecurrence | null
  status?: EventStatus
  invitedMemberIds?: string[]
  invitedRoleIds?: string[]
}

export function eventsPart(db: Database) {
  const rsvpsByEvent = (): Map<string, EventRsvp[]> => {
    const rows = db.query('SELECT event_id, member_id, status, at FROM event_rsvps ORDER BY at ASC').all() as RsvpDbRow[]
    const map = new Map<string, EventRsvp[]>()
    for (const r of rows) {
      if (!isEventRsvpStatus(r.status)) continue
      let list = map.get(r.event_id)
      if (!list) { list = []; map.set(r.event_id, list) }
      list.push({ memberId: r.member_id, status: r.status, at: r.at })
    }
    return map
  }

  const rowToEvent = (row: EventDbRow, rsvps: EventRsvp[]): ServerEvent => {
    const locationKind: EventLocationKind = row.location_kind === 'external' ? 'external' : 'voice'
    const recurrence = parseRecurrence(row.recurrence_json)
    const status: EventStatus = isEventStatus(row.status) ? row.status : 'scheduled'
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      startAt: row.start_at,
      endAt: row.end_at,
      locationKind,
      ...(locationKind === 'voice' && row.channel_id ? { channelId: row.channel_id } : {}),
      ...(locationKind === 'external' && row.location ? { location: row.location } : {}),
      ...(recurrence ? { recurrence } : {}),
      status,
      createdBy: row.created_by,
      createdAt: row.created_at,
      invitedMemberIds: parseJsonArray(row.invited_members_json, EVENT_INVITE_MEMBERS_MAX),
      invitedRoleIds: parseJsonArray(row.invited_roles_json, EVENT_INVITE_ROLES_MAX),
      rsvps,
    }
  }

  const events = (): ServerEvent[] => {
    const rows = db.query('SELECT * FROM events ORDER BY start_at ASC, created_at ASC').all() as EventDbRow[]
    const rsvps = rsvpsByEvent()
    return rows.map((row) => rowToEvent(row, rsvps.get(row.id) ?? []))
  }

  const event = (id: string): ServerEvent | null => {
    const row = db.query('SELECT * FROM events WHERE id = ?').get(id) as EventDbRow | null
    if (!row) return null
    const rsvps = (db.query('SELECT event_id, member_id, status, at FROM event_rsvps WHERE event_id = ? ORDER BY at ASC').all(id) as RsvpDbRow[])
      .filter((r) => isEventRsvpStatus(r.status))
      .map((r) => ({ memberId: r.member_id, status: r.status as EventRsvpStatus, at: r.at }))
    return rowToEvent(row, rsvps)
  }

  const eventCount = (): number =>
    (db.query('SELECT COUNT(*) AS n FROM events WHERE status IN (?, ?)').get('scheduled', 'live') as { n: number } | null)?.n ?? 0

  const createEvent = (input: EventCreateInput): ServerEvent => {
    const id = randomBytes(8).toString('hex')
    const now = input.createdAt ?? Date.now()
    const invitedMembers = cleanEventIdList(input.invitedMemberIds, EVENT_INVITE_MEMBERS_MAX)
    const invitedRoles = cleanEventIdList(input.invitedRoleIds, EVENT_INVITE_ROLES_MAX)
    const rec = cleanEventRecurrence(input.recurrence)
    db.query(`
      INSERT INTO events (
        id, title, description, start_at, end_at, location_kind, channel_id, location,
        recurrence_json, status, created_by, created_at, invited_members_json, invited_roles_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?)
    `).run(
      id,
      input.title,
      input.description,
      input.startAt,
      input.endAt,
      input.locationKind,
      input.locationKind === 'voice' ? (input.channelId ?? null) : null,
      input.locationKind === 'external' ? (input.location ?? '') : '',
      rec ? JSON.stringify(rec) : null,
      input.createdBy,
      now,
      JSON.stringify(invitedMembers),
      JSON.stringify(invitedRoles),
    )
    // Creator automatically marks themselves as going.
    db.query('INSERT OR REPLACE INTO event_rsvps (event_id, member_id, status, at) VALUES (?, ?, ?, ?)').run(id, input.createdBy, 'going', now)
    return event(id)!
  }

  const updateEvent = (id: string, patch: EventUpdatePatch): ServerEvent | null => {
    const cur = event(id)
    if (!cur) return null
    const title = patch.title !== undefined ? patch.title : cur.title
    const description = patch.description !== undefined ? patch.description : cur.description
    const startAt = patch.startAt !== undefined ? patch.startAt : cur.startAt
    const endAt = patch.endAt !== undefined ? patch.endAt : cur.endAt
    const locationKind = patch.locationKind !== undefined ? patch.locationKind : cur.locationKind
    const channelId = locationKind === 'voice'
      ? (patch.channelId !== undefined ? patch.channelId : (cur.channelId ?? null))
      : null
    const location = locationKind === 'external'
      ? (patch.location !== undefined ? patch.location : (cur.location ?? ''))
      : ''
    const recurrence = patch.recurrence === null
      ? undefined
      : patch.recurrence !== undefined
        ? cleanEventRecurrence(patch.recurrence)
        : cur.recurrence
    const status = patch.status !== undefined ? patch.status : cur.status
    const invitedMembers = patch.invitedMemberIds !== undefined
      ? cleanEventIdList(patch.invitedMemberIds, EVENT_INVITE_MEMBERS_MAX)
      : cur.invitedMemberIds
    const invitedRoles = patch.invitedRoleIds !== undefined
      ? cleanEventIdList(patch.invitedRoleIds, EVENT_INVITE_ROLES_MAX)
      : cur.invitedRoleIds
    db.query(`
      UPDATE events
      SET title = ?, description = ?, start_at = ?, end_at = ?, location_kind = ?, channel_id = ?, location = ?,
          recurrence_json = ?, status = ?, invited_members_json = ?, invited_roles_json = ?
      WHERE id = ?
    `).run(
      title,
      description,
      startAt,
      endAt,
      locationKind,
      channelId,
      location,
      recurrence ? JSON.stringify(recurrence) : null,
      status,
      JSON.stringify(invitedMembers),
      JSON.stringify(invitedRoles),
      id,
    )
    return event(id)
  }

  const deleteEvent = (id: string): boolean => {
    db.query('DELETE FROM event_rsvps WHERE event_id = ?').run(id)
    db.query('DELETE FROM event_reminders_sent WHERE event_id = ?').run(id)
    return db.query('DELETE FROM events WHERE id = ?').run(id).changes > 0
  }

  const setEventRsvp = (eventId: string, memberId: string, status: EventRsvpStatus | 'none', at = Date.now()): ServerEvent | null => {
    if (!db.query('SELECT 1 FROM events WHERE id = ?').get(eventId)) return null
    if (status === 'none') {
      db.query('DELETE FROM event_rsvps WHERE event_id = ? AND member_id = ?').run(eventId, memberId)
    } else {
      db.query('INSERT OR REPLACE INTO event_rsvps (event_id, member_id, status, at) VALUES (?, ?, ?, ?)').run(eventId, memberId, status, at)
    }
    return event(eventId)
  }

  /** Return (creating if absent) or rotate a member's private iCalendar subscription token. */
  const calendarTokenFor = (memberId: string, rotate = false): string => {
    if (!rotate) {
      const existing = db.query('SELECT token_raw FROM event_calendar_tokens WHERE member_id = ?').get(memberId) as { token_raw: string } | null
      if (existing?.token_raw) return existing.token_raw
    }
    const raw = randomBytes(24).toString('base64url')
    const hash = sha256Hex(raw)
    db.query(`
      INSERT INTO event_calendar_tokens (member_id, token_hash, token_raw, created_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT (member_id) DO UPDATE SET token_hash = excluded.token_hash, token_raw = excluded.token_raw, created_at = excluded.created_at
    `).run(memberId, hash, raw, Date.now())
    return raw
  }

  const memberForCalendarToken = (rawToken: string): string | null => {
    if (!rawToken || rawToken.length < 16 || rawToken.length > 128) return null
    const hash = sha256Hex(rawToken)
    const row = db.query('SELECT member_id FROM event_calendar_tokens WHERE token_hash = ?').get(hash) as { member_id: string } | null
    return row?.member_id ?? null
  }

  const hasReminderSent = (eventId: string, occurrenceStart: number, phase: EventReminderPhase): boolean =>
    Boolean(db.query('SELECT 1 FROM event_reminders_sent WHERE event_id = ? AND occurrence_start = ? AND phase = ?').get(eventId, occurrenceStart, phase))

  const markReminderSent = (eventId: string, occurrenceStart: number, phase: EventReminderPhase, sentAt = Date.now()): void => {
    db.query('INSERT OR IGNORE INTO event_reminders_sent (event_id, occurrence_start, phase, sent_at) VALUES (?, ?, ?, ?)').run(eventId, occurrenceStart, phase, sentAt)
  }

  return {
    events,
    event,
    eventCount,
    createEvent,
    updateEvent,
    deleteEvent,
    setEventRsvp,
    calendarTokenFor,
    memberForCalendarToken,
    hasReminderSent,
    markReminderSent,
  }
}
