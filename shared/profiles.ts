import { BANNER_DEFAULT, bannerColor, contrast, hexRgb, hslRgb, rgbHex, rgbHsl } from './banners'

/**
 * User profile and expressive writing styles (mIRC / MSN soul, WCAG-safe rendering).
 * Mirrored 1:1 in clients/desktop/crates/rooftop-core/src/profiles.rs and checked by shared/profiles.test.ts.
 */
export const DEFAULT_PROFILE_ID = 'default'
export const PROFILE_NAME_MAX = 32
export const PROFILE_MOOD_MAX = 80

export const CHAT_FONTS = ['modern', 'chronicle', 'terminal', 'msn', 'impact'] as const
export type ChatFont = (typeof CHAT_FONTS)[number]

/** Clean v2 editor fonts (4 readable voices; legacy `impact` still renders on older frozen messages). */
export const CHAT_EDITOR_FONTS = ['modern', 'chronicle', 'terminal', 'msn'] as const

export const CHAT_COLOR_MODES = ['plain', 'solid', 'alt_char', 'alt_word', 'gradient', 'pill'] as const
export type ChatColorMode = (typeof CHAT_COLOR_MODES)[number]

/** Clean v2 editor color rhythms (legacy `alt_char` and `pill` still render on older frozen messages). */
export const CHAT_EDITOR_COLOR_MODES = ['solid', 'gradient', 'alt_word'] as const

export const CHAT_FRAMES = ['none', 'guillemets', 'stars', 'brackets', 'slash', 'quote', 'bar'] as const
export type ChatFrame = (typeof CHAT_FRAMES)[number]

/** 16 clean typographic symbols for 1-tap prefix/suffix insertion (zero emojis, zero fake badges). */
export const STYLE_SIGN_SYMBOLS = [
  '✦', '✧', '»', '«', '~', '•', '|', '/', '[', ']', '‹', '›', '★', '◆', '◈', '→',
] as const

export const STYLE_MAX_COLORS = 3
export const STYLE_MAX_SAVED = 3

const SIGN_MIRROR: Readonly<Record<string, string>> = {
  '«': '»', '»': '«',
  '[': ']', ']': '[',
  '(': ')', ')': '(',
  '{': '}', '}': '{',
  '‹': '›', '›': '‹',
  '<': '>', '>': '<',
  '/': '\\', '\\': '/',
  '→': '←', '←': '→',
}

/** Auto-mirror a single-grapheme prefix into its matching suffix (`«` -> `»`, `✦` -> `✦`). */
export function mirrorStyleSign(sign: string): string {
  return SIGN_MIRROR[sign] ?? sign
}

export const CHAT_STYLE_VIEWS = ['full', 'subtle', 'sober'] as const
export type ChatStyleView = (typeof CHAT_STYLE_VIEWS)[number]

export const CHAT_FRAME_GLYPHS: Readonly<Record<ChatFrame, readonly [string, string]>> = {
  none: ['', ''],
  guillemets: ['« ', ' »'],
  stars: ['✦ ', ' ✦'],
  brackets: ['[ ', ' ]'],
  slash: ['// ', ''],
  quote: ['» ', ''],
  bar: [':: ', ' ::'],
}

export interface StylePreset {
  id: string
  fr: string
  en: string
  /** Optional primary color override (#RRGGBB); omit to keep current profile color. */
  color?: string
  style: ChatStyle | null
  /** Optional game ID whose achievement unlocks this reward chat style. */
  rewardGame?: string
}

