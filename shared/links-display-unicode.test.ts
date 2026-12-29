import { describe, expect, it } from 'bun:test'
import { formatLinkDisplay } from './links'

describe('formatLinkDisplay unicode truncation', () => {
  it('never splits an emoji at the cut point (URL branch)', () => {
    // full = 'example.com/' (12 cp) + 40 'a' + 10 emoji = 62 cp.
    // maxLen 54 cuts at cp 53, i.e. right after the first emoji.
    const href = `https://example.com/${'a'.repeat(40)}${'🎉'.repeat(10)}`
    const out = formatLinkDisplay(href, 54)
    expect(Array.from(out)).toHaveLength(54)
    expect(out.endsWith('…')).toBe(true)
    expect(out).toBe(`example.com/${'a'.repeat(40)}🎉…`)
    // No lone surrogate or replacement char anywhere.
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
    expect(out).not.toContain('\uFFFD')
  })

  it('never splits an emoji at the cut point (fallback branch)', () => {
    // Non-URL input goes through the catch branch: 40 'a' + 10 emoji.
    // maxLen 42 cuts at cp 41, i.e. right after the first emoji.
    const raw = `${'a'.repeat(40)}${'🎉'.repeat(10)}`
    const out = formatLinkDisplay(raw, 42)
    expect(Array.from(out)).toHaveLength(42)
    expect(out.endsWith('…')).toBe(true)
    expect(out).toBe(`${'a'.repeat(40)}🎉…`)
    expect(out).not.toContain('\uFFFD')
  })

  it('counts code points, not UTF-16 units, for the maxLen boundary', () => {
    // full = 'a.co/' + 3 emoji = 8 cp (11 UTF-16 units). maxLen 7 cuts at cp 6,
    // which is exactly the second UTF-16 half of the first emoji.
    const href = 'https://a.co/🎉🎉🎉'
    const out = formatLinkDisplay(href, 7)
    expect(Array.from(out)).toHaveLength(7)
    expect(out).toBe('a.co/🎉…')
    // When code-point length already fits within maxLen (even if UTF-16 length exceeds it), do not truncate.
    expect(formatLinkDisplay('https://a.co/🎉', 6)).toBe('a.co/🎉')
    expect(formatLinkDisplay('abcd🎉', 5)).toBe('abcd🎉')
  })

  it('leaves plain ASCII results unchanged', () => {
    expect(formatLinkDisplay('https://www.twitch.tv/computerbooter/')).toBe('twitch.tv/computerbooter')
    expect(formatLinkDisplay('https://example.com/a/b?c=d')).toBe('example.com/a/b?c=d')
    expect(formatLinkDisplay('https://example.com/abcdefghij', 8)).toBe('example…')
    expect(formatLinkDisplay('not a url at all', 5)).toBe('not …')
  })
})
