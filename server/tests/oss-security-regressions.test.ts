import { allowChunk, resetFeedbackSttRateForTests } from '../services/feedback-stt'
// Pre-open-source security regression suite covering session revocation on Places (C4),
// room RBAC escalations (H-B2), E2EE canonical-scope & empty-ledger invariants (H-B3/H-B4),
// password endpoint freshness/rate-limiting (H-B5), and admin grave DELETE routes.
import { afterAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sameOrigin } from '../admin/answers/http'
import { isGrave } from '../admin/door'
import { initE2eeTables, openE2eeStore } from '../crypto/e2ee-store'
import { openKtLog } from '../crypto/kt-log'
import { PERM } from '../../shared/roles'
import { start } from '../host/start'
import { isTrustedProxyIp, originOf, recordPeerIp, trustedForwardedProto } from '../place/request'
import { hubWithSquad, pass, passKey, person } from './testkit'

const dirs: string[] = []
const tmpDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'rooftop-oss-sec-'))
  dirs.push(d)
  return d
}
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

async function makeSigningKey(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey))
}

test('C4 & H-B5: revoking a session blocks device-only Place reconnect, and POST /account/password without currentPassword never extends proved_at and is rate-limited', async () => {
  const prevAuthMethods = process.env.ROOFTOP_AUTH_METHODS
  process.env.ROOFTOP_AUTH_METHODS = 'code,password,passkey'
  const dir = tmpDir()
  const srv = start({
    port: 0,
    data: dir,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async () => {},
    accountService: {
      signingKey: await makeSigningKey(),
      proxySecret: 'proxy-secret-oss-sec-1234',
      checkMx: async () => true,
    },
  })
  try {
    const front = 'new.guild.test'
    const placeHost = 'hub.guild.test'
    const base = `http://127.0.0.1:${srv.port}`
    const req = (path: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        ...init,
        headers: {
          host: front,
          origin: 'https://guild.test',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
      })

    // Sign up a fresh account with password (sets proved_at = now).
    const suRes = await req('/account/auth/password/sign-up', {
      method: 'POST',
      body: JSON.stringify({ email: 'owner-sec@example.test', password: 'InitialPassword#1' }),
    })
    expect(suRes.status).toBe(200)
    const { token: tok1, sessionId: sid1 } = await suRes.json() as { token: string; sessionId: string }
    const setNameRes = await req('/account', {
      method: 'POST',
      body: JSON.stringify({ name: 'OwnerSec' }),
    }, { cookie: `rooftop.session_token=${tok1}` })
    expect(setNameRes.status).toBe(200)

    // Mint a Place pass and join `hub.guild.test` with a persistent device key pair.
    const passRes = await req('/account/token', {
      method: 'POST',
      body: JSON.stringify({ aud: placeHost }),
    }, { cookie: `rooftop.session_token=${tok1}` })
    expect(passRes.status).toBe(200)
    const { token: placePass } = await passRes.json() as { token: string }

    const devPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const first = await person(srv.port, 'OwnerSec', { host: placeHost, pair: devPair, account: placePass })
    const welcome = await first.next('welcome')
    expect(welcome.me).toBeTruthy()

    // H1: Attacker with the stolen session links a SECOND device via Place pairing code,
    // chains a THIRD device from that second device, and requests another pending code.
    first.send({ t: 'device', op: 'code' })
    const { code: pairCode1 } = await first.next('code')
    const attackerPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const attackerLinked = await person(srv.port, 'OwnerSec', { host: placeHost, pair: attackerPair, code: pairCode1 })
    await attackerLinked.next('welcome')
    attackerLinked.send({ t: 'device', op: 'code' })
    const { code: pairCode2 } = await attackerLinked.next('code')
    const attackerPair2 = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const attackerLinked2 = await person(srv.port, 'OwnerSec', { host: placeHost, pair: attackerPair2, code: pairCode2 })
    await attackerLinked2.next('welcome')
    // Also create a pending code before revocation to verify pending codes are wiped on kickSession.
    first.send({ t: 'device', op: 'code' })
    const { code: pendingCodeBeforeRevoke } = await first.next('code')
    first.socket.close()
    attackerLinked.socket.close()
    attackerLinked2.socket.close()

    // Sign in a second session to revoke `sid1` cleanly.
    const siRes = await req('/account/auth/password/sign-in', {
      method: 'POST',
      body: JSON.stringify({ email: 'owner-sec@example.test', password: 'InitialPassword#1' }),
    })
    expect(siRes.status).toBe(200)
    const { token: tok2 } = await siRes.json() as { token: string }
    const revRes = await req('/account/devices/revoke', {
      method: 'POST',
      body: JSON.stringify({ id: sid1 }),
    }, { cookie: `rooftop.session_token=${tok2}` })
    expect(revRes.status).toBe(200)

    // C4: Reconnecting with the original device key and OMITTING message.account MUST be refused with `identity`.
    const bypass = await person(srv.port, 'OwnerSec', { host: placeHost, pair: devPair, asGuest: true })
    expect((await bypass.next('refused')).reason).toBe('identity')
    bypass.socket.close()

    // H1: Reconnecting with either the CODE-LINKED or CHAIN-LINKED attacker device key alone MUST be refused after sid1 revocation!
    for (const pair of [attackerPair, attackerPair2]) {
      const linkedBypass = await person(srv.port, 'OwnerSec', { host: placeHost, pair, asGuest: true })
      expect((await linkedBypass.next('refused')).reason).toBe('identity')
      linkedBypass.socket.close()
    }

    // H1: Pending Place pairing code generated by revoked sid1 MUST be rejected (`code`).
    const pendingPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const pendingTry = await person(srv.port, 'OwnerSec', { host: placeHost, pair: pendingPair, code: pendingCodeBeforeRevoke })
    expect((await pendingTry.next('refused')).reason).toBe('code')
    pendingTry.socket.close()

    // C4: Reconnecting with the revoked pass MUST also be refused with `identity`.
    const oldPassTry = await person(srv.port, 'OwnerSec', { host: placeHost, pair: devPair, account: placePass })
    expect((await oldPassTry.next('refused')).reason).toBe('identity')
    oldPassTry.socket.close()

    // Create an `rta_` agent token before password change to verify password rotation revokes agent tokens persistently.
    const agRes = await req('/account/agents', {
      method: 'POST',
      body: JSON.stringify({ label: 'StolenCLI', scopes: ['read'] }),
    }, { cookie: `rooftop.session_token=${tok2}` })
    expect(agRes.status).toBe(200)
    const { token: agentToken } = await agRes.json() as { token: string }
    const agBefore = await req('/account', { method: 'GET' }, { authorization: `Bearer ${agentToken}` })
    expect(agBefore.status).toBe(200)
    expect(await agBefore.json()).toMatchObject({ signedIn: true, agent: true })

    // H-B5: Backdate `proved_at` on tok2 by 10 minutes (still within 15m window).
    const accDb = new Database(join(dir, 'accounts.db'))
    const backdated = Date.now() - 10 * 60_000
    accDb.query('UPDATE account_sessions SET proved_at = ?').run(backdated)

    // Rotating password WITHOUT currentPassword succeeds inside 15m window, MUST NOT extend proved_at,
    // AND MUST delete `rta_` agent sessions persistently in SQLite!
    const rot1 = await req('/account/password', {
      method: 'POST',
      body: JSON.stringify({ password: 'RotatedPassword#2' }),
    }, { cookie: `rooftop.session_token=${tok2}` })
    expect(rot1.status).toBe(200)
    const afterRot = accDb.query('SELECT proved_at FROM account_sessions').get() as { proved_at: number }
    expect(afterRot.proved_at).toBe(backdated)
    const remainingAgents = accDb.query("SELECT COUNT(*) AS n FROM account_sessions WHERE kind = 'agent'").get() as { n: number }
    expect(remainingAgents.n).toBe(0)
    const agAfter = await req('/account', { method: 'GET' }, { authorization: `Bearer ${agentToken}` })
    expect(agAfter.status).toBe(200)
    expect(await agAfter.json()).toEqual({ signedIn: false })
    const agTokenAfter = await req('/account/token', {
      method: 'POST',
      body: JSON.stringify({ aud: front }),
    }, { authorization: `Bearer ${agentToken}` })
    expect(agTokenAfter.status).toBe(401)
    accDb.close()

    // H-B5: Repeated password writes without currentPassword must hit the rate limiter (429).
    let saw429 = false
    for (let i = 0; i < 15; i += 1) {
      const r = await req('/account/password', {
        method: 'POST',
        body: JSON.stringify({ password: `SpamPassword#${i + 10}` }),
      }, { cookie: `rooftop.session_token=${tok2}` })
      if (r.status === 429) { saw429 = true; break }
    }
    expect(saw429).toBe(true)
  } finally {
    await srv.stop()
    if (prevAuthMethods === undefined) delete process.env.ROOFTOP_AUTH_METHODS
    else process.env.ROOFTOP_AUTH_METHODS = prevAuthMethods
  }
})