/** Curated 1-click mIRC / MSN / RP recipes so users get an awesome look in one tap and tweak from there. */
export const STYLE_PRESETS: readonly StylePreset[] = [
  { id: 'clean', fr: 'Sobre', en: 'Clean', style: null },
  {
    id: 'mirc',
    fr: 'mIRC 2002',
    en: 'mIRC 2002',
    color: '#14B8A6',
    style: { mode: 'alt_word', color2: '#3B82F6', bold: true, frame: 'bar' },
  },
  {
    id: 'msn',
    fr: 'MSN Plus!',
    en: 'MSN Plus!',
    color: '#EC4899',
    style: { font: 'msn', mode: 'gradient', color2: '#8B5CF6', italic: true, frame: 'stars' },
  },
  {
    id: 'altchar',
    fr: '1 lettre / 2',
    en: 'Alt letters',
    color: '#F59E0B',
    style: { mode: 'alt_char', color2: '#A78BFA', underline: true },
  },
  {
    id: 'chronicle',
    fr: 'RP Chronique',
    en: 'RP Chronicle',
    color: '#EAB308',
    style: { font: 'chronicle', mode: 'solid', frame: 'guillemets' },
  },
  {
    id: 'terminal',
    fr: 'Terminal //',
    en: 'Terminal //',
    color: '#10B981',
    style: { font: 'terminal', mode: 'gradient', color2: '#38BDF8', frame: 'slash' },
  },
  {
    id: 'pill',
    fr: 'Surligné',
    en: 'Highlight',
    style: { mode: 'pill', bold: true },
  },
  {
    id: 'o4b',
    fr: 'Out 4 Blood',
    en: 'Out 4 Blood',
    color: '#E5DFD3',
    style: { mode: 'gradient', color2: '#DC2626', bold: true, frame: 'slash' },
    rewardGame: 'out-4-blood',
  },
  {
    id: 'werewolf',
    fr: 'Werewolf',
    en: 'Werewolf',
    color: '#C7D2FE',
    style: { mode: 'gradient', color2: '#6366F1', bold: true, frame: 'stars' },
    rewardGame: 'werewolf',
  },
] as const

/** Curated subtle background/surface presets paired cleanly with Rooftop Obsidian and Paper. */
export const PROFILE_BG_PRESETS = [
  { hex: '#171429', fr: 'Nuit violette', en: 'Violet night' },
  { hex: '#1B160D', fr: 'Parchemin', en: 'Parchment' },
  { hex: '#0C1924', fr: 'Abysse cyan', en: 'Cyan abyss' },
  { hex: '#1D121A', fr: 'Velours rose', en: 'Rose velvet' },
  { hex: '#102019', fr: 'Forêt sombre', en: 'Deep forest' },
  { hex: '#231317', fr: 'Braise rubis', en: 'Ruby ember' },
  { hex: '#1C1A17', fr: 'Bois chaud', en: 'Warm timber' },
  { hex: '#181B22', fr: 'Ardoise', en: 'Slate' },
] as const

export interface ChatStyle {
  font?: ChatFont
  mode?: ChatColorMode
  /** Decoupled writing colors (1 to 3 #RRGGBB hexes), independent from `profile.color` banner/name. */
  colors?: string[]
  /** Secondary #RRGGBB color for legacy alt_char, alt_word, and gradient modes. */
  color2?: string
  bold?: boolean
  italic?: boolean
  /** Legacy permanent underline/strike (kept for historical messages; removed from v2 editor). */
  underline?: boolean
  strike?: boolean
  /** Legacy fixed frame enum (kept for historical messages). */
  frame?: ChatFrame
  /** Custom 1-grapheme non-emoji symbol before the first line of a message group. */
  prefix?: string
  /** Custom 1-grapheme non-emoji symbol after the first line of a message group. */
  suffix?: string
  /** Optional palette slot (0..2) for custom signs; omitted = auto (first writing color). */
  signColor?: number
  /** Non-destructive pause: keeps all saved style settings intact while sending plain text. */
  paused?: boolean
}

export interface Profile {
  /** Optional 3:1 image in Home storage. The accent remains the fallback. */
  profileBanner?: string
  id: string
  default?: true
  name: string
  /** Uploaded 32-hex media id, or built-in preset token `preset:0`..`preset:31`. */
  avatar?: string
  /** Short personal status phrase (<= 80 chars). */
  mood?: string
  /** Primary #RRGGBB accent/banner color. */
  color: string
  /** Default expressive writing style attached to this profile. */
  style?: ChatStyle
}

export interface ProfileInput {
  profileBanner?: string | null
  id?: string
  name?: string
  avatar?: string | null
  mood?: string | null
  color?: string | null
  style?: ChatStyle | null
}

/** Immutable snapshot frozen onto a sent message or note so switching profiles never rewrites RP history. */
export interface MessagePersona {
  id?: string
  name: string
  /** Real account @pseudo stamped by the server for trust & moderation. */
  handle?: string
  avatar?: string
  color?: string
  style?: ChatStyle
}

export const isChatFont = (raw: unknown): raw is ChatFont =>
  typeof raw === 'string' && (CHAT_FONTS as readonly string[]).includes(raw)

export const isChatColorMode = (raw: unknown): raw is ChatColorMode =>
  typeof raw === 'string' && (CHAT_COLOR_MODES as readonly string[]).includes(raw)

