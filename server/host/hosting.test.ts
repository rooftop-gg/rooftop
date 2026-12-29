import { expect, test } from 'bun:test'
import type { HostingSnapshot, ServerInfo } from '../../shared/protocol'
import { start } from './start'
import { folder, pass, passKey, person } from '../tests/testkit'
import { mintLocalPass } from '../tests/local-pass'

test('standalone self-hosted VPS exposes /api/server/hosting exclusively to verified owners and completely removes /admin routes (404)', async () => {
  const srv = start({ port: 0, data: folder(), media: false, quiet: true })
  try {
    const base = `http://localhost:${srv.port}`

    // 1. /api/info advertises standalone: true and /admin + /api/admin/* are completely gone (404)
    const info = await (await fetch(`${base}/api/info`)).json() as ServerInfo
    expect(info.standalone).toBe(true)

    for (const dead of ['/admin', '/admin/', '/admin/users', '/admin/admin.js', '/api/admin/overview', '/api/admin/users']) {
      const res = await fetch(`${base}${dead}`, { redirect: 'manual' })
      expect(res.status).toBe(404)
    }

    // 2. Unauthenticated callers get 401
    expect((await fetch(`${base}/api/server/hosting`)).status).toBe(401)
    expect((await fetch(`${base}/api/server/hosting`, { headers: { authorization: 'Bearer bogus' } })).status).toBe(401)

    // 3. Create owner (via #admin= claim) and regular member
    const adminKey = 'claim-hosting-owner-key'
    srv.store.setSetting('admin_key', adminKey)
    const ownerPass = await mintLocalPass(srv.port, 'AlexOwner')
    const ownerWs = await person(srv.port, 'AlexOwner', { account: ownerPass, admin: adminKey })
    const ownerWelcome = await ownerWs.next('welcome')
    expect(ownerWelcome.members.find((m) => m.id === ownerWelcome.me)?.admin).toBe(true)
    expect(ownerWelcome.info.standalone).toBe(true)

    const memberPass = await mintLocalPass(srv.port, 'RegularBob')
    const memberWs = await person(srv.port, 'RegularBob', { account: memberPass })
    const memberWelcome = await memberWs.next('welcome')
    expect(memberWelcome.members.find((m) => m.id === memberWelcome.me)?.admin).toBeFalsy()

    // 4. Regular non-owner gets 403 across all hosting endpoints (both upload token and ES256 pass)
    for (const tok of [memberWelcome.upload, memberPass]) {
      expect((await fetch(`${base}/api/server/hosting`, { headers: { authorization: `Bearer ${tok}` } })).status).toBe(403)
      expect((await fetch(`${base}/api/server/hosting/auth-methods`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
        body: JSON.stringify({ emailCode: false, emailPassword: true, passkey: true }),
      })).status).toBe(403)
      expect((await fetch(`${base}/api/server/hosting/smtp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
        body: JSON.stringify({ host: 'smtp.example.com', port: 587, from: 'Rooftop <no-reply@example.com>' }),
      })).status).toBe(403)
    }

    // 5. Owner fetches full snapshot using active WebSocket upload bearer token (works across Web, Desktop, iOS, Android)
    const ownerHeaders = { authorization: `Bearer ${ownerWelcome.upload}`, 'content-type': 'application/json' }
    const snapRes = await fetch(`${base}/api/server/hosting`, { headers: ownerHeaders })
    expect(snapRes.status).toBe(200)
    expect(snapRes.headers.get('access-control-allow-origin')).toBe('*')
    const snap = await snapRes.json() as HostingSnapshot
    expect(snap.version.length).toBeGreaterThan(0)
    expect(snap.upgradeCommand).toContain('docker compose pull')
    expect(snap.authMethods.emailPassword).toBe(true)
    expect(snap.smtp.configured).toBe(false)
    expect(snap.health.accounts).toBe(2)
    expect(snap.accounts.length).toBe(2)
    const ownerAcct = snap.accounts.find((a) => a.name === 'AlexOwner')!
    const bobAcct = snap.accounts.find((a) => a.name === 'RegularBob')!
    expect(ownerAcct.role).toBe('owner')
    expect(bobAcct.role).toBe('member')

    // 6. Owner updates login methods and cannot disable all methods
    expect((await fetch(`${base}/api/server/hosting/auth-methods`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ emailCode: false, emailPassword: false, passkey: true }),
    })).status).toBe(400)

    const authSave = await fetch(`${base}/api/server/hosting/auth-methods`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ emailCode: false, emailPassword: true, passkey: false }),
    })
    expect(authSave.status).toBe(200)
    expect((await authSave.json() as { authMethods: { emailCode: boolean; emailPassword: boolean; passkey: boolean } }).authMethods).toMatchObject({
      emailCode: false,
      emailPassword: true,
      passkey: false,
    })

    // 7. Owner saves SMTP (password never echoed back) and clears it
    const smtpSave = await fetch(`${base}/api/server/hosting/smtp`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        host: 'smtp.example.test',
        port: 587,
        secure: false,
        user: 'postmaster',
        pass: 'super-secret-smtp-pw',
        from: 'Rooftop <noreply@example.test>',
      }),
    })
    expect(smtpSave.status).toBe(200)
    const smtpBodyText = await smtpSave.text()
    expect(smtpBodyText).not.toContain('super-secret-smtp-pw')
    const smtpSaved = JSON.parse(smtpBodyText) as { ok: boolean; smtp: { configured: boolean; hasPass: boolean; host: string } }
    expect(smtpSaved.smtp.configured).toBe(true)
    expect(smtpSaved.smtp.hasPass).toBe(true)
    expect(smtpSaved.smtp.host).toBe('smtp.example.test')

    const smtpDel = await fetch(`${base}/api/server/hosting/smtp`, { method: 'DELETE', headers: ownerHeaders })
    expect(smtpDel.status).toBe(200)
    expect((await smtpDel.json() as { smtp: { configured: boolean } }).smtp.configured).toBe(false)

    // 8. Owner cannot self-ban or self-delete
    expect((await fetch(`${base}/api/server/hosting/accounts/${encodeURIComponent(ownerAcct.id)}/ban`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ on: true }),
    })).status).toBe(400)
    expect((await fetch(`${base}/api/server/hosting/accounts/${encodeURIComponent(ownerAcct.id)}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    })).status).toBe(400)

    // 9. Strict validation: unknown account returns 404, non-boolean `on` returns 400
    expect((await fetch(`${base}/api/server/hosting/accounts/r-does-not-exist/ban`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ on: true }),
    })).status).toBe(404)
    expect((await fetch(`${base}/api/server/hosting/accounts/${encodeURIComponent(bobAcct.id)}/ban`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ on: 'false' }),
    })).status).toBe(400)

    // 10. Owner bans, unbans, then deletes Bob's local account cleanly (syncing store.member.banned)
    const banRes = await fetch(`${base}/api/server/hosting/accounts/${encodeURIComponent(bobAcct.id)}/ban`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ on: true, reason: 'spam' }),
    })
    expect(banRes.status).toBe(200)
    expect((await banRes.json() as { banned: boolean }).banned).toBe(true)
    expect(srv.store.memberOfAccount(bobAcct.id)?.banned).toBe(true)

    const unbanRes = await fetch(`${base}/api/server/hosting/accounts/${encodeURIComponent(bobAcct.id)}/ban`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ on: false }),
    })
    expect(unbanRes.status).toBe(200)
    expect((await unbanRes.json() as { banned: boolean }).banned).toBe(false)
    expect(srv.store.memberOfAccount(bobAcct.id)?.banned).toBe(false)

    const delRes = await fetch(`${base}/api/server/hosting/accounts/${encodeURIComponent(bobAcct.id)}`, {
      method: 'DELETE',
      headers: ownerHeaders,
    })
    expect(delRes.status).toBe(200)

    const snapAfter = await (await fetch(`${base}/api/server/hosting`, { headers: ownerHeaders })).json() as HostingSnapshot
    expect(snapAfter.accounts.map((a) => a.id)).toEqual([ownerAcct.id])

    // 11. Revoking the owner's session from another device immediately rejects BOTH its live upload token AND its ES256 pass on /api/server/hosting
    const ownerSignIn = await fetch(`${base}/account/auth/password/sign-up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-forwarded-for': '203.0.113.222' },
      body: JSON.stringify({ email: 'revoked-owner@test.local', password: 'TestPassword#2026' }),
    })
    expect(ownerSignIn.status).toBe(200)
    const ownerCookie1 = /rooftop\.session_token=([^;]+)/.exec(ownerSignIn.headers.get('set-cookie') ?? '')![1]!
    const ownerAuth1 = { 'content-type': 'application/json', origin: base, cookie: `rooftop.session_token=${ownerCookie1}` }
    await fetch(`${base}/account`, { method: 'POST', headers: ownerAuth1, body: JSON.stringify({ name: 'RevOwner' }) })
    const passRes = await fetch(`${base}/account/token`, { method: 'POST', headers: ownerAuth1, body: JSON.stringify({ aud: 'localhost' }) })
    const { token: revPass } = await passRes.json() as { token: string }
    const revWs = await person(srv.port, 'RevOwner', { account: revPass })
    const revWelcome = await revWs.next('welcome')
    srv.store.setAdmin(revWelcome.me, true)
    expect((await fetch(`${base}/api/server/hosting`, { headers: { authorization: `Bearer ${revWelcome.upload}` } })).status).toBe(200)
    expect((await fetch(`${base}/api/server/hosting`, { headers: { authorization: `Bearer ${revPass}` } })).status).toBe(200)

    const ownerSignIn2 = await fetch(`${base}/account/auth/password/sign-in`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, 'x-forwarded-for': '203.0.113.223' },
      body: JSON.stringify({ email: 'revoked-owner@test.local', password: 'TestPassword#2026' }),
    })
    expect(ownerSignIn2.status).toBe(200)
    const ownerCookie2 = /rooftop\.session_token=([^;]+)/.exec(ownerSignIn2.headers.get('set-cookie') ?? '')![1]!
    const ownerAuth2 = { 'content-type': 'application/json', origin: base, cookie: `rooftop.session_token=${ownerCookie2}` }
    const devsRes = await fetch(`${base}/account/devices`, { headers: ownerAuth2 })
    const devs = await devsRes.json() as { devices: Array<{ id: string; current: boolean }> }
    const revSid = devs.devices.find((d) => !d.current)!.id
    expect((await fetch(`${base}/account/devices/revoke`, {
      method: 'POST',
      headers: ownerAuth2,
      body: JSON.stringify({ id: revSid }),
    })).status).toBe(200)

    expect((await fetch(`${base}/api/server/hosting`, { headers: { authorization: `Bearer ${revWelcome.upload}` } })).status).toBe(401)
    expect((await fetch(`${base}/api/server/hosting`, { headers: { authorization: `Bearer ${revPass}` } })).status).toBe(401)

    revWs.socket.close()
    ownerWs.socket.close()
    memberWs.socket.close()
  } finally {
    await srv.stop()
  }
})

test('hosted multi-tenant server never advertises standalone and returns 404 on /api/server/hosting', async () => {
  const srv = start({
    port: 0,
    data: folder(),
    media: false,
    quiet: true,
    accountKey: passKey,
    places: 'hosted.example',
    main: 'hub',
    appOrigin: 'https://hosted.example',
  })
  try {
    const base = `http://localhost:${srv.port}`
    const info = await (await fetch(`${base}/api/info`, { headers: { host: 'hub.hosted.example' } })).json() as ServerInfo
    expect(info.standalone).toBeUndefined()

    const tok = await pass('acc-owner', 'Owner', 'hub.hosted.example')
    const hostingRes = await fetch(`${base}/api/server/hosting`, {
      headers: { host: 'hub.hosted.example', authorization: `Bearer ${tok}` },
    })
    expect(hostingRes.status).toBe(404)

    // Multi-tenant /admin stays intact (not redirected to /#server-settings=hosting)
    const adminRes = await fetch(`${base}/admin`, {
      headers: { host: 'new.hosted.example' },
      redirect: 'manual',
    })
    expect(adminRes.status).toBe(200)
  } finally {
    await srv.stop()
  }
})
