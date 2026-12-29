#!/usr/bin/env node
/**
 * Deterministic third-party dependency license gate for Rooftop (`tools/check-dep-licenses.mjs`).
 *
 * Audits every transitive dependency license across:
 *   1. `package-lock.json` (npm packages)
 *   2. `clients/desktop/Cargo.toml` workspace (via `cargo metadata --format-version 1 --offline --locked`,
 *      when Cargo and its local cache are available, or fail-closed with `--require-cargo`).
 *
 * Rejects strong copyleft (GPL/AGPL/SSPL), proprietary, unlicensed, or missing dependency licenses
 * that would conflict with Apache-2.0 clients or open-core distribution.
 *
 * Usage:
 *   node tools/check-dep-licenses.mjs                   # audits npm + offline Cargo when available
 *   node tools/check-dep-licenses.mjs --require-cargo   # fail-closed if Cargo metadata is unavailable
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ALLOWED_SINGLE = new Set([
  'MIT',
  'MIT-0',
  'Apache-2.0',
  'Apache-2.0 WITH LLVM-exception',
  'BSD-2-Clause',
  'BSD-2-Clause-Patent',
  'BSD-3-Clause',
  'ISC',
  'Zlib',
  'Unlicense',
  '0BSD',
  'CC0-1.0',
  'CC-BY-4.0',
  'BSL-1.0',
  'MPL-2.0',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'BlueOak-1.0.0',
  'CDLA-Permissive-2.0',
  'OpenSSL',
  'NCSA',
  'bzip2-1.0.6',
  'Python-2.0',
  'OFL-1.1',
])

// Dev-only image conversion build tool (`sharp` / libvips) — never bundled into shipped web or desktop apps.
const DEV_ONLY_LGPL_PREFIXES = [
  'node_modules/@img/sharp-libvips-',
  'node_modules/@img/sharp-wasm32',
  'node_modules/@img/sharp-win32-',
]

function normalizeAtom(raw) {
  return raw.replace(/^[(\s]+|[)\s]+$/g, '').trim()
}

/**
 * Evaluate a single SPDX license expression (supports nested OR/AND and legacy `/` syntax).
 * An OR expression passes if at least one alternative is allowed; an AND expression requires every term.
 */
export function isAllowedLicenseExpression(expr, { allowDevLgpl = false } = {}) {
  const cleaned = String(expr ?? '').trim()
  if (!cleaned) return false
  if (/^(?:UNKNOWN|UNLICENSED|PROPRIETARY|SEE LICENSE IN .+)$/i.test(cleaned)) return false

  // Normalize legacy Rust `A/B` syntax into `A OR B` without breaking identifiers like `Apache-2.0`.
  const normalized = cleaned
    .replace(/\s*\/\s*/g, ' OR ')
    .replace(/\s+/g, ' ')

  // Strip outer matching parentheses if they wrap the whole expression.
  const stripOuter = (s) => {
    let cur = s.trim()
    while (cur.startsWith('(') && cur.endsWith(')')) {
      let depth = 0
      let wraps = true
      for (let i = 0; i < cur.length; i++) {
        if (cur[i] === '(') depth++
        else if (cur[i] === ')') depth--
        if (depth === 0 && i < cur.length - 1) { wraps = false; break }
      }
      if (!wraps) break
      cur = cur.slice(1, -1).trim()
    }
    return cur
  }

  const splitTopLevel = (s, op) => {
    const token = ` ${op} `
    const parts = []
    let depth = 0
    let start = 0
    for (let i = 0; i <= s.length - token.length; i++) {
      const ch = s[i]
      if (ch === '(') depth++
      else if (ch === ')') depth--
      else if (depth === 0 && s.slice(i, i + token.length).toUpperCase() === token) {
        parts.push(s.slice(start, i))
        i += token.length - 1
        start = i + 1
      }
    }
    parts.push(s.slice(start))
    return parts
  }

  const evaluate = (node) => {
    const s = stripOuter(node)
    if (!s) return false

    const orParts = splitTopLevel(s, 'OR')
    if (orParts.length > 1) return orParts.some(evaluate)

    const andParts = splitTopLevel(s, 'AND')
    if (andParts.length > 1) return andParts.every(evaluate)

    const atom = normalizeAtom(s)
    if (ALLOWED_SINGLE.has(atom)) return true
    if (allowDevLgpl && /^LGPL-(?:2\.1|3\.0)(?:-or-later|-only)?$/i.test(atom)) return true
    return false
  }

  return evaluate(normalized)
}

export function auditNpmLock(lockObj) {
  const violations = []
  let checked = 0
  for (const [pkgPath, meta] of Object.entries(lockObj.packages || {})) {
    if (!pkgPath) continue
    checked++
    const lic = meta?.license
    const allowDevLgpl = DEV_ONLY_LGPL_PREFIXES.some((prefix) => pkgPath.startsWith(prefix))
    if (!isAllowedLicenseExpression(lic, { allowDevLgpl })) {
      violations.push(`npm ${pkgPath}: disallowed or missing license "${lic ?? 'MISSING'}"`)
    }
  }
  return { checked, violations }
}

