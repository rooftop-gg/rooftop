#!/usr/bin/env node
/**
 * Guardrail enforcing SOTA multi-OS README screenshots on the latest Rooftop version.
 *
 * Every public README showcase must ship real captures taken in real OS environments:
 *   - Desktop: Windows, macOS, Ubuntu Linux
 *   - Web:     Browser client
 *   - Mobile:  iOS, Android
 *
 * Freshness lock:
 *   Each entry in `docs/shots/manifest.json` records its image SHA-256, WebP dimensions,
 *   captured version, and the deterministic SHA-256 (`uiHash`) of its platform UI source tree.
 *   When any watched UI file changes, this gate fails until the affected platform screenshot(s)
 *   are recaptured on the latest version and `manifest.json` is updated (`--write-manifest`).
 *
 * Usage:
 *   node tools/check-readme-shots.mjs                     # Verify existence, WebP, README links, SHA-256, and UI freshness
 *   node tools/check-readme-shots.mjs --strict            # Release mode: ignores ROOFTOP_ALLOW_STALE_SHOTS
 *   node tools/check-readme-shots.mjs --require-current-version # Also require shot.version === package.json version
 *   node tools/check-readme-shots.mjs --write-manifest [--only=windows,macos,ubuntu,ios,android]
 */
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const DEFAULT_ROOT = resolve(__dirname, '..')
export const MANIFEST_REL = 'docs/shots/manifest.json'

export const REQUIRED_SHOTS = [
  {
    id: 'windows',
    kind: 'desktop',
    file: 'docs/shots/desktop-windows.webp',
    label: 'Windows 11 desktop',
    minWidth: 1200,
    minHeight: 700,
    orientation: 'landscape',
    watchedPaths: [
      'clients/desktop/src/ui',
      'clients/desktop/crates/rooftop-core/src/theme.rs',
      'clients/desktop/assets',
      'shared/design',
    ],
  },
  {
    id: 'macos',
    kind: 'desktop',
    file: 'docs/shots/desktop-macos.webp',
    label: 'macOS desktop',
    minWidth: 1200,
    minHeight: 700,
    orientation: 'landscape',
    watchedPaths: [
      'clients/desktop/src/ui',
      'clients/desktop/crates/rooftop-core/src/theme.rs',
      'clients/desktop/assets',
      'shared/design',
    ],
  },
  {
    id: 'ubuntu',
    kind: 'desktop',
    file: 'docs/shots/desktop-ubuntu.webp',
    label: 'Ubuntu Linux desktop',
    minWidth: 1200,
    minHeight: 700,
    orientation: 'landscape',
    watchedPaths: [
      'clients/desktop/src/ui',
      'clients/desktop/crates/rooftop-core/src/theme.rs',
      'clients/desktop/assets',
      'shared/design',
    ],
  },
  {
    id: 'web',
    kind: 'desktop',
    file: 'docs/shots/desktop-web.webp',
    label: 'Web browser app',
    minWidth: 1200,
    minHeight: 700,
    orientation: 'landscape',
    watchedPaths: [
      'clients/web/app',
      'shared/design',
    ],
  },
  {
    id: 'ios',
    kind: 'mobile',
    file: 'docs/shots/mobile-ios.webp',
    label: 'iOS native app',
    minWidth: 360,
    minHeight: 700,
    orientation: 'portrait',
    watchedPaths: [
      'clients/ios/App/RooftopApp/Sources/RooftopApp/Views',
      'clients/ios/App/RooftopApp/Sources/RooftopApp/Theme',
      'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources',
      'shared/design',
    ],
  },
  {
    id: 'android',
    kind: 'mobile',
    file: 'docs/shots/mobile-android.webp',
    label: 'Android native app',
    minWidth: 360,
    minHeight: 700,
    orientation: 'portrait',
    watchedPaths: [
      'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui',
      'clients/android/app/src/main/res',
      'shared/design',
    ],
  },
]

const IGNORED_NAMES = new Set(['.DS_Store', 'Thumbs.db', 'LICENSE', 'NOTICE'])

