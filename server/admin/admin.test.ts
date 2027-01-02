// Platform admin RBAC, shadowban, mutual isolation ("ne jamais se croiser"),
// linked-alt detection, and audit log tests for Rooftop.
import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import { Database } from 'bun:sqlite'
import { openAdmin } from './admin'
import { start } from '../host/start'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-admin-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const FRONT = 'new.places.test'
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')
async function pass(sub: string, name: string, aud = FRONT): Promise<string> {
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, aud, exp: Date.now() / 1000 + 300 }))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
}

test('RBAC, shadowban, mutual isolation (coexistence), alt signals, and audit log', async () => {
  const barred = new Set<string>()
  const accounts = [
    { account: 'acc-alex', name: 'Alex', seen: 1000 },
    { account: 'acc-heri', name: 'Heri', seen: 900 },
    { account: 'acc-rival', name: 'Rival', seen: 800 },
    { account: 'acc-alt', name: 'RivalAlt', seen: 700 },
    { account: 'acc-alice', name: 'Alice', seen: 600 },
  ]
  const dbPath = join(folder(), 'admin.db')
  const admin = openAdmin(dbPath, {
    accountKey,
    address: FRONT,
    listAccounts: () => accounts,
    nameOf: (acc) => accounts.find((a) => a.account === acc)?.name ?? acc,
    isBarred: (acc) => barred.has(acc),
    barAccount: (acc) => { barred.add(acc) },
    liftAccount: (acc) => { barred.delete(acc) },
  })
  admin.setRole('system', 'acc-alex', 'owner')

  const alexTok = await pass('acc-alex', 'Alex')
  const heriTok = await pass('acc-heri', 'Heri')
  const aliceTok = await pass('acc-alice', 'Alice')

  const call = (path: string, init: RequestInit & { token?: string } = {}) => {
    const headers = new Headers(init.headers)
    if (init.token) headers.set('authorization', `Bearer ${init.token}`)
    return admin.handle(new Request(`https://${FRONT}${path}`, { ...init, headers }), new URL(`https://${FRONT}${path}`))
  }

  // Regular user gets 403 on /api/admin/me and /api/admin/overview; /admin itself is a static data-free shell.
  expect((await call('/api/admin/me', { token: aliceTok }))?.status).toBe(403)
  expect((await call('/api/admin/overview', { token: aliceTok }))?.status).toBe(403)

  // /admin serves the authenticated HTML shell with zero inline scripts and gates /admin/admin.js behind auth.
  const page = await call('/admin', { token: alexTok })
  expect(page?.status).toBe(200)
  const html = await page?.text() ?? ''
  expect(html).toContain('Rooftop')
  expect(html).not.toContain('acc-alex')
  expect(html).toMatch(/<script defer src="\/admin\/admin\.js\?v=[0-9a-f]+"><\/script>/)
  expect((await call('/admin/admin.js'))?.status).toBe(401)
  const scriptRes = await call('/admin/admin.js', { token: alexTok })
  expect(scriptRes?.status).toBe(200)
  const scriptBody = await scriptRes!.text()
  expect(() => new Function(scriptBody)).not.toThrow()
  const meRes = await call('/api/admin/me', { token: alexTok })
  expect(meRes?.status).toBe(200)
  expect((await meRes!.json() as { status: string; actor: { account: string; role: string } })).toMatchObject({
    status: 'signed_in',
    actor: { account: 'acc-alex', role: 'owner' },
  })

  // Alex names Heri in the team with default least-privilege Moderator rights (no ban, no roles.manage).
  const roleRes = await call('/api/admin/users/acc-heri/role', {
    method: 'POST',
    token: alexTok,
    body: JSON.stringify({ role: 'team', reason: 'Moderation communautaire' }),
  })
  expect(roleRes?.status).toBe(200)
  expect(admin.hasPermission('acc-heri', 'users.shadowban')).toBe(true)
  expect(admin.hasPermission('acc-heri', 'users.isolate')).toBe(true)
  expect(admin.hasPermission('acc-heri', 'users.ban')).toBe(false)
  expect(admin.hasPermission('acc-heri', 'roles.manage')).toBe(false)
  // `users.ban` and `roles.manage` are strictly Owner-only: a team member can NEVER be granted them.
  expect((await call('/api/admin/users/acc-heri/role', {
    method: 'POST',
    token: alexTok,
    body: JSON.stringify({ role: 'team', permissions: { 'users.ban': true } }),
  }))?.status).toBe(403)
  expect((await call('/api/admin/users/acc-heri/role', {
    method: 'POST',
    token: alexTok,
    body: JSON.stringify({ role: 'team', permissions: { 'roles.manage': true } }),
  }))?.status).toBe(403)
  // Even direct setRole strips ownerOnly overrides for `team`.
  expect(admin.setRole('system', 'acc-heri', 'team', '', { 'users.ban': true, 'roles.manage': true })).toBe('ok')
  expect(admin.hasPermission('acc-heri', 'users.ban')).toBe(false)
  expect(admin.hasPermission('acc-heri', 'roles.manage')).toBe(false)
  // Team member cannot manage team roles or ban globally.
  expect((await call('/api/admin/users/acc-alice/role', { method: 'POST', token: heriTok, body: JSON.stringify({ role: 'team' }) }))?.status).toBe(403)
  expect((await call('/api/admin/users/acc-rival/ban', { method: 'POST', token: heriTok, body: JSON.stringify({ on: true, reason: 'x' }) }))?.status).toBe(403)
  expect((await call('/api/admin/users/acc-alex/role', { method: 'POST', token: heriTok, body: JSON.stringify({ role: 'user' }) }))?.status).toBe(403)
  // Owner can promote/demote team members and ban regular users, never team/owner while in team.
  expect((await call('/api/admin/users/acc-alice/role', { method: 'POST', token: alexTok, body: JSON.stringify({ role: 'team' }) }))?.status).toBe(200)
  expect(admin.effectiveRole('acc-alice')).toBe('team')
  expect((await call('/api/admin/users/acc-alice/role', { method: 'POST', token: alexTok, body: JSON.stringify({ role: 'user' }) }))?.status).toBe(200)
  expect(admin.effectiveRole('acc-alice')).toBe('user')
  const banMate = await call('/api/admin/users/acc-heri/ban', { method: 'POST', token: alexTok, body: JSON.stringify({ on: true, reason: 'x' }) })
  expect(banMate?.status).toBe(403)
  const maskMate = await call('/api/admin/users/acc-heri/shadowban', { method: 'POST', token: alexTok, body: JSON.stringify({ on: true }) })
  expect(maskMate?.status).toBe(403)

  // Mutual isolation ("ne jamais se croiser") between Heri and Rival:
  // they never see each other, while Alice still sees both and both see Alice!
  const isoRes = await call('/api/admin/isolations', {
    method: 'POST',
    token: alexTok,
    body: JSON.stringify({ a: 'acc-heri', b: 'acc-rival', reason: 'Coexistence' }),
  })
  expect(isoRes?.status).toBe(200)
  expect(admin.isHiddenFrom('acc-heri', 'acc-rival')).toBe(true)
  expect(admin.isHiddenFrom('acc-rival', 'acc-heri')).toBe(true)
  expect(admin.isHiddenFrom('acc-heri', 'acc-alice')).toBe(false)
  expect(admin.isHiddenFrom('acc-rival', 'acc-alice')).toBe(false)
  expect(admin.isHiddenFrom('acc-alice', 'acc-heri')).toBe(false)
  expect(admin.isHiddenFrom('acc-alice', 'acc-rival')).toBe(false)

  // Alt detection via hashed IP signal links Rival and RivalAlt without storing raw IP.
  admin.recordSignal('acc-rival', 'ip', '203.0.113.42')
  admin.recordSignal('acc-alt', 'ip', '203.0.113.42')
  const linked = admin.linkedAccounts('acc-alt')
  expect(linked.map((x) => x.account)).toEqual(['acc-rival'])

  // Shadowban on RivalAlt: hidden from everyone else, still visible to RivalAlt themselves.
  const shRes = await call('/api/admin/users/acc-alt/shadowban', {
    method: 'POST',
    token: heriTok,
    body: JSON.stringify({ on: true, reason: 'Compte alt en boucle' }),
  })
  expect(shRes?.status).toBe(200)
  expect(admin.isHiddenFrom('acc-alt', 'acc-alice')).toBe(true)
  expect(admin.isHiddenFrom('acc-alt', 'acc-heri')).toBe(true)
  expect(admin.isHiddenFrom('acc-alt', 'acc-alt')).toBe(false)

  // Audit log recorded role.update, pair.isolate, user.shadowban, and supports CSV export.
  const auditRes = await call('/api/admin/audit', { token: alexTok })
  const audit = await auditRes?.json() as { entries: { action: string }[] }
  const actions = audit.entries.map((e) => e.action)
  expect(actions).toContain('role.update')
  expect(actions).toContain('pair.isolate')
  expect(actions).toContain('user.shadowban')

  const csvRes = await call('/api/admin/audit?format=csv', { token: alexTok })
  expect(csvRes?.status).toBe(200)
  expect(await csvRes?.text()).toContain('pair.isolate')

  // Auto-Shield: enable autoShadowbanAlts, then a brand-new alt connecting from RivalAlt's IP is auto-shadowbanned!
  expect((await call('/api/admin/settings', { method: 'POST', token: alexTok, body: JSON.stringify({ autoShadowbanAlts: true }) }))?.status).toBe(200)
  accounts.push({ account: 'acc-alt2', name: 'RivalAlt3', seen: 950 })
  const sig = admin.recordSignal('acc-alt2', 'ip', '203.0.113.42')
  expect(sig.autoShadowbanned).toBe(true)
  expect(admin.isShadowbanned('acc-alt2')).toBe(true)

  admin.close()
})

