/**
 * The colour of the banner at the top of the profile card: one of 24 ready colours (vivid row, then deep
 * row and greys), or any hue from the rainbow bar. It is kept as one #RRGGBB code; the gradient is worked out
 * from that code, so no colour can make the white text on the card hard to read.
 *
 * The native app keeps the same 24 codes and the same rule in clients/desktop/crates/rooftop-core/src/theme.rs (BannerAmbiance);
 * shared/banners.test.ts checks both lists stay identical.
 */
export const BANNER_COLORS = [
  { hex: '#C72844', fr: 'Rubis', en: 'Ruby' },
  { hex: '#E85D3F', fr: 'Coucher de soleil', en: 'Sunset' },
  { hex: '#D98422', fr: 'Ambre', en: 'Amber' },
  { hex: '#C9A227', fr: 'Or', en: 'Gold' },
  { hex: '#7CB518', fr: 'Citron vert', en: 'Lime' },
  { hex: '#18A866', fr: 'Émeraude', en: 'Emerald' },
  { hex: '#14B8A6', fr: 'Sarcelle', en: 'Teal' },
  { hex: '#1D8FD8', fr: 'Cyan', en: 'Cyan' },
  { hex: '#3B5BDB', fr: 'Indigo', en: 'Indigo' },
  { hex: '#5643F0', fr: 'Violet', en: 'Violet' },
  { hex: '#9D4EDD', fr: 'Prune', en: 'Plum' },
  { hex: '#D9468F', fr: 'Rose', en: 'Rose' },
  { hex: '#8B1E3F', fr: 'Bordeaux', en: 'Burgundy' },
  { hex: '#A4452C', fr: 'Brique', en: 'Brick' },
  { hex: '#A86B32', fr: 'Caramel', en: 'Caramel' },
  { hex: '#6B7A2A', fr: 'Olive', en: 'Olive' },
  { hex: '#1F6B4A', fr: 'Sapin', en: 'Pine' },
  { hex: '#0F6E78', fr: 'Pétrole', en: 'Petrol' },
  { hex: '#1E5A8C', fr: 'Océan', en: 'Ocean' },
  { hex: '#25306B', fr: 'Nuit', en: 'Night' },
  { hex: '#8B7CF6', fr: 'Lavande', en: 'Lavender' },
  { hex: '#A2668F', fr: 'Mauve', en: 'Mauve' },
  { hex: '#4B5563', fr: 'Ardoise', en: 'Slate' },
  { hex: '#24242E', fr: 'Obsidienne', en: 'Obsidian' },
] as const

export const BANNER_DEFAULT = '#5643F0'

/** The names kept before the codes (web: 6 of them, native: 12), so nobody loses the colour they chose. */
export const OLD_BANNERS: Readonly<Record<string, string>> = {
  violet: '#5643F0', emerald: '#18A866', amber: '#D98422', ruby: '#C72844', cyan: '#1D8FD8', obsidian: '#24242E',
  rose: '#D9468F', teal: '#14B8A6', sunset: '#E85D3F', indigo: '#3B5BDB', plum: '#9D4EDD', gold: '#C9A227',
}

/** The colour to show for what was kept: a #RRGGBB code, an old name, or nothing (the default). */
export function bannerColor(kept: string | null | undefined): string {
  if (kept && /^#[0-9a-f]{6}$/i.test(kept)) return kept.toUpperCase()
  return (kept && Object.hasOwn(OLD_BANNERS, kept) && OLD_BANNERS[kept]) || BANNER_DEFAULT
}

export type Rgb = [number, number, number]
export const hexRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb
export const rgbHex = (c: Rgb): string => '#' + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase()

export function rgbHsl([r, g, b]: Rgb): Rgb {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2
  if (mx === mn) return [0, 0, l]
  const d = mx - mn
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn)
  const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}
export function hslRgb([h, s, l]: Rgb): Rgb {
  const a = s * Math.min(l, 1 - l)
  const f = (n: number) => { const k = (n + h / 30) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }
  return [f(0), f(8), f(4)]
}
const luminance = (c: Rgb) => { const [r, g, b] = c.map((v) => v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)) as Rgb; return 0.2126 * r + 0.7152 * g + 0.0722 * b }
/** WCAG contrast ratio between two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const x = luminance(hexRgb(a)), y = luminance(hexRgb(b))
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** The colour at a place on the rainbow bar, 0 (left) to 1 (right). */
export const hueColor = (x: number): string => rgbHex(hslRgb([Math.max(0, Math.min(1, x)) * 360, 0.68, 0.5]))
/** Where a colour sits on the rainbow bar, 0 to 1. */
export const huePlace = (hex: string): number => rgbHsl(hexRgb(hex))[0] / 360

const BOTTOM_TO = hexRgb('#0A0A0C')
/** White text needs at least this contrast on the bottom of the banner. */
export const BANNER_MIN_CONTRAST = 4.5

/**
 * The banner's gradient from one colour: hue kept, lightness held between 18 % and 72 %, the bottom darkened
 * towards the app's background until white text has at least 4.5:1 on it. `tick` is the colour of a check mark
 * drawn on the swatch.
 */
export function bannerGradient(hex: string): { top: string; mid: string; bottom: string; ratio: number; tick: string } {
  const [h, s, l0] = rgbHsl(hexRgb(hex))
  const l = Math.min(Math.max(l0, 0.18), 0.72)
  const mid = hslRgb([h, s, l])
  const top = hslRgb([h, Math.min(1, s * 1.05), Math.min(l + 0.14, 0.72)])
  const mix = (t: number): string => rgbHex(mid.map((v, i) => v + (BOTTOM_TO[i]! - v) * t) as Rgb)
  let step = 0, bottom = mix(0.7)
  while (contrast('#FFFFFF', bottom) < BANNER_MIN_CONTRAST && step < 15) { step++; bottom = mix(Math.min(1, 0.7 + step * 0.02)) }
  const midHex = rgbHex(mid)
  return { top: rgbHex(top), mid: midHex, bottom, ratio: contrast('#FFFFFF', bottom), tick: contrast('#FFFFFF', midHex) >= 3 ? '#FFFFFF' : '#0A0A0C' }
}
