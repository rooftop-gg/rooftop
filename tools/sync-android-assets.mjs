#!/usr/bin/env node
/**
 * Syncs Rooftop's canonical graphical assets and typography into clients/android/app/src/main/
 * from clients/web/public/assets/ and clients/desktop/assets/, and writes clients/android/app/src/main/assets/rooftop/manifest.json
 * with SHA-256 digests locking both source files and derived raster renders.
 *
 * Usage:
 *   node tools/sync-android-assets.mjs          Sync assets and refresh manifest.json
 *   node tools/sync-android-assets.mjs --check  Verify zero drift (exits non-zero on any mismatch)
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CHECK_ONLY = process.argv.includes('--check')

const ANDROID_ASSETS = join(ROOT, 'clients/android/app/src/main/assets/rooftop')
const ANDROID_RES = join(ROOT, 'clients/android/app/src/main/res')
const ANDROID_FONTS = join(ANDROID_RES, 'font')
const MANIFEST_PATH = join(ANDROID_ASSETS, 'manifest.json')

const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')

// 1:1 byte-identical copies from canonical sources
const DIRECT_COPIES = [
  // 32 official illustrated avatars
  ...Array.from({ length: 32 }, (_, i) => ({
    src: `clients/web/public/assets/avatars/${i}.webp`,
    dst: `clients/android/app/src/main/assets/rooftop/avatars/${i}.webp`,
    category: 'avatars',
  })),
  // 4 official ambiances
  ...['crepuscule.webp', 'matin.webp', 'nuit.webp', 'pluie.webp'].map((f) => ({
    src: `clients/web/public/assets/ambiances/${f}`,
    dst: `clients/android/app/src/main/assets/rooftop/ambiances/${f}`,
    category: 'ambiances',
  })),
  // 4 official lootbox stages
  ...['lootbox-closed.webp', 'lootbox-cracked.webp', 'lootbox-open.webp', 'lootbox-open-empty.webp'].map((f) => ({
    src: `clients/web/public/assets/loot/${f}`,
    dst: `clients/android/app/src/main/assets/rooftop/loot/${f}`,
    category: 'loot',
  })),
  // 6 official collectible badges (64px crisp + animated WebP from clients/desktop/assets/badges-native)
  ...[
    'early26-front-r-64px.png', 'early26-spin-64px.webp',
    'o4b-front-64px.png', 'o4b-spin-64px.webp',
    'werewolf-front-64px.png', 'werewolf-spin-64px.webp',
  ].map((f) => ({
    src: `clients/desktop/assets/badges-native/${f}`,
    dst: `clients/android/app/src/main/assets/rooftop/badges/${f}`,
    category: 'badges',
  })),
  // 7 official Rooftop TTF fonts (Android res/font requires lowercase [a-z0-9_])
  ...[
    ['clients/desktop/assets/fonts/anton-latin-400-normal.ttf', 'clients/android/app/src/main/res/font/anton_regular.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-400-normal.ttf', 'clients/android/app/src/main/res/font/barlow_regular.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-500-normal.ttf', 'clients/android/app/src/main/res/font/barlow_medium.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-600-normal.ttf', 'clients/android/app/src/main/res/font/barlow_semibold.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-700-normal.ttf', 'clients/android/app/src/main/res/font/barlow_bold.ttf'],
    ['clients/desktop/assets/fonts/barlow-condensed-latin-500-normal.ttf', 'clients/android/app/src/main/res/font/barlow_condensed_medium.ttf'],
    ['clients/desktop/assets/fonts/barlow-condensed-latin-600-normal.ttf', 'clients/android/app/src/main/res/font/barlow_condensed_semibold.ttf'],
  ].map(([src, dst]) => ({ src, dst, category: 'fonts' })),
  // 2 canonical default notification sounds (Neutral pack, matching Web/Desktop default)
  ...[
    ['clients/web/runtime/sounds/neutral/message.mp3', 'clients/android/app/src/main/res/raw/notify_message.mp3'],
    ['clients/web/runtime/sounds/neutral/mention.mp3', 'clients/android/app/src/main/res/raw/notify_mention.mp3'],
  ].map(([src, dst]) => ({ src, dst, category: 'sounds' })),
]

// Canonical brand SVGs rasterized cleanly for high-DPI Android displays (xxxhdpi-safe)
const BRAND_RENDERS = [
  {
    src: 'clients/web/public/assets/rooftop-mark.svg',
    dst: 'clients/android/app/src/main/assets/rooftop/brand/rooftop-mark.png',
    width: 512,
    height: 512,
  },
  {
    src: 'clients/web/public/assets/rooftop-logomark.svg',
    dst: 'clients/android/app/src/main/assets/rooftop/brand/rooftop-logomark.png',
    width: 512,
    height: 512,
  },
  {
    src: 'clients/web/public/assets/rooftop-logo-light.svg',
    dst: 'clients/android/app/src/main/assets/rooftop/brand/rooftop-logo-light.png',
    width: 980,
    height: 192,
  },
  {
    src: 'clients/web/public/assets/rooftop-logo-dark.svg',
    dst: 'clients/android/app/src/main/assets/rooftop/brand/rooftop-logo-dark.png',
    width: 980,
    height: 192,
  },
]

// Dead stock Android template and obsolete audio files that must never exist in Rooftop Android
const FORBIDDEN_STOCK_FILES = [
  'clients/android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml',
  'clients/android/app/src/main/res/drawable/ic_launcher_background.xml',
  'clients/android/app/src/main/res/raw/message.ogg',
]

if (CHECK_ONLY) {
  const errors = []
  for (const forbidden of FORBIDDEN_STOCK_FILES) {
    if (existsSync(join(ROOT, forbidden))) errors.push(`Forbidden stock Android template exists: ${forbidden}`)
  }
  for (const item of DIRECT_COPIES) {
    const srcAbs = join(ROOT, item.src)
    const dstAbs = join(ROOT, item.dst)
    if (!existsSync(srcAbs)) { errors.push(`Missing canonical source: ${item.src}`); continue }
    if (!existsSync(dstAbs)) { errors.push(`Missing Android asset: ${item.dst}`); continue }
    if (sha256File(srcAbs) !== sha256File(dstAbs)) {
      errors.push(`Asset drift: ${item.dst} differs from canonical ${item.src}`)
    }
  }
  if (!existsSync(MANIFEST_PATH)) {
    errors.push('Missing clients/android/app/src/main/assets/rooftop/manifest.json')
  } else {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'))
    for (const r of BRAND_RENDERS) {
      const srcAbs = join(ROOT, r.src)
      const dstAbs = join(ROOT, r.dst)
      if (!existsSync(srcAbs)) { errors.push(`Missing canonical brand SVG: ${r.src}`); continue }
      if (!existsSync(dstAbs)) { errors.push(`Missing rendered Android brand PNG: ${r.dst}`); continue }
      const entry = manifest.brandRenders?.[r.dst]
      if (!entry) { errors.push(`Manifest missing brand entry: ${r.dst}`); continue }
      if (entry.sourceSha256 !== sha256File(srcAbs)) {
        errors.push(`Brand SVG changed without re-syncing Android: ${r.src} -> run node tools/sync-android-assets.mjs`)
      }
      if (entry.outputSha256 !== sha256File(dstAbs)) {
        errors.push(`Rendered Android brand PNG modified out-of-band: ${r.dst}`)
      }
    }
  }
  if (errors.length > 0) {
    console.error('Android graphic asset check FAILED:\n' + errors.map((e) => `  - ${e}`).join('\n'))
    process.exit(1)
  }
  console.log(`ok: ${DIRECT_COPIES.length} synced Android assets + ${BRAND_RENDERS.length} brand renders match canonical sources`)
  process.exit(0)
}

// Remove stock Android Bugdroid template leftovers if present
for (const forbidden of FORBIDDEN_STOCK_FILES) {
  const abs = join(ROOT, forbidden)
  if (existsSync(abs)) {
    unlinkSync(abs)
    console.log(`Removed stock Android template: ${forbidden}`)
  }
}

// Copy direct assets
const directManifest = {}
for (const item of DIRECT_COPIES) {
  const srcAbs = join(ROOT, item.src)
  const dstAbs = join(ROOT, item.dst)
  if (!existsSync(srcAbs)) throw new Error(`Missing canonical source: ${item.src}`)
  mkdirSync(dirname(dstAbs), { recursive: true })
  copyFileSync(srcAbs, dstAbs)
  directManifest[item.dst] = { source: item.src, category: item.category, sha256: sha256File(dstAbs) }
}

// Rasterize brand SVGs cleanly via rsvg-convert
const brandManifest = {}
for (const r of BRAND_RENDERS) {
  const srcAbs = join(ROOT, r.src)
  const dstAbs = join(ROOT, r.dst)
  if (!existsSync(srcAbs)) throw new Error(`Missing canonical brand SVG: ${r.src}`)
  mkdirSync(dirname(dstAbs), { recursive: true })
  execFileSync('rsvg-convert', ['-w', String(r.width), '-h', String(r.height), srcAbs, '-o', dstAbs])
  brandManifest[r.dst] = {
    source: r.src,
    width: r.width,
    height: r.height,
    sourceSha256: sha256File(srcAbs),
    outputSha256: sha256File(dstAbs),
  }
}

// Update monochrome Android status-bar notification icon (ic_call.xml) to preserve the real R inner counter & slash
writeFileSync(
  join(ANDROID_RES, 'drawable/ic_call.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="512"
    android:viewportHeight="512"
    android:tint="#FFFFFF">
  <path
      android:fillColor="#FFFFFF"
      android:fillType="evenOdd"
      android:pathData="M104,196 L378,86 L352,136 L376,154 L376,248 L212,324 L212,398 L140,398 L140,244 L314,174 L314,158 L140,228 L140,196 Z M212,216 L212,258 L304,216 L304,180 Z" />
  <path
      android:fillColor="#FFFFFF"
      android:pathData="M258,316 L326,282 L406,398 L314,398 Z" />
</vector>
`,
)

// Prune any unexpected stray files in synced subdirectories
const expectedBySubdir = new Map()
for (const dst of [...Object.keys(directManifest), ...Object.keys(brandManifest)]) {
  if (!dst.startsWith('clients/android/app/src/main/assets/rooftop/')) continue
  const rel = dst.slice('clients/android/app/src/main/assets/rooftop/'.length)
  const [sub, file] = rel.split('/')
  if (!expectedBySubdir.has(sub)) expectedBySubdir.set(sub, new Set())
  expectedBySubdir.get(sub).add(file)
}
for (const [sub, allowed] of expectedBySubdir) {
  const dir = join(ANDROID_ASSETS, sub)
  if (!existsSync(dir)) continue
  for (const file of readdirSync(dir)) {
    if (!allowed.has(file)) unlinkSync(join(dir, file))
  }
}

writeFileSync(
  MANIFEST_PATH,
  JSON.stringify(
    {
      generator: 'tools/sync-android-assets.mjs',
      directCount: Object.keys(directManifest).length,
      brandRenders: brandManifest,
      directAssets: directManifest,
    },
    null,
    2,
  ) + '\n',
)

console.log(`Synced ${Object.keys(directManifest).length} canonical assets + ${Object.keys(brandManifest).length} brand PNGs -> clients/android/app/src/main/`)
