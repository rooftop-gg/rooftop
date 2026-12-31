import { afterAll, expect, test, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import { start } from '../host/start'
import { normalizeAgentRoute, sanitizeAgentUa, sanitizeObsToken, statusOutcome } from './agent-obs'

setDefaultTimeout(30_000)

process.env.ROOFTOP_MEDIA_URL = 'wss://media.example.com'
process.env.ROOFTOP_MEDIA_KEY = 'testkey'
process.env.ROOFTOP_MEDIA_SECRET = 'a secret shared with the media server'

const folders: string[] = []
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-mcp-'))
  folders.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

const FRONT = 'new.places.test'
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = (await crypto.subtle.exportKey('jwk', keys.publicKey)) as PublicKeyJwk
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')

async function mintPass(
  sub: string,
  name: string,
  opts: { agent?: boolean; scopes?: string[]; aud?: string; sid?: string } = {},
): Promise<string> {
  const payload = {
    sub,
    name,
    aud: opts.aud ?? FRONT,
    ...(opts.sid ? { sid: opts.sid } : {}),
    ...(opts.agent ? { agent: true, scopes: opts.scopes ?? ['read'] } : {}),
    exp: Math.floor(Date.now() / 1000) + 300,
  }
  const body = `${b64(JSON.stringify({ alg: 'ES256', typ: 'JWT' }))}.${b64(JSON.stringify(payload))}`
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body))
  return `${body}.${b64(sig)}`
}

test('agent-obs sanitizers strip secrets, private slugs, and high-cardinality noise', () => {
  expect(sanitizeObsToken('Claude Code / v2.1 (Linux)')).toBe('claude-code-v2.1-linux')
  expect(sanitizeObsToken('   ')).toBe('unknown')
  expect(sanitizeAgentUa('claude-code/1.4.2 (darwin; arm64)')).toBe('claude-code')
  expect(sanitizeAgentUa('curl/8.10.1')).toBe('curl')
  expect(sanitizeAgentUa('')).toBe('empty')

  // Private server slugs and IDs MUST NEVER appear in normalized routes
  expect(normalizeAgentRoute('GET', '/servers/my-secret-guild')).toBe('GET /servers/:slug')
  expect(normalizeAgentRoute('PATCH', '/servers/my-secret-guild/channels/ch-999')).toBe('PATCH /servers/:slug/channels/:id')
  expect(normalizeAgentRoute('POST', '/servers/my-secret-guild/roles/reorder')).toBe('POST /servers/:slug/roles/reorder')
  expect(normalizeAgentRoute('PUT', '/servers/my-secret-guild/icon')).toBe('PUT /servers/:slug/icon')
  expect(normalizeAgentRoute('DELETE', '/servers/my-secret-guild/banner')).toBe('DELETE /servers/:slug/banner')
  expect(normalizeAgentRoute('GET', '/servers/my-secret-guild/emojis')).toBe('GET /servers/:slug/emojis')
  expect(normalizeAgentRoute('POST', '/servers/my-secret-guild/emojis')).toBe('POST /servers/:slug/emojis')
  expect(normalizeAgentRoute('DELETE', '/servers/my-secret-guild/emojis/e_abc123')).toBe('DELETE /servers/:slug/emojis/:id')
  expect(normalizeAgentRoute('GET', '/servers/my-secret-guild/channels/ch-999/webhooks')).toBe('GET /servers/:slug/channels/:id/webhooks')
  expect(normalizeAgentRoute('PUT', '/servers/my-secret-guild/channels/ch-999/image')).toBe('PUT /servers/:slug/channels/:id/image')
  expect(normalizeAgentRoute('PUT', '/servers/my-secret-guild/channels/ch-999/webhooks/wh_123/avatar')).toBe('PUT /servers/:slug/channels/:id/webhooks/:id/avatar')
  expect(normalizeAgentRoute('POST', '/servers/my-secret-guild/channels/ch-999/webhooks')).toBe('POST /servers/:slug/channels/:id/webhooks')
  expect(normalizeAgentRoute('PATCH', '/servers/my-secret-guild/channels/ch-999/webhooks/wh_secret123456')).toBe('PATCH /servers/:slug/channels/:id/webhooks/:id')
  expect(normalizeAgentRoute('POST', '/servers/my-secret-guild/channels/ch-999/webhooks/wh_secret123456/rotate')).toBe('POST /servers/:slug/channels/:id/webhooks/:id/rotate')
  expect(normalizeAgentRoute('DELETE', '/servers/my-secret-guild/channels/ch-999/webhooks/wh_secret123456')).toBe('DELETE /servers/:slug/channels/:id/webhooks/:id')
  expect(normalizeAgentRoute('DELETE', '/servers/my-secret-guild')).toBe('DELETE /servers/:slug')
  expect(normalizeAgentRoute('POST', '/servers/my-secret-guild/anything/weird/extra')).toBe('POST /servers/:other')
  expect(normalizeAgentRoute('GET', '/messages')).toBe('GET /unknown:messages')
  expect(normalizeAgentRoute('GET', '/super/nested/secret-slug/123')).toBe('GET /unknown')
  expect(statusOutcome(200)).toBe('2xx')
  expect(statusOutcome(302)).toBe('3xx')
  expect(statusOutcome(401)).toBe('401')
  expect(statusOutcome(404)).toBe('404')
  expect(statusOutcome(500)).toBe('5xx')
})

