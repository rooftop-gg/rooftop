/**
 * Pure, testable writing-experience helpers for mobile (iOS/Android), tablet (Bluetooth keyboard),
 * and Desktop/Web chat composers.
 */

export interface EnterSendOptions {
  isTouch: boolean
  hardwareKeyboard: boolean
  shiftKey: boolean
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  isComposing: boolean
  keyCode: number
}

/**
 * Decides whether pressing Enter submits the composer or inserts a newline.
 * - Mobile software keyboard (iOS/Android): Return always inserts a newline; only the Send pill sends.
 * - Mobile with Bluetooth/iPad hardware keyboard or Desktop/Web: Enter sends, Shift+Enter inserts a newline.
 * - Never intercepts IME composition commits (CJK / accented dead keys).
 */
export function shouldEnterSend(opts: EnterSendOptions): boolean {
  if (opts.shiftKey || opts.altKey || opts.ctrlKey || opts.metaKey) return false
  if (opts.isComposing || opts.keyCode === 229) return false
  if (opts.isTouch && !opts.hardwareKeyboard) return false
  return true
}

export interface HardwareKeyboardState {
  isTouch: boolean
  viewportKbHeight: number
  physicalKeySeen: boolean
}

/**
 * True when typing comes from a physical keyboard:
 * - Always true on non-touch desktop/web.
 * - False whenever an on-screen software keyboard is open.
 * - On mobile web browsers (where Android adjustResize leaves visualViewport delta at 0), requires an
 *   explicit physical modifier/navigation key to avoid mistaking an Android soft keyboard for hardware.
 */
export function detectHardwareKeyboard(state: HardwareKeyboardState): boolean {
  if (!state.isTouch) return true
  if (state.viewportKbHeight >= 80) return false
  return state.physicalKeySeen
}

export interface ComposerMaxHeightOptions {
  isCompact: boolean
  isPhone: boolean
  viewportWidth: number
  viewportHeight: number
}

/**
 * Caps textarea auto-growth cleanly per device/orientation:
 * - Phone landscape: 2 lines max so chat messages stay legible above the keyboard.
 * - Mobile portrait / compact: ~5 lines smooth growth.
 * - Desktop / wide web: generous multiline editing.
 */
export function computeComposerMaxHeight(opts: ComposerMaxHeightOptions): number {
  if ((opts.isPhone || opts.isCompact) && (opts.viewportHeight <= 420 || (opts.viewportWidth > opts.viewportHeight && opts.viewportHeight <= 520))) {
    return 64
  }
  if (opts.isCompact || opts.isPhone) return 132
  return 260
}

/**
 * Only auto-scrolls to the newest message when the keyboard opens if the reader was already
 * near the bottom (never yanks them away while reading older history).
 */
export function shouldPinScrollOnKeyboardOpen(distFromBottomPx: number): boolean {
  return distFromBottomPx <= 80
}

export interface MobileKeyboardOpenState {
  compact: boolean
  viewportKbHeight: number
  layoutShrink?: number
  isTouch: boolean
  focused: boolean
  drawerOpen: boolean
}

/**
 * Computes virtual-keyboard occlusion from `window.visualViewport`.
 * On iOS WKWebView and Safari, focusing the bottom composer often shifts `vv.offsetTop > 0`
 * while shrinking `vv.height`; subtracting `vv.offsetTop` would collapse the measured keyboard
 * height to 0 and leave messages hidden behind the keyboard.
 */
export function computeViewportKeyboardHeight(
  innerHeight: number,
  vvHeight: number,
  vvScale = 1,
): number {
  if (!Number.isFinite(innerHeight) || !Number.isFinite(vvHeight)) return 0
  if (Number.isFinite(vvScale) && vvScale > 1.05) return 0
  return Math.max(0, Math.round(innerHeight - vvHeight))
}

/**
 * Measures how much the host WebView already shrank `window.innerHeight` relative to the
 * keyboard-closed baseline height at the same viewport width.
 * On modern iOS WKWebView (e.g. iPhone 16 Pro Max 440x956 -> 440x541), WebKit shrinks
 * `window.innerHeight` directly while UIKit `webView.bounds` stays full-screen; subtracting
 * `layoutShrink` prevents double-lifting `.col` above the top of the screen.
 */
