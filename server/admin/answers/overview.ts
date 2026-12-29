import { RECENT_ACCOUNT_MS } from '../keys'
import { ALL_PERMISSIONS, ROLE_DEFAULTS } from '../rights'
import type { Office } from '../types'
import { readBody, type Asked } from './http'

/** The top of the instance admin page, its live health, and server settings. */
export const overviewAnswers = (office: Office, extActiveFor: (url: URL) => boolean = () => Boolean(office.extension)) => {
  const { db, hooks, shadowMap, isolatedSet } = office
  const { effectivePermissions, effectiveRole, hasPermission } = office.team
  const { getAutoGuard, getAutoShield, isShadowbanned, setAutoGuard, setAutoShield } = office.sanctions

  function overview({ actor, url, json }: Asked): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    const all = hooks.listAccounts()
    const banned = all.filter((a) => hooks.isBarred(a.account)).length
    const staff = all.filter((a) => effectiveRole(a.account) !== 'user').length
    const activeShadows = [...shadowMap.keys()].filter((acc) => isShadowbanned(acc)).length
    const recentCutoff = Date.now() - RECENT_ACCOUNT_MS
    const recentRow = db.query('SELECT COUNT(*) AS n FROM account_profiles WHERE created_at >= ?').get(recentCutoff) as { n: number } | null
    const extExtra = extActiveFor(url) ? (office.extension?.overviewExtra?.(actor) ?? {}) : {}
    return json({
      studio: false,
      standalone: Boolean(hooks.standalone),
      version: hooks.version || '',
      ...extExtra,
      actor: {
        account: actor,
        name: hooks.nameOf(actor) || actor,
        role: effectiveRole(actor),
        permissions: [...effectivePermissions(actor)],
      },
      roles: ROLE_DEFAULTS,
      allPermissions: ALL_PERMISSIONS,
      places: hooks.listPlaces?.() ?? [],
      settings: {
        autoShadowbanAlts: getAutoShield(),
        autoGuard: getAutoGuard(),
      },
      stats: {
        totalUsers: all.length,
        pendingSignups: hooks.pendingSignups?.() ?? 0,
        shadowbanned: activeShadows,
        banned,
        isolations: isolatedSet.size,
        staff,
        recent: recentRow?.n ?? 0,
        openReports: hooks.listReports?.(false).length ?? 0,
      },
    })
  }

  async function dashboard({ actor, url, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    return json(await office.dashboard(actor, extActiveFor(url)))
  }

  async function live({ actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    const nodes = await hooks.voiceNodes?.().catch(() => []) ?? []
    return json({ live: hooks.live?.() ?? null, nodes })
  }

  async function nodes({ actor, json, url }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    const force = url.searchParams.get('force') === '1'
    if (hooks.nodes) return json(await hooks.nodes(force))
    const voice = await hooks.voiceNodes?.().catch(() => []) ?? []
    const mediaUp = voice.filter((n) => n.up).length
    return json({
      at: Date.now(),
      totals: {
        nodesTotal: voice.length,
        nodesUp: mediaUp,
        nodesDown: voice.length - mediaUp,
        hostsTotal: 0,
        hostsUp: 0,
        mediaTotal: voice.length,
        mediaUp,
        users: hooks.live?.()?.totals.users ?? 0,
        voice: hooks.live?.()?.totals.voice ?? 0,
        streaming: hooks.live?.()?.totals.streaming ?? 0,
        rooms: voice.reduce((acc, n) => acc + (n.up ? n.rooms : 0), 0),
        participants: voice.reduce((acc, n) => acc + (n.up ? n.participants : 0), 0),
        publishers: voice.reduce((acc, n) => acc + (n.up ? (n.publishers ?? 0) : 0), 0),
      },
      hosts: [],
      media: voice.map((m) => ({ ...m, publishers: m.publishers ?? 0, history: [] })),
    })
  }

  function audio({ actor, json }: Asked): Response {
    if (!hasPermission(actor, 'users.view')) return json({ error: 'Permission refusee.' }, 403)
    const payload = hooks.audioMetrics?.() ?? null
    if (!payload) return json({ error: 'Audio metrics indisponibles.' }, 503)
    return json(payload)
  }

  async function settings({ request, actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    const b = await readBody(request)
    if (typeof b.autoShadowbanAlts === 'boolean') setAutoShield(actor, b.autoShadowbanAlts)
    if (typeof b.autoGuard === 'boolean') setAutoGuard(actor, b.autoGuard)
    return json({
      ok: true,
      autoShadowbanAlts: getAutoShield(),
      autoGuard: getAutoGuard(),
    })
  }

  function smtpStatus({ actor, json }: Asked): Response {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.smtp) return json({ error: 'SMTP indisponible.' }, 503)
    return json({ smtp: hooks.smtp.status() })
  }

  async function smtpSave({ request, actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.smtp) return json({ error: 'SMTP indisponible.' }, 503)
    const b = await readBody(request)
    const res = hooks.smtp.save(b)
    if (!res.ok) return json({ ok: false, error: res.error }, 400)
    office.audit.recordAudit(actor, 'smtp.update', null, `${res.status.host}:${res.status.port} (${res.status.from})`)
    return json({ ok: true, smtp: res.status })
  }

  function smtpClear({ actor, json }: Asked): Response {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.smtp) return json({ error: 'SMTP indisponible.' }, 503)
    const status = hooks.smtp.clear()
    office.audit.recordAudit(actor, 'smtp.clear', null, 'reset')
    return json({ ok: true, smtp: status })
  }

  async function smtpTest({ request, actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.smtp) return json({ error: 'SMTP indisponible.' }, 503)
    const b = await readBody(request)
    const res = await hooks.smtp.test(b)
    const to = typeof b.to === 'string' ? b.to.trim().slice(0, 120) : ''
    office.audit.recordAudit(actor, 'smtp.test', null, res.ok ? `ok -> ${res.to}` : `failed (${res.error.slice(0, 80)})${to ? ` -> ${to}` : ''}`)
    if (!res.ok) {
      const badInput = res.error === 'invalid_to' || res.error === 'invalid_host' || res.error === 'invalid_port' || res.error === 'invalid_from' || res.error === 'not_configured'
      return json({ ok: false, error: res.error }, badInput ? 400 : 502)
    }
    return json(res)
  }

  function authMethodsStatus({ actor, json }: Asked): Response {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.authMethods) return json({ error: 'Méthodes de connexion indisponibles.' }, 503)
    return json({ authMethods: hooks.authMethods.status() })
  }

  async function authMethodsSave({ request, actor, json }: Asked): Promise<Response> {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.authMethods) return json({ error: 'Méthodes de connexion indisponibles.' }, 503)
    const b = await readBody(request)
    const res = hooks.authMethods.save(b)
    if (!res.ok) return json({ ok: false, error: res.error }, 400)
    const active = [
      res.status.emailCode ? 'code' : '',
      res.status.emailPassword ? 'password' : '',
      res.status.passkey ? 'passkey' : '',
    ].filter(Boolean).join(',')
    office.audit.recordAudit(actor, 'auth_methods.update', null, active)
    return json({ ok: true, authMethods: res.status })
  }

  function authMethodsClear({ actor, json }: Asked): Response {
    if (!hasPermission(actor, 'roles.manage')) return json({ error: 'Permission roles.manage requise.' }, 403)
    if (!hooks.authMethods) return json({ error: 'Méthodes de connexion indisponibles.' }, 503)
    const status = hooks.authMethods.clear()
    office.audit.recordAudit(actor, 'auth_methods.clear', null, 'reset')
    return json({ ok: true, authMethods: status })
  }

  return { overview, dashboard, live, nodes, audio, settings, smtpStatus, smtpSave, smtpClear, smtpTest, authMethodsStatus, authMethodsSave, authMethodsClear }
}
