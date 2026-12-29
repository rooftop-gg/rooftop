import { describe, expect, test } from 'bun:test'
import {
  STANDARD_EMOJI_SHORTCODES,
  applyEmojiSuggestion,
  lookupStandardShortcode,
  matchShortcodeQuery,
  suggestEmojis,
} from './emoji-shortcodes'
import { cleanCustomEmojiName, customEmojiTokenName, isEmoji, type CustomEmoji } from './protocol'

const custom = (name: string): CustomEmoji => ({
  id: `e_${name}`,
  name,
  fileId: `f_${name}`,
  createdBy: 'u1',
  createdAt: 1,
})

describe('emoji shortcodes & custom emoji helpers', () => {
  test('catalog has >= 120 standard shortcodes with requested staples', () => {
    expect(STANDARD_EMOJI_SHORTCODES.length).toBeGreaterThanOrEqual(120)
    expect(lookupStandardShortcode('fire')).toBe('🔥')
    expect(lookupStandardShortcode(':+1:')).toBe('👍')
    expect(lookupStandardShortcode('rocket')).toBe('🚀')
    expect(lookupStandardShortcode('100')).toBe('💯')
  })

  test('matchShortcodeQuery matches valid queries at word boundaries only', () => {
    expect(matchShortcodeQuery(':fi', 3)).toEqual({ start: 0, end: 3, query: 'fi' })
    expect(matchShortcodeQuery('hello :Rock', 11)).toEqual({ start: 6, end: 11, query: 'rock' })
    expect(matchShortcodeQuery('(:thumbs', 8)).toEqual({ start: 1, end: 8, query: 'thumbs' })
    expect(matchShortcodeQuery(':f', 2)).toBeNull()
    expect(matchShortcodeQuery('https://rooftop.gg', 8)).toBeNull()
    expect(matchShortcodeQuery('12:30', 5)).toBeNull()
    expect(matchShortcodeQuery('foo:bar', 7)).toBeNull()
  })

  test('suggestEmojis prioritizes custom server emojis over standard Unicode', () => {
    const serverEmojis = [custom('fire_dance'), custom('party_parrot')]
    const results = suggestEmojis('fi', serverEmojis, 8)
    expect(results.length).toBeGreaterThan(1)
    expect(results[0]).toMatchObject({ kind: 'custom', code: 'fire_dance', insert: ':fire_dance: ' })
    expect(results.some((r) => r.kind === 'unicode' && r.code === 'fire' && r.glyph === '🔥')).toBe(true)
  })

  test('applyEmojiSuggestion replaces the shortcode cleanly without double spaces', () => {
    const m = matchShortcodeQuery('gg :fi', 6)!
    const sugg = suggestEmojis('fi', [], 5).find((s) => s.kind === 'unicode' && s.code === 'fire')!
    expect(applyEmojiSuggestion('gg :fi', m, sugg)).toEqual({ text: 'gg 🔥 ', cursor: 'gg 🔥 '.length })

    const m2 = matchShortcodeQuery('gg :fi next', 6)!
    expect(applyEmojiSuggestion('gg :fi next', m2, sugg)).toEqual({ text: 'gg 🔥 next', cursor: 'gg 🔥'.length })
  })

  test('cleanCustomEmojiName, customEmojiTokenName, and isEmoji validate properly', () => {
    expect(cleanCustomEmojiName('  :GG_WP_1: ')).toBe('gg_wp_1')
    expect(cleanCustomEmojiName('a')).toBe('')
    expect(cleanCustomEmojiName('bad-name')).toBe('')
    expect(cleanCustomEmojiName('x'.repeat(33))).toBe('')

    expect(customEmojiTokenName(':gg_wp:')).toBe('gg_wp')
    expect(customEmojiTokenName(':a:')).toBeNull()
    expect(customEmojiTokenName('🔥')).toBeNull()

    expect(isEmoji('🔥')).toBe(true)
    expect(isEmoji('👍🏽')).toBe(true)
    expect(isEmoji(':gg_wp:')).toBe(true)
    expect(isEmoji(':bad-emoji:')).toBe(false)
    expect(isEmoji('hello')).toBe(false)
  })
})
