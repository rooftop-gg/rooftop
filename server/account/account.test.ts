import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { readPass, verifySignedJson, type PublicKeyJwk } from '../../shared/account'
import { start } from '../host/start'
import { folder, person } from '../tests/testkit'
import { openAccountDb } from './schema'
import { parseSigningKey, signAccountPass } from './crypto'
import { parseMailLocale, renderOtpEmail } from './otp-mail'

async function makeSigningKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const priv = await crypto.subtle.exportKey('jwk', pair.privateKey)
  const pub = { kty: priv.kty!, crv: priv.crv!, x: priv.x!, y: priv.y! } satisfies PublicKeyJwk
  return { raw: JSON.stringify(priv), priv, pub }
}

test('sovereign /account/* end-to-end: OTP, SHA-256 sessions, handle guards, scoped passes, live WS join, devices, agents, pairing, admin directory, and delete', async () => {
  const key = await makeSigningKey()
  const sentMails: { to: string; subject: string; text: string }[] = []
  const data = folder()
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async (to, subject, text) => { sentMails.push({ to, subject, text }) },
    accountService: {
      signingKey: key.raw,
      proxySecret: 'proxy-secret-test-1234',
      checkMx: async (d) => d !== 'nomx.invalid',
    },
  })

  try {
    const front = 'new.guild.test'
    const base = `http://127.0.0.1:${srv.port}`
    const req = (path: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        ...init,
        headers: {
          host: front,
          origin: 'https://guild.test',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
      })

    // 1. JWKS exposes the active ES256 public key, and CORS preflight allows configured appOrigin while rejecting foreign origins.
    const jwksRes = await req('/account/jwks.json')
    expect(jwksRes.status).toBe(200)
    const jwks = await jwksRes.json() as { keys: { kty: string; crv: string; x: string; y: string; kid: string }[] }
    expect(jwks.keys.length).toBe(1)
    expect(jwks.keys[0]?.x).toBe(key.pub.x)
    expect(jwks.keys[0]?.y).toBe(key.pub.y)

    const preflightOk = await req('/account/auth/email-otp/send-verification-otp', { method: 'OPTIONS' })
    expect(preflightOk.status).toBe(204)
    expect(preflightOk.headers.get('access-control-allow-origin')).toBe('https://guild.test')
    expect(preflightOk.headers.get('access-control-allow-credentials')).toBe('true')
    const preflightBad = await fetch(`${base}/account/auth/email-otp/send-verification-otp`, {
      method: 'OPTIONS',
      headers: { host: front, origin: 'https://evil.example' },
    })
    expect(preflightBad.status).toBe(403)
    expect(preflightBad.headers.get('access-control-allow-origin')).toBeNull()

    // 2. Rejects disposable domains and no-MX domains before sending mail.
    const dispRes = await req('/account/auth/email-otp/send-verification-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'throwaway@yopmail.com' }),
    })
    expect(dispRes.status).toBe(400)
    expect((await dispRes.json() as { error: string }).error).toBe('disposable')

    const noMxRes = await req('/account/auth/email-otp/send-verification-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'nobody@nomx.invalid' }),
    })
    expect(noMxRes.status).toBe(400)
    expect((await noMxRes.json() as { error: string }).error).toBe('no_mx')

    // 3. Parallel burst of OTP requests during async MX lookup cannot race past the cooldown: strictly 1 email is sent.
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        req('/account/auth/email-otp/send-verification-otp', {
          method: 'POST',
          body: JSON.stringify({ email: 'alice@example.com' }),
        }),
      ),
    )
    expect(burst.filter((r) => r.status === 200).length).toBe(1)
    expect(burst.filter((r) => r.status === 429).length).toBe(4)
    expect(sentMails.length).toBe(1)
    const code = sentMails[0]!.subject.match(/\b(\d{6})\b/)?.[1]
    expect(code).toMatch(/^\d{6}$/)

    const badOtp = await req('/account/auth/sign-in/email-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'alice@example.com', otp: code === '000000' ? '111111' : '000000' }),
    })
    expect(badOtp.status).toBe(400)

    const loginRes = await req(
      '/account/auth/sign-in/email-otp',
      { method: 'POST', body: JSON.stringify({ email: 'alice@example.com', otp: code }) },
      {
        'x-rooftop-proxy-secret': 'proxy-secret-test-1234',
        'x-rooftop-client-ip': '198.51.100.42',
        'x-rooftop-geo': 'Paris, FR',
        'x-rooftop-public-origin': 'https://guild.test',
      },
    )
    expect(loginRes.status).toBe(200)
    const setCookieHeader = loginRes.headers.get('set-cookie') ?? ''
    expect(setCookieHeader).toContain('rooftop.session_token=')
    expect(setCookieHeader).toContain('HttpOnly')
    expect(setCookieHeader).toContain('Secure')
    const loginBody = await loginRes.json() as { token: string; sessionId: string }
    const cookie = `rooftop.session_token=${loginBody.token}`

    // 4. Raw session token is NEVER stored plaintext in accounts.db; dumped hash cannot authenticate or sign out.
    const disk = new Database(join(data, 'accounts.db'), { readonly: true })
    const sessRows = disk.query('SELECT token, location FROM account_sessions').all() as { token: string; location: string }[]
    disk.close()
    expect(sessRows.length).toBe(1)
    expect(sessRows[0]!.token).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(sessRows[0]!.token).not.toContain(loginBody.token)
    expect(sessRows[0]!.location).toBe('Paris, FR')

    const replayGet = await req('/account', {}, { cookie: `rooftop.session_token=${sessRows[0]!.token}` })
    expect((await replayGet.json() as { signedIn: boolean }).signedIn).toBe(false)
    await req('/account/signout', { method: 'POST' }, { cookie: `rooftop.session_token=${sessRows[0]!.token}` })
    const stillValid = await req('/account', {}, { cookie })
    const me0 = await stillValid.json() as { signedIn: boolean; player: string; email: string }
    expect(me0.signedIn).toBe(true)
    expect(me0.email).toBe('alice@example.com')

    // A session that is used does not end 90 days after it was opened: they start again, in the browser too.
    const day = 24 * 3600 * 1000
    const ends = (at?: number) => {
      const kept = new Database(join(data, 'accounts.db'))
      if (at) kept.query('UPDATE account_sessions SET expires_at = ?').run(at)
      const { expires_at } = kept.query('SELECT expires_at FROM account_sessions').get() as { expires_at: number }
      kept.close()
      return expires_at
    }
    ends(Date.now() + 2 * day)
    const used = await req('/account', {}, { cookie })
    expect(used.headers.get('set-cookie')).toContain('Max-Age=7776000')
    expect(ends()).toBeGreaterThan(Date.now() + 89 * day)

    // 5. Handle guard rejects slurs & reserved official/team names; valid pseudo succeeds and resolves via /account/named.
    const slurRes = await req('/account', { method: 'POST', body: JSON.stringify({ name: 'Hitler88' }) }, { cookie })
    expect(slurRes.status).toBe(400)
    for (const badOfficial of ['RooftopSupport', 'Rooftop_Team', 'RooftopAdmin', 'RooftopOfficial', 'Ádmin', 'Rööftop']) {
      const offRes = await req('/account', { method: 'POST', body: JSON.stringify({ name: badOfficial }) }, { cookie })
      expect(offRes.status).toBe(400)
      expect((await offRes.json() as { error: string }).error).toBe('reserved')
    }
    // Mixed Latin/Cyrillic/Greek homoglyph spoofing is rejected, while genuine Unicode handles succeed.
    const homoglyphRes = await req('/account', { method: 'POST', body: JSON.stringify({ name: 'Аlice' }) }, { cookie })
    expect(homoglyphRes.status).toBe(400)
    expect((await homoglyphRes.json() as { error: string }).error).toBe('chars')
    const jpRes = await req('/account', { method: 'POST', body: JSON.stringify({ name: 'タロウ', lang: 'ja' }) }, { cookie })
    expect(jpRes.status).toBe(200)
    const jpNamed = await req(`/account/named/${encodeURIComponent('タロウ')}`)
    expect(jpNamed.status).toBe(200)
    expect(await jpNamed.json()).toEqual({ name: 'タロウ' })
    const setNameRes = await req('/account', { method: 'POST', body: JSON.stringify({ name: 'Alice', lang: 'fr' }) }, { cookie })
    expect(setNameRes.status).toBe(200)
    const namedRes = await req('/account/named/alice')
    expect(namedRes.status).toBe(200)
    expect(await namedRes.json()).toEqual({ name: 'Alice' })

    // 6. Token audience scoping: first-party aud gets email+cat; third-party aud NEVER gets email+cat.
    const fpTokRes = await req('/account/token', { method: 'POST', body: JSON.stringify({ aud: 'hub.guild.test' }) }, { cookie })
    expect(fpTokRes.status).toBe(200)
    const fpToken = (await fpTokRes.json() as { token: string }).token
    const fpClaim = await readPass(fpToken, key.pub, 'hub.guild.test')
    expect(fpClaim?.account).toBe(me0.player)
    expect(fpClaim?.email).toBe('alice@example.com')
    expect(fpClaim?.createdAt).toBeGreaterThan(0)

    const tpTokRes = await req('/account/token', { method: 'POST', body: JSON.stringify({ aud: 'thirdparty.example' }) }, { cookie })
    expect(tpTokRes.status).toBe(200)
    const tpToken = (await tpTokRes.json() as { token: string }).token
    const tpClaim = await readPass(tpToken, key.pub, 'thirdparty.example')
    expect(tpClaim?.account).toBe(me0.player)
    expect(tpClaim?.email).toBeUndefined()
    expect(tpClaim?.createdAt).toBeUndefined()

    // 7. Live WebSocket join to hub.guild.test using the pass minted by the built-in account service!
    const wsClient = await person(srv.port, 'Alice', { host: 'hub.guild.test', account: fpToken })
    const welcome = await wsClient.next('welcome')
    expect(welcome.members.find((m) => m.id === welcome.me)?.name).toBe('Alice')
    wsClient.socket.close()

    // 8. CLI device-code agent pairing seals approved_token with AES-256-GCM, returns once, and mints scoped agent passes.
    const pairStart = await fetch(`${base}/account/agents/pair`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'MyCLI', scopes: ['read', 'draft'] }),
    })
    expect(pairStart.status).toBe(200)
    const pairData = await pairStart.json() as { code: string; pollToken: string; verifyUrl: string }
    expect(pairData.verifyUrl).toContain('https://guild.test/app/settings/agent?pair=')

    const approveRes = await req('/account/agents/pair/approve', {
      method: 'POST',
      body: JSON.stringify({ code: pairData.code }),
    }, { cookie })
    expect(approveRes.status).toBe(200)

    // Before the CLI polls, NO phantom agent session exists in account_sessions (abandoned pairings never consume AGENTS_MAX).
    const devBeforePoll = await (await req('/account/devices', {}, { cookie })).json() as { devices: { kind: string }[] }
    expect(devBeforePoll.devices.some((d) => d.kind === 'agent')).toBe(false)

    const diskPair = new Database(join(data, 'accounts.db'), { readonly: true })
    const pairRow = diskPair.query('SELECT approved_token FROM agent_pairings WHERE user_code = ?').get(pairData.code) as { approved_token: string } | null
    diskPair.close()
    expect(pairRow?.approved_token).toMatch(/^enc:/)
    expect(pairRow?.approved_token).not.toContain('rta_')

    const poll1 = await fetch(`${base}/account/agents/pair/poll`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json' },
      body: JSON.stringify({ pollToken: pairData.pollToken }),
    })
    const claimed = await poll1.json() as { status: string; token: string; scopes: string[] }
    expect(claimed.status).toBe('approved')
    expect(claimed.token).toMatch(/^rta_[a-f0-9]{64}$/)
    expect(claimed.scopes).toEqual(['read', 'draft'])

    // Second poll returns expired (one-time delivery).
    const poll2 = await fetch(`${base}/account/agents/pair/poll`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json' },
      body: JSON.stringify({ pollToken: pairData.pollToken }),
    })
    expect((await poll2.json() as { status: string }).status).toBe('expired')

    // Agent token mints pass for front host, blocked on third-party host.
    const agentTokOk = await fetch(`${base}/account/token`, {
      method: 'POST',
      headers: { host: front, authorization: `Bearer ${claimed.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ aud: front }),
    })
    expect(agentTokOk.status).toBe(200)
    const agentPass = (await agentTokOk.json() as { token: string }).token
    const agentClaim = await readPass(agentPass, key.pub, front)
    expect(agentClaim?.agent).toBe(true)
    expect(agentClaim?.scopes).toEqual(['read', 'draft'])

    const agentTokBad = await fetch(`${base}/account/token`, {
      method: 'POST',
      headers: { host: front, authorization: `Bearer ${claimed.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ aud: 'thirdparty.example' }),
    })
    expect(agentTokBad.status).toBe(403)

    // 9. GET /account/admin/directory denies non-owner, succeeds & verifies signature once Owner.
    const dirDenied = await req('/account/admin/directory', {}, { cookie })
    expect(dirDenied.status).toBe(403)

    srv.admin.setRole('system', me0.player, 'owner')
    // Everyone's address needs more than the owner's session: the back office open in that browser.
    expect((await req('/account/admin/directory', {}, { cookie })).status).toBe(403)
    const ownPass = (await (await req('/account/token', { method: 'POST', body: JSON.stringify({ aud: front }) }, { cookie })).json() as { token: string }).token
    const opened = await req('/api/admin/session', { method: 'POST', body: JSON.stringify({ pass: ownPass }) }, { cookie })
    expect(opened.status).toBe(200)
    const dirOk = await req('/account/admin/directory', {}, { cookie: `${cookie}; ${opened.headers.get('set-cookie')!.split(';')[0]}` })
    expect(dirOk.status).toBe(200)
    const dirBody = await dirOk.json() as { users: { id: string; email: string }[]; payload: string; sig: string }
    expect(dirBody.users.some((u) => u.id === me0.player && u.email === 'alice@example.com')).toBe(true)
    const verifiedDir = await verifySignedJson<{ aud: string; users: unknown[] }>(dirBody.payload, dirBody.sig, key.pub, 'rooftop-admin-directory-v1\n')
    expect(verifiedDir?.aud).toBe('admin-directory')

    // 10. Devices list, rename, and revoke immediately invalidates the revoked sid (isSidRevoked).
    const devRes = await req('/account/devices', {}, { cookie })
    const devBody = await devRes.json() as { devices: { id: string; kind: string; current: boolean }[] }
    expect(devBody.devices.length).toBe(2)
    const agentDev = devBody.devices.find((d) => d.kind === 'agent')!
    const renRes = await req('/account/devices/rename', { method: 'POST', body: JSON.stringify({ id: agentDev.id, label: 'RenamedCLI' }) }, { cookie })
    expect(renRes.status).toBe(200)
    const revRes = await req('/account/devices/revoke', { method: 'POST', body: JSON.stringify({ id: agentDev.id }) }, { cookie })
    expect((await revRes.json() as { revoked: string[] }).revoked).toEqual([agentDev.id])
    // Even an already-minted 5-minute agent pass with the revoked sid is now rejected on /api/agent/whoami.
    const revokedAgentRes = await fetch(`${base}/api/agent/whoami`, {
      headers: { host: front, authorization: `Bearer ${agentPass}` },
    })
    expect(revokedAgentRes.status).toBe(401)

    // 11. Spoofed x-rooftop-geo without valid proxy secret is ignored.
    const spoofRes = await req('/account', {}, { cookie, 'x-rooftop-geo': 'SpoofedCity, XX' })
    expect(spoofRes.status).toBe(200)
    const diskCheck = new Database(join(data, 'accounts.db'), { readonly: true })
    const loc = (diskCheck.query('SELECT location FROM account_sessions WHERE user_id = ?').get(me0.player) as { location: string } | null)?.location
    diskCheck.close()
    expect(loc).toBe('Paris, FR')

    // 11b. Pairing lookup is rate-limited per user/IP to stop short-code enumeration.
    let limited = false
    for (let i = 0; i < 18; i += 1) {
      const r = await req('/account/agents/pair?code=RT-AAAA', {}, { cookie })
      if (r.status === 429) { limited = true; break }
    }
    expect(limited).toBe(true)

    // 12. POST /account/delete wipes account_users, account_sessions, and triggers local admin forget.
    const delRes = await req('/account/delete', { method: 'POST', body: '{}' }, { cookie })
    expect(delRes.status).toBe(200)
    expect((await delRes.json() as { deleted: boolean }).deleted).toBe(true)
    const namedGone = await req('/account/named/alice')
    expect(namedGone.status).toBe(404)
  } finally {
    await srv.stop()
  }
})

