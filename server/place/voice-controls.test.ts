import { expect, setDefaultTimeout, test } from 'bun:test'
import { start } from '../host/start'
import { folder, hubWithSquad, person } from '../tests/testkit'

setDefaultTimeout(30_000)

test('server deafen / undeafen enforces voice.serverDeafened, blocks client unmute, and scopes channel list to leads', async () => {
  const { server, heri, nora, liam, tom, room } = await hubWithSquad()

  // Regular member cannot server-deafen anyone.
  liam.send({ t: 'room', op: 'deafen', channel: room.id, member: tom.id })
  expect(await liam.refused()).toBe('forbidden')

  // Room mod (nora) server-deafens Tom (already seated in room).
  nora.send({ t: 'room', op: 'deafen', channel: room.id, member: tom.id })
  expect((await tom.next('room_deafened')).channel).toBe(room.id)

  const deafMember = (await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.serverDeafened === true)).member
  expect(deafMember.voice?.muted).toBe(true)
  expect(deafMember.voice?.deafened).toBe(true)
  expect(deafMember.voice?.serverDeafened).toBe(true)

  // Channel.serverDeafened is visible to leads (heri), never leaked to regular members (liam).
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.serverDeafened?.includes(tom.id))
  const zephChannels = (await liam.next('channels')).channels.find((c) => c.id === room.id)!
  expect(zephChannels.serverDeafened).toBeUndefined()

  // Client cannot clear serverDeafened or unmute/undeafen themselves via voice op.
  heri.inbox.length = 0
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  const stillDeaf = (await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.channel === room.id)).member
  expect(stillDeaf.voice?.muted).toBe(true)
  expect(stillDeaf.voice?.deafened).toBe(true)
  expect(stillDeaf.voice?.serverDeafened).toBe(true)

  // Room owner lifts server deafen.
  heri.send({ t: 'room', op: 'undeafen', channel: room.id, member: tom.id })
  expect((await tom.next('room_undeafened')).channel).toBe(room.id)
  const undeafMember = (await heri.next('member', (m) => m.member.id === tom.id && !m.member.voice?.serverDeafened)).member
  expect(undeafMember.voice?.deafened).toBe(false)
  expect(undeafMember.voice?.serverDeafened).toBeUndefined()
  await heri.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.serverDeafened)

  await server.stop()
})

test('moderator mute blocks client unmute bypass and moderator unmute cleanly restores muted=false', async () => {
  const { server, heri, nora, tom, room } = await hubWithSquad()

  // Room mod (nora) mutes Tom while seated in room.
  nora.send({ t: 'room', op: 'mute', channel: room.id, member: tom.id })
  expect((await tom.next('room_muted')).channel).toBe(room.id)
  const mutedMember = (await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === true)).member
  expect(mutedMember.voice?.muted).toBe(true)
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.hushed?.includes(tom.id))

  // Tom tries to bypass moderator mute by sending voice muted: false -> server forces muted: true.
  heri.inbox.length = 0
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  const stillMuted = (await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.channel === room.id)).member
  expect(stillMuted.voice?.muted).toBe(true)

  // Moderator lifts the mute -> server clears hushed, lifts forced mute, and announces muted: false without client having to toggle.
  heri.inbox.length = 0
  nora.send({ t: 'room', op: 'unmute', channel: room.id, member: tom.id })
  expect((await tom.next('room_unmuted')).channel).toBe(room.id)
  const unmutedMember = (await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === false)).member
  expect(unmutedMember.voice?.muted).toBe(false)
  await heri.next('channels', (m) => !m.channels.find((c) => c.id === room.id)?.hushed)

  // Tom can now self-mute and self-unmute normally.
  heri.inbox.length = 0
  tom.send({ t: 'voice', state: { channel: room.id, muted: true, deafened: false } })
  expect((await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === true)).member.voice?.muted).toBe(true)
  tom.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  expect((await heri.next('member', (m) => m.member.id === tom.id && m.member.voice?.muted === false)).member.voice?.muted).toBe(false)

  await server.stop()
})

test('no seat limit: an older app asking for one changes nothing, everyone comes into the room', async () => {
  const { server, heri, liam, tom } = await hubWithSquad()
  heri.send({ t: 'channel', op: 'create', name: 'LimitRoom', kind: 'voice', ephemeral: false })
  const limited = (await heri.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'LimitRoom'))).channels.find((c) => c.kind === 'voice' && c.name === 'LimitRoom')!
  heri.send({ t: 'roomcfg', channel: limited.id, userLimit: 1 } as never)
  expect((await liam.next('channels')).channels.find((c) => c.id === limited.id)).not.toHaveProperty('userLimit')
  liam.send({ t: 'voice', state: { channel: limited.id, muted: false, deafened: false } })
  await liam.next('media')
  tom.send({ t: 'voice', state: { channel: limited.id, muted: false, deafened: false } })
  await tom.next('media')
  await server.stop()
})

test('audio bitrate clamps to 8000..=384000 and persists in SQLite across server restart', async () => {
  const data = folder()
  const server1 = start({ port: 0, data, quiet: true })
  const admin = await person(server1.port, 'Admin')
  const welcome1 = await admin.next('welcome')
  server1.store.makeAdmin(welcome1.me)
  const voice = welcome1.channels.find((c) => c.kind === 'voice')!
  expect(voice.bitrate).toBeUndefined() // default 64000

  // Clamp low
  admin.send({ t: 'roomcfg', channel: voice.id, bitrate: 1000 })
  await admin.next('channels', (m) => m.channels.find((c) => c.id === voice.id)?.bitrate === 8000)

  // Clamp high
  admin.send({ t: 'roomcfg', channel: voice.id, bitrate: 999999 })
  await admin.next('channels', (m) => m.channels.find((c) => c.id === voice.id)?.bitrate === 384000)

  // Set 256000, then verify persistence after restart
  admin.send({ t: 'roomcfg', channel: voice.id, bitrate: 256000 })
  await admin.next('channels', (m) => m.channels.find((c) => c.id === voice.id)?.bitrate === 256000)
  await server1.stop()

  const server2 = start({ port: 0, data, quiet: true })
  const admin2 = await person(server2.port, 'Admin2')
  const welcome2 = await admin2.next('welcome')
  const persisted = welcome2.channels.find((c) => c.id === voice.id)!
  expect(persisted.bitrate).toBe(256000)
  await server2.stop()
})

test('the voice status is gone: an app that still sends one is ignored, and keeps its place', async () => {
  const { server, heri, liam } = await hubWithSquad()
  heri.send({ t: 'channel', op: 'create', name: 'StatusRoom', kind: 'voice', ephemeral: false })
  const made = (await heri.next('channels', (m) => m.channels.some((c) => c.name === 'StatusRoom'))).channels.find((c) => c.name === 'StatusRoom')!
  heri.send({ t: 'voice_status', channel: made.id, status: 'Ranked queue' } as unknown as Parameters<typeof heri.send>[0])
  heri.send({ t: 'topic', channel: made.id, topic: 'Ranked' })
  const after = (await liam.next('channels', (m) => m.channels.find((c) => c.id === made.id)?.topic === 'Ranked')).channels.find((c) => c.id === made.id)!
  expect('voiceStatus' in after).toBe(false)
  await server.stop()
})
