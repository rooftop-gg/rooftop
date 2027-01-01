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