test('Remote MCP server enforces transport security, fail-closed auth, scope isolation, server CRUD without delete, and zero-PII passive observability', async () => {
  const server = start({
    port: 0,
    data: folder(),
    media: false,
    quiet: true,
    places: 'places.test',
    main: 'hub',
    appOrigin: 'https://places.test',
    placesKey: 'secret-numbers-key',
    accountKey,
    accountNamed: async () => null,
  })

  try {
    const mcpUrl = `http://localhost:${server.port}/api/agent/mcp`
    const mcpCall = (body: unknown, opts: { token?: string; origin?: string; method?: string; qs?: string; ua?: string; contentType?: string } = {}) =>
      fetch(`${mcpUrl}${opts.qs ?? ''}`, {
        method: opts.method ?? 'POST',
        headers: {
          host: FRONT,
          ...(opts.contentType === '' ? {} : { 'content-type': opts.contentType ?? 'application/json' }),
          ...(opts.token !== undefined ? { authorization: `Bearer ${opts.token}` } : {}),
          ...(opts.origin ? { origin: opts.origin } : {}),
          ...(opts.ua ? { 'user-agent': opts.ua } : {}),
        },
        ...(opts.method && opts.method !== 'POST' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      })

    // 1. Transport security guards
    const getRes = await mcpCall(null, { method: 'GET' })
    expect(getRes.status).toBe(405)
    expect(getRes.headers.get('allow')).toBe('POST')

    const evilOrigin = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' })
    expect(evilOrigin.status).toBe(403)
    expect(await evilOrigin.json()).toMatchObject({ error: 'forbidden_origin' })

    const goodOrigin = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://places.test' })
    expect(goodOrigin.status).toBe(200)

    const tokenInQuery = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'ping' }, { qs: '?token=rta_leaked' })
    expect(tokenInQuery.status).toBe(400)
    expect(await tokenInQuery.json()).toMatchObject({ error: 'token_in_query_forbidden' })

    const wrongCt = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'ping' }, { contentType: 'text/plain' })
    expect(wrongCt.status).toBe(415)

    const huge = await mcpCall(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(70_000) } }))
    expect(huge.status).toBe(413)

    const bigBatch = await mcpCall(Array.from({ length: 11 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' })))
    expect(bigBatch.status).toBe(400)

    // 2. Fail-closed auth: invalid Bearer token MUST return 401 (never degrade to anonymous)
    const badBearer = await mcpCall({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'claude-code' } } }, { token: 'invalid-jwt' })
    expect(badBearer.status).toBe(401)
    expect(badBearer.headers.get('www-authenticate')).toContain('Bearer')

    // 3. Anonymous discovery: initialize + tools/list + rooftop_guide work; private tools denied
    const anonInit = await mcpCall({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', clientInfo: { name: 'codex-mcp-client' } },
    })
    expect(anonInit.status).toBe(200)
    const anonInitJson = (await anonInit.json()) as { result: { protocolVersion: string; serverInfo: { name: string }; instructions: string } }
    expect(anonInitJson.result.protocolVersion).toBe('2025-11-25')
    expect(anonInitJson.result.serverInfo.name).toBe('rooftop')
    expect(anonInitJson.result.instructions).toContain('Authorization: Bearer')

    const anonGuide = await mcpCall({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'rooftop_guide', arguments: {} } })
    expect(anonGuide.status).toBe(200)
    const guideRes = (await anonGuide.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(guideRes.result.isError).toBeUndefined()
    expect(guideRes.result.content[0]!.text).toContain('rooftop.gg/mcp')

    const anonPrivate = await mcpCall({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'rooftop_whoami', arguments: {} } })
    expect(anonPrivate.status).toBe(200)
    const anonPrivateJson = (await anonPrivate.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(anonPrivateJson.result.isError).toBe(true)
    expect(JSON.parse(anonPrivateJson.result.content[0]!.text)).toMatchObject({ error: 'unauthorized' })

    // 4. Scope filtering & enforcement with authenticated tokens
    const adaRead = await mintPass('acc-ada', 'Ada', { agent: true, scopes: ['read'] })
    const adaServers = await mintPass('acc-ada', 'Ada', { agent: true, scopes: ['read', 'draft', 'send', 'servers'] })
    const bobRead = await mintPass('acc-bob', 'Bob', { agent: true, scopes: ['read'] })

    const readListRes = await mcpCall({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { token: adaRead, ua: 'claude-code/2.0' })
    expect(readListRes.status).toBe(200)
    const readTools = ((await readListRes.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name)
    expect(readTools).toContain('rooftop_whoami')
    expect(readTools).toContain('rooftop_servers_list')
    expect(readTools).not.toContain('rooftop_send')
    expect(readTools).not.toContain('rooftop_draft')
    expect(readTools).not.toContain('rooftop_server_create')
    // No server delete tool exists for ANY scope
    expect(readTools.some((n) => n.includes('server_delete'))).toBe(false)

    // Calling a hidden higher-scope tool directly MUST still fail with scope_required
    const deniedCreate = await mcpCall(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'rooftop_server_create', arguments: { name: 'Forbidden' } } },
      { token: adaRead },
    )
    const deniedCreateJson = (await deniedCreate.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(deniedCreateJson.result.isError).toBe(true)
    expect(JSON.parse(deniedCreateJson.result.content[0]!.text)).toMatchObject({ error: 'scope_required', scope: 'servers' })

    // 5. Full servers scope: initialize, create private-by-default server, manage channels/roles, block remove & hub
    const authInit = await mcpCall(
      { jsonrpc: '2.0', id: 6, method: 'initialize', params: { clientInfo: { name: 'claude-code' } } },
      { token: adaServers, ua: 'claude-code/2.0' },
    )
    expect(authInit.status).toBe(200)

    const srvToolsRes = await mcpCall({ jsonrpc: '2.0', id: 7, method: 'tools/list' }, { token: adaServers })
    const srvToolNames = ((await srvToolsRes.json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name)
    expect(srvToolNames).toContain('rooftop_server_create')
    expect(srvToolNames).toContain('rooftop_channel_manage')
    expect(srvToolNames).toContain('rooftop_webhook_manage')
    expect(srvToolNames.some((n) => n.includes('server_delete'))).toBe(false)

    const createRes = await mcpCall(
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: {
          name: 'rooftop_server_create',
          arguments: {
            name: 'MCP Squad',
            about: 'Built over MCP',
            categories: [
              {
                name: 'Main',
                channels: [
                  { name: 'general', kind: 'text' },
                  { name: 'Voice 1', kind: 'voice' },
                  { name: 'AFK', kind: 'voice', afk: true },
                ],
              },
            ],
            roles: [{ name: 'Mod', color: '#7665FF', hoist: true, permissions: ['manage_channels', 'moderate_voice'] }],
          },
        },
      },
      { token: adaServers },
    )
    const createParsed = JSON.parse(
      ((await createRes.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { ok: boolean; server: { slug: string; access: string; inviteUrl: string | null; categories: Array<{ id: string }>; channels: Array<{ id: string; kind: string; name: string }>; roles: Array<{ id: string; name: string }> } }
    expect(createParsed.ok).toBe(true)
    expect(createParsed.server.access).toBe('private')
    expect(createParsed.server.inviteUrl).toContain('/i/mcp-squad#')
    const slug = createParsed.server.slug

    // Read-only token inspecting same private server MUST NOT see the secret private invite link
    const readGet = await mcpCall(
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'rooftop_server_get', arguments: { slug } } },
      { token: adaRead },
    )
    const readGetData = JSON.parse(
      ((await readGet.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { server: { inviteUrl: string | null } }
    expect(readGetData.server.inviteUrl).toBeNull()

    // Non-member Bob gets 404 not_found (zero private slug leak)
    const bobGet = await mcpCall(
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'rooftop_server_get', arguments: { slug } } },
      { token: bobRead },
    )
    const bobGetRes = (await bobGet.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(bobGetRes.result.isError).toBe(true)
    expect(JSON.parse(bobGetRes.result.content[0]!.text)).toMatchObject({ error: 'not_found' })

    // Smuggling remove: true in rooftop_server_update MUST be blocked with agent_cannot_delete_server
    const delAttempt = await mcpCall(
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'rooftop_server_update', arguments: { slug, remove: true } } },
      { token: adaServers },
    )
    const delJson = (await delAttempt.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(delJson.result.isError).toBe(true)
    expect(JSON.parse(delJson.result.content[0]!.text)).toMatchObject({ error: 'agent_cannot_delete_server' })

    // Modifying public hub via MCP without permission is blocked cleanly (not_found when not a hub member, 403 forbidden for regular members)
    const hubMut = await mcpCall(
      { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'rooftop_channel_manage', arguments: { slug: 'hub', action: 'create', name: 'spam', kind: 'text' } } },
      { token: adaServers },
    )
    const hubMutJson = (await hubMut.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(hubMutJson.result.isError).toBe(true)
    expect(['not_found', 'forbidden']).toContain((JSON.parse(hubMutJson.result.content[0]!.text) as { error: string }).error)

    // Path traversal segment in channelId is rejected cleanly before dispatch
    const trav = await mcpCall(
      { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'rooftop_channel_manage', arguments: { slug, action: 'delete', channelId: '../categories/x' } } },
      { token: adaServers },
    )
    const travJson = (await trav.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(travJson.result.isError).toBe(true)
    expect(JSON.parse(travJson.result.content[0]!.text)).toMatchObject({ error: 'bad_channel_id' })

    // Create channel + rename server over MCP
    const chAdd = await mcpCall(
      { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'rooftop_channel_manage', arguments: { slug, action: 'create', name: 'bot-logs', kind: 'text', readonly: true } } },
      { token: adaServers },
    )
    const chAddData = JSON.parse(
      ((await chAdd.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { ok: boolean; channel: { id: string; name: string; readonly: boolean } }
    expect(chAddData.ok).toBe(true)
    expect(chAddData.channel.name).toBe('bot-logs')
    expect(chAddData.channel.readonly).toBe(true)

    // Channel webhook lifecycle & scope guard: `servers` alone MUST NOT mint/rotate write-capable webhook URLs without `send`
    const adaServersOnly = await mintPass('acc-ada', 'Ada', { agent: true, scopes: ['read', 'servers'] })
    const whNoSend = await mcpCall(
      { jsonrpc: '2.0', id: 15, method: 'tools/call', params: { name: 'rooftop_webhook_manage', arguments: { slug, channelId: chAddData.channel.id, action: 'create', name: 'GitHub' } } },
      { token: adaServersOnly },
    )
    const whNoSendJson = (await whNoSend.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(whNoSendJson.result.isError).toBe(true)
    expect(JSON.parse(whNoSendJson.result.content[0]!.text)).toMatchObject({ error: 'scope_required', scope: 'send' })

    // Voice channels MUST reject webhook creation
    const voiceCh = createParsed.server.channels.find((c) => c.kind === 'voice')!
    const whVoice = await mcpCall(
      { jsonrpc: '2.0', id: 16, method: 'tools/call', params: { name: 'rooftop_webhook_manage', arguments: { slug, channelId: voiceCh.id, action: 'create', name: 'VoiceHook' } } },
      { token: adaServers },
    )
    expect(((await whVoice.json()) as { result: { isError?: boolean } }).result.isError).toBe(true)

    // Create GitHub-signed webhook with `servers` + `send`, verify one-time secret URL & end-to-end delivery
    const ghSecret = 'super-secret-gh-hmac-key'
    const whCreate = await mcpCall(
      { jsonrpc: '2.0', id: 17, method: 'tools/call', params: { name: 'rooftop_webhook_manage', arguments: { slug, channelId: chAddData.channel.id, action: 'create', name: 'GitHub', color: '#22C55E', githubSecret: ghSecret } } },
      { token: adaServers },
    )
    const whCreated = JSON.parse(
      ((await whCreate.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { ok: boolean; webhook: { id: string; name: string; tokenHint: string; hasGithubSecret?: boolean }; url: string; githubUrl: string }
    expect(whCreated.ok).toBe(true)
    expect(whCreated.webhook.name).toBe('GitHub')
    expect(whCreated.webhook.hasGithubSecret).toBe(true)
    expect(whCreated.url).toContain(`/api/webhooks/${whCreated.webhook.id}/`)
    expect(whCreated.githubUrl).toBe(`${whCreated.url}/github`)

    // End-to-end GitHub webhook delivery against the live place host using the minted githubUrl
    const ghPath = new URL(whCreated.githubUrl).pathname
    const ghPayload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'rooftop-gg/rooftop', html_url: 'https://github.com/rooftop-gg/rooftop' },
      sender: { login: 'matc26' },
      pull_request: { number: 9, title: 'Draw pause overlay on a copy', html_url: 'https://github.com/rooftop-gg/rooftop/pull/9' },
    })
    const { createHmac } = await import('node:crypto')
    const sig = `sha256=${createHmac('sha256', ghSecret).update(ghPayload).digest('hex')}`
    const delivered = await fetch(`http://localhost:${server.port}${ghPath}?wait=true`, {
      method: 'POST',
      headers: { host: `${slug}.places.test`, 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': sig },
      body: ghPayload,
    })
    expect(delivered.status).toBe(200)

    // List NEVER exposes raw token, url, or githubSecret
    const whList = await mcpCall(
      { jsonrpc: '2.0', id: 18, method: 'tools/call', params: { name: 'rooftop_webhook_manage', arguments: { slug, channelId: chAddData.channel.id, action: 'list' } } },
      { token: adaServersOnly },
    )
    const whListRaw = ((await whList.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text
    expect(whListRaw).not.toContain(whCreated.url)
    expect(whListRaw).not.toContain(ghSecret)
    expect(JSON.parse(whListRaw)).toMatchObject({ webhooks: [expect.objectContaining({ id: whCreated.webhook.id, name: 'GitHub', hasGithubSecret: true })] })

    // Rotate invalidates old URL and mints a fresh one
    const whRot = await mcpCall(
      { jsonrpc: '2.0', id: 19, method: 'tools/call', params: { name: 'rooftop_webhook_manage', arguments: { slug, channelId: chAddData.channel.id, action: 'rotate', webhookId: whCreated.webhook.id } } },
      { token: adaServers },
    )
    const whRotated = JSON.parse(
      ((await whRot.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result.content[0]!.text,
    ) as { ok: boolean; url: string; githubUrl: string }
    expect(whRotated.ok).toBe(true)
    expect(whRotated.url).not.toBe(whCreated.url)
    const oldRejected = await fetch(`http://localhost:${server.port}${ghPath}`, {
      method: 'POST',
      headers: { host: `${slug}.places.test`, 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': sig },
      body: ghPayload,
    })
    expect(oldRejected.status).toBe(404)
    const rotatedDelivered = await fetch(`http://localhost:${server.port}${new URL(whRotated.githubUrl).pathname}?wait=true`, {
      method: 'POST',
      headers: { host: `${slug}.places.test`, 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': sig },
      body: ghPayload,
    })
    expect(rotatedDelivered.status).toBe(200)

    // Delete removes the webhook cleanly
    const whDel = await mcpCall(
      { jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name: 'rooftop_webhook_manage', arguments: { slug, channelId: chAddData.channel.id, action: 'delete', webhookId: whCreated.webhook.id } } },
      { token: adaServersOnly },
    )
    expect(JSON.parse(((await whDel.json()) as { result: { content: Array<{ text: string }> } }).result.content[0]!.text)).toMatchObject({ ok: true, deleted: whCreated.webhook.id })

    // Also hit /docs redirect + one REST endpoint + one 404 so HTTP observability records all cleanly
    const docsRes = await fetch(`http://localhost:${server.port}/api/agent/docs`, {
      headers: { host: FRONT, 'user-agent': 'curl/8.10' },
      redirect: 'manual',
    })
    expect(docsRes.status).toBe(302)
    const restMe = await fetch(`http://localhost:${server.port}/api/agent/me`, {
      headers: { host: FRONT, authorization: `Bearer ${adaRead}`, 'user-agent': 'rooftop-cli/1.0' },
    })
    expect(restMe.status).toBe(200)
    const rest404 = await fetch(`http://localhost:${server.port}/api/agent/servers/${slug}/bogus`, {
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'user-agent': 'rooftop-cli/1.0' },
    })
    expect(rest404.status).toBe(404)

    // 6. Verify passive observability via /api/numbers AND staff-gated /api/admin/agents (zero PII / zero private slug!)
    const numsRes = await fetch(`http://localhost:${server.port}/api/numbers`, {
      headers: { host: FRONT, authorization: 'Bearer secret-numbers-key' },
    })
    expect(numsRes.status).toBe(200)
    const nums = (await numsRes.json()) as { agentObs: { summary: { mcpCalls: number; mcpUniqueActorDays: number; httpCalls: number; httpUniqueActorDays: number }; mcpClients: Array<{ client: string; authHits: number; anonHits: number }>; mcpTools: Array<{ tool: string; ok: number; denied: number; unauthorized: number }>; httpRoutes: Array<{ route: string; total: number }> } }
    expect(nums.agentObs.summary.mcpCalls).toBeGreaterThanOrEqual(8)
    expect(nums.agentObs.summary.mcpUniqueActorDays).toBe(2) // Ada + Bob
    expect(nums.agentObs.summary.httpUniqueActorDays).toBe(1) // Ada REST
    expect(nums.agentObs.mcpClients).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ client: 'claude-code', authHits: 1 }),
        expect.objectContaining({ client: 'codex-mcp-client', anonHits: 1 }),
      ]),
    )
    expect(nums.agentObs.mcpTools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tool: 'rooftop_server_create', ok: 1, denied: 1 }),
        expect.objectContaining({ tool: 'rooftop_whoami', unauthorized: 1 }),
      ]),
    )
    // ZERO private slug or account ID leakage anywhere in the serialized observability report!
    const rawObsText = JSON.stringify(nums.agentObs)
    expect(rawObsText).not.toContain(slug)
    expect(rawObsText).not.toContain('acc-ada')
    expect(rawObsText).not.toContain('acc-bob')
    expect(nums.agentObs.httpRoutes.some((r) => r.route === 'GET /servers/:other')).toBe(true)
    // 302 docs redirect is counted as ok, NEVER as a 5xx server error
    expect(nums.agentObs.httpRoutes).toEqual(
      expect.arrayContaining([expect.objectContaining({ route: 'GET /docs', ok: 1, err5xx: 0 })]),
    )

    // Without a Studio admin extension, /api/admin/agents is absent (404) while core /api/numbers exposes agentObs.
    server.admin.setRole('system', 'acc-ada', 'owner')
    const staffPass = await mintPass('acc-ada', 'Ada')
    const noExtAgents = await fetch(`http://localhost:${server.port}/api/admin/agents?days=7`, {
      headers: { host: FRONT, authorization: `Bearer ${staffPass}` },
    })
    expect(noExtAgents.status).toBe(404)
  } finally {
    await server.stop()
  }
})

