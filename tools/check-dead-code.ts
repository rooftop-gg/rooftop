#!/usr/bin/env bun
/**
 * Deterministic cross-platform dead-code gate for Rooftop.
 *
 * Enforces zero dead code across every layer compilers do not catch on their own:
 *   1. TypeScript exported values & types with zero AST references across the repo (web, admin, cli, shared, server, worker, tools)
 *   2. Unused or unbalanced keys in `clients/web/words.ts`
 *   3. Orphan translation keys & broken `{N}` placeholder holes in `shared/lang` and `server/admin/ui/lang`
 *   4. Unused `pub fn` helpers in `clients/desktop/crates/rooftop-*` workspace crates
 *   5. Unscoped blanket `#[allow(dead_code|unused_variables|unused_mut)]` escapes across all Rust crates (including `rooftop-crypto`)
 *   6. Unused Swift helpers, `L10n` properties, `L10n.extraTranslations` keys, and local `let`/`var` bindings in `clients/ios/`
 *   7. Unused Kotlin helpers and `ui/i18n` data class properties in `clients/android/`
 *   8. Unused npm (`package.json`) and Cargo (`clients/desktop` manifests) dependencies
 *   9. Orphan CSS classes in `clients/web/` stylesheets
 *  10. Unreferenced server HTTP routes in `server/` (outside documented external/internal endpoints)
 *  11. Orphan WebSocket protocol events across `shared/` and `server/` vs all clients
 *  12. Orphan static assets across `clients/web/public`, `resources`, `clients/desktop/assets`, `clients/android`, and `clients/ios`
 *
 * Compiler-level unused locals/parameters/imports/dead_code are enforced directly by:
 *   - TypeScript (`noUnusedLocals`, `noUnusedParameters` in tsconfig.json, server/tsconfig.json, worker/tsconfig.json, tools/tsconfig.json)
 *   - Rust (`[workspace.lints.rust]` deny dead_code / unused_imports / unused_variables / unused_mut)
 *   - Android Kotlin (`-Xwarning-level=UNUSED_VARIABLE:error`, `ASSIGNED_VALUE_IS_NEVER_READ:error`, `VARIABLE_NEVER_READ:error`)
 */
import ts from 'typescript'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EXTRA, readLang, said } from './lang.ts'

export const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

export interface DeadCodeFinding {
  category:
    | 'ts-export'
    | 'words-key'
    | 'lang-orphan'
    | 'lang-placeholder'
    | 'admin-lang-orphan'
    | 'admin-lang-placeholder'
    | 'rust-crate-pub-fn'
    | 'rust-blanket-allow'
    | 'swift-func'
    | 'swift-l10n'
    | 'swift-l10n-extra'
    | 'swift-local'
    | 'kotlin-func'
    | 'android-i18n'
    | 'unused-dep'
    | 'css-class'
    | 'server-route'
    | 'protocol-event'
    | 'dead-asset'
  file: string
  line?: number
  symbol: string
  detail: string
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  '.build',
  '.gradle',
  'DerivedData',
  'playwright-report',
  'test-results',
  '.next',
])

const normRel = (root: string, file: string): string => relative(root, file).replaceAll('\\', '/')

function walkFiles(
  root: string,
  relDirs: string[],
  exts: Set<string>,
  skipRel?: (rel: string) => boolean,
): string[] {
  const out: string[] = []
  const visit = (dir: string) => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) {
      if (SKIP_DIRS.has(name)) continue
      const full = join(dir, name)
      const rel = normRel(root, full)
      if (skipRel?.(rel)) continue
      const st = statSync(full)
      if (st.isDirectory()) visit(full)
      else if (exts.has(extname(name).toLowerCase())) out.push(full)
    }
  }
  for (const relDir of relDirs) visit(join(root, relDir))
  return out.sort()
}

const COMMENT_OR_STR_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g

/** Strip line and block comments (preserving line count) while leaving string literals intact. */
function stripComments(source: string): string {
  return source.replace(COMMENT_OR_STR_RE, (m) => (m[0] === '/' ? m.replace(/[^\n]/g, '') : m))
}

const IDENT_RE = /[A-Za-z_][A-Za-z0-9_]*/g

function countIdentifiers(files: string[], strip = true): Map<string, number> {
  const counts = new Map<string, number>()
  for (const file of files) {
    const raw = readFileSync(file, 'utf8')
    const text = strip ? stripComments(raw) : raw
    for (const m of text.matchAll(IDENT_RE)) {
      const id = m[0]
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
  }
  return counts
}

/** Collect every AST identifier, string literal, and module import edge in TypeScript / JS files across the repo. */
interface TsIndex {
  sources: Map<string, ts.SourceFile>
  identFiles: Map<string, Set<string>>
  stringFiles: Map<string, Set<string>>
  namedImports: Map<string, Set<string>>
  wildcardImported: Set<string>
}

function resolveImportTarget(root: string, fromFile: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(fromFile), spec)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    join(base, 'index.js'),
  ]
  if (spec.endsWith('.js')) candidates.unshift(`${base.slice(0, -3)}.ts`)
  for (const cand of candidates) {
    if (existsSync(cand) && statSync(cand).isFile()) return normRel(root, cand)
  }
  return null
}

function buildTsIndex(root: string): TsIndex {
  const exts = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs'])
  const files = walkFiles(
    root,
    ['clients/web', 'clients/cli', 'shared', 'server', 'tools', 'tests', 'worker'],
    exts,
    (rel) => rel === 'shared/notes.ts' || rel.startsWith('clients/web/runtime/crypto/wasm/'),
  )
  const viteCfg = join(root, 'vite.config.ts')
  if (existsSync(viteCfg)) files.push(viteCfg)

  const sources = new Map<string, ts.SourceFile>()
  const identFiles = new Map<string, Set<string>>()
  const stringFiles = new Map<string, Set<string>>()
  const namedImports = new Map<string, Set<string>>()
  const wildcardImported = new Set<string>()

  const addNamedImport = (targetRel: string, name: string) => {
    let s = namedImports.get(targetRel)
    if (!s) { s = new Set(); namedImports.set(targetRel, s) }
    s.add(name)
  }

  for (const file of files) {
    const rel = normRel(root, file)
    const code = readFileSync(file, 'utf8')
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false)
    sources.set(rel, sf)

    const idents = new Set<string>()
    const strings = new Set<string>()
    const walk = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) idents.add(node.text)
      else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) strings.add(node.text)

      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        const target = resolveImportTarget(root, file, node.moduleSpecifier.text)
        if (target) {
          const clause = node.importClause
          if (clause?.namedBindings) {
            if (ts.isNamedImports(clause.namedBindings)) {
              for (const el of clause.namedBindings.elements) {
                addNamedImport(target, el.propertyName?.text ?? el.name.text)
              }
            } else if (ts.isNamespaceImport(clause.namedBindings)) {
              wildcardImported.add(target)
            }
          }
        }
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const target = resolveImportTarget(root, file, node.moduleSpecifier.text)
        if (target) {
          if (node.exportClause && ts.isNamedExports(node.exportClause)) {
            for (const el of node.exportClause.elements) {
              addNamedImport(target, el.propertyName?.text ?? el.name.text)
            }
          } else {
            wildcardImported.add(target)
          }
        }
      } else if (
        ts.isCallExpression(node)
        && node.expression.kind === ts.SyntaxKind.ImportKeyword
        && node.arguments.length >= 1
      ) {
        const arg = node.arguments[0]!
        if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) {
          const target = resolveImportTarget(root, file, arg.text)
          if (target) wildcardImported.add(target)
        }
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        const target = resolveImportTarget(root, file, node.argument.literal.text)
        if (target) {
          if (node.qualifier && ts.isIdentifier(node.qualifier)) addNamedImport(target, node.qualifier.text)
          else wildcardImported.add(target)
        }
      }

      ts.forEachChild(node, walk)
    }
    walk(sf)

    for (const id of idents) {
      let s = identFiles.get(id)
      if (!s) { s = new Set(); identFiles.set(id, s) }
      s.add(rel)
    }
    for (const str of strings) {
      let s = stringFiles.get(str)
      if (!s) { s = new Set(); stringFiles.set(str, s) }
      s.add(rel)
    }
  }
  return { sources, identFiles, stringFiles, namedImports, wildcardImported }
}

