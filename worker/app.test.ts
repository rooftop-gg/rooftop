import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { CARD } from '../server/place/card'
import worker, { buildOgMetaTags } from './app'

const indexHtml = readFileSync(join(import.meta.dir, '../clients/web/index.html'), 'utf8')

describe('worker/app OG & Twitter preview tags', () => {
  test('clients/web/index.html ships default og:image and twitter:card for /app/ shares', () => {
    // A picture of the app's own, not one a place has to draw: it is there even when no place answers.
    expect(indexHtml).toContain('property="og:image" content="https://rooftop.gg/app/og.jpg?look=2"')
    expect(indexHtml).toContain('property="og:url" content="https://rooftop.gg/app/"')
    expect(indexHtml).not.toContain('hub.rooftop.gg')
    expect(indexHtml).toContain('name="twitter:card" content="summary_large_image"')
    expect(indexHtml).toContain('name="twitter:image"')
  })

  test('buildOgMetaTags emits full OG + Twitter large image tags with HTML escaping', () => {
    const html = buildOgMetaTags({
      title: 'Ajouter A&B <test> en ami sur Rooftop',
      description: 'Vocal "instant"',
      url: 'https://rooftop.gg/i/@ab',
      image: 'https://hub.rooftop.gg/invite.jpg',
    })
    expect(html).toContain('property="og:image" content="https://hub.rooftop.gg/invite.jpg"')
    expect(html).toContain('property="og:image:type" content="image/jpeg"')
    expect(html).toContain('property="og:image:width" content="1200"')
    expect(html).toContain('property="og:image:height" content="630"')
    expect(html).toContain('name="twitter:card" content="summary_large_image"')
    expect(html).toContain('name="twitter:image" content="https://hub.rooftop.gg/invite.jpg"')
    expect(html).not.toContain('<test>')
  })

  test('/patch-notes redirects permanently to /changelog', async () => {
    const res = await worker.fetch(new Request('https://rooftop.gg/patch-notes?lang=fr'), {
      ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    } as never)
    expect(res.status).toBe(301)
    expect(res.headers.get('location')).toBe('https://rooftop.gg/changelog?lang=fr')
  })

  test('a file of the app that is missing is never kept, and one that is there keeps its rule', async () => {
    const kept = 'public, max-age=31536000, immutable'
    const ask = (status: number) => worker.fetch(new Request('https://rooftop.gg/app/assets/index-abcdefgh.js'), {
      ASSETS: { fetch: async () => new Response(null, { status, headers: { 'cache-control': kept } }) },
    } as never)
    expect((await ask(404)).headers.get('cache-control')).toBe('no-store')
    expect((await ask(503)).headers.get('cache-control')).toBe('no-store')
    expect((await ask(200)).headers.get('cache-control')).toBe(kept)
    expect((await ask(304)).headers.get('cache-control')).toBe(kept)
  })

  test('the brand picture is a 1200 x 630 JPEG light enough for every messaging app', async () => {
    const bytes = new Uint8Array(await Bun.file(join(import.meta.dir, '../clients/web/public/og.jpg')).arrayBuffer())
    expect(await new Bun.Image(bytes).metadata()).toMatchObject({ width: 1200, height: 630, format: 'jpeg' })
    expect(bytes.length).toBeLessThan(300_000)
  })

  const env = { ASSETS: { fetch: async () => new Response(indexHtml, { headers: { 'content-type': 'text/html' } }) } } as never
  const meta = (html: string, name: string): string[] => [...html.matchAll(new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`, 'g'))].map((m) => m[1]!)
  const withPlaces = async (places: Record<string, unknown>, run: () => Promise<void>): Promise<string[]> => {
    const asked: string[] = []
    const real = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request) => {
      const at = new URL(typeof input === 'string' ? input : input instanceof URL ? input : input.url)
      asked.push(at.href)
      const slug = at.hostname.split('.')[0]!
      return slug in places ? Response.json(places[slug]) : new Response('no', { status: 404 })
    }) as typeof fetch
    try { await run() } finally { globalThis.fetch = real }
    return asked
  }

  test('a link to a server: its name, escaped, its picture, its address, and nothing of the app\'s generic head', async () => {
    let html = ''
    await withPlaces({ night: { name: 'Night <Shift> & "co"', about: 'On joue <b>tard</b>' } }, async () => {
      html = await (await worker.fetch(new Request('https://rooftop.gg/i/night'), env)).text()
    })
    expect(html).not.toContain('<Shift>')
    expect(html).not.toContain('<b>tard')
    expect(meta(html, 'og:title')).toEqual(['Rejoins Night &#60;Shift&#62; &#38; &#34;co&#34;'])
    expect(meta(html, 'og:description')).toEqual(['On joue &#60;b&#62;tard&#60;/b&#62;'])
    expect(meta(html, 'og:image')).toEqual([`https://night.rooftop.gg/invite.jpg?look=${CARD.look}&#38;lang=fr`])
    expect(meta(html, 'og:url')).toEqual(['https://rooftop.gg/i/night'])
    expect(meta(html, 'twitter:card')).toEqual(['summary_large_image'])
    expect(meta(html, 'twitter:image')).toEqual([`https://night.rooftop.gg/invite.jpg?look=${CARD.look}&#38;lang=fr`])
  })

  test('a link asked in English: the picture is in English too, whatever language the reader\'s app sends', async () => {
    let html = ''
    await withPlaces({ night: { name: 'Night' } }, async () => {
      html = await (await worker.fetch(new Request('https://rooftop.gg/i/night?lang=en', { headers: { 'accept-language': 'fr-FR' } }), env)).text()
    })
    expect(meta(html, 'og:title')).toEqual(['Join Night'])
    expect(meta(html, 'og:image')).toEqual([`https://night.rooftop.gg/invite.jpg?look=${CARD.look}&#38;lang=en`])
  })

  test('a link to no known server, or to a friend: the brand picture, never a place that does not answer', async () => {
    let html = ''
    await withPlaces({}, async () => {
      html = await (await worker.fetch(new Request('https://rooftop.gg/i/nowhere'), env)).text()
    })
    expect(meta(html, 'og:image')).toEqual(['https://rooftop.gg/app/og.jpg?look=2'])
    html = await (await worker.fetch(new Request('https://rooftop.gg/i/@ada?lang=en'), env)).text()
    expect(meta(html, 'og:title')).toEqual(['Add ada as a friend on Rooftop'])
    expect(meta(html, 'og:image')).toEqual(['https://rooftop.gg/app/og.jpg?look=2'])
  })

  test('the address of a server in the browser app (/app/s/<server>/<room>) leads to its invitation, which opens that server', async () => {
    const res = await worker.fetch(new Request('https://rooftop.gg/app/s/Night/4c5b08b4?lang=en'), env)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://rooftop.gg/i/night?lang=en')
    // A guest room of before is not a server: it stays the app's.
    expect((await worker.fetch(new Request('https://rooftop.gg/app/s/g-0123456789abcdef'), env)).status).not.toBe(302)
  })

  test('the open hub is Rooftop itself: its link says « Rejoins Rooftop »', async () => {
    let html = ''
    await withPlaces({ hub: { name: 'Rooftop', open: true } }, async () => {
      html = await (await worker.fetch(new Request('https://rooftop.gg/i/hub'), env)).text()
    })
    expect(meta(html, 'og:title')).toEqual(['Rejoins Rooftop'])
    expect(meta(html, 'og:image')).toEqual([`https://hub.rooftop.gg/invite.jpg?look=${CARD.look}&#38;lang=fr`])
  })

  test('Worker responses enforce strict CSP on /patch-notes redirect and 410 retired rooms, plus Permissions-Policy', async () => {
    const notesRes = await worker.fetch(new Request('https://rooftop.gg/patch-notes?lang=fr'), env)
    expect(notesRes.status).toBe(301)
    expect(notesRes.headers.get('content-security-policy')).toContain("object-src 'none'")
    expect(notesRes.headers.get('permissions-policy')).toBe('geolocation=(), payment=(), usb=()')

    await withPlaces({}, async () => {
      const goneRes = await worker.fetch(new Request('https://rooftop.gg/i/g-0123456789abcdef'), env)
      expect(goneRes.status).toBe(410)
      expect(goneRes.headers.get('content-security-policy')).toContain("script-src 'none'")
    })
  })
})

