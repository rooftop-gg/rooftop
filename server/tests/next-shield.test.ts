import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAccountService } from '../account/service'
import { openKtLog } from '../crypto/kt-log'
import { UploadQuotaTracker } from '../files/upload-quota'
import { readBoundedJson, readBoundedText } from '../host/front/body'
import { SlidingWindowLimiter, WsConnectionGuard } from '../host/ws-guard'
import { isTrustedProxyIp, trustedClientIp } from '../place/request'
import type { Listener } from '../place/types'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function mockBun(peerAddress: string | null): Listener {
  return {
    requestIP: () => (peerAddress === null ? null : { address: peerAddress, family: 'IPv4', port: 44321 }),
  } as unknown as Listener
}

describe('Next Shield: IP trust & anti-spoofing', () => {
  it('never trusts empty peerIp or public internet peers', () => {
    expect(isTrustedProxyIp('')).toBe(false)
    expect(isTrustedProxyIp('203.0.113.9')).toBe(false)
    expect(isTrustedProxyIp('127.0.0.1')).toBe(true)
    expect(isTrustedProxyIp('::1')).toBe(true)

    const req = new Request('https://srv.example/api/preview', {
      headers: { 'x-forwarded-for': '198.51.100.77', 'cf-connecting-ip': '198.51.100.88' },
    })
    expect(trustedClientIp(req, mockBun('203.0.113.9'))).toBe('203.0.113.9')
    expect(trustedClientIp(req, mockBun(null), 'fallback')).toBe('fallback')
  })

  it('prevents CF-Connecting-IP spoofing on self-hosted servers behind nginx/Caddy', () => {
    // Local reverse proxy sets X-Forwarded-For to the real attacker IP while forwarding client headers.
    const req = new Request('https://selfhost.example/api/preview', {
      headers: {
        'x-forwarded-for': '203.0.113.42',
        'cf-connecting-ip': '198.51.100.99',
      },
    })
    expect(trustedClientIp(req, mockBun('127.0.0.1'))).toBe('203.0.113.42')

    // Chained internal proxies: walks right-to-left to the last untrusted external hop.
    const chained = new Request('https://selfhost.example/api/preview', {
      headers: { 'x-forwarded-for': '1.1.1.1, 203.0.113.55, 10.0.0.4' },
    })
    expect(trustedClientIp(chained, mockBun('127.0.0.1'))).toBe('203.0.113.55')
  })
})

describe('Next Shield: atomic concurrent upload quota', () => {
  it('blocks parallel TOCTOU upload races and enforces 24h cap', () => {
    let now = 1_700_000_000_000
    const quota = new UploadQuotaTracker({
      maxFiles10m: 30,
      maxBytes10m: 100,
      maxBytes24h: 150,
      now: () => now,
    })

    // Reserve 60 bytes concurrently twice before either finishes: second MUST fail immediately.
    const first = quota.reserve('alice', 60)
    expect(first.ok).toBe(true)
    const second = quota.reserve('alice', 60)
    expect(second.ok).toBe(false)

    // Releasing failed upload restores full budget immediately.
    if (first.ok) first.lease.release()
    const retry = quota.reserve('alice', 60)
    expect(retry.ok).toBe(true)
    if (retry.ok) retry.lease.commit(60)

    // Advance 11 minutes (past 10m window, still inside 24h window): 60 + 80 = 140 OK, then +20 hits 150 24h cap.
    now += 11 * 60_000
    const third = quota.reserve('alice', 80)
    expect(third.ok).toBe(true)
    if (third.ok) third.lease.commit(80)

    const over24h = quota.reserve('alice', 20)
    expect(over24h.ok).toBe(false)
    if (!over24h.ok) expect(over24h.error).toContain('daily')
  })
})

describe('Next Shield: WebSocket connection flood guard & rate limiter', () => {
  it('caps simultaneous sockets per remote IP and releases cleanly', () => {
    const guard = new WsConnectionGuard({ maxPerIp: 3, maxPerLoopback: 10, maxTotal: 5 })
    expect(guard.acquire('203.0.113.10')).toBe(true)
    expect(guard.acquire('203.0.113.10')).toBe(true)
    expect(guard.acquire('203.0.113.10')).toBe(true)
    expect(guard.acquire('203.0.113.10')).toBe(false)

    // Another remote IP can still connect up to global cap (5).
    expect(guard.acquire('203.0.113.11')).toBe(true)
    expect(guard.acquire('203.0.113.11')).toBe(true)
    expect(guard.acquire('203.0.113.12')).toBe(false)

    guard.release('203.0.113.10')
    expect(guard.activeCount('203.0.113.10')).toBe(2)
    expect(guard.acquire('203.0.113.10')).toBe(true)
  })

  it('throttles bursts on SlidingWindowLimiter and recovers after window', () => {
    let now = 10_000
    const lim = new SlidingWindowLimiter(2, 1000, { now: () => now })
    expect(lim.allow('ip1')).toBe(true)
    expect(lim.allow('ip1')).toBe(true)
    expect(lim.allow('ip1')).toBe(false)
    now += 1001
    expect(lim.allow('ip1')).toBe(true)
  })
})