test('H1-A, H1-B, H1-C & LOW-5: fresh email bypass, cross-account code hijack, closed/restarted place revocation, and legacy NULL-sid cleanup all fail closed', async () => {
  const prevAuthMethods = process.env.ROOFTOP_AUTH_METHODS
  process.env.ROOFTOP_AUTH_METHODS = 'code,password,passkey'
  const dir = tmpDir()
  const signingKey = await makeSigningKey()
  const sentMails: Array<{ to: string; text: string }> = []
  const front = 'new.guild.test'
  const placeHost = 'hub.guild.test'

  const boot = () => start({
    port: 0,
    data: dir,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async (to, _subject, text) => { sentMails.push({ to, text }) },
    accountService: {
      signingKey,
      proxySecret: 'proxy-secret-oss-sec-5678',
      checkMx: async () => true,
    },
  })

  const makeReq = (port: number) => async (path: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}) =>
    fetch(`http://localhost:${port}${path}`, {
      ...init,
      headers: {
        host: front,
        origin: 'https://guild.test',
        'content-type': 'application/json',
        ...(init.headers as Record<string, string> | undefined),
        ...extraHeaders,
      },
    })

  // Helper to request a Place email OTP at the door and send hello with `{ email, emailCode }` + optional `account`.
  const doorEmailHello = async (
    port: number,
    pair: CryptoKeyPair,
    email: string,
    opts: { account?: string; name?: string } = {},
  ): Promise<string> => {
    const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
    const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { host: placeHost } })
    const inbox: Array<{ t: string; [k: string]: unknown }> = []
    let wake: (() => void) | null = null
    ws.onmessage = (ev) => { inbox.push(JSON.parse(String(ev.data))); wake?.() }
    const nextOf = async (kind: string) => {
      const end = Date.now() + 5000
      for (;;) {
        const idx = inbox.findIndex((m) => m.t === kind)
        if (idx >= 0) return inbox.splice(idx, 1)[0]!
        if (Date.now() > end) throw new Error(`timeout waiting for ${kind}`)
        await new Promise<void>((r) => { wake = r; setTimeout(r, 25) })
      }
    }
    const ch = await nextOf('challenge')
    sentMails.length = 0
    ws.send(JSON.stringify({ t: 'email', op: 'send', email, lang: 'en' }))
    const sent = await nextOf('email')
    expect(sent.state).toBe('sent')
    const code = sentMails.at(-1)?.text.match(/\b(\d{6})\b/)?.[1]
    expect(code).toBeTruthy()
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(String(ch.nonce)))
    ws.send(JSON.stringify({
      t: 'hello',
      protocol: 2,
      key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
      signature: Buffer.from(sig).toString('base64url'),
      name: opts.name ?? 'Attacker',
      email,
      emailCode: code,
      ...(opts.account ? { account: opts.account } : {}),
    }))
    const end = Date.now() + 5000
    for (;;) {
      const idx = inbox.findIndex((m) => m.t === 'welcome' || m.t === 'refused')
      if (idx >= 0) {
        const msg = inbox.splice(idx, 1)[0]!
        ws.close()
        return msg.t === 'welcome' ? 'welcome' : `refused:${String(msg.reason)}`
      }
      if (Date.now() > end) { ws.close(); throw new Error('timeout waiting for welcome/refused') }
      await new Promise<void>((r) => { wake = r; setTimeout(r, 25) })
    }
  }

  let srv = boot()
  try {
    let req = makeReq(srv.port)
    // 1. Create victim account (sid1) and attacker account (accAttacker)
    const vUp = await req('/account/auth/password/sign-up', {
      method: 'POST',
      body: JSON.stringify({ email: 'victim-h1@example.test', password: 'VictimPassword#1' }),
    })
    expect(vUp.status).toBe(200)
    const { token: vTok1, sessionId: vSid1 } = await vUp.json() as { token: string; sessionId: string }
    await req('/account', { method: 'POST', body: JSON.stringify({ name: 'VictimH1' }) }, { cookie: `rooftop.session_token=${vTok1}` })
    const vPass1 = (await (await req('/account/token', { method: 'POST', body: JSON.stringify({ aud: placeHost }) }, { cookie: `rooftop.session_token=${vTok1}` })).json() as { token: string }).token

    const aUp = await req('/account/auth/password/sign-up', {
      method: 'POST',
      body: JSON.stringify({ email: 'attacker-h1@example.test', password: 'AttackerPassword#1' }),
    })
    expect(aUp.status).toBe(200)
    const { token: aTok } = await aUp.json() as { token: string }
    await req('/account', { method: 'POST', body: JSON.stringify({ name: 'AttackerH1' }) }, { cookie: `rooftop.session_token=${aTok}` })
    const aPass = (await (await req('/account/token', { method: 'POST', body: JSON.stringify({ aud: placeHost }) }, { cookie: `rooftop.session_token=${aTok}` })).json() as { token: string }).token

    // Victim enters hub with `victimDevPair` (so member.id === victimDeviceKey), links `linkedDevPair` via code,
    // and requests another pairing code `hijackCode` for H1-B.
    const victimDevPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const vWs = await person(srv.port, 'VictimH1', { host: placeHost, pair: victimDevPair, account: vPass1 })
    const vWelcome = await vWs.next('welcome')
    const victimMemberId = vWelcome.me

    // H1-B: Attacker with their OWN account pass tries to redeem Victim's pairing code to hijack Victim's member row!
    vWs.send({ t: 'device', op: 'code' })
    const { code: hijackCode } = await vWs.next('code')
    const hijackPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const hijackTry = await person(srv.port, 'AttackerH1', { host: placeHost, pair: hijackPair, account: aPass, code: hijackCode })
    expect((await hijackTry.next('refused')).reason).toBe('identity')
    hijackTry.socket.close()

    // Link a second device under vSid1 AND attach a fresh email via hello under vSid1 (must record email_sid = vSid1!)
    vWs.send({ t: 'device', op: 'code' })
    const { code: linkCode } = await vWs.next('code')
    const linkedDevPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const linkedWs = await person(srv.port, 'VictimH1', { host: placeHost, pair: linkedDevPair, code: linkCode })
    await linkedWs.next('welcome')
    linkedWs.socket.close()

    // Attach fresh email while signed in with vPass1 -> succeeds and binds email_sid = vSid1
    expect(await doorEmailHello(srv.port, victimDevPair, 'stolen-sess-mail@example.test', { account: vPass1, name: 'VictimH1' })).toBe('welcome')
    vWs.socket.close()

    // Inject a legacy pre-migration linked device with `created_sid = NULL` for LOW-5 testing.
    const legacyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const legacyJwk = await crypto.subtle.exportKey('jwk', legacyPair.publicKey)
    const legacyDigest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${legacyJwk.x}.${legacyJwk.y}`))
    const legacyKey = Buffer.from(new Uint8Array(legacyDigest).slice(0, 16)).toString('base64url')
    const hubDbPath = join(dir, 'places', 'hub', 'rooftop.db')
    const hubDb = new Database(hubDbPath)
    hubDb.query('INSERT INTO devices (key, member, added, local, created_sid) VALUES (?, ?, ?, 1, NULL)').run(legacyKey, victimMemberId, Date.now())
    hubDb.close()

    // Confirm legacy NULL-sid device CAN enter before revoke-others (proving the assertion below is non-vacuous).
    const legacyBefore = await person(srv.port, 'VictimH1', { host: placeHost, pair: legacyPair, asGuest: true })
    expect((await legacyBefore.next('welcome')).me).toBe(victimMemberId)
    legacyBefore.socket.close()

    // H1-C: Stop the entire server (closes all hosted places & wipes all in-memory revocation TTL maps),
    // then restart from disk, revoke vSid1 without ever opening `hub` first!
    await srv.stop()
    srv = boot()
    req = makeReq(srv.port)

    const vIn2 = await req('/account/auth/password/sign-in', {
      method: 'POST',
      body: JSON.stringify({ email: 'victim-h1@example.test', password: 'VictimPassword#1' }),
    })
    expect(vIn2.status).toBe(200)
    const { token: vTok2 } = await vIn2.json() as { token: string }
    expect((await req('/account/devices/revoke', {
      method: 'POST',
      body: JSON.stringify({ id: vSid1 }),
    }, { cookie: `rooftop.session_token=${vTok2}` })).status).toBe(200)

    // Restart AGAIN to guarantee zero in-memory `revokedSids` / `revokedAll` state exists (simulating > 6 min TTL expiry)!
    await srv.stop()
    srv = boot()
    req = makeReq(srv.port)

    // H1-C: Attacker's device linked by vSid1 on the closed place MUST be refused via persistent SQLite proof check!
    const reopenedLinked = await person(srv.port, 'VictimH1', { host: placeHost, pair: linkedDevPair, asGuest: true })
    expect((await reopenedLinked.next('refused')).reason).toBe('identity')
    reopenedLinked.socket.close()

    // H1-A (stolen session email): Fresh email added during vSid1 MUST be rejected after vSid1 revocation (even post-restart)!
    const stolenMailPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    expect(await doorEmailHello(srv.port, stolenMailPair, 'stolen-sess-mail@example.test', { name: 'VictimH1' })).toBe('refused:code')

    // H1-A (fresh email bypass): Revoked original device key omitting `account` and supplying a brand-new email MUST be refused with `identity`!
    expect(await doorEmailHello(srv.port, victimDevPair, 'brand-new-attacker@evil.test', { name: 'VictimH1' })).toBe('refused:identity')

    // LOW-5: Calling `POST /account/devices/revoke-others` purges legacy NULL-sid devices persistently (even across restarts)!
    const vIn3 = await req('/account/auth/password/sign-in', {
      method: 'POST',
      body: JSON.stringify({ email: 'victim-h1@example.test', password: 'VictimPassword#1' }),
    })
    const { token: vTok3 } = await vIn3.json() as { token: string }
    expect((await req('/account/devices/revoke-others', { method: 'POST', body: '{}' }, { cookie: `rooftop.session_token=${vTok3}` })).status).toBe(200)
    await srv.stop()
    srv = boot()
    const legacyTry = await person(srv.port, 'VictimH1', { host: placeHost, pair: legacyPair, asGuest: true })
    expect((await legacyTry.next('refused')).reason).toBe('identity')
    legacyTry.socket.close()
  } finally {
    await srv.stop()
    if (prevAuthMethods === undefined) delete process.env.ROOFTOP_AUTH_METHODS
    else process.env.ROOFTOP_AUTH_METHODS = prevAuthMethods
  }
})

test('H-B2: room-banned mod cannot self-unban, and role manager cannot assign unheld permissions to an accomplice', async () => {
  const { server, lea, heri, nora, liam, lou, text } = await hubWithSquad()
  try {
    // 1. Heri names Nora room mod on `text`, then bans Nora from `text`.
    heri.send({ t: 'room', op: 'mod', channel: text.id, member: nora.id })
    await heri.next('channels', (m) => !!m.channels.find((c) => c.id === text.id)?.mods?.includes(nora.id))
    heri.send({ t: 'room', op: 'ban', channel: text.id, member: nora.id })
    await nora.next('room_kicked')

    // Room-banned Nora must NEVER be able to self-unban.
    nora.send({ t: 'room', op: 'unban', channel: text.id, member: nora.id })
    expect(await nora.refused()).toBe('forbidden')

    // 2. Lea creates a role with TIMEOUT_BAN (lower pos) and a role with only MANAGE_ROLES (higher pos) for Liam.
    lea.send({ t: 'role', op: 'create', name: 'Banner', perms: PERM.TIMEOUT_BAN | PERM.SEND_MESSAGES })
    const bannerRole = (await lea.next('roles', (m) => m.roles.some((r) => r.name === 'Banner'))).roles.find((r) => r.name === 'Banner')!
    lea.send({ t: 'role', op: 'create', name: 'RoleHelper', perms: PERM.MANAGE_ROLES | PERM.SEND_MESSAGES })
    const helperRole = (await lea.next('roles', (m) => m.roles.some((r) => r.name === 'RoleHelper'))).roles.find((r) => r.name === 'RoleHelper')!
    lea.send({ t: 'role', op: 'reorder', ids: ['admin', 'mod', helperRole.id, bannerRole.id] })
    await lea.next('roles')
    lea.send({ t: 'role', op: 'assign', member: liam.id, roleIds: [helperRole.id] })
    await liam.next('member', (m) => m.member.id === liam.id && !!m.member.roleIds?.includes(helperRole.id))

    // Liam holds MANAGE_ROLES but NOT TIMEOUT_BAN -> cannot assign Banner to Lou!
    liam.send({ t: 'role', op: 'assign', member: lou.id, roleIds: [bannerRole.id] })
    expect(await liam.refused()).toBe('forbidden')
  } finally {
    await server.stop()
  }

  // Legacy guest rows (`player = 0`, no verified account) can never be granted server roles, even by the owner.
  const dir = tmpDir()
  const srv = start({ port: 0, data: dir, quiet: true, accountKey: passKey, places: 'places.test', main: 'hub' })
  try {
    const host = 'hub.places.test'
    srv.admin.setRole('system', 'a-owner', 'owner')
    const owner = await person(srv.port, 'OwnerG', { host, account: await pass('a-owner', 'OwnerG', host) })
    await owner.next('welcome')
    const db = new Database(join(dir, 'places', 'hub', 'rooftop.db'))
    db.query('INSERT INTO members (id, name, admin, mod, account, joined) VALUES (?, ?, 0, 0, NULL, ?)').run('m-legacy-guest', 'Jarvis', Date.now())
    db.close()
    owner.send({ t: 'role', op: 'assign', member: 'm-legacy-guest', roleIds: ['mod'] })
    expect(await owner.refused()).toBe('bad')
    owner.socket.close()
  } finally {
    await srv.stop()
  }
})

function buildFakeMlsPrivateCommit(scope: string, epoch: number): string {
  const gid = Buffer.from(scope, 'utf8')
  const hdr = Buffer.alloc(4 + 2 + gid.length + 8 + 1 + 8)
  hdr.writeUInt16BE(0x0001, 0) // mls10
  hdr.writeUInt16BE(0x0002, 2) // private_message
  hdr.writeUInt16BE(0x4000 | gid.length, 4) // TLS 2-byte varint
  gid.copy(hdr, 6)
  hdr.writeBigUInt64BE(BigInt(epoch), 6 + gid.length)
  hdr[6 + gid.length + 8] = 0x03 // content_type = commit
  return hdr.toString('base64')
}

test('H-B3 & H-B4: non-authoritative origin cannot wipe active canonical group, empty tracked ledger blocks non-bootstrap, and inactive addedCredentials are rejected', () => {
  const db = new Database(':memory:')
  initE2eeTables(db, false)
  const errors: Array<{ op: string; code?: string; detail?: string }> = []
  let activeOrigin = 'https://good.example'
  const store = openE2eeStore<{ owner: string; dev: string }>({
    db,
    withVault: false,
    deviceOf: (ctx) => ctx.dev,
    originOf: () => activeOrigin,
    authorizeScope(_ctx, _owner, scope, target) {
      return {
        members: ['alice', 'bob'],
        expectedScope: scope,
        authoritativeScope: false, // simulates Host-header-derived origin when ROOFTOP_URL is unset
        canonicalKey: `ch:${target}`,
        targetFor: () => target,
      }
    },
    sendDirect(_ctx, op) {
      if (op.op === 'e2ee_error') errors.push({ op: op.opName ?? '', code: op.code, detail: op.detail })
    },
    sendToOwner() {},
  })

  const pubKey = Buffer.alloc(32, 7).toString('base64')
  const kp = Buffer.alloc(64, 9).toString('base64')
  const aliceCtx = { owner: 'alice', dev: 'dev-a' }
  const bobCtx = { owner: 'bob', dev: 'dev-b' }
  store.handle(aliceCtx, 'alice', { op: 'publish_device', deviceId: 'dev-a', identityPub: pubKey, keyPackages: [kp] })
  store.handle(bobCtx, 'bob', { op: 'publish_device', deviceId: 'dev-b', identityPub: pubKey, keyPackages: [kp] })

  const goodScope = `rooftop-ch-v1:${Buffer.byteLength(activeOrigin)}:${activeOrigin}:c1`
  store.handle(aliceCtx, 'alice', {
    op: 'commit',
    scope: goodScope,
    target: 'c1',
    expectedEpoch: 0,
    isBootstrap: true,
    commit: buildFakeMlsPrivateCommit(goodScope, 0),
  })
  expect(errors.length).toBe(0)

  // H-B3: Bob connects with a spoofed Host header (`evil.example`) and tries bootstrap wipe -> MUST be rejected.
  activeOrigin = 'https://evil.example'
  const evilScope = `rooftop-ch-v1:${Buffer.byteLength(activeOrigin)}:${activeOrigin}:c1`
  store.handle(bobCtx, 'bob', {
    op: 'commit',
    scope: evilScope,
    target: 'c1',
    expectedEpoch: 0,
    isBootstrap: true,
    commit: buildFakeMlsPrivateCommit(evilScope, 0),
  })
  expect(errors.at(-1)?.code).toBe('unauthorized')
  const kept = db.query('SELECT scope, epoch FROM e2ee_groups WHERE canonical_key = ?').get('ch:c1') as { scope: string; epoch: number }
  expect(kept).toEqual({ scope: goodScope, epoch: 1 })

  // H-B4a: Inactive / unpublished device in addedCredentials MUST be rejected.
  activeOrigin = 'https://good.example'
  const fakeWelcome = Buffer.alloc(32, 3)
  fakeWelcome.writeUInt16BE(0x0001, 0)
  fakeWelcome.writeUInt16BE(0x0003, 2)
  store.handle(aliceCtx, 'alice', {
    op: 'commit',
    scope: goodScope,
    target: 'c1',
    expectedEpoch: 1,
    commit: buildFakeMlsPrivateCommit(goodScope, 1),
    welcome: fakeWelcome.toString('base64'),
    addedCredentials: ['3:bob:11:nonexistent'],
  })
  expect(errors.at(-1)?.code).toBe('unauthorized')

  // H-B4b: If all prior members are cleared from e2ee_group_members (ledger_tracked = 1), non-bootstrap commit MUST be rejected.
  db.query('DELETE FROM e2ee_group_members WHERE scope = ?').run(goodScope)
  store.handle(bobCtx, 'bob', {
    op: 'commit',
    scope: goodScope,
    target: 'c1',
    expectedEpoch: 1,
    commit: buildFakeMlsPrivateCommit(goodScope, 1),
  })
  expect(errors.at(-1)?.code).toBe('unauthorized')
  db.close()
})

test('admin isGrave requires recent proof for destructive and moderation-sanction routes', () => {
  expect(isGrave('DELETE', '/api/admin/smtp')).toBe(true)
  expect(isGrave('DELETE', '/api/admin/auth-methods')).toBe(true)
  expect(isGrave('POST', '/api/admin/users/acc-1/shadowban')).toBe(true)
  expect(isGrave('POST', '/api/admin/isolations')).toBe(true)
  expect(isGrave('DELETE', '/api/admin/isolations')).toBe(true)
})

test('initial password set revokes pre-existing rta_ agent sessions and invalidates prior pending pairings without affecting other users', async () => {
  const prevAuthMethods = process.env.ROOFTOP_AUTH_METHODS
  process.env.ROOFTOP_AUTH_METHODS = 'code,password,passkey'
  const dir = tmpDir()
  const codes = new Map<string, string>()
  const srv = start({
    port: 0,
    data: dir,
    media: false,
    quiet: true,
    places: 'guild.test',
    main: 'hub',
    appOrigin: 'https://guild.test',
    mail: async (to, _sub, text) => {
      const m = /\b(\d{6})\b/.exec(text)
      if (m?.[1]) codes.set(to, m[1])
    },
    accountService: {
      signingKey: await makeSigningKey(),
      proxySecret: 'proxy-secret-oss-low-1234',
      checkMx: async () => true,
    },
  })
  try {
    const front = 'new.guild.test'
    const base = `http://127.0.0.1:${srv.port}`
    const req = (path: string, init: RequestInit = {}, extraHeaders: Record<string, string> = {}) =>
      fetch(`${base}${path}`, {
        ...init,
        headers: {
          host: front,
          origin: 'https://guild.test',
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          ...extraHeaders,
        },
      })

    const signInOtp = async (email: string) => {
      expect((await req('/account/auth/email-otp/send-verification-otp', { method: 'POST', body: JSON.stringify({ email }) })).status).toBe(200)
      const otp = codes.get(email)
      expect(otp).toMatch(/^\d{6}$/)
      const v = await req('/account/auth/sign-in/email-otp', { method: 'POST', body: JSON.stringify({ email, otp }) })
      expect(v.status).toBe(200)
      return (await v.json() as { token: string }).token
    }

    // User A signs up passwordless via OTP and mints an `rta_` agent token before setting any password.
    const tokA = await signInOtp('alice-otp@example.test')
    const agRes = await req('/account/agents', {
      method: 'POST',
      body: JSON.stringify({ label: 'PrePwAgent', scopes: ['read'] }),
    }, { cookie: `rooftop.session_token=${tokA}` })
    expect(agRes.status).toBe(200)
    const { token: prePwAgent } = await agRes.json() as { token: string }

    // User B signs up separately (must NOT be affected by User A's password set).
    const tokB = await signInOtp('bob-otp@example.test')

    // Start a pending CLI pairing BEFORE User A sets their initial password.
    const pairBefore = await (await req('/account/agents/pair', {
      method: 'POST',
      body: JSON.stringify({ label: 'BeforePwCLI', scopes: ['read'] }),
    })).json() as { code: string; pollToken: string }
    expect((await req(`/account/agents/pair?code=${pairBefore.code}`, {}, { cookie: `rooftop.session_token=${tokA}` })).status).toBe(200)

    // User A sets a password for the FIRST time (`hadPassword === false`).
    const setPw = await req('/account/password', {
      method: 'POST',
      body: JSON.stringify({ password: 'FirstPassword#2026' }),
    }, { cookie: `rooftop.session_token=${tokA}` })
    expect(setPw.status).toBe(200)

    // 1. Pre-existing `rta_` agent session MUST be revoked persistently.
    expect(await (await req('/account', {}, { authorization: `Bearer ${prePwAgent}` })).json()).toEqual({ signedIn: false })
    expect((await req('/account/token', {
      method: 'POST',
      body: JSON.stringify({ aud: front }),
    }, { authorization: `Bearer ${prePwAgent}` })).status).toBe(401)

    // 2. Pre-existing pending pairing MUST be rejected for User A (both lookup and approve).
    expect((await req(`/account/agents/pair?code=${pairBefore.code}`, {}, { cookie: `rooftop.session_token=${tokA}` })).status).toBe(404)
    expect((await req('/account/agents/pair/approve', {
      method: 'POST',
      body: JSON.stringify({ code: pairBefore.code }),
    }, { cookie: `rooftop.session_token=${tokA}` })).status).toBe(404)

    // 3. User B is unaffected and can still look up / approve `pairBefore` (zero cross-user DoS).
    expect((await req(`/account/agents/pair?code=${pairBefore.code}`, {}, { cookie: `rooftop.session_token=${tokB}` })).status).toBe(200)

    // 4. A fresh pairing started right after User A's password set works immediately for User A (even same millisecond).
    const pairAfter = await (await req('/account/agents/pair', {
      method: 'POST',
      body: JSON.stringify({ label: 'AfterPwCLI', scopes: ['read'] }),
    })).json() as { code: string; pollToken: string }
    expect((await req(`/account/agents/pair?code=${pairAfter.code}`, {}, { cookie: `rooftop.session_token=${tokA}` })).status).toBe(200)
    expect((await req('/account/agents/pair/approve', {
      method: 'POST',
      body: JSON.stringify({ code: pairAfter.code }),
    }, { cookie: `rooftop.session_token=${tokA}` })).status).toBe(200)
  } finally {
    await srv.stop()
    if (prevAuthMethods === undefined) delete process.env.ROOFTOP_AUTH_METHODS
    else process.env.ROOFTOP_AUTH_METHODS = prevAuthMethods
  }
})

