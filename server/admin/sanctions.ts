import { canonicalPair, pairKey } from './keys'
import type { Office } from './types'

/** Who is hidden from everyone, who never meets whom, and the two guards that hide someone by themselves. */
export const openSanctions = (office: Office) => {
  const { db, hooks, shadowMap, isolatedSet, exemptSet } = office

  const getAutoShield = (): boolean => {
    const row = db.query("SELECT value FROM admin_settings WHERE key = 'auto_shadowban_alts'").get() as { value: string } | null
    return row ? row.value === '1' : true
  }

  const getAutoGuard = (): boolean => {
    const row = db.query("SELECT value FROM admin_settings WHERE key = 'auto_guard_enabled'").get() as { value: string } | null
    return row ? row.value === '1' : true
  }

  function isShadowbanned(account: string | null | undefined): boolean {
    if (!account) return false
    const until = shadowMap.get(account)
    if (until === undefined) return false
    if (until > 0 && until <= Date.now()) {
      shadowMap.delete(account)
      db.query('DELETE FROM shadowbans WHERE account = ?').run(account)
      return false
    }
    return true
  }

  function isIsolated(a: string | null | undefined, b: string | null | undefined): boolean {
    if (!a || !b || a === b) return false
    return isolatedSet.has(pairKey(a, b))
  }

  function isHiddenFrom(author: string | null | undefined, viewer: string | null | undefined): boolean {
    if (!author) return false
    if (viewer && author === viewer) return false
    if (isShadowbanned(author)) return true
    if (viewer && isolatedSet.has(pairKey(author, viewer))) return true
    return false
  }

  function setShadowban(actor: string, target: string, on: boolean, reason = '', durationHours = 0): void {
    const now = Date.now()
    const hours = Math.max(0, Math.min(8760, Number(durationHours) || 0))
    const until = on && hours > 0 ? now + Math.floor(hours * 3600_000) : 0
    if (on) {
      db.query('INSERT OR REPLACE INTO shadowbans (account, reason, by_account, at, until) VALUES (?, ?, ?, ?, ?)').run(
        target,
        reason.trim().slice(0, 500) || null,
        actor,
        now,
        until,
      )
      db.query('DELETE FROM auto_shield_exempt WHERE account = ?').run(target)
      exemptSet.delete(target)
      shadowMap.set(target, until)
    } else {
      db.query('DELETE FROM shadowbans WHERE account = ?').run(target)
      if (actor !== 'system') {
        db.query('INSERT OR REPLACE INTO auto_shield_exempt (account, by_account, at) VALUES (?, ?, ?)').run(target, actor, now)
        exemptSet.add(target)
      }
      shadowMap.delete(target)
    }
    office.audit.recordAudit(actor, on ? 'user.shadowban' : 'user.unshadowban', target, reason || null, { on, durationHours: hours, until })
    hooks.onShadowbanChanged?.(target, on)
  }

  /**
   * Silent automated shadowban triggered by Auto-Guard on severe public chat violations.
   * Refuses staff/owners, already-shadowbanned accounts, and admin-exempt accounts.
   */
  function autoShadowban(target: string, reason: string, durationHours = 0, meta?: Record<string, unknown>): boolean {
    if (!target || office.team.effectiveRole(target) !== 'user' || isShadowbanned(target) || exemptSet.has(target)) return false
    const now = Date.now()
    const hours = Math.max(0, Math.min(8760, Number(durationHours) || 0))
    const until = hours > 0 ? now + Math.floor(hours * 3600_000) : 0
    const cleanReason = reason.trim().slice(0, 500) || 'Auto-Guard'
    db.query('INSERT OR REPLACE INTO shadowbans (account, reason, by_account, at, until) VALUES (?, ?, ?, ?, ?)').run(
      target,
      cleanReason,
      'auto-guard',
      now,
      until,
    )
    shadowMap.set(target, until)
    office.audit.recordAudit('auto-guard', 'user.auto_guard_shadowban', target, cleanReason, { durationHours: hours, until, ...(meta ?? {}) })
    hooks.onShadowbanChanged?.(target, true)
    return true
  }

  function setIsolation(actor: string, a: string, b: string, on: boolean, reason = ''): void {
    const [x, y] = canonicalPair(a, b)
    const now = Date.now()
    if (on) {
      db.query('INSERT OR REPLACE INTO isolations (a, b, reason, by_account, at) VALUES (?, ?, ?, ?, ?)').run(
        x,
        y,
        reason.trim().slice(0, 500) || null,
        actor,
        now,
      )
      isolatedSet.add(pairKey(x, y))
    } else {
      db.query('DELETE FROM isolations WHERE a = ? AND b = ?').run(x, y)
      isolatedSet.delete(pairKey(x, y))
    }
    office.audit.recordAudit(actor, on ? 'pair.isolate' : 'pair.unisolate', x, reason || null, {
      a: x,
      aName: hooks.nameOf(x),
      b: y,
      bName: hooks.nameOf(y),
      on,
    })
  }

  function setAutoShield(actor: string, on: boolean): void {
    db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('auto_shadowban_alts', ?)").run(on ? '1' : '0')
    office.audit.recordAudit(actor, 'settings.auto_shield', null, on ? 'Active' : 'Desactive', { autoShadowbanAlts: on })
  }

  function setAutoGuard(actor: string, on: boolean): void {
    db.query("INSERT OR REPLACE INTO admin_settings (key, value) VALUES ('auto_guard_enabled', ?)").run(on ? '1' : '0')
    office.audit.recordAudit(actor, 'settings.auto_guard', null, on ? 'Active' : 'Desactive', { autoGuard: on })
  }

  function isAutoExempt(account: string): boolean {
    return Boolean(account && exemptSet.has(account))
  }

  return {
    isShadowbanned,
    isIsolated,
    isHiddenFrom,
    setShadowban,
    autoShadowban,
    setIsolation,
    isAutoExempt,
    getAutoShield,
    getAutoGuard,
    setAutoShield,
    setAutoGuard,
  }
}
