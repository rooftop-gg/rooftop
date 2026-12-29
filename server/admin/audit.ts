import { AsyncLocalStorage } from 'node:async_hooks'
import type { Office } from './types'

/** The log: who in the team did what, to whom and why. */
export const openAudit = (office: Office) => {
  const { db, hooks } = office
  const asking = new AsyncLocalStorage<{ agent: string; told: boolean }>()

  function recordAudit(
    actorAccount: string,
    action: string,
    targetAccount: string | null,
    reason?: string | null,
    meta?: Record<string, unknown> | null,
    explicitTargetName?: string | null,
  ): void {
    const by = asking.getStore()
    if (by) by.told = true
    const said = by ? { ...meta, agent: by.agent } : meta
    const cleanReason = reason ? String(reason).trim().slice(0, 500) : null
    db.query(
      `INSERT INTO admin_audit (actor_account, actor_name, action, target_account, target_name, reason, meta, created)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      actorAccount,
      actorAccount === 'system' ? 'Auto-Shield' : actorAccount === 'auto-guard' ? 'Auto-Guard' : hooks.nameOf(actorAccount) || actorAccount,
      action,
      targetAccount,
      explicitTargetName ?? (targetAccount ? hooks.nameOf(targetAccount) || targetAccount : null),
      cleanReason,
      said ? JSON.stringify(said) : null,
      Date.now(),
    )
  }

  /** What an agent does for someone is told as such, and always told: what no line of the log says yet gets one. */
  async function asAgent(agent: string, account: string, action: string, on: string | null, run: () => Promise<Response | null>): Promise<Response | null> {
    const by = { agent: agent.slice(0, 40), told: false }
    return asking.run(by, async () => {
      const answer = await run()
      if (answer?.ok && !by.told) recordAudit(account, action, null, null, null, on)
      return answer
    })
  }

  function deleteAuditEntry(id: number): boolean {
    if (!Number.isInteger(id) || id <= 0) return false
    const res = db.query('DELETE FROM admin_audit WHERE id = ?').run(id)
    return res.changes > 0
  }

  function clearAudit(): number {
    const res = db.query('DELETE FROM admin_audit').run()
    return res.changes
  }

  return { recordAudit, asAgent, deleteAuditEntry, clearAudit }
}