test('admin sameOrigin rejects Sec-Fetch-Site: cross-site and cross-origin/malformed Referer when Origin is absent', () => {
  const url = new URL('https://admin.example.test/api/admin/settings')
  expect(sameOrigin(new Request(url.toString(), { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }), url)).toBe(false)
  expect(sameOrigin(new Request(url.toString(), { method: 'POST', headers: { referer: 'https://evil.example/pwn' } }), url)).toBe(false)
  expect(sameOrigin(new Request(url.toString(), { method: 'POST', headers: { referer: 'not-a-valid-url' } }), url)).toBe(false)
  expect(sameOrigin(new Request(url.toString(), { method: 'POST', headers: { referer: 'https://admin.example.test/admin' } }), url)).toBe(true)
  expect(sameOrigin(new Request(url.toString(), { method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } }), url)).toBe(true)
  // Non-browser API/CLI calls without Origin, Referer, or cross-site fetch metadata remain permitted.
  expect(sameOrigin(new Request(url.toString(), { method: 'POST' }), url)).toBe(true)
})

test('originOf and trustedForwardedProto ignore spoofed X-Forwarded-Proto from untrusted peers and honor ROOFTOP_TRUSTED_PROXIES', () => {
  const prevProxies = process.env.ROOFTOP_TRUSTED_PROXIES
  try {
    delete process.env.ROOFTOP_TRUSTED_PROXIES
    const reqUntrusted = new Request('http://chat.example.test/join', { headers: { 'x-forwarded-proto': 'https' } })
    recordPeerIp(reqUntrusted, '203.0.113.42')
    expect(trustedForwardedProto(reqUntrusted)).toBe('')
    expect(originOf(reqUntrusted)).toBe('http://chat.example.test')

    // Without any recorded peer IP, originOf fails closed and ignores X-Forwarded-Proto.
    const reqNoPeer = new Request('http://chat.example.test/join', { headers: { 'x-forwarded-proto': 'https' } })
    expect(originOf(reqNoPeer)).toBe('http://chat.example.test')

    // Loopback / trusted proxy honors X-Forwarded-Proto.
    const reqTrusted = new Request('http://chat.example.test/join', { headers: { 'x-forwarded-proto': 'https' } })
    recordPeerIp(reqTrusted, '127.0.0.1')
    expect(trustedForwardedProto(reqTrusted)).toBe('https')
    expect(originOf(reqTrusted)).toBe('https://chat.example.test')

    // Explicit ROOFTOP_TRUSTED_PROXIES narrows non-loopback trust strictly to configured proxy IPs.
    process.env.ROOFTOP_TRUSTED_PROXIES = '10.0.0.5, 198.51.100.2'
    expect(isTrustedProxyIp('127.0.0.1')).toBe(true)
    expect(isTrustedProxyIp('10.0.0.5')).toBe(true)
    expect(isTrustedProxyIp('::ffff:198.51.100.2')).toBe(true)
    expect(isTrustedProxyIp('10.0.0.99')).toBe(false)
    expect(isTrustedProxyIp('192.168.1.10')).toBe(false)
  } finally {
    if (prevProxies === undefined) delete process.env.ROOFTOP_TRUSTED_PROXIES
    else process.env.ROOFTOP_TRUSTED_PROXIES = prevProxies
  }
})