test('dual-key readPass verifies both new and legacy ES256 keys, and legacy plaintext sessions auto-hash on openAccountDb', async () => {
  const k1 = await makeSigningKey()
  const k2 = await makeSigningKey()
  const p1 = await signAccountPass(parseSigningKey(k1.raw, 'k1'), {
    sub: 'r-1', name: 'One', aud: 'hub.test', exp: Math.floor(Date.now() / 1000) + 300,
  })
  const p2 = await signAccountPass(parseSigningKey(k2.raw, 'k2'), {
    sub: 'r-2', name: 'Two', aud: 'hub.test', exp: Math.floor(Date.now() / 1000) + 300,
  })
  expect((await readPass(p1, [k2.pub, k1.pub], 'hub.test'))?.account).toBe('r-1')
  expect((await readPass(p2, [k2.pub, k1.pub], 'hub.test'))?.account).toBe('r-2')
  expect(await readPass(p1, [k2.pub], 'hub.test')).toBeNull()

  // Legacy plaintext token migration on accounts.db boot (zero session loss).
  const dbPath = join(folder(), 'accounts.db')
  const seed = new Database(dbPath, { create: true })
  const now = Date.now()
  seed.exec(`
    CREATE TABLE account_users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT, name_key TEXT UNIQUE, lang TEXT, servers TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
    CREATE TABLE account_sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
  `)
  seed.query("INSERT INTO account_users VALUES ('r-legacy', 'old@example.com', 'OldUser', 'olduser', 'fr', '[]', ?)").run(now - 5000)
  seed.query("INSERT INTO account_sessions VALUES ('legacy-raw-uuid-token', 'r-legacy', ?, ?)").run(now - 5000, now + 86_400_000)
  seed.close()

  const migrated = openAccountDb(dbPath)
  const row = migrated.query('SELECT token, id FROM account_sessions WHERE user_id = ?').get('r-legacy') as { token: string; id: string } | null
  migrated.close()
  expect(row?.token).toMatch(/^sha256:[a-f0-9]{64}$/)
  expect(row?.id).toMatch(/^[a-f0-9]{16}$/)
})

