import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AdminExtensionFactory } from './extension'
import { start } from '../host/start'

const DOMAIN = 'example.test'
const FRONT = `new.${DOMAIN}`
const EXT_HOST = `ops.${DOMAIN}`

const cleanup: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
})

const testExtension: AdminExtensionFactory = () => ({
  publicRoute: (request, url, json) => {
    if (url.pathname === '/api/admin/webhook-ping' && request.method === 'POST') return json({ ok: true, kind: 'machine' })
    return null
  },
  route: ({ json }, path) => {
    if (path === '/api/admin/hq-only') return json({ ok: true, surface: 'ext' })
    return null
  },
  agentRouteAllowed: (path) => path === '/api/admin/hq-only',
  meExtra: () => ({ studio: true }),
  overviewExtra: () => ({ studio: true, customCount: 42 }),
  dashboardExtra: () => ({ customDash: true }),
  inspectUserExtra: () => ({ customDossier: 'ok' }),
  ui: {
    brandLabel: 'HQ',
    title: 'Example HQ',
    navHtml: '<button class="nav-btn" data-tab="hq-tab"><span>HQ Tab</span></button>',
    panelsHtml: '<section class="panel" id="tab-hq-tab"></section>',
    css: '.hq-only { color: red; }',
    js: 'window.__hqLoaded = true;',
    hash: 'deadbeef01',
    langs: {
      ja: { 'HQ Only Label': 'HQ専用' },
    },
  },
})

function extractCookie(res: Response, name: string): string {
  const all = res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? '']
  for (const h of all) {
    const m = new RegExp(`(?:^|,\\s*)${name.replace('.', '\\.')}=([^;]+)`).exec(h)
    if (m?.[1]) return m[1]
  }
  return ''
}

