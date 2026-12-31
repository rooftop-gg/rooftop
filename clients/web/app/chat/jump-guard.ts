/** Deterministic jump-to-message centering math and post-layout viewport settle guardrail. */

export function computeCenteredScrollTop(
  lineTop: number,
  lineHeight: number,
  viewportHeight: number,
  scrollHeight: number,
): number {
  const maxScroll = Math.max(0, scrollHeight - viewportHeight)
  if (viewportHeight <= 0 || maxScroll <= 0) return 0
  const want = lineHeight >= viewportHeight
    ? Math.max(0, lineTop - 16)
    : lineTop - (viewportHeight - lineHeight) * 0.5
  return Math.max(0, Math.min(maxScroll, Math.round(want)))
}

export function isLineSettledInViewport(
  lineTop: number,
  lineHeight: number,
  scrollTop: number,
  viewportHeight: number,
  scrollHeight: number,
): boolean {
  if (viewportHeight <= 0) return false
  const want = computeCenteredScrollTop(lineTop, lineHeight, viewportHeight, scrollHeight)
  if (Math.abs(scrollTop - want) <= 20) return true
  const lineBottom = lineTop + lineHeight
  const vpBottom = scrollTop + viewportHeight
  const visible = lineHeight >= viewportHeight
    ? lineTop <= scrollTop + 32 && lineBottom >= vpBottom - 32
    : lineTop >= scrollTop + 8 && lineBottom <= vpBottom - 8
  return visible && Math.abs(scrollTop - want) <= viewportHeight * 0.2
}

export interface JumpSettleController {
  arm(targetId: number, scopeKey: string): void
  cancel(): void
  isActive(scopeKey?: string): boolean
  recenterNow(): void
}

const SETTLE_WINDOW_MS = 950

/**
 * Keeps a jumped-to message centered while late images, GIFs, embeds, or custom emojis
 * resize the thread, and cancels immediately on any manual scroll gesture or scope change.
 */
export function createJumpSettle(linesBox: HTMLElement, getCurrentScope?: () => string): JumpSettleController {
  let active: { id: number; scope: string; until: number } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let raf1 = 0
  let raf2 = 0
  let observer: ResizeObserver | null = null

  const lineTopInScroll = (line: HTMLElement): number =>
    line.getBoundingClientRect().top - linesBox.getBoundingClientRect().top + linesBox.scrollTop

  const recenterNow = (): void => {
    if (!active) return
    if (performance.now() > active.until) {
      cancel()
      return
    }
    if (getCurrentScope && getCurrentScope() !== active.scope) {
      cancel()
      return
    }
    const line = linesBox.querySelector<HTMLElement>(`:scope > p[data-message="${active.id}"]`)
    if (!line) return
    const vpH = linesBox.clientHeight
    const scH = linesBox.scrollHeight
    if (vpH <= 0) return
    const top = lineTopInScroll(line)
    const h = line.getBoundingClientRect().height || line.offsetHeight
    if (!isLineSettledInViewport(top, h, linesBox.scrollTop, vpH, scH)) {
      linesBox.scrollTop = computeCenteredScrollTop(top, h, vpH, scH)
    }
  }

  const onMediaLoad = (): void => {
    if (!active) return
    recenterNow()
  }

  const cancel = (): void => {
    active = null
    if (timer) { clearTimeout(timer); timer = null }
    if (raf1) { cancelAnimationFrame(raf1); raf1 = 0 }
    if (raf2) { cancelAnimationFrame(raf2); raf2 = 0 }
    if (observer) { observer.disconnect(); observer = null }
    linesBox.removeEventListener('load', onMediaLoad, true)
    linesBox.removeEventListener('loadedmetadata', onMediaLoad, true)
  }

  const arm = (targetId: number, scopeKey: string): void => {
    cancel()
    active = { id: targetId, scope: scopeKey, until: performance.now() + SETTLE_WINDOW_MS }
    recenterNow()
    raf1 = requestAnimationFrame(() => {
      raf1 = 0
      recenterNow()
      raf2 = requestAnimationFrame(() => {
        raf2 = 0
        recenterNow()
      })
    })
    linesBox.addEventListener('load', onMediaLoad, true)
    linesBox.addEventListener('loadedmetadata', onMediaLoad, true)
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => recenterNow())
      observer.observe(linesBox)
    }
    timer = setTimeout(() => cancel(), SETTLE_WINDOW_MS + 30)
  }

  const isActive = (scopeKey?: string): boolean => {
    if (!active) return false
    if (performance.now() > active.until) {
      cancel()
      return false
    }
    if (scopeKey !== undefined && active.scope !== scopeKey) {
      cancel()
      return false
    }
    return true
  }

  return { arm, cancel, isActive, recenterNow }
}
