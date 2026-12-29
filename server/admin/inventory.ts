import { randomBytes } from 'node:crypto'
import type { InventorySnapshot, LootCrate, LootRewardType, OwnedBadge } from '../../shared/badges'
import type { Office } from './types'

/** Crates and badges: what someone was given, opened and wears. */
export const openInventory = (office: Office) => {
  const { db, badgeSet, ownedBadgeSet, lootKeySet } = office

  function hasBadge(account: string, badge: string): boolean {
    return !!account && !!badge && badgeSet.has(`${account}\0${badge}`)
  }

  function hasOwnedBadge(account: string, badge: string): boolean {
    return !!account && !!badge && ownedBadgeSet.has(`${account}\0${badge}`)
  }

  function hasUnopenedLoot(account: string, rewardId: string): boolean {
    if (!account || !rewardId) return false
    return Boolean(db.query('SELECT 1 FROM account_loot WHERE account = ? AND reward_id = ? AND opened_at IS NULL LIMIT 1').get(account, rewardId))
  }

  /** Idempotently drop an unopened lootbox crate for an already-verified account that does not hold the crate or reward. */
  function ensureLoot(
    account: string,
    kind: string,
    rewardType: LootRewardType,
    rewardId: string,
    grantedAt = Date.now(),
  ): boolean {
    if (!account || !kind || !rewardId) return false
    const key = `${account}\0${kind}\0${rewardId}`
    if (lootKeySet.has(key)) return false
    if (rewardType === 'badge' && ownedBadgeSet.has(`${account}\0${rewardId}`)) return false
    const at = Math.floor(Number.isFinite(grantedAt) ? grantedAt : Date.now())
    const id = `crate_${randomBytes(8).toString('hex')}`
    const res = db.query(
      'INSERT OR IGNORE INTO account_loot (id, account, kind, reward_type, reward_id, granted_at, opened_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
    ).run(id, account, kind, rewardType, rewardId, at)
    lootKeySet.add(key)
    return res.changes === 1
  }

  /** Permanently grant `badge` directly to verified accounts present in `account_profiles`. Returns newly granted IDs. */
  function grantBadges(badge: string, accounts: Iterable<string>, earnedAt = Date.now()): string[] {
    if (!badge) return []
    const insert = db.query(
      `INSERT OR IGNORE INTO account_badges (account, badge, earned_at, equipped)
       SELECT ?, ?, ?, 1 WHERE EXISTS (SELECT 1 FROM account_profiles WHERE account = ?)`,
    )
    const at = Math.floor(Number.isFinite(earnedAt) ? earnedAt : Date.now())
    const granted: string[] = []
    db.transaction(() => {
      for (const account of accounts) {
        if (!account || ownedBadgeSet.has(`${account}\0${badge}`)) continue
        if (insert.run(account, badge, at, account).changes === 1) granted.push(account)
      }
    })()
    for (const account of granted) {
      ownedBadgeSet.add(`${account}\0${badge}`)
      badgeSet.add(`${account}\0${badge}`)
    }
    return granted
  }

  /** Idempotently drop an unopened lootbox crate for verified accounts that do not already hold the crate or reward. */
  function grantLoot(
    kind: string,
    rewardType: LootRewardType,
    rewardId: string,
    accounts: Iterable<string>,
    grantedAt = Date.now(),
  ): string[] {
    if (!kind || !rewardId) return []
    const insert = db.query(
      `INSERT OR IGNORE INTO account_loot (id, account, kind, reward_type, reward_id, granted_at, opened_at)
       SELECT ?, ?, ?, ?, ?, ?, NULL WHERE EXISTS (SELECT 1 FROM account_profiles WHERE account = ?)`,
    )
    const at = Math.floor(Number.isFinite(grantedAt) ? grantedAt : Date.now())
    const granted: string[] = []
    db.transaction(() => {
      for (const account of accounts) {
        if (!account) continue
        if (lootKeySet.has(`${account}\0${kind}\0${rewardId}`)) continue
        if (rewardType === 'badge' && ownedBadgeSet.has(`${account}\0${rewardId}`)) continue
        const id = `crate_${randomBytes(8).toString('hex')}`
        if (insert.run(id, account, kind, rewardType, rewardId, at, account).changes === 1) granted.push(account)
      }
    })()
    for (const account of granted) lootKeySet.add(`${account}\0${kind}\0${rewardId}`)
    return granted
  }

  /** Atomically open an unopened lootbox owned by `account`, unlocking & equipping its reward. */
  function openLoot(account: string, lootId: string, now = Date.now()): { crate: LootCrate; badge?: OwnedBadge } | null {
    if (!account || !lootId) return null
    const row = db.query(
      'SELECT id, account, kind, reward_type, reward_id, granted_at, opened_at FROM account_loot WHERE id = ? AND account = ?',
    ).get(lootId, account) as { id: string; account: string; kind: string; reward_type: string; reward_id: string; granted_at: number; opened_at: number | null } | null
    if (!row || row.opened_at !== null) return null
    const at = Math.floor(Number.isFinite(now) ? now : Date.now())
    let badge: OwnedBadge | undefined
    const opened = db.transaction(() => {
      const upd = db.query('UPDATE account_loot SET opened_at = ? WHERE id = ? AND account = ? AND opened_at IS NULL').run(at, lootId, account)
      if (upd.changes !== 1) return false
      if (row.reward_type === 'badge') {
        db.query('INSERT OR IGNORE INTO account_badges (account, badge, earned_at, equipped) VALUES (?, ?, ?, 1)').run(account, row.reward_id, at)
        const b = db.query('SELECT badge, earned_at, equipped FROM account_badges WHERE account = ? AND badge = ?').get(account, row.reward_id) as { badge: string; earned_at: number; equipped: number } | null
        if (b) badge = { id: b.badge, earnedAt: b.earned_at, equipped: b.equipped === 1 }
      }
      return true
    })()
    if (!opened) return null
    if (badge) {
      ownedBadgeSet.add(`${account}\0${badge.id}`)
      if (badge.equipped) badgeSet.add(`${account}\0${badge.id}`)
    }
    return {
      crate: {
        id: row.id,
        kind: row.kind,
        rewardType: 'badge',
        rewardId: row.reward_id,
        grantedAt: row.granted_at,
        openedAt: at,
      },
      ...(badge ? { badge } : {}),
    }
  }

  /** Show or hide an owned profile badge across member rows and profile cards. */
  function setBadgeEquipped(account: string, badgeId: string, equipped: boolean): OwnedBadge | null {
    if (!account || !badgeId) return null
    const upd = db.query('UPDATE account_badges SET equipped = ? WHERE account = ? AND badge = ?').run(equipped ? 1 : 0, account, badgeId)
    if (upd.changes !== 1) return null
    const key = `${account}\0${badgeId}`
    if (equipped) badgeSet.add(key)
    else badgeSet.delete(key)
    const row = db.query('SELECT badge, earned_at, equipped FROM account_badges WHERE account = ? AND badge = ?').get(account, badgeId) as { badge: string; earned_at: number; equipped: number } | null
    return row ? { id: row.badge, earnedAt: row.earned_at, equipped: row.equipped === 1 } : null
  }

  /** Full lootbox + owned-badges inventory snapshot for `account`. */
  function inventoryOf(account: string, early26VoiceMs = 0): InventorySnapshot {
    if (!account) return { crates: [], badges: [], early26VoiceMs: Math.max(0, Math.floor(early26VoiceMs)) }
    const lootRows = db.query(
      'SELECT id, kind, reward_type, reward_id, granted_at, opened_at FROM account_loot WHERE account = ? ORDER BY (opened_at IS NOT NULL) ASC, granted_at ASC',
    ).all(account) as { id: string; kind: string; reward_type: string; reward_id: string; granted_at: number; opened_at: number | null }[]
    const badgeRows = db.query(
      'SELECT badge, earned_at, equipped FROM account_badges WHERE account = ? ORDER BY earned_at DESC',
    ).all(account) as { badge: string; earned_at: number; equipped: number }[]
    return {
      crates: lootRows.map((r) => ({
        id: r.id,
        kind: r.kind,
        rewardType: 'badge',
        rewardId: r.reward_id,
        grantedAt: r.granted_at,
        ...(r.opened_at !== null ? { openedAt: r.opened_at } : {}),
      })),
      badges: badgeRows.map((r) => ({
        id: r.badge,
        earnedAt: r.earned_at,
        equipped: r.equipped === 1,
      })),
      early26VoiceMs: Math.max(0, Math.floor(Number.isFinite(early26VoiceMs) ? early26VoiceMs : 0)),
    }
  }

  return { hasBadge, hasOwnedBadge, hasUnopenedLoot, ensureLoot, grantBadges, grantLoot, openLoot, setBadgeEquipped, inventoryOf }
}
