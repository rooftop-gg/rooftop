import { afterAll, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicKeyJwk } from '../../shared/account'
import { EARLY_26_BADGE, EARLY_26_CRATE, EARLY_26_CUTOFF_MS, EARLY_26_VOICE_MS, O4B_BADGE, O4B_CRATE, WEREWOLF_BADGE, WEREWOLF_CRATE } from '../../shared/badges'
import type { HomeServer } from '../../shared/home'
import { PROTOCOL, type ServerMessage } from '../../shared/protocol'
import { openAdmin } from './admin'
import { start } from '../host/start'
import { openUsage } from '../counts/usage'

const folders: string[] = []
const folder = (): string => { const dir = mkdtempSync(join(tmpdir(), 'rooftop-badges-')); folders.push(dir); return dir }
afterAll(() => { for (const dir of folders) rmSync(dir, { recursive: true, force: true }) })

const FRONT = 'new.places.test'
const HUB = 'hub.places.test'
const MIN = 60_000
const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const accountKey = await crypto.subtle.exportKey('jwk', keys.publicKey) as PublicKeyJwk
const b64 = (data: string | ArrayBuffer): string => Buffer.from(data as string).toString('base64url')

async function pass(sub: string, name: string, aud: string, createdAt: number): Promise<string> {
  const payload = { sub, name, aud, cat: createdAt, exp: Math.floor(Date.now() / 1000) + 300 }
  const body = `${b64(JSON.stringify({ alg: 'ES256' }))}.${b64(JSON.stringify(payload))}`
  return `${body}.${b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(body)))}`
}

async function joinHub(port: number, name: string, token: string): Promise<Extract<ServerMessage, { t: 'welcome' }>> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey)
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host: HUB } } as unknown as string[])
  const inbox: ServerMessage[] = []
  let wake = (): void => {}
  ws.addEventListener('message', (ev) => { inbox.push(JSON.parse(String(ev.data)) as ServerMessage); wake() })
  const next = async <T extends ServerMessage['t']>(kind: T): Promise<Extract<ServerMessage, { t: T }>> => {
    const end = Date.now() + 4000
    for (;;) {
      const idx = inbox.findIndex((m) => m.t === kind)
      if (idx >= 0) return inbox.splice(idx, 1)[0] as Extract<ServerMessage, { t: T }>
      const refused = inbox.find((m) => m.t === 'refused')
      if (refused) throw new Error(`${name} refused: ${JSON.stringify(refused)}`)
      if (Date.now() > end) throw new Error(`${name}: timed out waiting for ${kind}`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 25) })
    }
  }
  try {
    const challenge = await next('challenge')
    const signed = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(challenge.nonce))
    ws.send(JSON.stringify({
      t: 'hello',
      protocol: PROTOCOL,
      key: { kty: 'EC', crv: 'P-256', x: x!, y: y! },
      signature: b64(signed),
      name,
      account: token,
    }))
    return await next('welcome')
  } finally {
    ws.close()
  }
}

