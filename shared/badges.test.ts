import { describe, expect, test } from 'bun:test'
import {
  BADGE_CATALOG,
  EARLY_26_CUTOFF_MS,
  EARLY_26_VOICE_MS,
  early26EligibleAccounts,
  hasActiveLootCampaign,
  shouldShowLootRailIcon,
} from './badges'

const MIN = 60_000
const T0 = Date.UTC(2026, 11, 18, 20, 0, 0)

describe('early26EligibleAccounts', () => {
  test('sums cumulative multi-user voice across separate sessions and partners', () => {
    const eligible = early26EligibleAccounts([
      { started: T0, ended: T0 + 6 * MIN, accounts: 'acc-a,acc-b' },
      { started: T0 + 10 * MIN, ended: T0 + 14 * MIN, accounts: 'acc-a,acc-c' },
      { started: T0 + 20 * MIN, ended: T0 + 23 * MIN, accounts: 'acc-b,acc-c' },
    ])
    expect(eligible).toEqual(['acc-a'])
  })

  test('clips sessions crossing the 2027-01-01T00:00:00Z cutoff', () => {
    const eligible = early26EligibleAccounts([
      // 9 min before cutoff, 20 min after -> 9 min total (denied)
      { started: EARLY_26_CUTOFF_MS - 9 * MIN, ended: EARLY_26_CUTOFF_MS + 20 * MIN, accounts: 'acc-late-a,acc-late-b' },
      // exactly 10 min before cutoff, 5 min after -> 10 min total (granted)
      { started: EARLY_26_CUTOFF_MS - EARLY_26_VOICE_MS, ended: EARLY_26_CUTOFF_MS + 5 * MIN, accounts: 'acc-ok-a,acc-ok-b' },
      // starts at cutoff -> denied
      { started: EARLY_26_CUTOFF_MS, ended: EARLY_26_CUTOFF_MS + 30 * MIN, accounts: 'acc-2027-a,acc-2027-b' },
    ])
    expect(eligible).toEqual(['acc-ok-a', 'acc-ok-b'])
  })

  test('ignores solo rows, duplicate IDs in one row, and guest hashes as earners', () => {
    const eligible = early26EligibleAccounts([
      { started: T0, ended: T0 + 20 * MIN, accounts: 'acc-solo' },
      { started: T0, ended: T0 + 20 * MIN, accounts: 'acc-dup,acc-dup' },
      { started: T0, ended: T0 + 15 * MIN, accounts: 'acc-real,guest:deadbeef' },
    ])
    expect(eligible).toEqual(['acc-real'])
  })
})

describe('BADGE_CATALOG crate invariants', () => {
  test('every collectible badge drops through its own unique collector crate', () => {
    const kinds = new Set<string>()
    for (const def of BADGE_CATALOG) {
      expect(def.crateKind).toBeTruthy()
      expect(kinds.has(def.crateKind!)).toBe(false)
      kinds.add(def.crateKind!)
      expect(def.fr.crateName.toLowerCase()).toContain('coffre')
      expect(def.en.crateName.toLowerCase()).toContain('crate')
      expect(def.fr.description.toLowerCase()).not.toContain('onglet jeux')
      expect(def.en.description.toLowerCase()).not.toContain('games tab')
    }
  })

  test('retired game collector badges stay cataloged for existing owners while early26 stays active', () => {
    const byId = new Map(BADGE_CATALOG.map((b) => [b.id, b]))
    expect(byId.get('early26')?.retired).toBeFalsy()
    expect(byId.get('o4b')?.retired).toBe(true)
    expect(byId.get('werewolf')?.retired).toBe(true)
  })

  test('hides the idle loot rail icon once campaigns end unless crates wait, a badge is owned or the page is open', () => {
    const beforeCutoff = EARLY_26_CUTOFF_MS - 1_000
    const afterCutoff = EARLY_26_CUTOFF_MS + 1_000
    expect(hasActiveLootCampaign(beforeCutoff)).toBe(true)
    expect(hasActiveLootCampaign(afterCutoff)).toBe(false)
    expect(shouldShowLootRailIcon(0, 0, false, beforeCutoff)).toBe(true)
    expect(shouldShowLootRailIcon(0, 0, false, afterCutoff)).toBe(false)
    expect(shouldShowLootRailIcon(1, 0, false, afterCutoff)).toBe(true)
    expect(shouldShowLootRailIcon(0, 1, false, afterCutoff)).toBe(true)
    expect(shouldShowLootRailIcon(0, 0, true, afterCutoff)).toBe(true)
  })
})
