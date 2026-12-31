import { el } from './element'
import { icon } from './icons'
import { glyphButton, iconTextButton, textButton } from './buttons'
import { shouldStartSheetDrag } from './menu-gestures'
import { rooftopEmojiNode } from './runtime/emoji-sprites'
import { t } from './words'

/**
 * adaptive menu engine:
 *  - Desktop / pointer-fine: machined floating popover with edge-aware flip, keyboard navigation,
 *    cascading hover/click side-flyout submenus with safe-triangle diagonal travel protection,
 *    and Top Layer support (works even above Fullscreen streams).
 *  - Mobile / touch (`.phone` or viewport <= 640px): native-feeling Bottom Action Sheet with
 *    blurred backdrop, drag handle, real swipe-down-to-dismiss physics, 48px touch rows,
 *    inline stacked submenus with Back header, and visualViewport keyboard lift.
 */

export interface MenuOpenOptions {
  /** Logical identifier so clicking the same trigger toggles closed cleanly. */
  tag?: string
  /** Optional anchor element (used for edge-flip placement and focus restoration). */
  anchor?: Element | null
  /** Prefer placing above the anchor (e.g. dock controls or tile bottom bars). */
  preferAbove?: boolean
  /** Extra CSS classes on `#menu` (e.g. `'person'`, `'pickpeople'`). */
  classes?: string[]
  /** Dataset entries to keep compatibility with selectors/tests (`dataset.person`, etc.). */
  dataset?: Record<string, string>
  /** Optional accessible label for the menu/sheet. */
  ariaLabel?: string
  /** What takes the focus back when it closes with the focus inside, for an opener that may be drawn again meanwhile. */
  returnTo?: () => HTMLElement | null
}

export interface MenuItemOptions {
  label: string
  icon?: string
  hint?: string
  badge?: string
  shortcut?: string
  danger?: boolean
  /** What it runs asks first, in a window of its own: no « Sûr ? » here, and the focus back on the opener, where that window returns it. */
  asks?: boolean
  checked?: boolean
  active?: boolean
  disabled?: boolean
  keepOpen?: boolean
  dataset?: Record<string, string>
  run: (button: HTMLButtonElement, event: MouseEvent) => void | Promise<void>
}

export interface MenuSubOptions {
  label: string
  icon?: string
  badge?: string
  title?: string
  danger?: boolean
  dataset?: Record<string, string>
  build: (box: HTMLElement) => void
}

export interface MenuSliderOptions {
  label: string
  icon?: string
  min: number
  max: number
  value: number
  format?: (value: number) => string
  onInput: (value: number) => void
}

export interface MenuFormOptions {
  label: string
  value: string
  placeholder?: string
  maxLength?: number
  submitLabel?: string
  secondary?: { label: string; value: string; placeholder?: string; maxLength?: number }
  onSubmit: (primary: string, secondary?: string) => void
}

interface SubFrame {
  title: string
  render: (box: HTMLElement) => void
}

const SUBMENU_GAP = 4
const SUBMENU_PAD = 10
const SUBMENU_CARD_PAD = 6

export function computeFlyoutPlacement(
  parentRect: { left: number; right: number; top: number; bottom: number },
  triggerRect: { top: number },
  subW: number,
  subH: number,
  vw: number,
  vh: number,
): { x: number; y: number; placedRight: boolean } {
  const rightX = parentRect.right + SUBMENU_GAP
  const leftX = parentRect.left - SUBMENU_GAP - subW
  const fitsRight = rightX + subW <= vw - SUBMENU_PAD
  const fitsLeft = leftX >= SUBMENU_PAD
  let rawX: number
  let placedRight: boolean
  if (fitsRight) {
    rawX = rightX
    placedRight = true
  } else if (fitsLeft) {
    rawX = leftX
    placedRight = false
  } else {
    const spaceRight = vw - SUBMENU_PAD - rightX
    const spaceLeft = parentRect.left - SUBMENU_GAP - SUBMENU_PAD
    if (spaceRight >= spaceLeft) {
      rawX = rightX
      placedRight = true
    } else {
      rawX = leftX
      placedRight = false
    }
  }
  const x = Math.round(clamp(rawX, SUBMENU_PAD, Math.max(SUBMENU_PAD, vw - subW - SUBMENU_PAD)))
  const clampedTriggerTop = clamp(triggerRect.top, parentRect.top, Math.max(parentRect.top, parentRect.bottom - 32))
  const rawY = clampedTriggerTop - SUBMENU_CARD_PAD
  const y = Math.round(clamp(rawY, SUBMENU_PAD, Math.max(SUBMENU_PAD, vh - subH - SUBMENU_PAD)))
  return { x, y, placedRight }
}

export function pointInSafeTriangle(
  px: number,
  py: number,
  ox: number,
  oy: number,
  fly: { left: number; right: number; top: number; bottom: number },
): boolean {
  const top = fly.top - 18
  const bottom = fly.bottom + 18
  let nearX: number
  if (fly.left >= ox) nearX = fly.left + 4
  else if (fly.right <= ox) nearX = fly.right - 4
  else return false
  if (Math.abs(nearX - ox) < 1) return false
  const sign = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number =>
    (ax - cx) * (by - cy) - (bx - cx) * (ay - cy)
  const d1 = sign(px, py, ox, oy, nearX, top)
  const d2 = sign(px, py, nearX, top, nearX, bottom)
  const d3 = sign(px, py, nearX, bottom, ox, oy)
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0
  return !(hasNeg && hasPos)
}