/** Count AST identifier references to `name` in `sf` outside the declaration's own `[declStart, declEnd)` span. */
function countInternalAstRefs(sf: ts.SourceFile, name: string, declStart: number, declEnd: number): number {
  let count = 0
  const walk = (node: ts.Node): void => {
    if (node.getStart(sf) >= declStart && node.getEnd() <= declEnd) return
    if (ts.isIdentifier(node) && node.text === name) count++
    ts.forEachChild(node, walk)
  }
  walk(sf)
  return count
}

const TS_ENTRYPOINTS = new Set([
  'clients/web/main.ts',
  'clients/cli/rooftop.ts',
  'server/main.ts',
  'shared/notes.ts',
  'server/admin/ui/bundle.ts',
])

/** 1. Dead exported TypeScript values & types (zero external imports AND zero internal non-self references). */
export function checkDeadTsExports(root: string, index = buildTsIndex(root)): DeadCodeFinding[] {
  const findings: DeadCodeFinding[] = []
  for (const [rel, sf] of index.sources) {
    if (!/^(clients\/web|clients\/cli|shared|server|worker|tools)\//.test(rel)) continue
    if (!rel.endsWith('.ts') || rel.endsWith('.test.ts') || rel.endsWith('.d.ts')) continue
    if (TS_ENTRYPOINTS.has(rel)) continue

    const isWildcard = index.wildcardImported.has(rel)
    const importedNames = index.namedImports.get(rel)
    const inspectExport = (name: string, nameNode: ts.Node, declNode: ts.Node) => {
      if (importedNames?.has(name)) return
      if (isWildcard) {
        const files = index.identFiles.get(name)
        if (files && [...files].some((f) => f !== rel)) return
      }
      const internalRefs = countInternalAstRefs(sf, name, declNode.getStart(sf), declNode.getEnd())
      if (internalRefs === 0) {
        const line = sf.getLineAndCharacterOfPosition(nameNode.getStart(sf)).line + 1
        findings.push({
          category: 'ts-export',
          file: rel,
          line,
          symbol: name,
          detail: `Exported symbol "${name}" has zero references anywhere in the repository.`,
        })
      }
    }

    for (const stmt of sf.statements) {
      const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined
      const isExport = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      const isDefault = mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
      const isDeclare = mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)
      if (!isExport || isDefault || isDeclare) continue

      if (
        (ts.isFunctionDeclaration(stmt)
          || ts.isClassDeclaration(stmt)
          || ts.isEnumDeclaration(stmt)
          || ts.isInterfaceDeclaration(stmt)
          || ts.isTypeAliasDeclaration(stmt))
        && stmt.name
      ) {
        inspectExport(stmt.name.text, stmt.name, stmt)
      } else if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name)) inspectExport(decl.name.text, decl.name, decl)
        }
      }
    }
  }
  return findings
}

/** 2. Unused or mismatched keys in `clients/web/words.ts`. */
export function checkDeadWordsKeys(root: string, index = buildTsIndex(root)): DeadCodeFinding[] {
  const rel = 'clients/web/words.ts'
  const sf = index.sources.get(rel)
  if (!sf) return []

  const tables: Record<'fr' | 'en', Map<string, number>> = { fr: new Map(), en: new Map() }
  const collectKeys = (obj: ts.ObjectLiteralExpression, map: Map<string, number>) => {
    for (const prop of obj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue
      const key = ts.isIdentifier(prop.name)
        ? prop.name.text
        : ts.isStringLiteral(prop.name)
          ? prop.name.text
          : null
      if (!key) continue
      const line = sf.getLineAndCharacterOfPosition(prop.name.getStart(sf)).line + 1
      map.set(key, line)
    }
  }

  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || (decl.name.text !== 'fr' && decl.name.text !== 'en')) continue
      if (decl.initializer && ts.isObjectLiteralExpression(decl.initializer)) {
        collectKeys(decl.initializer, tables[decl.name.text])
      }
    }
  }

  const findings: DeadCodeFinding[] = []
  for (const [key, line] of tables.fr) {
    if (!tables.en.has(key)) {
      findings.push({
        category: 'words-key',
        file: rel,
        line,
        symbol: key,
        detail: `Key "${key}" exists in fr table of clients/web/words.ts but is missing from en.`,
      })
    }
  }
  for (const [key, line] of tables.en) {
    if (!tables.fr.has(key)) {
      findings.push({
        category: 'words-key',
        file: rel,
        line,
        symbol: key,
        detail: `Key "${key}" exists in en table of clients/web/words.ts but is missing from fr.`,
      })
    }
    const idFiles = index.identFiles.get(key)
    const strFiles = index.stringFiles.get(key)
    const usedOutside =
      (idFiles ? [...idFiles].some((f) => f !== rel) : false)
      || (strFiles ? [...strFiles].some((f) => f !== rel) : false)
    if (!usedOutside) {
      findings.push({
        category: 'words-key',
        file: rel,
        line,
        symbol: key,
        detail: `Word key "${key}" in clients/web/words.ts is never referenced outside clients/web/words.ts.`,
      })
    }
  }
  return findings
}

