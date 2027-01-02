/**
 * Canonical SOTA 2026 Web Viewport Scroll Coordinator (`shared/scroll-session.ts`).
 *
 * Guarantees across every screen, sidebar, panel, and conversation:
 * 1. Scroll position belongs to a logical content identity `(surface, scope)`, never a reused DOM node.
 * 2. Passive live tracking captures visible scroll positions BEFORE CSS `display: none` can zero `scrollTop`.
 * 3. Programmatic restores/resets run synchronously inside a suppression gate so `older()` pagination
 *    and user-scroll detectors never mistake a screen switch for user wheel/touch input.
 * 4. Every conversation/screen switch bumps `chatGeneration`, cancelling stale timers/frames/settles.
 */
import {
  ViewportScrollSession,
  chatScrollScope,
  normalizeScrollServerKey,
  resolveAnchorTarget,
} from '../../../../shared/scroll-session'

export { chatScrollScope, normalizeScrollServerKey }

const session = new ViewportScrollSession(256)
const programmaticEls = new WeakSet<HTMLElement>()

/** Boxes hidden by a full-screen page, until their place is put back. */
const hiddenEls = new WeakSet<HTMLElement>()

/** True while a scroll of `el` is not the reader's: our own write, or the browser putting a shown-again box somewhere. */
export function isProgrammaticScroll(el: HTMLElement): boolean {
  return programmaticEls.has(el) || hiddenEls.has(el)
}

/**
 * `el` has no size any more. When it is shown again, WebKit scrolls it by itself before the writing bar has its height
 * back, and says so with a `scroll` event: read as the reader's, it lost the last line, or the place being read.
 */
export function scrollBoxHidden(el: HTMLElement): void {
  hiddenEls.add(el)
}

/** `el` is laid out again: call it just before its place is put back. */
export function scrollBoxShown(el: HTMLElement): void {
  hiddenEls.delete(el)
}

/** Executes a synchronous programmatic scroll mutation while suppressing user-scroll reactions. */
export function withProgrammaticScroll(el: HTMLElement, write: () => void): void {
  programmaticEls.add(el)
  try {
    write()
  } finally {
    // Keep suppression active through the current microtask/scroll-event flush so native async
    // `scroll` events queued by the browser for this exact write never trigger `older()`.
    queueMicrotask(() => {
      programmaticEls.delete(el)
    })
  }
}

export function currentChatScrollGen(): number {
  return session.currentGeneration
}

/** Reads the top visible message anchor `{ id, offsetInItem }` inside a visible `#lines` box. */
export function readTopVisibleMessageAnchor(lines: HTMLElement): { anchorId: number | null; offsetInItem: number } {
  if (lines.clientHeight <= 0) return { anchorId: null, offsetInItem: 0 }
  const boxTop = lines.getBoundingClientRect().top
  const msgs = lines.querySelectorAll<HTMLElement>(':scope > p[data-message]')
  for (const el of msgs) {
    const r = el.getBoundingClientRect()
    if (r.bottom > boxTop + 2) {
      const id = Number(el.dataset.message)
      if (Number.isInteger(id) && id > 0) {
        return { anchorId: id, offsetInItem: Math.max(0, Math.round(boxTop - r.top)) }
      }
    }
  }
  return { anchorId: null, offsetInItem: 0 }
}

/**
 * Captures the live chat scroll position for `scope` ONLY when `lines` is visibly laid out
 * (`clientHeight > 0`), so CSS `display: none` zeroing `scrollTop` can never overwrite saved state.
 */
export function captureVisibleChatScroll(lines: HTMLElement, scope: string, atTheEnd: boolean): void {
  if (!scope || lines.clientHeight <= 0 || isProgrammaticScroll(lines)) return
  const maxScroll = Math.max(0, lines.scrollHeight - lines.clientHeight)
  const distBottom = Math.max(0, maxScroll - lines.scrollTop)
  const pinned = atTheEnd || maxScroll <= 4 || distBottom <= 24
  if (pinned) {
    session.recordUserChatScroll(scope, true, null, 0, 0)
    return
  }
  const { anchorId, offsetInItem } = readTopVisibleMessageAnchor(lines)
  session.recordUserChatScroll(scope, false, anchorId, offsetInItem, lines.scrollTop)
}

