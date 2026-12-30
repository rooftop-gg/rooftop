import { expect, test } from 'bun:test'
import { GUEST_TARGET, PERM, seesRoom } from '../../shared/roles'
import { folder, person } from '../tests/testkit'
import { start } from '../host/start'
import { openStore } from './store'
import { useRoleRooms } from './store/role-rooms'

test('text, voice and encrypted history stay restricted, old links never return', () => {
  const dir = folder()
  let store = openStore(dir)
  try {
    const category = store.createCategory('Raid')
    const voice = store.createChannel('Briefing', 'voice', undefined, { access: 'key', categoryId: category.id })
    const text = store.createChannel('Notes', 'text', undefined, { access: 'key' })
    const vault = store.createChannel('Vault', 'text', undefined, { access: 'key', encrypted: true })
    const staff = store.createChannel('Staff', 'text', undefined, { access: 'roles' })
    store.admit('alice', 'Alice', 'alice')
    store.admit('bob', 'Bob', 'bob')
    store.admit('dan', 'Dan', 'dan')
    for (const id of [voice.id, text.id, vault.id]) store.grantRoomKey(id, 'alice')
    store.grantRoomKey(vault.id, 'bob')
    store.setChannelOverride(vault.id, 'member', 'bob', 0, PERM.VIEW_CHANNEL)
    store.setChannelOverride(voice.id, 'role', 'blocked', 0, PERM.VIEW_CHANNEL)
    store.setChannelOverride(voice.id, 'role', GUEST_TARGET, 0, PERM.VIEW_CHANNEL)
    store.setRoomBanned(text.id, 'dan', true)
    store.db.query('INSERT INTO messages(channel,author,text,at) VALUES (?,?,?,?)').run(text.id, 'alice', 'History', 1)
    expect(store.channel(voice.id)?.inviteCode).toBeTruthy()
    expect(useRoleRooms(store)).toBe(true)
    for (let i = 0; i < 2; i++) {
      const sees = (room: string, id: string, roleIds: string[] = []) =>
        seesRoom({ id, player: true, roleIds }, store.channel(room)!, store.roles(), store.channelOverrides(room))
      expect(store.channel(voice.id)?.categoryId).toBe(category.id)
      expect(sees(voice.id, 'alice')).toBe(true)
      expect(sees(voice.id, 'bob')).toBe(false)
      expect(sees(voice.id, 'bob', ['blocked'])).toBe(false)
      expect(sees(text.id, 'alice')).toBe(true)
      expect(sees(text.id, 'bob')).toBe(false)
      expect(seesRoom({ id: 'bot', bot: true }, store.channel(text.id)!, store.roles())).toBe(false)
      expect(store.db.query("SELECT COUNT(*) AS n FROM channels WHERE access = 'roles' AND no_guests = 1 AND id IN (?, ?, ?)").get(voice.id, text.id, vault.id)).toEqual({ n: 3 })
      expect(sees(text.id, 'dan')).toBe(false)
      expect(sees(staff.id, 'bob')).toBe(false)
      expect(store.channel(vault.id)).toMatchObject({ encrypted: true, access: 'roles' })
      expect(sees(vault.id, 'alice')).toBe(true)
      expect(sees(vault.id, 'bob')).toBe(false)
      expect(sees(vault.id, 'dan')).toBe(false)
      expect(store.db.query("SELECT id FROM channels WHERE closed = 1 OR invite_code != '' OR access = 'key'").all()).toEqual([])
      expect(store.db.query('SELECT * FROM room_keys').all()).toEqual([])
      expect(store.db.query('SELECT text FROM messages WHERE channel = ?').get(text.id)).toEqual({ text: 'History' })
      store.close()
      store = openStore(dir)
      expect(useRoleRooms(store, true)).toBe(true)
    }
  } finally { store.close() }
})

test('old clients cannot recreate, hand out or redeem keys after conversion', async () => {
  const server = start({ data: folder(), port: 0, quiet: true })
  try {
    server.store.setSetting('admin_key', 'k')
    const owner = await person(server.port, 'Ayk', { admin: 'k' })
    const hello = await owner.next('welcome')
    const channel = hello.channels.find(c => c.kind === 'text')!
    expect(channel.caps?.lockWithKey).toBe(false)
    owner.send({ t: 'role', op: 'access', channel: channel.id, who: 'key' })
    expect(await owner.refused()).toBe('forbidden')
    owner.send({ t: 'roomcfg', channel: channel.id, grant: hello.me })
    expect(await owner.refused()).toBe('forbidden')
    owner.send({ t: 'room_unlock', channel: channel.id, key: 'old' })
    expect(await owner.refused()).toBe('forbidden')
    owner.send({ t: 'channel', op: 'create', kind: 'voice', name: 'Old', closed: true })
    expect(await owner.refused()).toBe('forbidden')
    expect(server.store.channels().some(c => c.name === 'Old')).toBe(false)
    owner.send({ t: 'channel', op: 'create', kind: 'text', name: 'Vault', closed: true, encrypted: true })
    const made = await owner.next('channels', m => m.channels.some(c => c.name === 'Vault'))
    expect(made.channels.find(c => c.name === 'Vault')).toMatchObject({ access: 'roles', encrypted: true })
  } finally { await server.stop() }
})

