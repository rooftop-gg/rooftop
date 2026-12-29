/**
 * An English text in another language, from that language's file (`shared/lang/<code>.json`).
 * A text the file does not give stays in English. A text made with values is found through
 * its holes: `Invite {0}` gives `Invitar a {0}`, and the value goes back in its hole.
 */
export type Say = (en: string) => string

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function makeSay(catalog: Record<string, string>): Say {
  let holed: { match: RegExp; holes: number[]; there: string }[] | null = null
  const found = new Map<string, string>()
  const fromHoles = (en: string): string | undefined => {
    holed ??= Object.keys(catalog)
      // `{0}s` or `{0}d` would stand for any text ending so: a text found by its holes says three letters at least.
      .filter((key) => /\{\d+\}/.test(key) && (key.replace(/\{\d+\}/g, '').match(/\p{L}/gu)?.length ?? 0) >= 3)
      .sort((a, b) => b.replace(/\{\d+\}/g, '').length - a.replace(/\{\d+\}/g, '').length)
      .map((key) => {
        const holes: number[] = []
        const pattern = key.split(/(\{\d+\})/).map((part) => {
          const hole = /^\{(\d+)\}$/.exec(part)
          if (!hole) return escape(part)
          holes.push(Number(hole[1]))
          return '([\\s\\S]*?)'
        }).join('')
        return { match: new RegExp(`^${pattern}$`), holes, there: catalog[key]! }
      })
    for (const one of holed) {
      const got = one.match.exec(en)
      if (!got) continue
      const values = new Map(one.holes.map((hole, i) => [hole, got[i + 1]!]))
      return one.there.replace(/\{(\d+)\}/g, (all, hole: string) => values.get(Number(hole)) ?? all)
    }
    return undefined
  }
  return (en) => {
    const exact = Object.hasOwn(catalog, en) ? catalog[en] : undefined
    if (exact !== undefined) return exact
    const known = found.get(en)
    if (known !== undefined) return known
    const there = fromHoles(en) ?? en
    if (found.size > 2000) found.clear()
    found.set(en, there)
    return there
  }
}

/** A table of words (texts, functions that answer a text, tables) said in another language. */
export function sayTable<T>(table: T, say: Say): T {
  if (typeof table === 'string') return say(table) as T
  if (typeof table === 'function') {
    return ((...args: unknown[]) => {
      const answer: unknown = (table as (...a: unknown[]) => unknown)(...args)
      return typeof answer === 'string' ? say(answer) : answer
    }) as T
  }
  if (Array.isArray(table)) return table.map((value) => sayTable(value, say)) as T
  if (table && typeof table === 'object') {
    return Object.fromEntries(Object.entries(table).map(([key, value]) => [key, sayTable(value, say)])) as T
  }
  return table
}
