/**
 * Markdown parser for chat messages: **bold**, *italic* or _italic_, ***bold italic***,
 * __underline__, ~~struck~~, `code`, ```lang code blocks```, `#`/`##`/`###` headings, `-#` subtext,
 * unordered (`-`/`*`) & ordered (`1.`) lists, `>` single-line & `>>>` multi-line blockquotes, and ||spoiler||.
 * No masked [text](link) (links always stay visible as written). A sign that does not close stays literal;
 * `\*` escapes punctuation. The native app uses the exact same rules (`clients/desktop/crates/rooftop-core/src/format.rs`) verified against
 * the shared test cases (`shared/format.cases.json`).
 */

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'bold' | 'italic' | 'underline' | 'strike' | 'spoiler'; children: Inline[] }

export type ListItem = {
  indent: number
  marker?: string
  children: Inline[]
}

export type Block =
  | { kind: 'para'; children: Inline[] }
  | { kind: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { kind: 'subtext'; children: Inline[] }
  | { kind: 'list'; ordered: boolean; items: ListItem[] }
  | { kind: 'quote'; children: Inline[] }
  | { kind: 'codeblock'; text: string; lang?: string }

export type CodeTokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type'
export type CodeToken = { kind: CodeTokenKind; text: string }

const URL_AT = /^https?:\/\/[^\s<>]+/i
const MARKS: { sign: string; kind: 'bold' | 'italic' | 'underline' | 'strike' | 'spoiler' }[] = [
  { sign: '**', kind: 'bold' },
  { sign: '__', kind: 'underline' },
  { sign: '~~', kind: 'strike' },
  { sign: '||', kind: 'spoiler' },
  { sign: '*', kind: 'italic' },
  { sign: '_', kind: 'italic' },
]
const SPACE = /\s/
const WORD = /[\p{L}\p{N}]/u

/** Where a sign opened at `from` closes, or -1: not before a space, not empty, `_` only at a word's end. */
function closing(text: string, sign: string, from: number): number {
  for (let at = text.indexOf(sign, from); at !== -1; at = text.indexOf(sign, at + 1)) {
    if (at === from || SPACE.test(text[at - 1]!)) continue
    // « ** » is not two italic stars, nor « __ » two underscores.
    if (sign.length === 1 && (text[at + 1] === sign || text[at - 1] === sign)) continue
    if (sign === '_' && WORD.test(text[at + 1] ?? '')) continue
    if (text[at - 1] === '\\') continue
    return at
  }
  return -1
}

/** The signs inside one line (or a quote's lines): links and code are taken as they are. */
export function inline(text: string): Inline[] {
  const out: Inline[] = []
  let plain = ''
  const flush = (): void => { if (plain) { out.push({ kind: 'text', text: plain }); plain = '' } }
  let at = 0
  while (at < text.length) {
    const rest = text.slice(at)
    const ch = text[at]!
    // « \* »: the sign itself.
    if (ch === '\\' && /^[\\*_~|`>#-]/.test(text[at + 1] ?? '')) { plain += text[at + 1]; at += 2; continue }
    const url = URL_AT.exec(rest)
    if (url && (at === 0 || !WORD.test(text[at - 1]!))) { plain += url[0]; at += url[0].length; continue }
    if (ch === '`') {
      // One backtick opens code; a run of them (an unclosed fence) is written as it is.
      const run = /^`+/.exec(rest)![0]
      const end = run.length === 1 ? text.indexOf('`', at + 1) : -1
      if (end > at + 1 && text[end + 1] !== '`') { flush(); out.push({ kind: 'code', text: text.slice(at + 1, end) }); at = end + 1; continue }
      plain += run
      at += run.length
      continue
    }
    // « ***bold italic*** »: handled before « ** » so the third star is not orphaned.
    if (rest.startsWith('***') && !SPACE.test(text[at + 3] ?? ' ')) {
      const end = closing(text, '***', at + 3)
      if (end !== -1) {
        flush()
        out.push({ kind: 'bold', children: [{ kind: 'italic', children: inline(text.slice(at + 3, end)) }] })
        at = end + 3
        continue
      }
    }
    const mark = MARKS.find((one) => rest.startsWith(one.sign))
    if (mark && !SPACE.test(text[at + mark.sign.length] ?? ' ') && !(mark.sign === '_' && at > 0 && WORD.test(text[at - 1]!))) {
      const end = closing(text, mark.sign, at + mark.sign.length)
      if (end !== -1) {
        flush()
        out.push({ kind: mark.kind, children: inline(text.slice(at + mark.sign.length, end)) })
        at = end + mark.sign.length
        continue
      }
    }
    // A sign that does not close is written as it is, the whole of it.
    const sign = mark?.sign ?? ch
    plain += sign
    at += sign.length
  }
  flush()
  return out
}

/** A line's blocks: code blocks first (nothing inside them is read), then headings/subtext/lists/quotes/paragraphs. */
export function format(text: string): Block[] {
  const out: Block[] = []
  const FENCE = /```(?:([A-Za-z0-9+#.-]{1,20})\n)?([\s\S]*?)```/g
  let at = 0
  for (let found = FENCE.exec(text); found; found = FENCE.exec(text)) {
    if (!found[2]!.trim()) continue
    lines(text.slice(at, found.index).replace(/\n$/, ''), out)
    out.push({ kind: 'codeblock', text: found[2]!.replace(/^\n/, '').replace(/\n$/, ''), ...(found[1] ? { lang: found[1] } : {}) })
    at = found.index + found[0].length
    if (text[at] === '\n') at += 1
  }
  lines(text.slice(at), out)
  return out
}

const HEADING_RE = /^(#{1,3}) (.+)$/
const SUBTEXT_RE = /^-# (.+)$/
const UNORDERED_RE = /^( *)[-*] (.+)$/
const ORDERED_RE = /^( *)(\d{1,4}\.) (.+)$/

function lines(text: string, out: Block[]): void {
  if (!text) return
  let para: string[] = []
  let quote: string[] = []
  let listOrdered: boolean | null = null
  let listItems: ListItem[] = []

  const flushPara = (): void => {
    if (para.length) {
      out.push({ kind: 'para', children: inline(para.join('\n')) })
      para = []
    }
  }
  const flushQuote = (): void => {
    if (quote.length) {
      out.push({ kind: 'quote', children: inline(quote.join('\n')) })
      quote = []
    }
  }
  const flushList = (): void => {
    if (listItems.length && listOrdered !== null) {
      out.push({ kind: 'list', ordered: listOrdered, items: listItems })
      listItems = []
      listOrdered = null
    }
  }
  const flushAll = (): void => {
    flushQuote()
    flushList()
    flushPara()
  }

  const all = text.split('\n')
  for (let i = 0; i < all.length; i++) {
    const line = all[i]!

    // Multi-line blockquote: `>>> ` quotes this line and everything remaining.
    if (line.startsWith('>>> ')) {
      flushAll()
      const rest = [line.slice(4), ...all.slice(i + 1)]
      out.push({ kind: 'quote', children: inline(rest.join('\n')) })
      return
    }

    // Single-line blockquote: `> ` or `>`
    if (line.startsWith('> ') || line === '>') {
      flushPara()
      flushList()
      quote.push(line.slice(2))
      continue
    }

    // Heading: `# `, `## `, `### `
    const heading = HEADING_RE.exec(line)
    if (heading) {
      flushAll()
      out.push({ kind: 'heading', level: heading[1]!.length as 1 | 2 | 3, children: inline(heading[2]!) })
      continue
    }

    // Subtext: `-# `
    const subtext = SUBTEXT_RE.exec(line)
    if (subtext) {
      flushAll()
      out.push({ kind: 'subtext', children: inline(subtext[1]!) })
      continue
    }

    // Unordered list item: `- ` or `* ` (with optional 2-space indentation)
    const ul = UNORDERED_RE.exec(line)
    if (ul) {
      flushPara()
      flushQuote()
      if (listOrdered === true) flushList()
      listOrdered = false
      listItems.push({ indent: Math.min(3, Math.floor(ul[1]!.length / 2)), children: inline(ul[2]!) })
      continue
    }

    // Ordered list item: `1. ` (with optional 2-space indentation)
    const ol = ORDERED_RE.exec(line)
    if (ol) {
      flushPara()
      flushQuote()
      if (listOrdered === false) flushList()
      listOrdered = true
      listItems.push({ indent: Math.min(3, Math.floor(ol[1]!.length / 2)), marker: ol[2]!, children: inline(ol[3]!) })
      continue
    }

    flushQuote()
    flushList()
    para.push(line)
  }
  flushAll()
}

/** Whether a line holds any sign at all: most do not, and are drawn as they always were. */
export const hasFormat = (text: string): boolean =>
  /[*_~|`>\\]/.test(text) || /(?:^|\n) *(?:#{1,3} |-# |[-*] |\d{1,4}\. )/.test(text)

/** Flatten inline nodes to plain visible text (without markdown delimiters). */
export function inlinePlainText(nodes: readonly Inline[]): string {
  return nodes.map((one) => (one.kind === 'text' || one.kind === 'code' ? one.text : inlinePlainText(one.children))).join('')
}

/**
 * The first and last blocks that hold words, where a message style's frame opens and closes:
 * a code block keeps its own look and is neither, nor is a blank line.
 * Mirrored 1:1 with `clients/desktop/crates/rooftop-core/src/format/mod.rs::word_block_ends`.
 */
export function wordBlockEnds(blocks: readonly Block[]): [number | null, number | null] {
  const hasWords = (block: Block): boolean => {
    if (block.kind === 'codeblock') return false
    if (block.kind === 'list') return block.items.some((it) => inlinePlainText(it.children).trim().length > 0)
    return inlinePlainText(block.children).trim().length > 0
  }
  let first: number | null = null
  let last: number | null = null
  for (let i = 0; i < blocks.length; i++) {
    if (hasWords(blocks[i]!)) {
      if (first === null) first = i
      last = i
    }
  }
  return [first, last]
}

/** The blocks written back as tags, for the tests both apps share (shared/format.cases.json). */
export function markup(blocks: readonly Block[]): string {
  const of = (nodes: readonly Inline[]): string => nodes.map((one) =>
    one.kind === 'text' ? one.text : one.kind === 'code' ? `<code>${one.text}</code>` : `<${one.kind}>${of(one.children)}</${one.kind}>`).join('')
  return blocks.map((one) => {
    if (one.kind === 'para') return of(one.children)
    if (one.kind === 'heading') return `<h${one.level}>${of(one.children)}</h${one.level}>`
    if (one.kind === 'subtext') return `<subtext>${of(one.children)}</subtext>`
    if (one.kind === 'list') {
      const tag = one.ordered ? 'ol' : 'ul'
      const body = one.items.map((it) => {
        const attrs = `${it.indent > 0 ? ` indent="${it.indent}"` : ''}${it.marker ? ` marker="${it.marker}"` : ''}`
        return `<li${attrs}>${of(it.children)}</li>`
      }).join('')
      return `<${tag}>${body}</${tag}>`
    }
    if (one.kind === 'quote') return `<quote>${of(one.children)}</quote>`
    return `<pre${one.lang ? ` lang="${one.lang}"` : ''}>${one.text}</pre>`
  }).join('\n')
}

const CODE_KEYWORDS = new Set([
  'as', 'async', 'await', 'bool', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'crate', 'def', 'default', 'defer', 'delete', 'do', 'dyn', 'elif', 'else', 'enum', 'except',
  'export', 'extends', 'extern', 'false', 'finally', 'fn', 'for', 'from', 'fun', 'func',
  'function', 'go', 'if', 'impl', 'import', 'in', 'int', 'interface', 'is', 'lambda', 'let',
  'loop', 'match', 'mod', 'move', 'mut', 'new', 'nil', 'none', 'not', 'null', 'of', 'or',
  'package', 'pass', 'private', 'protected', 'pub', 'public', 'raise', 'readonly', 'ref',
  'return', 'self', 'static', 'str', 'struct', 'super', 'switch', 'this', 'throw', 'trait',
  'true', 'try', 'type', 'typeof', 'undefined', 'unsafe', 'use', 'val', 'var', 'void',
  'where', 'while', 'with', 'yield',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE',
  'JOIN', 'LEFT', 'RIGHT', 'INNER', 'ON', 'GROUP', 'ORDER', 'BY', 'LIMIT', 'AND', 'OR', 'AS',
])

const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'shell', 'yaml', 'yml', 'toml', 'rb', 'ruby', 'r', 'perl', 'makefile', 'dockerfile', 'ini', 'conf'])
const DASH_COMMENT_LANGS = new Set(['sql', 'lua', 'hs', 'haskell'])

/** Lightweight zero-dependency syntax tokenizer for code blocks (keywords, strings, comments, numbers, types). */
export function highlightCode(code: string, lang?: string): CodeToken[] {
  const l = (lang ?? '').toLowerCase()
  const hashComments = HASH_COMMENT_LANGS.has(l)
  const dashComments = DASH_COMMENT_LANGS.has(l)
  const out: CodeToken[] = []
  let plain = ''
  const flush = (): void => { if (plain) { out.push({ kind: 'plain', text: plain }); plain = '' } }

  let i = 0
  const n = code.length
  while (i < n) {
    const ch = code[i]!
    const next = code[i + 1] ?? ''

    // Line comments: //, # (for hash-comment languages), -- (for SQL/Lua)
    if (
      (ch === '/' && next === '/') ||
      (hashComments && ch === '#') ||
      (dashComments && ch === '-' && next === '-')
    ) {
      flush()
      const end = code.indexOf('\n', i)
      const to = end === -1 ? n : end
      out.push({ kind: 'comment', text: code.slice(i, to) })
      i = to
      continue
    }

    // Block comments: /* ... */
    if (ch === '/' && next === '*') {
      flush()
      const end = code.indexOf('*/', i + 2)
      const to = end === -1 ? n : end + 2
      out.push({ kind: 'comment', text: code.slice(i, to) })
      i = to
      continue
    }

    // Strings: "...", '...', `...`
    if (ch === '"' || ch === "'" || ch === '`') {
      flush()
      let j = i + 1
      while (j < n) {
        const c = code[j]!
        if (c === '\\') { j += 2; continue }
        if (c === ch) { j += 1; break }
        if (c === '\n' && ch !== '`') break
        j += 1
      }
      out.push({ kind: 'string', text: code.slice(i, j) })
      i = j
      continue
    }

    // Numbers: 0x..., 0b..., 42, 3.14
    if (ch >= '0' && ch <= '9' && (i === 0 || !/[A-Za-z0-9_$]/.test(code[i - 1]!))) {
      flush()
      let j = i + 1
      if (ch === '0' && (code[j] === 'x' || code[j] === 'X' || code[j] === 'b' || code[j] === 'B')) {
        j += 1
        while (j < n && /[0-9a-fA-F_]/.test(code[j]!)) j += 1
      } else {
        while (j < n && /[0-9._]/.test(code[j]!)) j += 1
      }
      out.push({ kind: 'number', text: code.slice(i, j) })
      i = j
      continue
    }

    // Identifiers -> keywords / PascalCase types
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(code[j]!)) j += 1
      const word = code.slice(i, j)
      if (CODE_KEYWORDS.has(word)) {
        flush()
        out.push({ kind: 'keyword', text: word })
      } else if (/^[A-Z][A-Za-z0-9]*$/.test(word) && word.length >= 2 && !/^[A-Z0-9_]+$/.test(word)) {
        flush()
        out.push({ kind: 'type', text: word })
      } else {
        plain += word
      }
      i = j
      continue
    }

    plain += ch
    i += 1
  }
  flush()
  return out
}

