import { describe, expect, test } from 'bun:test'
import {
  ENTRANCE_SOUND_COOLDOWN_MS,
  SOUNDBOX_FAVS_MAX,
  canPlayEntranceSound,
  normalizeSoundKey,
  normalizeSoundboxFavorites,
  resolveSoundKey,
  toggleSoundboxFavorite,
  type OwnSound,
} from './soundbox'

const HEX_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const HEX_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

describe('soundbox keys and resolution', () => {
  test('normalizeSoundKey validates starters, bare starters, and 32-hex custom files', () => {
    expect(normalizeSoundKey('box:airhorn')).toBe('box:airhorn')
    expect(normalizeSoundKey('  rimshot  ')).toBe('box:rimshot')
    expect(normalizeSoundKey('levelup')).toBe('box:levelup')
    expect(normalizeSoundKey('retired_clip')).toBeNull()
    expect(normalizeSoundKey(`file:${HEX_A.toUpperCase()}`)).toBe(`file:${HEX_A}`)
    expect(normalizeSoundKey('box:nonexistent')).toBeNull()
    expect(normalizeSoundKey('file:not-hex')).toBeNull()
    expect(normalizeSoundKey('')).toBeNull()
    expect(normalizeSoundKey(null)).toBeNull()
  })

  test('resolveSoundKey resolves starters and existing custom sounds', () => {
    const mine: OwnSound[] = [{ file: HEX_A, name: 'Ding', emoji: '🔔' }]
    expect(resolveSoundKey('box:airhorn', mine)).toEqual({ box: 'airhorn' })
    expect(resolveSoundKey('laugh', mine)).toEqual({ box: 'laugh' })
    expect(resolveSoundKey(`file:${HEX_A}`, mine)).toEqual({ file: HEX_A, name: 'Ding' })
    expect(resolveSoundKey(`file:${HEX_B}`, mine)).toBeNull()
    expect(resolveSoundKey(null, mine)).toBeNull()
  })
})

describe('soundbox favorites', () => {
  test('normalizeSoundboxFavorites deduplicates, filters invalid entries, and caps length', () => {
    const raw = [
      'airhorn',
      'box:airhorn',
      'invalid',
      `file:${HEX_A.toUpperCase()}`,
      `file:${HEX_A}`,
      'box:laugh',
    ]
    expect(normalizeSoundboxFavorites(raw)).toEqual(['box:airhorn', `file:${HEX_A}`, 'box:laugh'])

    const many = Array.from({ length: SOUNDBOX_FAVS_MAX + 10 }, (_, i) => `file:${i.toString(16).padStart(32, '0')}`)
    expect(normalizeSoundboxFavorites(many)).toHaveLength(SOUNDBOX_FAVS_MAX)
  })

  test('toggleSoundboxFavorite adds, removes, and respects cap', () => {
    let favs: string[] = []
    favs = toggleSoundboxFavorite(favs, 'airhorn')
    expect(favs).toEqual(['box:airhorn'])
    favs = toggleSoundboxFavorite(favs, `file:${HEX_A}`)
    expect(favs).toEqual(['box:airhorn', `file:${HEX_A}`])
    favs = toggleSoundboxFavorite(favs, 'box:airhorn')
    expect(favs).toEqual([`file:${HEX_A}`])

    // Cap enforcement drops oldest when adding past max
    const full = Array.from({ length: 3 }, (_, i) => `file:${i.toString(16).padStart(32, '0')}`)
    const next = toggleSoundboxFavorite(full, 'box:laugh', 3)
    expect(next).toHaveLength(3)
    expect(next[0]).toBe(`file:${(1).toString(16).padStart(32, '0')}`)
    expect(next[2]).toBe('box:laugh')
  })
})

describe('entrance sound eligibility and cooldown', () => {
  const base = {
    entranceKey: 'box:airhorn',
    isAfk: false,
    mutedOnJoin: false,
    serverMuted: false,
    paused: false,
    canTalk: true,
    lastPlayedAt: null as number | null,
    now: 50_000,
  }

  test('plays when enabled and allowed', () => {
    expect(canPlayEntranceSound(base)).toBe(true)
  })

  test('blocks when disabled, AFK, muted-on-join, server-muted, paused, or listen-only', () => {
    expect(canPlayEntranceSound({ ...base, entranceKey: null })).toBe(false)
    expect(canPlayEntranceSound({ ...base, entranceKey: 'bad' })).toBe(false)
    expect(canPlayEntranceSound({ ...base, isAfk: true })).toBe(false)
    expect(canPlayEntranceSound({ ...base, mutedOnJoin: true })).toBe(false)
    expect(canPlayEntranceSound({ ...base, serverMuted: true })).toBe(false)
    expect(canPlayEntranceSound({ ...base, paused: true })).toBe(false)
    expect(canPlayEntranceSound({ ...base, canTalk: false })).toBe(false)
  })

  test('enforces 10-second anti-spam cooldown between room hops', () => {
    expect(canPlayEntranceSound({ ...base, lastPlayedAt: 50_000 - ENTRANCE_SOUND_COOLDOWN_MS + 1 })).toBe(false)
    expect(canPlayEntranceSound({ ...base, lastPlayedAt: 50_000 - ENTRANCE_SOUND_COOLDOWN_MS })).toBe(true)
    expect(canPlayEntranceSound({ ...base, lastPlayedAt: 50_000 - ENTRANCE_SOUND_COOLDOWN_MS - 5000 })).toBe(true)
  })
})
