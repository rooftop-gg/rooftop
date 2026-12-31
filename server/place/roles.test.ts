// The table « Les mêmes actions, proposées » (roles-et-moderation, 10 Dec. 2026): who may, who may not, one line at a time.
import { expect, setDefaultTimeout, setSystemTime, test } from 'bun:test'
import { start } from '../host/start'
import { folder, hubWithSquad, pass, passKey, person, roomFor } from '../tests/testkit'
import { GUEST_TARGET, PERM } from '../../shared/roles'

setDefaultTimeout(30_000)

test('kick (modKickOnly): the owner, the mods and the hub lead in a room that is not theirs; never a member', async () => {
  const { server, lea, heri, nora, liam, tom, lou, room } = await hubWithSquad()
  heri.send({ t: 'roomcfg', channel: room.id, modKickOnly: true })
  await liam.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.modKickOnly === true)
  liam.send({ t: 'room', op: 'kick', channel: room.id, member: tom.id })
  expect(await liam.refused()).toBe('forbidden')
  nora.send({ t: 'room', op: 'kick', channel: room.id, member: lou.id })
  expect((await lou.next('room_kicked')).channel).toBe(room.id)
  heri.send({ t: 'room', op: 'kick', channel: room.id, member: tom.id })
  expect((await tom.next('room_kicked')).channel).toBe(room.id)
  // The hub's lead keeps control of the rooms people made (20 Dec. 2026).
  lea.send({ t: 'room', op: 'kick', channel: room.id, member: liam.id })
  expect((await liam.next('room_kicked')).channel).toBe(room.id)
  // Kicking an offline member who is not in voice is refused as a no-op (never plays a ghost kick sound).
  lou.socket.close()
  await heri.next('member', (m) => m.member.id === lou.id && !m.member.online)
  heri.send({ t: 'room', op: 'kick', channel: room.id, member: lou.id })
  expect(await heri.refused()).toBe('bad')
  await server.stop()
})

test('a mod never acts on another mod nor on the owner; the owner acts on a mod', async () => {
  const { server, heri, nora, liam, room } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: room.id, member: liam.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.mods?.includes(liam.id))
  nora.send({ t: 'room', op: 'mute', channel: room.id, member: liam.id })
  expect(await nora.refused()).toBe('forbidden')
  nora.send({ t: 'room', op: 'ban', channel: room.id, member: heri.id })
  expect(await nora.refused()).toBe('forbidden')
  heri.send({ t: 'room', op: 'mute', channel: room.id, member: nora.id })
  expect((await nora.next('room_muted')).channel).toBe(room.id)
  await server.stop()
})

test('naming or removing a mod: the owner alone', async () => {
  const { server, tom, heri, nora, liam, room } = await hubWithSquad()
  nora.send({ t: 'room', op: 'mod', channel: room.id, member: liam.id })
  expect(await nora.refused()).toBe('forbidden')
  tom.send({ t: 'room', op: 'mod', channel: room.id, member: liam.id })
  expect(await tom.refused()).toBe('forbidden')
  heri.send({ t: 'room', op: 'unmod', channel: room.id, member: nora.id })
  await heri.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.mods)
  await server.stop()
})

test('giving or deleting the room: the owner alone', async () => {
  const { server, tom, heri, nora, liam, room } = await hubWithSquad()
  nora.send({ t: 'room', op: 'transfer', channel: room.id, member: liam.id })
  expect(await nora.refused()).toBe('forbidden')
  nora.send({ t: 'channel', op: 'delete', id: room.id })
  expect(await nora.refused()).toBe('forbidden')
  tom.send({ t: 'channel', op: 'delete', id: room.id })
  expect(await tom.refused()).toBe('forbidden')
  heri.send({ t: 'room', op: 'transfer', channel: room.id, member: liam.id })
  const given = (await heri.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.owner === liam.id)).channels.find((c) => c.id === room.id)!
  // The one who gave it stays a mod of it.
  expect(given.mods).toContain(heri.id)
  liam.send({ t: 'channel', op: 'delete', id: room.id })
  await liam.next('channels', (m) => !m.channels.some((c) => c.id === room.id))
  await server.stop()
})

test('deleting someone else’s message: the owner and the mods; a member, never', async () => {
  const { server, heri, nora, liam, tom, text } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  tom.send({ t: 'say', channel: text.id, text: 'spam' })
  const said = (await tom.next('message')).message
  liam.send({ t: 'unsay', message: said.id })
  expect(await liam.refused()).toBe('forbidden')
  nora.send({ t: 'unsay', message: said.id })
  expect((await heri.next('unsaid')).message).toBe(said.id)
  await server.stop()
})

test('the hub’s own rooms are led by the hub’s owner: the Lobby', async () => {
  const { server, lea, liam, lobby } = await hubWithSquad()
  liam.send({ t: 'voice', state: { channel: lobby.id, muted: false, deafened: false } })
  await liam.next('media')
  lea.send({ t: 'room', op: 'kick', channel: lobby.id, member: liam.id })
  expect((await liam.next('room_kicked')).channel).toBe(lobby.id)
  await server.stop()
})

