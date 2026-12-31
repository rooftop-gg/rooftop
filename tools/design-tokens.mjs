#!/usr/bin/env node
// Writes shared/design/tokens.json into the four apps: web CSS, desktop Rust, iPhone Swift, Android Kotlin.
//   node tools/design-tokens.mjs           writes
//   node tools/design-tokens.mjs --check   says what is not in step, and fails (shared/design.test.ts runs it)
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const TARGETS = {
  web: 'clients/web/app/shell/palettes.css',
  desktop: 'clients/desktop/crates/rooftop-core/src/theme.rs',
  ios: 'clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/RooftopTheme.swift',
  android: 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/theme/RooftopTheme.kt',
}
const kebab = (k) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
const snake = (k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
const cap = (k) => k[0].toUpperCase() + k.slice(1)

/** The text from `start` to the first `end` after it, passed through `edit`. */
function inBlock(text, start, end, edit) {
  const from = text.indexOf(start)
  if (from < 0) throw new Error(`design tokens: « ${start} » not found`)
  const to = text.indexOf(end, from)
  if (to < 0) throw new Error(`design tokens: no end after « ${start} »`)
  return text.slice(0, from) + edit(text.slice(from, to)) + text.slice(to)
}
function swap(block, re, value, what) {
  if (!re.test(block)) throw new Error(`design tokens: ${what} not found`)
  return block.replace(re, (_, before) => before + value)
}
const region = (text, open, close, body) => inBlock(text, open, close, () => `${open}\n${body}\n`)

const CSS_BLOCK = {
  obsidian: 'html.sober, html.sober[data-theme=light] #win.login',
  onyx: 'html.sober[data-theme=dark][data-palette=onyx] {',
  sumi: 'html.sober[data-theme=dark][data-palette=sumi] {',
  ruri: 'html.sober[data-theme=dark][data-palette=ruri] {',
  hinoki: 'html.sober[data-theme=dark][data-palette=hinoki] {',
  paper: 'html.sober[data-theme=light] {',
}
// The iPhone names the same colours by what they are for.
const IOS = {
  bg: 's0', surface: 's1', surfaceElevated: 's2', surfaceHighlight: 's3', textPrimary: 't1', textSecondary: 't2', textMuted: 't3',
  accent: 'accent', accentSoft: 'accent', accentText: 'accentSoft', success: 'green', warning: 'amber', danger: 'red', dangerText: 'redHi',
}

export function render(tokens, read) {
  const out = { web: read(TARGETS.web), desktop: read(TARGETS.desktop), ios: read(TARGETS.ios), android: read(TARGETS.android) }
  for (const [id, colors] of Object.entries(tokens.color)) {
    // Web: a palette that leaves a colour out takes Obsidian's.
    out.web = inBlock(out.web, CSS_BLOCK[id], '\n  }', (block) => {
      for (const [key, hex] of Object.entries(colors)) {
        const re = new RegExp(`(--${kebab(key)}:\\s*)#[0-9A-Fa-f]{6}`)
        if (re.test(block)) block = swap(block, re, hex, key)
        else if (hex !== tokens.color.obsidian[key]) block += `\n    --${kebab(key)}: ${hex};`
      }
      return block
    })
    const desktopFrom = out.desktop.indexOf('pub fn for_palette(')
    out.desktop = out.desktop.slice(0, desktopFrom) + inBlock(out.desktop.slice(desktopFrom), `PaletteId::${cap(id)} => Self {`, '\n            },', (block) => {
      for (const [key, hex] of Object.entries(colors)) block = swap(block, new RegExp(`(\\b${snake(key)}: 0x)[0-9A-Fa-f]{6}`), hex.slice(1), `${id}.${key} (desktop)`)
      return block
    })
    out.android = inBlock(out.android, `val ${cap(id)}Palette = RooftopPalette(`, '\n)', (block) => {
      for (const [key, hex] of Object.entries(colors)) {
        if (key === 'mainHover' || key === 'chosen') continue // no mouse on a phone, and its chosen tab is s4
        block = swap(block, new RegExp(`(\\b${key} = Color\\(0xFF)[0-9A-Fa-f]{6}`), hex.slice(1), `${id}.${key} (Android)`)
      }
      return block
    })
    out.ios = inBlock(out.ios, `id: .${id},\n`, '\n            )', (block) => {
      for (const [name, key] of Object.entries(IOS)) block = swap(block, new RegExp(`(\\b${name}: Color\\(hex: 0x)[0-9A-Fa-f]{6}`), colors[key].slice(1), `${id}.${name} (iPhone)`)
      return block
    })
  }
  const rail = Object.entries(tokens.rail)
  out.web = region(out.web, '/* <rail> written by tools/design-tokens.mjs */', '    /* </rail> */', `    ${rail.map(([k, v]) => `--rail-${kebab(k)}: ${v}px;`).join(' ')}`)
  out.desktop = region(out.desktop, '// <rail> written by tools/design-tokens.mjs', '// </rail>', [
    '/// The left rail, the same on the web (`--rail-*`).', 'pub mod rail {',
    ...rail.map(([k, v]) => `    pub const ${snake(k).toUpperCase()}: f32 = ${v}.0;`), '}'].join('\n'))
  const g = tokens.glyph
  const webGlyph = [
    `--glyph-channel-type: ${g.channelType}px;`,
    `--glyph-channel-icon: ${g.channelIcon}px;`,
    `--glyph-channel-header-icon: ${g.channelHeaderIcon}px;`,
    `--glyph-emoji-inline: ${g.emojiInlineEm}em;`,
    `--glyph-emoji-react: ${g.emojiReactWeb}px;`,
    `--glyph-emoji-suggest: ${g.emojiSuggestWeb}px;`,
    `--glyph-emoji-picker: ${g.emojiPickerWeb}px;`,
  ]
  out.web = region(out.web, '/* <glyph> written by tools/design-tokens.mjs */', '    /* </glyph> */', `    ${webGlyph.join(' ')}`)
  const rustGlyph = [
    ['CHANNEL_TYPE', g.channelType],
    ['CHANNEL_ICON', g.channelIcon],
    ['CHANNEL_HEADER_ICON', g.channelHeaderIcon],
    ['EMOJI_INLINE', g.emojiInline],
    ['EMOJI_REACT', g.emojiReact],
    ['EMOJI_QUICK', g.emojiQuick],
    ['EMOJI_SUGGEST', g.emojiSuggest],
    ['EMOJI_PICKER', g.emojiPicker],
  ]
  out.desktop = region(out.desktop, '// <glyph> written by tools/design-tokens.mjs', '// </glyph>', [
    '/// Canonical channel-icon and emoji sizes, shared across all four apps (`--glyph-*`).', 'pub mod glyph {',
    ...rustGlyph.map(([k, v]) => `    pub const ${k}: f32 = ${v}.0;`), '}'].join('\n'))
  out.ios = region(out.ios, '// <glyph> written by tools/design-tokens.mjs', '// </glyph>', [
    '/// Canonical channel-icon and emoji sizes from shared/design/tokens.json.', 'public enum RooftopGlyph {',
    `    public static let channelIcon: CGFloat = ${g.channelIconMobile}`,
    `    public static let channelHeaderIcon: CGFloat = ${g.channelHeaderIcon}`,
    `    public static let emojiReact: CGFloat = ${g.emojiReact}`,
    `    public static let emojiPicker: CGFloat = ${g.emojiPickerMobile}`,
    '}'].join('\n'))
  out.android = region(out.android, '// <glyph> written by tools/design-tokens.mjs', '// </glyph>', [
    '/** Canonical channel-icon sizes from shared/design/tokens.json. */', 'object RooftopGlyph {',
    `    val channelIcon = ${g.channelIconMobile}.dp`,
    `    val channelHeaderIcon = ${g.channelHeaderIcon}.dp`,
    '}'].join('\n'))
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = (path) => readFileSync(resolve(ROOT, path), 'utf8')
  const out = render(JSON.parse(read('shared/design/tokens.json')), read)
  const off = Object.keys(TARGETS).filter((k) => out[k] !== read(TARGETS[k]))
  if (process.argv.includes('--check')) {
    if (off.length) { console.error(`Not in step with shared/design/tokens.json: ${off.map((k) => TARGETS[k]).join(', ')}\nEdit the tokens, then: node tools/design-tokens.mjs`); process.exit(1) }
  } else for (const k of off) { writeFileSync(resolve(ROOT, TARGETS[k]), out[k]); console.log(`written: ${TARGETS[k]}`) }
}
