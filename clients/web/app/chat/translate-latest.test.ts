import { expect, test } from 'bun:test'
import { TRANSLATE_BACKFILL_LIMIT } from '../../../../shared/translate'
import { latestToTranslate } from './translate-latest'

const room = (size: number): number[] => Array.from({ length: size }, (_, i) => i + 1)
const all = (): boolean => true

test('a long room asks for its last messages, the latest first', () => {
  const asked = latestToTranslate(room(500), all, () => false)
  expect(asked.length).toBe(TRANSLATE_BACKFILL_LIMIT)
  expect(asked[0]).toBe(500)
  expect(asked.at(-1)).toBe(500 - TRANSLATE_BACKFILL_LIMIT + 1)
})

test('looked at again while they are on their way, and after each answer, it asks for nothing older', () => {
  const known = new Set<number>()
  for (let look = 0; look < 30; look++) for (const one of latestToTranslate(room(500), all, (m) => known.has(m))) known.add(one)
  expect(known.size).toBe(TRANSLATE_BACKFILL_LIMIT)
})

test('a message that comes is asked for, alone', () => {
  const known = new Set(room(500))
  expect(latestToTranslate(room(501), all, (m) => known.has(m))).toEqual([501])
})

test('what has no words to translate takes no place: links, pictures, one’s own', () => {
  const asked = latestToTranslate(room(500), (m) => m % 5 === 0, () => false)
  expect(asked.length).toBe(TRANSLATE_BACKFILL_LIMIT)
  expect(asked.slice(0, 3)).toEqual([500, 495, 490])
})

test('an empty room, and one with nothing to translate, ask for nothing', () => {
  expect(latestToTranslate([], all, () => false)).toEqual([])
  expect(latestToTranslate(room(50), () => false, () => false)).toEqual([])
})
