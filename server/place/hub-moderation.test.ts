// « Le propriétaire et les modos gardent le contrôle » (20 Dec. 2026): on the hub, rooms are the staff's to make, the
// hub's staff stand above whoever made a room, and its mods ban from the hub.
import { expect, setDefaultTimeout, test } from 'bun:test'
import { hubWithSquad, pass, person, roomFor } from '../tests/testkit'
import { canBanFromServer, PERM, SYSTEM_ROLE_IDS } from '../../shared/roles'

setDefaultTimeout(30_000)

/** Lea (the hub's owner) names Tom a mod of the hub. */
async function withHubMod({ legacyRoomKeys = false } = {}) {
  const hub = await hubWithSquad({ legacyRoomKeys })
  hub.lea.send({ t: 'moderate', op: 'mod', member: hub.tom.id })
  await hub.tom.next('member', (m) => m.member.id === hub.tom.id && m.member.mod === true)
  return hub
}

test('on the hub a member makes no room; a mod of the hub does', async () => {
  const { server, liam, tom } = await withHubMod()
  liam.send({ t: 'channel', op: 'create', name: 'Squat', kind: 'voice' })
  expect(await liam.refused()).toBe('forbidden')
  liam.send({ t: 'channel', op: 'create', name: 'Squat', kind: 'voice', ephemeral: false })
  expect(await liam.refused()).toBe('forbidden')
  tom.send({ t: 'channel', op: 'create', name: 'Squat', kind: 'voice' })
  await tom.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Squat'))
  await server.stop()
})

test('in a room a member was given, its maker never acts on a hub mod, and the hub mod acts on its maker', async () => {
  const { server, heri, liam, tom, nora } = await withHubMod()
  const room = await roomFor(heri, liam, 'LiamRoom')
  liam.send({ t: 'room', op: 'mod', channel: room.id, member: nora.id })
  await liam.next('channels', (m) => !!m.channels.find((c) => c.id === room.id)?.mods?.includes(nora.id))
  for (const one of [liam, tom, nora]) {
    one.send({ t: 'voice', state: { channel: room.id, muted: false, deafened: false } })
    await one.next('media')
  }
  for (const op of ['mute', 'kick', 'ban'] as const) {
    liam.send({ t: 'room', op, channel: room.id, member: tom.id })
    expect(await liam.refused()).toBe('forbidden')
    nora.send({ t: 'room', op, channel: room.id, member: tom.id })
    expect(await nora.refused()).toBe('forbidden')
  }
  liam.send({ t: 'room', op: 'pause', channel: room.id, member: tom.id, minutes: 10 })
  expect(await liam.refused()).toBe('forbidden')
  tom.send({ t: 'room', op: 'mute', channel: room.id, member: liam.id })
  expect((await liam.next('room_muted')).channel).toBe(room.id)
  tom.send({ t: 'room', op: 'kick', channel: room.id, member: nora.id })
  expect((await nora.next('room_kicked')).channel).toBe(room.id)
  await server.stop()
})

test('« Gérer les messages » lets one delete someone else’s message', async () => {
  const { server, lea, liam, tom, lobbyText } = await hubWithSquad()
  lea.send({ t: 'role', op: 'create', name: 'Ménage', color: '#1EFF00', perms: PERM.SEND_MESSAGES | PERM.MANAGE_MESSAGES })
  const role = (await lea.next('roles', (m) => m.roles.some((r) => r.name === 'Ménage'))).roles.find((r) => r.name === 'Ménage')!
  tom.send({ t: 'say', channel: lobbyText.id, text: 'spam' })
  const said = (await tom.next('message', (m) => m.message.text === 'spam')).message
  liam.send({ t: 'unsay', message: said.id })
  expect(await liam.refused()).toBe('forbidden')
  lea.send({ t: 'role', op: 'assign', member: liam.id, roleIds: [role.id] })
  await liam.next('member', (m) => m.member.id === liam.id && !!m.member.roleIds?.includes(role.id))
  liam.send({ t: 'unsay', message: said.id })
  expect((await tom.next('unsaid')).message).toBe(said.id)
  await server.stop()
})

