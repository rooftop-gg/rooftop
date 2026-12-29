import type { AdminInspectInfo } from '../../shared/protocol'
import type { Office } from './types'

/** How much an account looks like someone coming back, out of 100. */
export const riskOf = (linkedAlts: AdminInspectInfo['linkedAlts'], recent: boolean): number => {
  let risk = 0
  if (linkedAlts.some((x) => x.banned || x.shadowbanned)) risk += 65
  else if (linkedAlts.some((x) => x.score >= 70)) risk += 40
  else if (linkedAlts.length > 0) risk += 25
  if (recent && linkedAlts.length > 0) risk += 20
  else if (recent) risk += 10
  return Math.min(100, risk)
}

/** Everything the team may read of one account, on one page. */
export const openDossier = (office: Office) => {
  const { db, hooks, exemptSet } = office

  function liveOf(account: string): AdminInspectInfo['live'] {
    const snap = hooks.live?.()
    if (!snap) return null
    const fmtClient = (u: { os?: string | null; kind?: string; version?: string | null }): string | null =>
      [u.os || (u.kind === 'web' ? 'Web' : ''), u.version ? `v${u.version}` : ''].filter(Boolean).join(' ') || null
    let fallback: AdminInspectInfo['live'] = null
    for (const p of snap.places) {
      for (const u of p.users) {
        if (u.guest || u.id !== account) continue
        const info: NonNullable<AdminInspectInfo['live']> = {
          status: u.status,
          voice: u.voice || null,
          place: p.name || p.slug,
          screen: Boolean(u.screen),
          cam: Boolean(u.cam),
          client: fmtClient(u),
        }
        if (u.voice) return info
        if (!fallback) fallback = info
      }
    }
    if (fallback) return fallback
    const home = snap.users.find((u) => !u.guest && u.id === account)
    if (!home) return null
    return {
      status: home.status,
      voice: null,
      place: null,
      screen: false,
      cam: false,
      client: fmtClient(home),
    }
  }

  function inspectAccount(
    account: string,
    extras?: { memberId?: string; name?: string; joined?: number | null; includePii?: boolean; includeDetails?: boolean },
  ): AdminInspectInfo {
    const now = Date.now()
    const includePii = extras?.includePii === true
    const includeDetails = extras?.includeDetails === true
    const known = hooks.listAccounts().find((a) => a.account === account)
    const prof = office.profiles.profileOf(account)
    const shActive = office.sanctions.isShadowbanned(account)
    const shRow = shActive
      ? (db.query('SELECT reason, until FROM shadowbans WHERE account = ?').get(account) as { reason: string | null; until: number } | null)
      : null
    const linkedAlts = office.alts.reconcileAccount(account, now, includePii)
    const ips = includePii ? office.profiles.ipsOf(account, 10) : []
    const places = hooks.placesOf?.(account) ?? []
    const handleHistory = office.handles.handleHistoryOf(account, 25)
    const recent = office.profiles.isRecentAccount(account, now, prof)
    const isoRows = includeDetails
      ? (db.query('SELECT a, b, reason, at FROM isolations WHERE a = ? OR b = ? ORDER BY at DESC').all(account, account) as {
          a: string; b: string; reason: string | null; at: number
        }[])
      : []
    const isolations = isoRows.map((r) => {
      const other = r.a === account ? r.b : r.a
      return { account: other, name: hooks.nameOf(other) || other, reason: r.reason ?? '', at: r.at }
    })
    const live = includeDetails ? liveOf(account) : null
    return {
      ...(extras?.memberId ? { member: extras.memberId } : {}),
      account,
      name: extras?.name || known?.name || hooks.nameOf(account) || account,
      email: includePii ? (prof?.email ?? null) : null,
      createdAt: prof?.created_at || null,
      seen: known?.seen || null,
      joined: extras?.joined ?? null,
      location: includePii ? (prof?.location ?? null) : null,
      os: prof?.os ?? null,
      clientVersion: hooks.clientOf?.(account) ?? null,
      role: office.team.effectiveRole(account),
      permissions: [...office.team.effectivePermissions(account)],
      banned: hooks.isBarred(account),
      shadowbanned: shActive,
      ...(shActive && shRow?.until ? { shadowbanUntil: shRow.until } : {}),
      ...(shRow?.reason ? { shadowReason: shRow.reason } : {}),
      ...(exemptSet.has(account) ? { autoShieldExempt: true } : {}),
      risk: riskOf(linkedAlts, recent),
      recent,
      ips,
      linkedAlts,
      places,
      ...(handleHistory.length ? { handleHistory } : {}),
      ...(isolations.length ? { isolations } : {}),
      ...(live ? { live } : {}),
    }
  }

  return { inspectAccount }
}
