import type { Asked } from '../reports'
import type { Office } from '../types'
import { readBody, type Asked as HttpAsked } from './http'

const DECISIONS = new Set<Asked>(['remove', 'bar', 'close', 'abuse', 'lift'])

/** Trust & safety reports queue: inspect open/historical reports and act in one click from /admin. */
export const reportAnswers = (office: Office) => {
  const { hooks } = office
  const { hasPermission } = office.team
  const { recordAudit } = office.audit

  function listReports({ url, actor, json }: HttpAsked): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission users.view requise.' }, 403)
    const all = url.searchParams.get('all') === '1'
    const openItems = hooks.listReports?.(false) ?? []
    if (!all) return json({ reports: openItems, openCount: openItems.filter((r) => r.state === 'open').length })
    // Always merge every open report with the recent history window so older open reports never fall off pagination.
    const seen = new Set(openItems.map((r) => r.id))
    const history = (hooks.listReports?.(true) ?? []).filter((r) => !seen.has(r.id))
    return json({ reports: [...openItems, ...history], openCount: openItems.filter((r) => r.state === 'open').length })
  }

  async function decideReport({ request, actor, json }: HttpAsked, rawId: string): Promise<Response> {
    if (!/^\d+$/.test(rawId)) return json({ error: 'Identifiant de signalement invalide.' }, 400)
    const id = Number(rawId)
    const b = await readBody(request)
    const decision = String(b.decision ?? '').trim() as Asked
    if (!DECISIONS.has(decision)) return json({ error: 'Decision invalide.' }, 400)

    const needsBanPerm = decision === 'bar' || decision === 'abuse' || decision === 'lift'
    if (needsBanPerm) {
      if (!hasPermission(actor, 'users.ban')) return json({ error: 'Permission users.ban requise.' }, 403)
    } else if (!hasPermission(actor, 'content.moderate') && !hasPermission(actor, 'users.shadowban') && !hasPermission(actor, 'users.ban')) {
      return json({ error: 'Permission content.moderate requise.' }, 403)
    }

    const before = hooks.getReport ? hooks.getReport(id) : (hooks.listReports?.(true).find((r) => r.id === id) ?? null)
    if (!before) return json({ error: 'Signalement introuvable.' }, 404)
    if (!hooks.decideReport) return json({ error: 'Actions sur signalements indisponibles.' }, 503)

    const targetsReporter = decision === 'abuse' || (decision === 'lift' && before.state === 'abusive')
    const targetAccount = targetsReporter
      ? (before.by.includes('#') ? null : before.by)
      : before.about

    const res = hooks.decideReport(id, decision)
    if (!res.ok) {
      if (res.reason === 'unavailable') {
        recordAudit(
          actor,
          'report.error',
          targetAccount,
          `#${id} (${before.why}) · failed ${decision} · ${before.byName} -> ${before.aboutName}`,
          { reportId: id, decision, reason: res.reason },
        )
        return json({ error: 'Actions sur signalements indisponibles.' }, 503)
      }
      if (res.reason === 'pending_decision') return json({ error: `Action deja en attente (${res.asked}) sur ce signalement.` }, 409)
      if (res.reason === 'invalid_state') return json({ error: `Action impossible sur un signalement deja traite (${res.state ?? before.state}).` }, 409)
      if (res.reason === 'no_message') return json({ error: 'Aucun message a supprimer sur ce signalement de profil.' }, 400)
      return json({ error: 'Signalement introuvable.' }, 404)
    }

    recordAudit(
      actor,
      `report.${decision}`,
      targetAccount,
      `#${id} (${before.why}) · ${before.byName} -> ${before.aboutName}`,
      { reportId: id, decision, state: res.state },
    )
    return json({ ok: true, id, decision, state: res.state })
  }

  return { listReports, decideReport }
}