const holesOf = (text: string): string => [...text.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort().join(',')

const INTERP_HOLE =
  '(?:\\$\\{[^}\\n]{1,80}\\}|\\\\\\([^)\\n]{1,80}\\)|\\{[^}\\n]{0,40}\\}|%(?:\\d+\\$)?[a-zA-Z@]+|\\$[a-zA-Z_][a-zA-Z0-9_.]*|["\']\\s*\\+\\s*[^"\'\\n]{1,50}\\s*\\+\\s*["\'])'

const escRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function makeLangKeyRegex(key: string): RegExp {
  const parts = key.split(/(\{\d+\})/g)
  const pat = parts
    .map((p) => {
      if (/^\{\d+\}$/.test(p)) return INTERP_HOLE
      return escRe(p)
        .replaceAll("'", "['’]")
        .replaceAll('’', "['’]")
        .replaceAll('\\.\\.\\.', '(?:\\.\\.\\.|…)')
        .replaceAll('…', '(?:\\.\\.\\.|…)')
        .replaceAll('\n', '(?:\\\\n|\\n)')
    })
    .join('')
  return new RegExp(pat)
}

function keyMatchesCorpus(key: string, corpus: string, corpusLines: string[]): boolean {
  if (corpus.includes(key)) return true
  const alt1 = key.replaceAll('’', "'")
  if (alt1 !== key && corpus.includes(alt1)) return true
  const alt2 = key.replaceAll("'", '’')
  if (alt2 !== key && corpus.includes(alt2)) return true
  const alt3 = key.replaceAll('…', '...')
  if (alt3 !== key && corpus.includes(alt3)) return true
  const alt4 = key.replaceAll('...', '…')
  if (alt4 !== key && corpus.includes(alt4)) return true
  const escaped = JSON.stringify(key).slice(1, -1)
  if (escaped !== key && corpus.includes(escaped)) return true

  const stableChunks = key
    .split(/\{\d+\}|['’…\n]|\.\.\./g)
    .filter((c) => c.length >= 3)
    .sort((a, b) => b.length - a.length)
  const anchor = stableChunks[0]
  if (anchor && !corpus.includes(anchor)) return false
  const rx = makeLangKeyRegex(key)
  return anchor
    ? corpusLines.some((line) => line.includes(anchor) && rx.test(line))
    : rx.test(corpus)
}

/** 3A. Orphan translation keys & mismatched `{N}` placeholder holes in `shared/lang`. */
export function checkDeadLangKeys(root: string): DeadCodeFinding[] {
  const langDir = join(root, 'shared', 'lang')
  if (!existsSync(langDir)) return []

  const findings: DeadCodeFinding[] = []
  const { all } = said(root)
  const allKeys = new Map<string, string[]>()

  for (const lang of EXTRA) {
    const filePath = join(langDir, `${lang}.json`)
    if (!existsSync(filePath)) continue
    const rel = normRel(root, filePath)
    const table = readLang(lang, root)
    for (const [en, translated] of Object.entries(table)) {
      if (holesOf(en) !== holesOf(translated)) {
        findings.push({
          category: 'lang-placeholder',
          file: rel,
          symbol: en,
          detail: `Placeholder holes differ in ${rel}: "${en}" -> "${translated}".`,
        })
      }
      let langs = allKeys.get(en)
      if (!langs) { langs = []; allKeys.set(en, langs) }
      langs.push(lang)
    }
  }

  const notInSaid = [...allKeys.keys()].filter((k) => !all.has(k)).sort()
  if (notInSaid.length === 0) return findings

  const skipNames = new Set(['package-lock.json', 'Cargo.lock', 'notes-lang.json'])
  const sourceExts = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.rs', '.swift', '.kt', '.kts', '.html', '.xml', '.plist'])
  const topDirs = ['clients', 'shared', 'server', 'worker', 'tools', 'tests']
  const files = walkFiles(
    root,
    topDirs,
    sourceExts,
    (rel) =>
      rel.startsWith('shared/lang/')
      || rel.startsWith('shared/changelog/')
      || rel.startsWith('clients/desktop/patches/')
      || skipNames.has(rel.split('/').pop() ?? ''),
  )
  const corpus = files
    .map((f) => readFileSync(f, 'utf8').replaceAll("\\'", "'").replaceAll('\\"', '"'))
    .join('\n')
  const corpusLines = corpus.split('\n')

  for (const key of notInSaid) {
    if (keyMatchesCorpus(key, corpus, corpusLines)) continue
    const langs = allKeys.get(key) ?? []
    findings.push({
      category: 'lang-orphan',
      file: `shared/lang/{${langs.join(',')}}.json`,
      symbol: key,
      detail: `Orphan translation key "${key}" is absent from tools/lang.ts and has zero codebase matches (${langs.length} language file(s)).`,
    })
  }
  return findings
}

/** 3B. Orphan translation keys & mismatched `{N}` placeholder holes in `server/admin/ui/lang`. */
export function checkDeadAdminLangKeys(root: string): DeadCodeFinding[] {
  const langDir = join(root, 'server', 'admin', 'ui', 'lang')
  if (!existsSync(langDir)) return []

  const findings: DeadCodeFinding[] = []
  const allKeys = new Map<string, string[]>()

  for (const name of readdirSync(langDir).sort()) {
    if (!name.endsWith('.json')) continue
    const lang = name.slice(0, -5)
    const filePath = join(langDir, name)
    const rel = normRel(root, filePath)
    const table = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, string>
    for (const [en, translated] of Object.entries(table)) {
      if (holesOf(en) !== holesOf(translated)) {
        findings.push({
          category: 'admin-lang-placeholder',
          file: rel,
          symbol: en,
          detail: `Placeholder holes differ in ${rel}: "${en}" -> "${translated}".`,
        })
      }
      let langs = allKeys.get(en)
      if (!langs) { langs = []; allKeys.set(en, langs) }
      langs.push(lang)
    }
  }
  if (allKeys.size === 0) return findings

  const adminFiles = walkFiles(
    root,
    ['server/admin/ui'],
    new Set(['.ts', '.js', '.mjs', '.html', '.css']),
    (rel) => rel.startsWith('server/admin/ui/lang/'),
  )
  const corpus = adminFiles
    .map((f) => readFileSync(f, 'utf8').replaceAll("\\'", "'").replaceAll('\\"', '"').replaceAll('\\n', '\n'))
    .join('\n')
  const corpusLines = corpus.split('\n')

  for (const key of [...allKeys.keys()].sort()) {
    if (keyMatchesCorpus(key, corpus, corpusLines)) continue
    const langs = allKeys.get(key) ?? []
    findings.push({
      category: 'admin-lang-orphan',
      file: `server/admin/ui/lang/{${langs.join(',')}}.json`,
      symbol: key,
      detail: `Orphan admin translation key "${key}" has zero matches in server/admin/ui/ (${langs.length} language file(s)).`,
    })
  }
  return findings
}

const RUST_SKIP_FNS = new Set([
  'new', 'default', 'fmt', 'drop', 'clone', 'eq', 'cmp', 'partial_cmp', 'hash',
  'from', 'into', 'try_from', 'deref', 'as_ref', 'main',
])

/** 4. Dead `pub fn` in `clients/desktop/crates/rooftop-*` workspace crates (excluding `rooftop-crypto` FFI/WASM surface). */
export function checkDeadRustCratePubFns(root: string): DeadCodeFinding[] {
  const cratesRoot = join(root, 'clients', 'desktop', 'crates')
  if (!existsSync(cratesRoot)) return []

  const allFiles = walkFiles(
    root,
    ['clients/desktop/src', 'clients/desktop/crates', 'clients/ios', 'clients/android', 'clients/web', 'tools'],
    new Set(['.rs', '.swift', '.kt', '.ts', '.js', '.mjs']),
    (rel) => rel.includes('zenhook-feedback') || rel.startsWith('clients/desktop/patches/'),
  )
  const counts = countIdentifiers(allFiles, true)

  const targetCrates = [
    'clients/desktop/crates/rooftop-audio/src',
    'clients/desktop/crates/rooftop-core/src',
    'clients/desktop/crates/rooftop-embed/src',
    'clients/desktop/crates/rooftop-net/src',
    'clients/desktop/crates/rooftop-platform/src',
    'clients/desktop/crates/rooftop-rtc/src',
  ]
  const targetFiles = walkFiles(
    root,
    targetCrates,
    new Set(['.rs']),
    (rel) => rel.endsWith('_tests.rs') || rel.endsWith('/tests.rs'),
  )

  const findings: DeadCodeFinding[] = []
  const pubFnRe = /^pub\s+(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/
  for (const file of targetFiles) {
    const rel = normRel(root, file)
    const lines = stripComments(readFileSync(file, 'utf8')).split('\n')
    let inCfgTest = false
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i]!.trim()
      if (s.startsWith('#[cfg(test)]')) inCfgTest = true
      if (inCfgTest) continue
      const prev = i > 0 ? lines[i - 1]!.trim() : ''
      if (prev.includes('#[test]') || prev.includes('#[allow(dead_code)]') || prev.includes('no_mangle')) continue
      const m = pubFnRe.exec(s)
      if (!m) continue
      const name = m[1]!
      if (RUST_SKIP_FNS.has(name) || name.startsWith('_')) continue
      if ((counts.get(name) ?? 0) <= 1) {
        findings.push({
          category: 'rust-crate-pub-fn',
          file: rel,
          line: i + 1,
          symbol: name,
          detail: `Rust crate pub fn "${name}" has zero callers across the workspace.`,
        })
      }
    }
  }
  return findings
}

/** 5. Block unscoped blanket `#[allow(dead_code|unused_variables|unused_mut)]` escapes in Rust workspace crates. */
export function checkBlanketRustAllows(root: string): DeadCodeFinding[] {
  const rsFiles = walkFiles(
    root,
    ['clients/desktop/src', 'clients/desktop/crates'],
    new Set(['.rs']),
    (rel) =>
      rel.includes('zenhook-feedback')
      || rel.startsWith('clients/desktop/patches/')
      || rel.endsWith('_tests.rs')
      || rel.endsWith('/tests.rs'),
  )
  const findings: DeadCodeFinding[] = []
  const blanketRe = /#\[allow\((dead_code|unused_variables|unused_mut)\)\]/

  for (const file of rsFiles) {
    const rel = normRel(root, file)
    const lines = readFileSync(file, 'utf8').split('\n')
    let inCfgTest = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const trimmed = line.trim()
      if (trimmed.startsWith('#[cfg(test)]')) inCfgTest = true
      if (inCfgTest) continue
      const m = blanketRe.exec(trimmed)
      if (!m) continue
      if (line.includes('// allow-dead-code:') || line.includes('// allow-unused:')) continue
      findings.push({
        category: 'rust-blanket-allow',
        file: rel,
        line: i + 1,
        symbol: m[1]!,
        detail: `Unscoped #[allow(${m[1]})] bypasses workspace dead-code denial; remove it, scope it with #[cfg_attr(...)], or document why.`,
      })
    }
  }
  return findings
}

const SWIFT_PROTOCOL_METHODS = new Set([
  'init', 'deinit', 'body', 'main', 'encode', 'hash', 'description', 'debugDescription',
  'makeUIView', 'updateUIView', 'dismantleUIView',
  'makeUIViewController', 'updateUIViewController', 'dismantleUIViewController',
  'makeCoordinator', 'makeBody', 'path', 'sizeThatFits', 'placeSubviews',
  'layoutSubviews', 'draw', 'viewDidLoad', 'viewWillAppear', 'viewDidAppear',
  'viewWillDisappear', 'viewDidDisappear', 'didReceive', 'serviceExtensionTimeWillExpire',
  'getTimeline', 'getSnapshot', 'placeholder', 'application', 'scene',
])

const SWIFT_DELEGATE_SCOPE_RE =
  /\b(?:extension|class|struct|actor)\s+[A-Za-z_][A-Za-z0-9_<>,.\s]*:\s*[^{]*[A-Za-z0-9_]*(?:Delegate|DataSource|Representable|Provider|Providing|Controller|Layout|Shape|ViewModifier|ButtonStyle|TimelineProvider)\b/

/** 6A. Dead Swift helper functions, `L10n` properties, and `L10n.extraTranslations` keys in `clients/ios/`. */
export function checkDeadSwiftHelpers(root: string): DeadCodeFinding[] {
  const swiftSrcRoot = join(root, 'clients/ios/App/RooftopApp/Sources/RooftopApp')
  if (!existsSync(swiftSrcRoot)) return []

  const allIosFiles = walkFiles(root, ['clients/ios'], new Set(['.swift', '.m', '.h', '.plist', '.metal']))
  const counts = countIdentifiers(allIosFiles, true)
  const swiftFiles = walkFiles(root, ['clients/ios/App/RooftopApp/Sources/RooftopApp'], new Set(['.swift']))

  const findings: DeadCodeFinding[] = []
  const funcRe =
    /^(?:(?:public|internal|private|fileprivate|final|static|class|mutating|nonisolated|@discardableResult|@MainActor)\s+)*func\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/

  for (const file of swiftFiles) {
    const rel = normRel(root, file)
    const lines = stripComments(readFileSync(file, 'utf8')).split('\n')
    let braceDepth = 0
    const delegateDepths: number[] = []
    let pendingDelegateScope = false
    let pendingProtocol = false
    const protocolDepths: number[] = []

    for (let i = 0; i < lines.length; i++) {
      const s = lines[i]!.trim()
      if (SWIFT_DELEGATE_SCOPE_RE.test(s)) pendingDelegateScope = true
      if (/^(?:public|internal|private|fileprivate)?\s*protocol\b/.test(s)) pendingProtocol = true

      const inDelegate = delegateDepths.length > 0
      const inProtocol = protocolDepths.length > 0
      const prev = i > 0 ? lines[i - 1]!.trim() : ''

      if (
        !inDelegate
        && !inProtocol
        && !s.includes('override ')
        && !s.includes('@objc')
        && !s.includes('@IBAction')
        && !prev.includes('@objc')
        && !prev.includes('@IBAction')
      ) {
        const m = funcRe.exec(s)
        if (m) {
          const name = m[1]!
          if (!SWIFT_PROTOCOL_METHODS.has(name) && !name.startsWith('_') && (counts.get(name) ?? 0) <= 1) {
            findings.push({
              category: 'swift-func',
              file: rel,
              line: i + 1,
              symbol: name,
              detail: `Swift function "${name}" has zero callers across clients/ios/.`,
            })
          }
        }
      }

      const opens = (s.match(/\{/g) ?? []).length
      const closes = (s.match(/\}/g) ?? []).length
      if (opens > 0) {
        if (pendingDelegateScope) { delegateDepths.push(braceDepth + 1); pendingDelegateScope = false }
        if (pendingProtocol) { protocolDepths.push(braceDepth + 1); pendingProtocol = false }
      }
      braceDepth = Math.max(0, braceDepth + opens - closes)
      while (delegateDepths.length > 0 && braceDepth < delegateDepths[delegateDepths.length - 1]!) delegateDepths.pop()
      while (protocolDepths.length > 0 && braceDepth < protocolDepths[protocolDepths.length - 1]!) protocolDepths.pop()
    }
  }

  const l10nPath = join(root, 'clients/ios/App/RooftopApp/Sources/RooftopApp/Theme/L10n.swift')
  if (existsSync(l10nPath)) {
    const rel = normRel(root, l10nPath)
    const rawL10n = readFileSync(l10nPath, 'utf8')
    const lines = stripComments(rawL10n).split('\n')
    const varRe = /^public\s+var\s+([A-Za-z_][A-Za-z0-9_]*)\s*:/
    for (let i = 0; i < lines.length; i++) {
      const m = varRe.exec(lines[i]!.trim())
      if (!m) continue
      const name = m[1]!
      if ((counts.get(name) ?? 0) <= 1) {
        findings.push({
          category: 'swift-l10n',
          file: rel,
          line: i + 1,
          symbol: name,
          detail: `Swift L10n property "${name}" has zero callers across clients/ios/.`,
        })
      }
    }

    const extraDecl = rawL10n.indexOf('private static let extraTranslations')
    if (extraDecl >= 0) {
      const extraEnd = rawL10n.indexOf('\n    ]', extraDecl)
      const extraBlockStartLine = rawL10n.slice(0, extraDecl).split('\n').length
      const extraBlock = rawL10n.slice(extraDecl, extraEnd > extraDecl ? extraEnd : undefined)
      const l10nOutsideExtra = rawL10n.slice(0, extraDecl) + (extraEnd > extraDecl ? rawL10n.slice(extraEnd) : '')
      const otherSwiftText = allIosFiles
        .filter((f) => f !== l10nPath && f.endsWith('.swift'))
        .map((f) => readFileSync(f, 'utf8'))
        .join('\n')
      const swiftCorpus = `${otherSwiftText}\n${l10nOutsideExtra}`.replaceAll('\\"', '"').replaceAll('\\n', '\n')
      const swiftCorpusLines = swiftCorpus.split('\n')

      const extraLines = extraBlock.split('\n')
      const entryRe = /^\s*"((?:\\.|[^"\\])*)":\s*\.init\(/
      for (let i = 0; i < extraLines.length; i++) {
        const m = entryRe.exec(extraLines[i]!)
        if (!m) continue
        const key = JSON.parse(`"${m[1]!}"`) as string
        if (!keyMatchesCorpus(key, swiftCorpus, swiftCorpusLines)) {
          findings.push({
            category: 'swift-l10n-extra',
            file: rel,
            line: extraBlockStartLine + i,
            symbol: key,
            detail: `Swift L10n.extraTranslations key "${key}" has zero matches across clients/ios/.`,
          })
        }
      }
    }
  }

  return findings
}

