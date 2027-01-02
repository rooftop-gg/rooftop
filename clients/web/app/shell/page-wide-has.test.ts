/** A `:has()` on the page itself is asked again at every change under it, and then the whole page is worked out again:
 * a quarter of a second for each line that came in a room. Such a rule goes on `#win`, or on what comes beside it (`#win… ~ *`). */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'bun:test'

const web = join(import.meta.dir, '../..')
/** `:has()` on the page itself: `html.sober:has(…)`, `body:not(:has(…))`, in a `:where(` or not. */
function pageWide(selector: string): boolean {
  return selector.replace(/^:(?:where|is)\(/, '').split(/[\s>]+(?![^()]*\))/).some((part) => /^(?:html|body|:root)\b/.test(part) && part.includes(':has('))
}

test('no style asks the whole page what it holds', () => {
  expect(pageWide('html.sober:has(#win.extended:not(.login)) .a')).toBe(true)
  expect(pageWide(':where(html.sober body:not(:has(#win.login)) *)')).toBe(true)
  expect(pageWide('html.sober .toaststack:has(~ #dmdock)')).toBe(false)
  const found: string[] = []
  for (const name of readdirSync(web, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.css')) continue
    const css = readFileSync(join(web, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, head] of css.matchAll(/([^{};]+)\{/g)) if (head!.includes(':has(') && head!.split(/,(?![^()]*\))/).some((one) => pageWide(one.trim()))) found.push(`${name}: ${head!.trim()}`)
  }
  expect(found).toEqual([])
})

/** The same one step lower: `#talk:has(…) > *` is asked at every line written, and then every line of the conversation is worked out again. */
function restylesLines(selector: string): boolean {
  // A bare tag asked for (`:has(span) span`) is met by every line written, wherever the rule is.
  return /:has\(\s*[a-z]+\s*\)\s+[a-z]+(?![\w-])/.test(selector) || /(?:#talk|\.talk)(?![\w-])[^\s>~+]*:has\([\s\S]*?\)\)*\s*(?:>\s*)?(?::not\(|\*|(?:#lines|\.lines)\b)/.test(selector)
}

test('no style asks the whole conversation what it holds to change all that is in it', () => {
  expect(restylesLines('html.sober #win.extended #talk:has(> .dmnone:not([hidden])) > :not(.dmnone)')).toBe(true)
  expect(restylesLines('.talk:has(> .a) .lines p')).toBe(true)
  expect(restylesLines('html.sober #mic:has(span) span')).toBe(true)
  expect(restylesLines('html.sober #mic:has(span) .ico')).toBe(false)
  expect(restylesLines('.talk:has(> .room-banner-bar) > .talkhead')).toBe(false)
  expect(restylesLines('html.sober #talk.no-talk > :not(.dmnone)')).toBe(false)
  const found: string[] = []
  for (const name of readdirSync(web, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.css')) continue
    const css = readFileSync(join(web, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, head] of css.matchAll(/([^{};]+)\{/g)) if (head!.includes(':has(') && head!.split(/,(?![^()]*\))/).some((one) => restylesLines(one.trim()))) found.push(`${name}: ${head!.trim()}`)
  }
  expect(found).toEqual([])
})