// ---------------------------------------------------------------------------
// Clipboard HTML -> Rooftop Markdown converter (zero external dependencies,
// mirrors `clients/desktop/crates/rooftop-core/src/format.rs::html_to_markdown` and runs cleanly under bun test)
// ---------------------------------------------------------------------------

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  divide: '÷',
  euro: '€',
}

const VOID_HTML_TAGS = new Set([
  'br', 'hr', 'img', 'meta', 'link', 'input', 'wbr', 'col', 'area', 'base', 'embed', 'param', 'source', 'track',
])

const SKIP_HTML_TAGS = new Set(['head', 'style', 'script', 'title', 'noscript', 'svg'])

function stripCfHtmlWrapper(html: string): string {
  const startMark = '<!--StartFragment-->'
  const endMark = '<!--EndFragment-->'
  const startIdx = html.indexOf(startMark)
  if (startIdx !== -1) {
    const after = html.slice(startIdx + startMark.length)
    const endIdx = after.indexOf(endMark)
    return endIdx !== -1 ? after.slice(0, endIdx) : after
  }
  if (html.startsWith('Version:')) {
    const tagStart = html.indexOf('<')
    if (tagStart !== -1) return html.slice(tagStart)
  }
  return html
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input
  return input.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z]{2,10});/g, (whole, ent: string) => {
    if (ent.startsWith('#')) {
      const code = ent[1] === 'x' || ent[1] === 'X'
        ? Number.parseInt(ent.slice(2), 16)
        : Number.parseInt(ent.slice(1), 10)
      if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
        return code === 0x00a0 ? ' ' : String.fromCodePoint(code)
      }
      return whole
    }
    return NAMED_HTML_ENTITIES[ent] ?? whole
  })
}