test('ROOFTOP_ADMIN_EXTENSION_HOST strictly isolates extension UI/APIs onto the dedicated host, reserves its subdomain slug, and enables direct sign-in', async () => {
  const data = mkdtempSync(join(tmpdir(), 'rooftop-ext-host-'))
  cleanup.push(() => rmSync(data, { recursive: true, force: true }))

  let lastCode = ''
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: DOMAIN,
    main: 'hub',
    appOrigin: `http://${DOMAIN}`,
    accountService: { checkMx: async () => true },
    mail: async (_to, _subject, text) => {
      const m = /\b(\d{6})\b/.exec(text)
      if (m?.[1]) lastCode = m[1]
    },
    adminExtension: testExtension,
    adminExtensionHost: EXT_HOST,
  })
  cleanup.push(() => srv.stop())
  const base = `http://127.0.0.1:${srv.port}`

  // 1. Dedicated host serves robots.txt noindex and rejects unknown asset paths with 404 (never SPA HTML).
  const robots = await fetch(`${base}/robots.txt`, { headers: { host: EXT_HOST } })
  expect(robots.status).toBe(200)
  expect(await robots.text()).toContain('Disallow: /')
  expect(robots.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  expect((await fetch(`${base}/missing.js`, { headers: { host: EXT_HOST } })).status).toBe(404)

  // 2. /admin on the dedicated host redirects cleanly to canonical root paths.
  const redirRoot = await fetch(`${base}/admin`, { headers: { host: EXT_HOST }, redirect: 'manual' })
  expect(redirRoot.status).toBe(302)
  expect(redirRoot.headers.get('location')).toBe('/')
  const redirSub = await fetch(`${base}/admin/users?q=a`, { headers: { host: EXT_HOST }, redirect: 'manual' })
  expect(redirSub.status).toBe(302)
  expect(redirSub.headers.get('location')).toBe('/users?q=a')

  // 3. Unauthenticated door on dedicated host is branded HQ and exposes directLogin=true;
  //    /admin on front host is pure Server Admin (ADMIN branding, directLogin unset, /admin/ext.js -> 404).
  const extDoorRes = await fetch(`${base}/`, { headers: { host: EXT_HOST } })
  expect(extDoorRes.status).toBe(200)
  expect(extDoorRes.headers.get('x-robots-tag')).toBe('noindex, nofollow')
  const extDoorHtml = await extDoorRes.text()
  expect(extDoorHtml).toContain('ROOFTOP <em>HQ</em>')
  expect(extDoorHtml).toContain('<title>Sign in · Example HQ</title>')
  expect(extDoorHtml).toContain('id="email-form"')
  expect(extDoorHtml).not.toContain('id="shell"')
  expect((await fetch(`${base}/admin/ext.js`, { headers: { host: EXT_HOST } })).status).toBe(401)
  expect((await fetch(`${base}/admin/admin.js`, { headers: { host: EXT_HOST } })).status).toBe(401)

  const extMeAnon = await (await fetch(`${base}/api/admin/me`, { headers: { host: EXT_HOST } })).json() as Record<string, unknown>
  expect(extMeAnon.status).toBe('signed_out')
  expect(extMeAnon.directLogin).toBe(true)
  expect(extMeAnon.brandLabel).toBe('HQ')
  expect(extMeAnon.title).toBe('Example HQ')
  expect(extMeAnon.adminBase).toBe('')
  expect(extMeAnon.appHref).toBe(`http://${DOMAIN}/app/`)

  const frontDoorRes = await fetch(`${base}/admin`, { headers: { host: FRONT } })
  expect(frontDoorRes.status).toBe(200)
  const frontDoorHtml = await frontDoorRes.text()
  expect(frontDoorHtml).toContain('ROOFTOP <em>ADMIN</em>')
  expect(frontDoorHtml).not.toContain('ROOFTOP <em>HQ</em>')
  expect((await fetch(`${base}/admin/ext.js`, { headers: { host: FRONT } })).status).toBe(404)
  expect((await fetch(`${base}/admin/ext.css`, { headers: { host: FRONT } })).status).toBe(404)
  // Spoofing X-Forwarded-Host must NEVER unlock extension assets from the front host.
  expect((await fetch(`${base}/admin/ext.js`, { headers: { host: FRONT, 'x-forwarded-host': EXT_HOST } })).status).toBe(404)

  const frontMeAnon = await (await fetch(`${base}/api/admin/me`, { headers: { host: FRONT } })).json() as Record<string, unknown>
  expect(frontMeAnon.directLogin).toBeUndefined()
  expect(frontMeAnon.brandLabel).toBeUndefined()
  expect(frontMeAnon.appHref).toBe('/app/')

  // 4. Direct Email + 6-digit OTP sign-in works end-to-end on the dedicated extension host
  //    (both behind an HTTPS reverse proxy like Caddy where Origin is https://EXT_HOST, and direct with port)!
  const extHostPort = `${EXT_HOST}:${srv.port}`
  const sendRes = await fetch(`${base}/account/auth/email-otp/send-verification-otp`, {
    method: 'POST',
    headers: { host: EXT_HOST, origin: `https://${EXT_HOST}`, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.test', type: 'sign-in' }),
  })
  expect(sendRes.status).toBe(200)
  expect(lastCode).toMatch(/^\d{6}$/)

  const verifyRes = await fetch(`${base}/account/auth/sign-in/email-otp`, {
    method: 'POST',
    headers: { host: extHostPort, origin: `http://${extHostPort}`, 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.test', otp: lastCode }),
  })
  expect(verifyRes.status).toBe(200)
  const acctCookie = extractCookie(verifyRes, 'rooftop.session_token')
  expect(acctCookie).toBeTruthy()

  // Existing team member already has a Rooftop handle; set one on the freshly created test account.
  const nameRes = await fetch(`${base}/account`, {
    method: 'POST',
    headers: { host: extHostPort, origin: `http://${extHostPort}`, cookie: `rooftop.session_token=${acctCookie}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'OwnerAlex' }),
  })
  expect(nameRes.status).toBe(200)

  // Mint pass on the dedicated host, promote to owner, and open admin session directly (already proved via OTP!).
  const tokenRes = await fetch(`${base}/account/token`, {
    method: 'POST',
    headers: { host: extHostPort, origin: `http://${extHostPort}`, cookie: `rooftop.session_token=${acctCookie}`, 'content-type': 'application/json' },
    body: JSON.stringify({ aud: FRONT }),
  })
  expect(tokenRes.status).toBe(200)
  const { token: passToken } = await tokenRes.json() as { token: string }
  const acctInfo = await (await fetch(`${base}/account`, {
    headers: { host: extHostPort, cookie: `rooftop.session_token=${acctCookie}` },
  })).json() as { player: string }
  expect(acctInfo.player).toBeTruthy()
  srv.admin.setRole('system', acctInfo.player, 'owner')

  const sessRes = await fetch(`${base}/api/admin/session`, {
    method: 'POST',
    headers: { host: extHostPort, origin: `http://${extHostPort}`, 'content-type': 'application/json' },
    body: JSON.stringify({ pass: passToken }),
  })
  expect(sessRes.status).toBe(200)
  const adminCookie = extractCookie(sessRes, 'rt_admin')
  expect(adminCookie).toBeTruthy()

  // 5. Verified owner on dedicated host sees HQ shell at `/` with data-admin-base="", HQ tabs, ext.js, merged ja.json, and HQ APIs.
  const extAppRes = await fetch(`${base}/`, { headers: { host: EXT_HOST, cookie: `rt_admin=${adminCookie}` } })
  expect(extAppRes.status).toBe(200)
  const extAppHtml = await extAppRes.text()
  expect(extAppHtml).toContain('data-admin-base=""')
  expect(extAppHtml).toContain('<span class="badge-app">HQ</span>')
  expect(extAppHtml).toContain('id="tab-hq-tab"')
  expect(extAppHtml).toContain('/admin/ext.js?v=deadbeef01')

  expect((await fetch(`${base}/admin/ext.js`, { headers: { host: EXT_HOST, cookie: `rt_admin=${adminCookie}` } })).status).toBe(200)
  const extJa = await (await fetch(`${base}/admin/lang/ja.json`, { headers: { host: EXT_HOST, cookie: `rt_admin=${adminCookie}` } })).json() as Record<string, string>
  expect(extJa['HQ Only Label']).toBe('HQ専用')
  const extOv = await (await fetch(`${base}/api/admin/overview`, { headers: { host: EXT_HOST, cookie: `rt_admin=${adminCookie}` } })).json() as Record<string, unknown>
  expect(extOv.studio).toBe(true)
  expect(extOv.customCount).toBe(42)
  const extDash = await (await fetch(`${base}/api/admin/dashboard`, { headers: { host: EXT_HOST, cookie: `rt_admin=${adminCookie}` } })).json() as Record<string, unknown>
  expect(extDash.customDash).toBe(true)
  expect((await fetch(`${base}/api/admin/hq-only`, { headers: { host: EXT_HOST, cookie: `rt_admin=${adminCookie}` } })).status).toBe(200)

  // Preset avatars redirect same-origin on the dedicated host (/assets/avatars/<slot>.webp, never /app/assets/...).
  const faceRes = await fetch(`${base}/api/admin/face/account/${encodeURIComponent(acctInfo.player)}`, {
    headers: { host: EXT_HOST, cookie: `rt_admin=${adminCookie}` },
    redirect: 'manual',
  })
  expect(faceRes.status).toBe(302)
  expect(faceRes.headers.get('location')).toMatch(/^\/assets\/avatars\/\d+\.webp$/)

  // 6. Same verified owner on FRONT `/admin` gets PURE Server Admin: zero HQ tabs/scripts/APIs/strings!
  const frontAppRes = await fetch(`${base}/admin`, { headers: { host: FRONT, cookie: `rt_admin=${adminCookie}` } })
  expect(frontAppRes.status).toBe(200)
  const frontAppHtml = await frontAppRes.text()
  expect(frontAppHtml).not.toContain('data-admin-base=""')
  expect(frontAppHtml).toContain('<span class="badge-app">Admin</span>')
  expect(frontAppHtml).not.toContain('id="tab-hq-tab"')
  expect(frontAppHtml).not.toContain('/admin/ext.js')
  expect((await fetch(`${base}/admin/ext.js`, { headers: { host: FRONT, cookie: `rt_admin=${adminCookie}` } })).status).toBe(404)
  const frontJa = await (await fetch(`${base}/admin/lang/ja.json`, { headers: { host: FRONT, cookie: `rt_admin=${adminCookie}` } })).json() as Record<string, string>
  expect(frontJa['HQ Only Label']).toBeUndefined()
  const frontOv = await (await fetch(`${base}/api/admin/overview`, { headers: { host: FRONT, cookie: `rt_admin=${adminCookie}` } })).json() as Record<string, unknown>
  expect(frontOv.studio).toBe(false)
  expect(frontOv.customCount).toBeUndefined()
  const frontDash = await (await fetch(`${base}/api/admin/dashboard`, { headers: { host: FRONT, cookie: `rt_admin=${adminCookie}` } })).json() as Record<string, unknown>
  expect(frontDash.customDash).toBeUndefined()
  expect((await fetch(`${base}/api/admin/hq-only`, { headers: { host: FRONT, cookie: `rt_admin=${adminCookie}` } })).status).toBe(404)

  // Machine-authenticated public routes still work on FRONT so CI / webhooks never break.
  expect((await fetch(`${base}/api/admin/webhook-ping`, { method: 'POST', headers: { host: FRONT } })).status).toBe(200)

  // /feedback/<token> redirects to the dedicated extension host.
  const fbLink = await fetch(`${base}/feedback/${'a'.repeat(32)}`, { headers: { host: FRONT }, redirect: 'manual' })
  expect(fbLink.status).toBe(302)
  expect(fbLink.headers.get('location')).toBe(`https://${EXT_HOST}/api/admin/feedbacks/file/${'a'.repeat(32)}`)

  // 7. Subdomain label of ROOFTOP_ADMIN_EXTENSION_HOST ("ops") is reserved: users cannot claim ops.example.test!
  const createRes = await fetch(`${base}/api/places`, {
    method: 'POST',
    headers: { host: FRONT, origin: `http://${DOMAIN}`, authorization: `Bearer ${passToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'ops' }),
  })
  expect(createRes.status).toBe(200)
  const created = await createRes.json() as { address: string }
  expect(created.address).not.toContain(`//${EXT_HOST}`)
  expect(created.address).toContain(`//place-2.${DOMAIN}`)
})
