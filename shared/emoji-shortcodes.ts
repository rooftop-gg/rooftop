/**
 * Standard Unicode emoji shortcode catalog and `:shortcode:` composer autocomplete matcher.
 * Mirrored in `clients/desktop/crates/rooftop-core/src/emoji_shortcodes.rs`.
 */

import type { CustomEmoji } from './protocol'

export interface StandardEmojiEntry {
  readonly code: string
  readonly glyph: string
}

/** Curated catalog of ~140 most-used standard Unicode emoji shortcodes. */
export const STANDARD_EMOJI_SHORTCODES: readonly StandardEmojiEntry[] = [
  // Reactions & faces
  { code: 'fire', glyph: '🔥' },
  { code: 'thumbsup', glyph: '👍' },
  { code: '+1', glyph: '👍' },
  { code: 'thumbsdown', glyph: '👎' },
  { code: '-1', glyph: '👎' },
  { code: 'heart', glyph: '❤️' },
  { code: 'joy', glyph: '😂' },
  { code: 'rofl', glyph: '🤣' },
  { code: 'sob', glyph: '😭' },
  { code: 'cry', glyph: '😢' },
  { code: 'smile', glyph: '😄' },
  { code: 'grin', glyph: '😁' },
  { code: 'laughing', glyph: '😆' },
  { code: 'sweat_smile', glyph: '😅' },
  { code: 'wink', glyph: '😉' },
  { code: 'blush', glyph: '😊' },
  { code: 'heart_eyes', glyph: '😍' },
  { code: 'kissing_heart', glyph: '😘' },
  { code: 'thinking', glyph: '🤔' },
  { code: 'sunglasses', glyph: '😎' },
  { code: 'skull', glyph: '💀' },
  { code: 'flushed', glyph: '😳' },
  { code: 'scream', glyph: '😱' },
  { code: 'angry', glyph: '😠' },
  { code: 'rage', glyph: '😡' },
  { code: 'exploding_head', glyph: '🤯' },
  { code: 'mind_blown', glyph: '🤯' },
  { code: 'pleading_face', glyph: '🥺' },
  { code: 'melting_face', glyph: '🫠' },
  { code: 'salute', glyph: '🫡' },
  { code: 'nerd', glyph: '🤓' },
  { code: 'clown', glyph: '🤡' },
  { code: 'cold_face', glyph: '🥶' },
  { code: 'hot_face', glyph: '🥵' },
  { code: 'sleeping', glyph: '😴' },
  { code: 'zzz', glyph: '💤' },
  { code: 'rolling_eyes', glyph: '🙄' },
  { code: 'neutral_face', glyph: '😐' },
  { code: 'expressionless', glyph: '😑' },
  { code: 'smirk', glyph: '😏' },
  { code: 'wink_tongue', glyph: '😜' },
  { code: 'yum', glyph: '😋' },
  { code: 'shrug', glyph: '🤷' },
  { code: 'facepalm', glyph: '🤦' },
  { code: 'ghost', glyph: '👻' },
  { code: 'alien', glyph: '👽' },
  { code: 'robot', glyph: '🤖' },
  { code: 'poop', glyph: '💩' },

  // Hands & gestures
  { code: 'clap', glyph: '👏' },
  { code: 'wave', glyph: '👋' },
  { code: 'pray', glyph: '🙏' },
  { code: 'ok_hand', glyph: '👌' },
  { code: 'muscle', glyph: '💪' },
  { code: 'raised_hands', glyph: '🙌' },
  { code: 'handshake', glyph: '🤝' },
  { code: 'heart_hands', glyph: '🫶' },
  { code: 'fist', glyph: '✊' },
  { code: 'punch', glyph: '👊' },
  { code: 'v', glyph: '✌️' },
  { code: 'metal', glyph: '🤘' },
  { code: 'call_me', glyph: '🤙' },
  { code: 'point_up', glyph: '☝️' },
  { code: 'point_right', glyph: '👉' },
  { code: 'point_left', glyph: '👈' },
  { code: 'point_down', glyph: '👇' },
  { code: 'eyes', glyph: '👀' },

  // Hearts & celebration
  { code: '100', glyph: '💯' },
  { code: 'party', glyph: '🥳' },
  { code: 'tada', glyph: '🎉' },
  { code: 'confetti_ball', glyph: '🎊' },
  { code: 'sparkles', glyph: '✨' },
  { code: 'star', glyph: '⭐' },
  { code: 'glowing_star', glyph: '🌟' },
  { code: 'crown', glyph: '👑' },
  { code: 'gem', glyph: '💎' },
  { code: 'trophy', glyph: '🏆' },
  { code: 'medal', glyph: '🏅' },
  { code: 'first_place', glyph: '🥇' },
  { code: 'gift', glyph: '🎁' },
  { code: 'balloon', glyph: '🎈' },
  { code: 'broken_heart', glyph: '💔' },
  { code: 'purple_heart', glyph: '💜' },
  { code: 'blue_heart', glyph: '💙' },
  { code: 'green_heart', glyph: '💚' },
  { code: 'yellow_heart', glyph: '💛' },
  { code: 'orange_heart', glyph: '🧡' },
  { code: 'white_heart', glyph: '🤍' },
  { code: 'black_heart', glyph: '🖤' },
  { code: 'boom', glyph: '💥' },
  { code: 'zap', glyph: '⚡' },

  // Symbols & status
  { code: 'check', glyph: '✅' },
  { code: 'white_check_mark', glyph: '✅' },
  { code: 'x', glyph: '❌' },
  { code: 'warning', glyph: '⚠️' },
  { code: 'question', glyph: '❓' },
  { code: 'exclamation', glyph: '❗' },
  { code: 'no_entry', glyph: '⛔' },
  { code: 'prohibited', glyph: '🚫' },
  { code: 'rocket', glyph: '🚀' },
  { code: 'bug', glyph: '🐛' },
  { code: 'wrench', glyph: '🔧' },
  { code: 'hammer', glyph: '🔨' },
  { code: 'gear', glyph: '⚙️' },
  { code: 'lock', glyph: '🔒' },
  { code: 'unlock', glyph: '🔓' },
  { code: 'key', glyph: '🔑' },
  { code: 'shield', glyph: '🛡️' },
  { code: 'bell', glyph: '🔔' },
  { code: 'pin', glyph: '📌' },
  { code: 'link', glyph: '🔗' },
  { code: 'memo', glyph: '📝' },
  { code: 'calendar', glyph: '📅' },
  { code: 'bulb', glyph: '💡' },
  { code: 'package', glyph: '📦' },
  { code: 'hourglass', glyph: '⏳' },
  { code: 'alarm_clock', glyph: '⏰' },
  { code: 'chart', glyph: '📈' },
  { code: 'moneybag', glyph: '💰' },

  // Gaming, audio & tech
  { code: 'video_game', glyph: '🎮' },
  { code: 'joystick', glyph: '🕹️' },
  { code: 'headphones', glyph: '🎧' },
  { code: 'microphone', glyph: '🎤' },
  { code: 'music', glyph: '🎵' },
  { code: 'loudspeaker', glyph: '📢' },
  { code: 'camera', glyph: '📷' },
  { code: 'tv', glyph: '📺' },
  { code: 'laptop', glyph: '💻' },
  { code: 'keyboard', glyph: '⌨️' },

  // Food & drink
  { code: 'coffee', glyph: '☕' },
  { code: 'tea', glyph: '🍵' },
  { code: 'pizza', glyph: '🍕' },
  { code: 'burger', glyph: '🍔' },
  { code: 'fries', glyph: '🍟' },
  { code: 'taco', glyph: '🌮' },
  { code: 'sushi', glyph: '🍣' },
  { code: 'ramen', glyph: '🍜' },
  { code: 'cake', glyph: '🎂' },
  { code: 'cookie', glyph: '🍪' },
  { code: 'popcorn', glyph: '🍿' },
  { code: 'beer', glyph: '🍺' },
  { code: 'wine', glyph: '🍷' },
  { code: 'champagne', glyph: '🍾' },

  // Nature & animals
  { code: 'sun', glyph: '☀️' },
  { code: 'moon', glyph: '🌙' },
  { code: 'rainbow', glyph: '🌈' },
  { code: 'snowflake', glyph: '❄️' },
  { code: 'dog', glyph: '🐶' },
  { code: 'cat', glyph: '🐱' },
  { code: 'fox', glyph: '🦊' },
  { code: 'unicorn', glyph: '🦄' },
  { code: 'dragon', glyph: '🐉' },
  { code: 'penguin', glyph: '🐧' },
  { code: 'bee', glyph: '🐝' },
]

