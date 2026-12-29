import { describe, expect, test } from 'bun:test'
import cases from './markdown-doc.cases.json'
import { isMarkdownFile, parseMarkdownDoc, parseMarkdownInline, safeMarkdownHref } from './markdown-doc'

describe('shared/markdown-doc', () => {
  test('isMarkdownFile matches .md, .markdown, and text/markdown MIME only', () => {
    expect(isMarkdownFile('README.md', 'text/plain')).toBe(true)
    expect(isMarkdownFile('guide.MARKDOWN', '')).toBe(true)
    expect(isMarkdownFile('notes.txt', 'text/markdown; charset=utf-8')).toBe(true)
    expect(isMarkdownFile('notes.txt', 'text/x-markdown')).toBe(true)
    expect(isMarkdownFile('notes.txt', 'text/plain')).toBe(false)
    expect(isMarkdownFile('readme.md.txt', 'text/plain')).toBe(false)
    expect(isMarkdownFile('config.json', 'application/json')).toBe(false)
    expect(isMarkdownFile('', '')).toBe(false)
  })

  test('safeMarkdownHref allows http/https/mailto and blocks XSS/file/data schemes', () => {
    expect(safeMarkdownHref('https://rooftop.gg')).toBe('https://rooftop.gg')
    expect(safeMarkdownHref('http://example.com/a(1)')).toBe('http://example.com/a(1)')
    expect(safeMarkdownHref('mailto:hello@rooftop.gg')).toBe('mailto:hello@rooftop.gg')
    expect(safeMarkdownHref('<https://rooftop.gg>')).toBe('https://rooftop.gg')
    expect(safeMarkdownHref('javascript:alert(1)')).toBeNull()
    expect(safeMarkdownHref('JAVASCRIPT:alert(1)')).toBeNull()
    expect(safeMarkdownHref('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(safeMarkdownHref('file:///etc/passwd')).toBeNull()
    expect(safeMarkdownHref('vbscript:msgbox(1)')).toBeNull()
    expect(safeMarkdownHref('https://evil.test\nfoo')).toBeNull()
  })

  for (const c of cases) {
    test(`shared contract: ${c.name}`, () => {
      expect(parseMarkdownDoc(c.input)).toEqual(c.blocks as ReturnType<typeof parseMarkdownDoc>)
    })
  }

  test('handles UTF-8 BOM, CRLF, empty input, and unclosed fences gracefully', () => {
    expect(parseMarkdownDoc('')).toEqual([])
    expect(parseMarkdownDoc('   \r\n\t  ')).toEqual([])
    expect(parseMarkdownDoc('\uFEFF## Title\r\n\r\n```ts\r\nconst x = 1')).toEqual([
      { kind: 'heading', level: 2, children: [{ kind: 'text', text: 'Title' }] },
      { kind: 'code', lang: 'ts', text: 'const x = 1' },
    ])
  })

  test('handles pathological repeated markers in linear time without throwing', () => {
    const nasty = '* '.repeat(5000) + '['.repeat(2000) + '`'.repeat(2000)
    const t0 = performance.now()
    const inlines = parseMarkdownInline(nasty)
    expect(inlines.length).toBeGreaterThan(0)
    expect(performance.now() - t0).toBeLessThan(250)
  })
})