export const isChatFrame = (raw: unknown): raw is ChatFrame =>
  typeof raw === 'string' && (CHAT_FRAMES as readonly string[]).includes(raw)

export const isChatStyleView = (raw: unknown): raw is ChatStyleView =>
  typeof raw === 'string' && (CHAT_STYLE_VIEWS as readonly string[]).includes(raw)

const HEX_RE = /^#[0-9a-f]{6}$/i
const PRESET_AVATAR_RE = /^preset:([0-9]|[12][0-9]|3[01])$/
const FILE_ID_RE = /^[a-f0-9]{32}$/

export const cleanHex = (raw: unknown): string | undefined =>
  typeof raw === 'string' && HEX_RE.test(raw.trim()) ? raw.trim().toUpperCase() : undefined

export const isPresetAvatar = (raw: unknown): raw is string =>
  typeof raw === 'string' && PRESET_AVATAR_RE.test(raw)

export const presetAvatarIndex = (raw: string | null | undefined): number | null => {
  if (!raw) return null
  const m = PRESET_AVATAR_RE.exec(raw)
  return m ? Number(m[1]) : null
}

export const AVATAR_PRESET_COUNT = 32

/** Deterministic slot (0..AVATAR_PRESET_COUNT-1) for a member's default gaming portrait. */
export function avatarPresetSlotOf(name: string): number {
  let hash = 0
  for (const char of name.trim().toLowerCase()) hash = (Math.imul(hash, 73) + char.codePointAt(0)!) >>> 0
  return (((hash >>> 5) ^ hash) >>> 0) % AVATAR_PRESET_COUNT
}

export const isSafeAvatarRef = (raw: unknown): raw is string =>
  typeof raw === 'string' && (FILE_ID_RE.test(raw) || PRESET_AVATAR_RE.test(raw))

export const cleanProfileName = (raw: unknown): string =>
  typeof raw === 'string'
    ? raw.replace(/[\x00-\x1f\x7f]/g, '').replace(/\s+/g, ' ').trim().slice(0, PROFILE_NAME_MAX)
    : ''

export const cleanProfileMood = (raw: unknown): string =>
  typeof raw === 'string'
    ? raw.replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, PROFILE_MOOD_MAX)
    : ''

const SIGN_FORBIDDEN_RE = /[\r\n\t\x00-\x1f\x7f\u0080-\u009f\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF@#]/g
const SIGN_EMOJI_RE = /\p{Extended_Pictographic}/gu
const COMBINING_MARK_RE = /\p{M}/gu

/**
 * Sanitize a custom writing sign (prefix or suffix):
 * NFC normalized, strips controls, invisible/bidi chars, `@`/`#`, and emojis,
 * clamps to 1 visible grapheme (max 2 combining marks, max 8 UTF-8 bytes).
 */
export function cleanStyleSign(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const stripped = raw
    .normalize('NFC')
    .replace(SIGN_FORBIDDEN_RE, '')
    .replace(SIGN_EMOJI_RE, '')
    .trim()
  if (!stripped) return undefined
  let first = ''
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('en', { granularity: 'grapheme' })
    for (const part of seg.segment(stripped)) {
      if (part.segment.trim()) {
        first = part.segment
        break
      }
    }
  } else {
    first = [...stripped][0] ?? ''
  }
  if (!first) return undefined
  const marks = first.normalize('NFD').match(COMBINING_MARK_RE)
  if (marks && marks.length > 2) return undefined
  if (new TextEncoder().encode(first).length > 8) return undefined
  return first
}

/** Sanitize decoupled writing colors (1 to 3 valid #RRGGBB hexes). */
export function cleanStyleColors(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  for (const item of raw) {
    const hex = cleanHex(item)
    if (hex) {
      out.push(hex)
      if (out.length >= STYLE_MAX_COLORS) break
    }
  }
  return out.length ? out : undefined
}

