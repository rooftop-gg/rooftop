// What the five steps do to a place made before them: nothing anyone had is lost, nothing is kept that no longer exists.
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { openStore } from './store'
import { folder } from '../tests/testkit'
import { DEFAULT_MEMBER_PERMS, DEFAULT_MOD_PERMS, GUEST_TARGET, PERM } from '../../shared/roles'

/** A place's file as it was before the five steps: its own tables, filled by hand. */
function oldPlace(fill: (db: Database) => void): string {
  const dir = folder()
  openStore(dir).close()
  const db = new Database(join(dir, 'rooftop.db'))
  fill(db)
  db.close()
  return dir
}

/** Its rooms as they were before « Accès » (20 Dec. 2026): a key was `closed`, guests turned away `no_guests`. */
function beforeAccess(db: Database): void {
  db.exec('ALTER TABLE channels DROP COLUMN access')
}

test('legacy staff_only/hidden columns are dropped while private rooms and room_keys persist across restarts', () => {
  const dir = oldPlace((db) => {
    for (const col of ['staff_only INTEGER NOT NULL DEFAULT 0', 'hidden INTEGER NOT NULL DEFAULT 0']) db.exec(`ALTER TABLE channels ADD COLUMN ${col}`)
    beforeAccess(db)
    db.exec('DROP TABLE IF EXISTS room_keys')
    db.exec('CREATE TABLE room_keys (channel TEXT NOT NULL, member TEXT NOT NULL, PRIMARY KEY (channel, member))')
    db.exec("INSERT INTO members (id, name, admin, mod, joined) VALUES ('boss', 'Boss', 1, 0, 1), ('liam', 'Liam', 0, 0, 3)")
    db.exec("INSERT INTO channels (id, name, kind, position, owner, closed, hidden, invite_code) VALUES ('den', 'Den', 'voice', 8, 'boss', 1, 1, 'abc')")
    db.exec("INSERT INTO channels (id, name, kind, position, staff_only) VALUES ('staff', 'Staff', 'voice', 9, 1)")
    db.exec("INSERT INTO room_keys (channel, member) VALUES ('den', 'liam')")
  })
  for (let run = 0; run < 2; run += 1) {
    const store = openStore(dir)
    const den = store.channel('den')!
    expect(den).toMatchObject({ id: 'den', name: 'Den', owner: 'boss', access: 'key', closed: true, inviteCode: 'abc', keys: ['liam'] })
    expect(Object.keys(store.channel('staff')!).sort()).toEqual(['id', 'kind', 'name', 'position'])
    store.close()
  }
  const db = new Database(join(dir, 'rooftop.db'))
  const cols = (db.query('PRAGMA table_info(channels)').all() as { name: string }[]).map((c) => c.name)
  expect(cols).not.toContain('staff_only')
  expect(cols).not.toContain('hidden')
  expect(cols).toContain('closed')
  expect(cols).toContain('access')
  expect(cols).toContain('invite_code')
  db.close()
})

test('a pause ends by itself: once its time is past, it is gone', () => {
  const store = openStore(folder())
  store.setPause('room', 'tom', 1_000, 'spam', 'nora')
  expect(store.pauseOf('room', 'tom', 999)?.reason).toBe('spam')
  expect(store.pauseOf('room', 'tom', 1_000)).toBeNull()
  expect(store.pauses(0)).toEqual([])
  store.close()
})

test('the moderation log keeps 90 days', () => {
  const store = openStore(folder())
  const day = 86_400_000
  store.addModLog('room', { actor: 'nora', actorName: 'Nora', action: 'kick' }, 0)
  store.addModLog('room', { actor: 'nora', actorName: 'Nora', action: 'ban' }, 50 * day)
  expect(store.modLog('room', 200, 89 * day).map((one) => one.action)).toEqual(['ban', 'kick'])
  expect(store.modLog('room', 200, 91 * day).map((one) => one.action)).toEqual(['ban'])
  store.close()
})

