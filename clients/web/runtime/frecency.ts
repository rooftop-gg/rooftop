/**
 * What someone uses most, ranked by frecency: every use counts, a recent use more than an
 * old one (frecency: frequency and recency together). One list per kind (the emoji, the GIFs), kept on this device.
 */
export interface Kept { get(key: string): string; set(key: string, value: string): void }

interface Use<T> { item: T; count: number; recent: number[] }

const DAY = 86_400_000
/** A use is worth this much while it is this many days old: a week ago still counts, three months ago no longer. */
const WEIGHTS: [number, number][] = [[3, 100], [15, 70], [30, 50], [45, 30], [80, 10]]
const RECENT = 10

const worth = (at: number, now: number): number => WEIGHTS.find(([days]) => (now - at) / DAY <= days)?.[1] ?? 0
/** The score of one: how many times, by how recent its last uses are on average. */
export const score = (use: { count: number; recent: number[] }, now = Date.now()): number =>
  use.recent.length ? (use.count * use.recent.reduce((sum, at) => sum + worth(at, now), 0)) / use.recent.length : 0

export function frecent<T>(kept: Kept, key: string, idOf: (item: T) => string, most: number, valid: (item: unknown) => item is T) {
  const read = (): Use<T>[] => {
    try {
      const got: unknown = JSON.parse(kept.get(key) || '[]')
      if (!Array.isArray(got)) return []
      return got.filter((one): one is Use<T> => !!one && typeof one === 'object' && valid((one as Use<T>).item) && typeof (one as Use<T>).count === 'number' && Array.isArray((one as Use<T>).recent))
    } catch { return [] }
  }
  const ranked = (uses: Use<T>[], now: number): Use<T>[] =>
    [...uses].sort((one, other) => score(other, now) - score(one, now) || (other.recent[0] ?? 0) - (one.recent[0] ?? 0))
  return {
    /** The first `count`, the most used first. */
    top(count: number): T[] { return ranked(read(), Date.now()).slice(0, count).map((use) => use.item) },
    use(item: T): void {
      const now = Date.now()
      const uses = read()
      const id = idOf(item)
      const found = uses.find((use) => idOf(use.item) === id)
      if (found) { found.count += 1; found.recent = [now, ...found.recent].slice(0, RECENT); found.item = item }
      else uses.push({ item, count: 1, recent: [now] })
      kept.set(key, JSON.stringify(ranked(uses, now).slice(0, most)))
    },
    /** Uses brought from a list kept before, the most recent first: each counted once, a minute apart. */
    seed(items: T[]): void {
      if (read().length || !items.length) return
      const now = Date.now()
      kept.set(key, JSON.stringify(items.slice(0, most).map((item, i) => ({ item, count: 1, recent: [now - i * 60_000] }))))
    },
  }
}