test('openKtLog fails closed when explicit keyPath cannot be written (never silently stores private key in SQLite)', () => {
  const dir = tmpDir()
  const db = new Database(join(dir, 'kt.db'))
  try {
    initE2eeTables(db, true)
    // Passing an existing directory as keyPath forces writeFileSync to fail (EISDIR): MUST throw, never fall back to SQLite.
    expect(() => openKtLog({ db, origin: 'https://chat.example.test', keyPath: dir })).toThrow()
    const row = db.query("SELECT val FROM e2ee_kt_meta WHERE key = 'kt_priv_pkcs8_b64'").get()
    expect(row).toBeNull()
  } finally {
    db.close()
  }
})

test('self-host deploy manifests enforce cap_drop ALL, no-new-privileges, and umask 077 for .env', () => {
  const compose = readFileSync(join(import.meta.dir, '../../deploy/docker-compose.yml'), 'utf8')
  const installer = readFileSync(join(import.meta.dir, '../../deploy/install-server.sh'), 'utf8')
  expect(compose).toContain('cap_drop:')
  expect(compose).toContain('- ALL')
  expect(compose).toContain('no-new-privileges:true')
  expect(installer).toContain('cap_drop:')
  expect(installer).toContain('no-new-privileges:true')
  expect(installer).toContain('umask 077')
})


