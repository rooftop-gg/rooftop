/** The phones write Rooftop's own sounds in Kotlin and Swift: the same ones, in the same order. */
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { STARTERS } from './soundbox'

test('the phones name the sounds as the web does', () => {
  const said = STARTERS.map((one) => [one.id, one.emoji, one.fr, one.en].join(' '))
  const rows = (path: string, re: RegExp): string[] => [...readFileSync(join(import.meta.dir, '..', path), 'utf8').matchAll(re)].map((m) => m.slice(1, 5).join(' '))
  expect(rows('clients/android/app/src/main/java/gg/rooftop/Rooftop/core/model/SoundboxCatalog.kt', /^ {4}StarterSound\("([^"]+)", "([^"]+)", "([^"]+)", "([^"]+)"/gm)).toEqual(said)
  expect(rows('clients/ios/App/RooftopApp/Sources/RooftopApp/Models/Soundbox.swift', /^ {8}StarterSound\(id: "([^"]+)", emoji: "([^"]+)", fr: "([^"]+)", en: "([^"]+)"/gm)).toEqual(said)
})
