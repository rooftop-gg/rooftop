// Who may change a room's « Accès », and every way in that follows it (Astra's review, 19 Dec. 2026): R1 who may
// change what, R2 one rule for seeing, writing, speaking and sharing, R3 everything checked again after a change.
import { expect, test } from 'bun:test'
import type { ClientMessage } from '../../shared/protocol'
import { GUEST_TARGET, PERM } from '../../shared/roles'
import { start } from '../host/start'
import { folder, hubWithSquad, pass, passKey, person } from '../tests/testkit'

/** A server of its own: Ayk owns it, Nora is its Moderator, Liam a member. */
async function staffServer({ legacyRoomKeys = false } = {}) {
  const server = start({ legacyRoomKeys, data: folder(), port: 0, quiet: true })
  server.store.setSetting('admin_key', 'k')
  const join = async (name: string, extra: { admin?: string } = {}) => {
    const who = await person(server.port, name, extra)
    const welcome = await who.next('welcome')
    return Object.assign(who, { id: welcome.me, welcome })
  }
  const owner = await join('Ayk', { admin: 'k' })
  const mod = await join('Nora')
  const member = await join('Liam')
  owner.send({ t: 'moderate', op: 'mod', member: mod.id })
  await owner.next('member', (m) => m.member.id === mod.id && m.member.mod === true)
  // A new server is born with « général » and « Vocal général ».
  const general = owner.welcome.channels.find((c) => c.kind === 'text')!
  const lounge = owner.welcome.channels.find((c) => c.kind === 'voice')!
  return { server, owner, mod, member, general, lounge }
}

test('on a key, as before « Accès »: its key or a line ticked opens it; someone unticked stays out, key or not', async () => {
  const { server, owner, member, lounge } = await staffServer({ legacyRoomKeys: true })
  member.inbox.length = 0
  owner.send({ t: 'role', op: 'access', channel: lounge.id, who: 'key' })
  await member.next('channels', (m) => !m.channels.some((c) => c.id === lounge.id))
  const beforeRole = new Set(member.inbox)
  owner.send({ t: 'role', op: 'cell', channel: lounge.id, targetId: 'member', perm: PERM.VIEW_CHANNEL, on: true })
  const viaRole = await member.next('channels', (m) => !beforeRole.has(m) && m.channels.some((c) => c.id === lounge.id))
  expect(viaRole.channels.find(c => c.id === lounge.id)?.hasRoomKey).toBeUndefined()
  const beforeHide = new Set(member.inbox)
  owner.send({ t: 'role', op: 'cell', channel: lounge.id, targetId: 'member', perm: PERM.VIEW_CHANNEL, on: false })
  await member.next('channels', (m) => !beforeHide.has(m) && !m.channels.some((c) => c.id === lounge.id))
  // Unticked by name: their key does not open it.
  const beforeGrant = new Set(member.inbox)
  owner.send({ t: 'roomcfg', channel: lounge.id, grant: member.id })
  const given = await member.next('channels', (m) => !beforeGrant.has(m) && m.channels.some((c) => c.id === lounge.id))
  const admitted = given.channels.find(c => c.id === lounge.id)!
  expect(admitted.hasRoomKey).toBe(true)
  expect(admitted.keys).toBeUndefined()
  server.store.setChannelOverride(lounge.id, 'member', member.id, 0, PERM.VIEW_CHANNEL)
  member.send({ t: 'voice', state: { channel: lounge.id, muted: false, deafened: false } })
  expect(await member.refused()).toBe('private_room')
  await server.stop()
})