export function auditCargoMetadata(metadataObj, noticeText = '') {
  const violations = []
  let checked = 0
  const noticeLower = String(noticeText || '').toLowerCase()
  const checkedMpl = new Set()
  for (const pkg of metadataObj.packages || []) {
    checked++
    const lic = pkg.license || ''
    if (!isAllowedLicenseExpression(lic)) {
      violations.push(`cargo ${pkg.name}@${pkg.version}: disallowed or missing license "${lic || pkg.license_file || 'MISSING'}"`)
    }
    if (noticeLower && /\bMPL-2\.0\b/i.test(lic) && !checkedMpl.has(pkg.name)) {
      checkedMpl.add(pkg.name)
      const nameLow = pkg.name.toLowerCase()
      const prefixWildcard = nameLow.includes('-') ? `${nameLow.split('-').slice(0, 2).join('-')}*` : ''
      const rootWildcard = `${nameLow.split('-')[0]}*`
      const mentioned = noticeLower.includes(nameLow)
        || (prefixWildcard && noticeLower.includes(prefixWildcard))
        || noticeLower.includes(rootWildcard)
      if (!mentioned) {
        violations.push(`NOTICE missing MPL-2.0 crate disclosure for "${pkg.name}@${pkg.version}"`)
      }
    }
  }
  return { checked, violations }
}

const PROPRIETARY_HEADER_PATTERNS = [
  /NVIDIA end user license agreement/i,
  /strictly prohibited without/i,
]

const SKIP_SCAN_DIRS = new Set(['node_modules', 'target', 'dist', '.git', 'build', '.gradle', 'DerivedData'])

export function auditProprietaryHeaders(rootDir) {
  const violations = []
  let checked = 0
  const roots = ['clients', 'server', 'shared', 'worker', 'tools']
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_SCAN_DIRS.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (/\.(?:c|cc|cpp|h|hpp|m|mm|rs|ts|tsx|js|mjs|kt|java|swift|txt|md)$/i.test(entry.name)) {
        const rel = relative(rootDir, full)
        if (rel === 'tools/check-dep-licenses.mjs') continue
        checked++
        const head = readFileSync(full, 'utf8').slice(0, 4096)
        for (const pattern of PROPRIETARY_HEADER_PATTERNS) {
          if (pattern.test(head)) {
            violations.push(`source ${rel}: matched proprietary license marker ${pattern}`)
            break
          }
        }
      }
    }
  }
  for (const sub of roots) {
    const dir = join(rootDir, sub)
    if (existsSync(dir)) walk(dir)
  }
  return { checked, violations }
}

export function auditBundledNotices(rootDir) {
  const violations = []
  const pairs = [
    ['LICENSE', 'clients/android/app/src/main/assets/licenses/LICENSE'],
    ['NOTICE', 'clients/android/app/src/main/assets/licenses/NOTICE'],
    ['LICENSES/Apache-2.0.txt', 'clients/android/app/src/main/assets/licenses/Apache-2.0.txt'],
    ['LICENSES/MIT.txt', 'clients/android/app/src/main/assets/licenses/MIT.txt'],
    ['LICENSE', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/LICENSE'],
    ['NOTICE', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/NOTICE'],
    ['LICENSES/Apache-2.0.txt', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/Apache-2.0.txt'],
    ['LICENSES/MIT.txt', 'clients/ios/App/RooftopApp/Sources/RooftopApp/Resources/MIT.txt'],
  ]
  for (const [srcRel, dstRel] of pairs) {
    const src = join(rootDir, srcRel)
    const dst = join(rootDir, dstRel)
    if (!existsSync(dst)) {
      violations.push(`mobile bundle missing notice file: ${dstRel}`)
      continue
    }
    if (readFileSync(src, 'utf8') !== readFileSync(dst, 'utf8')) {
      violations.push(`mobile bundle notice out of sync with ${srcRel}: ${dstRel}`)
    }
  }
  return { checked: pairs.length, violations }
}

export function runDepLicenseAudit({ root, requireCargo = false } = {}) {
  const repoRoot = resolve(root ?? fileURLToPath(new URL('..', import.meta.url)))
  const lockPath = join(repoRoot, 'package-lock.json')
  const noticePath = join(repoRoot, 'NOTICE')
  const noticeText = existsSync(noticePath) ? readFileSync(noticePath, 'utf8') : ''
  const npmResult = auditNpmLock(JSON.parse(readFileSync(lockPath, 'utf8')))
  const headerResult = auditProprietaryHeaders(repoRoot)
  const bundleResult = auditBundledNotices(repoRoot)

  let cargoResult = { checked: 0, violations: [], skipped: false }
  const desktopDir = join(repoRoot, 'clients/desktop')
  if (existsSync(join(desktopDir, 'Cargo.toml'))) {
    try {
      const raw = execFileSync('cargo', ['metadata', '--format-version', '1', '--offline', '--locked'], {
        cwd: desktopDir,
        encoding: 'utf8',
        maxBuffer: 1 << 26,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      cargoResult = { ...auditCargoMetadata(JSON.parse(raw), noticeText), skipped: false }
    } catch (err) {
      if (requireCargo) {
        const msg = err instanceof Error ? err.message : String(err)
        cargoResult = { checked: 0, violations: [`cargo metadata failed under --require-cargo: ${msg}`], skipped: false }
      } else {
        cargoResult = { checked: 0, violations: [], skipped: true }
      }
    }
  }

  return {
    npm: npmResult,
    cargo: cargoResult,
    headers: headerResult,
    bundles: bundleResult,
    violations: [...npmResult.violations, ...cargoResult.violations, ...headerResult.violations, ...bundleResult.violations],
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const requireCargo = process.argv.includes('--require-cargo')
  const res = runDepLicenseAudit({ requireCargo })
  if (res.violations.length > 0) {
    console.error(`dependency license gate failed (${res.violations.length} violation${res.violations.length > 1 ? 's' : ''}):`)
    for (const v of res.violations) console.error(`  - ${v}`)
    process.exit(1)
  }
  const cargoNote = res.cargo.skipped ? 'cargo skipped (offline registry unavailable here)' : `cargo=${res.cargo.checked} crates`
  console.log(`ok: dependency license gate passed (npm=${res.npm.checked} packages, ${cargoNote})`)
}
