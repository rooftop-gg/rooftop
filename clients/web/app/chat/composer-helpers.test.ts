import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  computeComposerMaxHeight,
  computeLayoutViewportShrink,
  computeMobileKeyboardInset,
  computeViewportKeyboardHeight,
  detectHardwareKeyboard,
  isMobileKeyboardOpen,
  memorizedDrawerHeight,
  shouldDismissKeyboardOnLinesDrag,
  shouldEnterSend,
  shouldPinScrollOnKeyboardOpen,
  shouldResetOuterScroll,
} from './composer-helpers'

describe('composer-helpers (mobile + desktop writing UX)', () => {
  test('shouldEnterSend: Return inserts newline on mobile software keyboard, sends on desktop & hardware BT keyboard', () => {
    const base = {
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      isComposing: false,
      keyCode: 13,
    }
    // Mobile touch software keyboard: Return = newline
    expect(shouldEnterSend({ ...base, isTouch: true, hardwareKeyboard: false })).toBe(false)
    // iPad / iPhone with Bluetooth hardware keyboard: Return = send, Shift+Return = newline
    expect(shouldEnterSend({ ...base, isTouch: true, hardwareKeyboard: true })).toBe(true)
    expect(shouldEnterSend({ ...base, isTouch: true, hardwareKeyboard: true, shiftKey: true })).toBe(false)
    // Desktop / Web: Return = send, Shift+Return = newline
    expect(shouldEnterSend({ ...base, isTouch: false, hardwareKeyboard: true })).toBe(true)
    expect(shouldEnterSend({ ...base, isTouch: false, hardwareKeyboard: true, shiftKey: true })).toBe(false)
    // IME composition / CJK keyCode 229: NEVER send mid-composition
    expect(shouldEnterSend({ ...base, isTouch: false, hardwareKeyboard: true, isComposing: true })).toBe(false)
    expect(shouldEnterSend({ ...base, isTouch: false, hardwareKeyboard: true, keyCode: 229 })).toBe(false)
  })

  test('detectHardwareKeyboard distinguishes on-screen IME from Bluetooth physical keyboard on touch browsers', () => {
    expect(detectHardwareKeyboard({ isTouch: false, viewportKbHeight: 0, physicalKeySeen: false })).toBe(true)
    expect(detectHardwareKeyboard({ isTouch: true, viewportKbHeight: 280, physicalKeySeen: true })).toBe(false)
    // Mobile web browser with no soft-keyboard resize delta (Android adjustResize) stays software unless physical modifier seen
    expect(detectHardwareKeyboard({ isTouch: true, viewportKbHeight: 0, physicalKeySeen: false })).toBe(false)
    expect(detectHardwareKeyboard({ isTouch: true, viewportKbHeight: 0, physicalKeySeen: true })).toBe(true)
  })

  test('computeComposerMaxHeight caps phone landscape to 2 lines, portrait to ~5 lines, desktop to 260px', () => {
    expect(computeComposerMaxHeight({ isCompact: true, isPhone: true, viewportWidth: 844, viewportHeight: 390 })).toBe(64)
    expect(computeComposerMaxHeight({ isCompact: true, isPhone: true, viewportWidth: 390, viewportHeight: 844 })).toBe(132)
    expect(computeComposerMaxHeight({ isCompact: false, isPhone: false, viewportWidth: 1440, viewportHeight: 900 })).toBe(260)
  })

  test('shouldPinScrollOnKeyboardOpen never yanks reader who scrolled up into history', () => {
    expect(shouldPinScrollOnKeyboardOpen(0)).toBe(true)
    expect(shouldPinScrollOnKeyboardOpen(60)).toBe(true)
    expect(shouldPinScrollOnKeyboardOpen(81)).toBe(false)
    expect(shouldPinScrollOnKeyboardOpen(420)).toBe(false)
  })

  test('memorizedDrawerHeight matches exact keyboard height clamped safely to viewport', () => {
    expect(memorizedDrawerHeight(302, 844)).toBe(302)
    expect(memorizedDrawerHeight(420, 600)).toBe(288)
    expect(memorizedDrawerHeight(0, 844)).toBe(280)
    expect(memorizedDrawerHeight(0, 640)).toBe(218)
  })

  test('isMobileKeyboardOpen detects virtual keyboard via visualViewport, layout shrink, or touch focus', () => {
    expect(isMobileKeyboardOpen({
      compact: true,
      viewportKbHeight: 280,
      isTouch: true,
      focused: true,
      drawerOpen: false,
    })).toBe(true)
    expect(isMobileKeyboardOpen({
      compact: true,
      viewportKbHeight: 0,
      isTouch: true,
      focused: true,
      drawerOpen: false,
    })).toBe(true)
    expect(isMobileKeyboardOpen({
      compact: true,
      viewportKbHeight: 0,
      isTouch: true,
      focused: true,
      drawerOpen: true,
    })).toBe(false)
    // Desktop wide viewport: never enters mobile kb-open mode
    expect(isMobileKeyboardOpen({
      compact: false,
      viewportKbHeight: 300,
      isTouch: true,
      focused: true,
      drawerOpen: false,
    })).toBe(false)
    // layoutShrink > 100 on touch devices activates kb-open, never on narrow desktop browser resizes
    expect(isMobileKeyboardOpen({
      compact: true,
      viewportKbHeight: 0,
      layoutShrink: 415,
      isTouch: true,
      focused: true,
      drawerOpen: false,
    })).toBe(true)
    expect(isMobileKeyboardOpen({
      compact: true,
      viewportKbHeight: 0,
      layoutShrink: 200,
      isTouch: false,
      focused: true,
      drawerOpen: false,
    })).toBe(false)
  })

  test('computeViewportKeyboardHeight ignores iOS visualViewport offsetTop scroll shift and pinch-zoom', () => {
    // iOS Safari: innerHeight 844, keyboard 336 -> vv.height 508 (even when vv.offsetTop shifts to 336)
    expect(computeViewportKeyboardHeight(844, 508, 1)).toBe(336)
    // Pinch zoom should not trigger false keyboard inset
    expect(computeViewportKeyboardHeight(844, 420, 1.5)).toBe(0)
    // Full viewport -> 0
    expect(computeViewportKeyboardHeight(844, 844, 1)).toBe(0)
  })

  test('computeMobileKeyboardInset lifts mobile browsers past the 80px browser-chrome threshold', () => {
    expect(computeMobileKeyboardInset({ viewportKbHeight: 320 })).toBe(320)
    expect(computeMobileKeyboardInset({ viewportKbHeight: 80 })).toBe(0)
    expect(computeMobileKeyboardInset({ viewportKbHeight: 0 })).toBe(0)
    expect(computeLayoutViewportShrink(956, 541)).toBe(415)
    expect(computeLayoutViewportShrink(956, 583)).toBe(373)
  })

  test('shouldResetOuterScroll unsticks closed keyboards & chat composer without fighting non-composer inputs on non-shrinking viewports', () => {
    // Non-composer input (e.g. Settings mood field) on Mobile Safari: MUST NOT snap back
    expect(shouldResetOuterScroll({
      compact: true,
      vvScale: 1,
      kbOpen: true,
      focused: true,
      activeInputId: 'moodinput',
      layoutShrink: 0,
    })).toBe(false)

    // Chat composer `#sayinput` (inside `.col`, lifted by `--kb-inset` or layout shrink): snaps back cleanly
    expect(shouldResetOuterScroll({
      compact: true,
      vvScale: 1,
      kbOpen: true,
      focused: true,
      activeInputId: 'sayinput',
      layoutShrink: 0,
    })).toBe(true)

    // Non-composer input on shrinking viewport (layoutShrink > 80): snaps back cleanly
    expect(shouldResetOuterScroll({
      compact: true,
      vvScale: 1,
      kbOpen: true,
      focused: true,
      activeInputId: 'moodinput',
      layoutShrink: 415,
    })).toBe(true)

    // Keyboard closed & blurred: ALWAYS resets leftover outer offset so the fixed shell never stays stuck
    expect(shouldResetOuterScroll({
      compact: true,
      vvScale: 1,
      kbOpen: false,
      focused: false,
      activeInputId: '',
      layoutShrink: 0,
    })).toBe(true)

    // Pinch-zoom active: never snaps back
    expect(shouldResetOuterScroll({
      compact: true,
      vvScale: 1.5,
      kbOpen: false,
      focused: false,
      activeInputId: '',
      layoutShrink: 0,
    })).toBe(false)
  })

  test('shouldDismissKeyboardOnLinesDrag lets user scroll up into chat history without interrupting iOS momentum scroll', () => {
    // Normal upward scroll in a scrollable channel (finger moves down 120px inside linesBox): MUST NOT dismiss keyboard
    expect(shouldDismissKeyboardOnLinesDrag({
      dy: 120,
      dx: 8,
      startScrollTop: 480,
      pointerY: 300,
      linesBottom: 460,
    })).toBe(false)

    // Dragging down into the composer / keyboard edge (interactive downward dismiss): dismisses cleanly
    expect(shouldDismissKeyboardOnLinesDrag({
      dy: 60,
      dx: 6,
      startScrollTop: 480,
      pointerY: 454,
      linesBottom: 460,
    })).toBe(true)

    // Pulling down on a short chat already at top edge (startScrollTop <= 2): dismisses cleanly
    expect(shouldDismissKeyboardOnLinesDrag({
      dy: 84,
      dx: 5,
      startScrollTop: 0,
      pointerY: 260,
      linesBottom: 460,
    })).toBe(true)

    // Horizontal swipe-to-reply must never dismiss keyboard
    expect(shouldDismissKeyboardOnLinesDrag({
      dy: 30,
      dx: -90,
      startScrollTop: 0,
      pointerY: 458,
      linesBottom: 460,
    })).toBe(false)
  })

  test('native iOS SwiftUI keyboard docking & phone.css scroll-container invariants stay intact', () => {
    const root = join(import.meta.dir, '..', '..', '..', '..')
    const chatSwift = readFileSync(join(root, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/ChatView.swift'), 'utf8')
    expect(chatSwift).toContain('.safeAreaInset(edge: .bottom')
    expect(chatSwift).toContain('.scrollDismissesKeyboard(.interactively)')
    expect(chatSwift).not.toContain('WKWebView')
    expect(chatSwift).not.toContain('Capacitor')

    const phoneCss = readFileSync(join(root, 'clients/web/app/shell/phone.css'), 'utf8')
    // Portrait keyboard shrink (e.g. 440x430 or 375x367) must never trigger landscape voice-only rules that hide #say & .lines
    expect(phoneCss).toContain('@media (orientation: landscape) and (min-width: 500px) and (max-height: 500px) and (pointer: coarse)')
    // Chat message list must stay on overflow-x: hidden (never overflow-x: clip, which can stall WebKit scroll layers)
    expect(phoneCss).not.toMatch(/#talk \.lines[^}]*overflow-x:\s*clip/)
    // Bottom transition only runs when actually lifted (--kb-inset > 0)
    expect(phoneCss).toContain('html.sober #win.compact.kb-open.kb-lifted .col')
  })
})
