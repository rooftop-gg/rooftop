import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTranslator } from './translate'

function makeReq(body: unknown, method = 'POST'): Request {
  return new Request('https://hub.rooftop.gg/api/translate', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body) : undefined,
  })
}

describe('server/translate', () => {
  test('reports disabled cleanly when no API key and no local URL are configured', async () => {
    const tr = openTranslator({ dbPath: ':memory:', apiKey: '', apiUrl: 'https://openrouter.ai/api/v1/chat/completions', disabled: false })
    try {
      // Explicitly pass empty key & non-loopback custom URL so env OPENROUTER_API_KEY cannot leak into test
      const trIsolated = openTranslator({ dbPath: ':memory:', apiKey: '', apiUrl: 'https://example.invalid/v1/chat/completions' })
      try {
        expect(trIsolated.enabled()).toBe(false)
        const res = await trIsolated.handle(makeReq({ text: 'Hola', targetLang: 'fr' }), 'acc-1')
        expect(res.status).toBe(503)
      } finally {
        trIsolated.close()
      }
    } finally {
      tr.close()
    }
  })

  test('allows keyless self-hosted loopback OpenAI-compatible URL (Ollama / llama.cpp)', async () => {
    let calledUrl = ''
    let authHeader: string | null = null
    const tr = openTranslator({
      dbPath: ':memory:',
      apiUrl: 'http://127.0.0.1:11434/v1/chat/completions',
      apiKey: '',
      model: 'gemma4:local',
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        calledUrl = String(input)
        authHeader = new Headers(init?.headers).get('authorization')
        return Response.json({ choices: [{ message: { content: 'Salut mon pote !' } }] })
      }) as unknown as typeof fetch,
    })
    try {
      expect(tr.enabled()).toBe(true)
      const res = await tr.handle(makeReq({ text: 'Hola parcero!', targetLang: 'fr' }), 'acc-1')
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ text: 'Salut mon pote !', targetLang: 'fr', cached: false, sameLanguage: false })
      expect(calledUrl).toBe('http://127.0.0.1:11434/v1/chat/completions')
      expect(authHeader).toBeNull()
    } finally {
      tr.close()
    }
  })

  test('permanent cache persists across restarts and deduplicates concurrent callers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-tr-test-'))
    let upstreamCalls = 0
    const mockFetch = (async () => {
      upstreamCalls += 1
      await Bun.sleep(25)
      return Response.json({ choices: [{ message: { content: 'Salut *met son casque* (( premier test ))' } }] })
    }) as unknown as typeof fetch

    try {
      const tr1 = openTranslator({ dir, apiKey: 'sk-test', fetchImpl: mockFetch })
      try {
        // 5 users in the same room translate the exact same Spanish message concurrently -> 1 upstream call!
        const responses = await Promise.all([
          tr1.handle(makeReq({ text: 'Hola *se pone los audífonos* (( primer test ))', targetLang: 'fr' }), 'u1'),
          tr1.handle(makeReq({ text: 'Hola *se pone los audífonos* (( primer test ))', targetLang: 'fr' }), 'u2'),
          tr1.handle(makeReq({ text: 'Hola *se pone los audífonos* (( primer test ))', targetLang: 'fr' }), 'u3'),
          tr1.handle(makeReq({ text: 'Hola *se pone los audífonos* (( primer test ))', targetLang: 'fr' }), 'u4'),
          tr1.handle(makeReq({ text: 'Hola *se pone los audífonos* (( primer test ))', targetLang: 'fr' }), 'u5'),
        ])
        expect(upstreamCalls).toBe(1)
        for (const r of responses) {
          expect(r.status).toBe(200)
          const body = (await r.json()) as { text: string }
          expect(body.text).toBe('Salut *met son casque* (( premier test ))')
        }
        expect(tr1.stats().apiCalls).toBe(1)
        expect(tr1.stats().cacheHits).toBe(4)
      } finally {
        tr1.close()
      }

      // Reopen on the same dir -> cached result served from SQLite with 0 upstream calls
      const tr2 = openTranslator({ dir, apiKey: 'sk-test', fetchImpl: mockFetch })
      try {
        const res = await tr2.handle(makeReq({ text: 'Hola *se pone los audífonos* (( primer test ))', targetLang: 'fr' }), 'u99')
        expect(res.status).toBe(200)
        expect(await res.json()).toMatchObject({ text: 'Salut *met son casque* (( premier test ))', cached: true })
        expect(upstreamCalls).toBe(1)
      } finally {
        tr2.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('enforces per-user and global daily quotas while keeping cache hits free', async () => {
    let calls = 0
    const mockFetch = (async () => {
      calls += 1
      return Response.json({ choices: [{ message: { content: `ok-${calls}` } }] })
    }) as unknown as typeof fetch

    const tr = openTranslator({
      dbPath: ':memory:',
      apiKey: 'sk-test',
      userDailyLimit: 2,
      globalDailyLimit: 3,
      fetchImpl: mockFetch,
    })
    try {
      expect((await tr.handle(makeReq({ text: 'msg 1', targetLang: 'fr' }), 'alice')).status).toBe(200)
      expect((await tr.handle(makeReq({ text: 'msg 2', targetLang: 'fr' }), 'alice')).status).toBe(200)
      // 3rd uncached message for alice hits per-user limit
      const blockedUser = await tr.handle(makeReq({ text: 'msg 3', targetLang: 'fr' }), 'alice')
      expect(blockedUser.status).toBe(429)
      expect(await blockedUser.json()).toEqual({ error: 'quota_user' })
      // Cache hit for alice still succeeds for free!
      const freeHit = await tr.handle(makeReq({ text: 'msg 1', targetLang: 'fr' }), 'alice')
      expect(freeHit.status).toBe(200)
      expect((await freeHit.json()) as { cached: boolean }).toMatchObject({ cached: true })
      // Bob gets 1 more uncached call (global total = 3), then 4th hits global cap
      expect((await tr.handle(makeReq({ text: 'msg 4', targetLang: 'fr' }), 'bob')).status).toBe(200)
      const blockedGlobal = await tr.handle(makeReq({ text: 'msg 5', targetLang: 'fr' }), 'bob')
      expect(blockedGlobal.status).toBe(429)
      expect(await blockedGlobal.json()).toEqual({ error: 'quota_global' })
      expect(calls).toBe(3)
    } finally {
      tr.close()
    }
  })

  test('rejects invalid languages and oversized inputs, and bounds cache row count', async () => {
    let i = 0
    let tick = 1_700_000_000_000
    const tr = openTranslator({
      dbPath: ':memory:',
      apiKey: 'sk-test',
      cacheMaxRows: 10,
      maxChars: 50,
      userDailyLimit: 100,
      globalDailyLimit: 100,
      now: () => (tick += 1000),
      fetchImpl: (async () => Response.json({ choices: [{ message: { content: `t-${++i}` } }] })) as unknown as typeof fetch,
    })
    try {
      expect((await tr.handle(makeReq({ text: 'hello', targetLang: 'klingon' }), 'u1')).status).toBe(400)
      expect((await tr.handle(makeReq({ text: '   ', targetLang: 'fr' }), 'u1')).status).toBe(400)
      expect((await tr.handle(makeReq({ text: 'x'.repeat(51), targetLang: 'fr' }), 'u1')).status).toBe(413)
      for (let n = 0; n < 15; n++) {
        expect((await tr.handle(makeReq({ text: `unique line ${n}`, targetLang: 'fr' }), 'u1')).status).toBe(200)
      }
      // Bounded storage invariant: row count stays <= cacheMaxRows (10)
      expect(tr.stats().cachedRows).toBeLessThanOrEqual(10)
    } finally {
      tr.close()
    }
  })

  test('supports per-account daily quota overrides via options and ROOFTOP_TRANSLATE_USER_LIMITS without lifting global cap', async () => {
    let calls = 0
    const mockFetch = (async () => {
      calls += 1
      return Response.json({ choices: [{ message: { content: `ok-${calls}` } }] })
    }) as unknown as typeof fetch

    const prevEnv = process.env.ROOFTOP_TRANSLATE_USER_LIMITS
    process.env.ROOFTOP_TRANSLATE_USER_LIMITS = ' , broken, acc-vip:4, bad:0, neg:-5, float:2.5, ip:::1:3, acc-huge:999 '
    const tr = openTranslator({
      dbPath: ':memory:',
      apiKey: 'sk-test',
      userDailyLimit: 2,
      globalDailyLimit: 8,
      userBurstLimit: 50,
      fetchImpl: mockFetch,
    })
    try {
      // Standard user stays capped at 2
      expect((await tr.handle(makeReq({ text: 'std-1', targetLang: 'fr' }), 'acc-std')).status).toBe(200)
      expect((await tr.handle(makeReq({ text: 'std-2', targetLang: 'fr' }), 'acc-std')).status).toBe(200)
      const stdBlocked = await tr.handle(makeReq({ text: 'std-3', targetLang: 'fr' }), 'acc-std')
      expect(stdBlocked.status).toBe(429)
      expect(await stdBlocked.json()).toEqual({ error: 'quota_user' })

      // VIP override account gets 4 uncached calls, then hits quota_user on the 5th
      for (let i = 1; i <= 4; i++) {
        expect((await tr.handle(makeReq({ text: `vip-${i}`, targetLang: 'fr' }), 'acc-vip')).status).toBe(200)
      }
      const vipBlocked = await tr.handle(makeReq({ text: 'vip-5', targetLang: 'fr' }), 'acc-vip')
      expect(vipBlocked.status).toBe(429)
      expect(await vipBlocked.json()).toEqual({ error: 'quota_user' })

      // Huge override still cannot exceed globalDailyLimit (6 used so far, only 2 left globally)
      expect((await tr.handle(makeReq({ text: 'huge-1', targetLang: 'fr' }), 'acc-huge')).status).toBe(200)
      expect((await tr.handle(makeReq({ text: 'huge-2', targetLang: 'fr' }), 'acc-huge')).status).toBe(200)
      const globalBlocked = await tr.handle(makeReq({ text: 'huge-3', targetLang: 'fr' }), 'acc-huge')
      expect(globalBlocked.status).toBe(429)
      expect(await globalBlocked.json()).toEqual({ error: 'quota_global' })
      expect(calls).toBe(8)
    } finally {
      tr.close()
      if (prevEnv !== undefined) process.env.ROOFTOP_TRANSLATE_USER_LIMITS = prevEnv
      else delete process.env.ROOFTOP_TRANSLATE_USER_LIMITS
    }

    // Explicit options override env and handle colons in scope keys cleanly
    const trOpt = openTranslator({
      dbPath: ':memory:',
      apiKey: 'sk-test',
      userDailyLimit: 1,
      userDailyLimits: { 'ip:::1': 3 },
      globalDailyLimit: 10,
      fetchImpl: mockFetch,
    })
    try {
      expect((await trOpt.handle(makeReq({ text: 'v6-1', targetLang: 'fr' }), 'ip:::1')).status).toBe(200)
      expect((await trOpt.handle(makeReq({ text: 'v6-2', targetLang: 'fr' }), 'ip:::1')).status).toBe(200)
      expect((await trOpt.handle(makeReq({ text: 'v6-3', targetLang: 'fr' }), 'ip:::1')).status).toBe(200)
      expect((await trOpt.handle(makeReq({ text: 'v6-4', targetLang: 'fr' }), 'ip:::1')).status).toBe(429)
    } finally {
      trOpt.close()
    }
  })

  test('enforces rolling per-user burst limit without spending daily quota and bounds burst tracker memory', async () => {
    let calls = 0
    let nowMs = 1_700_000_000_000
    const mockFetch = (async () => {
      calls += 1
      return Response.json({ choices: [{ message: { content: `b-${calls}` } }] })
    }) as unknown as typeof fetch

    const tr = openTranslator({
      dbPath: ':memory:',
      apiKey: 'sk-test',
      userDailyLimit: 5,
      userBurstLimit: 3,
      userBurstWindowMs: 60_000,
      burstMaxScopes: 4,
      globalDailyLimit: 100,
      now: () => nowMs,
      fetchImpl: mockFetch,
    })
    try {
      // 3 uncached calls inside 10s succeed
      expect((await tr.handle(makeReq({ text: 'burst-1', targetLang: 'fr' }), 'vip')).status).toBe(200)
      nowMs += 5_000
      expect((await tr.handle(makeReq({ text: 'burst-2', targetLang: 'fr' }), 'vip')).status).toBe(200)
      nowMs += 5_000
      expect((await tr.handle(makeReq({ text: 'burst-3', targetLang: 'fr' }), 'vip')).status).toBe(200)

      // 4th uncached call within 60s hits burst limit with Retry-After and does NOT burn daily quota
      const throttled = await tr.handle(makeReq({ text: 'burst-4', targetLang: 'fr' }), 'vip')
      expect(throttled.status).toBe(429)
      expect(throttled.headers.get('retry-after')).toBe('50')
      expect(await throttled.json()).toEqual({ error: 'quota_user', reason: 'burst', retryAfter: 50 })
      expect(calls).toBe(3)

      // Cache hit remains free even while burst-throttled
      const cachedHit = await tr.handle(makeReq({ text: 'burst-1', targetLang: 'fr' }), 'vip')
      expect(cachedHit.status).toBe(200)
      expect((await cachedHit.json()) as { cached: boolean }).toMatchObject({ cached: true })

      // Advance 51s (t=61s): first slot (t=0) rolls off so 1 call succeeds, next still hits rolling window (t=5s expires in 4s)
      nowMs += 51_000
      expect((await tr.handle(makeReq({ text: 'burst-4', targetLang: 'fr' }), 'vip')).status).toBe(200)
      const rollingHit = await tr.handle(makeReq({ text: 'burst-5', targetLang: 'fr' }), 'vip')
      expect(rollingHit.status).toBe(429)
      expect(rollingHit.headers.get('retry-after')).toBe('4')
      expect(await rollingHit.json()).toEqual({ error: 'quota_user', reason: 'burst', retryAfter: 4 })

      // Advance 5s more (t=66s): second slot (t=5s) rolls off -> 5th daily call succeeds, 6th hits daily quota (not burst)
      nowMs += 5_000
      expect((await tr.handle(makeReq({ text: 'burst-5', targetLang: 'fr' }), 'vip')).status).toBe(200)
      const dailyHit = await tr.handle(makeReq({ text: 'burst-6', targetLang: 'fr' }), 'vip')
      expect(dailyHit.status).toBe(429)
      expect(dailyHit.headers.get('retry-after')).toBeNull()
      expect(await dailyHit.json()).toEqual({ error: 'quota_user' })
      expect(calls).toBe(5)

      // Bounded in-memory burst map invariant across many distinct scopes
      for (let u = 0; u < 12; u++) {
        expect((await tr.handle(makeReq({ text: `scope-${u}`, targetLang: 'fr' }), `user-${u}`)).status).toBe(200)
      }
      expect(tr.stats().trackedBurstScopes).toBeLessThanOrEqual(4)
    } finally {
      tr.close()
    }
  })

  test('elevated moderators and staff receive staffDailyLimit and 2x burst headroom while explicit overrides still win', async () => {
    let calls = 0
    const mockFetch: typeof fetch = (async () => {
      calls += 1
      return new Response(
        JSON.stringify({ choices: [{ message: { content: `ok-${calls}` } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const tr = openTranslator({
      dbPath: ':memory:',
      apiKey: 'test-key',
      userDailyLimit: 2,
      staffDailyLimit: 5,
      userBurstLimit: 2,
      userBurstWindowMs: 60_000,
      globalDailyLimit: 100,
      userDailyLimits: { 'pinned-mod': 3 },
      fetchImpl: mockFetch,
    })
    try {
      // Regular user caps out at 2 daily calls
      expect((await tr.handle(makeReq({ text: 'reg-1', targetLang: 'fr' }), 'regular')).status).toBe(200)
      expect((await tr.handle(makeReq({ text: 'reg-2', targetLang: 'fr' }), 'regular')).status).toBe(200)
      expect((await tr.handle(makeReq({ text: 'reg-3', targetLang: 'fr' }), 'regular')).status).toBe(429)

      // Elevated mod/staff gets 2x burst (4/min) and 5/day before hitting burst at call 5
      for (let i = 1; i <= 4; i++) {
        const res = await tr.handle(makeReq({ text: `mod-${i}`, targetLang: 'fr' }), 'active-mod', { elevated: true })
        expect(res.status).toBe(200)
      }
      const modBurst = await tr.handle(makeReq({ text: 'mod-5', targetLang: 'fr' }), 'active-mod', { elevated: true })
      expect(modBurst.status).toBe(429)
      expect(await modBurst.json()).toMatchObject({ error: 'quota_user', reason: 'burst' })

      // Explicit per-account override still takes precedence over staffDailyLimit
      for (let i = 1; i <= 3; i++) {
        const res = await tr.handle(makeReq({ text: `pin-${i}`, targetLang: 'fr' }), 'pinned-mod', { elevated: true })
        expect(res.status).toBe(200)
      }
      const pinDaily = await tr.handle(makeReq({ text: 'pin-4', targetLang: 'fr' }), 'pinned-mod', { elevated: true })
      expect(pinDaily.status).toBe(429)
      expect(await pinDaily.json()).toEqual({ error: 'quota_user' })
    } finally {
      tr.close()
    }
  })

  test('refunds daily quota on upstream failures, skips non-prose without blocking single-char CJK, and normalizes cache keys', async () => {
    let calls = 0
    let failNext = true
    const mockFetch: typeof fetch = (async () => {
      calls += 1
      if (failNext) {
        failNext = false
        return new Response('rate limited', { status: 429 })
      }
      return Response.json({ choices: [{ message: { content: `ok-${calls}` } }] })
    }) as unknown as typeof fetch

    const tr = openTranslator({
      dbPath: ':memory:',
      apiKey: 'sk-test',
      userDailyLimit: 2,
      globalDailyLimit: 2,
      userBurstLimit: 10,
      fetchImpl: mockFetch,
    })
    try {
      // Pure URL / @mention / emoji / digits short-circuit at zero upstream and zero quota cost.
      for (const sample of ['https://rooftop.gg/i/test', '@Alex @Milo', '🔥🔥🔥 12345 !!!']) {
        const res = await tr.handle(makeReq({ text: sample, targetLang: 'fr' }), 'alice')
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ text: sample, targetLang: 'fr', cached: true, sameLanguage: true })
      }
      expect(calls).toBe(0)

      // Upstream 429 refunds daily quota (user + global) so the next retry still gets full 2/2 daily budget.
      const failed = await tr.handle(makeReq({ text: '草', targetLang: 'en' }), 'alice')
      expect(failed.status).toBe(429)
      expect(calls).toBe(1)

      // Single-character Japanese ("草" = lol) translates cleanly and does NOT get skipped.
      const cjkOk = await tr.handle(makeReq({ text: '草', targetLang: 'en' }), 'alice')
      expect(cjkOk.status).toBe(200)
      expect(await cjkOk.json()).toMatchObject({ text: 'ok-2', cached: false })

      // NFC vs NFD and extra whitespace share the same SQLite cache entry (1 upstream call total).
      const nfcRes = await tr.handle(makeReq({ text: 'caf\u00e9  chaud', targetLang: 'en' }), 'alice')
      expect(nfcRes.status).toBe(200)
      expect(await nfcRes.json()).toMatchObject({ text: 'ok-3', cached: false })
      const nfdRes = await tr.handle(makeReq({ text: 'cafe\u0301 chaud', targetLang: 'en' }), 'bob')
      expect(nfdRes.status).toBe(200)
      expect(await nfdRes.json()).toMatchObject({ text: 'ok-3', cached: true })
      expect(calls).toBe(3)

      // Both daily slots (2/2) are now legitimately spent -> 3rd distinct message hits global cap.
      const capHit = await tr.handle(makeReq({ text: 'another message', targetLang: 'en' }), 'bob')
      expect(capHit.status).toBe(429)
      expect(await capHit.json()).toEqual({ error: 'quota_global' })
    } finally {
      tr.close()
    }
  })
})