test('feedback-stt rate limiter evicts expired buckets and fails closed without wiping throttled accounts', () => {
  resetFeedbackSttRateForTests()
  const t0 = 1_700_000_000_000
  // Saturate victim bucket
  expect(allowChunk('victim', 2, t0)).toBe(true)
  expect(allowChunk('victim', 2, t0 + 1)).toBe(true)
  expect(allowChunk('victim', 2, t0 + 2)).toBe(false)

  // Flood 5,005 distinct active keys in the same window: must fail closed and NEVER clear victim's quota
  for (let i = 0; i < 5005; i += 1) {
    allowChunk(`attacker-${i}`, 2, t0 + 10)
  }
  expect(allowChunk('victim', 2, t0 + 20)).toBe(false)
  expect(allowChunk('new-after-cap', 2, t0 + 20)).toBe(false)

  // After the 15-minute window expires, stale keys are pruned cleanly and new callers succeed
  expect(allowChunk('fresh-after-expiry', 2, t0 + 16 * 60_000)).toBe(true)
  resetFeedbackSttRateForTests()
})

test('deploy manifests harden Caddy capabilities and document ROOFTOP_ADMIN_KEY & ROOFTOP_TRUSTED_PROXIES', () => {
  const compose = readFileSync(join(import.meta.dir, '../../deploy/docker-compose.yml'), 'utf8')
  const installer = readFileSync(join(import.meta.dir, '../../deploy/install-server.sh'), 'utf8')
  const envExample = readFileSync(join(import.meta.dir, '../../deploy/.env.example'), 'utf8')
  expect(compose).toContain('NET_BIND_SERVICE')
  expect(compose).toContain('ROOFTOP_TRUSTED_PROXIES')
  expect(installer).toContain('NET_BIND_SERVICE')
  expect(installer).toContain('ROOFTOP_TRUSTED_PROXIES')
  expect(envExample).toContain('ROOFTOP_ADMIN_KEY=')
  expect(envExample).toContain('ROOFTOP_TRUSTED_PROXIES=')
})
