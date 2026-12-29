import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { isRustTestFile, readRustModule } from './rust-source'

// Static security guardrails: prevent 0-click external C media decoders (ffmpeg, ffprobe,
// ImageMagick, Ghostscript, Poppler, mpv/vlc, etc.) or C JS/Lua plugin sandboxes / C media
// decoder crates from slipping into Rooftop's native desktop client.
//
// Only `clients/desktop/crates/rooftop-platform/src/inline_video.rs` may spawn `ffmpeg`/`ffprobe`,
// strictly on explicit user click (1-click playback on platforms without embedded WebView)
// with SSRF-checked URLs, `-protocol_whitelist`, `-nostdin`, `-sn -dn`, and bounded probe timeouts.

const ROOT = resolve(import.meta.dir, '..')

const FORBIDDEN_EXTERNAL_DECODERS = [
  'ffmpeg', 'ffprobe', 'magick', 'convert', 'gs', 'pdftoppm', 'pdfimages',
  'dwebp', 'gif2webp', 'mpv', 'vlc', 'mplayer', 'gst-launch', 'gst-launch-1.0',
]

const DISTINCTIVE_DECODER_LITERALS = [
  'ffmpeg', 'ffprobe', 'pdftoppm', 'pdfimages', 'dwebp', 'gif2webp', 'mplayer', 'gst-launch', 'gst-launch-1.0',
]

const ALLOWED_FFMPEG_PROD_FILES = new Set([
  'clients/desktop/crates/rooftop-platform/src/inline_video.rs',
])

// Stats/diagnostic string inspection only (never spawns a binary).
const ALLOWED_FFMPEG_MENTION_FILES = new Set([
  'clients/desktop/crates/rooftop-platform/src/inline_video.rs',
  'clients/desktop/crates/rooftop-rtc/src/livekit_client/stats.rs',
])

const FORBIDDEN_NATIVE_CRATES = [
  'rquickjs', 'quickjs', 'libquickjs-sys', 'duktape', 'mlua', 'rlua', 'v8', 'deno_core',
  'ffmpeg-next', 'ffmpeg-sys', 'ffmpeg-sys-next', 'libwebp-sys', 'libpng-sys', 'giflib-sys',
  'mozjpeg-sys', 'poppler', 'poppler-sys', 'mupdf', 'mupdf-sys', 'pdfium-render',
]

const SPAWN_RE = new RegExp(
  `(?:Command::new|hidden_command|which)\\s*\\(\\s*"(?:[^"]*[/\\\\])?(${FORBIDDEN_EXTERNAL_DECODERS.map((s) => s.replace('.', '\\.')).join('|')})(?:\\.exe)?"`,
  'g',
)

const DECODER_LITERAL_RE = new RegExp(
  `"(?:[^"]*[/\\\\])?(?:${DISTINCTIVE_DECODER_LITERALS.map((s) => s.replace('.', '\\.')).join('|')})(?:\\.exe)?"`,
  'g',
)

