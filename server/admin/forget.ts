import type { Office } from './types'

/** An account that goes: what is kept of it here is erased. */
export const openForget = (office: Office) => {
  const { db, hooks, shadowMap, isolatedSet, exemptSet, badgeSet, ownedBadgeSet, lootKeySet } = office

  /** Every row about an account. Always inside a transaction. */
  function eraseRows(target: string): void {
    db.query('DELETE FROM account_profiles WHERE account = ?').run(target)
    db.query('DELETE FROM account_ips WHERE account = ?').run(target)
    db.query('DELETE FROM account_handle_history WHERE account = ?').run(target)
    db.query('DELETE FROM account_signals WHERE account = ?').run(target)
    db.query('DELETE FROM account_first_seen WHERE account = ?').run(target)
    db.query('DELETE FROM shadowbans WHERE account = ?').run(target)
    db.query('DELETE FROM auto_shield_exempt WHERE account = ?').run(target)
    db.query('DELETE FROM account_badges WHERE account = ?').run(target)
    db.query('DELETE FROM account_loot WHERE account = ?').run(target)
    db.query('DELETE FROM isolations WHERE a = ?1 OR b = ?1').run(target)
    db.query('DELETE FROM admin_roles WHERE account = ?').run(target)
    // A published game stays in the catalog, without its developer's name; the others go.
    db.query("DELETE FROM game_submissions WHERE owner = ? AND status <> 'published'").run(target)
    db.query("UPDATE game_submissions SET owner = 'deleted:' || id, handle = '[deleted]' WHERE owner = ?").run(target)
  }

  /** What the memory holds of an account, once its rows are gone. */
  function eraseHeld(target: string): void {
    shadowMap.delete(target)
    exemptSet.delete(target)
    for (const k of [...badgeSet]) {
      if (k.startsWith(`${target}\0`)) badgeSet.delete(k)
    }
    for (const k of [...ownedBadgeSet]) {
      if (k.startsWith(`${target}\0`)) ownedBadgeSet.delete(k)
    }
    for (const k of [...lootKeySet]) {
      if (k.startsWith(`${target}\0`)) lootKeySet.delete(k)
    }
    for (const k of [...isolatedSet]) {
      const [a, b] = k.split('\0')
      if (a === target || b === target) isolatedSet.delete(k)
    }
  }

  /** Remove every personal record of a self-deleted account (profiles, IPs, signals, sanctions, roles, badges, and audit display names). */
  function forgetAccount(target: string): void {
    if (!target) return
    db.transaction(() => {
      eraseRows(target)
      db.query("UPDATE admin_audit SET target_name = '[deleted]', meta = NULL WHERE target_account = ?").run(target)
      db.query("UPDATE admin_audit SET actor_name = '[deleted]' WHERE actor_account = ?").run(target)
      office.extension?.eraseAccountRows?.(target, 'forget')
    })()
    eraseHeld(target)
  }

  /** Permanently purge a user account across hub + places (keeping historical messages anonymized) and clean admin tables. */
  function deleteAccount(actor: string, target: string, reason = ''): string {
    const targetName = hooks.nameOf(target) || target
    hooks.deleteAccount?.(target)
    db.transaction(() => {
      eraseRows(target)
      office.extension?.eraseAccountRows?.(target, 'delete')
    })()
    eraseHeld(target)
    office.audit.recordAudit(actor, 'user.delete', target, reason || null, { deletedName: targetName }, targetName)
    return targetName
  }

  return { forgetAccount, deleteAccount }
}