test('a key is given by one\'s real rank: never to someone level with oneself, never to oneself but by the owner or an admin', async () => {
  const { server, owner, mod, member, lounge } = await staffServer({ legacyRoomKeys: true })
  owner.send({ t: 'role', op: 'access', channel: lounge.id, who: 'key' })
  mod.send({ t: 'roomcfg', channel: lounge.id, grant: mod.id })
  expect(await mod.refused()).toBe('forbidden')
  owner.send({ t: 'moderate', op: 'mod', member: member.id })
  await owner.next('member', (m) => m.member.id === member.id && m.member.mod === true)
  mod.send({ t: 'roomcfg', channel: lounge.id, grant: member.id })
  expect(await mod.refused()).toBe('forbidden')
  owner.send({ t: 'roomcfg', channel: lounge.id, grant: owner.id })
  await owner.next('channels', (m) => !!m.channels.find((c) => c.id === lounge.id)?.keys?.includes(owner.id))
  expect(server.store.channel(lounge.id)!.keys).toEqual([owner.id])
  await server.stop()
})

test('an app from before « Accès »: its profiles and « no guests » still work for the owner and the admins, said in the new terms', async () => {
  const { server, owner, mod, member, general } = await staffServer({ legacyRoomKeys: true })
  const old = (who: typeof owner, message: Record<string, unknown>) => who.send(message as unknown as ClientMessage)
  const lines = () => server.store.channelOverrides(general.id)
  const until = async (ok: () => boolean) => { for (let i = 0; i < 60 && !ok(); i += 1) await Bun.sleep(50); expect(ok()).toBe(true) }
  old(mod, { t: 'role', op: 'preset', channel: general.id, preset: 'private' })
  expect(await mod.refused()).toBe('forbidden')
  old(mod, { t: 'roomcfg', channel: general.id, noGuests: true })
  expect(await mod.refused()).toBe('forbidden')
  old(owner, { t: 'role', op: 'preset', channel: general.id, preset: 'announcements' })
  await until(() => lines().some((o) => o.targetId === GUEST_TARGET))
  expect(lines().find((o) => o.targetId === 'member')).toMatchObject({ allow: 0, deny: PERM.SEND_MESSAGES })
  expect(lines().find((o) => o.targetId === GUEST_TARGET)).toMatchObject({ allow: 0, deny: PERM.SEND_MESSAGES })
  member.send({ t: 'say', channel: general.id, text: 'hello' })
  expect(await member.refused()).toBe('readonly')
  old(owner, { t: 'role', op: 'preset', channel: general.id, preset: 'private' })
  await until(() => server.store.channel(general.id)!.access === 'key')
  await member.next('channels', (m) => !m.channels.some((c) => c.id === general.id))
  old(owner, { t: 'role', op: 'preset', channel: general.id, preset: 'open' })
  await until(() => !server.store.channel(general.id)!.access && !lines().some((o) => o.targetId === 'member'))
  old(owner, { t: 'roomcfg', channel: general.id, noGuests: true })
  await until(() => lines().some((o) => o.targetId === GUEST_TARGET && (o.deny & PERM.VIEW_CHANNEL) !== 0))
  old(owner, { t: 'roomcfg', channel: general.id, noGuests: false })
  await until(() => !lines().some((o) => o.targetId === GUEST_TARGET && (o.deny & PERM.VIEW_CHANNEL) !== 0))
  await server.stop()
})

test('hierarchy: a Moderator neither chooses who comes in nor touches the staff\'s lines', async () => {
  const { server, mod, member, lounge } = await staffServer()
  mod.send({ t: 'role', op: 'access', channel: lounge.id, who: 'roles' })
  expect(await mod.refused()).toBe('forbidden')
  mod.send({ t: 'role', op: 'cell', channel: lounge.id, targetId: 'admin', perm: PERM.SEND_MESSAGES, on: false })
  expect(await mod.refused()).toBe('forbidden')
  mod.send({ t: 'role', op: 'cell', channel: lounge.id, targetId: 'mod', perm: PERM.SEND_MESSAGES, on: false })
  expect(await mod.refused()).toBe('forbidden')
  expect(server.store.channelOverrides(lounge.id)).toEqual([])
  // A line below theirs, a right they hold: fine.
  mod.send({ t: 'role', op: 'cell', channel: lounge.id, targetId: 'member', perm: PERM.STREAM_VIDEO, on: false })
  await member.next('channels', (m) => (m.channels.find((c) => c.id === lounge.id)?.overrides ?? []).some((o) => o.targetId === 'member'))
  await server.stop()
})

