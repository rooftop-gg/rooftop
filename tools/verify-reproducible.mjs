#!/usr/bin/env node
/**
 * Reproducible Open-Source Build Verifier for Rooftop (`tools/verify-reproducible.mjs`).
 *
 * Verifies:
 * 1. Committed `clients/web/runtime/crypto/wasm/BUILD_INFO.json` and
 *    `clients/android/app/src/main/jniLibs/BUILD_INFO.json` SHA-256 manifests match disk byte-for-byte.
 * 2. `rooftop-crypto` WebAssembly rebuilds byte-for-byte identically to the committed
 *    `clients/web/runtime/crypto/wasm/rooftop_crypto*` artifacts using pinned `--remap-path-prefix`
 *    and exact `wasm-bindgen` lockfile version matching.
 * 3. With `--android`: `rooftop-crypto` Android JNI libraries (`arm64-v8a`, `x86_64`) rebuild
 *    byte-for-byte identically via `clients/android/tools/build-crypto-jni.sh`.
 * 4. Self-hosted Web bundle (`dist/server-web`, zero external analytics) builds deterministically
 *    across two consecutive clean builds with identical SHA-256 digests on every emitted file.
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const verifyAndroid = process.argv.includes('--android')
const env = {
  ...process.env,
  SOURCE_DATE_EPOCH: process.env.SOURCE_DATE_EPOCH || '1700000000',
  TZ: 'UTC',
  LC_ALL: 'C',
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function hashTree(dir) {
  const out = new Map()
  const walk = (cur) => {
    for (const ent of readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(cur, ent.name)
      if (ent.isDirectory()) walk(full)
      else out.set(relative(dir, full), sha256File(full))
    }
  }
  walk(dir)
  return out
}

function versionOf(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return 'unavailable'
  }
}

function checkManifestDigests(dirRel) {
  const dir = join(root, dirRel)
  const info = JSON.parse(readFileSync(join(dir, 'BUILD_INFO.json'), 'utf8'))
  const entries = Object.entries(info.sha256 || {})
  if (!entries.length) throw new Error(`${dirRel}/BUILD_INFO.json missing sha256 entries`)
  for (const [rel, expected] of entries) {
    const actual = sha256File(join(dir, rel))
    if (actual !== expected) {
      throw new Error(`${dirRel}/${rel} digest mismatch: manifest=${expected} disk=${actual}`)
    }
  }
  return info
}

console.log('=== Rooftop Reproducible Build Verification ===')
console.log('rustc       :', versionOf('rustc', ['--version']))
console.log('cargo       :', versionOf('cargo', ['--version']))
console.log('wasm-bindgen:', versionOf('wasm-bindgen', ['--version']))
console.log('bun         :', versionOf('bun', ['--version']))
console.log('node        :', process.version)

// 1. Verify committed SHA-256 manifests before rebuilding.
const wasmInfo = checkManifestDigests('clients/web/runtime/crypto/wasm')
const jniInfo = checkManifestDigests('clients/android/app/src/main/jniLibs')
console.log(`ok   manifests locked (wasm=${Object.keys(wasmInfo.sha256).length} files, android-jni=${Object.keys(jniInfo.sha256).length} files)`)

// 2. Verify committed `rooftop-crypto` WASM artifacts match a fresh deterministic rebuild byte-for-byte.
const wasmDir = join(root, 'clients/web/runtime/crypto/wasm')
const wasmFiles = Object.keys(wasmInfo.sha256)
const beforeWasm = new Map(wasmFiles.map((f) => [f, sha256File(join(wasmDir, f))]))

const tmpBackup = mkdtempSync(join(tmpdir(), 'rooftop-repro-'))
try {
  cpSync(wasmDir, join(tmpBackup, 'wasm-before'), { recursive: true })
  execFileSync('bash', ['tools/build-crypto-wasm.sh'], { cwd: root, env, stdio: 'inherit' })
  const mismatches = []
  for (const f of wasmFiles) {
    const after = sha256File(join(wasmDir, f))
    const before = beforeWasm.get(f)
    if (after !== before) {
      mismatches.push(`${f}: committed=${before} rebuilt=${after}`)
    } else {
      console.log(`ok   wasm ${f}  sha256=${after} (${statSync(join(wasmDir, f)).size} B)`)
    }
  }
  if (mismatches.length > 0) {
    cpSync(join(tmpBackup, 'wasm-before'), wasmDir, { recursive: true })
    throw new Error(`WASM reproducibility mismatch:\n${mismatches.join('\n')}`)
  }

  // 3. Optional `--android` byte-for-byte verification of Android JNI libraries (requires Android NDK + Android Rust targets).
  if (verifyAndroid) {
    const jniDir = join(root, 'clients/android/app/src/main/jniLibs')
    const jniFiles = Object.keys(jniInfo.sha256)
    const beforeJni = new Map(jniFiles.map((f) => [f, sha256File(join(jniDir, f))]))
    cpSync(jniDir, join(tmpBackup, 'jni-before'), { recursive: true })
    execFileSync('bash', ['clients/android/tools/build-crypto-jni.sh'], { cwd: root, env, stdio: 'inherit' })
    const jniMismatches = []
    for (const f of jniFiles) {
      const after = sha256File(join(jniDir, f))
      const before = beforeJni.get(f)
      if (after !== before) {
        jniMismatches.push(`${f}: committed=${before} rebuilt=${after}`)
      } else {
        console.log(`ok   android-jni ${f}  sha256=${after} (${statSync(join(jniDir, f)).size} B)`)
      }
    }
    if (jniMismatches.length > 0) {
      cpSync(join(tmpBackup, 'jni-before'), jniDir, { recursive: true })
      throw new Error(`Android JNI reproducibility mismatch:\n${jniMismatches.join('\n')}`)
    }
  } else {
    console.log('note android-jni manifest verified; pass --android with Android NDK installed to rebuild and verify .so byte-for-byte')
  }

  // 4. Verify self-hosted web client (`dist/server-web`) builds identically across two clean runs.
  const serverWeb = join(root, 'dist/server-web')
  execFileSync(process.execPath, ['tools/build-web.mjs', 'server'], { cwd: root, env, stdio: 'inherit' })
  const run1 = hashTree(serverWeb)
  execFileSync(process.execPath, ['tools/build-web.mjs', 'server'], { cwd: root, env, stdio: 'inherit' })
  const run2 = hashTree(serverWeb)

  if (run1.size !== run2.size || run1.size === 0) {
    throw new Error(`server-web file count mismatch: run1=${run1.size} run2=${run2.size}`)
  }
  const webMismatches = []
  for (const [rel, h1] of run1) {
    const h2 = run2.get(rel)
    if (h1 !== h2) webMismatches.push(`${rel}: run1=${h1} run2=${h2}`)
  }
  if (webMismatches.length > 0) {
    throw new Error(`Web bundle reproducibility mismatch:\n${webMismatches.join('\n')}`)
  }
  const combinedWeb = createHash('sha256')
  for (const [rel, h] of run1) combinedWeb.update(`${h}  ${rel}\n`)
  console.log(`ok   dist/server-web (${run1.size} files deterministic)  tree_sha256=${combinedWeb.digest('hex')}`)

  // 5. Verify zero external analytics scripts exist in the self-hosted web bundle.
  const html = readFileSync(join(serverWeb, 'index.html'), 'utf8')
  if (/zenhook\.dev|googletagmanager|google-analytics/i.test(html)) {
    throw new Error('self-hosted dist/server-web/index.html contains external analytics!')
  }
  console.log('ok   dist/server-web/index.html contains zero external analytics')
} finally {
  rmSync(tmpBackup, { recursive: true, force: true })
}