/** 6B. Unused local `let`/`var` bindings inside Swift function bodies in `clients/ios/`. */
export function checkDeadSwiftLocals(root: string): DeadCodeFinding[] {
  const swiftSrcRoot = join(root, 'clients/ios/App/RooftopApp/Sources/RooftopApp')
  if (!existsSync(swiftSrcRoot)) return []

  const swiftFiles = walkFiles(root, ['clients/ios/App/RooftopApp/Sources/RooftopApp'], new Set(['.swift']))
  const findings: DeadCodeFinding[] = []
  const funcStartRe =
    /^(?:(?:public|internal|private|fileprivate|final|static|class|override|mutating|nonisolated|@discardableResult|@MainActor)\s+)*func\s+/
  const localDeclRe = /^(?:let|var)\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^=]+)?=/

  for (const file of swiftFiles) {
    const rel = normRel(root, file)
    const lines = stripComments(readFileSync(file, 'utf8')).split('\n')
    let i = 0
    while (i < lines.length) {
      const s = lines[i]!.trim()
      if (funcStartRe.test(s) && s.includes('{')) {
        const start = i
        let depth = (s.match(/\{/g) ?? []).length - (s.match(/\}/g) ?? []).length
        let j = i + 1
        while (j < lines.length && depth > 0) {
          const line = lines[j]!
          depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length
          j++
        }
        const bodyLines = lines.slice(start, j)
        const bodyText = bodyLines.join('\n')
        const bodyCounts = new Map<string, number>()
        for (const m of bodyText.matchAll(IDENT_RE)) {
          bodyCounts.set(m[0], (bodyCounts.get(m[0]) ?? 0) + 1)
        }
        for (let off = 1; off < bodyLines.length; off++) {
          const bs = bodyLines[off]!.trim()
          const m = localDeclRe.exec(bs)
          if (!m) continue
          const name = m[1]!
          if (name.startsWith('_')) continue
          if ((bodyCounts.get(name) ?? 0) <= 1) {
            findings.push({
              category: 'swift-local',
              file: rel,
              line: start + off + 1,
              symbol: name,
              detail: `Local Swift binding "${name}" is never read inside its function body.`,
            })
          }
        }
        i = j
      } else {
        i++
      }
    }
  }
  return findings
}

