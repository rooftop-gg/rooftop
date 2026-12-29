import { readPass } from '../../../shared/account'
import { isAdminSpaPath, isRootAdminSpaPath } from '../../../shared/routes'
import { trustedForwardedProto } from '../../place/request'
import { isGrave } from '../door'
import type { Office } from '../types'
import { renderAuthenticatedAdminHtml, renderDoorHtml } from '../ui/bundle'
import { auditAnswers } from './audit'
import { corsHeadersFor, rawJson, readBody, sameOrigin, SEC_HEADERS, type Asked } from './http'
import { overviewAnswers } from './overview'
import { reportAnswers } from './reports'
import { roleAnswers } from './roles'
import { sanctionAnswers } from './sanctions'
import { userAnswers } from './users'

const ADMIN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

const PUBLIC_ADMIN_ASSETS: Record<string, { file: string; key: 'doorCss' | 'doorJs' | 'favicon'; contentType: string }> = {
  '/admin/door.css': { file: '/admin/door.css', key: 'doorCss', contentType: 'text/css; charset=utf-8' },
  '/admin/door.js': { file: '/admin/door.js', key: 'doorJs', contentType: 'text/javascript; charset=utf-8' },
  '/admin/favicon.svg': { file: '/admin/favicon.svg', key: 'favicon', contentType: 'image/svg+xml; charset=utf-8' },
}

const PRIVATE_ADMIN_ASSETS: Record<string, { file: string; key: 'css' | 'js'; contentType: string }> = {
  '/admin/admin.css': { file: '/admin/admin.css', key: 'css', contentType: 'text/css; charset=utf-8' },
  '/admin/admin.js': { file: '/admin/admin.js', key: 'js', contentType: 'text/javascript; charset=utf-8' },
}

/** What an agent did, as the log names it: `card.claim` on t_1234. */
const agentDid = (method: string, path: string): [action: string, on: string | null] => {
  const [kind = '', id = '', what = ''] = path.slice('/api/admin/'.length).split('/')
  const verb = what || (method === 'DELETE' ? 'delete' : id ? 'update' : 'add')
  let on = id
  try { on = decodeURIComponent(id) } catch { /* written as it came */ }
  return [`${kind.replace(/s$/, '')}.${verb}`.slice(0, 60), on.slice(0, 80) || null]
}

