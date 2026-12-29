import { afterAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { PasskeyProof } from '../../shared/protocol'
import { start } from '../host/start'
import { openStore } from './store'
import { folder, folders, person, welcomeOf } from '../tests/e2e/kit'

afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true })
})

test('idempotent place migration retires legacy unlinked guests, preserves history & owner, and keeps memberCount == activeMembers', async () => {
  const dir = folder()
  const seed = openStore(dir, { hub: true })
  const general = seed.channels().find((c) => c.kind === 'text')!
  // 1. Active linked member
  seed.admit('m-linked', 'Alice', 'acc-alice')
  // 2. Active banned linked member
  seed.admit('m-banned', 'Troll', 'acc-troll')
  seed.setBanned('m-banned', true, 'm-owner')
  // 3. Legacy unlinked silent guest (iPhone anonymous open)
  seed.admit('m-guest-silent', 'iPhone')
  // 4. Legacy unlinked guest who posted a message
  seed.admit('m-guest-msg', 'iPhone')
  const msg = seed.write(general.id, 'm-guest-msg', 'hello from legacy guest')
  // 5. Legacy unlinked guest with a place-local passkey
  seed.admit('m-guest-pk', 'LegacyPasskey')
  seed.addPasskey({ id: 'pk-legacy', key: '{"kty":"EC","crv":"P-256","x":"1","y":"2"}', counter: 1 }, 'm-guest-pk', 'Old iPhone')
  // 6. Legacy unlinked self-hosted owner (`admin = 1`, `account = NULL`)
  seed.admit('m-owner', 'SelfHostOwner')
  seed.makeAdmin('m-owner')
  // 7. Legacy ModBot row
  seed.admit('bot:mod', 'ModBot')
  seed.close()

  // Reopen twice to verify idempotence.
  for (let passIdx = 0; passIdx < 2; passIdx++) {
    const reopened = openStore(dir, { hub: true })
    expect(reopened.member('m-guest-silent')?.left).toBe(true)
    expect(reopened.member('m-guest-msg')?.left).toBe(true)
    expect(reopened.member('m-guest-pk')?.left).toBe(true)
    expect(reopened.member('m-owner')?.left).toBe(false)
    expect(reopened.member('m-linked')?.left).toBe(false)
    expect(reopened.member('m-banned')?.banned).toBe(true)

    // Historical message keeps its author name intact.
    const hist = reopened.history(general.id, 20)
    const found = hist.messages.find((m) => m.id === msg.id)
    expect(found).toBeDefined()
    expect(found?.name).toBe('iPhone')

    // Canonical counts: Alice + SelfHostOwner = 2 (banned, left guests, and bot:mod excluded).
    expect(reopened.memberCount()).toBe(2)
    expect(reopened.activeMembers().map((m) => m.id).sort()).toEqual(['m-linked', 'm-owner'])
    expect(reopened.bannedMembers().map((m) => m.id)).toEqual(['m-banned'])
    reopened.close()
  }
})

