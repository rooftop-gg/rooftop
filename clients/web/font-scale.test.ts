import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Regression guard: every text size in the page's CSS (`font-size` and the `font` shorthand) must follow
// `--font-scale`; only a glyph sized with its fixed box keeps literal pixels (annotated on its line).
test('every font size in the CSS follows the font size setting', () => {
  const root = import.meta.dir
  const css = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? css(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [])
  const fixed: string[] = []
  for (const file of css(root)) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const plain = /font-size:\s*[0-9.]+px/.test(line) || /\bfont:\s*(?:(?:italic|normal|oblique|bold|\d{3})\s+)*(?:[0-9.]+px|clamp\()/.test(line)
      if (plain && !line.includes('/* sized with its box */')) {
        fixed.push(`${file.slice(root.length + 1)}:${i + 1}: ${line.trim()}`)
      }
    })
  }
  expect(fixed).toEqual([])
})

// A phone zooms the page on a field whose text is under 16 px: the font size setting (Compact) never goes below it.
test('a phone field keeps at least 16 px, whatever the font size setting', () => {
  const root = import.meta.dir
  const css = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? css(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [])
  const under: string[] = []
  for (const file of css(root)) {
    for (const [, selector, body] of readFileSync(file, 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/\.phone\b/.test(selector!) || !/\b(?:input|select|textarea)\b|#sayinput/.test(selector!)) continue
      const size = /font-size:\s*([^;}]+)/.exec(body!)?.[1]?.trim()
      if (size && !size.startsWith('max(16px')) under.push(`${file.slice(root.length + 1)}: ${selector!.trim()} { font-size: ${size} }`)
    }
  }
  expect(under).toEqual([])
})

// A text that grows in a line that does not cuts its accents and its descenders (« Émilie joue » in Very large).
test('a line height follows the font size setting wherever its text does', () => {
  const root = import.meta.dir
  const css = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? css(join(dir, e.name)) : e.name.endsWith('.css') ? [join(dir, e.name)] : [])
  const fixed: string[] = []
  for (const file of css(root)) {
    for (const [, selector, body] of readFileSync(file, 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!body!.includes('--font-scale') || body!.includes('/* sized with its box */')) continue
      if (/var\(--font-scale, 1\)\)\/[0-9.]+px/.test(body!) || /line-height:\s*[0-9.]+px/.test(body!)) {
        fixed.push(`${file.slice(root.length + 1)}: ${selector!.trim().split('\n').pop()}`)
      }
    }
  }
  expect(fixed).toEqual([])
})
