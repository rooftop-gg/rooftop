import { describe, expect, test } from 'bun:test'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  AMBIANCE_ACCENTS,
  AMBIANCE_CUSTOM_MAX_BYTES,
  AMBIANCE_DEFAULT_INTENSITY,
  AMBIANCE_PRESETS,
  computeAmbianceCurve,
  DEFAULT_AMBIANCE,
  fitCustomDimensions,
  measureMessageZoneLuminance,
  normalizeAmbiance,
  resolveTintRgb,
} from './ambiances'

const ROOT = join(import.meta.dir, '..')

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace('#', ''), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function relLuma(hex: string): number {
  const [rc, gc, bc] = hexToRgb(hex)
  const lin = (v: number): number => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(rc) + 0.7152 * lin(gc) + 0.0722 * lin(bc)
}

function contrastRatio(a: string, b: string): number {
  const l1 = relLuma(a)
  const l2 = relLuma(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function hueDegrees(hex: string): number {
  const [rc, gc, bc] = hexToRgb(hex)
  const r = rc / 255
  const g = gc / 255
  const b = bc / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h *= 60
  return h < 0 ? h + 360 : h
}

function hueDist(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

describe('shared/ambiances', () => {
  test('all 4 built-in preset WebP assets exist and stay lightweight (< 250 KB each)', () => {
    expect(AMBIANCE_PRESETS.map((p) => p.id)).toEqual(['nuit', 'crepuscule', 'pluie', 'matin'])
    for (const preset of AMBIANCE_PRESETS) {
      const fullPath = join(ROOT, 'clients/web', 'public', preset.asset)
      expect(existsSync(fullPath)).toBe(true)
      const size = statSync(fullPath).size
      expect(size).toBeGreaterThan(5_000)
      expect(size).toBeLessThan(250_000)
    }
    // Includes at least one light-mode ambiance (Matin -> Paper)
    expect(AMBIANCE_PRESETS.some((p) => p.mode === 'light' && p.palette === 'paper')).toBe(true)
  })

  test('curated accents satisfy WCAG AA button ink contrast (>= 4.5:1) and avoid voice-green / danger-red hues', () => {
    const voiceGreenHue = hueDegrees('#34E58C') // ~150 deg
    const dangerRedHue = hueDegrees('#D63042') // ~353 deg
    for (const entry of AMBIANCE_ACCENTS) {
      for (const variant of [entry.dark, entry.light]) {
        expect(contrastRatio(variant.accent, variant.ink)).toBeGreaterThanOrEqual(4.5)
        expect(contrastRatio(variant.hover, variant.ink)).toBeGreaterThanOrEqual(4.5)
        const h = hueDegrees(variant.accent)
        expect(hueDist(h, voiceGreenHue)).toBeGreaterThanOrEqual(25)
        expect(hueDist(h, dangerRedHue)).toBeGreaterThanOrEqual(20)
      }
    }
  })

  test('normalizeAmbiance safely clamps invalid values and strips customLuma for non-custom kinds', () => {
    expect(normalizeAmbiance(null)).toEqual(DEFAULT_AMBIANCE)
    expect(normalizeAmbiance({ kind: 'unknown', intensity: 999, accent: 'nope', customLuma: 0.9 })).toEqual({
      kind: 'none',
      intensity: 100,
      accent: null,
      customLuma: null,
    })
    expect(normalizeAmbiance({ kind: 'NUIT', intensity: -15, accent: 'AMBER', customLuma: 0.4 })).toEqual({
      kind: 'nuit',
      intensity: 0,
      accent: 'amber',
      customLuma: null,
    })
    expect(normalizeAmbiance({ kind: 'custom', intensity: NaN, accent: 'cobalt', customLuma: 1.5 })).toEqual({
      kind: 'custom',
      intensity: AMBIANCE_DEFAULT_INTENSITY,
      accent: 'cobalt',
      customLuma: 1,
    })
  })

  test('computeAmbianceCurve maintains WCAG readability floor on bright custom images in dark mode and dark images in light mode', () => {
    const darkDefault = computeAmbianceCurve(65, false, null)
    const darkOnWhite = computeAmbianceCurve(100, false, 1.0)
    expect(darkOnWhite.botVeil).toBeGreaterThanOrEqual(0.88)
    expect(darkOnWhite.botVeil).toBeGreaterThan(darkDefault.botVeil)

    const lightOnBlack = computeAmbianceCurve(100, true, 0.0)
    expect(lightOnBlack.botVeil).toBeGreaterThanOrEqual(0.90)
    expect(lightOnBlack.panelAlpha).toBeGreaterThanOrEqual(0.84)

    // Intensity 0 is subtler and blurrier than Intensity 100; default 65 provides photographic bokeh + left reading scrim
    const low = computeAmbianceCurve(0, false, null)
    const high = computeAmbianceCurve(100, false, null)
    expect(low.topVeil).toBeGreaterThan(high.topVeil)
    expect(low.panelAlpha).toBeGreaterThan(high.panelAlpha)
    expect(low.blurPx).toBeGreaterThan(darkDefault.blurPx)
    expect(darkDefault.blurPx).toBeGreaterThan(high.blurPx)
    expect(darkDefault.blurPx).toBe(7.5)
    expect(darkDefault.leftVeil).toBeGreaterThanOrEqual(0.45)
    expect(high.blurPx).toBeGreaterThanOrEqual(3.0)
  })

  test('measureMessageZoneLuminance only samples the lower 45% message area', () => {
    // Top half bright white, bottom half pure black -> luminance must be ~0
    const w = 10
    const h = 10
    const buf = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) {
      const val = y < 5 ? 255 : 0
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        buf[i] = val
        buf[i + 1] = val
        buf[i + 2] = val
        buf[i + 3] = 255
      }
    }
    expect(measureMessageZoneLuminance(buf, w, h)).toBe(0)

    // All white -> 1
    buf.fill(255)
    expect(measureMessageZoneLuminance(buf, w, h)).toBe(1)
  })

  test('custom wallpaper dimensions and byte cap are strictly bounded', () => {
    expect(AMBIANCE_CUSTOM_MAX_BYTES).toBe(2 * 1024 * 1024)
    expect(fitCustomDimensions(3840, 2160)).toEqual({ width: 1920, height: 1080 })
    expect(fitCustomDimensions(1280, 720)).toEqual({ width: 1280, height: 720 })
    expect(fitCustomDimensions(1000, 3000)).toEqual({ width: 360, height: 1080 })
    expect(resolveTintRgb('matin', 'paper')).toEqual([245, 242, 235])
    expect(resolveTintRgb('matin', 'obsidian')).toEqual([11, 10, 20])
    expect(resolveTintRgb('nuit', 'paper')).toEqual([245, 242, 235])
    expect(resolveTintRgb('custom', 'ruri')).toEqual([9, 15, 30])
  })
})