test('ModBot’s own log and timeouts become the room’s moderation log and its pauses; twice, the same', () => {
  const later = Date.now() + 3_600_000
  const dir = oldPlace((db) => {
    db.exec('CREATE TABLE bot_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, actor TEXT NOT NULL, target TEXT NOT NULL, action TEXT NOT NULL, reason TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL)')
    db.exec('CREATE TABLE bot_timeouts (channel TEXT NOT NULL, member TEXT NOT NULL, until INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (channel, member))')
    db.query("INSERT INTO bot_logs (channel, actor, target, action, reason, source, at) VALUES ('room', 'ModBot', 'Troll', 'delete', 'spam', 'local', ?)").run(Date.now())
    db.query("INSERT INTO bot_timeouts (channel, member, until, reason) VALUES ('room', 'troll', ?, 'spam')").run(later)
  })
  for (let run = 0; run < 2; run += 1) {
    const store = openStore(dir)
    expect(store.modLog('room').map((one) => [one.actor, one.actorName, one.targetName, one.action, one.reason])).toEqual([['bot:mod', 'ModBot', 'Troll', 'delete', 'spam']])
    expect(store.pauseOf('room', 'troll')).toMatchObject({ until: later, reason: 'spam', by: 'bot:mod' })
    store.close()
  }
})

test('the owner goes: the oldest mod takes their rooms and the place; with no mod, the oldest member with an account', () => {
  const store = openStore(folder())
  for (const [id, name] of [['heri', 'Heri'], ['nora', 'Nora'], ['kira', 'Kira'], ['liam', 'Liam'], ['lou', 'Lou']] as const) store.admit(id, name)
  store.makeAdmin('heri')
  store.tieAccount('liam', 'acc-liam')
  store.setMod('kira', true)
  store.setMod('nora', true)
  const room = store.createChannel('Squad', 'voice', 'heri')
  store.setRoomMod(room.id, 'nora', true)
  store.setRoomMod(room.id, 'kira', true)
  store.forgetMember('heri')
  // Nora was named first in the room; Nora came first to the place.
  expect(store.channel(room.id)!.owner).toBe('nora')
  expect(store.member('nora')).toMatchObject({ admin: true, mod: false })
  store.forgetMember('nora')
  expect(store.member('kira')?.admin).toBe(true)
  store.forgetMember('kira')
  // No mod left: Liam, with an account, before Lou, a guest.
  expect(store.member('liam')?.admin).toBe(true)
  expect(store.member('lou')?.admin).toBe(false)
  store.close()
})

test('a Moderator manages the channels on a place made from now on; an old place keeps its Moderator as it is', () => {
  const fresh = openStore(folder())
  expect((fresh.roles().find((one) => one.id === 'mod')!.perms & PERM.MANAGE_CHANNELS) !== 0).toBe(true)
  fresh.close()
  // Nothing says whether an old Moderator role was ever changed and set back: it is left as it is.
  const OLD_MOD = DEFAULT_MEMBER_PERMS | PERM.VIEW_MOD_LOG | PERM.PIN_MESSAGES | PERM.MANAGE_MESSAGES | PERM.MODERATE_VOICE | PERM.TIMEOUT_BAN
  const old = oldPlace((db) => {
    db.query("UPDATE roles SET perms_mask = ? WHERE id = 'mod'").run(OLD_MOD)
    db.exec("DELETE FROM settings WHERE key = 'mod_manages_channels_v1'")
  })
  for (let run = 0; run < 2; run += 1) {
    const store = openStore(old)
    expect(store.roles().find((one) => one.id === 'mod')!.perms).toBe(OLD_MOD)
    store.close()
  }
})

