/** The phones write their languages in Kotlin and Swift: the same ones, in the same order, as the web and the desktop. */
import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TRANSLATE_LANGS } from './translate'

const read = (path: string): string => readFileSync(join(import.meta.dir, '..', path), 'utf8')
const KOTLIN = 'clients/android/app/src/main/java/gg/rooftop/Rooftop/'
const SWIFT = 'clients/ios/App/RooftopApp/Sources/'
const all = (text: string, re: RegExp): string[] => [...text.matchAll(re)].map((m) => m[1]!)

describe('the languages of the phones', () => {
  const said = TRANSLATE_LANGS.map((l) => `${l.code} ${l.native} ${l.english}`)
  const rows = (text: string, re: RegExp): string[] => [...text.matchAll(re)].map((m) => `${m[1]} ${m[2]} ${m[3]}`)

  test('the chat is translated into those the server takes', () => {
    expect(rows(read(`${KOTLIN}core/model/TranslateLangs.kt`), /^ {4}TranslateLang\("(\w+)", "([^"]+)", "([^"]+)"/gm)).toEqual(said)
    expect(rows(read(`${SWIFT}RooftopApp/Models/TranslateLang.swift`), /^ {8}\.init\("(\w+)", "([^"]+)", "([^"]+)"/gm)).toEqual(said)
  })

  test('the app itself speaks the same ones everywhere', () => {
    const codes = ['fr', 'en', ...readdirSync(join(import.meta.dir, 'lang')).map((file) => file.replace('.json', ''))].sort()
    expect(all(read(`${KOTLIN}ui/i18n/Strings.kt`), /^ {4}LangChoice\("([\w-]+)"/gm).sort()).toEqual(codes)
    const swift = read(`${SWIFT}RooftopWidgetShared/RooftopLang.swift`)
    expect([...swift.matchAll(/^ {4}case (\w+)(?: = "([\w-]+)")?$/gm)].map((m) => m[2] ?? m[1]!).sort()).toEqual(codes)
  })

  test('on the iPhone, Latin America and Portugal change words that are really said', () => {
    const words = read(`${SWIFT}RooftopApp/Theme/L10n.swift`) + read(`${SWIFT}RooftopWidgetShared/WidgetWords.swift`)
    const [, latin, european] = read(`${SWIFT}RooftopWidgetShared/RegionalWords.swift`).split(/: \[String: String\] = \[/)
    for (const [table, lang] of [[latin!, 'es'], [european!, 'pt']] as const) {
      const said = new Set(all(words, new RegExp(`\\b${lang}: "((?:[^"\\\\]|\\\\.)*)"`, 'g')))
      const from = all(table, /^ {8}"((?:[^"\\]|\\.)*)": "/gm)
      expect(from.length).toBeGreaterThan(20)
      expect(new Set(from).size).toBe(from.length)
      expect(from.filter((one) => !said.has(one))).toEqual([])
    }
  })

  test('no English text is given twice on the iPhone (Swift stops the app on it)', () => {
    const table = read(`${SWIFT}RooftopApp/Theme/L10n.swift`).split('extraTranslations: [String: MultiLang] = [')[1]!
    const keys = all(table, /^ {8}"((?:[^"\\]|\\.)*)": \.init\(/gm)
    expect(keys.length).toBeGreaterThan(150)
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([])
  })

  test('a new sentence of the iPhone is in its catalog, or nine languages read it in English', () => {
    const keys = new Set(all(read(`${SWIFT}RooftopApp/Theme/L10n.swift`), /^ {8}"((?:[^"\\]|\\.)*)": \.init\(/gm))
    const swift = (readdirSync(join(import.meta.dir, '..', SWIFT), { recursive: true }) as string[]).filter((file) => file.endsWith('.swift'))
    const missing = (files: string[]): string[] => [...new Set(files.flatMap((file) => all(read(`${SWIFT}${file}`), /\bt\(\s*"(?:[^"\\]|\\.)*",\s*"((?:[^"\\]|\\.)*)"\s*\)/g)))].filter((en) => !en.includes('\\(') && !keys.has(en)).sort()
    expect(missing(swift.filter((file) => file.includes('SelfHost')))).toEqual([])
    // Those that were already in English: this number only goes down.
    expect(missing(swift).length).toBeLessThanOrEqual(183)
  })
})
