import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { E2EE_MAX_KPS_PER_DEVICE } from '../../shared/e2ee'
import { initE2eeTables, pruneKeyPackages } from './e2ee-store'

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
})