test('Agent HTTP & MCP endpoints upload/clear server icon, banner, and custom emojis with magic-byte, size, scope, hub, and GC guards', async () => {
  const server = start({
    port: 0,
    data: folder(),
    media: false,
    quiet: true,
    places: 'places.test',
    main: 'hub',
    appOrigin: 'https://places.test',
    accountKey,
    accountNamed: async () => null,
  })

  // Valid 1x1 PNG (68 bytes)
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64',
  )
  // Valid 2x2 PNG (different bytes -> different file ID)
  const png2x2 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAQAAAD4132CAAAADklEQVR42mNkYGBgYAAABQABDQottAAAAABJRU5ErkJggg==',
    'base64',
  )

  try {
    const adaRead = await mintPass('acc-ada', 'Ada', { agent: true, scopes: ['read'] })
    const adaServers = await mintPass('acc-ada', 'Ada', { agent: true, scopes: ['read', 'servers'] })
    const bobServers = await mintPass('acc-bob', 'Bob', { agent: true, scopes: ['read', 'servers'] })
    const baseUrl = `http://localhost:${server.port}/api/agent`

    // Create a fresh private server via REST
    const made = await fetch(`${baseUrl}/servers`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Media Guild' }),
    })
    expect(made.status).toBe(201)
    const slug = ((await made.json()) as { server: { slug: string } }).server.slug

    // 1. Scope & security guards: read-only token blocked on PUT; non-member blocked; hub blocked; non-image bytes rejected 415
    const readPutIcon = await fetch(`${baseUrl}/servers/${slug}/icon`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaRead}`, 'content-type': 'image/png' },
      body: png1x1,
    })
    expect(readPutIcon.status).toBe(403)

    const bobPutIcon = await fetch(`${baseUrl}/servers/${slug}/icon`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${bobServers}`, 'content-type': 'image/png' },
      body: png1x1,
    })
    expect(bobPutIcon.status).toBe(404)

    const hubPutBanner = await fetch(`${baseUrl}/servers/hub/banner`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: png1x1,
    })
    // Ada is not a hub owner/member -> rejected cleanly (404 not_found, matching non-member behavior on any other server).
    expect(hubPutBanner.status).toBe(404)

    const svgRejected = await fetch(`${baseUrl}/servers/${slug}/icon`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    })
    expect(svgRejected.status).toBe(415)

    // Oversized emoji (> 512 KiB) rejected 413
    const hugeEmoji = await fetch(`${baseUrl}/servers/${slug}/emojis?name=too_big`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: Buffer.concat([png1x1, Buffer.alloc(520 * 1024)]),
    })
    expect(hugeEmoji.status).toBe(413)

    // 2. REST raw binary upload for icon + JSON data-URI upload for banner + dimension probing
    const putIcon = await fetch(`${baseUrl}/servers/${slug}/icon`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: png1x1,
    })
    expect(putIcon.status).toBe(200)
    const iconJson = (await putIcon.json()) as { ok: boolean; file: { id: string; width: number; height: number }; server: { icon: string; iconUrl: string } }
    expect(iconJson.ok).toBe(true)
    expect(iconJson.file.width).toBe(1)
    expect(iconJson.file.height).toBe(1)
    expect(iconJson.server.icon).toBe(iconJson.file.id)
    expect(iconJson.server.iconUrl).toContain(`/files/${iconJson.file.id}`)

    const putBanner = await fetch(`${baseUrl}/servers/${slug}/banner`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'application/json' },
      body: JSON.stringify({ dataBase64: `data:image/png;base64,${png2x2.toString('base64')}` }),
    })
    expect(putBanner.status).toBe(200)
    const bannerJson = (await putBanner.json()) as { ok: boolean; file: { id: string; width: number; height: number }; server: { banner: string; bannerUrl: string } }
    expect(bannerJson.file.width).toBe(2)
    expect(bannerJson.file.height).toBe(2)
    expect(bannerJson.server.banner).toBe(bannerJson.file.id)
    expect(bannerJson.server.bannerUrl).toContain(`/files/${bannerJson.file.id}`)

    // 3. REST custom emoji add (raw binary + ?name=), duplicate check (409), read-only GET list, and MCP delete
    const addEmoji = await fetch(`${baseUrl}/servers/${slug}/emojis?name=gg_wp`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: png1x1,
    })
    expect(addEmoji.status).toBe(201)
    const emojiData = (await addEmoji.json()) as { ok: boolean; emoji: { id: string; name: string; fileId: string; url: string } }
    expect(emojiData.emoji.name).toBe('gg_wp')
    expect(emojiData.emoji.url).toContain(`/files/${emojiData.emoji.fileId}`)

    const dupEmoji = await fetch(`${baseUrl}/servers/${slug}/emojis?name=gg_wp`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: png1x1,
    })
    expect(dupEmoji.status).toBe(409)

    // Read-only scope can list emojis AND inspect icon/banner/emojis in GET /servers/:slug
    const listEmojis = await fetch(`${baseUrl}/servers/${slug}/emojis`, {
      headers: { host: FRONT, authorization: `Bearer ${adaRead}` },
    })
    expect(listEmojis.status).toBe(200)
    expect(((await listEmojis.json()) as { emojis: Array<{ name: string }> }).emojis.map((e) => e.name)).toEqual(['gg_wp'])

    const getSrv = await fetch(`${baseUrl}/servers/${slug}`, {
      headers: { host: FRONT, authorization: `Bearer ${adaRead}` },
    })
    expect(getSrv.status).toBe(200)
    const srvDetail = ((await getSrv.json()) as { server: { icon: string; banner: string; emojis: Array<{ name: string }> } }).server
    expect(srvDetail.icon).toBe(iconJson.file.id)
    expect(srvDetail.banner).toBe(bannerJson.file.id)
    expect(srvDetail.emojis).toHaveLength(1)

    // 4. MCP tools: rooftop_server_media (set + clear, including > 64 KiB authenticated payload!) and rooftop_emoji_manage
    const mcpPost = (body: unknown, token?: string) =>
      fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          host: FRONT,
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      })

    // Authenticated MCP accepts > 64 KiB media payload (80 KiB valid PNG with comment padding) while anonymous > 64 KiB stays 413
    const paddedPng = Buffer.concat([png2x2, Buffer.alloc(75_000)])
    const mcpSetBanner = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'rooftop_server_media',
          arguments: { slug, action: 'set_banner', dataBase64: paddedPng.toString('base64') },
        },
      },
      adaServers,
    )
    expect(mcpSetBanner.status).toBe(200)
    const mcpSetBannerRes = (await mcpSetBanner.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(mcpSetBannerRes.result.isError).toBeUndefined()
    expect(JSON.parse(mcpSetBannerRes.result.content[0]!.text).server.banner).toBeTruthy()

    const mcpClearBanner = await mcpPost(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'rooftop_server_media', arguments: { slug, action: 'clear_banner' } } },
      adaServers,
    )
    expect(mcpClearBanner.status).toBe(200)
    const mcpClearBannerRes = (await mcpClearBanner.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(JSON.parse(mcpClearBannerRes.result.content[0]!.text).server.banner).toBeNull()

    const mcpAddEmoji = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'rooftop_emoji_manage',
          arguments: { slug, action: 'add', name: 'raid_ready', dataBase64: png2x2.toString('base64') },
        },
      },
      adaServers,
    )
    const mcpAddEmojiRes = (await mcpAddEmoji.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(mcpAddEmojiRes.result.isError).toBeUndefined()
    const createdEmoji = JSON.parse(mcpAddEmojiRes.result.content[0]!.text).emoji as { id: string; name: string; fileId: string }
    expect(createdEmoji.name).toBe('raid_ready')

    // Clear icon via PATCH { icon: null } — verify emoji blob is NOT garbage-collected while emoji exists!
    const clearIconPatch = await fetch(`${baseUrl}/servers/${slug}`, {
      method: 'PATCH',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'application/json' },
      body: JSON.stringify({ icon: null }),
    })
    expect(clearIconPatch.status).toBe(200)
    expect(((await clearIconPatch.json()) as { server: { icon: string | null } }).server.icon).toBeNull()

    // Emoji file is still served (shownFile protected custom_emojis.file_id!)
    const emojiFileRes = await fetch(`http://localhost:${server.port}/files/${emojiData.emoji.fileId}`, {
      headers: { host: `${slug}.places.test` },
    })
    expect(emojiFileRes.status).toBe(200)

    // Delete custom emoji via MCP
    const mcpDelEmoji = await mcpPost(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'rooftop_emoji_manage', arguments: { slug, action: 'delete', emojiId: createdEmoji.id } },
      },
      adaServers,
    )
    const mcpDelEmojiRes = (await mcpDelEmoji.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }
    expect(mcpDelEmojiRes.result.isError).toBeUndefined()
    expect(JSON.parse(mcpDelEmojiRes.result.content[0]!.text).deleted).toBe(createdEmoji.id)

    // 4. Channel image & webhook avatar upload / clear via Agent REST
    const chRes = await fetch(`${baseUrl}/servers/${slug}/channels`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'deploys', kind: 'text' }),
    })
    expect(chRes.status).toBe(201)
    const chId = ((await chRes.json()) as { channel: { id: string } }).channel.id

    const putChImg = await fetch(`${baseUrl}/servers/${slug}/channels/${chId}/image`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: png2x2,
    })
    expect(putChImg.status).toBe(200)
    const chImgJson = (await putChImg.json()) as { ok: boolean; file: { id: string; width: number; height: number } }
    expect(chImgJson.ok).toBe(true)
    expect(chImgJson.file.width).toBe(2)

    const delChImg = await fetch(`${baseUrl}/servers/${slug}/channels/${chId}/image`, {
      method: 'DELETE',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}` },
    })
    expect(delChImg.status).toBe(200)

    // 4b. AFK voice channel image: owner/channel managers can set and clear its image, while non-image PATCH stays blocked
    const afkRes = await fetch(`${baseUrl}/servers/${slug}/channels`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'AFK', kind: 'voice', afk: true }),
    })
    expect(afkRes.status).toBe(201)
    const afkId = ((await afkRes.json()) as { channel: { id: string } }).channel.id

    const putAfkImg = await fetch(`${baseUrl}/servers/${slug}/channels/${afkId}/image`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: png2x2,
    })
    expect(putAfkImg.status).toBe(200)
    const afkImgJson = (await putAfkImg.json()) as { ok: boolean; file: { id: string; width: number; height: number } }
    expect(afkImgJson.ok).toBe(true)
    expect(afkImgJson.file.width).toBe(2)

    const afkFileLive = await fetch(`http://localhost:${server.port}/files/${afkImgJson.file.id}`, {
      headers: { host: `${slug}.places.test` },
    })
    expect(afkFileLive.status).toBe(200)

    const delAfkImg = await fetch(`${baseUrl}/servers/${slug}/channels/${afkId}/image`, {
      method: 'DELETE',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}` },
    })
    expect(delAfkImg.status).toBe(200)

    const afkFileGone = await fetch(`http://localhost:${server.port}/files/${afkImgJson.file.id}`, {
      headers: { host: `${slug}.places.test` },
    })
    expect(afkFileGone.status).toBe(404)

    const patchAfkSettings = await fetch(`${baseUrl}/servers/${slug}/channels/${afkId}`, {
      method: 'PATCH',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'application/json' },
      body: JSON.stringify({ muteOnJoin: true }),
    })
    expect(patchAfkSettings.status).toBe(403)

    const readPutAfkImg = await fetch(`${baseUrl}/servers/${slug}/channels/${afkId}/image`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaRead}`, 'content-type': 'image/png' },
      body: png2x2,
    })
    expect(readPutAfkImg.status).toBe(403)

    const adaSend = await mintPass('acc-ada', 'Ada', { agent: true, scopes: ['read', 'servers', 'send'] })
    const mkHook = await fetch(`${baseUrl}/servers/${slug}/channels/${chId}/webhooks`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${adaSend}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'GitHub' }),
    })
    expect(mkHook.status).toBe(201)
    const hookId = ((await mkHook.json()) as { webhook: { id: string } }).webhook.id

    const putHookAv = await fetch(`${baseUrl}/servers/${slug}/channels/${chId}/webhooks/${hookId}/avatar`, {
      method: 'PUT',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}`, 'content-type': 'image/png' },
      body: png1x1,
    })
    expect(putHookAv.status).toBe(200)
    const hookAvJson = (await putHookAv.json()) as { ok: boolean; webhook: { avatar?: string }; file: { id: string } }
    expect(hookAvJson.ok).toBe(true)
    expect(hookAvJson.webhook.avatar).toBe(hookAvJson.file.id)

    const delHookAv = await fetch(`${baseUrl}/servers/${slug}/channels/${chId}/webhooks/${hookId}/avatar`, {
      method: 'DELETE',
      headers: { host: FRONT, authorization: `Bearer ${adaServers}` },
    })
    expect(delHookAv.status).toBe(200)
    expect(((await delHookAv.json()) as { webhook: { avatar?: string } }).webhook.avatar).toBeUndefined()
  } finally {
    await server.stop()
  }
})

