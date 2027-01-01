/**
 * Permanent account profile badges, collector lootboxes, and inventory catalog.
 *
 * `early26` ("Early Adopter '26") is earned once a verified Rooftop account spends
 * at least 10 cumulative minutes in voice with at least one other person (matching
 * the North Star `TOGETHER_MIN`) strictly before 2027-01-01T00:00:00Z.
 *
 * Rewards drop as unopened Rooftop Collector Lootboxes (`account_loot`) in the user's
 * Inventory so every member gets to crack open their crate and claim/equip their badge.
 */
export const EARLY_26_BADGE = 'early26' as const
export const EARLY_26_CRATE = 'early26_crate' as const
export const O4B_BADGE = 'o4b' as const
export const O4B_CRATE = 'o4b_crate' as const
export const WEREWOLF_BADGE = 'werewolf' as const
export const WEREWOLF_CRATE = 'werewolf_crate' as const
export const EARLY_26_CUTOFF_MS = Date.UTC(2027, 0, 1)
export const EARLY_26_VOICE_MS = 10 * 60 * 1000

export type LootRewardType = 'badge'

export interface LootCrate {
  id: string
  kind: string
  rewardType: LootRewardType
  rewardId: string
  grantedAt: number
  openedAt?: number
}

export interface OwnedBadge {
  id: string
  earnedAt: number
  equipped: boolean
}

export interface InventorySnapshot {
  crates: LootCrate[]
  badges: OwnedBadge[]
  /** Cumulative multi-user voice ms earned before EARLY_26_CUTOFF_MS (for live progress UI). */
  early26VoiceMs: number
}

export interface BadgeDef {
  id: string
  crateKind?: string
  /** Legacy collector badge kept for accounts that already unlocked it; hidden from unowned catalog views. */
  retired?: boolean
  rarity: 'collector'
  name: string
  limitedUntil?: number
  goalVoiceMs?: number
  fr: {
    crateName: string
    crateSubtitle: string
    requirement: string
    description: string
  }
  en: {
    crateName: string
    crateSubtitle: string
    requirement: string
    description: string
  }
}

export const BADGE_CATALOG: readonly BadgeDef[] = [
  {
    id: EARLY_26_BADGE,
    crateKind: EARLY_26_CRATE,
    rarity: 'collector',
    name: "Early Adopter '26",
    limitedUntil: EARLY_26_CUTOFF_MS,
    goalVoiceMs: EARLY_26_VOICE_MS,
    fr: {
      crateName: "Coffre Early Adopter '26",
      crateSubtitle: 'Édition limitée 2026 · Contient un badge profil animé',
      requirement: '10 min cumulées en vocal à deux avant le 1er janv. 2027',
      description: 'Le tout premier badge profil animé de Rooftop, double face R / 1st. Gardé à vie.',
    },
    en: {
      crateName: "Early Adopter '26 Crate",
      crateSubtitle: 'Limited 2026 edition · Contains an animated profile badge',
      requirement: '10+ cumulative min in voice together before Jan 1, 2027',
      description: 'Rooftop’s very first animated profile badge, double-sided R / 1st. Kept forever.',
    },
  },
  {
    id: O4B_BADGE,
    crateKind: O4B_CRATE,
    retired: true,
    rarity: 'collector',
    name: 'Out 4 Blood',
    fr: {
      crateName: 'Coffre Out 4 Blood',
      crateSubtitle: 'Édition collector · Contient le badge animé O4B / Zombie + style de chat',
      requirement: 'Badge collector archive (gardé à vie par les détenteurs)',
      description: 'Badge collector Out 4 Blood + style d’écriture dédié. Gardé à vie par les comptes qui l’ont débloqué.',
    },
    en: {
      crateName: 'Out 4 Blood Crate',
      crateSubtitle: 'Collector edition · Contains the animated O4B / Zombie badge + chat style',
      requirement: 'Archived collector badge (kept forever by owners)',
      description: 'Collector Out 4 Blood profile badge + matching chat style. Kept forever by accounts that unlocked it.',
    },
  },
  {
    id: WEREWOLF_BADGE,
    crateKind: WEREWOLF_CRATE,
    retired: true,
    rarity: 'collector',
    name: 'Werewolf',
    fr: {
      crateName: 'Coffre Werewolf',
      crateSubtitle: 'Édition collector · Contient le badge animé Loup / Pleine Lune + style de chat',
      requirement: 'Badge collector archive (gardé à vie par les détenteurs)',
      description: 'Badge collector Werewolf (Loup / Pleine Lune) + style d’écriture dédié. Gardé à vie par les comptes qui l’ont débloqué.',
    },
    en: {
      crateName: 'Werewolf Crate',
      crateSubtitle: 'Collector edition · Contains the animated Wolf / Full Moon badge + chat style',
      requirement: 'Archived collector badge (kept forever by owners)',
      description: 'Collector Werewolf (Wolf / Full Moon) profile badge + matching chat style. Kept forever by accounts that unlocked it.',
    },
  },
] as const

export function findBadgeDef(id: string): BadgeDef | undefined {
  return BADGE_CATALOG.find((b) => b.id === id)
}

/** True while a limited-time collector crate campaign is open for new earners. */
export function hasActiveLootCampaign(nowMs = Date.now()): boolean {
  return BADGE_CATALOG.some((b) => !b.retired && typeof b.limitedUntil === 'number' && nowMs < b.limitedUntil)
}

/**
 * Whether the Loot & Inventory shortcut appears in the left space rail.
 * Once no campaign is active, the icon stays hidden for someone with nothing in there. Whoever
 * owns a badge keeps it: on desktop it is the only way to see, equip or hide that badge.
 */
export function shouldShowLootRailIcon(unopenedCount: number, ownedBadges: number, isOpen: boolean, nowMs = Date.now()): boolean {
  return isOpen || unopenedCount > 0 || ownedBadges > 0 || hasActiveLootCampaign(nowMs)
}

export interface TogetherMoment {
  started: number
  ended: number
  accounts: string
}

/**
 * Returns per-account cumulative multi-user voice milliseconds (`people >= 2`, excluding
 * `guest:*` hashes) accumulated strictly before `cutoffMs`.
 * Sessions crossing `cutoffMs` count only the portion before the cutoff.
 */
export function early26VoiceTotals(
  moments: Iterable<TogetherMoment>,
  cutoffMs = EARLY_26_CUTOFF_MS,
): Map<string, number> {
  const totals = new Map<string, number>()
  for (const moment of moments) {
    if (!Number.isFinite(moment.started) || !Number.isFinite(moment.ended)) continue
    if (moment.started >= cutoffMs) continue
    const ms = Math.min(moment.ended, cutoffMs) - moment.started
    if (ms <= 0) continue
    const unique = new Set(moment.accounts.split(',').filter(Boolean))
    if (unique.size < 2) continue
    for (const person of unique) {
      if (person.startsWith('guest:')) continue
      totals.set(person, (totals.get(person) ?? 0) + ms)
    }
  }
  return totals
}

/**
 * Returns the sorted account IDs (excluding `guest:*` hashes) that accumulated at least
 * `minMs` in multi-user voice (`people >= 2`) strictly before `cutoffMs`.
 */
export function early26EligibleAccounts(
  moments: Iterable<TogetherMoment>,
  cutoffMs = EARLY_26_CUTOFF_MS,
  minMs = EARLY_26_VOICE_MS,
): string[] {
  const totals = early26VoiceTotals(moments, cutoffMs)
  const eligible: string[] = []
  for (const [account, ms] of totals) {
    if (ms >= minMs) eligible.push(account)
  }
  eligible.sort()
  return eligible
}
