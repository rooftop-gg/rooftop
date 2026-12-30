/**
 * The roles table of `Paramètres du serveur › Rôles`: one column per role, one line per right,
 * and changes held until « Enregistrer ». No DOM here: what is locked and what is waiting, for the screen and its tests.
 */
import type { ClientMessage, Role } from '../../shared/protocol'
import { PERM, PERM_ALL, PERM_GROUPS, SYSTEM_ROLE_IDS, canIn, canManageRole, isServerPermBit, owns, type Someone } from '../../shared/roles'

/** Why a role's column cannot be changed by whoever looks: '' when it can. */
export type RoleLock = '' | 'owner' | 'rank' | 'noperm' | 'unheld'

export function roleLock(self: Someone | null | undefined, role: Pick<Role, 'id' | 'position' | 'isSystem' | 'isDefault'>, roles: readonly Role[]): RoleLock {
  if (role.id === SYSTEM_ROLE_IDS.OWNER) return 'owner'
  if (canManageRole(self, role, roles)) return ''
  return self && canIn(self, null, PERM.MANAGE_ROLES, roles) ? 'rank' : 'noperm'
}

/**
 * Why one box of a role's column cannot be changed: its column's lock, else 'unheld' for a right the role lacks and whoever
 * looks does not hold themselves (the server gives nobody a right they lack, the place's owner aside).
 */
export function cellLock(self: Someone | null | undefined, role: Pick<Role, 'id' | 'position' | 'isSystem' | 'isDefault' | 'perms'>, bit: number, roles: readonly Role[], lock: RoleLock = roleLock(self, role, roles)): RoleLock {
  if (lock) return lock
  if ((role.perms & bit) !== 0 || owns(null, self)) return ''
  return isServerPermBit(bit) && canIn(self, null, bit, roles) ? '' : 'unheld'
}

/** Roles in their order of rank, the highest first: the table's columns. */
export const rolesByRank = (roles: readonly Role[]): Role[] =>
  [...roles].sort((a, b) => b.position - a.position || a.name.localeCompare(b.name))

/** Changes not saved yet: role id → the perms it will have. */
export type PermDraft = Map<string, number>

/** What a role's column shows: the Owner always holds everything. */
export function shownPerms(role: Pick<Role, 'id' | 'perms'>, draft: PermDraft): number {
  if (role.id === SYSTEM_ROLE_IDS.OWNER) return PERM_ALL
  return draft.get(role.id) ?? role.perms
}

/** One click on a box: the right flips in the draft, and a role back to what it was leaves the draft. */
export function toggleDraft(draft: PermDraft, role: Pick<Role, 'id' | 'perms'>, bit: number): void {
  if (role.id === SYSTEM_ROLE_IDS.OWNER) return
  const next = shownPerms(role, draft) ^ bit
  if (next === role.perms) draft.delete(role.id)
  else draft.set(role.id, next)
}

/** After the server answers: drafts of roles gone, or now equal to what the server holds, are dropped. */
export function pruneDraft(draft: PermDraft, roles: readonly Role[]): void {
  for (const [id, perms] of draft) {
    const role = roles.find((r) => r.id === id)
    if (!role || role.perms === perms || id === SYSTEM_ROLE_IDS.OWNER) draft.delete(id)
  }
}

const bitCount = (x: number): number => {
  let n = 0
  for (let v = x; v; v &= v - 1) n++
  return n
}

/** Whether one box differs from what the server holds (circled until saved). */
export const isChanged = (role: Pick<Role, 'id' | 'perms'>, draft: PermDraft, bit: number): boolean =>
  role.id !== SYSTEM_ROLE_IDS.OWNER && ((shownPerms(role, draft) ^ role.perms) & bit) !== 0

/** « N modifications non enregistrées »: one per box changed. */
export function pendingCount(draft: PermDraft, roles: readonly Role[]): number {
  let n = 0
  for (const [id, perms] of draft) {
    const role = roles.find((r) => r.id === id)
    if (role) n += bitCount((perms ^ role.perms) & PERM_ALL)
  }
  return n
}

/** « Enregistrer »: the existing role update, once per role changed. */
export function pendingUpdates(draft: PermDraft, roles: readonly Role[]): ClientMessage[] {
  const out: ClientMessage[] = []
  for (const role of rolesByRank(roles)) {
    const perms = draft.get(role.id)
    if (perms === undefined || perms === role.perms || role.id === SYSTEM_ROLE_IDS.OWNER) continue
    out.push({ t: 'role', op: 'update', id: role.id, perms, permsV2: true })
  }
  return out
}

/** The rights the table lists, and how many of them a role holds (« 5 droits sur 13 »). */
export const TABLE_BITS: readonly number[] = PERM_GROUPS.flatMap((g) => g.items.map((i) => i.bit))
export const heldCount = (perms: number): number => TABLE_BITS.filter((b) => (perms & b) !== 0).length
