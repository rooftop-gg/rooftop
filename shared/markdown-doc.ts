/**
 * Safe, zero-dependency Markdown document parser for attached `.md` / `.markdown` files in the viewer.
 *
 * Supports headings (H1-H6), paragraphs, fenced code blocks (``` / ~~~), blockquotes, unordered/ordered
 * lists, GFM task lists (`- [ ]` / `- [x]`), GFM pipe tables with column alignment, horizontal rules,
 * inline formatting (**bold**, __bold__, *italic*, _italic_, ***bold italic***, ~~strike~~, `code`),
 * safe links (`http:`, `https:`, `mailto:`), bare autolinks, and safe non-fetching image captions (`![alt](url)`).
 *
 * Security invariants:
 * - Never interprets raw HTML (`<script>`, `<img onerror>`, `<iframe`, etc. stay literal text).
 * - Never emits unsafe link schemes (`javascript:`, `data:`, `vbscript:`, `file:`, `blob:`).
 * - Never fetches remote images from Markdown documents (prevents IP tracking / SSRF beacons).
 * - Strictly linear-time bounded scanning (no backtracking regexes on untrusted input).
 *
 * The native apps implement the exact same rules (`clients/desktop/crates/rooftop-core/src/markdown_doc.rs`,
 * `clients/ios/.../State/MarkdownDoc.swift`, `clients/android/.../ui/viewer/MarkdownDoc.kt`), verified
 * against `shared/markdown-doc.cases.json`.
 */

export type MdAlign = 'left' | 'center' | 'right'

export type MdInline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'bold' | 'italic' | 'strike'; children: MdInline[] }
  | { kind: 'link'; label: string; href: string }
  | { kind: 'image'; alt: string }

export type MdListItem = {
  indent: number
  marker?: string
  checked?: boolean
  children: MdInline[]
}

export type MdBlock =
  | { kind: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: MdInline[] }
  | { kind: 'paragraph'; children: MdInline[] }
  | { kind: 'code'; lang?: string; text: string }
  | { kind: 'quote'; lines: MdInline[][] }
  | { kind: 'list'; ordered: boolean; items: MdListItem[] }
  | { kind: 'table'; align: MdAlign[]; headers: MdInline[][]; rows: MdInline[][][] }
  | { kind: 'hr' }

/** Whether a viewed file should render as Markdown by default (with a Raw/Rendered toggle). */
export function isMarkdownFile(name?: string | null, mime?: string | null): boolean {
  const cleanMime = (mime ?? '').split(';')[0]!.trim().toLowerCase()
  if (cleanMime === 'text/markdown' || cleanMime === 'text/x-markdown') return true
  const trimmed = (name ?? '').trim()
  const dot = trimmed.lastIndexOf('.')
  if (dot <= 0 || dot >= trimmed.length - 1) return false
  const ext = trimmed.slice(dot + 1).toLowerCase()
  return ext === 'md' || ext === 'markdown'
}

/** Only safe external schemes may become clickable links. */
export function safeMarkdownHref(raw: string): string | null {
  let href = raw.trim()
  if (href.startsWith('<') && href.endsWith('>') && href.length > 2) href = href.slice(1, -1).trim()
  if (!href || /[\x00-\x20\x7f]/.test(href)) return null
  if (/^(https?:\/\/|mailto:)/i.test(href)) return href
  return null
}

