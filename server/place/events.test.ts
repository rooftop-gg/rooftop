import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'

type Of<T extends ServerMessage['t']> = Extract<ServerMessage, { t: T }>
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256' } as const

async function person(port: number, name: string, extra: { admin?: string } = {}) {
  const pair = await crypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const account = await mintLocalPass(port, name, { pair })
  const socket = new WebSocket(`ws://localhost:${port}/ws`)
  const inbox: ServerMessage[] = []
  let wake: (() => void) | null = null
  socket.onmessage = (event) => { inbox.push(JSON.parse(String(event.data)) as ServerMessage); wake?.() }
  const next = async <T extends ServerMessage['t']>(kind: T, match: (message: Of<T>) => boolean = () => true): Promise<Of<T>> => {
    const end = Date.now() + 3000
    for (;;) {
      const at = inbox.findIndex((message) => message.t === kind && match(message as Of<T>))
      if (at >= 0) return inbox.splice(at, 1)[0] as Of<T>
      if (Date.now() > end) throw new Error(`${name}: no « ${kind} » came`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 30) })
    }
  }
  const send = (message: ClientMessage): void => socket.send(JSON.stringify(message))
  const challenge = await next('challenge')
  const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce))
  send({
    t: 'hello',
    protocol: PROTOCOL,
    key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
    signature: Buffer.from(signed).toString('base64url'),
    name,
    ...(account ? { account } : {}),
    ...(extra.admin ? { admin: extra.admin } : {}),
  })
  const welcome = await next('welcome')
  return { socket, next, send, welcome }
}