export interface ShortcodeMatch {
  /** Index of the opening `:` in `text`. */
  start: number
  /** Cursor index in `text` (exclusive). */
  end: number
  /** Lowercased query after `:`, at least 2 characters. */
  query: string
}

export type EmojiSuggestion =
  | { kind: 'custom'; code: string; emoji: CustomEmoji; insert: string }
  | { kind: 'unicode'; code: string; glyph: string; insert: string }

const QUERY_CHAR_RE = /^[a-zA-Z0-9_+-]$/
const BOUNDARY_BEFORE_RE = /^[\s(\[{]$/

/**
 * Detect an active `:shortcode` query immediately before `cursor`.
 * Triggers only when the user typed `:` at a word boundary followed by 2..32 valid query characters.
 */
export function matchShortcodeQuery(text: string, cursor: number): ShortcodeMatch | null {
  const end = Math.max(0, Math.min(cursor, text.length))
  if (end < 3) return null
  let i = end - 1
  while (i >= 0) {
    const ch = text[i]!
    if (ch === ':') {
      const len = end - (i + 1)
      if (len < 2 || len > 32) return null
      if (i > 0 && !BOUNDARY_BEFORE_RE.test(text[i - 1]!)) return null
      return {
        start: i,
        end,
        query: text.slice(i + 1, end).toLowerCase(),
      }
    }
    if (!QUERY_CHAR_RE.test(ch)) return null
    if (end - i > 33) return null
    i -= 1
  }
  return null
}

function rankMatch(code: string, query: string): number {
  const lower = code.toLowerCase()
  if (lower === query) return 0
  if (lower.startsWith(query)) return 1
  if (lower.includes(query)) return 2
  return 99
}

/**
 * Return matching emoji suggestions for `query`:
 * custom server emojis come first, followed by standard Unicode shortcodes.
 */
export function suggestEmojis(
  query: string,
  customEmojis: readonly CustomEmoji[] = [],
  limit = 10,
): EmojiSuggestion[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2 || limit <= 0) return []

  const customMatches: Array<{ rank: number; item: EmojiSuggestion }> = []
  for (const emoji of customEmojis) {
    const rank = rankMatch(emoji.name, q)
    if (rank < 99) {
      customMatches.push({
        rank,
        item: {
          kind: 'custom',
          code: emoji.name,
          emoji,
          insert: `:${emoji.name}: `,
        },
      })
    }
  }
  customMatches.sort((a, b) => a.rank - b.rank || a.item.code.localeCompare(b.item.code))

  const unicodeMatches: Array<{ rank: number; item: EmojiSuggestion }> = []
  const seenGlyphs = new Set<string>()
  for (const entry of STANDARD_EMOJI_SHORTCODES) {
    const rank = rankMatch(entry.code, q)
    if (rank < 99) {
      if (seenGlyphs.has(entry.glyph) && rank > 0) continue
      seenGlyphs.add(entry.glyph)
      unicodeMatches.push({
        rank,
        item: {
          kind: 'unicode',
          code: entry.code,
          glyph: entry.glyph,
          insert: `${entry.glyph} `,
        },
      })
    }
  }
  unicodeMatches.sort((a, b) => a.rank - b.rank || a.item.code.localeCompare(b.item.code))

  const out: EmojiSuggestion[] = []
  for (const m of customMatches) {
    if (out.length >= limit) break
    out.push(m.item)
  }
  for (const m of unicodeMatches) {
    if (out.length >= limit) break
    out.push(m.item)
  }
  return out
}

/** Apply a chosen suggestion into `text`, replacing `[match.start, match.end)` and returning the new text + cursor. */
export function applyEmojiSuggestion(
  text: string,
  match: ShortcodeMatch,
  suggestion: EmojiSuggestion,
): { text: string; cursor: number } {
  const before = text.slice(0, match.start)
  const after = text.slice(match.end)
  const insert = after.startsWith(' ') ? suggestion.insert.trimEnd() : suggestion.insert
  const next = `${before}${insert}${after}`
  return { text: next, cursor: before.length + insert.length }
}

/** Lookup a standard Unicode emoji glyph by exact `:code:` or `code`. */
export function lookupStandardShortcode(code: string): string | null {
  const clean = code.replace(/^:+|:+$/g, '').toLowerCase()
  const hit = STANDARD_EMOJI_SHORTCODES.find((e) => e.code === clean)
  return hit ? hit.glyph : null
}