describe('/version.json, asked by the phone apps from before 2786', () => {
  const env = { ASSETS: { fetch: async () => new Response('not found', { status: 404 }) } } as never
  const ask = async (store: () => Response, origin = 'https://localhost'): Promise<Response> => {
    const real = globalThis.fetch
    globalThis.fetch = (async () => store()) as unknown as typeof fetch
    try { return await worker.fetch(new Request('https://rooftop.gg/version.json', { headers: { origin } }), env) } finally {
      globalThis.fetch = real
    }
  }
  const play = (version: string) => () => new Response(`"141":[[["${version}"]]`)

  test('says what Google Play serves, readable from the page inside the app', async () => {
    const res = await ask(play('9100'))
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(await res.json()).toEqual({ android: '9100' })
  })

  test('an app that would sign people out is not announced', async () => {
    expect((await ask(play('3095'))).status).toBe(503)
  })

  test('the iPhone hears of the App Store, with its own first safe version', async () => {
    const apple = (version: string) => () => Response.json({ results: [{ version }] })
    const res = await ask(apple('9200'), 'capacitor://localhost')
    expect(await res.json()).toEqual({ ios: '9200' })
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect((await ask(apple('3100'), 'capacitor://localhost')).status).toBe(503)
  })

  test('a silent store gives no version', async () => {
    expect((await ask(() => new Response('', { status: 500 }))).status).toBe(503)
    expect((await ask(() => new Response('<html>'), 'capacitor://localhost')).status).toBe(503)
  })
})

