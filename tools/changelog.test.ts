import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ARCHIVE_FLOOR_VERSION, buildNotes, REQUIRED_LOCALES, validateFragment } from './build-notes.mjs'
import { appSurfacesForPath, checkCommitRange, hasValidNoneTrailer } from './check-changelog.mjs'

function makeValidItem(overrides: Record<string, string> = {}) {
  const base: Record<string, string> = {
    on: 'desktop',
    kind: 'new',
    fr: 'Nouvelle option pour tester les notes sans conflit.',
    en: 'New option to test release notes with zero merge conflicts.',
    es: 'Nueva opción para probar notas de versión sin conflictos.',
    'es-419': 'Nueva opción para probar notas de versión sin conflictos.',
    pt: 'Nova opção para testar notas de versão sem conflitos.',
    'pt-PT': 'Nova opção para testar notas de versão sem conflitos.',
    de: 'Neue Option zum Testen von Versionshinweisen ohne Konflikte.',
    ja: '競合なしでリリースノートを検証する新オプション。',
    'zh-CN': '用于无冲突测试更新日志的新选项。',
    'zh-TW': '用於無衝突測試更新日誌的新選項。',
    ar: 'خيار جديد لاختبار ملاحظات الإصدار دون تعارضات.',
  }
  return { ...base, ...overrides }
}

function initTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'rooftop-cl-'))
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  git('init', '-q')
  git('config', 'core.hooksPath', '/dev/null')
  git('config', 'user.email', 'dev@example.com')
  git('config', 'user.name', 'Dev')
  mkdirSync(join(dir, 'shared', 'changelog'), { recursive: true })
  mkdirSync(join(dir, 'clients', 'desktop', 'src'), { recursive: true })
  mkdirSync(join(dir, 'clients', 'ios', 'App', 'RooftopApp', 'Sources'), { recursive: true })
  mkdirSync(join(dir, 'clients', 'android', 'app', 'src', 'main'), { recursive: true })
  mkdirSync(join(dir, 'server'), { recursive: true })
  writeFileSync(
    join(dir, 'shared', 'notes.ts'),
    `export const RELEASES = [{ version: '200', date: '2026-12-01', fr: { new: ['Base archive entry.'] }, en: { new: ['Base archive entry.'] } }]\n`,
  )
  writeFileSync(join(dir, 'shared', 'notes-lang.json'), '{}\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'seed')
  const base = git('rev-parse', 'HEAD')
  return { dir, git, base }
}

test('validateFragment enforces all 11 locales, valid platforms, no filler, no dashes, no jargon', () => {
  expect(validateFragment({ items: [makeValidItem()] }, 'ok-change.json')).toEqual([])

  const missingJa = makeValidItem()
  delete missingJa.ja
  expect(validateFragment({ items: [missingJa] }, 'missing-ja.json').some((e) => e.includes('ja'))).toBe(true)

  expect(validateFragment({ items: [makeValidItem({ en: 'Various improvements and fixes.' })] }, 'filler.json').length).toBeGreaterThan(0)
  expect(validateFragment({ items: [makeValidItem({ fr: 'Correction rapide — test.' })] }, 'dash.json').length).toBeGreaterThan(0)
  expect(validateFragment({ items: [makeValidItem({ on: 'mars' })] }, 'bad-on.json').length).toBeGreaterThan(0)
  expect(validateFragment({ items: [makeValidItem({ en: 'Fixed PR #42 in clients/web/app/index.ts.' })] }, 'jargon.json').length).toBeGreaterThan(0)
})

