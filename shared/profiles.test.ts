import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BANNER_COLORS, contrast, hueColor } from './banners'
import {
  CHAT_COLOR_MODES,
  CHAT_FONTS,
  CHAT_FRAME_GLYPHS,
  CHAT_FRAMES,
  DARK_SURFACE_REF,
  LIGHT_SURFACE_REF,
  PROFILE_BG_PRESETS,
  STYLE_PRESETS,
  TEXT_MIN_CONTRAST,
  adaptBgSurface,
  chatTextSurfaces,
  defaultSecondaryColor,
  readableOn,
  adaptTextColor,
  cleanChatStyle,
  cleanMessagePersona,
  cleanStyleColors,
  cleanStyleSign,
  colorizeRun,
  effectiveStyleView,
  hasExpressiveStyle,
  hasSavedStyle,
  mirrorStyleSign,
  parseRpSegments,
  personaFromProfile,
  resolveStyleForView,
  resolveStylePalette,
} from './profiles'

describe('User profile & expressive writing engine', () => {
  test('WCAG adaptive text contrast stays >= 4.5:1 across all 24 swatches, rainbow hues, and extreme colors on dark and light', () => {
    const samples = [
      ...BANNER_COLORS.map((c) => c.hex),
      '#000000', '#FFFFFF', '#FFFF00', '#00FFFF', '#0000FF', '#220033', '#FFF5CC',
    ]
    for (let i = 0; i <= 36; i++) samples.push(hueColor(i / 36))
    for (const hex of samples) {
      const dark = adaptTextColor(hex, false)
      const light = adaptTextColor(hex, true)
      expect(contrast(dark, DARK_SURFACE_REF)).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
      expect(contrast(light, LIGHT_SURFACE_REF)).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
    }
  })

  test('background surfaces produce readable pill text on both Obsidian and Paper', () => {
    for (const preset of PROFILE_BG_PRESETS) {
      const dark = adaptBgSurface(preset.hex, false)
      const light = adaptBgSurface(preset.hex, true)
      expect(contrast(dark.pillText, dark.pillBg)).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
      expect(contrast(light.pillText, light.pillBg)).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
    }
  })

  test('colorizeRun alternates letters and words cleanly while skipping whitespace', () => {
    const chars = colorizeRun('A B C', 'alt_char', '#F472B6', '#FBBF24', false)
    const nonSpace = chars.filter((r) => r.text.trim())
    expect(nonSpace).toHaveLength(3)
    expect(nonSpace[0]!.color).toBe(nonSpace[2]!.color)
    expect(nonSpace[0]!.color).not.toBe(nonSpace[1]!.color)

    const words = colorizeRun('one two three', 'alt_word', '#38BDF8', '#A78BFA', false)
    const nonSpaceWords = words.filter((r) => r.text.trim())
    expect(nonSpaceWords.map((w) => w.text)).toEqual(['one', 'two', 'three'])
    expect(nonSpaceWords[0]!.color).toBe(nonSpaceWords[2]!.color)
    expect(nonSpaceWords[0]!.color).not.toBe(nonSpaceWords[1]!.color)

    const grad = colorizeRun('Hello', 'gradient', '#F472B6', '#38BDF8', false)
    expect(grad).toHaveLength(5)
    expect(grad[0]!.color).not.toBe(grad[4]!.color)
  })

  test('parseRpSegments isolates *action* and (( ooc )) cleanly without touching unmatched text', () => {
    const segs = parseRpSegments('*draws blade* Hold! (( brb 2m )) *unmatched')
    expect(segs).toEqual([
      { kind: 'action', text: '*draws blade*' },
      { kind: 'normal', text: ' Hold! ' },
      { kind: 'ooc', text: '(( brb 2m ))' },
      { kind: 'normal', text: ' *unmatched' },
    ])
  })

  test('cleanChatStyle & cleanMessagePersona strip invalid values and clamp enums', () => {
    expect(CHAT_FONTS).toHaveLength(5)
    expect(CHAT_COLOR_MODES).toHaveLength(6)
    expect(CHAT_FRAMES).toHaveLength(7)
    expect(cleanChatStyle({ font: 'modern', mode: 'plain', frame: 'none' })).toBeUndefined()
    expect(cleanChatStyle({ font: 'chronicle', mode: 'alt_char', color2: '#ffaa00', underline: true, frame: 'stars' })).toEqual({
      font: 'chronicle',
      mode: 'alt_char',
      color2: '#FFAA00',
      underline: true,
      frame: 'stars',
    })
    const persona = cleanMessagePersona({ name: 'Kael', avatar: 'preset:17', color: '#e8c15a', bg: 'bad' }, 'Ayk')
    expect(persona).toEqual({ name: 'Kael', handle: 'Ayk', avatar: 'preset:17', color: '#E8C15A' })
    // An old persona with a message background (a removed setting) still reads, without it.
    expect(cleanMessagePersona({ name: 'Kael', bg: '#1B160D' })).toEqual({ name: 'Kael' })
  })

  test('v2 writing style supports decoupled 1-3 colors, safe 1-char signs, mirror, and non-destructive pause', () => {
    // 1-char non-emoji sign sanitization (strips controls, bidi, @, #, emojis, zalgo)
    expect(cleanStyleSign('✦')).toBe('✦')
    expect(cleanStyleSign('✦✧★')).toBe('✦')
    expect(cleanStyleSign('  «  ')).toBe('«')
    expect(cleanStyleSign('@admin')).toBe('a')
    expect(cleanStyleSign('#gen')).toBe('g')
    expect(cleanStyleSign('\u202E✦')).toBe('✦')
    expect(cleanStyleSign('🔥⚡')).toBeUndefined()
    expect(cleanStyleSign('   \n\t  ')).toBeUndefined()
    expect(cleanStyleSign('a\u0300\u0301\u0302')).toBeUndefined() // >2 combining marks (zalgo)
    expect(mirrorStyleSign('«')).toBe('»')
    expect(mirrorStyleSign('[')).toBe(']')
    expect(mirrorStyleSign('✦')).toBe('✦')

    // Decoupled 1..3 colors capped at 3
    expect(cleanStyleColors(['#34e58c', 'bad', '#38bdf8', '#9e92ff', '#ffffff'])).toEqual(['#34E58C', '#38BDF8', '#9E92FF'])

    // Decoupled palette leaves author/banner color untouched
    const v2 = cleanChatStyle({
      mode: 'gradient',
      colors: ['#34e58c', '#38bdf8', '#9e92ff'],
      prefix: '✦',
      suffix: '✦',
      signColor: 2,
      bold: true,
    })
    expect(v2).toEqual({
      mode: 'gradient',
      colors: ['#34E58C', '#38BDF8', '#9E92FF'],
      prefix: '✦',
      suffix: '✦',
      signColor: 2,
      bold: true,
    })
    const resolved = resolveStyleForView(v2, '#C72844', 'full', false)
    expect(resolved.expressive).toBe(true)
    expect(resolved.authorColor).toBe('#DC5069') // banner color preserved!
    expect(resolved.primary).toBe('#34E58C')     // writing color decoupled!
    expect(resolved.frameOpen).toBe('✦ ')
    expect(resolved.frameClose).toBe(' ✦')
    expect(resolved.frameColor).toBe('#9E92FF')  // signColor slot 2

    // 3-color word cycling & 3-stop gradient
    const pal = resolveStylePalette(v2, '#C72844')
    expect(pal).toEqual(['#34E58C', '#38BDF8', '#9E92FF'])
    const words3 = colorizeRun('un deux trois quatre', 'alt_word', '#34E58C', '#38BDF8', false, [], pal)
    const nonSpace3 = words3.filter((r) => r.text.trim())
    expect(nonSpace3.map((r) => r.color)).toEqual(['#34E58C', '#38BDF8', '#9E92FF', '#34E58C'])

    // Non-destructive pause keeps saved style intact while suppressing outgoing/rendered styling
    const paused = cleanChatStyle({ ...v2, paused: true })
    expect(paused?.paused).toBe(true)
    expect(paused?.prefix).toBe('✦')
    expect(paused?.colors).toEqual(['#34E58C', '#38BDF8', '#9E92FF'])
    expect(hasSavedStyle(paused)).toBe(true)
    expect(hasExpressiveStyle(paused)).toBe(false)
    expect(resolveStyleForView(paused, '#C72844', 'full', false).expressive).toBe(false)
    const frozen = personaFromProfile({ id: 'default', name: 'Ayk', color: '#C72844', style: paused }, 'Ayk')
    expect(frozen.style).toBeUndefined()
  })

  test('effectiveStyleView always picks the stricter of reader vs channel policy', () => {
    expect(effectiveStyleView('full', 'full')).toBe('full')
    expect(effectiveStyleView('subtle', 'full')).toBe('subtle')
    expect(effectiveStyleView('full', 'sober')).toBe('sober')
    expect(effectiveStyleView('sober', 'subtle')).toBe('sober')
  })

  test('shared/profiles.ts stays in 1:1 parity with clients/desktop/crates/rooftop-core/src/profiles.rs', () => {
    const rust = readFileSync(join(import.meta.dir, '..', 'clients/desktop', 'crates', 'rooftop-core', 'src', 'profiles.rs'), 'utf8')
    for (const preset of PROFILE_BG_PRESETS) {
      const code = `0x${preset.hex.slice(1).toUpperCase()}`
      expect(rust).toContain(code)
    }
    for (const font of CHAT_FONTS) expect(rust).toContain(`"${font}"`)
    for (const mode of CHAT_COLOR_MODES) expect(rust).toContain(`"${mode}"`)
    for (const frame of CHAT_FRAMES) expect(rust).toContain(`"${frame}"`)
    for (const [key, [pre, suf]] of Object.entries(CHAT_FRAME_GLYPHS)) {
      if (key === 'none') continue
      expect(rust).toContain(`("${pre}", "${suf}")`)
    }
    for (const sp of STYLE_PRESETS) {
      expect(rust).toContain(`id: "${sp.id}"`)
      if (sp.style) expect(cleanChatStyle(sp.style)).toBeDefined()
    }
  })
})

