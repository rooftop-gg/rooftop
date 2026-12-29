import type { AdminHandleChange } from '../../shared/protocol'
import type { Office } from './types'

export const HANDLE_HISTORY_MAX = 100
const HANDLE_DEDUPE_MS = 5_000

/** The names an account went by before. */
export const openHandles = (office: Office) => {
  const { db } = office

  /** Record a verified @handle change for moderation traceability (bounded to newest HANDLE_HISTORY_MAX entries per account). */
  function recordHandleChange(account: string, oldHandle: string, newHandle: string, at = Date.now()): boolean {
    const cleanAcc = account.trim()
    const prev = oldHandle.trim().slice(0, 64)
    const next = newHandle.trim().slice(0, 64)
    if (!cleanAcc || !prev || !next || prev === next) return false
    const latest = db.query(
      'SELECT old_handle, new_handle, at FROM account_handle_history WHERE account = ? ORDER BY at DESC, id DESC LIMIT 1',
    ).get(cleanAcc) as { old_handle: string; new_handle: string; at: number } | null
    if (latest && latest.old_handle === prev && latest.new_handle === next && Math.abs(at - latest.at) < HANDLE_DEDUPE_MS) {
      return false
    }
    db.query('INSERT INTO account_handle_history (account, old_handle, new_handle, at) VALUES (?, ?, ?, ?)').run(cleanAcc, prev, next, at)
    db.query(
      `DELETE FROM account_handle_history
       WHERE account = ? AND id NOT IN (
         SELECT id FROM account_handle_history WHERE account = ? ORDER BY at DESC, id DESC LIMIT ?
       )`,
    ).run(cleanAcc, cleanAcc, HANDLE_HISTORY_MAX)
    return true
  }

  function handleHistoryOf(account: string, limit = 25): AdminHandleChange[] {
    if (!account) return []
    const rows = db.query(
      'SELECT old_handle, new_handle, at FROM account_handle_history WHERE account = ? ORDER BY at DESC, id DESC LIMIT ?',
    ).all(account, Math.max(1, Math.min(HANDLE_HISTORY_MAX, limit))) as { old_handle: string; new_handle: string; at: number }[]
    return rows.map((r) => ({ oldHandle: r.old_handle, newHandle: r.new_handle, at: r.at }))
  }

  function previousHandlesFrom(history: readonly AdminHandleChange[], currentName: string, limit = 10): string[] {
    const curLow = currentName.trim().toLowerCase()
    const seen = new Set<string>()
    const out: string[] = []
    for (const h of history) {
      for (const candidate of [h.oldHandle, h.newHandle]) {
        const clean = candidate.trim()
        const low = clean.toLowerCase()
        if (!clean || low === curLow || seen.has(low)) continue
        seen.add(low)
        out.push(clean)
        if (out.length >= limit) return out
      }
    }
    return out
  }

  return { recordHandleChange, handleHistoryOf, previousHandlesFrom }
}
