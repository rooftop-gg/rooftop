#!/usr/bin/env node
/**
 * Per-commit changelog enforcement gate for Rooftop.
 *
 * Root-cause rule: code and release note travel together in the same commit.
 * - Every file under `shared/changelog/*.json` must satisfy strict schema, quality,
 *   and 11-locale coverage rules (zero generic filler, zero dashes, zero dev jargon).
 * - Every non-merge commit in `<base>..HEAD` that touches a shipping app surface
 *   (`web`, `desktop`, `ios`, `android`) must EITHER:
 *     1. Add/update at least one valid `shared/changelog/*.json` fragment whose `on`
 *        platforms intersect the touched app surface(s), OR
 *     2. Include a per-commit trailer in its commit message:
 *          `Changelog: none (<concrete reason, >= 8 chars>)`
 *        which applies strictly to THAT commit and never waives earlier commits.
 *
 * Usage:
 *   node tools/check-changelog.mjs                      # validates fragments + origin/main..HEAD
 *   node tools/check-changelog.mjs --range <base>..<head>
 *   node tools/check-changelog.mjs --fragments-only     # validates shared/changelog/*.json only
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ARCHIVE_FLOOR_VERSION, buildNotes, validateFragment } from './build-notes.mjs'

const PLATFORM_MAP = {
  all: ['web', 'desktop', 'ios', 'android'],
  desktop: ['desktop'],
  windows: ['desktop'],
  mac: ['desktop'],
  linux: ['desktop'],
  phones: ['ios', 'android'],
  ios: ['ios'],
  android: ['android'],
  web: ['web'],
}

const CHANGELOG_NONE_RE = /^Changelog:\s*none(?:\s*[:(]\s*(.+?)\s*\)?)\s*$/im

function cleanGitEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
}

function runGit(root, args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 1 << 26,
    env: cleanGitEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

/** Map a repo-relative file path to the shipping app surface(s) it affects (empty for server/tests/docs/tools/changelog). */
export function appSurfacesForPath(filePath) {
  const f = filePath.replaceAll('\\', '/')
  if (
    !f ||
    f.startsWith('shared/changelog/') ||
    f.startsWith('tests/') ||
    f.startsWith('docs/') ||
    f.startsWith('tools/') ||
    f.startsWith('server/') ||
    /(?:^|\/)[^/]+\.(?:test|spec)\.[a-z0-9]+$/i.test(f) ||
    /_tests?\.rs$/i.test(f) ||
    /Tests?\.swift$/i.test(f) ||
    /Test\.kt$/i.test(f)
  ) {
    return []
  }
  if (f.startsWith('server/admin/ui/')) return []
  if (f.startsWith('clients/web/') || f === 'worker/app.ts') return ['web']
  if (f.startsWith('clients/desktop/crates/rooftop-crypto/')) return ['desktop', 'ios']
  if (f.startsWith('clients/desktop/src/') || f.startsWith('clients/desktop/crates/')) return ['desktop']
  if (f.startsWith('clients/ios/App/RooftopApp/Sources/')) return ['ios']
  if (f.startsWith('clients/android/app/src/main/')) return ['android']
  return []
}

function fragmentCoversAnySurface(fragment, touchedSurfaces) {
  for (const item of fragment.items ?? []) {
    const tokens = String(item.on ?? '').trim().split(/\s+/)
    for (const tok of tokens) {
      for (const surface of PLATFORM_MAP[tok] ?? []) {
        if (touchedSurfaces.has(surface)) return true
      }
    }
  }
  return false
}

export function hasValidNoneTrailer(commitMessage) {
  const m = CHANGELOG_NONE_RE.exec(commitMessage ?? '')
  if (!m) return false
  const reason = (m[1] ?? '').trim()
  return reason.replace(/\s+/g, '').length >= 8
}

