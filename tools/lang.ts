/**
 * The app's words in other languages than French and English.
 *
 * The code says every word in French and English (`tr('…', '…')` and `clients/web/words.ts` on the web,
 * `.t("…", "…")` on the desktop). Another language is a file `shared/lang/<code>.json` that gives,
 * for each English text, the same text in that language; what it does not give stays in English.
 * A text made with values (`Invite ${name}`) is written with numbered holes: `Invite {0}`.
 *
 *   bun tools/lang.ts               how much of each language is done, and what is wrong
 *   bun tools/lang.ts todo es       writes shared/lang/todo-es.json: what is left, with the French
 *   bun tools/lang.ts prune es      takes out of es.json what the app no longer says
 */
import ts from 'typescript'
import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const langDir = join(root, 'shared', 'lang')
/** Languages other than French and English, as the app offers them. */
export const EXTRA = ['es', 'es-419', 'pt', 'pt-PT', 'de', 'ja', 'zh-CN', 'zh-TW', 'ar'] as const

/** One text the app says: its English (the key), its French, and where. */
interface Said { en: string; fr: string; where: string[] }

function files(dir: string, ext: string, skip: (path: string) => boolean): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (skip(path)) continue
    if (statSync(path).isDirectory()) out.push(...files(path, ext, skip))
    else if (name.endsWith(ext)) out.push(path)
  }
  return out
}

/** A TypeScript text as a key: a template's values become {0}, {1}… in their order. */
function tsText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    let out = node.head.text
    node.templateSpans.forEach((span, i) => { out += `{${i}}${span.literal.text}` })
    return out
  }
  return null
}

function webSaid(add: (en: string, fr: string, where: string) => void, baseDir: string): void {
  const srcDir = join(baseDir, 'clients/web')
  if (!existsSync(srcDir)) return
  const skip = (p: string) => /node_modules|[\\/]dist[\\/]?|\.test\.ts$/.test(p)
  for (const file of files(srcDir, '.ts', skip)) {
    const code = readFileSync(file, 'utf8')
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true)
    const at = (node: ts.Node) => `${relative(baseDir, file).replaceAll('\\', '/')}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
    const isWords = file.endsWith(`${join('clients', 'web', 'words.ts')}`)
    // words.ts: the `en` table against the `fr` table, key by key.
    const tables: Record<'fr' | 'en', Map<string, ts.Node>> = { fr: new Map(), en: new Map() }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'tr' && node.arguments.length === 2) {
        const fr = tsText(node.arguments[0]!)
        const en = tsText(node.arguments[1]!)
        if (fr !== null && en !== null) add(en, fr, at(node))
      }
      if (isWords && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && (node.name.text === 'fr' || node.name.text === 'en') && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
        const table = tables[node.name.text]
        const walk = (obj: ts.ObjectLiteralExpression, prefix: string) => {
          for (const prop of obj.properties) {
            if (!ts.isPropertyAssignment(prop)) continue
            const name = prefix + prop.name.getText(source)
            let value: ts.Expression = prop.initializer
            while (ts.isAsExpression(value) || ts.isParenthesizedExpression(value)) value = value.expression
            if (ts.isObjectLiteralExpression(value)) walk(value, `${name}.`)
            else table.set(name, value)
          }
        }
        walk(node.initializer, '')
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    if (!isWords) continue
    // A word is a text, or a function whose answer is one of the texts written in it.
    const texts = (node: ts.Node): string[] => {
      const direct = tsText(node)
      if (direct !== null) return [direct]
      const found: string[] = []
      const dig = (n: ts.Node): void => {
        if (ts.isTemplateExpression(n)) { found.push(tsText(n)!); return }
        const one = tsText(n)
        if (one !== null) { found.push(one); return }
        ts.forEachChild(n, dig)
      }
      dig(node)
      return found
    }
    for (const [name, enNode] of tables.en) {
      const frNode = tables.fr.get(name)
      const ens = texts(enNode)
      const frs = frNode ? texts(frNode) : []
      ens.forEach((en, i) => add(en, frs[i] ?? frs[0] ?? '', at(enNode)))
    }
  }
}

/** Reads one Rust string literal at `i` ("…" or r#"…"#); null when there is none. */
function rustString(code: string, i: number): { text: string; end: number } | null {
  const raw = /^r(#*)"/.exec(code.slice(i, i + 12))
  if (raw) {
    const close = `"${raw[1]}`
    const start = i + raw[0].length
    const end = code.indexOf(close, start)
    return end < 0 ? null : { text: code.slice(start, end), end: end + close.length }
  }
  if (code[i] !== '"') return null
  let out = ''
  for (let j = i + 1; j < code.length; j++) {
    const c = code[j]!
    if (c === '"') return { text: out, end: j + 1 }
    if (c !== '\\') { out += c; continue }
    const n = code[++j]!
    if (n === 'n') out += '\n'
    else if (n === 't') out += '\t'
    else if (n === 'r') out += '\r'
    else if (n === '0') out += '\0'
    else if (n === 'u') { const m = /^\{([0-9a-fA-F]+)\}/.exec(code.slice(j + 1)); if (!m) return null; out += String.fromCodePoint(parseInt(m[1]!, 16)); j += m[0].length }
    else if (n === '\n' || n === '\r') { while (/\s/.test(code[j + 1] ?? '')) j++ }
    else out += n
  }
  return null
}

