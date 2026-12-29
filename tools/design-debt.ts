#!/usr/bin/env bun
// What each screen file still writes by hand instead of taking from shared/design/tokens.json: colours, and text sizes
// or corners outside the scale. The allowance of a file (shared/design/debt.json) only goes down.
//   bun tools/design-debt.ts    lowers the allowances to what is there now
//   bun tools/design-debt.ts move <old path> <new paths>    after renaming or splitting a file
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import tokens from '../shared/design/tokens.json'

const ROOT = resolve(import.meta.dir, '..')
export const DEBT = 'shared/design/debt.json'
const IOS = 'clients/ios/App/RooftopApp/Sources/RooftopApp'
const ANDROID = 'clients/android/app/src/main/java/gg/rooftop/Rooftop'
const KINDS = [
  { glob: 'clients/web/**/*.css', skip: 'clients/web/app/shell/palettes.css', color: /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch)\((?!from)/g, text: /(?<!(?:\/|line-height: )calc\()\b([\d.]+)px \* var\(--font-scale/g, radius: /border-radius:\s*([\d.]+)px/g },
  { glob: 'clients/desktop/src/ui/**/*.rs', skip: '', color: /\brgba?\(0x/g, text: /\bfsz\(([\d.]+)\)/g, radius: /\.rounded(?:_\w+)?\(px\(([\d.]+)\)\)/g },
  { glob: `${IOS}/**/*.swift`, skip: `${IOS}/Theme/RooftopTheme.swift`, color: /\bColor\(hex: 0x/g, text: null, radius: /cornerRadius: ([\d.]+)/g },
  { glob: `${ANDROID}/**/*.kt`, skip: `${ANDROID}/ui/theme/RooftopTheme.kt`, color: /\bColor\(0x/g, text: null, radius: /RoundedCornerShape\(([\d.]+)\.dp\)/g },
]
const off = (line: string, re: RegExp | null, scale: number[]) => re ? [...line.matchAll(re)].filter((m) => !scale.includes(Number(m[1]))).length : 0

/** How many hand-written values each file holds. */
export function count(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const kind of KINDS) {
    for (const path of new Bun.Glob(kind.glob).scanSync(ROOT)) {
      if (path === kind.skip || /_tests?\.rs$|\/tests\.rs$|\/chat_bench\//.test(path)) continue
      let n = 0
      for (const line of readFileSync(join(ROOT, path), 'utf8').split('\n')) {
        if (/design-ok: \S/.test(line)) continue
        n += [...line.matchAll(kind.color)].length + off(line, kind.text, tokens.scale.text) + off(line, kind.radius, tokens.scale.radius)
      }
      if (n) out[path.replaceAll('\\', '/')] = n
    }
  }
  return out
}

/** Writes the allowances of `path`: they only go down. */
async function lower(now: Record<string, number>, path: string, what: string): Promise<void> {
  const file = Bun.file(join(ROOT, path))
  const before: Record<string, number> | null = await file.exists() ? await file.json() : null
  const next = Object.fromEntries(Object.entries(now).map(([k, n]) => [k, before ? Math.min(n, before[k] ?? 0) : n] as const).filter(([, n]) => n).sort(([a], [b]) => a < b ? -1 : 1))
  writeFileSync(join(ROOT, path), `${JSON.stringify(next, null, 1)}\n`)
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0)
  console.log(`${before ? `${sum(before)} -> ` : ''}${sum(next)} ${what} in ${Object.keys(next).length} files`)
}

/** The allowances once `from` has been renamed to, or split into, `to`: the total cannot grow. */
export function moved(now: Record<string, number>, before: Record<string, number>, from: string, to: string[]): Record<string, number> {
  const files = [...new Set([from, ...to])]
  const sum = (o: Record<string, number>) => files.reduce((n, f) => n + (o[f] ?? 0), 0)
  if (!before[from]) throw new Error(`${from} has no allowance to move`)
  if (sum(now) > sum(before)) throw new Error(`${files.join(' + ')}: ${sum(now)} now, at most ${sum(before)} allowed`)
  const next = { ...before, ...Object.fromEntries(files.map((f) => [f, now[f] ?? 0])) }
  return Object.fromEntries(Object.entries(next).filter(([, n]) => n).sort(([a], [b]) => a < b ? -1 : 1))
}

/** The files over their allowance, with what to do about it. */
export function over(now: Record<string, number>, path: string, tool: string): string[] {
  const allowed = JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as Record<string, number>
  return Object.entries(now).filter(([f, n]) => n > (allowed[f] ?? 0)).map(([f, n]) =>
    `${f}: ${n}, at most ${allowed[f] ?? 0}${allowed[f] ? '' : ` (renamed or split from another file? bun ${tool} move <old path> ${f} <other new paths>)`}`)
}

/** The command: alone it lowers the allowances, `move <old> <new…>` follows a file renamed or split. */
export async function main(now: Record<string, number>, path: string, what: string): Promise<void> {
  const [order, from, ...to] = process.argv.slice(2).map((a) => a.replaceAll('\\', '/'))
  if (order === 'move' && from && to.length) {
    try {
      const next = moved(now, JSON.parse(readFileSync(join(ROOT, path), 'utf8')), from, to)
      writeFileSync(join(ROOT, path), `${JSON.stringify(next, null, 1)}\n`)
    } catch (e) {
      console.error((e as Error).message)
      process.exit(1)
    }
  } else if (order) {
    console.error('usage: move <old path> <new paths>')
    process.exit(1)
  }
  await lower(now, path, what)
}

if (import.meta.main) await main(count(), DEBT, 'hand-written values')
