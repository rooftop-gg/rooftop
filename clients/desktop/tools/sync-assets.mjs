#!/usr/bin/env node
/**
 * Syncs Rooftop's exact SVG icons (95 Lucide icons from clients/web/icons.ts), brand SVGs,
 * 8 preset avatars, 33 MP3 sound cues/soundbox starters, and decompressed TTF fonts
 * into clients/desktop/assets/ and generates clients/desktop/crates/rooftop-core/src/assets_gen.rs for 100% self-contained builds.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('../../..', import.meta.url).pathname
const nativeDir = join(root, 'clients', 'desktop')
const webDir = join(root, 'clients', 'web')
const outAssets = join(nativeDir, 'assets')

for (const sub of ['icons', 'brand', 'avatars', 'fonts']) {
  mkdirSync(join(outAssets, sub), { recursive: true })
}

// 1. Extract all Rooftop Blade SVG icons from clients/web/icons.ts
const iconsSrc = readFileSync(join(webDir, 'icons.ts'), 'utf8')
const iconRe = /^\s*"([^"]+)":\s*"((?:\\.|[^"\\])*)"/gm
const iconEntries = []
const iconNames = new Set()
let m
while ((m = iconRe.exec(iconsSrc)) !== null) {
  const name = m[1]
  iconNames.add(name)
  const inner = JSON.parse(`"${m[2]}"`)
  const isFilled = inner.includes('fill="currentColor"')
  const svg = isFilled
    ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">${inner}</svg>\n`
    : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>\n`
  const rel = `icons/${name}.svg`
  writeFileSync(join(outAssets, rel), svg)
  iconEntries.push(rel)
}
for (const file of readdirSync(join(outAssets, 'icons'))) {
  if (file.endsWith('.svg') && !iconNames.has(file.slice(0, -4))) {
    unlinkSync(join(outAssets, 'icons', file))
  }
}
console.log(`Synced ${iconEntries.length} Rooftop SVG icons`)

// 2. Copy brand SVGs
const brandFiles = [
  'rooftop-logo-dark.svg',
  'rooftop-logo-light.svg',
  'rooftop-logomark.svg',
  'rooftop-mark.svg',
  'rooftop-monogram-r.svg',
]
const brandEntries = []
for (const f of brandFiles) {
  copyFileSync(join(webDir, 'public', 'assets', f), join(outAssets, 'brand', f))
  brandEntries.push(`brand/${f}`)
}
// Extract pure monochrome R glyph (no background rect) for GPUI tinted SVG rendering
const monoSrc = readFileSync(join(webDir, 'public', 'assets', 'rooftop-monogram-r.svg'), 'utf8')
const rGlyph = monoSrc
  .replace(/<linearGradient[\s\S]*?<\/linearGradient>\s*/g, '')
  .replace(/<rect[^>]*fill="url\([^"]*\)"[^>]*\/>\s*/g, '')
writeFileSync(join(outAssets, 'brand', 'rooftop-r-glyph.svg'), rGlyph)
brandEntries.push('brand/rooftop-r-glyph.svg')
console.log(`Synced ${brandEntries.length} brand SVGs`)

// 2b. The window's own button glyphs (minimize, maximize, restore, close): only the native app draws them, so
// clients/desktop/assets/window is their one home; they are listed, not copied.
const windowEntries = readdirSync(join(outAssets, 'window')).filter((f) => f.endsWith('.svg')).sort().map((f) => `window/${f}`)
console.log(`Listed ${windowEntries.length} window button glyphs`)

// 3. Copy all preset avatars (0.webp..N.webp, numerically sorted)
const avatarSrcDir = join(webDir, 'public', 'assets', 'avatars')
const avatarFiles = readdirSync(avatarSrcDir)
  .filter((f) => /^\d+\.webp$/.test(f))
  .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
const avatarEntries = []
const avatarSet = new Set(avatarFiles)
for (const f of avatarFiles) {
  copyFileSync(join(avatarSrcDir, f), join(outAssets, 'avatars', f))
  avatarEntries.push(`avatars/${f}`)
}
for (const file of readdirSync(join(outAssets, 'avatars'))) {
  if (file.endsWith('.webp') && !avatarSet.has(file)) {
    unlinkSync(join(outAssets, 'avatars', file))
  }
}
console.log(`Synced ${avatarEntries.length} preset avatars`)

// 4. Decompress WOFF2 fonts to TTF for GPUI text_system().add_fonts() and preserve native-only TTF faces
const fontDir = join(webDir, 'public', 'assets', 'fonts')
for (const f of readdirSync(fontDir).sort()) {
  if (!f.endsWith('.woff2')) continue
  const tmpWoff = join(outAssets, 'fonts', f)
  copyFileSync(join(fontDir, f), tmpWoff)
  execFileSync('woff2_decompress', [tmpWoff], { stdio: 'ignore' })
  // Remove intermediate woff2 so only TTF stays in assets/fonts/
  execFileSync('rm', ['-f', tmpWoff])
}
const fontEntries = readdirSync(join(outAssets, 'fonts'))
  .filter((f) => f.endsWith('.ttf') && f !== 'rooftop-emoji.ttf')
  .sort()
  .map((f) => `fonts/${f}`)
console.log(`Synced ${fontEntries.length} TTF fonts`)

// 5. The UI cues and soundbox MP3s: read where the web app keeps them (one copy for both apps)
const soundEntries = []
const soundsDir = join(webDir, 'runtime', 'sounds')
for (const f of readdirSync(soundsDir).sort()) {
  if (f.endsWith('.mp3')) soundEntries.push(`sounds/${f}`)
}
for (const pack of ['rooftop', 'neutral']) {
  for (const f of readdirSync(join(soundsDir, pack)).sort()) {
    if (f.endsWith('.mp3')) soundEntries.push(`sounds/${pack}/${f}`)
  }
}
for (const f of readdirSync(join(soundsDir, 'box')).sort()) {
  if (f.endsWith('.mp3')) soundEntries.push(`sounds/box/${f}`)
}
console.log(`Listed ${soundEntries.length} MP3 sounds`)

// 6. Generate clients/desktop/crates/rooftop-core/src/assets_gen.rs
const allSvgPaths = [...iconEntries, ...brandEntries, ...windowEntries]
const lines = [
  '// Auto-generated by clients/desktop/tools/sync-assets.mjs from Rooftop source assets.',
  '// Do not hand-edit.',
  '',
  'pub const SVG_ASSETS: &[(&str, &[u8])] = &[',
  ...allSvgPaths.map((p) => `    ("${p}", include_bytes!("../../../assets/${p}")),`),
  '];',
  '',
  'pub const AVATAR_ASSETS: &[&[u8]] = &[',
  ...avatarEntries.map((p) => `    include_bytes!("../../../assets/${p}"),`),
  '];',
  '',
  'pub const FONT_ASSETS: &[&[u8]] = &[',
  ...fontEntries.map((p) => `    include_bytes!("../../../assets/${p}"),`),
  '];',
  '',
  'pub const SOUND_ASSETS: &[(&str, &[u8])] = &[',
  ...soundEntries.map((p) => {
    const key = p.slice('sounds/'.length, -'.mp3'.length)
    return `    ("${key}", include_bytes!("../../../../../clients/web/runtime/${p}")),`
  }),
  '];',
  '',
]
writeFileSync(join(nativeDir, 'crates', 'rooftop-core', 'src', 'assets_gen.rs'), lines.join('\n'))
console.log('Wrote clients/desktop/crates/rooftop-core/src/assets_gen.rs')
