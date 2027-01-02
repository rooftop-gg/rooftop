/** The emoji offered without typing: six under every message, and a searchable Unicode 16.0 board for the rest. */
import rawCatalog from '../../../shared/emoji-catalog.json'

export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🔥']
/** Until one has used others, the board starts on these, as the desktop app does (rooftop-core's store). */
export const STARTING = ['😂', '🔥', '❤️', '👍', '🎉', '👀', '🫡', '💀']
/**
 * The emoji of `assets/emojis/often.webp`, in its order: one small sheet, so a 👍 under a line does not fetch a megabyte
 * of hands, nor the tabs of the board nine sheets. First the nine tabs, then what the app offers by itself, the ten most
 * used in the world (Unicode, 2021), usual answers, and the events beside the rooms. After a change here or in a sheet:
 * `bun tools/emoji-often.mjs`, and `EMOJI_SPRITE_VERSION` raised, or a browser would keep the sheet of the old order.
 */
export const OFTEN = [
  '😀', '👋', '🐶', '🍕', '✈️', '🎮', '💡', '❤️', '🇫🇷',
  '😂', '🔥', '👍', '🎉', '👀', '🫡',
  '💀', '😮', '😢', '🤣', '😭', '🙏', '😘', '🥰', '😍', '😊', '😅', '😉', '😎', '🤔', '🥺', '😱',
  '😡', '🤯', '👏', '🙌', '💪', '👌', '🤝', '✅', '❌', '💯', '✨', '🚀', '🏆', '👑', '📅', '🔴', '📍',
]

export interface EmojiEntry {
  readonly glyph: string
  /** Pre-normalized lowercase ASCII space-separated FR + EN keywords. */
  readonly keywords: string
}

export interface EmojiCategory {
  readonly id: string
  readonly icon: string
  readonly fr: string
  readonly en: string
  readonly emojis: readonly EmojiEntry[]
}

type RawCategory = readonly [
  id: string,
  icon: string,
  fr: string,
  en: string,
  entries: readonly (readonly [glyph: string, keywords: string])[],
]

/** Full Unicode 16.0 emoji catalog loaded from the single shared `shared/emoji-catalog.json`. */
export const EMOJI_CATEGORIES: readonly EmojiCategory[] = (rawCatalog as unknown as readonly RawCategory[]).map(
  ([id, icon, fr, en, entries]) => ({
    id,
    icon,
    fr,
    en,
    emojis: entries.map(([glyph, keywords]) => ({ glyph, keywords })),
  }),
)

/** Normalize a query for accent-insensitive, case-insensitive emoji matching. */
export function normalizeEmojiQuery(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[:_-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Search the Unicode emoji catalog by FR/EN keywords or raw glyph. */
export function searchUnicodeEmojis(query: string): EmojiEntry[] {
  const trimmed = query.trim()
  if (!trimmed) return []
  const normQ = normalizeEmojiQuery(trimmed)
  const tokens = normQ ? normQ.split(' ') : []

  const ranked: Array<{ rank: number; seq: number; entry: EmojiEntry }> = []
  let seq = 0
  for (const cat of EMOJI_CATEGORIES) {
    for (const entry of cat.emojis) {
      seq += 1
      if (entry.glyph === trimmed) {
        ranked.push({ rank: 0, seq, entry })
        continue
      }
      if (!tokens.length) continue
      // Catalog keywords are pre-normalized lowercase ASCII space-separated words.
      const kw = entry.keywords
      const allMatch = tokens.every((tok) => entry.glyph.includes(tok) || kw.includes(tok))
      if (!allMatch) continue
      const words = kw.split(' ')
      const rank =
        tokens.length === 1 && words[0] === tokens[0]
          ? 1
          : tokens.length === 1 && words.some((w) => w === tokens[0])
            ? 2
            : tokens.every((tok) => words.some((w) => w.startsWith(tok)))
              ? 3
              : 4
      ranked.push({ rank, seq, entry })
    }
  }
  ranked.sort((a, b) => a.rank - b.rank || a.seq - b.seq)
  return ranked.map((r) => r.entry)
}

/** Check if a custom server emoji name matches the user's query (accepts optional `:name:`). */
export function matchesCustomEmojiQuery(name: string, query: string): boolean {
  const trimmed = query.trim()
  if (!trimmed) return true
  const normQ = normalizeEmojiQuery(trimmed)
  const tokens = normQ ? normQ.split(' ') : []
  if (!tokens.length) return true
  const normName = normalizeEmojiQuery(name)
  const compactName = normName.replace(/\s+/g, '')
  return tokens.every((tok) => normName.includes(tok) || compactName.includes(tok))
}

/** A message that is one to three emoji and nothing else: shown large, as people mean it. */
export const onlyEmoji = (text: string): boolean =>
  text.length <= 40 && /^(?:\s*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}{2})(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*\s*){1,3}$/u.test(text)