// Astra (fix/cadres-messages): a colour made readable on one surface failed on another (room tint,
// DM bubble, mention veil, hover). Each palette of the page, read from its CSS.
const PALETTES = (() => {
  const src = (file: string) => readFileSync(join(import.meta.dir, '..', 'clients/web', file), 'utf8')
  const css = [...src('index.html').matchAll(/<link rel="stylesheet" href="\.\/([^"]+\.css)">/g)].map(([, file = '']) => src(file)).join('\n')
  const block = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    const body = css.slice(at, css.indexOf('}', at))
    const v = (name: string) => new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(body)?.[1]?.toUpperCase() ?? ''
    return { s0: v('s0'), s1: v('s1'), s2: v('s2'), accent: v('accent') }
  }
  const dark = block('html.sober, html.sober[data-theme=light] #win.login, html.sober[data-palette] #win.login')
  return [
    { name: 'obsidian', ...dark, isLight: false },
    ...['onyx', 'sumi', 'ruri', 'hinoki'].map((p) => ({ name: p, ...block(`html.sober[data-theme=dark][data-palette=${p}]`), isLight: false })),
    { name: 'paper', ...block('html.sober[data-theme=light]'), isLight: true },
  ]
})()

describe('chat text readable on every surface', () => {
  test('every preset colour, in every palette and room tint, keeps 4.5:1 on every surface', () => {
    const colours = new Set<string>([BANNER_COLORS[0]!.hex])
    for (const sp of STYLE_PRESETS) {
      if (sp.color) colours.add(sp.color).add(defaultSecondaryColor(sp.color))
      if (sp.style?.color2) colours.add(sp.style.color2)
    }
    expect(PALETTES.every((p) => p.s0 && p.s1 && p.s2 && p.accent)).toBe(true)
    for (const theme of PALETTES) {
      for (const tint of [undefined, ...PROFILE_BG_PRESETS.map((b) => adaptBgSurface(b.hex, theme.isLight).bg)]) {
        const surfaces = chatTextSurfaces(theme, tint)
        for (const c of colours) {
          const shown = readableOn(c, theme.isLight, surfaces)
          for (const bg of surfaces) {
            expect(contrast(shown, bg), `${theme.name} ${tint ?? '-'} ${c} on ${bg}`).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
          }
        }
      }
    }
  })

  test('a new room tint changes the colour of the words already there', () => {
    const onyx = PALETTES.find((p) => p.name === 'onyx')!
    const plain = chatTextSurfaces(onyx)
    const forest = chatTextSurfaces(onyx, adaptBgSurface('#102019', false).bg)
    const before = readableOn('#F7419B', false, plain)
    const after = readableOn('#F7419B', false, forest)
    expect(after).not.toBe(before)
    for (const bg of forest) expect(contrast(after, bg)).toBeGreaterThanOrEqual(TEXT_MIN_CONTRAST)
    expect(readableOn('#F7419B', false, plain)).toBe(before)
  })
})