test('who comes in becomes a field of each room, with nothing anyone could do lost; twice, the same', () => {
  const view = PERM.VIEW_CHANNEL
  const dir = oldPlace((db) => {
    beforeAccess(db)
    db.exec("INSERT INTO channels (id, name, kind, position, closed, no_guests) VALUES ('den', 'Den', 'voice', 1, 1, 1), ('staff', 'Staff', 'voice', 2, 0, 1), ('bar', 'Bar', 'voice', 3, 0, 1), ('hall', 'Hall', 'voice', 4, 0, 0)")
    const ov = db.query('INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) VALUES (?, ?, ?, ?, ?)')
    // A key with a role ticked « Voir » left from before; chosen roles (the members unticked, a guild ticked);
    // guests turned away from the Bar; nothing on the Hall.
    ov.run('den', 'role', 'guild', view, 0)
    ov.run('staff', 'role', 'member', 0, view | PERM.SEND_MESSAGES)
    ov.run('staff', 'role', 'guild', view, 0)
    ov.run('den', 'member', 'shut', 0, view)
  })
  for (let run = 0; run < 2; run += 1) {
    const store = openStore(dir)
    expect(store.channel('den')!.access).toBe('key')
    // Nothing is taken away: the key keeps its guests turned away, its ticked role and its unticked person.
    expect(store.channelOverrides('den')).toEqual([
      { targetKind: 'member', targetId: 'shut', allow: 0, deny: view },
      { targetKind: 'role', targetId: GUEST_TARGET, allow: 0, deny: view },
      { targetKind: 'role', targetId: 'guild', allow: view, deny: 0 },
    ])
    expect(store.channel('staff')!.access).toBe('roles')
    expect(store.channelOverrides('staff')).toEqual([
      { targetKind: 'role', targetId: GUEST_TARGET, allow: 0, deny: view },
      { targetKind: 'role', targetId: 'guild', allow: view, deny: 0 },
      { targetKind: 'role', targetId: 'member', allow: 0, deny: view | PERM.SEND_MESSAGES },
    ])
    expect(store.channel('bar')!.access).toBeUndefined()
    expect(store.channelOverrides('bar')).toEqual([{ targetKind: 'role', targetId: GUEST_TARGET, allow: 0, deny: view }])
    expect(store.channel('hall')!.access).toBeUndefined()
    expect(store.channelOverrides('hall')).toEqual([])
    store.close()
  }
  // The old columns stay as they were, so going back to the previous version opens nothing.
  const db = new Database(join(dir, 'rooftop.db'))
  expect(db.query("SELECT id, closed, no_guests FROM channels WHERE id IN ('den', 'staff', 'bar', 'hall') ORDER BY position").all()).toEqual([
    { id: 'den', closed: 1, no_guests: 1 }, { id: 'staff', closed: 0, no_guests: 1 }, { id: 'bar', closed: 0, no_guests: 1 }, { id: 'hall', closed: 0, no_guests: 0 },
  ])
  db.close()
})

test('every change of who comes in is written to the old columns too, and « Rôles choisis » drops the persons ticked', () => {
  const view = PERM.VIEW_CHANNEL
  const dir = folder()
  const store = openStore(dir)
  const room = store.createChannel('Den', 'voice', undefined, { access: 'key' })
  const cols = () => {
    const db = new Database(join(dir, 'rooftop.db'), { readonly: true })
    const row = db.query('SELECT closed, no_guests FROM channels WHERE id = ?').get(room.id)
    db.close()
    return row
  }
  expect(cols()).toEqual({ closed: 1, no_guests: 0 })
  store.setChannelOverride(room.id, 'role', GUEST_TARGET, 0, view)
  store.setChannelOverride(room.id, 'member', 'friend', view, 0)
  store.setChannelOverride(room.id, 'role', 'guild', view, 0)
  expect(cols()).toEqual({ closed: 1, no_guests: 1 })
  store.setAccess(room.id, 'roles')
  expect(cols()).toEqual({ closed: 0, no_guests: 1 })
  // The members' line says « Voir » unticked, as the previous version reads it; nobody ticked by name stays.
  expect(store.channelOverrides(room.id)).toEqual([
    { targetKind: 'role', targetId: GUEST_TARGET, allow: 0, deny: view },
    { targetKind: 'role', targetId: 'member', allow: 0, deny: view },
  ])
  store.setAccess(room.id, 'key')
  expect(cols()).toEqual({ closed: 1, no_guests: 1 })
  expect(store.channelOverrides(room.id)).toEqual([{ targetKind: 'role', targetId: GUEST_TARGET, allow: 0, deny: view }])
  store.clearChannelOverride(room.id, 'role', GUEST_TARGET)
  expect(cols()).toEqual({ closed: 1, no_guests: 0 })
  store.setAccess(room.id, 'all')
  expect(cols()).toEqual({ closed: 0, no_guests: 0 })
  store.close()
})

