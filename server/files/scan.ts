import { createConnection, type Socket } from 'node:net'
import { inflateRawSync, inflateSync } from 'node:zlib'
import { scanRefused } from './scan-watch'

/**
 * Antivirus and static threat screening for every uploaded file before bytes ever touch disk.
 *
 * Layer 1 (always on, zero external deps):
 * - EICAR standard antivirus test pattern
 * - Active/scriptable PDF objects (/JavaScript, /JS, /Launch, /RichMedia, /XFA, /OpenAction <<...>>)
 *   scanned both at top level and inside compressed /ObjStm object streams
 * - PDF /EmbeddedFile inspection: allows benign attachments (Factur-X XML, PDF/A-3, Office/LibreOffice
 *   hybrid documents, images, clean PDFs) while blocking dangerous filenames, MIME subtypes, embedded
 *   executables/scripts/HTML/SVG, macro/executable ZIPs, and nested active PDFs
 * - ZIP / Office archive inspection: blocks encrypted archives (which blind AV), ZIP bombs,
 *   path traversal entries, Office VBA macros (vbaProject.bin), and nested executables/scripts.
 *
 * Layer 2 (production, via ROOFTOP_CLAMD=127.0.0.1:3310 or /path/to/clamd.ctl):
 * - Streams every uploaded file in memory to ClamAV `clamd` over INSTREAM.
 * - Fails CLOSED when clamd is configured but unreachable, so scanning can never be bypassed.
 */

/** What went wrong between us and `clamd`, when it is not the file. */
export type ScanFailure = 'refused' | 'socket_missing' | 'unreachable' | 'timeout' | 'bad_reply'

export type ScanResult =
  | { ok: true }
  | { ok: false; code: 'malware' | 'active_content' | 'archive_threat'; detail: string }
  | { ok: false; code: 'unavailable'; detail: string; failure: ScanFailure }

// Built from two halves so this source file itself never triggers an external AV scanner on disk.
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$' + 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'

const DANGEROUS_ZIP_EXTS = new Set([
  'exe', 'dll', 'scr', 'pif', 'com', 'bat', 'cmd', 'vbs', 'vbe', 'js', 'jse', 'mjs', 'cjs',
  'wsf', 'wsh', 'ps1', 'psm1', 'msi', 'msp', 'hta', 'cpl', 'lnk', 'reg', 'inf',
  'iso', 'img', 'dmg', 'pkg', 'app', 'sh', 'bash', 'zsh', 'elf', 'jar', 'apk',
  'docm', 'xlsm', 'pptm', 'dotm', 'xlam', 'ppam', 'chm', 'scf', 'url',
  'html', 'htm', 'xhtml', 'svg', 'svgz',
])

const ZIP_MAX_ENTRIES = 2000
const ZIP_MAX_UNCOMPRESSED = 100 * 1024 * 1024
const ZIP_MAX_RATIO = 100
const ZIP_MAX_SVG_BYTES = 10 * 1024 * 1024
const ZIP_MAX_SVG_TOTAL = 25 * 1024 * 1024
const CLAMD_CHUNK = 64 * 1024
const CLAMD_TIMEOUT_MS = 90_000

const PDF_ACTIVE_KEY = /\/(?:JavaScript|JS|Launch|RichMedia|SubmitForm|ImportData|XFA|GoToE|GoToR)(?=[\s/<>\[(\x00]|$)/
const PDF_OPEN_ACTION_DICT = /\/OpenAction\s*<</
const PDF_MAX_OBJ_STREAMS = 2048
const PDF_MAX_EMBEDDED_STREAMS = 64
const PDF_MAX_INFLATE_TOTAL = 50 * 1024 * 1024
const PDF_MAX_NESTED_DEPTH = 2
const PDF_DANGEROUS_SUBTYPE = /^(?:application\/(?:x-msdownload|x-dosexec|x-executable|x-msdos-program|vnd\.microsoft\.portable-executable|x-msi|x-sh|x-bash|x-shellscript|x-bat|x-csh|javascript|ecmascript|xhtml\+xml|hta|x-ms-shortcut|java-archive|vnd\.android\.package-archive|x-mach-binary|x-elf)|text\/(?:javascript|ecmascript|html)|image\/svg\+xml)$/i

/** Decode PDF `#XX` hex escapes inside name tokens so `/J#61vaScript` cannot evade inspection. */
function decodePdfNames(raw: string): string {
  return raw.replace(/\/([^\s()<>[\]{}/%]+)/g, (_whole, token: string) =>
    '/' + token.replace(/#([0-9a-fA-F]{2})/g, (_h, hex: string) => String.fromCharCode(parseInt(hex, 16))))
}

/** Decode a PDF literal string body (inside outer parentheses) including octal escapes. */
function decodePdfLiteral(body: string): string {
  let out = ''
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!
    if (ch !== '\\') {
      out += ch
      continue
    }
    i += 1
    if (i >= body.length) break
    const next = body[i]!
    if (next === '\r') {
      if (body[i + 1] === '\n') i += 1
      continue
    }
    if (next === '\n') continue
    if (next >= '0' && next <= '7') {
      let oct = next
      for (let k = 0; k < 2 && i + 1 < body.length && body[i + 1]! >= '0' && body[i + 1]! <= '7'; k += 1) {
        i += 1
        oct += body[i]!
      }
      out += String.fromCharCode(parseInt(oct, 8) & 0xff)
      continue
    }
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'b') out += '\b'
    else if (next === 'f') out += '\f'
    else out += next
  }
  return out
}

/** Decode a PDF hex string `<...>` (supporting UTF-16BE/LE BOMs and UTF-8/ASCII). */
function decodePdfHex(hexRaw: string): string {
  let clean = hexRaw.replace(/\s+/g, '')
  if (clean.length % 2 === 1) clean += '0'
  if (!clean) return ''
  const buf = Buffer.from(clean, 'hex')
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    let out = ''
    for (let i = 2; i + 1 < buf.length; i += 2) out += String.fromCharCode((buf[i]! << 8) | buf[i + 1]!)
    return out
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    let out = ''
    for (let i = 2; i + 1 < buf.length; i += 2) out += String.fromCharCode(buf[i]! | (buf[i + 1]! << 8))
    return out
  }
  return buf.toString('utf8')
}

function checkEmbeddedFilename(rawName: string): string | null {
  const cleaned = rawName.replace(/\0/g, '').trim().replace(/[. ]+$/, '')
  if (!cleaned) return null
  if (/(^|[\\/])\.\.([\\/]|$)/.test(cleaned)) return 'embedded PDF file path traversal'
  const base = (cleaned.split(/[\\/]/).pop() ?? '').toLowerCase()
  if (base === 'vbaproject.bin') return 'embedded PDF Office macro'
  const dot = base.lastIndexOf('.')
  if (dot > 0 && dot < base.length - 1) {
    const ext = base.slice(dot + 1)
    if (DANGEROUS_ZIP_EXTS.has(ext)) return `embedded PDF dangerous file (.${ext})`
  }
  return null
}

function addIndirectObject(out: Map<string, string[]>, id: string, body: string): void {
  const list = out.get(id)
  if (list) list.push(body)
  else out.set(id, [body])
}

/** Parse top-level `N G obj ... endobj` definitions in a single linear O(N) pass (zero backtracking). */
function collectTopLevelObjects(nonStreamText: string, out: Map<string, string[]>): void {
  const tokRe = /(?:^|[\s\r\n]|endobj|>>|\]|\))(\d+)\s+\d+\s+obj\b|\bendobj\b/g
  let curId: string | null = null
  let curBodyStart = 0
  let m: RegExpExecArray | null
  while ((m = tokRe.exec(nonStreamText)) !== null) {
    if (m[1] !== undefined) {
      curId = m[1]
      curBodyStart = m.index + m[0].length
    } else if (curId !== null) {
      addIndirectObject(out, curId, nonStreamText.slice(curBodyStart, m.index).trim())
      curId = null
    }
  }
}

/** Parse PDF `/ObjStm` header (`objNum offset ...`) and body slices into the indirect object map. */
function collectObjStmObjects(dictNorm: string, objNorm: string, out: Map<string, string[]>): void {
  const nMatch = /\/N\s+(\d+)/.exec(dictNorm)
  const firstMatch = /\/First\s+(\d+)/.exec(dictNorm)
  if (!nMatch || !firstMatch) return
  const count = Number(nMatch[1])
  const first = Number(firstMatch[1])
  if (!Number.isFinite(count) || !Number.isFinite(first) || count <= 0 || count > 2000 || first > objNorm.length) return
  const headerTokens = objNorm.slice(0, first).trim().split(/\s+/)
  if (headerTokens.length < count * 2) return
  const entries: { id: string; off: number }[] = []
  for (let i = 0; i < count; i += 1) {
    const id = headerTokens[i * 2]!
    const off = Number(headerTokens[i * 2 + 1])
    if (!/^\d+$/.test(id) || !Number.isFinite(off) || off < 0) return
    entries.push({ id, off })
  }
  for (let i = 0; i < entries.length; i += 1) {
    const start = first + entries[i]!.off
    const end = i + 1 < entries.length ? first + entries[i + 1]!.off : objNorm.length
    if (start >= first && start <= end && end <= objNorm.length) {
      addIndirectObject(out, entries[i]!.id, objNorm.slice(start, end).trim())
    }
  }
}

