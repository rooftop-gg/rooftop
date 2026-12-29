import { afterEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import { openAdmin } from './admin'
import { openAudioIncidents } from './audio-incidents'
import { openSteps } from '../counts/steps'

const dirs: string[] = []
const makeDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-audio-inc-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('audio-incidents', () => {
  test('generates deterministic daily ID, forwards auto_audio payload, and deduplicates per (account, kind) for 6h', () => {
    const forwarded: { token: string; text: string; source?: string; authorAccount?: string; diagnostics?: string }[] = []
    const store = openAudioIncidents({
      forward: ({ token, item }) => {
        forwarded.push({
          token,
          text: item.text,
          source: item.source,
          authorAccount: item.account,
          diagnostics: item.diagnostics,
        })
      },
    })

    const t0 = Date.UTC(2026, 5, 15, 10, 0, 0)
    const hash8 = createHash('sha256').update('acc-1').digest('hex').slice(0, 8)
    const expectedId = `auto-audio-output_open_failed-${hash8}-20260615`

    const first = store.recordAndForward({
      account: 'acc-1',
      authorName: 'Alice',
      kind: 'output_open_failed',
      detail: 'pipewire_open',
      platform: 'native-linux',
      version: '1.2.3',
      view: 'voice',
      diagnostics: 'x'.repeat(40_000),
      now: t0,
    })
    expect(first).toEqual({ id: expectedId, forwarded: true, deduped: false })
    expect(forwarded.length).toBe(1)
    expect(forwarded[0]).toMatchObject({
      token: expectedId,
      source: 'auto_audio',
      authorAccount: 'acc-1',
      text: '[auto-audio] output_open_failed: pipewire_open (native-linux v1.2.3)',
    })
    expect(forwarded[0]!.diagnostics?.length).toBe(32_000)

    // Same (account, kind) within 6h is deduped and not forwarded again
    const second = store.recordAndForward({
      account: 'acc-1',
      authorName: 'Alice',
      kind: 'output_open_failed',
      detail: 'pipewire_open',
      platform: 'native-linux',
      version: '1.2.3',
      now: t0 + 2 * 3_600_000,
    })
    expect(second).toEqual({ id: expectedId, forwarded: false, deduped: true })
    expect(forwarded.length).toBe(1)

    // Different kind for same account is NOT deduped
    const otherKind = store.recordAndForward({
      account: 'acc-1',
      authorName: 'Alice',
      kind: 'audio_tx_stalled',
      detail: 'stalled',
      platform: 'native-linux',
      version: '1.2.3',
      now: t0 + 2 * 3_600_000,
    })
    expect(otherKind.deduped).toBe(false)
    expect(otherKind.forwarded).toBe(true)
    expect(forwarded.length).toBe(2)

    // Same (account, kind) after 6h forwards again
    const afterSixHours = store.recordAndForward({
      account: 'acc-1',
      authorName: 'Alice',
      kind: 'output_open_failed',
      detail: 'busy',
      platform: 'native-linux',
      version: '1.2.3',
      now: t0 + 6 * 3_600_000 + 1,
    })
    expect(afterSixHours).toEqual({ id: expectedId, forwarded: true, deduped: false })
    expect(forwarded.length).toBe(3)

    // Public list omits account and is newest-first
    const listed = store.list(50, t0 + 6 * 3_600_000 + 1)
    expect(listed.length).toBe(4)
    expect(listed[0]).toEqual({
      id: expectedId,
      at: t0 + 6 * 3_600_000 + 1,
      kind: 'output_open_failed',
      detail: 'busy',
      platform: 'native-linux',
      version: '1.2.3',
      authorName: 'Alice',
      forwarded: true,
    })
    expect('account' in listed[0]!).toBe(false)
  })

  test('enforces global 20 forwards/hour circuit breaker and recovers after 1 hour', () => {
    let forwardCount = 0
    const store = openAudioIncidents({
      forward: () => { forwardCount += 1 },
    })

    const t0 = Date.UTC(2026, 5, 15, 12, 0, 0)
    for (let i = 0; i < 20; i += 1) {
      const res = store.recordAndForward({
        account: `acc-${i}`,
        authorName: `User ${i}`,
        kind: 'audio_tx_stalled',
        detail: 'stalled',
        platform: 'native-win32',
        version: '1.0.0',
        now: t0 + i * 1000,
      })
      expect(res.deduped).toBe(false)
      expect(res.forwarded).toBe(true)
    }
    expect(forwardCount).toBe(20)

    // 21st distinct incident within the same hour hits global cap
    const capped = store.recordAndForward({
      account: 'acc-20',
      authorName: 'User 20',
      kind: 'audio_tx_stalled',
      detail: 'stalled',
      platform: 'native-win32',
      version: '1.0.0',
      now: t0 + 30_000,
    })
    expect(capped.deduped).toBe(false)
    expect(capped.forwarded).toBe(false)
    expect(forwardCount).toBe(20)

    // After 1 hour passes, forwards resume
    const recovered = store.recordAndForward({
      account: 'acc-21',
      authorName: 'User 21',
      kind: 'audio_tx_stalled',
      detail: 'stalled',
      platform: 'native-win32',
      version: '1.0.0',
      now: t0 + 3_600_000 + 1,
    })
    expect(recovered.deduped).toBe(false)
    expect(recovered.forwarded).toBe(true)
    expect(forwardCount).toBe(21)
  })

  test('suppresses idle monitor-sleep/device-disconnect output incidents from desktop clients while recording telemetry and forwarding all in_call=true incidents', () => {
    const forwarded: { token: string; text: string }[] = []
    const store = openAudioIncidents({
      forward: ({ token, item }) => {
        forwarded.push({ token, text: item.text })
      },
    })

    const t0 = Date.UTC(2026, 11, 17, 10, 0, 0)

    // Idle monitor-sleep / device-disconnect incidents are recorded in telemetry but NOT forwarded
    const ludusIdle = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'output_open_failed',
      detail: 'in_call=false: outage 34516ms: cpal_stream: The requested audio device is not available. It may have been disconnected.',
      platform: 'native-win32',
      version: '1325',
      now: t0,
    })
    const idleDefaultCfg = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'output_open_failed',
      detail: 'in_call=false: outage 3041ms: default_config',
      platform: 'native-win32',
      version: '1325',
      now: t0 + 1000,
    })
    const idleStreamInvalid = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'output_stream_error',
      detail: 'in_call=false: The stream configuration is no longer valid',
      platform: 'native-win32',
      version: '1325',
      now: t0 + 2000,
    })
    const jlatLegacy = store.recordAndForward({
      account: 'acc-jlat',
      authorName: 'JLAT',
      kind: 'output_open_failed',
      detail: 'default_config: 4 - LM24-A200Y',
      platform: 'native-win32',
      version: '1301',
      now: t0 + 3000,
    })

    expect(ludusIdle).toMatchObject({ forwarded: false, deduped: false })
    expect(idleDefaultCfg).toMatchObject({ forwarded: false, deduped: false })
    expect(idleStreamInvalid).toMatchObject({ forwarded: false, deduped: false })
    expect(jlatLegacy).toMatchObject({ forwarded: false, deduped: false })
    expect(forwarded.length).toBe(0)

    // All 4 suppressed incidents are still visible in /api/admin/audio telemetry
    expect(store.list(50, t0 + 3000).length).toBe(4)
    expect(store.list(50, t0 + 3000).every((e) => e.forwarded === false)).toBe(true)

    // Same user later hits a real in_call=true output_open_failed -> MUST forward (not deduped by idle suppression)
    const ludusInCallOut = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'output_open_failed',
      detail: 'in_call=true: outage 3041ms: cpal_stream: The requested audio device is not available.',
      platform: 'native-win32',
      version: '1325',
      now: t0 + 10_000,
    })
    const inCallMicFlap = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'mic_flapping',
      detail: 'in_call=true: 4 device restarts in 30s',
      platform: 'native-win32',
      version: '1325',
      now: t0 + 11_000,
    })
    const inCallStreamErr = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'output_stream_error',
      detail: 'in_call=true: The stream configuration is no longer valid',
      platform: 'native-win32',
      version: '1325',
      now: t0 + 12_000,
    })
    const inCallSilentTx = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'silent_tx',
      detail: 'in_call=true: 0 rms for 8s',
      platform: 'native-win32',
      version: '1325',
      now: t0 + 13_000,
    })
    const inCallFreeze = store.recordAndForward({
      account: 'acc-ludus',
      authorName: 'Ludus',
      kind: 'stream_freeze',
      detail: 'in_call=true: 0 frames for 6s',
      platform: 'native-win32',
      version: '1325',
      now: t0 + 14_000,
    })
    const idlePermissionErr = store.recordAndForward({
      account: 'acc-linux',
      authorName: 'Tux',
      kind: 'output_open_failed',
      detail: 'in_call=false: outage 3041ms: pipewire_open: permission denied',
      platform: 'native-linux',
      version: '1325',
      now: t0 + 15_000,
    })

    expect(ludusInCallOut).toMatchObject({ forwarded: true, deduped: false })
    expect(inCallMicFlap).toMatchObject({ forwarded: true, deduped: false })
    expect(inCallStreamErr).toMatchObject({ forwarded: true, deduped: false })
    expect(inCallSilentTx).toMatchObject({ forwarded: true, deduped: false })
    expect(inCallFreeze).toMatchObject({ forwarded: true, deduped: false })
    expect(idlePermissionErr).toMatchObject({ forwarded: true, deduped: false })
    expect(forwarded.length).toBe(6)
    expect(store.list(50, t0 + 15_000).length).toBe(10)
  })

  test('GET /api/admin/audio is gated by users.view and returns exact payload shape', async () => {
    const dir = makeDir()
    const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const accountKey = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as PublicKeyJwk
    const FRONT = 'new.places.test'
    const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
    const pass = async (sub: string, name: string): Promise<string> => {
      const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud: FRONT, exp: Date.now() / 1000 + 300 }))}`
      return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
    }

    const steps = openSteps(dir)
    const incidents = openAudioIncidents({ forward: () => {} })
    const now = Date.now()
    steps.telemetry('output_open_failed', 'native-linux', 'pipewire_open', now)
    incidents.recordAndForward({
      account: 'acc-user',
      authorName: 'Alice',
      kind: 'output_open_failed',
      detail: 'pipewire_open',
      platform: 'native-linux',
      version: '2.0.0',
      now,
    })

    const admin = openAdmin(join(dir, 'admin.db'), {
      accountKey,
      address: FRONT,
      listAccounts: () => [
        { account: 'acc-owner', name: 'Alex', seen: now },
        { account: 'acc-user', name: 'Alice', seen: now },
      ],
      nameOf: (acc) => (acc === 'acc-owner' ? 'Alex' : 'Alice'),
      isBarred: () => false,
      barAccount: () => {},
      liftAccount: () => {},
      audioMetrics: () => ({
        at: now,
        live: { people: 4, rooms: 2 },
        streamCalls: { day: 1, week: 5, totalCallsDay: 3, totalCallsWeek: 12, streamMinutesWeek: 48 },
        ratings: { avgWeek: 4.5, countWeek: 10, soundIssuesWeek: 2 },
        frictions7d: steps.audioReport(7, now),
        incidents: incidents.list(50, now),
      }),
    })
    admin.setRole('system', 'acc-owner', 'owner')

    try {
      const userTok = await pass('acc-user', 'Alice')
      const ownerTok = await pass('acc-owner', 'Alex')

      const call = (token: string) =>
        admin.handle(
          new Request(`https://${FRONT}/api/admin/audio`, {
            headers: { authorization: `Bearer ${token}` },
          }),
          new URL(`https://${FRONT}/api/admin/audio`),
        )

      expect((await call(userTok))?.status).toBe(403)

      const res = await call(ownerTok)
      expect(res?.status).toBe(200)
      const data = (await res!.json()) as Record<string, unknown>
      expect(Object.keys(data).sort()).toEqual(['at', 'frictions7d', 'incidents', 'live', 'ratings', 'streamCalls'])
      expect(data).toMatchObject({
        at: now,
        live: { people: 4, rooms: 2 },
        streamCalls: { day: 1, week: 5, totalCallsDay: 3, totalCallsWeek: 12, streamMinutesWeek: 48 },
        ratings: { avgWeek: 4.5, countWeek: 10, soundIssuesWeek: 2 },
        frictions7d: {
          totals: { output_open_failed: 1 },
          bySystem: { 'native-linux': { output_open_failed: 1 } },
        },
      })
      const list = data.incidents as Record<string, unknown>[]
      expect(list.length).toBe(1)
      expect(Object.keys(list[0]!).sort()).toEqual(['at', 'authorName', 'detail', 'forwarded', 'id', 'kind', 'platform', 'version'])
    } finally {
      steps.close()
    }
  })
})