export function cleanChatStyle(raw: unknown): ChatStyle | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const src = raw as Record<string, unknown>
  const out: ChatStyle = {}
  if (isChatFont(src.font) && src.font !== 'modern') out.font = src.font
  if (isChatColorMode(src.mode) && src.mode !== 'plain') out.mode = src.mode
  const colors = cleanStyleColors(src.colors)
  if (colors) out.colors = colors
  const color2 = cleanHex(src.color2)
  if (color2) out.color2 = color2
  if (src.bold === true) out.bold = true
  if (src.italic === true) out.italic = true
  if (src.underline === true) out.underline = true
  if (src.strike === true) out.strike = true
  if (isChatFrame(src.frame) && src.frame !== 'none') out.frame = src.frame
  const prefix = cleanStyleSign(src.prefix)
  if (prefix) out.prefix = prefix
  const suffix = cleanStyleSign(src.suffix)
  if (suffix) out.suffix = suffix
  if (typeof src.signColor === 'number' && Number.isInteger(src.signColor) && src.signColor >= 0 && src.signColor < STYLE_MAX_COLORS) {
    out.signColor = src.signColor
  }
  if (src.paused === true) out.paused = true
  return Object.keys(out).length ? out : undefined
}

/** True when a profile has saved style settings (even if currently paused). */
export function hasSavedStyle(style: ChatStyle | null | undefined): boolean {
  if (!style) return false
  return !!(
    (style.font && style.font !== 'modern')
    || (style.mode && style.mode !== 'plain')
    || (style.colors && style.colors.length > 0)
    || style.bold
    || style.italic
    || style.underline
    || style.strike
    || (style.frame && style.frame !== 'none')
    || style.prefix
    || style.suffix
  )
}

export function hasExpressiveStyle(style: ChatStyle | null | undefined): boolean {
  if (!style || style.paused === true) return false
  return !!(
    (style.font && style.font !== 'modern')
    || (style.mode && style.mode !== 'plain')
    || style.bold
    || style.italic
    || style.underline
    || style.strike
    || (style.frame && style.frame !== 'none')
    || style.prefix
    || style.suffix
  )
}

/** Resolve the effective 1..3 color palette for a writing style without mutating `profile.color`. */
export function resolveStylePalette(
  rawStyle: ChatStyle | null | undefined,
  primaryHex: string | null | undefined,
): string[] {
  const cleaned = cleanChatStyle(rawStyle)
  if (cleaned?.colors?.length) return cleaned.colors
  const p = bannerColor(primaryHex)
  if (cleaned?.color2) return [p, bannerColor(cleaned.color2)]
  return [p]
}

export function cleanMessagePersona(raw: unknown, fallbackHandle?: string): MessagePersona | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const src = raw as Record<string, unknown>
  const name = cleanProfileName(src.name)
  if (!name) return undefined
  const out: MessagePersona = { name }
  if (typeof src.id === 'string' && /^[a-z0-9_-]{1,24}$/i.test(src.id)) out.id = src.id
  const handle = fallbackHandle ? cleanProfileName(fallbackHandle) : cleanProfileName(src.handle)
  if (handle) out.handle = handle
  if (isSafeAvatarRef(src.avatar)) out.avatar = src.avatar
  const color = cleanHex(src.color)
  if (color) out.color = color
  const style = cleanChatStyle(src.style)
  if (style) out.style = style
  return out
}

/** Combine reader comfort preference and channel policy: the stricter setting always wins. */
const VIEW_RANK: Readonly<Record<ChatStyleView, number>> = { sober: 0, subtle: 1, full: 2 }
export function effectiveStyleView(reader: ChatStyleView, channelPolicy: ChatStyleView = 'full'): ChatStyleView {
  return VIEW_RANK[reader] <= VIEW_RANK[channelPolicy] ? reader : channelPolicy
}

/** Canonical resolved rendering contract for one message's `persona.style` under an effective `ChatStyleView`. */
export interface ResolvedMessageStyle {
  view: ChatStyleView
  expressive: boolean
  authorColor: string | null
  font: ChatFont
  mode: ChatColorMode
  primary: string
  secondary: string
  accent: string
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  frame: ChatFrame
  frameOpen: string
  frameClose: string
  frameColor: string
  pill: { bg: string; border: string; pillBg: string; pillText: string } | null
  rp: boolean
}

/**
 * Resolve a raw `ChatStyle` + primary `#RRGGBB` color under an effective `ChatStyleView` (`full` / `subtle` / `sober`).
 * Mirrored 1:1 in Rust (`rooftop-core/src/profiles.rs`), Kotlin (`RooftopChatStyle.kt`), and Swift (`RooftopChatStyle.swift`)
 * and verified against `shared/text-style-contract.json`.
 */
