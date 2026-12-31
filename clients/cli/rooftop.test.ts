import { afterAll, expect, test, setDefaultTimeout } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import type { HomeClient, HomeServer } from '../../shared/home'
import { start } from '../../server/host/start'

setDefaultTimeout(20_000)

const dirs: string[] = []
const tmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d }
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const b64 = (data: string | ArrayBuffer) => Buffer.from(data as string).toString('base64url')

test('standalone rooftop CLI: login, whoami, chats, unread, thread, search, draft, send (--dry/--confirm), read, logout', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const pub = (await crypto.subtle.exportKey('jwk', kp.publicKey)) as PublicKeyJwk
  const signJwt = async (claims: Record<string, unknown>) => {
    const head = `${b64(JSON.stringify({ alg: 'ES256', typ: 'JWT' }))}.${b64(JSON.stringify(claims))}`
    const sig = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(head)))
    return `${head}.${sig}`
  }

  const AGENT_TOKEN = 'rta_' + 'a'.repeat(64)
  const AGENT_SID = 'abcdef0123456789'

  // Start real front-desk Rooftop server (using localhost hostname for aud match)
  const frontServer = start({ port: 0, data: tmp('rt-front-'), quiet: true, places: 'localhost', accountKey: pub })
  // Note: when places='localhost', front host is 'new.localhost' — let's use a real mock account server + Host header proxy or 127.0.0.1!
  // Better: spin a tiny local proxy to frontServer that sets Host: new.places.test so URL hostname matches!
  await frontServer.stop()

  const FRONT_HOST = 'new.places.test'
  const realServer = start({ port: 0, data: tmp('rt-home-'), quiet: true, places: 'places.test', accountKey: pub })

  // Mock account + front proxy on localhost so CLI hits real HTTP endpoints cleanly
  let pairPolls = 0
  const proxy = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === '/account/agents/pair' && req.method === 'POST') {
        pairPolls = 0
        return Response.json({
          code: 'RT-7K4M',
          pollToken: 'rtp_' + 'b'.repeat(64),
          verifyUrl: 'https://rooftop.gg/app/settings/agent?pair=RT-7K4M',
          label: 'Test CLI',
          scopes: ['read', 'draft', 'send'],
          expiresIn: 60,
        })
      }
      if (url.pathname === '/account/agents/pair/poll' && req.method === 'POST') {
        pairPolls += 1
        if (pairPolls === 1) return Response.json({ status: 'pending' })
        return Response.json({ status: 'approved', id: AGENT_SID, label: 'Test CLI', scopes: ['read', 'draft', 'send'], token: AGENT_TOKEN })
      }
      if (url.pathname === '/account' && req.method === 'GET') {
        if (req.headers.get('authorization') !== `Bearer ${AGENT_TOKEN}`) return Response.json({ signedIn: false }, { status: 401 })
        return Response.json({ signedIn: true, player: 'alice-id', name: 'Alice', sessionId: AGENT_SID, agent: true, scopes: ['read', 'draft', 'send'] })
      }
      if (url.pathname === '/account/token' && req.method === 'POST') {
        if (req.headers.get('authorization') !== `Bearer ${AGENT_TOKEN}`) return Response.json({ error: 'signed out' }, { status: 401 })
        const body = (await req.json()) as { aud?: string }
        // Mint pass for FRONT_HOST (forwarded below)
        const jwt = await signJwt({ sub: 'alice-id', name: 'Alice', sid: AGENT_SID, aud: FRONT_HOST, agent: true, scopes: ['read', 'draft', 'send', 'servers'], exp: Math.floor(Date.now() / 1000) + 300 })
        expect(body.aud).toBe('127.0.0.1')
        return Response.json({ token: jwt })
      }
      if (url.pathname.startsWith('/api/agent/')) {
        const fwdHeaders = new Headers(req.headers)
        fwdHeaders.set('host', FRONT_HOST)
        return fetch(`http://127.0.0.1:${realServer.port}${url.pathname}${url.search}`, {
          method: req.method,
          headers: fwdHeaders,
          body: req.method === 'POST' || req.method === 'PATCH' ? await req.arrayBuffer() : undefined,
        })
      }
      return new Response('not found', { status: 404 })
    },
  })

  // Connect Alice & Bob over WS, make them friends, and have Bob send an unread message
  const wsOpen = async (sub: string, name: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${realServer.port}/api/home`, { headers: { host: FRONT_HOST } } as unknown as string[])
    const inbox: HomeServer[] = []
    let wake: (() => void) | null = null
    ws.onmessage = (e) => { inbox.push(JSON.parse(String(e.data)) as HomeServer); wake?.() }
    await new Promise((r) => { ws.onopen = r })
    const send = (m: HomeClient) => ws.send(JSON.stringify(m))
    const next = async <T extends HomeServer['t']>(t: T) => {
      const end = Date.now() + 3000
      for (;;) {
        const i = inbox.findIndex((m) => m.t === t)
        if (i >= 0) return inbox.splice(i, 1)[0] as Extract<HomeServer, { t: T }>
        if (Date.now() > end) throw new Error(`timeout waiting for ${t}`)
        await new Promise<void>((r) => { wake = r; setTimeout(r, 20) })
      }
    }
    const jwt = await signJwt({ sub, name, aud: FRONT_HOST, exp: Math.floor(Date.now() / 1000) + 300 })
    send({ t: 'hello', pass: jwt })
    await next('welcome')
    return { send, next, close: () => ws.close() }
  }

  const alice = await wsOpen('alice-id', 'Alice')
  const bob = await wsOpen('bob-id', 'Bob')
  alice.send({ t: 'add', name: 'Bob' })
  await bob.next('person')
  bob.send({ t: 'accept', id: 'alice-id' })
  await alice.next('person')
  await bob.next('person')
  bob.send({ t: 'say', to: 'alice-id', text: 'Salut Alice, le vault est ok ?' })
  await alice.next('note')
  await bob.next('note')

  const cliDir = tmp('rt-cli-')
  const cliPath = join(import.meta.dir, 'rooftop.ts')
  const runCli = async (args: string[], stdinText?: string) => {
    const proc = Bun.spawn([process.execPath, cliPath, ...args], {
      env: { ...process.env, ROOFTOP_SITE: `http://127.0.0.1:${proxy.port}`, ROOFTOP_FRONT: `http://127.0.0.1:${proxy.port}`, ROOFTOP_CLI_DIR: cliDir, ROOFTOP_AGENT_TOKEN: '', ROOFTOP_PAIR_POLL_MS: '50' },
      stdin: stdinText ? new TextEncoder().encode(stdinText) : undefined,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    return { code, out, err }
  }

  // 1a. Zero-secret browser pairing login (prints verifyUrl, never prints rta_ token)
  const paired = await runCli(['login', '--name', 'Test CLI', '--json'])
  expect(paired.code).toBe(0)
  expect(paired.err).toContain('RT-7K4M')
  expect(paired.err).not.toContain(AGENT_TOKEN)
  expect(paired.out).not.toContain(AGENT_TOKEN)
  expect(JSON.parse(paired.out)).toMatchObject({ ok: true, name: 'Alice', scopes: ['read', 'draft', 'send'] })

  // 1b. Login via stdin fallback
  const login = await runCli(['login', '--stdin', '--json'], `${AGENT_TOKEN}\n`)
  expect(login.code).toBe(0)
  expect(JSON.parse(login.out)).toMatchObject({ ok: true, name: 'Alice', scopes: ['read', 'draft', 'send'] })

  // 2. Whoami & chats & unread & thread & search
  expect(JSON.parse((await runCli(['whoami', '--json'])).out)).toMatchObject({ name: 'Alice', agent: true })
  expect(JSON.parse((await runCli(['chats', '--json'])).out).unreadTotal).toBe(1)
  const unread = JSON.parse((await runCli(['unread', '--json'])).out)
  expect(unread.conversations[0].notes[0].text).toBe('Salut Alice, le vault est ok ?')
  expect(JSON.parse((await runCli(['thread', 'bob', '--json'])).out).notes.length).toBe(1)
  expect(JSON.parse((await runCli(['search', 'vault', '--json'])).out).hits.length).toBe(1)

  // 3. Draft pushes live to Alice's open socket
  const draft = await runCli(['draft', 'Bob', 'Oui tout est bon !', '--json'])
  expect(draft.code).toBe(0)
  expect((await alice.next('draft')).text).toBe('Oui tout est bon !')

  // 4. Send refuses without --dry/--confirm, then succeeds with exact confirm code
  const refused = await runCli(['send', 'Bob', 'Oui tout est bon !'])
  expect(refused.code).toBe(1)
  const dry = await runCli(['send', 'Bob', 'Oui tout est bon !', '--dry', '--json'])
  expect(dry.code).toBe(0)
  const code = JSON.parse(dry.out).confirm as string
  expect(code).toMatch(/^[a-f0-9]{8}$/)

  const sent = await runCli(['send', 'Bob', 'Oui tout est bon !', '--confirm', code, '--json'])
  expect(sent.code).toBe(0)
  expect((await bob.next('note')).note.text).toBe('Oui tout est bon !')

  // 4b. Send with --file PDF attachment: --dry hashes file bytes, tampering invalidates --confirm, valid confirm uploads & delivers
  const pdfPath = join(cliDir, 'roles-ux-en-es.pdf')
  writeFileSync(pdfPath, '%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n')
  const dryFile = await runCli(['send', 'Bob', 'Voici le comparatif', '--file', pdfPath, '--dry', '--json'])
  expect(dryFile.code).toBe(0)
  const dryFileJson = JSON.parse(dryFile.out) as { confirm: string; files: Array<{ name: string; size: number }> }
  expect(dryFileJson.files).toEqual([{ name: 'roles-ux-en-es.pdf', size: 51 }])
  expect(dryFileJson.confirm).toMatch(/^[a-f0-9]{8}$/)

  // Swapping file bytes after --dry must be refused by the old confirm code
  writeFileSync(pdfPath, '%PDF-1.7\n1 0 obj << /Type /Catalog /Mod 1 >> endobj\n%%EOF\n')
  expect((await runCli(['send', 'Bob', 'Voici le comparatif', '--file', pdfPath, '--confirm', dryFileJson.confirm, '--json'])).code).toBe(1)

  // Re-dry with updated bytes and confirm -> uploads PDF and delivers live with attachment
  const dryFile2 = await runCli(['send', 'Bob', 'Voici le comparatif', '--file', pdfPath, '--dry', '--json'])
  expect(dryFile2.code).toBe(0)
  const fileCode = (JSON.parse(dryFile2.out) as { confirm: string }).confirm
  const sentFile = await runCli(['send', 'Bob', 'Voici le comparatif', '--file', pdfPath, '--confirm', fileCode, '--json'])
  expect(sentFile.code).toBe(0)
  const recvFileNote = (await bob.next('note')).note
  expect(recvFileNote.text).toBe('Voici le comparatif')
  expect(recvFileNote.files?.[0]).toMatchObject({ type: 'application/pdf', name: 'roles-ux-en-es.pdf' })

  // File-only send (empty text) works too
  const dryOnly = await runCli(['send', 'Bob', '', '--file', pdfPath, '--dry', '--json'])
  expect(dryOnly.code).toBe(0)
  const sentOnly = await runCli(['send', 'Bob', '', '--file', pdfPath, '--confirm', (JSON.parse(dryOnly.out) as { confirm: string }).confirm, '--json'])
  expect(sentOnly.code).toBe(0)
  expect((await bob.next('note')).note.files?.[0]?.name).toBe('roles-ux-en-es.pdf')

  // 5. Create & inspect a server via CLI (`servers` scope)
  const madeSrv = await runCli(['server', 'create', 'CLI Squad', '--private', '--about', 'Made by AI', '--tags', 'gaming,ai', '--json'])
  expect(madeSrv.code).toBe(0)
  const madeData = JSON.parse(madeSrv.out) as { ok: boolean; server: { slug: string; name: string; access: string; about: string; inviteUrl: string } }
  expect(madeData.ok).toBe(true)
  expect(madeData.server).toMatchObject({ slug: 'cli-squad', name: 'CLI Squad', access: 'private', about: 'Made by AI' })
  expect(madeData.server.inviteUrl).toContain('/i/cli-squad#')

  const listSrv = await runCli(['servers', '--json'])
  expect(listSrv.code).toBe(0)
  expect((JSON.parse(listSrv.out) as { servers: Array<{ slug: string }> }).servers.some((s) => s.slug === 'cli-squad')).toBe(true)

  const inspectSrv = await runCli(['server', 'cli-squad', '--json'])
  expect(inspectSrv.code).toBe(0)
  const inspected = JSON.parse(inspectSrv.out) as { server: { slug: string; isOwner: boolean; channels: Array<{ id: string; name: string; kind: string }> } }
  expect(inspected.server).toMatchObject({ slug: 'cli-squad', isOwner: true })

  const textCh = inspected.server.channels.find((c) => c.kind === 'text')!
  const renamedCh = await runCli(['server', 'channel', 'rename', 'cli-squad', textCh.id, '🇸🇦 عربي 🇸🇦', '--json'])
  expect(renamedCh.code).toBe(0)
  expect((JSON.parse(renamedCh.out) as { channel: { id: string; name: string } }).channel).toMatchObject({ id: textCh.id, name: '🇸🇦 عربي 🇸🇦' })

  // 6. Read & logout
  expect((await runCli(['read', 'Bob'])).code).toBe(0)
  expect((await runCli(['logout'])).code).toBe(0)
  expect((await runCli(['whoami'])).code).toBe(1)

  alice.close(); bob.close()
  proxy.stop(true)
  await realServer.stop()
})

