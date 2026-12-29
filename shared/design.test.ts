import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { count, DEBT } from '../tools/design-debt'
// @ts-expect-error a plain script, without types
import { render, TARGETS } from '../tools/design-tokens.mjs'
import tokens from './design/tokens.json'

const read = (path: string): string => readFileSync(join(resolve(import.meta.dir, '..'), path), 'utf8')

test('web, desktop, iPhone and Android wear the colours of shared/design/tokens.json (else: npm run design)', () => {
  const out = render(tokens, read) as Record<string, string>
  expect(Object.entries(TARGETS as Record<string, string>).filter(([k, path]) => out[k] !== read(path)).map(([, path]) => path)).toEqual([])
})

test('one changed colour reaches the four apps', () => {
  const next = structuredClone(tokens)
  next.color.ruri.t1 = '#123456'
  const out = render(next, read) as Record<string, string>
  for (const k of Object.keys(TARGETS)) expect(out[k]).toContain('123456')
})

test('no file gains a colour, a text size or a corner written by hand (take a token, or say « design-ok: why » on the line)', () => {
  const allowed = JSON.parse(read(DEBT)) as Record<string, number>
  expect(Object.entries(count()).filter(([path, n]) => n > (allowed[path] ?? 0)).map(([path, n]) => `${path}: ${n}, at most ${allowed[path] ?? 0}`)).toEqual([])
})

test('every text of the iPhone app is in the typeface of Rooftop: .ui(…) for a text, .icon(…) for a symbol, the system only for code', () => {
  const ios = 'clients/ios/App/{RooftopApp/Sources/RooftopApp,Widgets,Share}'
  const system = /\.font\(\.(?:system\((?!.*design: \.monospaced)|(?:largeTitle|title[23]?|headline|subheadline|body|callout|footnote|caption2?)\b(?!\.monospaced\(\)))/
  const found: string[] = []
  for (const path of new Bun.Glob(`${ios}/**/*.swift`).scanSync(resolve(import.meta.dir, '..'))) {
    read(path).split('\n').forEach((line, i, all) => { if (system.test(line) || (/Image\(systemName/.test(all[i - 1] ?? '') && /^\s*\.font\(\.ui\(/.test(line))) found.push(`${path}:${i + 1}`) })
  }
  expect(found).toEqual([])
})

test('the iPhone widgets wear the dark colours of shared/design/tokens.json', () => {
  const dark = Object.values(JSON.parse(read('shared/design/tokens.json')).color.obsidian as Record<string, string>).map((one) => one.toUpperCase())
  const worn = [...read('clients/ios/App/Widgets/RooftopWidgets.swift').matchAll(/= token\(0x(\w{6})\)/g)].map((m) => `#${m[1]!.toUpperCase()}`)
  expect(worn.length).toBeGreaterThan(6)
  expect(worn.filter((one) => !dark.includes(one))).toEqual([])
})