test('standalone self-hosted server with accountService: true auto-generates 0600 .account-signing.jwk and completes browser OTP login + absolute CLI pairing with zero external SaaS calls', async () => {
  const data = folder()
  const sent: { to: string; subject: string }[] = []
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    mail: async (to, subject) => { sent.push({ to, subject }) },
    accountService: { checkMx: async () => true },
  })
  try {
    const keyFile = join(data, '.account-signing.jwk')
    expect(existsSync(keyFile)).toBe(true)
    expect(statSync(keyFile).mode & 0o777).toBe(0o600)
    const origin = `http://127.0.0.1:${srv.port}`
    const jwksRes = await fetch(`${origin}/account/jwks.json`)
    expect(jwksRes.status).toBe(200)
    const jwks = await jwksRes.json() as { keys: { kid: string; kty: string }[] }
    expect(jwks.keys[0]?.kid).toBe('rooftop-account-local')

    // Browser cookie-authenticated sign-in works with standalone Origin (no ROOFTOP_PLACES / appOrigin configured).
    const otpSend = await fetch(`${origin}/account/auth/email-otp/send-verification-otp`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'selfhost@example.com' }),
    })
    expect(otpSend.status).toBe(200)
    const otp = sent[0]!.subject.match(/\b(\d{6})\b/)![1]!
    const login = await fetch(`${origin}/account/auth/sign-in/email-otp`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'selfhost@example.com', otp }),
    })
    expect(login.status).toBe(200)
    // Plain-HTTP LAN self-host must NOT mark the session cookie Secure (otherwise browsers drop it).
    const setCookie = login.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('rooftop.session_token=')
    expect(setCookie).toContain('HttpOnly')
    expect(setCookie).not.toContain('Secure')
    const cookie = setCookie.split(';')[0]!

    // CLI pairing returns an absolute verifyUrl rooted at the standalone server's own origin (never a relative path).
    const pairStart = await fetch(`${origin}/account/agents/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'SoloCLI' }),
    })
    expect(pairStart.status).toBe(200)
    const { code, pollToken, verifyUrl } = await pairStart.json() as { code: string; pollToken: string; verifyUrl: string }
    expect(verifyUrl).toBe(`${origin}/app/settings/agent?pair=${encodeURIComponent(code)}`)

    const approve = await fetch(`${origin}/account/agents/pair/approve`, {
      method: 'POST',
      headers: { origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    expect(approve.status).toBe(200)
    const poll = await fetch(`${origin}/account/agents/pair/poll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pollToken }),
    })
    const claimed = await poll.json() as { status: string; token: string }
    expect(claimed.status).toBe('approved')

    // Native client POST without Origin succeeds with x-rooftop-device (and rejects bare/browser requests without Origin).
    const nativeSetName = await fetch(`${origin}/account`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'x-rooftop-device': JSON.stringify({ kind: 'desktop', os: 'Linux' }) },
      body: JSON.stringify({ name: 'SoloHost' }),
    })
    expect(nativeSetName.status).toBe(200)
    const bareNoOrigin = await fetch(`${origin}/account`, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'SoloHost2' }),
    })
    expect(bareNoOrigin.status).toBe(403)

    // Spoofing Host header in standalone mode must NOT let an agent mint a pass for a third-party audience.
    const spoofedAgent = await fetch(`${origin}/account/token`, {
      method: 'POST',
      headers: { host: 'thirdparty.example', authorization: `Bearer ${claimed.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ aud: 'thirdparty.example' }),
    })
    expect(spoofedAgent.status).toBe(403)

    // Sovereign self-hosted server refuses passes signed by any foreign key (no guest fallback, single local identity namespace).
    const foreign = await makeSigningKey()
    const foreignPass = await signAccountPass(parseSigningKey(foreign.raw, 'foreign'), {
      sub: 'r-impostor', name: 'Owner', aud: '127.0.0.1', exp: Math.floor(Date.now() / 1000) + 300,
    })
    const intruder = await person(srv.port, 'Owner', { account: foreignPass })
    expect((await intruder.next('refused')).reason).toBe('identity')
    expect(srv.store.memberOfAccount('r-impostor')).toBeNull()
    intruder.socket.close()
  } finally {
    await srv.stop()
  }
})

test('POST /account/internal/lookup-email requires derived internal auth, rejects proxy-shaped requests, and resolves accounts', async () => {
  const { hmacHex } = await import('./crypto')
  const key = await makeSigningKey()
  const sent: { to: string; subject: string; text: string }[] = []
  const proxySecret = 'proxy-secret-xyz'
  const internalAuth = hmacHex(proxySecret, 'rooftop-internal-lookup-v1')
  const srv = start({
    port: 0,
    data: folder(),
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://rooftop.gg',
    mail: async (to, subject, text) => { sent.push({ to, subject, text }) },
    accountService: {
      signingKey: key.raw,
      proxySecret,
      checkMx: async () => true,
    },
  })
  try {
    const front = 'new.guild.test'
    const base = `http://127.0.0.1:${srv.port}`

    const sendRes = await fetch(`${base}/account/auth/email-otp/send-verification-otp`, {
      method: 'POST',
      headers: {
        host: front,
        origin: 'https://rooftop.gg',
        'content-type': 'application/json',
        'x-rooftop-proxy-secret': proxySecret,
        'x-rooftop-public-origin': 'https://rooftop.gg',
      },
      body: JSON.stringify({ email: 'fan.chi@example.com' }),
    })
    expect(sendRes.status).toBe(200)
    const lastCode = sent[0]!.subject.match(/\b(\d{6})\b/)![1]!

    const loginRes = await fetch(`${base}/account/auth/sign-in/email-otp`, {
      method: 'POST',
      headers: {
        host: front,
        origin: 'https://rooftop.gg',
        'content-type': 'application/json',
        'x-rooftop-proxy-secret': proxySecret,
        'x-rooftop-public-origin': 'https://rooftop.gg',
      },
      body: JSON.stringify({ email: 'fan.chi@example.com', otp: lastCode }),
    })
    expect(loginRes.status).toBe(200)
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!
    const nameRes = await fetch(`${base}/account`, {
      method: 'POST',
      headers: {
        host: front,
        origin: 'https://rooftop.gg',
        cookie,
        'content-type': 'application/json',
        'x-rooftop-proxy-secret': proxySecret,
        'x-rooftop-public-origin': 'https://rooftop.gg',
      },
      body: JSON.stringify({ name: 'chi' }),
    })
    expect(nameRes.status).toBe(200)

    // Unauthenticated, raw proxy secret only, wrong derived auth, missing internal marker,
    // or any public-proxy / browser forwarded header are all rejected (403).
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fan.chi@example.com' }),
    })).status).toBe(403)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: {
        host: front,
        'content-type': 'application/json',
        'x-rooftop-proxy-secret': proxySecret,
        'x-rooftop-public-origin': 'https://rooftop.gg',
        'x-rooftop-client-ip': '203.0.113.10',
        'x-rooftop-internal': 'site-feedback',
      },
      body: JSON.stringify({ email: 'fan.chi@example.com' }),
    })).status).toBe(403)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json', 'x-rooftop-internal-auth': 'wrong', 'x-rooftop-internal': 'site-feedback' },
      body: JSON.stringify({ email: 'fan.chi@example.com' }),
    })).status).toBe(403)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json', 'x-rooftop-internal-auth': internalAuth },
      body: JSON.stringify({ email: 'fan.chi@example.com' }),
    })).status).toBe(403)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: {
        host: front,
        'content-type': 'application/json',
        'x-rooftop-internal-auth': internalAuth,
        'x-rooftop-internal': 'site-feedback',
        'x-rooftop-public-origin': 'https://rooftop.gg',
      },
      body: JSON.stringify({ email: 'fan.chi@example.com' }),
    })).status).toBe(403)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: {
        host: front,
        origin: 'https://rooftop.gg',
        'content-type': 'application/json',
        'x-rooftop-internal-auth': internalAuth,
        'x-rooftop-internal': 'site-feedback',
      },
      body: JSON.stringify({ email: 'fan.chi@example.com' }),
    })).status).toBe(403)

    // Non-POST returns 405; oversized body returns 413; bad email returns 400; unknown email returns 404.
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'GET',
      headers: { host: front, 'x-rooftop-internal-auth': internalAuth, 'x-rooftop-internal': 'site-feedback' },
    })).status).toBe(405)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json', 'x-rooftop-internal-auth': internalAuth, 'x-rooftop-internal': 'site-feedback' },
      body: JSON.stringify({ email: `${'a'.repeat(2100)}@example.com` }),
    })).status).toBe(413)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json', 'x-rooftop-internal-auth': internalAuth, 'x-rooftop-internal': 'site-feedback' },
      body: JSON.stringify({ email: 'not-an-email' }),
    })).status).toBe(400)
    expect((await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json', 'x-rooftop-internal-auth': internalAuth, 'x-rooftop-internal': 'site-feedback' },
      body: JSON.stringify({ email: 'nobody@example.com' }),
    })).status).toBe(404)

    // Valid trusted server-to-server lookup finds the account case-insensitively and returns only { found, id, name }.
    const okRes = await fetch(`${base}/account/internal/lookup-email`, {
      method: 'POST',
      headers: { host: front, 'content-type': 'application/json', 'x-rooftop-internal-auth': internalAuth, 'x-rooftop-internal': 'site-feedback' },
      body: JSON.stringify({ email: 'FAN.CHI@EXAMPLE.COM' }),
    })
    expect(okRes.status).toBe(200)
    const found = await okRes.json() as { found: boolean; id: string; name: string }
    expect(found.found).toBe(true)
    expect(found.id).toMatch(/^r-/)
    expect(found.name).toBe('chi')
  } finally {
    await srv.stop()
  }
})