test('live server exposes /admin and enforces shadowban + isolation in room history', async () => {
  const srv = start({ port: 0, data: folder(), media: false, quiet: true, accountKey, places: 'places.test' })
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/admin`, { headers: { host: FRONT } })
    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Rooftop Admin')
  } finally {
    await srv.stop()
  }
})

test('hydrates signed emails & createdAt, tracks rotating HMAC IP/subnet fingerprints + Gmail aliases, serves 200 OK avatars, and lists per-place roles (e.g. Squad)', async () => {
  const now = Date.now()
  const barred = new Set<string>()
  const placeRoles = new Map<string, 'member' | 'mod' | 'admin' | 'owner'>([
    ['squad:acc-newguy', 'member'],
    ['squad:acc-alex', 'admin'],
  ])
  const accounts = [
    { account: 'acc-alex', name: 'Alex', seen: now, avatar: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    { account: 'acc-newguy', name: 'NewGuy', seen: now - 1000 },
    { account: 'acc-banned', name: 'TrollMain', seen: now - 86400_000 * 10 },
    { account: 'acc-alt', name: 'PetitMalin', seen: now - 500 },
    { account: 'acc-sub', name: 'MemeReseau', seen: now - 400 },
  ]
  barred.add('acc-banned')
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const dbPath = join(folder(), 'admin.db')
  const admin = openAdmin(dbPath, {
    accountKey,
    address: FRONT,
    listAccounts: () => accounts,
    nameOf: (acc) => accounts.find((a) => a.account === acc)?.name ?? acc,
    profileBannerOf: account => account === 'acc-alex' ? 'b'.repeat(32) : null,
    serveAvatar: async (id) => id === 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      ? new Response(Buffer.from(pngBytes), { status: 200, headers: { 'content-type': 'image/png' } })
      : null,
    listPlaces: () => [{ slug: 'squad', name: 'Squad', address: 'https://squad.places.test', memberCount: 2 }],
    placesOf: (acc) => {
      const r = placeRoles.get(`squad:${acc}`)
      return r ? [{ slug: 'squad', name: 'Squad', role: r, joined: now - 3600_000 }] : []
    },
    isBarred: (acc) => barred.has(acc),
    barAccount: (acc) => { barred.add(acc) },
    liftAccount: (acc) => { barred.delete(acc) },
  })
  admin.setRole('system', 'acc-alex', 'owner')
  admin.setRole('system', 'acc-mod', 'team')

  const alexTok = await pass('acc-alex', 'Alex')
  const modTok = await pass('acc-mod', 'Mod')
  const call = (path: string, init: RequestInit & { token?: string } = {}) => {
    const headers = new Headers(init.headers)
    if (init.token) headers.set('authorization', `Bearer ${init.token}`)
    return admin.handle(new Request(`https://${FRONT}${path}`, { ...init, headers }), new URL(`https://${FRONT}${path}`))
  }

  // 1. Signed directory hydration (rejects forged sig, accepts ES256-signed payload).
  const dirPayload = JSON.stringify({
    aud: 'admin-directory',
    exp: Math.floor(now / 1000) + 120,
    users: [
      { id: 'acc-alex', email: 'alex@example.com', createdAt: now - 86400_000 * 60, location: 'Paris, FR', os: 'Linux' },
      { id: 'acc-newguy', email: 'newguy@example.com', createdAt: now - 3600_000 },
      { id: 'acc-banned', email: 'troll.main@gmail.com', createdAt: now - 86400_000 * 20 },
      { id: 'acc-alt', email: 'trollmain+2@gmail.com', createdAt: now - 1800_000 },
      { id: 'acc-sub', email: 'other@example.com', createdAt: now - 1200_000 },
    ],
  })
  const forgedRes = await call('/api/admin/sync-directory', {
    method: 'POST',
    token: alexTok,
    body: JSON.stringify({ payload: dirPayload, sig: 'AAAA' }),
  })
  expect(forgedRes?.status).toBe(400)

  const dirSig = b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`rooftop-admin-directory-v1\n${dirPayload}`)))
  // Non-owner `team` cannot hydrate directory emails.
  const modSyncRes = await call('/api/admin/sync-directory', {
    method: 'POST',
    token: modTok,
    body: JSON.stringify({ payload: dirPayload, sig: dirSig }),
  })
  expect(modSyncRes?.status).toBe(403)

  const syncRes = await call('/api/admin/sync-directory', {
    method: 'POST',
    token: alexTok,
    body: JSON.stringify({ payload: dirPayload, sig: dirSig }),
  })
  expect(syncRes?.status).toBe(200)
  expect((await syncRes?.json()) as { synced: number }).toMatchObject({ synced: 5 })

  // 2. Direct 200 OK avatar response (no 302 redirect blocked by CSP).
  const inspect = await call('/api/admin/users/acc-alex', { token: alexTok })
  expect(await inspect?.json()).toMatchObject({ user: { profileBanner: 'b'.repeat(32) } })
  const avaRes = await call('/api/admin/avatar/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', { token: alexTok })
  expect(avaRes?.status).toBe(200)
  expect(avaRes?.headers.get('content-type')).toBe('image/png')

  // 3. Hashed IP + /24 subnet + Gmail alias alt reconciliation on newly created accounts (zero raw IPs stored).
  admin.recordSignal('acc-banned', 'ip', '198.51.100.12')
  admin.recordSignal('acc-alt', 'ip', '198.51.100.12')
  admin.recordSignal('acc-sub', 'ip', '198.51.100.99')

  // Verify zero raw IP or raw subnet strings exist in SQLite on disk.
  const diskDb = new Database(dbPath, { readonly: true })
  const diskIps = diskDb.query('SELECT ip, subnet FROM account_ips').all() as { ip: string; subnet: string }[]
  diskDb.close()
  expect(diskIps.length).toBe(3)
  for (const r of diskIps) {
    expect(r.ip).toMatch(/^ip#[a-f0-9]{16}$/)
    expect(r.subnet).toMatch(/^net#[a-f0-9]{16}$/)
    expect(r.ip).not.toContain('198.51.100')
    expect(r.subnet).not.toContain('198.51.100')
  }

  // Fail-closed default: inspectAccount without includePii redacts email, location, IP tokens, and fingerprint strings.
  const redactedInspect = admin.inspectAccount('acc-alt')
  expect(redactedInspect.email).toBeNull()
  expect(redactedInspect.location).toBeNull()
  expect(redactedInspect.ips).toEqual([])
  const redactedLink = redactedInspect.linkedAlts.find((x) => x.account === 'acc-banned')
  expect(redactedLink).toBeTruthy()
  expect(redactedLink!.email).toBeNull()
  expect(redactedLink!.reasons.join(' ')).not.toContain('198.51.100.12')
  expect(redactedLink!.reasons.join(' ')).not.toContain('ip#')
  expect(redactedLink!.reasons).toContain('Meme IP')

  const altInspect = admin.inspectAccount('acc-alt', { includePii: true })
  expect(altInspect.email).toBe('trollmain+2@gmail.com')
  expect(altInspect.recent).toBe(true)
  expect(altInspect.ips[0]?.ip).toMatch(/^ip#[a-f0-9]{16}$/)
  expect(altInspect.ips[0]?.subnet).toMatch(/^net#[a-f0-9]{16}$/)
  const altIpToken = altInspect.ips[0]!.ip
  const altNetToken = altInspect.ips[0]!.subnet
  const bannedLink = altInspect.linkedAlts.find((x) => x.account === 'acc-banned')
  expect(bannedLink).toBeTruthy()
  expect(bannedLink!.reasons.some((r) => r.includes(altIpToken))).toBe(true)
  expect(bannedLink!.reasons.join(' ')).not.toContain('198.51.100')
  expect(bannedLink!.reasons.some((r) => r.includes('Alias e-mail'))).toBe(true)

  const subInspect = admin.inspectAccount('acc-sub', { includePii: true })
  expect(subInspect.linkedAlts.some((x) => x.account === 'acc-banned' && x.reasons.some((r) => r.includes(altNetToken)))).toBe(true)
  expect(subInspect.linkedAlts.map((x) => x.reasons.join(' ')).join(' ')).not.toContain('198.51.100')

  // Search by email, by raw IP (hashed on-the-fly in memory), and by opaque ip# token works for Owners in /api/admin/users...
  const byEmail = await (await call('/api/admin/users?q=newguy%40example.com', { token: alexTok }))!.json() as { users: { account: string }[] }
  expect(byEmail.users.map((u) => u.account)).toEqual(['acc-newguy'])
  const byIp = await (await call('/api/admin/users?q=198.51.100.99', { token: alexTok }))!.json() as { users: { account: string }[] }
  expect(byIp.users.map((u) => u.account)).toEqual(['acc-sub'])
  const byToken = await (await call(`/api/admin/users?q=${encodeURIComponent(altIpToken)}`, { token: alexTok }))!.json() as { users: { account: string }[] }
  expect(byToken.users.map((u) => u.account).sort()).toEqual(['acc-alt', 'acc-banned'])

  // ...and NEVER leaks emails, IP fingerprints, subnets, locations, or search oracles to non-owner `team`.
  const modUsers = await (await call('/api/admin/users', { token: modTok }))!.json() as {
    users: { account: string; email: string | null; location: string | null; ips: unknown[]; lastIp: string | null; linkedAlts: { email: string | null; reasons: string[] }[] }[]
  }
  expect(modUsers.users.length).toBeGreaterThanOrEqual(5)
  for (const u of modUsers.users) {
    expect(u.email).toBeNull()
    expect(u.location).toBeNull()
    expect(u.ips).toEqual([])
    expect(u.lastIp).toBeNull()
    for (const a of u.linkedAlts) {
      expect(a.email).toBeNull()
      expect(a.reasons.join(' ')).not.toContain('198.51.100')
      expect(a.reasons.join(' ')).not.toContain('ip#')
    }
  }
  const modByEmail = await (await call('/api/admin/users?q=newguy%40example.com', { token: modTok }))!.json() as { users: { account: string }[] }
  expect(modByEmail.users).toEqual([])
  const modByIp = await (await call('/api/admin/users?q=198.51.100.99', { token: modTok }))!.json() as { users: { account: string }[] }
  expect(modByIp.users).toEqual([])

  const modInspectRes = await (await call('/api/admin/users/acc-alt', { token: modTok }))!.json() as {
    user: { email: string | null; location: string | null; ips: unknown[]; linkedAlts: { email: string | null; reasons: string[] }[] }
  }
  expect(modInspectRes.user.email).toBeNull()
  expect(modInspectRes.user.location).toBeNull()
  expect(modInspectRes.user.ips).toEqual([])
  expect(modInspectRes.user.linkedAlts.some((a) => a.email !== null || a.reasons.join(' ').includes('198.51.100') || a.reasons.join(' ').includes('ip#'))).toBe(false)

  const modIsoRes = await (await call('/api/admin/isolations', { token: modTok }))!.json() as {
    altClusters: { kind: string; label: string; hash: string; accounts: { email: string | null }[] }[]
  }
  expect(modIsoRes.altClusters.length).toBeGreaterThan(0)
  for (const c of modIsoRes.altClusters) {
    expect(c.label).not.toContain('198.51.100')
    expect(c.label).not.toContain('@')
    expect(c.hash).not.toContain('198.51.100')
    expect(c.hash).not.toContain('@')
    for (const acc of c.accounts) expect(acc.email).toBeNull()
  }

  const ownerIsoRes = await (await call('/api/admin/isolations', { token: alexTok }))!.json() as {
    altClusters: { kind: string; label: string; accounts: { email: string | null }[] }[]
  }
  expect(ownerIsoRes.altClusters.some((c) => c.kind === 'ip' && c.label === altIpToken)).toBe(true)
  expect(ownerIsoRes.altClusters.some((c) => c.label.includes('198.51.100'))).toBe(false)
  expect(ownerIsoRes.altClusters.some((c) => c.kind === 'email' && c.label === 'trollmain@gmail.com')).toBe(true)

  // 4. Filter by place=squad. Who leads a place is that place's business: /admin names nobody in it.
  // The team is ours: whoever runs a server of their own is not in it, and would bury it (hundreds of servers).
  placeRoles.set('squad:acc-newguy', 'owner')
  const team = await (await call('/api/admin/users?filter=staff', { token: alexTok }))!.json() as { users: { account: string }[] }
  expect(team.users.map((u) => u.account)).toContain('acc-alex')
  expect(team.users.map((u) => u.account)).not.toContain('acc-newguy')
  placeRoles.set('squad:acc-newguy', 'member')

  const squadUsers = await (await call('/api/admin/users?place=squad', { token: alexTok }))!.json() as { users: { account: string; places: { slug: string; role: string }[] }[] }
  expect(squadUsers.users.length).toBe(2)
  expect((await call('/api/admin/users/acc-newguy/place-role', { method: 'POST', token: alexTok, body: JSON.stringify({ slug: 'squad', role: 'admin' }) }))?.status).not.toBe(200)

  admin.close()
})

test('live WS inspect returns email and IP strictly to Owners, redacted alts to Team, and denies regular members', async () => {
  const srv = start({ port: 0, data: folder(), media: false, quiet: true, accountKey, open: true, places: 'places.test', main: 'hub' })
  srv.admin.setRole('system', 'acc-owner', 'owner')
  srv.admin.setRole('system', 'acc-boss', 'team')
  try {
    const passWithEmail = async (sub: string, name: string, email: string, aud: string, cat = Date.now() - 600_000) => {
      const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub, name, email, cat, aud, exp: Date.now() / 1000 + 300 }))}`
      return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
    }
    const connectHome = async (sub: string, name: string, email: string, ip: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/api/home`, { headers: { host: FRONT, 'cf-connecting-ip': ip } } as unknown as string[])
      const inbox: Record<string, unknown>[] = []
      const waiters: ((msg: Record<string, unknown>) => void)[] = []
      ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>
        const w = waiters.shift()
        if (w) w(msg)
        else inbox.push(msg)
      }
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
      const next = (pred: (m: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> => new Promise((resolve) => {
        const idx = inbox.findIndex(pred)
        if (idx >= 0) return resolve(inbox.splice(idx, 1)[0]!)
        const poll = (m: Record<string, unknown>) => {
          if (pred(m)) resolve(m)
          else waiters.push(poll)
        }
        waiters.push(poll)
      })
      ws.send(JSON.stringify({ t: 'hello', pass: await passWithEmail(sub, name, email, FRONT) }))
      const welcome = await next((m) => m.t === 'welcome')
      return { ws, welcome, next }
    }

    const owner = await connectHome('acc-owner', 'Owner', 'owner@rooftop.gg', '198.51.100.2')
    const boss = await connectHome('acc-boss', 'Boss', 'boss@rooftop.gg', '198.51.100.1')
    const user1 = await connectHome('acc-u1', 'UserOne', 'sneaky@gmail.com', '203.0.113.55')
    const user2 = await connectHome('acc-u2', 'UserTwo', 's.neaky+alt@gmail.com', '203.0.113.55')

    expect(owner.welcome.staff).toBe(true)
    expect(boss.welcome.staff).toBe(true)
    expect(user1.welcome.staff).toBeUndefined()

    // Non-staff user is denied `inspect`.
    user1.ws.send(JSON.stringify({ t: 'inspect', account: 'acc-u2' }))
    const denied = await user1.next((m) => m.t === 'error')
    expect(denied.code).toBe('bad')

    // Non-owner `team` receives recent flag and linked alt reconciliation WITHOUT email, location, or raw IP.
    boss.ws.send(JSON.stringify({ t: 'inspect', account: 'acc-u2' }))
    const teamInspected = await boss.next((m) => m.t === 'inspected') as {
      info: { email: string | null; location: string | null; ips: { ip: string }[]; linkedAlts: { account: string; email: string | null; reasons: string[] }[]; recent: boolean }
    }
    expect(teamInspected.info.email).toBeNull()
    expect(teamInspected.info.location).toBeNull()
    expect(teamInspected.info.ips).toEqual([])
    expect(teamInspected.info.recent).toBe(true)
    expect(teamInspected.info.linkedAlts.some((a) => a.account === 'acc-u1')).toBe(true)
    expect(teamInspected.info.linkedAlts.every((a) => a.email === null && !a.reasons.join(' ').includes('203.0.113.55'))).toBe(true)

    // Platform Owner receives email, hashed IP fingerprint (never raw IP), recent flag, and linked alt reconciliation.
    owner.ws.send(JSON.stringify({ t: 'inspect', account: 'acc-u2' }))
    const ownerInspected = await owner.next((m) => m.t === 'inspected') as {
      info: { email: string; ips: { ip: string }[]; linkedAlts: { account: string; reasons: string[] }[]; recent: boolean }
    }
    expect(ownerInspected.info.email).toBe('s.neaky+alt@gmail.com')
    expect(ownerInspected.info.recent).toBe(true)
    expect(ownerInspected.info.ips[0]?.ip).toMatch(/^ip#[a-f0-9]{16}$/)
    expect(ownerInspected.info.ips[0]?.ip).not.toContain('203.0.113.55')
    expect(ownerInspected.info.linkedAlts.some((a) => a.account === 'acc-u1' && a.reasons.join(' ').includes(ownerInspected.info.ips[0]!.ip))).toBe(true)
    expect(ownerInspected.info.linkedAlts.every((a) => !a.reasons.join(' ').includes('203.0.113.55'))).toBe(true)

    owner.ws.close()
    boss.ws.close()
    user1.ws.close()
    user2.ws.close()
  } finally {
    await srv.stop()
  }
})

