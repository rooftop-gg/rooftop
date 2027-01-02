import { APP_STORE_LOOKUP, PLAY_STORE_HEADERS, PLAY_STORE_PAGE, parseAppStoreLookup, parseAppStoreLookupInfo, parsePlayStoreVersionHtml } from '../shared/phone-stores'
import { isAppSpaPath } from '../shared/routes'
import { wellKnownResponse, type WellKnownEnv } from '../shared/well-known'

/**
 * rooftop.gg/app/ are the page's files, served before this runs. rooftop.gg/i/<server> and /i/@<pseudo> are
 * that same page, told where its files are and, for a chat that shows a link before anyone opens it, what it leads to.
 * Legacy /patch-notes redirects permanently to /changelog.
 */
declare class HTMLRewriter {
  on(selector: string, handlers: { element(element: { prepend(content: string, options: { html: boolean }): void; append(content: string, options: { html: boolean }): void; setInnerContent(content: string): void; remove(): void }): void }): HTMLRewriter
  transform(response: Response): Response
}
interface Env extends WellKnownEnv {
  ASSETS: { fetch(input: Request | URL): Promise<Response> }
  /** Optional secret/env override for the `/admin` backend origin (HTTPS URL, e.g. via `wrangler secret put ADMIN_UPSTREAM`). */
  ADMIN_UPSTREAM?: string
  /** Optional Cloudflare Access service token credentials when the backend origin sits behind Zero Trust Access. */
  CF_ACCESS_CLIENT_ID?: string
  CF_ACCESS_CLIENT_SECRET?: string
  /** Optional emergency minimum supported integer versions (clamped to <= live store version). */
  MIN_IOS_VERSION?: string
  MIN_ANDROID_VERSION?: string
}

const ADMIN_PROXY_ALLOWED_HEADERS = [
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'cookie',
  'origin',
  'referer',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'user-agent',
  'if-none-match',
  'if-modified-since',
  'cf-connecting-ip',
  'cf-ipcountry',
  'cf-access-jwt-assertion',
  'cf-access-authenticated-user-email',
] as const

function resolveAdminUpstream(env: Env, requestHost: string): string | null {
  const configured = (env.ADMIN_UPSTREAM ?? '').trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'https:' && parsed.hostname) return parsed.origin
    } catch { /* fall closed */ }
    return null
  }
  const host = requestHost.trim().toLowerCase()
  if (!host || host.startsWith('new.') || !/^[a-z0-9.-]+$/.test(host)) return null
  return `https://new.${host}`
}

/** The app's own picture: always there, whether or not a place answers. */
const DEFAULT_OG_IMAGE = 'https://rooftop.gg/app/og.jpg?look=2'

export function buildOgMetaTags(opts: { title: string; description: string; url: string; image: string }): string {
  const title = quoted(opts.title)
  const description = quoted(opts.description)
  const url = quoted(opts.url)
  const image = quoted(opts.image)
  return [
    `<meta property="og:site_name" content="Rooftop" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:image" content="${image}" />`,
    `<meta property="og:image:type" content="image/jpeg" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${image}" />`,
  ].join('')
}

const quoted = (text: string): string => text.replace(/[&<>"]/g, (one) => `&#${one.charCodeAt(0)};`)

/** First-party space slug supporting optional regional subdomain suffix (e.g. `guild` or `guild.ap`). */
const SPACE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,29}[a-z0-9])?)?$/

async function placeAt(name: string): Promise<{ name?: string; about?: string } | null> {
  if (!SPACE_SLUG_RE.test(name)) return null
  try {
    const answer = await fetch(`https://${name}.rooftop.gg/api/info`, { signal: AbortSignal.timeout(2000) })
    return answer.ok ? await answer.json() as { name?: string; about?: string } : null
  } catch { return null }
}

/** The last app of each phone that does not take over what the page in a shell kept: going to it signs people out. */
const WITHOUT_TAKEOVER = { android: 3095, ios: 3100 }
const STORE_CACHE_TTL_SECS = 600
const STORE_VERSIONS_MIRROR = 'https://dl.rooftop.gg/store-versions.json'

interface StorePlatformPayload {
  latest: number
  releasedAt: string | null
  minSupported: number
}

interface StoreLookupEntry {
  version: number
  releasedAt: string | null
}

function parsePositiveInt(raw?: string): number {
  const n = Number((raw ?? '').trim())
  return Number.isInteger(n) && n > 0 ? n : 0
}

/** Never allow an emergency floor to exceed the downloadable store version (prevents self-lockout). */
function clampMinSupported(raw: string | undefined, latest: number): number {
  const min = parsePositiveInt(raw)
  return min > 0 && min <= latest ? min : 0
}