export function resolveStyleForView(
  rawStyle: ChatStyle | null | undefined,
  primaryHex: string | null | undefined,
  view: ChatStyleView,
  isLight: boolean,
  surfaces: readonly string[] = [],
): ResolvedMessageStyle {
  const authorHex = bannerColor(primaryHex)
  const authorAccent = readableOn(authorHex, isLight, surfaces)
  const cleaned = cleanChatStyle(rawStyle)
  const palette = resolveStylePalette(cleaned, primaryHex)
  const primary = palette[0] ?? authorHex
  const accent = readableOn(primary, isLight, surfaces)
  const expressive = view !== 'sober' && hasExpressiveStyle(cleaned)
  const secondary = palette[1] ?? (cleaned?.color2 ? bannerColor(cleaned.color2) : defaultSecondaryColor(primary))
  const authorColor = view !== 'sober' && primaryHex ? authorAccent : null
  if (!expressive || !cleaned) {
    return {
      view,
      expressive: false,
      authorColor,
      font: 'modern',
      mode: 'plain',
      primary,
      secondary,
      accent,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      frame: 'none',
      frameOpen: '',
      frameClose: '',
      frameColor: accent,
      pill: null,
      rp: false,
    }
  }
  const rawMode: ChatColorMode = cleaned.mode ?? 'plain'
  const mode: ChatColorMode = view === 'subtle' ? (rawMode === 'plain' ? 'plain' : 'solid') : rawMode
  const font: ChatFont = view === 'full' ? (cleaned.font ?? 'modern') : 'modern'
  const frame: ChatFrame = view === 'full' ? (cleaned.frame ?? 'none') : 'none'
  const hasCustomSigns = view === 'full' && !!(cleaned.prefix || cleaned.suffix)
  const [frameOpen, frameClose] = hasCustomSigns
    ? [cleaned.prefix ? `${cleaned.prefix} ` : '', cleaned.suffix ? ` ${cleaned.suffix}` : '']
    : CHAT_FRAME_GLYPHS[frame]
  const pill = view === 'full' && mode === 'pill' ? adaptBgSurface(primary, isLight) : null
  const signRawHex = cleaned.signColor !== undefined ? palette[cleaned.signColor] : undefined
  const frameColor = pill ? pill.pillText : (signRawHex ? readableOn(signRawHex, isLight, surfaces) : accent)
  return {
    view,
    expressive: true,
    authorColor,
    font,
    mode,
    primary,
    secondary,
    accent,
    bold: !!cleaned.bold,
    italic: !!cleaned.italic,
    underline: !!cleaned.underline,
    strike: !!cleaned.strike,
    frame,
    frameOpen,
    frameClose,
    frameColor,
    pill,
    rp: true,
  }
}

// ---- Adaptive WCAG contrast engine (exact HSL/RGB math mirrored in clients/desktop/crates/rooftop-core/src/profiles.rs) ----
export const DARK_SURFACE_REF = '#131317'
export const LIGHT_SURFACE_REF = '#F4F2ED'
export const TEXT_MIN_CONTRAST = 4.5

/**
 * Adapt any user-chosen #RRGGBB hue so foreground text keeps at least `minRatio` (default 4.5:1 WCAG AA)
 * on the reader's surface, or on every one of several surfaces at once (the worst one decides),
 * preserving hue identity. Without a surface, the theme's reference one.
 */
export function adaptTextColor(rawHex: string | null | undefined, isLight: boolean, surface?: string | readonly string[], minRatio = TEXT_MIN_CONTRAST): string {
  const hex = bannerColor(rawHex)
  const listed = (typeof surface === 'string' ? [surface] : surface ?? []).map((one) => cleanHex(one)).filter((one): one is string => !!one)
  const bgs = listed.length ? listed : [isLight ? LIGHT_SURFACE_REF : DARK_SURFACE_REF]
  const readable = (cand: string): boolean => bgs.every((bg) => contrast(cand, bg) >= minRatio)
  if (readable(hex)) return hex
  const [h, s0, l0] = rgbHsl(hexRgb(hex))
  const s = Math.min(1, s0)
  if (isLight) {
    for (let step = 1; step <= 48; step++) {
      const l = Math.max(0.06, l0 - step * 0.02)
      const cand = rgbHex(hslRgb([h, s, l]))
      if (readable(cand)) return cand
    }
    return '#14141A'
  }
  for (let step = 1; step <= 48; step++) {
    const l = Math.min(0.95, l0 + step * 0.02)
    const cand = rgbHex(hslRgb([h, s, l]))
    if (readable(cand)) return cand
  }
  return '#F7F7FA'
}

