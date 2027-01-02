/** Files sent in messages, known here by their id. */

import type { Database } from 'bun:sqlite'
import { type FileRef, isImageType, isVideoType } from '../../../shared/protocol'
import { type Shows, stillShown } from '../../files/unshown'

/** Everything a place shows a file in, besides a video showing its poster. */
const PLACE_SHOWS: Shows = {
  said: { table: 'messages', columns: ['files', 'persona', 'embeds'] },
  worn: [
    'SELECT hook_avatar AS id FROM messages WHERE hook_avatar IS NOT NULL',
    'SELECT avatar AS id FROM members',
    'SELECT persona_avatar AS id FROM members',
    'SELECT image AS id FROM channels',
    'SELECT banner AS id FROM channels',
    "SELECT value AS id FROM settings WHERE key IN ('icon', 'banner')",
    'SELECT file_id AS id FROM custom_emojis',
    'SELECT avatar AS id FROM webhooks',
  ],
}

export function filesPart(db: Database) {
  /** A file as the server knows it: what it is and how large, never its bytes. */
  type RawFile = { id: string; type: string; size: number; width: number; height: number; name: string | null; poster: string | null; encrypted: number }
  const file = (id: string): (FileRef & { size: number }) | null => {
    const row = db.query('SELECT id, type, size, width, height, name, poster, encrypted FROM files WHERE id = ?').get(id) as RawFile | null
    if (!row) return null
    if (row.encrypted) {
      return { id: row.id, type: 'application/octet-stream', width: 0, height: 0, size: row.size, encrypted: true as const }
    }
    return isImageType(row.type)
      ? { id: row.id, type: row.type, width: row.width, height: row.height, size: row.size }
      : { id: row.id, type: row.type, width: row.width, height: row.height, size: row.size, ...(row.name ? { name: row.name } : {}), ...(isVideoType(row.type) && row.poster ? { poster: row.poster } : {}) }
  }
  const addFile = (ref: FileRef, size: number, author: string): void => {
    db.query('INSERT OR IGNORE INTO files (id, type, size, width, height, name, poster, encrypted, author, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(ref.id, ref.type, size, ref.width, ref.height, ref.name ?? null, ref.poster ?? null, ref.encrypted ? 1 : 0, author, Date.now())
    if (ref.name) db.query('UPDATE files SET name = ? WHERE id = ? AND name IS NULL').run(ref.name, ref.id)
    if (ref.poster) db.query('UPDATE files SET poster = ? WHERE id = ? AND poster IS NULL').run(ref.poster, ref.id)
    if (ref.width > 0 && ref.height > 0) db.query('UPDATE files SET width = ?, height = ? WHERE id = ? AND (width = 0 OR height = 0)').run(ref.width, ref.height, ref.id)
  }

  /** Which of these files something shows, besides a video showing its poster. */
  const shownFile = (ids: readonly string[]): Set<string> => stillShown(db, ids, PLACE_SHOWS)
  /**
   * A picture nothing shows any more is let go: no message, face, room, the server's own picture or its banner. Says whether it went,
   * for the disk; the same bytes are kept once for everyone, so one still shown elsewhere stays.
   */
  const letGoFile = (id: string): boolean => {
    if (!db.query('SELECT 1 FROM files WHERE id = ?').get(id)) return false
    if (db.query('SELECT 1 FROM files WHERE poster = ? LIMIT 1').get(id) || shownFile([id]).has(id)) return false
    db.query('DELETE FROM files WHERE id = ?').run(id)
    return true
  }
  const totalFileBytes = (): number => {
    const row = db.query('SELECT COALESCE(SUM(size), 0) AS total FROM files').get() as { total: number } | null
    return row?.total ?? 0
  }
  const memberFileBytesSince = (author: string, sinceMs: number): number => {
    const row = db.query('SELECT COALESCE(SUM(size), 0) AS total FROM files WHERE author = ? AND at >= ?').get(author, sinceMs) as { total: number } | null
    return row?.total ?? 0
  }
  return { file, addFile, shownFile, letGoFile, totalFileBytes, memberFileBytesSince }
}

export type FilesPart = ReturnType<typeof filesPart>
