// Regression tests for open-source security audit blockers (server/auth/SSRF/RBAC/standalone).
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readForgetProof, readPass } from '../../shared/account'
import { openAccountService } from '../account/service'
import { isGrave } from '../admin/door'
import { start } from '../host/start'
import { openPreviews } from '../services/preview'
import { accountKey, b64, device, FRONT, forgetProof, hosting, keys, pass, placeSocket } from '../home/tests/kit'

setDefaultTimeout(60_000)

const dirs: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-sec-'))
  dirs.push(dir)
  return dir
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

describe('open-source security guardrails', () => {
  test('S1: POST /api/forget refuses normal user passes so banned/blocked users cannot wipe sanctions, accepts deletion proof and S2S secret', async () => {
    const data = folder()
    const secret = 's2s-forget-secret-0123456789abcdef'
    const server = hosting(data, { placeHostSecret: secret })
    try {
      const ada = await device(server.port, 'ada-id', 'Ada')
      await ada.next('welcome')
      const mat = await device(server.port, 'mat-id', 'Mat')
      await mat.next('welcome')

      // Mat blocks Ada; Ada tries to wipe Mat's block with her normal 5-minute user pass.
      mat.send({ t: 'block', id: 'ada-id', on: true })
      await mat.next('blocked')
      const regularPass = await pass('ada-id', 'Ada')
      const badRes = await fetch(`http://localhost:${server.port}/api/forget`, {
        method: 'POST',
        headers: { host: FRONT },
        body: regularPass,
      })
      expect(badRes.status).toBe(403)

      // Deletion receipt cannot be used as a login pass, and IS accepted on /api/forget.
      const proof = await forgetProof('ada-id')
      expect(await readPass(proof, accountKey, FRONT)).toBeNull()
      expect(await readForgetProof(proof, accountKey, FRONT)).toMatchObject({ account: 'ada-id' })
      const okProof = await fetch(`http://localhost:${server.port}/api/forget`, {
        method: 'POST',
        headers: { host: FRONT },
        body: proof,
      })
      expect(okProof.status).toBe(204)

      // S2S bearer secret also works for cross-host forget calls.
      const okS2s = await fetch(`http://localhost:${server.port}/api/forget`, {
        method: 'POST',
        headers: { host: FRONT, authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ account: 'mat-id' }),
      })
      expect(okS2s.status).toBe(204)
      ada.close()
      mat.close()
    } finally {
      await server.stop()
    }
  })

  test('H-S4: verified email OTP login clears attacker password and sessions from unverified password pre-registration', async () => {
    const data = folder()
    const sentCodes = new Map<string, string>()
    const svc = openAccountService({
      dataDir: data,
      autoGenerateKey: true,
      appOrigin: 'https://chat.example.com',
      getAuthMethods: () => ({ emailCode: true, emailPassword: true, passkey: true }),
      checkMx: async () => true,
      mail: async (to, _sub, text) => {
        const m = /\b(\d{6})\b/.exec(text)
        if (m) sentCodes.set(to.toLowerCase(), m[1]!)
      },
    })!
    const call = (path: string, body: unknown, cookie = '') =>
      svc.handle(
        new Request(`https://chat.example.com${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://chat.example.com',
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify(body),
        }),
        new URL(`https://chat.example.com${path}`),
      )
    try {
      // Attacker pre-registers victim@example.com without owning the mailbox.
      const pre = await call('/account/auth/password/sign-up', { email: 'victim@example.com', password: 'AttackerPassword#2026' })
      expect(pre.status).toBe(200)
      const attackerCookie = (pre.headers.get('set-cookie') ?? '').split(';')[0]!

      // Victim proves mailbox ownership via email OTP.
      const otpSend = await call('/account/auth/email-otp/send-verification-otp', { email: 'victim@example.com' })
      expect(otpSend.status).toBe(200)
      const code = sentCodes.get('victim@example.com')!
      expect(code).toMatch(/^\d{6}$/)
      const otpIn = await call('/account/auth/sign-in/email-otp', { email: 'victim@example.com', otp: code })
      expect(otpIn.status).toBe(200)
      const victimCookie = (otpIn.headers.get('set-cookie') ?? '').split(';')[0]!

      // Attacker's existing session is revoked and attacker's password is wiped.
      const attackerMe = await (await svc.handle(
        new Request('https://chat.example.com/account', { headers: { cookie: attackerCookie } }),
        new URL('https://chat.example.com/account'),
      )).json() as { signedIn: boolean }
      expect(attackerMe.signedIn).toBe(false)

      const attackerPw = await call('/account/auth/password/sign-in', { email: 'victim@example.com', password: 'AttackerPassword#2026' })
      expect(attackerPw.status).toBe(401)

      // Victim's session is active and hasPassword is false.
      const victimMe = await (await svc.handle(
        new Request('https://chat.example.com/account', { headers: { cookie: victimCookie } }),
        new URL('https://chat.example.com/account'),
      )).json() as { signedIn: boolean; hasPassword: boolean }
      expect(victimMe.signedIn).toBe(true)
      expect(victimMe.hasPassword).toBe(false)

      // POST /account/delete returns a valid deletion proof receipt.
      const del = await call('/account/delete', {}, victimCookie)
      expect(del.status).toBe(200)
      const delJson = await del.json() as { deleted: boolean; forgetToken?: string }
      expect(delJson.deleted).toBe(true)
      expect(delJson.forgetToken).toBeTruthy()
      expect(await readPass(delJson.forgetToken!, svc.publicKey, 'chat.example.com')).toBeNull()
      expect(await readForgetProof(delJson.forgetToken!, svc.publicKey, 'chat.example.com')).not.toBeNull()
    } finally {
      svc.close()
    }
  })

  test('H-S5: /api/preview pins the validated IP per hop so DNS rebinding cannot reach loopback on fetch', async () => {
    let lookups = 0
    const dialedIps: string[] = []
    const previews = openPreviews({
      dnsLookup: async () => {
        lookups += 1
        // Lookup #1 returns a public IP; a second lookup (rebinding) would return loopback.
        return lookups === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]
      },
      pinnedFetch: async (_target, ip) => {
        dialedIps.push(ip)
        return new Response('<html><head><title>Safe Page</title></head></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        })
      },
    })
    const res = await previews.handle(new URL('http://localhost/api/preview?url=https%3A%2F%2Frebind.example%2Fpage'), '1.2.3.4')
    expect(res.status).toBe(200)
    expect(lookups).toBe(1)
    expect(dialedIps).toEqual(['93.184.216.34'])
  })

  test('H-S7: standalone self-hosted server requires authentication on /api/translate, /api/feedback, and STT endpoints', async () => {
    const server = start({ port: 0, data: folder(), quiet: true, media: false })
    try {
      for (const path of ['/api/translate', '/api/feedback', '/api/feedback/stt', '/api/f/stt']) {
        const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        expect(res.status).toBe(403)
      }
    } finally {
      await server.stop()
    }
  })

  test('H-S3 & admin step-up: non-member MANAGE_CHANNELS agent cannot edit/delete private channel; SMTP/auth-methods require isGrave', async () => {
    expect(isGrave('POST', '/api/admin/smtp')).toBe(true)
    expect(isGrave('POST', '/api/admin/smtp/test')).toBe(true)
    expect(isGrave('POST', '/api/admin/auth-methods')).toBe(true)

    const server = hosting(folder())
    const agentJwt = async (sub: string, name: string, sid: string) => {
      const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, sid, agent: true, scopes: ['read', 'servers'], exp: Date.now() / 1000 + 300 }))}`
      return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
    }
    const req = (method: string, path: string, jwt: string, body?: unknown) =>
      fetch(`http://localhost:${server.port}${path}`, {
        method,
        headers: { host: FRONT, authorization: `Bearer ${jwt}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    try {
      const ada = await device(server.port, 'ada-id', 'Ada')
      await ada.next('welcome')
      const mat = await device(server.port, 'mat-id', 'Mat')
      await mat.next('welcome')
      const adaToken = await agentJwt('ada-id', 'Ada', '1111111111111111')
      const matToken = await agentJwt('mat-id', 'Mat', '2222222222222222')

      // Ada creates a server with a ChMgr role (MANAGE_CHANNELS only) and a private key-locked channel.
      const mkRes = await req('POST', '/api/agent/servers', adaToken, {
        name: 'Vault Ops',
        channels: [{ name: 'secret-ops', kind: 'text', access: 'key' }],
        roles: [{ name: 'ChMgr', permissions: ['manage_channels'] }],
      })
      expect(mkRes.status).toBe(201)
      const created = (await mkRes.json()) as {
        server: { slug: string; inviteUrl: string; channels: Array<{ id: string; name: string }>; roles: Array<{ id: string; name: string }> }
      }
      const slug = created.server.slug
      const secretCh = created.server.channels.find((c) => c.name === 'secret-ops')!
      const mgrRole = created.server.roles.find((r) => r.name === 'ChMgr')!
      const inviteKey = new URL(created.server.inviteUrl).hash.slice(1)

      // Ada and Mat join the space; Ada assigns ChMgr to Mat (Mat does NOT have secret-ops key).
      const placeHost = `${slug}.places.test`
      const adaWs = await placeSocket(server.port, placeHost, 'ada-id', 'Ada', undefined, inviteKey)
      const matWs = await placeSocket(server.port, placeHost, 'mat-id', 'Mat', undefined, inviteKey)
      const matMe = String(matWs.welcome.me)
      adaWs.send({ t: 'role', op: 'assign', member: matMe, roleIds: [mgrRole.id] })
      await adaWs.next('member', (m) => {
        const mem = m.member as { id?: string; roleIds?: string[] } | undefined
        return mem?.id === matMe && Array.isArray(mem.roleIds) && mem.roleIds.includes(mgrRole.id)
      })

      // Mat's agent cannot open/rename/delete the locked channel it cannot access.
      const patchAccess = await req('PATCH', `/api/agent/servers/${slug}/channels/${secretCh.id}`, matToken, { access: 'all' })
      expect(patchAccess.status).toBe(403)
      const patchName = await req('PATCH', `/api/agent/servers/${slug}/channels/${secretCh.id}`, matToken, { name: 'hijacked' })
      expect(patchName.status).toBe(403)
      const delRes = await req('DELETE', `/api/agent/servers/${slug}/channels/${secretCh.id}`, matToken)
      expect(delRes.status).toBe(403)
      const whListMat = await req('GET', `/api/agent/servers/${slug}/channels/${secretCh.id}/webhooks`, matToken)
      expect(whListMat.status).toBe(403)

      // Owner Ada can still update it and list webhooks (but cannot mint without `send` scope).
      const ownerPatch = await req('PATCH', `/api/agent/servers/${slug}/channels/${secretCh.id}`, adaToken, { topic: 'ops only' })
      expect(ownerPatch.status).toBe(200)
      const ownerWhList = await req('GET', `/api/agent/servers/${slug}/channels/${secretCh.id}/webhooks`, adaToken)
      expect(ownerWhList.status).toBe(200)
      const ownerWhNoSend = await req('POST', `/api/agent/servers/${slug}/channels/${secretCh.id}/webhooks`, adaToken, { name: 'Blocked' })
      expect(ownerWhNoSend.status).toBe(403)

      adaWs.close()
      matWs.close()
      ada.close()
      mat.close()
    } finally {
      await server.stop()
    }
  })
})