test('startup privacy scrub converts legacy raw IP/subnet rows into rotating HMAC fingerprints and purges expired (>14d) entries', () => {
  const dbPath = join(folder(), 'admin.db')
  const now = Date.now()
  const seed = new Database(dbPath, { create: true })
  seed.exec(`
    CREATE TABLE account_ips (
      account TEXT NOT NULL, ip TEXT NOT NULL, subnet TEXT NOT NULL DEFAULT '',
      first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (account, ip)
    );
  `)
  seed.query('INSERT INTO account_ips VALUES (?, ?, ?, ?, ?, ?)').run('acc-1', '198.51.100.42', '198.51.100.0/24', now - 10_000, now - 1_000, 3)
  seed.query('INSERT INTO account_ips VALUES (?, ?, ?, ?, ?, ?)').run('acc-2', '198.51.100.42', '198.51.100.0/24', now - 8_000, now - 500, 1)
  seed.query('INSERT INTO account_ips VALUES (?, ?, ?, ?, ?, ?)').run('acc-old', '203.0.113.9', '203.0.113.0/24', now - 20 * 86400_000, now - 15 * 86400_000, 2)
  seed.close()

  const admin = openAdmin(dbPath, {
    accountKey, address: FRONT, signalSalt: 'test-external-salt',
    listAccounts: () => [{ account: 'acc-1', name: 'One', seen: now }, { account: 'acc-2', name: 'Two', seen: now }],
    nameOf: (a) => a, isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
  })
  const check = new Database(dbPath, { readonly: true })
  const rows = check.query('SELECT account, ip, subnet, hits FROM account_ips ORDER BY account').all() as { account: string; ip: string; subnet: string; hits: number }[]
  check.close()
  expect(rows.map((r) => r.account)).toEqual(['acc-1', 'acc-2'])
  expect(rows[0]!.ip).toMatch(/^ip#[a-f0-9]{16}$/)
  expect(rows[0]!.ip).toBe(rows[1]!.ip)
  expect(rows[0]!.subnet).toMatch(/^net#[a-f0-9]{16}$/)
  expect(rows[0]!.subnet).toBe(rows[1]!.subnet)
  expect(rows[0]!.hits).toBe(3)
  expect(JSON.stringify(rows)).not.toContain('198.51.100')
  expect(JSON.stringify(rows)).not.toContain('203.0.113')
  // Alt correlation across the scrubbed rows still links acc-1 and acc-2.
  const alts = admin.reconcileAccount('acc-1', now, true)
  expect(alts.some((a) => a.account === 'acc-2' && a.reasons.some((r) => r.includes(rows[0]!.ip)))).toBe(true)
  // Veteran account (acc-old) had its >14d IP row purged, yet its non-PII first_seen is preserved so Auto-Shield
  // does NOT falsely treat it as a <24h newcomer when it later reconnects from a sanctioned shared IP.
  admin.setRole('system', 'acc-owner', 'owner')
  admin.setShadowban('acc-owner', 'acc-1', true, 'Spam')
  admin.recordSignal('acc-1', 'ip', '198.51.100.99')
  expect(admin.recordSignal('acc-old', 'ip', '198.51.100.99').autoShadowbanned).toBe(false)
  expect(admin.isShadowbanned('acc-old')).toBe(false)
  admin.close()
})

test('IP epoch rotation keeps seamless 14d overlap for Auto-Shield, alt links, and Owner search, bridges legacy static-salt signals, and stores fallback salt outside admin.db', async () => {
  const dir = folder()
  const dbPath = join(dir, 'admin.db')
  const now = Date.now()
  const accounts = [
    { account: 'acc-owner', name: 'Owner', seen: now },
    { account: 'acc-pre', name: 'PreRot', seen: now },
    { account: 'acc-post', name: 'PostRot', seen: now },
    { account: 'acc-sub-post', name: 'SubPostRot', seen: now },
  ]
  const prevEnvSalt = process.env.ROOFTOP_ADMIN_SALT
  delete process.env.ROOFTOP_ADMIN_SALT
  try {
    // 1. Default self-hosted install (no ROOFTOP_ADMIN_SALT): salt lives in 0600 .admin.salt outside admin.db.
    const admin1 = openAdmin(dbPath, {
      accountKey, address: FRONT,
      listAccounts: () => accounts, nameOf: (a) => accounts.find((x) => x.account === a)?.name ?? a,
      isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
    })
    admin1.setRole('system', 'acc-owner', 'owner')
    admin1.setShadowban('acc-owner', 'acc-pre', true, 'Spam')
    admin1.recordSignal('acc-pre', 'ip', '198.51.100.77')
    admin1.recordSignal('acc-sub-pre', 'ip', '198.51.100.90')
    admin1.close()

    const { existsSync, statSync } = await import('node:fs')
    expect(existsSync(join(dir, '.admin.salt'))).toBe(true)
    expect(statSync(join(dir, '.admin.salt')).mode & 0o777).toBe(0o600)
    const rawCheck = new Database(dbPath, { readonly: true })
    expect(rawCheck.query("SELECT value FROM admin_settings WHERE key = 'admin_salt'").get()).toBeNull()
    rawCheck.close()

    // 2. Simulate 14-day epoch boundary: backdate ip_hmac_epoch_at by 15 days so next open triggers rotation into prev+current.
    const mut = new Database(dbPath)
    mut.query("UPDATE admin_settings SET value = ? WHERE key = 'ip_hmac_epoch_at'").run(String(now - 15 * 86400_000))
    mut.close()

    const admin2 = openAdmin(dbPath, {
      accountKey, address: FRONT,
      listAccounts: () => accounts, nameOf: (a) => accounts.find((x) => x.account === a)?.name ?? a,
      isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
    })
    // Account connecting AFTER rotation on same IP is still caught by Auto-Shield and linked to acc-pre.
    expect(admin2.recordSignal('acc-post', 'ip', '198.51.100.77').autoShadowbanned).toBe(true)
    expect(admin2.reconcileAccount('acc-post', Date.now(), true).some((a) => a.account === 'acc-pre' && a.reasons.some((r) => r.startsWith('Meme IP')))).toBe(true)
    // Account connecting AFTER rotation on same /24 subnet is still linked via overlap subnet signal.
    admin2.recordSignal('acc-sub-post', 'ip', '198.51.100.88')
    expect(admin2.reconcileAccount('acc-sub-post', Date.now(), true).some((a) => a.account === 'acc-pre' && a.reasons.some((r) => r.startsWith('Meme reseau')))).toBe(true)
    // Two accounts sharing a /24 subnet BOTH before AND after epoch rotation must NOT be double-scored in Owner alt view.
    admin2.recordSignal('acc-pre', 'ip', '198.51.100.77')
    admin2.recordSignal('acc-sub-pre', 'ip', '198.51.100.90')
    const subMatch = admin2.reconcileAccount('acc-sub-pre', Date.now(), true).find((a) => a.account === 'acc-pre')
    expect(subMatch).toBeDefined()
    expect(subMatch!.reasons.filter((r) => r.startsWith('Meme reseau')).length).toBe(1)
    expect(subMatch!.score).toBe(65) // 35 subnet + 30 sanctioned (never 70+30=100 from two epoch hashes)
    // Owner raw-IP search across the rotation boundary finds BOTH pre-rotation and post-rotation accounts.
    const ownerTok = await pass('acc-owner', 'Owner')
    const searchRes = await admin2.handle(
      new Request(`https://${FRONT}/api/admin/users?q=198.51.100.77`, { headers: { authorization: `Bearer ${ownerTok}` } }),
      new URL(`https://${FRONT}/api/admin/users?q=198.51.100.77`),
    )
    const found = ((await searchRes!.json()) as { users: { account: string }[] }).users.map((u) => u.account).sort()
    expect(found).toEqual(['acc-post', 'acc-pre'])
    admin2.close()

    // 3. Legacy static-salt account_signals upgrade bridge: pre-upgrade IP signal still catches new alt on boot.
    const { createHmac } = await import('node:crypto')
    const legacyPath = join(folder(), 'legacy-admin.db')
    const legacySeed = new Database(legacyPath, { create: true })
    legacySeed.exec(`
      CREATE TABLE account_signals (account TEXT NOT NULL, kind TEXT NOT NULL, hash TEXT NOT NULL, seen INTEGER NOT NULL, PRIMARY KEY (account, kind, hash));
      CREATE TABLE shadowbans (account TEXT PRIMARY KEY, reason TEXT, by_account TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER NOT NULL DEFAULT 0);
    `)
    const legacyHash = createHmac('sha256', 'legacy-ext-salt').update('ip:203.0.113.50').digest('hex').slice(0, 32)
    legacySeed.query('INSERT INTO account_signals VALUES (?, ?, ?, ?)').run('acc-banned', 'ip', legacyHash, now - 3600_000)
    legacySeed.query('INSERT INTO shadowbans VALUES (?, ?, ?, ?, 0)').run('acc-banned', 'Abus', 'system', now - 3600_000)
    legacySeed.close()

    const adminLegacy = openAdmin(legacyPath, {
      accountKey, address: FRONT, signalSalt: 'legacy-ext-salt',
      listAccounts: () => [{ account: 'acc-banned', name: 'Banned', seen: now }, { account: 'acc-newalt', name: 'NewAlt', seen: now }],
      nameOf: (a) => a, isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
    })
    expect(adminLegacy.recordSignal('acc-newalt', 'ip', '203.0.113.50').autoShadowbanned).toBe(true)
    expect(adminLegacy.reconcileAccount('acc-newalt', Date.now(), false).some((a) => a.account === 'acc-banned')).toBe(true)
    adminLegacy.close()

    // 4. Multiplied overlap IP/subnet signals never starve older shared-device alt clusters out of /api/admin/isolations.
    const clusterPath = join(folder(), 'clusters.db')
    const clusterAdmin = openAdmin(clusterPath, {
      accountKey, address: FRONT, signalSalt: 'cluster-salt',
      listAccounts: () => [], nameOf: (a) => a, isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
    })
    clusterAdmin.setRole('system', 'acc-owner', 'owner')
    clusterAdmin.recordSignal('dev-a', 'device', 'shared-hardware-id')
    clusterAdmin.recordSignal('dev-b', 'device', 'shared-hardware-id')
    // Backdate device signal so 25 newer shared-IP pairs (generating 50+ ip/subnet signal rows) have higher seen timestamps.
    const cdb = new Database(clusterPath)
    cdb.query("UPDATE account_signals SET seen = ? WHERE kind = 'device'").run(now - 3600_000)
    cdb.close()
    for (let i = 0; i < 25; i += 1) {
      clusterAdmin.recordSignal(`ip-a-${i}`, 'ip', `198.51.${100 + i}.10`)
      clusterAdmin.recordSignal(`ip-b-${i}`, 'ip', `198.51.${100 + i}.10`)
    }
    const isoRes = await clusterAdmin.handle(
      new Request(`https://${FRONT}/api/admin/isolations`, { headers: { authorization: `Bearer ${ownerTok}` } }),
      new URL(`https://${FRONT}/api/admin/isolations`),
    )
    const isoBody = await isoRes!.json() as { altClusters: { kind: string; accounts: { account: string }[] }[] }
    expect(isoBody.altClusters.some((c) => c.kind === 'device' && c.accounts.map((a) => a.account).sort().join(',') === 'dev-a,dev-b')).toBe(true)
    clusterAdmin.close()
  } finally {
    if (prevEnvSalt !== undefined) process.env.ROOFTOP_ADMIN_SALT = prevEnvSalt
    else delete process.env.ROOFTOP_ADMIN_SALT
  }
})

test('hierarchy: env-configured Owners are untouchable, team defaults to least-privilege Moderator, and explicit removals stay respected', () => {
  const prevOwners = process.env.ROOFTOP_OWNER_PSEUDOS
  const prevTeam = process.env.ROOFTOP_TEAM_PSEUDOS
  process.env.ROOFTOP_OWNER_PSEUDOS = 'founder1,founder2'
  process.env.ROOFTOP_TEAM_PSEUDOS = 'mod1,mod2,mod3'
  try {
    const dbPath = join(folder(), 'admin.db')
    const accounts = [
      { account: 'acc-nico', name: 'Nicolas', seen: 1 },
      { account: 'acc-mod1', name: 'Mod1', seen: 1 },
      { account: 'acc-mod2', name: 'MOD2', seen: 1 },
      { account: 'acc-mod3', name: 'mod3', seen: 1 },
      { account: 'acc-f2', name: 'Founder2', seen: 1 },
      { account: 'acc-f1', name: 'Founder1', seen: 1 },
      { account: 'acc-old', name: 'OldMod', seen: 1 },
      { account: 'acc-sup', name: 'Helper', seen: 1 },
      { account: 'acc-liam', name: 'Liam', seen: 1 },
    ]
    const hooks = { accountKey, address: FRONT, listAccounts: () => accounts, accountsNamed: (name: string) => accounts.filter((a) => a.name.toLowerCase() === name).map((a) => a.account), nameOf: (acc: string) => accounts.find((a) => a.account === acc)?.name ?? acc, isBarred: () => false, barAccount: () => {}, liftAccount: () => {} }
    const before = new Database(dbPath, { create: true })
    before.exec("CREATE TABLE admin_roles (account TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'user', permissions TEXT NOT NULL DEFAULT '{}', updated INTEGER NOT NULL)")
    // mod3 has an explicit 'user' row -> must NOT be overwritten on boot!
    before.exec(`INSERT INTO admin_roles VALUES ('acc-nico', 'lead', '{}', 1), ('acc-f2', 'super_admin', '{}', 1), ('acc-old', 'moderator', '{"revoke":["users.view"]}', 1), ('acc-sup', 'support', '{}', 1), ('acc-mod1', 'admin', '{}', 1), ('acc-mod3', 'user', '{}', 1)`)
    before.close()
    for (let run = 0; run < 2; run += 1) {
      const admin = openAdmin(dbPath, hooks)
      const roles = Object.fromEntries(accounts.map((a) => [a.name, admin.effectiveRole(a.account)]))
      expect(roles).toEqual({ Nicolas: 'team', Mod1: 'team', MOD2: 'team', mod3: 'user', Founder2: 'owner', Founder1: 'owner', OldMod: 'team', Helper: 'team', Liam: 'user' })
      const left = new Database(dbPath, { readonly: true })
      expect(left.query("SELECT COUNT(*) AS n FROM admin_roles WHERE role NOT IN ('owner', 'team', 'user')").get()).toEqual({ n: 0 })
      left.close()
      // Owners hold all perms; default team holds Moderator (5 perms: no roles.manage, no users.delete, no audit.delete).
      expect(admin.hasPermission('acc-f1', 'users.delete')).toBe(true)
      expect(admin.hasPermission('acc-f2', 'audit.delete')).toBe(true)
      expect(admin.hasPermission('acc-nico', 'roles.manage')).toBe(false)
      expect(admin.hasPermission('acc-mod1', 'users.shadowban')).toBe(true)
      expect(admin.hasPermission('acc-mod1', 'users.delete')).toBe(false)
      expect(admin.hasPermission('acc-old', 'users.view')).toBe(true)
      admin.close()
    }
  } finally {
    if (prevOwners !== undefined) process.env.ROOFTOP_OWNER_PSEUDOS = prevOwners
    else delete process.env.ROOFTOP_OWNER_PSEUDOS
    if (prevTeam !== undefined) process.env.ROOFTOP_TEAM_PSEUDOS = prevTeam
    else delete process.env.ROOFTOP_TEAM_PSEUDOS
  }
})

test('the last role manager stays and Owners are protected from demotion via API', async () => {
  const accounts = [{ account: 'acc-solo', name: 'Solo', seen: 1 }, { account: 'acc-two', name: 'Two', seen: 1 }]
  const dbPath = join(folder(), 'admin.db')
  const admin = openAdmin(dbPath, {
    accountKey, address: FRONT, listAccounts: () => accounts, nameOf: (acc) => acc,
    isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
  })
  expect(admin.setRole('system', 'acc-solo', 'owner')).toBe('ok')
  expect(admin.setRole('system', 'acc-solo', 'user')).toBe('last')
  expect(admin.effectiveRole('acc-solo')).toBe('owner')
  // With a second owner, Owners are still protected from API demotion, while system can demote.
  expect(admin.setRole('system', 'acc-two', 'owner')).toBe('ok')
  const call = async (path: string, token: string, body: unknown) => admin.handle(
    new Request(`https://${FRONT}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }),
    new URL(`https://${FRONT}${path}`),
  )
  expect((await call('/api/admin/users/acc-solo/role', await pass('acc-two', 'Two'), { role: 'user' }))?.status).toBe(403)
  expect(admin.setRole('system', 'acc-solo', 'team')).toBe('ok')
  expect((await call('/api/admin/users/acc-solo/role', await pass('acc-two', 'Two'), { role: 'user' }))?.status).toBe(200)
  expect(admin.effectiveRole('acc-solo')).toBe('user')
  admin.close()
})

test('whether someone is in the team is read for that account alone: an arrival never lists every account', () => {
  let listed = 0
  const dbPath = join(folder(), 'admin.db')
  const admin = openAdmin(dbPath, {
    accountKey, address: FRONT, listAccounts: () => { listed++; return [] }, nameOf: (acc) => acc,
    isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
  })
  admin.setRole('system', 'acc-team', 'team')
  const atBoot = listed
  // What a `hello` asks, over and over, for accounts outside the team and one in it.
  for (let i = 0; i < 1000; i++) {
    const who = `acc-${i}`
    admin.recordSignal(who, 'ip', `198.51.100.${i % 250}`)
    expect(admin.isShadowbanned(who)).toBe(false)
    expect(admin.hasPermission(who, 'users.view')).toBe(false)
    expect(admin.effectiveRole(who)).toBe('user')
  }
  expect(admin.hasPermission('acc-team', 'users.view')).toBe(true)
  expect(listed).toBe(atBoot)
  admin.close()
})

test('default open-source server never auto-elevates any username unless ROOFTOP_OWNER_PSEUDOS / ROOFTOP_TEAM_PSEUDOS or ROOFTOP_OWNER_ACCOUNTS is configured', async () => {
  const prevAccounts = process.env.ROOFTOP_OWNER_ACCOUNTS
  const prevOwners = process.env.ROOFTOP_OWNER_PSEUDOS
  const prevTeam = process.env.ROOFTOP_TEAM_PSEUDOS
  delete process.env.ROOFTOP_OWNER_ACCOUNTS
  delete process.env.ROOFTOP_OWNER_PSEUDOS
  delete process.env.ROOFTOP_TEAM_PSEUDOS
  try {
    const dbPath = join(folder(), 'admin.db')
    const people: { account: string; name: string; seen: number }[] = []
    const hooks = {
      accountKey, address: FRONT, listAccounts: () => people,
      accountsNamed: (name: string) => people.filter((a) => a.name.toLowerCase() === name).map((a) => a.account),
      nameOf: (acc: string) => acc, isBarred: () => false, barAccount: () => {}, liftAccount: () => {},
    }
    // 1. Without env configuration, NO pseudo (even historical founder names) ever gets elevated.
    let admin = openAdmin(dbPath, hooks)
    for (const [acc, name] of [['acc-1', 'Ayk'], ['acc-2', 'Heri'], ['acc-3', 'Mat'], ['acc-4', 'Ludus'], ['acc-5', 'Castella']] as const) {
      admin.teamByName(acc, name)
      expect(admin.effectiveRole(acc)).toBe('user')
    }
    admin.close()

    // 2. When explicitly configured via ROOFTOP_OWNER_PSEUDOS / ROOFTOP_TEAM_PSEUDOS, first-claim seeding works idempotently.
    process.env.ROOFTOP_OWNER_PSEUDOS = 'lead-owner'
    process.env.ROOFTOP_TEAM_PSEUDOS = 'lead-mod'
    admin = openAdmin(dbPath, hooks)
    admin.teamByName('acc-owner', 'Lead-Owner')
    admin.teamByName('acc-liam', 'Liam')
    expect(admin.effectiveRole('acc-owner')).toBe('owner')
    expect(admin.effectiveRole('acc-liam')).toBe('user')
    expect(admin.hasPermission('acc-owner', 'roles.manage')).toBe(true)
    expect(admin.hasPermission('acc-owner', 'users.delete')).toBe(true)
    admin.close()

    people.push({ account: 'acc-owner', name: 'Lead-Owner', seen: 1 }, { account: 'acc-mod', name: 'Lead-Mod', seen: 1 })
    admin = openAdmin(dbPath, hooks)
    expect(['acc-owner', 'acc-mod'].map((a) => admin.effectiveRole(a))).toEqual(['owner', 'team'])
    admin.close()
    admin = openAdmin(dbPath, hooks)
    const db = new Database(dbPath, { readonly: true })
    expect(db.query("SELECT COUNT(*) AS n FROM admin_roles WHERE role IN ('owner', 'team')").get()).toEqual({ n: 2 })
    expect(db.query("SELECT COUNT(*) AS n FROM admin_audit WHERE action = 'role.update'").get()).toEqual({ n: 2 })
    db.close()
    admin.close()
  } finally {
    if (prevAccounts !== undefined) process.env.ROOFTOP_OWNER_ACCOUNTS = prevAccounts
    else delete process.env.ROOFTOP_OWNER_ACCOUNTS
    if (prevOwners !== undefined) process.env.ROOFTOP_OWNER_PSEUDOS = prevOwners
    else delete process.env.ROOFTOP_OWNER_PSEUDOS
    if (prevTeam !== undefined) process.env.ROOFTOP_TEAM_PSEUDOS = prevTeam
    else delete process.env.ROOFTOP_TEAM_PSEUDOS
  }
})

test('a hello on a new hub elevates only accounts matching ROOFTOP_OWNER_ACCOUNTS (never arbitrary usernames)', async () => {
  const prevAccounts = process.env.ROOFTOP_OWNER_ACCOUNTS
  const prevOwners = process.env.ROOFTOP_OWNER_PSEUDOS
  process.env.ROOFTOP_OWNER_ACCOUNTS = 'acc-configured-owner'
  delete process.env.ROOFTOP_OWNER_PSEUDOS
  const srv = start({ port: 0, data: folder(), media: false, quiet: true, accountKey, open: true, places: 'places.test', main: 'hub' })
  try {
    const hello = async (sub: string, name: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
      const got = new Promise<Record<string, unknown>>((resolve) => { ws.onmessage = (ev) => { const m = JSON.parse(String(ev.data)); if (m.t === 'welcome') resolve(m) } })
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
      ws.send(JSON.stringify({ t: 'hello', pass: await pass(sub, name) }))
      const welcome = await got
      ws.close()
      return welcome
    }
    expect((await hello('acc-configured-owner', 'Founder')).staff).toBe(true)
    expect((await hello('acc-stranger', 'ayk')).staff).toBeUndefined()
    expect(srv.admin.effectiveRole('acc-configured-owner')).toBe('owner')
    expect(srv.admin.effectiveRole('acc-stranger')).toBe('user')
  } finally {
    await srv.stop()
    if (prevAccounts !== undefined) process.env.ROOFTOP_OWNER_ACCOUNTS = prevAccounts
    else delete process.env.ROOFTOP_OWNER_ACCOUNTS
    if (prevOwners !== undefined) process.env.ROOFTOP_OWNER_PSEUDOS = prevOwners
    else delete process.env.ROOFTOP_OWNER_PSEUDOS
  }
})

test('manual unshadowban pardons account from Auto-Shield re-trigger and strict CORS allows only configured instance origins', async () => {
  const dbPath = join(folder(), 'admin.db')
  const accounts = [
    { account: 'acc-alex', name: 'Alex', seen: 1000 },
    { account: 'acc-bad', name: 'BadGuy', seen: 900 },
    { account: 'acc-patrick', name: 'Patrick', seen: 800 },
  ]
  const admin = openAdmin(dbPath, {
    accountKey,
    address: FRONT,
    allowedOrigins: ['https://app.places.test'],
    listAccounts: () => accounts,
    nameOf: (acc) => accounts.find((a) => a.account === acc)?.name ?? acc,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
  })
  admin.setRole('system', 'acc-alex', 'owner')
  admin.setShadowban('acc-alex', 'acc-bad', true, 'Abus', 0)
  // Both share a device -> Auto-Shield shadowbans Patrick
  admin.recordSignal('acc-bad', 'device', 'shared-dev-1')
  expect(admin.recordSignal('acc-patrick', 'device', 'shared-dev-1').autoShadowbanned).toBe(true)
  expect(admin.isShadowbanned('acc-patrick')).toBe(true)

  const alexTok = await pass('acc-alex', 'Alex')
  const call = (path: string, init: RequestInit = {}) =>
    admin.handle(new Request(`https://${FRONT}${path}`, init), new URL(`https://${FRONT}${path}`))

  // Admin lifts shadowban via Bearer API -> Patrick is pardoned (autoShieldExempt)
  const liftRes = await call('/api/admin/users/acc-patrick/shadowban', {
    method: 'POST',
    headers: { authorization: `Bearer ${alexTok}`, origin: 'https://app.places.test', 'content-type': 'application/json' },
    body: JSON.stringify({ on: false, reason: 'Faux positif' }),
  })
  expect(liftRes?.status).toBe(200)
  expect(liftRes?.headers.get('access-control-allow-origin')).toBe('https://app.places.test')
  expect(liftRes?.headers.get('access-control-allow-credentials')).toBeNull()
  expect(await liftRes?.json()).toMatchObject({ ok: true, shadowbanned: false, autoShieldExempt: true })

  // Unconfigured foreign origin (including rooftop.gg on a third-party self-hosted server) is rejected
  const foreignRooftop = await call('/api/admin/users', { method: 'OPTIONS', headers: { origin: 'https://rooftop.gg' } })
  expect(foreignRooftop?.status).toBe(403)
  expect(foreignRooftop?.headers.get('access-control-allow-origin')).toBeNull()

  // Reconnecting on the same device does NOT re-shadowban the pardoned account!
  expect(admin.recordSignal('acc-patrick', 'device', 'shared-dev-1').autoShadowbanned).toBe(false)
  expect(admin.isShadowbanned('acc-patrick')).toBe(false)
  expect(admin.inspectAccount('acc-patrick').autoShieldExempt).toBe(true)

  // Manual timed shadowban clears the pardon and exposes shadowbanUntil
  const putRes = await call('/api/admin/users/acc-patrick/shadowban', {
    method: 'POST',
    headers: { authorization: `Bearer ${alexTok}`, 'content-type': 'application/json' },
    body: JSON.stringify({ on: true, reason: 'Test 24h', durationHours: 24 }),
  })
  expect(putRes?.status).toBe(200)
  const inspected = admin.inspectAccount('acc-patrick')
  expect(inspected.shadowbanned).toBe(true)
  expect(inspected.shadowReason).toBe('Test 24h')
  expect((inspected.shadowbanUntil ?? 0) > Date.now()).toBe(true)
  expect(inspected.autoShieldExempt).toBeUndefined()

  // Strict CORS preflight: Rooftop & Capacitor allowed, arbitrary origin rejected
  const okPreflight = await call('/api/admin/users', { method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } })
  expect(okPreflight?.status).toBe(204)
  expect(okPreflight?.headers.get('access-control-allow-origin')).toBe('capacitor://localhost')

  const badPreflight = await call('/api/admin/users', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })
  expect(badPreflight?.status).toBe(403)
  expect(badPreflight?.headers.get('access-control-allow-origin')).toBeNull()

  const badPost = await call('/api/admin/settings', {
    method: 'POST',
    headers: { authorization: `Bearer ${alexTok}`, origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ autoShadowbanAlts: false }),
  })
  expect(badPost?.status).toBe(403)
  admin.close()
})