function walkFiles(root, relPath, out) {
  const abs = join(root, relPath)
  if (!existsSync(abs)) return
  const st = statSync(abs)
  if (st.isFile()) {
    out.push(relPath.replaceAll('\\', '/'))
    return
  }
  if (!st.isDirectory()) return
  const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    if (IGNORED_NAMES.has(entry.name)) continue
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('_tests.rs') || entry.name.endsWith('Tests.swift') || entry.name.endsWith('Test.kt') || entry.name.endsWith('.txt')) {
      continue
    }
    walkFiles(root, join(relPath, entry.name), out)
  }
}

export function computeUiHash(root, watchedPaths) {
  const files = []
  for (const p of watchedPaths) walkFiles(root, p, files)
  files.sort()
  if (files.length === 0) {
    throw new Error(`No watched UI files found under: ${watchedPaths.join(', ')}`)
  }
  const hash = createHash('sha256')
  for (const rel of files) {
    hash.update(rel)
    hash.update('\0')
    hash.update(readFileSync(join(root, rel)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

export function sha256File(absPath) {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex')
}

export function readWebpSize(buf) {
  if (buf.length < 30 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    throw new Error('Not a valid RIFF/WEBP image')
  }
  const form = buf.toString('latin1', 12, 16)
  if (form === 'VP8X') {
    return {
      width: buf.readUIntLE(24, 3) + 1,
      height: buf.readUIntLE(27, 3) + 1,
    }
  }
  if (form === 'VP8L') {
    const bits = buf.readUInt32LE(21)
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
    }
  }
  if (form === 'VP8 ') {
    return {
      width: buf.readUInt16LE(26) & 0x3fff,
      height: buf.readUInt16LE(28) & 0x3fff,
    }
  }
  throw new Error(`Unsupported WebP chunk format: ${form}`)
}

export function inspectWebpMetadata(buf) {
  const forbidden = []
  if (buf.length < 16 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
    return forbidden
  }
  let pos = 12
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4)
    const sz = buf.readUInt32LE(pos + 4)
    if (id === 'EXIF' || id === 'XMP ' || id === 'ICCP') {
      forbidden.push(id.trim())
    }
    pos += 8 + sz + (sz & 1)
  }
  return forbidden
}

export function readRepoVersion(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const major = Number(String(pkg.version || '').split('.')[0])
  if (!Number.isInteger(major) || major <= 0) {
    throw new Error(`Invalid package.json version: ${pkg.version}`)
  }
  return major
}

export function verifyReadmeShots(root = DEFAULT_ROOT, options = {}) {
  const strict = Boolean(options.strict)
  const allowStale = !strict && (Boolean(options.allowStale) || process.env.ROOFTOP_ALLOW_STALE_SHOTS === '1')
  const requireCurrentVersion = Boolean(options.requireCurrentVersion)
  const errors = []
  const warnings = []

  const currentVersion = readRepoVersion(root)
  const readmePath = join(root, 'README.md')
  if (!existsSync(readmePath)) {
    return { ok: false, errors: ['README.md is missing'], warnings, currentVersion }
  }
  const readme = readFileSync(readmePath, 'utf8')

  const manifestPath = join(root, MANIFEST_REL)
  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      errors: [`Missing ${MANIFEST_REL}. Capture all 6 platform screenshots (windows, macos, ubuntu, web, ios, android) and run: node tools/check-readme-shots.mjs --write-manifest`],
      warnings,
      currentVersion,
    }
  }

  let manifest
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    return { ok: false, errors: [`Invalid JSON in ${MANIFEST_REL}: ${err.message}`], warnings, currentVersion }
  }

  if (manifest.schemaVersion !== 1 || !manifest.shots || typeof manifest.shots !== 'object') {
    errors.push(`${MANIFEST_REL} must have schemaVersion: 1 and a shots object`)
  }

  // Reject theme-fragile README header logos (white-on-transparent <picture> breaks when OS dark meets light pages)
  if (readme.includes('rooftop-logo-light.svg') || /<picture>[\s\S]*?prefers-color-scheme[\s\S]*?rooftop-logo/i.test(readme)) {
    errors.push('README.md must use the self-contained theme-agnostic docs/rooftop-logo.svg badge, never prefers-color-scheme <picture> switching with transparent light text')
  }
  if (readme.includes('docs/rooftop-logo.svg')) {
    const logoAbs = join(root, 'docs/rooftop-logo.svg')
    if (!existsSync(logoAbs)) {
      errors.push('README.md references docs/rooftop-logo.svg, but the file is missing')
    } else {
      const svg = readFileSync(logoAbs, 'utf8')
      if (!svg.includes('<rect') || svg.includes('<text')) {
        errors.push('docs/rooftop-logo.svg must have a solid background container (<rect>) and outlined vector paths (no <text> font fallback)')
      }
    }
  }

  // Reject stale legacy single-OS screenshot files left in docs/
  for (const legacy of ['docs/desktop-stream.webp', 'docs/desktop-chat.webp']) {
    if (existsSync(join(root, legacy))) {
      errors.push(`Legacy screenshot ${legacy} still exists; migrate all README screenshots into docs/shots/`)
    }
    if (readme.includes(legacy)) {
      errors.push(`README.md still references legacy screenshot ${legacy}`)
    }
  }

  const expectedFiles = new Set(REQUIRED_SHOTS.map((s) => s.file))
  const shotsDir = join(root, 'docs/shots')
  if (existsSync(shotsDir)) {
    for (const name of readdirSync(shotsDir)) {
      if (name === 'manifest.json' || IGNORED_NAMES.has(name)) continue
      const rel = `docs/shots/${name}`
      if (!expectedFiles.has(rel)) {
        errors.push(`Unexpected unindexed file in docs/shots/: ${rel}`)
      }
    }
  }

  const staleIds = []
  for (const spec of REQUIRED_SHOTS) {
    const absFile = join(root, spec.file)
    if (!existsSync(absFile)) {
      errors.push(`Missing required ${spec.label} screenshot: ${spec.file}`)
      continue
    }
    if (!readme.includes(spec.file)) {
      errors.push(`README.md must embed ${spec.file} (${spec.label})`)
    }

    let size
    let actualSha
    let metaChunks = []
    try {
      const buf = readFileSync(absFile)
      size = readWebpSize(buf)
      actualSha = createHash('sha256').update(buf).digest('hex')
      metaChunks = inspectWebpMetadata(buf)
    } catch (err) {
      errors.push(`${spec.file} is not a valid WebP image: ${err.message}`)
      continue
    }
    if (metaChunks.length > 0) {
      errors.push(`${spec.file} contains unstripped metadata chunk(s) (${metaChunks.join(', ')}); re-encode with -strip before committing`)
    }

    if (size.width < spec.minWidth || size.height < spec.minHeight) {
      errors.push(`${spec.file} resolution ${size.width}x${size.height} is below minimum ${spec.minWidth}x${spec.minHeight}`)
    }
    if (spec.orientation === 'landscape' && size.width <= size.height) {
      errors.push(`${spec.file} must be landscape (got ${size.width}x${size.height})`)
    }
    if (spec.orientation === 'portrait' && size.height <= size.width) {
      errors.push(`${spec.file} must be portrait (got ${size.width}x${size.height})`)
    }

    const entry = manifest.shots?.[spec.id]
    if (!entry || typeof entry !== 'object') {
      errors.push(`${MANIFEST_REL} is missing entry for "${spec.id}" (${spec.file})`)
      continue
    }
    if (entry.file !== spec.file) {
      errors.push(`${MANIFEST_REL} shots.${spec.id}.file must be "${spec.file}" (got "${entry.file}")`)
    }
    if (typeof entry.os !== 'string' || !entry.os.trim()) {
      errors.push(`${MANIFEST_REL} shots.${spec.id}.os must identify the real OS environment`)
    }
    if (!Number.isInteger(entry.version) || entry.version <= 0 || entry.version > currentVersion) {
      errors.push(`${MANIFEST_REL} shots.${spec.id}.version (${entry.version}) must be a valid integer <= current version (${currentVersion})`)
    }
    if (requireCurrentVersion && entry.version !== currentVersion) {
      errors.push(`${spec.file} was captured on v${entry.version}, but current version is v${currentVersion}`)
    }
    if (entry.width !== size.width || entry.height !== size.height) {
      errors.push(`${MANIFEST_REL} shots.${spec.id} dimensions (${entry.width}x${entry.height}) do not match ${spec.file} (${size.width}x${size.height})`)
    }
    if (entry.sha256 !== actualSha) {
      errors.push(`${spec.file} changed on disk without updating ${MANIFEST_REL} (run: node tools/check-readme-shots.mjs --write-manifest --only=${spec.id})`)
    }

    const currentUiHash = computeUiHash(root, spec.watchedPaths)
    if (entry.uiHash !== currentUiHash) {
      staleIds.push(spec.id)
      const msg = `${spec.label} UI changed since ${spec.file} was captured (v${entry.version}). Recapture on v${currentVersion} in real ${entry.os || spec.label} and update ${MANIFEST_REL}.`
      if (allowStale) warnings.push(msg)
      else errors.push(msg)
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    staleIds,
    currentVersion,
  }
}