test('lifting a ban: the owner or any room mod may unban; a member never', async () => {
  const { server, heri, nora, liam, tom, room } = await hubWithSquad()
  heri.send({ t: 'room', op: 'ban', channel: room.id, member: tom.id })
  await tom.next('room_kicked')
  // A regular member cannot unban.
  liam.send({ t: 'room', op: 'unban', channel: room.id, member: tom.id })
  expect(await liam.refused()).toBe('forbidden')
  nora.send({ t: 'room', op: 'ban', channel: room.id, member: liam.id })
  await liam.next('room_kicked')
  // Its owner and mods see who put each ban; a member sees no bans.
  const seen = await nora.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.bannedBy?.[liam.id])
  expect(seen.channels.find((c) => c.id === room.id)!.bannedBy).toEqual({ [tom.id]: heri.id, [liam.id]: nora.id })
  // Any room mod can lift another leader's ban, and the owner can lift a mod's ban.
  nora.send({ t: 'room', op: 'unban', channel: room.id, member: tom.id })
  await nora.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.bans?.includes(tom.id))
  heri.send({ t: 'room', op: 'unban', channel: room.id, member: liam.id })
  await heri.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.bans)
  await server.stop()
})

test('a muted mic stays muted, leaving and coming back included, until a mod lifts it', async () => {
  const { server, heri, nora, liam, tom, room, join } = await hubWithSquad()
  nora.send({ t: 'room', op: 'mute', channel: room.id, member: tom.id })
  await tom.next('room_muted')
  // Its owner and mods know whom a mod muted, so « give the mic back » shows for them alone; members never.
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.hushed?.includes(tom.id))
  expect((await liam.next('channels')).channels.find((c) => c.id === room.id)!.hushed).toBeUndefined()
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === true)
  tom.send({ t: 'voice', state: null })
  await heri.next('member', (m) => m.member.id === tom.id && !m.member.voice)
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  // Walking back in, he is told again, so his app holds the mic off.
  expect((await tom.next('room_muted')).channel).toBe(room.id)
  const pass = await tom.next('media')
  const claims = JSON.parse(Buffer.from(pass.token.split('.')[1]!, 'base64url').toString()) as { video: { canPublish: boolean } }
  expect(claims.video.canPublish).toBe(false)
  await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === true)
  // Coming back on another connection, too.
  const again = await join('Tom', 'a-tom')
  expect(again.id).toBe(tom.id)
  expect((await again.next('room_muted')).channel).toBe(room.id)
  liam.send({ t: 'room', op: 'unmute', channel: room.id, member: tom.id })
  expect(await liam.refused()).toBe('forbidden')
  nora.send({ t: 'room', op: 'unmute', channel: room.id, member: tom.id })
  await tom.next('room_unmuted')
  await heri.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.hushed)
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === false)
  await server.stop()
})

test('pause: the owner and the mods, 10 min to 1 week; the paused one reads but neither writes nor talks, sees the end', async () => {
  const { server, heri, nora, liam, tom, room, text } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  liam.send({ t: 'room', op: 'pause', channel: room.id, member: tom.id, minutes: 10 })
  expect(await liam.refused()).toBe('forbidden')
  nora.send({ t: 'room', op: 'pause', channel: room.id, member: tom.id, minutes: 5 })
  expect(await nora.refused()).toBe('bad')
  // Pause in voice room mutes voice there.
  nora.send({ t: 'room', op: 'pause', channel: room.id, member: tom.id, minutes: 10, reason: 'spam' })
  const paused = await tom.next('paused')
  expect(paused.channel).toBe(room.id)
  expect(paused.until! - Date.now()).toBeGreaterThan(9 * 60_000)
  // The owner sees who is paused; the paused one sees their own end, a member nobody's.
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.pauses?.[tom.id])
  expect((await tom.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.pauses)).channels.find((c) => c.id === room.id)!.pauses).toEqual({ [tom.id]: paused.until! })
  expect((await liam.next('channels')).channels.find((c) => c.id === room.id)!.pauses).toBeUndefined()
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === true)
  // Pause in text channel blocks writing while still allowing reading.
  nora.send({ t: 'room', op: 'pause', channel: text.id, member: tom.id, minutes: 10, reason: 'spam' })
  await tom.next('paused', (m) => m.channel === text.id)
  tom.send({ t: 'say', channel: text.id, text: 'still here' })
  expect(await tom.refused()).toBe('paused')
  // He still reads.
  heri.send({ t: 'say', channel: text.id, text: 'calm down' })
  expect((await tom.next('message', (m) => !m.message.event)).message.text).toBe('calm down')
  // A mod does not pause the owner nor another mod.
  nora.send({ t: 'room', op: 'pause', channel: room.id, member: heri.id, minutes: 10 })
  expect(await nora.refused()).toBe('forbidden')
  nora.send({ t: 'room', op: 'unpause', channel: text.id, member: tom.id })
  expect((await tom.next('paused', (m) => m.channel === text.id)).until).toBeNull()
  tom.send({ t: 'say', channel: text.id, text: 'sorry' })
  expect((await tom.next('message', (m) => !m.message.event)).message.text).toBe('sorry')
  await server.stop()
})