function nativeSaid(add: (en: string, fr: string, where: string) => void, baseDir: string): number {
  let dynamic = 0
  const skip = (p: string) => /[\\/]target[\\/]?|[\\/_]tests?\.rs$|chat_bench(\.rs$|[\\/])|[\\/]admin[\\/]?/.test(p)
  const roots = [join(baseDir, 'clients/desktop', 'src'), join(baseDir, 'clients/desktop', 'crates')].filter((d) => existsSync(d))
  for (const file of roots.flatMap((d) => files(d, '.rs', skip))) {
    const code = readFileSync(file, 'utf8')
    const lineAt = (i: number) => code.slice(0, i).split('\n').length
    for (const m of code.matchAll(/\.t\(\s*/g)) {
      let i = m.index! + m[0].length
      const fr = rustString(code, i)
      if (!fr) { dynamic++; continue }
      i = fr.end
      const comma = /^\s*,\s*/.exec(code.slice(i))
      if (!comma) continue
      const en = rustString(code, i + comma[0].length)
      if (!en) { dynamic++; continue }
      add(en.text, fr.text, `${relative(baseDir, file).replaceAll('\\', '/')}:${lineAt(m.index!)}`)
    }
  }
  return dynamic
}

/** Everything the app says that a language file can give, by English text. */
export function said(baseDir = root): { all: Map<string, Said>; dynamic: number } {
  const all = new Map<string, Said>()
  const add = (en: string, fr: string, where: string) => {
    // A language code (`w.t("fr", "en")`) is not a word to translate.
    if (!/\p{L}/u.test(en) || en === 'en') return
    const one = all.get(en) ?? { en, fr, where: [] }
    if (one.where.length < 3) one.where.push(where)
    all.set(en, one)
  }
  webSaid(add, baseDir)
  const dynamic = nativeSaid(add, baseDir)
  return { all, dynamic }
}

const holes = (text: string) => [...text.matchAll(/\{(\d+)\}/g)].map((m) => m[1]).sort().join(',')
export const readLang = (code: string, baseDir = root): Record<string, string> => {
  const path = join(baseDir, 'shared', 'lang', `${code}.json`)
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, string> : {}
}
const writeJson = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 1)}\n`)
const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

if (import.meta.main) {
  const [verb, code] = process.argv.slice(2)
  const { all, dynamic } = said()
  if (verb === 'todo' && code) {
    const have = readLang(code)
    const todo = [...all.values()].filter((s) => !(s.en in have)).map(({ en, fr, where }) => ({ en, fr, where: where[0] }))
    writeJson(join(langDir, `todo-${code}.json`), todo)
    console.log(`${todo.length} texts left for ${code}: shared/lang/todo-${code}.json`)
  } else if (verb === 'prune' && code) {
    const have = readLang(code)
    const kept = Object.fromEntries(Object.entries(have).filter(([en]) => all.has(en)))
    writeJson(join(langDir, `${code}.json`), sorted(kept))
    console.log(`${Object.keys(have).length - Object.keys(kept).length} texts the app no longer says taken out of ${code}.json`)
  } else {
    console.log(`${all.size} texts (and ${dynamic} desktop calls made of values, not counted)`)
    let wrong = 0
    for (const lang of EXTRA) {
      const have = readLang(lang)
      const done = [...all.keys()].filter((en) => en in have).length
      console.log(`${lang}: ${done}/${all.size} (${Math.floor((done / all.size) * 100)} %)`)
      for (const [en, there] of Object.entries(have)) {
        if (holes(en) !== holes(there)) { wrong++; console.log(`  ${lang}: holes differ: ${JSON.stringify(en)} -> ${JSON.stringify(there)}`) }
      }
    }
    if (wrong) process.exit(1)
  }
}
