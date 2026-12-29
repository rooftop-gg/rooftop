// Server-authoritative login methods policy + Argon2id email/password auth + /api/admin/auth-methods + zero-guest enforcement tests.
import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROTOCOL } from '../../shared/protocol'
import { start } from '../host/start'
import { openStore } from '../place/store'
import { defaultAuthMethods, openAuthMethodsService, parseAuthMethodsEnv } from './auth-methods'

const folder = () => mkdtempSync(join(tmpdir(), 'rooftop-auth-methods-'))

test('defaultAuthMethods & parseAuthMethodsEnv enforce standalone vs hosted defaults, lockout guard, and ignore guest', () => {
  expect(defaultAuthMethods(true)).toEqual({ emailCode: true, emailPassword: true, passkey: true })
  expect(defaultAuthMethods(false)).toEqual({ emailCode: true, emailPassword: false, passkey: true })

  // Even if legacy env passes `guest`, it is ignored cleanly and never advertised or enabled.
  expect(parseAuthMethodsEnv('password,guest')).toEqual({ emailCode: false, emailPassword: true, passkey: false })
  expect(parseAuthMethodsEnv('code,passkey')).toEqual({ emailCode: true, emailPassword: false, passkey: true })
  // Refuses env config with zero account methods (prevents /admin lockout).
  expect(parseAuthMethodsEnv('passkey,guest')).toBeNull()
})

