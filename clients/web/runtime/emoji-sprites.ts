/**
 * Cross-platform Rooftop DA emoji sprite renderer for Web, iOS, and Android.
 *
 * Mirrors the exact order of `shared/emoji-catalog.json` (`EMOJI_CATEGORIES`), where each of the
 * 9 Apple categories compiles into one compact WebP sprite sheet (`assets/emojis/cat-0.webp` ..
 * `cat-8.webp`) laid out in a 16-column grid (`EMOJI_SPRITE_COLS`), plus 5 lazy-loaded Fitzpatrick
 * skin-tone sheets (`assets/emojis/skin-0.webp` .. `skin-4.webp`) sharing `cat-1` coordinates. The
 * emoji one meets all the time are drawn from `often.webp`, a small copy of theirs (`OFTEN`).
 *
 * Uses `<img class="rt-emoji" alt="😂" src="1x1-transparent-gif">` with percentage CSS sprite
 * positioning so:
 * - Safari/iOS/Android/Chrome/Firefox NEVER leak OS native emoji bitmaps behind the sprite
 * - Selecting & copying text preserves the exact original Unicode emoji via `img.alt`
 * - Respects UTS #51 text-presentation defaults in prose (`♥ ✔ ☀ ▶ ↔ ⚠ ♟ ‼ © ® ™` stay crisp text
 *   unless explicitly emoji-qualified with U+FE0F)
 * - Preserves real Fitzpatrick 5-tone skin variants (and leaves unsupported multi-tone sequences
 *   untouched rather than silently downgrading them to yellow)
 */
import { EMOJI_CATEGORIES, OFTEN } from './emoji'

export const EMOJI_SPRITE_COLS = 16
/** Bump whenever compiled WebP sprite sheets change so immutable browser caches bust immediately. */
export const EMOJI_SPRITE_VERSION = 3

/** 1x1 transparent GIF so <img> draws only the CSS background sprite while keeping native alt copy-paste. */
const TRANSPARENT_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** A cell of a sheet, and how many rows that sheet has. */
export interface SpritePlace {
  readonly col: number
  readonly row: number
  readonly rows: number
}
export interface EmojiSpriteSlot extends SpritePlace {
  readonly cat: number
  /** Fitzpatrick skin-tone sheet index (`0` = U+1F3FB Light .. `4` = U+1F3FF Dark), omitted for yellow base. */
  readonly skin?: number
}

const SKIN_TONE_RE = /[\u{1F3FB}-\u{1F3FF}]/gu
const VARIATION_FE0F_RE = /\uFE0F/g

/** Exact 7 uniform-two-tone ZWJ couples in Unicode 16.0 where both people take the same modifier. */
const UNIFORM_TWO_TONE_GLYPHS = new Set<string>([
  '🧑‍🤝‍🧑',
  '👩‍❤‍💋‍👨', '👨‍❤‍💋‍👨', '👩‍❤‍💋‍👩',
  '👩‍❤‍👨', '👨‍❤‍👨', '👩‍❤‍👩',
])

/** Exact 63 entries in Apple category 1 (`people`) that do NOT take Fitzpatrick skin tones in Unicode 16.0. */
const NON_SKIN_CAT1_GLYPHS = new Set<string>([
  '🦾', '🦿', '🧠', '🫀', '🫁', '🦷', '🦴', '👀', '👁', '👅', '👄', '🫦',
  '🧞', '🧞‍♂', '🧞‍♀', '🧟', '🧟‍♂', '🧟‍♀', '🧌', '👯', '👯‍♂', '👯‍♀',
  '🤺', '⛷', '🤼', '🤼‍♂', '🤼‍♀',
  '👨‍👩‍👦', '👨‍👩‍👧', '👨‍👩‍👧‍👦', '👨‍👩‍👦‍👦', '👨‍👩‍👧‍👧',
  '👨‍👨‍👦', '👨‍👨‍👧', '👨‍👨‍👧‍👦', '👨‍👨‍👦‍👦', '👨‍👨‍👧‍👧',
  '👩‍👩‍👦', '👩‍👩‍👧', '👩‍👩‍👧‍👦', '👩‍👩‍👦‍👦', '👩‍👩‍👧‍👧',
  '👨‍👦', '👨‍👦‍👦', '👨‍👧', '👨‍👧‍👦', '👨‍👧‍👧',
  '👩‍👦', '👩‍👦‍👦', '👩‍👧', '👩‍👧‍👦', '👩‍👧‍👧',
  '🗣', '👤', '👥', '🫂', '👪', '🧑‍🧑‍🧒', '🧑‍🧑‍🧒‍🧒', '🧑‍🧒', '🧑‍🧒‍🧒', '👣', '🫆',
])

