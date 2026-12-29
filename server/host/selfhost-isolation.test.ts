// Open-source & self-hosting sovereignty guardrails:
// Verifies zero outbound "phone-home" calls on a bare self-hosted server,
// zero hardcoded privileged pseudos, strict per-instance admin CORS, and zero raw IP storage on disk.
import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { start } from './start'
import { folder, pass, passKey, person } from '../tests/testkit'
import { mintLocalPass } from '../tests/local-pass'

test('bare self-hosted server makes zero outbound SaaS calls, grants zero hardcoded admin pseudos, enforces instance CORS, and persists zero raw IPs', async () => {
  const savedEnv: Record<string, string | undefined> = {}
  const clearedVars = [
    'ROOFTOP_OWNER_ACCOUNTS',
    'ROOFTOP_OWNER_PSEUDOS',
    'ROOFTOP_TEAM_PSEUDOS',
    'ROOFTOP_APP_ORIGIN',
    'ROOFTOP_PLACES',
    'ROOFTOP_MAIN',
    'ROOFTOP_ACCOUNT_KEY',
    'ROOFTOP_MAIL_URL',
    'ROOFTOP_TRANSLATE_URL',
    'ROOFTOP_TRANSLATE_USER_LIMITS',
    'ROOFTOP_TRANSLATE_USER_BURST_LIMIT',
    'FEEDBACK_MAIL_TO',
    'RESEND_API_KEY',
    'OPENROUTER_API_KEY',
    'ROOFTOP_KLIPY_KEY',
    'ZENHOOK_URL',
    'ZENHOOK_ERRORS_URL',
    'ZENHOOK_API_KEY',
    'ROOFTOP_R2_ENDPOINT',
    'ROOFTOP_MEDIA_URL',
    'ROOFTOP_MEDIA_KEY',
    'ROOFTOP_MEDIA_SECRET',
  ]
  for (const k of clearedVars) savedEnv[k] = process.env[k]

  const origFetch = globalThis.fetch
  const outboundUrls: string[] = []
  let srv: ReturnType<typeof start> | undefined
  let bareSrv: ReturnType<typeof start> | undefined
  let multiDefaultSrv: ReturnType<typeof start> | undefined

  try {
    for (const k of clearedVars) delete process.env[k]

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const u = new URL(raw)
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') {
        outboundUrls.push(raw)
        throw new Error(`unexpected outbound phone-home request: ${raw}`)
      }
      return origFetch(input, init)
    }) as typeof fetch

    // 0. Completely default single-place boot (no accountKey, places, main, or appOrigin overrides) refuses guests and runs real local account boot, join, chat, and admin with zero outbound HTTP calls.
    const bareData = folder()
    bareSrv = start({ port: 0, data: bareData, media: false, quiet: true })
    const bareInfo = await origFetch(`http://127.0.0.1:${bareSrv.port}/api/info`)
    expect(bareInfo.status).toBe(200)
    const bareAnon = await person(bareSrv.port, 'Ayk', { asGuest: true })
    expect((await bareAnon.next('refused')).reason).toBe('identity')
    bareAnon.socket.close()
    const barePass = await mintLocalPass(bareSrv.port, 'Ayk', { fetchFn: origFetch })
    expect(barePass).toBeTruthy()
    const bareUser = await person(bareSrv.port, 'Ayk', { account: barePass })
    const bareWelcome = await bareUser.next('welcome')
    expect(bareWelcome.staff).toBeUndefined()
    const bareGeneral = bareWelcome.channels.find((c) => c.kind === 'text')!
    bareUser.send({ t: 'say', channel: bareGeneral.id, text: 'Hello from default single-place boot' })
    const bareMsg = await bareUser.next('message', (m) => m.message.text === 'Hello from default single-place boot')
    expect(bareMsg.message.text).toBe('Hello from default single-place boot')
    bareUser.socket.close()
    const bareForeign = await origFetch(`http://127.0.0.1:${bareSrv.port}/api/admin/users`, {
      method: 'OPTIONS',
      headers: { origin: 'https://rooftop.gg' },
    })
    expect(bareForeign.status).toBe(404)
    expect(bareForeign.headers.get('access-control-allow-origin')).toBeNull()
    bareSrv.admin.recordSignal('acc-bare', 'ip', '198.51.100.77')
    const bareDisk = new Database(join(bareData, 'admin.db'), { readonly: true })
    const bareRows = bareDisk.query('SELECT ip, subnet FROM account_ips').all() as { ip: string; subnet: string }[]
    bareDisk.close()
    expect(bareRows.length).toBeGreaterThanOrEqual(1)
    expect(bareRows.every((r) => /^ip#[a-f0-9]{16}$/.test(r.ip))).toBe(true)
    expect(JSON.stringify(bareRows)).not.toContain('198.51.100')
    expect(outboundUrls).toEqual([])
    await bareSrv.stop()
    bareSrv = undefined

    // 0b. Multi-place boot with default embedded ACCOUNT_KEY refuses guests and makes zero outbound fetch calls.
    multiDefaultSrv = start({
      port: 0,
      data: folder(),
      media: false,
      quiet: true,
      places: 'defaultmulti.example',
      main: 'hub',
      appOrigin: 'https://chat.defaultmulti.example',
    })
    const multiAnon = await person(multiDefaultSrv.port, 'Ayk', { host: 'hub.defaultmulti.example', asGuest: true })
    expect((await multiAnon.next('refused')).reason).toBe('identity')
    multiAnon.socket.close()
    expect(outboundUrls).toEqual([])
    await multiDefaultSrv.stop()
    multiDefaultSrv = undefined

    const data = folder()
    srv = start({
      port: 0,
      data,
      media: false,
      quiet: true,
      accountKey: passKey,
      places: 'myguild.example',
      main: 'hub',
      appOrigin: 'https://chat.myguild.example',
    })

    const hubHost = 'hub.myguild.example'
    const frontHost = 'new.myguild.example'

    // 1. Standalone user connects with local key + historical founder name -> zero platform staff elevation.
    const guest = await person(srv.port, 'Ayk', { host: hubHost, account: await pass('acc-stranger', 'Ayk', hubHost) })
    const welcome = await guest.next('welcome')
    expect(welcome.staff).toBeUndefined()
    expect(srv.admin.effectiveRole('acc-stranger')).toBe('user')

    // 2. Chat round-trip works locally with zero external SaaS dependencies.
    const general = welcome.channels.find((c) => c.kind === 'text')!
    guest.send({ t: 'say', channel: general.id, text: 'Hello from a sovereign self-hosted server' })
    const msg = await guest.next('message', (m) => m.message.text === 'Hello from a sovereign self-hosted server')
    expect(msg.message.text).toBe('Hello from a sovereign self-hosted server')
    guest.socket.close()

    // 3. Admin CORS allows only this self-hosted instance's own origins and rejects rooftop.gg.
    const ownPreflight = await origFetch(`http://127.0.0.1:${srv.port}/api/admin/users`, {
      method: 'OPTIONS',
      headers: { host: frontHost, origin: 'https://chat.myguild.example' },
    })
    expect(ownPreflight.status).toBe(204)
    expect(ownPreflight.headers.get('access-control-allow-origin')).toBe('https://chat.myguild.example')

    const foreignRooftop = await origFetch(`http://127.0.0.1:${srv.port}/api/admin/users`, {
      method: 'OPTIONS',
      headers: { host: frontHost, origin: 'https://rooftop.gg' },
    })
    expect(foreignRooftop.status).toBe(403)
    expect(foreignRooftop.headers.get('access-control-allow-origin')).toBeNull()

    // 4. Recording IP signals (both live WS loopback + public IP) never writes a raw IP or raw subnet to SQLite on disk.
    srv.admin.recordSignal('acc-stranger', 'ip', '198.51.100.88')
    const disk = new Database(join(data, 'admin.db'), { readonly: true })
    const rows = disk.query('SELECT ip, subnet FROM account_ips').all() as { ip: string; subnet: string }[]
    disk.close()
    expect(rows.length).toBeGreaterThanOrEqual(2)
    for (const r of rows) {
      expect(r.ip).toMatch(/^ip#[a-f0-9]{16}$/)
      if (r.subnet) expect(r.subnet).toMatch(/^net#[a-f0-9]{16}$/)
    }
    expect(rows.some((r) => /^net#[a-f0-9]{16}$/.test(r.subnet))).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('198.51.100')
    expect(JSON.stringify(rows)).not.toContain('127.0.0.1')

    // 5. Zero silent outbound phone-home calls occurred during boot, join, chat, or admin operations.
    expect(outboundUrls).toEqual([])
  } finally {
    await bareSrv?.stop().catch(() => undefined)
    await multiDefaultSrv?.stop().catch(() => undefined)
    await srv?.stop().catch(() => undefined)
    globalThis.fetch = origFetch
    for (const k of clearedVars) {
      if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k]
      else delete process.env[k]
    }
  }
})

test('standalone self-hosted server completely removes /admin and /api/admin/* (404) and makes zero external fetches', async () => {
  const origFetch = globalThis.fetch
  const outboundUrls: string[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (!/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/.test(u)) outboundUrls.push(u)
    return origFetch(input, init)
  }) as typeof fetch

  const srv = start({ port: 0, data: folder(), media: false, quiet: true, accountKey: passKey, appOrigin: 'https://chat.selfhost.local' })
  try {
    const owner = await person(srv.port, 'HostOwner', { host: 'chat.selfhost.local', account: await pass('acc-host-owner', 'HostOwner', 'chat.selfhost.local') })
    await owner.next('welcome')
    const member = srv.store.memberOfAccount('acc-host-owner')!
    srv.store.setAdmin(member.id, true)

    const bearer = await pass('acc-host-owner', 'HostOwner', 'chat.selfhost.local')
    const auth = { authorization: `Bearer ${bearer}`, host: 'chat.selfhost.local' }

    const infoRes = await origFetch(`http://127.0.0.1:${srv.port}/api/info`)
    const infoJson = await infoRes.json() as { gifs?: boolean; feedback?: boolean }
    expect(infoJson.gifs).toBe(false)
    expect(infoJson.feedback).toBe(false)

    // Standalone /api/gifs is mounted and returns 503 (disabled) without calling any external host when ROOFTOP_KLIPY_KEY is unset.
    const gifsRes = await origFetch(`http://127.0.0.1:${srv.port}/api/gifs?q=cat&lang=en`)
    expect(gifsRes.status).toBe(503)

    // Standalone self-hosted server serves ZERO /admin UI or /api/admin/* routes (all management lives in Server settings -> /api/server/hosting/*).
    for (const dead of [
      '/admin', '/admin/', '/admin/admin.js', '/admin/users',
      '/api/admin/overview', '/api/admin/dashboard', '/api/admin/cards', '/api/admin/builds',
      '/api/admin/games', '/api/admin/candidates', '/api/admin/usage', '/api/admin/incidents', '/api/admin/release-gate',
    ]) {
      const r = await origFetch(`http://127.0.0.1:${srv.port}${dead}`, { headers: auth, redirect: 'manual' })
      expect(r.status).toBe(404)
    }
    expect(outboundUrls).toEqual([])

    owner.socket.close()
  } finally {
    await srv.stop()
    globalThis.fetch = origFetch
  }
})

test('multi-place self-hosted server stays out of Studio mode when no external admin extension is configured', async () => {
  const prevExt = process.env.ROOFTOP_ADMIN_EXTENSION
  delete process.env.ROOFTOP_ADMIN_EXTENSION
  const srv = start({
    port: 0,
    data: folder(),
    media: false,
    quiet: true,
    accountKey: passKey,
    places: 'selfmulti.example',
    main: 'hub',
    appOrigin: 'https://chat.selfmulti.example',
  })
  try {
    const frontInfo = await (await fetch(`http://127.0.0.1:${srv.port}/api/info`, { headers: { host: 'new.selfmulti.example' } })).json() as { gifs?: boolean; feedback?: boolean }
    expect(frontInfo.gifs).toBe(false)
    expect(frontInfo.feedback).toBe(false)

    srv.admin.setRole('system', 'acc-multi-owner', 'owner')
    const tok = await pass('acc-multi-owner', 'MultiOwner', 'new.selfmulti.example')
    const ov = await (await fetch(`http://127.0.0.1:${srv.port}/api/admin/overview`, {
      headers: { host: 'new.selfmulti.example', authorization: `Bearer ${tok}` },
    })).json() as { studio: boolean }
    expect(ov.studio).toBe(false)
  } finally {
    await srv.stop()
    if (prevExt !== undefined) process.env.ROOFTOP_ADMIN_EXTENSION = prevExt
  }
})

test('standalone Invite only mode enforces invite keys, supports rotation, and safely escapes special replacement patterns in page title', async () => {
  const data = folder()
  const adminKey = 'owner-claim-test-key'
  const prevAdminKey = process.env.ROOFTOP_ADMIN_KEY
  process.env.ROOFTOP_ADMIN_KEY = adminKey
  const fakeIndex = join(data, 'index.html')
  writeFileSync(fakeIndex, '<!doctype html><html><head><title>Rooftop</title></head><body></body></html>')
  const srv = start({ port: 0, data, media: false, quiet: true, embedded: { '/index.html': fakeIndex } })
  try {
    // 1. Fresh standalone server starts open by default (no invite wall).
    const initialInfo = await (await fetch(`http://127.0.0.1:${srv.port}/api/info`)).json() as { access?: string; invitation?: boolean }
    expect(initialInfo.access).toBe('public')
    expect(initialInfo.invitation).toBeUndefined()

    // Owner claims ownership and enters.
    const ownerPass = await mintLocalPass(srv.port, 'OwnerAlice')
    const owner = await person(srv.port, 'OwnerAlice', { account: ownerPass, admin: adminKey })
    const ownerWelcome = await owner.next('welcome')
    expect(ownerWelcome.info.access).toBe('public')
    expect(ownerWelcome.info.invitation).toBeUndefined()

    // 2. Owner switches standalone server to Invite only (`private`) and sets a server name with `$&` replacement syntax.
    owner.send({ t: 'server', name: 'Ops $$ Squad', access: 'private' })
    const firstInvite = await owner.next('invite')
    expect(firstInvite.invite.length).toBeGreaterThanOrEqual(16)
    const privInfoMsg = await owner.next('info', (m) => m.info.access === 'private')
    expect(privInfoMsg.info.invitation).toBe(true)

    const httpPrivInfo = await (await fetch(`http://127.0.0.1:${srv.port}/api/info`)).json() as { access?: string; invitation?: boolean; name?: string }
    expect(httpPrivInfo.access).toBe('private')
    expect(httpPrivInfo.invitation).toBe(true)
    expect(httpPrivInfo.name).toBe('Ops $$ Squad')

    // 3. Invite page HTML must not expand `$&` replacement patterns when rendering the server title.
    const joinHtml = await (await fetch(`http://127.0.0.1:${srv.port}/join`)).text()
    expect(joinHtml).toContain('<title>Ops $$ Squad</title>')
    expect(joinHtml).not.toContain('<title>Ops <title>')

    // 4. Stranger without an invite key is refused (`invite`), even with a valid local account pass.
    const strangerPass = await mintLocalPass(srv.port, 'StrangerBob')
    const stranger = await person(srv.port, 'StrangerBob', { account: strangerPass })
    expect((await stranger.next('refused')).reason).toBe('invite')
    stranger.socket.close()

    // 5. Same account with the valid invite key is admitted.
    const invited = await person(srv.port, 'StrangerBob', { account: strangerPass, invite: firstInvite.invite })
    const invitedWelcome = await invited.next('welcome')
    expect(invitedWelcome.info.access).toBe('private')
    invited.socket.close()

    // 6. Owner rotates the invite key: old key is rejected for newcomers, new key works.
    owner.send({ t: 'server', newInvite: true })
    const rotated = await owner.next('invite', (m) => m.invite !== firstInvite.invite)
    expect(rotated.invite.length).toBeGreaterThanOrEqual(16)

    const davePass = await mintLocalPass(srv.port, 'DaveNew')
    const daveOld = await person(srv.port, 'DaveNew', { account: davePass, invite: firstInvite.invite })
    expect((await daveOld.next('refused')).reason).toBe('invite')
    daveOld.socket.close()

    const daveNew = await person(srv.port, 'DaveNew', { account: davePass, invite: rotated.invite })
    await daveNew.next('welcome')
    daveNew.socket.close()

    // 7. Switching back to public re-opens the standalone server and clears the active invite.
    owner.send({ t: 'server', access: 'public' })
    const cleared = await owner.next('invite', (m) => m.invite === '')
    expect(cleared.invite).toBe('')
    await owner.next('info', (m) => m.info.access === 'public')

    const evePass = await mintLocalPass(srv.port, 'EveOpen')
    const eve = await person(srv.port, 'EveOpen', { account: evePass })
    await eve.next('welcome')
    eve.socket.close()
    owner.socket.close()
  } finally {
    await srv.stop()
    if (prevAdminKey !== undefined) process.env.ROOFTOP_ADMIN_KEY = prevAdminKey
    else delete process.env.ROOFTOP_ADMIN_KEY
  }
})
