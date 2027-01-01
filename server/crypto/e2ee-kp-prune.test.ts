import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { E2EE_MAX_KPS_PER_DEVICE, type E2eeServerOp } from '../../shared/e2ee'
import { openStore } from '../place/store'
import { initE2eeTables, openE2eeStore, pruneKeyPackages } from './e2ee-store'

describe('pruneKeyPackages', () => {
  test('trims excess active device KPs to E2EE_MAX_KPS_PER_DEVICE, caps >30d idle devices to 2, and removes orphans/revoked', () => {
    const db = new Database(':memory:')
    initE2eeTables(db, true)

    const now = 1_800_000_000_000
    const oldTs = now - 45 * 86_400_000

    const insDev = db.query('INSERT INTO e2ee_devices (owner_id, device_id, identity_pub, updated_at) VALUES (?, ?, ?, ?)')
    const insKp = db.query('INSERT INTO e2ee_key_packages (owner_id, device_id, kp_b64, created_at) VALUES (?, ?, ?, ?)')

    // 1. Active device with 20 KPs -> must keep newest E2EE_MAX_KPS_PER_DEVICE (8)
    insDev.run('u-active', 'dev-1', 'pub1', now)
    for (let i = 1; i <= 20; i += 1) insKp.run('u-active', 'dev-1', `kp-active-${i}`, now + i)

    // 2. Idle device (>30d) with 8 KPs -> must keep newest 2 (preserving offline E2EE invites)
    insDev.run('u-idle', 'dev-old', 'pub2', oldTs)
    for (let i = 1; i <= 8; i += 1) insKp.run('u-idle', 'dev-old', `kp-idle-${i}`, oldTs + i)

    // 3. Revoked device with 5 KPs -> all removed
    insDev.run('u-rev', 'dev-rev', 'pub3', now)
    db.query('INSERT INTO e2ee_revoked_devices (owner_id, device_id, revoked_at) VALUES (?, ?, ?)').run('u-rev', 'dev-rev', now)
    for (let i = 1; i <= 5; i += 1) insKp.run('u-rev', 'dev-rev', `kp-rev-${i}`, now + i)

    // 4. Orphan device (not in e2ee_devices) with 4 KPs -> all removed
    for (let i = 1; i <= 4; i += 1) insKp.run('u-ghost', 'dev-ghost', `kp-ghost-${i}`, now + i)

    const deleted = pruneKeyPackages(db, now, false)
    expect(deleted).toBe((20 - E2EE_MAX_KPS_PER_DEVICE) + (8 - 2) + 5 + 4)

    const activeLeft = (db.query('SELECT kp_b64 FROM e2ee_key_packages WHERE owner_id = ? ORDER BY id ASC').all('u-active') as { kp_b64: string }[]).map((r) => r.kp_b64)
    expect(activeLeft.length).toBe(E2EE_MAX_KPS_PER_DEVICE)
    expect(activeLeft[0]).toBe(`kp-active-${20 - E2EE_MAX_KPS_PER_DEVICE + 1}`)
    expect(activeLeft.at(-1)).toBe('kp-active-20')

    const idleLeft = (db.query('SELECT kp_b64 FROM e2ee_key_packages WHERE owner_id = ? ORDER BY id ASC').all('u-idle') as { kp_b64: string }[]).map((r) => r.kp_b64)
    expect(idleLeft).toEqual(['kp-idle-7', 'kp-idle-8'])

    expect((db.query('SELECT COUNT(*) AS n FROM e2ee_key_packages WHERE owner_id IN (?, ?)').get('u-rev', 'u-ghost') as { n: number }).n).toBe(0)
    db.close()
  })

  test('prunes all KPs on plain Place servers while preserving devices, and skips KP storage until an encrypted channel exists', () => {
    const db = new Database(':memory:')
    db.exec('CREATE TABLE channels (id TEXT PRIMARY KEY, encrypted INTEGER NOT NULL DEFAULT 0)')
    db.query('INSERT INTO channels (id, encrypted) VALUES (?, 0)').run('general')
    initE2eeTables(db, false)

    const now = 1_800_000_000_000
    db.query('INSERT INTO e2ee_devices (owner_id, device_id, identity_pub, updated_at) VALUES (?, ?, ?, ?)').run('m1', 'dev-1', 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA=', now)
    for (let i = 0; i < 6; i += 1) {
      db.query('INSERT INTO e2ee_key_packages (owner_id, device_id, kp_b64, created_at) VALUES (?, ?, ?, ?)').run('m1', 'dev-1', `kp-${i}`, now + i)
    }

    // Plain Place (0 encrypted channels, 0 groups) clears wasted KPs but keeps device identity.
    expect(pruneKeyPackages(db, now, false)).toBe(6)
    expect((db.query('SELECT COUNT(*) AS n FROM e2ee_key_packages').get() as { n: number }).n).toBe(0)
    expect((db.query('SELECT COUNT(*) AS n FROM e2ee_devices').get() as { n: number }).n).toBe(1)

    // Runtime gate: publishing on a plain Place returns a satisfied remainingKps count without writing KPs.
    let encryptedExists = false
    const sent: E2eeServerOp[] = []
    const store = openE2eeStore<string>({
      db,
      withVault: false,
      acceptKeyPackages: () => encryptedExists,
      authorizeScope: () => null,
      sendDirect: (_ctx, op) => sent.push(op),
      sendToOwner: () => {},
    })
    const fakePub = Buffer.alloc(32, 7).toString('base64')
    const fakeKp = Buffer.alloc(128, 9).toString('base64')
    store.handle('ws-1', 'm1', { op: 'publish_device', deviceId: 'dev-2', identityPub: fakePub, keyPackages: [fakeKp, fakeKp] })
    expect(sent.at(-1)).toEqual({ op: 'device_published', deviceId: 'dev-2', remainingKps: E2EE_MAX_KPS_PER_DEVICE })
    expect((db.query('SELECT COUNT(*) AS n FROM e2ee_key_packages').get() as { n: number }).n).toBe(0)
    expect((db.query('SELECT COUNT(*) AS n FROM e2ee_devices WHERE device_id = ?').get('dev-2') as { n: number }).n).toBe(1)

    // Once an encrypted channel is created, publishing stores KPs normally and pruneKeyPackages preserves them.
    encryptedExists = true
    db.query('INSERT INTO channels (id, encrypted) VALUES (?, 1)').run('vault')
    store.handle('ws-1', 'm1', { op: 'publish_device', deviceId: 'dev-2', identityPub: fakePub, keyPackages: [fakeKp, fakeKp] })
    expect(sent.at(-1)).toEqual({ op: 'device_published', deviceId: 'dev-2', remainingKps: 2 })
    expect(pruneKeyPackages(db, now, false)).toBe(0)
    expect((db.query('SELECT COUNT(*) AS n FROM e2ee_key_packages WHERE device_id = ?').get('dev-2') as { n: number }).n).toBe(2)
    db.close()
  })

  test('deleteChannel removes channel_reads for channel and child threads, and startup purges pre-existing orphan channel_reads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-reads-prune-'))
    try {
      const s1 = openStore(dir)
      const member = s1.admit('m-alice', 'Alice', 'acc-alice')
      const keepCh = s1.createChannel('keep', 'text', member.id)
      const dropCh = s1.createChannel('drop', 'text', member.id)
      const threadId = 'thread-child-1'
      s1.db.query('INSERT INTO threads (id, parent_channel, parent_message_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(threadId, dropCh.id, 1, 'sub', member.id, Date.now())

      s1.setReadUpTo(member.id, keepCh.id, 10)
      s1.setReadUpTo(member.id, dropCh.id, 20)
      s1.setReadUpTo(member.id, threadId, 5)
      // Inject legacy orphan rows (deleted channel + deleted member) directly as found in prod DBs.
      s1.db.query('INSERT INTO channel_reads (member, channel, up_to) VALUES (?, ?, ?)').run(member.id, 'gone-channel', 99)
      s1.db.query('INSERT INTO channel_reads (member, channel, up_to) VALUES (?, ?, ?)').run('gone-member', keepCh.id, 42)

      s1.deleteChannel(dropCh.id)
      const afterDelete = (s1.db.query('SELECT member, channel FROM channel_reads ORDER BY channel, member').all() as { member: string; channel: string }[])
      expect(afterDelete.some((r) => r.channel === dropCh.id || r.channel === threadId)).toBe(false)
      s1.close()

      // Reopen: startup orphan cleanup removes both gone-channel and gone-member rows while keeping live channel_reads.
      const s2 = openStore(dir)
      const afterReopen = s2.db.query('SELECT member, channel, up_to FROM channel_reads').all()
      expect(afterReopen).toEqual([{ member: member.id, channel: keepCh.id, up_to: 10 }])
      s2.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