test('openAuthMethodsService persists admin overrides in SQLite, blocks disabling all account methods, and resets cleanly', () => {
  const dir = folder()
  try {
    const store = openStore(dir)
    const svc = openAuthMethodsService(store, true, '')
    expect(svc.status()).toEqual({ emailCode: true, emailPassword: true, passkey: true, source: 'default' })

    // Cannot disable both emailCode and emailPassword
    const locked = svc.save({ emailCode: false, emailPassword: false, passkey: true })
    expect(locked).toEqual({ ok: false, error: 'no_account_method' })

    // Save password-only
    const saved = svc.save({ emailCode: false, emailPassword: true, passkey: false })
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.status).toEqual({ emailCode: false, emailPassword: true, passkey: false, source: 'admin' })
    }

    // Reload from same SQLite store preserves admin settings
    const reloaded = openAuthMethodsService(store, true, '')
    expect(reloaded.status()).toEqual({ emailCode: false, emailPassword: true, passkey: false, source: 'admin' })

    // Clear reverts back to default
    const cleared = reloaded.clear()
    expect(cleared).toEqual({ emailCode: true, emailPassword: true, passkey: true, source: 'default' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Argon2id email+password sign-up, anti-takeover 409, sign-in, password change, live /api/server/hosting/auth-methods toggle, and permanent zero-guest WS enforcement', async () => {
  const dir = folder()
  const srv = start({ port: 0, data: dir, quiet: true, media: false })
  const base = `http://127.0.0.1:${srv.port}`

  const postJson = (path: string, body: unknown, cookie = '', extraHeaders: Record<string, string> = {}) =>
    fetch(`${base}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: base,
        ...(cookie ? { cookie } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    })

  const cookieOf = (res: Response): string => {
    const raw = res.headers.get('set-cookie') ?? ''
    const m = /rooftop\.session_token=([^;]+)/.exec(raw)
    return m ? `rooftop.session_token=${m[1]}` : ''
  }

  const wsHello = async (name: string, extra: Record<string, unknown> = {}): Promise<{ t: string; reason?: string }> => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`)
      const timer = setTimeout(() => { ws.close(); reject(new Error('ws timeout')) }, 5000)
      ws.onmessage = async (ev) => {
        const msg = JSON.parse(String(ev.data)) as { t: string; nonce?: string; reason?: string }
        if (msg.t === 'challenge' && msg.nonce) {
          const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(msg.nonce))
          ws.send(JSON.stringify({
            t: 'hello',
            protocol: PROTOCOL,
            key: { kty: 'EC', crv: 'P-256', x, y },
            signature: Buffer.from(sig).toString('base64url'),
            name,
            ...extra,
          }))
        } else if (msg.t === 'welcome' || msg.t === 'refused') {
          clearTimeout(timer)
          ws.close()
          resolve(msg)
        }
      }
      ws.onerror = (e) => { clearTimeout(timer); reject(e) }
    })
  }

  try {
    // 1. Standalone /api/info and /account/auth/methods advertise code/password/passkey only (zero guest field)
    const info0 = await (await fetch(`${base}/api/info`)).json() as { auth?: Record<string, unknown> }
    expect(info0.auth).toMatchObject({ emailCode: true, emailPassword: true, passkey: true })
    expect(info0.auth?.guest).toBeUndefined()
    const methods0 = await (await fetch(`${base}/account/auth/methods`)).json() as Record<string, unknown>
    expect(methods0).toMatchObject({ emailCode: true, emailPassword: true, passkey: true })
    expect(methods0.guest).toBeUndefined()

    // 2. Unauthenticated guest WS is ALWAYS refused at protocol layer from boot
    expect(await wsHello('GuestOne')).toEqual({ t: 'refused', reason: 'identity' })

    // 3. Weak password rejected cleanly
    const weakRes = await postJson('/account/auth/password/sign-up', { email: 'owner@clan.local', password: 'short' })
    expect(weakRes.status).toBe(400)
    expect(await weakRes.json()).toEqual({ error: 'weak_password' })

    // 4. Owner creates account with email + password (zero SMTP!)
    const signUpRes = await postJson('/account/auth/password/sign-up', { email: 'owner@clan.local', password: 'StrongPassword#2026' })
    expect(signUpRes.status).toBe(200)
    const ownerCookie = cookieOf(signUpRes)
    expect(ownerCookie).toContain('rooftop.session_token=')

    // 5. Duplicate sign-up returns 409 exists and NEVER overwrites the existing password
    const dupRes = await postJson('/account/auth/password/sign-up', { email: 'owner@clan.local', password: 'AttackerPassword#999' })
    expect(dupRes.status).toBe(409)
    expect(await dupRes.json()).toEqual({ error: 'exists' })

    // 6. Wrong password returns 401 wrong; unknown email returns identical 401 wrong
    const badPw = await postJson('/account/auth/password/sign-in', { email: 'owner@clan.local', password: 'AttackerPassword#999' })
    expect(badPw.status).toBe(401)
    expect(await badPw.json()).toEqual({ error: 'wrong' })
    const unknownEmail = await postJson('/account/auth/password/sign-in', { email: 'nobody@clan.local', password: 'StrongPassword#2026' })
    expect(unknownEmail.status).toBe(401)
    expect(await unknownEmail.json()).toEqual({ error: 'wrong' })

    // 7. Correct password signs in cleanly and sets hasPassword: true on GET /account
    const signInRes = await postJson('/account/auth/password/sign-in', { email: 'owner@clan.local', password: 'StrongPassword#2026' })
    expect(signInRes.status).toBe(200)
    const ownerCookie2 = cookieOf(signInRes)
    const me = await (await fetch(`${base}/account`, { headers: { cookie: ownerCookie2 } })).json() as { signedIn: boolean; hasPassword: boolean; player: string }
    expect(me.signedIn).toBe(true)
    expect(me.hasPassword).toBe(true)

    // 8. Password change requires valid currentPassword (or fresh proof) and invalidates old password
    const badChange = await postJson('/account/password', { currentPassword: 'wrong-password', password: 'UpdatedPassword#2026' }, ownerCookie2)
    expect(badChange.status).toBe(403)
    const goodChange = await postJson('/account/password', { currentPassword: 'StrongPassword#2026', password: 'UpdatedPassword#2026' }, ownerCookie2)
    expect(goodChange.status).toBe(200)
    expect((await postJson('/account/auth/password/sign-in', { email: 'owner@clan.local', password: 'StrongPassword#2026' })).status).toBe(401)
    const signInUpdated = await postJson('/account/auth/password/sign-in', { email: 'owner@clan.local', password: 'UpdatedPassword#2026' })
    expect(signInUpdated.status).toBe(200)
    const freshOwnerCookie = cookieOf(signInUpdated)

    // 9. Reauth via password works cleanly (enables /admin step-up on password-only zero-SMTP servers)
    const reauthOk = await postJson('/account/reauth', { password: 'UpdatedPassword#2026' }, freshOwnerCookie)
    expect(reauthOk.status).toBe(200)

    // 10. Claim owner role via one-time admin key with signed-in account pass
    const adminKey = 'test-admin-key-auth-methods'
    srv.store.setSetting('admin_key', adminKey)
    await postJson('/account', { name: 'PaulOwner' }, freshOwnerCookie)
    const tokRes = await postJson('/account/token', { aud: '127.0.0.1' }, freshOwnerCookie)
    const { token: ownerPass } = await tokRes.json() as { token: string }
    const ownerWs = await wsHello('PaulOwner', { account: ownerPass, admin: adminKey })
    expect(ownerWs.t).toBe('welcome')

    // 11. Standalone server removes /api/admin/* (404) and gates /api/server/hosting/auth-methods strictly to server owners
    const memberSignUp = await postJson('/account/auth/password/sign-up', { email: 'member@clan.local', password: 'MemberPassword#2026' })
    const memberCookie = cookieOf(memberSignUp)
    await postJson('/account', { name: 'NormalUser' }, memberCookie)
    const memberPass = ((await (await postJson('/account/token', { aud: '127.0.0.1' }, memberCookie)).json()) as { token: string }).token
    expect((await postJson('/api/admin/session', { pass: memberPass })).status).toBe(404)
    expect((await fetch(`${base}/api/admin/auth-methods`, { headers: { authorization: `Bearer ${ownerPass}` } })).status).toBe(404)
    expect((await fetch(`${base}/api/server/hosting/auth-methods`, {
      method: 'POST',
      headers: { authorization: `Bearer ${memberPass}`, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ emailCode: false, emailPassword: true, passkey: false }),
    })).status).toBe(403)

    // Owner tries disabling both account methods -> 400 no_account_method
    const lockRes = await fetch(`${base}/api/server/hosting/auth-methods`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerPass}`, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ emailCode: false, emailPassword: false, passkey: true }),
    })
    expect(lockRes.status).toBe(400)

    // Owner disables emailCode and passkey (even passing legacy `guest: true` is ignored!) -> password-only mode takes effect IMMEDIATELY!
    const saveRes = await fetch(`${base}/api/server/hosting/auth-methods`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerPass}`, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ emailCode: false, emailPassword: true, passkey: false, guest: true }),
    })
    expect(saveRes.status).toBe(200)
    const savedJson = await saveRes.json() as { ok: boolean; authMethods: Record<string, unknown> }
    expect(savedJson.authMethods).toEqual({ emailCode: false, emailPassword: true, passkey: false, source: 'admin' })

    // Disabled OTP and Passkey endpoints immediately return 403 method_disabled
    const otpBlocked = await postJson('/account/auth/email-otp/send-verification-otp', { email: 'x@clan.local' })
    expect(otpBlocked.status).toBe(403)
    expect(await otpBlocked.json()).toEqual({ error: 'method_disabled' })
    const pkBlocked = await postJson('/account/auth/passkey/options', {})
    expect(pkBlocked.status).toBe(403)
    expect(await pkBlocked.json()).toEqual({ error: 'method_disabled' })

    // Unauthenticated guest WS remains refused, while authenticated account pass connects cleanly!
    expect(await wsHello('GuestTwo')).toEqual({ t: 'refused', reason: 'identity' })
    expect(await wsHello('NormalUser', { account: memberPass })).toMatchObject({ t: 'welcome' })

    // /api/info reflects the live toggle immediately (and never advertises guest)
    const info1 = await (await fetch(`${base}/api/info`)).json() as { auth?: Record<string, unknown> }
    expect(info1.auth).toMatchObject({ emailCode: false, emailPassword: true, passkey: false })
    expect(info1.auth?.guest).toBeUndefined()

    // Restoring defaults still permanently refuses guests
    const resetRes = await fetch(`${base}/api/server/hosting/auth-methods`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerPass}`, origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ emailCode: true, emailPassword: true, passkey: true }),
    })
    expect(resetRes.status).toBe(200)
    expect(await wsHello('GuestThree')).toEqual({ t: 'refused', reason: 'identity' })
  } finally {
    await srv.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
