import { describe, expect, test } from 'bun:test'
import { isAllowedReportOrigin, parseScreenErrorReport, reportRateKey, telemetryAnswers } from './telemetry'
import type { Host, Hosted } from '../types'

describe('/api/report origin, schema, and rate-limit hardening', () => {
  const allowed = new Set(['https://rooftop.gg'])

  test('isAllowedReportOrigin allows native empty origin, Rooftop origins, and Capacitor shells; blocks foreign origins', () => {
    expect(isAllowedReportOrigin('', allowed, 'rooftop.gg')).toBe(true)
    expect(isAllowedReportOrigin('https://rooftop.gg', allowed, 'rooftop.gg')).toBe(true)
    expect(isAllowedReportOrigin('https://hub.rooftop.gg', allowed, 'rooftop.gg')).toBe(true)
    expect(isAllowedReportOrigin('https://localhost', allowed, 'rooftop.gg')).toBe(true)
    expect(isAllowedReportOrigin('capacitor://localhost', allowed, 'rooftop.gg')).toBe(true)

    expect(isAllowedReportOrigin('https://evil.example', allowed, 'rooftop.gg')).toBe(false)
    expect(isAllowedReportOrigin('https://rooftop.gg.evil.example', allowed, 'rooftop.gg')).toBe(false)
    expect(isAllowedReportOrigin('http://hub.rooftop.gg', allowed, 'rooftop.gg')).toBe(false)
    expect(isAllowedReportOrigin('https://a.b.rooftop.gg', allowed, 'rooftop.gg')).toBe(false)
    expect(isAllowedReportOrigin('null', allowed, 'rooftop.gg')).toBe(false)
  })

  test('reportRateKey normalizes IPv6 hosts to their /64 prefix and unwraps IPv4-mapped IPv6', () => {
    expect(reportRateKey('2a01:4f9:c010:8f96::1')).toBe('2a01:04f9:c010:8f96::/64')
    expect(reportRateKey('2a01:4f9:c010:8f96:abcd:ef01:2345:6789')).toBe('2a01:04f9:c010:8f96::/64')
    expect(reportRateKey('::ffff:203.0.113.10')).toBe('203.0.113.10')
  })

  test('parseScreenErrorReport rejects null, malformed, or unsafe fields and strips control chars', () => {
    expect(parseScreenErrorReport('null')).toBeNull()
    expect(parseScreenErrorReport('[]')).toBeNull()
    expect(parseScreenErrorReport('{}')).toBeNull()
    expect(parseScreenErrorReport(JSON.stringify({ where: 'page', message: 'abc' }))).toBeNull()
    expect(parseScreenErrorReport(JSON.stringify({ where: 'bad space!', message: 'real error message' }))).toBeNull()
    expect(parseScreenErrorReport(JSON.stringify({ where: 'page', message: 'boom\r\nnext', version: '2288', system: 'web' }))).toEqual({
      where: 'page',
      message: 'boom next',
      version: '2288',
      system: 'web',
    })
    expect(parseScreenErrorReport(JSON.stringify({ where: 'android_crash', message: 'IllegalStateException: crash (MainActivity.kt:42)', version: '2843', system: 'android-native' }))).toEqual({
      where: 'android_crash',
      message: 'IllegalStateException: crash (MainActivity.kt:42)',
      version: '2843',
      system: 'android-native',
    })
  })

  test('screenError rejects foreign Origin with 403, echoes allowed Origin, and caps per-IP/64 spam at 10 reports', async () => {
    const forwarded: Array<{ where: string; message: string; version: string; system: string }> = []
    const fakeHost = {
      allowedOrigins: new Set(['https://rooftop.gg']),
      steps: null,
      audioIncidents: { recordAndForward: () => ({ id: '1', forwarded: false, deduped: false }) },
      accountKey: null,
      accounts: { barred: () => false, isSidRevoked: () => false },
    } as unknown as Host
    const fakeHosted = { domain: 'rooftop.gg', front: 'new.rooftop.gg' } as unknown as Hosted
    const { screenError } = telemetryAnswers(fakeHost, fakeHosted, (r) => { forwarded.push(r) })

    const foreign = await screenError(
      new Request('https://new.rooftop.gg/api/report', {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'text/plain' },
        body: JSON.stringify({ where: 'page', message: 'injected spam error', version: '2288', system: 'web' }),
      }),
      '203.0.113.10',
    )
    expect(foreign.status).toBe(403)
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull()
    expect(forwarded).toHaveLength(0)

    for (let i = 1; i <= 12; i += 1) {
      const ip = `2001:db8:abcd:1234::${i}`
      const res = await screenError(
        new Request('https://new.rooftop.gg/api/report', {
          method: 'POST',
          headers: { origin: 'https://rooftop.gg', 'content-type': 'text/plain' },
          body: JSON.stringify({ where: 'page', message: `legit error report ${i}`, version: '2288', system: 'web' }),
        }),
        ip,
      )
      expect(res.status).toBe(204)
      expect(res.headers.get('access-control-allow-origin')).toBe('https://rooftop.gg')
      expect(res.headers.get('vary')).toBe('Origin')
    }
    expect(forwarded).toHaveLength(10)

    // After exhausting the 10-report non-crash bucket on the same IPv6 /64, a real crash still goes through
    // on its separate crash rate bucket.
    const crashRes = await screenError(
      new Request('https://new.rooftop.gg/api/report', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({ where: 'native_crash', message: 'sig=11 view=room in_call=true', version: '3250', system: 'rust-linux-x86_64' }),
      }),
      '2001:db8:abcd:1234::99',
    )
    expect(crashRes.status).toBe(204)
    expect(forwarded).toHaveLength(11)
    expect(forwarded[10]?.where).toBe('native_crash')
  })

  test('telemetry allows pre-auth ux_invite_funnel:opened only from allowed origins with per-IP /64 rate cap and rejects other unauthenticated events', async () => {
    const recorded: Array<{ event: string; system: string; detail: string }> = []
    const fakeHost = {
      allowedOrigins: new Set(['https://rooftop.gg']),
      steps: {
        telemetry: (event: string, system: string, detail: string) => {
          recorded.push({ event, system, detail })
          return true
        },
      },
      internal: { has: () => false },
      audioIncidents: { recordAndForward: () => ({ id: '1', forwarded: false, deduped: false }) },
      accountKey: null,
      accounts: { barred: () => false, isSidRevoked: () => false },
    } as unknown as Host
    const fakeHosted = { domain: 'rooftop.gg', front: 'new.rooftop.gg' } as unknown as Hosted
    const { telemetry } = telemetryAnswers(fakeHost, fakeHosted)

    // Foreign Origin must be rejected even for ux_invite_funnel:opened
    const foreign = await telemetry(
      new Request('https://new.rooftop.gg/api/telemetry', {
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'text/plain' },
        body: JSON.stringify({ event: 'ux_invite_funnel', system: 'web', detail: 'opened' }),
      }),
      '203.0.113.10',
    )
    expect(foreign.status).toBe(403)
    expect(recorded).toHaveLength(0)

    // Other unauthenticated events/details remain strictly rejected with 403 auth
    const nonOpened = await telemetry(
      new Request('https://new.rooftop.gg/api/telemetry', {
        method: 'POST',
        headers: { origin: 'https://rooftop.gg', 'content-type': 'text/plain' },
        body: JSON.stringify({ event: 'ux_invite_funnel', system: 'web', detail: 'signup' }),
      }),
      '203.0.113.10',
    )
    expect(nonOpened.status).toBe(403)
    expect(recorded).toHaveLength(0)

    // Allowed Origin pre-auth ux_invite_funnel:opened records up to 10 per IPv6 /64
    for (let i = 1; i <= 12; i += 1) {
      const res = await telemetry(
        new Request('https://new.rooftop.gg/api/telemetry', {
          method: 'POST',
          headers: { origin: 'https://rooftop.gg', 'content-type': 'text/plain' },
          body: JSON.stringify({ event: 'ux_invite_funnel', system: 'web', detail: 'opened' }),
        }),
        `2001:db8:cafe:1234::${i}`,
      )
      expect(res.status).toBe(204)
      expect(res.headers.get('access-control-allow-origin')).toBe('https://rooftop.gg')
    }
    expect(recorded).toHaveLength(10)
    expect(recorded[0]).toEqual({ event: 'ux_invite_funnel', system: 'web', detail: 'opened' })
  })
})
