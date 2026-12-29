/**
 * What is typed in the search field, read the same way everywhere: words and "exact phrases" to find, and filters in
 * French or English (de:/from:, dans:/in:, mentions:/mentionne:, épinglé:/pinned:, avec:/has:, avant:/before:,
 * après:/after:, pendant:/during:). A word is found whole (« gutter » never brings « gut »), upper or lower case, with
 * or without accents.
 */
export type SearchHas = 'file' | 'image' | 'video' | 'audio' | 'link' | 'embed'
export type SearchSort = 'newest' | 'oldest'

export interface SearchQuery {
  /** Words and phrases, all to be found. A phrase is its words in that order. */
  words: string[]
  from?: string
  in?: string
  mentions?: string
  pinned?: boolean
  has?: SearchHas
  /** Written from this moment (ms, included)… */
  since?: number
  /** …until this one (ms, left out). */
  until?: number
}

export const SEARCH_PAGE = 25

const KEYS: Record<string, 'from' | 'in' | 'mentions' | 'pinned' | 'has' | 'before' | 'after' | 'during'> = {
  de: 'from', from: 'from',
  dans: 'in', in: 'in',
  mentions: 'mentions', mention: 'mentions', mentionne: 'mentions', mentionné: 'mentions',
  pinned: 'pinned', épinglé: 'pinned', epingle: 'pinned', épinglés: 'pinned', epingles: 'pinned',
  avec: 'has', has: 'has',
  avant: 'before', before: 'before',
  après: 'after', apres: 'after', after: 'after',
  pendant: 'during', during: 'during',
}
const HAS: Record<string, SearchHas> = {
  fichier: 'file', fichiers: 'file', file: 'file', files: 'file',
  image: 'image', images: 'image', photo: 'image', photos: 'image',
  vidéo: 'video', vidéos: 'video', video: 'video', videos: 'video',
  audio: 'audio', audios: 'audio',
  lien: 'link', liens: 'link', link: 'link', links: 'link',
  embed: 'embed', embeds: 'embed',
}
const PINNED: Record<string, boolean> = {
  true: true, oui: true, yes: true, '1': true,
  false: false, non: false, no: false, '0': false,
}

/** A day, a month or a year typed (2026-12-10, 10/12/2026, 2026-12, 12/2026, 2026), as the span it covers in local time. */
export function dateSpan(typed: string): { from: number; to: number } | null {
  let year: number, month: number | undefined, day: number | undefined
  const iso = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(typed)
  const fr = /^(?:(\d{1,2})\/)?(\d{1,2})\/(\d{4})$/.exec(typed)
  if (iso) [year, month, day] = [Number(iso[1]), iso[2] ? Number(iso[2]) : undefined, iso[3] ? Number(iso[3]) : undefined]
  else if (fr) [year, month, day] = [Number(fr[3]), Number(fr[2]), fr[1] ? Number(fr[1]) : undefined]
  else return null
  if (month !== undefined && (month < 1 || month > 12)) return null
  if (day !== undefined && (day < 1 || day > 31)) return null
  const from = new Date(year, (month ?? 1) - 1, day ?? 1)
  if (day !== undefined && from.getDate() !== day) return null
  const to = day !== undefined ? new Date(year, month! - 1, day + 1) : month !== undefined ? new Date(year, month, 1) : new Date(year + 1, 0, 1)
  return { from: from.getTime(), to: to.getTime() }
}

/**
 * Read a search: filters it knows are taken out, the rest is words (a filter it cannot read stays a word).
 * Also reports which entries in `query.words` were explicitly quoted (`exact[i] === true`) so callers can
 * match unquoted terms by prefix/sub-token and quoted terms strictly whole-word / exact phrase.
 */
