import { describe, expect, test } from 'bun:test'
import { parseYouTubeStart } from './links'

describe('parseYouTubeStart', () => {
  test('parses plain digits with surrounding spaces', () => {
    expect(parseYouTubeStart(' 90 ')).toBe(90)
  })

  test('parses plain digits without spaces', () => {
    expect(parseYouTubeStart('90')).toBe(90)
  })

  test('parses h/m/s values with surrounding spaces', () => {
    expect(parseYouTubeStart(' 1m30s ')).toBe(90)
  })

  test('returns 0 for empty strings', () => {
    expect(parseYouTubeStart('')).toBe(0)
  })

  test('returns 0 for null', () => {
    expect(parseYouTubeStart(null)).toBe(0)
  })
})
