import { expect, test } from 'bun:test'
import type { Role } from '../../shared/protocol'
import { DEFAULT_MEMBER_PERMS, PERM, PERM_ALL, SYSTEM_ROLES_SEED } from '../../shared/roles'
import { cellLock, heldCount, isChanged, pendingCount, pendingUpdates, pruneDraft, roleLock, rolesByRank, shownPerms, TABLE_BITS, toggleDraft, type PermDraft } from './roles-matrix'

const guild: Role = { id: 'guild', name: 'Guilde', color: '#1EFF00', icon: '', position: 30, hoist: false, perms: DEFAULT_MEMBER_PERMS }
const roles: Role[] = [...SYSTEM_ROLES_SEED, guild]
const byId = (id: string): Role => roles.find((r) => r.id === id)!
const owner = { id: 'o', player: true, admin: true }
const mod = { id: 'm', player: true, roleIds: ['mod'] }
const member = { id: 'u', player: true }

test('the columns go by rank, the Owner first and the Members last', () => {
  expect(rolesByRank(roles).map((r) => r.id)).toEqual(['owner', 'admin', 'mod', 'guild', 'member'])
})

test('the Owner column is always locked, even for the Owner', () => {
  expect(roleLock(owner, byId('owner'), roles)).toBe('owner')
  expect(roleLock(owner, byId('admin'), roles)).toBe('')
  expect(roleLock(owner, byId('member'), roles)).toBe('')
})

test('without the right to manage roles, the whole table is locked', () => {
  expect(byId('mod').perms & PERM.MANAGE_ROLES).toBe(0)
  for (const r of roles.filter((x) => x.id !== 'owner')) {
    expect(roleLock(mod, r, roles)).toBe('noperm')
    expect(roleLock(member, r, roles)).toBe('noperm')
  }
  expect(roleLock(undefined, byId('member'), roles)).toBe('noperm')
})

test('with the right, a role equal to or above one’s own is locked; those below are not', () => {
  const managing = roles.map((r) => (r.id === 'mod' ? { ...r, perms: r.perms | PERM.MANAGE_ROLES } : r))
  const lockFor = (id: string) => roleLock(mod, managing.find((r) => r.id === id)!, managing)
  expect(lockFor('admin')).toBe('rank')
  expect(lockFor('mod')).toBe('rank')
  expect(lockFor('guild')).toBe('')
  expect(lockFor('member')).toBe('')
})

test('a click flips a right in the draft; a second click gives the role back and leaves nothing pending', () => {
  const draft: PermDraft = new Map()
  const m = byId('member')
  toggleDraft(draft, m, PERM.SEND_MESSAGES)
  expect(shownPerms(m, draft) & PERM.SEND_MESSAGES).toBe(0)
  expect(isChanged(m, draft, PERM.SEND_MESSAGES)).toBe(true)
  expect(isChanged(m, draft, PERM.ATTACH_FILES)).toBe(false)
  expect(pendingCount(draft, roles)).toBe(1)
  toggleDraft(draft, m, PERM.SEND_MESSAGES)
  expect(draft.size).toBe(0)
  expect(pendingCount(draft, roles)).toBe(0)
})

test('the Owner cannot be drafted and always shows every right', () => {
  const draft: PermDraft = new Map()
  toggleDraft(draft, byId('owner'), PERM.TIMEOUT_BAN)
  expect(draft.size).toBe(0)
  expect(shownPerms({ id: 'owner', perms: 0 }, draft)).toBe(PERM_ALL)
  expect(isChanged({ id: 'owner', perms: 0 }, draft, PERM.TIMEOUT_BAN)).toBe(false)
})

test('Enregistrer sends one update per role changed, with its whole perms; the count is one per box', () => {
  const draft: PermDraft = new Map()
  toggleDraft(draft, byId('member'), PERM.SEND_MESSAGES)
  toggleDraft(draft, byId('member'), PERM.CREATE_INVITE)
  toggleDraft(draft, byId('mod'), PERM.MANAGE_ROLES)
  expect(pendingCount(draft, roles)).toBe(3)
  expect(pendingUpdates(draft, roles)).toEqual([
    { t: 'role', op: 'update', id: 'mod', perms: byId('mod').perms | PERM.MANAGE_ROLES, permsV2: true },
    { t: 'role', op: 'update', id: 'member', perms: DEFAULT_MEMBER_PERMS & ~PERM.SEND_MESSAGES & ~PERM.CREATE_INVITE, permsV2: true },
  ])
})

test('once the server holds the change, or the role is gone, the draft drops it', () => {
  const draft: PermDraft = new Map()
  toggleDraft(draft, byId('member'), PERM.SEND_MESSAGES)
  toggleDraft(draft, guild, PERM.PIN_MESSAGES)
  toggleDraft(draft, byId('mod'), PERM.MANAGE_ROLES)
  const after = roles
    .filter((r) => r.id !== 'guild')
    .map((r) => (r.id === 'member' ? { ...r, perms: r.perms & ~PERM.SEND_MESSAGES } : r))
  pruneDraft(draft, after)
  expect([...draft.keys()]).toEqual(['mod'])
})

test('the reminder counts the rights of the table a role holds', () => {
  expect(TABLE_BITS.length).toBe(13)
  expect(heldCount(DEFAULT_MEMBER_PERMS)).toBe(5)
  expect(heldCount(PERM_ALL)).toBe(13)
})

test('a right one lacks is greyed on the roles below: the server refuses to give it; one the role holds may be taken off', () => {
  const managing = roles.map((r) => (r.id === 'mod' ? { ...r, perms: (r.perms | PERM.MANAGE_ROLES) & ~PERM.MANAGE_CHANNELS } : r))
  const guildRole = managing.find((r) => r.id === 'guild')!
  expect(guildRole.perms & PERM.MANAGE_CHANNELS).toBe(0)
  expect(cellLock(mod, guildRole, PERM.MANAGE_CHANNELS, managing)).toBe('unheld')
  expect(cellLock(mod, guildRole, PERM.MANAGE_ROLES, managing)).toBe('')
  expect(cellLock(mod, guildRole, PERM.TIMEOUT, managing)).toBe('')
  expect(cellLock(mod, { ...guildRole, perms: guildRole.perms | PERM.MANAGE_CHANNELS }, PERM.MANAGE_CHANNELS, managing)).toBe('')
  expect(cellLock(owner, guildRole, PERM.MANAGE_CHANNELS, managing)).toBe('')
  expect(cellLock(mod, managing.find((r) => r.id === 'admin')!, PERM.MANAGE_CHANNELS, managing)).toBe('rank')
})