function parseMirrorEntry(raw: unknown): StoreLookupEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as { latest?: unknown; releasedAt?: unknown }
  const version = typeof obj.latest === 'number' && Number.isInteger(obj.latest) && obj.latest > 0 ? obj.latest : 0
  if (!version) return null
  const rawDate = typeof obj.releasedAt === 'string' ? obj.releasedAt.trim() : ''
  const releasedAt = rawDate && Number.isFinite(Date.parse(rawDate)) ? new Date(Date.parse(rawDate)).toISOString() : null
  return { version, releasedAt }
}

function parseStoreVersionsMirror(raw: string): { ios: StoreLookupEntry | null; android: StoreLookupEntry | null } | null {
  try {
    const obj = JSON.parse(raw) as { ios?: unknown; android?: unknown }
    if (!obj || typeof obj !== 'object') return null
    const ios = parseMirrorEntry(obj.ios)
    const android = parseMirrorEntry(obj.android)
    return ios || android ? { ios, android } : null
  } catch { return null }
}

function pickBestStoreEntry(a: StoreLookupEntry | null, b: StoreLookupEntry | null): StoreLookupEntry | null {
  if (!a) return b
  if (!b) return a
  if (a.version > b.version) return a
  if (b.version > a.version) return b
  return { version: a.version, releasedAt: a.releasedAt ?? b.releasedAt }
}

interface EdgeCache {
  match(req: Request): Promise<Response | undefined>
  put(req: Request, res: Response): Promise<void>
}