test('cross-surface SSOT: /api/info, welcome.members, hosted index card, and HQ overview agree with zero unlinked guests and banned hidden from regular members', async () => {
  const dir = folder()
  const mails: { to: string; subject: string; text: string }[] = []
  const prevOwners = process.env.ROOFTOP_OWNER_ACCOUNTS
  const proxySecret = 'member-ssot-test-proxy'
  const srv1 = start({
    port: 0,
    data: dir,
    quiet: true,
    places: 'places.test',
    main: 'hub',
    mail: async (to, subject, text) => { mails.push({ to, subject, text }) },
    accountService: { checkMx: async () => true, proxySecret },
  })
  const base = `http://localhost:${srv1.port}`
  const frontHeaders = { host: 'new.places.test', origin: 'https://places.test' }

  let ipSeq = 1
  const signup = async (email: string, name?: string) => {
    const ipHeaders = {
      ...frontHeaders,
      'content-type': 'application/json',
      'x-rooftop-proxy-secret': proxySecret,
      'x-rooftop-client-ip': `198.51.100.${ipSeq++}`,
    }
    const reqRes = await fetch(`${base}/account/auth/email-otp/send-verification-otp`, {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify({ email }),
    })
    expect(reqRes.status).toBe(200)
    const code = /^(\d{6}) /.exec(mails[mails.length - 1]!.subject)![1]!
    const verRes = await fetch(`${base}/account/auth/sign-in/email-otp`, {
      method: 'POST',
      headers: ipHeaders,
      body: JSON.stringify({ email, otp: code }),
    })
    expect(verRes.status).toBe(200)
    const loginBody = await verRes.json() as { token: string }
    const cookie = `rooftop.session_token=${loginBody.token}`
    if (name) {
      const nameRes = await fetch(`${base}/account`, {
        method: 'POST',
        headers: { ...frontHeaders, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      expect(nameRes.status).toBe(200)
    }
    const meRes = await fetch(`${base}/account`, { headers: { ...frontHeaders, cookie } })
    const me = await meRes.json() as { player: string; name: string | null }
    const tokenFor = async (port: number, aud: string) => {
      const tr = await fetch(`http://localhost:${port}/account/token`, {
        method: 'POST',
        headers: { ...frontHeaders, cookie, 'content-type': 'application/json' },
        body: JSON.stringify({ aud }),
      })
      expect(tr.status).toBe(200)
      return ((await tr.json()) as { token: string }).token
    }
    return { id: me.player, name: me.name, cookie, tokenFor }
  }

  let srv2: ReturnType<typeof start> | null = null
  try {
    const ayk = await signup('ayk@example.com', 'Ayk')
    const alice = await signup('alice@example.com', 'Alice')
    const troll = await signup('troll@example.com', 'Troll')
    const silentNamed = await signup('silent@example.com', 'SilentNamed')
    await signup('pending@example.com') // no handle chosen -> pending signup

    // Join Hub with Ayk (owner), Alice, and Troll, then ban Troll on Hub.
    const aykHub = await person(srv1.port, 'Ayk', { host: 'hub.places.test', account: await ayk.tokenFor(srv1.port, 'hub.places.test') })
    await welcomeOf(aykHub)
    const aliceHub = await person(srv1.port, 'Alice', { host: 'hub.places.test', account: await alice.tokenFor(srv1.port, 'hub.places.test') })
    await aliceHub.next('welcome')
    const trollHub = await person(srv1.port, 'Troll', { host: 'hub.places.test', account: await troll.tokenFor(srv1.port, 'hub.places.test') })
    const trollW = await welcomeOf(trollHub)
    aykHub.send({ t: 'moderate', op: 'ban', member: trollW.id })
    await aykHub.next('member', (m) => m.member.id === trollW.id && m.member.banned === true)

    // Create a second hosted place (`side-room`) owned by Ayk so we can inject a legacy guest on disk while closed.
    const makePlace = await fetch(`${base}/api/places`, {
      method: 'POST',
      headers: { ...frontHeaders, 'content-type': 'application/json', authorization: `Bearer ${await ayk.tokenFor(srv1.port, 'new.places.test')}` },
      body: JSON.stringify({ name: 'Side Room', access: 'public' }),
    })
    expect(makePlace.status).toBe(200)
    const aykSide = await person(srv1.port, 'Ayk', { host: 'side-room.places.test', account: await ayk.tokenFor(srv1.port, 'side-room.places.test') })
    await aykSide.next('welcome')
    aykSide.socket.close()
    aykHub.socket.close()
    aliceHub.socket.close()
    trollHub.socket.close()
    await srv1.stop()

    // Inject legacy unlinked guests directly into Hub & closed Side Room SQLite + stale index.db card count
    // AND inject an orphaned zombie row in home.db absent from accounts.db.
    const now = Date.now()
    const hubDb = new Database(join(dir, 'places', 'hub', 'rooftop.db'))
    hubDb.query('INSERT INTO members (id, name, joined) VALUES (?, ?, ?)').run('legacy-iphone-1', 'iPhone', now - 1000)
    hubDb.query('INSERT INTO members (id, name, joined) VALUES (?, ?, ?)').run('legacy-iphone-2', 'iPhone', now - 500)
    hubDb.close()

    const sideDb = new Database(join(dir, 'places', 'side-room', 'rooftop.db'))
    sideDb.query('INSERT INTO members (id, name, joined) VALUES (?, ?, ?)').run('legacy-side-guest', 'AnonGuest', now - 1000)
    sideDb.close()

    const idxDb = new Database(join(dir, 'places', 'index.db'))
    const sideCardRow = idxDb.query("SELECT card FROM spaces WHERE folder = 'side-room'").get() as { card: string }
    const staleCard = JSON.parse(sideCardRow.card) as { members: number }
    staleCard.members = 99
    idxDb.query("UPDATE spaces SET card = ?, open_since = NULL WHERE folder = 'side-room'").run(JSON.stringify(staleCard))
    idxDb.query("DELETE FROM meta WHERE key = 'cards_members_v2'").run()
    idxDb.close()

    const homeDb = new Database(join(dir, 'home', 'home.db'))
    homeDb.query("INSERT INTO people (account, name, name_key, seen, dm_privacy) VALUES ('r-zombie-orphan', 'GhostUser', 'ghostuser', ?, 'everyone')").run(now - 5000)
    homeDb.close()

    // Restart server cleanly with Ayk configured as platform owner.
    process.env.ROOFTOP_OWNER_ACCOUNTS = ayk.id
    srv2 = start({
      port: 0,
      data: dir,
      quiet: true,
      places: 'places.test',
      main: 'hub',
      mail: async (to, subject, text) => { mails.push({ to, subject, text }) },
      accountService: { checkMx: async () => true, proxySecret },
    })
    const base2 = `http://localhost:${srv2.port}`

    // 1. Hub /api/info reports exact active identified non-banned count = 2 (Ayk + Alice; 2 legacy iPhone guests retired, Troll banned).
    const hubInfo = await (await fetch(`${base2}/api/info`, { headers: { host: 'hub.places.test' } })).json() as { members: number }
    expect(hubInfo.members).toBe(2)

    // 2. Regular member (Alice) receives ONLY active non-banned members (welcome.members.length === info.members === 2), zero guests, zero banned.
    const alice2 = await person(srv2.port, 'Alice', { host: 'hub.places.test', account: await alice.tokenFor(srv2.port, 'hub.places.test') })
    const aliceW2 = await alice2.next('welcome')
    expect(aliceW2.info.members).toBe(2)
    expect(aliceW2.members.length).toBe(2)
    expect(aliceW2.members.some((m) => m.banned)).toBe(false)
    expect(aliceW2.members.every((m) => m.player)).toBe(true)

    // 3. Moderator/Owner (Ayk) receives active members PLUS banned Troll so the Bans UI keeps working, still zero guests.
    const ayk2 = await person(srv2.port, 'Ayk', { host: 'hub.places.test', account: await ayk.tokenFor(srv2.port, 'hub.places.test') })
    const aykW2 = await ayk2.next('welcome')
    expect(aykW2.info.members).toBe(2)
    expect(aykW2.members.filter((m) => !m.banned).length).toBe(2)
    expect(aykW2.members.filter((m) => m.banned).map((m) => m.id)).toEqual([trollW.id])
    expect(aykW2.members.every((m) => m.player)).toBe(true)

    // 4. HQ /api/admin/overview reports exact SSOT numbers:
    //    - totalUsers = 4 named accounts (Ayk, Alice, Troll, SilentNamed — excludes pending unnamed signup AND purged zombie orphan)
    //    - pendingSignups = 1
    //    - places['hub'].memberCount = 2, places['side-room'].memberCount = 1 (stale 99 + legacy guest cleaned!)
    const adminToken = await ayk.tokenFor(srv2.port, 'new.places.test')
    const sessRes = await fetch(`${base2}/api/admin/session`, {
      method: 'POST',
      headers: { ...frontHeaders, 'content-type': 'application/json', cookie: ayk.cookie },
      body: JSON.stringify({ pass: adminToken }),
    })
    expect(sessRes.status).toBe(200)
    const adminCookie = (sessRes.headers.get('set-cookie') ?? '').split(';')[0]!
    const ovRes = await fetch(`${base2}/api/admin/overview`, {
      headers: { host: 'new.places.test', cookie: adminCookie },
    })
    expect(ovRes.status).toBe(200)
    const ov = await ovRes.json() as { stats: { totalUsers: number; pendingSignups: number }; places: { slug: string; memberCount: number }[] }
    expect(ov.stats.totalUsers).toBe(4)
    expect(ov.stats.pendingSignups).toBe(1)
    expect(ov.places.find((p) => p.slug === 'hub')?.memberCount).toBe(2)
    expect(ov.places.find((p) => p.slug === 'side-room')?.memberCount).toBe(1)

    // 5. SilentNamed appears in HQ users list even without ever opening Home, and zombie orphan was purged from home.db.
    const usersRes = await fetch(`${base2}/api/admin/users?q=SilentNamed`, {
      headers: { host: 'new.places.test', cookie: adminCookie },
    })
    expect(usersRes.status).toBe(200)
    const usersData = await usersRes.json() as { users: { account: string; name: string }[] }
    expect(usersData.users.map((u) => u.account)).toContain(silentNamed.id)

    const homeCheck = new Database(join(dir, 'home', 'home.db'), { readonly: true })
    const homeAccounts = (homeCheck.query("SELECT account FROM people WHERE account NOT IN ('bot:mod', 'sys-rooftop-support')").all() as { account: string }[]).map((r) => r.account)
    homeCheck.close()
    expect(homeAccounts).not.toContain('r-zombie-orphan')

    // 6. Unauthenticated guest attempt is refused at the door with 'identity'.
    const unauthAttempt = await person(srv2.port, 'iPhone', { host: 'hub.places.test', asGuest: true })
    expect((await unauthAttempt.next('refused')).reason).toBe('identity')

    alice2.socket.close()
    ayk2.socket.close()
    unauthAttempt.socket.close()
  } finally {
    if (prevOwners === undefined) delete process.env.ROOFTOP_OWNER_ACCOUNTS
    else process.env.ROOFTOP_OWNER_ACCOUNTS = prevOwners
    if (srv2) await srv2.stop()
    else await srv1.stop().catch(() => {})
  }
})

test('legacy place-local passkey on an unlinked guest row is refused at the door with identity', async () => {
  const dir = folder()
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const credId = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')
  const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')

  const seed = openStore(dir)
  seed.admit('legacy-pk-guest', 'AykAuPaicCitron')
  seed.addPasskey({ id: credId, key: spki, counter: 1 }, 'legacy-pk-guest', 'Legacy iPhone')
  seed.close()

  const srv = start({ port: 0, data: dir, quiet: true })
  try {
    const prove = (challenge: string): PasskeyProof => {
      const rpHash = createHash('sha256').update('localhost').digest()
      const authData = Buffer.alloc(37)
      rpHash.copy(authData)
      authData[32] = 0x05
      authData.writeUInt32BE(2, 33)
      const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: 'http://localhost:4300', crossOrigin: false }))
      const sig = createSign('SHA256').update(Buffer.concat([authData, createHash('sha256').update(client).digest()])).sign(privateKey)
      return { id: credId, data: authData.toString('base64url'), client: client.toString('base64url'), signature: sig.toString('base64url') }
    }
    const attempt = await person(srv.port, '', { passkey: prove })
    expect((await attempt.next('refused')).reason).toBe('identity')
    attempt.socket.close()
    expect(srv.store.member('legacy-pk-guest')?.left).toBe(true)
    expect(srv.store.memberCount()).toBe(0)
  } finally {
    await srv.stop()
  }
})
