/** Platform hierarchy: untouchable founders (`owner`), scoped staff (`team`, least-privilege Moderator default), and standard `user`. */
export type Role = 'user' | 'team' | 'owner'
export type PlaceRole = 'member' | 'mod' | 'admin' | 'owner'

export type Permission =
  | 'users.view'
  | 'users.pii'
  | 'users.shadowban'
  | 'users.ban'
  | 'users.isolate'
  | 'users.delete'
  | 'feedback.manage'
  | 'content.moderate'
  | 'roles.manage'
  | 'audit.view'
  | 'audit.delete'

export const ALL_ROLES: readonly Role[] = ['user', 'team', 'owner']

export const OWNER_ONLY_PERMISSIONS: readonly Permission[] = ['users.pii', 'users.ban', 'users.delete', 'roles.manage', 'audit.delete']
export const OWNER_ONLY_SET = new Set<Permission>(OWNER_ONLY_PERMISSIONS)

export const ALL_PERMISSIONS: readonly { id: Permission; label: string; desc: string; ownerOnly?: boolean }[] = [
  { id: 'users.view', label: 'Voir les comptes', desc: "Accéder à cette page, score de risque et comptes liés (sans e-mail ni IP)" },
  { id: 'users.pii', label: 'E-mails & IP', desc: 'Consulter les e-mails, empreintes IP masquées, lieu et annuaire (propriétaires)', ownerOnly: true },
  { id: 'users.shadowban', label: 'Masquer un compte', desc: 'Masquer silencieusement un compte (temporaire ou permanent)' },
  { id: 'users.isolate', label: 'Isolation mutuelle', desc: 'Empêcher deux comptes de jamais se croiser' },
  { id: 'users.ban', label: 'Bannir (global)', desc: 'Bannir un compte de toute la plateforme (propriétaires)', ownerOnly: true },
  { id: 'users.delete', label: 'Supprimer un compte', desc: 'Purger définitivement un compte (messages anonymisés) (propriétaires)', ownerOnly: true },
  { id: 'feedback.manage', label: 'Retours & cartes', desc: 'Lire les retours des joueurs, leur répondre et tenir les cartes de travail' },
  { id: 'content.moderate', label: 'Modérer le contenu', desc: 'Supprimer des messages ou notes' },
  { id: 'roles.manage', label: "Gérer l'équipe", desc: 'Gérer les rôles, les permissions et les protections (propriétaires)', ownerOnly: true },
  { id: 'audit.view', label: "Journal d'audit", desc: "Consulter et exporter l'historique des actions admin" },
  { id: 'audit.delete', label: 'Vider le journal', desc: "Supprimer une entrée ou vider le journal d'audit (propriétaires)", ownerOnly: true },
]

export const ROLE_DEFAULTS: Record<Role, readonly Permission[]> = {
  user: [],
  // Principle of least privilege: new team members default to Moderator, never full admin or PII.
  team: ['users.view', 'users.shadowban', 'users.isolate', 'content.moderate', 'audit.view'],
  owner: ['feedback.manage', 'users.view', 'users.pii', 'users.shadowban', 'users.isolate', 'users.ban', 'users.delete', 'content.moderate', 'roles.manage', 'audit.view', 'audit.delete'],
}

/** Legacy pre-hierarchy roles migrated cleanly to `team` (least-privilege Moderator until upgraded). */
export const LEGACY_ROLES: Record<string, Role> = { super_admin: 'team', lead: 'team', admin: 'team', moderator: 'team', support: 'team' }

function parseCsvLower(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
}

/** Optional env-configured owner pseudos (`ROOFTOP_OWNER_PSEUDOS`); empty by default so self-hosted installs never auto-elevate hardcoded usernames. */
export const ownerSeedPseudos = (): string[] => parseCsvLower(process.env.ROOFTOP_OWNER_PSEUDOS)
/** Optional env-configured initial moderator pseudos (`ROOFTOP_TEAM_PSEUDOS`); empty by default. */
export const teamSeedPseudos = (): string[] => parseCsvLower(process.env.ROOFTOP_TEAM_PSEUDOS)

export function normalizeRole(raw: unknown): Role {
  const s = String(raw ?? '').trim().toLowerCase()
  return (ALL_ROLES as readonly string[]).includes(s) ? (s as Role) : LEGACY_ROLES[s] ?? 'user'
}

const PERMISSION_SET = new Set<Permission>(ALL_PERMISSIONS.map((p) => p.id))

export function parsePermOverrides(raw: string | null | undefined): Partial<Record<Permission, boolean>> {
  if (!raw || raw === '{}') return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Partial<Record<Permission, boolean>> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (PERMISSION_SET.has(k as Permission) && typeof v === 'boolean') {
        out[k as Permission] = v
      }
    }
    return out
  } catch {
    return {}
  }
}

export function cleanPermOverrides(raw: unknown): Partial<Record<Permission, boolean>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Partial<Record<Permission, boolean>> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (PERMISSION_SET.has(k as Permission) && typeof v === 'boolean') {
      out[k as Permission] = v
    }
  }
  return out
}

export function computePermissions(role: Role, overrides: Partial<Record<Permission, boolean>>): Set<Permission> {
  if (role === 'owner') return new Set<Permission>(ROLE_DEFAULTS.owner)
  if (role !== 'team') return new Set()
  const perms = new Set<Permission>(ROLE_DEFAULTS.team)
  for (const [k, v] of Object.entries(overrides) as [Permission, boolean][]) {
    if (!PERMISSION_SET.has(k) || OWNER_ONLY_SET.has(k)) continue
    if (v) perms.add(k)
    else perms.delete(k)
  }
  // Every team member keeps `users.view` so the panel can load; to revoke access completely, set role to `user`.
  perms.add('users.view')
  return perms
}
