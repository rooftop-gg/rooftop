// Hot-reloadable SMTP mail service + /api/admin/smtp + /api/admin/smtp/test + real TCP SMTP delivery tests.
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import { start } from '../host/start'
import { openStore } from '../place/store'
import { cleanSmtpFrom, cleanSmtpHost, cleanSmtpPort, openMailService, parseSmtpUrl } from './mail'

const dirs: string[] = []
const dir = (): string => { const d = mkdtempSync(join(tmpdir(), 'rooftop-smtp-')); dirs.push(d); return d }
const servers: Server[] = []
afterAll(() => {
  for (const s of servers) s.close()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

interface CapturedMail {
  from: string
  to: string[]
  data: string
  authed: boolean
}

async function startMockSmtp(expectedAuth?: { user: string; pass: string }) {
  const received: CapturedMail[] = []
  let port = 0
  const srv = createServer((sock) => {
    let buf = ''
    let inData = false
    let mailFrom = ''
    let rcptTo: string[] = []
    let dataLines: string[] = []
    let authed = false
    sock.write('220 mock-smtp.local ESMTP ready\r\n')
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      for (;;) {
        const idx = buf.indexOf('\r\n')
        if (idx < 0) break
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            received.push({ from: mailFrom, to: [...rcptTo], data: dataLines.join('\n'), authed })
            mailFrom = ''
            rcptTo = []
            dataLines = []
            sock.write('250 2.0.0 OK queued\r\n')
          } else {
            dataLines.push(line)
          }
          continue
        }
        const upper = line.toUpperCase()
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) {
          sock.write('250-mock-smtp.local\r\n250 AUTH PLAIN\r\n')
        } else if (upper === 'STARTTLS') {
          sock.write('502 5.5.1 STARTTLS not supported\r\n')
        } else if (upper.startsWith('AUTH PLAIN ')) {
          const decoded = Buffer.from(line.slice(11).trim(), 'base64').toString('utf8')
          const parts = decoded.split('\0')
          const u = parts[1] ?? ''
          const p = parts[2] ?? ''
          if (!expectedAuth || (u === expectedAuth.user && p === expectedAuth.pass)) {
            authed = true
            sock.write('235 2.7.0 Authentication successful\r\n')
          } else {
            sock.write('535 5.7.8 Invalid credentials\r\n')
          }
        } else if (upper.startsWith('AUTH')) {
          sock.write('535 5.7.8 Invalid credentials\r\n')
        } else if (upper.startsWith('MAIL FROM:')) {
          if (expectedAuth && !authed) {
            sock.write('530 5.7.0 Authentication required\r\n')
            continue
          }
          mailFrom = line.slice(10).trim()
          sock.write('250 OK\r\n')
        } else if (upper.startsWith('RCPT TO:')) {
          rcptTo.push(line.slice(8).trim())
          sock.write('250 OK\r\n')
        } else if (upper === 'DATA') {
          inData = true
          sock.write('354 End data with <CR><LF>.<CR><LF>\r\n')
        } else if (upper === 'RSET') {
          mailFrom = ''
          rcptTo = []
          sock.write('250 OK\r\n')
        } else if (upper === 'NOOP') {
          sock.write('250 OK\r\n')
        } else if (upper === 'QUIT') {
          sock.write('221 Bye\r\n')
          sock.end()
        } else {
          sock.write('250 OK\r\n')
        }
      }
    })
  })
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => {
    port = (srv.address() as { port: number }).port
    resolve()
  }))
  servers.push(srv)
  return { port, received, close: () => srv.close() }
}

test('SMTP validators block header injection, malformed hosts, and out-of-range ports', () => {
  expect(cleanSmtpHost('smtp.brevo.com')).toBe('smtp.brevo.com')
  expect(cleanSmtpHost('127.0.0.1')).toBe('127.0.0.1')
  expect(cleanSmtpHost('smtp.bad.com\r\nBcc: evil@x.com')).toBe('')
  expect(cleanSmtpHost('https://smtp.example.com')).toBe('')
  expect(cleanSmtpPort(587, false)).toBe(587)
  expect(cleanSmtpPort('', true)).toBe(465)
  expect(cleanSmtpPort(0, false)).toBeNull()
  expect(cleanSmtpPort(70_000, false)).toBeNull()
  expect(cleanSmtpFrom('Rooftop <noreply@example.com>')).toBe('Rooftop <noreply@example.com>')
  expect(cleanSmtpFrom('noreply@example.com')).toBe('noreply@example.com')
  expect(cleanSmtpFrom('Rooftop <noreply@example.com>\r\nBcc: spy@evil.com')).toBe('')
  expect(cleanSmtpFrom('not-an-email')).toBe('')
  expect(parseSmtpUrl('smtps://user%40a.b:p%40ss@mail.example.com:465', 'Rooftop <hi@example.com>')).toEqual({
    host: 'mail.example.com',
    port: 465,
    secure: true,
    user: 'user@a.b',
    pass: 'p@ss',
    from: 'Rooftop <hi@example.com>',
  })
})

