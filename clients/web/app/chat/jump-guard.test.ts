import { describe, expect, test } from 'bun:test'
import { computeCenteredScrollTop, isLineSettledInViewport } from './jump-guard'

describe('jump-guard viewport centering and guardrail', () => {
  test('centers a normal message cleanly in the middle of the viewport', () => {
    const top = computeCenteredScrollTop(1200, 48, 600, 3000)
    expect(top).toBe(924) // 1200 - (600 - 48) / 2
    expect(isLineSettledInViewport(1200, 48, top, 600, 3000)).toBe(true)
  })

  test('rejects scroll positions that land too high or too low (guardrail catches drift)', () => {
    // Message at y=1200..1248 in 600px viewport: centered scrollTop is 924.
    // If scrollTop landed at 400 (message off-screen below) or 1250 (off-screen above) or 610 (hugging bottom edge):
    expect(isLineSettledInViewport(1200, 48, 400, 600, 3000)).toBe(false)
    expect(isLineSettledInViewport(1200, 48, 1250, 600, 3000)).toBe(false)
    expect(isLineSettledInViewport(1200, 48, 610, 600, 3000)).toBe(false)
    // Clamped near bottom or top still passes cleanly when already at edge.
    expect(computeCenteredScrollTop(20, 40, 600, 3000)).toBe(0)
    expect(isLineSettledInViewport(20, 40, 0, 600, 3000)).toBe(true)
    expect(computeCenteredScrollTop(2950, 40, 600, 3000)).toBe(2400)
    expect(isLineSettledInViewport(2950, 40, 2400, 600, 3000)).toBe(true)
  })

  test('aligns a taller-than-viewport message comfortably near the top', () => {
    const top = computeCenteredScrollTop(1000, 820, 600, 3000)
    expect(top).toBe(984)
    expect(isLineSettledInViewport(1000, 820, top, 600, 3000)).toBe(true)
  })
})