/** Extract balanced `<< ... >>` dictionary text starting at `openPos`, returning body + closing index. */
function extractPdfDictAt(text: string, openPos: number): { body: string; endPos: number } | null {
  if (text[openPos] !== '<' || text[openPos + 1] !== '<') return null
  let i = openPos + 2
  let depth = 1
  while (i < text.length && depth > 0) {
    if (text[i] === '<' && text[i + 1] === '<') { depth += 1; i += 2; continue }
    if (text[i] === '>' && text[i + 1] === '>') { depth -= 1; i += 2; continue }
    i += 1
  }
  return depth === 0 ? { body: text.slice(openPos + 2, i - 2), endPos: i } : null
}

/** Decode a PDF string value at `startPos` (either literal `(...)` or hex `<...>`), returning value + monotonic end index. */
function parsePdfStringAt(text: string, startPos: number): { value: string | null; endPos: number } | null {
  let i = startPos
  while (i < text.length && /\s/.test(text[i]!)) i += 1
  if (text[i] === '(') {
    i += 1
    const start = i
    let depth = 1
    while (i < text.length && depth > 0) {
      const ch = text[i]!
      if (ch === '\\') { i += 2; continue }
      if (ch === '(') depth += 1
      else if (ch === ')') depth -= 1
      i += 1
    }
    const bodyEnd = depth === 0 ? Math.max(start, i - 1) : text.length
    return { value: decodePdfLiteral(text.slice(start, bodyEnd)), endPos: Math.min(i, text.length) }
  }
  if (text[i] === '<' && text[i + 1] !== '<') {
    let j = i + 1
    while (j < text.length) {
      const c = text.charCodeAt(j)
      const isHex = (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66)
      const isWs = c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x00
      if (!isHex && !isWs) break
      j += 1
    }
    if (j < text.length && text.charCodeAt(j) === 0x3e) {
      return { value: decodePdfHex(text.slice(i + 1, j)), endPos: j + 1 }
    }
    // Malformed or unclosed `<...`: advance cursor past scanned hex/ws so repeated `/F <` stays O(N).
    return { value: null, endPos: j }
  }
  return null
}

/** Linear-time O(N) scanner for PDF Filespec filename keys (/F, /UF, /DOS, /Mac, /Unix) with literal, hex, or indirect values. */
function checkPdfFilespecs(
  text: string,
  indirectObjects: Map<string, string[]>,
  efRefs: Set<string>,
  streamObjNums: Set<string>,
  failClosedOnUnresolvedIndirect: boolean,
): ScanResult {
  const keyRe = /\/(?:F|UF|DOS|Mac|Unix)(?=\s*(?:[(<]|\d+\s+\d+\s+R\b))/g
  let match: RegExpExecArray | null
  while ((match = keyRe.exec(text)) !== null) {
    let i = match.index + match[0].length
    while (i < text.length && /\s/.test(text[i]!)) i += 1
    const inline = parsePdfStringAt(text, i)
    if (inline !== null) {
      keyRe.lastIndex = Math.max(keyRe.lastIndex, inline.endPos)
      if (inline.value !== null) {
        const problem = checkEmbeddedFilename(inline.value)
        if (problem) return { ok: false, code: 'active_content', detail: problem }
      }
      continue
    }
    const ref = /^(\d+)\s+\d+\s+R\b/.exec(text.slice(i, i + 32))
    if (!ref) continue
    // Inside `/EF << /F 2 0 R >>` (or indirect `/EF 9 0 R`), `/F 2 0 R` references the embedded stream itself, not a filename.
    if (efRefs.has(ref[1]!) && streamObjNums.has(ref[1]!)) continue
    const targets = indirectObjects.get(ref[1]!)
    if (!targets || targets.length === 0) {
      if (failClosedOnUnresolvedIndirect) {
        return { ok: false, code: 'active_content', detail: 'unresolvable indirect PDF Filespec filename' }
      }
      continue
    }
    for (const target of targets) {
      const parsed = parsePdfStringAt(target, 0)
      if (parsed === null || parsed.value === null) {
        if (failClosedOnUnresolvedIndirect) {
          return { ok: false, code: 'active_content', detail: 'unresolvable indirect PDF Filespec filename' }
        }
        continue
      }
      const problem = checkEmbeddedFilename(parsed.value)
      if (problem) return { ok: false, code: 'active_content', detail: problem }
    }
  }
  return { ok: true }
}

function checkPdfSubtypes(text: string): ScanResult {
  const subRe = /\/Subtype\s*\/([^\s<>[\]()]+)/g
  let match: RegExpExecArray | null
  while ((match = subRe.exec(text)) !== null) {
    const sub = match[1]!.trim()
    if (PDF_DANGEROUS_SUBTYPE.test(sub) || /macroenabled/i.test(sub)) {
      return { ok: false, code: 'active_content', detail: `embedded PDF dangerous subtype /${sub}` }
    }
  }
  return { ok: true }
}

/** Single-pass forward O(N) tracker for balanced top-level `<< ... >>` PDF dictionaries before `stream`. */
class PdfDictTracker {
  private pos = 0
  private stack: number[] = []
  private lastClosed: { start: number; end: number } | null = null
  private parenDepth = 0
  private escaped = false
  private inComment = false
  private inHex = false

  reset(newPos: number): void {
    this.pos = newPos
    this.stack.length = 0
    this.lastClosed = null
    this.parenDepth = 0
    this.escaped = false
    this.inComment = false
    this.inHex = false
  }

  /** Advance monotonically to `limit` and return the top-level `<< ... >>` dict immediately preceding `limit`, if any. */
  dictImmediatelyBefore(text: string, limit: number): { dict: string; start: number } | null {
    let i = this.pos
    while (i < limit) {
      const ch = text[i]!
      if (this.inComment) {
        if (ch === '\n' || ch === '\r') this.inComment = false
        i += 1
        continue
      }
      if (this.parenDepth > 0) {
        if (this.escaped) {
          this.escaped = false
        } else if (ch === '\\') {
          this.escaped = true
        } else if (ch === '(') {
          this.parenDepth += 1
        } else if (ch === ')') {
          this.parenDepth -= 1
        }
        i += 1
        continue
      }
      if (this.inHex) {
        if (ch === '>') this.inHex = false
        i += 1
        continue
      }
      if (ch === '%') {
        this.inComment = true
        i += 1
        continue
      }
      if (ch === '(') {
        this.parenDepth = 1
        i += 1
        continue
      }
      if (ch === '<') {
        if (i + 1 < limit && text[i + 1] === '<') {
          this.stack.push(i)
          i += 2
          continue
        }
        // Only enter hex-string mode when `<` is not split at `limit` (a lone `<` before `limit` cannot be `<<`).
        this.inHex = true
        i += 1
        continue
      }
      if (ch === '>' && i + 1 < limit && text[i + 1] === '>') {
        const open = this.stack.pop()
        i += 2
        if (open !== undefined && this.stack.length === 0) {
          this.lastClosed = { start: open, end: i }
        }
        continue
      }
      i += 1
    }
    this.pos = i
    if (!this.lastClosed || this.stack.length !== 0 || this.parenDepth !== 0 || this.inComment || this.inHex) {
      return null
    }
    let k = this.lastClosed.end
    while (k < limit) {
      const c = text.charCodeAt(k)
      if (c === 0x25) { // PDF `%` comment acts as whitespace until EOL
        while (k < limit && text.charCodeAt(k) !== 0x0a && text.charCodeAt(k) !== 0x0d) k += 1
        continue
      }
      if (c !== 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x0c && c !== 0x00) {
        return null
      }
      k += 1
    }
    return { dict: text.slice(this.lastClosed.start, this.lastClosed.end), start: this.lastClosed.start }
  }
}

function decodeAsciiHex(raw: Uint8Array, maxLen: number): Uint8Array | null {
  const text = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('latin1')
  const end = text.indexOf('>')
  const body = (end >= 0 ? text.slice(0, end) : text).replace(/\s+/g, '')
  if (!/^[0-9a-fA-F]*$/.test(body)) return null
  const padded = body.length % 2 === 1 ? `${body}0` : body
  if (padded.length / 2 > maxLen) return null
  return Buffer.from(padded, 'hex')
}

function decodeAscii85(raw: Uint8Array, maxLen: number): Uint8Array | null {
  const out: number[] = []
  let group = 0
  let count = 0
  for (let i = 0; i < raw.length; i += 1) {
    const c = raw[i]!
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d || c === 0x0c || c === 0x00) continue
    if (c === 0x7e) { // '~>' EOD marker
      if (i + 1 < raw.length && raw[i + 1] === 0x3e) break
      return null
    }
    if (c === 0x7a) { // 'z' = four zero bytes
      if (count !== 0) return null
      if (out.length + 4 > maxLen) return null
      out.push(0, 0, 0, 0)
      continue
    }
    if (c < 0x21 || c > 0x75) return null
    group = group * 85 + (c - 0x21)
    count += 1
    if (count === 5) {
      if (group > 0xffffffff || out.length + 4 > maxLen) return null
      out.push((group >>> 24) & 0xff, (group >>> 16) & 0xff, (group >>> 8) & 0xff, group & 0xff)
      group = 0
      count = 0
    }
  }
  if (count === 1) return null
  if (count > 1) {
    for (let k = count; k < 5; k += 1) group = group * 85 + 84
    if (group > 0xffffffff) return null
    const extra = count - 1
    if (out.length + extra > maxLen) return null
    for (let b = 0; b < extra; b += 1) out.push((group >>> (24 - b * 8)) & 0xff)
  }
  return Uint8Array.from(out)
}

