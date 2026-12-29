import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BANNER_COLORS, BANNER_DEFAULT, contrast } from './banners'
import { format, markup, wordBlockEnds } from './format'
import {
  CHAT_COLOR_MODES,
  CHAT_FONTS,
  CHAT_FRAME_GLYPHS,
  CHAT_FRAMES,
  CHAT_STYLE_VIEWS,
  DARK_SURFACE_REF,
  LIGHT_SURFACE_REF,
  STYLE_PRESETS,
  TEXT_MIN_CONTRAST,
  adaptBgSurface,
  adaptTextColor,
  cleanChatStyle,
  colorizeRun,
  defaultSecondaryColor,
  effectiveStyleView,
  parseRpSegments,
  resolveStyleForView,
  type ChatColorMode,
  type ChatStyle,
  type ChatStyleView,
} from './profiles'

const ROOT = resolve(import.meta.dir, '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')
const contract = JSON.parse(read('shared/text-style-contract.json'))
const formatCases = JSON.parse(read('shared/format.cases.json')) as [string, string][]

describe('Canonical cross-platform text formatting & chat style contract (4 platforms)', () => {
  test('shared/text-style-contract.json matches TypeScript source of truth & every golden vector', () => {
    expect(contract.version).toBe(1)
    expect(contract.markdown.forbidMaskedLinks).toBe(true)
    expect(contract.markdown.alwaysParseWithStyle).toBe(true)
    expect(formatCases.length).toBeGreaterThanOrEqual(30)

    expect(contract.contrast.darkSurfaceRef).toBe(DARK_SURFACE_REF)
    expect(contract.contrast.lightSurfaceRef).toBe(LIGHT_SURFACE_REF)
    expect(contract.contrast.minContrast).toBe(TEXT_MIN_CONTRAST)
    expect(contract.contrast.bannerDefault).toBe(BANNER_DEFAULT)

    expect(contract.fonts.map((f: { id: string }) => f.id)).toEqual([...CHAT_FONTS])
    for (const f of contract.fonts) expect(f.uppercase).toBe(false)
    expect(contract.colorModes.map((m: { id: string }) => m.id)).toEqual([...CHAT_COLOR_MODES])
    expect(contract.frames.map((fr: { id: string }) => fr.id)).toEqual([...CHAT_FRAMES])
    for (const fr of contract.frames) {
      const [open, close] = CHAT_FRAME_GLYPHS[fr.id as keyof typeof CHAT_FRAME_GLYPHS]
      expect(fr.open).toBe(open)
      expect(fr.close).toBe(close)
    }
    expect(contract.styleViews.map((v: { id: string }) => v.id)).toEqual([...CHAT_STYLE_VIEWS])
    expect(contract.quickColors).toEqual(BANNER_COLORS.slice(0, 12).map((c) => c.hex))
    expect(contract.presets.map((p: { id: string }) => p.id)).toEqual(STYLE_PRESETS.map((p) => p.id))

    for (const [text, want] of formatCases) {
      expect(markup(format(text))).toBe(want)
    }
    expect(wordBlockEnds(format('avant\n```js\nconst a = 1\n```\naprès'))).toEqual([0, 2])
    expect(wordBlockEnds(format('```js\nconst a = 1\n```'))).toEqual([null, null])

    const g = contract.golden
    for (const c of g.effectiveStyleView) {
      expect(effectiveStyleView(c.reader as ChatStyleView, c.channelPolicy as ChatStyleView)).toBe(c.expected)
    }
    for (const c of g.adaptTextColor) {
      const d = adaptTextColor(c.hex, false)
      const l = adaptTextColor(c.hex, true)
      expect(d).toBe(c.dark)
      expect(l).toBe(c.light)
      expect(contrast(d, DARK_SURFACE_REF)).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
      expect(contrast(l, LIGHT_SURFACE_REF)).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
    }
    for (const c of g.adaptBgSurface) {
      expect(adaptBgSurface(c.hex, false)).toEqual(c.dark)
      expect(adaptBgSurface(c.hex, true)).toEqual(c.light)
    }
    for (const c of g.defaultSecondaryColor) {
      expect(defaultSecondaryColor(c.hex)).toBe(c.expected)
    }
    for (const c of g.colorizeRun) {
      expect(colorizeRun(c.text, c.mode as ChatColorMode, c.primary, c.secondary, c.isLight)).toEqual(c.expected)
    }
    for (const c of g.parseRpSegments) {
      expect(parseRpSegments(c.text)).toEqual(c.expected)
    }
    for (const c of g.resolveStyleForView) {
      expect(resolveStyleForView(c.style as ChatStyle | null, c.primary, c.view as ChatStyleView, c.isLight)).toEqual(c.expected)
    }
    expect(cleanChatStyle({ font: 'modern', mode: 'plain', frame: 'none' })).toBeUndefined()
  })

  test('Desktop Rust, Android Kotlin, and iOS Swift stay locked to every contract token and test fixture', () => {
    const rustProfiles = read('clients/desktop/crates/rooftop-core/src/profiles.rs')
    const rustFormatTests = read('clients/desktop/crates/rooftop-core/src/format/tests.rs')
    const ktStyle = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/core/text/RooftopChatStyle.kt')
    const ktMarkdown = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/core/text/RooftopMarkdown.kt')
    const ktTest = read('clients/android/app/src/test/java/gg/rooftop/Rooftop/TextStyleContractTest.kt')
    const swiftStyle = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/RooftopChatStyle.swift')
    const swiftMarkdown = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/RooftopMarkdown.swift')
    const swiftTest = read('clients/ios/App/RooftopApp/Tests/RooftopAppTests/TextStyleContractTests.swift')

    for (const [label, src] of [
      ['Rust profiles.rs', rustProfiles],
      ['Android RooftopChatStyle.kt', ktStyle],
      ['iOS RooftopChatStyle.swift', swiftStyle],
    ] as const) {
      for (const f of contract.fonts) expect(src, `${label} missing font ${f.id}`).toContain(`"${f.id}"`)
      for (const m of contract.colorModes) expect(src, `${label} missing mode ${m.id}`).toContain(`"${m.id}"`)
      for (const fr of contract.frames) {
        expect(src, `${label} missing frame ${fr.id}`).toContain(`"${fr.id}"`)
        if (fr.open) expect(src, `${label} missing frame open ${fr.id}`).toContain(`"${fr.open}"`)
        if (fr.close) expect(src, `${label} missing frame close ${fr.id}`).toContain(`"${fr.close}"`)
      }
      for (const pr of contract.presets) {
        expect(src, `${label} missing preset ${pr.id}`).toContain(`"${pr.id}"`)
        if (pr.rewardGame) expect(src, `${label} missing reward ${pr.rewardGame}`).toContain(`"${pr.rewardGame}"`)
      }
      for (const v of contract.styleViews) expect(src, `${label} missing view ${v.id}`).toContain(`"${v.id}"`)
    }

    // All 4 test suites must execute BOTH shared/format.cases.json AND shared/text-style-contract.json
    expect(rustFormatTests).toContain('format.cases.json')
    expect(rustProfiles).toContain('text-style-contract.json')
    expect(ktTest).toContain('format.cases.json')
    expect(ktTest).toContain('text-style-contract.json')
    expect(swiftTest).toContain('format.cases.json')
    expect(swiftTest).toContain('text-style-contract.json')

    // All 4 Markdown parsers expose canonical markup/format/wordBlockEnds/highlightCode
    for (const src of [ktMarkdown, swiftMarkdown]) {
      expect(src).toContain('format(')
      expect(src).toContain('markup(')
      expect(src).toContain('wordBlockEnds(')
      expect(src).toContain('highlightCode(')
    }
  })

  test('anti-divergence regressions stay blocked across Web, Desktop, Android, and iOS UIs', () => {
    // Web: never skip Markdown when persona.style is active; never uppercase Impact; subtle matches contract via resolveStyleForView
    const webMsgText = read('clients/web/app/chat/message-text.ts')
    expect(webMsgText).toContain('renderMessageBody(')
    expect(webMsgText).not.toContain('!(styleView === \'full\' && hasExpressiveStyle(persona?.style))')
    const webChatStyle = read('clients/web/chatstyle-ui.ts')
    expect(webChatStyle).toContain('resolveStyleForView(')
    const webProfileCss = read('clients/web/app/settings/profile.css')
    const impactLine = webProfileCss.split('\n').find((l) => l.includes('.cs-font-impact')) ?? ''
    expect(impactLine).not.toContain('text-transform: uppercase')

    // Desktop: preview uses canonical Markdown + resolve_style_for_view; highlights use resolve_style_for_view
    const rustPreview = read('clients/desktop/src/ui/settings/styled_preview.rs')
    expect(rustPreview).toContain('resolve_style_for_view')
    expect(rustPreview).toContain('has_format')
    const rustHighlights = read('clients/desktop/src/ui/room/highlights.rs')
    expect(rustHighlights).toContain('resolve_style_for_view')

    // Android: canonical base component & mobile-first sheet wired, no raw msg.text fallback bypassing formatting
    const androidChat = read('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ChatScreens.kt')
    expect(androidChat).toContain('RooftopMessageText(')
    expect(androidChat).toContain('ChatStyleSheet(')
    expect(androidChat).not.toMatch(/\bText\(\s*text\s*=\s*msg\.text\b/)
    expect(existsSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/components/RooftopMessageText.kt'))).toBe(true)
    expect(existsSync(join(ROOT, 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/components/ChatStyleSheet.kt'))).toBe(true)

    // iOS: canonical base view & mobile-first sheet wired, Apple CommonMark AttributedString(markdown:) banned
    const iosChat = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Chat/ChatView.swift')
    expect(iosChat).toContain('RooftopMessageTextView(')
    expect(iosChat).toContain('ChatStyleSheetView(')
    expect(iosChat).not.toContain('AttributedString(markdown:')
    const iosHome = read('clients/ios/App/RooftopApp/Sources/RooftopApp/Core/HomeSocket.swift')
    expect(iosHome).toContain('case "profiles":')
    expect(existsSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Common/RooftopMessageTextView.swift'))).toBe(true)
    expect(existsSync(join(ROOT, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Views/Common/ChatStyleSheetView.swift'))).toBe(true)
  })
})
