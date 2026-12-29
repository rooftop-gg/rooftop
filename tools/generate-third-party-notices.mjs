#!/usr/bin/env node
/**
 * Deterministic generator for shipped `THIRD-PARTY-LICENSES.txt` bundles (`tools/generate-third-party-notices.mjs`).
 *
 * Produces a complete, human-readable third-party license attribution file for:
 *   - `--target wasm-crypto`: Rust crates compiled into `clients/web/runtime/crypto/wasm/rooftop_crypto_bg.wasm`
 *                             (`--features wasm`), committed beside `BUILD_INFO.json` by `tools/build-crypto-wasm.sh`
 *   - `--target web`:         bundled Web client runtime npm dependencies + committed WASM crypto crate notices
 *   - `--target server`:      bundled self-hosted server + embedded Web client runtime npm dependencies +
 *                             committed WASM crypto crate notices
 *   - `--target desktop`:     native Rust desktop workspace crates (`cargo metadata --offline --locked`),
 *                             deduplicated full license & notice texts from every crate, vendored patch notices,
 *                             and ported `@workadventure/noise-suppression` MIT notice
 *
 * Options:
 *   --target wasm-crypto|web|server|desktop
 *   --out <path>
 *   --require-cargo       fail closed if offline Cargo metadata is unavailable (used by desktop & wasm build scripts)
 *
 * Zero external dependencies; runs under Node.js >= 20 or Bun.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const LICENSE_FILE_RE = /^(?:licen[cs]e|copying|notice|unlicense)(?:[-._][a-z0-9]+)*$/i
const COPYRIGHT_LINE_RE = /^\s*(?:copyright\b|©|\(c\)\s*\d{4})/i

const RUNTIME_NPM_ROOTS = {
  web: ['livekit-client', '@workadventure/noise-suppression'],
  server: ['livekit-client', '@workadventure/noise-suppression', 'nodemailer', '@resvg/resvg-wasm'],
}

const WORKADVENTURE_MIT_NOTICE = [
  '@workadventure/noise-suppression (MIT)',
  'URL: https://github.com/workadventure/noise-suppression',
  '',
  'Copyright (c) 2026 WorkAdvetu.re',
  '',
  'Permission is hereby granted, free of charge, to any person obtaining a copy',
  'of this software and associated documentation files (the "Software"), to deal',
  'in the Software without restriction, including without limitation the rights',
  'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
  'copies of the Software, and to permit persons to whom the Software is',
  'furnished to do so, subject to the following conditions:',
  '',
  'The above copyright notice and this permission notice shall be included in all',
  'copies or substantial portions of the Software.',
  '',
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
  'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
  'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
  'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
  'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
  'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
  'SOFTWARE.',
].join('\n')

const STANDARD_BSD_3_CLAUSE = [
  'Redistribution and use in source and binary forms, with or without modification,',
  'are permitted provided that the following conditions are met:',
  '',
  '1. Redistributions of source code must retain the above copyright notice, this',
  '   list of conditions and the following disclaimer.',
  '2. Redistributions in binary form must reproduce the above copyright notice,',
  '   this list of conditions and the following disclaimer in the documentation',
  '   and/or other materials provided with the distribution.',
  '3. Neither the name of the copyright holder nor the names of its contributors',
  '   may be used to endorse or promote products derived from this software without',
  '   specific prior written permission.',
  '',
  'THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND',
  'ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED',
  'WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED.',
  'IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT,',
  'INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING,',
  'BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,',
  'DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF',
  'LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE',
  'OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED',
  'OF THE POSSIBILITY OF SUCH DAMAGE.',
].join('\n')

function readTextIfExists(path) {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8').trim() : ''
  } catch {
    return ''
  }
}

function collectLicenseFilesInDir(dir, extraFileName = '') {
  if (!dir || !existsSync(dir)) return []
  const files = []
  const seen = new Set()
  const addFile = (name, absPath) => {
    if (seen.has(name)) return
    const text = readTextIfExists(absPath)
    if (text) {
      seen.add(name)
      files.push({ name, text })
    }
  }
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !LICENSE_FILE_RE.test(ent.name)) continue
      addFile(ent.name, join(dir, ent.name))
    }
    if (extraFileName) {
      addFile(extraFileName, join(dir, extraFileName))
    }
  } catch {
    return []
  }
  return files.sort((a, b) => a.name.localeCompare(b.name))
}

function extractCopyrightLines(text) {
  const lines = []
  const seen = new Set()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.length > 200) continue
    if (COPYRIGHT_LINE_RE.test(line) && !seen.has(line)) {
      seen.add(line)
      lines.push(line)
      if (lines.length >= 4) break
    }
  }
  return lines
}

function resolveNpmRuntimeGraph(repoRoot, roots) {
  const lockPath = join(repoRoot, 'package-lock.json')
  if (!existsSync(lockPath)) return []
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
  const packages = lock.packages || {}
  const visited = new Map()
  const queue = [...roots]

  while (queue.length > 0) {
    const name = queue.shift()
    if (!name || visited.has(name)) continue
    const key = `node_modules/${name}`
    const meta = packages[key]
    if (!meta) continue
    const dir = join(repoRoot, key)
    const pkgJson = existsSync(join(dir, 'package.json'))
      ? (() => { try { return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) } catch { return null } })()
      : null
    const repoUrl = typeof pkgJson?.repository === 'string'
      ? pkgJson.repository
      : (pkgJson?.repository?.url || pkgJson?.homepage || meta.resolved || '')
    visited.set(name, {
      name,
      version: meta.version || pkgJson?.version || 'unknown',
      license: meta.license || (typeof pkgJson?.license === 'string' ? pkgJson.license : 'UNKNOWN'),
      url: String(repoUrl).replace(/^git\+/, ''),
      licenseFiles: collectLicenseFilesInDir(dir),
    })
    for (const dep of Object.keys({ ...(meta.dependencies || {}), ...(meta.optionalDependencies || {}) })) {
      queue.push(dep)
    }
  }

  return [...visited.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function parseCargoLockPackages(lockPath, rootPackageName = null) {
  const text = readTextIfExists(lockPath)
  if (!text) return []
  const all = []
  let cur = null
  let inDeps = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '[[package]]') {
      if (cur && cur.name) all.push(cur)
      cur = { name: '', version: '', source: '', deps: [] }
      inDeps = false
      continue
    }
    if (!cur) continue
    if (inDeps) {
      if (line.startsWith(']')) { inDeps = false; continue }
      const dm = line.match(/^"([^"]+)"/)
      if (dm) cur.deps.push(dm[1].split(' ')[0])
      continue
    }
    if (line.startsWith('dependencies = [')) {
      if (line.endsWith(']')) {
        for (const dm of line.matchAll(/"([^"]+)"/g)) cur.deps.push(dm[1].split(' ')[0])
      } else {
        inDeps = true
      }
      continue
    }
    const m = line.match(/^(name|version|source)\s*=\s*"([^"]*)"/)
    if (m) cur[m[1]] = m[2]
  }
  if (cur && cur.name) all.push(cur)

  let selected = all
  if (rootPackageName) {
    const byName = new Map()
    for (const p of all) {
      const list = byName.get(p.name) ?? []
      list.push(p)
      byName.set(p.name, list)
    }
    const seen = new Set()
    const queue = [rootPackageName]
    const closure = []
    while (queue.length > 0) {
      const n = queue.shift()
      if (!n || seen.has(n)) continue
      seen.add(n)
      for (const p of byName.get(n) ?? []) {
        if (p.name !== rootPackageName && p.source) closure.push(p)
        for (const d of p.deps) queue.push(d)
      }
    }
    selected = closure
  } else {
    selected = all.filter((p) => Boolean(p.source))
  }
  return selected.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`))
}

function collectRustCrates(repoRoot, { rootPackageName = null, features = [], requireCargo = false } = {}) {
  const desktopDir = join(repoRoot, 'clients/desktop')
  const manifestPath = rootPackageName === 'rooftop-crypto'
    ? join(desktopDir, 'crates/rooftop-crypto/Cargo.toml')
    : join(desktopDir, 'Cargo.toml')
  if (!existsSync(manifestPath)) {
    if (requireCargo) throw new Error(`Cargo manifest missing under --require-cargo: ${manifestPath}`)
    return { source: 'none', crates: [] }
  }

  try {
    const cargoArgs = ['metadata', '--format-version', '1', '--offline', '--locked', '--manifest-path', manifestPath]
    if (features.length > 0) cargoArgs.push('--features', features.join(','))
    const raw = execFileSync('cargo', cargoArgs, {
      cwd: desktopDir,
      encoding: 'utf8',
      maxBuffer: 1 << 26,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const meta = JSON.parse(raw)
    const workspaceMembers = new Set(meta.workspace_members || [])
    const pkgById = new Map((meta.packages || []).map((p) => [p.id, p]))

    let allowedIds = null
    if (rootPackageName && meta.resolve?.nodes) {
      const nodeById = new Map(meta.resolve.nodes.map((n) => [n.id, n]))
      const rootPkg = (meta.packages || []).find((p) => p.name === rootPackageName)
      if (rootPkg) {
        allowedIds = new Set()
        const queue = [rootPkg.id]
        while (queue.length > 0) {
          const id = queue.shift()
          if (!id || allowedIds.has(id)) continue
          allowedIds.add(id)
          const node = nodeById.get(id)
          for (const depId of node?.dependencies || []) queue.push(depId)
        }
      }
    }

    const crates = []
    for (const pkg of meta.packages || []) {
      if (workspaceMembers.has(pkg.id)) continue
      if (allowedIds && !allowedIds.has(pkg.id)) continue
      const dir = pkg.manifest_path ? dirname(pkg.manifest_path) : ''
      const licenseFiles = collectLicenseFilesInDir(dir, pkg.license_file || '')
      const copyrights = []
      const seenCopy = new Set()
      for (const f of licenseFiles) {
        for (const c of extractCopyrightLines(f.text)) {
          if (!seenCopy.has(c)) {
            seenCopy.add(c)
            copyrights.push(c)
          }
        }
      }
      crates.push({
        name: pkg.name,
        version: pkg.version,
        license: pkg.license || pkg.license_file || 'SEE UPSTREAM',
        url: pkg.repository || pkg.homepage || '',
        authors: Array.isArray(pkg.authors) ? pkg.authors.filter(Boolean) : [],
        copyrights,
        licenseFiles,
      })
    }
    crates.sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`))
    return { source: 'cargo-metadata', crates }
  } catch (err) {
    if (requireCargo) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(`cargo metadata --offline --locked failed under --require-cargo: ${msg}`)
    }
    const lockCrates = parseCargoLockPackages(join(desktopDir, 'Cargo.lock'), rootPackageName).map((c) => ({
      name: c.name,
      version: c.version,
      license: 'See upstream crate metadata (Cargo.lock fallback)',
      url: c.source,
      authors: [],
      copyrights: [],
      licenseFiles: [],
    }))
    return { source: 'cargo-lock', crates: lockCrates }
  }
}

function deduplicateCrateLicenseBlocks(crates) {
  const byNorm = new Map()
  for (const c of crates) {
    const label = `${c.name}@${c.version}`
    for (const f of c.licenseFiles || []) {
      const norm = f.text.replace(/\s+/g, ' ').trim()
      if (!norm) continue
      let bucket = byNorm.get(norm)
      if (!bucket) {
        bucket = { sampleFile: f.name, text: f.text, crates: new Set() }
        byNorm.set(norm, bucket)
      }
      bucket.crates.add(label)
    }
  }
  const blocks = []
  let idx = 0
  for (const bucket of byNorm.values()) {
    idx += 1
    const crateList = [...bucket.crates].sort().join(', ')
    blocks.push([
      `=== LICENSE TEXT #${idx} (${bucket.sampleFile}) ===`,
      `Applies to: ${crateList}`,
      '',
      bucket.text,
    ].join('\n'))
  }
  return blocks
}

function formatCrateIndexLines(crates) {
  return crates.map((c) => {
    const parts = [`- ${c.name}@${c.version} | ${c.license}`]
    if (c.url) parts.push(c.url)
    let line = parts.join(' | ')
    if (c.copyrights.length > 0) {
      line += `\n    ${c.copyrights.join(' ; ')}`
    } else if (c.authors.length > 0) {
      line += `\n    Authors: ${c.authors.join(', ')}`
    }
    return line
  })
}

export function generateThirdPartyNotices({ root, target = 'web', requireCargo = false } = {}) {
  const repoRoot = resolve(root ?? fileURLToPath(new URL('..', import.meta.url)))
  if (!['wasm-crypto', 'web', 'server', 'desktop'].includes(target)) {
    throw new Error(`Unsupported target "${target}" (expected wasm-crypto, web, server, or desktop)`)
  }

  if (target === 'wasm-crypto') {
    const { source, crates } = collectRustCrates(repoRoot, {
      rootPackageName: 'rooftop-crypto',
      features: ['wasm'],
      requireCargo,
    })
    if (crates.length === 0) {
      throw new Error('Failed to collect rooftop-crypto WASM crate metadata (0 crates resolved)')
    }
    const licBlocks = deduplicateCrateLicenseBlocks(crates)
    return [
      '================================================================================',
      'ROOFTOP CRYPTO WASM THIRD-PARTY CRATE NOTICES (rooftop_crypto_bg.wasm)',
      'Generated by tools/generate-third-party-notices.mjs --target wasm-crypto --require-cargo',
      '================================================================================',
      '',
      '--------------------------------------------------------------------------------',
      `A. BUNDLED WASM CRYPTO CRATES (rooftop_crypto_bg.wasm: ${crates.length}, features=wasm, source=${source})`,
      '--------------------------------------------------------------------------------',
      ...formatCrateIndexLines(crates),
      '',
      '--------------------------------------------------------------------------------',
      `B. WASM CRYPTO CRATE FULL LICENSE & NOTICE TEXTS (${licBlocks.length} distinct)`,
      '--------------------------------------------------------------------------------',
      licBlocks.join('\n\n'),
      '',
    ].join('\n')
  }

  const sections = []
  sections.push([
    '================================================================================',
    `ROOFTOP THIRD-PARTY SOFTWARE NOTICES AND LICENSES (${target.toUpperCase()})`,
    'Copyright 2026 Solar Beam SAS (https://rooftop.gg)',
    '================================================================================',
    '',
    'This file lists third-party open-source components bundled with or derived into',
    `this Rooftop ${target} build, together with their applicable copyright notices`,
    'and license terms.',
  ].join('\n'))

  const rootNotice = readTextIfExists(join(repoRoot, 'NOTICE'))
  if (rootNotice) {
    sections.push([
      '--------------------------------------------------------------------------------',
      '1. ROOFTOP NOTICE',
      '--------------------------------------------------------------------------------',
      rootNotice,
    ].join('\n'))
  }

  if (target === 'web' || target === 'server') {
    const pkgs = resolveNpmRuntimeGraph(repoRoot, RUNTIME_NPM_ROOTS[target])
    const indexLines = pkgs.map((p) => `- ${p.name}@${p.version} | ${p.license}${p.url ? ` | ${p.url}` : ''}`)
    sections.push([
      '--------------------------------------------------------------------------------',
      `2. BUNDLED RUNTIME NPM PACKAGES (${pkgs.length})`,
      '--------------------------------------------------------------------------------',
      ...indexLines,
    ].join('\n'))

    const noticeBlocks = []
    for (const p of pkgs) {
      if (p.licenseFiles.length > 0) {
        for (const f of p.licenseFiles) {
          noticeBlocks.push([
            `=== ${p.name}@${p.version} (${p.license}) — ${f.name} ===`,
            p.url ? `URL: ${p.url}` : '',
            '',
            f.text,
          ].filter((l, idx) => idx !== 1 || l !== '').join('\n'))
        }
      } else if (p.name === '@workadventure/noise-suppression') {
        noticeBlocks.push(WORKADVENTURE_MIT_NOTICE)
      } else {
        noticeBlocks.push(`=== ${p.name}@${p.version} (${p.license}) ===\n${p.url ? `URL: ${p.url}\n` : ''}Refer to standard SPDX license ${p.license}.`)
      }
    }
    sections.push([
      '--------------------------------------------------------------------------------',
      '3. UPSTREAM NPM PACKAGE LICENSE & NOTICE TEXTS',
      '--------------------------------------------------------------------------------',
      noticeBlocks.join('\n\n'),
    ].join('\n'))

    // Include committed Rust crate notices compiled into `clients/web/runtime/crypto/wasm/rooftop_crypto_bg.wasm`
    // (works identically inside Docker source builds where `cargo` and `clients/desktop/` are absent; fail closed if missing).
    const wasmNoticesPath = join(repoRoot, 'clients/web/runtime/crypto/wasm/THIRD-PARTY-LICENSES.txt')
    const wasmNotices = readTextIfExists(wasmNoticesPath)
    if (!wasmNotices) {
      throw new Error(
        `Missing committed WASM crypto crate notices at ${wasmNoticesPath} (regenerate via tools/build-crypto-wasm.sh or node tools/generate-third-party-notices.mjs --target wasm-crypto --require-cargo --out clients/web/runtime/crypto/wasm/THIRD-PARTY-LICENSES.txt)`,
      )
    }
    sections.push(wasmNotices)
  } else {
    const { source, crates } = collectRustCrates(repoRoot, { requireCargo })
    sections.push([
      '--------------------------------------------------------------------------------',
      '2. PORTED & VENDORED DESKTOP COMPONENT NOTICES',
      '--------------------------------------------------------------------------------',
      WORKADVENTURE_MIT_NOTICE,
      '',
      '=== webrtc-sys (NOTICE.md) ===',
      readTextIfExists(join(repoRoot, 'clients/desktop/patches/webrtc-sys/NOTICE.md')),
      '',
      '=== implib / lazy_load_deps_for (MIT) ===',
      readTextIfExists(join(repoRoot, 'clients/desktop/patches/webrtc-sys/src/lazy_load_deps_for/LICENSE.txt')),
      '',
      '=== zed-xim (MIT) ===',
      readTextIfExists(join(repoRoot, 'clients/desktop/patches/zed-xim/LICENSE')),
    ].join('\n'))

    sections.push([
      '--------------------------------------------------------------------------------',
      `3. RUST CRATE DEPENDENCIES (${crates.length}, source=${source})`,
      '--------------------------------------------------------------------------------',
      ...formatCrateIndexLines(crates),
    ].join('\n'))

    const fullCrateLicBlocks = deduplicateCrateLicenseBlocks(crates)
    if (fullCrateLicBlocks.length > 0) {
      sections.push([
        '--------------------------------------------------------------------------------',
        `4. FULL RUST CRATE LICENSE & NOTICE TEXTS (${fullCrateLicBlocks.length} distinct)`,
        '--------------------------------------------------------------------------------',
        fullCrateLicBlocks.join('\n\n'),
      ].join('\n'))
    }
  }

  const spdxTexts = [
    ['Apache-2.0', readTextIfExists(join(repoRoot, 'LICENSES/Apache-2.0.txt'))],
    ['MIT', readTextIfExists(join(repoRoot, 'LICENSES/MIT.txt'))],
    ['BSD-3-Clause', STANDARD_BSD_3_CLAUSE],
    ['OFL-1.1', readTextIfExists(join(repoRoot, 'LICENSES/OFL-1.1.txt'))],
    ...(target === 'desktop' ? [['LGPL-2.1-or-later', readTextIfExists(join(repoRoot, 'LICENSES/LGPL-2.1-or-later.txt'))]] : []),
  ]
  const spdxBlocks = spdxTexts
    .filter(([, text]) => Boolean(text))
    .map(([label, text]) => `=== STANDARD LICENSE TEXT: ${label} ===\n${text}`)

  if (spdxBlocks.length > 0) {
    sections.push([
      '--------------------------------------------------------------------------------',
      'STANDARD LICENSE TEXTS',
      '--------------------------------------------------------------------------------',
      spdxBlocks.join('\n\n'),
    ].join('\n'))
  }

  return `${sections.join('\n\n')}\n`
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  const argv = process.argv.slice(2)
  const targetIdx = argv.indexOf('--target')
  const outIdx = argv.indexOf('--out')
  const target = targetIdx >= 0 ? argv[targetIdx + 1] : 'web'
  const outPath = outIdx >= 0 ? argv[outIdx + 1] : ''
  const requireCargo = argv.includes('--require-cargo')
  const text = generateThirdPartyNotices({ target, requireCargo })
  if (outPath) {
    mkdirSync(dirname(resolve(outPath)), { recursive: true })
    writeFileSync(resolve(outPath), text)
    console.log(`ok: generated ${outPath} (${target}, ${text.length} bytes)`)
  } else {
    process.stdout.write(text)
  }
}