function getHtmlAttr(attrs: string, name: string): string | null {
  const target = name.toLowerCase()
  const n = attrs.length
  let i = 0
  while (i < n) {
    while (i < n && (/\s/.test(attrs[i]!) || attrs[i] === '/')) i += 1
    if (i >= n) break
    const keyStart = i
    while (i < n && !/[\s=/>]/.test(attrs[i]!)) i += 1
    if (i === keyStart) { i += 1; continue }
    const key = attrs.slice(keyStart, i).toLowerCase()
    while (i < n && /\s/.test(attrs[i]!)) i += 1
    let valRaw = ''
    if (i < n && attrs[i] === '=') {
      i += 1
      while (i < n && /\s/.test(attrs[i]!)) i += 1
      if (i < n && (attrs[i] === '"' || attrs[i] === "'")) {
        const quote = attrs[i]!
        i += 1
        const vStart = i
        while (i < n && attrs[i] !== quote) i += 1
        valRaw = attrs.slice(vStart, i)
        if (i < n) i += 1
      } else {
        const vStart = i
        while (i < n && !/[\s>]/.test(attrs[i]!)) i += 1
        valRaw = attrs.slice(vStart, i)
      }
    }
    if (key === target) return decodeHtmlEntities(valRaw)
  }
  return null
}