/** Parse /Filter name or array from a normalized PDF stream dictionary. Returns null if malformed/indirect. */
function parsePdfFilters(dictNorm: string): string[] | null {
  const idx = dictNorm.search(/\/Filter(?=[\s/<>\[(\x00]|$)/)
  if (idx < 0) return []
  const after = dictNorm.slice(idx + 7).trimStart()
  if (after.startsWith('/')) {
    const m = /^\/([^\s/<>[\]()]+)/.exec(after)
    return m ? [m[1]!] : null
  }
  if (after.startsWith('[')) {
    const close = after.indexOf(']')
    if (close < 0) return null
    const inner = after.slice(1, close).trim()
    if (!inner) return []
    const tokens = inner.match(/\/[^\s/<>[\]()]+/g)
    if (!tokens || tokens.join('').length !== inner.replace(/\s+/g, '').length) return null
    return tokens.map((tok) => tok.slice(1))
  }
  return null
}

/** Returns true if /DecodeParms uses a non-trivial predictor (>1) or an opaque indirect reference. */
function hasOpaqueDecodeParms(dictNorm: string): boolean {
  const idx = dictNorm.search(/\/DecodeParms(?=[\s/<>\[(\x00]|$)/)
  if (idx < 0) return false
  const after = dictNorm.slice(idx + 12).trimStart()
  if (after.startsWith('null')) return false
  if (/^\d+\s+\d+\s+R\b/.test(after)) return true
  if (after.startsWith('[')) {
    const close = after.indexOf(']')
    if (close < 0) return true
    const arr = after.slice(0, close + 1)
    if (/\b\d+\s+\d+\s+R\b/.test(arr)) return true
  }
  for (const m of after.matchAll(/\/Predictor\s+(\d+)/g)) {
    if (Number(m[1]) > 1) return true
  }
  return false
}

function collectEfRefs(text: string, out: Set<string>, indirectObjects: Map<string, string[]>): ScanResult {
  const efRe = /\/EF(?=[\s<])/g
  let m: RegExpExecArray | null
  while ((m = efRe.exec(text)) !== null) {
    let i = m.index + 3
    while (i < text.length && /\s/.test(text[i]!)) i += 1
    if (text[i] === '<' && text[i + 1] === '<') {
      const parsed = extractPdfDictAt(text, i)
      if (parsed === null) {
        return { ok: false, code: 'active_content', detail: 'malformed PDF /EF dictionary' }
      }
      efRe.lastIndex = Math.max(efRe.lastIndex, parsed.endPos)
      const refRe = /\b(\d+)\s+\d+\s+R\b/g
      let r: RegExpExecArray | null
      while ((r = refRe.exec(parsed.body)) !== null) out.add(r[1]!)
      continue
    }
    const ind = /^(\d+)\s+\d+\s+R\b/.exec(text.slice(i, i + 32))
    if (ind) {
      const targets = indirectObjects.get(ind[1]!)
      if (!targets || targets.length === 0) {
        return { ok: false, code: 'active_content', detail: 'unresolvable indirect PDF /EF dictionary' }
      }
      for (const target of targets) {
        const parsed = extractPdfDictAt(target, 0)
        if (parsed === null) {
          return { ok: false, code: 'active_content', detail: 'unresolvable indirect PDF /EF dictionary' }
        }
        const refRe = /\b(\d+)\s+\d+\s+R\b/g
        let r: RegExpExecArray | null
        while ((r = refRe.exec(parsed.body)) !== null) out.add(r[1]!)
      }
    }
  }
  return { ok: true }
}

function findPrecedingObjNum(text: string, dictStart: number): string | null {
  const prefix = text.slice(Math.max(0, dictStart - 48), dictStart)
  const m = /(\d+)\s+\d+\s+obj\s*$/.exec(prefix)
  return m ? m[1]! : null
}

function inspectEmbeddedPayload(payload: Uint8Array, depth: number): ScanResult {
  if (payload.length === 0) return { ok: true }
  if (payload.length <= 256 * 1024) {
    const sample = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString('latin1')
    if (sample.includes(EICAR)) return { ok: false, code: 'malware', detail: 'EICAR-Test-File' }
  }
  // Windows PE/MZ executable
  if (payload.length >= 64 && payload[0] === 0x4d && payload[1] === 0x5a) {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    const peOff = view.getUint32(60, true)
    const hasPe = peOff + 4 <= payload.length && payload[peOff] === 0x50 && payload[peOff + 1] === 0x45 && payload[peOff + 2] === 0 && payload[peOff + 3] === 0
    const stub = Buffer.from(payload.buffer, payload.byteOffset, Math.min(payload.length, 256)).toString('latin1')
    if (hasPe || stub.includes('This program cannot be run')) {
      return { ok: false, code: 'active_content', detail: 'embedded PDF Windows executable' }
    }
  }
  // ELF executable
  if (payload.length >= 4 && payload[0] === 0x7f && payload[1] === 0x45 && payload[2] === 0x4c && payload[3] === 0x46) {
    return { ok: false, code: 'active_content', detail: 'embedded PDF ELF executable' }
  }
  // Mach-O / Java class binary
  if (payload.length >= 4) {
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
    const magic = view.getUint32(0, false)
    if (magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe || magic === 0xcafebabe) {
      return { ok: false, code: 'active_content', detail: 'embedded PDF binary executable' }
    }
  }
  // Windows .lnk shortcut
  if (payload.length >= 8 && payload[0] === 0x4c && payload[1] === 0 && payload[2] === 0 && payload[3] === 0 && payload[4] === 0x01 && payload[5] === 0x14 && payload[6] === 0x02 && payload[7] === 0) {
    return { ok: false, code: 'active_content', detail: 'embedded PDF Windows shortcut' }
  }
  // Shell script shebang
  if (payload.length >= 3 && payload[0] === 0x23 && payload[1] === 0x21 && (payload[2] === 0x2f || payload[2] === 0x20)) {
    return { ok: false, code: 'active_content', detail: 'embedded PDF shell script' }
  }
  // Active HTML / SVG payload (ignores benign Factur-X/XMP XML documents)
  const headText = Buffer.from(payload.buffer, payload.byteOffset, Math.min(payload.length, 512)).toString('utf8').replace(/^\uFEFF/, '').trimStart()
  if (/^(?:<!doctype\s+html|<html[\s>]|<script[\s>]|<svg[\s>])/i.test(headText) || (/^<\?xml[\s\S]*?<svg[\s>]/i.test(headText))) {
    return { ok: false, code: 'active_content', detail: 'embedded PDF active HTML/SVG' }
  }
  // Nested ZIP / Office / LibreOffice archive
  if (payload.length >= 4 && payload[0] === 0x50 && payload[1] === 0x4b && (payload[2] === 0x03 || payload[2] === 0x05)) {
    return scanZip(payload, false)
  }
  // Nested PDF document
  if (payload.length >= 5 && payload[0] === 0x25 && payload[1] === 0x50 && payload[2] === 0x44 && payload[3] === 0x46 && payload[4] === 0x2d) {
    if (depth >= PDF_MAX_NESTED_DEPTH) return { ok: false, code: 'active_content', detail: 'embedded PDF nesting limit exceeded' }
    return scanPdf(payload, depth + 1)
  }
  return { ok: true }
}

/** Static inspection of PDF bytes for active/executable objects and dangerous embedded files. */
function scanPdf(bytes: Uint8Array, depth = 0): ScanResult {
  const latin1 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
  const normalized = latin1.includes('#') ? decodePdfNames(latin1) : latin1
  const key = PDF_ACTIVE_KEY.exec(normalized)
  if (key) return { ok: false, code: 'active_content', detail: `active PDF object ${key[0]}` }
  if (PDF_OPEN_ACTION_DICT.test(normalized)) return { ok: false, code: 'active_content', detail: 'active PDF OpenAction dictionary' }

  const nonStreamParts: string[] = []
  interface PdfStreamInfo {
    objNum: string | null
    dictNorm: string
    dataStart: number
    dataEnd: number
    strippedCrBeforeLf: boolean
    isEmbeddedType: boolean
    isObjStm: boolean
  }
  const streams: PdfStreamInfo[] = []
  const dictTracker = new PdfDictTracker()
  let cursor = 0
  const streamRe = /(?:^|[\s>])stream(?:\r\n|\n)/g
  let m: RegExpExecArray | null

  while ((m = streamRe.exec(latin1)) !== null) {
    const streamWordOffset = m[0].startsWith('stream') ? m.index : m.index + 1
    const dataStart = m.index + m[0].length
    if (streamWordOffset < cursor) continue
    const prevCursor = cursor

    const dictFound = dictTracker.dictImmediatelyBefore(latin1, streamWordOffset)
    if (!dictFound) {
      // Not preceded by a `<< ... >>` stream dictionary (e.g. `stream` inside a `% comment` or literal string):
      // never swallow bytes up to a later `endstream`; leave `cursor` intact and keep scanning.
      continue
    }
    nonStreamParts.push(latin1.slice(prevCursor, streamWordOffset))

    const dictRaw = dictFound.dict
    let dataEnd = -1
    const lenMatch = /\/Length\s+(\d+)(?!\s+\d+\s+R\b)/.exec(dictRaw)
    if (lenMatch) {
      const declared = Number(lenMatch[1])
      if (declared >= 0 && dataStart + declared <= bytes.length) {
        const after = latin1.slice(dataStart + declared, Math.min(latin1.length, dataStart + declared + 16))
        if (/^\r?\n?endstream\b/.test(after)) dataEnd = dataStart + declared
      }
    }
    let strippedCrBeforeLf = false
    if (dataEnd < 0) {
      const foundEnd = latin1.indexOf('endstream', dataStart)
      if (foundEnd < 0) {
        cursor = dataStart
        break
      }
      dataEnd = foundEnd
      if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0a) {
        dataEnd -= 1
        if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0d) {
          dataEnd -= 1
          strippedCrBeforeLf = true
        }
      }
    }
    const nextCursor = latin1.indexOf('endstream', dataEnd)
    cursor = nextCursor >= 0 ? nextCursor + 9 : dataEnd
    dictTracker.reset(cursor)
    streamRe.lastIndex = cursor

    const dictNorm = dictRaw.includes('#') ? decodePdfNames(dictRaw) : dictRaw
    streams.push({
      objNum: findPrecedingObjNum(latin1, dictFound.start),
      dictNorm,
      dataStart,
      dataEnd,
      strippedCrBeforeLf,
      isEmbeddedType: /\/Type\s*\/EmbeddedFile(?=[\s/<>\[(\x00]|$)/.test(dictNorm),
      isObjStm: /\/Type\s*\/ObjStm(?=[\s/<>\[(\x00]|$)/.test(dictNorm),
    })
  }

  nonStreamParts.push(latin1.slice(cursor))
  const topRaw = nonStreamParts.join('\n')
  const topNorm = topRaw.includes('#') ? decodePdfNames(topRaw) : topRaw
  const isEncryptedPdf = /\/Encrypt\s+(?:\d+\s+\d+\s+R|<<)/.test(topNorm)
  const hasTopEmbeddedRef = /\/(?:EmbeddedFiles?|EF)(?=[\s/<>\[(\x00]|$)/.test(topNorm)
  const hasAnyEmbeddedStream = streams.some((s) => s.isEmbeddedType)
  const hasRawEmbeddedFile = /\/EmbeddedFile(?=[\s/<>\[(\x00]|$)/.test(normalized)
  if (isEncryptedPdf && (hasTopEmbeddedRef || hasAnyEmbeddedStream || hasRawEmbeddedFile)) {
    return { ok: false, code: 'active_content', detail: 'encrypted PDF with embedded file blocked' }
  }
  if (hasRawEmbeddedFile && !hasAnyEmbeddedStream) {
    return { ok: false, code: 'active_content', detail: 'uninspectable /EmbeddedFile object in PDF' }
  }
  if (hasTopEmbeddedRef) {
    const topSub = checkPdfSubtypes(topNorm)
    if (!topSub.ok) return topSub
  }

  const indirectObjects = new Map<string, string[]>()
  collectTopLevelObjects(topNorm, indirectObjects)

  let inflatedTotal = 0
  const decodeStream = (s: PdfStreamInfo, allowEncryptedFlateSkip: boolean): { ok: true; payload: Uint8Array | null } | Extract<ScanResult, { ok: false }> => {
    const filters = parsePdfFilters(s.dictNorm)
    if (filters === null) {
      return { ok: false, code: 'active_content', detail: 'uninspectable PDF stream filter' }
    }
    if (filters.length > 0 && hasOpaqueDecodeParms(s.dictNorm)) {
      return { ok: false, code: 'active_content', detail: 'unsupported PDF stream decode parameters' }
    }
    let current: Uint8Array = bytes.subarray(s.dataStart, s.dataEnd)
    const rawLen = current.length
    for (let fIdx = 0; fIdx < filters.length; fIdx += 1) {
      const filter = filters[fIdx]!
      const remaining = PDF_MAX_INFLATE_TOTAL - inflatedTotal
      if (remaining <= 0) return { ok: false, code: 'active_content', detail: 'PDF stream size limit exceeded' }
      if (filter === 'FlateDecode' || filter === 'Fl') {
        const tryInflate = (buf: Uint8Array): Buffer => inflateSync(buf, { maxOutputLength: remaining })
        try {
          let inflated: Buffer
          try {
            inflated = tryInflate(current)
          } catch (firstErr) {
            // If indirect /Length ended with payload byte 0x0d before an LF-only EOL, retry keeping that 0x0d byte.
            const firstCode = (firstErr as { code?: string } | null)?.code
            if (fIdx === 0 && s.strippedCrBeforeLf && firstCode !== 'ERR_BUFFER_TOO_LARGE' && !(firstErr instanceof RangeError)) {
              inflated = tryInflate(bytes.subarray(s.dataStart, s.dataEnd + 1))
            } else {
              throw firstErr
            }
          }
          inflatedTotal += inflated.length
          if (inflated.length > 10 * 1024 * 1024 && rawLen > 0 && inflated.length / rawLen > ZIP_MAX_RATIO) {
            return { ok: false, code: 'active_content', detail: 'PDF stream bomb ratio blocked' }
          }
          current = inflated
        } catch (err) {
          const code = (err as { code?: string } | null)?.code
          if (code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
            return { ok: false, code: 'active_content', detail: 'PDF stream size limit exceeded' }
          }
          return allowEncryptedFlateSkip
            ? { ok: true, payload: null }
            : { ok: false, code: 'active_content', detail: 'uninspectable FlateDecode PDF stream' }
        }
      } else if (filter === 'ASCIIHexDecode' || filter === 'AHx') {
        const dec = decodeAsciiHex(current, remaining)
        if (!dec) {
          return { ok: false, code: 'active_content', detail: 'uninspectable ASCIIHexDecode PDF stream' }
        }
        inflatedTotal += dec.length
        current = dec
      } else if (filter === 'ASCII85Decode' || filter === 'A85') {
        const dec = decodeAscii85(current, remaining)
        if (!dec) {
          return { ok: false, code: 'active_content', detail: 'uninspectable ASCII85Decode PDF stream' }
        }
        inflatedTotal += dec.length
        current = dec
      } else {
        return { ok: false, code: 'active_content', detail: `unsupported embedded PDF stream filter /${filter}` }
      }
    }
    return { ok: true, payload: current }
  }

  // Pass 1: inspect compressed /ObjStm object streams and populate indirectObjects before resolving /F and /EF refs.
  const objStmTexts: string[] = []
  let objStreamsSeen = 0
  for (const s of streams) {
    if (!s.isObjStm) continue
    objStreamsSeen += 1
    if (objStreamsSeen > PDF_MAX_OBJ_STREAMS) {
      return { ok: false, code: 'active_content', detail: 'too many PDF object streams' }
    }
    // Only skip unreadable Flate bytes on /ObjStm inside an encrypted PDF that has no embedded files.
    const dec = decodeStream(s, isEncryptedPdf && !hasTopEmbeddedRef && !hasAnyEmbeddedStream)
    if (!dec.ok) return dec
    if (!dec.payload) continue
    const objRaw = Buffer.from(dec.payload.buffer, dec.payload.byteOffset, dec.payload.byteLength).toString('latin1')
    const objNorm = objRaw.includes('#') ? decodePdfNames(objRaw) : objRaw
    const objKey = PDF_ACTIVE_KEY.exec(objNorm)
    if (objKey) return { ok: false, code: 'active_content', detail: `active PDF object ${objKey[0]}` }
    if (PDF_OPEN_ACTION_DICT.test(objNorm)) return { ok: false, code: 'active_content', detail: 'active PDF OpenAction dictionary' }
    const subRes = checkPdfSubtypes(objNorm)
    if (!subRes.ok) return subRes
    collectObjStmObjects(s.dictNorm, objNorm, indirectObjects)
    objStmTexts.push(objNorm)
  }

  const efRefs = new Set<string>()
  const topEfRes = collectEfRefs(topNorm, efRefs, indirectObjects)
  if (!topEfRes.ok) return topEfRes
  for (const objNorm of objStmTexts) {
    const objEfRes = collectEfRefs(objNorm, efRefs, indirectObjects)
    if (!objEfRes.ok) return objEfRes
  }

  const hasEmbeddedAny = hasTopEmbeddedRef || hasAnyEmbeddedStream || efRefs.size > 0
  if (isEncryptedPdf && hasEmbeddedAny) {
    return { ok: false, code: 'active_content', detail: 'encrypted PDF with embedded file blocked' }
  }

  const streamObjNums = new Set<string>()
  for (const s of streams) {
    if (s.objNum !== null) streamObjNums.add(s.objNum)
  }

  const topSpec = checkPdfFilespecs(topNorm, indirectObjects, efRefs, streamObjNums, hasEmbeddedAny)
  if (!topSpec.ok) return topSpec
  for (const objNorm of objStmTexts) {
    const objSpec = checkPdfFilespecs(objNorm, indirectObjects, efRefs, streamObjNums, hasEmbeddedAny)
    if (!objSpec.ok) return objSpec
  }

  // Pass 2: inspect every embedded file stream strictly fail-closed (declared /Type /EmbeddedFile OR referenced by /EF).
  let embeddedStreamsSeen = 0
  for (const s of streams) {
    const isEmbedded = s.isEmbeddedType || (s.objNum !== null && efRefs.has(s.objNum))
    if (!isEmbedded) continue
    embeddedStreamsSeen += 1
    if (embeddedStreamsSeen > PDF_MAX_EMBEDDED_STREAMS) {
      return { ok: false, code: 'active_content', detail: 'too many embedded files in PDF' }
    }
    const subRes = checkPdfSubtypes(s.dictNorm)
    if (!subRes.ok) return subRes
    const dec = decodeStream(s, false)
    if (!dec.ok) return dec
    if (!dec.payload) return { ok: false, code: 'active_content', detail: 'uninspectable embedded PDF stream' }
    const embedRes = inspectEmbeddedPayload(dec.payload, depth)
    if (!embedRes.ok) return embedRes
  }

  return { ok: true }
}

const SAFE_SVG_DATA_URI = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]*$/i
const SAFE_XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos'])
const SAFE_SVG_TAGS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'metadata',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textpath', 'image', 'clippath', 'mask', 'pattern', 'marker',
  'lineargradient', 'radialgradient', 'stop', 'filter', 'feblend', 'fecolormatrix',
  'fecomponenttransfer', 'fecomposite', 'feconvolvematrix', 'fediffuselighting',
  'fedisplacementmap', 'fedistantlight', 'fedropshadow', 'feflood', 'fefunca',
  'fefuncb', 'fefuncg', 'fefuncr', 'fegaussianblur', 'femerge', 'femergenode',
  'femorphology', 'feoffset', 'fepointlight', 'fespecularlighting', 'fespotlight',
  'fetile', 'feturbulence', 'style', 'switch', 'view', 'solidcolor', 'a',
])
// Match any XML namespace prefix including non-ASCII Unicode name characters.
const XML_PREFIX = '(?:[^\\s<>/=:"\'?]+:)?'
const SVG_EVENT_ATTR = new RegExp(`[\\s/:"']${XML_PREFIX}on[a-z]{2,}\\s*=`, 'i')
const SVG_DANGEROUS_CSS = /@(?:import|namespace|font-face)\b|(?:^|[\s:,(;])(?:expression|image-set|-webkit-image-set|cross-fade|-webkit-cross-fade|element|-moz-element|src|image)\s*\(|(?:^|[\s;])(?:behavior|-moz-binding)\s*:/i

function decodeXmlEntities(raw: string): { text: string; invalid: boolean } {
  let invalid = false
  const text = raw
    .replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex: string) => {
      const trimmed = hex.replace(/^0+/, '')
      if (!trimmed || trimmed.length > 6) { invalid = true; return '' }
      const cp = parseInt(trimmed, 16)
      if (cp <= 0 || cp > 0x10ffff) { invalid = true; return '' }
      return String.fromCodePoint(cp)
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const trimmed = dec.replace(/^0+/, '')
      if (!trimmed || trimmed.length > 7) { invalid = true; return '' }
      const cp = parseInt(trimmed, 10)
      if (cp <= 0 || cp > 0x10ffff) { invalid = true; return '' }
      return String.fromCodePoint(cp)
    })
    .replace(/&(colon|tab|newline);/gi, (_, name: string) => {
      const low = name.toLowerCase()
      return low === 'colon' ? ':' : low === 'tab' ? '\t' : '\n'
    })
  return { text, invalid }
}

function stripCssComments(raw: string): string | null {
  let i = raw.indexOf('/*')
  if (i < 0) return raw
  let out = ''
  let pos = 0
  while (i >= 0) {
    out += raw.slice(pos, i)
    const end = raw.indexOf('*/', i + 2)
    if (end < 0) return null
    pos = end + 2
    i = raw.indexOf('/*', pos)
  }
  return out + raw.slice(pos)
}

function decodeCssEscapesOnly(raw: string): string {
  return raw
    .replace(/\\\r?\n/g, '')
    .replace(/\\([0-9a-fA-F]{1,6})[\t\n\f\r ]?/g, (_, hex: string) => {
      const cp = parseInt(hex, 16)
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ''
    })
    .replace(/\\([^\r\n])/g, '$1')
}

function checkCssSurface(surface: string): string | null {
  if (SVG_DANGEROUS_CSS.test(surface)) return 'active CSS in .svg archive entry'
  if (/(?:javascript|vbscript):/i.test(surface.replace(/[\x00-\x20]+/g, ''))) return 'script URI in .svg archive entry'
  const lower = surface.toLowerCase()
  let uIdx = lower.indexOf('url(')
  while (uIdx >= 0) {
    const prev = uIdx > 0 ? lower[uIdx - 1]! : ' '
    if (!/[a-z0-9_-]/.test(prev)) {
      const close = surface.indexOf(')', uIdx + 4)
      if (close < 0) return 'unterminated CSS url() in .svg archive entry'
      const inner = surface.slice(uIdx + 4, close).trim().replace(/^["']|["']$/g, '')
      if (inner.includes('(') || isUnsafeSvgUri(inner)) return 'unsafe CSS url() in .svg archive entry'
      // Advance strictly past `close` so every byte is visited at most once (prevents O(n^2) on `url(#url(#...)`).
      uIdx = lower.indexOf('url(', close + 1)
      continue
    }
    uIdx = lower.indexOf('url(', uIdx + 4)
  }
  return null
}

const SVG_URI_ATTRS = new Set(['href', 'src', 'action', 'formaction'])

/** Strict allowlist for SVG URI references: only empty, same-document `#fragment`, or raster base64 `data:image/*`. */
function isUnsafeSvgUri(raw: string): boolean {
  const compact = raw.replace(/[\x00-\x20]+/g, '')
  if (!compact) return false
  if (/^#[^\s"'()<>`]+$/.test(compact)) return false
  if (SAFE_SVG_DATA_URI.test(compact)) return false
  return true
}

const SAFE_SVG_ENCODINGS = new Set(['utf-8', 'utf8', 'us-ascii', 'ascii'])

function hasForbiddenControlByte(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i]!
    if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) || b === 0x7f) return true
  }
  return false
}

/** Reject active/scriptable/external-referencing SVG content while allowing clean static vector assets inside ZIP archives. */
function scanSvgContent(svgBytes: Uint8Array): string | null {
  if (hasForbiddenControlByte(svgBytes)) return 'control byte or non-UTF-8 .svg in archive'
  let rawText: string
  try {
    rawText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(svgBytes)
  } catch {
    return 'non-UTF-8 .svg in archive'
  }
  const xmlDecl = rawText.trimStart().match(/^<\?xml\b([^?]*)\?>/i)
  if (xmlDecl) {
    const enc = xmlDecl[1]!.match(/\bencoding\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s?>]+))/i)
    if (enc) {
      const declared = (enc[1] ?? enc[2] ?? enc[3] ?? '').trim().toLowerCase()
      if (!SAFE_SVG_ENCODINGS.has(declared)) return `unsupported XML encoding (${declared || 'empty'}) in .svg archive entry`
    }
  } else if (/\bencoding\s*=/i.test(rawText.slice(0, 256)) && rawText.trimStart().toLowerCase().startsWith('<?xml')) {
    return 'malformed XML declaration in .svg archive entry'
  }
  // Reject any named entity (including Unicode) outside the 5 built-in XML entities.
  const namedEntityRe = /&([^\s&#;]+);/g
  let entMatch: RegExpExecArray | null
  while ((entMatch = namedEntityRe.exec(rawText)) !== null) {
    if (!SAFE_XML_ENTITIES.has(entMatch[1]!)) return 'custom XML entity in .svg archive entry'
  }
  const { text: decoded, invalid } = decodeXmlEntities(rawText)
  if (invalid) return 'invalid XML character reference in .svg archive entry'
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(decoded)) return 'control character in .svg archive entry'
  // Strict element-name allowlist across any namespace prefix (including Unicode prefixes like `<ö:script>`).
  const openTagRe = /<\s*([^\s/!?>"][^\s/>"]*)/g
  let tagMatch: RegExpExecArray | null
  while ((tagMatch = openTagRe.exec(decoded)) !== null) {
    const rawName = tagMatch[1]!
    const localName = (rawName.includes(':') ? rawName.slice(rawName.lastIndexOf(':') + 1) : rawName).toLowerCase()
    if (!SAFE_SVG_TAGS.has(localName)) return `disallowed element <${localName}> in .svg archive entry`
  }
  if (SVG_EVENT_ATTR.test(decoded)) return 'event handler in .svg archive entry'
  if (/<!\s*(?:doctype|entity|element|attlist|notation)\b/i.test(decoded)) {
    return 'DTD declaration in .svg archive entry'
  }
  if (/<\?\s*xml-stylesheet\b/i.test(decoded)) return 'xml-stylesheet in .svg archive entry'
  if (/1999\/xhtml|2001\/xml-events/i.test(decoded)) return 'unsafe XML namespace in .svg archive entry'
  // Check CSS both without comment stripping (so fake `/*`...`*/` in non-CSS attributes cannot hide real CSS)
  // and with comment stripping (so `@imp/*x*/ort` or `u/*x*/rl(` cannot split tokens).
  const rawCssIssue = checkCssSurface(decodeCssEscapesOnly(decoded))
  if (rawCssIssue) return rawCssIssue
  const uncommented = stripCssComments(decoded)
  if (uncommented === null) return 'unterminated CSS comment in .svg archive entry'
  if (uncommented !== decoded) {
    const strippedCssIssue = checkCssSurface(decodeCssEscapesOnly(uncommented))
    if (strippedCssIssue) return strippedCssIssue
  }
  // Linear-time URI attribute scan (stops local name at `:` so any namespace prefix is checked without regex backtracking).
  let eq = decoded.indexOf('=')
  while (eq >= 0) {
    let ns = eq
    while (ns > 0 && /\s/.test(decoded[ns - 1]!)) ns -= 1
    const ne = ns
    while (ns > 0 && !/[\s<>/:"'?=]/.test(decoded[ns - 1]!)) ns -= 1
    if (SVG_URI_ATTRS.has(decoded.slice(ns, ne).toLowerCase())) {
      let vs = eq + 1
      while (vs < decoded.length && /\s/.test(decoded[vs]!)) vs += 1
      const q = decoded[vs]
      let ve = vs
      if (q === '"' || q === "'") {
        vs += 1
        ve = decoded.indexOf(q, vs)
        if (ve < 0) return 'unterminated attribute in .svg archive entry'
      } else {
        while (ve < decoded.length && !/[\s>]/.test(decoded[ve]!)) ve += 1
      }
      if (isUnsafeSvgUri(decoded.slice(vs, ve))) return 'unsafe URI in .svg archive entry'
      eq = decoded.indexOf('=', ve + 1)
      continue
    }
    eq = decoded.indexOf('=', eq + 1)
  }
  return null
}

function isAppleDoubleMetadata(entryName: string, base: string, bytes: Uint8Array): boolean {
  return entryName.startsWith('__MACOSX/') && base.startsWith('._')
    && bytes.length >= 4 && bytes.length <= 64 * 1024
    && bytes[0] === 0x00 && bytes[1] === 0x05 && bytes[2] === 0x16 && bytes[3] === 0x07
}

/** Parse ZIP Central Directory to block encrypted zips, zip bombs, path traversal, macros, and nested executables. */
function scanZip(bytes: Uint8Array, allowCleanSvg = true): ScanResult {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 22) return { ok: false, code: 'archive_threat', detail: 'truncated zip archive' }
  // Locate End of Central Directory (0x06054b50) scanning backwards from the tail.
  const minPos = Math.max(0, bytes.length - 65_557)
  let eocd = -1
  for (let i = bytes.length - 22; i >= minPos; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return { ok: false, code: 'archive_threat', detail: 'invalid zip directory' }

  const totalEntries = view.getUint16(eocd + 10, true)
  const cdSize = view.getUint32(eocd + 12, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  if (totalEntries > ZIP_MAX_ENTRIES) return { ok: false, code: 'archive_threat', detail: 'too many archive entries' }
  if (cdOffset + cdSize > eocd) return { ok: false, code: 'archive_threat', detail: 'corrupt zip central directory' }

  let pos = cdOffset
  let totalUncompressed = 0
  let totalSvgBytes = 0
  const seenSvgNames = new Set<string>()
  const decoder = new TextDecoder('utf-8', { fatal: false })
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > cdOffset + cdSize || view.getUint32(pos, true) !== 0x02014b50) {
      return { ok: false, code: 'archive_threat', detail: 'corrupt zip entry header' }
    }
    const flags = view.getUint16(pos + 8, true)
    // Bit 0 = encrypted entry: attackers use password-protected zips to evade AV inspection.
    if ((flags & 0x1) !== 0) return { ok: false, code: 'archive_threat', detail: 'encrypted archive blocked' }
    const method = view.getUint16(pos + 10, true)
    const cdCrc = view.getUint32(pos + 16, true)
    const compressed = view.getUint32(pos + 20, true)
    const uncompressed = view.getUint32(pos + 24, true)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    const localOffset = view.getUint32(pos + 42, true)
    if (pos + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      return { ok: false, code: 'archive_threat', detail: 'truncated zip entry metadata' }
    }
    totalUncompressed += uncompressed
    if (totalUncompressed > ZIP_MAX_UNCOMPRESSED) return { ok: false, code: 'archive_threat', detail: 'archive uncompressed size limit exceeded' }
    if (totalUncompressed > 10 * 1024 * 1024 && bytes.length > 0 && totalUncompressed / bytes.length > ZIP_MAX_RATIO) {
      return { ok: false, code: 'archive_threat', detail: 'archive bomb ratio blocked' }
    }
    const entryName = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    if (entryName.startsWith('/') || entryName.startsWith('\\') || /^[a-zA-Z]:/.test(entryName) || /(^|[\\/])\.\.([\\/]|$)/.test(entryName)) {
      return { ok: false, code: 'archive_threat', detail: 'archive path traversal blocked' }
    }
    if (!entryName.endsWith('/') && !entryName.endsWith('\\')) {
      const base = (entryName.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/[. ]+$/g, '')
      if (base === 'vbaproject.bin') return { ok: false, code: 'archive_threat', detail: 'office macro blocked' }
      const dot = base.lastIndexOf('.')
      if (dot > 0 && dot < base.length - 1) {
        const ext = base.slice(dot + 1)
        if (ext === 'svg' && allowCleanSvg) {
          const normSvgKey = entryName.replace(/\\/g, '/').normalize('NFC').replace(/[. ]+$/g, '').toLowerCase()
          if (seenSvgNames.has(normSvgKey)) return { ok: false, code: 'archive_threat', detail: 'duplicate .svg entry in archive' }
          seenSvgNames.add(normSvgKey)
          if ((flags & 0x08) !== 0 || compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff || uncompressed > ZIP_MAX_SVG_BYTES) {
            return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
          }
          if (localOffset + 30 > eocd || view.getUint32(localOffset, true) !== 0x04034b50) {
            return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
          }
          const lhFlags = view.getUint16(localOffset + 6, true)
          const lhMethod = view.getUint16(localOffset + 8, true)
          const lhCrc = view.getUint32(localOffset + 14, true)
          const lhCompressed = view.getUint32(localOffset + 18, true)
          const lhUncompressed = view.getUint32(localOffset + 22, true)
          const lhNameLen = view.getUint16(localOffset + 26, true)
          const lhExtraLen = view.getUint16(localOffset + 28, true)
          const dataStart = localOffset + 30 + lhNameLen + lhExtraLen
          if (lhFlags !== flags || lhMethod !== method || lhCrc !== cdCrc || lhCompressed !== compressed || lhUncompressed !== uncompressed || lhNameLen !== nameLen || dataStart + compressed > eocd) {
            return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
          }
          const localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + lhNameLen))
          if (localName !== entryName) return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
          let svgBytes: Uint8Array
          if (method === 0) {
            if (compressed !== uncompressed) return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
            svgBytes = bytes.subarray(dataStart, dataStart + compressed)
          } else if (method === 8) {
            try {
              svgBytes = inflateRawSync(bytes.subarray(dataStart, dataStart + compressed), { maxOutputLength: ZIP_MAX_SVG_BYTES })
            } catch {
              return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
            }
            if (svgBytes.length > 1024 * 1024 && compressed > 0 && svgBytes.length / compressed > ZIP_MAX_RATIO) {
              return { ok: false, code: 'archive_threat', detail: 'archive bomb ratio blocked' }
            }
          } else {
            return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
          }
          if (svgBytes.length !== uncompressed || (Bun.hash.crc32(svgBytes) >>> 0) !== cdCrc) {
            return { ok: false, code: 'archive_threat', detail: 'uninspectable .svg in archive' }
          }
          totalSvgBytes += svgBytes.length
          if (totalSvgBytes > ZIP_MAX_SVG_TOTAL) return { ok: false, code: 'archive_threat', detail: 'archive uncompressed size limit exceeded' }
          if (!isAppleDoubleMetadata(entryName, base, svgBytes)) {
            const svgIssue = scanSvgContent(svgBytes)
            if (svgIssue) return { ok: false, code: 'archive_threat', detail: svgIssue }
          }
        } else if (DANGEROUS_ZIP_EXTS.has(ext)) {
          return { ok: false, code: 'archive_threat', detail: `blocked executable or script (.${ext}) in archive` }
        }
      }
    }
    pos += 46 + nameLen + extraLen + commentLen
  }
  return { ok: true }
}

/** Static, zero-dependency threat screening. */
export function scanStatic(bytes: Uint8Array, type: string): ScanResult {
  if (bytes.length <= 256 * 1024) {
    const sample = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1')
    if (sample.includes(EICAR)) return { ok: false, code: 'malware', detail: 'EICAR-Test-File' }
  }
  if (type === 'application/pdf') return scanPdf(bytes)
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05)) {
    return scanZip(bytes)
  }
  return { ok: true }
}

/** Opens `host:port` or `/path/to/socket`. */
function connectClamd(endpoint: string) {
  if (endpoint.startsWith('/')) return createConnection({ path: endpoint })
  const at = endpoint.lastIndexOf(':')
  const host = at > 0 ? endpoint.slice(0, at) : '127.0.0.1'
  const port = at > 0 ? Number(endpoint.slice(at + 1)) || 3310 : 3310
  return createConnection({ host, port })
}

/** One command to `clamd` and its whole answer; `write` sends what follows the command. */
function askClamd(endpoint: string, command: string, timeoutMs: number, write?: (socket: Socket, settled: () => boolean) => void): Promise<{ reply: string } | { failure: ScanFailure; detail: string }> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result: { reply: string } | { failure: ScanFailure; detail: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(result)
    }
    const socket = connectClamd(endpoint)
    const timer = setTimeout(() => finish({ failure: 'timeout', detail: 'clamd timed out' }), timeoutMs)
    const chunks: Buffer[] = []
    const answered = (): void => finish({ reply: Buffer.concat(chunks).toString('utf8').replace(/\0+$/, '').trim() })
    socket.on('error', (error: NodeJS.ErrnoException) => finish({
      failure: error.code === 'ECONNREFUSED' ? 'refused' : error.code === 'ENOENT' ? 'socket_missing' : error.code === 'ETIMEDOUT' ? 'timeout' : 'unreachable',
      detail: error.message,
    }))
    socket.on('data', (chunk) => {
      const buf = Buffer.from(chunk)
      chunks.push(buf)
      if (buf.includes(0)) answered()
    })
    socket.on('end', answered)
    socket.on('connect', () => {
      const go = (): void => write?.(socket, () => settled)
      if (!socket.write(`z${command}\0`)) socket.once('drain', go)
      else go()
    })
  })
}