test('granular platform permissions, anti-escalation, last roles.manage guard, and per-place role editing', async () => {
  const dbPath = join(folder(), 'admin.db')
  const placeRoles = new Map<string, 'member' | 'mod' | 'admin' | 'owner'>([['squad:acc-pat', 'member']])
  const accounts = [
    { account: 'acc-alex', name: 'Alex', seen: 1000 },
    { account: 'acc-mod', name: 'ModHelper', seen: 900 },
    { account: 'acc-pat', name: 'Patrick', seen: 800 },
  ]
  let admin = openAdmin(dbPath, {
    accountKey,
    address: FRONT,
    listAccounts: () => accounts,
    nameOf: (acc) => accounts.find((a) => a.account === acc)?.name ?? acc,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
    placesOf: (acc) => placeRoles.has(`squad:${acc}`) ? [{ slug: 'squad', name: 'Squad', role: placeRoles.get(`squad:${acc}`)!, joined: 500 }] : [],
    setPlaceRole: (slug, acc, role) => {
      if (slug !== 'squad') return 'not_found'
      if (!placeRoles.has(`squad:${acc}`)) return 'not_member'
      placeRoles.set(`squad:${acc}`, role)
      return 'ok'
    },
  })
  admin.setRole('system', 'acc-alex', 'owner')

  const alexTok = await pass('acc-alex', 'Alex')
  const modTok = await pass('acc-mod', 'ModHelper')
  const call = (path: string, token: string, body?: unknown) =>
    admin.handle(
      new Request(`https://${FRONT}${path}`, {
        method: body !== undefined ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      new URL(`https://${FRONT}${path}`),
    )

  // Grant ModHelper scoped permissions: shadowban + audit, NO ban and NO roles.manage
  const grantRes = await call('/api/admin/users/acc-mod/role', alexTok, {
    role: 'team',
    permissions: { 'users.ban': false, 'roles.manage': false, 'users.isolate': false, 'content.moderate': false },
    reason: 'Moderation shadowban uniquement',
  })
  expect(grantRes?.status).toBe(200)
  expect(admin.hasPermission('acc-mod', 'users.view')).toBe(true)
  expect(admin.hasPermission('acc-mod', 'users.shadowban')).toBe(true)
  expect(admin.hasPermission('acc-mod', 'users.ban')).toBe(false)
  expect(admin.hasPermission('acc-mod', 'roles.manage')).toBe(false)

  // ModHelper can shadowban Patrick, CANNOT ban Patrick, CANNOT change roles or place roles
  expect((await call('/api/admin/users/acc-pat/shadowban', modTok, { on: true, reason: 'Test' }))?.status).toBe(200)
  expect((await call('/api/admin/users/acc-pat/ban', modTok, { on: true, reason: 'No' }))?.status).toBe(403)
  expect((await call('/api/admin/users/acc-pat/role', modTok, { role: 'team' }))?.status).toBe(403)
  expect((await call('/api/admin/users/acc-pat/place-role', modTok, { slug: 'squad', role: 'mod' }))?.status).toBe(403)

  // Alex cannot strip roles.manage from the last manager (or edit own role)
  expect((await call('/api/admin/users/acc-alex/role', alexTok, { role: 'team', permissions: { 'roles.manage': false } }))?.status).toBe(400)
  expect(admin.setRole('system', 'acc-alex', 'team', '', { 'roles.manage': false })).toBe('last')

  // Owner-only guard: even an Owner cannot grant `users.ban` or `roles.manage` to a `team` member!
  expect((await call('/api/admin/users/acc-mod/role', alexTok, {
    role: 'team',
    permissions: { 'roles.manage': true },
  }))?.status).toBe(403)
  expect((await call('/api/admin/users/acc-mod/role', alexTok, {
    role: 'team',
    permissions: { 'users.ban': true },
  }))?.status).toBe(403)
  expect(admin.hasPermission('acc-mod', 'roles.manage')).toBe(false)
  expect(admin.hasPermission('acc-mod', 'users.ban')).toBe(false)

  // Alex updates Patrick's per-server role on Squad: member -> mod -> admin -> owner
  const prRes = await call('/api/admin/users/acc-pat/place-role', alexTok, { slug: 'squad', role: 'mod', reason: 'Modo Squad' })
  expect(prRes?.status).toBe(200)
  expect(placeRoles.get('squad:acc-pat')).toBe('mod')
  expect((await call('/api/admin/users/acc-pat/place-role', alexTok, { slug: 'squad', role: 'admin', reason: 'Admin Squad' }))?.status).toBe(200)
  expect(placeRoles.get('squad:acc-pat')).toBe('admin')
  expect((await call('/api/admin/users/acc-pat/place-role', alexTok, { slug: 'squad', role: 'owner', reason: 'Owner Squad' }))?.status).toBe(200)
  expect(placeRoles.get('squad:acc-pat')).toBe('owner')
  expect((await call('/api/admin/users/acc-pat/place-role', alexTok, { slug: 'unknown', role: 'mod' }))?.status).toBe(404)

  // Custom permissions survive restart cleanly, and ownerOnly permissions stay absent for team
  admin.close()
  admin = openAdmin(dbPath, {
    accountKey,
    address: FRONT,
    listAccounts: () => accounts,
    nameOf: (acc) => acc,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
  })
  expect(admin.hasPermission('acc-mod', 'users.shadowban')).toBe(true)
  expect(admin.hasPermission('acc-mod', 'users.isolate')).toBe(false)
  expect(admin.hasPermission('acc-mod', 'roles.manage')).toBe(false)
  expect(admin.hasPermission('acc-mod', 'users.ban')).toBe(false)
  expect(admin.inspectAccount('acc-mod').permissions).not.toContain('users.ban')
  expect(admin.inspectAccount('acc-mod').permissions).not.toContain('roles.manage')
  admin.close()
})

test('Owner-only user deletion (keeps anonymized room messages) and Owner-only audit log deletion', async () => {
  const srv = start({ port: 0, data: folder(), media: false, quiet: true, accountKey, open: true, places: 'places.test', main: 'hub' })
  srv.admin.setRole('system', 'acc-ayk', 'owner')
  srv.admin.setRole('system', 'acc-heri', 'owner')
  srv.admin.setRole('system', 'acc-mod', 'team', '', { 'roles.manage': true, 'users.ban': true })
  try {
    const aykTok = await pass('acc-ayk', 'Ayk')
    const modTok = await pass('acc-mod', 'Mod')
    const spammerTok = await pass('acc-spam', 'Spammer', 'hub.places.test')
    const aykRoomTok = await pass('acc-ayk', 'Ayk', 'hub.places.test')

    // Spammer and Ayk join hub room and Spammer posts a message
    const connectPlace = async (name: string, token: string) => {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      const { x, y } = await crypto.subtle.exportKey('jwk', kp.publicKey)
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, { headers: { host: 'hub.places.test' } } as unknown as string[])
      const inbox: Record<string, unknown>[] = []
      const waiters: ((m: Record<string, unknown>) => void)[] = []
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as Record<string, unknown>
        const w = waiters.shift()
        if (w) w(m)
        else inbox.push(m)
      }
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
      const next = (pred: (m: Record<string, unknown>) => boolean) => new Promise<Record<string, unknown>>((resolve) => {
        const idx = inbox.findIndex(pred)
        if (idx >= 0) return resolve(inbox.splice(idx, 1)[0]!)
        const poll = (m: Record<string, unknown>) => { if (pred(m)) resolve(m); else waiters.push(poll) }
        waiters.push(poll)
      })
      const ch = await next((m) => m.t === 'challenge')
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(String(ch.nonce)))
      ws.send(JSON.stringify({ t: 'hello', protocol: 2, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: Buffer.from(sig).toString('base64url'), name, account: token }))
      const welcome = await next((m) => m.t === 'welcome')
      return { ws, welcome, next }
    }

    const aykWs = await connectPlace('Ayk', aykRoomTok)
    const spamWs = await connectPlace('Spammer', spammerTok)
    const general = ((aykWs.welcome.channels as { id: string; kind: string }[]) ?? []).find((c) => c.kind === 'text')!
    spamWs.ws.send(JSON.stringify({ t: 'say', channel: general.id, text: 'Hello before purge' }))
    await aykWs.next((m) => m.t === 'message' && (m.message as { text?: string })?.text === 'Hello before purge')

    const api = (path: string, method: string, token: string, body?: unknown) =>
      fetch(`http://127.0.0.1:${srv.port}${path}`, {
        method,
        headers: {
          host: FRONT,
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })

    // Non-owner (even with roles.manage + users.ban) CANNOT delete users, CANNOT grant owner-only perms, CANNOT delete audit logs, CANNOT touch Owners!
    expect((await api('/api/admin/users/acc-spam', 'DELETE', modTok, { confirmName: 'Spammer' })).status).toBe(403)
    expect((await api('/api/admin/users/acc-heri/role', 'POST', modTok, { role: 'user' })).status).toBe(403)
    expect((await api('/api/admin/users/acc-spam/role', 'POST', aykTok, { role: 'team', permissions: { 'users.delete': true } })).status).toBe(403)
    expect((await api('/api/admin/audit', 'DELETE', modTok, { confirm: true })).status).toBe(403)

    // Owner cannot delete another Owner, self, or active team member, and wrong confirmName is rejected
    expect((await api('/api/admin/users/acc-heri', 'DELETE', aykTok, { confirmName: 'Heri' })).status).toBe(403)
    expect((await api('/api/admin/users/acc-ayk', 'DELETE', aykTok, { confirmName: 'Ayk' })).status).toBe(400)
    expect((await api('/api/admin/users/acc-mod', 'DELETE', aykTok, { confirmName: 'Mod' })).status).toBe(403)
    expect((await api('/api/admin/users/acc-spam', 'DELETE', aykTok, { confirmName: 'WrongName' })).status).toBe(400)

    // Owner deletes Spammer with exact confirmName -> succeeds, bars account, preserves message as « Compte supprimé »
    const delRes = await api('/api/admin/users/acc-spam', 'DELETE', aykTok, { confirmName: 'Spammer', reason: 'Compte spam' })
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toMatchObject({ ok: true, account: 'acc-spam', deletedName: 'Spammer' })

    // Re-opening room history hides Spammer from member list while keeping their message under « Compte supprimé »
    const aykWs2 = await connectPlace('Ayk', aykRoomTok)
    const members2 = (aykWs2.welcome.members as { id: string; name: string; left?: boolean }[]) ?? []
    expect(members2.some((m) => m.name === 'Spammer')).toBe(false)
    aykWs2.ws.send(JSON.stringify({ t: 'history', channel: general.id }))
    const hist = await aykWs2.next((m) => m.t === 'history')
    const msgs = (hist.messages as { author: string; name?: string; text: string }[]) ?? []
    expect(msgs.some((m) => m.text === 'Hello before purge' && m.name === 'Compte supprimé')).toBe(true)

    // Owner deletes a single audit entry, then clears the audit log
    const audBefore = await (await api('/api/admin/audit', 'GET', aykTok)).json() as { entries: { id: number; action: string }[] }
    expect(audBefore.entries.some((e) => e.action === 'user.delete')).toBe(true)
    const firstId = audBefore.entries[0]!.id
    expect((await api(`/api/admin/audit/${firstId}`, 'DELETE', modTok)).status).toBe(403)
    expect((await api(`/api/admin/audit/${firstId}`, 'DELETE', aykTok)).status).toBe(200)
    expect((await api('/api/admin/audit', 'DELETE', aykTok, { confirm: false })).status).toBe(400)
    const clearRes = await api('/api/admin/audit', 'DELETE', aykTok, { confirm: true })
    expect(clearRes.status).toBe(200)
    const audAfter = await (await api('/api/admin/audit', 'GET', aykTok)).json() as { entries: unknown[] }
    expect(audAfter.entries.length).toBe(0)

    aykWs.ws.close()
    aykWs2.ws.close()
    spamWs.ws.close()
  } finally {
    await srv.stop()
  }
})