const KOTLIN_SKIP_FUNS = new Set([
  'main', 'toString', 'equals', 'hashCode', 'compareTo', 'invoke', 'get', 'set', 'iterator',
  'onCreate', 'onStart', 'onResume', 'onPause', 'onStop', 'onDestroy', 'onNewIntent',
  'onMessageReceived', 'onNewToken', 'onReceive', 'onBind', 'onStartCommand', 'onTaskRemoved',
  'doWork', 'create', 'provide', 'serialize', 'deserialize',
])

/** 7A. Dead Kotlin helper functions in `clients/android/app/src/main/java/gg/rooftop/Rooftop`. */
export function checkDeadKotlinHelpers(root: string): DeadCodeFinding[] {
  const ktSrcRoot = join(root, 'clients/android/app/src/main/java/gg/rooftop/Rooftop')
  if (!existsSync(ktSrcRoot)) return []

  const allAndroidFiles = walkFiles(root, ['clients/android'], new Set(['.kt', '.kts', '.java', '.xml']))
  const counts = countIdentifiers(allAndroidFiles, true)
  const ktFiles = walkFiles(root, ['clients/android/app/src/main/java/gg/rooftop/Rooftop'], new Set(['.kt']))

  const findings: DeadCodeFinding[] = []
  const funRe =
    /^(?:(?:public|internal|private|protected|inline|suspend|tailrec|infix|open|final)\s+)*fun\s+(?:<[^>]+>\s+)?(?:[A-Za-z0-9_?.<>]+\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/

  for (const file of ktFiles) {
    const rel = normRel(root, file)
    const lines = stripComments(readFileSync(file, 'utf8')).split('\n')
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i]!.trim()
      if (/\b(?:override|operator|abstract|external|actual|expect)\s+/.test(s)) continue
      const prevBlock = lines.slice(Math.max(0, i - 3), i).join('\n')
      if (prevBlock.includes('@Preview') || prevBlock.includes('@JavascriptInterface')) continue
      const m = funRe.exec(s)
      if (!m) continue
      const name = m[1]!
      if (KOTLIN_SKIP_FUNS.has(name) || name.startsWith('_')) continue
      if ((counts.get(name) ?? 0) <= 1) {
        findings.push({
          category: 'kotlin-func',
          file: rel,
          line: i + 1,
          symbol: name,
          detail: `Kotlin function "${name}" has zero callers across clients/android/.`,
        })
      }
    }
  }
  return findings
}

/** 7B. Unused data class properties in `clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/i18n`. */
export function checkDeadAndroidI18nProps(root: string): DeadCodeFinding[] {
  const i18nRel = 'clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/i18n'
  const i18nDir = join(root, i18nRel)
  if (!existsSync(i18nDir)) return []

  const otherAndroidFiles = walkFiles(
    root,
    ['clients/android'],
    new Set(['.kt', '.java']),
    (rel) => rel.startsWith(`${i18nRel}/`),
  )
  const otherIdents = new Set<string>(countIdentifiers(otherAndroidFiles, true).keys())

  const findings: DeadCodeFinding[] = []
  const propRe = /^val\s+([A-Za-z_][A-Za-z0-9_]*)\s*:/

  for (const file of walkFiles(root, [i18nRel], new Set(['.kt']))) {
    const rel = normRel(root, file)
    const stripped = stripComments(readFileSync(file, 'utf8'))
    const lines = stripped.split('\n')
    let inDataClass = false
    for (let i = 0; i < lines.length; i++) {
      const s = lines[i]!.trim()
      if (s.startsWith('data class ')) inDataClass = true
      if (!inDataClass) continue
      const m = propRe.exec(s)
      if (m) {
        const prop = m[1]!
        if (!otherIdents.has(prop)) {
          const internalRefRe = new RegExp(`(?:\\.|(?<!val\\s))\\b${escRe(prop)}\\b(?!\\s*=)(?!\\s*:)`)
          if (!internalRefRe.test(stripped)) {
            findings.push({
              category: 'android-i18n',
              file: rel,
              line: i + 1,
              symbol: prop,
              detail: `Android i18n property "${prop}" in ${rel} is never referenced.`,
            })
          }
        }
      }
      if (s.startsWith(')')) inDataClass = false
    }
  }
  return findings
}

const ALWAYS_ALLOWED_NPM_DEPS = new Set([
  '@types/bun',
  '@types/node',
  '@typescript/native',
  'typescript',
  'vite',
  'playwright',
  'wrangler',
])

const ALWAYS_ALLOWED_CARGO_DEPS = new Set([
  'getrandom_02', // Enables wasm_js/js feature unification for transitive rand_core 0.6 on wasm32.
])