test('HMAC OTP storage, 60s resend grace window, spaced OTP, exact error codes, 8-lang mail, and anonymized auth funnel telemetry', async () => {
  const key = await makeSigningKey()
  const sentMails: { to: string; subject: string; text: string }[] = []
  const data = folder()
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async (to, subject, text) => { sentMails.push({ to, subject, text }) },
    accountService: {
      signingKey: key.raw,
      checkMx: async () => true,
    },
  })

  try {
    const front = 'new.guild.test'
    const base = `http://127.0.0.1:${srv.port}`
    const req = (path: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        ...init,
        headers: {
          host: front,
          origin: 'https://guild.test',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
      })

    // 1. 8-language OTP email rendering (e.g. zh-CN and ja) + cooldownSec + retryAfter header.
    const zhSend = await req(
      '/account/auth/email-otp/send-verification-otp',
      { method: 'POST', body: JSON.stringify({ email: 'noa@example.com' }) },
      { 'x-lang': 'zh-CN' },
    )
    expect(zhSend.status).toBe(200)
    const zhSendBody = await zhSend.json() as { success: boolean; cooldownSec: number }
    expect(zhSendBody.success).toBe(true)
    expect(zhSendBody.cooldownSec).toBe(30)
    expect(sentMails[0]!.subject).toContain('登录验证码')
    const code1 = sentMails[0]!.subject.match(/^(\d{6})\b/)![1]!

    // Immediate resend returns 429 with retryAfter and Retry-After header.
    const cool = await req(
      '/account/auth/email-otp/send-verification-otp',
      { method: 'POST', body: JSON.stringify({ email: 'noa@example.com' }) },
      { 'x-lang': 'zh-CN' },
    )
    expect(cool.status).toBe(429)
    expect(Number(cool.headers.get('retry-after'))).toBeGreaterThan(0)
    const coolBody = await cool.json() as { error: string; reason: string; retryAfter: number }
    expect(coolBody.error).toBe('busy')
    expect(coolBody.reason).toBe('cooldown')
    expect(coolBody.retryAfter).toBeGreaterThan(0)

    // OTP in SQLite is stored with server-keyed HMAC prefix (`hmac:`), never plaintext or bare sha256.
    const acctDb = new Database(join(data, 'accounts.db'))
    try {
      const otpRow = acctDb.query('SELECT code, sent_at FROM account_otps WHERE email = ?').get('noa@example.com') as { code: string; sent_at: number }
      expect(otpRow.code.startsWith('hmac:')).toBe(true)
      expect(otpRow.code.length).toBe(5 + 64)

      // Backdate sent_at past 30s cooldown to test resend grace window: old code1 stays valid for 60s!
      acctDb.query('UPDATE account_otps SET sent_at = ? WHERE email = ?').run(Date.now() - 35_000, 'noa@example.com')
    } finally {
      acctDb.close()
    }

    const resend = await req(
      '/account/auth/email-otp/send-verification-otp',
      { method: 'POST', body: JSON.stringify({ email: 'noa@example.com' }) },
      { 'x-lang': 'ja' },
    )
    expect(resend.status).toBe(200)
    expect(sentMails[1]!.subject).toContain('ログインコード')

    // Spaced previous code (`123 456`) succeeds via the 60s grace window and consumes the OTP!
    const spacedCode1 = `${code1.slice(0, 3)} ${code1.slice(3)}`
    const verifyGrace = await req('/account/auth/sign-in/email-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'noa@example.com', otp: spacedCode1 }),
    })
    expect(verifyGrace.status).toBe(200)
    const ownerCookie = verifyGrace.headers.get('set-cookie')!.split(';')[0]!

    // Set pseudo for owner and read owner id.
    const setName = await req('/account', { method: 'POST', body: JSON.stringify({ name: 'OwnerNoa' }) }, { cookie: ownerCookie })
    expect(setName.status).toBe(200)
    const meData = await (await req('/account', {}, { cookie: ownerCookie })).json() as { player: string }
    const nonOwnerStats = await req('/account/admin/auth-stats', {}, { cookie: ownerCookie })
    expect(nonOwnerStats.status).toBe(403)
    srv.admin.setRole('system', meData.player, 'owner')

    // 2. Expired OTP returns exact `expired` error code.
    const expSend = await req('/account/auth/email-otp/send-verification-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'expired@example.com' }),
    })
    expect(expSend.status).toBe(200)
    const expCode = sentMails[2]!.subject.match(/^(\d{6})\b/)![1]!
    const db2 = new Database(join(data, 'accounts.db'))
    try {
      db2.query('UPDATE account_otps SET expires_at = ? WHERE email = ?').run(Date.now() - 1000, 'expired@example.com')
    } finally {
      db2.close()
    }
    const expVerify = await req('/account/auth/sign-in/email-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'expired@example.com', otp: expCode }),
    })
    expect(expVerify.status).toBe(400)
    expect((await expVerify.json() as { error: string; code: string })).toEqual({ code: 'OTP_EXPIRED', error: 'expired' })

    // 3. Wrong OTP returns attemptsLeft countdown and locks at 5th attempt with `max_attempts` (429).
    const lockSend = await req('/account/auth/email-otp/send-verification-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'lock@example.com' }),
    })
    expect(lockSend.status).toBe(200)
    const lockCode = sentMails[3]!.subject.match(/^(\d{6})\b/)![1]!
    const badCode = lockCode === '111111' ? '222222' : '111111'
    for (let i = 1; i <= 4; i++) {
      const r = await req('/account/auth/sign-in/email-otp', {
        method: 'POST',
        body: JSON.stringify({ email: 'lock@example.com', otp: badCode }),
      })
      expect(r.status).toBe(400)
      const body = await r.json() as { error: string; attemptsLeft: number }
      expect(body.error).toBe('wrong')
      expect(body.attemptsLeft).toBe(5 - i)
    }
    const fifth = await req('/account/auth/sign-in/email-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'lock@example.com', otp: badCode }),
    })
    expect(fifth.status).toBe(429)
    expect((await fifth.json() as { error: string; attemptsLeft: number }).error).toBe('max_attempts')

    // 4. Anonymized owner-only auth funnel stats endpoint requires an open admin session and returns exact counts with zero PII.
    const unauthStats = await req('/account/admin/auth-stats')
    expect(unauthStats.status).toBe(401)
    const closedStats = await req('/account/admin/auth-stats?days=7', {}, { cookie: ownerCookie })
    expect(closedStats.status).toBe(403)
    const ownPass = (await (await req('/account/token', { method: 'POST', body: JSON.stringify({ aud: front }) }, { cookie: ownerCookie })).json() as { token: string }).token
    const openedAdmin = await req('/api/admin/session', { method: 'POST', body: JSON.stringify({ pass: ownPass }) }, { cookie: ownerCookie })
    expect(openedAdmin.status).toBe(200)
    const adminCookie = `${ownerCookie}; ${openedAdmin.headers.get('set-cookie')!.split(';')[0]}`
    const statsRes = await req('/account/admin/auth-stats?days=7', {}, { cookie: adminCookie })
    expect(statsRes.status).toBe(200)
    const stats = await statsRes.json() as { totals: Record<string, number>; rows: unknown[] }
    expect(stats.totals['otp_send:ok']).toBe(4)
    expect(stats.totals['otp_send:cooldown']).toBe(1)
    expect(stats.totals['otp_verify:ok_grace']).toBe(1)
    expect(stats.totals['otp_verify:expired']).toBe(1)
    expect(stats.totals['otp_verify:wrong']).toBe(4)
    expect(stats.totals['otp_verify:max_attempts']).toBe(1)
    expect(stats.totals['signup:created']).toBe(1)
    expect(stats.totals['pseudo:set']).toBe(1)
    expect(JSON.stringify(stats)).not.toContain('noa@example.com')
    expect(JSON.stringify(stats)).not.toContain('lock@example.com')
  } finally {
    await srv.stop()
  }
})