async function connectHome(port: number, token: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/home`, { headers: { host: FRONT } } as unknown as string[])
  const inbox: HomeServer[] = []
  let wake = (): void => {}
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true })
    ws.addEventListener('error', () => reject(new Error('home ws failed')), { once: true })
  })
  ws.addEventListener('message', (ev) => { inbox.push(JSON.parse(String(ev.data)) as HomeServer); wake() })
  const next = async <T extends HomeServer['t']>(kind: T): Promise<Extract<HomeServer, { t: T }>> => {
    const end = Date.now() + 4000
    for (;;) {
      const idx = inbox.findIndex((m) => m.t === kind)
      if (idx >= 0) return inbox.splice(idx, 1)[0] as Extract<HomeServer, { t: T }>
      if (Date.now() > end) throw new Error(`home: timed out waiting for ${kind}`)
      await new Promise<void>((resolve) => { wake = resolve; setTimeout(resolve, 25) })
    }
  }
  ws.send(JSON.stringify({ t: 'hello', pass: token }))
  const welcome = await next('welcome')
  return { ws, welcome, next, send: (msg: unknown) => ws.send(JSON.stringify(msg)) }
}

test('admin lootboxes grant only to known profiles, open atomically, toggle equip, migrate legacy badges, and clear on delete/forget', () => {
  const dir = folder()
  const dbPath = join(dir, 'admin.db')
  let inspectedDuringDelete = false
  let ref: ReturnType<typeof openAdmin> | null = null
  const hooks = {
    accountKey,
    address: FRONT,
    listAccounts: () => [],
    nameOf: (acc: string) => acc,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
    deleteAccount: (acc: string) => { inspectedDuringDelete = !!ref?.hasBadge(acc, EARLY_26_BADGE) },
  }
  const admin = openAdmin(dbPath, hooks)
  ref = admin
  try {
    const ts = Date.UTC(2026, 11, 18, 20, 0, 0)
    admin.recordProfile('acc-a', { email: 'a@example.com', createdAt: ts })
    admin.recordProfile('acc-b', { email: 'b@example.com', createdAt: ts })
    // Unknown / load-test IDs without an account_profiles row are ignored.
    expect(admin.grantLoot(EARLY_26_CRATE, 'badge', EARLY_26_BADGE, ['acc-a', 'sim-host-01'], ts)).toEqual(['acc-a'])
    expect(admin.grantLoot(EARLY_26_CRATE, 'badge', EARLY_26_BADGE, ['acc-a'], ts)).toEqual([])
    // Unopened crate must NOT show the badge on profile yet!
    expect(admin.hasBadge('acc-a', EARLY_26_BADGE)).toBe(false)
    const invBefore = admin.inventoryOf('acc-a', 10 * MIN)
    expect(invBefore.crates.length).toBe(1)
    expect(invBefore.crates[0]!.openedAt).toBeUndefined()
    expect(invBefore.badges).toEqual([])
    // Opening the crate grants & equips the badge atomically; second open fails cleanly.
    const crateId = invBefore.crates[0]!.id
    expect(admin.openLoot('acc-b', crateId, ts + 1000)).toBeNull()
    const opened = admin.openLoot('acc-a', crateId, ts + 2000)
    expect(opened?.crate.openedAt).toBe(ts + 2000)
    expect(opened?.badge).toEqual({ id: EARLY_26_BADGE, earnedAt: ts + 2000, equipped: true })
    expect(admin.openLoot('acc-a', crateId, ts + 3000)).toBeNull()
    expect(admin.hasBadge('acc-a', EARLY_26_BADGE)).toBe(true)
    // Unequipping hides badge from member rows while preserving ownership in inventory.
    expect(admin.setBadgeEquipped('acc-a', EARLY_26_BADGE, false)).toEqual({ id: EARLY_26_BADGE, earnedAt: ts + 2000, equipped: false })
    expect(admin.hasBadge('acc-a', EARLY_26_BADGE)).toBe(false)
    expect(admin.inventoryOf('acc-a').badges).toEqual([{ id: EARLY_26_BADGE, earnedAt: ts + 2000, equipped: false }])
    expect(admin.setBadgeEquipped('acc-a', EARLY_26_BADGE, true)?.equipped).toBe(true)
    expect(admin.hasBadge('acc-a', EARLY_26_BADGE)).toBe(true)
    // forgetAccount & deleteAccount remove both badges and loot rows.
    admin.grantBadges(EARLY_26_BADGE, ['acc-b'], ts)
    admin.forgetAccount('acc-a')
    expect(admin.hasBadge('acc-a', EARLY_26_BADGE)).toBe(false)
    expect(admin.inventoryOf('acc-a').crates).toEqual([])
    admin.deleteAccount('acc-owner', 'acc-b', 'test')
    expect(inspectedDuringDelete).toBe(true)
    expect(admin.hasBadge('acc-b', EARLY_26_BADGE)).toBe(false)
    // Re-add one account with an opened badge and verify persistence across reopen.
    admin.recordProfile('acc-c', { email: 'c@example.com', createdAt: ts })
    admin.grantLoot(EARLY_26_CRATE, 'badge', EARLY_26_BADGE, ['acc-c'], ts)
    const cCrate = admin.inventoryOf('acc-c').crates[0]!.id
    admin.openLoot('acc-c', cCrate, ts + 5000)
  } finally {
    admin.close()
  }
  const reopened = openAdmin(dbPath, hooks)
  try {
    expect(reopened.hasBadge('acc-c', EARLY_26_BADGE)).toBe(true)
    expect(reopened.hasBadge('acc-b', EARLY_26_BADGE)).toBe(false)
    expect(reopened.inventoryOf('acc-c').crates[0]?.openedAt).toBeDefined()
  } finally {
    reopened.close()
  }

  // Verify one-time legacy migration converts pre-lootbox direct early26 grants into unopened crates.
  const migDir = folder()
  const migDbPath = join(migDir, 'admin.db')
  const raw = new Database(migDbPath, { create: true })
  raw.exec(`
    CREATE TABLE account_profiles (account TEXT PRIMARY KEY, email TEXT, canonical_email TEXT, created_at INTEGER NOT NULL DEFAULT 0, location TEXT, os TEXT, updated INTEGER NOT NULL);
    CREATE TABLE account_badges (account TEXT NOT NULL, badge TEXT NOT NULL, earned_at INTEGER NOT NULL, PRIMARY KEY (account, badge));
  `)
  raw.query('INSERT INTO account_profiles (account, updated) VALUES (?, ?)').run('acc-legacy', 1000)
  raw.query('INSERT INTO account_badges (account, badge, earned_at) VALUES (?, ?, ?)').run('acc-legacy', EARLY_26_BADGE, 123456)
  raw.query('INSERT INTO account_badges (account, badge, earned_at) VALUES (?, ?, ?)').run('acc-legacy', O4B_BADGE, 234567)
  raw.query('INSERT INTO account_badges (account, badge, earned_at) VALUES (?, ?, ?)').run('acc-legacy', WEREWOLF_BADGE, 345678)
  raw.close()
  const migrated = openAdmin(migDbPath, hooks)
  try {
    expect(migrated.hasBadge('acc-legacy', EARLY_26_BADGE)).toBe(false)
    expect(migrated.hasBadge('acc-legacy', O4B_BADGE)).toBe(false)
    expect(migrated.hasBadge('acc-legacy', WEREWOLF_BADGE)).toBe(false)
    expect(migrated.hasUnopenedLoot('acc-legacy', O4B_BADGE)).toBe(true)
    expect(migrated.hasUnopenedLoot('acc-legacy', WEREWOLF_BADGE)).toBe(true)
    const inv = migrated.inventoryOf('acc-legacy')
    expect(inv.crates.map((c) => c.kind)).toEqual([EARLY_26_CRATE, O4B_CRATE, WEREWOLF_CRATE])
    expect(inv.crates.every((c) => c.openedAt === undefined)).toBe(true)
    expect(inv.badges).toEqual([])
    // ensureLoot works for verified accounts without an account_profiles row and is idempotent
    expect(migrated.ensureLoot('acc-fresh', O4B_CRATE, 'badge', O4B_BADGE, 999)).toBe(true)
    expect(migrated.ensureLoot('acc-fresh', O4B_CRATE, 'badge', O4B_BADGE, 999)).toBe(false)
    expect(migrated.hasUnopenedLoot('acc-fresh', O4B_BADGE)).toBe(true)
    const freshCrate = migrated.inventoryOf('acc-fresh').crates[0]!
    expect(migrated.openLoot('acc-fresh', freshCrate.id, 1000)?.badge).toEqual({ id: O4B_BADGE, earnedAt: 1000, equipped: true })
    expect(migrated.hasUnopenedLoot('acc-fresh', O4B_BADGE)).toBe(false)
    expect(migrated.ensureLoot('acc-fresh', O4B_CRATE, 'badge', O4B_BADGE, 2000)).toBe(false)
  } finally {
    migrated.close()
  }
})

test('usage backfill drops an unopened lootbox, opening it unlocks early26 live on hub, and persists after usage purge', async () => {
  const dir = folder()
  const t0 = Date.UTC(2026, 11, 18, 20, 0, 0)
  const usage = openUsage(join(dir, 'places'), t0)
  try {
    usage.enter('acc-ayk', 'place:hub/lobby', t0)
    usage.enter('acc-heri', 'place:hub/lobby', t0)
    expect(usage.hasTogetherRoom()).toBe(true)
    expect(usage.togetherEligible(EARLY_26_CUTOFF_MS, EARLY_26_VOICE_MS, t0 + 9 * MIN)).toEqual([])
    expect(usage.togetherEligible(EARLY_26_CUTOFF_MS, EARLY_26_VOICE_MS, t0 + 10 * MIN)).toEqual(['acc-ayk', 'acc-heri'])
    usage.leave('acc-ayk', 'place:hub/lobby', t0 + 10 * MIN)
    usage.enter('acc-alexis', 'place:hub/lobby', t0 + 11 * MIN)
    usage.leave('acc-alexis', 'place:hub/lobby', t0 + 20 * MIN)
    usage.leave('acc-heri', 'place:hub/lobby', t0 + 20 * MIN)
    expect(usage.togetherMsFor('acc-alexis', EARLY_26_CUTOFF_MS)).toBe(9 * MIN)
    expect(usage.hasTogetherRoom()).toBe(false)
    // Post-cutoff 30 min call must not qualify.
    usage.enter('acc-2027', 'place:hub/lobby', EARLY_26_CUTOFF_MS)
    usage.enter('acc-2027b', 'place:hub/lobby', EARLY_26_CUTOFF_MS)
    usage.leave('acc-2027', 'place:hub/lobby', EARLY_26_CUTOFF_MS + 30 * MIN)
    usage.leave('acc-2027b', 'place:hub/lobby', EARLY_26_CUTOFF_MS + 30 * MIN)
  } finally {
    usage.close()
  }
  const admin = openAdmin(join(dir, 'admin.db'), {
    accountKey,
    address: FRONT,
    listAccounts: () => [],
    nameOf: (acc) => acc,
    isBarred: () => false,
    barAccount: () => {},
    liftAccount: () => {},
  })
  for (const [id, name] of [['acc-ayk', 'Ayk'], ['acc-heri', 'Heri'], ['acc-alexis', 'Alexis'], ['acc-2027', 'New27']] as const) {
    admin.recordProfile(id, { email: `${name.toLowerCase()}@example.com`, createdAt: t0 })
  }
  admin.close()

  const srv1 = start({ port: 0, data: dir, media: false, quiet: true, open: true, accountKey, places: 'places.test', main: 'hub' })
  try {
    // Before opening the lootbox, Ayk has an unopened crate in Home inventory and NO badge on Hub yet.
    const aykHome = await connectHome(srv1.port, await pass('acc-ayk', 'Ayk', FRONT, t0))
    const alexisHome = await connectHome(srv1.port, await pass('acc-alexis', 'Alexis', FRONT, t0))
    try {
      expect(aykHome.welcome.inventory?.crates.length).toBe(1)
      expect(aykHome.welcome.inventory?.crates[0]?.openedAt).toBeUndefined()
      expect(aykHome.welcome.inventory?.badges).toEqual([])
      expect(alexisHome.welcome.inventory?.crates).toEqual([])
      expect(alexisHome.welcome.inventory?.early26VoiceMs).toBe(9 * MIN)

      await joinHub(srv1.port, 'Ayk', await pass('acc-ayk', 'Ayk', HUB, t0))
      await joinHub(srv1.port, 'Alexis', await pass('acc-alexis', 'Alexis', HUB, t0))
      const hubBefore = await joinHub(srv1.port, 'New27', await pass('acc-2027', 'New27', HUB, EARLY_26_CUTOFF_MS))
      expect(hubBefore.members.find((m) => m.name === 'Ayk')?.early26).toBeUndefined()

      // Crack open Ayk's lootbox via Home WS!
      aykHome.send({ t: 'loot_open', id: aykHome.welcome.inventory!.crates[0]!.id })
      const openedMsg = await aykHome.next('loot_opened')
      expect(openedMsg.crate.openedAt).toBeGreaterThan(0)
      expect(openedMsg.inventory.badges.map((b) => b.id)).toEqual([EARLY_26_BADGE])

      // Badge is now live on Hub!
      const hubAfter = await joinHub(srv1.port, 'New27', await pass('acc-2027', 'New27', HUB, EARLY_26_CUTOFF_MS))
      expect(hubAfter.members.find((m) => m.name === 'Ayk')?.early26).toBe(true)
      expect(hubAfter.members.find((m) => m.name === 'Alexis')?.early26).toBeUndefined()
      expect(hubAfter.members.find((m) => m.name === 'New27')?.early26).toBeUndefined()

      // Unequipping hides it live; re-equipping shows it again.
      aykHome.send({ t: 'badge_equip', badge: EARLY_26_BADGE, equipped: false })
      const invHidden = await aykHome.next('inventory')
      expect(invHidden.inventory.badges[0]?.equipped).toBe(false)
      const hubHidden = await joinHub(srv1.port, 'New27', await pass('acc-2027', 'New27', HUB, EARLY_26_CUTOFF_MS))
      expect(hubHidden.members.find((m) => m.name === 'Ayk')?.early26).toBeUndefined()

      aykHome.send({ t: 'badge_equip', badge: EARLY_26_BADGE, equipped: true })
      await aykHome.next('inventory')
    } finally {
      aykHome.ws.close()
      alexisHome.ws.close()
    }
  } finally {
    await srv1.stop()
  }

  // Wipe usage.db together history (simulating 120-day retention purge) and verify opened badge persists.
  const udb = new Database(join(dir, 'places', 'usage.db'))
  udb.exec('DELETE FROM together')
  udb.close()

  const srv2 = start({ port: 0, data: dir, media: false, quiet: true, open: true, accountKey, places: 'places.test', main: 'hub' })
  try {
    const welcome = await joinHub(srv2.port, 'Ayk', await pass('acc-ayk', 'Ayk', HUB, t0))
    expect(welcome.members.find((m) => m.name === 'Ayk')?.early26).toBe(true)
  } finally {
    await srv2.stop()
  }
})