const SPACE = /\s/
const WORD = /[\p{L}\p{N}]/u
const INLINE_URL = /^https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*/i
const ESCAPABLE = /^[\\`*_{}[\]()#+\-.!|>~]/

function trimTrailingUrlPunct(url: string): string {
  let end = url.length
  while (end > 0) {
    const ch = url[end - 1]!
    if (ch === '.' || ch === ',' || ch === ';' || ch === ':' || ch === '!' || ch === '?') { end -= 1; continue }
    if (ch === ')') {
      let open = 0, close = 0
      for (let i = 0; i < end; i += 1) {
        if (url[i] === '(') open += 1
        else if (url[i] === ')') close += 1
      }
      if (close > open) { end -= 1; continue }
    }
    break
  }
  return url.slice(0, end)
}

function findClosing(text: string, sign: string, from: number): number {
  for (let at = text.indexOf(sign, from); at !== -1; at = text.indexOf(sign, at + 1)) {
    if (at === from || SPACE.test(text[at - 1]!)) continue
    if (sign.length === 1 && (text[at + 1] === sign || text[at - 1] === sign)) continue
    if (sign === '_' && WORD.test(text[at + 1] ?? '')) continue
    if (text[at - 1] === '\\') continue
    return at
  }
  return -1
}

/** Find matching `]` for `[` at `start`, skipping escaped brackets and inline code spans. */
function findBracketEnd(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!
    if (ch === '\\') { i += 1; continue }
    if (ch === '`') {
      const end = text.indexOf('`', i + 1)
      if (end > i) { i = end; continue }
    }
    if (ch === '[') depth += 1
    else if (ch === ']') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

/** Find matching `)` for `(` at `start`, handling one level of balanced parentheses in URLs. */
function findParenEnd(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!
    if (ch === '\\') { i += 1; continue }
    if (ch === '\n' || ch === '\r') return -1
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

const MARKS: { sign: string; kind: 'bold' | 'italic' | 'strike' }[] = [
  { sign: '**', kind: 'bold' },
  { sign: '__', kind: 'bold' },
  { sign: '~~', kind: 'strike' },
  { sign: '*', kind: 'italic' },
  { sign: '_', kind: 'italic' },
]

export function parseMarkdownInline(text: string, depth = 0): MdInline[] {
  const out: MdInline[] = []
  let plain = ''
  const flush = (): void => { if (plain) { out.push({ kind: 'text', text: plain }); plain = '' } }
  let at = 0
  while (at < text.length) {
    const ch = text[at]!
    const rest = text.slice(at)
    if (ch === '\\' && at + 1 < text.length && ESCAPABLE.test(text[at + 1]!)) {
      plain += text[at + 1]
      at += 2
      continue
    }
    if (ch === '`') {
      let run = 1
      while (text[at + run] === '`') run += 1
      const needle = '`'.repeat(run)
      const close = text.indexOf(needle, at + run)
      if (close > at + run && text[close + run] !== '`') {
        flush()
        let inner = text.slice(at + run, close)
        if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim()) inner = inner.slice(1, -1)
        out.push({ kind: 'code', text: inner })
        at = close + run
        continue
      }
      plain += needle
      at += run
      continue
    }
    // Safe non-fetching image: ![alt](url) -> renders caption only, never loads external URL.
    if (ch === '!' && text[at + 1] === '[') {
      const endBracket = findBracketEnd(text, at + 1)
      if (endBracket !== -1 && text[endBracket + 1] === '(') {
        const endParen = findParenEnd(text, endBracket + 1)
        if (endParen !== -1) {
          flush()
          const alt = text.slice(at + 2, endBracket).trim()
          out.push({ kind: 'image', alt: alt || 'image' })
          at = endParen + 1
          continue
        }
      }
    }
    // Markdown link: [label](url "optional title")
    if (ch === '[') {
      const endBracket = findBracketEnd(text, at)
      if (endBracket !== -1 && text[endBracket + 1] === '(') {
        const endParen = findParenEnd(text, endBracket + 1)
        if (endParen !== -1) {
          const label = text.slice(at + 1, endBracket).trim()
          const destRaw = text.slice(endBracket + 2, endParen).trim()
          // Strip optional quoted title after URL: (https://example.com "Title")
          const dest = destRaw.startsWith('<')
            ? destRaw.slice(0, destRaw.indexOf('>') + 1)
            : (destRaw.split(/\s+/)[0] ?? '')
          const safe = safeMarkdownHref(dest)
          if (safe) {
            flush()
            out.push({ kind: 'link', label: label || safe, href: safe })
            at = endParen + 1
            continue
          }
          // Unsafe scheme (javascript:, data:, etc.): degrade to literal label text without executing.
          plain += label || destRaw
          at = endParen + 1
          continue
        }
      }
    }
    // Bare https:// or http:// autolink
    if ((ch === 'h' || ch === 'H') && (at === 0 || !WORD.test(text[at - 1]!))) {
      const m = INLINE_URL.exec(rest)
      if (m) {
        const clean = trimTrailingUrlPunct(m[0])
        const safe = safeMarkdownHref(clean)
        if (safe) {
          flush()
          out.push({ kind: 'link', label: safe, href: safe })
          at += clean.length
          continue
        }
      }
    }
    if (depth < 4) {
      if (rest.startsWith('***') && !SPACE.test(text[at + 3] ?? ' ')) {
        const end = findClosing(text, '***', at + 3)
        if (end !== -1) {
          flush()
          out.push({ kind: 'bold', children: [{ kind: 'italic', children: parseMarkdownInline(text.slice(at + 3, end), depth + 1) }] })
          at = end + 3
          continue
        }
      }
      const mark = MARKS.find((m) => rest.startsWith(m.sign))
      if (
        mark
        && !SPACE.test(text[at + mark.sign.length] ?? ' ')
        && !(mark.sign === '_' && at > 0 && WORD.test(text[at - 1]!))
      ) {
        const end = findClosing(text, mark.sign, at + mark.sign.length)
        if (end !== -1) {
          flush()
          out.push({ kind: mark.kind, children: parseMarkdownInline(text.slice(at + mark.sign.length, end), depth + 1) })
          at = end + mark.sign.length
          continue
        }
      }
      if (mark) {
        plain += mark.sign
        at += mark.sign.length
        continue
      }
    }
    plain += ch
    at += 1
  }
  flush()
  return out
}