/** Advance past a Rust string, raw string, char literal, or comment starting at `i`; returns new index or `-1`. */
function skipRustLiteralOrComment(src: string, i: number): { end: number; isComment: boolean } | null {
  const n = src.length
  const ch = src[i]!
  const next = src[i + 1]
  // Line comment `// ...`
  if (ch === '/' && next === '/') {
    let j = i + 2
    while (j < n && src[j] !== '\n') j += 1
    return { end: j, isComment: true }
  }
  // Nested block comment `/* ... */`
  if (ch === '/' && next === '*') {
    let j = i + 2
    let nest = 1
    while (j < n && nest > 0) {
      if (src[j] === '/' && src[j + 1] === '*') { nest += 1; j += 2 }
      else if (src[j] === '*' && src[j + 1] === '/') { nest -= 1; j += 2 }
      else j += 1
    }
    return { end: j, isComment: true }
  }
  // Raw string `r"..."`, `r#"..."#`, `br#"..."#`, `cr#"..."#`
  const rawOff = (ch === 'r') ? i : ((ch === 'b' || ch === 'c') && next === 'r') ? i + 1 : -1
  if (rawOff >= 0) {
    let j = rawOff + 1
    let hashes = 0
    while (j < n && src[j] === '#') { hashes += 1; j += 1 }
    if (src[j] === '"') {
      j += 1
      const closing = `"${'#'.repeat(hashes)}`
      const found = src.indexOf(closing, j)
      return { end: found >= 0 ? found + closing.length : n, isComment: false }
    }
  }
  // Byte/C/normal string `"..."`
  const strOff = ch === '"' ? i : ((ch === 'b' || ch === 'c') && next === '"') ? i + 1 : -1
  if (strOff >= 0) {
    let j = strOff + 1
    while (j < n) {
      if (src[j] === '\\') { j += 2; continue }
      if (src[j] === '"') return { end: j + 1, isComment: false }
      j += 1
    }
    return { end: n, isComment: false }
  }
  // Char/byte literal `'x'`, `'\n'`, `'\x7f'`, `'\u{1234}'` (avoid matching lifetimes like `'a` or `'static`)
  const charOff = ch === "'" ? i : (ch === 'b' && next === "'") ? i + 1 : -1
  if (charOff >= 0 && charOff + 2 < n) {
    if (src[charOff + 1] === '\\') {
      let j = charOff + 2
      while (j < n && j <= charOff + 12) {
        if (src[j] === "'") return { end: j + 1, isComment: false }
        if (src[j] === '\n') break
        j += 1
      }
    } else if (src[charOff + 1] !== "'" && src[charOff + 1] !== '\n' && src[charOff + 2] === "'") {
      return { end: charOff + 3, isComment: false }
    }
  }
  return null
}

/**
 * Strip comments and `#[cfg(test)]` items (both `{ ... }` blocks and `;` items like `#[cfg(test)] mod tests;`)
 * using a token-aware Rust scanner so URLs (`"https://..."`), char literals (`'{'`), and raw strings (`r#"{"#`)
 * inside test blocks can never corrupt brace depth and mask subsequent production code.
 */