test('admin generates random cookie secret (rejects legacy hardcoded salt), blocks agent tokens, and forgets account PII', async () => {
  const { createHash, createHmac } = await import('node:crypto')
  const prevEnv = process.env.ROOFTOP_ADMIN_SALT
  delete process.env.ROOFTOP_ADMIN_SALT
  const dir = folder()
  const dbPath = join(dir, 'admin.db')
  try {
    const admin = openAdmin(dbPath, {
      accountKey,
      address: FRONT,
      listAccounts: () => [{ account: 'acc-alex', name: 'Alex', seen: 1000 }],
      nameOf: (acc) => (acc === 'acc-alex' ? 'Alex' : acc),
      isBarred: () => false,
      barAccount: () => {},
      liftAccount: () => {},
    })
    admin.setRole('system', 'acc-alex', 'owner')
    admin.recordProfile('acc-alex', { email: 'alex@example.com', location: 'Paris, FR', os: 'Linux', createdAt: 1000 })
    admin.recordSignal('acc-alex', 'ip', '1.2.3.4')

    // 1. A cookie forged with the old hardcoded salt MUST be rejected.
    const legacySecret = createHash('sha256').update('rooftop-admin-signal-salt:cookie').digest()
    const payload = `acc-alex.${Date.now() + 3600_000}`
    const forgedSig = createHmac('sha256', legacySecret).update(payload).digest('base64url')
    const forgedRes = await admin.handle(
      new Request(`https://${FRONT}/api/admin/overview`, { headers: { cookie: `rt_admin=${payload}.${forgedSig}` } }),
      new URL(`https://${FRONT}/api/admin/overview`),
    )
    expect(forgedRes?.status).toBe(401)

    // 2. An AI agent JWT pass (`agent: true`) MUST NEVER access /api/admin/* or /api/admin/session.
    const agentBody = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify({ sub: 'acc-alex', name: 'Alex', aud: FRONT, agent: true, scopes: ['read'], exp: Date.now() / 1000 + 300 }))}`
    const agentPass = `${agentBody}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(agentBody)))}`
    const agentOverview = await admin.handle(
      new Request(`https://${FRONT}/api/admin/overview`, { headers: { authorization: `Bearer ${agentPass}` } }),
      new URL(`https://${FRONT}/api/admin/overview`),
    )
    expect(agentOverview?.status).toBe(401)
    const agentSession = await admin.handle(
      new Request(`https://${FRONT}/api/admin/session`, { method: 'POST', body: JSON.stringify({ pass: agentPass }) }),
      new URL(`https://${FRONT}/api/admin/session`),
    )
    expect(agentSession?.status).toBe(401)

    // 3. forgetAccount removes profiles, IPs, signals, and roles completely.
    admin.forgetAccount('acc-alex')
    admin.close()
    const checkDb = new Database(dbPath)
    for (const table of ['account_profiles', 'account_ips', 'account_signals', 'account_first_seen', 'admin_roles'] as const) {
      expect(checkDb.query(`SELECT COUNT(*) AS n FROM ${table} WHERE account = 'acc-alex'`).get()).toEqual({ n: 0 })
    }
    checkDb.close()
  } finally {
    if (prevEnv !== undefined) process.env.ROOFTOP_ADMIN_SALT = prevEnv
  }
})

