import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { start } from '../host/start'
import { folder } from '../tests/testkit'
import { openAccountService } from './service'
import { countryOf, shortLangTag, signupLang } from './signup-alert'

test('shortLangTag keeps the primary language, and the region or script only for pt and zh', () => {
  expect(shortLangTag('ja')).toBe('ja')
  expect(shortLangTag('es-ES')).toBe('es')
  expect(shortLangTag('en-US;q=0.9')).toBe('en')
  expect(shortLangTag('pt-br')).toBe('pt-BR')
  expect(shortLangTag('pt_PT')).toBe('pt-PT')
  expect(shortLangTag('zh-hant-TW')).toBe('zh-Hant')
  expect(shortLangTag('es-419')).toBe('es')
  expect(shortLangTag('*')).toBe('')
  expect(shortLangTag('<script>')).toBe('')
  expect(shortLangTag(null)).toBe('')
})

test('signupLang prefers Accept-Language, then x-lang, then the account setting', () => {
  const req = (headers: Record<string, string>) => new Request('http://x/account', { headers })
  expect(signupLang(req({ 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.8', 'x-lang': 'en' }), 'fr')).toBe('pt-BR')
  expect(signupLang(req({ 'accept-language': '*, ko-KR;q=0.5' }), 'en')).toBe('ko')
  expect(signupLang(req({ 'x-lang': 'ja' }), 'en')).toBe('ja')
  expect(signupLang(req({}), 'fr')).toBe('fr')
  expect(signupLang(req({}), null)).toBe('')
})

test('countryOf reads the country code ending a trusted edge location', () => {
  expect(countryOf('Paris, FR')).toBe('FR')
  expect(countryOf('JP')).toBe('JP')
  expect(countryOf('Gdansk Lodz, PL')).toBe('PL')
  expect(countryOf('')).toBe('')
  expect(countryOf('Somewhere, XYZ')).toBe('')
})

test('signupOrigins gives the source and the country of the earliest session, and leaves unnamed accounts out', () => {
  const dataDir = folder()
  const service = openAccountService({ dataDir, autoGenerateKey: true, domain: 'guild.test' })!
  const db = new Database(join(dataDir, 'accounts.db'))
  try {
    const user = db.query('INSERT INTO account_users (id, email, name, created_at, utm_source) VALUES (?, ?, ?, ?, ?)')
    user.run('a', 'a@example.com', 'Hanako', 1000, 'x')
    user.run('b', 'b@example.com', 'Direct', 2000, null)
    user.run('c', 'c@example.com', null, 3000, 'x')
    const session = db.query('INSERT INTO account_sessions (token, user_id, location, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    session.run('t2', 'a', 'Paris, FR', 1500, 9e15)
    session.run('t1', 'a', 'Osaka, JP', 1100, 9e15)
    session.run('t3', 'b', '', 2100, 9e15)
    expect(service.signupOrigins().sort((x, y) => x.at - y.at)).toEqual([
      { account: 'a', at: 1000, source: 'x', country: 'JP' },
      { account: 'b', at: 2000, source: '', country: '' },
    ])
  } finally {
    db.close()
    service.close()
  }
})

test('New account alert names the proxied visitor country, Source and browser Lang, and ignores spoofed geo on direct requests', async () => {
  const alerts: Record<string, unknown>[] = []
  const hook = Bun.serve({
    port: 0,
    fetch: async (req) => {
      alerts.push(await req.json() as Record<string, unknown>)
      return new Response(null, { status: 201 })
    },
  })
  const previousUrl = process.env.ZENHOOK_ACTIVITY_URL
  process.env.ZENHOOK_ACTIVITY_URL = `http://127.0.0.1:${hook.port}/hook`
  const sentMails: { to: string; subject: string }[] = []
  const proxySecret = 'proxy-secret-signup-alert'
  const srv = start({
    port: 0,
    data: folder(),
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async (to, subject) => { sentMails.push({ to, subject }) },
    accountService: { proxySecret, checkMx: async () => true },
  })

  try {
    const base = `http://127.0.0.1:${srv.port}`
    const req = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { host: 'new.guild.test', origin: 'https://guild.test', 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      })
    const signIn = async (email: string, headers: Record<string, string>): Promise<string> => {
      expect((await req('/account/auth/email-otp/send-verification-otp', { email }, headers)).status).toBe(200)
      const code = sentMails.findLast((m) => m.to === email)?.subject.match(/\b(\d{6})\b/)?.[1]
      const res = await req('/account/auth/sign-in/email-otp', { email, otp: code }, headers)
      expect(res.status).toBe(200)
      return `rooftop.session_token=${(await res.json() as { token: string }).token}`
    }
    const waitAlert = async (count: number) => {
      for (let i = 0; i < 100 && alerts.length < count; i++) await Bun.sleep(20)
      expect(alerts.length).toBe(count)
      return alerts[count - 1]!
    }

    // Through the edge proxy: country from x-rooftop-geo, Source from the forwarded UTM, Lang from the browser.
    const proxied = {
      'x-rooftop-proxy-secret': proxySecret,
      'x-rooftop-client-ip': '203.0.113.7',
      'x-rooftop-geo': 'Osaka, JP',
      'x-rooftop-public-origin': 'https://guild.test',
      'x-rooftop-utm': JSON.stringify({ source: 'x', medium: 'social', campaign: 'launch' }),
      'accept-language': 'ja-JP,ja;q=0.9,en;q=0.8',
    }
    const proxiedCookie = await signIn('proxied@example.com', proxied)
    expect((await req('/account', { name: 'Hanako', lang: 'en' }, { ...proxied, cookie: proxiedCookie })).status).toBe(200)
    const first = await waitAlert(1)
    expect(first.title).toBe('Rooftop · New account')
    expect(first.actor).toEqual({ name: 'Hanako', location: 'JP' })
    expect(first.message).toContain('signed up on Rooftop via x')
    const fields = first.fields as { label: string; value: string }[]
    expect(fields.find((f) => f.label === 'Source')?.value).toBe('x (social)')
    expect(fields.find((f) => f.label === 'Lang')?.value).toBe('ja')
    expect(JSON.stringify(first)).not.toContain('203.0.113.7')
    expect(JSON.stringify(first)).not.toContain('Osaka')

    // Direct request with spoofed proxy headers: geo and UTM are ignored, the actor stays a plain name.
    const spoofed = {
      'x-rooftop-proxy-secret': 'wrong-secret',
      'x-rooftop-geo': 'Nowhere, XX',
      'x-rooftop-utm': JSON.stringify({ source: 'spoof' }),
      'accept-language': 'es-ES,es;q=0.9',
    }
    const directCookie = await signIn('direct@example.com', spoofed)
    expect((await req('/account', { name: 'Direct' }, { ...spoofed, cookie: directCookie })).status).toBe(200)
    const second = await waitAlert(2)
    expect(second.actor).toBe('Direct')
    const directFields = second.fields as { label: string; value: string }[]
    expect(directFields.find((f) => f.label === 'Source')).toBeUndefined()
    expect(directFields.find((f) => f.label === 'Lang')?.value).toBe('es')
    expect(JSON.stringify(second)).not.toContain('XX')
  } finally {
    await srv.stop()
    hook.stop(true)
    if (previousUrl === undefined) delete process.env.ZENHOOK_ACTIVITY_URL
    else process.env.ZENHOOK_ACTIVITY_URL = previousUrl
  }
})