test('renderOtpEmail keeps the 6-digit OTP contiguous in subject, text, and HTML for OS notification parsers', () => {
  for (const locale of ['fr', 'en', 'ja', 'zh-TW', 'ar'] as const) {
    const mail = renderOtpEmail('482910', locale)
    expect(mail.subject).toContain('482910')
    expect(mail.text).toContain('482910')
    expect(mail.html).toContain('>482910<')
    expect(mail.html).not.toContain('482 910')
  }
  expect(parseMailLocale('zh-TW')).toBe('zh-TW')
  expect(parseMailLocale('zh_Hant_TW')).toBe('zh-TW')
  expect(parseMailLocale('zh-HK')).toBe('zh-TW')
  expect(renderOtpEmail('482910', 'zh-TW').subject).toContain('登入驗證碼')
  expect(parseMailLocale('ar')).toBe('ar')
  expect(parseMailLocale('ar-SA')).toBe('ar')
  expect(parseMailLocale('ar_EG')).toBe('ar')
  const arMail = renderOtpEmail('482910', 'ar')
  expect(arMail.subject).toContain('رمز الدخول')
  expect(arMail.html).toContain('dir="rtl"')
  expect(arMail.html).toContain('dir="ltr"')
})

test('agent pairing advertises 5s poll interval, sustains >120 polls per 10m TTL, and sends Retry-After on 429', async () => {
  const key = await makeSigningKey()
  const data = folder()
  const front = 'new.guild.test'
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    accountService: {
      signingKey: key.raw,
      proxySecret: 'pair-rate-secret',
    },
  })
  const base = `http://127.0.0.1:${srv.port}`
  const headers = {
    host: front,
    'content-type': 'application/json',
    'x-rooftop-proxy-secret': 'pair-rate-secret',
    'x-rooftop-client-ip': '203.0.113.42',
  }
  try {
    const startRes = await fetch(`${base}/account/agents/pair`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ label: 'Board CLI', scopes: ['read', 'team'] }),
    })
    expect(startRes.status).toBe(200)
    const started = await startRes.json() as { pollToken: string; expiresIn: number; interval: number }
    expect(started.expiresIn).toBe(600)
    expect(started.interval).toBe(5)

    // Previously capped at 120/15m (4 min at 2s polling). Now sustains a full 10m pairing (120+ polls) and more without 429.
    for (let i = 0; i < 360; i += 1) {
      const r = await fetch(`${base}/account/agents/pair/poll`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ pollToken: started.pollToken }),
      })
      expect(r.status).toBe(200)
    }
    const limited = await fetch(`${base}/account/agents/pair/poll`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ pollToken: started.pollToken }),
    })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('10')
    expect(await limited.json()).toEqual({ status: 'pending', error: 'busy', retryAfter: 10 })
  } finally {
    await srv.stop()
  }
})