export function stripRustTestCode(src: string): string {
  const n = src.length
  const out: string[] = []
  let i = 0
  while (i < n) {
    const skipped = skipRustLiteralOrComment(src, i)
    if (skipped) {
      if (!skipped.isComment) out.push(src.slice(i, skipped.end))
      else out.push(' ')
      i = skipped.end
      continue
    }
    if (src[i] === '#') {
      const m = src.slice(i).match(/^#\[\s*cfg\s*\(\s*test\s*\)\s*\]/)
      if (m) {
        i += m[0].length
        let awaitingBody = true
        let depth = 0
        while (i < n) {
          const inner = skipRustLiteralOrComment(src, i)
          if (inner) {
            i = inner.end
            continue
          }
          const c = src[i]!
          i += 1
          if (c === '{') {
            depth += 1
            awaitingBody = false
          } else if (c === '}') {
            depth -= 1
            if (!awaitingBody && depth <= 0) break
          } else if (awaitingBody && c === ';') {
            break
          }
        }
        out.push(' ')
        continue
      }
    }
    out.push(src[i]!)
    i += 1
  }
  return out.join('')
}

export function findForbiddenDecoderSpawns(relPath: string, rustSource: string): string[] {
  if (ALLOWED_FFMPEG_PROD_FILES.has(relPath)) return []
  const prod = stripRustTestCode(rustSource)
  const hits: string[] = []
  for (const match of prod.matchAll(SPAWN_RE)) {
    hits.push(`${relPath}: forbidden external media decoder spawn "${match[1]}"`)
  }
  if (!ALLOWED_FFMPEG_MENTION_FILES.has(relPath)) {
    for (const match of prod.matchAll(DECODER_LITERAL_RE)) {
      hits.push(`${relPath}: forbidden external decoder literal ${match[0]}`)
    }
  }
  return hits
}

export function findForbiddenCargoDeps(relPath: string, cargoToml: string): string[] {
  const hits: string[] = []
  for (const line of cargoToml.split('\n')) {
    const trimmed = line.replace(/#.*$/, '').trim()
    if (!trimmed) continue
    for (const crate of FORBIDDEN_NATIVE_CRATES) {
      const esc = crate.replace(/[-/]/g, '\\$&')
      const depRe = new RegExp(
        `^(?:${esc}(?:\\.[a-z0-9_-]+)?\\s*=|\\[(?:[^\\]]*\\.)?${esc}\\]|.*package\\s*=\\s*"${esc}")`,
        'i',
      )
      if (depRe.test(trimmed)) hits.push(`${relPath}: forbidden C decoder/sandbox crate "${crate}"`)
    }
  }
  return hits
}

export function findForbiddenCargoLockDeps(cargoLock: string): string[] {
  const hits: string[] = []
  for (const crate of FORBIDDEN_NATIVE_CRATES) {
    const esc = crate.replace(/[-/]/g, '\\$&')
    if (new RegExp(`^name\\s*=\\s*"${esc}"$`, 'm').test(cargoLock)) {
      hits.push(`clients/desktop/Cargo.lock: forbidden transitive C decoder/sandbox crate "${crate}"`)
    }
  }
  return hits
}

function walkFiles(dir: string, match: (name: string) => boolean): string[] {
  const results: string[] = []
  for (const entry of readdirSync(dir)) {
    if (entry === 'target' || entry === 'patches' || entry === 'node_modules') continue
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) results.push(...walkFiles(full, match))
    else if (match(entry) && !isRustTestFile(entry)) results.push(full)
  }
  return results
}

describe('0-click native media & C sandbox security guardrails', () => {
  test('scanner self-test handles URLs, char literals, raw strings, semicolon cfg(test), Cargo tables, and Cargo.lock', () => {
    const evilRust = 'fn render() { let _ = std::process::Command::new("ffmpeg").arg("-i"); }'
    expect(findForbiddenDecoderSpawns('clients/desktop/src/ui/room/evil.rs', evilRust).length).toBeGreaterThan(0)

    // Semicolon #[cfg(test)] item must not mask subsequent production code.
    const afterSemicolonCfgTest = '#[cfg(test)]\nmod tests;\nfn prod() { const BIN: &str = "ffmpeg"; let _ = BIN; }\n'
    expect(findForbiddenDecoderSpawns('clients/desktop/src/ui/room/evil.rs', afterSemicolonCfgTest).length).toBeGreaterThan(0)

    // One-line test containing `"https://x"` must not treat `//x` as a line comment and swallow `}`.
    const oneLineUrlTest = '#[cfg(test)]\nmod tests { fn t() { assert!(ok("https://example.test")); } }\nfn prod() { std::process::Command::new("ffmpeg"); }\n'
    expect(findForbiddenDecoderSpawns('clients/desktop/src/ui/room/evil.rs', oneLineUrlTest).length).toBeGreaterThan(0)

    // Unbalanced char literal `'{'` and raw string `r#"{"#` inside tests must not leak into production code.
    const charAndRawBraceTest = '#[cfg(test)]\nmod tests { fn t() { let _ = \'{\'; let _ = r#"{"#; } }\nfn prod() { std::process::Command::new("magick"); }\n'
    expect(findForbiddenDecoderSpawns('clients/desktop/src/ui/room/evil.rs', charAndRawBraceTest).length).toBeGreaterThan(0)

    const testOnlyRust = '#[cfg(test)]\nmod tests {\n fn t() { std::process::Command::new("ffmpeg"); }\n}\n'
    expect(findForbiddenDecoderSpawns('clients/desktop/crates/rooftop-audio/src/sounds.rs', testOnlyRust)).toEqual([])

    expect(findForbiddenCargoDeps('clients/desktop/Cargo.toml', 'rquickjs = "0.15"\n')).toHaveLength(1)
    expect(findForbiddenCargoDeps('clients/desktop/Cargo.toml', 'rquickjs.workspace = true\n')).toHaveLength(1)
    expect(findForbiddenCargoDeps('clients/desktop/Cargo.toml', '[dependencies.ffmpeg-next]\nversion = "7"\n')).toHaveLength(1)
    expect(findForbiddenCargoDeps('clients/desktop/Cargo.toml', 'libwebp-sys = { version = "0.9" }\n')).toHaveLength(1)
    expect(findForbiddenCargoDeps('clients/desktop/Cargo.toml', 'image = "0.25"\n')).toEqual([])

    expect(findForbiddenCargoLockDeps('[[package]]\nname = "rquickjs"\nversion = "0.15.0"\n')).toHaveLength(1)
    expect(findForbiddenCargoLockDeps('[[package]]\nname = "image"\nversion = "0.25.10"\n')).toEqual([])
  })

  test('no production Rust file outside the 1-click inline_video player spawns or references external media decoders', () => {
    const files = [
      ...walkFiles(join(ROOT, 'clients/desktop/src'), (n) => n.endsWith('.rs')),
      ...walkFiles(join(ROOT, 'clients/desktop/crates'), (n) => n.endsWith('.rs')),
    ]
    expect(files.length).toBeGreaterThan(20)
    const violations: string[] = []
    for (const full of files) {
      const rel = relative(ROOT, full).replaceAll('\\', '/')
      violations.push(...findForbiddenDecoderSpawns(rel, readFileSync(full, 'utf8')))
    }
    expect(violations).toEqual([])
    // It reads every Rust file: on a busy machine that is long, and says nothing about the code.
  }, 60_000)

  test('native asset loader and chat renderers never trigger 0-click video thumbnail extraction or direct playback', () => {
    const assets = stripRustTestCode(readRustModule(join(ROOT, 'clients/desktop/crates/rooftop-platform/src/assets.rs')))
    expect(assets).not.toMatch(/ffmpeg|ffprobe|ensure_video_thumbnail|get_video_thumbnail|inline_video\.(?:toggle|ensure_started|seek)/)

    for (const rel of [
      'clients/desktop/src/ui/room/attachments.rs',
      'clients/desktop/src/ui/dm_panel.rs',
      'clients/desktop/src/ui/app/voice/camera.rs',
    ]) {
      const prod = stripRustTestCode(readRustModule(join(ROOT, rel)))
      expect(prod).not.toMatch(/ffmpeg|ffprobe|fetch_video_thumbnail|ensure_video_thumbnail|get_video_thumbnail|inline_video\.(?:toggle|ensure_started|seek)/)
    }
  })

  test('native Cargo manifests and Cargo.lock link zero C JS/Lua plugin runtimes or C image/video/PDF decoder crates', () => {
    const manifests = walkFiles(join(ROOT, 'clients/desktop'), (n) => n === 'Cargo.toml')
    expect(manifests.length).toBeGreaterThanOrEqual(4)
    const violations: string[] = []
    for (const full of manifests) {
      const rel = relative(ROOT, full).replaceAll('\\', '/')
      violations.push(...findForbiddenCargoDeps(rel, readFileSync(full, 'utf8')))
    }
    violations.push(...findForbiddenCargoLockDeps(readFileSync(join(ROOT, 'clients/desktop/Cargo.lock'), 'utf8')))
    expect(violations).toEqual([])
  })

  test('1-click inline_video player enforces SSRF URL checks, protocol whitelist, stream restrictions, and probe timeout', () => {
    const src = stripRustTestCode(readFileSync(join(ROOT, 'clients/desktop/crates/rooftop-platform/src/inline_video.rs'), 'utf8'))
    expect(src).toContain('rooftop_core::media_url::is_safe_remote_media_url')
    expect(src).toContain('"-protocol_whitelist"')
    expect(src).toContain('"-nostdin"')
    expect(src).toContain('"-sn"')
    expect(src).toContain('"-dn"')
    expect(src).toContain('"-analyzeduration"')
    expect(src).toContain('"-probesize"')
    expect(src).toContain('Duration::from_secs(5)')
  })

  test('server-side poster extractor runs offline with locked demuxers, prlimit caps, and stripped env', () => {
    const src = readFileSync(join(ROOT, 'server/files/poster.ts'), 'utf8')
    expect(src).toContain("'-protocol_whitelist', 'file'")
    expect(src).toContain("'-f', 'mov', '-enable_drefs', '0'")
    expect(src).toContain("'-f', 'matroska'")
    expect(src).toContain("'-f', 'ogg'")
    expect(src).toContain("'-an', '-sn', '-dn'")
    expect(src).toContain("'--fsize=0'")
    expect(src).toContain('stripImageMetadata')
    expect(src).not.toContain('...process.env')
  })

  test('both desktop and web clients validate video poster IDs as strict 32-hex server IDs', () => {
    const nativeMedia = readFileSync(join(ROOT, 'clients/desktop/src/ui/app/chat/media.rs'), 'utf8')
    const webChat = readFileSync(join(ROOT, 'clients/web/app/chat/message-text.ts'), 'utf8')
    expect(nativeMedia).toContain('is_valid_poster_id')
    expect(webChat).toContain('/^[a-f0-9]{32}$/.test(file.poster)')
  })
})
