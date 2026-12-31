import { describe, expect, test } from 'bun:test'
import { computeCenteredScrollTop, createJumpSettle, isLineSettledInViewport } from './jump-guard'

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

  test('createJumpSettle aborts immediately when active conversation scope changes before settle finishes', async () => {
    const g = globalThis as Record<string, unknown>
    const prevRaf = g.requestAnimationFrame
    const prevCaf = g.cancelAnimationFrame
    const prevWin = g.window
    const rafTimers = new Map<number, ReturnType<typeof setTimeout>>()
    let nextRafId = 1
    g.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafTimers.set(id, setTimeout(() => { rafTimers.delete(id); cb(performance.now()) }, 10))
      return id
    }
    g.cancelAnimationFrame = (id: number) => {
      const t = rafTimers.get(id)
      if (t) { clearTimeout(t); rafTimers.delete(id) }
    }
    g.window = { setTimeout, clearTimeout }

    try {
      let currentScope = 'room:https://alpha.rooftop.gg:ch-a'
      let scrollTop = 2400
      const fakeLine = {
        isConnected: true,
        getBoundingClientRect: () => ({ top: 100, height: 48 }),
      }
      const fakeBox = {
        clientHeight: 600,
        scrollHeight: 3000,
        get scrollTop() { return scrollTop },
        set scrollTop(v: number) { scrollTop = v },
        getBoundingClientRect: () => ({ top: 0, height: 600 }),
        querySelector: () => fakeLine,
        querySelectorAll: () => [],
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      } as unknown as HTMLElement

      const settle = createJumpSettle(fakeBox, () => currentScope)
      settle.arm(12, 'room:https://alpha.rooftop.gg:ch-a')
      expect(settle.isActive('room:https://alpha.rooftop.gg:ch-a')).toBe(true)

      // Switch conversation before delayed rAF/timeout settle callbacks fire.
      currentScope = 'room:https://alpha.rooftop.gg:ch-b'
      scrollTop = 2400
      await new Promise((r) => setTimeout(r, 260))
      expect(settle.isActive('room:https://alpha.rooftop.gg:ch-a')).toBe(false)
      expect(scrollTop).toBe(2400)
      settle.cancel()
    } finally {
      for (const t of rafTimers.values()) clearTimeout(t)
      g.requestAnimationFrame = prevRaf
      g.cancelAnimationFrame = prevCaf
      g.window = prevWin
    }
  })
})
