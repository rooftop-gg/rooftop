import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { BANNER_COLORS, BANNER_DEFAULT, BANNER_MIN_CONTRAST, OLD_BANNERS, bannerColor, bannerGradient, hueColor, huePlace } from './banners'

describe('profile card colours', () => {
  test('24 different codes, the 12 colours of before among them', () => {
    const codes = BANNER_COLORS.map((c) => c.hex)
    expect(codes).toHaveLength(24)
    expect(new Set(codes).size).toBe(24)
    for (const code of Object.values(OLD_BANNERS)) expect(codes).toContain(code as never)
    expect(codes).toContain(BANNER_DEFAULT as never)
  })

  test('the native app has exactly the same 24 codes, in the same order', () => {
    const rust = readFileSync(new URL('../clients/desktop/crates/rooftop-core/src/theme.rs', import.meta.url), 'utf8')
    const block = rust.match(/pub const COLORS: \[u32; 24\] = \[([\s\S]*?)\];/)
    expect(block).not.toBeNull()
    const native = [...block![1]!.matchAll(/0x([0-9A-Fa-f]{6})/g)].map((m) => `#${m[1]!.toUpperCase()}`)
    expect(native).toEqual(BANNER_COLORS.map((c) => c.hex))
  })

  test('white text keeps at least 4.5:1 on the bottom of every swatch and anywhere on the bar', () => {
    for (const { hex } of BANNER_COLORS) expect(bannerGradient(hex).ratio).toBeGreaterThanOrEqual(BANNER_MIN_CONTRAST)
    for (let x = 0; x <= 1; x += 1 / 360) expect(bannerGradient(hueColor(x)).ratio).toBeGreaterThanOrEqual(BANNER_MIN_CONTRAST)
    // The far ends of what a code can hold, should one ever be kept.
    for (const hex of ['#FFFFFF', '#000000', '#FFFF00', '#00FFFF', '#FFE4F0']) expect(bannerGradient(hex).ratio).toBeGreaterThanOrEqual(BANNER_MIN_CONTRAST)
  })

  test('the same gradient as the native app for the default colour', () => {
    // Also asserted in clients/desktop/crates/rooftop-core/src/theme.rs (banner_gradient_matches_web).
    expect(bannerGradient('#5643F0')).toMatchObject({ top: '#8678F7', mid: '#5643F0', bottom: '#211B50', tick: '#FFFFFF' })
  })

  test('old saved names come back as their code', () => {
    expect(bannerColor('violet')).toBe('#5643F0')
    expect(bannerColor('ruby')).toBe('#C72844')
    expect(bannerColor('obsidian')).toBe('#24242E')
    expect(bannerColor('gold')).toBe('#C9A227')
    expect(bannerColor('#1f6b4a')).toBe('#1F6B4A')
    expect(bannerColor(null)).toBe(BANNER_DEFAULT)
    expect(bannerColor('nope')).toBe(BANNER_DEFAULT)
    expect(bannerColor('#12345')).toBe(BANNER_DEFAULT)
    expect(bannerColor('constructor')).toBe(BANNER_DEFAULT)
  })

  test('the bar goes round the hues', () => {
    expect(hueColor(0)).toBe('#D62929')
    expect(Math.abs(huePlace(hueColor(0.5)) - 0.5)).toBeLessThan(0.01)
  })
})
