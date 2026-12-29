import { expect, setDefaultTimeout, test } from 'bun:test'
import { start } from '../host/start'
import { folder, hubWithSquad, pass, passKey, person } from '../tests/testkit'

const nap = (ms = 80) => Bun.sleep(ms)

setDefaultTimeout(30_000)

test('moderation actions stay out of public room chat and are recorded in the server-wide Audit Log', async () => {
  const { server, heri, nora, liam, tom, room, text } = await hubWithSquad()

  // Create a second voice room for move testing.
  heri.send({ t: 'channel', op: 'create', name: 'Chill', kind: 'voice', ephemeral: false })
  const chill = (await heri.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Chill'))).channels.find((c) => c.kind === 'voice' && c.name === 'Chill')!

  // Kick Tom from the voice room: ZERO public chat message, recorded in modlog.
  heri.inbox.length = 0
  nora.send({ t: 'room', op: 'kick', channel: room.id, member: tom.id, reason: 'micro ouvert' })
  await tom.next('room_kicked')
  await nap(100)
  expect(heri.inbox.some((m) => m.t === 'message' && m.message.event?.kind === 'kick')).toBe(false)

  // Move Nora from room -> Chill: ZERO public chat message, recorded in modlog.
  heri.inbox.length = 0
  heri.send({ t: 'move', channel: chill.id, member: nora.id })
  await nora.next('move')
  nora.send({ t: 'voice', state: { channel: chill.id, muted: true, deafened: false } })
  await nora.next('media')
  await nap(100)
  expect(heri.inbox.some((m) => m.t === 'message' && m.message.event?.kind === 'move')).toBe(false)

  // Ban Liam from room: ZERO public chat message, recorded in modlog.
  heri.inbox.length = 0
  heri.send({ t: 'room', op: 'ban', channel: room.id, member: liam.id, reason: 'spam' })
  await liam.next('room_kicked')
  await nap(100)
  expect(heri.inbox.some((m) => m.t === 'message' && m.message.event?.kind === 'ban')).toBe(false)

  // Persisted room chat history has zero kick/ban/move/join/leave clutter.
  heri.send({ t: 'history', channel: text.id })
  const allEvents = (await heri.next('history')).messages.filter((m) => !!m.event)
  expect(allEvents).toEqual([])

  // Room-scoped modlog contains kick, move, and ban with actor, target, detail, and reason.
  heri.inbox.length = 0
  heri.send({ t: 'modlog', channel: room.id })
  const roomLog = (await heri.next('modlog', (m) => m.channel === room.id)).entries
  expect(roomLog.some((e) => e.action === 'kick' && e.actorName === 'Nora' && e.targetName === 'Tom' && e.reason === 'micro ouvert')).toBe(true)
  expect(roomLog.some((e) => e.action === 'move' && e.actorName === 'Heri' && e.targetName === 'Nora' && e.detail === 'Chill')).toBe(true)
  expect(roomLog.some((e) => e.action === 'ban' && e.actorName === 'Heri' && e.targetName === 'Liam' && e.reason === 'spam')).toBe(true)

  // Non-admin member cannot read the server-wide Audit Log (`channel: ''`).
  tom.send({ t: 'modlog', channel: '' })
  expect(await tom.refused()).toBe('forbidden')

  await server.stop()
})

test('private server Audit Log aggregates room and server actions live for admins/mods, with zero chat spam or push', async () => {
  const pushes: unknown[] = []
  const server = start({
    port: 0,
    data: folder(),
    quiet: true,
    accountKey: passKey,
    push: {
      async send(_device, words) {
        pushes.push(words)
        return { result: 'sent' }
      },
    },
  })
  server.store.setSetting('admin_key', 'the-key')

  const ada = await person(server.port, 'Ada', { account: await pass('ada', 'Ada'), admin: 'the-key' })
  const aWelcome = await ada.next('welcome')
  const voice = aWelcome.channels.find((c) => c.kind === 'voice')!
  const text = aWelcome.channels.find((c) => c.kind === 'text')!

  const ben = await person(server.port, 'Ben', { account: await pass('ben', 'Ben') })
  const bWelcome = await ben.next('welcome')

  ada.send({ t: 'read', channel: text.id, upTo: 0 })
  await ada.next('read')

  // Ben joins voice, Ada kicks Ben with @Ada in reason -> zero public chat message, zero push, zero unread.
  ben.send({ t: 'voice', state: { channel: voice.id, muted: true, deafened: false } })
  await ben.next('media')
  ada.inbox.length = 0
  ada.send({ t: 'room', op: 'kick', channel: voice.id, member: bWelcome.me, reason: '@Ada ping' })
  const liveAudit = await ada.next('modlog', (m) => m.channel === '' && m.entries.some((e) => e.action === 'kick' && e.targetName === 'Ben'))
  const kickEntry = liveAudit.entries.find((e) => e.action === 'kick' && e.targetName === 'Ben')!
  expect(kickEntry.actorName).toBe('Ada')
  expect(kickEntry.room).toBe(voice.id)
  expect(kickEntry.roomName).toBe(voice.name)
  expect(kickEntry.reason).toBe('@Ada ping')

  await nap(80)
  expect(ada.inbox.some((m) => m.t === 'message' && !!m.message.event)).toBe(false)
  expect(pushes).toEqual([])

  ada.send({ t: 'read', channel: text.id, upTo: 0 })
  const readMark = await ada.next('read')
  expect(readMark.unread).toBe(0)
  expect(readMark.tagged).toBe(0)

  // Server-level kick/remove also lands in unified Audit Log (`channel: ''`), forbidden to non-admins.
  ben.send({ t: 'modlog', channel: '' })
  expect(await ben.refused()).toBe('forbidden')

  ada.send({ t: 'moderate', op: 'remove', member: bWelcome.me })
  const afterRemove = await ada.next('modlog', (m) => m.channel === '' && m.entries.some((e) => e.action === 'remove' && e.targetName === 'Ben'))
  expect(afterRemove.entries[0]?.action).toBe('remove')
  expect(afterRemove.entries.some((e) => e.action === 'kick' && e.roomName === voice.name)).toBe(true)

  await server.stop()
})

test('legacy join/leave event rows are purged on startup and excluded from history while pins remain intact', async () => {
  const dir = folder()
  const server = start({ port: 0, data: dir, quiet: true, accountKey: passKey })
  const ada = await person(server.port, 'Ada', { account: await pass('ada', 'Ada') })
  const welcome = await ada.next('welcome')
  const text = welcome.channels.find((c) => c.kind === 'text')!

  // Simulate pre-existing legacy join/leave rows + one real pin event + one chat line in SQLite.
  server.store.write(text.id, welcome.me, 'hello lobby')
  server.store.write(text.id, welcome.me, '', [], undefined, { event: { kind: 'join', target: 'Ben' } })
  server.store.write(text.id, welcome.me, '', [], undefined, { event: { kind: 'leave', target: 'Ben' } })
  server.store.write(text.id, welcome.me, '', [], undefined, { event: { kind: 'pin', target: 'Ada' } })

  // Even before restart, history/historyAround/historyAfter must never return join/leave rows.
  const liveHist = server.store.history(text.id).messages
  expect(liveHist.some((m) => m.event?.kind === 'join' || m.event?.kind === 'leave')).toBe(false)
  expect(liveHist.some((m) => m.event?.kind === 'pin')).toBe(true)
  expect(liveHist.some((m) => m.text === 'hello lobby')).toBe(true)

  const afterHist = server.store.historyAfter(text.id, 0).messages
  expect(afterHist.some((m) => m.event?.kind === 'join' || m.event?.kind === 'leave')).toBe(false)
  expect(afterHist.some((m) => m.event?.kind === 'pin')).toBe(true)

  await server.stop()

  // Re-opening the same DB directory purges the legacy join/leave rows permanently on startup.
  const restarted = start({ port: 0, data: dir, quiet: true, accountKey: passKey })
  const afterRestart = restarted.store.history(text.id).messages
  expect(afterRestart.some((m) => m.event?.kind === 'join' || m.event?.kind === 'leave')).toBe(false)
  expect(afterRestart.some((m) => m.event?.kind === 'pin')).toBe(true)
  expect(afterRestart.some((m) => m.text === 'hello lobby')).toBe(true)
  await restarted.stop()
})