test('per-commit Changelog: none trailer requires concrete reason and never waives prior commits', () => {
  expect(hasValidNoneTrailer('Refactor\n\nChangelog: none (internal lock helper)')).toBe(true)
  expect(hasValidNoneTrailer('Refactor\n\nChangelog: none: internal test fixture')).toBe(true)
  expect(hasValidNoneTrailer('Refactor\n\nChangelog: none')).toBe(false)
  expect(hasValidNoneTrailer('Refactor\n\nChangelog: none (ok)')).toBe(false)
  expect(hasValidNoneTrailer('Refactor\n\nNotes: none')).toBe(false)

  const { dir, git, base } = initTempRepo()
  try {
    // Commit 1 touches desktop app with NO fragment and NO trailer -> must fail even if Commit 2 has Changelog: none!
    writeFileSync(join(dir, 'clients', 'desktop', 'src', 'a.rs'), 'fn a() {}')
    git('add', '-A')
    git('commit', '-q', '-m', 'desktop feature without note')

    // Commit 2 touches android with Changelog: none (internal cleanup) -> valid for commit 2 ONLY
    writeFileSync(join(dir, 'clients', 'android', 'app', 'src', 'main', 'A.kt'), 'class A')
    git('add', '-A')
    git('commit', '-q', '-m', 'android cleanup\n\nChangelog: none (internal variable rename)')

    const errs = checkCommitRange(dir, `${base}..HEAD`)
    expect(errs.length).toBe(1)
    expect(errs[0]).toContain('desktop feature without note')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('commit touching app passes only when fragment targets a touched platform or has Changelog: none', () => {
  const { dir, git, base } = initTempRepo()
  try {
    // Server-only commit needs no fragment
    writeFileSync(join(dir, 'server', 's.ts'), 'export const s = 1')
    git('add', '-A')
    git('commit', '-q', '-m', 'server tweak')
    expect(checkCommitRange(dir, `${base}..HEAD`)).toEqual([])

    // iOS commit with a desktop-only fragment must FAIL
    writeFileSync(join(dir, 'clients', 'ios', 'App', 'RooftopApp', 'Sources', 'X.swift'), 'struct X {}')
    writeFileSync(join(dir, 'shared', 'changelog', 'wrong-plat.json'), JSON.stringify({ items: [makeValidItem({ on: 'desktop' })] }))
    git('add', '-A')
    git('commit', '-q', '-m', 'ios feature with wrong platform note')
    const wrongPlatErrs = checkCommitRange(dir, `${base}..HEAD`)
    expect(wrongPlatErrs.length).toBe(1)
    expect(wrongPlatErrs[0]).toContain('do not target any of those platforms')

    // Amend to target ios -> PASS
    writeFileSync(join(dir, 'shared', 'changelog', 'wrong-plat.json'), JSON.stringify({ items: [makeValidItem({ on: 'ios' })] }))
    git('add', '-A')
    git('commit', '-q', '--amend', '-m', 'ios feature with ios note')
    expect(checkCommitRange(dir, `${base}..HEAD`)).toEqual([])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('buildNotes resolves version from staged git-meta.json and emits backwards-compatible 11-locale entries', async () => {
  const staged = mkdtempSync(join(tmpdir(), 'rooftop-staged-'))
  try {
    const nextVer = String(ARCHIVE_FLOOR_VERSION + 1)
    mkdirSync(join(staged, 'changelog'), { recursive: true })
    writeFileSync(
      join(staged, 'notes.ts'),
      `export const RELEASES = [{ version: '${ARCHIVE_FLOOR_VERSION}', date: '2026-12-25', on: { fixed: ['all'] }, fr: { fixed: ['Ancien correctif.'] }, en: { fixed: ['Old archived fix.'] } }]\n`,
    )
    writeFileSync(join(staged, 'notes-lang.json'), JSON.stringify({ es: { 'Old archived fix.': 'Corrección archivada.' } }))
    writeFileSync(join(staged, 'changelog', 'offline-chat.json'), JSON.stringify({ items: [makeValidItem({ on: 'desktop phones', kind: 'new' })] }))
    writeFileSync(join(staged, 'git-meta.json'), JSON.stringify({ 'offline-chat.json': { version: nextVer, date: '2026-12-26', at: '2026-12-26T10:00:00Z', sha: 'abcdef1' } }))

    const built = await buildNotes({ stagedDir: staged })
    expect(built.length).toBe(2)
    expect(built[0]!.version).toBe(nextVer)
    expect(built[0]!.at).toBe('2026-12-26T10:00:00Z')
    expect(built[0]!.on?.new).toEqual(['desktop phones'])
    for (const loc of REQUIRED_LOCALES.filter((l) => l !== 'fr' && l !== 'en')) {
      expect(built[0]!.i18n?.[loc]?.new?.length).toBe(1)
    }
    expect(built[1]!.version).toBe(String(ARCHIVE_FLOOR_VERSION))
    expect(built[1]!.i18n?.es?.fixed).toEqual(['Corrección archivada.'])
  } finally {
    rmSync(staged, { recursive: true, force: true })
  }
})

test('appSurfacesForPath ignores tests, docs, tools, admin, server, and changelog fragments', () => {
  expect(appSurfacesForPath('shared/changelog/foo.json')).toEqual([])
  expect(appSurfacesForPath('server/home/chat.ts')).toEqual([])
  expect(appSurfacesForPath('clients/web/app/release-notes.test.ts')).toEqual([])
  expect(appSurfacesForPath('server/admin/ui/script/team.ts')).toEqual([])
  expect(appSurfacesForPath('clients/web/app/release-notes.ts')).toEqual(['web'])
  expect(appSurfacesForPath('clients/desktop/src/ui/modals/whats_new.rs')).toEqual(['desktop'])
  expect(appSurfacesForPath('clients/desktop/crates/rooftop-crypto/src/lib.rs')).toEqual(['desktop', 'ios'])
  expect(appSurfacesForPath('clients/ios/App/RooftopApp/Sources/RooftopApp/Models/ReleaseNotes.swift')).toEqual(['ios'])
  expect(appSurfacesForPath('clients/android/app/src/main/java/gg/rooftop/Rooftop/ui/screens/ExtrasScreens.kt')).toEqual(['android'])
})

test('buildNotes validates fragments cleanly on shallow or freshly squashed repos while still rejecting invalid fragments', async () => {
  const { dir, git } = initTempRepo()
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: `${ARCHIVE_FLOOR_VERSION}.0.0` }))
    writeFileSync(join(dir, 'shared', 'changelog', '2026-12-27-shallow-check.json'), JSON.stringify({ items: [makeValidItem({ on: 'web', kind: 'fixed' })] }))
    git('add', '-A')
    git('commit', '-q', '-m', 'squashed single commit')

    const built = await buildNotes({ root: dir })
    expect(Number(built[0]!.version)).toBeGreaterThan(ARCHIVE_FLOOR_VERSION)
    expect(built[0]!.en.fixed).toEqual(['New option to test release notes with zero merge conflicts.'])

    // Invalid fragment must still fail loudly even on a 1-commit shallow/squashed repo.
    writeFileSync(join(dir, 'shared', 'changelog', '2026-12-27-bad.json'), JSON.stringify({ items: [makeValidItem({ en: 'Various improvements and fixes.' })] }))
    await expect(buildNotes({ root: dir })).rejects.toThrow(/generic filler/i)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
