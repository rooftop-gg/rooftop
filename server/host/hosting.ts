import { version as pkgVersion } from '../../package.json'
import { readPass } from '../../shared/account'
import { number as versionNumber } from '../../shared/notes'
import type { HostingAccount, HostingSnapshot } from '../../shared/protocol'
import { readBoundedJson } from './front/body'
import type { Host } from './types'

const HOSTING_CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: HOSTING_CORS })

const MAX_BODY_BYTES = 16_384
const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/

const parseAccountIdParam = (raw: string): string | null => {
  let decoded = raw
  if (raw.includes('%')) {
    try { decoded = decodeURIComponent(raw) } catch { return null }
  }
  return SAFE_ACCOUNT_ID_RE.test(decoded) ? decoded : null
}

const readObjectBody = async (request: Request): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> => {
  const parsed = await readBoundedJson(request, MAX_BODY_BYTES)
  if (!parsed.ok) return { ok: false, status: parsed.reason === 'too_large' ? 413 : 400, error: parsed.reason }
  if (!parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
    return { ok: false, status: 400, error: 'bad_json' }
  }
  return { ok: true, data: parsed.value as Record<string, unknown> }
}

/**
 * Unified self-hosted VPS owner API (`/api/server/hosting*`), consumed directly inside Server settings
 * across Web, Desktop, iOS, and Android. Strictly disabled (404) on hosted multi-tenant instances
 * (`ROOFTOP_PLACES` set) or hosts running a platform admin extension.
 *
 * Auth uses ONLY explicit `Authorization: Bearer <token>` (never ambient cookies), accepting either:
 *   1. An active WebSocket `upload` token belonging to a verified owner (`member.admin === true`), OR
 *   2. A signed standalone ES256 pass belonging to a verified owner account.
 */