test('Agent server API enforces identity slur guards on setup/tags and runs Auto-Guard LLM on public server create/update only', async () => {
  let llmCalls = 0
  let releaseHold = (): void => {}
  let holdEntered = false
  const holdPromise = new Promise<void>((resolve) => { releaseHold = resolve })
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    llmCalls += 1
    const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: { content?: string }[] }
    const payload = JSON.parse(body.messages?.[1]?.content ?? '{}') as { listing?: { name?: string; about?: string; tags?: string[] } }
    const text = `${payload.listing?.name ?? ''} ${payload.listing?.about ?? ''} ${(payload.listing?.tags ?? []).join(' ')}`.toLowerCase()
    if (text.includes('hold-race')) {
      holdEntered = true
      await holdPromise
    }
    const verdict = text.includes('1488')
      ? { action: 'block', category: 'hate_slur', confidence: 0.95, reason: 'Code haineux' }
      : { action: 'allow', category: 'hate_slur', confidence: 0.05, reason: 'ok' }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(verdict) } }] }), { status: 200 })
  }) as unknown as typeof fetch

  const server = start({
    port: 0,
    data: folder(),
    media: false,
    quiet: true,
    places: 'places.test',
    main: 'hub',
    appOrigin: 'https://places.test',
    accountKey,
    accountNamed: async () => null,
    safety: { apiUrl: 'https://openrouter.ai/api/v1/chat/completions', apiKey: 'test-key', fetchImpl: mockFetch },
  })
  try {
    const baseUrl = `http://localhost:${server.port}/api/agent`
    const tok = await mintPass('r-agent-safety', 'Ada', { agent: true, scopes: ['read', 'servers'] })
    const postServer = (body: unknown) => fetch(`${baseUrl}/servers`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

    // Deterministic setup/tag slur checks run synchronously with zero LLM calls
    expect((await postServer({ name: 'Safe Name', access: 'public', about: 'goy-free community' })).status).toBe(400)
    expect((await postServer({ name: 'Safe Name', access: 'public', tags: ['nazi'] })).status).toBe(400)
    expect((await postServer({ name: 'Safe Name', access: 'private', channels: [{ name: 'goy-free' }] })).status).toBe(400)
    expect(llmCalls).toBe(0)

    // Public coded-hate server blocked by LLM
    const pubBlocked = await postServer({ name: 'Guild 1488', access: 'public' })
    expect(pubBlocked.status).toBe(400)
    expect(llmCalls).toBe(1)

    // Private server with same coded name skips LLM
    const privOk = await postServer({ name: 'Guild 1488', access: 'private' })
    expect(privOk.status).toBe(201)
    const slug = ((await privOk.json()) as { server: { slug: string } }).server.slug
    expect(llmCalls).toBe(1)

    // Promoting private "Guild 1488" to public via PATCH is blocked by LLM
    const flipBlocked = await fetch(`${baseUrl}/servers/${slug}`, {
      method: 'PATCH',
      headers: { host: FRONT, authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ access: 'public' }),
    })
    expect(flipBlocked.status).toBe(400)
    expect(llmCalls).toBe(2)

    // TOCTOU race guard: renaming a private server while a go-public PATCH is in flight aborts promotion with 409
    const racePriv = await postServer({ name: 'Hold-Race Safe', access: 'private' })
    expect(racePriv.status).toBe(201)
    const raceSlug = ((await racePriv.json()) as { server: { slug: string } }).server.slug
    const promoteInFlight = fetch(`${baseUrl}/servers/${raceSlug}`, {
      method: 'PATCH',
      headers: { host: FRONT, authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ access: 'public' }),
    })
    while (!holdEntered) await Bun.sleep(5)
    const sneakyRename = await fetch(`${baseUrl}/servers/${raceSlug}`, {
      method: 'PATCH',
      headers: { host: FRONT, authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Guild 1488 Sneaky' }),
    })
    expect(sneakyRename.status).toBe(200)
    releaseHold()
    const promoteRes = await promoteInFlight
    expect(promoteRes.status).toBe(409)
    const checkAfterRace = await (await fetch(`${baseUrl}/servers/${raceSlug}`, {
      headers: { host: FRONT, authorization: `Bearer ${tok}` },
    })).json() as { server: { access: string; name: string } }
    expect(checkAfterRace.server.access).toBe('private')
    expect(checkAfterRace.server.name).toBe('Guild 1488 Sneaky')

    // Renaming cleanly + flipping public passes LLM
    const flipOk = await fetch(`${baseUrl}/servers/${slug}`, {
      method: 'PATCH',
      headers: { host: FRONT, authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Clean Guild', access: 'public' }),
    })
    expect(flipOk.status).toBe(200)
    expect(llmCalls).toBe(4)
  } finally {
    await server.stop()
  }
})