test('no giving oneself what one does not hold: not through the members\' line, not through one\'s own', async () => {
  const { server, mod, lounge } = await staffServer()
  mod.send({ t: 'role', op: 'override', channel: lounge.id, targetKind: 'role', targetId: 'member', allow: PERM.MANAGE_ROLES, deny: 0 })
  expect(await mod.refused()).toBe('forbidden')
  mod.send({ t: 'role', op: 'override', channel: lounge.id, targetKind: 'member', targetId: mod.id, allow: PERM.SEND_MESSAGES, deny: 0 })
  expect(await mod.refused()).toBe('forbidden')
  expect(server.store.channelOverrides(lounge.id)).toEqual([])
  await server.stop()
})

test('« Rôles choisis »: the guests lose the room from their list too, not only its call', async () => {
  const { server, heri, lou, room } = await hubWithSquad()
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'roles' })
  await lou.next('channels', (m) => !m.channels.some((c) => c.id === room.id))
  await server.stop()
})

test('an announcement room: ticking a custom role\'s « Écrire » lets that role write while default members stay read-only', async () => {
  const { server, host, heri, liam, lou, text } = await hubWithSquad()
  heri.send({ t: 'role', op: 'create', name: 'Speakers', perms: PERM.VIEW_CHANNEL | PERM.SEND_MESSAGES })
  const speakers = (await heri.next('roles', (m) => m.roles.some((r) => r.name === 'Speakers'))).roles.find((r) => r.name === 'Speakers')!
  heri.send({ t: 'role', op: 'assign', member: liam.id, roleIds: [speakers.id] })
  await liam.next('member', (m) => m.member.id === liam.id && !!m.member.roleIds?.includes(speakers.id))
  heri.send({ t: 'roomcfg', channel: text.id, readonly: true })
  await liam.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.readonly)
  const beforeUnlock = new Set(liam.inbox)
  heri.send({ t: 'role', op: 'cell', channel: text.id, targetId: speakers.id, perm: PERM.SEND_MESSAGES, on: true })
  await liam.next('channels', (m) => !beforeUnlock.has(m) && (m.channels.find((c) => c.id === text.id)?.overrides ?? []).some((o) => o.targetId === speakers.id && (o.allow & PERM.SEND_MESSAGES) !== 0))
  liam.send({ t: 'say', channel: text.id, text: 'oui' })
  await liam.next('message', (m) => m.message.text === 'oui')
  lou.send({ t: 'say', channel: text.id, text: 'moi aussi' })
  expect(await lou.refused()).toBe('readonly')
  const guest = await person(server.port, 'Stranger', { host, asGuest: true })
  expect((await guest.next('refused')).reason).toBe('identity')
  guest.socket.close()
  await server.stop()
})

test('a Moderator no longer one leaves the call of a room on a key at once', async () => {
  const { server, owner, mod, lounge } = await staffServer({ legacyRoomKeys: true })
  owner.send({ t: 'role', op: 'access', channel: lounge.id, who: 'key' })
  await mod.next('channels', (m) => !!m.channels.find((c) => c.id === lounge.id)?.closed)
  mod.send({ t: 'voice', state: { channel: lounge.id, muted: false, deafened: false } })
  await mod.next('media')
  owner.send({ t: 'moderate', op: 'unmod', member: mod.id })
  expect((await mod.next('room_kicked')).channel).toBe(lounge.id)
  await server.stop()
})

