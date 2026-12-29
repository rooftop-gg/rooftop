import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APPS, CHANGES, RELEASES, currentBlock, heroFor, isFor, linesFor, newer, number } from '../../shared/notes'
import { version } from '../../package.json'
import { checkVersionSync } from '../../tools/version.mjs'
import page from '../../worker/app'

test('the manifests agree and the frozen archive does not exceed the package version', () => {
  const synced = checkVersionSync(fileURLToPath(new URL('../..', import.meta.url)))
  expect(Number(RELEASES[0]?.version)).toBeLessThanOrEqual(synced.number)
  expect(number(version)).toBe(String(synced.number))
})

test('version guardrail rejects SemVer pre-releases, manifest drift, regressions, and generic filler notes', () => {
  const mkFixture = (overrides: { pkg?: string; lock?: string; toml?: string; clock?: string; notesVer?: string; noteText?: string } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'rooftop-ver-'))
    const pkgVer = overrides.pkg ?? '2850.0.0'
    const lockVer = overrides.lock ?? pkgVer
    const tomlVer = overrides.toml ?? pkgVer
    const clockVer = overrides.clock ?? pkgVer
    const notesVer = overrides.notesVer ?? pkgVer.split('.')[0]
    const noteText = overrides.noteText ?? 'Voice reconnects cleanly after a Wi-Fi switch.'
    mkdirSync(join(dir, 'clients/desktop'), { recursive: true })
    mkdirSync(join(dir, 'shared'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'rooftop', version: pkgVer }))
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ name: 'rooftop', version: lockVer, packages: { '': { version: lockVer } } }))
    writeFileSync(join(dir, 'clients/desktop/Cargo.toml'), `[package]\nname = "rooftop-native"\nversion = "${tomlVer}"\n`)
    writeFileSync(join(dir, 'clients/desktop/Cargo.lock'), `[[package]]\nname = "rooftop-native"\nversion = "${clockVer}"\n`)
    writeFileSync(join(dir, 'shared/notes.ts'), `export const RELEASES: Release[] = [\n  {\n    version: '${notesVer}',\n    date: '2026-12-22',\n    fr: { fixed: ['${noteText}'] },\n    en: { fixed: ['${noteText}'] },\n  },\n]\n`)
    return dir
  }

  for (const bad of [
    { pkg: '2850.1.0' },
    { pkg: '2850.0.0-beta.1' },
    { pkg: '100.0.0' },
    { toml: '2849.0.0' },
    { clock: '2849.0.0' },
    { lock: '2849.0.0' },
    { notesVer: '2849' },
    { noteText: 'Various improvements and fixes.' },
  ]) {
    const dir = mkFixture(bad)
    try {
      expect(() => checkVersionSync(dir)).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  const okDir = mkFixture()
  try {
    expect(checkVersionSync(okDir)).toEqual({ number: 2850, version: '2850.0.0' })
  } finally {
    rmSync(okDir, { recursive: true, force: true })
  }
})

