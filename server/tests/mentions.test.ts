// Tagging in a room's text: what counts as « @Name », what is suggested while typing, what choosing one writes.
import { expect, test } from 'bun:test'
import { choose, pings, suggest, suggestTyping, tags, tagsIn, typing } from '../../shared/mentions'

const NAMES = ['Ayk', 'AykAuPaicCitron', 'MaT', 'Jean Pierre', 'Élodie']

test('a name counts where it ends, the longest first, spaces and accents included', () => {
  expect(tagsIn('salut @AykAuPaicCitron !', NAMES).map((t) => t.name)).toEqual(['AykAuPaicCitron'])
  expect(tagsIn('@ayk et @mat', NAMES).map((t) => t.name)).toEqual(['Ayk', 'MaT'])
  expect(tagsIn('@Aykx', NAMES)).toEqual([])
  expect(tagsIn('mail@example.org', NAMES)).toEqual([])
  expect(tagsIn('yo @Jean Pierre, ça va', NAMES)).toEqual([{ start: 3, end: 15, name: 'Jean Pierre' }])
  expect(tagsIn('@elodie', NAMES).map((t) => t.name)).toEqual(['Élodie'])
  expect(tags('gg @MaT', 'MaT', NAMES)).toBe(true)
  expect(tags('gg @MaT', 'Ayk', NAMES)).toBe(false)
  expect(tags('gg @MaT', undefined, NAMES)).toBe(false)
})

test('the word typed after @ is found before the caret, at the start or after a space', () => {
  expect(typing('@a', 2)).toEqual({ start: 0, word: 'a' })
  expect(typing('yo @Ay', 6)).toEqual({ start: 3, word: 'Ay' })
  expect(typing('yo @', 4)).toEqual({ start: 3, word: '' })
  expect(typing('mail@ay', 7)).toBeNull()
  expect(typing('@Ayk salut', 10)).toBeNull()
  expect(typing('@Ayk salut', 10, NAMES)).toBeNull()
  expect(typing('yo @Jean ', 9, NAMES)).toEqual({ start: 3, word: 'Jean ' })
  expect(typing('yo @Jean P', 10, NAMES)).toEqual({ start: 3, word: 'Jean P' })
  expect(typing('yo @Jean  P', 11, NAMES)).toBeNull()
})

test('suggested: names that start with the word, then those holding it, the connected first', () => {
  const people = [{ name: 'MaT', online: false }, { name: 'AykAuPaicCitron', online: true }, { name: 'Ayk', online: false }, { name: 'Kayak', online: true }]
  expect(suggest('ay', people).map((p) => p.name)).toEqual(['AykAuPaicCitron', 'Ayk', 'Kayak'])
  expect(suggest('', people).map((p) => p.name)).toEqual(['AykAuPaicCitron', 'Kayak', 'Ayk', 'MaT'])
  expect(suggest('zz', people)).toEqual([])
})

test('choosing a name writes it whole with a space after, the caret behind it', () => {
  expect(choose('@a', { start: 0, word: 'a' }, 'AykAuPaicCitron')).toEqual({ value: '@AykAuPaicCitron ', caret: 17 })
  expect(choose('yo @Ma ça va', { start: 3, word: 'Ma' }, 'MaT')).toEqual({ value: 'yo @MaT ça va', caret: 8 })
})

test('« @Jean Pierre » tells Jean Pierre, not Jean, when both are in the place', () => {
  const place = ['Jean', 'Jean Pierre']
  expect(tags('yo @Jean Pierre, viens', 'Jean', place)).toBe(false)
  expect(tags('yo @Jean Pierre, viens', 'Jean Pierre', place)).toBe(true)
  expect(tags('yo @Jean, viens', 'Jean', place)).toBe(true)
})

test('a reply pings the one it answers unless it is quiet; a tag pings either way', () => {
  const reply = { author: 'ada' }
  expect(pings({ text: 'ok', reply }, 'ada', 'Ada', NAMES)).toBe(true)
  expect(pings({ text: 'ok', reply, quiet: true }, 'ada', 'Ada', NAMES)).toBe(false)
  expect(pings({ text: 'ok @Ayk', reply, quiet: true }, 'ayk', 'Ayk', NAMES)).toBe(true)
  expect(pings({ text: 'ok', reply }, 'ben', 'Ben', NAMES)).toBe(false)
  expect(pings({ text: 'ok' }, undefined, undefined, NAMES)).toBe(false)
})

test('a room suggests « Jean Pierre » past the space of « @Jean P », and closes once nobody matches', () => {
  const people = [{ name: 'MaT', online: true }, { name: 'Jean Pierre' }, { name: 'Jean' }]
  const open = suggestTyping('yo @Jean P', 10, people)
  expect(open?.at).toEqual({ start: 3, word: 'Jean P' })
  expect(open?.found.map((one) => one.name)).toEqual(['Jean Pierre'])
  expect(suggestTyping('yo @Jean', 8, people)?.found.map((one) => one.name)).toEqual(['Jean Pierre', 'Jean'])
  expect(suggestTyping('yo @Jean salut', 14, people)).toBeNull()
})