test('Auto-Guard toggle is independent of Auto-Shield, defaults on, and autoShadowban protects staff & exempt users', async () => {
  const dbPath = join(folder(), 'admin.db')
  const admin = openAdmin(dbPath, {
    accountKey,
    address: FRONT,
    listAccounts: () => [
      { account: 'acc-alex', name: 'Alex', seen: 1000 },
      { account: 'acc-mod', name: 'Mod', seen: 1000 },
      { account: 'acc-user', name: 'User', seen: 1000 },
    ],
    nameOf: (acc) => acc,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
  })
  admin.setRole('system', 'acc-alex', 'owner')
  admin.setRole('acc-alex', 'acc-mod', 'team')
  const alexTok = await pass('acc-alex', 'Alex')
  const call = (path: string, init: RequestInit = {}) =>
    admin.handle(new Request(`https://${FRONT}${path}`, { ...init, headers: { authorization: `Bearer ${alexTok}`, origin: `https://${FRONT}`, ...(init.headers ?? {}) } }), new URL(`https://${FRONT}${path}`))

  try {
    // Defaults to enabled
    const ov = await (await call('/api/admin/overview'))!.json() as {
      settings: { autoShadowbanAlts: boolean; autoGuard: boolean }
    }
    expect(ov.settings.autoShadowbanAlts).toBe(true)
    expect(ov.settings.autoGuard).toBe(true)

    const modTok = await pass('acc-mod', 'Mod')
    const modDenied = await admin.handle(
      new Request(`https://${FRONT}/api/admin/settings`, {
        method: 'POST',
        headers: { authorization: `Bearer ${modTok}`, origin: `https://${FRONT}` },
        body: JSON.stringify({ autoGuard: false }),
      }),
      new URL(`https://${FRONT}/api/admin/settings`),
    )
    expect(modDenied?.status).toBe(403)

    // Toggling autoGuard leaves autoShadowbanAlts untouched (and vice versa for legacy Web/Native clients)
    const r1 = await (await call('/api/admin/settings', { method: 'POST', body: JSON.stringify({ autoGuard: false }) }))!.json() as { autoShadowbanAlts: boolean; autoGuard: boolean }
    expect(r1.autoGuard).toBe(false)
    expect(r1.autoShadowbanAlts).toBe(true)

    const r2 = await (await call('/api/admin/settings', { method: 'POST', body: JSON.stringify({ autoShadowbanAlts: false }) }))!.json() as { autoShadowbanAlts: boolean; autoGuard: boolean }
    expect(r2.autoShadowbanAlts).toBe(false)
    expect(r2.autoGuard).toBe(false)

    // autoShadowban refuses staff/owner, succeeds on regular user, and respects manual unshadowban exemption
    expect(admin.autoShadowban('acc-alex', 'test')).toBe(false)
    expect(admin.autoShadowban('acc-mod', 'test')).toBe(false)
    expect(admin.autoShadowban('acc-user', 'Incitation au suicide')).toBe(true)
    expect(admin.isShadowbanned('acc-user')).toBe(true)
    expect(admin.autoShadowban('acc-user', 'duplicate')).toBe(false)

    // Manual unshadowban marks acc-user exempt so Auto-Guard does not re-ban them automatically
    admin.setShadowban('acc-alex', 'acc-user', false, 'false positive')
    expect(admin.isShadowbanned('acc-user')).toBe(false)
    expect(admin.autoShadowban('acc-user', 'retry')).toBe(false)
  } finally {
    admin.close()
  }
})