/** 8. Unused npm (`package.json`) and Cargo (`clients/desktop` workspace manifests) dependencies. */
export function checkUnusedDependencies(root: string): DeadCodeFinding[] {
  const findings: DeadCodeFinding[] = []

  const pkgPath = join(root, 'package.json')
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
      scripts?: Record<string, string>
    }
    const deps = new Set([
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ])
    const scriptsText = JSON.stringify(pkg.scripts ?? {})
    const repoFiles = walkFiles(
      root,
      ['clients', 'shared', 'server', 'tools', 'tests', 'worker', 'deploy'],
      new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.sh', '.html', '.yml', '.yaml']),
      (rel) =>
        rel.startsWith('shared/lang/')
        || rel.startsWith('server/admin/ui/lang/')
        || rel.startsWith('shared/changelog/'),
    )
    for (const top of ['vite.config.ts', 'tsconfig.json', 'server/tsconfig.json']) {
      const p = join(root, top)
      if (existsSync(p)) repoFiles.push(p)
    }
    const corpus = repoFiles.map((f) => readFileSync(f, 'utf8')).join('\n')

    for (const dep of [...deps].sort()) {
      if (ALWAYS_ALLOWED_NPM_DEPS.has(dep)) continue
      if (dep.startsWith('@types/')) {
        const base = dep.slice('@types/'.length).replace('__', '/')
        if (deps.has(base) || corpus.includes(base)) continue
      }
      const short = dep.split('/').pop() ?? dep
      if (corpus.includes(dep) || scriptsText.includes(short)) continue
      findings.push({
        category: 'unused-dep',
        file: 'package.json',
        symbol: dep,
        detail: `npm dependency "${dep}" in package.json has zero references across the repository.`,
      })
    }
  }

  const desktopRoot = join(root, 'clients', 'desktop')
  if (existsSync(join(desktopRoot, 'Cargo.toml'))) {
    const cargoManifests = [join(desktopRoot, 'Cargo.toml')]
    const cratesDir = join(desktopRoot, 'crates')
    if (existsSync(cratesDir)) {
      for (const name of readdirSync(cratesDir).sort()) {
        if (name === 'zenhook-feedback') continue
        const mf = join(cratesDir, name, 'Cargo.toml')
        if (existsSync(mf)) cargoManifests.push(mf)
      }
    }

    for (const mf of cargoManifests) {
      const relMf = normRel(root, mf)
      const crateDir = dirname(mf)
      const crateRel = normRel(root, crateDir)
      const rsFiles = walkFiles(
        root,
        [crateRel],
        new Set(['.rs']),
        (rel) =>
          crateRel === 'clients/desktop'
          && (rel.startsWith('clients/desktop/crates/') || rel.startsWith('clients/desktop/patches/')),
      )
      const rsCorpus = rsFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
      const rsIdents = new Set<string>()
      for (const m of rsCorpus.matchAll(IDENT_RE)) rsIdents.add(m[0])

      const lines = readFileSync(mf, 'utf8').split('\n')
      let section = ''
      for (let i = 0; i < lines.length; i++) {
        const s = lines[i]!.trim()
        if (s.startsWith('[')) { section = s; continue }
        if (!section.includes('dependencies]')) continue
        const m = /^([A-Za-z0-9_-]+)\s*=/.exec(s)
        if (!m) continue
        const crate = m[1]!
        if (ALWAYS_ALLOWED_CARGO_DEPS.has(crate)) continue
        const ident = crate.replaceAll('-', '_')
        if (!rsIdents.has(ident)) {
          findings.push({
            category: 'unused-dep',
            file: relMf,
            line: i + 1,
            symbol: crate,
            detail: `Cargo dependency "${crate}" in ${relMf} is never referenced in its Rust sources.`,
          })
        }
      }
    }
  }

  return findings
}

