/**
 * Discord-compatible dynamic timestamps (`<t:UNIX>` and `<t:UNIX:t|T|d|D|f|F|R>`).
 * Rendered in the reader's local timezone and UI language (FR/EN).
 */

export type TimestampStyle = 't' | 'T' | 'd' | 'D' | 'f' | 'F' | 'R'

export interface ParsedTimestamp {
  raw: string
  unix: number
  style: TimestampStyle
  start: number
  end: number
}

const TIMESTAMP_TEST = /<t:-?\d{1,13}(?::[tTdDfFR])?>/
export const TIMESTAMP_RE = /<t:(-?\d{1,13})(?::([tTdDfFR]))?>/g

/** Fast check for whether a string contains any `<t:...>` dynamic timestamp token. */
export const hasTimestamp = (text: string): boolean => text.includes('<t:') && TIMESTAMP_TEST.test(text)

/** Extract all valid `<t:UNIX[:STYLE]>` tokens from text with their character offsets. */
export function parseTimestamps(text: string): ParsedTimestamp[] {
  if (!text.includes('<t:')) return []
  const out: ParsedTimestamp[] = []
  TIMESTAMP_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = TIMESTAMP_RE.exec(text)) !== null) {
    const unix = Number(match[1])
    if (!Number.isSafeInteger(unix) || Math.abs(unix) > 8_640_000_000_000) continue
    const style = (match[2] as TimestampStyle | undefined) ?? 'f'
    out.push({
      raw: match[0],
      unix,
      style,
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return out
}

function formatRelative(unixSec: number, lang: 'fr' | 'en', nowMs: number): string {
  const diffSec = Math.round(unixSec - nowMs / 1000)
  const abs = Math.abs(diffSec)
  if (abs < 5) return lang === 'fr' ? "à l'instant" : 'just now'
  const locale = lang === 'fr' ? 'fr-FR' : 'en-US'
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  if (abs < 60) return rtf.format(diffSec, 'second')
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute')
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour')
  if (abs < 2_592_000) return rtf.format(Math.round(diffSec / 86400), 'day')
  if (abs < 31_536_000) return rtf.format(Math.round(diffSec / 2_592_000), 'month')
  return rtf.format(Math.round(diffSec / 31_536_000), 'year')
}

/** Format a Unix timestamp (seconds) according to Discord style code in local timezone and language. */
export function formatTimestamp(
  unixSec: number,
  style: TimestampStyle = 'f',
  lang: 'fr' | 'en' = 'fr',
  nowMs: number = Date.now(),
  timeZone?: string,
): string {
  if (!Number.isFinite(unixSec) || Math.abs(unixSec) > 8_640_000_000_000) return String(unixSec)
  if (style === 'R') return formatRelative(unixSec, lang, nowMs)
  const date = new Date(unixSec * 1000)
  if (Number.isNaN(date.getTime())) return String(unixSec)
  const locale = lang === 'fr' ? 'fr-FR' : 'en-US'
  const tz = timeZone ? { timeZone } : {}
  const opts: Intl.DateTimeFormatOptions =
    style === 't' ? { timeStyle: 'short', ...tz }
      : style === 'T' ? { timeStyle: 'medium', ...tz }
        : style === 'd' ? { dateStyle: 'short', ...tz }
          : style === 'D' ? { dateStyle: 'long', ...tz }
            : style === 'F' ? { dateStyle: 'full', timeStyle: 'short', ...tz }
              : { dateStyle: 'long', timeStyle: 'short', ...tz }
  try {
    return new Intl.DateTimeFormat(locale, opts).format(date)
  } catch {
    return date.toLocaleString(locale)
  }
}

/** Full weekday + date + time string used for hover tooltips on dynamic timestamp pills. */
export function formatTimestampTooltip(unixSec: number, lang: 'fr' | 'en' = 'fr', timeZone?: string): string {
  return formatTimestamp(unixSec, 'F', lang, Date.now(), timeZone)
}