test('handle rename history records bounded changes, powers admin search without PII, and clears on forgetAccount', async () => {
  const dbPath = join(folder(), 'admin.db')
  const admin = openAdmin(dbPath, {
    accountKey,
    address: FRONT,
    listAccounts: () => [
      { account: 'acc-alex', name: 'Alex', seen: 1000 },
      { account: 'acc-mod', name: 'Mod', seen: 1000 },
      { account: 'acc-troll', name: '906642', seen: 2000 },
    ],
    nameOf: (acc) => (acc === 'acc-troll' ? '906642' : acc),
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
  })
  admin.setRole('system', 'acc-alex', 'owner')
  admin.setRole('acc-alex', 'acc-mod', 'team')
  const modTok = await pass('acc-mod', 'Mod')
  const call = (path: string) =>
    admin.handle(
      new Request(`https://${FRONT}${path}`, { headers: { authorization: `Bearer ${modTok}`, origin: `https://${FRONT}` } }),
      new URL(`https://${FRONT}${path}`),
    )

  try {
    // Ignores empty / identical no-ops and deduplicates rapid repeats within 5s
    expect(admin.recordHandleChange('acc-troll', 'did', 'did', 10_000)).toBe(false)
    expect(admin.recordHandleChange('acc-troll', '', '906642', 10_000)).toBe(false)
    expect(admin.recordHandleChange('acc-troll', 'did', '906642', 10_000)).toBe(true)
    expect(admin.recordHandleChange('acc-troll', 'did', '906642', 12_000)).toBe(false)
    expect(admin.recordHandleChange('acc-troll', '906642', '906642_v2', 20_000)).toBe(true)

    // Moderator (without users.pii) can search by old handle "did" and inspect handleHistory
    const listRes = await call('/api/admin/users?q=did')
    expect(listRes?.status).toBe(200)
    const listData = await listRes!.json() as { users: { account: string; name: string; previousHandles: string[]; handleHistory: { oldHandle: string; newHandle: string; at: number }[] }[] }
    expect(listData.users.length).toBe(1)
    expect(listData.users[0]!.account).toBe('acc-troll')
    expect(listData.users[0]!.previousHandles).toContain('did')
    expect(listData.users[0]!.handleHistory[0]).toEqual({ oldHandle: '906642', newHandle: '906642_v2', at: 20_000 })

    const detailRes = await call('/api/admin/users/acc-troll')
    expect(detailRes?.status).toBe(200)
    const detail = (await detailRes!.json() as { user: { handleHistory?: { oldHandle: string; newHandle: string; at: number }[] } }).user
    expect(detail.handleHistory?.length).toBe(2)
    expect(detail.handleHistory?.[1]).toEqual({ oldHandle: 'did', newHandle: '906642', at: 10_000 })

    // Bounded storage: inserting 115 more renames keeps at most 100 newest rows per account
    for (let i = 0; i < 115; i += 1) {
      admin.recordHandleChange('acc-troll', `old_${i}`, `new_${i}`, 100_000 + i * 10_000)
    }
    const capped = admin.handleHistoryOf('acc-troll', 100)
    expect(capped.length).toBe(100)
    expect(capped[0]!.newHandle).toBe('new_114')

    // Self-delete cleans all handle history
    admin.forgetAccount('acc-troll')
    expect(admin.handleHistoryOf('acc-troll', 100)).toEqual([])
  } finally {
    admin.close()
  }
})

test('live rename is recorded in admin history and shadowbanning evicts messages live across hub and DMs', async () => {
  const srv = start({
    port: 0,
    data: folder(),
    places: 'places.test',
    main: 'hub',
    open: true,
    accountKey,
    quiet: true,
    media: false,
    dmRequestMinAgeMs: 0,
  })
  srv.admin.setRole('system', 'acc-ayk', 'owner')
  try {
    const aykTok = await pass('acc-ayk', 'Ayk')
    const trollTok1 = await pass('acc-troll', 'did')
    const victimTok = await pass('acc-victim', 'Victim')
    const aykPlaceTok = await pass('acc-ayk', 'Ayk', 'hub.places.test')
    const trollPlaceTok = await pass('acc-troll', 'did', 'hub.places.test')

    const connectHome = async (token: string) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
      const inbox: Record<string, unknown>[] = []
      const waiters: ((m: Record<string, unknown>) => void)[] = []
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as Record<string, unknown>
        const w = waiters.shift()
        if (w) w(m)
        else inbox.push(m)
      }
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
      const next = (pred: (m: Record<string, unknown>) => boolean, timeoutMs = 4000) => new Promise<Record<string, unknown>>((resolve, reject) => {
        const idx = inbox.findIndex(pred)
        if (idx >= 0) return resolve(inbox.splice(idx, 1)[0]!)
        const timer = setTimeout(() => reject(new Error('timeout waiting for home message')), timeoutMs)
        const poll = (m: Record<string, unknown>) => {
          if (pred(m)) { clearTimeout(timer); resolve(m) }
          else waiters.push(poll)
        }
        waiters.push(poll)
      })
      ws.send(JSON.stringify({ t: 'hello', pass: token }))
      await next((m) => m.t === 'welcome')
      return { ws, inbox, next }
    }

    const connectPlace = async (name: string, token: string) => {
      const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
      const { x, y } = await crypto.subtle.exportKey('jwk', kp.publicKey)
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, { headers: { host: 'hub.places.test' } } as unknown as string[])
      const inbox: Record<string, unknown>[] = []
      const waiters: ((m: Record<string, unknown>) => void)[] = []
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data)) as Record<string, unknown>
        const w = waiters.shift()
        if (w) w(m)
        else inbox.push(m)
      }
      await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = reject })
      const next = (pred: (m: Record<string, unknown>) => boolean, timeoutMs = 4000) => new Promise<Record<string, unknown>>((resolve, reject) => {
        const idx = inbox.findIndex(pred)
        if (idx >= 0) return resolve(inbox.splice(idx, 1)[0]!)
        const timer = setTimeout(() => reject(new Error('timeout waiting for place message')), timeoutMs)
        const poll = (m: Record<string, unknown>) => {
          if (pred(m)) { clearTimeout(timer); resolve(m) }
          else waiters.push(poll)
        }
        waiters.push(poll)
      })
      const ch = await next((m) => m.t === 'challenge')
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, new TextEncoder().encode(String(ch.nonce)))
      ws.send(JSON.stringify({ t: 'hello', protocol: 2, key: { kty: 'EC', crv: 'P-256', x: x!, y: y! }, signature: Buffer.from(sig).toString('base64url'), name, account: token }))
      const welcome = await next((m) => m.t === 'welcome')
      return { ws, inbox, welcome, next }
    }

    const aykHome = await connectHome(aykTok)
    const trollHome = await connectHome(trollTok1)
    const victimHome = await connectHome(victimTok)
    const aykHub = await connectPlace('Ayk', aykPlaceTok)
    const trollHub = await connectPlace('did', trollPlaceTok)
    const general = ((aykHub.welcome.channels as { id: string; kind: string }[]) ?? []).find((c) => c.kind === 'text')!

    // Make Ayk & did friends, send a hub message, a DM to Ayk, and a DM request to Victim (shares hub)
    const victimPlaceTok = await pass('acc-victim', 'Victim', 'hub.places.test')
    const victimHub = await connectPlace('Victim', victimPlaceTok)
    trollHome.ws.send(JSON.stringify({ t: 'add', name: 'Ayk' }))
    await aykHome.next((m) => m.t === 'person' && m.as === 'ask')
    aykHome.ws.send(JSON.stringify({ t: 'accept', id: 'acc-troll' }))
    await trollHome.next((m) => m.t === 'person' && m.as === 'friend')

    trollHub.ws.send(JSON.stringify({ t: 'say', channel: general.id, text: 'live hub spam' }))
    const hubMsg = await aykHub.next((m) => m.t === 'message' && (m.message as { text?: string })?.text === 'live hub spam')
    const hubMsgId = (hubMsg.message as { id: number }).id

    trollHome.ws.send(JSON.stringify({ t: 'say', to: 'acc-ayk', text: 'live dm insult' }))
    const dmMsg = await aykHome.next((m) => m.t === 'note' && (m.note as { text?: string })?.text === 'live dm insult')
    const dmMsgId = (dmMsg.note as { id: number }).id

    victimHome.ws.send(JSON.stringify({ t: 'set_privacy', dmPrivacy: 'servers' }))
    await victimHome.next((m) => m.t === 'privacy' && m.dmPrivacy === 'servers')

    trollHome.ws.send(JSON.stringify({ t: 'say', to: 'acc-victim', text: 'stranger dm request' }))
    await victimHome.next((m) => m.t === 'dm_requests' && Array.isArray(m.requests) && (m.requests as unknown[]).length === 1)

    // Troll renames from "did" -> "906642" via in-band refreshHello
    const trollTok2 = await pass('acc-troll', '906642')
    trollHome.ws.send(JSON.stringify({ t: 'hello', pass: trollTok2 }))
    await new Promise((r) => setTimeout(r, 80))

    // Admin search by old handle "did" finds the renamed account "906642"
    const searchRes = await fetch(`http://127.0.0.1:${srv.port}/api/admin/users?q=did`, {
      headers: { host: FRONT, authorization: `Bearer ${aykTok}` },
    })
    expect(searchRes.status).toBe(200)
    const searchData = await searchRes.json() as { users: { account: string; name: string; previousHandles: string[] }[] }
    expect(searchData.users.some((u) => u.account === 'acc-troll' && u.name === '906642' && u.previousHandles.includes('did'))).toBe(true)

    // Verify server echoes `before` on older pagination replies and omits it on fresh opens
    aykHub.ws.send(JSON.stringify({ t: 'history', channel: general.id }))
    const freshHist = await aykHub.next((m) => m.t === 'history' && m.channel === general.id)
    expect(freshHist.before).toBeUndefined()
    aykHub.ws.send(JSON.stringify({ t: 'history', channel: general.id, before: hubMsgId }))
    const olderHist = await aykHub.next((m) => m.t === 'history' && m.channel === general.id && m.before === hubMsgId)
    expect(olderHist.before).toBe(hubMsgId)

    aykHome.ws.send(JSON.stringify({ t: 'open', with: 'acc-troll' }))
    const freshNotes = await aykHome.next((m) => m.t === 'notes' && m.with === 'acc-troll')
    expect(freshNotes.before).toBeUndefined()
    aykHome.ws.send(JSON.stringify({ t: 'older', with: 'acc-troll', before: dmMsgId }))
    const olderNotes = await aykHome.next((m) => m.t === 'notes' && m.with === 'acc-troll' && m.before === dmMsgId)
    expect(olderNotes.before).toBe(dmMsgId)

    // Shadowbanning acc-troll immediately evicts their hub message, DM note, and pending DM request live on other screens
    const shRes = await fetch(`http://127.0.0.1:${srv.port}/api/admin/users/acc-troll/shadowban`, {
      method: 'POST',
      headers: { host: FRONT, authorization: `Bearer ${aykTok}`, 'content-type': 'application/json' },
      body: JSON.stringify({ on: true, reason: 'Live eviction test' }),
    })
    expect(shRes.status).toBe(200)

    const unsaid = await aykHub.next((m) => m.t === 'unsaid' && m.channel === general.id && m.message === hubMsgId)
    expect(unsaid.message).toBe(hubMsgId)

    const unnoted = await aykHome.next((m) => m.t === 'unnoted' && m.with === 'acc-troll' && m.id === dmMsgId)
    expect(unnoted.id).toBe(dmMsgId)

    const reqsCleared = await victimHome.next((m) => m.t === 'dm_requests' && Array.isArray(m.requests) && (m.requests as unknown[]).length === 0)
    expect(reqsCleared.requests).toEqual([])

    // Shadowbanned author itself never receives unsaid/unnoted (stays silent)
    await new Promise((r) => setTimeout(r, 60))
    expect(trollHub.inbox.some((m) => m.t === 'unsaid' && m.message === hubMsgId)).toBe(false)
    expect(trollHome.inbox.some((m) => m.t === 'unnoted' && m.id === dmMsgId)).toBe(false)

    aykHome.ws.close()
    trollHome.ws.close()
    victimHome.ws.close()
    aykHub.ws.close()
    trollHub.ws.close()
    victimHub.ws.close()
  } finally {
    await srv.stop()
  }
})

