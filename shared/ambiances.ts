/**
 * Cross-platform contract for Rooftop Ambiances (Web, Mobile, and Native Desktop GPUI).
 *
 * One ambiance binds a built-in rooftop scene (or user image) together with a base palette,
 * a curated status-safe accent, and a single calibrated Intensity curve (`0..=100`) that keeps
 * chat messages legible (WCAG AA+) even on bright or dark custom uploads.
 */
export type AmbiancePresetId = 'nuit' | 'crepuscule' | 'pluie' | 'matin'
export type AmbianceKind = 'none' | AmbiancePresetId | 'custom'
export type AmbiancePaletteId = 'obsidian' | 'onyx' | 'sumi' | 'ruri' | 'hinoki' | 'paper'
export type AmbianceAccentId = 'violet' | 'amethyst' | 'cobalt' | 'sky' | 'amber' | 'rose' | 'slate'

export interface AmbiancePreset {
  readonly id: AmbiancePresetId
  readonly palette: AmbiancePaletteId
  readonly mode: 'dark' | 'light'
  readonly tintRgb: readonly [number, number, number]
  readonly asset: string
  readonly defaultAccent: AmbianceAccentId
}

export interface AccentTokens {
  readonly accent: string
  readonly soft: string
  readonly hover: string
  readonly ink: string
}

export interface AmbianceAccent {
  readonly id: AmbianceAccentId
  readonly dark: AccentTokens
  readonly light: AccentTokens
}

export interface AmbianceSettings {
  readonly kind: AmbianceKind
  readonly intensity: number
  readonly accent: AmbianceAccentId | null
  /** Measured relative luminance (0..1) of the bottom 45% message zone for custom images. */
  readonly customLuma: number | null
}

export interface AmbianceCurve {
  readonly blurPx: number
  readonly topVeil: number
  readonly midVeil: number
  readonly botVeil: number
  readonly leftVeil: number
  readonly panelAlpha: number
  readonly railAlpha: number
  readonly headAlpha: number
  readonly composerAlpha: number
}

export const AMBIANCE_DEFAULT_INTENSITY = 65
export const AMBIANCE_CUSTOM_MAX_BYTES = 2 * 1024 * 1024
export const AMBIANCE_CUSTOM_MAX_WIDTH = 1920
export const AMBIANCE_CUSTOM_MAX_HEIGHT = 1080

export const AMBIANCE_PRESETS: readonly AmbiancePreset[] = [
  {
    id: 'nuit',
    palette: 'obsidian',
    mode: 'dark',
    tintRgb: [11, 10, 20],
    asset: 'assets/ambiances/nuit.webp',
    defaultAccent: 'violet',
  },
  {
    id: 'crepuscule',
    palette: 'hinoki',
    mode: 'dark',
    tintRgb: [22, 16, 12],
    asset: 'assets/ambiances/crepuscule.webp',
    defaultAccent: 'amber',
  },
  {
    id: 'pluie',
    palette: 'ruri',
    mode: 'dark',
    tintRgb: [9, 15, 30],
    asset: 'assets/ambiances/pluie.webp',
    defaultAccent: 'cobalt',
  },
  {
    id: 'matin',
    palette: 'paper',
    mode: 'light',
    tintRgb: [245, 242, 235],
    asset: 'assets/ambiances/matin.webp',
    defaultAccent: 'violet',
  },
] as const

/** Curated accents verified for >= 4.5:1 button ink contrast and clear separation from emerald voice & danger red. */
export const AMBIANCE_ACCENTS: readonly AmbianceAccent[] = [
  {
    id: 'violet',
    dark: { accent: '#6554FA', soft: '#9E92FF', hover: '#5B48F0', ink: '#FFFFFF' },
    light: { accent: '#5645E8', soft: '#4635D2', hover: '#4B3AD9', ink: '#FFFFFF' },
  },
  {
    id: 'amethyst',
    dark: { accent: '#7C4DFF', soft: '#C4B5FD', hover: '#6D3DF5', ink: '#FFFFFF' },
    light: { accent: '#6D28D9', soft: '#5B21B6', hover: '#5B21B6', ink: '#FFFFFF' },
  },
  {
    id: 'cobalt',
    dark: { accent: '#3A64E0', soft: '#8CB0FF', hover: '#325AD6', ink: '#FFFFFF' },
    light: { accent: '#2558D6', soft: '#1D4ED8', hover: '#1E40AF', ink: '#FFFFFF' },
  },
  {
    id: 'sky',
    dark: { accent: '#0369A1', soft: '#7DD3FC', hover: '#075985', ink: '#FFFFFF' },
    light: { accent: '#0369A1', soft: '#075985', hover: '#075985', ink: '#FFFFFF' },
  },
  {
    id: 'amber',
    dark: { accent: '#C7925B', soft: '#E0B280', hover: '#D4A06A', ink: '#16100A' },
    light: { accent: '#9A5B13', soft: '#7C480D', hover: '#854D0E', ink: '#FFFFFF' },
  },
  {
    id: 'rose',
    dark: { accent: '#B82885', soft: '#F094D0', hover: '#A42176', ink: '#FFFFFF' },
    light: { accent: '#A21C74', soft: '#86155F', hover: '#8E1765', ink: '#FFFFFF' },
  },
  {
    id: 'slate',
    dark: { accent: '#487088', soft: '#8DB6CC', hover: '#40657C', ink: '#FFFFFF' },
    light: { accent: '#475569', soft: '#334155', hover: '#334155', ink: '#FFFFFF' },
  },
] as const