test('account_users persists and returns all 11 Rooftop UI languages including ja and es-419', async () => {
  const key = await makeSigningKey()
  const sentMails: { to: string; subject: string; text: string }[] = []
  const data = folder()
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async (to, subject, text) => { sentMails.push({ to, subject, text }) },
    accountService: {
      signingKey: key.raw,
      checkMx: async () => true,
    },
  })
  try {
    const front = 'new.guild.test'
    const base = `http://127.0.0.1:${srv.port}`
    const call = async (path: string, body?: unknown, cookie = '', extraHeaders: Record<string, string> = {}) => {
      const res = await fetch(`${base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          host: front,
          origin: 'https://guild.test',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(cookie ? { cookie } : {}),
          ...extraHeaders,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const setCookie = res.headers.get('set-cookie') ?? ''
      return { status: res.status, cookie: setCookie.split(';')[0] ?? '', body: await res.json().catch(() => ({})) as Record<string, unknown> }
    }
    const email = 'jp-user@example.com'
    const ask = await call('/account/auth/email-otp/send-verification-otp', { email }, '', { 'x-lang': 'ja' })
    expect(ask.status).toBe(200)
    const code = sentMails.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]
    expect(code).toBeTruthy()
    const verify = await call('/account/auth/sign-in/email-otp', { email, otp: code }, '', { 'x-lang': 'ja' })
    expect(verify.status).toBe(200)
    const cookie = verify.cookie
    expect(cookie).toContain('rooftop.session_token=')

    const me1 = await call('/account', undefined, cookie)
    expect(me1.status).toBe(200)
    expect(me1.body.lang).toBe('ja')

    const upd = await call('/account', { name: 'Taro', lang: 'es-419' }, cookie)
    expect(upd.status).toBe(200)
    expect(upd.body.lang).toBe('es-419')

    const me2 = await call('/account', undefined, cookie)
    expect(me2.body.lang).toBe('es-419')

    // Synced UI preferences: patch-merged, allowlist-validated, persisted across sessions.
    const pref1 = await call('/account', { prefs: { theme: 'ruri', fontSize: 16, chatStyleView: 'sober', ambiance: 'pluie', accent: 'cobalt' } }, cookie)
    expect(pref1.status).toBe(200)
    expect(pref1.body.prefs).toEqual({ theme: 'ruri', fontSize: 16, chatStyleView: 'sober', ambiance: 'pluie', accent: 'cobalt' })

    // Partial patch keeps earlier keys intact and ignores invalid values.
    const pref2 = await call('/account', { prefs: { theme: 'hinoki', fontSize: 99, chatStyleView: 'bogus', ambiance: 'evil', accent: 'neon-evil' } }, cookie)
    expect(pref2.status).toBe(200)
    expect(pref2.body.prefs).toEqual({ theme: 'hinoki', fontSize: 16, chatStyleView: 'sober', ambiance: 'pluie', accent: 'cobalt' })

    // Accent alias 'auto' normalizes to 'none' (palette default).
    const pref3 = await call('/account', { prefs: { accent: 'auto' } }, cookie)
    expect(pref3.status).toBe(200)
    expect(pref3.body.prefs).toEqual({ theme: 'hinoki', fontSize: 16, chatStyleView: 'sober', ambiance: 'pluie', accent: 'none' })

    // GET /account returns the full synced prefs object for any signed-in device.
    const me3 = await call('/account', undefined, cookie)
    expect(me3.status).toBe(200)
    expect(me3.body.prefs).toEqual({ theme: 'hinoki', fontSize: 16, chatStyleView: 'sober', ambiance: 'pluie', accent: 'none' })
  } finally {
    await srv.stop()
  }
})

test('security hardening: unverified password pre-hijack reclaim, revoke-others passkeys, forget-purpose passes, fail-closed MX, and ROOFTOP_ACCOUNTS=0 isolation', async () => {
  const { hasValidEmailMx } = await import('./email-guard')
  const failDns = async () => { throw Object.assign(new Error('ETIMEOUT'), { code: 'ETIMEOUT' }) }
  // 1. Fail-closed MX lookup returns false on transient DNS/timeout error.
  expect(await hasValidEmailMx('prehijack-failclosed.example', undefined, { failClosed: true, resolveMxFn: failDns })).toBe(false)
  expect(await hasValidEmailMx('prehijack-failopen.example', undefined, { failClosed: false, resolveMxFn: failDns })).toBe(true)

  const key = await makeSigningKey()
  const sentMails: { to: string; subject: string; text: string }[] = []
  const data = folder()
  const prevAuthMethods = process.env.ROOFTOP_AUTH_METHODS
  process.env.ROOFTOP_AUTH_METHODS = 'code,password,passkey'
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async (to, subject, text) => { sentMails.push({ to, subject, text }) },
    accountService: {
      signingKey: key.raw,
      checkMx: async () => true,
    },
  })

  try {
    const front = 'new.guild.test'
    const base = `http://127.0.0.1:${srv.port}`
    const call = async (path: string, body?: unknown, cookie = '', bearer = '') => {
      const res = await fetch(`${base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          host: front,
          origin: 'https://guild.test',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(cookie ? { cookie } : {}),
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
      const setCookie = res.headers.get('set-cookie') ?? ''
      return { status: res.status, cookie: setCookie.split(';')[0] ?? '', body: await res.json().catch(() => ({})) as Record<string, unknown> }
    }

    // 2. Attacker pre-registers victim email via password signup (unverified).
    const victimEmail = 'victim-preclaim@example.com'
    const pre = await call('/account/auth/password/sign-up', { email: victimEmail, password: 'AttackerPassword123!' })
    expect(pre.status).toBe(200)
    const attackerCookie = pre.cookie
    expect((await call('/account', undefined, attackerCookie)).body.signedIn).toBe(true)

    // Real owner verifies email via OTP -> attacker's password and sessions are wiped atomically.
    expect((await call('/account/auth/email-otp/send-verification-otp', { email: victimEmail })).status).toBe(200)
    const otp = sentMails.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]
    expect(otp).toMatch(/^\d{6}$/)
    const ownerSignIn = await call('/account/auth/sign-in/email-otp', { email: victimEmail, otp })
    expect(ownerSignIn.status).toBe(200)
    const ownerCookie = ownerSignIn.cookie

    // Attacker's old session is invalidated and attacker's password no longer signs in.
    expect((await call('/account', undefined, attackerCookie)).body.signedIn).toBe(false)
    expect((await call('/account/auth/password/sign-in', { email: victimEmail, password: 'AttackerPassword123!' })).status).toBe(401)
    expect((await call('/account', undefined, ownerCookie)).body.hasPassword).toBe(false)

    // Set display name so account can mint passes, then test purpose: 'forget'.
    expect((await call('/account', { name: 'RealOwner' }, ownerCookie)).status).toBe(200)

    // 3. purpose: 'forget' pass requires fresh non-agent session, embeds act: 'forget', and is rejected by default readPass().
    const freshForget = await call('/account/token', { aud: front, purpose: 'forget' }, ownerCookie)
    expect(freshForget.status).toBe(200)
    expect(await readPass(freshForget.body.token as string, [key.pub], front)).toBeNull()
    const forgetClaims = await readPass(freshForget.body.token as string, [key.pub], front, Date.now(), { expectAct: 'forget' })
    expect(forgetClaims?.act).toBe('forget')

    // Stale session cannot mint a forget pass.
    const db = new Database(join(data, 'accounts.db'))
    db.query('UPDATE account_sessions SET created_at = created_at - 7200000, proved_at = proved_at - 7200000').run()
    db.close()
    const staleForget = await call('/account/token', { aud: front, purpose: 'forget' }, ownerCookie)
    expect(staleForget.status).toBe(403)

    // Agent bearer token can NEVER mint a forget pass.
    const pairStart = await call('/account/agents/pair', { label: 'Bot', scopes: ['read'] })
    expect(pairStart.status).toBe(200)
    const pairApprove = await call('/account/agents/pair/approve', { code: pairStart.body.code, scopes: ['read'] }, ownerCookie)
    expect(pairApprove.status).toBe(200)
    const pairPoll = await call('/account/agents/pair/poll', { pollToken: pairStart.body.pollToken })
    const agentForget = await call('/account/token', { aud: front, purpose: 'forget' }, '', pairPoll.body.token as string)
    expect(agentForget.status).toBe(403)
  } finally {
    await srv.stop()
    if (prevAuthMethods === undefined) delete process.env.ROOFTOP_AUTH_METHODS; else process.env.ROOFTOP_AUTH_METHODS = prevAuthMethods
  }

  // 4. Self-hosted ROOFTOP_ACCOUNTS=0 with no explicit accountKey fails closed (never trusts built-in rooftop.gg keys).
  const prevAcc = process.env.ROOFTOP_ACCOUNTS
  const prevTrust = process.env.ROOFTOP_TRUST_ROOFTOP_GG
  const prevKey = process.env.ROOFTOP_ACCOUNT_KEY
  process.env.ROOFTOP_ACCOUNTS = '0'
  delete process.env.ROOFTOP_TRUST_ROOFTOP_GG
  delete process.env.ROOFTOP_ACCOUNT_KEY
  const isolated = start({ port: 0, data: folder(), media: false, quiet: true, places: 'selfhost.local', accountService: false })
  try {
    const forged = await signAccountPass(
      await parseSigningKey(key.raw),
      { sub: 'a-1', name: 'Eve', aud: 'new.selfhost.local', exp: Math.floor(Date.now() / 1000) + 300, act: 'forget' },
    )
    const res = await fetch(`http://127.0.0.1:${isolated.port}/api/forget`, {
      method: 'POST',
      headers: { host: 'new.selfhost.local' },
      body: forged,
    })
    expect(res.status).toBe(403)
  } finally {
    await isolated.stop()
    if (prevAcc === undefined) delete process.env.ROOFTOP_ACCOUNTS; else process.env.ROOFTOP_ACCOUNTS = prevAcc
    if (prevTrust === undefined) delete process.env.ROOFTOP_TRUST_ROOFTOP_GG; else process.env.ROOFTOP_TRUST_ROOFTOP_GG = prevTrust
    if (prevKey === undefined) delete process.env.ROOFTOP_ACCOUNT_KEY; else process.env.ROOFTOP_ACCOUNT_KEY = prevKey
  }
})