test('the moderation log: every action of the owner and the mods, with the reason; read by them alone', async () => {
  const { server, heri, nora, liam, tom, room, text } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  nora.send({ t: 'room', op: 'pause', channel: room.id, member: tom.id, minutes: 10, reason: 'cris' })
  await tom.next('paused')
  liam.send({ t: 'say', channel: text.id, text: 'hors sujet' })
  const said = (await liam.next('message', (m) => !m.message.event)).message
  heri.send({ t: 'unsay', message: said.id })
  await liam.next('unsaid')
  heri.send({ t: 'room', op: 'mute', channel: room.id, member: liam.id })
  await liam.next('room_muted')
  liam.send({ t: 'modlog', channel: room.id })
  expect(await liam.refused()).toBe('forbidden')
  nora.send({ t: 'modlog', channel: room.id })
  const voiceLog = await nora.next('modlog', (m) => m.channel === room.id && m.entries.length === 3)
  expect(voiceLog.entries.map((one) => [one.actorName, one.action, one.targetName, one.detail ?? '', one.reason ?? ''])).toEqual([
    ['Heri', 'mute', 'Liam', '', ''],
    ['Nora', 'pause', 'Tom', '10', 'cris'],
    ['Heri', 'mod', 'Nora', '', ''],
  ])
  nora.send({ t: 'modlog', channel: text.id })
  const textLog = await nora.next('modlog', (m) => m.channel === text.id && m.entries.length >= 3)
  expect(textLog.entries.slice(0, 2).map((one) => [one.actorName, one.action, one.targetName, one.detail ?? '', one.reason ?? ''])).toEqual([
    ['Heri', 'delete', 'Liam', 'hors sujet', ''],
    ['Heri', 'mod', 'Nora', '', ''],
  ])
  await server.stop()
})

test('reports reach the room’s owner and mods, never who made them; they delete, pause or let go; the grave ones reach the team', async () => {
  const { server, heri, nora, liam, tom, room, text } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  tom.send({ t: 'say', channel: text.id, text: 'pub pub pub' })
  const said = (await tom.next('message', (m) => !m.message.event)).message
  liam.send({ t: 'report', why: 'spam', message: said.id })
  await liam.next('reported')
  // The count shows to whoever leads the text channel, not to the members; the list itself reaches its owner and mods at once.
  await heri.next('channels', (m) => m.channels.find((c) => c.id === text.id)?.reports === 1)
  expect((await heri.next('reports', (m) => m.channel === text.id)).entries).toHaveLength(1)
  const list = await nora.next('reports', (m) => m.channel === text.id)
  expect(await liam.none('reports')).toBe(true)
  expect(await tom.none('reports')).toBe(true)
  liam.send({ t: 'reports', channel: text.id })
  expect(await liam.refused()).toBe('forbidden')
  expect(list.entries).toHaveLength(1)
  expect(list.entries[0]).toMatchObject({ why: 'spam', target: tom.id, targetName: 'Tom', message: said.id, text: 'pub pub pub' })
  expect(JSON.stringify(list.entries[0])).not.toContain(liam.id)
  // Spam stays in the place; the team has nothing.
  expect(server.reports.list()).toHaveLength(0)
  nora.send({ t: 'report_act', id: list.entries[0]!.id, act: 'delete' })
  expect((await tom.next('unsaid')).message).toBe(said.id)
  // Acted on: the list and the log, to every lead, the one who acted included.
  expect((await nora.next('reports', (m) => m.channel === text.id)).entries).toHaveLength(0)
  expect((await heri.next('reports', (m) => m.channel === text.id)).entries).toHaveLength(0)
  expect((await heri.next('modlog', (m) => m.entries[0]?.action === 'delete')).entries[0]).toMatchObject({ actorName: 'Nora', targetName: 'Tom' })
  // About someone in voice, for hate: the team hears it too; a mod pauses them from the list.
  liam.send({ t: 'report', why: 'hate', member: tom.id, channel: room.id })
  await liam.next('reported')
  expect(server.reports.list()[0]).toMatchObject({ why: 'hate', aboutMember: tom.id })
  const second = (await nora.next('reports', (m) => m.channel === room.id && m.entries.length === 1)).entries[0]!
  nora.send({ t: 'report_act', id: second.id, act: 'pause', minutes: 60 })
  expect((await tom.next('paused')).until).toBeGreaterThan(Date.now() + 59 * 60_000)
  // About a mod: the owner's to handle, not another mod's nor theirs. Let go: written in the log, gone from the list.
  liam.send({ t: 'report', why: 'other', member: nora.id, channel: room.id })
  await liam.next('reported')
  heri.send({ t: 'reports', channel: room.id })
  const third = (await heri.next('reports', (m) => m.channel === room.id && m.entries[0]?.why === 'other')).entries[0]!
  nora.send({ t: 'report_act', id: third.id, act: 'dismiss' })
  expect(await nora.refused()).toBe('forbidden')
  heri.send({ t: 'report_act', id: third.id, act: 'dismiss' })
  expect((await heri.next('reports', (m) => m.channel === room.id && !m.entries.length)).entries).toHaveLength(0)
  heri.send({ t: 'modlog', channel: room.id })
  expect((await heri.next('modlog', (m) => m.channel === room.id && m.entries[0]?.action === 'report-dismiss')).entries.slice(0, 2).map((one) => one.action)).toEqual(['report-dismiss', 'pause'])
  await server.stop()
})

test('no slow mode: an older app asking for one changes nothing, everyone writes at their pace', async () => {
  const { server, nora, tom, room, text } = await hubWithSquad()
  nora.send({ t: 'roomcfg', channel: room.id, slow: 30 } as never)
  const after = await tom.next('channels')
  expect(after.channels.find((c) => c.id === room.id)).not.toHaveProperty('slow')
  tom.send({ t: 'say', channel: text.id, text: 'one' })
  await tom.next('message', (m) => m.message.text === 'one')
  tom.send({ t: 'say', channel: text.id, text: 'two' })
  await tom.next('message', (m) => m.message.text === 'two')
  await server.stop()
})