describe('Next Shield: bounded body parsing', () => {
  it('rejects oversized JSON and text bodies cleanly', async () => {
    const big = new Request('https://srv.example/account', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pad: 'a'.repeat(5000) }),
    })
    const res = await readBoundedJson(big, 1024)
    expect(res).toEqual({ ok: false, reason: 'too_large' })

    const bigText = new Request('https://srv.example/api/forget', {
      method: 'POST',
      body: 'x'.repeat(5000),
    })
    expect(await readBoundedText(bigText, 1024)).toBeNull()
  })
})

describe('Next Shield: account global OTP blast cap, /account/named throttle, and 413 cap', () => {
  it('enforces global OTP cap across rotating IPs/emails, throttles /account/named, and rejects >32KB POSTs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-shield-acc-'))
    tempDirs.push(dir)
    const sent: string[] = []
    const svc = openAccountService({
      dataDir: dir,
      autoGenerateKey: true,
      appOrigin: 'https://rooftop.example',
      globalOtp15mMax: 2,
      globalOtp24hMax: 5,
      checkMx: async () => true,
      mail: async (to) => { sent.push(to) },
    })!
    expect(svc).not.toBeNull()
    try {
      const postOtp = (email: string, ip: string) => {
        const req = new Request('https://rooftop.example/account/auth/email-otp/send-verification-otp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: 'https://rooftop.example' },
          body: JSON.stringify({ email }),
        })
        return svc.handle(req, new URL(req.url), mockBun(ip))
      }

      // Two distinct IPs + distinct emails succeed up to global cap (2).
      expect((await postOtp('u1@example.com', '198.51.100.1')).status).toBe(200)
      expect((await postOtp('u2@example.com', '198.51.100.2')).status).toBe(200)
      // Third distinct IP + distinct email hits global blast-radius cap!
      const blocked = await postOtp('u3@example.com', '198.51.100.3')
      expect(blocked.status).toBe(429)
      expect(sent).toEqual(['u1@example.com', 'u2@example.com'])

      // Oversized POST body (>32 KB) is rejected with 413.
      const huge = new Request('https://rooftop.example/account/auth/email-otp/send-verification-otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://rooftop.example' },
        body: JSON.stringify({ email: 'a@example.com', pad: 'x'.repeat(40_000) }),
      })
      expect((await svc.handle(huge, new URL(huge.url), mockBun('198.51.100.4'))).status).toBe(413)

      // /account/named/:name throttles enumeration after 60 requests from same IP.
      let lastStatus = 404
      for (let i = 0; i < 61; i += 1) {
        const req = new Request(`https://rooftop.example/account/named/user${i}`)
        lastStatus = (await svc.handle(req, new URL(req.url), mockBun('198.51.100.50'))).status
      }
      expect(lastStatus).toBe(429)
    } finally {
      svc.close()
    }
  })
})

describe('Next Shield: Key Transparency STH cache invalidation', () => {
  it('caches STH signature for identical treeSize and invalidates immediately on new leaf', () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE IF NOT EXISTS e2ee_devices (owner_id TEXT, device_id TEXT, identity_pub TEXT, updated_at INTEGER)')
    const kt = openKtLog({ db, origin: 'https://new.rooftop.example' })
    const sth1 = kt.signSth()
    const sth2 = kt.signSth()
    expect(sth2.sigB64).toBe(sth1.sigB64)
    expect(sth2.timestamp).toBe(sth1.timestamp)

    db.transaction(() => {
      kt.appendLeafInTx({
        ownerId: 'u1',
        deviceId: 'dev1',
        event: 'publish',
        identityPub: 'pub-1',
        ts: Date.now(),
      })
    })()

    const sth3 = kt.signSth()
    expect(sth3.treeSize).toBe(1)
    expect(sth3.sigB64).not.toBe(sth1.sigB64)
    db.close()
  })
})
