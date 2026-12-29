import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dir, '..')
const sha256 = (rel: string): string =>
  createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex')

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function readAllFiles(dirRel: string, exts: string[]): Array<{ path: string; text: string }> {
  const dirAbs = join(ROOT, dirRel)
  if (!existsSync(dirAbs)) return []
  const out: Array<{ path: string; text: string }> = []
  for (const entry of readdirSync(dirAbs, { recursive: true, encoding: 'utf8' })) {
    if (!exts.some((ext) => entry.endsWith(ext))) continue
    const rel = join(dirRel, entry)
    out.push({ path: rel, text: readFileSync(join(ROOT, rel), 'utf8') })
  }
  return out
}

test('brand SVGs stay byte-identical between Web and Desktop and locked in Android manifest', () => {
  const brandSvgs = [
    'rooftop-logo-dark.svg',
    'rooftop-logo-light.svg',
    'rooftop-logomark.svg',
    'rooftop-mark.svg',
    'rooftop-monogram-r.svg',
  ]
  for (const name of brandSvgs) {
    const webPath = `clients/web/public/assets/${name}`
    const desktopPath = `clients/desktop/assets/brand/${name}`
    expect(existsSync(join(ROOT, webPath))).toBe(true)
    expect(existsSync(join(ROOT, desktopPath))).toBe(true)
    expect(sha256(desktopPath)).toBe(sha256(webPath))
  }

  const manifestPath = 'clients/android/app/src/main/assets/rooftop/manifest.json'
  expect(existsSync(join(ROOT, manifestPath))).toBe(true)
  const manifest = JSON.parse(readFileSync(join(ROOT, manifestPath), 'utf8'))
  const expectedBrandPngs = [
    ['clients/web/public/assets/rooftop-mark.svg', 'clients/android/app/src/main/assets/rooftop/brand/rooftop-mark.png'],
    ['clients/web/public/assets/rooftop-logomark.svg', 'clients/android/app/src/main/assets/rooftop/brand/rooftop-logomark.png'],
    ['clients/web/public/assets/rooftop-logo-light.svg', 'clients/android/app/src/main/assets/rooftop/brand/rooftop-logo-light.png'],
    ['clients/web/public/assets/rooftop-logo-dark.svg', 'clients/android/app/src/main/assets/rooftop/brand/rooftop-logo-dark.png'],
  ] as const
  for (const [srcSvg, dstPng] of expectedBrandPngs) {
    const entry = manifest.brandRenders?.[dstPng]
    expect(entry, `missing manifest entry for ${dstPng}`).toBeDefined()
    expect(entry.source).toBe(srcSvg)
    expect(entry.sourceSha256).toBe(sha256(srcSvg))
    expect(existsSync(join(ROOT, dstPng))).toBe(true)
    const raw = readFileSync(join(ROOT, dstPng))
    expect(raw.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(raw.length).toBeGreaterThan(2048)
    expect(entry.outputSha256).toBe(sha256(dstPng))
  }
})

test('all 32 illustrated preset avatars match byte-for-byte across Web, Desktop, and Android', () => {
  for (let i = 0; i < 32; i++) {
    const web = `clients/web/public/assets/avatars/${i}.webp`
    const desktop = `clients/desktop/assets/avatars/${i}.webp`
    const android = `clients/android/app/src/main/assets/rooftop/avatars/${i}.webp`
    const expected = sha256(web)
    expect(sha256(desktop)).toBe(expected)
    expect(sha256(android)).toBe(expected)
  }
})

test('all ambiances, lootbox artwork, collectible badges, and Rooftop fonts match byte-for-byte on Android', () => {
  const pairs: Array<[string, string]> = [
    ...['crepuscule.webp', 'matin.webp', 'nuit.webp', 'pluie.webp'].map(
      (f): [string, string] => [`clients/web/public/assets/ambiances/${f}`, `clients/android/app/src/main/assets/rooftop/ambiances/${f}`],
    ),
    ...['lootbox-closed.webp', 'lootbox-cracked.webp', 'lootbox-open.webp', 'lootbox-open-empty.webp'].map(
      (f): [string, string] => [`clients/web/public/assets/loot/${f}`, `clients/android/app/src/main/assets/rooftop/loot/${f}`],
    ),
    ...[
      'early26-front-r-64px.png', 'early26-spin-64px.webp',
      'o4b-front-64px.png', 'o4b-spin-64px.webp',
      'werewolf-front-64px.png', 'werewolf-spin-64px.webp',
    ].map((f): [string, string] => [`clients/desktop/assets/badges-native/${f}`, `clients/android/app/src/main/assets/rooftop/badges/${f}`]),
    ['clients/desktop/assets/fonts/anton-latin-400-normal.ttf', 'clients/android/app/src/main/res/font/anton_regular.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-400-normal.ttf', 'clients/android/app/src/main/res/font/barlow_regular.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-500-normal.ttf', 'clients/android/app/src/main/res/font/barlow_medium.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-600-normal.ttf', 'clients/android/app/src/main/res/font/barlow_semibold.ttf'],
    ['clients/desktop/assets/fonts/barlow-latin-700-normal.ttf', 'clients/android/app/src/main/res/font/barlow_bold.ttf'],
    ['clients/desktop/assets/fonts/barlow-condensed-latin-500-normal.ttf', 'clients/android/app/src/main/res/font/barlow_condensed_medium.ttf'],
    ['clients/desktop/assets/fonts/barlow-condensed-latin-600-normal.ttf', 'clients/android/app/src/main/res/font/barlow_condensed_semibold.ttf'],
  ]
  for (const [canonical, android] of pairs) {
    expect(existsSync(join(ROOT, canonical)), `missing canonical asset ${canonical}`).toBe(true)
    expect(existsSync(join(ROOT, android)), `missing Android asset ${android}`).toBe(true)
    expect(sha256(android), `SHA-256 drift on ${android}`).toBe(sha256(canonical))
  }
})

test('Android carries zero stock Bugdroid templates and real launcher PNGs across all 5 DPIs', () => {
  for (const forbidden of [
    'clients/android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml',
    'clients/android/app/src/main/res/drawable/ic_launcher_background.xml',
  ]) {
    expect(existsSync(join(ROOT, forbidden))).toBe(false)
  }

  for (const xml of readAllFiles('clients/android/app/src/main/res', ['.xml'])) {
    expect(xml.text, `stock Android Bugdroid path detected in ${xml.path}`).not.toContain('M66.94,46.02')
  }

  for (const dpi of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    for (const file of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
      const rel = `clients/android/app/src/main/res/mipmap-${dpi}/${file}`
      expect(existsSync(join(ROOT, rel)), `missing ${rel}`).toBe(true)
      const bytes = readFileSync(join(ROOT, rel))
      expect(bytes.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
      expect(bytes.length).toBeGreaterThan(1000)
    }
  }
})

test('Android Compose UI never renders notification ic_call as brand logo and binds all canonical asset categories', () => {
  const uiFiles = readAllFiles('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui', ['.kt'])
  expect(uiFiles.length).toBeGreaterThan(5)
  const combinedUi = uiFiles.map((f) => f.text).join('\n')

  for (const f of uiFiles) {
    expect(f.text, `notification icon ic_call must not be used in UI (${f.path})`).not.toContain('R.drawable.ic_call')
  }

  // Every canonical graphic asset category must be actively bound in UI code (not dead unused files)
  expect(combinedUi).toContain('RooftopAssets.BRAND_MARK')
  expect(combinedUi).toContain('RooftopAssets.avatarPresetUri')
  expect(combinedUi).toContain('RooftopAssets.lootboxUri')
  expect(combinedUi).toContain('RooftopAssets.badgeUri')
  expect(combinedUi).toContain('RooftopAssets.ambianceUri')
  expect(combinedUi).toContain('R.font.barlow_regular')
  expect(combinedUi).toContain('R.font.anton_regular')
})

test('iOS SwiftUI bundles canonical brand PNGs, 32 avatars, 64px badges, and 4 lootboxes with zero hand-drawn logos', () => {
  const manifestPath = 'shared/ios-assets-manifest.json'
  expect(existsSync(join(ROOT, manifestPath))).toBe(true)
  const manifest = JSON.parse(readFileSync(join(ROOT, manifestPath), 'utf8'))

  for (const [dst, meta] of Object.entries(manifest.brandRenders || {}) as Array<[string, { source: string; sourceSha256: string; outputSha256: string }]>) {
    expect(existsSync(join(ROOT, meta.source))).toBe(true)
    expect(existsSync(join(ROOT, dst))).toBe(true)
    expect(sha256(meta.source)).toBe(meta.sourceSha256)
    expect(sha256(dst)).toBe(meta.outputSha256)
    const raw = readFileSync(join(ROOT, dst))
    expect(raw.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
    expect(raw.length).toBeGreaterThan(2048)
  }

  for (let i = 0; i < 32; i++) {
    expect(sha256(`clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/avatar-${i}.webp`)).toBe(sha256(`clients/web/public/assets/avatars/${i}.webp`))
  }
  for (const [src, dst] of [
    ['clients/desktop/assets/badges-native/early26-front-r-64px.png', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/badge-early26.png'],
    ['clients/desktop/assets/badges-native/o4b-front-64px.png', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/badge-o4b.png'],
    ['clients/desktop/assets/badges-native/werewolf-front-64px.png', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/badge-werewolf.png'],
    ['clients/web/public/assets/loot/lootbox-closed.webp', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/lootbox-closed.webp'],
    ['clients/web/public/assets/loot/lootbox-cracked.webp', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/lootbox-cracked.webp'],
    ['clients/web/public/assets/loot/lootbox-open.webp', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/lootbox-open.webp'],
    ['clients/web/public/assets/loot/lootbox-open-empty.webp', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/lootbox-open-empty.webp'],
    ...['nuit', 'crepuscule', 'pluie', 'matin'].map((id) => [`clients/web/public/assets/ambiances/${id}.webp`, `clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/ambiance-${id}.webp`] as const),
  ] as const) {
    expect(sha256(dst)).toBe(sha256(src))
  }

  const swiftFiles = readAllFiles('clients/ios/App/RooftopApp/Sources', ['.swift'])
  expect(swiftFiles.length).toBeGreaterThan(10)
  for (const f of swiftFiles) {
    expect(f.text, `hand-drawn logo polygon forbidden in ${f.path}`).not.toMatch(/\bRooftopPolygonShape\b|\(104,\s*196\)|\(378,\s*86\)/)
  }
})