function cssProp(style: string, prop: string): string | null {
  const target = prop.toLowerCase()
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':')
    if (colon === -1) continue
    if (decl.slice(0, colon).trim().toLowerCase() === target) {
      return decl.slice(colon + 1).trim()
    }
  }
  return null
}

function styleFontWeight(style: string): boolean | null {
  const raw = cssProp(style, 'font-weight')
  if (!raw) return null
  const v = raw.replace(/!important$/i, '').trim().toLowerCase()
  if (v === 'bold' || v === 'bolder') return true
  if (v === 'normal' || v === 'lighter') return false
  const num = Number.parseInt(v, 10)
  if (!Number.isNaN(num)) return num >= 600
  return null
}

function styleFontItalic(style: string): boolean | null {
  const raw = cssProp(style, 'font-style')
  if (!raw) return null
  const v = raw.replace(/!important$/i, '').trim().toLowerCase()
  if (v === 'italic' || v === 'oblique' || v.startsWith('oblique ')) return true
  if (v === 'normal') return false
  return null
}

function styleLineThrough(style: string): boolean {
  for (const prop of ['text-decoration', 'text-decoration-line']) {
    const v = cssProp(style, prop)
    if (v && v.toLowerCase().includes('line-through')) return true
  }
  return false
}

function styleIsMonospaceEditor(style: string): boolean {
  const ff = cssProp(style, 'font-family')
  if (!ff) return false
  const low = ff.toLowerCase()
  const isMono =
    low.includes('monospace') ||
    low.includes('consolas') ||
    low.includes('menlo') ||
    low.includes('monaco') ||
    low.includes('courier') ||
    low.includes('fira code') ||
    low.includes('jetbrains mono') ||
    low.includes('cascadia') ||
    low.includes('sf mono') ||
    low.includes('ubuntu mono') ||
    low.includes('dejavu sans mono')
  if (!isMono) return false
  const ws = cssProp(style, 'white-space')
  return (ws !== null && ws.toLowerCase().includes('pre')) || cssProp(style, 'background-color') !== null
}

