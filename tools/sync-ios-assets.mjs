#!/usr/bin/env node
/**
 * Sync canonical Rooftop graphical assets (brand PNGs rendered from SVGs, 32 default avatars,
 * 64px retina collector badges, 4 3D lootboxes, 4 ambiances, the soundbox's sounds, and the Barlow typeface) into the native SwiftUI iOS package
 * (`clients/ios/App/RooftopApp/Sources/RooftopApp/Resources`) and lock SHA-256 digests in
 * `shared/ios-assets-manifest.json`.
 *
 * Enforced offline by `tools/check-web-gate.mjs` and `shared/graphic-assets.test.ts`.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const IOS_RES = 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources'
// The typeface is also the widgets' and the share sheet's: it lives in what they share.
const IOS_FONTS = 'clients/ios/App/RooftopApp/Sources/RooftopWidgetShared/Resources/Fonts'

const sha256File = (rel) =>
  createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex')

const ensureDir = (rel) => mkdirSync(join(ROOT, rel), { recursive: true })

function renderSvg(svgRel, width, height, outRel) {
  ensureDir(dirname(outRel))
  execFileSync('rsvg-convert', [
    '-w', String(width),
    '-h', String(height),
    join(ROOT, svgRel),
    '-o', join(ROOT, outRel),
  ])
}

function probePixel(pngRel, x, y) {
  const raw = execFileSync('magick', [
    join(ROOT, pngRel),
    '-format', `%[pixel:p{${x},${y}}]`,
    'info:',
  ], { encoding: 'utf8' }).trim()
  const m = raw.match(/srgba?\((\d+),(\d+),(\d+)(?:,([0-9.]+))?\)/)
  assert.ok(m, `could not parse pixel at (${x},${y}) in ${pngRel}: ${raw}`)
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]), raw }
}

function verifyLogomarkGeometry(pngRel) {
  const corner = probePixel(pngRel, 10, 10)
  assert.ok(corner.a === 0, `${pngRel} corner (10,10) must be transparent (got ${corner.raw})`)
  const plate = probePixel(pngRel, 80, 80)
  assert.ok(plate.b > 200 && plate.r < 160, `${pngRel} plate (80,80) must be Rooftop violet (got ${plate.raw})`)
  const stem = probePixel(pngRel, 175, 340)
  assert.ok(stem.r > 240 && stem.g > 240 && stem.b > 240, `${pngRel} R stem (175,340) must be white (got ${stem.raw})`)
  const bowl = probePixel(pngRel, 252, 212)
  assert.ok(bowl.b > 200 && bowl.r < 160, `${pngRel} R bowl hole (252,212) must be hollow violet (got ${bowl.raw})`)
  const slash = probePixel(pngRel, 210, 206)
  assert.ok(slash.b > 200 && slash.r < 160, `${pngRel} roof slash (210,206) must be hollow violet (got ${slash.raw})`)
}

rmSync(join(ROOT, IOS_RES), { recursive: true, force: true })
ensureDir(IOS_RES)

const brandRenders = {}
const renders = [
  { source: 'clients/web/public/assets/rooftop-logomark.svg', dst: `${IOS_RES}/rooftop-logomark.png`, width: 512, height: 512, verifyGeometry: true },
  { source: 'clients/web/public/assets/rooftop-logo-light.svg', dst: `${IOS_RES}/rooftop-logo-light.png`, width: 980, height: 192 },
  { source: 'clients/web/public/assets/rooftop-logo-dark.svg', dst: `${IOS_RES}/rooftop-logo-dark.png`, width: 980, height: 192 },
  { source: 'clients/desktop/assets/brand/rooftop-r-glyph.svg', dst: `${IOS_RES}/rooftop-r-glyph.png`, width: 512, height: 512 },
]
for (const r of renders) {
  renderSvg(r.source, r.width, r.height, r.dst)
  if (r.verifyGeometry) verifyLogomarkGeometry(r.dst)
  brandRenders[r.dst] = {
    source: r.source,
    width: r.width,
    height: r.height,
    sourceSha256: sha256File(r.source),
    outputSha256: sha256File(r.dst),
  }
}

const directAssets = {}
const copies = []
for (let i = 0; i < 32; i++) {
  copies.push([`clients/web/public/assets/avatars/${i}.webp`, `${IOS_RES}/avatar-${i}.webp`])
}
for (const [src, dst] of [
  ['clients/desktop/assets/badges-native/early26-front-r-64px.png', `${IOS_RES}/badge-early26.png`],
  ['clients/desktop/assets/badges-native/o4b-front-64px.png', `${IOS_RES}/badge-o4b.png`],
  ['clients/desktop/assets/badges-native/werewolf-front-64px.png', `${IOS_RES}/badge-werewolf.png`],
  ['clients/desktop/assets/badges-native/early26-spin-64px.webp', `${IOS_RES}/badge-early26-spin.webp`],
  ['clients/desktop/assets/badges-native/o4b-spin-64px.webp', `${IOS_RES}/badge-o4b-spin.webp`],
  ['clients/desktop/assets/badges-native/werewolf-spin-64px.webp', `${IOS_RES}/badge-werewolf-spin.webp`],
  ['clients/web/public/assets/loot/lootbox-closed.webp', `${IOS_RES}/lootbox-closed.webp`],
  ['clients/web/public/assets/loot/lootbox-cracked.webp', `${IOS_RES}/lootbox-cracked.webp`],
  ['clients/web/public/assets/loot/lootbox-open.webp', `${IOS_RES}/lootbox-open.webp`],
  ['clients/web/public/assets/loot/lootbox-open-empty.webp', `${IOS_RES}/lootbox-open-empty.webp`],
  ...['nuit', 'crepuscule', 'pluie', 'matin'].map((id) => [`clients/web/public/assets/ambiances/${id}.webp`, `${IOS_RES}/ambiance-${id}.webp`]),
  ['shared/emoji-catalog.json', `${IOS_RES}/emoji-catalog.json`],
  ['LICENSE', `${IOS_RES}/LICENSE`],
  ['NOTICE', `${IOS_RES}/NOTICE`],
  ['LICENSES/Apache-2.0.txt', `${IOS_RES}/Apache-2.0.txt`],
  ['LICENSES/MIT.txt', `${IOS_RES}/MIT.txt`],
]) {
  copies.push([src, dst])
}

// Rooftop's own sounds of the soundbox.
for (const file of readdirSync(join(ROOT, 'clients/web/runtime/sounds/box')).filter((f) => f.endsWith('.mp3'))) {
  copies.push([`clients/web/runtime/sounds/box/${file}`, `${IOS_RES}/box-${file}`])
}
for (const [weight, name] of [[400, 'Regular'], [500, 'Medium'], [600, 'SemiBold'], [700, 'Bold']]) {
  copies.push([`clients/desktop/assets/fonts/barlow-latin-${weight}-normal.ttf`, `${IOS_FONTS}/Barlow-${name}.ttf`])
}
copies.push(['clients/desktop/assets/fonts/OFL-1.1.txt', `${IOS_FONTS}/OFL-1.1.txt`])
ensureDir(IOS_FONTS)

for (const [source, dst] of copies) {
  assert.ok(existsSync(join(ROOT, source)), `missing canonical source ${source}`)
  copyFileSync(join(ROOT, source), join(ROOT, dst))
  directAssets[dst] = { source, sha256: sha256File(dst) }
}

const managedFiles = readdirSync(join(ROOT, IOS_RES), { recursive: true, encoding: 'utf8' })
  .map((f) => `${IOS_RES}/${f.replace(/\\/g, '/')}`)
  .filter((rel) => statSync(join(ROOT, rel)).isFile())
  .sort()

const manifest = {
  version: 1,
  generator: 'node tools/sync-ios-assets.mjs',
  managedDir: IOS_RES,
  managedFiles,
  brandRenders,
  directAssets,
}

writeFileSync(join(ROOT, 'shared/ios-assets-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`ok: synced ${managedFiles.length} iOS graphic assets -> shared/ios-assets-manifest.json`)