async function fetchStoreTextCached(cacheKey: string, url: string, headers: Record<string, string>): Promise<string | null> {
  const cfCache = (globalThis as { caches?: { default?: EdgeCache } }).caches?.default
  const keyReq = new Request(cacheKey)
  if (cfCache) {
    const hit = await cfCache.match(keyReq).catch(() => undefined)
    if (hit?.ok) return hit.text().catch(() => null)
  }
  const page = await fetch(url, { headers, signal: AbortSignal.timeout(8000) }).catch(() => null)
  if (!page?.ok) return null
  const text = await page.text().catch(() => '')
  if (!text) return null
  if (cfCache) {
    await cfCache.put(keyReq, new Response(text, {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=${STORE_CACHE_TTL_SECS}` },
    })).catch(() => {})
  }
  return text
}

/**
 * Store version endpoint for mobile apps:
 * - `/app/store-versions.json` & `/version.json?v=2`: SOTA native mobile payload (`{ ios, android }`, 10-min cached,
 *   backed by the authoritative R2 store-watch mirror with live App Store / Google Play fallback and clamped `minSupported`).
 * - bare `/version.json`: legacy compatibility for pre-2792 Capacitor phone builds (`{ ios }` / `{ android }`).
 */
async function storeVersion(request: Request, env: Env, forceV2 = false): Promise<Response> {
  const url = new URL(request.url)
  if (forceV2 || url.searchParams.get('v') === '2') {
    const bucket = Math.floor(Date.now() / (STORE_CACHE_TTL_SECS * 1000))
    const [mirrorText, iosText, androidText] = await Promise.all([
      fetchStoreTextCached('https://rooftop.gg/__cache/store-mirror-v2', STORE_VERSIONS_MIRROR, {}),
      fetchStoreTextCached(
        'https://rooftop.gg/__cache/store-ios-v2',
        `${APP_STORE_LOOKUP}&_=${bucket}`,
        { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15' },
      ),
      fetchStoreTextCached(
        'https://rooftop.gg/__cache/store-android-v2',
        PLAY_STORE_PAGE,
        PLAY_STORE_HEADERS,
      ),
    ])
    const mirror = mirrorText ? parseStoreVersionsMirror(mirrorText) : null
    const iosDirect = iosText ? parseAppStoreLookupInfo(iosText) : null
    const androidDirectVer = androidText ? parsePlayStoreVersionHtml(androidText) : null
    const androidDirect: StoreLookupEntry | null = androidDirectVer ? { version: androidDirectVer, releasedAt: null } : null

    const iosInfo = pickBestStoreEntry(mirror?.ios ?? null, iosDirect)
    const androidInfo = pickBestStoreEntry(mirror?.android ?? null, androidDirect)

    const ios: StorePlatformPayload | null = iosInfo && iosInfo.version > WITHOUT_TAKEOVER.ios
      ? {
          latest: iosInfo.version,
          releasedAt: iosInfo.releasedAt,
          minSupported: clampMinSupported(env.MIN_IOS_VERSION, iosInfo.version),
        }
      : null
    const android: StorePlatformPayload | null = androidInfo && androidInfo.version > WITHOUT_TAKEOVER.android
      ? {
          latest: androidInfo.version,
          releasedAt: androidInfo.releasedAt,
          minSupported: clampMinSupported(env.MIN_ANDROID_VERSION, androidInfo.version),
        }
      : null
    const headers = {
      'access-control-allow-origin': '*',
      'cache-control': `public, max-age=${STORE_CACHE_TTL_SECS}`,
    }
    if (!ios && !android) {
      return Response.json({ ios: null, android: null }, { status: 503, headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' } })
    }
    return Response.json({ ios, android }, { headers })
  }

  const headers = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' }
  const phone = request.headers.get('origin')?.startsWith('capacitor:') ? 'ios' : 'android'
  const [storeUrl, asked, read] = phone === 'ios'
    ? [`${APP_STORE_LOOKUP}&_=${Date.now()}`, {}, parseAppStoreLookup] as const
    : [PLAY_STORE_PAGE, PLAY_STORE_HEADERS, parsePlayStoreVersionHtml] as const
  const page = await fetch(storeUrl, { headers: asked, signal: AbortSignal.timeout(8000) }).catch(() => null)
  let version = page?.ok ? read(await page.text().catch(() => '')) : null
  if (!version) {
    const mirrorPage = await fetch(STORE_VERSIONS_MIRROR, { signal: AbortSignal.timeout(5000) }).catch(() => null)
    const mirror = mirrorPage?.ok ? parseStoreVersionsMirror(await mirrorPage.text().catch(() => '')) : null
    version = mirror?.[phone]?.version ?? null
  }
  if (!version || version <= WITHOUT_TAKEOVER[phone]) return Response.json({}, { status: 503, headers })
  return Response.json({ [phone]: String(version) }, { headers })
}

function patchNotesRedirect(url: URL): Response {
  return Response.redirect(`${url.origin}/changelog${url.search}`, 301)
}

const SECURITY_HEADERS: Record<string, string> = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'geolocation=(), payment=(), usb=()',
  'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
}

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v)
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const res = withSecurityHeaders(await handleRequest(request, env))
    // The rules of tools/web-headers.mjs go by the address, so they also say "keep it for a year" about a file that is not
    // there. While a version goes out, a file may be missing for a moment: that answer must never be kept.
    if (res.status >= 400 && new URL(request.url).pathname.startsWith('/app/assets/')) res.headers.set('cache-control', 'no-store')
    return res
  },
}

async function handleRequest(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    // Keep the address shared by web and desktop stable across YouTube broadcasts.
    if ((request.method === 'GET' || request.method === 'HEAD') && ['/app/live', '/app/live/', '/app/live.html'].includes(url.pathname)) {
      return Response.redirect('https://www.youtube.com/watch?v=l9wmMFV1L30', 302)
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname.startsWith('/.well-known/')) {
      const wellKnown = wellKnownResponse(url.pathname, env)
      if (wellKnown) return wellKnown
    }
    // Proxy /admin, /admin/*, and /api/admin/* directly to the backend so the server enforces
    // session auth before ever emitting the admin shell HTML, admin.js, or extension bundles.
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/') || url.pathname.startsWith('/api/admin/')) {
      const adminOrigin = resolveAdminUpstream(env, url.hostname)
      if (!adminOrigin) return new Response('Admin upstream not configured', { status: 503 })
      const upstream = new URL(url.pathname + url.search, adminOrigin)
      const headers = new Headers()
      for (const name of ADMIN_PROXY_ALLOWED_HEADERS) {
        const val = request.headers.get(name)
        if (val !== null) headers.set(name, val)
      }
      if (env.CF_ACCESS_CLIENT_ID?.trim() && env.CF_ACCESS_CLIENT_SECRET?.trim()) {
        headers.set('cf-access-client-id', env.CF_ACCESS_CLIENT_ID.trim())
        headers.set('cf-access-client-secret', env.CF_ACCESS_CLIENT_SECRET.trim())
      }
      headers.set('x-forwarded-proto', 'https')
      headers.set('x-forwarded-host', url.hostname)
      return fetch(new Request(upstream.toString(), {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      }))
    }
    if (url.pathname === '/app/store-versions.json') return storeVersion(request, env, true)
    if (url.pathname === '/version.json') return storeVersion(request, env)
    if (url.pathname === '/patch-notes') return patchNotesRedirect(url)
    // An old address of a server in the browser app is a link people copy too: it leads to that server's invitation,
    // which says it (its name, its picture) and opens it. The app itself no longer reads that address.
    const server = /^\/app\/s\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,29}[a-z0-9])?)?)(?:\/[^/]*)?\/?$/i.exec(url.pathname)
    if (server && (request.method === 'GET' || request.method === 'HEAD') && !/^g-[a-f0-9]{16}$/i.test(server[1]!)) {
      return Response.redirect(`${url.origin}/i/${server[1]!.toLowerCase()}${url.search}`, 302)
    }
    if (isAppSpaPath(url.pathname)) {
      const asset = await env.ASSETS.fetch(request)
      if (asset.status !== 404) return asset
      const page = await env.ASSETS.fetch(new URL('/app/', url))
      const headers = new Headers(page.headers)
      headers.set('cache-control', 'no-cache')
      return new Response(page.body, { status: page.status, headers })
    }
    const shortProfile = /^\/u\/(@|%40)?([^/]+)\/?$/.exec(url.pathname)
    if (shortProfile && (request.method === 'GET' || request.method === 'HEAD')) {
      let handle = ''
      try {
        handle = decodeURIComponent(shortProfile[2] ?? '').replace(/^@/, '').trim()
      } catch {
        return new Response('Bad request', { status: 400 })
      }
      if (!handle || handle.includes('/') || handle.includes('\\')) {
        return new Response('Not found', { status: 404 })
      }
      return Response.redirect(`${url.origin}/i/@${encodeURIComponent(handle)}${url.search}`, 302)
    }
    const found = /^\/i\/(@|%40)?([^/]+)\/?$/.exec(url.pathname)
    if (!found) return env.ASSETS.fetch(request)
    let name = ''
    try {
      name = decodeURIComponent(found[2] ?? '')
    } catch {
      return new Response('Bad request', { status: 400 })
    }
    return invitation(env, url, name, !!found[1], request.method === 'HEAD')
}

/** The app's page, with what a link to a server (or a friend) leads to in its head, for a chat that shows it before anyone opens it. */
async function invitation(env: Env, url: URL, name: string, friend: boolean, head = false): Promise<Response> {
    const page = await env.ASSETS.fetch(new URL('/app/', url))
    const fr = url.searchParams.get('lang') !== 'en'
    const place = friend ? null : await placeAt(name.toLowerCase())
    if (!friend && !place && /^g-[a-f0-9]{16}$/i.test(name)) {
      const guestLang = fr ? 'fr' : 'en'
      const expiredTitle = fr ? 'Salon temporaire supprimé' : 'Temporary room retired'
      const expiredBody = fr ? 'Les salons invités temporaires ne sont plus disponibles. Connecte-toi pour rejoindre ou créer un salon.' : 'Temporary guest rooms are no longer available. Sign in to join or start a room.'
      const expiredCta = fr ? 'Ouvrir Rooftop' : 'Open Rooftop'
      const html = `<!doctype html><html lang="${guestLang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer"><title>${expiredTitle}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0A0A0C;color:#F7F7FA;font:400 15px/1.5 system-ui,sans-serif;padding:24px}main{max-width:420px;background:#131317;border:1px solid #2C2C36;border-radius:14px;padding:24px;text-align:center}h1{margin:0 0 8px;font-size:20px}p{margin:0 0 18px;color:#A6A6B6}a{display:inline-block;padding:10px 16px;border-radius:9px;background:#6554FA;color:#fff;text-decoration:none;font-weight:600}</style></head><body><main><h1>${expiredTitle}</h1><p>${expiredBody}</p><a href="https://rooftop.gg/app/">${expiredCta}</a></main></body></html>`
      return new Response(head ? null : html, {
        status: 410,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-robots-tag': 'noindex, nofollow',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'none'",
        },
      })
    }
    const where = place?.name ?? name
    const title = friend
      ? (fr ? `Ajouter ${name} en ami sur Rooftop` : `Add ${name} as a friend on Rooftop`)
      : (fr ? `Rejoins ${where}` : `Join ${where}`)
    const about = place?.about ?? (fr ? 'Vocal instantané, chat et stream jusqu\'à 1440p60 entre potes.' : 'Instant voice, chat and up to 1440p60 screen share with friends.')
    // The picture in the title's language; look is the server's CARD.look, so a new look is a new address no app has kept.
    const imageUrl = place ? `https://${name.toLowerCase()}.rooftop.gg/invite.jpg?look=2&lang=${fr ? 'fr' : 'en'}` : DEFAULT_OG_IMAGE
    const ogTags = buildOgMetaTags({
      title,
      description: about,
      url: `${url.origin}/i/${friend ? '@' : ''}${encodeURIComponent(friend ? name : name.toLowerCase())}`,
      image: imageUrl,
    })
    const answer = new HTMLRewriter()
      .on('meta[property^="og:"], meta[name^="twitter:"]', { element(el) { el.remove() } })
      .on('head', { element(head) {
        head.append(ogTags, { html: true })
      } })
      .on('title', { element(element) { element.setInnerContent(title) } })
      .transform(page)
    const headers = new Headers(answer.headers)
    headers.set('cache-control', 'no-cache')
    return new Response(answer.body, { status: answer.status, headers })
}
