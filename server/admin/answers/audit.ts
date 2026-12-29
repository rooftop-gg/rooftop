import type { Office } from '../types'
import { readBody, type Asked } from './http'

/** The agent that did it for them, when one did. */
const agentOf = (meta: string | null): string => {
  try { return String((JSON.parse(meta ?? '{}') as { agent?: unknown }).agent ?? '') } catch { return '' }
}

/** The log: read, taken away as a table, erased. */
export const auditAnswers = (office: Office) => {
  const { db } = office
  const { hasPermission } = office.team
  const { clearAudit, deleteAuditEntry } = office.audit

  function audit({ url, actor, json }: Asked): Response {
    if (!hasPermission(actor, 'audit.view')) return json({ error: 'Permission audit.view requise.' }, 403)
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100))
    const format = (url.searchParams.get('format') ?? 'json').trim().toLowerCase()
    const rows = db.query(
      'SELECT id, actor_account, actor_name, action, target_account, target_name, reason, meta, created FROM admin_audit ORDER BY created DESC, id DESC LIMIT ?',
    ).all(limit) as { id: number; actor_name: string; action: string; target_name: string | null; reason: string | null; meta: string | null; created: number }[]
    if (format === 'csv') {
      const csvCell = (v: unknown) => {
        const s = String(v ?? '')
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
        return `"${safe.replace(/"/g, '""')}"`
      }
      const lines = [
        'id,date,actor,action,target,reason,agent',
        ...rows.map((r) => [r.id, new Date(r.created).toISOString(), r.actor_name, r.action, r.target_name ?? '', r.reason ?? '', agentOf(r.meta)].map(csvCell).join(',')),
      ]
      return new Response(lines.join('\n'), {
        status: 200,
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="rooftop-audit.csv"',
          'cache-control': 'no-store',
        },
      })
    }
    return json({ entries: rows.map((r) => ({ ...r, agent: agentOf(r.meta) })) })
  }

  function dropEntry({ actor, json }: Asked, entry: string): Response {
    if (!hasPermission(actor, 'audit.delete')) return json({ error: 'Permission audit.delete requise (Owner uniquement).' }, 403)
    const id = Number(entry)
    if (!deleteAuditEntry(id)) return json({ error: 'Entree introuvable.' }, 404)
    return json({ ok: true, id })
  }

  async function dropAll({ request, actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'audit.delete')) return json({ error: 'Permission audit.delete requise (Owner uniquement).' }, 403)
    const b = await readBody(request)
    if (b.confirm !== true) return json({ error: 'Confirmation requise pour vider le journal.' }, 400)
    const deleted = clearAudit()
    return json({ ok: true, deleted })
  }

  return { audit, dropEntry, dropAll }
}