test('a place made before the roles gets back the Moderator it had, nothing more', () => {
  const dir = oldPlace((db) => {
    db.exec('DROP TABLE roles')
    db.exec("DELETE FROM settings WHERE key = 'roles_migrated_v1'")
    db.exec("INSERT INTO members (id, name, admin, mod, joined) VALUES ('boss', 'Boss', 1, 0, 1), ('nora', 'Nora', 0, 1, 2)")
  })
  const store = openStore(dir)
  expect(store.roles().find((one) => one.id === 'mod')!.perms).toBe(DEFAULT_MOD_PERMS)
  store.close()
})

test('a room duplicated keeps who comes in and every line of its « Accès »', () => {
  const store = openStore(folder())
  const src = store.createChannel('Staff', 'voice', undefined, { access: 'roles' })
  store.setChannelOverride(src.id, 'role', 'guild', PERM.VIEW_CHANNEL, 0)
  store.setChannelOverride(src.id, 'role', GUEST_TARGET, 0, PERM.SEND_MESSAGES)
  const copy = store.cloneChannel(src.id, 'Staff-copie')!
  expect(copy.access).toBe('roles')
  expect(store.channelOverrides(copy.id)).toEqual(store.channelOverrides(src.id))
  store.close()
})

test('back from the previous version: a room it made private or closed to guests stays so, every time the place opens', () => {
  const view = PERM.VIEW_CHANNEL
  const dir = folder()
  const first = openStore(dir)
  const den = first.createChannel('Den', 'voice').id
  const bar = first.createChannel('Bar', 'voice').id
  first.close()
  // The previous version, put back for a while, makes Den private and turns guests away from the Bar.
  const db = new Database(join(dir, 'rooftop.db'))
  db.exec(`UPDATE channels SET closed = 1 WHERE id = '${den}'`)
  db.exec(`UPDATE channels SET no_guests = 1 WHERE id = '${bar}'`)
  db.close()
  const store = openStore(dir)
  expect(store.channel(den)!.access).toBe('key')
  expect(store.channelOverrides(bar)).toEqual([{ targetKind: 'role', targetId: GUEST_TARGET, allow: 0, deny: view }])
  store.close()
})

test('« Rôles choisis » says « no guests » to the previous version too', () => {
  const dir = folder()
  const store = openStore(dir)
  const room = store.createChannel('Staff', 'voice', undefined, { access: 'roles' })
  store.close()
  const db = new Database(join(dir, 'rooftop.db'), { readonly: true })
  expect(db.query('SELECT no_guests FROM channels WHERE id = ?').get(room.id)).toEqual({ no_guests: 1 })
  db.close()
})

test('single-owner invariant: duplicate owners collapse on openStore and makeAdmin/setAdmin never create a second owner', () => {
  const dir = oldPlace((db) => {
    db.exec("INSERT INTO members (id, name, admin, mod, joined, account) VALUES ('m-first', 'First', 1, 0, 10, 'acc-first'), ('m-owner', 'RealOwner', 1, 0, 20, 'acc-owner'), ('m-third', 'Third', 0, 0, 30, 'acc-third')")
    db.exec("INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES ('m-first', 'owner'), ('m-owner', 'owner'), ('m-third', 'owner')")
    db.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('owner_account', 'acc-owner')")
  })
  // Idempotent across two opens: strictly m-owner stays Owner, duplicates become Admin.
  for (let run = 0; run < 2; run += 1) {
    const store = openStore(dir)
    const admins = store.members().filter((m) => m.admin)
    expect(admins.map((m) => m.id)).toEqual(['m-owner'])
    expect(store.memberRoles('m-owner')).toEqual(['owner'])
    expect(store.memberRoles('m-first')).toEqual(['admin'])
    expect(store.memberRoles('m-third')).toEqual(['admin'])
    expect(store.member('m-first')?.mod).toBe(true)
    expect(store.member('m-third')?.mod).toBe(true)
    store.close()
  }
  // Promoting another member via setAdmin(true) or makeAdmin transfers ownership cleanly instead of duplicating Owner.
  const store = openStore(dir)
  store.setAdmin('m-third', true)
  expect(store.members().filter((m) => m.admin).map((m) => m.id)).toEqual(['m-third'])
  expect(store.memberRoles('m-third')).toEqual(['owner'])
  expect(store.memberRoles('m-owner')).toEqual(['admin'])
  expect(store.setting('owner_account')).toBe('acc-third')
  store.close()
})