describe('server scheduled events CRUD, recurrence, RSVP, invites, reminders & .ics feeds', () => {
  test('owner/mod creates recurring event, invites members, supports RSVP, reminders, and .ics calendar feeds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-events-'))
    let now = Date.now()
    const srv = start({ data: dir, port: 0, quiet: true, media: false, now: () => now, afkCheckIntervalMs: 0 })
    srv.store.setSetting('admin_key', 'k')
    try {
      const owner = await person(srv.port, 'Alice', { admin: 'k' })
      const member = await person(srv.port, 'Bob')
      expect(owner.welcome.caps?.manageEvents).toBe(true)
      expect(member.welcome.caps?.manageEvents).toBe(false)
      expect(owner.welcome.events).toEqual([])

      const voiceCh = owner.welcome.channels.find((c) => c.kind === 'voice')!
      const textCh = owner.welcome.channels.find((c) => c.kind === 'text')!

      // Regular member cannot create events
      member.send({
        t: 'event_create',
        title: 'Unauthorized',
        startAt: now + 3_600_000,
        locationKind: 'voice',
        channelId: voiceCh.id,
      })
      expect((await member.next('error')).code).toBe('forbidden')

      // Owner creates a weekly event 2 hours from now, invites Bob, and shares in text channel
      const startAt = now + 2 * 3_600_000
      owner.send({
        t: 'event_create',
        title: 'Soirée Raid',
        description: 'On se retrouve à 20h pétantes',
        startAt,
        endAt: startAt + 3_600_000,
        locationKind: 'voice',
        channelId: voiceCh.id,
        recurrence: { freq: 'weekly', count: 4 },
        invitedMemberIds: [member.welcome.me],
        shareChannelId: textCh.id,
      })

      const ownerEvs = await owner.next('events')
      const memberEvs = await member.next('events')
      expect(ownerEvs.events).toHaveLength(1)
      expect(memberEvs.events).toHaveLength(1)
      const ev = ownerEvs.events[0]!
      expect(ev.title).toBe('Soirée Raid')
      expect(ev.recurrence?.freq).toBe('weekly')
      expect(ev.rsvps.some((r) => r.memberId === owner.welcome.me && r.status === 'going')).toBe(true)

      // Bob receives real-time invitation reminder + shared chat message with event link
      const invitedNotif = await member.next('event_reminder', (m) => m.phase === 'invited')
      expect(invitedNotif.event.id).toBe(ev.id)
      const sharedMsg = await member.next('message', (m) => m.message.channel === textCh.id)
      expect(sharedMsg.message.text).toContain(`#e=${ev.id}`)

      // Bob RSVPs as interested
      member.send({ t: 'event_rsvp', id: ev.id, status: 'interested' })
      const afterRsvp = await owner.next('events')
      expect(afterRsvp.events[0]!.rsvps.find((r) => r.memberId === member.welcome.me)?.status).toBe('interested')

      // Calendar subscription feed tokens (.ics)
      member.send({ t: 'event_calendar_token' })
      const cal = await member.next('event_calendar')
      expect(cal.url).toContain('/api/calendar/server.ics?token=')
      expect(cal.personalUrl).toContain('/api/calendar/me.ics?token=')

      // Invalid token rejected with 401
      const unauth = await fetch(`http://localhost:${srv.port}/api/calendar/me.ics?token=invalidtoken1234567890`)
      expect(unauth.status).toBe(401)

      // Valid personal feed returns valid iCalendar with RRULE and VALARM
      const resMe = await fetch(cal.personalUrl)
      expect(resMe.status).toBe(200)
      expect(resMe.headers.get('content-type')).toContain('text/calendar')
      const icsMe = await resMe.text()
      expect(icsMe).toContain('SUMMARY:Soirée Raid')
      expect(icsMe).toContain('RRULE:FREQ=WEEKLY;COUNT=4')
      expect(icsMe).toContain('TRIGGER:-PT15M')

      // Single event .ics download works
      const token = new URL(cal.personalUrl).searchParams.get('token')!
      const resSingle = await fetch(`http://localhost:${srv.port}/api/events/${ev.id}/calendar.ics?token=${encodeURIComponent(token)}`)
      expect(resSingle.status).toBe(200)
      expect(await resSingle.text()).toContain(`UID:rooftop-event-${ev.id}@`)

      // Rotate token invalidates old token
      member.send({ t: 'event_calendar_token', rotate: true })
      const rotated = await member.next('event_calendar')
      expect(rotated.personalUrl).not.toBe(cal.personalUrl)
      expect((await fetch(cal.personalUrl)).status).toBe(401)
      expect((await fetch(rotated.personalUrl)).status).toBe(200)

      // Advance clock to 10 minutes before start -> 15-min reminder fires once
      now = startAt - 10 * 60_000
      expect(srv.checkEvents()).toBeGreaterThanOrEqual(2)
      const soonNotif = await member.next('event_reminder', (m) => m.phase === 'soon')
      expect(soonNotif.event.id).toBe(ev.id)
      // Second sweep does not duplicate the reminder
      expect(srv.checkEvents()).toBe(0)

      // Advance clock into live window -> flips status to live & notifies
      now = startAt + 60_000
      expect(srv.checkEvents()).toBeGreaterThanOrEqual(2)
      const liveNotif = await member.next('event_reminder', (m) => m.phase === 'live')
      expect(liveNotif.event.id).toBe(ev.id)
      const liveBroadcast = await owner.next('events', (m) => m.events[0]?.status === 'live')
      expect(liveBroadcast.events[0]!.status).toBe('live')

      // Cancel one occurrence without deleting the series
      const secondOcc = startAt + 7 * 86_400_000
      owner.send({ t: 'event_update', id: ev.id, cancelOccurrenceAt: secondOcc })
      const afterCancelOcc = await owner.next('events')
      expect(afterCancelOcc.events[0]!.recurrence?.cancelledDates).toContain(secondOcc)

      // Delete event
      owner.send({ t: 'event_delete', id: ev.id })
      const afterDelete = await member.next('events', (m) => m.events.length === 0)
      expect(afterDelete.events).toEqual([])

      owner.socket.close()
      member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