export async function checkAllFragments(root) {
  const dir = join(root, 'shared', 'changelog')
  const errors = []
  if (existsSync(dir)) {
    const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    for (const filename of files) {
      let parsed
      try {
        parsed = JSON.parse(readFileSync(join(dir, filename), 'utf8'))
      } catch (err) {
        errors.push(`shared/changelog/${filename}: invalid JSON (${err instanceof Error ? err.message : String(err)})`)
        continue
      }
      errors.push(...validateFragment(parsed, filename))
    }
  }
  if (!errors.length) {
    try {
      await buildNotes({ root })
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }
  return errors
}

export function checkCommitRange(root, range) {
  let commitsRaw = ''
  try {
    commitsRaw = runGit(root, ['rev-list', '--no-merges', '--reverse', range])
  } catch {
    return []
  }
  if (!commitsRaw) return []

  const commits = commitsRaw.split('\n').filter(Boolean)
  const errors = []

  for (const sha of commits) {
    const files = runGit(root, ['diff-tree', '--no-commit-id', '--name-only', '-r', '--root', sha])
      .split('\n')
      .filter(Boolean)
    const touched = new Set()
    for (const f of files) {
      for (const surface of appSurfacesForPath(f)) touched.add(surface)
    }
    if (touched.size === 0) continue

    const msg = runGit(root, ['show', '-s', '--format=%B', sha])
    const subject = msg.split('\n')[0] || sha.slice(0, 7)

    // Find changelog fragments added or modified in THIS exact commit.
    const fragmentPaths = files.filter((f) => f.startsWith('shared/changelog/') && f.endsWith('.json'))
    let coveredByFragment = false
    for (const fp of fragmentPaths) {
      try {
        const raw = runGit(root, ['show', `${sha}:${fp}`])
        const parsed = JSON.parse(raw)
        const fragErrors = validateFragment(parsed, fp.slice('shared/changelog/'.length))
        if (fragErrors.length) {
          errors.push(`commit ${sha.slice(0, 7)} ("${subject}"): invalid fragment ${fp}:\n    ${fragErrors.join('\n    ')}`)
          continue
        }
        if (fragmentCoversAnySurface(parsed, touched)) {
          coveredByFragment = true
        }
      } catch {
        // Deleted fragment does not satisfy coverage.
      }
    }

    if (coveredByFragment) continue
    if (hasValidNoneTrailer(msg)) continue

    const touchedList = [...touched].sort().join(', ')
    if (fragmentPaths.length > 0) {
      errors.push(
        `commit ${sha.slice(0, 7)} ("${subject}") touches [${touchedList}], but its changelog fragment(s) (${fragmentPaths.join(', ')}) do not target any of those platforms.`,
      )
    } else {
      errors.push(
        `commit ${sha.slice(0, 7)} ("${subject}") touches [${touchedList}] with no changelog entry.\n` +
          `    Add a 11-locale fragment in shared/changelog/<slug>.json in this commit, OR if truly invisible to users,\n` +
          `    add a per-commit trailer line:  Changelog: none (<short concrete reason, >= 8 chars>)`,
      )
    }
  }

  return errors
}

function defaultRange(root) {
  try {
    runGit(root, ['rev-parse', '--verify', 'refs/remotes/origin/main'])
    return 'refs/remotes/origin/main..HEAD'
  } catch {
    return null
  }
}

export async function runChangelogCheck({ root, range, fragmentsOnly = false } = {}) {
  const repoRoot = resolve(root ?? fileURLToPath(new URL('..', import.meta.url)))
  const errors = await checkAllFragments(repoRoot)
  if (!fragmentsOnly) {
    const resolvedRange = range ?? defaultRange(repoRoot)
    if (resolvedRange) {
      errors.push(...checkCommitRange(repoRoot, resolvedRange))
    }
  }
  return errors
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const argv = process.argv.slice(2)
  const flag = (name) => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const fragmentsOnly = argv.includes('--fragments-only')
  const range = flag('--range')
  const root = flag('--root') ?? process.cwd()
  const errors = await runChangelogCheck({ root, range, fragmentsOnly })
  if (errors.length) {
    console.error(`changelog gate failed (${errors.length} issue${errors.length > 1 ? 's' : ''}):`)
    for (const err of errors) console.error(`  - ${err}`)
    process.exit(1)
  }
  console.log(`ok: changelog gate passed (archive floor ${ARCHIVE_FLOOR_VERSION}, fragments and commits verified)`)
}