test('a mod of the hub bans from the hub someone below, logged, and the hub’s owner lifts it', async () => {
  const { server, lea, liam, tom } = await withHubMod()
  liam.send({ t: 'moderate', op: 'ban', member: tom.id })
  expect(await liam.refused()).toBe('forbidden')
  tom.send({ t: 'moderate', op: 'ban', member: lea.id })
  expect(await tom.refused()).toBe('forbidden')
  tom.send({ t: 'moderate', op: 'remove', member: liam.id })
  expect(await tom.refused()).toBe('forbidden')
  tom.send({ t: 'moderate', op: 'ban', member: liam.id })
  expect((await liam.next('refused')).reason).toBe('banned')
  // The hub's log says it, to whoever reads it.
  lea.send({ t: 'modlog', channel: '' })
  await lea.next('modlog', (m) => m.channel === '' && m.entries.some((e) => e.action === 'ban' && e.target === liam.id && e.actor === tom.id))
  lea.send({ t: 'moderate', op: 'unban', member: liam.id })
  await lea.next('member', (m) => m.member.id === liam.id && !m.member.banned)
  await server.stop()
})

/** Tom a mod of the hub, and « Secret », Liam's room on a key, that neither Lea nor Tom sees. */
async function withLockedRoom() {
  const hub = await withHubMod({ legacyRoomKeys: true })
  const secret = await roomFor(hub.lea, hub.liam, 'Secret')
  hub.liam.send({ t: 'roomcfg', channel: secret.id, closed: true })
  await hub.liam.next('channels', (m) => m.channels.find((c) => c.id === secret.id)?.access === 'key')
  await hub.tom.next('channels', (m) => !m.channels.some((c) => c.id === secret.id))
  return { ...hub, secret }
}

test('a locked room someone made: its key and who comes in stay its maker’s, never the hub’s staff', async () => {
  const { server, lea, tom, nora, liam, secret } = await withLockedRoom()
  nora.inbox.length = 0
  // A mod of the hub who does not see into it gives nobody its key.
  tom.send({ t: 'roomcfg', channel: secret.id, grant: nora.id })
  expect(await tom.refused()).toBe('forbidden')
  // The hub's owner neither gives herself its key, nor opens it, nor changes it.
  lea.send({ t: 'roomcfg', channel: secret.id, grant: lea.id })
  expect(await lea.refused()).toBe('forbidden')
  lea.send({ t: 'roomcfg', channel: secret.id, closed: false })
  expect(await lea.refused()).toBe('forbidden')
  lea.send({ t: 'roomcfg', channel: secret.id, rotateKey: true })
  expect(await lea.refused()).toBe('forbidden')
  expect(await nora.none('channels', (m) => m.channels.some((c) => c.id === secret.id), 500)).toBe(true)
  // Its maker still gives it.
  liam.send({ t: 'roomcfg', channel: secret.id, grant: nora.id })
  await nora.next('channels', (m) => m.channels.some((c) => c.id === secret.id))
  await server.stop()
})

test('a mod of the hub reads neither the reports nor the log of a locked room it does not see', async () => {
  const { server, heri, tom, liam, text } = await withHubMod({ legacyRoomKeys: true })
  heri.send({ t: 'roomcfg', channel: text.id, closed: true })
  await heri.next('channels', (m) => m.channels.find((c) => c.id === text.id)?.access === 'key')
  heri.send({ t: 'roomcfg', channel: text.id, grant: liam.id })
  await liam.next('channels', (m) => m.channels.some((c) => c.id === text.id && c.access === 'key'))
  liam.send({ t: 'say', channel: text.id, text: 'mon secret' })
  const said = (await heri.next('message', (m) => m.message.text === 'mon secret')).message
  tom.inbox.length = 0
  heri.send({ t: 'report', message: said.id, why: 'spam' })
  await heri.next('reported')
  // Nothing pushed to him, nothing on asking.
  expect(await tom.none('reports', (m) => m.channel === text.id, 500)).toBe(true)
  tom.send({ t: 'reports', channel: text.id })
  expect(await tom.refused()).toBe('forbidden')
  tom.send({ t: 'modlog', channel: text.id })
  expect(await tom.refused()).toBe('forbidden')
  const report = (await heri.next('reports', (m) => m.channel === text.id && m.entries.length > 0)).entries[0]!
  tom.send({ t: 'report_act', id: report.id, act: 'delete' })
  expect(await tom.refused()).toBe('forbidden')
  // Its maker reads them.
  heri.send({ t: 'modlog', channel: text.id })
  await heri.next('modlog', (m) => m.channel === text.id)
  await server.stop()
})