export function parseSearchTerms(typed: string): { query: SearchQuery; exact: boolean[] } {
  const query: SearchQuery = { words: [] }
  const exact: boolean[] = []
  const text = typed.replace(/[\u201c\u201d\u00ab\u00bb]/g, '"')
  const parts = /(?:([\p{L}]+):)?(?:"([^"]*)"?|(\S+))/gu
  for (const found of text.matchAll(parts)) {
    const key = found[1] ? KEYS[found[1].toLowerCase()] : undefined
    const quoted = found[2] !== undefined
    const value = (found[2] ?? found[3] ?? '').trim()
    if (found[1] && !key) {
      // Not a filter: « 12:30 » or « http://… », taken as it was typed.
      const whole = found[0].replace(/"/g, '').trim()
      if (whole) { query.words.push(whole); exact.push(false) }
      continue
    }
    if (!key) {
      if (value) { query.words.push(value); exact.push(quoted) }
      continue
    }
    if (!value) continue
    if (key === 'from') query.from = value.replace(/^@/, '')
    else if (key === 'in') query.in = value.replace(/^#/, '')
    else if (key === 'mentions') query.mentions = value.replace(/^@/, '')
    else if (key === 'pinned') {
      const pinned = PINNED[value.toLowerCase()]
      if (pinned !== undefined) query.pinned = pinned
      else { query.words.push(found[0]); exact.push(false) }
    } else if (key === 'has') {
      const has = HAS[value.toLowerCase()]
      if (has) query.has = has
      else { query.words.push(found[0]); exact.push(false) }
    } else {
      const span = dateSpan(value)
      if (!span) { query.words.push(found[0]); exact.push(false); continue }
      if (key === 'before') query.until = Math.min(query.until ?? Infinity, span.from)
      else if (key === 'after') query.since = Math.max(query.since ?? 0, span.to)
      else { query.since = Math.max(query.since ?? 0, span.from); query.until = Math.min(query.until ?? Infinity, span.to) }
    }
  }
  return { query, exact }
}

/** Read a search: filters it knows are taken out, the rest is words (a filter it cannot read stays a word). */
export function parseSearch(typed: string): SearchQuery {
  return parseSearchTerms(typed).query
}

/** Whether a search asks for anything at all. */
export const searchAsks = (query: SearchQuery): boolean =>
  query.words.length > 0
  || !!query.from
  || !!query.in
  || !!query.mentions
  || query.pinned !== undefined
  || !!query.has
  || query.since !== undefined
  || query.until !== undefined

export type SearchSuggestContext =
  | { kind: 'empty'; replaceStart: number; replaceEnd: number }
  | { kind: 'member'; key: string; query: string; replaceStart: number; replaceEnd: number }
  | { kind: 'channel'; key: string; query: string; replaceStart: number; replaceEnd: number }
  | { kind: 'has'; key: string; query: string; replaceStart: number; replaceEnd: number }
  | { kind: 'pinned'; key: string; query: string; replaceStart: number; replaceEnd: number }

/**
 * Inspect what the user is currently typing at `cursor` (defaults to end of `input`) to power
 * search filter autocomplete:
 * - empty input -> quick filter suggestions
 * - `de:`/`from:`/`mentions:`/`mentionne:` -> member picker
 * - `dans:`/`in:` -> channel picker
 * - `avec:`/`has:` -> media/attachment type picker
 * - `épinglé:`/`epingle:`/`pinned:` -> boolean picker
 */
export function searchAutocompleteContext(input: string, cursor = input.length): SearchSuggestContext | null {
  const pos = Math.max(0, Math.min(cursor, input.length))
  if (!input.trim()) return { kind: 'empty', replaceStart: 0, replaceEnd: input.length }
  const before = input.slice(0, pos)
  // Find the active filter token immediately preceding the cursor, supporting quoted values like `de:"Jean `.
  const match = /(?:^|\s)([\p{L}]+):(?:"([^"]*)|(\S*))$/u.exec(before)
  if (!match) return null
  const rawKey = match[1]!
  const keyKind = KEYS[rawKey.toLowerCase()]
  if (!keyKind) return null
  const leadingSpace = match[0].startsWith(' ') || /^\s/.test(match[0]) ? 1 : 0
  const replaceStart = match.index + leadingSpace
  const replaceEnd = pos
  const rawValue = match[2] ?? match[3] ?? ''
  if (keyKind === 'from' || keyKind === 'mentions') {
    return { kind: 'member', key: rawKey, query: rawValue.replace(/^@/, ''), replaceStart, replaceEnd }
  }
  if (keyKind === 'in') {
    return { kind: 'channel', key: rawKey, query: rawValue.replace(/^#/, ''), replaceStart, replaceEnd }
  }
  if (keyKind === 'has') {
    return { kind: 'has', key: rawKey, query: rawValue, replaceStart, replaceEnd }
  }
  if (keyKind === 'pinned') {
    return { kind: 'pinned', key: rawKey, query: rawValue, replaceStart, replaceEnd }
  }
  return null
}

/** Format a filter value (quoting it if it contains whitespace). */
export const formatFilterValue = (value: string): string =>
  /\s/.test(value) ? `"${value.replace(/"/g, '')}"` : value

/** Replace `[replaceStart, replaceEnd)` in `input` with `insert` and return the new text and cursor. */
export function applySearchSuggestion(
  input: string,
  replaceStart: number,
  replaceEnd: number,
  insert: string,
): { value: string; cursor: number } {
  const head = input.slice(0, replaceStart)
  const tail = input.slice(replaceEnd)
  const needsSpace = !insert.endsWith(':') && !insert.endsWith(' ') && (!tail || !/^\s/.test(tail))
  const piece = needsSpace ? `${insert} ` : insert
  const value = `${head}${piece}${tail}`
  return { value, cursor: head.length + piece.length }
}

const SEARCH_META_MAX = 4096

/**
 * Expand a filename, URL, or embed text into searchable tokens (preserving original text plus
 * punctuation-split and camelCase-split tokens so `doc` finds `mon_doc_v2.pdf` and `myDoc.pdf`).
 */
export function tokenizeSearchFragment(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const seen = new Set<string>()
  const out: string[] = []
  const push = (tok: string): void => {
    const clean = tok.trim()
    if (!clean) return
    const key = clean.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(clean)
  }
  push(trimmed)
  // Split on non-alphanumeric separators (underscores, dashes, dots, slashes, etc.)
  for (const part of trimmed.split(/[^\p{L}\p{N}]+/u)) {
    if (!part) continue
    push(part)
    // Split camelCase / PascalCase and letter-digit boundaries (`myDocV2` -> `my`, `Doc`, `V`, `2`).
    const camel = part
      .replace(/([\p{Ll}\p{N}])([\p{Lu}])/gu, '$1 $2')
      .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, '$1 $2')
      .replace(/([\p{L}])([\p{N}])/gu, '$1 $2')
      .replace(/([\p{N}])([\p{L}])/gu, '$1 $2')
    if (camel !== part) {
      for (const sub of camel.split(/\s+/)) push(sub)
    }
  }
  return out.join(' ')
}

