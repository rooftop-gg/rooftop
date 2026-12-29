/** Roles, who holds them, and what each room allows or forbids them. */

import type { Database } from 'bun:sqlite'
import type { ChannelOverride, Role } from '../../../shared/protocol'
import { cleanRoleBadge, cleanRoleColor, cleanRoleName, DEFAULT_MEMBER_PERMS, PERM_ALL, PERM_ALL_CHANNEL, ROLES_MAX, SYSTEM_ROLE_IDS, WOW_RARITY } from '../../../shared/roles'
import type { RoomsPart } from './rooms'

/** What it uses of the parts before it. */
type Uses = Pick<RoomsPart, 'mirrorAccess'>

export function rolesPart(db: Database, { mirrorAccess }: Uses) {
  type RawRole = { id: string; name: string; color: string; badge: string; icon: string; position: number; hoist: number; perms_mask: number; is_default: number; is_system: number }
  const toRole = (row: RawRole | null): Role | null => row ? {
    id: row.id,
    name: row.name,
    color: row.color,
    ...(row.badge ? { badge: row.badge } : {}),
    ...(row.icon === 'crown' || row.icon === 'shield' ? { icon: row.icon } : {}),
    position: row.position,
    hoist: row.hoist === 1,
    perms: row.perms_mask & PERM_ALL,
    ...(row.is_default === 1 ? { isDefault: true as const } : {}),
    ...(row.is_system === 1 ? { isSystem: true as const } : {}),
  } : null
  const roles = (): Role[] =>
    (db.query('SELECT id, name, color, badge, icon, position, hoist, perms_mask, is_default, is_system FROM roles ORDER BY position DESC, name ASC').all() as RawRole[]).map((r) => toRole(r)!)
  const role = (id: string): Role | null =>
    toRole(db.query('SELECT id, name, color, badge, icon, position, hoist, perms_mask, is_default, is_system FROM roles WHERE id = ?').get(id) as RawRole | null)
  const createRole = (input: { name: string; color?: string; badge?: string; hoist?: boolean; perms?: number }): Role | 'bad' | 'roles_max' => {
    const name = cleanRoleName(input.name)
    if (!name) return 'bad'
    const count = (db.query('SELECT COUNT(*) AS count FROM roles').get() as { count: number }).count
    if (count >= ROLES_MAX) return 'roles_max'
    const id = `r_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    const color = cleanRoleColor(input.color, WOW_RARITY.uncommon.hex)
    const badge = cleanRoleBadge(input.badge ?? '')
    const hoist = input.hoist ? 1 : 0
    const perms = (typeof input.perms === 'number' && Number.isFinite(input.perms) ? Math.trunc(input.perms) : DEFAULT_MEMBER_PERMS) & PERM_ALL
    const modPos = (db.query("SELECT position FROM roles WHERE id = 'mod'").get() as { position: number } | null)?.position ?? 60
    const ceiling = Math.max(1, modPos - 1)
    const used = new Set((db.query('SELECT position FROM roles WHERE is_default = 0').all() as { position: number }[]).map((r) => r.position))
    const maxCustom = (db.query('SELECT COALESCE(MAX(position), 9) AS p FROM roles WHERE is_system = 0 AND position <= ?').get(ceiling) as { p: number }).p
    let position = Math.min(ceiling, Math.max(1, maxCustom + 1))
    if (used.has(position)) {
      let free = 0
      for (let p = ceiling; p >= 1; p -= 1) {
        if (!used.has(p)) { free = p; break }
      }
      if (free > 0) position = free
    }
    db.query('INSERT INTO roles (id, name, color, badge, icon, position, hoist, perms_mask, is_default, is_system) VALUES (?, ?, ?, ?, \'\', ?, ?, ?, 0, 0)').run(
      id, name, color, badge, position, hoist, perms,
    )
    return role(id)!
  }
  const updateRole = (id: string, patch: { name?: string; color?: string; badge?: string; hoist?: boolean; perms?: number }): Role | null => {
    const cur = role(id)
    if (!cur || cur.id === SYSTEM_ROLE_IDS.OWNER) return null
    const name = patch.name !== undefined ? cleanRoleName(patch.name) : cur.name
    if (!name) return null
    const color = patch.color !== undefined ? cleanRoleColor(patch.color, cur.color) : cur.color
    const badge = patch.badge !== undefined ? cleanRoleBadge(patch.badge) : (cur.badge ?? '')
    const hoist = cur.isDefault ? 0 : (patch.hoist !== undefined ? (patch.hoist ? 1 : 0) : (cur.hoist ? 1 : 0))
    const perms = patch.perms !== undefined && Number.isFinite(patch.perms) ? (Math.trunc(patch.perms) & PERM_ALL) : cur.perms
    db.query('UPDATE roles SET name = ?, color = ?, badge = ?, hoist = ?, perms_mask = ? WHERE id = ?').run(name, color, badge, hoist, perms, id)
    return role(id)!
  }
  const deleteRole = (id: string): boolean => {
    const cur = role(id)
    if (!cur || cur.isSystem) return false
    db.transaction(() => {
      db.query('DELETE FROM member_roles WHERE role_id = ?').run(id)
      db.query("DELETE FROM channel_overrides WHERE target_kind = 'role' AND target_id = ?").run(id)
      db.query('DELETE FROM roles WHERE id = ?').run(id)
    })()
    return true
  }
  const reorderRoles = (ids: string[]): boolean => {
    const all = roles()
    const byId = new Map(all.map((r) => [r.id, r]))
    const middle: Role[] = []
    const seen = new Set<string>()
    for (const id of ids) {
      const r = byId.get(id)
      if (!r || r.id === SYSTEM_ROLE_IDS.OWNER || r.isDefault || seen.has(id)) continue
      seen.add(id)
      middle.push(r)
    }
    for (const r of all) {
      if (r.id === SYSTEM_ROLE_IDS.OWNER || r.isDefault || seen.has(r.id)) continue
      middle.push(r)
    }
    if (middle.length === 0) return true
    db.transaction(() => {
      const total = middle.length
      for (let i = 0; i < total; i += 1) {
        const pos = Math.max(1, 99 - i)
        db.query('UPDATE roles SET position = ? WHERE id = ?').run(pos, middle[i]!.id)
      }
      db.query("UPDATE roles SET position = 100 WHERE id = 'owner'").run()
      db.query('UPDATE roles SET position = 0 WHERE is_default = 1').run()
    })()
    return true
  }
  const memberRoles = (memberId: string): string[] =>
    (db.query('SELECT role_id FROM member_roles WHERE member_id = ? ORDER BY role_id').all(memberId) as { role_id: string }[]).map((r) => r.role_id)
  const allMemberRoles = (): Map<string, string[]> => {
    const out = new Map<string, string[]>()
    for (const row of db.query('SELECT member_id, role_id FROM member_roles ORDER BY member_id, role_id').all() as { member_id: string; role_id: string }[]) {
      const list = out.get(row.member_id)
      if (list) list.push(row.role_id)
      else out.set(row.member_id, [row.role_id])
    }
    return out
  }
  const membersWithRole = (roleId: string): string[] =>
    (db.query('SELECT member_id FROM member_roles WHERE role_id = ?').all(roleId) as { member_id: string }[]).map((r) => r.member_id)
  const setMemberRoles = (memberId: string, roleIds: readonly string[]): string[] => {
    const valid = new Set(roles().filter((r) => !r.isDefault && r.id !== SYSTEM_ROLE_IDS.OWNER).map((r) => r.id))
    const next = [...new Set(roleIds.filter((id) => valid.has(id)))]
    const hadOwner = memberRoles(memberId).includes(SYSTEM_ROLE_IDS.OWNER)
    db.transaction(() => {
      db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id != 'owner'").run(memberId)
      for (const rid of next) {
        db.query('INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES (?, ?)').run(memberId, rid)
      }
      const isMod = next.includes(SYSTEM_ROLE_IDS.MOD) || next.includes(SYSTEM_ROLE_IDS.ADMIN)
      db.query('UPDATE members SET mod = ? WHERE id = ?').run(isMod ? 1 : 0, memberId)
    })()
    return hadOwner ? [SYSTEM_ROLE_IDS.OWNER, ...next].sort() : next.sort()
  }
  const channelOverrides = (channelId: string): ChannelOverride[] =>
    (db.query('SELECT target_kind, target_id, allow_mask, deny_mask FROM channel_overrides WHERE channel_id = ? ORDER BY target_kind, target_id').all(channelId) as { target_kind: string; target_id: string; allow_mask: number; deny_mask: number }[])
      .filter((r) => r.target_kind === 'role' || r.target_kind === 'member')
      .map((r) => ({ targetKind: r.target_kind as 'role' | 'member', targetId: r.target_id, allow: r.allow_mask & PERM_ALL_CHANNEL, deny: r.deny_mask & PERM_ALL_CHANNEL }))
  const allChannelOverrides = (): Map<string, ChannelOverride[]> => {
    const out = new Map<string, ChannelOverride[]>()
    for (const r of db.query('SELECT channel_id, target_kind, target_id, allow_mask, deny_mask FROM channel_overrides ORDER BY channel_id, target_kind, target_id').all() as { channel_id: string; target_kind: string; target_id: string; allow_mask: number; deny_mask: number }[]) {
      if (r.target_kind !== 'role' && r.target_kind !== 'member') continue
      const item: ChannelOverride = { targetKind: r.target_kind, targetId: r.target_id, allow: r.allow_mask & PERM_ALL_CHANNEL, deny: r.deny_mask & PERM_ALL_CHANNEL }
      const list = out.get(r.channel_id)
      if (list) list.push(item)
      else out.set(r.channel_id, [item])
    }
    return out
  }
  const setChannelOverride = (channelId: string, targetKind: 'role' | 'member', targetId: string, allowRaw: number, denyRaw: number): void => {
    const deny = (Number.isFinite(denyRaw) ? Math.trunc(denyRaw) : 0) & PERM_ALL_CHANNEL
    const allow = ((Number.isFinite(allowRaw) ? Math.trunc(allowRaw) : 0) & PERM_ALL_CHANNEL) & ~deny
    if (allow === 0 && deny === 0) {
      clearChannelOverride(channelId, targetKind, targetId)
      return
    }
    db.query('INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) VALUES (?, ?, ?, ?, ?) ON CONFLICT (channel_id, target_kind, target_id) DO UPDATE SET allow_mask = excluded.allow_mask, deny_mask = excluded.deny_mask').run(
      channelId, targetKind, targetId, allow, deny,
    )
    mirrorAccess(channelId)
  }
  const clearChannelOverride = (channelId: string, targetKind: 'role' | 'member', targetId: string): void => {
    db.query('DELETE FROM channel_overrides WHERE channel_id = ? AND target_kind = ? AND target_id = ?').run(channelId, targetKind, targetId)
    mirrorAccess(channelId)
  }
  return {
    roles, role, createRole, updateRole, deleteRole, reorderRoles, memberRoles, allMemberRoles, membersWithRole,
    setMemberRoles, channelOverrides, allChannelOverrides, setChannelOverride, clearChannelOverride,
  }
}

export type RolesPart = ReturnType<typeof rolesPart>