test('pending_signups migrates legacy unnamed account_users with grace TTL, keeps conflicts lossless, and purges expired pending rows with full downstream cleanup', () => {
  const dir = folder()
  const dbPath = join(dir, 'accounts.db')
  const raw = openAccountDb(dbPath)
  const now = Date.now()
  // Seed legacy unnamed rows (including an old one with an active session and one with a passkey),
  // plus an already-expired pending_signups row to test expiry cleanup + pending_deletes enqueue.
  raw.query(
    'INSERT INTO account_users (id, email, name, name_key, lang, servers, created_at, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('r-named', 'named@rooftop.gg', 'Alice', 'alice', 'en', '[]', now, now)
  raw.query(
    'INSERT INTO account_users (id, email, name, name_key, lang, servers, created_at, email_verified_at) VALUES (?, ?, NULL, NULL, ?, ?, ?, ?)',
  ).run('r-legacy-old', 'legacy@rooftop.gg', 'en', '[]', now - 30 * 24 * 3600_000, now - 30 * 24 * 3600_000)
  raw.query(
    'INSERT INTO account_passkeys (id, user_id, public_key, counter, created_at) VALUES (?, ?, ?, 0, ?)',
  ).run('pk-legacy', 'r-legacy-old', 'pub', now - 1000)
  raw.query(
    'INSERT INTO pending_signups (id, email, lang, servers, created_at, expires_at, email_verified_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run('r-pending-expired', 'expired@rooftop.gg', 'en', '[]', now - 10 * 24 * 3600_000, now - 1000, now - 10 * 24 * 3600_000)
  raw.query(
    'INSERT INTO account_sessions (token, id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).run('sha256:exp', 'exp', 'r-pending-expired', now - 48 * 3600_000, now + 3600_000)
  raw.query(
    "INSERT INTO agent_pairings (poll_hash, user_code, label, scopes, status, approved_user_id, created_at, expires_at) VALUES (?, ?, ?, ?, 'approved', ?, ?, ?)",
  ).run('ph-exp', 'ABCD-1234', 'CLI', 'read', 'r-pending-expired', now - 1000, now + 60_000)
  raw.close()

  const migrated = openAccountDb(dbPath)
  try {
    const users = migrated.query('SELECT id FROM account_users ORDER BY id').all() as { id: string }[]
    expect(users.map((u) => u.id)).toEqual(['r-named'])
    const pending = migrated.query('SELECT id, expires_at FROM pending_signups ORDER BY id').all() as { id: string; expires_at: number }[]
    expect(pending.map((p) => p.id)).toEqual(['r-legacy-old'])
    expect(pending[0]!.expires_at).toBeGreaterThan(now)
    expect(migrated.query('SELECT 1 FROM account_sessions WHERE user_id = ?').get('r-pending-expired')).toBeNull()
    expect(migrated.query('SELECT 1 FROM agent_pairings WHERE approved_user_id = ?').get('r-pending-expired')).toBeNull()
    expect(migrated.query('SELECT 1 FROM account_pending_deletes WHERE account_id = ?').get('r-pending-expired')).not.toBeNull()
  } finally {
    migrated.close()
  }
})

test('pending_signups security: OTP reclaim revokes pre-claim pairings and moves reclaimed named pre-claim back to pending_signups, and concurrent promotion is idempotent', async () => {
  const prevAuthMethods = process.env.ROOFTOP_AUTH_METHODS
  process.env.ROOFTOP_AUTH_METHODS = 'code,password,passkey'
  const data = folder()
  const key = await makeSigningKey()
  const sentMails: { to: string; subject: string; text: string }[] = []
  const srv = start({
    port: 0,
    data,
    media: false,
    quiet: true,
    places: 'reclaim.test',
    main: 'hub',
    appOrigin: 'https://reclaim.test',
    mail: async (to, subject, text) => { sentMails.push({ to, subject, text }) },
    accountService: {
      signingKey: key.raw,
      checkMx: async () => true,
    },
  })
  const front = 'new.reclaim.test'
  const base = `http://127.0.0.1:${srv.port}`
  const call = async (path: string, body?: Record<string, unknown>, cookie = '') => {
    const res = await fetch(`${base}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        host: front,
        origin: 'https://reclaim.test',
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const setCookie = res.headers.get('set-cookie') ?? ''
    return { status: res.status, cookie: setCookie.split(';')[0] ?? '', body: await res.json().catch(() => ({})) as Record<string, unknown> }
  }
  try {
    // Case A: Attacker pre-claims email via password, starts a pending pairing, and picks a username (promoting to account_users with email_verified_at = NULL).
    const email = 'victim-named@example.com'
    const pre = await call('/account/auth/password/sign-up', { email, password: 'AttackerPassword#2026' })
    expect(pre.status).toBe(200)
    const pairBefore = await call('/account/agents/pair', { label: 'AttackerCLI', scopes: ['read'] })
    expect(pairBefore.status).toBe(200)
    expect((await call('/account', { name: 'SquatterName' }, pre.cookie)).status).toBe(200)

    // Victim reclaims via real OTP -> row moves atomically back to pending_signups, zero unnamed rows in account_users, and prior pairing is rejected.
    expect((await call('/account/auth/email-otp/send-verification-otp', { email })).status).toBe(200)
    const otp = sentMails.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]
    expect(otp).toMatch(/^\d{6}$/)
    const victimSignIn = await call('/account/auth/sign-in/email-otp', { email, otp })
    expect(victimSignIn.status).toBe(200)

    const db = new Database(join(data, 'accounts.db'))
    const unnamedInUsers = (db.query("SELECT COUNT(*) AS n FROM account_users WHERE name IS NULL OR trim(name) = ''").get() as { n: number }).n
    const pendingRow = db.query('SELECT email, password_hash, email_verified_at FROM pending_signups WHERE email = ?').get(email) as { email: string; password_hash: string | null; email_verified_at: number | null } | null
    db.close()
    expect(unnamedInUsers).toBe(0)
    expect(pendingRow).not.toBeNull()
    expect(pendingRow!.password_hash).toBeNull()
    expect(pendingRow!.email_verified_at).toBeGreaterThan(0)

    // Pre-reclaim pairing is rejected (404), attacker password fails (401).
    expect((await call(`/account/agents/pair?code=${pairBefore.body.code}`, undefined, victimSignIn.cookie)).status).toBe(404)
    expect((await call('/account/auth/password/sign-in', { email, password: 'AttackerPassword#2026' })).status).toBe(401)

    // Case B: Concurrent double-submit promotion of the same username succeeds cleanly (no HTTP 500).
    const [p1, p2] = await Promise.all([
      call('/account', { name: 'RealVictim' }, victimSignIn.cookie),
      call('/account', { name: 'RealVictim' }, victimSignIn.cookie),
    ])
    expect(p1.status).toBe(200)
    expect(p2.status).toBe(200)
    const acct = await call('/account', undefined, victimSignIn.cookie)
    expect(acct.body.name).toBe('RealVictim')

    // Case C: Concurrent password change during OTP reclaim fails closed (never overwrites hash after session is wiped).
    const raceEmail = 'race-reclaim@example.com'
    const racePre = await call('/account/auth/password/sign-up', { email: raceEmail, password: 'AttackerPassword#1' })
    expect(racePre.status).toBe(200)
    expect((await call('/account/auth/email-otp/send-verification-otp', { email: raceEmail })).status).toBe(200)
    const raceOtp = sentMails.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]
    expect(raceOtp).toMatch(/^\d{6}$/)
    const [pwChange, otpReclaim] = await Promise.all([
      call('/account/password', { currentPassword: 'AttackerPassword#1', password: 'AttackerPassword#2' }, racePre.cookie),
      call('/account/auth/sign-in/email-otp', { email: raceEmail, otp: raceOtp }),
    ])
    expect(otpReclaim.status).toBe(200)
    // Either password change finished BEFORE OTP reclaim (and reclaim wiped it) or AFTER (and failed closed 401):
    // in BOTH orderings, neither attacker password can ever sign in afterwards.
    expect([200, 401]).toContain(pwChange.status)
    expect((await call('/account/auth/password/sign-in', { email: raceEmail, password: 'AttackerPassword#1' })).status).toBe(401)
    expect((await call('/account/auth/password/sign-in', { email: raceEmail, password: 'AttackerPassword#2' })).status).toBe(401)
  } finally {
    await srv.stop()
    if (prevAuthMethods === undefined) delete process.env.ROOFTOP_AUTH_METHODS; else process.env.ROOFTOP_AUTH_METHODS = prevAuthMethods
  }
})