/** A request for the back office: its auth-gated page, or one of the things the page asks. Null when it is for someone else. */
export const openAnswer = (office: Office) => {
  const { hooks } = office
  const extHost = (hooks.extensionHost ?? '').trim().toLowerCase()
  const onExtHost = (url: URL): boolean => Boolean(extHost && url.hostname.toLowerCase() === extHost)
  const extActiveFor = (url: URL): boolean => Boolean(office.extension && (!extHost || onExtHost(url)))

  const { effectiveRole, hasPermission } = office.team
  const { recordProfile } = office.profiles
  const { authenticate, open, pageOf, recent, renew } = office.door
  const { audio, authMethodsClear, authMethodsSave, authMethodsStatus, dashboard, overview, settings, smtpClear, smtpSave, smtpStatus, smtpTest, live, nodes } = overviewAnswers(office, extActiveFor)
  const { decideReport, listReports } = reportAnswers(office)
  const { inspect, list, lookup, remove, syncDirectory } = userAnswers(office, extActiveFor)
  const { ban, isolate, isolations, shadowban } = sanctionAnswers(office)
  const { placeRole, role } = roleAnswers(office)
  const { audit, dropAll, dropEntry } = auditAnswers(office)

  /** What the open pages must read again once this was done. */
  function tell(path: string): void {
    const extTopic = office.extension?.streamTopicFor?.(path)
    if (extTopic) { office.stream.changed(extTopic); return }
    if (/^\/api\/admin\/users(?:\/|$)/.test(path)) office.stream.changed('work')
  }

  /** The line kept open with a page. */
  function stream({ request, actor, json }: Asked): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission users.view requise.' }, 403)
    return office.stream.watch(request, actor) ?? json({ error: 'Trop de pages ouvertes.' }, 503)
  }

  /** The page gives its account's pass, and is given a cookie. */
  async function session(request: Request, url: URL, json: typeof rawJson): Promise<Response> {
    if (!sameOrigin(request, url, hooks.allowedOrigins)) return json({ error: 'Origine non autorisee.' }, 403)
    const b = await readBody(request)
    const pass = typeof b.pass === 'string' ? b.pass.trim() : ''
    const aud = hooks.address || url.hostname
    if (!pass || !hooks.accountKey || !aud) return json({ error: 'Pass invalide.' }, 401)
    const claim = await readPass(pass, hooks.accountKey, aud).catch(() => null)
    if (!claim || claim.agent || hooks.isSidRevoked?.(claim.account, claim.sid)) return json({ error: 'Pass invalide ou expire.' }, 401)
    if (claim.email || claim.createdAt) recordProfile(claim.account, { email: claim.email, createdAt: claim.createdAt })
    if (!hasPermission(claim.account, 'users.view')) return json({ error: 'Acces admin refuse.' }, 403)
    if (hooks.proof && !claim.sid) return json({ error: 'Pass invalide ou expire.' }, 401)
    const sid = claim.sid ?? ''
    const proved = provedNow(claim.account, sid, b.passkey)
    if (hooks.proof && !proved) return toProve(claim.account, url, json)
    const tok = open(claim.account, sid, proved)
    const isHttps = url.protocol === 'https:' || trustedForwardedProto(request) === 'https'
    return json(
      { ok: true, account: claim.account, role: effectiveRole(claim.account) },
      200,
      { 'set-cookie': `rt_admin=${tok}; Path=/; HttpOnly; ${isHttps ? 'Secure; ' : ''}SameSite=Lax; Max-Age=${12 * 3600}` },
    )
  }

  /** When the session was proved: by the passkey given now, or by the code read in the mail minutes ago. */
  function provedNow(account: string, sid: string, passkey: unknown): number | null {
    if (!hooks.proof) return null
    if (passkey && typeof passkey === 'object') return hooks.proof.check(account, sid, passkey as Record<string, unknown>) ? Date.now() : null
    return hooks.proof.provedAt(account, sid)
  }
  const toProve = (account: string, url: URL, json: typeof rawJson): Response =>
    json({ error: 'Confirme que c’est bien toi.', prove: hooks.proof?.ask(account, url.origin) }, 403)

  /** Proves again who holds an open page, before what cannot be undone. */
  async function proveAgain({ request, url, actor, json }: Asked): Promise<Response> {
    const page = pageOf(request)
    const proved = page ? provedNow(actor, page.sid, (await readBody(request)).passkey) : null
    if (!proved) return toProve(actor, url, json)
    renew(request, proved)
    return json({ ok: true })
  }

  async function loadBundle() {
    const { buildAdminBundle } = await import('../ui/bundle')
    return buildAdminBundle()
  }

  async function serveDoorHtml(method: string, url: URL): Promise<Response> {
    const headers: Record<string, string> = {
      ...SEC_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': ADMIN_CSP,
      vary: 'Cookie',
      ...(onExtHost(url) ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
    }
    const extUi = extActiveFor(url) ? office.extension?.ui : undefined
    if (!extUi?.brandLabel && !extUi?.title) {
      const prebuilt = await hooks.serveAdminAsset?.('/admin/door.html')
      if (prebuilt) return new Response(method === 'HEAD' ? null : prebuilt.body, { status: 200, headers })
    }
    const bundle = await loadBundle()
    const html = extUi?.brandLabel || extUi?.title ? renderDoorHtml(bundle, extUi) : bundle.doorHtml
    return new Response(method === 'HEAD' ? null : html, { status: 200, headers })
  }

  async function serveAppHtml(method: string, url: URL): Promise<Response> {
    const dedicated = onExtHost(url)
    const headers: Record<string, string> = {
      ...SEC_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': ADMIN_CSP,
      vary: 'Cookie',
      ...(dedicated ? { 'x-robots-tag': 'noindex, nofollow' } : {}),
    }
    const extUi = extActiveFor(url) ? office.extension?.ui : undefined
    const adminBase = dedicated ? '' : '/admin'
    if (!extUi && adminBase === '/admin') {
      const prebuilt = await hooks.serveAdminAsset?.('/admin/app.html')
      if (prebuilt) return new Response(method === 'HEAD' ? null : prebuilt.body, { status: 200, headers })
    }
    const bundle = await loadBundle()
    const html = renderAuthenticatedAdminHtml(bundle, extUi, { adminBase })
    return new Response(method === 'HEAD' ? null : html, { status: 200, headers })
  }

  /** Auth-gated /admin documents and assets: unauthenticated visitors see ONLY the minimal sign-in door. */
  async function adminPageOrAsset(request: Request, path: string, url: URL, method: string): Promise<Response | null> {
    const extOn = extActiveFor(url)
    const dedicated = onExtHost(url)

    // 1. Public assets needed strictly by the Sign-In door (CSS, JS, favicon, door-only translations).
    const pub = PUBLIC_ADMIN_ASSETS[path]
    if (pub) {
      const headers: Record<string, string> = {
        ...SEC_HEADERS,
        'content-type': pub.contentType,
        'cache-control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache',
      }
      const prebuilt = await hooks.serveAdminAsset?.(pub.file)
      if (prebuilt) return new Response(method === 'HEAD' ? null : prebuilt.body, { status: 200, headers })
      const bundle = await loadBundle()
      return new Response(method === 'HEAD' ? null : bundle[pub.key], { status: 200, headers })
    }

    const doorLangMatch = /^\/admin\/door-lang\/(es|es-419|pt|pt-PT|de|ja|zh-CN|zh-TW|ar)\.json$/.exec(path)
    if (doorLangMatch) {
      const code = doorLangMatch[1]!
      const headers: Record<string, string> = {
        ...SEC_HEADERS,
        'content-type': 'application/json; charset=utf-8',
        'cache-control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache',
      }
      const prebuilt = await hooks.serveAdminAsset?.(path)
      if (prebuilt) return new Response(method === 'HEAD' ? null : prebuilt.body, { status: 200, headers })
      const bundle = await loadBundle()
      const jsonText = bundle.doorLangs[code as keyof typeof bundle.doorLangs]
      return jsonText ? new Response(method === 'HEAD' ? null : jsonText, { status: 200, headers }) : null
    }

    // Resolve admin session before serving any admin page shell, admin JS/CSS, or extension assets.
    const caller = await authenticate(request, path)
    const actor = caller && !('scope' in caller) ? caller.account : null
    const allowed = Boolean(actor && hasPermission(actor, 'users.view'))

    // 2. HTML page routes (/admin, /admin/*, or root /* on a dedicated extension host) -> door when unauth, full app shell when verified.
    if (
      path === '/admin'
      || path === '/admin/'
      || path === '/admin/index.html'
      || isAdminSpaPath(path)
      || (dedicated && isRootAdminSpaPath(path))
    ) {
      return allowed ? serveAppHtml(method, url) : serveDoorHtml(method, url)
    }

    // 3. Authenticated-only assets: return 401/403 before touching bundle or extension code.
    const denyAsset = () => new Response(actor ? 'Forbidden' : 'Unauthorized', { status: actor ? 403 : 401, headers: { ...SEC_HEADERS, 'cache-control': 'no-store' } })
    const privCache = url.searchParams.has('v') ? 'private, max-age=3600' : 'private, no-store'

    const priv = PRIVATE_ADMIN_ASSETS[path]
    if (priv) {
      if (!allowed) return denyAsset()
      const headers: Record<string, string> = { ...SEC_HEADERS, 'content-type': priv.contentType, 'cache-control': privCache, vary: 'Cookie' }
      const prebuilt = await hooks.serveAdminAsset?.(priv.file)
      if (prebuilt) return new Response(method === 'HEAD' ? null : prebuilt.body, { status: 200, headers })
      const bundle = await loadBundle()
      return new Response(method === 'HEAD' ? null : bundle[priv.key], { status: 200, headers })
    }

    const langMatch = /^\/admin\/lang\/(es|es-419|pt|pt-PT|de|ja|zh-CN|zh-TW|ar)\.json$/.exec(path)
    if (langMatch) {
      if (!allowed) return denyAsset()
      const code = langMatch[1]!
      const headers: Record<string, string> = { ...SEC_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': privCache, vary: 'Cookie' }
      const extLang = extOn ? office.extension?.ui?.langs?.[code] : undefined
      if (!extLang) {
        const prebuilt = await hooks.serveAdminAsset?.(path)
        if (prebuilt) return new Response(method === 'HEAD' ? null : prebuilt.body, { status: 200, headers })
      }
      const bundle = await loadBundle()
      const baseJson = bundle.langs[code as keyof typeof bundle.langs]
      if (!baseJson) return null
      const merged = extLang ? JSON.stringify({ ...JSON.parse(baseJson), ...extLang }) : baseJson
      return new Response(method === 'HEAD' ? null : merged, { status: 200, headers })
    }

    if (path === '/admin/ext.css' && extOn && office.extension?.ui?.css) {
      if (!allowed) return denyAsset()
      const headers: Record<string, string> = { ...SEC_HEADERS, 'content-type': 'text/css; charset=utf-8', 'cache-control': privCache, vary: 'Cookie' }
      return new Response(method === 'HEAD' ? null : office.extension.ui.css, { status: 200, headers })
    }

    if (path === '/admin/ext.js' && extOn && office.extension?.ui?.js) {
      if (!allowed) return denyAsset()
      const headers: Record<string, string> = { ...SEC_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': privCache, vary: 'Cookie' }
      return new Response(method === 'HEAD' ? null : office.extension.ui.js, { status: 200, headers })
    }

    return null
  }

  /** Session/bootstrap probe for the /admin door and app (enforces RBAC without leaking data). */
  function me(actor: string | null, url: URL, json: typeof rawJson): Response {
    const extOn = extActiveFor(url)
    const dedicated = onExtHost(url)
    const extUi = extOn ? office.extension?.ui : undefined
    const aud = hooks.address || url.hostname || 'localhost'
    const appHref = dedicated && hooks.appOrigin ? `${hooks.appOrigin.replace(/\/$/, '')}/app/` : (hooks.appHref || '/')
    const directLogin = Boolean(dedicated && hooks.proof)
    const rpId = directLogin ? (hooks.site || url.hostname).toLowerCase() : undefined
    const hostMeta = {
      ...(extUi?.brandLabel ? { brandLabel: extUi.brandLabel } : {}),
      ...(extUi?.title ? { title: extUi.title } : {}),
      ...(dedicated ? { adminBase: '' } : {}),
      ...(directLogin ? { directLogin: true, rpId } : {}),
    }
    if (!actor) return json({ status: 'signed_out', aud, appHref, ...hostMeta }, 200)
    if (!hasPermission(actor, 'users.view')) {
      return json({ status: 'forbidden', name: hooks.nameOf(actor) || actor, aud, appHref, ...hostMeta }, 403)
    }
    const extExtra = extOn ? (office.extension?.meExtra?.(actor) ?? {}) : {}
    return json({
      status: 'signed_in',
      aud,
      studio: false,
      ...extExtra,
      appHref,
      ...hostMeta,
      actor: {
        account: actor,
        name: hooks.nameOf(actor) || actor,
        role: effectiveRole(actor),
        permissions: [...office.team.effectivePermissions(actor)],
      },
    }, 200)
  }

  async function avatar(request: Request, actor: string, id: string): Promise<Response> {
    if (!hasPermission(actor, 'users.view')) return new Response('Forbidden', { status: 403, headers: SEC_HEADERS })
    const served = await hooks.serveAvatar?.(id, request)
    return served ?? new Response('Not found', { status: 404, headers: SEC_HEADERS })
  }

  /** The face of an account, of someone of the team by their pseudo, or of a GitHub account. */
  async function picture(request: Request, actor: string, asked: string, name: string): Promise<Response> {
    if (!hasPermission(actor, 'users.view')) return new Response('Forbidden', { status: 403, headers: SEC_HEADERS })
    const [, kind, raw = ''] = /^(account|team|github)(?:\/([^/]+))?$/.exec(asked) ?? []
    let id: string
    try { id = decodeURIComponent(raw) } catch { id = '' }
    if (kind === 'team' && name) return office.faces.teamFace(name, request)
    if (kind === 'account' && id) return office.faces.face(id, name, request)
    if (kind === 'github' && id) return office.faces.githubFace(id)
    return new Response('Not found', { status: 404, headers: SEC_HEADERS })
  }

  /** Which handler a request is for: null when none. */
  function asks(asked: Asked, path: string, caller: { account: string; agent?: string }): Promise<Response | null> | Response | null {
    const { method } = asked.request
    if (path === '/api/admin/sync-directory' && method === 'POST') return syncDirectory(asked)
    if (path === '/api/admin/overview' && method === 'GET') return overview(asked)
    if (path === '/api/admin/dashboard' && method === 'GET') return dashboard(asked)
    if (path === '/api/admin/stream' && method === 'GET') return stream(asked)
    if (path === '/api/admin/live' && method === 'GET') return live(asked)
    if (path === '/api/admin/nodes' && method === 'GET') return nodes(asked)
    if (path === '/api/admin/audio' && method === 'GET') return audio(asked)
    if (path === '/api/admin/settings' && method === 'POST') return settings(asked)
    if (path === '/api/admin/smtp' && method === 'GET') return smtpStatus(asked)
    if (path === '/api/admin/smtp' && method === 'POST') return smtpSave(asked)
    if (path === '/api/admin/smtp' && method === 'DELETE') return smtpClear(asked)
    if (path === '/api/admin/smtp/test' && method === 'POST') return smtpTest(asked)
    if (path === '/api/admin/auth-methods' && method === 'GET') return authMethodsStatus(asked)
    if (path === '/api/admin/auth-methods' && method === 'POST') return authMethodsSave(asked)
    if (path === '/api/admin/auth-methods' && method === 'DELETE') return authMethodsClear(asked)
    if (path === '/api/admin/users' && method === 'GET') return list(asked)
    if (path === '/api/admin/users/lookup' && method === 'GET') return lookup(asked)
    const [, id, what] = /^\/api\/admin\/users\/([^/]+)(?:\/(shadowban|ban|role|place-role))?$/.exec(path) ?? []
    if (id && !what && method === 'GET') return inspect(asked, id)
    if (id && !what && method === 'DELETE') return remove(asked, id)
    if (id && what === 'shadowban' && method === 'POST') return shadowban(asked, id)
    if (id && what === 'ban' && method === 'POST') return ban(asked, id)
    if (id && what === 'role' && method === 'POST') return role(asked, id)
    if (id && what === 'place-role' && method === 'POST') return placeRole(asked, id)
    if (path === '/api/admin/isolations' && method === 'GET') return isolations(asked)
    if (path === '/api/admin/isolations' && (method === 'POST' || method === 'DELETE')) return isolate(asked)
    if (path === '/api/admin/audit' && method === 'GET') return audit(asked)
    const entry = /^\/api\/admin\/audit\/(\d+)$/.exec(path)?.[1]
    if (entry && method === 'DELETE') return dropEntry(asked, entry)
    if (path === '/api/admin/audit' && method === 'DELETE') return dropAll(asked)
    if (path === '/api/admin/reports' && method === 'GET') return listReports(asked)
    const reportId = /^\/api\/admin\/reports\/(\d+)\/decide$/.exec(path)?.[1]
    if (reportId && method === 'POST') return decideReport(asked, reportId)
    if (extActiveFor(asked.url) || Boolean(caller.agent)) {
      return office.extension?.route?.(asked, path, caller) ?? null
    }
    return null
  }

  return async (request: Request, url: URL): Promise<Response | null> => {
    const path = url.pathname
    const dedicatedRootSpa = onExtHost(url) && isRootAdminSpaPath(path) && (request.method === 'GET' || request.method === 'HEAD')
    if (!dedicatedRootSpa && path !== '/admin' && !path.startsWith('/admin/') && !path.startsWith('/api/admin/')) return null

    if (dedicatedRootSpa || ((path === '/admin' || path.startsWith('/admin/')) && (request.method === 'GET' || request.method === 'HEAD'))) {
      return (await adminPageOrAsset(request, path, url, request.method)) ?? new Response('Not found', { status: 404, headers: SEC_HEADERS })
    }

    const apiCors = path.startsWith('/api/admin/') ? corsHeadersFor(request, url, hooks.allowedOrigins) : {}
    const json = (data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response =>
      rawJson(data, status, { ...apiCors, ...extraHeaders })

    if (request.method === 'OPTIONS' && path.startsWith('/api/admin/')) {
      if (!sameOrigin(request, url, hooks.allowedOrigins)) return new Response(null, { status: 403, headers: SEC_HEADERS })
      return new Response(null, { status: 204, headers: { ...SEC_HEADERS, ...apiCors } })
    }

    if (path === '/api/admin/session' && request.method === 'POST') return session(request, url, json)

    if (office.extension?.publicRoute) {
      const pubRes = await office.extension.publicRoute(request, url, json)
      if (pubRes) return pubRes
    }

    const caller = await authenticate(request, path)
    if (caller && 'scope' in caller) return json({ error: 'scope_required', scope: caller.scope }, 403)
    const actor = caller?.account ?? null

    if (path === '/api/admin/me' && (request.method === 'GET' || request.method === 'HEAD')) return me(actor, url, json)

    if (extActiveFor(url) && office.extension?.rawRoute) {
      const rawRes = await office.extension.rawRoute(request, url, actor, path, () => serveDoorHtml('GET', url))
      if (rawRes) return rawRes
    }

    if (!actor) return json({ error: 'Authentification requise.' }, 401)
    const ava = /^\/api\/admin\/avatar\/([a-f0-9]{32})$/.exec(path)?.[1]
    if (ava && (request.method === 'GET' || request.method === 'HEAD')) return avatar(request, actor, ava)
    if (path.startsWith('/api/admin/face/') && request.method === 'GET') return picture(request, actor, path.slice('/api/admin/face/'.length), url.searchParams.get('name') ?? '')
    if ((request.method === 'POST' || request.method === 'DELETE' || request.method === 'PUT') && !sameOrigin(request, url, hooks.allowedOrigins)) {
      return json({ error: 'Origine non autorisee.' }, 403)
    }
    const asked = { request, url, actor, json }
    if (path === '/api/admin/proof' && request.method === 'POST') return hooks.proof ? proveAgain(asked) : json({ ok: true })
    if (!caller?.agent && isGrave(request.method, path, office.extension?.isGrave) && !recent(pageOf(request))) return toProve(actor, url, json)
    const work = async (): Promise<Response | null> => asks(asked, path, caller!)
    const did = request.method !== 'GET' && request.method !== 'HEAD' && path !== '/api/admin/feedbacks/purge'
    const answer = caller?.agent && did ? await office.audit.asAgent(caller.agent, actor, ...agentDid(request.method, path), work) : await work()
    if (answer?.ok && request.method !== 'GET' && request.method !== 'HEAD') tell(path)
    return answer ?? json({ error: 'Route admin introuvable.' }, 404)
  }
}