test('the server-wide log keeps a locked room’s lines, its deleted text included, from a hub mod who does not see it', async () => {
  const { server, heri, tom, liam, text } = await withHubMod({ legacyRoomKeys: true })
  heri.send({ t: 'roomcfg', channel: text.id, closed: true })
  await heri.next('channels', (m) => m.channels.find((c) => c.id === text.id)?.access === 'key')
  heri.send({ t: 'roomcfg', channel: text.id, grant: liam.id })
  await liam.next('channels', (m) => m.channels.some((c) => c.id === text.id && c.access === 'key'))
  liam.send({ t: 'say', channel: text.id, text: 'mon secret privé' })
  const said = (await heri.next('message', (m) => m.message.text === 'mon secret privé')).message
  tom.inbox.length = 0
  heri.send({ t: 'unsay', message: said.id })
  // Its maker reads the line, pushed live and on asking.
  await heri.next('modlog', (m) => m.channel === '' && m.entries.some((e) => e.action === 'delete' && e.room === text.id))
  // The hub mod gets the server log pushed, without it.
  const pushed = await tom.next('modlog', (m) => m.channel === '')
  expect(pushed.entries.some((e) => e.room === text.id || (e.detail ?? '').includes('secret'))).toBe(false)
  tom.send({ t: 'modlog', channel: '' })
  const asked = await tom.next('modlog', (m) => m.channel === '')
  expect(asked.entries.some((e) => e.room === text.id || (e.detail ?? '').includes('secret'))).toBe(false)
  heri.send({ t: 'modlog', channel: '' })
  await heri.next('modlog', (m) => m.channel === '' && m.entries.some((e) => e.action === 'delete' && e.detail === 'mon secret privé'))
  await server.stop()
})

test('a mod of the hub can only moderate, not delete another member\'s room', async () => {
  const { server, tom, room } = await withHubMod()
  tom.send({ t: 'channel', op: 'delete', id: room.id })
  expect(await tom.refused()).toBe('forbidden')
  await server.stop()
})

test('a mod of the hub never bans the Rooftop team from it', async () => {
  const { server, tom, join } = await withHubMod()
  server.admin.setRole('system', 'a-mat', 'team')
  const mat = await join('Mat', 'a-mat')
  expect(mat.welcome.staff).toBe(true)
  tom.send({ t: 'moderate', op: 'ban', member: mat.id })
  expect(await tom.refused()).toBe('forbidden')
  await server.stop()
})

test('canBanFromServer matches server hub ban contract (mods and ban roles on hub, never bots/banned/peers)', () => {
  const roles = [
    { id: SYSTEM_ROLE_IDS.OWNER, name: 'Owner', color: '#FF8000', position: 100, hoist: true, perms: 4095, isSystem: true as const },
    { id: SYSTEM_ROLE_IDS.MOD, name: 'Mod', color: '#2E90FF', position: 60, hoist: true, perms: 4093, isSystem: true as const },
    { id: 'voice_only', name: 'Voice', color: '#22C55E', position: 30, hoist: false, perms: PERM.MODERATE_VOICE },
    { id: SYSTEM_ROLE_IDS.MEMBER, name: 'Member', color: '#FFFFFF', position: 0, hoist: false, perms: 820, isDefault: true as const, isSystem: true as const },
  ]
  const owner = { id: 'ayk', admin: true, roleIds: [SYSTEM_ROLE_IDS.OWNER], player: true }
  const modA = { id: 'castella', admin: false, mod: true, roleIds: [SYSTEM_ROLE_IDS.MOD], player: true }
  const modB = { id: 'capponuts', admin: false, mod: true, roleIds: [SYSTEM_ROLE_IDS.MOD], player: true }
  const dj = { id: 'dj', admin: false, roleIds: ['voice_only'], player: true }
  const user = { id: 'troll', admin: false, player: true }
  const banned = { id: 'gone', admin: false, banned: true, player: true }
  const bot = { id: 'bot:mod', admin: false, bot: true }

  expect(canBanFromServer(modA, user, roles)).toBe(true)
  expect(canBanFromServer(modA, owner, roles)).toBe(false)
  expect(canBanFromServer(modA, modB, roles)).toBe(false)
  expect(canBanFromServer(modA, banned, roles)).toBe(false)
  expect(canBanFromServer(modA, bot, roles)).toBe(false)
  expect(canBanFromServer(dj, user, roles)).toBe(false)
  expect(canBanFromServer(owner, modA, roles)).toBe(true)
  expect(canBanFromServer(owner, user, roles)).toBe(true)
})