/** The theme colours a chat line can sit on. */
export interface ChatTheme { s0: string; s1: string; s2: string; accent: string; isLight: boolean }

/**
 * Every colour the words of a chat line can sit on, for a theme and a room's own tint: the theme's
 * surfaces, the room tint, the hover, the mention veil (and its hover), and both DM bubbles. Styled
 * text and names are made readable on all of them at once, so no line ever needs its own colour.
 * Mirrored in clients/desktop/crates/rooftop-core/src/profiles.rs (`chat_text_surfaces`).
 */
export function chatTextSurfaces(theme: ChatTheme, roomBg?: string): string[] {
  const bases = [theme.s0, theme.s1, ...(roomBg ? [roomBg] : [])]
  const out: string[] = []
  for (const b of bases) {
    out.push(b, lerpHex(b, theme.s2, 0xB0 / 255))
    for (const amber of ['#F59E0B', '#D97706']) out.push(lerpHex(b, amber, 0.06), lerpHex(b, amber, 0.12))
  }
  out.push(theme.s2, lerpHex(theme.s2, theme.accent, 0.13), lerpHex(theme.s2, theme.accent, 0.25))
  return out
}

let readableKey = ''
const readableSeen = new Map<string, string>()
/** `adaptTextColor` on every surface, remembered per colour for one set of surfaces (theme and room tint): a new set empties it. */
export function readableOn(rawHex: string | null | undefined, isLight: boolean, surfaces: readonly string[]): string {
  const key = `${isLight ? 'l' : 'd'}|${surfaces.join(',')}`
  if (key !== readableKey) {
    readableKey = key
    readableSeen.clear()
  }
  const hex = bannerColor(rawHex)
  let shown = readableSeen.get(hex)
  if (!shown) {
    shown = adaptTextColor(hex, isLight, surfaces)
    readableSeen.set(hex, shown)
  }
  return shown
}

/**
 * Derive a tasteful message/card background tint + border from a user's chosen #RRGGBB color,
 * automatically harmonized for Obsidian (deep muted tint) or Paper (delicate pastel tint).
 */
export function adaptBgSurface(rawHex: string | null | undefined, isLight: boolean): { bg: string; border: string; pillBg: string; pillText: string } {
  const hex = cleanHex(rawHex) ?? BANNER_DEFAULT
  const [h, s0] = rgbHsl(hexRgb(hex))
  const s = Math.min(0.55, Math.max(0.14, s0 * 0.72))
  if (isLight) {
    const bg = rgbHex(hslRgb([h, Math.min(0.52, s), 0.94]))
    const border = rgbHex(hslRgb([h, Math.min(0.5, s), 0.80]))
    const pillBg = rgbHex(hslRgb([h, Math.min(0.55, s), 0.89]))
    const pillText = adaptTextColor(hex, true, pillBg, 4.5)
    return { bg, border, pillBg, pillText }
  }
  const bg = rgbHex(hslRgb([h, s, 0.11]))
  const border = rgbHex(hslRgb([h, Math.min(0.65, s * 1.15), 0.28]))
  const pillBg = rgbHex(hslRgb([h, Math.min(0.62, s * 1.1), 0.17]))
  const pillText = adaptTextColor(hex, false, pillBg, 4.5)
  return { bg, border, pillBg, pillText }
}

/** Linearly interpolate between two #RRGGBB colors (t in [0, 1]) in RGB space. */
export function lerpHex(a: string, b: string, t: number): string {
  const ca = hexRgb(bannerColor(a))
  const cb = hexRgb(bannerColor(b))
  const u = Math.max(0, Math.min(1, t))
  return rgbHex([
    ca[0] + (cb[0] - ca[0]) * u,
    ca[1] + (cb[1] - ca[1]) * u,
    ca[2] + (cb[2] - ca[2]) * u,
  ])
}

/** Pick a harmonious default secondary color when a user switches to alternating/gradient without picking color2. */
export function defaultSecondaryColor(primaryHex: string): string {
  const [h, s, l] = rgbHsl(hexRgb(bannerColor(primaryHex)))
  return rgbHex(hslRgb([(h + 52) % 360, Math.max(0.55, s), Math.min(0.68, Math.max(0.45, l))]))
}