/**
 * Matches any Unicode 16.0 emoji sequence longest-first:
 * 1. Subdivision tag flags (e.g. 🏴󠁧󠁢󠁥󠁮󠁧󠁿)
 * 2. Regional Indicator country flag pairs (e.g. 🇫🇷)
 * 3. Keycap sequences (0-9, #, * + optional FE0F + U+20E3)
 * 4. ZWJ / Extended_Pictographic sequences (with optional FE0F / skin tone modifier)
 * 5. Standalone BMP trademark/copyright symbols (© ® ™)
 */
export const UNICODE_EMOJI_RE =
  /(?:\u{1F3F4}[\u{E0061}-\u{E007A}]+\u{E007F}|[\u{1F1E6}-\u{1F1FF}]{2}|[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?(?:\u200D(?:\p{Extended_Pictographic}|[\u2640\u2642\u2695\u2696\u2708\u2764\u27A1\u2194\u2195])(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?)*|[\u00A9\u00AE\u2122]\uFE0F?)/gu

/** Quick bailout check before running full Unicode property regex on pure ASCII strings. */
const MAY_HAVE_EMOJI_RE = /[^\x20-\x7E\r\n\t]|\u20E3/

const SLOT_BY_GLYPH = new Map<string, EmojiSpriteSlot>()
const SKIN_TONE_BASE_SLOTS = new Map<string, EmojiSpriteSlot>()
/** Single-base codepoints whose UTS #51 default presentation is TEXT (require U+FE0F in free prose). */
const TEXT_PRESENTATION_BASE = new Set<string>()

for (let catIdx = 0; catIdx < EMOJI_CATEGORIES.length; catIdx += 1) {
  const cat = EMOJI_CATEGORIES[catIdx]!
  const rows = Math.max(1, Math.ceil(cat.emojis.length / EMOJI_SPRITE_COLS))
  for (let idx = 0; idx < cat.emojis.length; idx += 1) {
    const glyph = cat.emojis[idx]!.glyph
    const slot: EmojiSpriteSlot = {
      cat: catIdx,
      col: idx % EMOJI_SPRITE_COLS,
      row: Math.floor(idx / EMOJI_SPRITE_COLS),
      rows,
    }
    if (!SLOT_BY_GLYPH.has(glyph)) SLOT_BY_GLYPH.set(glyph, slot)
    const stripped = glyph.replace(VARIATION_FE0F_RE, '')
    if (stripped && !SLOT_BY_GLYPH.has(stripped)) SLOT_BY_GLYPH.set(stripped, slot)

    // Catalog entries are Unicode 16.0 fully-qualified: single-codepoint entries ending with FE0F
    // match the exact UTS #51 Emoji_Presentation=No (text-default) set (207 symbols).
    if (glyph.endsWith('\uFE0F') && !glyph.includes('\u200D') && !glyph.includes('\u20E3') && [...stripped].length === 1) {
      TEXT_PRESENTATION_BASE.add(stripped)
    }

    if (catIdx === 1 && !NON_SKIN_CAT1_GLYPHS.has(stripped)) {
      SKIN_TONE_BASE_SLOTS.set(stripped, slot)
    }
  }
}

/** Where the emoji met all the time are in the small sheet, by their place in the big ones. */
const OFTEN_ROWS = Math.ceil(OFTEN.length / EMOJI_SPRITE_COLS)
const OFTEN_PLACES = new Map(OFTEN.map((glyph, idx) => [SLOT_BY_GLYPH.get(glyph), { col: idx % EMOJI_SPRITE_COLS, row: Math.floor(idx / EMOJI_SPRITE_COLS), rows: OFTEN_ROWS }]))
/** Its place in `often.webp`, when it has one. A skin tone never does: its slot is its own. */
export const oftenPlace = (slot: EmojiSpriteSlot): SpritePlace | undefined => OFTEN_PLACES.get(slot)

let sheetsInitialized = false
const boundSkinSheets = new Set<number>()

function resolveAssetPath(asset: string): string {
  if (typeof document === 'undefined') return asset
  const baseEl = document.querySelector<HTMLBaseElement>('base[href]')
  if (baseEl?.href) return new URL(asset, baseEl.href).href
  const p = typeof location !== 'undefined' ? location.pathname : '/'
  const origin = typeof location !== 'undefined' ? location.origin : ''
  const rootPath = p === '/app' || p.startsWith('/app/') ? '/app/' : '/'
  return origin ? new URL(asset, `${origin}${rootPath}`).href : asset
}

export function resolveEmojiSheetUrl(catIdx: number): string {
  return resolveAssetPath(`assets/emojis/cat-${catIdx}.webp?v=${EMOJI_SPRITE_VERSION}`)
}

export function resolveEmojiSkinSheetUrl(toneIdx: number): string {
  return resolveAssetPath(`assets/emojis/skin-${toneIdx}.webp?v=${EMOJI_SPRITE_VERSION}`)
}

/** Bind `--rt-es-0..8` CSS variables once on `<html>` with route-safe URLs. */
export function ensureEmojiSheetsBound(): void {
  if (sheetsInitialized || typeof document === 'undefined') return
  sheetsInitialized = true
  const style = document.documentElement.style
  for (let i = 0; i < EMOJI_CATEGORIES.length; i += 1) {
    style.setProperty(`--rt-es-${i}`, `url("${resolveEmojiSheetUrl(i)}")`)
  }
  style.setProperty('--rt-es-often', `url("${resolveAssetPath(`assets/emojis/often.webp?v=${EMOJI_SPRITE_VERSION}`)}")`)
}

/** Lazily bind `--rt-sk-<toneIdx>` on `<html>` the first time a toned emoji of that tone renders. */
export function ensureEmojiSkinSheetBound(toneIdx: number): void {
  if (boundSkinSheets.has(toneIdx) || typeof document === 'undefined') return
  boundSkinSheets.add(toneIdx)
  document.documentElement.style.setProperty(`--rt-sk-${toneIdx}`, `url("${resolveEmojiSkinSheetUrl(toneIdx)}")`)
}

/** Return true when `raw` in free-form prose has UTS #51 text default and lacks emoji qualification. */
function isUnqualifiedTextPresentation(raw: string): boolean {
  if (raw.includes('\uFE0F') || raw.includes('\u200D') || raw.includes('\u20E3')) return false
  SKIN_TONE_RE.lastIndex = 0
  if (SKIN_TONE_RE.test(raw)) return false
  return TEXT_PRESENTATION_BASE.has(raw)
}

/**
 * Resolve a Unicode emoji to its Rooftop DA sprite slot.
 * Preserves real Fitzpatrick 5-tone skin variants (`skin: 0..4`) and returns `undefined` for
 * unsupported mixed multi-tone sequences (e.g. `👩🏻‍🤝‍👨🏿`) rather than downgrading them to yellow.
 */
export function lookupRooftopEmoji(glyph: string): EmojiSpriteSlot | undefined {
  if (!glyph) return undefined
  const direct = SLOT_BY_GLYPH.get(glyph)
  if (direct) return direct
  const noFe0f = glyph.replace(VARIATION_FE0F_RE, '')
  const byNoFe0f = SLOT_BY_GLYPH.get(noFe0f)
  if (byNoFe0f) return byNoFe0f

  // Real Fitzpatrick 5-tone lookup: enforce exact RGI tone positions matching rooftop-emoji.ttf GSUB.
  const chars = [...noFe0f]
  const tonePositions: number[] = []
  let firstToneCp = 0
  for (let i = 0; i < chars.length; i += 1) {
    const cp = chars[i]!.codePointAt(0)!
    if (cp >= 0x1f3fb && cp <= 0x1f3ff) {
      if (firstToneCp === 0) firstToneCp = cp
      else if (cp !== firstToneCp) return undefined // mixed multi-tone (e.g. 👩🏻‍🤝‍👨🏿): preserve untouched
      tonePositions.push(i)
    }
  }
  if (tonePositions.length > 0) {
    const base = chars.filter((_, i) => !tonePositions.includes(i)).join('')
    const baseSlot = SKIN_TONE_BASE_SLOTS.get(base)
    if (!baseSlot) return undefined
    const isUniformTwoTone = UNIFORM_TWO_TONE_GLYPHS.has(base)
    const validPlacement = isUniformTwoTone
      ? tonePositions.length === 2 && tonePositions[0] === 1 && tonePositions[1] === chars.length - 1
      : tonePositions.length === 1 && tonePositions[0] === 1
    if (!validPlacement) return undefined
    return {
      cat: baseSlot.cat,
      col: baseSlot.col,
      row: baseSlot.row,
      rows: baseSlot.rows,
      skin: firstToneCp - 0x1f3fb,
    }
  }
  return undefined
}

/** Total unique base entries covered by the sprite index (for tests/diagnostics). */
export function rooftopEmojiCatalogCount(): number {
  let n = 0
  for (const cat of EMOJI_CATEGORIES) n += cat.emojis.length
  return n
}

/** Total skin-toneable People & Body base entries with real 5-tone Fitzpatrick sprites. */
export function rooftopSkinToneBaseCount(): number {
  return SKIN_TONE_BASE_SLOTS.size
}

/** Compute scale-independent CSS background-size and background-position percentages for a sprite cell. */
export function spriteBackgroundStyle(slot: SpritePlace): { size: string; pos: string } {
  const xPct = (slot.col / (EMOJI_SPRITE_COLS - 1)) * 100
  const yPct = slot.rows > 1 ? (slot.row / (slot.rows - 1)) * 100 : 0
  return {
    size: `${EMOJI_SPRITE_COLS * 100}% ${slot.rows * 100}%`,
    pos: `${xPct.toFixed(4)}% ${yPct.toFixed(4)}%`,
  }
}

/** Build a crisp Rooftop DA sprite `<img>` for one Unicode emoji, preserving native Unicode copy-paste via `alt`. */
export function rooftopEmojiImg(glyph: string, extraCls = ''): HTMLImageElement | null {
  const slot = lookupRooftopEmoji(glyph)
  if (!slot) return null
  ensureEmojiSheetsBound()
  if (slot.skin !== undefined) ensureEmojiSkinSheetBound(slot.skin)
  const sheetCls = slot.skin !== undefined ? `rt-sk-${slot.skin}` : `rt-es-${slot.cat}`
  const img = document.createElement('img')
  img.className = extraCls ? `rt-emoji ${sheetCls} ${extraCls}` : `rt-emoji ${sheetCls}`
  img.src = TRANSPARENT_PIXEL
  img.alt = glyph
  img.draggable = false
  img.decoding = 'async'
  const often = oftenPlace(slot)
  // In place of the sheet its class names, which the browser then has no reason to fetch.
  if (often) img.style.backgroundImage = 'var(--rt-es-often)'
  const bg = spriteBackgroundStyle(often ?? slot)
  img.style.backgroundSize = bg.size
  img.style.backgroundPosition = bg.pos
  return img
}

/** Return a Rooftop DA sprite `<img>` when covered, or a plain text node otherwise. */
export function rooftopEmojiNode(glyph: string, extraCls = ''): HTMLImageElement | Text {
  return rooftopEmojiImg(glyph, extraCls) ?? document.createTextNode(glyph)
}

/** Split arbitrary text into plain string segments and Rooftop DA emoji sprite `<img>` nodes. */
export function replaceEmojisInText(text: string, extraCls = ''): (string | HTMLElement)[] {
  if (!text || !MAY_HAVE_EMOJI_RE.test(text)) return [text]
  UNICODE_EMOJI_RE.lastIndex = 0
  const out: (string | HTMLElement)[] = []
  let at = 0
  let match: RegExpExecArray | null
  while ((match = UNICODE_EMOJI_RE.exec(text)) !== null) {
    const raw = match[0]
    if (isUnqualifiedTextPresentation(raw)) continue
    const img = rooftopEmojiImg(raw, extraCls)
    if (!img) continue
    if (match.index > at) out.push(text.slice(at, match.index))
    out.push(img)
    at = match.index + raw.length
  }
  if (at === 0) return [text]
  if (at < text.length) out.push(text.slice(at))
  return out
}

/** Pure tokenizer (DOM-free, unit-testable) returning text runs and matched emoji slots. */
export function tokenizeEmojis(text: string): Array<{ kind: 'text'; text: string } | { kind: 'emoji'; glyph: string; slot: EmojiSpriteSlot }> {
  if (!text || !MAY_HAVE_EMOJI_RE.test(text)) return [{ kind: 'text', text }]
  UNICODE_EMOJI_RE.lastIndex = 0
  const out: Array<{ kind: 'text'; text: string } | { kind: 'emoji'; glyph: string; slot: EmojiSpriteSlot }> = []
  let at = 0
  let match: RegExpExecArray | null
  while ((match = UNICODE_EMOJI_RE.exec(text)) !== null) {
    const raw = match[0]
    if (isUnqualifiedTextPresentation(raw)) continue
    const slot = lookupRooftopEmoji(raw)
    if (!slot) continue
    if (match.index > at) out.push({ kind: 'text', text: text.slice(at, match.index) })
    out.push({ kind: 'emoji', glyph: raw, slot })
    at = match.index + raw.length
  }
  if (at === 0) return [{ kind: 'text', text }]
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) })
  return out
}

/** Replace an element's contents with text where all Unicode emojis render as Rooftop DA sprites. */
export function setEmojiText(el: HTMLElement, text: string, extraCls = ''): void {
  const parts = replaceEmojisInText(text, extraCls)
  if (parts.length === 1 && typeof parts[0] === 'string') {
    el.textContent = parts[0]
  } else {
    el.replaceChildren(...parts)
  }
}