describe('/app/store-versions.json (and /version.json?v=2), SOTA native mobile store metadata & emergency floor', () => {
  const baseEnv = { ASSETS: { fetch: async () => new Response('not found', { status: 404 }) } }
  const askV2 = async (
    handler: (url: string) => Response,
    extraEnv: Record<string, string> = {},
    reqUrl = 'https://rooftop.gg/app/store-versions.json',
  ): Promise<Response> => {
    const real = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return handler(u)
    }) as unknown as typeof fetch
    try {
      return await worker.fetch(new Request(reqUrl), { ...baseEnv, ...extraEnv } as never)
    } finally {
      globalThis.fetch = real
    }
  }

  test('wrangler.jsonc route patterns match /app/store-versions.json, /version.json, and /version.json?v=2', () => {
    const raw = readFileSync(join(import.meta.dir, '../wrangler.jsonc'), 'utf8')
    const patterns = [...raw.matchAll(/"pattern"\s*:\s*"([^"]+)"/g)].map((m) => m[1]!)
    const matchesCloudflareRoute = (urlStr: string): boolean => {
      const stripped = urlStr.replace(/^https?:\/\//, '')
      return patterns.some((p) => {
        const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
        return re.test(stripped)
      })
    }
    expect(matchesCloudflareRoute('https://rooftop.gg/app/store-versions.json')).toBe(true)
    expect(matchesCloudflareRoute('https://rooftop.gg/version.json')).toBe(true)
    expect(matchesCloudflareRoute('https://rooftop.gg/version.json?v=2')).toBe(true)
  })

  test('returns latest versions, iOS currentVersionReleaseDate, and zero minSupported by default with 10-min cache', async () => {
    const res = await askV2((u) => {
      if (u.includes('itunes.apple.com')) {
        return Response.json({ results: [{ version: '3948', currentVersionReleaseDate: '2026-12-24T05:23:42Z' }] })
      }
      return new Response('"141":[[["3950"]]]')
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('cache-control')).toBe('public, max-age=600')
    expect(await res.json()).toEqual({
      ios: { latest: 3948, releasedAt: '2026-12-24T05:23:42.000Z', minSupported: 0 },
      android: { latest: 3950, releasedAt: null, minSupported: 0 },
    })

    const alias = await askV2(
      (u) => u.includes('itunes.apple.com')
        ? Response.json({ results: [{ version: '3948', currentVersionReleaseDate: '2026-12-24T05:23:42Z' }] })
        : new Response('"141":[[["3950"]]]'),
      {},
      'https://rooftop.gg/version.json?v=2',
    )
    expect(alias.status).toBe(200)
  })

  test('honors emergency minSupported <= latest and clamps any misconfigured minSupported > latest to 0', async () => {
    const res = await askV2(
      (u) => u.includes('itunes.apple.com')
        ? Response.json({ results: [{ version: '3948', currentVersionReleaseDate: 'not-a-date' }] })
        : new Response('"141":[[["3948"]]]'),
      { MIN_IOS_VERSION: '3900', MIN_ANDROID_VERSION: '4000' },
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ios: { latest: 3948, releasedAt: null, minSupported: 3900 },
      android: { latest: 3948, releasedAt: null, minSupported: 0 },
    })
  })

  test('fails open partially when one store errors and returns 503 when both stores fail', async () => {
    const partial = await askV2((u) => u.includes('itunes.apple.com')
      ? Response.json({ results: [{ version: '3948', currentVersionReleaseDate: '2026-12-25T00:00:00Z' }] })
      : new Response('error', { status: 500 }))
    expect(partial.status).toBe(200)
    expect(await partial.json()).toEqual({
      ios: { latest: 3948, releasedAt: '2026-12-25T00:00:00.000Z', minSupported: 0 },
      android: null,
    })

    const down = await askV2(() => new Response('down', { status: 503 }))
    expect(down.status).toBe(503)
    expect(down.headers.get('cache-control')).toBe('no-store')
  })

  test('serves authoritative dl.rooftop.gg/store-versions.json mirror even when itunes.apple.com blocks Worker egress', async () => {
    const res = await askV2((u) => {
      if (u.includes('dl.rooftop.gg/store-versions.json')) {
        return Response.json({
          ios: { latest: 3948, releasedAt: '2026-12-31T05:23:42.000Z' },
          android: { latest: 3948, releasedAt: '2026-12-31T14:28:21.000Z' },
        })
      }
      return new Response('blocked', { status: 403 })
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ios: { latest: 3948, releasedAt: '2026-12-31T05:23:42.000Z', minSupported: 0 },
      android: { latest: 3948, releasedAt: '2026-12-31T14:28:21.000Z', minSupported: 0 },
    })
  })
})

