import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { PERM, ROOM_MOD_OVERRIDE_ALLOW } from '../../shared/roles'
import { start } from '../host/start'
import { mintLocalPass } from '../tests/local-pass'
import { openStore } from './store'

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

describe('unified roles & channel overrides', () => {
  test('idempotent startup migration converts admin, account-linked mod, and room_mods while skipping unlinked guest mod duplicates', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-roles-mig-'))
    try {
      const raw = new Database(join(dir, 'rooftop.db'), { create: true })
      raw.exec(`
        CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE members (id TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, mod INTEGER NOT NULL DEFAULT 0, account TEXT, "left" INTEGER NOT NULL DEFAULT 0, joined INTEGER NOT NULL);
        CREATE TABLE channels (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, position INTEGER NOT NULL);
        CREATE TABLE room_mods (channel TEXT NOT NULL, member TEXT NOT NULL, PRIMARY KEY (channel, member));
      `)
      raw.query('INSERT INTO members (id, name, admin, mod, account, joined) VALUES (?, ?, 1, 0, ?, 1)').run('m-owner', 'Ayk', 'acc-1')
      raw.query('INSERT INTO members (id, name, admin, mod, account, joined) VALUES (?, ?, 0, 1, ?, 2)').run('m-mod', 'MaT', 'acc-2')
      raw.query('INSERT INTO members (id, name, admin, mod, account, joined) VALUES (?, ?, 0, 1, NULL, 3)').run('m-ghost', 'MaT', )
      raw.query('INSERT INTO channels (id, name, kind, position) VALUES (?, ?, ?, 1)').run('ch-wow', 'WoW Forever', 'voice')
      raw.query('INSERT INTO room_mods (channel, member) VALUES (?, ?)').run('ch-wow', 'm-mod')
      raw.close()

      const s1 = openStore(dir)
      expect(s1.roles().map((r) => [r.id, r.color])).toEqual([
        ['owner', '#FF8000'],
        ['admin', '#B557FF'],
        ['mod', '#2E90FF'],
        ['member', '#FFFFFF'],
      ])
      expect(s1.memberRoles('m-owner')).toEqual(['owner'])
      expect(s1.memberRoles('m-mod')).toEqual(['mod'])
      expect(s1.memberRoles('m-ghost')).toEqual([])
      expect(s1.channelOverrides('ch-wow')).toEqual([
        { targetKind: 'member', targetId: 'm-mod', allow: ROOM_MOD_OVERRIDE_ALLOW, deny: 0 },
      ])
      // Mutate and reopen: migration flag prevents duplicating/reverting.
      s1.setMemberRoles('m-mod', [])
      // Revoking room mod or banning from room strips member channel overrides.
      s1.setRoomMod('ch-wow', 'm-mod', false)
      expect(s1.channelOverrides('ch-wow')).toEqual([])
      s1.setRoomMod('ch-wow', 'm-mod', true)
      expect(s1.channelOverrides('ch-wow').length).toBe(1)
      s1.setRoomBanned('ch-wow', 'm-mod', true, 'm-owner')
      expect(s1.channelOverrides('ch-wow')).toEqual([])
      // setLeft/setBanned preserves owner row in member_roles in sync with members.admin=1.
      s1.setLeft('m-owner', true)
      expect(s1.memberRoles('m-owner')).toEqual(['owner'])
      s1.setLeft('m-owner', false)
      s1.close()

      const s2 = openStore(dir)
      expect(s2.memberRoles('m-mod')).toEqual([])
      expect(s2.roles().length).toBe(4)
      s2.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('role CRUD, hierarchy guards, private channel role overrides, the « Accès » boxes, and cleanup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-roles-ws-'))
    const srv = start({ legacyRoomKeys: true, data: dir, port: 0, quiet: true, media: false })
    srv.store.setSetting('admin_key', 'secret')
    try {
      const owner = await person(srv.port, 'Ayk', { admin: 'secret' })
      const admin = await person(srv.port, 'Heri')
      const member = await person(srv.port, 'Castella')

      expect(owner.welcome.roles?.map((r) => r.id)).toEqual(['owner', 'admin', 'mod', 'member'])
      const general = owner.welcome.channels.find((c) => c.name === 'général')!
      const lounge = owner.welcome.channels.find((c) => c.name === 'Vocal général')!

      // Plain member cannot create roles.
      member.send({ t: 'role', op: 'create', name: 'Hacker', color: '#FF0000' })
      expect((await member.next('error')).code).toBe('forbidden')

      // Owner promotes Heri to Admin and creates custom Guilde role (Uncommon green).
      owner.send({ t: 'role', op: 'assign', member: admin.welcome.me, roleIds: ['admin'] })
      const promoted = await member.next('member', (m) => m.member.id === admin.welcome.me && !!m.member.roleIds?.includes('admin'))
      expect(promoted.member.mod).toBe(true)

      owner.send({ t: 'role', op: 'create', name: 'Guilde', color: '#1EFF00', badge: 'guilde', hoist: true, perms: PERM.SEND_MESSAGES | PERM.CONNECT_SPEAK })
      const afterCreate = await member.next('roles', (m) => m.roles.some((r) => r.name === 'Guilde'))
      const guild = afterCreate.roles.find((r) => r.name === 'Guilde')!
      expect(guild.color).toBe('#1EFF00')
      expect(guild.badge).toBe('GUILDE')
      expect(guild.hoist).toBe(true)
      expect(guild.position).toBeLessThan(60)

      // Admin cannot edit Owner or Admin or delete system roles or reorder Mod above Admin.
      admin.send({ t: 'role', op: 'update', id: 'owner', name: 'Hacked' })
      expect((await admin.next('error')).code).toBe('forbidden')
      admin.send({ t: 'role', op: 'update', id: 'admin', name: 'Hacked' })
      expect((await admin.next('error')).code).toBe('forbidden')
      admin.send({ t: 'role', op: 'delete', id: 'mod' })
      expect((await admin.next('error')).code).toBe('bad')
      admin.send({ t: 'role', op: 'reorder', ids: ['mod', 'admin', guild.id] })
      expect((await admin.next('error')).code).toBe('forbidden')

      // Admin can assign Guilde to Castella, but cannot grant Admin to Castella (stripped to manageable roles).
      admin.send({ t: 'role', op: 'assign', member: member.welcome.me, roleIds: ['admin', guild.id] })
      const assigned = await owner.next('member', (m) => m.member.id === member.welcome.me && !!m.member.roleIds?.length)
      expect(assigned.member.roleIds).toEqual([guild.id])

      // Admin cannot modify roles of Owner (or higher/equal target).
      admin.send({ t: 'role', op: 'assign', member: owner.welcome.me, roleIds: [] })
      expect((await admin.next('error')).code).toBe('forbidden')

      // Plain member without MANAGE_ROLES cannot assign roles to anyone.
      member.send({ t: 'role', op: 'assign', member: member.welcome.me, roleIds: ['admin'] })
      expect((await member.next('error')).code).toBe('forbidden')

      // Departed or banned members cannot be granted new roles, but existing roles can still be revoked.
      const leaver = await person(srv.port, 'Leaver')
      owner.send({ t: 'role', op: 'assign', member: leaver.welcome.me, roleIds: [guild.id] })
      await owner.next('member', (m) => m.member.id === leaver.welcome.me && !!m.member.roleIds?.includes(guild.id))
      srv.store.setLeft(leaver.welcome.me, true)
      owner.send({ t: 'role', op: 'assign', member: leaver.welcome.me, roleIds: [guild.id, 'mod'] })
      expect((await owner.next('error')).code).toBe('bad')
      owner.send({ t: 'role', op: 'assign', member: leaver.welcome.me, roleIds: [] })
      await owner.next('member', (m) => m.member.id === leaver.welcome.me && !m.member.roleIds?.length)
      leaver.socket.close()

      // Admin can create a category via MANAGE_CHANNELS.
      admin.send({ t: 'category', op: 'create', name: 'Raid' })
      const cats = await owner.next('categories', (m) => m.categories.some((c) => c.name === 'Raid'))
      expect(cats.categories.map((c) => c.name)).toEqual(['Salons texte', 'Salons vocaux', 'Raid'])

      // The members' « Écrire » unticked blocks Castella from writing in general, while its owner still writes.
      owner.send({ t: 'role', op: 'cell', channel: general.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: false })
      await member.next('channels', (m) => m.channels.some((c) => c.id === general.id && (c.overrides ?? []).some((o) => o.targetId === 'member' && (o.deny & PERM.SEND_MESSAGES) !== 0)))
      member.send({ t: 'say', channel: general.id, text: 'hello?' })
      expect((await member.next('error')).code).toBe('readonly')
      owner.send({ t: 'say', channel: general.id, text: 'official news' })
      expect((await member.next('message')).message.text).toBe('official news')

      // Ticked again: writing comes back.
      owner.send({ t: 'role', op: 'cell', channel: general.id, targetId: 'member', perm: PERM.SEND_MESSAGES, on: true })
      await member.next('channels', (m) => m.channels.some((c) => c.id === general.id && !(c.overrides ?? []).some((o) => o.targetId === 'member')))

      // On a key, Lounge goes from Castella's list; its key brings it back.
      owner.send({ t: 'role', op: 'access', channel: lounge.id, who: 'key' })
      await member.next('channels', (m) => !m.channels.some((c) => c.id === lounge.id))
      owner.send({ t: 'roomcfg', channel: lounge.id, grant: member.welcome.me })
      const back = await member.next('channels', (m) => m.channels.some((c) => c.id === lounge.id && c.closed === true))
      expect(back.channels.find((c) => c.id === lounge.id)?.closed).toBe(true)

      // Explicit deny override blocks Castella from joining voice in Lounge.
      owner.send({ t: 'role', op: 'override', channel: lounge.id, targetKind: 'member', targetId: member.welcome.me, allow: 0, deny: PERM.CONNECT_SPEAK })
      await owner.next('channels', (m) => m.channels.some((c) => c.id === lounge.id && c.overrides?.some(
        (o) => o.targetKind === 'member' && o.targetId === member.welcome.me && (o.deny & PERM.CONNECT_SPEAK) !== 0,
      )))
      member.send({ t: 'voice', state: { channel: lounge.id, muted: false, deafened: false } })
      expect((await member.next('error')).code).toBe('forbidden')

      // Deleting Guilde removes it from Castella and wipes its override.
      owner.send({ t: 'role', op: 'delete', id: guild.id })
      await member.next('roles', (m) => !m.roles.some((r) => r.id === guild.id))
      const afterDel = await owner.next('member', (m) => m.member.id === member.welcome.me)
      expect(afterDel.member.roleIds).toBeUndefined()
      expect(srv.store.channelOverrides(lounge.id).some((o) => o.targetId === guild.id)).toBe(false)

      owner.socket.close(); admin.socket.close(); member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('system admin role manages channels, private toggles, and server info while staying blocked from delete-server, transfer, and owner moderation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-roles-admin-'))
    const srv = start({ legacyRoomKeys: true, data: dir, port: 0, quiet: true, media: false })
    srv.store.setSetting('admin_key', 'secret')
    try {
      const owner = await person(srv.port, 'Owner', { admin: 'secret' })
      const admin = await person(srv.port, 'AdminUser')
      const member = await person(srv.port, 'Regular')
      srv.store.tieAccount(owner.welcome.me, 'acc-owner')
      srv.store.tieAccount(admin.welcome.me, 'acc-admin')
      owner.send({ t: 'role', op: 'assign', member: admin.welcome.me, roleIds: ['admin'] })
      await owner.next('member', (m) => m.member.id === admin.welcome.me && !!m.member.roleIds?.includes('admin'))

      // Admin can create a text channel (unowned on private server), flip it private, and delete it.
      admin.send({ t: 'channel', op: 'create', kind: 'text', name: 'admin-notes' })
      const created = await admin.next('channels', (m) => m.channels.some((c) => c.name === 'admin-notes'))
      const ch = created.channels.find((c) => c.name === 'admin-notes')!
      expect(ch.owner).toBeUndefined()
      admin.send({ t: 'roomcfg', channel: ch.id, closed: true })
      await admin.next('channels', (m) => m.channels.some((c) => c.id === ch.id && c.closed === true))
      admin.send({ t: 'channel', op: 'delete', id: ch.id })
      await admin.next('channels', (m) => !m.channels.some((c) => c.id === ch.id))

      // Deleting a voice channel created by an admin cascades to its paired text channel.
      admin.send({ t: 'channel', op: 'create', kind: 'voice', name: 'admin-voice' })
      const createdVoice = await admin.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'admin-voice'))
      const voiceCh = createdVoice.channels.find((c) => c.kind === 'voice' && c.name === 'admin-voice')!
      expect(voiceCh.owner).toBeUndefined()
      admin.send({ t: 'channel', op: 'delete', id: voiceCh.id })
      await admin.next('channels', (m) => !m.channels.some((c) => c.name === 'admin-voice'))

      // Admin can edit server name, but cannot delete the server, transfer ownership, or ban the owner.
      admin.send({ t: 'server', name: 'Renamed By Admin' })
      const renamed = await owner.next('info', (m) => m.info.name === 'Renamed By Admin')
      expect(renamed.info.name).toBe('Renamed By Admin')

      admin.send({ t: 'server', remove: true })
      expect((await admin.next('error')).code).toBe('forbidden')
      admin.send({ t: 'moderate', op: 'transfer', member: admin.welcome.me })
      expect((await admin.next('error')).code).toBe('forbidden')
      admin.send({ t: 'moderate', op: 'ban', member: owner.welcome.me })
      expect((await admin.next('error')).code).toBe('forbidden')

      // Regular member still cannot create channels or edit server name.
      member.send({ t: 'channel', op: 'create', kind: 'text', name: 'nope' })
      expect((await member.next('error')).code).toBe('forbidden')
      member.send({ t: 'server', name: 'Nope' })
      expect((await member.next('error')).code).toBe('forbidden')

      owner.socket.close(); admin.socket.close(); member.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('system admin outranks mod across room and profile moderation, never peer admin or owner', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-roles-admin-hier-'))
    const srv = start({ data: dir, port: 0, quiet: true, media: false })
    srv.store.setSetting('admin_key', 'secret')
    try {
      const owner = await person(srv.port, 'Owner', { admin: 'secret' })
      const admin1 = await person(srv.port, 'AdminOne')
      const admin2 = await person(srv.port, 'AdminTwo')
      const mod = await person(srv.port, 'ModUser')
      srv.store.tieAccount(owner.welcome.me, 'acc-owner')
      srv.store.tieAccount(admin1.welcome.me, 'acc-admin1')
      srv.store.tieAccount(admin2.welcome.me, 'acc-admin2')
      srv.store.tieAccount(mod.welcome.me, 'acc-mod')

      owner.send({ t: 'role', op: 'assign', member: admin1.welcome.me, roleIds: ['admin'] })
      await owner.next('member', (m) => m.member.id === admin1.welcome.me && !!m.member.roleIds?.includes('admin'))
      owner.send({ t: 'role', op: 'assign', member: admin2.welcome.me, roleIds: ['admin'] })
      await owner.next('member', (m) => m.member.id === admin2.welcome.me && !!m.member.roleIds?.includes('admin'))
      owner.send({ t: 'role', op: 'assign', member: mod.welcome.me, roleIds: ['mod'] })
      await owner.next('member', (m) => m.member.id === mod.welcome.me && !!m.member.roleIds?.includes('mod'))

      // Admin can rename a Mod, cannot rename peer Admin or Owner.
      admin1.send({ t: 'rename', member: mod.welcome.me, name: 'ModRenamed' })
      await owner.next('member', (m) => m.member.id === mod.welcome.me && m.member.name === 'ModRenamed')
      admin1.send({ t: 'rename', member: admin2.welcome.me, name: 'PeerNope' })
      expect((await admin1.next('error')).code).toBe('forbidden')
      admin1.send({ t: 'rename', member: owner.welcome.me, name: 'OwnerNope' })
      expect((await admin1.next('error')).code).toBe('forbidden')

      // Admin can mute a Mod in an unowned voice channel, cannot mute peer Admin or Owner.
      const voiceCh = owner.welcome.channels.find((c) => c.kind === 'voice')!
      admin1.send({ t: 'room', channel: voiceCh.id, op: 'mute', member: mod.welcome.me })
      await mod.next('channels', () => true)
      admin1.send({ t: 'room', channel: voiceCh.id, op: 'mute', member: admin2.welcome.me })
      expect((await admin1.next('error')).code).toBe('forbidden')
      admin1.send({ t: 'room', channel: voiceCh.id, op: 'mute', member: owner.welcome.me })
      expect((await admin1.next('error')).code).toBe('forbidden')

      // Admin can unmod a Mod via moderate op, never peer Admin or Owner.
      admin1.send({ t: 'moderate', op: 'unmod', member: mod.welcome.me })
      await owner.next('member', (m) => m.member.id === mod.welcome.me && !m.member.roleIds?.includes('mod'))

      owner.socket.close(); admin1.socket.close(); admin2.socket.close(); mod.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('MANAGE_CHANNELS role can create standalone text channels and permanent server channels stay unowned', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-roles-chanmgr-'))
    const srv = start({ data: dir, port: 0, quiet: true, media: false, open: true })
    srv.store.setSetting('admin_key', 'secret')
    try {
      const owner = await person(srv.port, 'Owner', { admin: 'secret' })
      const manager = await person(srv.port, 'Castella')
      srv.store.tieAccount(owner.welcome.me, 'acc-owner')
      srv.store.tieAccount(manager.welcome.me, 'acc-castella')

      owner.send({ t: 'role', op: 'create', name: 'Architect', color: '#0070DD', perms: PERM.MANAGE_CHANNELS | PERM.SEND_MESSAGES | PERM.CONNECT_SPEAK })
      const rolesMsg = await owner.next('roles', (m) => m.roles.some((r) => r.name === 'Architect'))
      const archRole = rolesMsg.roles.find((r) => r.name === 'Architect')!
      owner.send({ t: 'role', op: 'assign', member: manager.welcome.me, roleIds: [archRole.id] })
      await owner.next('member', (m) => m.member.id === manager.welcome.me && !!m.member.roleIds?.includes(archRole.id))

      // Can create a standalone text channel (unowned server channel) and set its topic.
      manager.send({ t: 'channel', op: 'create', kind: 'text', name: 'regles' })
      const withText = await manager.next('channels', (m) => m.channels.some((c) => c.kind === 'text' && c.name === 'regles'))
      const regles = withText.channels.find((c) => c.kind === 'text' && c.name === 'regles')!
      expect(regles.owner).toBeUndefined()
      manager.send({ t: 'topic', channel: regles.id, topic: 'Server rules' })
      const withTopic = await manager.next('channels', (m) => m.channels.some((c) => c.id === regles.id && c.topic === 'Server rules'))
      expect(withTopic.channels.find((c) => c.id === regles.id)?.topic).toBe('Server rules')

      // Can create a category and 4 permanent voice channels, and none assigns creator as personal owner.
      manager.send({ t: 'category', op: 'create', name: 'VOICE' })
      const catsMsg = await manager.next('categories', (m) => m.categories.some((c) => c.name === 'VOICE'))
      const voiceCat = catsMsg.categories.find((c) => c.name === 'VOICE')!
      for (const lang of ['Francais', 'English', 'Deutsch', 'Espanol']) {
        manager.send({ t: 'channel', op: 'create', kind: 'voice', name: lang, ephemeral: false, categoryId: voiceCat.id })
        const chs = await manager.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === lang))
        const vc = chs.channels.find((c) => c.kind === 'voice' && c.name === lang)!
        expect(vc.owner).toBeUndefined()
      }

      // Cannot rename or delete the shared hub's permanent unowned Lobby.
      owner.send({ t: 'channel', op: 'create', kind: 'voice', name: 'Lobby', ephemeral: false, categoryId: voiceCat.id })
      const withLobby = await owner.next('channels', (m) => m.channels.some((c) => c.kind === 'voice' && c.name === 'Lobby'))
      const lobby = withLobby.channels.find((c) => c.kind === 'voice' && c.name === 'Lobby')!
      expect(lobby.owner).toBeUndefined()
      manager.send({ t: 'channel', op: 'rename', id: lobby.id, name: 'Hijacked' })
      expect((await manager.next('error')).code).toBe('forbidden')
      manager.send({ t: 'channel', op: 'delete', id: lobby.id })
      expect((await manager.next('error')).code).toBe('forbidden')

      owner.socket.close(); manager.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('system admin bypasses @member channel denies and administers member-owned rooms (delete, ephemeral, room mods, transfer) while never touching owner or peer admin rooms', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-roles-admin-full-'))
    const srv = start({ data: dir, port: 0, quiet: true, media: false })
    srv.store.setSetting('admin_key', 'secret')
    try {
      const owner = await person(srv.port, 'Owner', { admin: 'secret' })
      const admin = await person(srv.port, 'AdminUser')
      const peerAdmin = await person(srv.port, 'PeerAdmin')
      const member = await person(srv.port, 'MemberUser')
      const helper = await person(srv.port, 'HelperUser')
      srv.store.tieAccount(owner.welcome.me, 'acc-owner')
      srv.store.tieAccount(admin.welcome.me, 'acc-admin')
      srv.store.tieAccount(peerAdmin.welcome.me, 'acc-peer-admin')
      srv.store.tieAccount(member.welcome.me, 'acc-member')
      srv.store.tieAccount(helper.welcome.me, 'acc-helper')

      owner.send({ t: 'role', op: 'assign', member: admin.welcome.me, roleIds: ['admin'] })
      await owner.next('member', (m) => m.member.id === admin.welcome.me && !!m.member.roleIds?.includes('admin'))
      owner.send({ t: 'role', op: 'assign', member: peerAdmin.welcome.me, roleIds: ['admin'] })
      await owner.next('member', (m) => m.member.id === peerAdmin.welcome.me && !!m.member.roleIds?.includes('admin'))

      // Deny PIN_MESSAGES & MANAGE_MESSAGES & ATTACH_FILES on @member for the main text channel.
      const textCh = owner.welcome.channels.find((c) => c.kind === 'text')!
      owner.send({
        t: 'role', op: 'override', channel: textCh.id, targetKind: 'role', targetId: 'member',
        allow: 0, deny: PERM.ATTACH_FILES | PERM.PIN_MESSAGES | PERM.MANAGE_MESSAGES,
      })
      await admin.next('channels', (m) => m.channels.some((c) => c.id === textCh.id && c.caps?.attachFiles === true && c.caps?.pinMessages === true && c.caps?.purgeMessages === true))

      // Admin can still pin & delete messages in that channel despite @member denies.
      member.send({ t: 'say', channel: textCh.id, text: 'Admin override check' })
      const said = (await admin.next('message', (m) => m.message.text === 'Admin override check')).message
      admin.send({ t: 'roomcfg', channel: textCh.id, pin: said.id })
      await admin.next('channels', (m) => m.channels.find((c) => c.id === textCh.id)?.pins?.includes(said.id) === true)
      admin.send({ t: 'unsay', message: said.id })
      await admin.next('unsaid', (m) => m.message === said.id)

      // Member-owned voice room vs Server Owner-owned vs Peer Admin-owned voice rooms.
      const memberRoom = srv.store.createChannel('MemberVoice', 'voice', member.welcome.me, { ephemeral: false })
      const ownerRoom = srv.store.createChannel('OwnerVoice', 'voice', owner.welcome.me, { ephemeral: false })
      const peerRoom = srv.store.createChannel('PeerVoice', 'voice', peerAdmin.welcome.me, { ephemeral: false })
      // Trigger channel broadcast by toggling a harmless topic or re-fetching via a quick channel create/delete.
      owner.send({ t: 'topic', channel: memberRoom.id, topic: 'open' })
      const chSnap = await admin.next('channels', (m) => m.channels.some((c) => c.id === memberRoom.id))
      expect(chSnap.channels.find((c) => c.id === memberRoom.id)?.caps?.delete).toBe(true)
      expect(chSnap.channels.find((c) => c.id === memberRoom.id)?.caps?.manageRoomMods).toBe(true)
      expect(chSnap.channels.find((c) => c.id === ownerRoom.id)?.caps?.delete).toBe(false)
      expect(chSnap.channels.find((c) => c.id === ownerRoom.id)?.caps?.manageRoomMods).toBe(false)
      expect(chSnap.channels.find((c) => c.id === peerRoom.id)?.caps?.delete).toBe(false)
      expect(chSnap.channels.find((c) => c.id === peerRoom.id)?.caps?.manageRoomMods).toBe(false)

      // Admin CANNOT delete or modify Owner's or Peer Admin's personally owned rooms.
      admin.send({ t: 'channel', op: 'delete', id: ownerRoom.id })
      expect((await admin.next('error')).code).toBe('forbidden')
      admin.send({ t: 'channel', op: 'delete', id: peerRoom.id })
      expect((await admin.next('error')).code).toBe('forbidden')
      admin.send({ t: 'room', channel: ownerRoom.id, op: 'mod', member: helper.welcome.me })
      expect((await admin.next('error')).code).toBe('forbidden')

      // Admin CAN name a room mod, transfer, and delete a member-owned room.
      admin.send({ t: 'room', channel: memberRoom.id, op: 'mod', member: helper.welcome.me })
      await admin.next('channels', (m) => m.channels.find((c) => c.id === memberRoom.id)?.mods?.includes(helper.welcome.me) === true)
      admin.send({ t: 'room', channel: memberRoom.id, op: 'transfer', member: helper.welcome.me })
      await admin.next('channels', (m) => m.channels.find((c) => c.id === memberRoom.id)?.owner === helper.welcome.me)
      admin.send({ t: 'channel', op: 'delete', id: memberRoom.id })
      await admin.next('channels', (m) => !m.channels.some((c) => c.id === memberRoom.id))

      owner.socket.close(); admin.socket.close(); peerAdmin.socket.close(); member.socket.close(); helper.socket.close()
    } finally {
      await srv.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