/** Extract bounded searchable metadata from non-E2EE attachments and embeds (never raw JSON keys or IDs). */
export function buildSearchMeta(
  files?: ReadonlyArray<{ name?: string | null; alt?: string | null }> | null,
  embeds?: ReadonlyArray<{
    title?: string | null
    description?: string | null
    author?: string | null
    footer?: string | null
    url?: string | null
    fields?: ReadonlyArray<{ name?: string | null; value?: string | null }> | null
  }> | null,
): string {
  const chunks: string[] = []
  let len = 0
  const add = (raw?: string | null): void => {
    if (!raw || len >= SEARCH_META_MAX) return
    const expanded = tokenizeSearchFragment(raw)
    if (!expanded) return
    const room = SEARCH_META_MAX - len
    const slice = expanded.length > room ? expanded.slice(0, room) : expanded
    chunks.push(slice)
    len += slice.length + 1
  }
  if (files?.length) {
    for (const f of files) {
      add(f.name)
      add(f.alt)
    }
  }
  if (embeds?.length) {
    for (const e of embeds) {
      add(e.title)
      add(e.description)
      add(e.author)
      add(e.footer)
      add(e.url)
      if (e.fields?.length) {
        for (const fld of e.fields) {
          add(fld.name)
          add(fld.value)
        }
      }
    }
  }
  return chunks.join(' ').trim().slice(0, SEARCH_META_MAX)
}