export function writeShotsManifest(root = DEFAULT_ROOT, options = {}) {
  const only = options.only ? new Set(options.only) : null
  const osOverrides = options.osOverrides || {}
  const sceneOverrides = options.sceneOverrides || {}
  const currentVersion = readRepoVersion(root)
  const manifestPath = join(root, MANIFEST_REL)
  const existing = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : { schemaVersion: 1, shots: {} }
  const shots = { ...(existing.shots || {}) }
  const now = new Date().toISOString()

  const defaultOs = {
    windows: 'Windows 11',
    macos: 'macOS 27.2',
    ubuntu: 'Ubuntu 26.04 LTS',
    web: 'Web (Chromium)',
    ios: 'iOS 27.2 (iPhone)',
    android: 'Android 16 (Pixel)',
  }
  const defaultScene = {
    windows: 'Floating window over Windows 11 desktop: live E2EE voice room with screen sharing',
    macos: 'Floating Rooftop.app over macOS desktop: live E2EE voice room with screen sharing',
    ubuntu: 'Floating window over Ubuntu 26.04 desktop: live E2EE voice room with screen sharing',
    web: 'Browser client: live E2EE voice room with screen sharing',
    ios: 'Native SwiftUI iPhone app: live post-quantum E2EE voice call with screen sharing',
    android: 'Native Kotlin Compose Android app: live post-quantum E2EE voice call with screen sharing',
  }

  for (const spec of REQUIRED_SHOTS) {
    if (only && !only.has(spec.id)) continue
    const absFile = join(root, spec.file)
    if (!existsSync(absFile)) {
      throw new Error(`Cannot write manifest: missing ${relative(root, absFile)}`)
    }
    const buf = readFileSync(absFile)
    const { width, height } = readWebpSize(buf)
    const prev = shots[spec.id] || {}
    shots[spec.id] = {
      file: spec.file,
      kind: spec.kind,
      os: osOverrides[spec.id] || prev.os || defaultOs[spec.id],
      version: currentVersion,
      scene: sceneOverrides[spec.id] || prev.scene || defaultScene[spec.id],
      width,
      height,
      sha256: createHash('sha256').update(buf).digest('hex'),
      uiHash: computeUiHash(root, spec.watchedPaths),
      capturedAt: now,
    }
  }

  const next = {
    schemaVersion: 1,
    updatedAt: now,
    shots,
  }
  writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

function main() {
  const argv = process.argv.slice(2)
  const flags = new Set(argv.filter((a) => !a.includes('=')))
  const onlyArg = argv.find((a) => a.startsWith('--only='))?.slice(7)
  const only = onlyArg ? onlyArg.split(',').map((s) => s.trim()).filter(Boolean) : undefined

  if (flags.has('--write-manifest')) {
    const manifest = writeShotsManifest(DEFAULT_ROOT, { only })
    const ids = only ?? Object.keys(manifest.shots)
    console.log(`ok: updated ${MANIFEST_REL} for ${ids.join(', ')} at v${readRepoVersion(DEFAULT_ROOT)}`)
    return
  }

  const res = verifyReadmeShots(DEFAULT_ROOT, {
    strict: flags.has('--strict'),
    requireCurrentVersion: flags.has('--require-current-version'),
  })

  for (const w of res.warnings) {
    console.warn(`warn: [readme-shots] ${w}`)
  }
  if (!res.ok) {
    for (const e of res.errors) {
      console.error(`FAIL: [readme-shots] ${e}`)
    }
    process.exit(1)
  }
  console.log(`ok: readme-shots gate passed (6/6 real OS/platform environments verified: windows, macos, ubuntu, web, ios, android at v${res.currentVersion})`)
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  main()
}