test('the worker uses nothing outside worker/ and shared/: the site is put online with these two folders alone', () => {
  const root = resolve(import.meta.dir, '..')
  const seen = new Set<string>()
  const read = (file: string): void => {
    if (seen.has(file)) return
    seen.add(file)
    for (const { path } of new Bun.Transpiler({ loader: 'ts' }).scanImports(readFileSync(file, 'utf8'))) {
      if (path.startsWith('.')) read(Bun.resolveSync(path, resolve(file, '..')))
    }
  }
  read(join(root, 'worker/app.ts'))
  expect([...seen].map((file) => relative(root, file)).filter((file) => !/^(worker|shared)\//.test(file))).toEqual([])
})

test('/admin, /admin/*, and /api/admin/* proxy directly to new.rooftop.gg so backend enforces auth before emitting any admin shell or assets', async () => {
  const upstream: { url: string; fwdHost: string | null; cookie: string | null }[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request) => {
    const req = input instanceof Request ? input : new Request(String(input))
    upstream.push({ url: req.url, fwdHost: req.headers.get('x-forwarded-host'), cookie: req.headers.get('cookie') })
    if (req.url.endsWith('/admin/admin.js')) return new Response('Unauthorized', { status: 401 })
    if (req.url.includes('/api/admin/me')) return Response.json({ status: 'signed_out', aud: 'rooftop.gg' })
    return new Response('<!doctype html><div id="door"></div><script defer src="/admin/door.js"></script>', {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    })
  }) as typeof fetch
  let assetTouched = false
  const assetEnv = {
    ASSETS: {
      fetch: async () => {
        assetTouched = true
        return new Response('should never serve unprotected admin static assets', { status: 500 })
      },
    },
  } as never
  try {
    const htmlRes = await worker.fetch(new Request('https://rooftop.gg/admin'), assetEnv)
    expect(htmlRes.status).toBe(200)
    expect(await htmlRes.text()).toContain('/admin/door.js')

    const spaRes = await worker.fetch(new Request('https://rooftop.gg/admin/users/alice.smith', { headers: { cookie: 'rt_admin=abc' } }), assetEnv)
    expect(spaRes.status).toBe(200)

    const unauthJs = await worker.fetch(new Request('https://rooftop.gg/admin/admin.js'), assetEnv)
    expect(unauthJs.status).toBe(401)

    const apiRes = await worker.fetch(new Request('https://rooftop.gg/api/admin/me'), assetEnv)
    expect(apiRes.status).toBe(200)
    expect(assetTouched).toBe(false)
    expect(upstream).toEqual([
      { url: 'https://new.rooftop.gg/admin', fwdHost: 'rooftop.gg', cookie: null },
      { url: 'https://new.rooftop.gg/admin/users/alice.smith', fwdHost: 'rooftop.gg', cookie: 'rt_admin=abc' },
      { url: 'https://new.rooftop.gg/admin/admin.js', fwdHost: 'rooftop.gg', cookie: null },
      { url: 'https://new.rooftop.gg/api/admin/me', fwdHost: 'rooftop.gg', cookie: null },
    ])

    // Self-hosted fork: ADMIN_UPSTREAM routes /admin to configured HTTPS origin; unset falls back to https://new.<host>; invalid non-HTTPS fails closed (503).
    upstream.length = 0
    await worker.fetch(new Request('https://chat.example.org/admin'), {
      ...assetEnv,
      ADMIN_UPSTREAM: 'https://origin.example.org',
    } as never)
    await worker.fetch(new Request('https://chat.example.org/admin'), assetEnv)
    const badRes = await worker.fetch(new Request('https://chat.example.org/admin'), {
      ...assetEnv,
      ADMIN_UPSTREAM: 'http://169.254.169.254',
    } as never)
    expect(badRes.status).toBe(503)
    expect(upstream.map((u) => u.url)).toEqual([
      'https://origin.example.org/admin',
      'https://new.chat.example.org/admin',
    ])

    // Forged proxy/internal headers are stripped by the explicit allowlist before hitting the backend origin.
    let seenHeaders: Headers | null = null
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const req = input instanceof Request ? input : new Request(input)
      seenHeaders = req.headers
      return new Response('ok', { status: 200 })
    }) as typeof fetch
    await worker.fetch(new Request('https://rooftop.gg/api/admin/me', {
      headers: {
        cookie: 'rt_admin=ok',
        origin: 'https://rooftop.gg',
        'x-forwarded-for': '1.2.3.4',
        'x-real-ip': '5.6.7.8',
        'x-evil-header': 'spoof',
      },
    }), { ...assetEnv, CF_ACCESS_CLIENT_ID: 'cid', CF_ACCESS_CLIENT_SECRET: 'csec' } as never)
    expect(seenHeaders!.get('cookie')).toBe('rt_admin=ok')
    expect(seenHeaders!.get('origin')).toBe('https://rooftop.gg')
    expect(seenHeaders!.get('x-forwarded-host')).toBe('rooftop.gg')
    expect(seenHeaders!.get('x-forwarded-proto')).toBe('https')
    expect(seenHeaders!.get('cf-access-client-id')).toBe('cid')
    expect(seenHeaders!.get('x-forwarded-for')).toBeNull()
    expect(seenHeaders!.get('x-real-ip')).toBeNull()
    expect(seenHeaders!.get('x-evil-header')).toBeNull()
  } finally {
    globalThis.fetch = real
  }
})

test('regional composite slugs (e.g. guild.ap) resolve invite metadata and legacy /app/s redirects while rejecting deeper subdomains', async () => {
  const real = globalThis.fetch
  const requested: string[] = []
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requested.push(url)
      return Response.json({ name: 'Tokyo Raid', about: 'Asia squad' })
    }) as typeof fetch

    const html = '<!doctype html><html><head><title>Rooftop</title></head><body></body></html>'
    const assetEnv = { ASSETS: { fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }) } }

    const redir = await worker.fetch(new Request('https://rooftop.gg/app/s/tokyo-raid.ap/lobby'), assetEnv)
    expect(redir.status).toBe(302)
    expect(redir.headers.get('location')).toBe('https://rooftop.gg/i/tokyo-raid.ap')

    const inv = await worker.fetch(new Request('https://rooftop.gg/i/tokyo-raid.ap'), assetEnv)
    expect(inv.status).toBe(200)
    expect(requested).toEqual(['https://tokyo-raid.ap.rooftop.gg/api/info'])

    requested.length = 0
    await worker.fetch(new Request('https://rooftop.gg/i/a.b.c'), assetEnv)
    expect(requested).toEqual([])
  } finally {
    globalThis.fetch = real
  }
})