const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/
const HR_RE = /^ {0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*([A-Za-z0-9_+#.-]{1,24})?.*$/
const QUOTE_RE = /^ {0,3}> ?(.*)$/
const UNORDERED_RE = /^( *)[-*+][ \t]+(.+)$/
const ORDERED_RE = /^( *)(\d{1,4}[.)])[ \t]+(.+)$/
const TASK_RE = /^\[([ xX])\][ \t]+(.*)$/

function splitTableRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.includes('|')) return null
  let inner = trimmed
  if (inner.startsWith('|')) inner = inner.slice(1)
  if (inner.endsWith('|') && !inner.endsWith('\\|')) inner = inner.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!
    if (ch === '\\' && inner[i + 1] === '|') { cur += '|'; i += 1; continue }
    if (ch === '|') { cells.push(cur.trim()); cur = ''; continue }
    cur += ch
  }
  cells.push(cur.trim())
  return cells.length >= 2 ? cells : null
}

function parseTableSeparator(line: string, expectedCols: number): MdAlign[] | null {
  const cells = splitTableRow(line)
  if (!cells || cells.length !== expectedCols) return null
  const align: MdAlign[] = []
  for (const raw of cells) {
    if (!/^:?-{3,}:?$/.test(raw)) return null
    const left = raw.startsWith(':')
    const right = raw.endsWith(':')
    align.push(left && right ? 'center' : right ? 'right' : 'left')
  }
  return align
}

function isBlockStart(line: string, nextLine: string | undefined): boolean {
  if (!line.trim()) return true
  if (HEADING_RE.test(line) || HR_RE.test(line) || FENCE_OPEN_RE.test(line) || QUOTE_RE.test(line)) return true
  if (UNORDERED_RE.test(line) || ORDERED_RE.test(line)) return true
  if (nextLine !== undefined) {
    const header = splitTableRow(line)
    if (header && parseTableSeparator(nextLine, header.length)) return true
  }
  return false
}

