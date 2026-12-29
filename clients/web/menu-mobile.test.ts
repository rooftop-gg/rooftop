import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { shouldStartSheetDrag } from './menu-gestures'

const root = join(import.meta.dir, '..', '..')

describe('mobile bottom-sheet reply & Android long-press safeguards', () => {
  test('shouldStartSheetDrag ignores normal thumb tap jitter so Reply clicks never get eaten on Android', () => {
    // Normal finger jitter during a tap (6-14px): MUST NOT hijack touchmove with preventDefault()
    expect(shouldStartSheetDrag(0, 0)).toBe(false)
    expect(shouldStartSheetDrag(7, 1)).toBe(false)
    expect(shouldStartSheetDrag(14, 2)).toBe(false)
    // Horizontal drift > vertical: not a sheet dismiss drag
    expect(shouldStartSheetDrag(18, 22)).toBe(false)
    expect(shouldStartSheetDrag(-20, 0)).toBe(false)
    // Clear intentional downward swipe past 14px: starts sheet drag
    expect(shouldStartSheetDrag(18, 3)).toBe(true)
    expect(shouldStartSheetDrag(40, -10)).toBe(true)
  })

  test('phone.css disables native text selection & OS callout on chat messages while preserving inline inputs', () => {
    const phoneCss = readFileSync(join(root, 'clients/web/app/shell/phone.css'), 'utf8')
    expect(phoneCss).toContain('html.phone .lines *:not(input):not(textarea):not([contenteditable="true"])')
    expect(phoneCss).toContain('user-select: none !important;')
    expect(phoneCss).toContain('-webkit-user-select: none !important;')
    expect(phoneCss).toContain('-webkit-touch-callout: none !important;')
  })

  test('room-menus.ts & menu.ts clear stray OS text selections and suppress double contextmenu on touch long-press', () => {
    const roomMenus = readFileSync(join(root, 'clients/web/app/spaces/room-menus.ts'), 'utf8')
    expect(roomMenus).toContain("const onMessage = Boolean(target.closest('.lines p[data-message]'))")
    expect(roomMenus).toContain('if (thumb && onMessage)')
    expect(roomMenus).toContain('getSelection()?.removeAllRanges()')

    const menuTs = readFileSync(join(root, 'clients/web/menu.ts'), 'utf8')
    expect(menuTs).toContain('suppressContextMenuUntil')
    expect(menuTs).toContain("root.addEventListener('contextmenu', onContextMenuCapture, true)")
    expect(menuTs).toContain('shouldStartSheetDrag(dy, dx)')
  })
})