/** Whether `clamd` answers there, and if not, why. */
export async function pingClamd(endpoint: string, timeoutMs = 3000): Promise<{ ok: true } | { ok: false; failure: ScanFailure; detail: string }> {
  const said = await askClamd(endpoint, 'PING', timeoutMs)
  if ('failure' in said) return { ok: false, ...said }
  return said.reply === 'PONG' ? { ok: true } : { ok: false, failure: 'bad_reply', detail: said.reply || 'empty clamd response' }
}

/**
 * Serialize ClamAV INSTREAM scans to concurrency = 1 so a 2 vCPU VPS never saturates
 * voice/WebSocket threads when multiple large uploads confirm simultaneously.
 */
let clamdTail: Promise<void> = Promise.resolve()
function serializeClamd<T>(task: () => Promise<T>): Promise<T> {
  const prev = clamdTail
  let release!: () => void
  clamdTail = new Promise<void>((resolve) => { release = resolve })
  return prev.then(task).finally(() => release())
}

function parseClamdReply(said: { reply: string } | { failure: ScanFailure; detail: string }): ScanResult {
  if ('failure' in said) return { ok: false, code: 'unavailable', ...said }
  if (/^stream:\s*OK$/i.test(said.reply)) return { ok: true }
  const found = /^stream:\s*(.+?)\s+FOUND$/i.exec(said.reply)
  if (found) {
    const sig = found[1]!.trim()
    // ClamAV `AlertExceedsMax yes` emits `Heuristics.Limits.Exceeded.*` when a benign archive/file exceeds scan caps.
    if (/^Heuristics\.Limits\.Exceeded\b/i.test(sig)) {
      return { ok: false, code: 'archive_threat', detail: sig }
    }
    return { ok: false, code: 'malware', detail: sig }
  }
  return { ok: false, code: 'unavailable', failure: 'bad_reply', detail: said.reply || 'empty clamd response' }
}

