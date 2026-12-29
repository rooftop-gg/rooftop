import {
  cleanPermOverrides, computePermissions, LEGACY_ROLES, normalizeRole, OWNER_ONLY_SET, ownerSeedPseudos, parsePermOverrides, teamSeedPseudos,
  type Permission, type Role,
} from './rights'
import type { Office } from './types'

/** The team: who is in it, what each may do, and who the owners are. */
export const openTeam = (office: Office) => {
  const { db, hooks } = office

  // The team in one level: the roles kept before (a lead, a super admin, the five old ones) all become the team, at
  // every start (it changes nothing the second time).
  db.transaction(() => {
    for (const [old, now] of Object.entries(LEGACY_ROLES)) db.query("UPDATE admin_roles SET role = ?, permissions = '{}' WHERE role = ?").run(now, old)
  })()

  const roleOf = db.query('SELECT role, permissions FROM admin_roles WHERE account = ?')

  function ownersCount(): number {
    return (db.query("SELECT COUNT(*) AS n FROM admin_roles WHERE role = 'owner'").get() as { n: number } | null)?.n ?? 0
  }

  /** Those of the team who hold a right. */
  const teamWith = (permission: Permission): string[] =>
    (db.query("SELECT account FROM admin_roles WHERE role IN ('owner', 'team')").all() as { account: string }[]).map((r) => r.account).filter((a) => hasPermission(a, permission))

  function roleManagersCount(): number {
    const rows = db.query("SELECT role, permissions FROM admin_roles WHERE role IN ('owner', 'team')").all() as { role: string; permissions: string }[]
    let n = 0
    for (const r of rows) {
      if (computePermissions(normalizeRole(r.role), parsePermOverrides(r.permissions)).has('roles.manage')) n += 1
    }
    return n
  }

  const explicitOwnerIds = new Set(
    (process.env.ROOFTOP_OWNER_ACCOUNTS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  const ownerPseudos = ownerSeedPseudos()
  const teamPseudos = teamSeedPseudos()

  /**
   * Seed untouchable Owners (`ROOFTOP_OWNER_ACCOUNTS` when configured, otherwise optional `ROOFTOP_OWNER_PSEUDOS`)
   * and optional first-time Moderator seeds (`ROOFTOP_TEAM_PSEUDOS`). Both pseudo lists default to empty
   * so self-hosted servers never auto-elevate hardcoded usernames.
   * Once a seed pseudo is claimed, its `seed_claimed:<pseudo>` lock in `admin_settings` prevents any other
   * account from ever inheriting Owner/Team privileges by claiming a renamed or deleted pseudo.
   */
  function teamByName(account: string, name: string): void {
    const now = Date.now()
    if (explicitOwnerIds.size > 0) {
      if (!explicitOwnerIds.has(account)) return
      const row = roleOf.get(account) as { role: string } | null
      if (row && normalizeRole(row.role) === 'owner') return
      const prevRole = row ? normalizeRole(row.role) : 'user'
      db.query("INSERT OR REPLACE INTO admin_roles (account, role, permissions, updated) VALUES (?, 'owner', '{}', ?)").run(account, now)
      db.query(
        `INSERT INTO admin_audit (actor_account, actor_name, action, target_account, target_name, reason, meta, created)
         VALUES ('system', 'System', 'role.update', ?, ?, 'Rooftop owner', ?, ?)`,
      ).run(account, name, JSON.stringify({ from: prevRole, to: 'owner' }), now)
      hooks.onStaffChanged?.(account, true)
      return
    }
    const lower = name.trim().toLowerCase()
    const isOwnerSeed = ownerPseudos.includes(lower)
    const isTeamSeed = teamPseudos.includes(lower)
    if (!isOwnerSeed && !isTeamSeed) return
    const claimKey = `seed_claimed:${lower}`
    const claimed = db.query('SELECT value FROM admin_settings WHERE key = ?').get(claimKey) as { value: string } | null
    if (claimed && claimed.value !== account) return
    const row = roleOf.get(account) as { role: string } | null
    if (!claimed) {
      db.query('INSERT OR REPLACE INTO admin_settings (key, value) VALUES (?, ?)').run(claimKey, account)
    }
    if (isOwnerSeed) {
      if (row && normalizeRole(row.role) === 'owner') return
      const prevRole = row ? normalizeRole(row.role) : 'user'
      db.query("INSERT OR REPLACE INTO admin_roles (account, role, permissions, updated) VALUES (?, 'owner', '{}', ?)").run(account, now)
      db.query(
        `INSERT INTO admin_audit (actor_account, actor_name, action, target_account, target_name, reason, meta, created)
         VALUES ('system', 'System', 'role.update', ?, ?, 'Rooftop owner', ?, ?)`,
      ).run(account, name, JSON.stringify({ from: prevRole, to: 'owner' }), now)
      hooks.onStaffChanged?.(account, true)
      return
    }
    // Non-owner team seed: only seed when there is no explicit row yet in `admin_roles`.
    if (row) return
    db.query("INSERT INTO admin_roles (account, role, permissions, updated) VALUES (?, 'team', '{}', ?)").run(account, now)
    db.query(
      `INSERT INTO admin_audit (actor_account, actor_name, action, target_account, target_name, reason, meta, created)
       VALUES ('system', 'System', 'role.update', ?, ?, 'Rooftop team (Moderateur)', '{"from":"user","to":"team"}', ?)`,
    ).run(account, name, now)
    hooks.onStaffChanged?.(account, true)
  }
  for (const pseudo of [...ownerPseudos, ...teamPseudos]) {
    for (const account of hooks.accountsNamed?.(pseudo) ?? []) teamByName(account, pseudo)
  }

  /** Whether an account is in the team and its optional per-permission overrides. */
  function roleRow(account: string): { role: Role; overrides: Partial<Record<Permission, boolean>> } {
    const row = roleOf.get(account) as { role: string; permissions: string } | null
    if (!row) return hooks.isServerOwner?.(account) ? { role: 'owner', overrides: {} } : { role: 'user', overrides: {} }
    return { role: normalizeRole(row.role), overrides: parsePermOverrides(row.permissions) }
  }

  function effectiveRole(account: string | null | undefined): Role {
    if (!account) return 'user'
    return roleRow(account).role
  }

  function effectivePermissions(account: string | null | undefined): Set<Permission> {
    if (!account) return new Set()
    const row = roleRow(account)
    return computePermissions(row.role, row.overrides)
  }

  function hasPermission(account: string | null | undefined, perm: Permission): boolean {
    return effectivePermissions(account).has(perm)
  }

  /** Names someone in the team/owner tier, updates granular permissions, or takes them out. Owners are untouchable and the last `roles.manage` holder always stays. */
  function setRole(
    actor: string,
    target: string,
    role: Role,
    reason = '',
    rawOverrides?: Partial<Record<Permission, boolean>>,
  ): 'ok' | 'last' | 'protected' {
    const prev = roleRow(target)
    if (prev.role === 'owner' && role !== 'owner' && actor !== 'system') {
      return 'protected'
    }
    const prevPerms = computePermissions(prev.role, prev.overrides)
    const rawClean = role === 'team' ? cleanPermOverrides(rawOverrides ?? {}) : {}
    const overrides: Partial<Record<Permission, boolean>> = {}
    for (const [k, v] of Object.entries(rawClean) as [Permission, boolean][]) {
      if (!OWNER_ONLY_SET.has(k)) overrides[k] = v
    }
    const nextPerms = computePermissions(role, overrides)
    if (prev.role === 'owner' && role !== 'owner' && ownersCount() <= 1) {
      return 'last'
    }
    if (prevPerms.has('roles.manage') && !nextPerms.has('roles.manage') && roleManagersCount() <= 1) {
      return 'last'
    }
    db.query('INSERT OR REPLACE INTO admin_roles (account, role, permissions, updated) VALUES (?, ?, ?, ?)').run(
      target,
      role,
      JSON.stringify(overrides),
      Date.now(),
    )
    office.audit.recordAudit(actor, 'role.update', target, reason || null, {
      from: prev.role,
      to: role,
      permissions: [...nextPerms],
    })
    hooks.onStaffChanged?.(target, nextPerms.has('users.view'))
    return 'ok'
  }

  return { teamByName, roleRow, effectiveRole, effectivePermissions, hasPermission, teamWith, setRole }
}