const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n))
export const isSheetMode = (): boolean =>
  document.documentElement.classList.contains('phone') || window.innerWidth <= 640

export interface MenuController {
  readonly open: boolean
  readonly tag: string | null
  readonly element: HTMLElement
  openAt(x: number, y: number, fill: (box: HTMLElement) => void, opts?: MenuOpenOptions): void
  openFrom(anchor: Element, fill: (box: HTMLElement) => void, opts?: MenuOpenOptions): void
  close(restoreFocus?: boolean): void
  reposition(): void
  pushSub(title: string, render: (box: HTMLElement) => void): void
  popSub(): boolean
  head(lead: HTMLElement, title: string, subtitle?: string, badges?: HTMLElement[]): HTMLElement
  section(label?: string): HTMLElement
  sep(): HTMLElement
  item(opts: MenuItemOptions): HTMLButtonElement
  sub(opts: MenuSubOptions): HTMLButtonElement
  slider(opts: MenuSliderOptions): HTMLElement
  form(opts: MenuFormOptions): HTMLElement
  emojis(list: string[], onPick: (emoji: string) => void, onMore?: (btn: HTMLButtonElement) => void): HTMLElement
  note(text: string, cls?: string): HTMLElement
}

export function createMenuController(menuEl: HTMLElement, onChange?: () => void): MenuController {
  // Upgrade `#menu` to HTML Top Layer Popover when supported so it sits above fullscreen streams and every modal.
  const supportsPopover = typeof menuEl.showPopover === 'function'
  if (supportsPopover) {
    try { menuEl.setAttribute('popover', 'manual') } catch { /* ignore */ }
  }

  let isOpen = false
  let currentTag: string | null = null
  let currentAnchor: Element | null = null
  let lastTriggerFocus: HTMLElement | null = null
  let returnTo: (() => HTMLElement | null) | undefined
  let anchorPoint = { x: 16, y: 16 }
  let preferAbove = false
  let currentClasses: string[] = []
  let rootRender: ((box: HTMLElement) => void) | null = null
  let stack: SubFrame[] = []
  let swipeCleanup: (() => void) | null = null
  let kbCleanup: (() => void) | null = null
  let parentBodyEl: HTMLElement | null = null
  let flyoutEl: HTMLElement | null = null
  let flyoutTrigger: HTMLButtonElement | null = null
  let flyoutHovered = false
  let flyoutKeyboardPinned = false
  let flyoutCloseTimer = 0
  let flyoutCloseFast = false
  let flyoutSwitchTimer = 0
  let flyoutPendingBtn: HTMLButtonElement | null = null
  let lastTriggerPos: { x: number; y: number } | null = null
  const subOptsByBtn = new WeakMap<HTMLButtonElement, MenuSubOptions>()

  const isFlyoutFormFocused = (): boolean => Boolean(
    flyoutEl
    && document.activeElement
    && flyoutEl.contains(document.activeElement)
    && document.activeElement.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select'),
  )

  const isFlyoutFocusProtected = (): boolean => Boolean(
    flyoutEl
    && document.activeElement
    && flyoutEl.contains(document.activeElement)
    && (flyoutKeyboardPinned || isFlyoutFormFocused()),
  )

  const clearFlyoutTimers = (): void => {
    if (flyoutCloseTimer) { clearTimeout(flyoutCloseTimer); flyoutCloseTimer = 0 }
    flyoutCloseFast = false
    if (flyoutSwitchTimer) { clearTimeout(flyoutSwitchTimer); flyoutSwitchTimer = 0 }
    flyoutPendingBtn = null
  }

  const closeFlyout = (restoreTriggerFocus = false, keepMenuFocus = true): boolean => {
    clearFlyoutTimers()
    const hadFlyout = !!flyoutEl
    const hadFocusInside = Boolean(flyoutEl && document.activeElement && flyoutEl.contains(document.activeElement))
    const prevTrigger = flyoutTrigger
    if (prevTrigger) {
      prevTrigger.classList.remove('sub-open')
      prevTrigger.setAttribute('aria-expanded', 'false')
    }
    flyoutEl?.remove()
    flyoutEl = null
    flyoutTrigger = null
    flyoutHovered = false
    flyoutKeyboardPinned = false
    lastTriggerPos = null
    if ((restoreTriggerFocus || (keepMenuFocus && hadFocusInside)) && prevTrigger?.isConnected) {
      try { prevTrigger.focus({ preventScroll: true }) } catch { /* ignore */ }
    }
    return hadFlyout
  }

  const positionFlyout = (): void => {
    if (!flyoutEl || !flyoutTrigger || !isOpen) return
    const menuRect = menuEl.getBoundingClientRect()
    const triggerRect = flyoutTrigger.getBoundingClientRect()
    const subW = flyoutEl.offsetWidth || 220
    const subH = flyoutEl.offsetHeight || 120
    const { x, y, placedRight } = computeFlyoutPlacement(
      menuRect,
      triggerRect,
      subW,
      subH,
      window.innerWidth,
      window.innerHeight,
    )
    flyoutEl.style.left = `${Math.round(x - menuRect.left)}px`
    flyoutEl.style.top = `${Math.round(y - menuRect.top)}px`
    flyoutEl.dataset.side = placedRight ? 'right' : 'left'
  }

  const focusFlyoutInitial = (fly: HTMLElement): void => {
    const input = fly.querySelector<HTMLInputElement>('input[data-focus-first]')
      ?? fly.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')
    if (input) {
      requestAnimationFrame(() => {
        if (!input.isConnected) return
        input.focus()
        input.select()
      })
      return
    }
    const first = fly.querySelector<HTMLElement>('button[role="menuitem"]:not(:disabled), button[role="menuitemradio"]:not(:disabled), input[type="checkbox"]:not(:disabled)')
    if (first) requestAnimationFrame(() => { if (first.isConnected) first.focus() })
  }

  const openFlyout = (
    trigger: HTMLButtonElement,
    opts: MenuSubOptions,
    mode: 'hover' | 'click' | 'keyboard',
  ): void => {
    if (!isOpen || isSheetMode()) return
    clearFlyoutTimers()
    if (flyoutTrigger === trigger && flyoutEl) {
      positionFlyout()
      if (mode === 'keyboard') flyoutKeyboardPinned = true
      if (mode !== 'hover') focusFlyoutInitial(flyoutEl)
      return
    }
    closeFlyout(false, false)
    const fly = el('div', 'menu-flyout')
    fly.setAttribute('role', 'menu')
    fly.setAttribute('aria-label', opts.title ?? opts.label)
    const flyBody = el('div', 'menu-body')
    opts.build(flyBody)
    if (!flyBody.children.length) return
    fly.append(flyBody)
    fly.addEventListener('pointerenter', () => {
      flyoutHovered = true
      flyoutKeyboardPinned = false
      clearFlyoutTimers()
    })
    fly.addEventListener('pointerleave', () => {
      flyoutHovered = false
    })
    fly.addEventListener('click', (ev) => ev.stopPropagation())
    trigger.classList.add('sub-open')
    trigger.setAttribute('aria-expanded', 'true')
    menuEl.append(fly)
    flyoutEl = fly
    flyoutTrigger = trigger
    flyoutHovered = false
    flyoutKeyboardPinned = mode === 'keyboard'
    positionFlyout()
    fly.classList.add('flyout-in')
    if (mode !== 'hover') focusFlyoutInitial(fly)
  }

  const hidePopoverSafe = (): void => {
    if (!supportsPopover) return
    try { if (menuEl.matches(':popover-open')) menuEl.hidePopover() } catch { /* ignore */ }
  }
  const showPopoverSafe = (): void => {
    if (!supportsPopover) return
    try { if (!menuEl.matches(':popover-open')) menuEl.showPopover() } catch { /* ignore */ }
  }

  // Fallback fullscreen reparenting for engines without Top Layer popover.
  const originalParent = menuEl.parentElement
  const ensureHost = (): void => {
    if (supportsPopover) return
    const fs = document.fullscreenElement as HTMLElement | null
    if (fs && menuEl.parentElement !== fs) fs.append(menuEl)
    else if (!fs && originalParent && menuEl.parentElement !== originalParent) originalParent.append(menuEl)
  }

  function clearSwipe(): void {
    swipeCleanup?.()
    swipeCleanup = null
    kbCleanup?.()
    kbCleanup = null
    menuEl.style.transform = ''
    menuEl.style.transition = ''
    menuEl.style.bottom = ''
  }

  function close(restoreFocus = false): void {
    if (!isOpen && menuEl.hidden) return
    const back = returnTo && (restoreFocus || menuEl.contains(document.activeElement)) ? returnTo() : restoreFocus ? lastTriggerFocus : null
    returnTo = undefined
    closeFlyout(false, false)
    parentBodyEl = null
    isOpen = false
    currentTag = null
    currentAnchor = null
    rootRender = null
    stack = []
    clearSwipe()
    hidePopoverSafe()
    for (const el of menuEl.querySelectorAll('[data-vtimer-since]')) el.removeAttribute('data-vtimer-since')
    menuEl.hidden = true
    menuEl.classList.remove('sheet', 'sheet-dragging', 'menu-in', 'menu-sub')
    menuEl.style.left = ''
    menuEl.style.top = ''
    if (!supportsPopover && originalParent && menuEl.parentElement !== originalParent) originalParent.append(menuEl)
    if (back?.isConnected) {
      try { back.focus({ preventScroll: true }) } catch { /* ignore */ }
    }
    lastTriggerFocus = null
    onChange?.()
  }

  function bindSheetInteractions(body: HTMLElement, grab: HTMLElement): void {
    clearSwipe()
    let startX = 0
    let startY = 0
    let startTime = 0
    let deltaY = 0
    let tracking = false
    let dragging = false

    const onStart = (ev: TouchEvent): void => {
      if (ev.touches.length !== 1) return
      const target = ev.target as Element
      // Never hijack range sliders or inputs inside the sheet
      if (target.closest('input, textarea, select')) return
      const onGrab = !!target.closest('.sheet-grab')
      if (!onGrab && body.scrollTop > 2) return
      startX = ev.touches[0]!.clientX
      startY = ev.touches[0]!.clientY
      startTime = performance.now()
      deltaY = 0
      tracking = true
      dragging = false
    }
    const onMove = (ev: TouchEvent): void => {
      if (!tracking || ev.touches.length !== 1) return
      const dx = ev.touches[0]!.clientX - startX
      const dy = ev.touches[0]!.clientY - startY
      if (!dragging) {
        if (!shouldStartSheetDrag(dy, dx)) return
        dragging = true
        menuEl.classList.add('sheet-dragging')
        menuEl.style.transition = 'none'
      }
      if (dy <= 0) {
        deltaY = 0
        menuEl.style.transform = ''
        return
      }
      deltaY = dy
      menuEl.style.transform = `translate3d(0, ${dy}px, 0)`
      ev.preventDefault()
    }
    const onEnd = (): void => {
      if (!tracking) return
      tracking = false
      if (!dragging) return
      dragging = false
      menuEl.classList.remove('sheet-dragging')
      const elapsed = Math.max(1, performance.now() - startTime)
      const velocity = deltaY / elapsed
      if (deltaY > 86 || (deltaY > 36 && velocity > 0.45)) {
        menuEl.style.transition = 'transform 170ms cubic-bezier(.32, .72, 0, 1)'
        menuEl.style.transform = 'translate3d(0, 105%, 0)'
        setTimeout(() => close(false), 165)
      } else {
        menuEl.style.transition = 'transform 220ms cubic-bezier(.22, 1, .36, 1)'
        menuEl.style.transform = 'translate3d(0, 0, 0)'
      }
    }

    grab.addEventListener('touchstart', onStart, { passive: true })
    body.addEventListener('touchstart', onStart, { passive: true })
    menuEl.addEventListener('touchmove', onMove, { passive: false })
    menuEl.addEventListener('touchend', onEnd, { passive: true })
    menuEl.addEventListener('touchcancel', onEnd, { passive: true })
    swipeCleanup = () => {
      grab.removeEventListener('touchstart', onStart)
      body.removeEventListener('touchstart', onStart)
      menuEl.removeEventListener('touchmove', onMove)
      menuEl.removeEventListener('touchend', onEnd)
      menuEl.removeEventListener('touchcancel', onEnd)
    }

    // Lift sheet cleanly above iOS/Android virtual keyboard when an inline form input is focused.
    const vv = window.visualViewport
    if (vv) {
      const lift = (): void => {
        if (!isOpen || !menuEl.classList.contains('sheet')) return
        const keyboard = vv.scale <= 1.05 ? Math.max(0, window.innerHeight - vv.height) : 0
        menuEl.style.bottom = keyboard > 60 ? `${Math.round(keyboard)}px` : ''
      }
      vv.addEventListener('resize', lift)
      vv.addEventListener('scroll', lift)
      lift()
      kbCleanup = () => {
        vv.removeEventListener('resize', lift)
        vv.removeEventListener('scroll', lift)
      }
    }
  }

  function reposition(): void {
    if (!isOpen) return
    const sheet = isSheetMode() && !currentClasses.includes('wolf-picker')
    menuEl.classList.toggle('sheet', sheet)
    if (sheet) {
      menuEl.style.left = ''
      menuEl.style.top = ''
      return
    }
    const pad = 10
    const vw = window.innerWidth
    const vh = window.innerHeight
    const w = menuEl.offsetWidth || 220
    const h = menuEl.offsetHeight || 160
    if (currentClasses.includes('wolf-picker')) {
      menuEl.style.left = `${Math.round((vw - w) / 2)}px`
      menuEl.style.top = `${Math.round((vh - h) / 2)}px`
      return
    }
    let x = anchorPoint.x
    let y = anchorPoint.y
    if (currentAnchor?.isConnected) {
      const r = currentAnchor.getBoundingClientRect()
      if (r.width || r.height) {
        x = r.left
        if (x + w > vw - pad) x = r.right - w
        if (preferAbove) {
          y = r.top - h - 6
          if (y < pad) y = r.bottom + 6
        } else {
          y = r.bottom + 6
          if (y + h > vh - pad && r.top - h - 6 >= pad) y = r.top - h - 6
        }
      }
    } else {
      if (x + w > vw - pad) x = x - w
      if (y + h > vh - pad && y - h >= pad) y = y - h
    }
    menuEl.style.left = `${Math.round(clamp(x, pad, Math.max(pad, vw - w - pad)))}px`
    menuEl.style.top = `${Math.round(clamp(y, pad, Math.max(pad, vh - h - pad)))}px`
    if (flyoutEl) positionFlyout()
  }

  function renderCurrent(): void {
    closeFlyout(false)
    const sheet = isSheetMode() && !currentClasses.includes('wolf-picker')
    menuEl.replaceChildren()
    menuEl.className = `menu ${currentClasses.join(' ')}`.trim()
    menuEl.classList.toggle('sheet', sheet)
    menuEl.classList.toggle('menu-sub', stack.length > 0)
    menuEl.setAttribute('role', 'menu')

    const body = el('div', 'menu-body')
    parentBodyEl = body
    if (!sheet) {
      body.addEventListener('scroll', () => {
        if (flyoutEl) positionFlyout()
      }, { passive: true })
      body.addEventListener('pointermove', (ev) => {
        if (ev.pointerType === 'touch' || !flyoutEl || !flyoutTrigger || flyoutHovered || isFlyoutFocusProtected()) return
        const onSub = (ev.target as Element | null)?.closest('.menu-has-sub')
        if (onSub === flyoutTrigger) {
          lastTriggerPos = { x: ev.clientX, y: ev.clientY }
          if (flyoutCloseTimer) { clearTimeout(flyoutCloseTimer); flyoutCloseTimer = 0; flyoutCloseFast = false }
          return
        }
        if (onSub) return
        const inTri = lastTriggerPos
          ? pointInSafeTriangle(ev.clientX, ev.clientY, lastTriggerPos.x, lastTriggerPos.y, flyoutEl.getBoundingClientRect())
          : false
        const wantFast = !inTri
        if (flyoutCloseTimer && (!wantFast || flyoutCloseFast)) return
        if (flyoutCloseTimer) { clearTimeout(flyoutCloseTimer); flyoutCloseTimer = 0 }
        flyoutCloseFast = wantFast
        flyoutCloseTimer = window.setTimeout(() => {
          flyoutCloseTimer = 0
          flyoutCloseFast = false
          if (!flyoutHovered && !flyoutTrigger?.matches(':hover') && !isFlyoutFocusProtected()) closeFlyout(false, true)
        }, wantFast ? 150 : 320)
      })
    }
    if (stack.length > 0) {
      const top = stack[stack.length - 1]!
      const nav = el('div', 'menu-subhead')
      const back = iconTextButton('b b-quiet b-sm menu-back', 'arrow-left', t.menuBack, (ev) => {
        ev.stopPropagation()
        popSub()
      })
      const title = el('b', 'menu-subtitle', top.title)
      nav.append(back, title)
      body.append(nav)
      top.render(body)
    } else {
      rootRender?.(body)
    }

    if (!body.children.length) {
      close(false)
      return
    }

    if (sheet) {
      const grab = el('div', 'sheet-grab')
      grab.append(el('i'))
      const foot = el('div', 'sheet-foot')
      const cancel = textButton('b b-soft sheet-cancel', t.menuCancel, (ev) => { ev.stopPropagation(); close(false) })
      foot.append(cancel)
      menuEl.append(grab, body, foot)
      bindSheetInteractions(body, grab)
    } else {
      clearSwipe()
      if (currentClasses.includes('wolf-picker')) {
        const cancel = textButton('b b-soft', t.menuCancel, () => close(false))
        body.append(cancel)
      }
      menuEl.append(body)
    }

    menuEl.hidden = false
    ensureHost()
    showPopoverSafe()
    reposition()
    // Re-trigger crisp entrance animation
    menuEl.classList.remove('menu-in')
    void menuEl.offsetWidth
    menuEl.classList.add('menu-in')

    // Autofocus the field the menu is for (`data-focus-first`), or its first text input if none says so.
    const input = menuEl.querySelector<HTMLInputElement>('input[data-focus-first]') ?? menuEl.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')
    if (input) {
      requestAnimationFrame(() => {
        if (!input.isConnected) return
        // Someone already in one of its fields stays there: their words must not land in another one.
        const active = document.activeElement
        if (active && active !== input && active.matches('input, textarea, select') && menuEl.contains(active)) return
        input.focus()
        input.select()
      })
    }
  }

  function openAt(x: number, y: number, fill: (box: HTMLElement) => void, opts?: MenuOpenOptions): void {
    lastTriggerFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (isSheetMode() && !lastTriggerFocus?.matches('input, textarea, [contenteditable="true"]')) {
      try { window.getSelection()?.removeAllRanges() } catch { /* ignore */ }
    }
    returnTo = opts?.returnTo
    currentTag = opts?.tag ?? null
    currentAnchor = opts?.anchor ?? null
    preferAbove = !!opts?.preferAbove
    anchorPoint = { x, y }
    currentClasses = opts?.classes ? [...opts.classes] : []
    // Clear previous dataset keys cleanly
    for (const key of Object.keys(menuEl.dataset)) delete menuEl.dataset[key]
    if (opts?.dataset) for (const [k, v] of Object.entries(opts.dataset)) menuEl.dataset[k] = v
    if (opts?.ariaLabel) menuEl.setAttribute('aria-label', opts.ariaLabel)
    else menuEl.removeAttribute('aria-label')
    rootRender = fill
    stack = []
    isOpen = true
    renderCurrent()
    if (isOpen) onChange?.()
  }

  function openFrom(anchor: Element, fill: (box: HTMLElement) => void, opts?: MenuOpenOptions): void {
    const r = anchor.getBoundingClientRect()
    openAt(r.left, opts?.preferAbove ? r.top : r.bottom + 4, fill, { ...opts, anchor })
  }

  function pushSub(title: string, render: (box: HTMLElement) => void): void {
    if (!isOpen) return
    stack.push({ title, render })
    renderCurrent()
  }

  function popSub(): boolean {
    if (!isOpen) return false
    if (closeFlyout(true)) return true
    if (!stack.length) return false
    stack.pop()
    renderCurrent()
    return true
  }

  // Click outside backdrop / viewport closes cleanly
  document.addEventListener('pointerdown', (ev) => {
    if (!isOpen) return
    const target = ev.target as Node
    // Clicking directly on `#menu` itself when in popover sheet mode means clicking the `::backdrop`
    if (target === menuEl && (menuEl.classList.contains('sheet') || menuEl.classList.contains('wolf-picker'))) {
      ev.stopPropagation()
      close(false)
    }
  }, true)

  // Keyboard navigation inside the open menu
  menuEl.addEventListener('keydown', (ev) => {
    if (!isOpen) return
    const inInput = (ev.target as Element)?.matches('input, textarea, select')
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      if (closeFlyout(true)) return
      if (!popSub()) close(true)
      return
    }
    if (inInput) return
    if (ev.key === 'ArrowRight' && !isSheetMode()) {
      const activeBtn = document.activeElement instanceof HTMLButtonElement ? document.activeElement : null
      const subOpts = activeBtn ? subOptsByBtn.get(activeBtn) : undefined
      if (activeBtn && subOpts) {
        ev.preventDefault()
        openFlyout(activeBtn, subOpts, 'keyboard')
        return
      }
    }
    if ((ev.key === 'ArrowLeft' || ev.key === 'Backspace')) {
      if (closeFlyout(true)) {
        ev.preventDefault()
        return
      }
      if (stack.length > 0) {
        ev.preventDefault()
        popSub()
        return
      }
    }
    const scope = flyoutEl && flyoutEl.contains(document.activeElement) ? flyoutEl : (parentBodyEl ?? menuEl)
    const items = [...scope.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled), button[role="menuitemradio"]:not(:disabled)')]
    if (!items.length) return
    const cur = items.indexOf(document.activeElement as HTMLButtonElement)
    if (ev.key === 'ArrowDown') {
      ev.preventDefault()
      items[(cur + 1 + items.length) % items.length]?.focus()
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault()
      items[(cur - 1 + items.length) % items.length]?.focus()
    } else if (ev.key === 'Home') {
      ev.preventDefault()
      items[0]?.focus()
    } else if (ev.key === 'End') {
      ev.preventDefault()
      items[items.length - 1]?.focus()
    }
  })

  window.addEventListener('resize', () => {
    if (!isOpen) return
    // Mobile browser chrome and keyboards can emit a burst of resizes. Keep the
    // focused action and scroll position unless the menu actually changes form.
    const sheet = isSheetMode() && !currentClasses.includes('wolf-picker')
    if (sheet !== menuEl.classList.contains('sheet')) renderCurrent()
    else reposition()
  })
  document.addEventListener('fullscreenchange', () => {
    if (isOpen) { ensureHost(); reposition() }
  })

  // ---- Composable SOTA menu builders ----

  const head = (lead: HTMLElement, title: string, subtitle?: string, badges?: HTMLElement[]): HTMLElement => {
    const h = el('div', 'head menu-head')
    const meta = el('span', 'what menu-head-meta')
    const top = el('span', 'menu-head-top')
    top.append(el('b', '', title))
    if (badges?.length) top.append(...badges)
    meta.append(top)
    if (subtitle) meta.append(el('small', '', subtitle))
    h.append(lead, meta)
    return h
  }

  const section = (label?: string): HTMLElement => {
    const s = el('div', label ? 'menu-sec' : 'menu-sep')
    s.setAttribute('role', 'separator')
    if (label) s.textContent = label
    return s
  }

  const sep = (): HTMLElement => section()

  const item = (opts: MenuItemOptions): HTMLButtonElement => {
    const btn = el('button', `b b-row b-sm menu-item${opts.danger ? ' danger' : ''}${opts.active ? ' here' : ''}${opts.checked ? ' checked' : ''}`)
    btn.type = 'button'
    btn.setAttribute('role', opts.checked !== undefined ? 'menuitemradio' : 'menuitem')
    if (opts.checked !== undefined) btn.setAttribute('aria-checked', String(opts.checked))
    if (opts.disabled) btn.disabled = true
    if (opts.dataset) for (const [k, v] of Object.entries(opts.dataset)) btn.dataset[k] = v

    if (opts.icon) {
      const ico = el('i', 'mi-ico')
      ico.setAttribute('aria-hidden', 'true')
      ico.innerHTML = icon(opts.icon)
      btn.append(ico)
    }
    const textWrap = el('span', 'mi-text')
    textWrap.append(el('span', 'mi-lbl', opts.label))
    if (opts.hint) textWrap.append(el('small', 'mi-hint', opts.hint))
    btn.append(textWrap)
    if (opts.badge) btn.append(el('span', 'mi-badge', opts.badge))
    if (opts.shortcut) btn.append(el('kbd', 'mi-kbd', opts.shortcut))
    if (opts.checked) {
      const ck = el('i', 'mi-check')
      ck.setAttribute('aria-hidden', 'true')
      ck.innerHTML = icon('check')
      btn.append(ck)
    }

    btn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (opts.danger && !opts.asks && !btn.classList.contains('sure')) {
        btn.classList.add('sure')
        const lbl = btn.querySelector('.mi-lbl')
        if (lbl) lbl.textContent = t.sure
        else btn.textContent = t.sure
        return
      }
      if (!opts.keepOpen) close(!!opts.asks)
      void opts.run(btn, ev)
    })
    return btn
  }

  const sub = (opts: MenuSubOptions): HTMLButtonElement => {
    const btn = el('button', `b b-row b-sm menu-item menu-has-sub${opts.danger ? ' danger' : ''}`)
    btn.type = 'button'
    btn.setAttribute('role', 'menuitem')
    btn.setAttribute('aria-haspopup', 'menu')
    btn.setAttribute('aria-expanded', 'false')
    subOptsByBtn.set(btn, opts)
    if (opts.dataset) for (const [k, v] of Object.entries(opts.dataset)) btn.dataset[k] = v
    if (opts.icon) {
      const ico = el('i', 'mi-ico')
      ico.setAttribute('aria-hidden', 'true')
      ico.innerHTML = icon(opts.icon)
      btn.append(ico)
    }
    const textWrap = el('span', 'mi-text')
    textWrap.append(el('span', 'mi-lbl', opts.label))
    btn.append(textWrap)
    if (opts.badge) btn.append(el('span', 'mi-badge', opts.badge))
    const chev = el('i', 'mi-chev')
    chev.setAttribute('aria-hidden', 'true')
    chev.innerHTML = icon('chevron-right')
    btn.append(chev)
    btn.addEventListener('pointerenter', (ev) => {
      if (isSheetMode() || ev.pointerType === 'touch') return
      lastTriggerPos = { x: ev.clientX, y: ev.clientY }
      if (flyoutTrigger === btn && flyoutEl) {
        clearFlyoutTimers()
        return
      }
      if (isFlyoutFocusProtected()) return
      if (!flyoutEl) {
        openFlyout(btn, opts, 'hover')
        return
      }
      clearFlyoutTimers()
      flyoutPendingBtn = btn
      flyoutSwitchTimer = window.setTimeout(() => {
        flyoutSwitchTimer = 0
        if (flyoutPendingBtn === btn && !flyoutHovered && !isFlyoutFocusProtected() && btn.isConnected) {
          flyoutPendingBtn = null
          openFlyout(btn, opts, 'hover')
        }
      }, 130)
    })
    btn.addEventListener('pointermove', (ev) => {
      if (ev.pointerType !== 'touch' && flyoutTrigger === btn) {
        lastTriggerPos = { x: ev.clientX, y: ev.clientY }
      }
    })
    btn.addEventListener('pointerleave', () => {
      if (flyoutPendingBtn === btn) {
        flyoutPendingBtn = null
        if (flyoutSwitchTimer) { clearTimeout(flyoutSwitchTimer); flyoutSwitchTimer = 0 }
      }
    })
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (isSheetMode()) {
        pushSub(opts.title ?? opts.label, opts.build)
      } else {
        openFlyout(btn, opts, 'click')
      }
    })
    return btn
  }

  const slider = (opts: MenuSliderOptions): HTMLElement => {
    const wrap = el('div', 'menu-slider')
    const top = el('div', 'menu-slider-top')
    const left = el('span', 'menu-slider-lbl')
    if (opts.icon) {
      const ico = el('i', 'mi-ico')
      ico.setAttribute('aria-hidden', 'true')
      ico.innerHTML = icon(opts.icon)
      left.append(ico)
    }
    left.append(el('span', '', opts.label))
    const fmt = opts.format ?? ((v: number) => `${v}%`)
    const out = el('output', 'menu-slider-val', fmt(opts.value))
    top.append(left, out)

    const range = el('input', 'menu-range')
    range.type = 'range'
    range.min = String(opts.min)
    range.max = String(opts.max)
    range.value = String(opts.value)
    range.setAttribute('aria-label', opts.label)
    const setFill = (): void => {
      const pct = ((Number(range.value) - opts.min) / Math.max(1, opts.max - opts.min)) * 100
      range.style.setProperty('--fill', `${clamp(pct, 0, 100)}%`)
    }
    setFill()
    range.addEventListener('click', (ev) => ev.stopPropagation())
    range.addEventListener('input', (ev) => {
      ev.stopPropagation()
      setFill()
      const n = Number(range.value)
      out.textContent = fmt(n)
      opts.onInput(n)
    })
    wrap.append(top, range)
    return wrap
  }

  const form = (opts: MenuFormOptions): HTMLElement => {
    const f = el('form', 'menu-form')
    f.addEventListener('click', (ev) => ev.stopPropagation())
    const lbl = el('label', 'menu-form-lbl', opts.label)
    const input = el('input', 'menu-form-in')
    input.type = 'text'
    input.value = opts.value
    if (opts.placeholder) input.placeholder = opts.placeholder
    if (opts.maxLength) input.maxLength = opts.maxLength
    input.autocomplete = 'off'
    input.spellcheck = false
    lbl.append(input)
    f.append(lbl)

    let secInput: HTMLInputElement | null = null
    if (opts.secondary) {
      const lbl2 = el('label', 'menu-form-lbl', opts.secondary.label)
      secInput = el('input', 'menu-form-in')
      secInput.type = 'text'
      secInput.value = opts.secondary.value
      if (opts.secondary.placeholder) secInput.placeholder = opts.secondary.placeholder
      if (opts.secondary.maxLength) secInput.maxLength = opts.secondary.maxLength
      secInput.autocomplete = 'off'
      secInput.spellcheck = false
      lbl2.append(secInput)
      f.append(lbl2)
    }

    const submit = el('button', 'b b-main b-sm menu-form-go', opts.submitLabel ?? t.menuSave)
    submit.type = 'submit'
    f.append(submit)
    f.addEventListener('submit', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      opts.onSubmit(input.value, secInput?.value)
      close(false)
    })
    return f
  }

  const emojis = (list: string[], onPick: (emoji: string) => void, onMore?: (btn: HTMLButtonElement) => void): HTMLElement => {
    const row = el('div', 'quick menu-emojis')
    for (const emoji of list) {
      const btn = el('button', 'b b-quiet b-icon menu-emoji')
      btn.type = 'button'
      btn.title = t.reactWith(emoji)
      btn.append(rooftopEmojiNode(emoji, 'menu-rt-emoji'))
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        close(false)
        onPick(emoji)
      })
      row.append(btn)
    }
    if (onMore) {
      const more = glyphButton('b b-quiet b-icon menu-emoji menu-emoji-more', 'smile-plus', t.addReaction, (ev) => {
        ev.stopPropagation()
        close(false)
        onMore(more)
      })
      row.append(more)
    }
    return row
  }

  const note = (text: string, cls = ''): HTMLElement => el('p', `menu-note ${cls}`.trim(), text)

  return {
    get open() { return isOpen },
    get tag() { return currentTag },
    get element() { return menuEl },
    openAt,
    openFrom,
    close,
    reposition,
    pushSub,
    popSub,
    head,
    section,
    sep,
    item,
    sub,
    slider,
    form,
    emojis,
    note,
  }
}