test('openMailService persists SMTP in SQLite, preserves saved password, hot-reloads transport, and delivers over real TCP SMTP', async () => {
  const smtp = await startMockSmtp({ user: 'relay-user', pass: 's3cret-pass' })
  const prev = {
    url: process.env.ROOFTOP_MAIL_URL,
    from: process.env.ROOFTOP_MAIL_FROM,
    resend: process.env.RESEND_API_KEY,
  }
  delete process.env.ROOFTOP_MAIL_URL
  delete process.env.ROOFTOP_MAIL_FROM
  delete process.env.RESEND_API_KEY
  const store = openStore(dir())
  try {
    const svc = openMailService(store)
    expect(svc.status()).toMatchObject({ configured: false, source: 'none', hasPass: false })
    expect(svc.getMailer()).toBeNull()

    // Save config -> password hidden in status(), transport immediately active
    const saved = svc.save({
      host: '127.0.0.1',
      port: smtp.port,
      secure: false,
      user: 'relay-user',
      pass: 's3cret-pass',
      from: 'Rooftop <noreply@selfhost.test>',
    })
    expect(saved.ok).toBe(true)
    if (saved.ok) {
      expect(saved.status).toEqual({
        configured: true,
        source: 'admin',
        host: '127.0.0.1',
        port: smtp.port,
        secure: false,
        requireTLS: false,
        user: 'relay-user',
        hasPass: true,
        from: 'Rooftop <noreply@selfhost.test>',
      })
      expect('pass' in saved.status).toBe(false)
    }

    // Updating sender with empty pass preserves existing password
    const updated = svc.save({
      host: '127.0.0.1',
      port: smtp.port,
      secure: false,
      user: 'relay-user',
      pass: '',
      from: 'My Team <team@selfhost.test>',
    })
    expect(updated.ok).toBe(true)
    expect(svc.status().hasPass).toBe(true)

    // Real TCP SMTP verify + test email delivery
    const testRes = await svc.test({ to: 'admin@selfhost.test' })
    expect(testRes).toEqual({ ok: true, to: 'admin@selfhost.test', source: 'admin' })
    expect(smtp.received.length).toBe(1)
    expect(smtp.received[0]!.authed).toBe(true)
    expect(smtp.received[0]!.from).toContain('team@selfhost.test')
    expect(smtp.received[0]!.to[0]).toContain('admin@selfhost.test')
    expect(smtp.received[0]!.data).toContain('Rooftop SMTP test')

    // Wrong password in draft test fails cleanly with real SMTP 535 error
    const badRes = await svc.test({
      to: 'admin@selfhost.test',
      host: '127.0.0.1',
      port: smtp.port,
      secure: false,
      user: 'relay-user',
      pass: 'wrong-pass',
      from: 'My Team <team@selfhost.test>',
    })
    expect(badRes.ok).toBe(false)
    if (!badRes.ok) expect(badRes.error).toMatch(/535|Invalid login|authentication/i)

    // M2: Changing target host/port/user in draft test MUST NOT forward the stored SMTP password.
    const attackerSmtp = await startMockSmtp({ user: 'relay-user', pass: 's3cret-pass' })
    try {
      const exfilRes = await svc.test({
        to: 'admin@selfhost.test',
        host: '127.0.0.1',
        port: attackerSmtp.port,
        secure: false,
        user: 'relay-user',
        pass: '',
        from: 'My Team <team@selfhost.test>',
      })
      expect(exfilRes.ok).toBe(false)
      expect(attackerSmtp.received.length).toBe(0)
    } finally {
      attackerSmtp.close()
    }

    // M3: Explicit STARTTLS (`requireTLS: true`) MUST refuse a plaintext server that does not offer STARTTLS.
    const startTlsRes = await svc.test({
      to: 'admin@selfhost.test',
      host: '127.0.0.1',
      port: smtp.port,
      secure: false,
      requireTLS: true,
      user: 'relay-user',
      pass: 's3cret-pass',
      from: 'My Team <team@selfhost.test>',
    })
    expect(startTlsRes.ok).toBe(false)

    // LOW-1 & LOW-2: Saving STARTTLS on port 25 round-trips `requireTLS: true` in status(),
    // and downgrading to plaintext (`requireTLS: false`) with empty pass MUST NOT reuse the saved password.
    const tlsSaved = svc.save({
      host: '127.0.0.1',
      port: 25,
      secure: false,
      requireTLS: true,
      user: 'relay-user',
      pass: 's3cret-pass',
      from: 'My Team <team@selfhost.test>',
    })
    expect(tlsSaved.ok).toBe(true)
    expect(svc.status().requireTLS).toBe(true)
    const downgraded = svc.save({
      host: '127.0.0.1',
      port: 25,
      secure: false,
      requireTLS: false,
      user: 'relay-user',
      pass: '',
      from: 'My Team <team@selfhost.test>',
    })
    expect(downgraded.ok).toBe(true)
    expect(svc.status().hasPass).toBe(false)
    expect(svc.status().requireTLS).toBe(false)

    // Clear resets immediately to none
    const cleared = svc.clear()
    expect(cleared).toMatchObject({ configured: false, source: 'none', hasPass: false })
    expect(svc.getMailer()).toBeNull()
  } finally {
    store.close()
    smtp.close()
    if (prev.url !== undefined) process.env.ROOFTOP_MAIL_URL = prev.url
    if (prev.from !== undefined) process.env.ROOFTOP_MAIL_FROM = prev.from
    if (prev.resend !== undefined) process.env.RESEND_API_KEY = prev.resend
  }
})