test('ban and wipe: what they wrote in the room in the last 24 h goes with them; a plain ban keeps it', async () => {
  const { server, heri, nora, liam, tom, text } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  for (const words of ['spam 1', 'spam 2']) tom.send({ t: 'say', channel: text.id, text: words })
  liam.send({ t: 'say', channel: text.id, text: 'still mine' })
  await heri.next('message', (m) => m.message.text === 'still mine')
  nora.send({ t: 'room', op: 'ban', channel: text.id, member: liam.id })
  await liam.next('room_kicked')
  nora.send({ t: 'room', op: 'ban', channel: text.id, member: tom.id, purge: true })
  await heri.next('unsaid')
  await heri.next('unsaid')
  heri.send({ t: 'history', channel: text.id })
  expect((await heri.next('history')).messages.filter((one) => !one.event).map((one) => one.text)).toEqual(['still mine'])
  expect((await heri.next('modlog', (m) => m.entries[0]?.targetName === 'Tom')).entries[0]).toMatchObject({ action: 'ban', targetName: 'Tom', detail: '2' })
  await server.stop()
})

test('unauthenticated guests are refused even with a valid invite link; signed-in members share links and return after a week away', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  // Creating a space asks for an account: Ada creates it, and leads it by that account.
  const made = await fetch(`http://localhost:${server.port}/api/places`, { method: 'POST', headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await pass('a-ada', 'Ada', 'new.places.test')}`, 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify({ name: 'Garage' }) })
  expect(made.status).toBe(200)
  const host = 'garage.places.test'
  const ada = await person(server.port, 'Ada', { account: await pass('a-ada', 'Ada', host), host })
  const key = (await ada.next('welcome')).invite!
  expect(key.length).toBeGreaterThan(15)
  // An unauthenticated guest is refused at the door even with the invite link.
  const guest = await person(server.port, 'Stranger', { invite: key, host, asGuest: true })
  expect((await guest.next('refused')).reason).toBe('identity')
  guest.socket.close()
  // Signed-in Lou joins with the link, gets the invite key, and returns freely even after 8 days away.
  const lou = await person(server.port, 'Lou', { account: await pass('a-lou', 'Lou', host), invite: key, host })
  expect((await lou.next('welcome')).invite).toBe(key)
  lou.socket.close()
  await ada.next('member', (m) => m.member.name === 'Lou' && !m.member.online)
  setSystemTime(new Date(Date.now() + 8 * 86_400_000))
  try {
    await (await person(server.port, 'Lou', { account: await pass('a-lou', 'Lou', host), host })).next('welcome')
    await (await person(server.port, 'Ada', { account: await pass('a-ada', 'Ada', host), host })).next('welcome')
  } finally {
    setSystemTime()
  }
  await server.stop()
})

test('the owner alone restricts a room to chosen roles: non-staff inside go, cannot return nor read, while custom role members stay', async () => {
  const { server, host, heri, nora, liam, tom, lou, room, text } = await hubWithSquad()
  // Unauthenticated guests are refused at the door.
  const stranger = await person(server.port, 'Stranger', { host, asGuest: true })
  expect((await stranger.next('refused')).reason).toBe('identity')
  stranger.socket.close()
  const membersAwayVoice = { t: 'role', op: 'cell', channel: room.id, targetId: 'member', perm: PERM.VIEW_CHANNEL, on: false } as const
  const membersAwayText = { t: 'role', op: 'cell', channel: text.id, targetId: 'member', perm: PERM.VIEW_CHANNEL, on: false } as const
  for (const who of [liam, nora]) {
    who.send(membersAwayVoice)
    expect(await who.refused()).toBe('forbidden')
  }
  // Grant Tom a VIP role that retains VIEW_CHANNEL on text so Tom stays while default member Lou is turned away.
  heri.send({ t: 'role', op: 'create', name: 'VIP', perms: PERM.VIEW_CHANNEL | PERM.SEND_MESSAGES })
  const vip = (await heri.next('roles', (m) => m.roles.some((r) => r.name === 'VIP'))).roles.find((r) => r.name === 'VIP')!
  heri.send({ t: 'role', op: 'assign', member: tom.id, roleIds: [vip.id] })
  await tom.next('member', (m) => m.member.id === tom.id && !!m.member.roleIds?.includes(vip.id))
  heri.send(membersAwayVoice)
  heri.send(membersAwayText)
  expect((await lou.next('room_kicked')).channel).toBe(room.id)
  await nora.next('member', (m) => m.member.id === lou.id && !m.member.voice)
  await lou.next('channels', (m) => !m.channels.some((c) => c.id === text.id))
  const beforeVip = new Set(tom.inbox)
  heri.send({ t: 'role', op: 'cell', channel: text.id, targetId: vip.id, perm: PERM.VIEW_CHANNEL, on: true })
  await tom.next('channels', (m) => !beforeVip.has(m) && m.channels.some((c) => c.id === text.id))
  lou.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  expect(await lou.refused()).not.toBe('')
  lou.send({ t: 'history', channel: text.id })
  expect(await lou.refused()).not.toBe('')
  // VIP member stays.
  tom.send({ t: 'say', channel: text.id, text: 'still here' })
  await tom.next('message')
  await server.stop()
})

test('free voice kick: signed-in peers in the same call can kick each other with a 10 s cooldown, and modKickOnly locks it to mods', async () => {
  const { server, host, lea, heri, nora, liam, tom, lou, room } = await hubWithSquad()

  // 1. Unauthenticated guests cannot enter the server at all.
  const stranger = await person(server.port, 'Stranger', { host, asGuest: true })
  expect((await stranger.next('refused')).reason).toBe('identity')
  stranger.socket.close()

  // 2. The free kick never reaches who leads there nor the hub's lead: not the owner, not a mod, not Lea.
  for (const one of [heri, nora, lea]) {
    liam.send({ t: 'room', op: 'kick', channel: room.id, member: one.id })
    expect(await liam.refused()).toBe('forbidden')
  }

  // 3. Member Liam CAN kick member Tom while both are in voice -> Tom gets room_kicked, peers & actor get sanction(kick).
  liam.send({ t: 'room', op: 'kick', channel: room.id, member: tom.id })
  expect(await tom.next('room_kicked')).toEqual({ t: 'room_kicked', channel: room.id })
  expect(await nora.next('sanction')).toEqual({ t: 'sanction', kind: 'kick', channel: room.id, member: tom.id, actor: liam.id })
  expect(await liam.next('sanction')).toEqual({ t: 'sanction', kind: 'kick', channel: room.id, member: tom.id, actor: liam.id })

  // Immediate second free kick from Liam hits the 10 s cooldown (`slow_down` with wait).
  liam.send({ t: 'room', op: 'kick', channel: room.id, member: lou.id })
  const err = await liam.next('error')
  expect(err.code).toBe('slow_down')
  expect((err.wait ?? 0) >= 1 && (err.wait ?? 0) <= 10).toBe(true)

  // 4. Member outside voice (Tom, kicked out of it) cannot free-kick someone inside voice.
  tom.send({ t: 'room', op: 'kick', channel: room.id, member: liam.id })
  expect(await tom.refused()).toBe('forbidden')

  // 5. Tom comes back; Heri locks the room to mods-only kick (`modKickOnly: true`).
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await tom.next('media')
  heri.send({ t: 'roomcfg', channel: room.id, modKickOnly: true })
  await tom.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.modKickOnly === true)

  // Member Tom can no longer kick in voice while locked, but owner Heri can still kick Tom.
  tom.send({ t: 'room', op: 'kick', channel: room.id, member: nora.id })
  expect(await tom.refused()).toBe('forbidden')
  heri.send({ t: 'room', op: 'kick', channel: room.id, member: tom.id })
  expect(await tom.next('room_kicked')).toEqual({ t: 'room_kicked', channel: room.id })

  // 6. Unlocking (`modKickOnly: false`) re-opens free voice kick between members (Tom back in the call kicks Liam).
  heri.send({ t: 'roomcfg', channel: room.id, modKickOnly: false })
  await nora.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.modKickOnly)
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await tom.next('media')
  tom.send({ t: 'room', op: 'kick', channel: room.id, member: liam.id })
  expect(await liam.next('room_kicked')).toEqual({ t: 'room_kicked', channel: room.id })
  await server.stop()
})

test('Platform Owner has full owner rights in every hub room (never deleting Lobby), while Platform Team keeps non-intrusive hub-only delete', async () => {
  const { server, lea, heri, liam, tom, nora, lou, lobby, lobbyText, join } = await hubWithSquad()
  // Liam gets a voice room of their own (members make none, 20 Dec. 2026: the staff makes it and gives it) and names
  // Tom its mod; regular hub members cannot create text channels.
  const zephRoom = await roomFor(heri, liam, 'LiamRoom')
  liam.send({ t: 'channel', op: 'create', name: 'LiamRoom', kind: 'text' })
  expect(await liam.refused()).toBe('forbidden')
  liam.send({ t: 'room', op: 'mod', channel: zephRoom.id, member: tom.id })
  await liam.next('channels', (m) => !!m.channels.find((c) => c.id === zephRoom.id)?.mods?.includes(tom.id))

  // Platform Owner (ayk) and Platform Team (mat) join the hub.
  // Single-owner invariant: when Platform Owner joins, temporary first-in admin (lea) is demoted to Admin role
  // so there is strictly ONE Owner on the hub; even if a second account gets global owner role in /admin,
  // only the single canonical hub owner displays as Owner/platformOwner.
  server.admin!.setRole('system', 'a-ayk', 'owner')
  server.admin!.setRole('system', 'a-mat', 'team')
  const ayk = await join('Ayk', 'a-ayk')
  const mat = await join('Mat', 'a-mat')
  expect(ayk.welcome.staff).toBe(true)
  expect(ayk.welcome.members.find((m) => m.id === ayk.id)?.platformOwner).toBe(true)
  expect(ayk.welcome.members.find((m) => m.id === ayk.id)?.admin).toBe(true)
  const ownersOnHub = ayk.welcome.members.filter((m) => m.admin || m.platformOwner || m.roleIds?.includes('owner'))
  expect(ownersOnHub.map((m) => m.id)).toEqual([ayk.id])
  const leaAfter = ayk.welcome.members.find((m) => m.id === lea.id)
  expect(leaAfter?.admin).toBe(false)
  expect(leaAfter?.roleIds).toContain('admin')
  expect(leaAfter?.roleIds ?? []).not.toContain('owner')
  expect(mat.welcome.staff).toBe(true)
  expect(mat.welcome.members.find((m) => m.id === mat.id)?.platformOwner).toBeUndefined()

  // Even if a second global owner joins the hub, the hub keeps strictly ONE Owner (ayk).
  server.admin!.setRole('system', 'a-second-owner', 'owner')
  const secondOwner = await join('SecondOwner', 'a-second-owner')
  const ownersAfterSecond = secondOwner.welcome.members.filter((m) => m.admin || m.platformOwner || m.roleIds?.includes('owner'))
  expect(ownersAfterSecond.map((m) => m.id)).toEqual([ayk.id])
  expect(secondOwner.welcome.members.find((m) => m.id === secondOwner.id)?.platformOwner).toBeUndefined()
  secondOwner.socket.close()

  // Platform Team (mat) has NO moderation rights in Liam's room.
  mat.send({ t: 'channel', op: 'rename', id: zephRoom.id, name: 'Hijacked' })
  expect(await mat.refused()).toBe('forbidden')
  mat.send({ t: 'role', op: 'cell', channel: zephRoom.id, targetId: GUEST_TARGET, perm: PERM.VIEW_CHANNEL, on: false })
  expect(await mat.refused()).toBe('forbidden')
  mat.send({ t: 'room', op: 'mod', channel: zephRoom.id, member: nora.id })
  expect(await mat.refused()).toBe('forbidden')
  mat.send({ t: 'room', op: 'mute', channel: zephRoom.id, member: lou.id })
  expect(await mat.refused()).toBe('forbidden')
  tom.send({ t: 'say', channel: lobbyText.id, text: 'hello hub text' })
  const tomMsg = (await tom.next('message', (m) => m.message.text === 'hello hub text')).message
  mat.send({ t: 'unsay', message: tomMsg.id })
  expect(await mat.refused()).toBe('forbidden')

  // Platform Owner (ayk) has FULL owner rights in Liam's room:
  // rename, room settings, naming/removing room mods, muting a room mod, deleting messages.
  ayk.send({ t: 'channel', op: 'rename', id: zephRoom.id, name: 'ZephRenamed' })
  await liam.next('channels', (m) => m.channels.find((c) => c.id === zephRoom.id)?.name === 'ZephRenamed')
  ayk.send({ t: 'roomcfg', channel: zephRoom.id, modKickOnly: true })
  await liam.next('channels', (m) => m.channels.find((c) => c.id === zephRoom.id)?.modKickOnly === true)
  ayk.send({ t: 'room', op: 'mod', channel: zephRoom.id, member: nora.id })
  await liam.next('channels', (m) => !!m.channels.find((c) => c.id === zephRoom.id)?.mods?.includes(nora.id))
  ayk.send({ t: 'room', op: 'mute', channel: zephRoom.id, member: tom.id })
  expect((await tom.next('room_muted')).channel).toBe(zephRoom.id)
  ayk.send({ t: 'unsay', message: tomMsg.id })
  expect((await liam.next('unsaid')).message).toBe(tomMsg.id)

  // Platform Owner (ayk) is protected from being muted/paused/banned by room mods AND room owner.
  tom.send({ t: 'room', op: 'mute', channel: zephRoom.id, member: ayk.id })
  expect(await tom.refused()).toBe('forbidden')
  liam.send({ t: 'room', op: 'mute', channel: zephRoom.id, member: ayk.id })
  expect(await liam.refused()).toBe('forbidden')
  liam.send({ t: 'room', op: 'ban', channel: zephRoom.id, member: ayk.id })
  expect(await liam.refused()).toBe('forbidden')

  // Neither Platform Owner nor Team can delete the shared hub Lobby.
  ayk.send({ t: 'channel', op: 'delete', id: lobby.id })
  expect(await ayk.refused()).toBe('forbidden')
  mat.send({ t: 'channel', op: 'delete', id: lobby.id })
  expect(await mat.refused()).toBe('forbidden')

  // Platform Owner can delete Liam's room.
  ayk.send({ t: 'channel', op: 'delete', id: zephRoom.id })
  await liam.next('channels', (m) => !m.channels.some((c) => c.id === zephRoom.id))
  await server.stop()
})

test('moderate mod/unmod broadcasts member and channels in real time, works on open hub, and keeps admin mod flag', async () => {
  const { server, lea, liam } = await hubWithSquad({ legacyRoomKeys: true })
  // Lea is the open hub owner (`admin: true`): hub `moderate mod/unmod` works in real time.
  lea.send({ t: 'channel', op: 'create', name: 'StaffOnly', kind: 'voice', closed: true })
  const staffCh = (await lea.next('channels', (m) => m.channels.some((c) => c.name === 'StaffOnly'))).channels.find((c) => c.name === 'StaffOnly')!
  await liam.next('channels')
  lea.send({ t: 'moderate', op: 'mod', member: liam.id })
  const promoted = (await liam.next('member', (m) => m.member.id === liam.id && m.member.mod === true)).member
  expect(promoted.roleIds).toContain('mod')
  await liam.next('channels', (m) => m.channels.every((c) => c.id !== staffCh.id))
  lea.send({ t: 'moderate', op: 'unmod', member: liam.id })
  const demoted = (await liam.next('member', (m) => m.member.id === liam.id && !m.member.mod)).member
  expect(demoted.roleIds ?? []).not.toContain('mod')
  await liam.next('channels')
  await server.stop()

  // Private server: `setMod(false)` preserves `mod: true` while `admin` role remains, and `moderate` updates unowned private room visibility.
  const priv = start({ legacyRoomKeys: true, port: 0, data: folder(), quiet: true })
  priv.store.setSetting('admin_key', 'the-key')
  const owner = await person(priv.port, 'Owner', { admin: 'the-key' })
  await owner.next('welcome')
  const bob = await person(priv.port, 'Bob')
  const bobW = await bob.next('welcome')
  await bob.next('member', (m) => m.member.id === bobW.me)
  owner.send({ t: 'channel', op: 'create', name: 'Vault', kind: 'voice', closed: true })
  const vault = (await owner.next('channels', (m) => m.channels.some((c) => c.name === 'Vault'))).channels.find((c) => c.name === 'Vault')!
  await bob.next('channels')
  expect(bobW.channels.some((c) => c.id === vault.id)).toBe(false)

  owner.send({ t: 'moderate', op: 'mod', member: bobW.me })
  await bob.next('member', (m) => m.member.id === bobW.me && m.member.mod === true)
  await bob.next('channels', (m) => m.channels.some((c) => c.id === vault.id))

  owner.send({ t: 'moderate', op: 'unmod', member: bobW.me })
  await bob.next('member', (m) => m.member.id === bobW.me && !m.member.mod)
  await bob.next('channels', (m) => !m.channels.some((c) => c.id === vault.id))

  owner.send({ t: 'role', op: 'assign', member: bobW.me, roleIds: ['admin', 'mod'] })
  await bob.next('member', (m) => m.member.id === bobW.me && !!m.member.roleIds?.includes('admin') && !!m.member.roleIds?.includes('mod'))
  await bob.next('channels', (m) => m.channels.some((c) => c.id === vault.id))
  owner.send({ t: 'moderate', op: 'unmod', member: bobW.me })
  const stillAdmin = (await bob.next('member', (m) => m.member.id === bobW.me && !!m.member.roleIds?.includes('admin') && !m.member.roleIds?.includes('mod'))).member
  expect(stillAdmin.roleIds).toEqual(['admin'])
  expect(stillAdmin.mod).toBe(true)
  await bob.next('channels', (m) => m.channels.some((c) => c.id === vault.id))
  await priv.stop()
})

test('clientVersion is exposed strictly to staff (live, on welcome, in inspect, and scrubbed on demotion)', async () => {
  const front = 'new.places.test'
  const host = 'hub.places.test'
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  server.admin!.setRole('system', 'a-ayk', 'owner')
  server.admin!.setRole('system', 'a-mat', 'team')
  const join = async (name: string, account: string) => {
    const who = await person(server.port, 'x', { host, account: await pass(account, name, host) })
    const welcome = await who.next('welcome')
    return Object.assign(who, { id: welcome.me, welcome })
  }
  const ayk = await join('Ayk', 'a-ayk')
  const mat = await join('Mat', 'a-mat')
  const liam = await join('Liam', 'a-liam')
  const tom = await join('Tom', 'a-tom')
  // Connect Liam to the front desk (`new.places.test`) announcing desktop 1460.0.0 on Windows.
  const zephPass = await pass('a-liam', 'Liam', front)
  const hws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: front } })
  await new Promise<void>((resolve, reject) => {
    hws.onopen = () => {
      hws.send(JSON.stringify({ t: 'hello', pass: zephPass, device: { kind: 'desktop', os: 'Windows', version: '1460.0.0' } }))
    }
    hws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as { t?: string }
      if (msg.t === 'welcome') resolve()
    }
    hws.onerror = () => reject(new Error('home ws error'))
  })
  // Staff (ayk, mat) receive live clientVersion update.
  const aykSeen = await ayk.next('member', (m) => m.member.id === liam.id && m.member.clientVersion === 'v1460 · Windows')
  expect(aykSeen.member.clientVersion).toBe('v1460 · Windows')
  await mat.next('member', (m) => m.member.id === liam.id && m.member.clientVersion === 'v1460 · Windows')
  // Non-staff (tom) never receives clientVersion on welcome or live announce.
  const newcomer = await join('Nora', 'a-nora')
  expect(newcomer.welcome.members.find((m) => m.id === liam.id)?.clientVersion).toBeUndefined()
  liam.send({ t: 'set_mood', member: liam.id, mood: 'hi' })
  const tomUpdate = await tom.next('member', (m) => m.member.id === liam.id && m.member.mood === 'hi')
  expect(tomUpdate.member.clientVersion).toBeUndefined()
  const aykUpdate = await ayk.next('member', (m) => m.member.id === liam.id && m.member.mood === 'hi')
  expect(aykUpdate.member.clientVersion).toBe('v1460 · Windows')
  // Inspect dossier includes clientVersion for staff.
  ayk.send({ t: 'inspect', member: liam.id })
  const dossier = await ayk.next('inspected')
  expect(dossier.info.clientVersion).toBe('v1460 · Windows')
  // Demoting Mat from team immediately scrubs clientVersion from Mat's member feed.
  expect(server.admin!.setRole('a-ayk', 'a-mat', 'user')).toBe('ok')
  const scrubbed = await mat.next('member', (m) => m.member.id === liam.id && m.member.mood === 'hi' && m.member.clientVersion === undefined)
  expect(scrubbed.member.clientVersion).toBeUndefined()
  hws.close()
  await server.stop()
})

test('on a private user server, Rooftop platform owner and staff have zero kick/mod/settings powers and can be banned by the server owner', async () => {
  const front = 'new.places.test'
  const server = start({ port: 0, data: folder(), quiet: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  server.admin!.setRole('system', 'a-ayk', 'owner')
  server.admin!.setRole('system', 'a-mat', 'team')

  // Capponuts creates his own private server via the hosted place API.
  const ownerPass = await pass('a-cap', 'Capponuts', front)
  const createRes = await fetch(`http://127.0.0.1:${server.port}/api/places`, {
    method: 'POST',
    headers: { host: front, 'content-type': 'application/json', authorization: `Bearer ${ownerPass}`, 'x-forwarded-for': '203.0.113.11' },
    body: JSON.stringify({ name: 'Nuts' }),
  })
  expect(createRes.status).toBe(200)
  const created = await createRes.json() as { address: string; admin: string; invitation?: string }
  const privHost = new URL(created.address).host

  const joinPriv = async (name: string, account: string, opts?: { admin?: string; invitation?: string }) => {
    const who = await person(server.port, 'x', {
      host: privHost,
      account: await pass(account, name, privHost),
      ...(opts?.admin ? { admin: opts.admin } : {}),
      ...(opts?.invitation ? { invitation: opts.invitation } : {}),
    })
    const welcome = await who.next('welcome')
    return Object.assign(who, { id: welcome.me, welcome })
  }

  const cap = await joinPriv('Capponuts', 'a-cap', { admin: created.admin })
  const ayk = await joinPriv('Ayk', 'a-ayk', { invitation: created.invitation })
  const mat = await joinPriv('Mat', 'a-mat', { invitation: created.invitation })
  const peer = await joinPriv('Goulta', 'a-goulta', { invitation: created.invitation })

  // Platform Owner and Staff do NOT get `platformOwner` on Capponuts' private server,
  // but DO keep their read-only anti-scam `rooftopTeam: true` identity badge everywhere.
  expect(ayk.welcome.members.find((m) => m.id === ayk.id)?.platformOwner).toBeUndefined()
  expect(mat.welcome.members.find((m) => m.id === mat.id)?.platformOwner).toBeUndefined()
  expect(ayk.welcome.members.find((m) => m.id === ayk.id)?.rooftopTeam).toBe(true)
  expect(mat.welcome.members.find((m) => m.id === mat.id)?.rooftopTeam).toBe(true)
  expect(cap.welcome.members.find((m) => m.id === cap.id)?.rooftopTeam).toBeUndefined()
  expect(peer.welcome.members.find((m) => m.id === peer.id)?.rooftopTeam).toBeUndefined()

  // Unauthenticated guests cannot join a server at all (refused with 'identity').
  const guestImp = await person(server.port, 'Rooftop Support', { host: privHost, invite: cap.welcome.invite, asGuest: true })
  expect((await guestImp.next('refused')).reason).toBe('identity')
  guestImp.socket.close()

  // Non-staff users cannot impersonate official/team names via rename or profile on a server.
  peer.send({ t: 'rename', name: 'Rooftop Support' })
  expect(await peer.refused()).toBe('bad')
  peer.send({ t: 'rename', name: 'Équipe Rooftop' })
  expect(await peer.refused()).toBe('bad')
  peer.send({ t: 'profile', name: 'Rooftop Official' })
  expect(await peer.refused()).toBe('bad')

  // Revoking Mat's team role clears `rooftopTeam` live even on a private server.
  expect(server.admin!.setRole('a-ayk', 'a-mat', 'user')).toBe('ok')
  const demoted = await cap.next('member', (m) => m.member.id === mat.id && m.member.rooftopTeam === undefined)
  expect(demoted.member.rooftopTeam).toBeUndefined()
  expect(server.admin!.setRole('a-ayk', 'a-mat', 'team')).toBe('ok')
  const promoted = await cap.next('member', (m) => m.member.id === mat.id && m.member.rooftopTeam === true)
  expect(promoted.member.rooftopTeam).toBe(true)

  const lounge = cap.welcome.channels.find((c) => c.kind === 'voice')!
  cap.send({ t: 'roomcfg', channel: lounge.id, modKickOnly: true })
  await ayk.next('channels', (m) => m.channels.find((c) => c.id === lounge.id)?.modKickOnly === true)

  // Neither Platform Owner nor Staff can kick/ban/remove/mute/delete/change AFK/read audit log on Capponuts' server.
  ayk.send({ t: 'room', op: 'kick', channel: lounge.id, member: peer.id })
  expect(await ayk.refused()).toBe('forbidden')
  mat.send({ t: 'room', op: 'kick', channel: lounge.id, member: peer.id })
  expect(await mat.refused()).toBe('forbidden')
  ayk.send({ t: 'moderate', op: 'remove', member: peer.id })
  expect(await ayk.refused()).toBe('forbidden')
  ayk.send({ t: 'moderate', op: 'ban', member: peer.id })
  expect(await ayk.refused()).toBe('forbidden')
  ayk.send({ t: 'settings', afkTimeoutSecs: 300 })
  expect(await ayk.refused()).toBe('forbidden')
  ayk.send({ t: 'server', afkTimeoutSecs: 300 })
  expect(await ayk.refused()).toBe('forbidden')
  ayk.send({ t: 'channel', op: 'delete', id: lounge.id })
  expect(await ayk.refused()).toBe('forbidden')
  ayk.send({ t: 'modlog', channel: '' })
  expect(await ayk.refused()).toBe('forbidden')

  // Capponuts (the private server owner) CAN ban Rooftop platform staff and platform owner from his own server.
  cap.send({ t: 'moderate', op: 'ban', member: mat.id })
  await cap.next('member', (m) => m.member.id === mat.id && m.member.banned === true)
  cap.send({ t: 'moderate', op: 'ban', member: ayk.id })
  await cap.next('member', (m) => m.member.id === ayk.id && m.member.banned === true)

  await server.stop()
})
