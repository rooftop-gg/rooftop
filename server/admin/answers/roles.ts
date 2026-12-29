import { cleanPermOverrides, computePermissions, normalizeRole, OWNER_ONLY_PERMISSIONS, type PlaceRole } from '../rights'
import type { Office } from '../types'
import { readBody, type Asked } from './http'

/** Who is in the team, and an account's role in one server. */
export const roleAnswers = (office: Office) => {
  const { hooks } = office
  const { effectivePermissions, effectiveRole, hasPermission, roleRow, setRole } = office.team
  const { recordAudit } = office.audit

  async function role({ request, actor, json }: Asked, id: string): Promise<Response> {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    const target = decodeURIComponent(id)
    const b = await readBody(request)
    const nextRole = normalizeRole(b.role)
    const prev = roleRow(target)
    if (target === actor) {
      return json({ error: 'Impossible de changer ton propre role ou tes propres permissions.' }, 400)
    }
    if (prev.role === 'owner') {
      return json({ error: 'Un Owner est protege et ne peut pas etre modifie.' }, 403)
    }
    if (nextRole === 'owner' && effectiveRole(actor) !== 'owner') {
      return json({ error: 'Seul un Owner peut nommer un autre Owner.' }, 403)
    }
    const rawOverrides = nextRole === 'team' ? cleanPermOverrides(b.permissions) : {}
    if (nextRole === 'team') {
      for (const p of OWNER_ONLY_PERMISSIONS) {
        if (rawOverrides[p] === true) {
          return json({ error: `Permission reservee aux Owners (${p}).` }, 403)
        }
      }
    }
    const actorPerms = effectivePermissions(actor)
    const nextPerms = computePermissions(nextRole, rawOverrides)
    // Anti-escalation: an admin can never grant a permission they do not hold themselves.
    for (const perm of nextPerms) {
      if (!actorPerms.has(perm)) {
        return json({ error: `Impossible d'accorder une permission que tu ne detiens pas (${perm}).` }, 403)
      }
    }
    const outcome = setRole(actor, target, nextRole, typeof b.reason === 'string' ? b.reason : '', rawOverrides)
    if (outcome === 'protected') return json({ error: 'Un Owner est protege et ne peut pas etre modifie.' }, 403)
    if (outcome === 'last') {
      return json({ error: "C'est le dernier membre pouvant gerer les roles : nomme quelqu'un d'autre avant." }, 400)
    }
    return json({ ok: true, account: target, role: nextRole, permissions: [...effectivePermissions(target)], prevRole: prev.role })
  }

  async function placeRole({ request, actor, json }: Asked, id: string): Promise<Response> {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.setPlaceRole) return json({ error: 'Gestion des roles de serveurs indisponible.' }, 501)
    const target = decodeURIComponent(id)
    const b = await readBody(request)
    const slug = typeof b.slug === 'string' ? b.slug.trim().toLowerCase() : ''
    const rawRole = typeof b.role === 'string' ? b.role.trim().toLowerCase() : ''
    if (!slug || !['member', 'mod', 'admin', 'owner'].includes(rawRole)) {
      return json({ error: 'Serveur ou role invalide (member, mod, admin, owner).' }, 400)
    }
    const nextPlaceRole = rawRole as PlaceRole
    const outcome = hooks.setPlaceRole(slug, target, nextPlaceRole)
    if (outcome === 'not_found') return json({ error: 'Serveur introuvable.' }, 404)
    if (outcome === 'not_member') return json({ error: 'Ce compte ne fait pas partie de ce serveur.' }, 404)
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 500) : ''
    recordAudit(actor, 'place.role.update', target, reason || `${slug} -> ${nextPlaceRole}`, { slug, role: nextPlaceRole })
    return json({ ok: true, account: target, slug, role: nextPlaceRole })
  }

  return { role, placeRole }
}