/** Stream bytes to a ClamAV daemon (`clamd`) via INSTREAM over TCP (`host:port`) or Unix socket (`/path`). */
export async function scanWithClamd(bytes: Uint8Array, endpoint: string, timeoutMs = CLAMD_TIMEOUT_MS): Promise<ScanResult> {
  return serializeClamd(async () => {
    const said = await askClamd(endpoint, 'INSTREAM', timeoutMs, (socket, settled) => {
      const header = Buffer.allocUnsafe(4)
      let offset = 0
      const pump = (): void => {
        if (settled()) return
        while (offset < bytes.length) {
          const slice = bytes.subarray(offset, Math.min(bytes.length, offset + CLAMD_CHUNK))
          offset += slice.length
          header.writeUInt32BE(slice.length, 0)
          const frame = Buffer.allocUnsafe(4 + slice.length)
          header.copy(frame, 0)
          frame.set(slice, 4)
          if (!socket.write(frame)) {
            socket.once('drain', pump)
            return
          }
        }
        socket.end(Buffer.alloc(4))
      }
      pump()
    })
    return parseClamdReply(said)
  })
}

/**
 * Stream an AsyncIterable (opened lazily AFTER acquiring the concurrency-1 ClamAV FIFO lock so R2
 * GET connections never idle-timeout while queued behind another scan) directly to `clamd INSTREAM`
 * in 64 KiB framed chunks with backpressure. Constant < 2 MiB RAM even on 100 MiB files.
 */