export const PALETTE_TINT_RGB: Readonly<Record<AmbiancePaletteId, readonly [number, number, number]>> = {
  obsidian: [11, 10, 20],
  onyx: [4, 4, 8],
  sumi: [19, 21, 22],
  ruri: [9, 15, 30],
  hinoki: [22, 16, 12],
  paper: [245, 242, 235],
}

export const DEFAULT_AMBIANCE: AmbianceSettings = {
  kind: 'none',
  intensity: AMBIANCE_DEFAULT_INTENSITY,
  accent: null,
  customLuma: null,
}

export function findAmbiancePreset(id: string | null | undefined): AmbiancePreset | undefined {
  return AMBIANCE_PRESETS.find((p) => p.id === id)
}

export function findAmbianceAccent(id: string | null | undefined): AmbianceAccent | undefined {
  return AMBIANCE_ACCENTS.find((a) => a.id === id)
}

export function clampIntensity(raw: unknown): number {
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n)) return AMBIANCE_DEFAULT_INTENSITY
  return Math.max(0, Math.min(100, Math.round(n)))
}

export function clampLuma(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(1, n))
}

export function normalizeAmbiance(raw: Partial<Record<keyof AmbianceSettings, unknown>> | null | undefined): AmbianceSettings {
  if (!raw || typeof raw !== 'object') return DEFAULT_AMBIANCE
  const kindStr = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : ''
  const kind: AmbianceKind =
    kindStr === 'custom'
      ? 'custom'
      : findAmbiancePreset(kindStr)
        ? (kindStr as AmbiancePresetId)
        : 'none'
  const accentStr = typeof raw.accent === 'string' ? raw.accent.trim().toLowerCase() : ''
  const accent: AmbianceAccentId | null = findAmbianceAccent(accentStr) ? (accentStr as AmbianceAccentId) : null
  const customLuma = kind === 'custom' ? clampLuma(raw.customLuma) : null
  return {
    kind,
    intensity: clampIntensity(raw.intensity),
    accent,
    customLuma,
  }
}

export function resolveTintRgb(kind: AmbianceKind, palette: AmbiancePaletteId): readonly [number, number, number] {
  const preset = findAmbiancePreset(kind)
  const paletteIsLight = palette === 'paper'
  if (preset && (preset.mode === 'light') === paletteIsLight) return preset.tintRgb
  return PALETTE_TINT_RGB[palette] ?? PALETTE_TINT_RGB.obsidian
}

/** Effective bottom-zone luminance passed to the auto-contrast curve (custom upload or mismatched preset/theme polarity). */
export function effectiveAmbianceLuma(settings: AmbianceSettings, isLight: boolean): number | null {
  if (settings.kind === 'custom') return settings.customLuma
  const preset = findAmbiancePreset(settings.kind)
  if (!preset) return null
  if (preset.mode === 'light' && !isLight) return 0.86
  if (preset.mode === 'dark' && isLight) return 0.12
  return null
}

/**
 * Single calibrated curve translating user Intensity (0..=100) + optional bottom-zone luminance
 * into photographic bokeh blur, vertical + left-to-right reading scrims, and translucent panel
 * opacities with a hard WCAG AA contrast floor.
 */