test('guests read their own line: « Rôles choisis » leaves a guest\'s ticked « Écrire » as it was', async () => {
  const { server, heri, room } = await hubWithSquad()
  heri.send({ t: 'role', op: 'cell', channel: room.id, targetId: GUEST_TARGET, perm: PERM.SEND_MESSAGES, on: false })
  await heri.next('channels', (m) => (m.channels.find((c) => c.id === room.id)?.overrides ?? []).some((o) => o.targetId === GUEST_TARGET))
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'roles' })
  const after = (await heri.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.access === 'roles')).channels.find((c) => c.id === room.id)!
  expect(after.overrides?.find((o) => o.targetId === GUEST_TARGET)?.deny).toBe(PERM.SEND_MESSAGES)
  // The members' line only says « Voir » unticked, as the previous version reads « Rôles choisis ».
  expect(after.overrides?.find((o) => o.targetId === 'member')).toMatchObject({ allow: 0, deny: PERM.VIEW_CHANNEL })
  expect(after.overrides?.some((o) => o.targetId === 'mod' || o.targetId === 'admin')).toBe(false)
  await server.stop()
})

// The second review (20 Dec. 2026): who comes in is a field of the room (M1), the staff never inherit a members' box
// (M2), every change of rights goes the one way out (M3), voice seen person by person (M4).

test('M1: a box never changes who comes in; only the room\'s owner or the server\'s admins do', async () => {
  const { server, owner, mod, lounge } = await staffServer()
  owner.send({ t: 'role', op: 'access', channel: lounge.id, who: 'roles' })
  await mod.next('channels', (m) => m.channels.find((c) => c.id === lounge.id)?.access === 'roles')
  // The Moderator ticks the members' « Voir »: the members see it, it stays on « Rôles choisis ».
  mod.send({ t: 'role', op: 'cell', channel: lounge.id, targetId: 'member', perm: PERM.VIEW_CHANNEL, on: true })
  const after = (await owner.next('channels', (m) => (m.channels.find((c) => c.id === lounge.id)?.overrides ?? []).some((o) => o.targetId === 'member'))).channels.find((c) => c.id === lounge.id)!
  expect(after.access).toBe('roles')
  mod.send({ t: 'role', op: 'access', channel: lounge.id, who: 'all' })
  expect(await mod.refused()).toBe('forbidden')
  await server.stop()
})

test('M2: the staff never inherit a members\' box, and nobody edits their lines', async () => {
  const { server, owner, mod, general } = await staffServer()
  owner.send({ t: 'role', op: 'cell', channel: general.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: false })
  await mod.next('channels', (m) => (m.channels.find((c) => c.id === general.id)?.overrides ?? []).some((o) => o.targetId === 'member'))
  mod.send({ t: 'say', channel: general.id, text: 'still the staff' })
  await mod.next('message', (m) => m.message.text === 'still the staff')
  for (const line of ['mod', 'admin']) {
    owner.send({ t: 'role', op: 'cell', channel: general.id, targetId: line, perm: PERM.SEND_MESSAGES, on: false })
    expect(await owner.refused()).toBe('forbidden')
  }
  await server.stop()
})

test('M1: back from « Rôles choisis » to everyone, the guests come back by their own line', async () => {
  const { server, heri, lou, room } = await hubWithSquad()
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'roles' })
  expect((await lou.next('room_kicked')).channel).toBe(room.id)
  const beforeReopen = new Set(lou.inbox)
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'all' })
  await lou.next('channels', (m) => !beforeReopen.has(m) && m.channels.some((c) => c.id === room.id && !c.access))
  lou.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await lou.next('media')
  await server.stop()
})

test('M1: its key opens a room that was on « Rôles choisis » before', async () => {
  const { server, heri, liam, room } = await hubWithSquad({ legacyRoomKeys: true })
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'roles' })
  expect((await liam.next('room_kicked')).channel).toBe(room.id)
  heri.send({ t: 'role', op: 'access', channel: room.id, who: 'key' })
  await heri.next('channels', (m) => m.channels.find((c) => c.id === room.id)?.access === 'key')
  heri.send({ t: 'roomcfg', channel: room.id, grant: liam.id })
  await liam.next('channels', (m) => m.channels.some((c) => c.id === room.id && c.access === 'key'))
  liam.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
  await liam.next('media')
  await server.stop()
})