/**
 * A search's words as SQLite FTS5 wants them:
 * - Quoted terms (`exact[i] === true`): exact whole words / phrase in order (`"pierre de foyer"`).
 * - Unquoted terms: split on punctuation and prefix-matched (`"doc"*`, `"roadmap"* "v2"* "pdf"*`).
 */
export function ftsMatch(words: readonly string[], exact?: readonly boolean[]): string {
  const clauses: string[] = []
  for (let i = 0; i < words.length; i += 1) {
    const raw = words[i]!
    const tokens = raw.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    if (!tokens.length) continue
    if (exact?.[i]) {
      clauses.push(`"${tokens.join(' ').replace(/"/g, '""')}"`)
    } else {
      for (const tok of tokens) {
        clauses.push(`"${tok.replace(/"/g, '""')}"*`)
      }
    }
  }
  return clauses.join(' ')
}

/** Fold for comparing words to text: lower case, no accents. */
export const foldWord = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Check whether `text` matches a single search word/phrase (case & accent insensitive).
 * Quoted terms (`exact === true`) enforce whole-word boundaries; unquoted terms match prefixes
 * and filename/camelCase sub-tokens.
 */
export function matchesSearchWord(text: string, word: string, exact = false): boolean {
  const tokens = foldWord(word).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (!tokens.length) return true
  const folded = foldWord(text)
  const isWord = (c: string | undefined): boolean => !!c && /[\p{L}\p{N}]/u.test(c)
  if (exact) {
    const pattern = new RegExp(tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+'), 'gu')
    for (const m of folded.matchAll(pattern)) {
      const start = m.index, end = start + m[0].length
      if (!isWord(folded[start - 1]) && !isWord(folded[end])) return true
    }
    return false
  }
  return tokens.every((tok) => folded.includes(tok))
}

/**
 * Where a search's words are in a text, to light them up (case and accents aside).
 * Ranges of UTF-16 code units, in order, not overlapping.
 * Defaults to whole-word matching; pass `{ prefix: true, exact }` to also highlight prefix/filename matches.
 */
export function searchHits(
  text: string,
  words: readonly string[],
  opts?: { prefix?: boolean; exact?: readonly boolean[] },
): { start: number; end: number }[] {
  // Each character of the text, folded alone, with where it came from.
  const map: number[] = []
  let folded = ''
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i)!)
    const f = foldWord(ch)
    for (let k = 0; k < f.length; k++) map.push(i)
    folded += f
    i += ch.length
  }
  map.push(text.length)
  const isWord = (c: string | undefined): boolean => !!c && /[\p{L}\p{N}]/u.test(c)
  const isCamelStart = (idx: number): boolean => {
    if (idx <= 0) return false
    const origAt = text[map[idx]!]
    const origPrev = text[map[idx - 1]!]
    if (!origAt || !origPrev) return false
    return /[\p{Lu}]/u.test(origAt) && /[\p{Ll}\p{N}]/u.test(origPrev)
  }
  const hits: { start: number; end: number }[] = []
  const allowPrefix = opts?.prefix === true
  for (let wi = 0; wi < words.length; wi += 1) {
    const word = words[wi]!
    const tokens = foldWord(word).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    if (!tokens.length) continue
    const requireWhole = !allowPrefix || opts?.exact?.[wi] === true
    // A phrase: its words in order, anything that is not a word between them.
    const pattern = new RegExp(tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}]+'), 'gu')
    for (const m of folded.matchAll(pattern)) {
      const start = m.index, end = start + m[0].length
      if (requireWhole) {
        if (isWord(folded[start - 1]) || isWord(folded[end])) continue
      } else {
        if (isWord(folded[start - 1]) && !isCamelStart(start)) continue
      }
      hits.push({ start: map[start]!, end: map[end] ?? text.length })
    }
  }
  hits.sort((a, b) => a.start - b.start)
  const out: { start: number; end: number }[] = []
  for (const hit of hits) {
    const last = out[out.length - 1]
    if (last && hit.start < last.end) last.end = Math.max(last.end, hit.end)
    else out.push({ ...hit })
  }
  return out
}