export const openHosting = (host: Host) => {
  const { root, reports, accountService, mailService, authMethodsService, uploadLimitService, media, numbers, accountKey, rootAddress, home } = host

  async function resolveOwner(request: Request, url: URL): Promise<{ ok: true; account: string; memberId: string } | { ok: false; status: 401 | 403; error: string }> {
    const auth = request.headers.get('authorization') ?? ''
    const bearer = /^Bearer\s+(.+)$/i.exec(auth)?.[1]?.trim() ?? ''
    if (!bearer) return { ok: false, status: 401, error: 'unauthorized' }

    // 1. Live WebSocket session upload bearer (standard path for all 4 Rooftop clients).
    // Strictly require a verified account-authenticated session (never a bare linked device key)
    // and verify the session is still alive and unrevoked.
    const sess = root.sessionForUpload(bearer)
    if (sess) {
      const m = root.store.member(sess.memberId)
      if (!m || m.left || m.banned) return { ok: false, status: 401, error: 'unauthorized' }
      if (!m.admin || !m.account) return { ok: false, status: 403, error: 'owner_required' }
      if (!sess.accountAuthed) return { ok: false, status: 401, error: 'unauthorized' }
      if (host.accounts.isSidRevoked(m.account, sess.sid ?? undefined)) return { ok: false, status: 401, error: 'unauthorized' }
      if (accountService && (!sess.sid || !accountService.proof.alive(m.account, sess.sid))) {
        return { ok: false, status: 401, error: 'unauthorized' }
      }
      return { ok: true, account: m.account, memberId: m.id }
    }

    // 2. Direct signed standalone ES256 pass (CLI / scripts / tests).
    const aud = (() => {
      const raw = rootAddress.trim()
      if (!raw) return url.hostname.toLowerCase()
      try { return new URL(raw.includes('://') ? raw : `https://${raw}`).hostname.toLowerCase() } catch { return url.hostname.toLowerCase() }
    })()
    if (accountKey && aud) {
      const claim = await readPass(bearer, accountKey, aud).catch(() => null)
      if (
        claim
        && !claim.agent
        && !host.accounts.isSidRevoked(claim.account, claim.sid)
        && (!accountService || (claim.sid && accountService.proof.alive(claim.account, claim.sid)))
      ) {
        const m = root.store.memberOfAccount(claim.account)
        if (!m || m.left || m.banned || !m.admin) return { ok: false, status: 403, error: 'owner_required' }
        return { ok: true, account: claim.account, memberId: m.id }
      }
    }

    return { ok: false, status: 401, error: 'unauthorized' }
  }

  function listLocalAccounts(): HostingAccount[] {
    const onlineAccounts = new Set(
      root.presence().map((p) => p.account).filter((a): a is string => Boolean(a)),
    )
    const membersByAcc = new Map(
      root.store.members().filter((m) => Boolean(m.account)).map((m) => [m.account!, m]),
    )
    const out: HostingAccount[] = []
    const seen = new Set<string>()

    for (const u of accountService?.listUsers() ?? []) {
      seen.add(u.id)
      const m = membersByAcc.get(u.id)
      out.push({
        id: u.id,
        name: u.name || m?.name || u.email.split('@')[0] || u.id,
        email: u.email,
        createdAt: u.createdAt,
        role: m?.admin ? 'owner' : 'member',
        banned: Boolean(host.accounts.barred(u.id) || m?.banned),
        online: onlineAccounts.has(u.id),
      })
    }

    // Include any place member with an account ID not in accounts.db (e.g. external key mode).
    for (const [acc, m] of membersByAcc) {
      if (seen.has(acc)) continue
      out.push({
        id: acc,
        name: m.name,
        email: '',
        createdAt: m.joined || 0,
        role: m.admin ? 'owner' : 'member',
        banned: Boolean(host.accounts.barred(acc) || m.banned),
        online: onlineAccounts.has(acc),
      })
    }

    out.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'owner' ? -1 : 1
      return b.createdAt - a.createdAt
    })
    return out
  }

  async function buildSnapshot(url: URL): Promise<HostingSnapshot> {
    const liveSnap = numbers.liveSnapshot()
    const rawNodes = await media.nodes?.().catch(() => []) ?? []
    const voiceNodes = rawNodes.map((n) => ({
      id: n.id,
      label: n.label,
      up: Boolean(n.up),
      latencyMs: typeof n.latencyMs === 'number' ? Math.round(n.latencyMs) : null,
      rooms: n.rooms ?? 0,
      participants: n.participants ?? 0,
    }))
    const accounts = listLocalAccounts()
    const serverUrl = rootAddress || `${url.protocol}//${url.host}`
    return {
      version: versionNumber(pkgVersion),
      url: serverUrl,
      upgradeCommand: 'cd ~/rooftop && docker compose pull && docker compose up -d',
      authMethods: authMethodsService.status(),
      smtp: mailService.status(),
      uploadLimit: uploadLimitService.status(),
      health: {
        online: liveSnap.totals.users,
        voice: liveSnap.totals.voice,
        streaming: liveSnap.totals.streaming,
        accounts: accounts.length,
        voiceReady: voiceNodes.length === 0 ? true : voiceNodes.some((n) => n.up),
        voiceNodes,
      },
      accounts,
    }
  }

  async function handle(request: Request, url: URL): Promise<Response | null> {
    const path = url.pathname
    if (path !== '/api/server/hosting' && !path.startsWith('/api/server/hosting/')) return null
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HOSTING_CORS })

    const auth = await resolveOwner(request, url)
    if (!auth.ok) return json({ error: auth.error }, auth.status)

    const actorName = root.store.member(auth.memberId)?.name || auth.account
    const logHost = (action: string, detail?: string, target?: string, targetName?: string, reason?: string): void => {
      root.store.addModLog('', {
        actor: auth.memberId,
        actorName,
        ...(target ? { target } : {}),
        ...(targetName ? { targetName } : {}),
        action,
        ...(detail ? { detail } : {}),
        ...(reason ? { reason } : {}),
      })
    }

    // GET /api/server/hosting — unified VPS snapshot (auth methods, SMTP, local accounts, health)
    if (path === '/api/server/hosting' && request.method === 'GET') {
      return json(await buildSnapshot(url))
    }

    // POST /api/server/hosting/auth-methods — update local login methods live
    if (path === '/api/server/hosting/auth-methods' && request.method === 'POST') {
      const body = await readObjectBody(request)
      if (!body.ok) return json({ error: body.error }, body.status)
      const res = authMethodsService.save(body.data)
      if (!res.ok) return json({ ok: false, error: res.error }, 400)
      const summary = [
        res.status.emailCode ? 'code' : '',
        res.status.emailPassword ? 'password' : '',
        res.status.passkey ? 'passkey' : '',
      ].filter(Boolean).join(',')
      logHost('hosting_auth', summary)
      return json({ ok: true, authMethods: res.status })
    }

    // POST /api/server/hosting/upload-limit — update per-file max upload size live (1 to 10240 MiB)
    if (path === '/api/server/hosting/upload-limit' && request.method === 'POST') {
      const body = await readObjectBody(request)
      if (!body.ok) return json({ error: body.error }, body.status)
      const res = uploadLimitService.save({ maxMb: body.data.maxMb })
      if (!res.ok) return json({ ok: false, error: res.error }, 400)
      logHost('hosting_upload_limit', `${res.status.maxMb} MiB`)
      return json({ ok: true, uploadLimit: res.status })
    }

    // POST /api/server/hosting/smtp — save SMTP configuration live
    if (path === '/api/server/hosting/smtp' && request.method === 'POST') {
      const body = await readObjectBody(request)
      if (!body.ok) return json({ error: body.error }, body.status)
      const res = mailService.save(body.data)
      if (!res.ok) return json({ ok: false, error: res.error }, 400)
      logHost('hosting_smtp', `${res.status.host}:${res.status.port}`)
      return json({ ok: true, smtp: res.status })
    }

    // DELETE /api/server/hosting/smtp — clear stored SMTP configuration
    if (path === '/api/server/hosting/smtp' && request.method === 'DELETE') {
      const status = mailService.clear()
      logHost('hosting_smtp', 'cleared')
      return json({ ok: true, smtp: status })
    }

    // POST /api/server/hosting/smtp/test — send a live SMTP verification email
    if (path === '/api/server/hosting/smtp/test' && request.method === 'POST') {
      const body = await readObjectBody(request)
      if (!body.ok) return json({ error: body.error }, body.status)
      const res = await mailService.test(body.data)
      if (!res.ok) {
        const badInput = res.error === 'invalid_to' || res.error === 'invalid_host' || res.error === 'invalid_port' || res.error === 'invalid_from' || res.error === 'not_configured'
        if (!badInput) {
          console.warn('[hosting] smtp test delivery failed:', res.error)
          return json({ ok: false, error: 'smtp_test_failed' }, 502)
        }
        return json({ ok: false, error: res.error }, 400)
      }
      return json(res)
    }

    // POST /api/server/hosting/accounts/:id/ban — ban or unban a local account
    const banMatch = /^\/api\/server\/hosting\/accounts\/([^/]+)\/ban$/.exec(path)
    if (banMatch && request.method === 'POST') {
      const targetId = parseAccountIdParam(banMatch[1]!)
      if (!targetId) return json({ error: 'bad_id' }, 400)
      if (targetId === auth.account) return json({ error: 'self_action' }, 400)
      const targetMember = root.store.memberOfAccount(targetId)
      if (targetMember?.admin) return json({ error: 'protected_owner' }, 403)
      if (!targetMember && !accountService?.hasUser(targetId)) return json({ error: 'not_found' }, 404)

      const body = await readObjectBody(request)
      if (!body.ok) return json({ error: body.error }, body.status)
      if (typeof body.data.on !== 'boolean') return json({ error: 'bad_json' }, 400)
      const on = body.data.on === true
      const reason = typeof body.data.reason === 'string' ? body.data.reason.trim().slice(0, 200) : ''

      if (on) {
        reports.bar(targetId, 0)
        accountService?.revokeAllSessions(targetId)
        if (targetMember) root.ban(targetMember.id)
        root.putOutAccount(targetId)
        home?.putOut(targetId)
        logHost('ban', 'local_account', targetMember?.id ?? targetId, targetMember?.name ?? targetId, reason || undefined)
      } else {
        reports.lift(targetId)
        if (targetMember) root.unban(targetMember.id)
        root.unbanAccount(targetId)
        logHost('unban', 'local_account', targetMember?.id ?? targetId, targetMember?.name ?? targetId)
      }
      return json({ ok: true, id: targetId, banned: on })
    }

    // DELETE /api/server/hosting/accounts/:id — permanently remove a local account from this VPS
    const delMatch = /^\/api\/server\/hosting\/accounts\/([^/]+)$/.exec(path)
    if (delMatch && request.method === 'DELETE') {
      const targetId = parseAccountIdParam(delMatch[1]!)
      if (!targetId) return json({ error: 'bad_id' }, 400)
      if (targetId === auth.account) return json({ error: 'self_action' }, 400)
      const targetMember = root.store.memberOfAccount(targetId)
      if (targetMember?.admin) return json({ error: 'protected_owner' }, 403)

      const existedInAccounts = accountService?.deleteUser(targetId) ?? false
      const existedInPlace = Boolean(targetMember)
      if (!existedInAccounts && !existedInPlace) return json({ error: 'not_found' }, 404)

      reports.bar(targetId, 0)
      root.purgeAccountKeepMessages(targetId)
      home?.purgeAccountKeepNotes(targetId)
      logHost('remove', 'local_account', targetMember?.id ?? targetId, targetMember?.name ?? targetId)
      return json({ ok: true, id: targetId, deleted: true })
    }

    return json({ error: 'not_found' }, 404)
  }

  return { handle }
}