export function computeLayoutViewportShrink(
  baselineHeight: number,
  innerHeight: number,
): number {
  if (!Number.isFinite(baselineHeight) || !Number.isFinite(innerHeight)) return 0
  if (baselineHeight <= 0 || innerHeight <= 0) return 0
  return Math.max(0, Math.round(baselineHeight - innerHeight))
}

export interface MobileKeyboardInsetState {
  viewportKbHeight: number
}

/**
 * Computes the bottom CSS inset (`--kb-inset`) needed to lift `.col` above the virtual keyboard.
 * Uses `visualViewport` height once past the 80px browser-chrome threshold.
 */
export function computeMobileKeyboardInset(state: MobileKeyboardInsetState): number {
  return state.viewportKbHeight > 80 ? Math.round(state.viewportKbHeight) : 0
}

/**
 * Decides whether the mobile keyboard layout mode (`kb-open`) is active.
 * Layout-shrink fallback is gated to touch devices (`isTouch`) so resizing a narrow desktop
 * browser window never hides mobile tabs.
 */
export function isMobileKeyboardOpen(state: MobileKeyboardOpenState): boolean {
  if (!state.compact) return false
  const shrink = Math.max(0, Math.round(state.layoutShrink ?? 0))
  return state.viewportKbHeight > 80 || (state.isTouch && state.focused && shrink > 100) || (state.isTouch && state.focused && !state.drawerOpen)
}

export interface OuterScrollResetOptions {
  compact: boolean
  vvScale: number
  kbOpen: boolean
  focused: boolean
  activeInputId: string
  layoutShrink: number
}

/**
 * Decides whether the outer viewport scroll should be snapped back to (0, 0).
 * - Always snaps back once the keyboard closes and no text input is focused (prevents stuck offset).
 * - Snaps back for `#sayinput` (`.col` lifts the chat composer via `--kb-inset` or resized viewport)
 *   and whenever the layout viewport already shrank to fit above the keyboard.
 * - Yields to native scroll-to-reveal when a non-composer field (e.g. Settings/modal input) is
 *   focused on a non-shrinking viewport (Mobile Safari) so the user never types blind.
 */
export function shouldResetOuterScroll(opts: OuterScrollResetOptions): boolean {
  if (!opts.compact) return false
  if (Number.isFinite(opts.vvScale) && opts.vvScale > 1.05) return false
  if (!opts.kbOpen && !opts.focused) return true
  if (opts.activeInputId === 'sayinput') return true
  if (opts.layoutShrink > 80) return true
  return false
}

export interface LinesDragDismissOptions {
  dy: number
  dx: number
  startScrollTop: number
  pointerY: number
  linesBottom: number
}

/**
 * Decides whether a vertical touch drag on `#lines` should dismiss the open mobile keyboard / `+` drawer.
 * Scrolling UP to read older messages moves the thumb downward (`dy > 0`), so dismissing on any
 * mid-list downward drag interrupts iOS momentum scrolling. Dismiss ONLY when:
 * - the drag pulls downward into the composer/keyboard edge (interactive drag dismiss), OR
 * - the chat is already at its top edge (`startScrollTop <= 2`, e.g. short chat) and pulled down clearly.
 */
export function shouldDismissKeyboardOnLinesDrag(opts: LinesDragDismissOptions): boolean {
  const absDx = Math.abs(opts.dx)
  if (opts.dy <= 0 || opts.dy <= absDx * 1.6) return false
  if (opts.dy >= 48 && opts.pointerY >= opts.linesBottom - 12) return true
  if (opts.startScrollTop <= 2 && opts.dy >= 72 && opts.dy > absDx * 1.8) return true
  return false
}

/**
 * Computes the zero-jump drawer/sheet height matching the memorized native keyboard height.
 */
export function memorizedDrawerHeight(lastKbHeightPx: number, viewportHeightPx: number): number {
  const safeVp = Math.max(320, viewportHeightPx)
  if (lastKbHeightPx >= 180) {
    return Math.max(200, Math.min(Math.round(lastKbHeightPx), Math.round(safeVp * 0.48)))
  }
  return Math.max(210, Math.min(280, Math.round(safeVp * 0.34)))
}
