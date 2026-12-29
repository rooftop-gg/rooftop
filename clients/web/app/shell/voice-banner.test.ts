import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveDeletedReadRoom, resolveRoomBack } from './mobile-nav'

const root = join(import.meta.dir, '..', '..', '..', '..')
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8')

describe('emerald voice return banner cross-platform safe areas & L-frame invariants', () => {
  test('shell.css defines cross-OS safe-area vars and seats the 36px strip inside the L-frame', () => {
    const css = read('clients/web/app/shell/shell.css')
    expect(css).toContain('--safe-top: max(env(safe-area-inset-top, 0px), var(--safe-area-inset-top, 0px))')
    expect(css).toContain('--safe-bottom: max(env(safe-area-inset-bottom, 0px), var(--safe-area-inset-bottom, 0px))')
    expect(css).toContain('--safe-left: max(env(safe-area-inset-left, 0px), var(--safe-area-inset-left, 0px))')
    expect(css).toContain('--safe-right: max(env(safe-area-inset-right, 0px), var(--safe-area-inset-right, 0px))')
    expect(css).toContain('html.sober #win.extended.has-vbanner { --vb-h: 36px }')
    expect(css).toContain('html.sober #win.extended.has-rail:not(.login):not(.prefs):not([data-view=settings]) #voicebanner')
    expect(css).toContain('left: max(var(--rail-width), var(--safe-left)); right: var(--safe-right); border-radius: 10px 0 0 0')
    expect(css).toContain('html.sober #win.extended:is(.prefs, [data-view=settings]) .col')
    expect(css).toContain('top: calc(var(--shell-top) + var(--safe-top) + var(--vb-h))')
  })

  test('Android bottom navigation bar never overlaps messages or tabs (native edge-to-edge + navigationBarsPadding + phone.css --safe-bottom)', () => {
    const mainActivity = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/MainActivity.kt')
    const rooftopApp = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/RooftopApp.kt')
    const chatScreens = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt')
    expect(mainActivity).toContain('enableEdgeToEdge(')
    expect(rooftopApp).toContain('navigationBarsPadding()')
    expect(chatScreens).toContain('.windowInsetsPadding(WindowInsets.navigationBars.union(WindowInsets.ime))')

    const phoneCss = read('clients/web/app/shell/phone.css')
    // Zero bare env(safe-area-inset-bottom) in phone.css: every bottom bound must honor Capacitor's --safe-area-inset-bottom via --safe-bottom.
    expect(phoneCss).not.toContain('env(safe-area-inset-bottom')
    expect(phoneCss).toContain('height: calc(60px + var(--safe-bottom))')
    expect(phoneCss).toContain('bottom: calc(60px + var(--safe-bottom)) !important')
    // Composer drawer handles its own bottom safe-area padding inside composer.css; keep drawer-open .col at 0 to avoid double-counting.
    expect(phoneCss).toContain('html.sober #win.compact.drawer-open .col { bottom: 0 !important; padding-bottom: 0 !important }')
    expect(phoneCss).toContain('bottom: var(--kb-inset, 0px) !important')
    const composerCss = read('clients/web/app/chat/composer.css')
    expect(composerCss).toContain('padding: 14px 12px calc(14px + var(--safe-bottom')
  })

  test('phone.css clears iOS Dynamic Island, Android edge-to-edge status bar, and landscape cutouts on every view', () => {
    const css = read('clients/web/app/shell/phone.css')
    expect(css).toContain('height: calc(var(--shell-top) + var(--safe-top)) !important')
    expect(css).toContain('left: max(8px, var(--safe-left)); right: max(8px, var(--safe-right))')
    expect(css).toContain('html.sober #win.compact:not(.home-open):is(.dm, .inroom) #voicebanner')
    expect(css).toContain('html.sober #win.compact.inroom:not(.home-open) .bar')
    expect(css).toContain('height: calc(40px + var(--safe-top))')
    expect(css).toContain('padding: var(--safe-top) max(9px, var(--safe-right)) 0 max(9px, var(--safe-left))')
    // Portrait dm, portrait inroom, and landscape inroom .col must all sit strictly below --vb-h + --safe-top
    const matches = css.match(/top:\s*calc\(var\(--vb-h\)\s*\+\s*var\(--safe-top\)\)\s*!important/g) ?? []
    expect(matches.length).toBeGreaterThanOrEqual(3)
    expect(css).toContain('top: calc(var(--shell-top) + var(--vb-h) + var(--safe-top)) !important')
    // Duplicate mobile audio controls hide only when bottom .oneself is actually visible and Home/keyboard are closed
    expect(css).toContain('html.sober #win.compact:not(.home-open).inroom.chanread.invoice:not(.kb-open) #voicebanner :is(#vb-mic, #vb-head, #vb-leave)')
  })

  test('home and loot views respect --safe-top + --vb-h', () => {
    for (const file of ['clients/web/app/shell/home.css', 'clients/web/loot.css']) {
      const css = read(file)
      expect(css).toContain('calc(var(--shell-top) + var(--vb-h) + var(--safe-top, env(safe-area-inset-top, 0px)))')
    }
  })

  test('shell/index.ts never mislabels another server with net.info?.name and toggles controls via voiceDockShown()', () => {
    const ts = read('clients/web/app/shell/index.ts')
    expect(ts).toContain('const showControls = !voiceDockShown()')
    expect(ts).toContain('otherServer ? (voiceNet.info?.name || undefined) : (voiceNet.info?.name ?? net.info?.name ?? undefined)')
  })

  test('mobile #roomback returns to the active server list instead of Home, and deleted room never hijacks Home or DMs', () => {
    // Compact mobile in text channel (not in voice): back returns to server channel list, clears readRoom, never opens Home
    expect(resolveRoomBack({
      compact: true,
      inVoice: false,
      browseHall: false,
      readRoom: 'chan-1',
      reading: true,
      mobileMembersOpen: true,
      mobileServersOpen: false,
      tab: 'community',
      homeOpen: false,
    })).toEqual({
      browseHall: true,
      readRoom: null,
      reading: false,
      mobileMembersOpen: false,
      mobileServersOpen: true,
      closeHome: true,
      switchToCommunity: false,
    })

    // Compact mobile while in voice: back still returns to server list AND preserves readRoom context just like desktop
    const inVoiceBack = resolveRoomBack({
      compact: true,
      inVoice: true,
      browseHall: false,
      readRoom: 'chan-2',
      reading: true,
      mobileMembersOpen: false,
      mobileServersOpen: false,
      tab: 'community',
      homeOpen: false,
    })
    expect(inVoiceBack.readRoom).toBe('chan-2')
    expect(inVoiceBack.mobileServersOpen).toBe(true)
    expect(inVoiceBack.closeHome).toBe(true)

    // Non-compact fallback also stays on the server (matches "Back to server" label on every viewport)
    const wideBack = resolveRoomBack({
      compact: false,
      inVoice: false,
      browseHall: false,
      readRoom: 'chan-3',
      reading: true,
      mobileMembersOpen: false,
      mobileServersOpen: false,
      tab: 'community',
      homeOpen: false,
    })
    expect(wideBack.browseHall).toBe(true)
    expect(wideBack.readRoom).toBeNull()
    expect(wideBack.closeHome).toBe(true)

    // Deleting the currently viewed room on mobile returns to the server list (never Home)
    expect(resolveDeletedReadRoom({
      compact: true,
      tab: 'community',
      inDm: false,
      inPrefs: false,
      homeOpen: false,
      browseHall: false,
    })).toEqual({
      shouldNavigate: true,
      showToast: true,
      browseHall: true,
      clearReading: true,
      mobileMembersOpen: false,
      mobileServersOpen: true,
      closeHome: true,
    })

    // Deleting a background room while user is on Home, in a DM, or in Settings NEVER hijacks their screen;
    // while in a DM, `clearReading` stays false so the open DM pane never collapses on the next repaint.
    const dmRes = resolveDeletedReadRoom({ compact: true, tab: 'friends', inDm: true, inPrefs: false, homeOpen: false, browseHall: false })
    expect(dmRes.shouldNavigate).toBe(false)
    expect(dmRes.browseHall).toBe(true)
    expect(dmRes.clearReading).toBe(false)

    for (const bg of [
      { compact: true, tab: 'community', inDm: false, inPrefs: false, homeOpen: true, browseHall: true },
      { compact: true, tab: 'community', inDm: false, inPrefs: true, homeOpen: false, browseHall: false },
    ]) {
      const res = resolveDeletedReadRoom(bg)
      expect(res.shouldNavigate).toBe(false)
      expect(res.browseHall).toBe(true)
      expect(res.clearReading).toBe(true)
    }

    const start = read('clients/web/app/start.ts')
    expect(start).toContain("iconButton($('#roomback'), 'arrow-left', tr('Retour au serveur', 'Back to server'), tr('Serveur', 'Server'))")
  })
})
