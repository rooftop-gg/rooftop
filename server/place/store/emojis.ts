/** The place's custom emojis. */

import type { Database } from 'bun:sqlite'
import { CUSTOM_EMOJIS_MAX, type CustomEmoji } from '../../../shared/protocol'

export function emojisPart(db: Database) {
  const customEmojis = (): CustomEmoji[] =>
    (db.query('SELECT id, name, file_id, created_by, created_at FROM custom_emojis ORDER BY created_at ASC, name ASC').all() as Array<{
      id: string
      name: string
      file_id: string
      created_by: string
      created_at: number
    }>).map((row) => ({
      id: row.id,
      name: row.name,
      fileId: row.file_id,
      createdBy: row.created_by,
      createdAt: row.created_at,
    }))

  const customEmojiByName = (name: string): CustomEmoji | null => {
    const row = db.query('SELECT id, name, file_id, created_by, created_at FROM custom_emojis WHERE name = ?').get(name) as {
      id: string
      name: string
      file_id: string
      created_by: string
      created_at: number
    } | null
    return row ? { id: row.id, name: row.name, fileId: row.file_id, createdBy: row.created_by, createdAt: row.created_at } : null
  }

  const customEmojiCount = (): number =>
    (db.query('SELECT COUNT(*) AS count FROM custom_emojis').get() as { count: number }).count

  const addCustomEmoji = (name: string, fileId: string, createdBy: string): CustomEmoji | 'name_taken' | 'emojis_max' => {
    if (customEmojiByName(name)) return 'name_taken'
    if (customEmojiCount() >= CUSTOM_EMOJIS_MAX) return 'emojis_max'
    const id = `e_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
    const createdAt = Date.now()
    db.query('INSERT INTO custom_emojis (id, name, file_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(
      id,
      name,
      fileId,
      createdBy,
      createdAt,
    )
    return { id, name, fileId, createdBy, createdAt }
  }

  const deleteCustomEmoji = (id: string): CustomEmoji | null => {
    const row = db.query('SELECT id, name, file_id, created_by, created_at FROM custom_emojis WHERE id = ?').get(id) as {
      id: string
      name: string
      file_id: string
      created_by: string
      created_at: number
    } | null
    if (!row) return null
    db.query('DELETE FROM custom_emojis WHERE id = ?').run(id)
    return { id: row.id, name: row.name, fileId: row.file_id, createdBy: row.created_by, createdAt: row.created_at }
  }
  return { customEmojis, customEmojiByName, customEmojiCount, addCustomEmoji, deleteCustomEmoji }
}
