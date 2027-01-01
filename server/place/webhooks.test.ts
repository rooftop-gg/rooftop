import { Database } from 'bun:sqlite'
import { createHmac, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import {
  WEBHOOK_GITHUB_MAX_BODY_BYTES,
  WEBHOOK_MAX_BODY_BYTES,
  cleanWebhookFileId,
  extractGithubAvatarUrls,
  neutralizeMassMentions,
  parseGithubWebhookPayload,
  parseWebhookPayload,
  safeGithubAvatarUrl,
  safeJsonParse,
  safeWebhookUrl,
  stripUnsafeChars,
  webhookEmbedSummary,
} from '../../shared/webhooks'
import {
  WebhookRateLimiter,
  decryptSecret,
  encryptSecret,
  generateWebhookToken,
  hashWebhookToken,
  verifyGithubSignature,
  verifyWebhookToken,
} from './webhooks'
import { folder, hubWithSquad, pass, passKey, person } from '../tests/testkit'
import { start } from '../host/start'

describe('webhook payload & cryptographic hardening', () => {
  test('safeWebhookUrl allows only public HTTPS URLs and blocks XSS, SSRF, and credential phishing', () => {
    expect(safeWebhookUrl('https://github.com/solar-beam/rooftop/releases')).toBe('https://github.com/solar-beam/rooftop/releases')
    expect(safeWebhookUrl('https://dl.rooftop.gg/latest-linux.yml')).toBe('https://dl.rooftop.gg/latest-linux.yml')
    for (const bad of [
      'http://example.com/plain',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'rooftop://join/abc',
      'https://user:pass@github.com/repo',
      'https://localhost/admin',
      'https://sub.localhost/admin',
      'https://nas.local/api',
      'https://metadata.google.internal/computeMetadata',
      'https://127.0.0.1/secret',
      'https://10.0.0.1/panel',
      'https://172.16.0.5/panel',
      'https://192.168.1.1/router',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/secret',
      'https://0x7f000001/secret',
      'https://2130706433/secret',
      'https://intranet/admin',
    ]) {
      expect(safeWebhookUrl(bad)).toBeUndefined()
    }
  })

  test('strips bidi spoofing, control chars, prototype pollution, untrusted avatar/image URLs, and mass mentions', () => {
    const raw = '{"__proto__":{"polluted":true},"content":"Hi @everyone and @here \\u202Eevil","avatar_url":"https://tracker.evil/pixel.png","embeds":[{"title":"Release\\u0000 1.0","url":"javascript:alert(1)","image":{"url":"https://tracker.evil/img.png"},"description":"Ready @all","color":"#22c55e","fields":[{"name":"Env","value":"Prod","inline":true}]}]}'
    const obj = safeJsonParse(raw)
    expect(obj).not.toBeNull()
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()

    const parsed = parseWebhookPayload(obj)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.text).not.toContain('\u202E')
    expect(parsed.data.text).toContain('@\u200Beveryone')
    expect(parsed.data.text).toContain('@\u200Bhere')
    expect(parsed.data.embeds).toHaveLength(1)
    expect(parsed.data.embeds[0]!.title).toBe('Release 1.0')
    expect(parsed.data.embeds[0]!.url).toBeUndefined()
    expect(parsed.data.embeds[0]!.color).toBe(0x22C55E)
    expect(parsed.data.embeds[0]!.description).toContain('@\u200Ball')
    expect('image' in (parsed.data.embeds[0]! as Record<string, unknown>)).toBe(false)
    expect(stripUnsafeChars('a\u202Eb\u0000c')).toBe('abc')
    expect(neutralizeMassMentions('ping @tous and @ici')).toBe('ping @\u200Btous and @\u200Bici')
    expect(neutralizeMassMentions('Info :@tous x/@everyone "@here"')).toBe('Info :@\u200Btous x/@\u200Beveryone "@\u200Bhere"')
    expect(neutralizeMassMentions('mail@tous.fr @tousse')).toBe('mail@tous.fr @tousse')
  })

  test('token hashing, AES-256-GCM secret encryption, and GitHub HMAC verification are constant-time and tamper-evident', () => {
    const token = generateWebhookToken()
    const hash = hashWebhookToken(token)
    expect(verifyWebhookToken(token, hash)).toBe(true)
    expect(verifyWebhookToken(token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a'), hash)).toBe(false)
    expect(verifyWebhookToken('short', hash)).toBe(false)

    const key = randomBytes(32)
    const enc = encryptSecret('my-github-secret-1234', key)
    expect(enc).not.toContain('my-github-secret-1234')
    expect(decryptSecret(enc, key)).toBe('my-github-secret-1234')
    expect(decryptSecret(enc, randomBytes(32))).toBeNull()

    const body = new TextEncoder().encode('{"action":"published"}')
    const sig = 'sha256=' + createHmac('sha256', 'my-github-secret-1234').update(body).digest('hex')
    expect(verifyGithubSignature('my-github-secret-1234', body, sig)).toBe(true)
    expect(verifyGithubSignature('wrong-secret', body, sig)).toBe(false)
    expect(verifyGithubSignature('my-github-secret-1234', body, null)).toBe(false)
  })

  test('parseGithubWebhookPayload formats releases, pushes, workflow runs, and skips draft/no-op events', () => {
    const rel = parseGithubWebhookPayload('release', {
      action: 'published',
      repository: { full_name: 'solar-beam/rooftop', html_url: 'https://github.com/solar-beam/rooftop' },
      sender: { login: 'alex' },
      release: { tag_name: 'v1128', name: 'Rooftop 1128', body: 'Incoming webhooks!', html_url: 'https://github.com/solar-beam/rooftop/releases/tag/v1128' },
    })
    expect(rel.ok).toBe(true)
    if (rel.ok) {
      expect(rel.skipped).toBeUndefined()
      expect(rel.data.embeds[0]!.title).toContain('v1128')
      expect(rel.data.embeds[0]!.url).toBe('https://github.com/solar-beam/rooftop/releases/tag/v1128')
    }

    const draft = parseGithubWebhookPayload('release', { action: 'created', release: { tag_name: 'v1129' } })
    expect(draft.ok && draft.skipped).toBe(true)

    const changesReq = parseGithubWebhookPayload('pull_request_review', {
      action: 'submitted',
      repository: { full_name: 'rooftop-gg/rooftop', html_url: 'https://github.com/rooftop-gg/rooftop' },
      sender: { login: 'alexfrih' },
      pull_request: { number: 11, title: 'fix(calls): light the green ring', html_url: 'https://github.com/rooftop-gg/rooftop/pull/11' },
      review: {
        state: 'changes_requested',
        body: 'Ping @everyone please tweak min_percentile.',
        html_url: 'https://github.com/rooftop-gg/rooftop/pull/11#pullrequestreview-1',
        user: { login: 'alexfrih' },
        submitted_at: '2026-12-31T09:23:00Z',
      },
    })
    expect(changesReq.ok).toBe(true)
    if (changesReq.ok) {
      expect(changesReq.skipped).toBeUndefined()
      expect(changesReq.data.embeds[0]!.title).toBe('rooftop-gg/rooftop · PR #11 Modifications demandées')
      expect(changesReq.data.embeds[0]!.description).toContain('fix(calls): light the green ring')
      expect(changesReq.data.embeds[0]!.description).toContain('@\u200Beveryone')
      expect(changesReq.data.embeds[0]!.url).toBe('https://github.com/rooftop-gg/rooftop/pull/11#pullrequestreview-1')
      expect(changesReq.data.embeds[0]!.footer).toBe('Par alexfrih')
    }

    const approved = parseGithubWebhookPayload('pull_request_review', {
      action: 'submitted',
      repository: { full_name: 'rooftop-gg/rooftop', html_url: 'https://github.com/rooftop-gg/rooftop' },
      pull_request: { number: 11, title: 'fix(calls): light the green ring', html_url: 'https://github.com/rooftop-gg/rooftop/pull/11' },
      review: { state: 'approved', body: '', user: { login: 'alexfrih' } },
    })
    expect(approved.ok).toBe(true)
    if (approved.ok) {
      expect(approved.skipped).toBeUndefined()
      expect(approved.data.embeds[0]!.title).toBe('rooftop-gg/rooftop · PR #11 Approuvée')
      expect(approved.data.embeds[0]!.description).toBe('fix(calls): light the green ring')
    }

    const emptyComment = parseGithubWebhookPayload('pull_request_review', {
      action: 'submitted',
      pull_request: { number: 11, title: 'fix' },
      review: { state: 'commented', body: '   ' },
    })
    expect(emptyComment.ok && emptyComment.skipped).toBe(true)

    const editedReview = parseGithubWebhookPayload('pull_request_review', {
      action: 'edited',
      pull_request: { number: 11, title: 'fix' },
      review: { state: 'approved', body: 'ok' },
    })
    expect(editedReview.ok && editedReview.skipped).toBe(true)

    const missingReview = parseGithubWebhookPayload('pull_request_review', { action: 'submitted', pull_request: { number: 11 } })
    expect(missingReview.ok).toBe(false)

    const prComment = parseGithubWebhookPayload('issue_comment', {
      action: 'created',
      repository: { full_name: 'rooftop-gg/rooftop', html_url: 'https://github.com/rooftop-gg/rooftop' },
      sender: { login: 'leGrandHeri' },
      issue: {
        number: 16,
        title: "feat: leave any server, Rooftop's included, on every app",
        html_url: 'https://github.com/rooftop-gg/rooftop/pull/16',
        pull_request: { url: 'https://api.github.com/repos/rooftop-gg/rooftop/pulls/16' },
      },
      comment: {
        body: 'Fixed all four points @everyone, ready for another look.',
        html_url: 'https://github.com/rooftop-gg/rooftop/pull/16#issuecomment-1',
        user: { login: 'leGrandHeri' },
        created_at: '2026-12-31T23:30:00Z',
      },
    })
    expect(prComment.ok).toBe(true)
    if (prComment.ok) {
      expect(prComment.skipped).toBeUndefined()
      expect(prComment.data.embeds[0]!.title).toBe('rooftop-gg/rooftop · PR #16 Commentée')
      expect(prComment.data.embeds[0]!.description).toContain("feat: leave any server, Rooftop's included, on every app")
      expect(prComment.data.embeds[0]!.description).toContain('@\u200Beveryone')
      expect(prComment.data.embeds[0]!.url).toBe('https://github.com/rooftop-gg/rooftop/pull/16#issuecomment-1')
      expect(prComment.data.embeds[0]!.footer).toBe('Par leGrandHeri')
    }

    const issueComment = parseGithubWebhookPayload('issue_comment', {
      action: 'created',
      repository: { full_name: 'rooftop-gg/rooftop' },
      issue: { number: 42, title: 'Mic drops on resume', html_url: 'https://github.com/rooftop-gg/rooftop/issues/42' },
      comment: { body: 'Can reproduce on Linux.', user: { login: 'mat' } },
    })
    expect(issueComment.ok).toBe(true)
    if (issueComment.ok) {
      expect(issueComment.skipped).toBeUndefined()
      expect(issueComment.data.embeds[0]!.title).toBe('rooftop-gg/rooftop · Issue #42 Commentée')
      expect(issueComment.data.embeds[0]!.footer).toBe('Par mat')
    }

    expect(parseGithubWebhookPayload('issue_comment', {
      action: 'edited',
      issue: { number: 16, pull_request: {} },
      comment: { body: 'typo' },
    })).toMatchObject({ ok: true, skipped: true })
    expect(parseGithubWebhookPayload('issue_comment', {
      action: 'created',
      issue: { number: 16, pull_request: {} },
      comment: { body: '   ' },
    })).toMatchObject({ ok: true, skipped: true })
    expect(parseGithubWebhookPayload('issue_comment', { action: 'created', issue: { number: 16 } }).ok).toBe(false)

    const inlineComment = parseGithubWebhookPayload('pull_request_review_comment', {
      action: 'created',
      repository: { full_name: 'rooftop-gg/rooftop', html_url: 'https://github.com/rooftop-gg/rooftop' },
      sender: { login: 'alexfrih' },
      pull_request: {
        number: 16,
        title: "feat: leave any server, Rooftop's included, on every app",
        html_url: 'https://github.com/rooftop-gg/rooftop/pull/16',
      },
      comment: {
        body: 'Guard @here against null owner.',
        path: 'server/place/members.ts',
        line: 84,
        html_url: 'https://github.com/rooftop-gg/rooftop/pull/16#discussion_r1',
        user: { login: 'alexfrih' },
        created_at: '2026-12-31T23:31:00Z',
      },
    })
    expect(inlineComment.ok).toBe(true)
    if (inlineComment.ok) {
      expect(inlineComment.skipped).toBeUndefined()
      expect(inlineComment.data.embeds[0]!.title).toBe('rooftop-gg/rooftop · PR #16 Commentée')
      expect(inlineComment.data.embeds[0]!.description).toContain('server/place/members.ts:84')
      expect(inlineComment.data.embeds[0]!.description).toContain('@\u200Bhere')
      expect(inlineComment.data.embeds[0]!.url).toBe('https://github.com/rooftop-gg/rooftop/pull/16#discussion_r1')
      expect(inlineComment.data.embeds[0]!.footer).toBe('Par alexfrih')
    }

    expect(parseGithubWebhookPayload('pull_request_review_comment', {
      action: 'deleted',
      pull_request: { number: 16 },
      comment: { body: 'old' },
    })).toMatchObject({ ok: true, skipped: true })
    expect(parseGithubWebhookPayload('pull_request_review_comment', { action: 'created', pull_request: { number: 16 } }).ok).toBe(false)
  })

  test('WebhookRateLimiter enforces burst, sustained, and failed-auth IP lockouts', () => {
    const rl = new WebhookRateLimiter({ burstMax: 3, burstWindowMs: 5_000, failMax: 3, failWindowMs: 60_000 })
    const t0 = 1_000_000
    expect(rl.consume('wh_a', '1.2.3.4', t0).allowed).toBe(true)
    expect(rl.consume('wh_a', '1.2.3.4', t0 + 10).allowed).toBe(true)
    expect(rl.consume('wh_a', '1.2.3.4', t0 + 20).allowed).toBe(true)
    expect(rl.consume('wh_a', '1.2.3.4', t0 + 30).allowed).toBe(false)
    expect(rl.consume('wh_a', '1.2.3.4', t0 + 5_100).allowed).toBe(true)

    rl.recordAuthFailure('9.9.9.9', t0)
    rl.recordAuthFailure('9.9.9.9', t0 + 1)
    expect(rl.checkAuthLock('9.9.9.9', t0 + 2).allowed).toBe(true)
    rl.recordAuthFailure('9.9.9.9', t0 + 3)
    expect(rl.checkAuthLock('9.9.9.9', t0 + 4).allowed).toBe(false)

    // Pruning past maxEntries must NEVER wipe active auth lockouts when sprayed with single-hit IPs.
    const bounded = new WebhookRateLimiter({ maxEntries: 5, failMax: 2, failWindowMs: 60_000 })
    bounded.recordAuthFailure('203.0.113.9', t0)
    bounded.recordAuthFailure('203.0.113.9', t0 + 1)
    expect(bounded.checkAuthLock('203.0.113.9', t0 + 2).allowed).toBe(false)
    for (let i = 0; i < 12; i += 1) bounded.recordAuthFailure(`198.51.100.${i + 1}`, t0 + 10 + i)
    // Locked IP remains locked even without re-touching it during the spray.
    expect(bounded.checkAuthLock('203.0.113.9', t0 + 31).allowed).toBe(false)
    expect(bounded.checkAuthLock('198.51.100.12', t0 + 31).allowed).toBe(true)
  })
})

describe('incoming webhooks end-to-end security & protocol', () => {
  test('strict owner-only RBAC, zero plaintext DB token, Discord POST/PATCH/DELETE isolation, rotation, pause, GitHub HMAC, CSRF/size/rate limits, and cascade delete', async () => {
    const { server, host, lea, heri, nora, liam, lou, room, text, lobbyText } = await hubWithSquad()
    try {
      // Voice rooms do not have text chat or incoming webhooks.
      heri.send({ t: 'webhooks', channel: room.id })
      expect(await heri.refused()).toBe('bad')
      heri.send({ t: 'webhook_create', channel: room.id, name: 'VoiceNope' })
      expect(await heri.refused()).toBe('bad')

      heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
      await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))

      // 1. Only the text channel owner (Heri) and the hub's owner (Lea) manage webhooks in Squad: guest, member and channel mod are forbidden.
      for (const actor of [lou, liam, nora]) {
        actor.send({ t: 'webhooks', channel: text.id })
        expect(await actor.refused()).toBe('forbidden')
        actor.send({ t: 'webhook_create', channel: text.id, name: 'Rogue' })
        expect(await actor.refused()).toBe('forbidden')
      }

      // On the unowned Lobby text channel, hub admin (Lea) and Platform Owner (Heri) own it while regular members (Liam) are forbidden.
      liam.send({ t: 'webhooks', channel: lobbyText.id })
      expect(await liam.refused()).toBe('forbidden')
      heri.send({ t: 'webhooks', channel: lobbyText.id })
      expect((await heri.next('webhooks', (m) => m.channel === lobbyText.id)).hooks).toEqual([])
      lea.send({ t: 'webhooks', channel: lobbyText.id })
      expect((await lea.next('webhooks', (m) => m.channel === lobbyText.id)).hooks).toEqual([])

      // 2. Heri creates Webhook A (with a GitHub HMAC secret) and receives the secret URL strictly once.
      heri.send({ t: 'webhook_create', channel: text.id, name: 'Releases', color: '#22C55E', githubSecret: 'super-secret-gh-key' })
      const listA = await heri.next('webhooks', (m) => m.channel === text.id && m.hooks.length === 1)
      const secretA = await heri.next('webhook_secret', (m) => m.channel === text.id)
      const hookA = listA.hooks[0]!
      expect(hookA.name).toBe('Releases')
      expect(hookA.hasGithubSecret).toBe(true)
      expect(secretA.id).toBe(hookA.id)
      // Other room members must never receive the secret URL.
      expect(await nora.none('webhook_secret', () => true, 150)).toBe(true)

      // Helper to call HTTP routes against this hosted hub.
      const callHook = (pathAndQuery: string, init: RequestInit = {}) => {
        const parsed = new URL(pathAndQuery)
        return fetch(`http://127.0.0.1:${server.port}${parsed.pathname}${parsed.search}`, {
          ...init,
          headers: { host, ...(init.headers as Record<string, string> | undefined) },
        })
      }

      // 3. Verify GET returns minimal public status with strict security headers and NO wildcard CORS.
      const getRes = await callHook(secretA.url, { method: 'GET' })
      expect(getRes.status).toBe(200)
      expect(getRes.headers.get('cache-control')).toContain('no-store')
      expect(getRes.headers.get('x-content-type-options')).toBe('nosniff')
      expect(getRes.headers.get('access-control-allow-origin')).toBeNull()
      const meta = (await getRes.json()) as { id: string; enabled: boolean; token?: string }
      expect(meta.id).toBe(hookA.id)
      expect(meta.enabled).toBe(true)
      expect(meta.token).toBeUndefined()

      // 4. Reject non-JSON CSRF form posts (415) and oversized bodies (>32 KB -> 413).
      const csrfRes = await callHook(secretA.url, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{"content":"csrf"}',
      })
      expect(csrfRes.status).toBe(415)

      const hugeRes = await callHook(secretA.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'x'.repeat(WEBHOOK_MAX_BODY_BYTES + 100) }),
      })
      expect(hugeRes.status).toBe(413)

      // 5. Standard Discord POST with ?wait=true broadcasts a rich embed card with unforgeable webhook metadata.
      const postRes = await callHook(`${secretA.url}?wait=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content: 'Version 1128 prête',
          embeds: [{
            title: 'Rooftop 1128 est live',
            description: 'Webhooks entrants sécurisés.',
            url: 'https://dl.rooftop.gg/latest-linux.yml',
            color: 0x22C55E,
            fields: [{ name: 'Plateformes', value: 'Linux, macOS, Windows', inline: true }],
          }],
        }),
      })
      expect(postRes.status).toBe(200)
      const created = (await postRes.json()) as { id: number; channel: string }
      expect(created.channel).toBe(text.id)
      const liveMsg = await liam.next('message', (m) => m.message.id === created.id)
      expect(liveMsg.message.author).toBe(`hook:${hookA.id}`)
      expect(liveMsg.message.name).toBe('Releases')
      expect(liveMsg.message.webhook).toEqual({ id: hookA.id, color: '#22C55E' })
      expect(liveMsg.message.embeds?.[0]?.title).toBe('Rooftop 1128 est live')

      // 6. Webhook A can PATCH its own message live; Webhook B CANNOT PATCH or DELETE Webhook A's or a human's message!
      const patchRes = await callHook(`${secretA.url}/messages/${created.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          content: 'Version 1128 vérifiée',
          embeds: [{ title: 'Rooftop 1128 · Vérifié', color: 0x5B6CFA }],
        }),
      })
      expect(patchRes.status).toBe(200)
      const editedEvt = await liam.next('edited', (m) => m.message.id === created.id)
      expect(editedEvt.message.text).toBe('Version 1128 vérifiée')
      expect(editedEvt.message.embeds?.[0]?.title).toBe('Rooftop 1128 · Vérifié')

      // Create Webhook B and verify strict message ownership isolation.
      heri.send({ t: 'webhook_create', channel: text.id, name: 'OtherHook' })
      await heri.next('webhooks', (m) => m.hooks.length === 2)
      const secretB = await heri.next('webhook_secret', (m) => m.id !== hookA.id)

      // Human message in the room.
      liam.send({ t: 'say', channel: text.id, text: 'Coucou humain' })
      const humanMsg = (await heri.next('message', (m) => m.message.text === 'Coucou humain')).message

      const crossPatch = await callHook(`${secretB.url}/messages/${created.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'hijacked' }),
      })
      expect(crossPatch.status).toBe(404)
      const crossDel = await callHook(`${secretB.url}/messages/${humanMsg.id}`, { method: 'DELETE' })
      expect(crossDel.status).toBe(404)

      // 7. GitHub /github endpoint (dedicated Webhook C with HMAC secret) verifies X-Hub-Signature-256 strictly.
      heri.send({ t: 'webhook_create', channel: text.id, name: 'GitHubCI', color: '#5B6CFA', githubSecret: 'super-secret-gh-key' })
      await heri.next('webhooks', (m) => m.hooks.length === 3)
      const secretC = await heri.next('webhook_secret', (m) => m.id !== hookA.id && m.id !== secretB.id)
      const ghBody = JSON.stringify({
        action: 'published',
        repository: { full_name: 'solar-beam/rooftop', html_url: 'https://github.com/solar-beam/rooftop' },
        sender: { login: 'alex' },
        release: { tag_name: 'v1128', name: '1128', body: 'Live!', html_url: 'https://github.com/solar-beam/rooftop/releases/tag/v1128' },
      })
      const badSig = await callHook(secretC.githubUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'release', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) },
        body: ghBody,
      })
      expect(badSig.status).toBe(401)
      const goodSig = 'sha256=' + createHmac('sha256', 'super-secret-gh-key').update(ghBody).digest('hex')
      const okGh = await callHook(secretC.githubUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'release', 'x-hub-signature-256': goodSig },
        body: ghBody,
      })
      expect(okGh.status).toBe(204)
      const ghMsg = await liam.next('message', (m) => m.message.embeds?.[0]?.footer === 'GitHub Release')
      expect(ghMsg.message.embeds?.[0]?.title).toContain('v1128')

      // 7b. Large real-world GitHub pull_request_review (>32 KB, <1 MB) and issue_comment on a PR pass HMAC and post cleanly,
      // while payloads above WEBHOOK_GITHUB_MAX_BODY_BYTES still fail fast with 413.
      const largeReviewBody = JSON.stringify({
        action: 'submitted',
        repository: { full_name: 'rooftop-gg/rooftop', html_url: 'https://github.com/rooftop-gg/rooftop' },
        sender: { login: 'alexfrih' },
        pull_request: {
          number: 16,
          title: 'feat: leave any server',
          html_url: 'https://github.com/rooftop-gg/rooftop/pull/16',
          body: 'PR details '.repeat(4500),
        },
        review: {
          state: 'changes_requested',
          body: 'Four blockers to fix before merge.',
          html_url: 'https://github.com/rooftop-gg/rooftop/pull/16#pullrequestreview-99',
          user: { login: 'alexfrih' },
          submitted_at: '2026-12-31T23:08:58Z',
        },
      })
      expect(Buffer.byteLength(largeReviewBody, 'utf8')).toBeGreaterThan(WEBHOOK_MAX_BODY_BYTES)
      const largeReviewSig = 'sha256=' + createHmac('sha256', 'super-secret-gh-key').update(largeReviewBody).digest('hex')
      const largeReviewRes = await callHook(secretC.githubUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request_review', 'x-hub-signature-256': largeReviewSig },
        body: largeReviewBody,
      })
      expect(largeReviewRes.status).toBe(204)
      const reviewMsg = await liam.next('message', (m) => m.message.embeds?.[0]?.title === 'rooftop-gg/rooftop · PR #16 Modifications demandées')
      expect(reviewMsg.message.embeds?.[0]?.description).toContain('Four blockers to fix before merge.')

      const prCommentBody = JSON.stringify({
        action: 'created',
        repository: { full_name: 'rooftop-gg/rooftop', html_url: 'https://github.com/rooftop-gg/rooftop' },
        sender: { login: 'leGrandHeri' },
        issue: {
          number: 16,
          title: 'feat: leave any server',
          html_url: 'https://github.com/rooftop-gg/rooftop/pull/16',
          pull_request: { url: 'https://api.github.com/repos/rooftop-gg/rooftop/pulls/16' },
          body: 'Long PR body '.repeat(3500),
        },
        comment: {
          body: 'All four blockers are fixed now.',
          html_url: 'https://github.com/rooftop-gg/rooftop/pull/16#issuecomment-7',
          user: { login: 'leGrandHeri' },
        },
      })
      const prCommentSig = 'sha256=' + createHmac('sha256', 'super-secret-gh-key').update(prCommentBody).digest('hex')
      const prCommentRes = await callHook(secretC.githubUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'issue_comment', 'x-hub-signature-256': prCommentSig },
        body: prCommentBody,
      })
      expect(prCommentRes.status).toBe(204)
      const commentMsg = await liam.next('message', (m) => m.message.embeds?.[0]?.title === 'rooftop-gg/rooftop · PR #16 Commentée')
      expect(commentMsg.message.embeds?.[0]?.description).toContain('All four blockers are fixed now.')

      const overCapGhRes = await callHook(secretC.githubUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request_review' },
        body: JSON.stringify({ pad: 'x'.repeat(WEBHOOK_GITHUB_MAX_BODY_BYTES + 100) }),
      })
      expect(overCapGhRes.status).toBe(413)

      // 8. Pause returns 403; Resume restores access; Rotate invalidates old URL immediately.
      heri.send({ t: 'webhook_update', channel: text.id, id: hookA.id, enabled: false })
      await heri.next('webhooks', (m) => m.hooks.find((h) => h.id === hookA.id)?.enabled === false)
      const pausedRes = await callHook(secretA.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'while paused' }),
      })
      expect(pausedRes.status).toBe(403)

      heri.send({ t: 'webhook_update', channel: text.id, id: hookA.id, enabled: true })
      await heri.next('webhooks', (m) => m.hooks.find((h) => h.id === hookA.id)?.enabled === true)

      heri.send({ t: 'webhook_rotate', channel: text.id, id: hookA.id })
      await heri.next('webhooks')
      const rotatedA = await heri.next('webhook_secret', (m) => m.id === hookA.id && m.rotated === true)
      expect(rotatedA.url).not.toBe(secretA.url)

      const oldTokenRes = await callHook(secretA.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'old token' }),
      })
      expect(oldTokenRes.status).toBe(404)

      // 9. Own DELETE removes message cleanly.
      const ownDel = await callHook(`${rotatedA.url}/messages/${created.id}`, { method: 'DELETE' })
      expect(ownDel.status).toBe(204)
      await liam.next('unsaid', (m) => m.message === created.id)

      // 10. Burst rate limit returns 429 + Retry-After on sustained spam.
      let hit429 = false
      for (let i = 0; i < 12; i++) {
        const r = await callHook(secretB.url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: `burst ${i}` }),
        })
        if (r.status === 429) {
          expect(Number(r.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
          hit429 = true
          break
        }
      }
      expect(hit429).toBe(true)

      // 11. Audit log captured webhook lifecycle events.
      heri.send({ t: 'modlog', channel: text.id })
      const modlog = await heri.next('modlog', (m) => m.channel === text.id && m.entries.some((e) => e.action === 'webhook-rotate'))
      const actions = modlog.entries.map((e) => e.action)
      expect(actions).toContain('webhook-create')
      expect(actions).toContain('webhook-pause')
      expect(actions).toContain('webhook-rotate')

      // 12. Deleting the text channel cascades and invalidates webhooks immediately.
      heri.send({ t: 'channel', op: 'delete', id: text.id })
      await heri.next('channels', (m) => !m.channels.some((c) => c.id === text.id))
      const afterDel = await callHook(rotatedA.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'after room deleted' }),
      })
      expect(afterDel.status).toBe(404)
    } finally {
      server.stop()
    }
  })

  test('plaintext webhook tokens are never written to SQLite', async () => {
    const dir = folder()
    const server = start({ port: 0, data: dir, quiet: true, accountKey: passKey })
    try {
      server.store.setSetting('admin_key', 'test-admin-key')
      const admin = await person(server.port, 'Admin', { account: await pass('a-admin', 'Admin'), admin: 'test-admin-key' })
      const viewer = await person(server.port, 'Viewer', { account: await pass('a-viewer', 'Viewer') })
      const welcome = await admin.next('welcome')
      await viewer.next('welcome')
      const gen = welcome.channels.find((c) => c.kind === 'text')!
      admin.send({ t: 'webhook_create', channel: gen.id, name: 'DBCheck', githubSecret: 'gh-secret-value-999' })
      const secret = await admin.next('webhook_secret')
      const rawToken = secret.url.split('/').pop()!

      const db = new Database(join(dir, 'rooftop.db'), { readonly: true })
      const row = db.query('SELECT token_hash, token_hint, github_secret_enc FROM webhooks WHERE id = ?').get(secret.id) as { token_hash: string; token_hint: string; github_secret_enc: string }
      db.close()
      expect(row.token_hash).toBe(hashWebhookToken(rawToken))
      expect(row.token_hash).not.toBe(rawToken)
      expect(row.token_hint).toBe(rawToken.slice(-4))
      expect(row.github_secret_enc).not.toContain('gh-secret-value-999')

      // Fail-closed check: if the stored encrypted GitHub HMAC secret cannot be decrypted (e.g. lost key),
      // /github MUST reject requests with 401 instead of silently accepting unsigned payloads.
      const dbW = new Database(join(dir, 'rooftop.db'))
      dbW.query("UPDATE webhooks SET github_secret_enc = 'v1:corrupted:tag:payload' WHERE id = ?").run(secret.id)
      dbW.close()
      const ghUrl = new URL(secret.githubUrl)
      const failClosed = await fetch(`http://127.0.0.1:${server.port}${ghUrl.pathname}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'ping' },
        body: JSON.stringify({ zen: 'unsigned' }),
      })
      expect(failClosed.status).toBe(401)
    } finally {
      server.stop()
    }
  })

  test('workflow embeds parse steps, validate icon allowlist, strip ANSI codes, prioritize failed summary, and round-trip via PATCH', async () => {
    const parsed = parseWebhookPayload({
      quiet: true,
      embeds: [{
        title: 'Rooftop 1701',
        description: 'Ship clean deploy cards',
        url: 'https://rooftop.gg/download',
        icon: 'rocket',
        workflow: {
          state: 'failed',
          steps: [
            { name: 'Gate', state: 'done', seconds: 12, info: '703 tests' },
            { name: 'Build', state: 'failed', seconds: 31 },
            { name: 'Deploy', state: 'pending' },
            { name: 'Bad', state: 'bogus-state' },
          ],
          error: '\x1b[31merror[E0425]\x1b[0m: cannot find @everyone in scope',
        },
        footer: 'd35447c · Ayk · 43s',
      }, {
        title: 'Untrusted Icon',
        icon: 'https://evil.example/a.svg',
        description: 'falls back safely',
      }],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.quiet).toBe(true)
    expect(parsed.data.embeds[0]!.icon).toBe('rocket')
    expect(parsed.data.embeds[1]!.icon).toBeUndefined()
    const wf = parsed.data.embeds[0]!.workflow!
    expect(wf.state).toBe('failed')
    expect(wf.steps).toEqual([
      { name: 'Gate', state: 'done', seconds: 12, info: '703 tests' },
      { name: 'Build', state: 'failed', seconds: 31 },
      { name: 'Deploy', state: 'pending' },
    ])
    expect(wf.error).not.toContain('\x1b')
    expect(wf.error).not.toContain('@everyone')
    expect(wf.error).toContain('error[E0425]')
    // Multi-embed summary prioritizes failed workflow even when embeds[0] passed.
    expect(webhookEmbedSummary([
      { title: 'Linux', workflow: { state: 'passed', steps: [{ name: 'Build', state: 'done', seconds: 40 }] } },
      { title: 'Windows', workflow: { state: 'failed', steps: [{ name: 'Sign', state: 'failed' }] } },
    ])).toBe('Windows · failed at Sign')
    // Terminal workflows normalize any leftover "running" steps so no cancelled/failed card spins forever.
    // Parallel failed pipelines preserve the true failed step and mark other running steps as skipped.
    const normalized = parseWebhookPayload({
      embeds: [{
        title: 'Cancelled Build',
        workflow: {
          state: 'cancelled',
          steps: [
            { name: 'Build', state: 'running' },
            { name: 'Deploy', state: 'pending' },
          ],
        },
      }, {
        title: 'Parallel Fail',
        workflow: {
          state: 'failed',
          steps: [
            { name: 'Lint', state: 'running' },
            { name: 'Build', state: 'failed' },
          ],
        },
      }, {
        title: 'Implicit Fail',
        workflow: {
          state: 'failed',
          steps: [
            { name: 'Gate', state: 'done' },
            { name: 'Build', state: 'running' },
          ],
        },
      }],
    })
    expect(normalized.ok).toBe(true)
    if (normalized.ok) {
      expect(normalized.data.embeds[0]!.workflow!.steps[0]!.state).toBe('skipped')
      expect(normalized.data.embeds[1]!.workflow!.steps[0]!.state).toBe('skipped')
      expect(normalized.data.embeds[1]!.workflow!.steps[1]!.state).toBe('failed')
      expect(webhookEmbedSummary([normalized.data.embeds[1]!])).toBe('Parallel Fail · failed at Build')
      expect(normalized.data.embeds[2]!.workflow!.steps[1]!.state).toBe('failed')
    }
    // Max-sized single workflow embed (title + 1200 desc + 12 steps + 1200 error) is never dropped.
    const bigFail = parseWebhookPayload({
      embeds: [{
        title: 'A'.repeat(160),
        description: 'B'.repeat(1200),
        footer: 'C'.repeat(120),
        workflow: {
          state: 'failed',
          steps: Array.from({ length: 12 }, (_, i) => ({ name: `Step${i}`, state: i === 11 ? 'failed' : 'done', info: 'x'.repeat(80) })),
          error: 'E'.repeat(1200),
        },
      }],
    })
    expect(bigFail.ok).toBe(true)
    if (bigFail.ok) {
      expect(bigFail.data.embeds.length).toBe(1)
      expect(bigFail.data.embeds[0]!.workflow!.state).toBe('failed')
    }

    const dir = folder()
    const server = start({ port: 0, data: dir, quiet: true, accountKey: passKey })
    try {
      server.store.setSetting('admin_key', 'test-admin-key')
      const admin = await person(server.port, 'Admin', { account: await pass('a-admin', 'Admin'), admin: 'test-admin-key' })
      const viewer = await person(server.port, 'Viewer', { account: await pass('a-viewer', 'Viewer') })
      const welcome = await admin.next('welcome')
      await viewer.next('welcome')
      const gen = welcome.channels.find((c) => c.kind === 'text')!
      admin.send({ t: 'webhook_create', channel: gen.id, name: 'Deploys' })
      const secret = await admin.next('webhook_secret')
      const hookUrl = new URL(secret.url)

      const startRes = await fetch(`http://127.0.0.1:${server.port}${hookUrl.pathname}?wait=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          quiet: true,
          embeds: [{
            title: 'Docs Site',
            workflow: {
              state: 'running',
              steps: [
                { name: 'Gate', state: 'running' },
                { name: 'Build', state: 'pending' },
                { name: 'Deploy', state: 'pending' },
              ],
            },
          }],
        }),
      })
      expect(startRes.status).toBe(200)
      const created = (await startRes.json()) as { id: number }
      const liveStart = await admin.next('message', (m) => m.message.id === created.id)
      expect(liveStart.message.embeds?.[0]?.workflow?.state).toBe('running')

      const doneRes = await fetch(`http://127.0.0.1:${server.port}${hookUrl.pathname}/messages/${created.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          embeds: [{
            title: 'Docs Site',
            url: 'https://docs.example.com',
            workflow: {
              state: 'passed',
              steps: [
                { name: 'Gate', state: 'done', seconds: 8, info: '142 tests' },
                { name: 'Build', state: 'done', seconds: 19 },
                { name: 'Deploy', state: 'done', seconds: 5 },
              ],
            },
            footer: 'fe62408 · Ayk · 32s',
          }],
        }),
      })
      expect(doneRes.status).toBe(200)
      const liveDone = await admin.next('edited', (m) => m.message.id === created.id)
      expect(liveDone.message.embeds?.[0]?.workflow?.state).toBe('passed')
      expect(liveDone.message.embeds?.[0]?.workflow?.steps[0]?.info).toBe('142 tests')

      // PATCH transition into failed updates card cleanly and accepts multi-embed per-index failure transitions.
      const failRes = await fetch(`http://127.0.0.1:${server.port}${hookUrl.pathname}/messages/${created.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          embeds: [{
            title: 'Docs Site',
            icon: 'package',
            workflow: {
              state: 'failed',
              steps: [
                { name: 'Gate', state: 'failed', seconds: 5 },
                { name: 'Build', state: 'running' },
              ],
              error: 'test failed',
            },
          }],
        }),
      })
      expect(failRes.status).toBe(200)
      const liveFail = await admin.next('edited', (m) => m.message.id === created.id && m.message.embeds?.[0]?.workflow?.state === 'failed')
      expect(liveFail.message.embeds?.[0]?.icon).toBe('package')
      expect(liveFail.message.embeds?.[0]?.workflow?.steps[0]?.state).toBe('failed')
      expect(liveFail.message.embeds?.[0]?.workflow?.steps[1]?.state).toBe('skipped')
    } finally {
      server.stop()
    }
  })

  test('owner-uploaded webhook avatars validate image files, update existing cards, and clean up unreferenced files', async () => {
    const dir = folder()
    const server = start({ port: 0, data: dir, quiet: true, accountKey: passKey })
    try {
      server.store.setSetting('admin_key', 'test-admin-key')
      const admin = await person(server.port, 'Admin', { account: await pass('a-admin', 'Admin'), admin: 'test-admin-key' })
      const viewer = await person(server.port, 'Viewer', { account: await pass('a-viewer', 'Viewer') })
      const welcome = await admin.next('welcome')
      await viewer.next('welcome')
      const gen = welcome.channels.find((c) => c.kind === 'text')!

      const imgA = '11111111111111111111111111111111'
      const imgB = '22222222222222222222222222222222'
      const imgC = '33333333333333333333333333333333'
      const txtFile = '44444444444444444444444444444444'
      server.store.addFile({ id: imgA, type: 'image/png', width: 256, height: 256 }, 128, welcome.me)
      server.store.addFile({ id: imgB, type: 'image/webp', width: 256, height: 256 }, 128, welcome.me)
      server.store.addFile({ id: imgC, type: 'image/png', width: 256, height: 256 }, 128, welcome.me)
      server.store.addFile({ id: txtFile, type: 'text/plain', width: 0, height: 0, name: 'note.txt' }, 64, welcome.me)

      // Reject unknown or non-image avatar IDs on create.
      admin.send({ t: 'webhook_create', channel: gen.id, name: 'BadUnknown', avatar: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })
      expect((await admin.next('error')).code).toBe('bad')
      admin.send({ t: 'webhook_create', channel: gen.id, name: 'BadMime', avatar: txtFile })
      expect((await admin.next('error')).code).toBe('bad')

      // Create webhook without avatar and post a first message.
      admin.send({ t: 'webhook_create', channel: gen.id, name: 'Rooftop Deploy', color: '#5B6CFA' })
      const list1 = await admin.next('webhooks')
      const secret = await admin.next('webhook_secret')
      const hook = list1.hooks[0]!
      expect(hook.avatar).toBeUndefined()
      const hookUrl = new URL(secret.url)

      const post1 = await fetch(`http://127.0.0.1:${server.port}${hookUrl.pathname}?wait=true`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: 'Deploy v1' }),
      })
      expect(post1.status).toBe(200)
      const msg1 = (await post1.json()) as { id: number }
      const live1 = await admin.next('message', (m) => m.message.id === msg1.id)
      expect(live1.message.webhook?.avatar).toBeUndefined()

      // Reject non-image avatar on update.
      admin.send({ t: 'webhook_update', channel: gen.id, id: hook.id, avatar: txtFile })
      expect((await admin.next('error')).code).toBe('bad')

      // Attach imgA: summary, live broadcast to viewers, AND existing msg1 all reflect imgA.
      admin.send({ t: 'webhook_update', channel: gen.id, id: hook.id, avatar: imgA })
      const list2 = await admin.next('webhooks')
      const bcastA = await viewer.next('webhook_avatar', (m) => m.id === hook.id)
      expect(bcastA).toMatchObject({ channel: gen.id, id: hook.id, avatar: imgA })
      expect(list2.hooks[0]!.avatar).toBe(imgA)
      expect(server.store.message(msg1.id)?.webhook?.avatar).toBe(imgA)

      // Test card and fresh HTTP POST both carry imgA.
      admin.send({ t: 'webhook_test', channel: gen.id, id: hook.id })
      const testMsg = await admin.next('message', (m) => m.message.webhook?.id === hook.id && (m.message.embeds?.length ?? 0) > 0)
      expect(testMsg.message.webhook?.avatar).toBe(imgA)
      await admin.next('webhooks')

      // Replace imgA with imgB: imgA is freed immediately, viewers get live update, existing messages switch to imgB.
      admin.send({ t: 'webhook_update', channel: gen.id, id: hook.id, avatar: imgB })
      const list3 = await admin.next('webhooks')
      const bcastB = await viewer.next('webhook_avatar', (m) => m.id === hook.id)
      expect(bcastB).toMatchObject({ channel: gen.id, id: hook.id, avatar: imgB })
      expect(list3.hooks[0]!.avatar).toBe(imgB)
      expect(server.store.message(msg1.id)?.webhook?.avatar).toBe(imgB)
      expect(server.store.file(imgA)).toBeNull()
      expect(server.store.file(imgB)).not.toBeNull()

      // Delete webhook with historical messages: msg1 keeps imgB snapshot and file stays referenced.
      admin.send({ t: 'webhook_delete', channel: gen.id, id: hook.id })
      await admin.next('webhooks')
      expect(server.store.message(msg1.id)?.webhook?.avatar).toBe(imgB)
      expect(server.store.file(imgB)).not.toBeNull()

      // Webhook created with avatar and deleted with 0 messages frees its image immediately.
      admin.send({ t: 'webhook_create', channel: gen.id, name: 'UnusedHook', avatar: imgC })
      const list4 = await admin.next('webhooks')
      await admin.next('webhook_secret')
      const unused = list4.hooks[0]!
      expect(unused.avatar).toBe(imgC)
      admin.send({ t: 'webhook_delete', channel: gen.id, id: unused.id })
      await admin.next('webhooks')
      expect(server.store.file(imgC)).toBeNull()

      // Clearing avatar with null removes it from summary, history, and storage.
      const imgD = '55555555555555555555555555555555'
      server.store.addFile({ id: imgD, type: 'image/png', width: 256, height: 256 }, 128, welcome.me)
      admin.send({ t: 'webhook_create', channel: gen.id, name: 'ClearMe', avatar: imgD })
      const list5 = await admin.next('webhooks')
      await admin.next('webhook_secret')
      const clearHook = list5.hooks[0]!
      admin.send({ t: 'webhook_test', channel: gen.id, id: clearHook.id })
      const clearMsg = await admin.next('message', (m) => m.message.webhook?.id === clearHook.id)
      await admin.next('webhooks')
      expect(clearMsg.message.webhook?.avatar).toBe(imgD)
      admin.send({ t: 'webhook_update', channel: gen.id, id: clearHook.id, avatar: null })
      const list6 = await admin.next('webhooks')
      const bcastClear = await viewer.next('webhook_avatar', (m) => m.id === clearHook.id)
      expect(bcastClear).toMatchObject({ channel: gen.id, id: clearHook.id, avatar: null })
      expect(list6.hooks[0]!.avatar).toBeUndefined()
      expect(server.store.message(clearMsg.message.id)?.webhook?.avatar).toBeUndefined()
      expect(server.store.file(imgD)).toBeNull()
    } finally {
      server.stop()
    }
  })

  test('GitHub webhooks cache repo logo and actor avatar safely on the server with zero client IP leaks', async () => {
    expect(cleanWebhookFileId('a'.repeat(32))).toBe('a'.repeat(32))
    expect(cleanWebhookFileId('https://tracker.evil/a.png')).toBeUndefined()
    expect(safeGithubAvatarUrl('https://avatars.githubusercontent.com/u/143098904?v=4')).toBe('https://avatars.githubusercontent.com/u/143098904?v=4&s=96')
    expect(safeGithubAvatarUrl('https://tracker.evil/u/1.png')).toBeUndefined()
    expect(safeGithubAvatarUrl('https://avatars.githubusercontent.com.evil.com/u/1')).toBeUndefined()
    expect(safeGithubAvatarUrl('http://avatars.githubusercontent.com/u/1')).toBeUndefined()
    expect(extractGithubAvatarUrls({
      repository: { owner: { avatar_url: 'https://avatars.githubusercontent.com/u/999?v=4' } },
      sender: { avatar_url: 'https://avatars.githubusercontent.com/u/143098904?v=4' },
    })).toEqual({
      repo: 'https://avatars.githubusercontent.com/u/999?v=4&s=96',
      author: 'https://avatars.githubusercontent.com/u/143098904?v=4&s=96',
    })
    const badIds = parseWebhookPayload({
      embeds: [{ title: 'Test', thumbnail: 'https://tracker.evil/a.png', authorAvatar: 'http://127.0.0.1/b.png' }],
    })
    expect(badIds.ok).toBe(true)
    if (badIds.ok) {
      expect(badIds.data.embeds[0]!.thumbnail).toBeUndefined()
      expect(badIds.data.embeds[0]!.authorAvatar).toBeUndefined()
    }

    const pngRepo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6pYAAAAASUVORK5CYII=', 'base64')
    const pngAuthor = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64')

    const realFetch = globalThis.fetch
    const fetchedUrls: string[] = []
    let failGithub = false
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = input instanceof Request ? input.url : String(input)
      if (u.startsWith('https://avatars.githubusercontent.com/')) {
        fetchedUrls.push(u)
        if (failGithub) throw new Error('offline')
        const body = u.includes('/u/999') ? pngRepo : pngAuthor
        return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } })
      }
      return realFetch(input, init)
    }) as typeof fetch

    const server = start({ port: 0, data: folder(), media: false, quiet: true, accountKey: passKey })
    try {
      server.store.setSetting('admin_key', 'test-admin-key')
      const base = `http://127.0.0.1:${server.port}`
      const admin = await person(server.port, 'Alex', { account: await pass('a-admin', 'Alex'), admin: 'test-admin-key' })
      const welcome = await admin.next('welcome')
      const gen = welcome.channels.find((c) => c.kind === 'text')!

      admin.send({ t: 'webhook_create', channel: gen.id, name: 'GitHub', color: '#22C55E' })
      await admin.next('webhooks')
      const sec = await admin.next('webhook_secret')
      const hookPath = new URL(sec.url).pathname
      const ghUrl = `${base}${hookPath}/github`

      const prBody = JSON.stringify({
        action: 'opened',
        repository: {
          full_name: 'rooftop-gg/rooftop',
          html_url: 'https://github.com/rooftop-gg/rooftop',
          owner: { avatar_url: 'https://avatars.githubusercontent.com/u/999?v=4' },
        },
        sender: { login: 'leGrandHeri', avatar_url: 'https://avatars.githubusercontent.com/u/143098904?v=4' },
        pull_request: {
          number: 10,
          title: 'Ask why when someone deletes their account',
          html_url: 'https://github.com/rooftop-gg/rooftop/pull/10',
          merged: false,
        },
      })

      const res1 = await realFetch(ghUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
        body: prBody,
      })
      expect(res1.status).toBe(204)
      const msg1 = await admin.next('message', (m) => (m.message.embeds?.length ?? 0) > 0)
      const emb1 = msg1.message.embeds![0]!
      expect(emb1.thumbnail).toMatch(/^[0-9a-f]{32}$/)
      expect(emb1.authorAvatar).toMatch(/^[0-9a-f]{32}$/)
      expect(emb1.thumbnail).not.toBe(emb1.authorAvatar)
      expect(fetchedUrls).toHaveLength(2)
      expect(server.store.letGoFile(emb1.thumbnail!)).toBe(false)
      expect(server.store.letGoFile(emb1.authorAvatar!)).toBe(false)

      const imgRes = await realFetch(`${base}/files/${emb1.authorAvatar}`)
      expect(imgRes.status).toBe(200)

      // Repeat webhook hits in-memory cache (zero extra outbound fetches).
      const res2 = await realFetch(ghUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
        body: prBody,
      })
      expect(res2.status).toBe(204)
      const msg2 = await admin.next('message', (m) => m.message.id !== msg1.message.id && (m.message.embeds?.length ?? 0) > 0)
      expect(msg2.message.embeds![0]!.thumbnail).toBe(emb1.thumbnail)
      expect(msg2.message.embeds![0]!.authorAvatar).toBe(emb1.authorAvatar)
      expect(fetchedUrls).toHaveLength(2)

      // Offline fetch fails soft and never fetches non-GitHub hosts.
      failGithub = true
      const res3 = await realFetch(ghUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
        body: JSON.stringify({
          action: 'closed',
          repository: {
            full_name: 'rooftop-gg/rooftop',
            html_url: 'https://github.com/rooftop-gg/rooftop',
            owner: { avatar_url: 'https://avatars.githubusercontent.com/u/777?v=4' },
          },
          sender: { login: 'alexfrih', avatar_url: 'https://tracker.evil/nope.png' },
          pull_request: { number: 11, title: 'Offline fallback', html_url: 'https://github.com/rooftop-gg/rooftop/pull/11', merged: true },
        }),
      })
      expect(res3.status).toBe(204)
      const msg3 = await admin.next('message', (m) => m.message.id !== msg2.message.id && (m.message.embeds?.length ?? 0) > 0)
      expect(msg3.message.embeds![0]!.thumbnail).toBeUndefined()
      expect(msg3.message.embeds![0]!.authorAvatar).toBeUndefined()
      expect(fetchedUrls.some((u) => u.includes('tracker.evil'))).toBe(false)

      // Generic webhook strips nonexistent file IDs and keeps real stored image IDs.
      const res4 = await realFetch(`${base}${hookPath}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          embeds: [{
            title: 'Custom embed',
            thumbnail: emb1.thumbnail,
            authorAvatar: 'ffffffffffffffffffffffffffffffff',
            footer: 'By bot',
          }],
        }),
      })
      expect(res4.status).toBe(204)
      const msg4 = await admin.next('message', (m) => m.message.id !== msg3.message.id && (m.message.embeds?.length ?? 0) > 0)
      expect(msg4.message.embeds![0]!.thumbnail).toBe(emb1.thumbnail)
      expect(msg4.message.embeds![0]!.authorAvatar).toBeUndefined()
    } finally {
      globalThis.fetch = realFetch
      server.stop()
    }
  })
})