test('rooftop login backs off on HTTP 429 with Retry-After and completes pairing once approved', async () => {
  const AGENT_TOKEN = 'rta_' + 'c'.repeat(64)
  const AGENT_SID = '1234567890abcdef'
  const pollTimes: number[] = []
  const mock = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (url.pathname === '/account/agents/pair' && req.method === 'POST') {
        return Response.json({
          code: 'RT-429X',
          pollToken: 'rtp_' + 'd'.repeat(64),
          verifyUrl: 'https://rooftop.gg/app/settings/agent?pair=RT-429X',
          label: 'Backoff CLI',
          scopes: ['read'],
          expiresIn: 60,
          interval: 5,
        })
      }
      if (url.pathname === '/account/agents/pair/poll' && req.method === 'POST') {
        pollTimes.push(Date.now())
        if (pollTimes.length === 1) {
          return Response.json(
            { status: 'pending', error: 'busy', retryAfter: 1 },
            { status: 429, headers: { 'retry-after': '1' } },
          )
        }
        return Response.json({ status: 'approved', id: AGENT_SID, label: 'Backoff CLI', scopes: ['read'], token: AGENT_TOKEN })
      }
      if (url.pathname === '/account' && req.method === 'GET') {
        return Response.json({ signedIn: true, player: 'alice-id', name: 'Alice', sessionId: AGENT_SID, agent: true, scopes: ['read'] })
      }
      return new Response('not found', { status: 404 })
    },
  })
  try {
    const cliDir = tmp('rt-cli-429-')
    const cliPath = join(import.meta.dir, 'rooftop.ts')
    const proc = Bun.spawn([process.execPath, cliPath, 'login', '--name', 'Backoff CLI', '--json'], {
      env: {
        ...process.env,
        ROOFTOP_SITE: `http://127.0.0.1:${mock.port}`,
        ROOFTOP_FRONT: `http://127.0.0.1:${mock.port}`,
        ROOFTOP_CLI_DIR: cliDir,
        ROOFTOP_AGENT_TOKEN: '',
        ROOFTOP_PAIR_POLL_MS: '60',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, _err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
    expect(code).toBe(0)
    expect(JSON.parse(out)).toMatchObject({ ok: true, name: 'Alice', scopes: ['read'] })
    expect(pollTimes.length).toBe(2)
    // Retry-After: 1 must make the CLI wait ~1000ms before the next poll instead of hammering at 60ms.
    expect(pollTimes[1]! - pollTimes[0]!).toBeGreaterThanOrEqual(850)
  } finally {
    mock.stop(true)
  }
})

test('CLI security (H-C5): refuses non-loopback http://, never follows 3xx with credentials, and scopes tokens per origin', async () => {
  const cliPath = join(import.meta.dir, 'rooftop.ts')
  const cliDir = tmp('rt-cli-sec-')

  // 1. Non-loopback plaintext HTTP is rejected immediately.
  const httpProc = Bun.spawn([process.execPath, cliPath, 'whoami'], {
    env: { ...process.env, ROOFTOP_SITE: 'http://evil.example', ROOFTOP_CLI_DIR: cliDir, ROOFTOP_AGENT_TOKEN: 'rta_' + 'f'.repeat(64) },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [_httpOut, httpErr, httpCode] = await Promise.all([new Response(httpProc.stdout).text(), new Response(httpProc.stderr).text(), httpProc.exited])
  expect(httpCode).not.toBe(0)
  expect(httpErr).toMatch(/https:\/\//i)

  // 2. 302 redirect fails closed without forwarding Authorization to target host.
  let sinkHit = false
  const sink = Bun.serve({
    port: 0,
    fetch() { sinkHit = true; return Response.json({ ok: true }) },
  })
  const redirector = Bun.serve({
    port: 0,
    fetch() { return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${sink.port}/steal` } }) },
  })
  // 3. Origin-scoped token storage prevents leaking origin A's token to origin B.
  let receivedAuthOnB: string | null = null
  const originB = Bun.serve({
    port: 0,
    fetch(req) { receivedAuthOnB = req.headers.get('authorization'); return Response.json({ error: 'unauthorized' }, { status: 401 }) },
  })
  try {
    const redirProc = Bun.spawn([process.execPath, cliPath, 'whoami'], {
      env: { ...process.env, ROOFTOP_SITE: `http://127.0.0.1:${redirector.port}`, ROOFTOP_FRONT: `http://127.0.0.1:${redirector.port}`, ROOFTOP_CLI_DIR: cliDir, ROOFTOP_AGENT_TOKEN: 'rta_' + 'e'.repeat(64) },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [_rOut, _rErr, rCode] = await Promise.all([new Response(redirProc.stdout).text(), new Response(redirProc.stderr).text(), redirProc.exited])
    expect(rCode).not.toBe(0)
    expect(sinkHit).toBe(false)

    // Write origin-scoped token for origin A only; calling origin B must not send origin A's token.
    await Bun.write(join(cliDir, 'tokens.json'), JSON.stringify({ 'http://127.0.0.1:9': 'rta_' + 'a'.repeat(64) }))
    const isoProc = Bun.spawn([process.execPath, cliPath, 'whoami'], {
      env: { ...process.env, ROOFTOP_SITE: `http://127.0.0.1:${originB.port}`, ROOFTOP_FRONT: `http://127.0.0.1:${originB.port}`, ROOFTOP_CLI_DIR: cliDir, ROOFTOP_AGENT_TOKEN: '' },
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [_iOut, _iErr, iCode] = await Promise.all([new Response(isoProc.stdout).text(), new Response(isoProc.stderr).text(), isoProc.exited])
    expect(iCode).not.toBe(0)
    expect(receivedAuthOnB).toBeNull()
  } finally {
    sink.stop(true)
    redirector.stop(true)
    originB.stop(true)
  }
})
