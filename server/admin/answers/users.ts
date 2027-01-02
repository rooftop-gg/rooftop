import { verifySignedJson } from '../../../shared/account'
import type { AdminHandleChange } from '../../../shared/protocol'
import { computePermissions, normalizeRole, parsePermOverrides } from '../rights'
import { riskOf } from '../dossier'
import { HANDLE_HISTORY_MAX } from '../handles'
import { hashIpToken, hashSubnetToken, IP_TTL_MS } from '../keys'
import type { IpRow, KnownAccount, Office, ProfileRow } from '../types'
import { readBody, type Asked } from './http'

/** What the list of accounts is asked for: what was typed, the filter, the server, and whether e-mails and IPs may be read. */
interface Search { q: string; filter: string; placeSlug: string; canSeePii: boolean; now: number }

/** The accounts: their list, one of them in full, taking one away, and the names the account service gives. */
export const userAnswers = (office: Office, extActiveFor: (url: URL) => boolean = () => Boolean(office.extension)) => {
  const { db, hooks, exemptSet } = office
  const { effectiveRole, hasPermission } = office.team
  const { isShadowbanned } = office.sanctions
  const { isRecentAccount, recordProfile } = office.profiles
  const { previousHandlesFrom } = office.handles
  const { reconcileAll } = office.alts
  const { inspectAccount } = office.dossier
  const { deleteAccount } = office.forget

  /** Hydrate emails, creation dates, locations & OS from a cryptographically signed rooftop.gg D1 directory snapshot. */
  async function syncDirectory({ request, actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'users.pii')) return json({ error: 'Permission users.pii requise (Owner uniquement).' }, 403)
    if (!hooks.accountKey) return json({ error: 'Cle compte absente.' }, 503)
    const b = await readBody(request)
    const verified = await verifySignedJson<{
      aud?: string
      exp?: number
      users?: { id?: string; email?: string; name?: string; createdAt?: number; location?: string; os?: string }[]
    }>(b.payload, b.sig, hooks.accountKey, 'rooftop-admin-directory-v1\n')
    if (!verified || verified.aud !== 'admin-directory' || typeof verified.exp !== 'number' || verified.exp * 1000 < Date.now() || !Array.isArray(verified.users)) {
      return json({ error: 'Signature annuaire invalide ou expiree.' }, 400)
    }
    let synced = 0
    for (const u of verified.users) {
      if (!u || typeof u.id !== 'string' || !u.id) continue
      recordProfile(u.id, {
        email: typeof u.email === 'string' ? u.email : null,
        createdAt: typeof u.createdAt === 'number' ? u.createdAt : 0,
        location: typeof u.location === 'string' ? u.location : null,
        os: typeof u.os === 'string' ? u.os : null,
      })
      synced += 1
    }
    return json({ ok: true, synced })
  }

  /** What the list needs of every account, read once: sanctions, profiles, IPs, roles, isolations, handles and alts. */
  function readRows(now: number, canSeePii: boolean, known: KnownAccount[]) {
    const shadowRows = new Map(
      (db.query('SELECT account, reason, at, until FROM shadowbans').all() as { account: string; reason: string | null; at: number; until: number }[])
        .map((r) => [r.account, r]),
    )
    const profMap = new Map(
      (db.query('SELECT account, email, canonical_email, created_at, location, os, updated FROM account_profiles').all() as ProfileRow[])
        .map((r) => [r.account, r]),
    )
    const roleRows = new Map(
      (db.query('SELECT account, role, permissions FROM admin_roles').all() as { account: string; role: string; permissions: string }[])
        .map((r) => [r.account, { role: normalizeRole(r.role), overrides: parsePermOverrides(r.permissions) }]),
    )
    const ipsMap = new Map<string, { ip: string; subnet: string; firstSeen: number; lastSeen: number; hits: number }[]>()
    if (canSeePii) {
      const cutoff = now - IP_TTL_MS
      for (const r of db.query('SELECT account, ip, subnet, first_seen, last_seen, hits FROM account_ips WHERE last_seen >= ? ORDER BY last_seen DESC').all(cutoff) as (IpRow & { account: string })[]) {
        let arr = ipsMap.get(r.account)
        if (!arr) { arr = []; ipsMap.set(r.account, arr) }
        if (arr.length < 5) arr.push({ ip: r.ip, subnet: r.subnet, firstSeen: r.first_seen, lastSeen: r.last_seen, hits: r.hits })
      }
    }
    const isoCounts = new Map<string, number>()
    for (const row of db.query('SELECT a, b FROM isolations').all() as { a: string; b: string }[]) {
      isoCounts.set(row.a, (isoCounts.get(row.a) ?? 0) + 1)
      isoCounts.set(row.b, (isoCounts.get(row.b) ?? 0) + 1)
    }
    const handleHistMap = new Map<string, AdminHandleChange[]>()
    for (const row of db.query('SELECT account, old_handle, new_handle, at FROM account_handle_history ORDER BY at DESC, id DESC').all() as { account: string; old_handle: string; new_handle: string; at: number }[]) {
      const arr = handleHistMap.get(row.account)
      const item: AdminHandleChange = { oldHandle: row.old_handle, newHandle: row.new_handle, at: row.at }
      if (!arr) handleHistMap.set(row.account, [item])
      else if (arr.length < HANDLE_HISTORY_MAX) arr.push(item)
    }
    const nameMap = new Map<string, string>()
    for (const a of known) nameMap.set(a.account, a.name)
    const altsMap = reconcileAll(now, canSeePii, nameMap, profMap)
    return { shadowRows, profMap, roleRows, ipsMap, isoCounts, handleHistMap, altsMap }
  }

  /** Everyone there is to list: who was seen here, and who only has an account. */
  function everyone(known: KnownAccount[], profMap: Map<string, ProfileRow>, canSeePii: boolean): KnownAccount[] {
    const byAcc = new Map<string, KnownAccount>()
    for (const a of known) byAcc.set(a.account, a)
    // Also surface accounts hydrated from D1 that haven't opened a room yet if searching or filtering recent.
    for (const [acc, p] of profMap) {
      if (!byAcc.has(acc)) {
        const fallbackName = canSeePii ? (p.email?.split('@')[0] || acc) : acc
        byAcc.set(acc, { account: acc, name: fallbackName, avatar: null, seen: p.created_at || 0 })
      }
    }
    return [...byAcc.values()]
  }

  /** One line of the list. */
  function userRow(a: KnownAccount, rows: ReturnType<typeof readRows>, { placeSlug, canSeePii, now }: Search) {
    const rr = rows.roleRows.get(a.account) ?? (hooks.isServerOwner?.(a.account) ? { role: 'owner' as const, overrides: {} } : { role: 'user' as const, overrides: {} })
    const { role } = rr
    const shActive = isShadowbanned(a.account)
    const sh = shActive ? rows.shadowRows.get(a.account) : undefined
    const prof = rows.profMap.get(a.account) ?? null
    const ips = canSeePii ? (rows.ipsMap.get(a.account) ?? []) : []
    const alts = rows.altsMap.get(a.account) ?? []
    const places = hooks.placesOf?.(a.account) ?? []
    const recent = isRecentAccount(a.account, now, prof)
    const placeMatch = placeSlug ? places.find((p) => p.slug.toLowerCase() === placeSlug) : undefined
    const allHandleHistory = rows.handleHistMap.get(a.account) ?? []
    const previousHandles = previousHandlesFrom(allHandleHistory, a.name, HANDLE_HISTORY_MAX)
    return {
      account: a.account,
      name: a.name,
      previousHandles,
      handleHistory: allHandleHistory.slice(0, 15),
      email: canSeePii ? (prof?.email ?? null) : null,
      createdAt: prof?.created_at || 0,
      recent,
      location: canSeePii ? (prof?.location ?? null) : null,
      os: prof?.os ?? null,
      avatar: a.avatar && /^[a-f0-9]{32}$/i.test(a.avatar) ? `/api/admin/avatar/${a.avatar}` : null,
      avatarToken: a.avatar ?? null,
      seen: a.seen,
      ips,
      lastIp: canSeePii ? (ips[0]?.ip ?? null) : null,
      places,
      placeJoined: placeMatch?.joined ?? 0,
      role,
      permissions: [...computePermissions(role, rr.overrides)],
      shadowbanned: sh?.at ?? 0,
      shadowbanUntil: sh?.until ?? 0,
      shadowReason: sh?.reason ?? '',
      autoShieldExempt: exemptSet.has(a.account),
      banned: hooks.isBarred(a.account),
      isolations: rows.isoCounts.get(a.account) ?? 0,
      linkedAlts: alts,
      risk: riskOf(alts, recent),
    }
  }

  /** The lines asked for, in the order the page shows them. */
  function chosen(all: ReturnType<typeof userRow>[], { q, filter, placeSlug, canSeePii, now }: Search): ReturnType<typeof userRow>[] {
    let users = all
    if (placeSlug) {
      users = users.filter((u) => u.places.some((p) => p.slug.toLowerCase() === placeSlug))
    }
    if (q) {
      const activeKeys = canSeePii ? office.ipKeys(now).active : []
      const qIpTokens = new Set(activeKeys.map((k) => hashIpToken(q, k)).filter(Boolean))
      const qNetTokens = new Set(activeKeys.map((k) => hashSubnetToken(q, k)).filter(Boolean))
      users = users.filter((u) =>
        u.name.toLowerCase().includes(q)
        || u.previousHandles.some((h) => h.toLowerCase().includes(q))
        || u.account.toLowerCase().includes(q)
        || (canSeePii && (u.email?.toLowerCase().includes(q) ?? false))
        || (canSeePii && u.ips.some((i) =>
          i.ip.toLowerCase().includes(q)
          || i.subnet.toLowerCase().includes(q)
          || qIpTokens.has(i.ip)
          || qNetTokens.has(i.subnet),
        ))
        || u.places.some((p) => p.name.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q)),
      )
    }
    if (filter === 'shadowbanned') users = users.filter((u) => u.shadowbanned > 0)
    else if (filter === 'banned') users = users.filter((u) => u.banned)
    else if (filter === 'staff') users = users.filter((u) => u.role !== 'user')
    else if (filter === 'alts') users = users.filter((u) => u.linkedAlts.length > 0)
    else if (filter === 'recent') users = users.filter((u) => u.recent || (u.createdAt > 0 && now - u.createdAt < 7 * 86400_000) || (u.placeJoined > 0 && now - u.placeJoined < 7 * 86400_000))

    if (placeSlug) {
      // When filtering a specific server (e.g. Guild), show newest joiners first so promoting a fresh joiner is instant.
      users.sort((a, b) => b.placeJoined - a.placeJoined || b.seen - a.seen)
    } else if (filter === 'recent') {
      users.sort((a, b) => (b.createdAt || b.seen) - (a.createdAt || a.seen))
    } else {
      users.sort((a, b) => (b.shadowbanned ? 1 : 0) - (a.shadowbanned ? 1 : 0) || (b.banned ? 1 : 0) - (a.banned ? 1 : 0) || b.risk - a.risk || b.seen - a.seen)
    }
    return users
  }

  function list({ url, actor, json }: Asked): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    const canSeePii = hasPermission(actor, 'users.pii')
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
    const filter = (url.searchParams.get('filter') ?? 'all').trim().toLowerCase()
    const placeSlug = (url.searchParams.get('place') ?? '').trim().toLowerCase()
    const now = Date.now()
    const known = hooks.listAccounts()
    const rows = readRows(now, canSeePii, known)
    const search: Search = { q, filter, placeSlug, canSeePii, now }
    const users = chosen(everyone(known, rows.profMap, canSeePii).map((a) => userRow(a, rows, search)), search)
    return json({ users: users.slice(0, 200) })
  }

  const SYNTHETIC_ACCOUNT = /^(?:bot:|hook:|system:|pseudo:|deleted:)/i
  const SYSTEM_ACCOUNTS = new Set(['system', 'auto-guard', 'auto-shield', 'zenhook', '[deleted]'])

  function inspectExtras(actor: string) {
    return {
      includePii: hasPermission(actor, 'users.pii'),
      includeDetails: true,
    }
  }

  function inspectPayload(actor: string, target: string, includeExt: boolean) {
    return {
      ...inspectAccount(target, inspectExtras(actor)),
      profileBanner: hooks.profileBannerOf?.(target) ?? null,
      ...(includeExt ? (office.extension?.inspectUserExtra?.(actor, target) ?? {}) : {}),
    }
  }

  function accountExists(target: string, known?: KnownAccount[]): boolean {
    if (!target || SYSTEM_ACCOUNTS.has(target.toLowerCase()) || SYNTHETIC_ACCOUNT.test(target) || target.includes('#')) return false
    const list = known ?? hooks.listAccounts()
    if (list.some((a) => a.account === target)) return true
    if (office.profiles.profileOf(target)) return true
    if (effectiveRole(target) !== 'user') return true
    if (hooks.isBarred(target) || isShadowbanned(target)) return true
    return false
  }

  function inspect({ actor, url, json }: Asked, id: string): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    let target: string
    try { target = decodeURIComponent(id) } catch { return json({ error: 'Identifiant invalide.' }, 400) }
    if (!accountExists(target)) return json({ error: 'Compte introuvable ou supprime.' }, 404)
    return json({ user: inspectPayload(actor, target, extActiveFor(url)) })
  }

  /** Resolve a display name or handle (e.g. assignee, leaderboard, audio incident, candidate pseudo) to a full dossier without exposing account IDs in privacy-sensitive feeds. */
  function lookup({ url, actor, json }: Asked): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    const raw = (url.searchParams.get('name') ?? '').trim().replace(/^@+/, '').trim()
    if (!raw || raw.length > 120) return json({ error: 'Pseudo requis.' }, 400)
    const scope = (url.searchParams.get('scope') ?? 'any').trim().toLowerCase()
    const low = raw.toLocaleLowerCase()
    const now = Date.now()
    const known = hooks.listAccounts()
    const byAcc = new Map(known.map((a) => [a.account, a]))

    const matchSummary = (acc: string, matchedBy: 'name' | 'history' | 'feedback', matchedHandle?: string) => {
      const k = byAcc.get(acc)
      const prof = office.profiles.profileOf(acc)
      return {
        account: acc,
        name: k?.name || hooks.nameOf(acc) || acc,
        role: effectiveRole(acc),
        banned: hooks.isBarred(acc),
        shadowbanned: isShadowbanned(acc),
        seen: k?.seen || 0,
        createdAt: prof?.created_at || 0,
        recent: isRecentAccount(acc, now, prof),
        matchedBy,
        ...(matchedHandle ? { matchedHandle } : {}),
      }
    }

    const extOn = extActiveFor(url)
    const answerFrom = (accounts: string[], matchedBy: 'name' | 'history' | 'feedback', direct = true, matchedHandle?: string): Response | null => {
      const unique = [...new Set(accounts.filter((a) => accountExists(a, known)))]
      if (!unique.length) return null
      if (direct && unique.length === 1) return json({ user: inspectPayload(actor, unique[0]!, extOn) })
      const matches = unique
        .map((acc) => matchSummary(acc, matchedBy, matchedHandle))
        .sort((a, b) => (b.role !== 'user' ? 1 : 0) - (a.role !== 'user' ? 1 : 0) || b.seen - a.seen)
        .slice(0, 10)
      return json({ matches, ...(direct ? {} : { indirect: true }) })
    }

    // Team-scoped lookup NEVER falls through to regular users (prevents opening an unrelated player when a former teammate left or renamed).
    if (scope === 'team') {
      const teamHit = office.team
        .teamWith('users.view')
        .filter((acc) => (byAcc.get(acc)?.name || hooks.nameOf(acc) || '').trim().toLocaleLowerCase() === low)
      return answerFrom(teamHit, 'name', true) ?? json({ error: 'Membre introuvable dans l’equipe.' }, 404)
    }

    if (accountExists(raw, known)) return json({ user: inspectPayload(actor, raw, extOn) })

    const exactNames = known.filter((a) => a.name.trim().toLocaleLowerCase() === low).map((a) => a.account)
    const nameRes = answerFrom(exactNames, 'name', true)
    if (nameRes) return nameRes

    // Indirect match via handle history: compare in JS so Unicode accented capitals fold accurately, and ALWAYS show the picker so indirect matches are never mistaken for direct hits.
    const histAll = db
      .query('SELECT account, old_handle, new_handle FROM account_handle_history ORDER BY at DESC LIMIT 2000')
      .all() as { account: string; old_handle: string; new_handle: string }[]
    const histAccounts = histAll
      .filter((r) => r.old_handle.trim().toLocaleLowerCase() === low || r.new_handle.trim().toLocaleLowerCase() === low)
      .map((r) => r.account)
    const histRes = answerFrom(histAccounts, 'history', false, raw)
    if (histRes) return histRes

    if (extOn && office.extension?.lookupAccounts) {
      const extKnown = office.extension.lookupAccounts(actor, low).filter((a) => byAcc.has(a))
      const fbRes = answerFrom(extKnown, 'feedback', false, raw)
      if (fbRes) return fbRes
    }

    return json({ error: 'Compte introuvable.' }, 404)
  }

  async function remove({ request, actor, json }: Asked, id: string): Promise<Response> {
    if (!hasPermission(actor, 'users.delete')) return json({ error: 'Permission users.delete requise (Owner uniquement).' }, 403)
    const target = decodeURIComponent(id)
    if (target === actor) return json({ error: 'Impossible de supprimer ton propre compte.' }, 400)
    const targetRole = effectiveRole(target)
    if (targetRole === 'owner') return json({ error: 'Un Owner est protege et ne peut pas etre supprime.' }, 403)
    if (targetRole !== 'user') return json({ error: "Retire d'abord ce membre de l'equipe avant de supprimer son compte." }, 403)
    const b = await readBody(request)
    const confirmName = typeof b.confirmName === 'string' ? b.confirmName.trim() : ''
    const expectedName = (hooks.nameOf(target) || target).trim()
    if (!confirmName || confirmName.toLowerCase() !== expectedName.toLowerCase()) {
      return json({ error: `Confirmation invalide : saisis exactement « ${expectedName} ».` }, 400)
    }
    const deletedName = deleteAccount(actor, target, typeof b.reason === 'string' ? b.reason : '')
    return json({ ok: true, account: target, deletedName })
  }

  return { syncDirectory, list, inspect, lookup, remove }
}
