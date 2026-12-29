import { describe, expect, test } from 'bun:test'
import {
  EMOJI_CATEGORIES,
  matchesCustomEmojiQuery,
  normalizeEmojiQuery,
  searchUnicodeEmojis,
} from './emoji'

describe('web emoji catalog & search', () => {
  test('catalog has full Unicode 16.0 entries with keywords across 9 categories', () => {
    expect(EMOJI_CATEGORIES.length).toBe(9)
    const seen = new Set<string>()
    for (const cat of EMOJI_CATEGORIES) {
      expect(cat.id.length).toBeGreaterThan(0)
      expect(cat.icon.length).toBeGreaterThan(0)
      expect(cat.fr.length).toBeGreaterThan(0)
      expect(cat.en.length).toBeGreaterThan(0)
      expect(cat.emojis.length).toBeGreaterThan(0)
      for (const entry of cat.emojis) {
        expect(entry.glyph.length).toBeGreaterThan(0)
        expect(entry.keywords.trim().length).toBeGreaterThan(0)
        expect(/^[a-z0-9 ]+$/.test(entry.keywords)).toBe(true)
        expect(seen.has(entry.glyph)).toBe(false)
        seen.add(entry.glyph)
      }
    }
    expect(seen.size).toBeGreaterThanOrEqual(1800)
    for (const required of ['🫠', '🫡', '🫶', '🩷', '🐦‍🔥', '🇫🇷', '🇵🇹', '🐉', '🎮', '✈️', '🍕', '🪉']) {
      expect(seen.has(required)).toBe(true)
    }
  })

  test('matches FR and EN keywords with accent folding and multi-token queries', () => {
    expect(normalizeEmojiQuery('Cœur Fête')).toBe('coeur fete')

    const fireFr = searchUnicodeEmojis('feu')
    expect(fireFr[0]?.glyph).toBe('🔥')

    const fireEn = searchUnicodeEmojis('fire')
    expect(fireEn.some((e) => e.glyph === '🔥')).toBe(true)

    const laughFr = searchUnicodeEmojis('mdr')
    expect(laughFr.some((e) => e.glyph === '😂')).toBe(true)

    const heartAccent = searchUnicodeEmojis('cœur')
    expect(heartAccent.some((e) => e.glyph === '❤️')).toBe(true)

    const blueHeart = searchUnicodeEmojis('coeur bleu')
    expect(blueHeart.some((e) => e.glyph === '💙')).toBe(true)
    expect(blueHeart.some((e) => e.glyph === '❤️')).toBe(false)

    const party = searchUnicodeEmojis('fête')
    expect(party.some((e) => e.glyph === '🥳')).toBe(true)
    expect(party.some((e) => e.glyph === '🎉')).toBe(true)

    const portugal = searchUnicodeEmojis('portugal')
    expect(portugal[0]?.glyph).toBe('🇵🇹')
  })

  test('matches raw glyph and custom server emoji names', () => {
    const direct = searchUnicodeEmojis('🚀')
    expect(direct.length).toBeGreaterThanOrEqual(1)
    expect(direct[0]?.glyph).toBe('🚀')

    expect(matchesCustomEmojiQuery('pepe_hyped', 'pepe')).toBe(true)
    expect(matchesCustomEmojiQuery('pepe_hyped', ':pepe:')).toBe(true)
    expect(matchesCustomEmojiQuery('pepe_hyped', 'PEPE hyped')).toBe(true)
    expect(matchesCustomEmojiQuery('pepe_hyped', 'cat')).toBe(false)
  })
})