test('slurs are rejected on place rename, mood, profile, topic, and channel names', async () => {
  const { server, lea, liam, tom, room } = await withHubMod()
  liam.send({ t: 'rename', name: 'nigga' })
  expect(await liam.refused()).toBe('bad')
  liam.send({ t: 'rename', name: 'n.i.g.g.e.r' })
  expect(await liam.refused()).toBe('bad')
  liam.send({ t: 'set_mood', member: liam.id, mood: 'nigger' })
  expect(await liam.refused()).toBe('bad')
  liam.send({ t: 'profile', name: 'clean_name', mood: 'n1gg3r' })
  expect(await liam.refused()).toBe('bad')
  tom.send({ t: 'channel', op: 'create', name: 'nigger-lounge', kind: 'voice' })
  expect(await tom.refused()).toBe('bad')
  lea.send({ t: 'category', op: 'create', name: 'faggots' })
  expect(await lea.refused()).toBe('bad')
  lea.send({ t: 'topic', channel: room.id, topic: 'heil hitler' })
  expect(await lea.refused()).toBe('bad')
  // Benign international values still succeed cleanly.
  liam.send({ t: 'set_mood', member: liam.id, mood: 'Visiting Nigeria' })
  await liam.next('member', (m) => m.member.id === liam.id && m.member.mood === 'Visiting Nigeria')
  // Guest join and legacy slur handles are refused at the hub door.
  const guestSlur = await person(server.port, 'nigger', { host: 'hub.places.test' })
  expect((await guestSlur.next('refused')).reason).toBe('name')
  guestSlur.socket.close()
  const acctSlur = await person(server.port, 'x', { host: 'hub.places.test', account: await pass('a-slur', 'nigga', 'hub.places.test') })
  expect((await acctSlur.next('refused')).reason).toBe('name')
  acctSlur.socket.close()
  // Home presence mood & profile_save reject slurs, and Home door refuses legacy slur handles.
  const homeSocket = async (sub: string, name: string) => {
    const ws = new WebSocket(`ws://localhost:${server.port}/api/home`, { headers: { host: 'new.places.test' } })
    const msgs: Record<string, unknown>[] = []
    let wake: (() => void) | null = null
    ws.onmessage = (ev) => { msgs.push(JSON.parse(String(ev.data)) as Record<string, unknown>); wake?.() }
    const next = async (type: string) => {
      const end = Date.now() + 3000
      for (;;) {
        const i = msgs.findIndex((m) => m.t === type)
        if (i >= 0) return msgs.splice(i, 1)[0]!
        if (Date.now() > end) throw new Error(`no home ${type}`)
        await new Promise<void>((r) => { wake = r; setTimeout(r, 30) })
      }
    }
    await new Promise<void>((r) => { ws.onopen = () => r() })
    ws.send(JSON.stringify({ t: 'hello', pass: await pass(sub, name, 'new.places.test') }))
    return { ws, next }
  }
  const badHome = await homeSocket('a-slur-home', 'nigga')
  await badHome.next('refused')
  badHome.ws.close()
  const okHome = await homeSocket('a-liam', 'Liam')
  await okHome.next('welcome')
  okHome.ws.send(JSON.stringify({ t: 'presence', status: 'online', mood: 'nigger' }))
  expect((await okHome.next('error')).code).toBe('bad')
  okHome.ws.send(JSON.stringify({ t: 'profile_save', profile: { name: 'n1gg3r' } }))
  expect((await okHome.next('error')).code).toBe('bad')
  okHome.ws.send(JSON.stringify({ t: 'profile_save', profile: { mood: 'heil hitler' } }))
  expect((await okHome.next('error')).code).toBe('bad')
  okHome.ws.close()
  // Creating a hosted server with a slur name is rejected.
  const createRes = await fetch(`http://localhost:${server.port}/api/places`, {
    method: 'POST',
    headers: { host: 'new.places.test', 'content-type': 'application/json', authorization: `Bearer ${await pass('a-liam', 'Liam', 'new.places.test')}` },
    body: JSON.stringify({ name: 'nigger-club' }),
  })
  expect(createRes.status).toBe(400)
  await server.stop()
})

