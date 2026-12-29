/** Extensible palette registry for Rooftop's multi-theme system.
 *  Each palette declares its base mode ('dark' | 'light') so existing `data-theme=light` rules stay intact,
 *  while `data-palette=<id>` selects the active palette tokens cleanly. */
export type ThemeMode = 'dark' | 'light'

export interface ThemeSwatch {
  /** Primary ground colour (swatch base and browser theme-color). */
  readonly bg: string
  /** Signature accent colour (swatch highlight). */
  readonly accent: string
}

export interface ThemeDef<Id extends string = string, LabelKey extends string = string> {
  readonly id: Id
  readonly mode: ThemeMode
  readonly swatch: ThemeSwatch
  readonly labelKey: LabelKey
}

export const THEME_LIST = [
  {
    id: 'obsidian',
    mode: 'dark',
    swatch: { bg: '#111216', accent: '#6554FA' },
    labelKey: 'themeObsidian',
  },
  {
    id: 'onyx',
    mode: 'dark',
    swatch: { bg: '#000000', accent: '#6D5CFF' },
    labelKey: 'themeOnyx',
  },
  {
    id: 'sumi',
    mode: 'dark',
    swatch: { bg: '#1A1D1E', accent: '#6E95AB' },
    labelKey: 'themeSumi',
  },
  {
    id: 'ruri',
    mode: 'dark',
    swatch: { bg: '#10172C', accent: '#4470EE' },
    labelKey: 'themeRuri',
  },
  {
    id: 'hinoki',
    mode: 'dark',
    swatch: { bg: '#1B1713', accent: '#C7925B' },
    labelKey: 'themeHinoki',
  },
  {
    id: 'paper',
    mode: 'light',
    swatch: { bg: '#F4F2ED', accent: '#5645E8' },
    labelKey: 'themePaper',
  },
] as const satisfies readonly ThemeDef[]

export type PaletteId = (typeof THEME_LIST)[number]['id']
export type ThemeChoice = PaletteId | 'system'
export type ThemeEntry = (typeof THEME_LIST)[number]

export const DEFAULT_DARK_PALETTE: PaletteId = 'obsidian'
export const DEFAULT_LIGHT_PALETTE: PaletteId = 'paper'

const LEGACY_ALIASES: Readonly<Record<string, PaletteId>> = {
  dark: DEFAULT_DARK_PALETTE,
  light: DEFAULT_LIGHT_PALETTE,
}

export function findTheme(id: string): ThemeEntry | undefined {
  return THEME_LIST.find((theme) => theme.id === id)
}

/** Normalizes a stored value (including legacy 'dark' / 'light' or empty) into a valid ThemeChoice. */
export function normalizeThemeChoice(raw: string | null | undefined): ThemeChoice {
  const value = (raw ?? '').trim()
  if (value === 'system') return 'system'
  const aliased = LEGACY_ALIASES[value]
  if (aliased) return aliased
  if (findTheme(value)) return value as PaletteId
  return DEFAULT_DARK_PALETTE
}

/** Resolves a ThemeChoice into its concrete palette definition (handling 'system' via prefers-color-scheme). */
export function resolveTheme(choice: ThemeChoice, prefersLight: boolean): ThemeEntry {
  const id: PaletteId = choice === 'system'
    ? (prefersLight ? DEFAULT_LIGHT_PALETTE : DEFAULT_DARK_PALETTE)
    : choice
  return findTheme(id) ?? THEME_LIST[0]
}