/** Parse a complete Markdown document into safe structured blocks. */
export function parseMarkdownDoc(raw: string): MdBlock[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const rawLines = text.split('\n')
  const out: MdBlock[] = []
  let i = 0

  while (i < rawLines.length) {
    const line = rawLines[i]!
    if (!line.trim()) { i += 1; continue }

    // 1. Fenced code block (``` or ~~~)
    const fence = FENCE_OPEN_RE.exec(line)
    if (fence) {
      const marker = fence[1]!
      const fenceChar = marker[0]!
      const fenceLen = marker.length
      const lang = fence[2]
      const body: string[] = []
      i += 1
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`)
      while (i < rawLines.length && !closeRe.test(rawLines[i]!)) {
        body.push(rawLines[i]!)
        i += 1
      }
      if (i < rawLines.length) i += 1
      out.push({ kind: 'code', ...(lang ? { lang } : {}), text: body.join('\n') })
      continue
    }

    // 2. Horizontal rule (must check before unordered list so `---` / `* * *` isn't a list)
    if (HR_RE.test(line)) {
      out.push({ kind: 'hr' })
      i += 1
      continue
    }

    // 3. Heading H1..H6
    const heading = HEADING_RE.exec(line)
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6
      out.push({ kind: 'heading', level, children: parseMarkdownInline(heading[2]!.trim()) })
      i += 1
      continue
    }

    // 4. GFM Table (header + separator + 0..N rows)
    const headerCells = splitTableRow(line)
    const align = headerCells && i + 1 < rawLines.length ? parseTableSeparator(rawLines[i + 1]!, headerCells.length) : null
    if (headerCells && align) {
      const headers = headerCells.map((cell) => parseMarkdownInline(cell))
      const rows: MdInline[][][] = []
      i += 2
      while (i < rawLines.length && rawLines[i]!.trim()) {
        const rowCells = splitTableRow(rawLines[i]!)
        if (!rowCells) break
        const padded = Array.from({ length: headerCells.length }, (_, idx) => parseMarkdownInline(rowCells[idx] ?? ''))
        rows.push(padded)
        i += 1
      }
      out.push({ kind: 'table', align, headers, rows })
      continue
    }

    // 5. Blockquote (consecutive `>` lines)
    if (QUOTE_RE.test(line)) {
      const qLines: MdInline[][] = []
      while (i < rawLines.length) {
        const qm = QUOTE_RE.exec(rawLines[i]!)
        if (!qm) break
        qLines.push(parseMarkdownInline(qm[1]!.trim()))
        i += 1
      }
      out.push({ kind: 'quote', lines: qLines })
      continue
    }

    // 6. Unordered / Ordered / Task list
    const u0 = UNORDERED_RE.exec(line)
    const o0 = !u0 ? ORDERED_RE.exec(line) : null
    if (u0 || o0) {
      const ordered = !!o0
      const items: MdListItem[] = []
      while (i < rawLines.length) {
        const cur = rawLines[i]!
        if (!cur.trim() || HR_RE.test(cur)) break
        const um = !ordered ? UNORDERED_RE.exec(cur) : null
        const om = ordered ? ORDERED_RE.exec(cur) : null
        if (!um && !om) break
        if (um) {
          const indent = Math.min(3, Math.floor(um[1]!.length / 2))
          const body = um[2]!
          const tm = TASK_RE.exec(body)
          if (tm) {
            items.push({ indent, checked: tm[1]!.toLowerCase() === 'x', children: parseMarkdownInline(tm[2]!) })
          } else {
            items.push({ indent, children: parseMarkdownInline(body) })
          }
        } else if (om) {
          const indent = Math.min(3, Math.floor(om[1]!.length / 2))
          items.push({ indent, marker: om[2]!, children: parseMarkdownInline(om[3]!) })
        }
        i += 1
      }
      out.push({ kind: 'list', ordered, items })
      continue
    }

    // 7. Paragraph (consecutive non-block lines joined cleanly)
    const para: string[] = [line.trim()]
    i += 1
    while (i < rawLines.length && !isBlockStart(rawLines[i]!, rawLines[i + 1])) {
      para.push(rawLines[i]!.trim())
      i += 1
    }
    out.push({ kind: 'paragraph', children: parseMarkdownInline(para.join(' ')) })
  }

  return out
}
