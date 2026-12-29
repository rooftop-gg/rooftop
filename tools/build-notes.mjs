#!/usr/bin/env node
/**
 * Builds the canonical multi-platform, 11-locale release notes catalog (`notes.json`)
 * from git-attached fragments (`shared/changelog/*.json`) + the frozen historical archive
 * (`shared/notes.ts` + `shared/notes-lang.json`).
 *
 * Versions and UTC timestamps of fragments are derived deterministically from git history
 * (`BASE_OFFSET + rev-list --count <commit>`), never hand-numbered.
 *
 * Usage:
 *   node tools/build-notes.mjs [--out <path>] [--root <dir>]
 *   node tools/build-notes.mjs --in <staged-dir> [--out <path>]   # zero-trust offline Docker mode
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BASE_OFFSET } from './version.mjs'

export const CHANGES = ['new', 'better', 'fixed']
export const REQUIRED_LOCALES = ['fr', 'en', 'es', 'es-419', 'pt', 'pt-PT', 'de', 'ja', 'zh-CN', 'zh-TW', 'ar']
export const EXTRA_LOCALES = ['es', 'es-419', 'pt', 'pt-PT', 'de', 'ja', 'zh-CN', 'zh-TW', 'ar']
export const VALID_ON_TOKENS = new Set([
  'all', 'desktop', 'phones', 'web', 'windows', 'mac', 'linux', 'android', 'ios',
])

export const ARCHIVE_FLOOR_VERSION = 3906

const GENERIC_FILLER_RE =
  /came with rooftop|datent de rooftop|nothing changed here|aucun changement ici|\b(?:improvements and fixes|bug fixes and improvements|minor fixes|misc fixes|améliorations et correctifs|corrections diverses)\b/i
const DEV_JARGON_CI_RE =
  /\b(?:PR\s*#|commit|refactor|endpoint|undefined|null)\b|\.[tj]sx?\b|\.rs\b|\.kt\b|\.swift\b|\bt_[0-9a-f]{8}\b|\{\d+\}|\$\{|\{\{/i
const DEV_JARGON_CS_RE = /\b(?:DOM|CSS|TODO|FIXME|NaN)\b/
const SHORT_SCRIPT_LOCALES = new Set(['ja', 'zh-CN', 'zh-TW', 'ar'])
const FRAGMENT_NAME_RE = /^[a-z0-9][a-z0-9._-]{2,80}\.json$/
const ALLOWED_FRAGMENT_KEYS = new Set(['commit', 'title', 'items'])
const ALLOWED_ITEM_KEYS = new Set(['on', 'kind', ...REQUIRED_LOCALES])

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

export function validateFragment(raw, filename = '<fragment>') {
  const errors = []
  if (filename !== '<fragment>' && !FRAGMENT_NAME_RE.test(filename)) {
    errors.push(`${filename}: invalid filename (expected lowercase slug ending in .json)`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return [`${filename}: must be a JSON object`]
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_FRAGMENT_KEYS.has(key)) errors.push(`${filename}: unexpected key "${key}"`)
  }
  if (raw.commit !== undefined) {
    if (typeof raw.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(raw.commit)) {
      errors.push(`${filename}: "commit" must be a 7-40 char lowercase hex SHA`)
    }
  }
  if (raw.title !== undefined) {
    if (!raw.title || typeof raw.title !== 'object' || Array.isArray(raw.title)) {
      errors.push(`${filename}: "title" must be a locale map`)
    } else {
      for (const loc of REQUIRED_LOCALES) {
        const v = raw.title[loc]
        if (typeof v !== 'string' || !v.trim()) {
          errors.push(`${filename}: title missing locale "${loc}"`)
          continue
        }
        const trimmed = v.trim()
        const maxLen = loc === 'fr' || loc === 'en' ? 80 : 110
        if (trimmed.length >= maxLen) errors.push(`${filename}: title.${loc} too long (${trimmed.length} >= ${maxLen})`)
        if (/[—–]/.test(trimmed)) errors.push(`${filename}: title.${loc} must not contain em/en dashes`)
        if (/solar ?beam/i.test(trimmed)) errors.push(`${filename}: title.${loc} mentions internal brand`)
      }
    }
  }
  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    errors.push(`${filename}: "items" must be a non-empty array`)
    return errors
  }

  const seenPerLoc = Object.fromEntries(REQUIRED_LOCALES.map((loc) => [loc, new Set()]))
  raw.items.forEach((item, idx) => {
    const label = `${filename}#items[${idx}]`
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${label}: must be an object`)
      return
    }
    for (const key of Object.keys(item)) {
      if (!ALLOWED_ITEM_KEYS.has(key)) errors.push(`${label}: unexpected key "${key}"`)
    }
    if (!CHANGES.includes(item.kind)) {
      errors.push(`${label}: kind must be one of ${CHANGES.join('|')}, got "${item.kind}"`)
    }
    if (typeof item.on !== 'string' || !item.on.trim()) {
      errors.push(`${label}: "on" must be a non-empty space-separated platform list`)
    } else {
      const tokens = item.on.trim().split(/\s+/)
      for (const tok of tokens) {
        if (!VALID_ON_TOKENS.has(tok)) errors.push(`${label}: unknown platform token "${tok}" in "on"`)
      }
    }
    for (const loc of REQUIRED_LOCALES) {
      const text = item[loc]
      if (typeof text !== 'string' || !text.trim()) {
        errors.push(`${label}: missing locale "${loc}"`)
        continue
      }
      const trimmed = text.trim()
      const minLen = SHORT_SCRIPT_LOCALES.has(loc) ? 4 : 10
      const maxLen = loc === 'fr' || loc === 'en' ? 120 : 170
      if (trimmed.length < minLen) errors.push(`${label}.${loc}: too short (${trimmed.length} < ${minLen}): "${trimmed}"`)
      if (trimmed.length >= maxLen) errors.push(`${label}.${loc}: too long (${trimmed.length} >= ${maxLen}): "${trimmed}"`)
      if (/[—–]/.test(trimmed)) errors.push(`${label}.${loc}: must not contain em/en dashes`)
      if (/solar ?beam/i.test(trimmed)) errors.push(`${label}.${loc}: mentions internal brand`)
      if (GENERIC_FILLER_RE.test(trimmed)) errors.push(`${label}.${loc}: generic filler forbidden: "${trimmed}"`)
      if (DEV_JARGON_CI_RE.test(trimmed) || DEV_JARGON_CS_RE.test(trimmed)) {
        errors.push(`${label}.${loc}: internal/dev jargon forbidden: "${trimmed}"`)
      }
      const dupKey = `${item.kind}:${trimmed.toLowerCase()}`
      if (seenPerLoc[loc].has(dupKey)) errors.push(`${label}.${loc}: duplicate bullet "${trimmed}"`)
      seenPerLoc[loc].add(dupKey)
    }
  })

  return errors
}

function hasFullVersionHistory(root) {
  try {
    if (runGit(root, ['rev-parse', '--is-shallow-repository']) === 'true') return false
    const total = Number(runGit(root, ['rev-list', '--count', 'HEAD']))
    return Number.isFinite(total) && BASE_OFFSET + total > ARCHIVE_FLOOR_VERSION
  } catch {
    return false
  }
}

function readPackageMajor(root) {
  try {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const major = Number(String(pkg.version || '').split('.')[0])
    return Number.isFinite(major) && major > 0 ? major : ARCHIVE_FLOOR_VERSION
  } catch {
    return ARCHIVE_FLOOR_VERSION
  }
}

function resolveFragmentMetaFromGit(root, relPath, fragment, fallbackVersion, fallbackNowIso, useGitVersion) {
  let sha = ''
  let at = ''
  if (useGitVersion && fragment.commit) {
    try {
      sha = runGit(root, ['rev-parse', '--verify', `${fragment.commit}^{commit}`])
      at = runGit(root, ['show', '-s', '--format=%cI', sha])
    } catch {
      throw new Error(`${relPath}: commit "${fragment.commit}" not found in git history`)
    }
  } else {
    try {
      const line = runGit(root, ['log', '--diff-filter=A', '--reverse', '-n', '1', '--format=%H %cI', 'HEAD', '--', relPath])
      if (line) {
        const [foundSha, foundAt] = line.split(' ')
        sha = foundSha || ''
        at = foundAt || ''
      }
    } catch {
      // Uncommitted or non-git test fixture.
    }
  }

  const isoUtc = at ? new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z') : fallbackNowIso
  if (sha && useGitVersion) {
    const count = Number(runGit(root, ['rev-list', '--count', sha]))
    const version = String(BASE_OFFSET + count)
    return { version, at: isoUtc, date: isoUtc.slice(0, 10), sha }
  }

  return {
    version: String(fallbackVersion),
    at: isoUtc,
    date: isoUtc.slice(0, 10),
    sha: sha || 'uncommitted',
  }
}

function enrichArchiveRelease(rel, notesLang) {
  const out = {
    version: String(rel.version),
    date: String(rel.date),
    ...(rel.at ? { at: rel.at } : {}),
    ...(rel.on ? { on: rel.on } : {}),
    ...(rel.hero ? { hero: rel.hero } : {}),
    fr: rel.fr,
    en: rel.en,
  }
  if (!notesLang || typeof notesLang !== 'object') return out
  const i18n = {}
  for (const loc of EXTRA_LOCALES) {
    const dict = notesLang[loc] ?? (loc === 'es-419' ? notesLang.es : undefined)
    if (!dict) continue
    let hits = 0
    const block = {}
    if (rel.en?.title && dict[rel.en.title]) {
      block.title = dict[rel.en.title]
      hits++
    }
    for (const c of CHANGES) {
      const enLines = rel.en?.[c]
      if (!enLines?.length) continue
      const mapped = enLines.map((line) => {
        const tr = dict[line]
        if (tr) hits++
        return tr ?? line
      })
      block[c] = mapped
    }
    if (hits > 0) i18n[loc] = block
  }
  if (Object.keys(i18n).length > 0) out.i18n = i18n
  return out
}

function normalizeOn(raw) {
  return raw.trim().split(/\s+/).join(' ')
}

function mergeFragmentsIntoReleases(fragmentEntries) {
  const byVersion = new Map()
  for (const { filename, fragment, meta } of fragmentEntries) {
    const key = meta.version
    let bucket = byVersion.get(key)
    if (!bucket) {
      bucket = {
        version: meta.version,
        date: meta.date,
        at: meta.at,
        on: { new: [], better: [], fixed: [] },
        fr: { new: [], better: [], fixed: [] },
        en: { new: [], better: [], fixed: [] },
        i18n: Object.fromEntries(EXTRA_LOCALES.map((loc) => [loc, { new: [], better: [], fixed: [] }])),
        _filenames: [],
      }
      byVersion.set(key, bucket)
    }
    bucket._filenames.push(filename)
    if (meta.at > bucket.at) {
      bucket.at = meta.at
      bucket.date = meta.date
    }
    if (fragment.title) {
      if (!bucket.fr.title) bucket.fr.title = fragment.title.fr.trim()
      if (!bucket.en.title) bucket.en.title = fragment.title.en.trim()
      for (const loc of EXTRA_LOCALES) {
        if (!bucket.i18n[loc].title) bucket.i18n[loc].title = fragment.title[loc].trim()
      }
    }
    for (const item of fragment.items) {
      const c = item.kind
      const enText = item.en.trim()
      if (bucket.en[c].includes(enText)) continue
      bucket.on[c].push(normalizeOn(item.on))
      bucket.fr[c].push(item.fr.trim())
      bucket.en[c].push(enText)
      for (const loc of EXTRA_LOCALES) {
        bucket.i18n[loc][c].push(item[loc].trim())
      }
    }
  }

  const pruneSaid = (said) => {
    const out = {}
    if (said.title) out.title = said.title
    for (const c of CHANGES) {
      if (said[c]?.length) out[c] = said[c]
    }
    return out
  }

  const releases = []
  for (const bucket of byVersion.values()) {
    const on = {}
    for (const c of CHANGES) {
      if (bucket.on[c].length) on[c] = bucket.on[c]
    }
    const i18n = {}
    for (const loc of EXTRA_LOCALES) {
      i18n[loc] = pruneSaid(bucket.i18n[loc])
    }
    releases.push({
      version: bucket.version,
      date: bucket.date,
      at: bucket.at,
      on,
      fr: pruneSaid(bucket.fr),
      en: pruneSaid(bucket.en),
      i18n,
    })
  }
  releases.sort((a, b) => Number(b.version) - Number(a.version))
  return releases
}

export async function loadArchive(notesTsPath, notesLangPath) {
  const mod = await import(`${pathToFileURL(resolve(notesTsPath)).href}?t=${Date.now()}`)
  const releases = Array.isArray(mod.RELEASES) ? mod.RELEASES : []
  const notesLang = existsSync(notesLangPath)
    ? JSON.parse(readFileSync(notesLangPath, 'utf8'))
    : {}
  return { releases, notesLang }
}

/**
 * Build full release notes catalog.
 * - Normal mode: `{ root }` reads `<root>/shared/changelog/*.json`, `<root>/shared/notes.ts`,
 *   `<root>/shared/notes-lang.json` and resolves commit versions from git in `<root>`.
 * - Staged zero-trust mode: `{ stagedDir }` reads `<stagedDir>/notes.ts`, `<stagedDir>/notes-lang.json`,
 *   `<stagedDir>/changelog/*.json`, and `<stagedDir>/git-meta.json` (no git binary needed inside container).
 */
