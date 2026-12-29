import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GIF_MAX_HEIGHT, GIF_MAX_WIDTH, fitGifDisplayWidth } from './gif-sizing'

describe('gif-sizing (aspect ratio preservation across chat and GIF picker)', () => {
  test('fitGifDisplayWidth preserves source aspect ratios without upscaling or overflowing max height', () => {
    // 1:1 square GIF fits 260 px height cap -> 260 px width
    expect(fitGifDisplayWidth(480, 480)).toBe(GIF_MAX_HEIGHT)
    // 9:16 portrait GIF scales width cleanly to fit 260 px height (~147 px)
    expect(fitGifDisplayWidth(281, 498)).toBe(Math.round((GIF_MAX_HEIGHT * 281) / 498))
    // 16:9 landscape GIF caps at 320 px width
    expect(fitGifDisplayWidth(640, 360)).toBe(GIF_MAX_WIDTH)
    // Small GIF is never upscaled blurry
    expect(fitGifDisplayWidth(180, 120)).toBe(180)
    // Missing or invalid dimensions return null cleanly
    expect(fitGifDisplayWidth(0, 0)).toBeNull()
    expect(fitGifDisplayWidth(Number.NaN, 200)).toBeNull()
  })

  test('chat and GIF picker CSS enforce object-fit: contain and sync natural dimensions on load', () => {
    const css = readFileSync(join(import.meta.dir, '../friends/friends.css'), 'utf8')
    expect(css).toMatch(/\.lines \.gif\s*\{[^}]*object-fit:\s*contain/)
    expect(css).toMatch(/\.lines \.gif\s*\{[^}]*max-height:\s*260px/)
    expect(css).toMatch(/\.gifpick img\s*\{[^}]*object-fit:\s*contain/)

    const board = readFileSync(join(import.meta.dir, './emoji-board.ts'), 'utf8')
    expect(board).toContain('image.naturalWidth')
    expect(board).toContain('image.naturalHeight')

    const cards = readFileSync(join(import.meta.dir, './message-cards.ts'), 'utf8')
    expect(cards).toContain('image.naturalWidth')
    expect(cards).toContain('image.naturalHeight')
  })
})