/**
 * Touch / pen long-press recognizer (380ms stationary hold).
 * Cancels immediately if the finger scrolls (> 10px), clears stray OS text selection before
 * opening the sheet, suppresses the trailing Android/iOS `contextmenu` double-fire, and eats
 * the release click outside `#menu`.
 */
export function bindLongPress(
  root: Document | HTMLElement,
  onTrigger: (target: Element, x: number, y: number) => boolean,
): () => void {
  let timer = 0
  let startX = 0
  let startY = 0
  let pointerId = -1
  let activeTarget: Element | null = null
  let heldPointer = -1
  let suppressClickUntil = 0
  let suppressContextMenuUntil = 0

  const cancel = (): void => {
    if (timer) { clearTimeout(timer); timer = 0 }
    pointerId = -1
    activeTarget = null
  }

  const onDown = (ev: Event): void => {
    const pe = ev as PointerEvent
    if (pe.pointerType !== 'touch' && pe.pointerType !== 'pen') return
    if (pe.button !== 0) return
    const target = pe.target as Element | null
    if (!target || target.closest('#menu, input, textarea, select, [contenteditable="true"]')) return
    cancel()
    pointerId = pe.pointerId
    startX = pe.clientX
    startY = pe.clientY
    activeTarget = target
    timer = window.setTimeout(() => {
      timer = 0
      const elTarget = activeTarget
      const x = startX
      const y = startY
      const held = pointerId
      pointerId = -1
      activeTarget = null
      if (!elTarget?.isConnected) return
      try { window.getSelection()?.removeAllRanges() } catch { /* ignore */ }
      if (onTrigger(elTarget, x, y)) {
        // The finger may stay down a long while: its release's click and trailing OS contextmenu are eaten.
        heldPointer = held
        suppressClickUntil = Infinity
        suppressContextMenuUntil = performance.now() + 800
        try { navigator.vibrate?.(12) } catch { /* ignore */ }
      }
    }, 380)
  }

  const onMove = (ev: Event): void => {
    const pe = ev as PointerEvent
    if (pe.pointerId !== pointerId || !timer) return
    if (Math.hypot(pe.clientX - startX, pe.clientY - startY) > 10) cancel()
  }

  const onUp = (ev: Event): void => {
    const pe = ev as PointerEvent
    if (pe.pointerId === pointerId) cancel()
    if (pe.pointerId === heldPointer) {
      heldPointer = -1
      // The release's click follows right after; a release with no click must not eat the next tap.
      suppressClickUntil = ev.type === 'pointerup' ? performance.now() + 500 : 0
    }
  }

  const onContextMenuCapture = (ev: Event): void => {
    const target = ev.target as Element | null
    if (target?.closest('input, textarea, [contenteditable="true"]')) return
    if (performance.now() < suppressContextMenuUntil) {
      ev.preventDefault()
      ev.stopPropagation()
      return
    }
    // If Android/Samsung fired native `contextmenu` first (e.g. 300ms Touch & Hold), cancel our timer so the sheet never double-opens.
    if (timer) cancel()
  }

  const onClickCapture = (ev: Event): void => {
    if (performance.now() < suppressClickUntil && !(ev.target as Element | null)?.closest('#menu')) {
      ev.preventDefault()
      ev.stopPropagation()
      suppressClickUntil = 0
    }
  }

  root.addEventListener('pointerdown', onDown, true)
  root.addEventListener('pointermove', onMove, true)
  root.addEventListener('pointerup', onUp, true)
  root.addEventListener('pointercancel', onUp, true)
  root.addEventListener('scroll', cancel, true)
  root.addEventListener('contextmenu', onContextMenuCapture, true)
  root.addEventListener('click', onClickCapture, true)

  return () => {
    cancel()
    root.removeEventListener('pointerdown', onDown, true)
    root.removeEventListener('pointermove', onMove, true)
    root.removeEventListener('pointerup', onUp, true)
    root.removeEventListener('pointercancel', onUp, true)
    root.removeEventListener('scroll', cancel, true)
    root.removeEventListener('contextmenu', onContextMenuCapture, true)
    root.removeEventListener('click', onClickCapture, true)
  }
}
