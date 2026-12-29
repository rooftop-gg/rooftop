#!/usr/bin/env bun
// What each desktop screen still draws by hand instead of taking from clients/desktop/src/ui/pieces: crosses, window frames and
// buttons. The allowance of a file (shared/design/pieces.json) only goes down.
//   bun tools/pieces-debt.ts    lowers the allowances to what is there now
//   bun tools/pieces-debt.ts move <old path> <new paths>    after renaming or splitting a file
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { main } from './design-debt'

const ROOT = resolve(import.meta.dir, '..')
export const PIECES = 'shared/design/pieces.json'

/** The calls written after each `div()`, one string each: `.id("a")`, `.child(icon("x", 14., c))`. */
export function chains(source: string): string[][] {
  // Texts and comments go first: a bracket in them would mislead the walk. The name of a sign is all that is kept,
  // and `div() // piece-ok: why`, for a look that is truly the place's own.
  const src = source.replace(/\/\/.*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])'/g, (s) => s === '"x"' ? s : s[0] === '/' ? (s.includes('piece-ok: ') ? '.piece_ok()' : '') : '""')
  return [...src.matchAll(/\bdiv\(\)/g)].map((m) => {
    const calls: string[] = []
    let at = m.index + m[0].length
    for (let next; (next = /^\s*\.\w+\(/.exec(src.slice(at, at + 400))); ) {
      let end = at + next[0].length
      for (let open = 1; open && end < src.length; end++) open += '([{'.includes(src[end]!) ? 1 : ')]}'.includes(src[end]!) ? -1 : 0
      calls.push(src.slice(at, end).replace(/\s+/g, ' ').trim())
      at = end
    }
    return calls
  })
}

/** The piece this `div()` draws again, if any. */
export function handMade(calls: string[]): 'cross' | 'frame' | 'button' | null {
  const has = (re: RegExp) => calls.some((c) => re.test(c))
  if (has(/^\.piece_ok\(/)) return null
  const children = calls.filter((c) => /^\.child(ren)?\(/.test(c))
  if (has(/^\.shadow\(/) && has(/^\.bg\(t\.c\(t\.s1\)/) && has(/^\.border_1\(/) && has(/^\.max_w\(|^\.w\(.*max_w/)) return 'frame'
  if (!has(/^\.id\(/) || !has(/^\.hover\(|\.hover\(/) || !has(/^\.items_center\(/)) return null
  if (children.length === 1 && /^\.child\( ?icon\( ?"x"/.test(children[0]!)) return 'cross'
  if (children.length === 1 && has(/^\.justify_center\(/) && /^\.child\( ?icon\(/.test(children[0]!)) return 'button'
  return has(/^\.bg\(.*(btn_(pri|soft|danger)|t\.accent\))/) && has(/^\.font_weight\(/) ? 'button' : null
}

/** How many each file still draws. */
export function countPieces(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const path of new Bun.Glob('clients/desktop/src/ui/**/*.rs').scanSync(ROOT)) {
    if (/_tests?\.rs$|\/tests\.rs$|\/chat_bench\/|\/ui\/pieces\//.test(path)) continue
    const n = chains(readFileSync(join(ROOT, path), 'utf8')).filter(handMade).length
    if (n) out[path.replaceAll('\\', '/')] = n
  }
  return out
}

if (import.meta.main) await main(countPieces(), PIECES, 'pieces drawn by hand')
