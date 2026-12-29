import type { Office } from '../types'
import { readBody, type Asked } from './http'

/** Hiding, banning, and keeping two accounts apart. */
export const sanctionAnswers = (office: Office) => {
  const { db, hooks, exemptSet } = office
  const { effectiveRole, hasPermission } = office.team
  const { isShadowbanned, setIsolation, setShadowban } = office.sanctions
  const { altClusters } = office.alts
  const { recordAudit } = office.audit

  async function shadowban({ request, actor, json }: Asked, id: string): Promise<Response> {
    if (!hasPermission(actor, 'users.shadowban')) return json({ error: 'Permission users.shadowban requise.' }, 403)
    const target = decodeURIComponent(id)
    if (target === actor) return json({ error: 'Impossible de te shadowban toi-meme.' }, 400)
    if (effectiveRole(target) !== 'user') return json({ error: "Un membre de l'Équipe ou Owner ne peut pas être masqué : retire-le d'abord de l'équipe." }, 403)
    const b = await readBody(request)
    setShadowban(actor, target, Boolean(b.on), typeof b.reason === 'string' ? b.reason : '', Number(b.durationHours) || 0)
    return json({ ok: true, account: target, shadowbanned: isShadowbanned(target), autoShieldExempt: exemptSet.has(target) })
  }

  async function ban({ request, actor, json }: Asked, id: string): Promise<Response> {
    if (!hasPermission(actor, 'users.ban')) return json({ error: 'Permission users.ban requise.' }, 403)
    const target = decodeURIComponent(id)
    if (target === actor) return json({ error: 'Impossible de te bannir toi-meme.' }, 400)
    if (effectiveRole(target) !== 'user') return json({ error: "Un membre de l'Équipe ou Owner ne peut pas être banni : retire-le d'abord de l'équipe." }, 403)
    const b = await readBody(request)
    const on = Boolean(b.on)
    const reason = typeof b.reason === 'string' ? b.reason.trim().slice(0, 500) : ''
    if (on) hooks.barAccount(target, reason)
    else hooks.liftAccount(target)
    recordAudit(actor, on ? 'user.ban' : 'user.unban', target, reason || null, { on })
    return json({ ok: true, account: target, banned: hooks.isBarred(target) })
  }

  function isolations({ actor, json }: Asked): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    const rows = db.query('SELECT a, b, reason, by_account, at FROM isolations ORDER BY at DESC').all() as {
      a: string; b: string; reason: string | null; by_account: string; at: number
    }[]
    return json({
      isolations: rows.map((r) => ({
        a: r.a,
        aName: hooks.nameOf(r.a) || r.a,
        b: r.b,
        bName: hooks.nameOf(r.b) || r.b,
        reason: r.reason ?? '',
        by: r.by_account,
        byName: hooks.nameOf(r.by_account) || r.by_account,
        at: r.at,
      })),
      altClusters: altClusters(hasPermission(actor, 'users.pii')),
    })
  }

  async function isolate({ request, actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'users.isolate')) return json({ error: 'Permission users.isolate requise.' }, 403)
    const b = await readBody(request)
    const a = String(b.a ?? '').trim()
    const other = String(b.b ?? '').trim()
    if (!a || !other || a === other) return json({ error: 'Choisis deux comptes distincts.' }, 400)
    const actorRole = effectiveRole(actor)
    const roleA = effectiveRole(a)
    const roleB = effectiveRole(other)
    if (roleA === 'owner' || roleB === 'owner') {
      return json({ error: 'Un Owner ne peut pas etre isole.' }, 403)
    }
    if (actorRole !== 'owner' && (roleA !== 'user' || roleB !== 'user')) {
      return json({ error: 'Impossible d\'isoler un membre de l\'equipe.' }, 403)
    }
    const on = request.method === 'POST'
    setIsolation(actor, a, other, on, typeof b.reason === 'string' ? b.reason : '')
    return json({ ok: true, a, b: other, isolated: on })
  }

  return { shadowban, ban, isolations, isolate }
}