export async function buildNotes({ root, stagedDir } = {}) {
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  let notesTsPath
  let notesLangPath
  let changelogDir
  let stagedMeta = null
  let fallbackNextVersion = ARCHIVE_FLOOR_VERSION + 1
  let fullGitHistory = false

  if (stagedDir) {
    const dir = resolve(stagedDir)
    notesTsPath = join(dir, 'notes.ts')
    notesLangPath = join(dir, 'notes-lang.json')
    changelogDir = join(dir, 'changelog')
    const metaPath = join(dir, 'git-meta.json')
    stagedMeta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : {}
  } else {
    const repoRoot = resolve(root ?? fileURLToPath(new URL('..', import.meta.url)))
    notesTsPath = join(repoRoot, 'shared', 'notes.ts')
    notesLangPath = join(repoRoot, 'shared', 'notes-lang.json')
    changelogDir = join(repoRoot, 'shared', 'changelog')
    fullGitHistory = hasFullVersionHistory(repoRoot)
    if (fullGitHistory) {
      fallbackNextVersion = BASE_OFFSET + Number(runGit(repoRoot, ['rev-list', '--count', 'HEAD'])) + 1
    } else {
      // Shallow clones (`git clone --depth 1`), source tarballs, and freshly squashed histories cannot
      // derive monotonic versions from commit counts alone; validate every fragment cleanly above floor.
      fallbackNextVersion = Math.max(ARCHIVE_FLOOR_VERSION, readPackageMajor(repoRoot)) + 1
    }
  }

  const { releases: archiveRaw, notesLang } = await loadArchive(notesTsPath, notesLangPath)
  const archive = archiveRaw.map((rel) => enrichArchiveRelease(rel, notesLang))

  const fragmentEntries = []
  if (existsSync(changelogDir)) {
    const files = readdirSync(changelogDir).filter((f) => f.endsWith('.json')).sort()
    const allErrors = []
    for (let idx = 0; idx < files.length; idx++) {
      const filename = files[idx]
      const fullPath = join(changelogDir, filename)
      let parsed
      try {
        parsed = JSON.parse(readFileSync(fullPath, 'utf8'))
      } catch (err) {
        allErrors.push(`${filename}: invalid JSON (${err instanceof Error ? err.message : String(err)})`)
        continue
      }
      const errs = validateFragment(parsed, filename)
      if (errs.length) {
        allErrors.push(...errs)
        continue
      }
      let meta
      if (stagedMeta) {
        const rec = stagedMeta[filename]
        if (!rec || !rec.version || !rec.date) {
          allErrors.push(`${filename}: missing precomputed git metadata in git-meta.json`)
          continue
        }
        meta = {
          version: String(rec.version),
          date: String(rec.date),
          at: String(rec.at ?? `${rec.date}T12:00:00Z`),
          sha: String(rec.sha ?? ''),
        }
      } else {
        const repoRoot = resolve(root ?? fileURLToPath(new URL('..', import.meta.url)))
        const previewVer = fullGitHistory ? fallbackNextVersion : fallbackNextVersion + idx
        meta = resolveFragmentMetaFromGit(repoRoot, `shared/changelog/${filename}`, parsed, previewVer, nowIso, fullGitHistory)
      }
      if (Number(meta.version) <= ARCHIVE_FLOOR_VERSION) {
        allErrors.push(`${filename}: computed version ${meta.version} overlaps frozen archive (<= ${ARCHIVE_FLOOR_VERSION})`)
        continue
      }
      fragmentEntries.push({ filename, fragment: parsed, meta })
    }
    if (allErrors.length) {
      throw new Error(`Invalid changelog fragments:\n  ${allErrors.join('\n  ')}`)
    }
  }

  const dynamicReleases = mergeFragmentsIntoReleases(fragmentEntries)
  const seenVersions = new Set(dynamicReleases.map((r) => r.version))
  const combined = [...dynamicReleases, ...archive.filter((r) => !seenVersions.has(r.version))]
  combined.sort((a, b) => Number(b.version) - Number(a.version))
  return combined
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const argv = process.argv.slice(2)
  const flag = (name) => {
    const i = argv.indexOf(name)
    return i >= 0 ? argv[i + 1] : undefined
  }
  const stagedDir = flag('--in')
  const root = flag('--root')
  const out = flag('--out')
  const list = await buildNotes({ root, stagedDir })
  const json = JSON.stringify(list)
  if (out) writeFileSync(out, json)
  else process.stdout.write(json)
}