test('the notes import nothing: a release reads this one file, alone', () => {
  expect(readFileSync(new URL('../../shared/notes.ts', import.meta.url), 'utf8')).not.toMatch(/^\s*(import\b|export\b.*\bfrom\s*['"])/m)
})

test('newest first, a real date, both languages saying as many things', () => {
  RELEASES.forEach((release, at) => {
    if (at) expect(newer(RELEASES[at - 1]!.version, release.version)).toBeGreaterThan(0)
    expect(release.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(Number.isNaN(Date.parse(release.date))).toBe(false)
    for (const change of CHANGES) expect(release.en[change]?.length ?? 0).toBe(release.fr[change]?.length ?? 0)
  })
})

test('each line says which apps it is about, by names every app knows', () => {
  for (const release of RELEASES) {
    // Older versions that say nothing are about every app; a new one always says.
    if (Number(release.version) > 2996) expect(release.on, `${release.version}: add \`on\``).toBeDefined()
    if (!release.on) continue
    for (const change of CHANGES) {
      expect(release.on[change]?.length ?? 0, `${release.version} ${change}`).toBe(release.en[change]?.length ?? 0)
      for (const on of release.on[change] ?? []) for (const name of on.split(' ')) expect(Object.keys(APPS)).toContain(name)
    }
  }
})

test('an app shows its own lines, never those of another', () => {
  expect(isFor('phones', 'web')).toBe(false)
  expect(isFor('web mac', 'mac')).toBe(true)
  expect(isFor('desktop', 'linux')).toBe(true)
  expect(isFor(undefined, 'ios')).toBe(true)
  const sorted = RELEASES.find((release) => release.version === '2982')!
  expect(linesFor(sorted, 'en', 'new', 'web')).toEqual([])
  expect(linesFor(sorted, 'en', 'new', 'ios')).toHaveLength(1)
})

test('latest badge marks the newest real entry included in the running version without empty placeholder cards', () => {
  const blocks = [{ newest: '3300', oldest: '3300' }, { newest: '2874', oldest: '2845' }]
  expect(currentBlock('3300.0.0', blocks)).toBe(0)
  expect(currentBlock('3393.0.0', blocks)).toBe(0)
  expect(currentBlock('3400.0.0', blocks)).toBe(0)
  expect(currentBlock('3295.0.0', blocks)).toBe(1)
  expect(currentBlock('2850.0.0', blocks)).toBe(1)
  expect(currentBlock('10.0.0', blocks)).toBeNull()
  expect(currentBlock('3393.0.0', [])).toBeNull()

  // Every shipping app surface has real entries and an ahead-of-notes build always lands on index 0 (never blank).
  for (const app of ['web', 'windows', 'mac', 'linux', 'android', 'ios'] as const) {
    const mine = RELEASES.filter((release) => CHANGES.some((change) => linesFor(release, 'en', change, app).length > 0))
    expect(mine.length, `${app} must have visible changelog entries`).toBeGreaterThan(0)
    const appBlocks = mine.map((release) => ({ newest: release.version, oldest: release.version }))
    expect(currentBlock('9999.0.0', appBlocks), `${app} ahead-of-notes build`).toBe(0)
  }
})

test('words people can read: one line each, no dash, no internal names, no dev jargon, no duplicates, no filler', () => {
  const named = /solar ?beam/i
  const filler = /came with rooftop|datent de rooftop|nothing changed here|aucun changement ici|\b(?:improvements and fixes|bug fixes and improvements|minor fixes|misc fixes|améliorations et correctifs|corrections diverses)\b/i
  const devJargon = /\b(?:PR\s*#|commit|refactor|endpoint|DOM|CSS|TODO|undefined|NaN|null)\b|\.[tj]sx?\b|\.rs\b|\.kt\b|\.swift\b|\bt_[0-9a-f]{8}\b|\{\d+\}|\$\{|\{\{/i
  for (const release of RELEASES) {
    const frCount = CHANGES.reduce((n, change) => n + (release.fr[change]?.length ?? 0), 0)
    const enCount = CHANGES.reduce((n, change) => n + (release.en[change]?.length ?? 0), 0)
    expect(frCount).toBeGreaterThan(0)
    expect(enCount).toBeGreaterThan(0)
    for (const lang of ['fr', 'en'] as const) {
      const seen = new Set<string>()
      for (const change of CHANGES) {
        for (const line of release[lang][change] ?? []) {
          const trimmed = line.trim()
          expect(trimmed.length, `${release.version} ${lang} ${change}: "${line}"`).toBeGreaterThanOrEqual(10)
          expect(trimmed.length, `${release.version} ${lang} ${change}: "${line}"`).toBeLessThan(120)
          expect(trimmed).not.toMatch(/[—–]/)
          expect(trimmed).not.toMatch(named)
          expect(trimmed).not.toMatch(filler)
          expect(trimmed).not.toMatch(devJargon)
          const key = `${change}:${trimmed.toLowerCase()}`
          expect(seen.has(key), `duplicate bullet in ${release.version} ${lang} ${change}: "${line}"`).toBe(false)
          seen.add(key)
        }
      }
    }
  }
})

test('neither web nor desktop changelog re-introduces empty placeholder cards', () => {
  const webSrc = readFileSync(new URL('../../clients/web/app/release-notes.ts', import.meta.url), 'utf8')
  const desktopFull = readFileSync(new URL('../../clients/desktop/src/ui/modals/whats_new.rs', import.meta.url), 'utf8')
  const desktopSrc = desktopFull.split('#[cfg(test)]')[0] ?? desktopFull
  for (const [label, src] of [['web', webSrc], ['desktop', desktopSrc]] as const) {
    expect(src, `${label} must not inject empty rel-own / running_row cards`).not.toMatch(/\brel-own\b|\brunning_row\b|Running::Before|came with Rooftop|datent de Rooftop/i)
  }
})

test('a big version may say in one line what it is for, in both languages or neither, short, no dash', () => {
  for (const release of RELEASES) {
    expect(release.fr.title === undefined).toBe(release.en.title === undefined)
    for (const title of [release.fr.title, release.en.title]) {
      if (title === undefined) continue
      expect(title.trim().length).toBeGreaterThan(0)
      expect(title.length).toBeLessThan(80)
      expect(title).not.toMatch(/[—–]/)
    }
  }
})

test('a painted headline: its picture is in the app, short words in both languages, no dash', () => {
  const heroes = RELEASES.filter((release) => release.hero)
  expect(heroes.length).toBeGreaterThan(0)
  for (const { hero } of heroes) {
    expect(existsSync(new URL(`../../clients/web/public/${hero!.picture}`, import.meta.url))).toBe(true)
    for (const said of [hero!.fr, hero!.en]) {
      expect(said.title.length).toBeLessThan(32)
      expect(said.body.length).toBeLessThan(130)
      expect(said.go.length).toBeLessThan(20)
      expect(`${said.title}${said.body}${said.go}`).not.toMatch(/[—–]/)
    }
  }
})

test('after an update, the newest headline since the version seen, never one from the future', () => {
  const painted = RELEASES.find((release) => release.hero)!
  expect(heroFor(painted.version)?.version).toBe(painted.version)
  expect(heroFor('999.0.0', '0.0.1')?.version).toBe(painted.version)
  // Already seen: the list, not the same headline again.
  expect(heroFor('999.0.0', painted.version)).toBeUndefined()
  // An older app does not show what it does not have.
  expect(heroFor('0.0.1')).toBeUndefined()
})

test('legacy /patch-notes redirects permanently to /changelog preserving query params', async () => {
  const ask = (address: string): Promise<Response> => page.fetch(new Request(`https://rooftop.gg/patch-notes${address}`), { ASSETS: { fetch: () => { throw new Error('this page has no files') } } })
  const bare = await ask('')
  expect(bare.status).toBe(301)
  expect(bare.headers.get('location')).toBe('https://rooftop.gg/changelog')
  const fr = await ask('?lang=fr')
  expect(fr.status).toBe(301)
  expect(fr.headers.get('location')).toBe('https://rooftop.gg/changelog?lang=fr')
})

test('versions compare as numbers', () => {
  expect(newer('0.10.0', '0.9.0')).toBeGreaterThan(0)
  expect(newer('1.0.0', '1.0.0')).toBe(0)
  expect(newer('0.8.0', '0.8.1')).toBeLessThan(0)
})

test('web What’s new modal #notes sits outside <aside class="col"> so Home (.home-open) cannot hide it', () => {
  const html = readFileSync(new URL('../../clients/web/index.html', import.meta.url), 'utf8')
  const colStart = html.indexOf('<aside class="col">')
  const colEnd = html.indexOf('</aside>', colStart)
  const notesAt = html.indexOf('id="notes"')
  expect(colStart).toBeGreaterThan(-1)
  expect(colEnd).toBeGreaterThan(colStart)
  expect(notesAt).toBeGreaterThan(colEnd)
})