export async function scanStreamWithClamd(
  openStream: () => Promise<AsyncIterable<Uint8Array> | null>,
  endpoint: string,
  timeoutMs = CLAMD_TIMEOUT_MS,
): Promise<ScanResult> {
  return serializeClamd(async () => {
    const stream = await openStream()
    if (!stream) return { ok: false, code: 'unavailable', failure: 'unreachable', detail: 'object stream unavailable' }
    let eicarHit = false
    const said = await askClamd(endpoint, 'INSTREAM', timeoutMs, (socket, settled) => {
      void (async () => {
        const header = Buffer.allocUnsafe(4)
        const headChunks: Uint8Array[] = []
        let headBytes = 0
        try {
          for await (const raw of stream) {
            if (settled()) return
            const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
            if (headBytes < 256 * 1024 && chunk.length > 0) {
              const take = chunk.subarray(0, Math.min(chunk.length, 256 * 1024 - headBytes))
              headChunks.push(take)
              headBytes += take.length
              if (headBytes >= EICAR.length) {
                const sample = Buffer.concat(headChunks).toString('latin1')
                if (sample.includes(EICAR)) {
                  eicarHit = true
                  socket.destroy()
                  return
                }
              }
            }
            let offset = 0
            while (offset < chunk.length) {
              if (settled()) return
              const slice = chunk.subarray(offset, Math.min(chunk.length, offset + CLAMD_CHUNK))
              offset += slice.length
              header.writeUInt32BE(slice.length, 0)
              const frame = Buffer.allocUnsafe(4 + slice.length)
              header.copy(frame, 0)
              frame.set(slice, 4)
              if (!socket.write(frame)) {
                await new Promise<void>((resolve) => {
                  const done = (): void => {
                    socket.off('drain', done)
                    socket.off('close', done)
                    socket.off('error', done)
                    resolve()
                  }
                  socket.once('drain', done)
                  socket.once('close', done)
                  socket.once('error', done)
                })
              }
            }
          }
          if (!settled()) socket.write(Buffer.alloc(4))
        } catch {
          if (!settled()) socket.destroy()
        }
      })()
    })
    if (eicarHit) return { ok: false, code: 'malware', detail: 'EICAR-Test-File' }
    return parseClamdReply(said)
  })
}