test('a failed conversion restores the old mode and grants, then a retry works', () => {
  const store = openStore(folder())
  try {
    const room = store.createChannel('Raid', 'voice', undefined, { access: 'key' })
    store.admit('alice', 'Alice', 'alice')
    store.grantRoomKey(room.id, 'alice')
    store.db.exec("CREATE TEMP TRIGGER simulate_failure BEFORE DELETE ON room_keys BEGIN SELECT RAISE(ABORT, 'interrupted'); END")
    expect(() => useRoleRooms(store)).toThrow('interrupted')
    expect(store.channel(room.id)).toMatchObject({ access: 'key', inviteCode: room.inviteCode, keys: ['alice'] })
    expect(store.channelOverrides(room.id)).toEqual([])
    expect(store.setting('role_rooms_v1')).toBeNull()
    store.db.exec('DROP TRIGGER simulate_failure')
    expect(useRoleRooms(store)).toBe(true)
    expect(store.channel(room.id)?.access).toBe('roles')
    expect(store.roomKeys(room.id)).toEqual([])
  } finally { store.close() }
})

test('startup migrates even empty rooms and never grants guests, departed or excluded members access', async () => {
  const data = folder()
  const old = start({ data, port: 0, quiet: true, legacyRoomKeys: true })
  const empty = old.store.createChannel('Empty', 'text', undefined, { access: 'key' })
  const room = old.store.createChannel('Old', 'voice', undefined, { access: 'key' })
  for (const id of ['guest', 'gone', 'banned', 'excluded', 'active']) {
    old.store.admit(id, id, id === 'guest' ? null : id)
    old.store.grantRoomKey(room.id, id)
  }
  old.store.setLeft('gone', true)
  old.store.setBanned('banned', true)
  old.store.setRoomBanned(room.id, 'excluded', true)
  await old.stop()
  const server = start({ data, port: 0, quiet: true })
  try {
    const { store } = server
    expect(store.channel(empty.id)?.access).toBe('roles')
    expect(seesRoom(store.member('active'), store.channel(empty.id)!, store.roles(), store.channelOverrides(empty.id))).toBe(false)
    expect(store.channelOverrides(room.id)).toEqual([{ targetKind: 'member', targetId: 'active', allow: PERM.VIEW_CHANNEL, deny: 0 }])
    expect(store.roomKeys(room.id)).toEqual([])
    for (const player of [false, true]) {
      expect(seesRoom({ id: 'guest', player }, store.channel(room.id)!, store.roles(), store.channelOverrides(room.id))).toBe(false)
    }
  } finally { await server.stop() }
})

test('encrypted rooms keep independent grants, deny rules and later permission changes', () => {
  const store = openStore(folder())
  try {
    const room = store.createChannel('Vault', 'text', undefined, { access: 'key', encrypted: true })
    const role = store.createRole({ name: 'Team' })
    if (typeof role === 'string') throw new Error(role)
    for (const id of ['alice', 'bob', 'denied']) store.admit(id, id, id)
    store.grantRoomKey(room.id, 'alice')
    store.grantRoomKey(room.id, 'denied')
    store.setMemberRoles('alice', [role.id])
    store.setChannelOverride(room.id, 'role', role.id, PERM.VIEW_CHANNEL, 0)
    store.setChannelOverride(room.id, 'member', 'alice', 0, PERM.SEND_MESSAGES)
    store.setChannelOverride(room.id, 'member', 'denied', 0, PERM.VIEW_CHANNEL)
    const sees = (id: string) => seesRoom({ id, player: true, roleIds: store.memberRoles(id) },
      store.channel(room.id)!, store.roles(), store.channelOverrides(room.id))
    useRoleRooms(store)
    store.setMemberRoles('alice', [])
    expect(sees('alice')).toBe(true)
    expect(store.channelOverrides(room.id)).toContainEqual({ targetKind: 'member', targetId: 'alice', allow: PERM.VIEW_CHANNEL, deny: PERM.SEND_MESSAGES })
    store.setMemberRoles('bob', [role.id])
    store.setMemberRoles('denied', [role.id])
    expect(sees('bob')).toBe(true)
    expect(sees('denied')).toBe(false)
    store.clearChannelOverride(room.id, 'role', role.id)
    store.clearChannelOverride(room.id, 'member', 'alice')
    useRoleRooms(store)
    expect(sees('alice')).toBe(false)
    expect(sees('bob')).toBe(false)
  } finally { store.close() }
})