test('/api/admin/smtp enforces Owner-only RBAC, redacts passwords from audit logs, and hot-enables account OTP email delivery', async () => {
  const smtp = await startMockSmtp({ user: 'mailer', pass: 'top-secret-999' })
  const prev = {
    url: process.env.ROOFTOP_MAIL_URL,
    from: process.env.ROOFTOP_MAIL_FROM,
    resend: process.env.RESEND_API_KEY,
  }
  delete process.env.ROOFTOP_MAIL_URL
  delete process.env.ROOFTOP_MAIL_FROM
  delete process.env.RESEND_API_KEY

  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
  const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
  const FRONT = 'new.smtp.local'
  const ORIGIN = `http://${FRONT}`
  const makePass = async (sub: string, name: string): Promise<string> => {
    const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, exp: Date.now() / 1000 + 300 }))}`
    return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
  }

  const srv = start({
    port: 0,
    data: dir(),
    media: false,
    quiet: true,
    accountKey,
    accountService: false,
    places: 'smtp.local',
    main: 'hub',
  })
  try {
    srv.admin.setRole('system', 'acc-owner', 'owner')
    srv.admin.setRole('system', 'acc-mod', 'team')
    const ownerTok = await makePass('acc-owner', 'Owner')
    const modTok = await makePass('acc-mod', 'Mod')
    const base = `http://127.0.0.1:${srv.port}`

    // Team moderator without roles.manage gets 403 on all SMTP endpoints
    expect((await fetch(`${base}/api/admin/smtp`, { headers: { host: FRONT, authorization: `Bearer ${modTok}` } })).status).toBe(403)
    expect((await fetch(`${base}/api/admin/smtp`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${modTok}`, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ host: '127.0.0.1', port: smtp.port, from: 'a@b.test' }),
    })).status).toBe(403)

    // Initially /api/info reports no mail
    const infoBefore = await (await fetch(`${base}/api/info`, { headers: { host: 'hub.smtp.local' } })).json() as { mail?: boolean }
    expect(infoBefore.mail).toBeUndefined()

    // Owner saves SMTP live -> /api/info immediately flips mail: true, audit log never contains the password
    const saveRes = await fetch(`${base}/api/admin/smtp`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${ownerTok}`, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({
        host: '127.0.0.1',
        port: smtp.port,
        secure: false,
        user: 'mailer',
        pass: 'top-secret-999',
        from: 'Rooftop <noreply@local.test>',
      }),
    })
    expect(saveRes.status).toBe(200)
    const saveJson = await saveRes.json() as { ok: boolean; smtp: { source: string; hasPass: boolean; pass?: string } }
    expect(saveJson.ok).toBe(true)
    expect(saveJson.smtp.source).toBe('admin')
    expect(saveJson.smtp.hasPass).toBe(true)
    expect(saveJson.smtp.pass).toBeUndefined()

    const infoAfter = await (await fetch(`${base}/api/info`, { headers: { host: 'hub.smtp.local' } })).json() as { mail?: boolean }
    expect(infoAfter.mail).toBe(true)

    // Owner triggers live test email through /api/admin/smtp/test
    const testRes = await fetch(`${base}/api/admin/smtp/test`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${ownerTok}`, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ to: 'owner@local.test' }),
    })
    expect(testRes.status).toBe(200)
    expect(smtp.received.length).toBe(1)
    expect(smtp.received[0]!.to[0]).toContain('owner@local.test')

    // Audit log recorded smtp.update and smtp.test with zero password leaks
    const auditRes = await fetch(`${base}/api/admin/audit`, { headers: { host: FRONT, authorization: `Bearer ${ownerTok}` } })
    const auditText = await auditRes.text()
    expect(auditText).toContain('smtp.update')
    expect(auditText).toContain('smtp.test')
    expect(auditText).not.toContain('top-secret-999')

    // Owner clears SMTP -> /api/info drops mail: true immediately
    const delRes = await fetch(`${base}/api/admin/smtp`, {
      method: 'DELETE',
      headers: { host: FRONT, authorization: `Bearer ${ownerTok}`, origin: ORIGIN },
    })
    expect(delRes.status).toBe(200)
    const infoCleared = await (await fetch(`${base}/api/info`, { headers: { host: 'hub.smtp.local' } })).json() as { mail?: boolean }
    expect(infoCleared.mail).toBeUndefined()
  } finally {
    await srv.stop()
    smtp.close()
    if (prev.url !== undefined) process.env.ROOFTOP_MAIL_URL = prev.url
    if (prev.from !== undefined) process.env.ROOFTOP_MAIL_FROM = prev.from
    if (prev.resend !== undefined) process.env.RESEND_API_KEY = prev.resend
  }
})