/** True when a trailing slice contains a ZIP End-of-Central-Directory (`PK\x05\x06`) signature. */
export function hasZipEocdPolyglot(tailBytes?: Uint8Array | null): boolean {
  if (!tailBytes || tailBytes.length < 22) return false
  for (let i = tailBytes.length - 22; i >= 0; i -= 1) {
    if (tailBytes[i] === 0x50 && tailBytes[i + 1] === 0x4b && tailBytes[i + 2] === 0x05 && tailBytes[i + 3] === 0x06) {
      return true
    }
  }
  return false
}

/**
 * Validate structural container markers for large (> 100 MiB) video uploads so disguised
 * executables, ZIP polyglots (checked across a 70 KiB tail covering max 65,557-byte EOCD comments),
 * or scripts cannot bypass ClamAV's 100 MiB scan ceiling.
 */
export function verifyLargeVideoContainer(
  headBytes: Uint8Array,
  detectedType: string,
  tailBytes?: Uint8Array | null,
): ScanResult {
  if (headBytes.length < 16) return { ok: false, code: 'archive_threat', detail: 'truncated video header' }
  if (hasZipEocdPolyglot(tailBytes)) {
    return { ok: false, code: 'archive_threat', detail: 'polyglot ZIP EOCD in large video tail' }
  }
  if (detectedType === 'video/mp4' || detectedType === 'video/quicktime') {
    // Valid ISO BMFF starts with an `ftyp` box (size >= 12, box type at offset 4..8).
    const boxSize = new DataView(headBytes.buffer, headBytes.byteOffset, headBytes.byteLength).getUint32(0, false)
    const boxType = Buffer.from(headBytes.subarray(4, 8)).toString('ascii')
    if (boxType !== 'ftyp' || boxSize < 12 || boxSize > 4096) {
      return { ok: false, code: 'archive_threat', detail: 'invalid MP4 container header' }
    }
    return { ok: true }
  }
  if (detectedType === 'video/webm') {
    if (headBytes[0] !== 0x1a || headBytes[1] !== 0x45 || headBytes[2] !== 0xdf || headBytes[3] !== 0xa3) {
      return { ok: false, code: 'archive_threat', detail: 'invalid WebM EBML header' }
    }
    return { ok: true }
  }
  if (detectedType === 'video/ogg') {
    if (Buffer.from(headBytes.subarray(0, 4)).toString('ascii') !== 'OggS') {
      return { ok: false, code: 'archive_threat', detail: 'invalid Ogg container header' }
    }
    return { ok: true }
  }
  return { ok: false, code: 'archive_threat', detail: 'unsupported large video container' }
}

