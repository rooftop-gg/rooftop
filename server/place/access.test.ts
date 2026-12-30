// A room's « Accès » tab: who comes in, and one box per role and per thing (see, write, speak, share a screen).
import { expect, test } from 'bun:test'
import { PERM } from '../../shared/roles'
import { livePermission } from '../calls/media'
import { hubWithSquad, person } from '../tests/testkit'

test('Castella’s Hangout: restricted members talk without writing or screen-sharing, custom role does everything, unauthenticated guests are refused', async () => {
  const { server, host, heri, nora, liam, lou, room, text } = await hubWithSquad()
  // Unauthenticated guests are permanently refused at the door.
  const anon = await person(server.port, 'Stranger', { host, asGuest: true })
  expect((await anon.next('refused')).reason).toBe('identity')
  anon.socket.close()

  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  // Its mod leads it but does not own it: the boxes are its owner's.
  nora.send({ t: 'role', op: 'cell', channel: text.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: false })
  expect(await nora.refused()).toBe('forbidden')
  // Create a custom role for Liam so Liam keeps full permissions while default `member` (Lou) is restricted.
  heri.send({ t: 'role', op: 'create', name: 'VIP', perms: PERM.VIEW_CHANNEL | PERM.SEND_MESSAGES | PERM.CONNECT_SPEAK | PERM.STREAM_VIDEO })
  const vip = (await heri.next('roles', (m) => m.roles.some((r) => r.name === 'VIP'))).roles.find((r) => r.name === 'VIP')!
  heri.send({ t: 'role', op: 'assign', member: liam.id, roleIds: [vip.id] })
  await liam.next('member', (m) => m.member.id === liam.id && !!m.member.roleIds?.includes(vip.id))
  heri.send({ t: 'role', op: 'cell', channel: text.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: false })
  heri.send({ t: 'role', op: 'cell', channel: room.id, targetId: 'member', perm: PERM.STREAM_VIDEO, on: false })
  heri.send({ t: 'role', op: 'cell', channel: text.id, targetId: vip.id, perm: PERM.SEND_MESSAGES, on: true })
  heri.send({ t: 'role', op: 'cell', channel: room.id, targetId: vip.id, perm: PERM.STREAM_VIDEO, on: true })
  await lou.next('channels', (m) => (m.channels.find((c) => c.id === text.id)?.overrides ?? []).some((o) => o.targetId === 'member' && o.deny === PERM.SEND_MESSAGES))
  await lou.next('channels', (m) => (m.channels.find((c) => c.id === room.id)?.overrides ?? []).some((o) => o.targetId === 'member' && o.deny === PERM.STREAM_VIDEO))
  await liam.next('channels', (m) => (m.channels.find((c) => c.id === text.id)?.overrides ?? []).some((o) => o.targetId === vip.id && (o.allow & PERM.SEND_MESSAGES) !== 0))
  await liam.next('channels', (m) => (m.channels.find((c) => c.id === room.id)?.overrides ?? []).some((o) => o.targetId === vip.id && (o.allow & PERM.STREAM_VIDEO) !== 0))
  lou.send({ t: 'say', channel: text.id, text: 'salut' })
  expect(await lou.refused()).toBe('readonly')
  liam.send({ t: 'say', channel: text.id, text: 'salut' })
  await liam.next('message', (m) => m.message.text === 'salut')
  // Lou still talks, but the screen she shares does not go out.
  lou.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false, screen: true } })
  expect(await lou.refused()).toBe('forbidden')
  const seen = await heri.next('member', (m) => m.member.id === lou.id && m.member.voice?.channel === room.id)
  expect(seen.member.voice?.screen).toBeUndefined()
  liam.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false, screen: true } })
  expect((await heri.next('member', (m) => m.member.id === liam.id && !!m.member.voice?.screen)).member.voice?.screen).toBe(true)
  // Ticked again: as it came, no box left over. Exclude snapshots from initial setup.
  const beforeRestore = new Set(lou.inbox)
  heri.send({ t: 'role', op: 'cell', channel: text.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: true })
  heri.send({ t: 'role', op: 'cell', channel: room.id, targetId: 'member', perm: PERM.STREAM_VIDEO, on: true })
  await lou.next('channels', (m) => !beforeRestore.has(m) && m.channels.some(
    (c) => c.id === text.id && !c.overrides?.some((o) => o.targetId === 'member'),
  ))
  await lou.next('channels', (m) => !beforeRestore.has(m) && m.channels.some(
    (c) => c.id === room.id && !c.overrides?.some((o) => o.targetId === 'member'),
  ))
  await server.stop()
})

