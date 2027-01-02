/** Letting go of the files of someone who leaves for good: only those nothing shows any more. */

import type { Database } from 'bun:sqlite'
import { isImageType } from '../../shared/protocol'

/** Where a database shows its files. A new place that shows one is added here, or its files go with their author. */
export interface Shows {
  /** The table of what is said, and its columns that hold file ids inside JSON. */
  said: { table: string; columns: readonly string[] }
  /** Queries giving one column, `id`: the file ids kept as they are. */
  worn: readonly string[]
}

/**
 * Which of these files something still shows. What is said is read once, however many files there are: asking for
 * each one in turn read every message as many times, and the server answered nobody meanwhile.
 */
export function stillShown(db: Database, files: readonly string[], { said, worn }: Shows): Set<string> {
  const ids = new Set(files)
  const shown = new Set<string>()
  if (!ids.size) return shown
  for (const query of worn) {
    for (const row of db.query(query).iterate() as Iterable<{ id: string | null }>) if (row.id && ids.has(row.id)) shown.add(row.id)
  }
  const [only] = ids
  if (ids.size === 1 && only) {
    // One file alone: SQLite looks for it without handing every message over.
    const found = db.query(`SELECT 1 FROM ${said.table} WHERE ${said.columns.map((column) => `instr(${column}, ?1) > 0`).join(' OR ')} LIMIT 1`).get(`"${only}"`)
    return found ? ids : shown
  }
  for (const column of said.columns) {
    const texts = db.query(`SELECT ${column} AS text FROM ${said.table} WHERE ${column} IS NOT NULL AND ${column} != '[]'`).iterate() as Iterable<{ text: string }>
    // Everything between two quotes, whatever the JSON around it: an id written there in any way counts as shown.
    for (const { text } of texts) for (const part of text.split('"')) if (ids.has(part)) shown.add(part)
  }
  return shown
}

/**
 * Forgets those of these files that nothing shows any more, and says which, for the disk. Videos go before pictures, so
 * that a video let go frees its poster too. To be called in the transaction that took the messages away.
 */
export function letGoUnshown<T extends { id: string; type: string }>(db: Database, files: readonly T[], shownOf: (ids: readonly string[]) => Set<string>): T[] {
  if (!files.length) return []
  const shown = shownOf(files.map((one) => one.id))
  const posterOf = new Map<string, string>()
  const holders = new Map<string, number>()
  for (const { id, poster } of db.query('SELECT id, poster FROM files WHERE poster IS NOT NULL').all() as { id: string; poster: string }[]) {
    posterOf.set(id, poster)
    holders.set(poster, (holders.get(poster) ?? 0) + 1)
  }
  const forget = db.query('DELETE FROM files WHERE id = ?')
  const gone: T[] = []
  for (const one of [...files].sort((a, b) => Number(isImageType(a.type)) - Number(isImageType(b.type)))) {
    if (shown.has(one.id) || holders.get(one.id)) continue
    forget.run(one.id)
    const poster = posterOf.get(one.id)
    if (poster) holders.set(poster, holders.get(poster)! - 1)
    gone.push(one)
  }
  return gone
}