const LARGE_ZIP_MAX_CD_BYTES = 16 * 1024 * 1024

/**
 * Inspect a large (> 100 MiB) ZIP/Office archive strictly from bounded byte ranges (tail EOCD +
 * Central Directory slice, <= 16 MiB RAM) so 1100 MiB+ archives never spike server memory while
 * still blocking encrypted entries, path traversal, Office macros, executables/scripts, and ZIP bombs.
 */
export async function scanLargeZipFromRanges(
  readRange: (start: number, end: number) => Promise<Uint8Array | null>,
  fileSize: number,
  maxUncompressedBytes: number,
): Promise<ScanResult> {
  if (fileSize < 22) return { ok: false, code: 'archive_threat', detail: 'truncated zip archive' }
  const tailLen = Math.min(fileSize, 70 * 1024)
  const tailStart = fileSize - tailLen
  const tail = await readRange(tailStart, fileSize - 1)
  if (!tail || tail.length < 22) return { ok: false, code: 'archive_threat', detail: 'unreadable zip tail' }
  const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  let relEocd = -1
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === 0x06054b50) { relEocd = i; break }
  }
  if (relEocd < 0) return { ok: false, code: 'archive_threat', detail: 'invalid zip directory' }
  const eocdOffset = tailStart + relEocd
  const totalEntries = tailView.getUint16(relEocd + 10, true)
  const cdSize = tailView.getUint32(relEocd + 12, true)
  const cdOffset = tailView.getUint32(relEocd + 16, true)
  // Reject ZIP64 sentinels (0xffff / 0xffffffff) or absurd central directories that cannot be bounded safely.
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { ok: false, code: 'archive_threat', detail: 'uninspectable zip64 archive blocked' }
  }
  if (totalEntries > ZIP_MAX_ENTRIES) return { ok: false, code: 'archive_threat', detail: 'too many archive entries' }
  if (cdSize > LARGE_ZIP_MAX_CD_BYTES || cdOffset + cdSize > eocdOffset) {
    return { ok: false, code: 'archive_threat', detail: 'corrupt or oversized zip central directory' }
  }
  const cd = cdSize === 0
    ? new Uint8Array(0)
    : cdOffset >= tailStart && (cdOffset + cdSize) <= fileSize
      ? tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize)
      : await readRange(cdOffset, cdOffset + cdSize - 1)
  if (!cd || cd.length < cdSize) return { ok: false, code: 'archive_threat', detail: 'unreadable zip central directory' }

  const view = new DataView(cd.buffer, cd.byteOffset, cd.byteLength)
  const decoder = new TextDecoder('utf-8', { fatal: false })
  let pos = 0
  let totalUncompressed = 0
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > cd.length || view.getUint32(pos, true) !== 0x02014b50) {
      return { ok: false, code: 'archive_threat', detail: 'corrupt zip entry header' }
    }
    const flags = view.getUint16(pos + 8, true)
    if ((flags & 0x1) !== 0) return { ok: false, code: 'archive_threat', detail: 'encrypted archive blocked' }
    const uncompressed = view.getUint32(pos + 24, true)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    if (pos + 46 + nameLen + extraLen + commentLen > cd.length) {
      return { ok: false, code: 'archive_threat', detail: 'truncated zip entry metadata' }
    }
    totalUncompressed += uncompressed
    if (totalUncompressed > maxUncompressedBytes) {
      return { ok: false, code: 'archive_threat', detail: 'archive uncompressed size limit exceeded' }
    }
    if (totalUncompressed > 10 * 1024 * 1024 && fileSize > 0 && totalUncompressed / fileSize > ZIP_MAX_RATIO) {
      return { ok: false, code: 'archive_threat', detail: 'archive bomb ratio blocked' }
    }
    const entryName = decoder.decode(cd.subarray(pos + 46, pos + 46 + nameLen))
    if (entryName.startsWith('/') || entryName.startsWith('\\') || /^[a-zA-Z]:/.test(entryName) || /(^|[\\/])\.\.([\\/]|$)/.test(entryName)) {
      return { ok: false, code: 'archive_threat', detail: 'archive path traversal blocked' }
    }
    if (!entryName.endsWith('/') && !entryName.endsWith('\\')) {
      const base = (entryName.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/[. ]+$/g, '')
      if (base === 'vbaproject.bin') return { ok: false, code: 'archive_threat', detail: 'office macro blocked' }
      const dot = base.lastIndexOf('.')
      if (dot > 0 && dot < base.length - 1) {
        const ext = base.slice(dot + 1)
        if (DANGEROUS_ZIP_EXTS.has(ext)) {
          return { ok: false, code: 'archive_threat', detail: `dangerous archive file (.${ext})` }
        }
      }
    }
    pos += 46 + nameLen + extraLen + commentLen
  }
  return { ok: true }
}

/**
 * Inspect bounded head + tail slices of a large (> 100 MiB) PDF without buffering the whole file in RAM.
 */
export function scanLargePdfHeadTail(headBytes: Uint8Array, tailBytes?: Uint8Array | null): ScanResult {
  const slices = tailBytes ? [headBytes, tailBytes] : [headBytes]
  for (const slice of slices) {
    const raw = Buffer.from(slice).toString('latin1')
    if (raw.includes(EICAR)) return { ok: false, code: 'malware', detail: 'EICAR-Test-File' }
    const norm = decodePdfNames(raw)
    if (PDF_ACTIVE_KEY.test(norm) || PDF_OPEN_ACTION_DICT.test(norm)) {
      return { ok: false, code: 'active_content', detail: 'PDF active content blocked' }
    }
    if (/\/EmbeddedFile(?=[\s/<>\[(\x00]|$)/.test(norm)) {
      return { ok: false, code: 'active_content', detail: 'embedded file in large PDF blocked' }
    }
  }
  return { ok: true }
}

/**
 * Streamed upload screening for non-PDF/non-ZIP direct-to-R2 uploads (constant < 2 MiB RAM).
 * Always fails closed when `ROOFTOP_CLAMD` is set and unreachable; stream is opened lazily inside the FIFO queue.
 */
export async function scanUploadStream(
  openStream: () => Promise<AsyncIterable<Uint8Array> | null>,
  _type: string,
  clamd = process.env.ROOFTOP_CLAMD?.trim() || '',
): Promise<ScanResult> {
  if (!clamd) {
    const stream = await openStream()
    if (!stream) return { ok: false, code: 'unavailable', failure: 'unreachable', detail: 'object stream unavailable' }
    const headChunks: Uint8Array[] = []
    let headBytes = 0
    for await (const raw of stream) {
      const chunk = raw instanceof Uint8Array ? raw : new Uint8Array(raw)
      if (headBytes < 256 * 1024 && chunk.length > 0) {
        const take = chunk.subarray(0, Math.min(chunk.length, 256 * 1024 - headBytes))
        headChunks.push(take)
        headBytes += take.length
      } else {
        break
      }
    }
    const sample = Buffer.concat(headChunks).toString('latin1')
    if (sample.includes(EICAR)) return { ok: false, code: 'malware', detail: 'EICAR-Test-File' }
    return { ok: true }
  }
  const result = await scanStreamWithClamd(openStream, clamd)
  if (!result.ok && result.code === 'unavailable') scanRefused(clamd, result)
  return result
}

/**
 * Full upload screening: static rules always run, followed by ClamAV `clamd` when `ROOFTOP_CLAMD` is set.
 * A file `clamd` could not check is refused, and whoever runs the server is told (scan-watch.ts).
 */
export async function scanUpload(bytes: Uint8Array, type: string, clamd = process.env.ROOFTOP_CLAMD?.trim() || ''): Promise<ScanResult> {
  const checked = scanStatic(bytes, type)
  if (!checked.ok) return checked
  if (!clamd) return { ok: true }
  const result = await scanWithClamd(bytes, clamd)
  if (!result.ok && result.code === 'unavailable') scanRefused(clamd, result)
  return result
}
