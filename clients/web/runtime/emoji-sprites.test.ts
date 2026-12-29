import { describe, expect, test } from 'bun:test'
import { EMOJI_CATEGORIES } from './emoji'
import {
  EMOJI_SPRITE_COLS,
  lookupRooftopEmoji,
  rooftopEmojiCatalogCount,
  rooftopSkinToneBaseCount,
  spriteBackgroundStyle,
  tokenizeEmojis,
} from './emoji-sprites'

const SKIN_TONES = ['🏻', '🏼', '🏽', '🏾', '🏿'] as const

describe('Rooftop cross-platform emoji sprites', () => {
  test('every single entry of the Unicode 16.0 catalog resolves to a valid sprite slot', () => {
    let total = 0
    for (let catIdx = 0; catIdx < EMOJI_CATEGORIES.length; catIdx += 1) {
      const cat = EMOJI_CATEGORIES[catIdx]!
      const expectedRows = Math.ceil(cat.emojis.length / EMOJI_SPRITE_COLS)
      for (const entry of cat.emojis) {
        const slot = lookupRooftopEmoji(entry.glyph)
        expect(slot).toBeDefined()
        expect(slot!.cat).toBe(catIdx)
        expect(slot!.skin).toBeUndefined()
        expect(slot!.col).toBeGreaterThanOrEqual(0)
        expect(slot!.col).toBeLessThan(EMOJI_SPRITE_COLS)
        expect(slot!.row).toBeGreaterThanOrEqual(0)
        expect(slot!.row).toBeLessThan(expectedRows)
        expect(slot!.rows).toBe(expectedRows)
        total += 1
      }
    }
    expect(total).toBe(rooftopEmojiCatalogCount())
    expect(total).toBeGreaterThanOrEqual(1900)
    expect(rooftopSkinToneBaseCount()).toBe(323)
  })

  test('resolves FE0F-stripped, ZWJ, flags, subdivision flags, keycaps, and distinct Fitzpatrick skin tones', () => {
    expect(lookupRooftopEmoji('❤️')).toEqual(lookupRooftopEmoji('❤'))
    expect(lookupRooftopEmoji('❤️‍🔥')).toBeDefined()
    expect(lookupRooftopEmoji('🇫🇷')).toBeDefined()
    expect(lookupRooftopEmoji('🇵🇹')).toBeDefined()
    expect(lookupRooftopEmoji('🏴󠁧󠁢󠁥󠁮󠁧󠁿')).toBeDefined()
    expect(lookupRooftopEmoji('1️⃣')).toBeDefined()
    expect(lookupRooftopEmoji('#️⃣')).toBeDefined()

    // Real Fitzpatrick 5-tone slots: NEVER silently collapsed onto yellow base!
    const baseThumb = lookupRooftopEmoji('👍')!
    expect(baseThumb.skin).toBeUndefined()
    for (let i = 0; i < SKIN_TONES.length; i += 1) {
      const toned = lookupRooftopEmoji(`👍${SKIN_TONES[i]}`)
      expect(toned).toBeDefined()
      expect(toned!.skin).toBe(i)
      expect(toned!.cat).toBe(baseThumb.cat)
      expect(toned!.col).toBe(baseThumb.col)
      expect(toned!.row).toBe(baseThumb.row)
      expect(toned).not.toEqual(baseThumb)
    }

    // ZWJ single-tone, text-base + tone without FE0F, and uniform-two-tone couples
    expect(lookupRooftopEmoji('👩🏽‍💻')?.skin).toBe(2)
    expect(lookupRooftopEmoji('✌🏿')?.skin).toBe(4)
    expect(lookupRooftopEmoji('👩🏽‍❤️‍👨🏽')?.skin).toBe(2)

    // Mixed multi-tone couples, non-RGI tone placements, and non-skin emojis MUST NOT match!
    expect(lookupRooftopEmoji('👩🏻‍🤝‍👨🏿')).toBeUndefined()
    expect(lookupRooftopEmoji('👩🏻‍❤️‍👨🏿')).toBeUndefined()
    expect(lookupRooftopEmoji('👩‍💻🏽')).toBeUndefined()
    expect(lookupRooftopEmoji('🧠🏽')).toBeUndefined()
    expect(lookupRooftopEmoji('🔥🏿')).toBeUndefined()
  })

  test('respects UTS #51 text-presentation defaults in free prose while rendering explicit FE0F emoji forms', () => {
    // Plain ASCII digits, punctuation, and unqualified text-presentation symbols MUST stay plain text
    const prose = 'GG 123 #general *bold* play ▶ pause ♥ ✔ ☀ ↔ ⚠ ♟ ‼ ⁉ ℹ © 2026 ® ™'
    expect(tokenizeEmojis(prose)).toEqual([{ kind: 'text', text: prose }])

    // Explicit FE0F-qualified forms AND text-base + Fitzpatrick modifier render as Rooftop DA sprites
    const qualified = tokenizeEmojis('▶️ ❤️ ✔️ ☀️ ↔️ ⚠️ ♟️ ‼️ ⁉️ ℹ️ ©️ ®️ ™️ ✌🏿')
    const glyphs = qualified.filter((t) => t.kind === 'emoji').map((t) => t.glyph)
    expect(glyphs).toEqual(['▶️', '❤️', '✔️', '☀️', '↔️', '⚠️', '♟️', '‼️', '⁉️', 'ℹ️', '©️', '®️', '™️', '✌🏿'])
  })

  test('tokenizes mixed chat messages preserving skin tones and leaving multi-tone couples intact', () => {
    const msg = 'On a tombé le boss 🔥❤️‍🔥 🇫🇷 1️⃣ 👍🏿 👩🏽‍💻 👩🏻‍🤝‍👨🏿 gg!'
    const tokens = tokenizeEmojis(msg)
    const emojis = tokens.filter((t) => t.kind === 'emoji')
    expect(emojis.map((t) => t.glyph)).toEqual(['🔥', '❤️‍🔥', '🇫🇷', '1️⃣', '👍🏿', '👩🏽‍💻'])
    expect(emojis.find((t) => t.glyph === '👍🏿')?.slot.skin).toBe(4)
    expect(emojis.find((t) => t.glyph === '👩🏽‍💻')?.slot.skin).toBe(2)
    // Multi-tone couple stays intact in the text run instead of being erased to yellow
    const textJoined = tokens.filter((t) => t.kind === 'text').map((t) => t.text).join('')
    expect(textJoined).toContain('👩🏻‍🤝‍👨🏿')
    const rebuilt = tokens.map((t) => (t.kind === 'text' ? t.text : t.glyph)).join('')
    expect(rebuilt).toBe(msg)
  })

  test('computes exact scale-independent CSS background percentages', () => {
    const first = spriteBackgroundStyle({ cat: 0, col: 0, row: 0, rows: 11 })
    expect(first).toEqual({ size: '1600% 1100%', pos: '0.0000% 0.0000%' })
    const last = spriteBackgroundStyle({ cat: 0, col: 15, row: 10, rows: 11 })
    expect(last).toEqual({ size: '1600% 1100%', pos: '100.0000% 100.0000%' })
  })
})