function extractCodeLang(attrs: string): string | null {
  const cls = getHtmlAttr(attrs, 'class')
  if (!cls) return null
  for (const tok of cls.split(/\s+/)) {
    const low = tok.toLowerCase()
    const raw = low.startsWith('language-')
      ? low.slice(9)
      : low.startsWith('lang-')
        ? low.slice(5)
        : null
    if (raw) {
      const m = /^[a-z0-9+#.-]{1,20}/.exec(raw)
      if (m && m[0] !== 'plaintext' && m[0] !== 'text' && m[0] !== 'none') return m[0]
    }
  }
  return null
}

function wrapInlineMark(content: string, marker: string): string {
  if (!content.trim()) return content
  const leadLen = content.length - content.trimStart().length
  const trailStart = content.trimEnd().length
  return `${content.slice(0, leadLen)}${marker}${content.slice(leadLen, trailStart)}${marker}${content.slice(trailStart)}`
}

function linksMatch(label: string, href: string): boolean {
  const norm = (s: string): string =>
    s.trim().replace(/^https?:\/\//i, '').replace(/^mailto:/i, '').replace(/\/+$/, '').toLowerCase()
  return norm(label) === norm(href)
}

function trimTrailingLineSpaces(buf: string): string {
  return buf.replace(/[ \t]+$/, '')
}

function ensureNewline(buf: string): string {
  const trimmed = trimTrailingLineSpaces(buf)
  if (!trimmed || trimmed.endsWith('\n')) return trimmed
  return `${trimmed}\n`
}

function ensureBlankLine(buf: string): string {
  const trimmed = trimTrailingLineSpaces(buf)
  if (!trimmed) return trimmed
  if (trimmed.endsWith('\n\n')) return trimmed
  if (trimmed.endsWith('\n')) return `${trimmed}\n`
  return `${trimmed}\n\n`
}

function endsWithListMarker(buf: string): boolean {
  const lastNl = buf.lastIndexOf('\n')
  const line = lastNl === -1 ? buf : buf.slice(lastNl + 1)
  return /^ *(?:[-*] |\d+\. )$/.test(line)
}

function cleanupMarkdown(raw: string): string {
  const linesOut: string[] = []
  let inFence = false
  let consecutiveEmpty = 0
  let started = false

  for (const line of raw.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      linesOut.push(line.trimEnd())
      inFence = !inFence
      consecutiveEmpty = 0
      started = true
      continue
    }
    if (inFence) {
      linesOut.push(line)
      started = true
      continue
    }
    const clean = line.replace(/[ \t\r]+$/, '')
    if (!clean) {
      if (!started) continue
      consecutiveEmpty += 1
      if (consecutiveEmpty <= 1) linesOut.push('')
    } else {
      linesOut.push(clean)
      consecutiveEmpty = 0
      started = true
    }
  }
  while (linesOut.length && linesOut[linesOut.length - 1] === '') linesOut.pop()
  return linesOut.join('\n')
}

type HtmlFrame =
  | { kind: 'root'; buf: string }
  | { kind: 'pre'; lang: string | null; buf: string }
  | { kind: 'quote'; buf: string }
  | { kind: 'heading'; level: number; buf: string }
  | { kind: 'inlineMark'; tag: string; bold: boolean; italic: boolean; strike: boolean; buf: string }
  | { kind: 'inlineCode'; buf: string }
  | { kind: 'link'; href: string; buf: string }

/**
 * Convert clipboard HTML into clean Rooftop Markdown.
 * Returns `null` when the HTML carries no semantic rich formatting (e.g. plain text or
 * VS Code / IDE syntax-colored `<div>`/`<span>` blocks) so the browser falls back to plain-text paste.
 */
export function htmlToMarkdown(html: string): string | null {
  const src = stripCfHtmlWrapper(html).trim()
  if (!src || !src.includes('<')) return null

  const frames: HtmlFrame[] = [{ kind: 'root', buf: '' }]
  const listStack: { ordered: boolean; nextIndex: number }[] = []
  const divCodeEditorStack: boolean[] = []
  let codeEditorDepth = 0
  let skipDepth = 0
  let inPre = 0
  let inLiDepth = 0
  let hasRich = false
  let pCount = 0

  const top = (): HtmlFrame => frames[frames.length - 1]!

  const closeFrame = (): void => {
    if (frames.length <= 1) return
    const frame = frames.pop()!
    const activeBold = frames.some((f) => f.kind === 'inlineMark' && f.bold)
    const activeItalic = frames.some((f) => f.kind === 'inlineMark' && f.italic)
    const activeStrike = frames.some((f) => f.kind === 'inlineMark' && f.strike)
    const parent = top()

    if (frame.kind === 'pre') {
      let code = frame.buf
      if (code.startsWith('\n')) code = code.slice(1)
      if (code.endsWith('\n')) code = code.slice(0, -1)
      if (code) {
        parent.buf = ensureBlankLine(parent.buf)
        parent.buf += `\`\`\`${frame.lang ?? ''}\n${code}\n\`\`\`\n\n`
      }
    } else if (frame.kind === 'quote') {
      const inner = cleanupMarkdown(frame.buf)
      if (inner) {
        parent.buf = ensureBlankLine(parent.buf)
        parent.buf += inner.split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n') + '\n\n'
      }
    } else if (frame.kind === 'heading') {
      const inner = frame.buf.trim()
      if (inner) {
        parent.buf = ensureBlankLine(parent.buf)
        parent.buf += `${'#'.repeat(Math.max(1, Math.min(3, frame.level)))} ${inner}\n\n`
      }
    } else if (frame.kind === 'inlineMark') {
      let text = frame.buf
      if (frame.strike && !activeStrike) text = wrapInlineMark(text, '~~')
      if (frame.italic && !activeItalic) text = wrapInlineMark(text, '*')
      if (frame.bold && !activeBold) text = wrapInlineMark(text, '**')
      parent.buf += text
    } else if (frame.kind === 'inlineCode') {
      const inner = frame.buf.trim()
      if (inner) {
        parent.buf += inner.includes('`') ? `\`\` ${inner} \`\`` : `\`${inner}\``
      }
    } else if (frame.kind === 'link') {
      const label = frame.buf.trim()
      if (!label || linksMatch(label, frame.href)) {
        parent.buf += frame.href
      } else {
        parent.buf += `[${label}](${frame.href})`
      }
    }
  }

  const n = src.length
  let i = 0
  while (i < n) {
    if (src[i] === '<') {
      if (src.startsWith('<!--', i)) {
        const end = src.indexOf('-->', i + 4)
        if (end === -1) break
        i = end + 3
        continue
      }
      if (src[i + 1] === '!' || src[i + 1] === '?') {
        const end = src.indexOf('>', i + 2)
        if (end === -1) break
        i = end + 1
        continue
      }
      let j = i + 1
      let quote = ''
      while (j < n) {
        const ch = src[j]!
        if (quote) {
          if (ch === quote) quote = ''
        } else if (ch === '"' || ch === "'") {
          quote = ch
        } else if (ch === '>') {
          break
        }
        j += 1
      }
      if (j >= n) {
        if (skipDepth === 0) top().buf += decodeHtmlEntities(src.slice(i))
        break
      }
      const rawTag = src.slice(i + 1, j).trim()
      i = j + 1
      if (!rawTag) continue

      const isClose = rawTag.startsWith('/')
      let body = isClose ? rawTag.slice(1).trim() : rawTag
      const selfClosing = !isClose && body.endsWith('/')
      if (selfClosing) body = body.slice(0, -1).trim()
      const nameMatch = /^[^\s/]+/.exec(body)
      if (!nameMatch) continue
      const tag = nameMatch[0].toLowerCase()
      const attrs = body.slice(nameMatch[0].length).trim()

      if (SKIP_HTML_TAGS.has(tag)) {
        if (isClose) skipDepth = Math.max(0, skipDepth - 1)
        else if (!selfClosing) skipDepth += 1
        continue
      }
      if (skipDepth > 0) continue

      if (inPre > 0) {
        if (isClose && tag === 'pre') {
          inPre = Math.max(0, inPre - 1)
          if (inPre === 0) closeFrame()
        } else if (!isClose && tag === 'pre') {
          inPre += 1
        } else if (!isClose && tag === 'code') {
          const cur = top()
          if (cur.kind === 'pre' && !cur.lang) cur.lang = extractCodeLang(attrs)
        } else if (!isClose && tag === 'br') {
          top().buf += '\n'
        } else if (isClose && (tag === 'div' || tag === 'p')) {
          if (!top().buf.endsWith('\n')) top().buf += '\n'
        }
        continue
      }

      if (isClose) {
        if (tag === 'ul' || tag === 'ol') {
          listStack.pop()
          if (listStack.length === 0) top().buf = ensureBlankLine(top().buf)
        } else if (tag === 'li') {
          inLiDepth = Math.max(0, inLiDepth - 1)
          top().buf = ensureNewline(top().buf)
        } else if (tag === 'p') {
          top().buf = inLiDepth > 0 ? ensureNewline(top().buf) : ensureBlankLine(top().buf)
        } else if (tag === 'div') {
          if (divCodeEditorStack.pop()) codeEditorDepth = Math.max(0, codeEditorDepth - 1)
          top().buf = ensureNewline(top().buf)
        } else if (tag === 'tr') {
          top().buf = ensureNewline(top().buf)
        } else if (tag === 'td' || tag === 'th') {
          const b = top().buf
          if (b && !b.endsWith('\n') && !b.endsWith(' ')) top().buf += ' '
        } else if (tag === 'blockquote' && top().kind === 'quote') {
          closeFrame()
        } else if (/^h[1-6]$/.test(tag) && top().kind === 'heading') {
          closeFrame()
        } else if (tag === 'code' && top().kind === 'inlineCode') {
          closeFrame()
        } else if (tag === 'a' && top().kind === 'link') {
          closeFrame()
        } else {
          const cur = top()
          if (cur.kind === 'inlineMark' && cur.tag === tag) closeFrame()
        }
        continue
      }

      const isVoid = selfClosing || VOID_HTML_TAGS.has(tag)
      if (tag === 'br') {
        top().buf = `${trimTrailingLineSpaces(top().buf)}\n`
      } else if (tag === 'hr') {
        top().buf = `${ensureBlankLine(top().buf)}---\n\n`
      } else if (tag === 'pre' && !isVoid) {
        hasRich = true
        inPre = 1
        frames.push({ kind: 'pre', lang: extractCodeLang(attrs), buf: '' })
      } else if (tag === 'blockquote' && !isVoid) {
        hasRich = true
        frames.push({ kind: 'quote', buf: '' })
      } else if (/^h[1-6]$/.test(tag) && !isVoid) {
        hasRich = true
        frames.push({ kind: 'heading', level: Math.min(3, Number.parseInt(tag[1]!, 10)), buf: '' })
      } else if (tag === 'ul' && !isVoid) {
        hasRich = true
        top().buf = listStack.length === 0 ? ensureBlankLine(top().buf) : ensureNewline(top().buf)
        listStack.push({ ordered: false, nextIndex: 1 })
      } else if (tag === 'ol' && !isVoid) {
        hasRich = true
        const startAttr = getHtmlAttr(attrs, 'start')
        const start = startAttr ? Number.parseInt(startAttr.trim(), 10) : 1
        top().buf = listStack.length === 0 ? ensureBlankLine(top().buf) : ensureNewline(top().buf)
        listStack.push({ ordered: true, nextIndex: Number.isFinite(start) && start > 0 ? start : 1 })
      } else if (tag === 'li' && !isVoid) {
        hasRich = true
        inLiDepth += 1
        top().buf = ensureNewline(top().buf)
        const depth = Math.max(0, listStack.length - 1)
        const indent = '  '.repeat(depth)
        const listCtx = listStack[listStack.length - 1]
        if (listCtx?.ordered) {
          top().buf += `${indent}${listCtx.nextIndex}. `
          listCtx.nextIndex += 1
        } else {
          top().buf += `${indent}- `
        }
      } else if (tag === 'p' && !isVoid) {
        pCount += 1
        if (!endsWithListMarker(top().buf)) {
          top().buf = inLiDepth > 0 ? ensureNewline(top().buf) : ensureBlankLine(top().buf)
        }
      } else if (tag === 'div' && !isVoid) {
        const style = getHtmlAttr(attrs, 'style')
        const isEditor = style !== null && styleIsMonospaceEditor(style)
        divCodeEditorStack.push(isEditor)
        if (isEditor) codeEditorDepth += 1
        if (!endsWithListMarker(top().buf)) top().buf = ensureNewline(top().buf)
      } else if ((tag === 'strong' || tag === 'b') && !isVoid) {
        const style = getHtmlAttr(attrs, 'style')
        if (style === null || styleFontWeight(style) !== false) {
          hasRich = true
          frames.push({
            kind: 'inlineMark',
            tag,
            bold: true,
            italic: style !== null && styleFontItalic(style) === true,
            strike: style !== null && styleLineThrough(style),
            buf: '',
          })
        }
      } else if ((tag === 'em' || tag === 'i') && !isVoid) {
        const style = getHtmlAttr(attrs, 'style')
        if (style === null || styleFontItalic(style) !== false) {
          hasRich = true
          frames.push({
            kind: 'inlineMark',
            tag,
            bold: style !== null && styleFontWeight(style) === true,
            italic: true,
            strike: style !== null && styleLineThrough(style),
            buf: '',
          })
        }
      } else if ((tag === 's' || tag === 'del' || tag === 'strike') && !isVoid) {
        hasRich = true
        frames.push({ kind: 'inlineMark', tag, bold: false, italic: false, strike: true, buf: '' })
      } else if (tag === 'code' && !isVoid) {
        hasRich = true
        frames.push({ kind: 'inlineCode', buf: '' })
      } else if (tag === 'a' && !isVoid) {
        const href = getHtmlAttr(attrs, 'href')?.trim()
        if (href && /^(?:https?:\/\/|mailto:)/i.test(href)) {
          hasRich = true
          frames.push({ kind: 'link', href, buf: '' })
        }
      } else if ((tag === 'span' || tag === 'font') && !isVoid && codeEditorDepth === 0) {
        const style = getHtmlAttr(attrs, 'style')
        if (style) {
          const bold = styleFontWeight(style) === true
          const italic = styleFontItalic(style) === true
          const strike = styleLineThrough(style)
          if (bold || italic || strike) {
            hasRich = true
            frames.push({ kind: 'inlineMark', tag, bold, italic, strike, buf: '' })
          }
        }
      }
    } else {
      const nextLt = src.indexOf('<', i)
      const rawText = nextLt === -1 ? src.slice(i) : src.slice(i, nextLt)
      i = nextLt === -1 ? n : nextLt
      if (skipDepth > 0 || !rawText) continue
      const decoded = decodeHtmlEntities(rawText)
      if (inPre > 0) {
        top().buf += decoded.replace(/\r\n?/g, '\n')
      } else {
        const collapsed = decoded.replace(/[\s\u00a0]+/g, ' ')
        const cur = top()
        if (collapsed.startsWith(' ') && (!cur.buf || cur.buf.endsWith('\n') || cur.buf.endsWith(' '))) {
          cur.buf += collapsed.slice(1)
        } else {
          cur.buf += collapsed
        }
      }
    }
  }

  while (frames.length > 1) closeFrame()

  if (!hasRich && pCount < 2) return null
  const cleaned = cleanupMarkdown(frames[0]!.buf)
  return cleaned || null
}