/**
 * Enters a chat scope (room or DM), bumping the generation token and returning whether the target
 * scope has a saved scrolled-up anchor to restore or should pin to bottom.
 */
export function enterChatScrollScope(scope: string, newestId = 0): ReturnType<ViewportScrollSession['enterChat']> {
  return session.enterChat(scope, newestId, [])
}

/**
 * Restores a previously saved chat scroll position (either pinned bottom or anchored to the exact
 * message/neighbor) synchronously on a visible `#lines` container.
 * Returns `'restored_up'` if restored to a scrolled-up anchor, `'pinned_bottom'` if pinned to bottom,
 * or `'skipped'` if `lines` is currently hidden (`clientHeight <= 0`).
 */
export function restoreChatScrollPosition(
  lines: HTMLElement,
  scope: string,
): 'restored_up' | 'pinned_bottom' | 'skipped' {
  if (!scope || lines.clientHeight <= 0) return 'skipped'
  if (session.currentChatScope !== scope) {
    enterChatScrollScope(scope)
  }
  if (session.currentChatMode === 'pinned_bottom') {
    withProgrammaticScroll(lines, () => {
      lines.scrollTop = lines.scrollHeight
    })
    return 'pinned_bottom'
  }
  const { anchorId, offsetInItem } = session.currentChatAnchor
  const msgEls = [...lines.querySelectorAll<HTMLElement>(':scope > p[data-message]')]
  const ids = msgEls.map((el) => Number(el.dataset.message)).filter((id) => Number.isInteger(id) && id > 0)
  const resolved = resolveAnchorTarget(ids, anchorId, offsetInItem)
  if (resolved) {
    const targetEl = lines.querySelector<HTMLElement>(`:scope > p[data-message="${resolved.id}"]`)
    if (targetEl) {
      withProgrammaticScroll(lines, () => {
        const boxTop = lines.getBoundingClientRect().top
        const elTop = targetEl.getBoundingClientRect().top
        const desired = Math.max(0, Math.round(lines.scrollTop + (elTop - boxTop) + resolved.offsetInItem))
        const maxScroll = Math.max(0, lines.scrollHeight - lines.clientHeight)
        lines.scrollTop = Math.min(desired, maxScroll)
      })
      return 'restored_up'
    }
  }
  return 'restored_up'
}

/** Records a genuine user scroll offset for a named surface/scope ONLY when visibly laid out. */
export function captureSurfaceScroll(surface: string, scope: string, el: HTMLElement | null): void {
  if (!el || !scope || el.clientHeight <= 0 || isProgrammaticScroll(el)) return
  session.recordUserSurfaceScroll(surface, scope, el.scrollTop)
}

/** Switches `surface` to `scope` and returns the saved offset (`0` for fresh scopes). */
export function enterSurfaceScroll(surface: string, scope: string): number {
  if (!scope) return 0
  return session.enterSurface(surface, scope)
}

/** Synchronously applies a saved surface scroll offset inside the programmatic guard. */
export function applySurfaceScroll(el: HTMLElement | null, offset: number): void {
  if (!el) return
  withProgrammaticScroll(el, () => {
    el.scrollTop = Math.max(0, offset)
  })
}

/**
 * Attaches a passive scroll listener to `el` so its live visible `scrollTop` is always captured
 * BEFORE any CSS `display: none !important` rule can zero it out on a screen switch.
 */
export function trackSurfaceScroll(
  surface: string,
  getScope: () => string,
  el: HTMLElement,
): () => void {
  const onScroll = (): void => {
    if (el.clientHeight <= 0 || isProgrammaticScroll(el)) return
    const scope = getScope()
    if (!scope) return
    session.recordUserSurfaceScroll(surface, scope, el.scrollTop)
  }
  el.addEventListener('scroll', onScroll, { passive: true })
  return () => el.removeEventListener('scroll', onScroll)
}

export function resetAllViewportScrolls(): void {
  session.clearAll()
}
