// The version is one monotonic integer: BASE_OFFSET + commit count on main, « Rooftop N ». Nobody types it.
//   node tools/version.mjs          prints the integer for this commit
//   node tools/version.mjs --check  verifies package.json, package-lock.json, clients/desktop/Cargo.toml,
//                                   clients/desktop/Cargo.lock share one exact N.0.0 version and frozen shared/notes.ts <= N
//   node tools/version.mjs --next   writes the next release integer into package.json, package-lock.json,
//                                   clients/desktop/Cargo.toml, and clients/desktop/Cargo.lock (N.0.0), then prints it
//                                   (release notes live in per-commit shared/changelog/*.json, never edit shared/notes.ts).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Raise BASE_OFFSET when exporting a squashed/clean-history repository so BASE_OFFSET + rev-list count
// stays strictly monotonic above MIN_RELEASE_NUMBER and every already-published client/store build.
export const BASE_OFFSET = 3906
export const MIN_RELEASE_NUMBER = 2845

const GENERIC_NOTES_FILLER = /\b(?:improvements and fixes|bug fixes and improvements|minor fixes|misc fixes|améliorations et correctifs|corrections diverses)\b/i

export function checkVersionSync(rootDir) {
  const root = resolve(rootDir)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const versionMatch = /^(\d+)\.0\.0$/.exec(pkg.version || '')
  assert.ok(
    versionMatch,
    `package.json version must be a single-integer N.0.0 string (no SemVer minor/patch or -alpha/-beta/-rc), got "${pkg.version}"`,
  )
  const number = Number(versionMatch[1])
  assert.ok(
    number >= MIN_RELEASE_NUMBER,
    `package.json version ${number} regressed below monotonic floor ${MIN_RELEASE_NUMBER}`,
  )
  const version = pkg.version

  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  assert.equal(lock.version, version, `package-lock.json version (${lock.version}) != package.json (${version}); run node tools/version.mjs --next or resync`)
  if (lock.packages?.['']) {
    assert.equal(lock.packages[''].version, version, `package-lock.json packages[""].version (${lock.packages[''].version}) != package.json (${version})`)
  }

  const nativeTomlPath = join(root, 'clients/desktop/Cargo.toml')
  if (existsSync(nativeTomlPath)) {
    const nativeToml = readFileSync(nativeTomlPath, 'utf8')
    const tomlVer = nativeToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
    assert.equal(tomlVer, version, `clients/desktop/Cargo.toml version (${tomlVer}) != package.json (${version})`)
  }

  const nativeLockPath = join(root, 'clients/desktop/Cargo.lock')
  if (existsSync(nativeLockPath)) {
    const nativeLock = readFileSync(nativeLockPath, 'utf8')
    const lockVer = nativeLock.match(/\[\[package\]\]\r?\nname = "rooftop-native"\r?\nversion = "([^"]+)"/)?.[1]
    assert.equal(lockVer, version, `clients/desktop/Cargo.lock rooftop-native version (${lockVer}) != package.json (${version}); keep lockfile synchronized for --locked builds`)
  }

  const notesPath = join(root, 'shared/notes.ts')
  const notesSrc = readFileSync(notesPath, 'utf8')
  const topNote = notesSrc.match(/export const RELEASES:\s*Release\[\]\s*=\s*\[\s*\{\s*version:\s*'([^']+)'/)?.[1]
  const changelogDir = join(root, 'shared/changelog')
  const hasFragments = existsSync(changelogDir)
  if (!hasFragments) {
    assert.equal(
      topNote,
      String(number),
      `shared/notes.ts RELEASES[0].version (${topNote}) != package.json integer (${number}). Regular feature/fix PRs must not hand-bump versions; named releases must update all manifests and shared/notes.ts together.`,
    )
  } else {
    assert.ok(
      Number(topNote) <= number,
      `shared/notes.ts archive top version (${topNote}) must not exceed package.json integer (${number})`,
    )
  }
  assert.doesNotMatch(
    notesSrc,
    GENERIC_NOTES_FILLER,
    'shared/notes.ts must describe real user-facing changes, never generic filler ("improvements and fixes" / "améliorations et correctifs")',
  )

  return { number, version }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  // fileURLToPath, not .pathname: on Windows .pathname is "/C:/...", which git and fs reject.
  const here = fileURLToPath(new URL('..', import.meta.url))
  const mode = process.argv[2]

  if (mode === '--check') {
    const { version } = checkVersionSync(here)
    console.log(`ok: version ${version} synchronized across package.json, package-lock.json, clients/desktop/Cargo.toml, clients/desktop/Cargo.lock, and shared/notes.ts`)
    process.exit(0)
  }

  const count = BASE_OFFSET + Number(execFileSync('git', ['-C', here, 'rev-list', '--count', 'HEAD'], { encoding: 'utf8' }).trim())
  if (mode !== '--next') {
    console.log(count)
    process.exit(0)
  }

  const number = count + 1
  const version = `${number}.0.0`
  const pkg = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(here, 'package-lock.json'), 'utf8'))
  const currentNumber = Number(String(pkg.version || '').split('.')[0])
  if (currentNumber >= number && String(pkg.version || '').endsWith('.0.0')) {
    throw new Error(
      `package.json is already ${pkg.version} (next commit number is ${number}); commit the pending release or raise BASE_OFFSET in tools/version.mjs if git history was squashed.`,
    )
  }
  pkg.version = version
  lock.version = version
  if (lock.packages?.['']) lock.packages[''].version = version
  writeFileSync(join(here, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
  writeFileSync(join(here, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`)
  const nativeTomlPath = join(here, 'clients/desktop/Cargo.toml')
  try {
    const nativeToml = readFileSync(nativeTomlPath, 'utf8')
    const updated = nativeToml.replace(/^version\s*=\s*"[^"]+"/m, `version = "${version}"`)
    if (updated !== nativeToml) writeFileSync(nativeTomlPath, updated)
  } catch { /* native crate optional */ }
  const nativeLockPath = join(here, 'clients/desktop/Cargo.lock')
  try {
    const nativeLock = readFileSync(nativeLockPath, 'utf8')
    const updated = nativeLock.replace(
      /(\[\[package\]\]\r?\nname = "rooftop-native"\r?\nversion = ")[^"]+(")/,
      `$1${version}$2`,
    )
    if (updated !== nativeLock) writeFileSync(nativeLockPath, updated)
  } catch { /* native lockfile optional */ }
  console.log(number)
}