/** 9. Orphan CSS classes in `clients/web/` stylesheets with zero literal or dynamic-template matches in code. */
export function checkDeadCssClasses(root: string): DeadCodeFinding[] {
  const webDir = join(root, 'clients', 'web')
  if (!existsSync(webDir)) return []

  const cssFiles = walkFiles(root, ['clients/web'], new Set(['.css']))
  if (cssFiles.length === 0) return []

  const codeFiles = walkFiles(
    root,
    ['clients/web', 'shared', 'tests', 'tools'],
    new Set(['.ts', '.tsx', '.js', '.mjs', '.html']),
    (rel) => rel.startsWith('server/admin/ui/lang/') || rel.startsWith('shared/lang/'),
  )
  const codeTokens = new Set<string>()
  const dynPrefixes = new Set<string>()
  const cssTokRe = /[a-zA-Z_-][a-zA-Z0-9_-]*/g
  const dynPrefixRe = /([a-zA-Z_][a-zA-Z0-9_-]*)\$\{/g

  for (const file of codeFiles) {
    const txt = readFileSync(file, 'utf8')
    for (const m of txt.matchAll(cssTokRe)) codeTokens.add(m[0])
    for (const m of txt.matchAll(dynPrefixRe)) dynPrefixes.add(m[1]!)
  }
  const prefixList = [...dynPrefixes]

  const seen = new Map<string, { file: string; line: number }>()
  for (const file of cssFiles) {
    const rel = normRel(root, file)
    const stripped = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    const lines = stripped.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const s = line.trim()
      if (!s || s.startsWith('@')) continue
      if (s.includes(':') && !s.includes('{') && s.endsWith(';')) continue
      const selPart = line.split('{')[0]!.replace(/\d+\.\d+/g, '')
      for (const m of selPart.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
        const cls = m[1]!
        if (!seen.has(cls)) seen.set(cls, { file: rel, line: i + 1 })
      }
    }
  }

  const findings: DeadCodeFinding[] = []
  for (const [cls, loc] of [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (codeTokens.has(cls)) continue
    if (prefixList.some((p) => cls.startsWith(p))) continue
    findings.push({
      category: 'css-class',
      file: loc.file,
      line: loc.line,
      symbol: `.${cls}`,
      detail: `CSS class ".${cls}" in ${loc.file} has zero literal or dynamic references in code.`,
    })
  }
  return findings
}

/** Documented external, server-to-server, webhook, public audit, and intentional redirect/tombstone HTTP routes. */
const EXTERNAL_OR_INTERNAL_ROUTES = new Set([
  // Between the server and its doorkeeper, and for whoever watches it (server/gate/gate.ts).
  '/gate/given',
  '/gate/health',
  '/gate/pause',
  '/',
  '/index.html',
  '/ws',
  '/api/',
  '/api/health',
  '/api/numbers',
  '/api/internal/places',
  '/api/internal/places/',
  '/api/internal/node-stats',
  '/api/feedback/site',
  '/api/calendar/',
  '/api/calendar/me.ics',
  '/api/events/',
  '/api/kt/sth',
  '/api/kt/consistency',
  '/account/jwks.json',
  '/account/internal/lookup-email',
  '/account/admin/auth-stats',
  '/guest',
  '/guest/',
  '/api/guest-rooms',
  '/rtc/v1/validate',
  '/files/',
  '/home/files/',
  '/feedback/',
  '/invite.jpg',
  '/admin',
  '/admin/',
  '/admin/index.html',
  '/admin/door.css',
  '/admin/door.js',
  '/admin/admin.css',
  '/admin/admin.js',
  '/admin/ext.css',
  '/admin/ext.js',
  '/admin/favicon.svg',
  '/robots.txt',
])

/** 10. Server HTTP routes in `server/` with zero callers across clients, worker, or tools (and staleness check on external allowlist). */
export function checkDeadServerRoutes(root: string): DeadCodeFinding[] {
  const serverDir = join(root, 'server')
  if (!existsSync(serverDir)) return []

  const serverFiles = walkFiles(root, ['server'], new Set(['.ts']), (rel) => rel.endsWith('.test.ts'))
  if (serverFiles.length === 0) return []

  const routeRe = /(?:url\.pathname|pathname|path)\s*(?:===|\.startsWith\()\s*['"](\/[^'"\s]+)['"]/g
  const routes = new Map<string, { file: string; line: number }>()
  for (const file of serverFiles) {
    const rel = normRel(root, file)
    const lines = readFileSync(file, 'utf8').split('\n')
    for (let i = 0; i < lines.length; i++) {
      for (const m of lines[i]!.matchAll(routeRe)) {
        const route = m[1]!
        if (!routes.has(route)) routes.set(route, { file: rel, line: i + 1 })
      }
    }
  }

  const callerFiles = walkFiles(
    root,
    ['clients/web', 'clients/desktop', 'clients/ios', 'clients/android', 'clients/cli', 'server/admin/ui', 'worker', 'tools', 'shared', 'deploy'],
    new Set(['.ts', '.tsx', '.js', '.mjs', '.html', '.rs', '.swift', '.kt', '.sh', '.json', '.yml', '.yaml']),
    (rel) =>
      rel.endsWith('.test.ts')
      || rel.startsWith('clients/desktop/patches/')
      || rel.startsWith('shared/lang/')
      || rel.startsWith('server/admin/ui/lang/'),
  )
  const corpusParts: string[] = []
  for (const f of callerFiles) corpusParts.push(readFileSync(f, 'utf8'))
  const corpus = corpusParts.join('\n')

  const findings: DeadCodeFinding[] = []
  for (const [route, loc] of [...routes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (EXTERNAL_OR_INTERNAL_ROUTES.has(route)) continue
    const base = route.endsWith('/') ? route.slice(0, -1) : route
    if (corpus.includes(route) || (base && corpus.includes(base))) continue
    // Dynamic admin API helpers like `api('/api/admin/' + path)` or CLI `feedbacks/purge`
    if (route.startsWith('/api/admin/')) {
      const tail = route.slice('/api/admin/'.length)
      if (tail && corpus.includes(tail)) continue
    }
    findings.push({
      category: 'server-route',
      file: loc.file,
      line: loc.line,
      symbol: route,
      detail: `Server HTTP route "${route}" has zero references across clients, worker, or tools.`,
    })
  }

  // Staleness check on full repo: every documented external/internal route must still exist in server/.
  if (existsSync(join(root, 'server/host/front/front.ts'))) {
    for (const allowed of EXTERNAL_OR_INTERNAL_ROUTES) {
      if (allowed === '/' || allowed === '/admin' || allowed.startsWith('/admin/')) continue
      if (!routes.has(allowed)) {
        findings.push({
          category: 'server-route',
          file: 'tools/check-dead-code.ts',
          symbol: allowed,
          detail: `Allowlisted external/internal route "${allowed}" is no longer registered in server/; remove it from EXTERNAL_OR_INTERNAL_ROUTES.`,
        })
      }
    }
  }
  return findings
}

/** Backward-compatibility WS protocol events kept for already-shipped older clients (mirrors shared/parity.test.ts). */
const PROTOCOL_COMPAT_EVENTS = new Set(['inspected'])

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function hasProtocolToken(corpus: string, ev: string): boolean {
  const esc = escapeRegExp(ev)
  if (new RegExp(`['"]${esc}['"]`).test(corpus)) return true
  if (new RegExp(`\\b${esc}\\s*(?:\\(|:)`).test(corpus)) return true
  const pascal = ev.split(/[_:-]/).map((w) => (w ? w[0]!.toUpperCase() + w.slice(1) : '')).join('')
  if (pascal && new RegExp(`\\b${escapeRegExp(pascal)}\\b`).test(corpus)) return true
  return false
}

/** 11. WebSocket protocol events in `shared/` and `server/` missing from either server or all clients. */
export function checkDeadProtocolEvents(root: string): DeadCodeFinding[] {
  const protoFiles = ['shared/protocol.ts', 'shared/home.ts']
    .map((rel) => join(root, rel))
    .filter((f) => existsSync(f))
  const protoDir = join(root, 'shared/protocol')
  if (existsSync(protoDir)) {
    for (const f of walkFiles(root, ['shared/protocol'], new Set(['.ts']), (rel) => rel.endsWith('.test.ts'))) {
      protoFiles.push(f)
    }
  }
  if (protoFiles.length === 0) return []

  const events = new Map<string, { file: string; line: number }>()
  const tRe = /\bt\s*:\s*['"]([a-z][a-z0-9_:-]{1,40})['"]/g
  for (const file of protoFiles) {
    const rel = normRel(root, file)
    const lines = readFileSync(file, 'utf8').split('\n')
    for (let i = 0; i < lines.length; i++) {
      for (const m of lines[i]!.matchAll(tRe)) {
        const ev = m[1]!
        if (!events.has(ev)) events.set(ev, { file: rel, line: i + 1 })
      }
    }
  }

  // Also collect server/place/messages handler keys so an unregistered protocol handler cannot slip through.
  const placeMsgDir = join(root, 'server/place/messages')
  if (existsSync(placeMsgDir)) {
    for (const file of walkFiles(root, ['server/place/messages'], new Set(['.ts']), (rel) => rel.endsWith('receive.ts') || rel.endsWith('.test.ts'))) {
      const rel = normRel(root, file)
      const txt = readFileSync(file, 'utf8')
      const m = /\n  return \{\n([\s\S]*)\n  \}\s*(?:satisfies|as)?\b/.exec(txt)
      if (!m) continue
      const baseLine = txt.slice(0, m.index).split('\n').length
      const bodyLines = m[1]!.split('\n')
      for (let i = 0; i < bodyLines.length; i++) {
        const km = /^    ([a-z][a-z0-9_]*)\s*(?:\(|:|,)/.exec(bodyLines[i]!)
        if (km && !events.has(km[1]!)) events.set(km[1]!, { file: rel, line: baseLine + i + 1 })
      }
    }
  }

  const serverFiles = walkFiles(root, ['server'], new Set(['.ts']), (rel) => rel.endsWith('.test.ts'))
  const clientFiles = walkFiles(
    root,
    ['clients/web', 'clients/desktop', 'clients/ios', 'clients/android', 'clients/cli'],
    new Set(['.ts', '.js', '.rs', '.swift', '.kt']),
    (rel) => rel.endsWith('.test.ts') || rel.startsWith('clients/desktop/patches/'),
  )
  const serverCorpus = serverFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
  const clientCorpus = clientFiles.map((f) => readFileSync(f, 'utf8')).join('\n')

  const findings: DeadCodeFinding[] = []
  for (const [ev, loc] of [...events.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (PROTOCOL_COMPAT_EVENTS.has(ev)) continue
    const inServer = hasProtocolToken(serverCorpus, ev)
    const inClients = hasProtocolToken(clientCorpus, ev)
    if (!inServer || !inClients) {
      const missing = !inServer && !inClients ? 'server and clients' : !inServer ? 'server' : 'all clients'
      findings.push({
        category: 'protocol-event',
        file: loc.file,
        line: loc.line,
        symbol: ev,
        detail: `Protocol event "${ev}" is unreferenced in ${missing}.`,
      })
    }
  }
  return findings
}

/** 12. Orphan static assets across web public, resources, desktop assets, Android res, and iOS assets/resources. */
export function checkDeadAssets(root: string): DeadCodeFinding[] {
  const findings: DeadCodeFinding[] = []

  // A. Web public + top-level resources + desktop assets
  const sharedAssetDirs = ['clients/web/public', 'resources', 'clients/desktop/assets'].filter((d) => existsSync(join(root, d)))
  if (sharedAssetDirs.length > 0) {
    const codeFiles = walkFiles(
      root,
      ['clients/web', 'clients/desktop', 'clients/ios', 'clients/android', 'clients/cli', 'server', 'shared', 'tools', 'worker', 'deploy'],
      new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.html', '.css', '.json', '.rs', '.toml', '.swift', '.kt', '.kts', '.xml', '.plist', '.sh', '.yml', '.yaml', '.pbxproj', '.gradle', '.py']),
      (rel) =>
        rel === 'clients/desktop/crates/rooftop-core/src/assets_gen.rs'
        || rel.startsWith('clients/desktop/patches/')
        || rel.startsWith('shared/lang/')
        || rel.startsWith('server/admin/ui/lang/'),
    )
    const topConfigs = ['package.json', 'vite.config.ts', 'wrangler.jsonc', 'REUSE.toml']
      .map((f) => join(root, f))
      .filter((f) => existsSync(f))
    const corpus = [...codeFiles, ...topConfigs].map((f) => readFileSync(f, 'utf8')).join('\n')

    for (const dirRel of sharedAssetDirs) {
      const files = walkFiles(root, [dirRel], new Set(['.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico', '.icns', '.mp3', '.wav', '.ogg', '.ttf', '.woff2', '.js', '.plist']))
      for (const file of files) {
        const rel = normRel(root, file)
        const base = rel.split('/').pop()!
        const stem = base.replace(/\.[^.]+$/, '')
        if (corpus.includes(base) || corpus.includes(stem)) continue
        // Indexed sprite / avatar families (e.g. `cat-0..8.webp`, `skin-0..4.webp`, `0..31.webp`)
        const fam = /^([a-z-]+-)\d+\.(?:webp|png)$/i.exec(base)
        if (fam && corpus.includes(fam[1]!)) continue
        findings.push({
          category: 'dead-asset',
          file: rel,
          symbol: base,
          detail: `Static asset "${rel}" has zero references across the repository.`,
        })
      }
    }
  }

  // B. Android res/ (excluding values* XML resources and mipmap-* launcher densities)
  const androidResRoot = join(root, 'clients/android/app/src/main/res')
  if (existsSync(androidResRoot)) {
    const androidCodeFiles = walkFiles(root, ['clients/android'], new Set(['.kt', '.kts', '.java', '.xml', '.gradle']), (rel) =>
      rel.startsWith('clients/android/app/src/main/res/drawable/')
      || rel.startsWith('clients/android/app/src/main/res/raw/'),
    )
    const androidCorpus = androidCodeFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
    for (const entry of readdirSync(androidResRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const resType = entry.name.split('-')[0]!
      if (resType === 'values' || resType === 'mipmap') continue
      const subDir = join(androidResRoot, entry.name)
      for (const f of readdirSync(subDir, { withFileTypes: true })) {
        if (!f.isFile()) continue
        const rel = normRel(root, join(subDir, f.name))
        const stem = f.name.replace(/\.[^.]+$/, '')
        if (
          androidCorpus.includes(`R.${resType}.${stem}`)
          || androidCorpus.includes(`@${resType}/${stem}`)
          || androidCorpus.includes(`"${stem}"`)
          || androidCorpus.includes(f.name)
        ) continue
        findings.push({
          category: 'dead-asset',
          file: rel,
          symbol: stem,
          detail: `Android resource "${rel}" is never referenced in clients/android/.`,
        })
      }
    }
  }

  // C. iOS Assets.xcassets sets & SwiftPM Resources/
  const iosRoot = join(root, 'clients/ios')
  if (existsSync(iosRoot)) {
    const iosCodeFiles = walkFiles(root, ['clients/ios'], new Set(['.swift', '.m', '.h', '.plist', '.pbxproj', '.metal', '.strings']))
    const iosCorpus = iosCodeFiles.map((f) => readFileSync(f, 'utf8')).join('\n')
    const iosSources = iosCodeFiles.filter((f) => !/[\\/]Tests[\\/]/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n')

    const scanIosDir = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(entry.name) || entry.name === 'Frameworks') continue
        const full = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (/\.(?:imageset|colorset|symbolset)$/.test(entry.name)) {
            const name = entry.name.replace(/\.[^.]+$/, '')
            if (!iosCorpus.includes(name)) {
              findings.push({
                category: 'dead-asset',
                file: normRel(root, full),
                symbol: name,
                detail: `iOS asset set "${name}" is never referenced in clients/ios/.`,
              })
            }
            continue
          }
          scanIosDir(full)
        } else if (entry.isFile() && dirname(full).endsWith('/Resources')) {
          // Legal license/notice files intentionally bundled in the iOS app for Apache-2.0 Section 4 distribution compliance.
          if (/^(?:LICENSE(?:\.txt)?|NOTICE(?:\.txt)?|Apache-2\.0\.txt|OFL-1\.1\.txt)$/.test(entry.name)) continue
          const rel = normRel(root, full)
          const stem = entry.name.replace(/\.[^.]+$/, '')
          if (iosCorpus.includes(entry.name) || iosCorpus.includes(stem)) continue
          const fam = /^([a-z-]+-)\d+\.(?:webp|png)$/i.exec(entry.name)
          if (fam && iosCorpus.includes(fam[1]!)) continue
          // Families opened by the id of a listed item (`"box-\(id)"`): the id itself must be written in the code of the app.
          const named = /^([a-z]+-)(\w+)$/.exec(stem)
          if (named && iosCorpus.includes(`"${named[1]}\\(`) && new RegExp(`"${named[2]}"|\\bcase ${named[2]}\\b`).test(iosSources)) continue
          findings.push({
            category: 'dead-asset',
            file: rel,
            symbol: entry.name,
            detail: `iOS resource "${rel}" is never referenced in clients/ios/.`,
          })
        }
      }
    }
    scanIosDir(iosRoot)
  }

  return findings
}

export function runDeadCodeAudit(root = REPO_ROOT): DeadCodeFinding[] {
  const index = buildTsIndex(root)
  return [
    ...checkDeadTsExports(root, index),
    ...checkDeadWordsKeys(root, index),
    ...checkDeadLangKeys(root),
    ...checkDeadAdminLangKeys(root),
    ...checkDeadRustCratePubFns(root),
    ...checkBlanketRustAllows(root),
    ...checkDeadSwiftHelpers(root),
    ...checkDeadSwiftLocals(root),
    ...checkDeadKotlinHelpers(root),
    ...checkDeadAndroidI18nProps(root),
    ...checkUnusedDependencies(root),
    ...checkDeadCssClasses(root),
    ...checkDeadServerRoutes(root),
    ...checkDeadProtocolEvents(root),
    ...checkDeadAssets(root),
  ]
}

if (import.meta.main) {
  const started = Date.now()
  const findings = runDeadCodeAudit(REPO_ROOT)
  const ms = Date.now() - started
  if (findings.length > 0) {
    console.error(`FAILED dead-code gate (${findings.length} finding(s) in ${ms}ms):`)
    for (const f of findings) {
      const loc = f.line ? `${f.file}:${f.line}` : f.file
      console.error(`  [${f.category}] ${loc} — ${f.detail}`)
    }
    process.exit(1)
  }
  console.log(`ok: dead-code gate passed (0 findings across TS/worker/tools/cli, words, translations, Rust crates/allows, Swift, Kotlin, deps, CSS, routes, protocol & assets in ${ms}ms)`)
}