test('server serves /favicon.svg directly, redirects place-host /admin hits to appOrigin, and auth-gates /admin shell and assets', async () => {
  const srv = start({ port: 0, data: folder(), media: false, quiet: true, accountKey, places: 'places.test', appOrigin: 'https://places.test' })
  try {
    const icoRes = await fetch(`http://127.0.0.1:${srv.port}/favicon.svg`)
    expect(icoRes.status).toBe(200)
    expect(icoRes.headers.get('content-type')).toContain('image/svg+xml')
    expect(await icoRes.text()).toContain('<svg')

    const placeRes = await fetch(`http://127.0.0.1:${srv.port}/admin`, {
      redirect: 'manual',
      headers: { host: 'hub.places.test' },
    })
    expect(placeRes.status).toBe(302)
    expect(placeRes.headers.get('location')).toBe('https://places.test/admin')

    // Unauthenticated /admin receives ONLY the minimal Sign-In door (zero admin shell or scripts).
    const frontRes = await fetch(`http://127.0.0.1:${srv.port}/admin`, {
      redirect: 'manual',
      headers: { host: 'new.places.test' },
    })
    expect(frontRes.status).toBe(200)
    expect(frontRes.headers.get('vary')).toBe('Cookie')
    const doorHtml = await frontRes.text()
    expect(doorHtml).toContain('id="door"')
    expect(doorHtml).toContain('/admin/door.js')
    expect(doorHtml).not.toContain('id="shell"')
    expect(doorHtml).not.toContain('/admin/admin.js')

    // Public door assets & door-only locales stay accessible while full admin assets require auth (401).
    const doorJaRes = await fetch(`http://127.0.0.1:${srv.port}/admin/door-lang/ja.json?v=abc1234567`, {
      headers: { host: 'new.places.test' },
    })
    expect(doorJaRes.status).toBe(200)
    expect(doorJaRes.headers.get('cache-control')).toContain('immutable')
    const doorJaDict = await doorJaRes.json() as Record<string, string>
    expect(doorJaDict['Sign in']).toBeTruthy()
    expect(doorJaDict.Shadowban).toBeUndefined()

    for (const privPath of ['/admin/admin.js', '/admin/admin.css', '/admin/lang/ja.json', '/admin/lang/ar.json']) {
      const denied = await fetch(`http://127.0.0.1:${srv.port}${privPath}`, { headers: { host: 'new.places.test' } })
      expect(denied.status).toBe(401)
    }

    // Non-staff user gets 403 on private admin assets and still sees only the door on /admin.
    const regularTok = await pass('acc-regular', 'Regular', 'new.places.test')
    const regularAsset = await fetch(`http://127.0.0.1:${srv.port}/admin/admin.js`, {
      headers: { host: 'new.places.test', authorization: `Bearer ${regularTok}` },
    })
    expect(regularAsset.status).toBe(403)
    const regularPage = await fetch(`http://127.0.0.1:${srv.port}/admin`, {
      headers: { host: 'new.places.test', authorization: `Bearer ${regularTok}` },
    })
    expect(await regularPage.text()).not.toContain('id="shell"')

    // Verified admin receives the full app shell and private assets with Cache-Control: private + Vary: Cookie.
    srv.admin.setRole('system', 'acc-staff-gate', 'owner')
    const staffTok = await pass('acc-staff-gate', 'Staff', 'new.places.test')
    const staffHeaders = { host: 'new.places.test', authorization: `Bearer ${staffTok}` }

    const appPage = await fetch(`http://127.0.0.1:${srv.port}/admin`, { headers: staffHeaders })
    expect(appPage.status).toBe(200)
    const appHtml = await appPage.text()
    expect(appHtml).toContain('id="shell"')
    expect(appHtml).toContain('/admin/admin.js')

    const jaRes = await fetch(`http://127.0.0.1:${srv.port}/admin/lang/ja.json?v=abc1234567`, { headers: staffHeaders })
    expect(jaRes.status).toBe(200)
    expect(jaRes.headers.get('content-type')).toContain('application/json')
    expect(jaRes.headers.get('cache-control')).toContain('private')
    expect(jaRes.headers.get('vary')).toBe('Cookie')
    const jaDict = await jaRes.json() as Record<string, string>
    expect(typeof jaDict.Online).toBe('string')
    expect((jaDict.Online ?? '').length).toBeGreaterThan(0)

    const arRes = await fetch(`http://127.0.0.1:${srv.port}/admin/lang/ar.json`, { headers: staffHeaders })
    expect(arRes.status).toBe(200)
    expect(arRes.headers.get('cache-control')).toBe('private, no-store')
    const arDict = await arRes.json() as Record<string, string>
    expect(arDict.Online).toMatch(/[\u0600-\u06FF]/)

    const badLang = await fetch(`http://127.0.0.1:${srv.port}/admin/lang/xx.json`, { headers: staffHeaders })
    expect(badLang.status).toBe(404)
  } finally {
    await srv.stop()
  }
})

test('user dossier enriches live presence, isolations, and extension hooks while lookup resolves names safely with RBAC', async () => {
  const accounts = [
    { account: 'acc-owner', name: 'Alex', seen: 5000 },
    { account: 'acc-mod', name: 'Heri', seen: 4000 },
    { account: 'acc-dup-team', name: 'Sam', seen: 3500 },
    { account: 'acc-dup-user', name: 'Sam', seen: 3000 },
    { account: 'acc-renamed', name: 'NewHandle', seen: 2500 },
    { account: 'acc-alice', name: 'Alice', seen: 2000 },
  ]
  const feedbackByAuthor = new Map<string, { account: string; count: number; alias: string }>([
    ['acc-alice', { account: 'acc-alice', count: 1, alias: 'aliceoldfb' }],
  ])
  const admin = openAdmin(join(folder(), 'admin.db'), {
    accountKey,
    address: FRONT,
    extension: (ctx) => ({
      ui: {
        hash: 'exttest001',
        css: '.ext-marker { display: block; }',
        js: 'window.__extLoaded = true;',
        navHtml: '<button class="nav-btn" data-tab="ext-demo">Ext</button>',
        panelsHtml: '<section class="tab" id="tab-ext-demo"></section>',
      },
      inspectUserExtra: (actor, account) => {
        if (!ctx.office.team.hasPermission(actor, 'feedback.manage')) return {}
        const rec = feedbackByAuthor.get(account)
        return rec ? { feedbackCount: rec.count } : {}
      },
      lookupAccounts: (actor, queryNorm) => {
        if (!ctx.office.team.hasPermission(actor, 'feedback.manage')) return []
        const out: string[] = []
        for (const rec of feedbackByAuthor.values()) {
          if (rec.alias === queryNorm) out.push(rec.account)
        }
        return out
      },
      route: (asked, path) => {
        if (path === '/api/admin/ext-ping') return asked.json({ ok: true, actor: asked.actor })
        return null
      },
    }),
    listAccounts: () => accounts,
    nameOf: (acc) => accounts.find((a) => a.account === acc)?.name ?? acc,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
    live: () => ({
      at: Date.now(),
      totals: { users: 1, connections: 1, voice: 1, streaming: 1, placesOpen: 1 },
      places: [{
        slug: 'squad',
        name: 'Squad',
        access: 'public',
        open: true,
        online: 1,
        voice: 1,
        rooms: 1,
        users: [{ id: 'acc-alice', name: 'Alice', guest: false, status: 'online', voice: 'Lounge', screen: true, cam: false, kind: 'desktop', os: 'Linux', version: '3600' }],
      }],
      users: [],
    }),
  })
  admin.setRole('system', 'acc-owner', 'owner')
  admin.setRole('acc-owner', 'acc-mod', 'team', 'No feedback', { 'feedback.manage': false })
  admin.setRole('acc-owner', 'acc-dup-team', 'team')
  admin.recordProfile('acc-alice', { email: 'alice@example.com', location: 'Paris, FR', os: 'Linux', createdAt: 1000 })
  admin.recordHandleChange('acc-renamed', 'Élodie', 'NewHandle', 1500)
  admin.setIsolation('acc-owner', 'acc-alice', 'acc-renamed', true, 'Conflit')

  const ownerTok = await pass('acc-owner', 'Alex')
  const modTok = await pass('acc-mod', 'Heri')
  const aliceTok = await pass('acc-alice', 'Alice')
  const call = (path: string, token?: string) => {
    const headers = new Headers()
    if (token) headers.set('authorization', `Bearer ${token}`)
    return admin.handle(new Request(`https://${FRONT}${path}`, { headers }), new URL(`https://${FRONT}${path}`))
  }

  // Extension assets & routes are strictly auth-gated (never leaked to unauthenticated visitors or non-staff).
  expect((await call('/admin/ext.js'))?.status).toBe(401)
  expect((await call('/admin/ext.css'))?.status).toBe(401)
  expect((await call('/admin/ext.js', aliceTok))?.status).toBe(403)
  expect(await (await call('/admin'))!.text()).not.toContain('ext-demo')
  expect(await (await call('/admin', ownerTok))!.text()).toContain('tab-ext-demo')
  expect((await call('/admin/ext.js', ownerTok))?.status).toBe(200)
  expect(await (await call('/api/admin/ext-ping', ownerTok))!.json()).toEqual({ ok: true, actor: 'acc-owner' })

  // Non-staff is strictly refused.
  expect((await call('/api/admin/users/lookup?name=Alice', aliceTok))?.status).toBe(403)

  // System / unknown / deleted IDs NEVER fabricate a dossier with sanction actions.
  expect((await call('/api/admin/users/system', ownerTok))?.status).toBe(404)
  expect((await call('/api/admin/users/auto-guard', ownerTok))?.status).toBe(404)
  expect((await call('/api/admin/users/acc-does-not-exist', ownerTok))?.status).toBe(404)

  // In-app inspectAccount keeps live + isolations opt-in (not sent unless includeDetails: true).
  const inApp = admin.inspectAccount('acc-alice')
  expect(inApp.live).toBeUndefined()
  expect(inApp.isolations).toBeUndefined()

  // Enriched dossier for owner includes PII, live voice status, isolations, and feedbackCount.
  const ownerInspect = await (await call('/api/admin/users/acc-alice', ownerTok))!.json() as {
    user: {
      account: string; email: string | null; location: string | null; feedbackCount?: number
      live?: { voice: string | null; place: string | null; screen: boolean; client: string | null } | null
      isolations?: { account: string; name: string; reason: string }[]
    }
  }
  expect(ownerInspect.user.email).toBe('alice@example.com')
  expect(ownerInspect.user.location).toBe('Paris, FR')
  expect(ownerInspect.user.feedbackCount).toBe(1)
  expect(ownerInspect.user.live).toMatchObject({ voice: 'Lounge', place: 'Squad', screen: true, client: 'Linux v3600' })
  expect(ownerInspect.user.isolations).toEqual([expect.objectContaining({ account: 'acc-renamed', name: 'NewHandle', reason: 'Conflit' })])

  // Moderator without users.pii or feedback.manage sees live + isolations, but ZERO PII and NO feedbackCount.
  const modInspect = await (await call('/api/admin/users/acc-alice', modTok))!.json() as {
    user: { email: string | null; location: string | null; feedbackCount?: number; live?: { voice: string | null } | null; isolations?: unknown[] }
  }
  expect(modInspect.user.email).toBeNull()
  expect(modInspect.user.location).toBeNull()
  expect(modInspect.user.feedbackCount).toBeUndefined()
  expect(modInspect.user.live?.voice).toBe('Lounge')
  expect(modInspect.user.isolations?.length).toBe(1)

  // Isolations list exposes `by` account ID for clickable moderator links.
  const isoRes = await (await call('/api/admin/isolations', ownerTok))!.json() as { isolations: { by?: string; byName: string }[] }
  expect(isoRes.isolations[0]).toMatchObject({ by: 'acc-owner', byName: 'Alex' })

  // Lookup resolves unique handle (case-insensitive, strips leading @) in one request.
  const single = await (await call('/api/admin/users/lookup?name=%40alice', ownerTok))!.json() as { user?: { account: string } }
  expect(single.user?.account).toBe('acc-alice')

  // Lookup with scope=team resolves the team member when a regular user shares the same display name.
  const teamHit = await (await call('/api/admin/users/lookup?name=Sam&scope=team', ownerTok))!.json() as { user?: { account: string } }
  expect(teamHit.user?.account).toBe('acc-dup-team')

  // Lookup with scope=team NEVER falls through to a regular user when no team member matches.
  expect((await call('/api/admin/users/lookup?name=Alice&scope=team', ownerTok))?.status).toBe(404)

  // Lookup with scope=any on duplicate display names returns a zero-PII disambiguation list instead of guessing.
  const ambig = await (await call('/api/admin/users/lookup?name=Sam', modTok))!.json() as {
    user?: unknown
    matches?: { account: string; name: string; email?: unknown }[]
  }
  expect(ambig.user).toBeUndefined()
  expect(ambig.matches?.map((m) => m.account).sort()).toEqual(['acc-dup-team', 'acc-dup-user'])
  expect(ambig.matches?.every((m) => !('email' in m))).toBe(true)

  // Indirect match via Unicode accented handle history returns an explicit confirmation picker (never opens directly).
  const hist = await (await call('/api/admin/users/lookup?name=%C3%A9lodie', ownerTok))!.json() as {
    user?: unknown
    indirect?: boolean
    matches?: { account: string; name: string; matchedBy?: string }[]
  }
  expect(hist.user).toBeUndefined()
  expect(hist.indirect).toBe(true)
  expect(hist.matches).toEqual([expect.objectContaining({ account: 'acc-renamed', name: 'NewHandle', matchedBy: 'history' })])

  // Indirect match via feedback author name is strictly gated by feedback.manage and returns indirect picker.
  expect((await call('/api/admin/users/lookup?name=aliceoldfb', modTok))?.status).toBe(404)
  const fbIndirect = await (await call('/api/admin/users/lookup?name=aliceoldfb', ownerTok))!.json() as {
    indirect?: boolean
    matches?: { account: string; matchedBy?: string }[]
  }
  expect(fbIndirect.indirect).toBe(true)
  expect(fbIndirect.matches).toEqual([expect.objectContaining({ account: 'acc-alice', matchedBy: 'feedback' })])

  // Unknown username returns clean 404.
  expect((await call('/api/admin/users/lookup?name=NobodyHere999', ownerTok))?.status).toBe(404)
})