test('M3: a key is taken back by whoever leads the room, never from someone level with them', async () => {
  const { server, owner, mod, member, lounge } = await staffServer({ legacyRoomKeys: true })
  owner.send({ t: 'moderate', op: 'mod', member: member.id })
  await owner.next('member', (m) => m.member.id === member.id && m.member.mod === true)
  owner.send({ t: 'role', op: 'access', channel: lounge.id, who: 'key' })
  owner.send({ t: 'roomcfg', channel: lounge.id, grant: member.id })
  await owner.next('channels', (m) => !!m.channels.find((c) => c.id === lounge.id)?.keys?.includes(member.id))
  mod.send({ t: 'roomcfg', channel: lounge.id, revoke: member.id })
  expect(await mod.refused()).toBe('forbidden')
  await server.stop()
})

test('M3: a role taken away from the back office puts them out of a call they may no longer be in', async () => {
  const server = start({ port: 0, data: folder(), quiet: true, places: 'places.test', main: 'hub', accountKey: passKey })
  const made = await fetch(`http://localhost:${server.port}/api/places`, { method: 'POST', headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await pass('a-ada', 'Ada', 'new.places.test')}`, 'x-forwarded-for': '203.0.113.9' }, body: JSON.stringify({ name: 'Garage' }) })
  expect(made.status).toBe(200)
  const host = 'garage.places.test'
  const ada = await person(server.port, 'Ada', { account: await pass('a-ada', 'Ada', host), host })
  const welcome = await ada.next('welcome')
  const liam = await person(server.port, 'Liam', { account: await pass('a-liam', 'Liam', host), host, invite: welcome.invite! })
  const zephId = (await liam.next('welcome')).me
  const lounge = welcome.channels.find((c) => c.kind === 'voice')!
  ada.send({ t: 'moderate', op: 'mod', member: zephId })
  await ada.next('member', (m) => m.member.id === zephId && m.member.mod === true)
  ada.send({ t: 'role', op: 'access', channel: lounge.id, who: 'roles' })
  await liam.next('channels', (m) => m.channels.find((c) => c.id === lounge.id)?.access === 'roles')
  liam.send({ t: 'voice', state: { channel: lounge.id, muted: false, deafened: false } })
  await liam.next('media')
  server.admin.setRole('system', 'a-boss', 'owner')
  const front = 'new.places.test'
  const url = `https://${front}/api/admin/users/a-liam/place-role`
  const res = await server.admin.handle(new Request(url, { method: 'POST', headers: { authorization: `Bearer ${await pass('a-boss', 'Boss', front)}`, 'content-type': 'application/json' }, body: JSON.stringify({ slug: 'garage', role: 'member', reason: 'test' }) }), new URL(url))
  expect(res?.status).toBe(200)
  expect((await liam.next('room_kicked')).channel).toBe(lounge.id)
  await server.stop()
})

test('M4: someone unticked alone in a room seen by all does not see who talks in it', async () => {
  const { server, heri, liam, tom, room } = await hubWithSquad()
  heri.send({ t: 'role', op: 'override', channel: room.id, targetKind: 'member', targetId: tom.id, allow: 0, deny: PERM.VIEW_CHANNEL })
  expect((await tom.next('room_kicked')).channel).toBe(room.id)
  while (!(await tom.none('member', undefined, 300))) { /* what came before */ }
  liam.send({ t: 'voice', state: { channel: room.id, muted: true, deafened: false } })
  const seen = await tom.next('member', (m) => m.member.id === liam.id)
  expect(seen.member.voice).toBeUndefined()
  await server.stop()
})

test('a role given to oneself brings nothing one did not hold', async () => {
  const { server, owner, member } = await staffServer()
  const chief = server.store.createRole({ name: 'Chef', perms: PERM.MANAGE_CHANNELS })
  const helper = server.store.createRole({ name: 'Aide', perms: PERM.MANAGE_ROLES })
  if (typeof chief === 'string' || typeof helper === 'string') throw new Error('roles')
  expect(helper.position).toBeGreaterThan(chief.position)
  owner.send({ t: 'role', op: 'assign', member: member.id, roleIds: [helper.id] })
  await member.next('member', (m) => m.member.id === member.id && !!m.member.roleIds?.includes(helper.id))
  member.send({ t: 'role', op: 'assign', member: member.id, roleIds: [helper.id, chief.id] })
  expect(await member.refused()).toBe('forbidden')
  await server.stop()
})

test('an edit is a message written: « Écrire » unticked, no edit', async () => {
  const { server, owner, member, general } = await staffServer()
  member.send({ t: 'say', channel: general.id, text: 'first' })
  const said = (await member.next('message', (m) => m.message.text === 'first')).message
  owner.send({ t: 'role', op: 'cell', channel: general.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: false })
  await member.next('channels', (m) => (m.channels.find((c) => c.id === general.id)?.overrides ?? []).some((o) => o.targetId === 'member'))
  member.send({ t: 'edit', message: said.id, text: 'changed' })
  expect(await member.refused()).toBe('readonly')
  await server.stop()
})

test('an override that changes nothing does nothing, not even a line in the log', async () => {
  const { server, member, general } = await staffServer()
  member.send({ t: 'role', op: 'override_clear', channel: general.id, targetKind: 'role', targetId: 'member' })
  await member.none('error', undefined, 300)
  expect(server.store.modLog(general.id)).toEqual([])
  await server.stop()
})

test('every connected member has an account (`player: true`) and unauthenticated guests are refused at the door', async () => {
  const { server, host, lou, liam } = await hubWithSquad()
  expect(lou.welcome.members.find((m) => m.id === lou.id)?.player).toBe(true)
  expect(lou.welcome.members.find((m) => m.id === liam.id)?.player).toBe(true)
  const guest = await person(server.port, 'Stranger', { host, asGuest: true })
  expect((await guest.next('refused')).reason).toBe('identity')
  guest.socket.close()
  await server.stop()
})

test('a role taken off oneself brings nothing either: the whole set after the change is weighed', async () => {
  const { server, owner, member, general } = await staffServer()
  const quiet = server.store.createRole({ name: 'Muet', perms: 0 })
  const helper = server.store.createRole({ name: 'Aide', perms: PERM.MANAGE_ROLES })
  if (typeof quiet === 'string' || typeof helper === 'string') throw new Error('roles')
  server.store.setChannelOverride(general.id, 'role', quiet.id, 0, PERM.SEND_MESSAGES)
  owner.send({ t: 'role', op: 'assign', member: member.id, roleIds: [helper.id, quiet.id] })
  await member.next('member', (m) => m.member.id === member.id && !!m.member.roleIds?.includes(quiet.id))
  member.send({ t: 'role', op: 'assign', member: member.id, roleIds: [helper.id] })
  expect(await member.refused()).toBe('forbidden')
  expect(server.store.memberRoles(member.id)).toContain(quiet.id)
  await server.stop()
})

test('a key does not open a room to someone unticked by name: no « unlocked », nobody inside told', async () => {
  const { server, owner, member, lounge } = await staffServer({ legacyRoomKeys: true })
  owner.send({ t: 'role', op: 'access', channel: lounge.id, who: 'key' })
  await member.next('channels', (m) => !m.channels.some((c) => c.id === lounge.id))
  server.store.setChannelOverride(lounge.id, 'member', member.id, 0, PERM.VIEW_CHANNEL)
  member.send({ t: 'room_unlock', channel: lounge.id, key: server.store.channel(lounge.id)!.inviteCode! })
  expect(await member.refused()).toBe('private_room')
  expect(await member.none('room_unlocked', undefined, 300)).toBe(true)
  await server.stop()
})