test('admins, mods, and owners can edit ban notes anytime; non-mods never see or edit them; unban clears the note', async () => {
  const { server, lea, tom, nora, liam, join } = await withHubMod()

  // Cannot set a ban note on someone who is not banned.
  lea.send({ t: 'moderate', op: 'ban-note', member: liam.id, note: 'not banned yet' })
  expect(await lea.refused()).toBe('bad')

  // Tom (mod) bans Liam.
  tom.send({ t: 'moderate', op: 'ban', member: liam.id })
  expect((await liam.next('refused')).reason).toBe('banned')
  await lea.next('member', (m) => m.member.id === liam.id && !!m.member.banned)

  // Ordinary member Nora cannot set a ban note.
  nora.send({ t: 'moderate', op: 'ban-note', member: liam.id, note: 'unauthorized' })
  expect(await nora.refused()).toBe('forbidden')

  // Tom (mod) adds a ban note: Lea (owner) and Tom see it live, Nora (regular member) never receives it!
  lea.inbox.length = 0
  nora.inbox.length = 0
  tom.send({ t: 'moderate', op: 'ban-note', member: liam.id, note: 'Spam massif dans le Lobby' })
  const leaUpdate = await lea.next('member', (m) => m.member.id === liam.id && m.member.banNote === 'Spam massif dans le Lobby')
  expect(leaUpdate.member.banNote).toBe('Spam massif dans le Lobby')
  const velkaUpdate = await nora.next('member', (m) => m.member.id === liam.id && !!m.member.banned)
  expect(velkaUpdate.member.banNote).toBeUndefined()

  // Owner Lea edits Tom's note anytime.
  tom.inbox.length = 0
  lea.send({ t: 'moderate', op: 'ban-note', member: liam.id, note: 'Spam + multi-comptes confirmé' })
  const tomUpdate = await tom.next('member', (m) => m.member.id === liam.id && m.member.banNote === 'Spam + multi-comptes confirmé')
  expect(tomUpdate.member.banNote).toBe('Spam + multi-comptes confirmé')

  // Freshly joining regular member never gets banNote in welcome, while owner/mod audit log records ban-note.
  const guest = await join('GuestViewer', 'a-guest-viewer')
  expect(guest.welcome.members.find((m) => m.id === liam.id)?.banNote).toBeUndefined()
  lea.inbox.length = 0
  lea.send({ t: 'modlog', channel: '' })
  const log = await lea.next('modlog', (m) => m.channel === '' && m.entries.some((e) => e.action === 'ban-note' && e.detail === 'Spam + multi-comptes confirmé'))
  expect(log.entries.some((e) => e.action === 'ban-note' && e.target === liam.id && e.detail === 'Spam + multi-comptes confirmé')).toBe(true)

  // Unbanning clears the stored ban note cleanly (even if re-banned later, old note is gone).
  lea.send({ t: 'moderate', op: 'unban', member: liam.id })
  const unbanned = await lea.next('member', (m) => m.member.id === liam.id && !m.member.banned)
  expect(unbanned.member.banNote).toBeUndefined()
  lea.inbox.length = 0
  lea.send({ t: 'moderate', op: 'ban', member: liam.id })
  const rebanned = await lea.next('member', (m) => m.member.id === liam.id && !!m.member.banned)
  expect(rebanned.member.banNote).toBeUndefined()

  await server.stop()
})