export function computeAmbianceCurve(
  intensity: number,
  isLight: boolean,
  customLuma: number | null = null,
): AmbianceCurve {
  const t = clampIntensity(intensity) / 100
  // Higher intensity = more vivid wallpaper (softer bokeh, lighter scrim, airier panels).
  let topVeil = isLight ? 0.58 - 0.37 * t : 0.56 - 0.40 * t
  let midVeil = isLight ? 0.72 - 0.37 * t : 0.68 - 0.37 * t
  let botVeil = isLight ? 0.88 - 0.25 * t : 0.86 - 0.28 * t
  let leftVeil = isLight ? 0.64 - 0.18 * t : 0.62 - 0.18 * t
  let panelAlpha = isLight ? 0.88 - 0.24 * t : 0.86 - 0.34 * t
  let railAlpha = isLight ? 0.92 - 0.18 * t : 0.90 - 0.24 * t
  let headAlpha = isLight ? 0.84 - 0.22 * t : 0.82 - 0.30 * t
  const composerAlpha = isLight ? 0.90 - 0.08 * t : 0.82 - 0.12 * t
  // Photographic bokeh (15 px at 0%, 7.5 px at default 65%, 3.5 px at 100%) breaks high-frequency
  // background detail behind chat text while keeping string lights and the skyline unmistakable.
  const blurPx = Math.round((15.0 - 11.5 * t) * 10) / 10

  // Auto-contrast floor for user-imported images or mismatched theme/preset polarity.
  if (customLuma !== null) {
    const luma = Math.max(0, Math.min(1, customLuma))
    if (!isLight) {
      // Bright image behind dark theme white text: boost reading scrim proportionally.
      const excess = Math.max(0, (luma - 0.16) / 0.84)
      const minBot = 0.64 + 0.26 * excess
      const minMid = 0.32 + 0.34 * excess
      const minTop = 0.22 + 0.28 * excess
      botVeil = Math.max(botVeil, minBot)
      midVeil = Math.max(midVeil, minMid)
      topVeil = Math.max(topVeil, minTop)
      leftVeil = Math.max(leftVeil, 0.54 + 0.18 * excess)
      panelAlpha = Math.max(panelAlpha, 0.62 + 0.18 * excess)
      railAlpha = Math.max(railAlpha, 0.72 + 0.14 * excess)
      headAlpha = Math.max(headAlpha, 0.62 + 0.16 * excess)
    } else {
      // Dark image behind light theme charcoal text: boost cream reading scrim proportionally.
      const deficit = Math.max(0, (0.76 - luma) / 0.76)
      const minBot = 0.72 + 0.20 * deficit
      const minMid = 0.40 + 0.32 * deficit
      const minTop = 0.26 + 0.26 * deficit
      botVeil = Math.max(botVeil, minBot)
      midVeil = Math.max(midVeil, minMid)
      topVeil = Math.max(topVeil, minTop)
      leftVeil = Math.max(leftVeil, 0.56 + 0.18 * deficit)
      panelAlpha = Math.max(panelAlpha, 0.72 + 0.14 * deficit)
      railAlpha = Math.max(railAlpha, 0.80 + 0.10 * deficit)
      headAlpha = Math.max(headAlpha, 0.70 + 0.14 * deficit)
    }
  }

  const r3 = (v: number): number => Math.round(Math.max(0, Math.min(0.96, v)) * 1000) / 1000
  return {
    blurPx: Math.max(0, Math.min(20, blurPx)),
    topVeil: r3(topVeil),
    midVeil: r3(midVeil),
    botVeil: r3(botVeil),
    leftVeil: r3(leftVeil),
    panelAlpha: r3(panelAlpha),
    railAlpha: r3(railAlpha),
    headAlpha: r3(headAlpha),
    composerAlpha: r3(composerAlpha),
  }
}

/** Measure average WCAG relative luminance (0..1) over the lower 45% chat-message zone of an RGBA pixel buffer. */
export function measureMessageZoneLuminance(rgba: ArrayLike<number>, width: number, height: number): number {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return 0.5
  const startY = Math.floor(height * 0.55)
  let sum = 0
  let count = 0
  const lin = (c: number): number => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  for (let y = startY; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      sum += 0.2126 * lin(rgba[i] ?? 0) + 0.7152 * lin(rgba[i + 1] ?? 0) + 0.0722 * lin(rgba[i + 2] ?? 0)
      count++
    }
  }
  return count > 0 ? Math.round((sum / count) * 1000) / 1000 : 0.5
}

/** Compute bounded target dimensions preserving aspect ratio inside 1920x1080. */
export function fitCustomDimensions(
  width: number,
  height: number,
  maxW = AMBIANCE_CUSTOM_MAX_WIDTH,
  maxH = AMBIANCE_CUSTOM_MAX_HEIGHT,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 }
  const scale = Math.min(1, maxW / width, maxH / height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}
