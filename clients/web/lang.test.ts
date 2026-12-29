// Every language the app offers besides French and English is a file read from the English, loaded by who reads it.
import { describe, expect, test } from 'bun:test'
import ts from 'typescript'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BADGE_CATALOG } from '../../shared/badges'
import { PROFILE_BG_PRESETS } from '../../shared/profiles'
import { PERM_GROUPS, ROLE_TEMPLATES } from '../../shared/roles'
import { EXTRA, readLang, said } from '../../tools/lang'

const root = fileURLToPath(new URL('../..', import.meta.url))
const words = readFileSync(join(root, 'clients/web', 'words.ts'), 'utf8')
const offered = [...words.matchAll(/\{ code: '([a-zA-Z0-9-]+)', name: '[^']+' \}/g)].map((m) => m[1]!)
const extra = offered.filter((code) => code !== 'fr' && code !== 'en')
const holes = (text: string) => [...text.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort().join(',')
const { all } = said()

// words.ts reads the page as it opens: a page reading English, enough for it to load here, put back once it has.
const page = globalThis as Record<string, unknown>
const before = { document: page.document, localStorage: page.localStorage }
const had = { document: 'document' in page, localStorage: 'localStorage' in page }
Object.assign(page, { document: { documentElement: {} }, localStorage: { getItem: () => 'en', setItem: () => {} } })
const { localeOf, dirOf } = await import('./words')
for (const name of ['document', 'localStorage'] as const) {
  if (had[name]) page[name] = before[name]
  else delete page[name]
}

/** The texts the site says from a list in shared/: `said()` reads those written in a `tr('…', '…')`, not these. */
const listed: string[] = [
  ...PERM_GROUPS.flatMap((group) => [group.labelEn, ...group.items.flatMap((item) => [item.labelEn, item.descEn])]),
  ...ROLE_TEMPLATES.map((one) => one.nameEn),
  ...PROFILE_BG_PRESETS.map((one) => one.en),
  ...BADGE_CATALOG.flatMap((one) => Object.values(one.en)),
]

/** Where a file chooses between French and English by itself: every other language then reads English. */
function choosesAlone(file: string, code: string): string[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
  const lines = code.split('\n')
  const found: string[] = []
  const isWord = (node: ts.Expression): boolean => ts.isStringLiteralLike(node)
    ? /\p{L}/u.test(node.text) && !/^(fr|en)(-[A-Z]{2})?$/.test(node.text)
    : ts.isTemplateExpression(node) || ts.isPropertyAccessExpression(node) || ts.isIdentifier(node) || ts.isArrayLiteralExpression(node)
  const visit = (node: ts.Node): void => {
    const alone = ts.isConditionalExpression(node)
      ? isWord(node.whenTrue) && isWord(node.whenFalse) && /^(\w+\.)?lang(\(\))? [!=]== '(fr|en)'$|^!?(fr|en|isFr|isEn)$/.test(node.condition.getText())
      : (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) && !!node.initializer && ts.isArrowFunction(node.initializer)) && node.name?.getText() === 'tr'
    if (alone) {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line
      if (!lines[line]!.includes('lang-ok:')) found.push(`${file}:${line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

describe('languages', () => {
  test('no file chooses between French and English by itself: a text goes through the `tr` of words.ts', () => {
    expect(choosesAlone('a.ts', "const a = deps.lang() === 'fr' ? 'Salut' : 'Hello'")).toEqual(['a.ts:1'])
    expect(choosesAlone('a.ts', 'const tr = (fr: string, en: string) => (isFr ? fr : en)')).toHaveLength(2)
    // The back office is in French and English alone. A choice that is not a text (a key, a unit) ends its line with `lang-ok: why`.
    const files = readdirSync(join(root, 'clients/web'), { recursive: true, encoding: 'utf8' }).map((file) => file.replaceAll('\\', '/'))
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !/^(admin-ui(\.ts$|\/)|words\.ts$)/.test(file))
    expect(files.flatMap((file) => choosesAlone(`clients/web/${file}`, readFileSync(join(root, 'clients/web', file), 'utf8')))).toEqual([])
  }, 30_000)
  test('the system language: Spain apart from Latin America, Portugal apart from Brazil, the rest by its first two letters', () => {
    expect(localeOf('es-ES')).toBe('es')
    expect(localeOf('es_ES')).toBe('es')
    expect(localeOf('es')).toBe('es')
    expect(localeOf('es-MX')).toBe('es-419')
    expect(localeOf('es-AR')).toBe('es-419')
    expect(localeOf('es_CO')).toBe('es-419')
    expect(localeOf('es-US')).toBe('es-419')
    expect(localeOf('pt-PT')).toBe('pt-PT')
    expect(localeOf('pt-pt')).toBe('pt-PT')
    expect(localeOf('pt_PT')).toBe('pt-PT')
    expect(localeOf('pt-BR')).toBe('pt')
    expect(localeOf('pt')).toBe('pt')
    expect(localeOf('de-AT')).toBe('de')
    expect(localeOf('ja-JP')).toBe('ja')
    expect(localeOf('zh-CN')).toBe('zh-CN')
    expect(localeOf('zh_CN')).toBe('zh-CN')
    expect(localeOf('zh-Hans')).toBe('zh-CN')
    expect(localeOf('zh_Hans_CN')).toBe('zh-CN')
    expect(localeOf('zh-SG')).toBe('zh-CN')
    expect(localeOf('zh')).toBe('zh-CN')
    expect(localeOf('zh-TW')).toBe('zh-TW')
    expect(localeOf('zh_TW')).toBe('zh-TW')
    expect(localeOf('zh-HK')).toBe('zh-TW')
    expect(localeOf('zh-MO')).toBe('zh-TW')
    expect(localeOf('zh-Hant')).toBe('zh-TW')
    expect(localeOf('zh_Hant_TW')).toBe('zh-TW')
    expect(localeOf('ar')).toBe('ar')
    expect(localeOf('ar-SA')).toBe('ar')
    expect(localeOf('ar_EG')).toBe('ar')
    expect(localeOf('es-419')).toBe('es-419')
    expect(localeOf('fr-CA')).toBe('fr')
    expect(localeOf('it-IT')).toBe('en')
    expect(localeOf('')).toBe('en')
  })
  test('right-to-left direction applies to Arabic and left-to-right to all other locales', () => {
    expect(dirOf('ar')).toBe('rtl')
    expect(dirOf('en')).toBe('ltr')
    expect(dirOf('fr')).toBe('ltr')
    expect(dirOf('ja')).toBe('ltr')
    expect(dirOf('zh-CN')).toBe('ltr')
  })
  test('the app offers French, English and the languages tools/lang.ts counts', () => {
    expect(offered.slice(0, 2)).toEqual(['fr', 'en'])
    expect(extra).toEqual([...EXTRA])
  })
  for (const code of extra) {
    describe(code, () => {
      test('has its file, loaded only by who reads it', () => {
        expect(existsSync(join(root, 'shared', 'lang', `${code}.json`))).toBe(true)
        const key = /^[a-z]+$/.test(code) ? code : `'${code}'`
        expect(words).toContain(`${key}: () => import('../../shared/lang/${code}.json')`)
      })
      test('each text keeps the holes of its English, and says something', () => {
        const wrong = Object.entries(readLang(code)).filter(([en, there]) => typeof there !== 'string' || !there.trim() || holes(there) !== holes(en))
        expect(wrong).toEqual([])
      })
      test('gives everything the app says: a new text is translated in the commit that adds it', () => {
        const have = readLang(code)
        const missing = [...all.keys(), ...listed].filter((en) => !(en in have))
        // Fill them with `bun tools/lang.ts todo ${code}`, then translate the todo file into shared/lang.
        expect(missing).toEqual([])
      })
      test('covers 100% of login, OTP, and auth error strings', () => {
        const have = readLang(code)
        const required = [
          'Enter your email',
          'Check your inbox',
          'First time? The same code makes your account.',
          'Continue',
          'Enter',
          'Change email',
          'Resend code',
          'Resend code ({0}s)',
          'Recent on this device',
          'Remember my email on this device',
          'Did you mean',
          'Open {0}',
          'Nothing yet? Check your spam folder or request a new code.',
          'This code expired. Request a new code.',
          'Too many tries for this code. Request a new code.',
          'This code does not work (1 try left).',
          'This code does not work ({0} tries left).',
          'Please wait {0}s before requesting a new code.',
          'No internet connection. Check your network.',
        ]
        const missing = required.filter((k) => !(k in have))
        expect(missing).toEqual([])
      })
    })
  }
})