// ---- Expressive text & RP tokenization ----
export type RpKind = 'normal' | 'action' | 'ooc'
export interface RpSegment {
  kind: RpKind
  text: string
}

/**
 * Split a plain text run into native RP conventions:
 * - `(( out of character ))` -> `ooc` (dimmed)
 * - `*narration action*` -> `action` (soft italic)
 * Never consumes raw unmatched delimiters or empty pairs.
 */
export function parseRpSegments(text: string): RpSegment[] {
  if (!text) return []
  const re = /\(\(([^()\n]+?)\)\)|\*([^*\n]+?)\*/g
  const out: RpSegment[] = []
  let last = 0
  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0
    if (idx > last) out.push({ kind: 'normal', text: text.slice(last, idx) })
    if (match[1] !== undefined && match[1].trim()) {
      out.push({ kind: 'ooc', text: match[0] })
    } else if (match[2] !== undefined && match[2].trim()) {
      out.push({ kind: 'action', text: match[0] })
    } else {
      out.push({ kind: 'normal', text: match[0] })
    }
    last = idx + match[0].length
  }
  if (last < text.length) out.push({ kind: 'normal', text: text.slice(last) })
  return out
}

export interface StyledRun {
  text: string
  color?: string
}

/** Piecewise-linear interpolation across 1..3 colors (t in [0, 1]). */
export function lerpPalette(colors: readonly string[], t: number): string {
  if (!colors.length) return BANNER_DEFAULT
  if (colors.length === 1) return colors[0]!
  const u = Math.max(0, Math.min(1, t))
  const scaled = u * (colors.length - 1)
  const idx = Math.min(colors.length - 2, Math.floor(scaled))
  return lerpHex(colors[idx]!, colors[idx + 1]!, scaled - idx)
}

/**
 * Apply mIRC/MSN color rhythm (`solid`, `alt_char`, `alt_word`, `gradient`, `pill`) to a single dialogue run.
 * Supports 1 to 3 colors via optional `palette` while preserving the exact 2-color signature for contract tests.
 */
export function colorizeRun(
  text: string,
  mode: ChatColorMode,
  primary: string,
  secondary: string,
  isLight: boolean,
  surfaces: readonly string[] = [],
  palette?: readonly string[],
): StyledRun[] {
  if (!text) return []
  if (mode === 'plain') return [{ text }]
  const rawPalette = palette && palette.length > 0 ? palette : [primary, secondary]
  const adapted = rawPalette.map((hex) => readableOn(hex, isLight, surfaces))
  const c1 = adapted[0]!
  if (mode === 'solid' || mode === 'pill' || adapted.length === 1) return [{ text, color: c1 }]
  if (mode === 'alt_word') {
    const tokens = text.split(/(\s+)/)
    let wi = 0
    return tokens.filter(Boolean).map((tok) => {
      if (/^\s+$/.test(tok)) return { text: tok }
      const color = adapted[wi % adapted.length]!
      wi += 1
      return { text: tok, color }
    })
  }
  const chars = [...text]
  if (mode === 'alt_char') {
    let ci = 0
    return chars.map((ch) => {
      if (/\s/.test(ch)) return { text: ch }
      const color = adapted[ci % adapted.length]!
      ci += 1
      return { text: ch, color }
    })
  }
  // gradient (2 or 3 stops, every character WCAG-checked)
  const visible = chars.filter((ch) => !/\s/.test(ch)).length
  const denom = Math.max(1, visible - 1)
  let vi = 0
  return chars.map((ch) => {
    if (/\s/.test(ch)) return { text: ch }
    const col = readableOn(lerpPalette(adapted, vi / denom), isLight, surfaces)
    vi += 1
    return { text: ch, color: col }
  })
}

/** Build a frozen MessagePersona snapshot from a profile + optional per-message composer style override. */
export function personaFromProfile(
  profile: Profile,
  realHandle: string,
  styleOverride?: ChatStyle | null,
): MessagePersona {
  const cleaned = cleanChatStyle(styleOverride !== undefined ? styleOverride : profile.style)
  const activeStyle = cleaned && cleaned.paused !== true ? cleaned : undefined
  return {
    id: profile.id,
    name: profile.name,
    ...(realHandle ? { handle: realHandle } : {}),
    ...(profile.avatar ? { avatar: profile.avatar } : {}),
    color: bannerColor(profile.color),
    ...(activeStyle ? { style: activeStyle } : {}),
  }
}
