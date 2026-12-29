/** What a message, a name, an about, a site, the rules, a topic or a custom emoji may hold, cleaned the same everywhere. */

export const NAME_MAX = 32

/** Normalize line endings, reject whitespace-only input, preserve leading indent on multiline pastes. */
export function cleanMessageText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const norm = raw.replace(/\r\n?/g, '\n')
  if (!norm.trim()) return ''
  return norm.includes('\n')
    ? norm.replace(/^(?:[ \t]*\n)+/, '').replace(/[ \t\n]+$/, '')
    : norm.trim()
}

/** A custom emoji uploaded to a server (max 50 per server, rendered inline via `:name:`). */
export interface CustomEmoji {
  id: string
  name: string
  fileId: string
  createdBy: string
  createdAt: number
}

export const CUSTOM_EMOJIS_MAX = 50

export const CUSTOM_EMOJI_NAME_RE = /^[a-z0-9_]{2,32}$/

export const CUSTOM_EMOJI_TOKEN_RE = /^:([a-z0-9_]{2,32}):$/

/** Normalize and validate a custom emoji shortcode name (`[a-z0-9_]{2,32}`), or empty string if invalid. */
export const cleanCustomEmojiName = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.trim().replace(/^:+|:+$/g, '').toLowerCase()
  return CUSTOM_EMOJI_NAME_RE.test(cleaned) ? cleaned : ''
}

/** Extract the custom emoji name from a `:name:` reaction/inline token, or null if not a custom emoji token. */
export const customEmojiTokenName = (raw: string): string | null => {
  const m = CUSTOM_EMOJI_TOKEN_RE.exec(raw)
  return m ? m[1]! : null
}

/** A name as the server keeps it: trimmed, inner spaces collapsed, cut to NAME_MAX. '' is refused. */
export const cleanName = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : ''

/** The longest sentence a server says about itself. */
export const ABOUT_MAX = 140

/** A half of an emoji left alone: no app reads it (the desktop app's JSON refuses the whole message). */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/**
 * `text` in at most `max` UTF-16 units, cut between two characters as one sees them (an emoji of
 * several pieces stays whole or goes), never through one; a half left alone becomes \uFFFD.
 */
export const cutText = (text: string, max: number): string => {
  const whole = text.replace(LONE_HALF, '\uFFFD')
  if (whole.length <= max) return whole
  const Segmenter = (Intl as { Segmenter?: new (lang?: string, options?: { granularity: 'grapheme' }) => { segment: (s: string) => Iterable<{ segment: string }> } }).Segmenter
  const pieces = Segmenter ? Array.from(new Segmenter(undefined, { granularity: 'grapheme' }).segment(whole), (one) => one.segment) : Array.from(whole)
  let out = ''
  for (const piece of pieces) {
    if (out.length + piece.length > max) break
    out += piece
  }
  return out
}

/** That sentence as the server keeps it: one line, cut to ABOUT_MAX. '' means none. */
export const cleanAbout = (raw: unknown): string =>
  typeof raw === 'string' ? cutText(raw.replace(/\s+/g, ' ').trim(), ABOUT_MAX).trimEnd() : ''

/** The longest address a server links as its site. */
export const SITE_MAX = 200

/**
 * A site as the server keeps it: `https://` and a host only (added when left out), with nobody's
 * name before an `@`, in its canonical form (the host in punycode, a final dot dropped). '' means
 * none, null is not an address. The desktop app checks the same (clients/desktop/src/ui/server_card.rs).
 */
export const cleanSite = (raw: unknown): string | null => {
  if (typeof raw !== 'string') return null
  const typed = raw.trim()
  if (!typed) return ''
  if (/\s/.test(typed)) return null
  // A scheme of its own must be https://; `https:example.org`, `javascript:` or `mailto:` are not a site.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? !/^https:\/\//i.test(typed) : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(typed)) return null
  let url: URL
  try {
    url = new URL(/^https:\/\//i.test(typed) ? typed : `https://${typed}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null
  const host = url.hostname.replace(/\.$/, '')
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null
  url.hostname = host
  return url.href.length > SITE_MAX ? null : url.href
}

/** How many rules a server writes, and the longest one. */
export const RULES_MAX = 10

export const RULE_MAX = 200

/** Rules as the server keeps them: one line each, empty ones dropped, RULES_MAX at most. */
export const cleanRules = (raw: unknown): string[] =>
  Array.isArray(raw)
    ? raw
      .map((rule) => (typeof rule === 'string' ? cutText(rule.replace(/\s+/g, ' ').trim(), RULE_MAX).trimEnd() : ''))
      .filter(Boolean)
      .slice(0, RULES_MAX)
    : []

/** The longest live topic a room carries, IRC-style. */
export const TOPIC_MAX = 120

/** A room topic as the server keeps it: one line, cut to TOPIC_MAX. '' clears it. */
export const cleanTopic = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, TOPIC_MAX) : ''

/** Whether a string is one emoji (standard Unicode with modifiers, keycaps, flags/subdivisions, or a `:custom_name:` server emoji token): what a reaction may be. */
export const isEmoji = (raw: unknown): raw is string =>
  typeof raw === 'string' && (
    (raw.length <= 24 && (
      (/^[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f]+$/u.test(raw) && /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(raw))
      || /^[#*0-9]\ufe0f?\u20e3$/u.test(raw)
      || /^\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}$/u.test(raw)
    ))
    || CUSTOM_EMOJI_TOKEN_RE.test(raw)
  )