test('who comes in: the chosen roles turn the others and the guests away, the whole server lets them back', async () => {
  const { server, heri, liam, lou, room } = await hubWithSquad({ legacyRoomKeys: true })
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'roles' })
  expect((await liam.next('room_kicked')).channel).toBe(room.id)
  expect((await lou.next('room_kicked')).channel).toBe(room.id)
  const after = (await heri.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.access === 'roles')).channels.find((c) => c.id === room.id)!
  // The members' line only says « Voir » unticked, as the previous version reads « Rôles choisis ».
  expect(after.overrides?.find((o) => o.targetId === 'member')).toMatchObject({ allow: 0, deny: PERM.VIEW_CHANNEL })
  liam.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  expect(await liam.refused()).not.toBe('')
  const beforeReopen = new Set(heri.inbox)
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'all' })
  await heri.next('channels', (m) => !beforeReopen.has(m) && m.channels.some((c) => c.id === room.id && !c.access))
  liam.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await liam.next('media')
  // On a key: closed, and whoever was talking keeps their key.
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'key' })
  const keyed = (await heri.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.access === 'key')).channels.find((c) => c.id === room.id)!
  expect(keyed.keys).toContain(liam.id)
  await server.stop()
})

test('an announcement room from before: ticking « Écrire » for the members opens it, the mods keep writing', async () => {
  const { server, heri, nora, liam, text } = await hubWithSquad()
  heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
  await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
  heri.send({ t: 'roomcfg', channel: text.id, readonly: true })
  await liam.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.readonly)
  liam.send({ t: 'say', channel: text.id, text: 'non' })
  expect(await liam.refused()).toBe('readonly')
  // Earlier snapshots from before the room became read-only can still be queued.
  const beforeUnlock = new Set(liam.inbox)
  heri.send({ t: 'role', op: 'cell', channel: text.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: true })
  await liam.next('channels', (m) => !beforeUnlock.has(m) && m.channels.some((c) => c.id === text.id && !c.readonly))
  liam.send({ t: 'say', channel: text.id, text: 'oui' })
  await liam.next('message', (m) => m.message.text === 'oui')
  nora.send({ t: 'say', channel: text.id, text: 'modo' })
  await nora.next('message', (m) => m.message.text === 'modo')
  await server.stop()
})

/** What the media server reads in a pass: its claims, in the middle of the JWT. */
const grantOf = (token: string): { canPublish?: boolean; canPublishSources?: string[] } =>
  JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()).video

test('« Partager l\'écran » unticked: the media pass itself lets out only the voice, ticked again it lets out the rest', async () => {
  const { server, heri, lou, room } = await hubWithSquad()
  lou.send({ t: 'media' })
  expect(grantOf((await lou.next('media')).token).canPublishSources).toBeUndefined()
  heri.send({ t: 'role', op: 'cell', channel: room.id, targetId: 'member', perm: PERM.STREAM_VIDEO, on: false })
  await lou.next('channels', (m) => (m.channels.find((c) => c.id === room.id)?.overrides ?? []).some((o) => o.targetId === 'member'))
  lou.send({ t: 'media' })
  const held = grantOf((await lou.next('media')).token)
  expect(held.canPublish).toBe(true)
  expect(held.canPublishSources).toEqual(['microphone'])
  const beforeRestore = new Set(lou.inbox)
  heri.send({ t: 'role', op: 'cell', channel: room.id, targetId: 'member', perm: PERM.STREAM_VIDEO, on: true })
  await lou.next('channels', (m) => !beforeRestore.has(m) && m.channels.some(
    (c) => c.id === room.id && !c.overrides?.some((o) => o.targetId === 'member'),
  ))
  lou.send({ t: 'media' })
  expect(grantOf((await lou.next('media')).token).canPublishSources).toBeUndefined()
  await server.stop()
})

test('someone already in the call: the media server is told the same, voice only, or everything again', () => {
  expect(livePermission(true, false)).toEqual({ canSubscribe: true, canPublish: true, canPublishData: true, canPublishSources: ['MICROPHONE'] })
  expect(livePermission(true, true)).toEqual({ canSubscribe: true, canPublish: true, canPublishData: true })
  expect(livePermission(false, false)).toEqual({ canSubscribe: true, canPublish: false, canPublishData: false })
})

test('a screen already shared stops when « Partager l\'écran » is unticked for its role', async () => {
  const { server, heri, liam, room } = await hubWithSquad()
  liam.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false, screen: true } })
  await heri.next('member', (m) => m.member.id === liam.id && !!m.member.voice?.screen)
  // What came about Liam before is read: only what comes after the box counts.
  while (!(await heri.none('member', (m) => m.member.id === liam.id))) { /* drained */ }
  heri.send({ t: 'role', op: 'cell', channel: room.id, targetId: 'member', perm: PERM.STREAM_VIDEO, on: false })
  const after = await heri.next('member', (m) => m.member.id === liam.id && m.member.voice?.channel === room.id && !m.member.voice?.screen)
  expect(after.member.voice?.screen).toBeUndefined()
  await server.stop()
})
