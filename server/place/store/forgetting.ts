/** Taking words back, and forgetting or anonymizing a member. */

import type { Database } from 'bun:sqlite'
import type { FileRef } from '../../../shared/protocol'
import { letGoUnshown } from '../../files/unshown'
import { setOwner } from '../owner'
import type { DatabasePart } from './database'
import type { FilesPart } from './files'

/** What it uses of the parts before it. */
type Uses = Pick<DatabasePart, 'LEGACY_MODBOT_ID' | 'setSetting'>
  & Pick<FilesPart, 'shownFile'>

export function forgettingPart(db: Database, { LEGACY_MODBOT_ID, setSetting, shownFile }: Uses) {
  const promoteHeir = (): void => {
    const heir = (db.query(`SELECT id, account FROM members WHERE mod = 1 AND id != ?1 AND banned = 0 AND "left" = 0 ORDER BY joined, rowid LIMIT 1`).get(LEGACY_MODBOT_ID) as { id: string; account: string | null } | null)
      ?? (db.query(`SELECT id, account FROM members WHERE account IS NOT NULL AND id != ?1 AND banned = 0 AND "left" = 0 ORDER BY joined, rowid LIMIT 1`).get(LEGACY_MODBOT_ID) as { id: string; account: string | null } | null)
    if (!heir) return
    db.query('UPDATE members SET admin = 1, mod = 0 WHERE id = ?').run(heir.id)
    db.query("DELETE FROM member_roles WHERE member_id = ? AND role_id IN ('admin', 'mod')").run(heir.id)
    db.query("INSERT OR IGNORE INTO member_roles (member_id, role_id) VALUES (?, 'owner')").run(heir.id)
    if (heir.account) setOwner({ setSetting }, heir.account)
  }
  const UNSAID_RETENTION_MS = 24 * 3_600_000
  const UNSAID_MAX_ROWS = 1000
  const recordUnsaid = (channel: string, id: number, at = Date.now(), parentChannel: string | null = null): void => {
    db.query('INSERT OR REPLACE INTO deleted_messages (channel, message, at, parent_channel) VALUES (?, ?, ?, ?)').run(channel, id, at, parentChannel)
    db.query('DELETE FROM deleted_messages WHERE at < ?').run(at - UNSAID_RETENTION_MS)
    db.query(
      'DELETE FROM deleted_messages WHERE rowid NOT IN (SELECT rowid FROM deleted_messages ORDER BY at DESC, message DESC LIMIT ?)',
    ).run(UNSAID_MAX_ROWS)
  }
  const recentUnsaid = (since: number, limit = UNSAID_MAX_ROWS): Array<{ channel: string; message: number; parentChannel: string | null }> => {
    db.query('DELETE FROM deleted_messages WHERE at < ?').run(since)
    return db
      .query(
        'SELECT d.channel, d.message, d.parent_channel AS parentChannel FROM deleted_messages d LEFT JOIN messages m ON m.id = d.message WHERE d.at >= ? AND m.id IS NULL ORDER BY d.at DESC, d.message DESC LIMIT ?',
      )
      .all(since, limit) as Array<{ channel: string; message: number; parentChannel: string | null }>
  }
  const unsay = (id: number, record = true): void => {
    const row = record ? (db.query('SELECT channel FROM messages WHERE id = ?').get(id) as { channel: string } | null) : null
    db.query('DELETE FROM reactions WHERE message = ?').run(id)
    db.query('DELETE FROM messages WHERE id = ?').run(id)
    if (row?.channel) recordUnsaid(row.channel, id)
  }
  /**
   * Erases every message of someone, and their words from the search. Taken out word by word, one message costs about as
   * much as putting 200 in a new index (0.7 ms, 4 µs): whoever wrote more than one message in 200 has the index made
   * again instead, from what is left. Either way none of their words stays in it. To be called in a transaction.
   */
  const eraseSaid = (author: string, count: number): void => {
    const all = (db.query('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n
    const again = count >= 100 && count * 200 > all
    if (again) db.query("INSERT INTO messages_fts (messages_fts, rank) VALUES ('secure-delete', 0)").run()
    db.query('DELETE FROM messages WHERE author = ?').run(author)
    if (!again) return
    db.query("INSERT INTO messages_fts (messages_fts) VALUES ('rebuild')").run()
    db.query("INSERT INTO messages_fts (messages_fts, rank) VALUES ('secure-delete', 1)").run()
  }
  /**
   * A member whose Rooftop account was deleted: what they wrote and put under messages, the keys and devices that proved
   * them, and them. Says which messages went, for the screens, and which of their pictures nothing shows any more, for the disk.
   */
  const forgetMember = (id: string): { said: { id: number; channel: string }[]; files: string[]; removed: Pick<FileRef, 'id' | 'type'>[] } => {
    const said = db.query('SELECT id, channel FROM messages WHERE author = ?').all(id) as { id: number; channel: string }[]
    const theirsRaw = db.query('SELECT id, type, poster FROM files WHERE author = ?').all(id) as { id: string; type: string; poster: string | null }[]
    const byId = new Map<string, Pick<FileRef, 'id' | 'type'>>()
    for (const one of theirsRaw) {
      byId.set(one.id, { id: one.id, type: one.type })
      if (one.poster && !byId.has(one.poster)) {
        const prow = db.query('SELECT id, type FROM files WHERE id = ?').get(one.poster) as Pick<FileRef, 'id' | 'type'> | null
        if (prow) byId.set(prow.id, prow)
      }
    }
    let removed: Pick<FileRef, 'id' | 'type'>[] = []
    const led = !!(db.query('SELECT admin FROM members WHERE id = ?').get(id) as { admin: number } | null)?.admin
    db.transaction(() => {
      db.query('DELETE FROM reactions WHERE member = ?1 OR message IN (SELECT id FROM messages WHERE author = ?1)').run(id)
      eraseSaid(id, said.length)
      db.query('DELETE FROM room_mods WHERE member = ?').run(id)
      db.query('DELETE FROM member_roles WHERE member_id = ?').run(id)
      db.query("DELETE FROM channel_overrides WHERE target_kind = 'member' AND target_id = ?").run(id)
      db.query('DELETE FROM room_bans WHERE member = ?').run(id)
      db.query('DELETE FROM pauses WHERE member = ?').run(id)
      db.query('DELETE FROM room_reports WHERE target = ?').run(id)
      // Its rooms go to their oldest mod (the first named), so they are never orphaned; with none, to whoever leads
      // the place, as the Lobby is (question 2).
      const owned = db.query('SELECT id FROM channels WHERE owner = ?').all(id) as { id: string }[]
      for (const ch of owned) {
        const nextOwner = (db.query('SELECT member FROM room_mods WHERE channel = ? ORDER BY rowid LIMIT 1').get(ch.id) as { member: string } | null)?.member
          ?? null
        db.query('UPDATE channels SET owner = ? WHERE id = ?').run(nextOwner, ch.id)
        if (nextOwner) db.query('DELETE FROM room_mods WHERE channel = ? AND member = ?').run(ch.id, nextOwner)
      }
      db.query('DELETE FROM passkeys WHERE member = ?').run(id)
      db.query('DELETE FROM devices WHERE member = ?').run(id)
      db.query('INSERT OR IGNORE INTO e2ee_pending_revocations (scope, owner_id, created_at) SELECT DISTINCT scope, ?, ? FROM e2ee_group_members WHERE owner_id = ?').run(id, Date.now(), id)
      db.query('DELETE FROM e2ee_key_packages WHERE owner_id = ?').run(id)
      db.query('DELETE FROM e2ee_devices WHERE owner_id = ?').run(id)
      db.query('DELETE FROM e2ee_group_members WHERE owner_id = ?').run(id)
      const credPrefix = `${new TextEncoder().encode(id).length}:${id}:`
      db.query("DELETE FROM e2ee_mls_events WHERE kind = 'welcome' AND substr(target_credential, 1, ?) = ?").run(
        credPrefix.length,
        credPrefix,
      )
      db.query('DELETE FROM channel_reads WHERE member = ?').run(id)
      db.query('DELETE FROM room_keys WHERE member = ?').run(id)
      db.query('DELETE FROM room_visitors WHERE member = ?').run(id)
      db.query('DELETE FROM members WHERE id = ?').run(id)
      // The place's owner gone with nobody else to lead it: its oldest mod takes it, else its oldest member with an
      // account (question 2). ModBot never does.
      if (led && !db.query('SELECT 1 FROM members WHERE admin = 1 AND id != ? LIMIT 1').get(LEGACY_MODBOT_ID)) {
        promoteHeir()
      }
      // A picture is kept once for whoever posted the same bytes: it stays while another message, face, room or the
      // server's own picture shows it.
      removed = letGoUnshown(db, [...byId.values()], shownFile)
    })()
    return { said, files: removed.map((one) => one.id), removed }
  }
  /**
   * An account purged by a platform Owner: removes membership, privileges, passkeys, devices, and PII,
   * while preserving historical room messages under « Compte supprimé » so conversation threads stay intact.
   */
  const anonymizeMember = (id: string): boolean => {
    const row = db.query('SELECT admin FROM members WHERE id = ?').get(id) as { admin: number } | null
    if (!row) return false
    const led = row.admin === 1
    db.transaction(() => {
      db.query('UPDATE messages SET persona = NULL WHERE author = ?').run(id)
      db.query('DELETE FROM room_mods WHERE member = ?').run(id)
      db.query('DELETE FROM member_roles WHERE member_id = ?').run(id)
      db.query("DELETE FROM channel_overrides WHERE target_kind = 'member' AND target_id = ?").run(id)
      db.query('DELETE FROM room_bans WHERE member = ?').run(id)
      db.query('DELETE FROM pauses WHERE member = ?').run(id)
      db.query('DELETE FROM room_reports WHERE target = ?').run(id)
      const owned = db.query('SELECT id FROM channels WHERE owner = ?').all(id) as { id: string }[]
      for (const ch of owned) {
        const nextOwner = (db.query('SELECT member FROM room_mods WHERE channel = ? ORDER BY rowid LIMIT 1').get(ch.id) as { member: string } | null)?.member
          ?? null
        db.query('UPDATE channels SET owner = ? WHERE id = ?').run(nextOwner, ch.id)
        if (nextOwner) db.query('DELETE FROM room_mods WHERE channel = ? AND member = ?').run(ch.id, nextOwner)
      }
      db.query('DELETE FROM passkeys WHERE member = ?').run(id)
      db.query('DELETE FROM devices WHERE member = ?').run(id)
      db.query('INSERT OR IGNORE INTO e2ee_pending_revocations (scope, owner_id, created_at) SELECT DISTINCT scope, ?, ? FROM e2ee_group_members WHERE owner_id = ?').run(id, Date.now(), id)
      db.query('DELETE FROM e2ee_key_packages WHERE owner_id = ?').run(id)
      db.query('DELETE FROM e2ee_devices WHERE owner_id = ?').run(id)
      db.query('DELETE FROM e2ee_group_members WHERE owner_id = ?').run(id)
      const credPrefix = `${new TextEncoder().encode(id).length}:${id}:`
      db.query("DELETE FROM e2ee_mls_events WHERE kind = 'welcome' AND substr(target_credential, 1, ?) = ?").run(
        credPrefix.length,
        credPrefix,
      )
      db.query('DELETE FROM channel_reads WHERE member = ?').run(id)
      db.query('DELETE FROM room_keys WHERE member = ?').run(id)
      db.query('DELETE FROM room_visitors WHERE member = ?').run(id)
      db.query(
        'UPDATE members SET name = ?, avatar = NULL, persona_avatar = NULL, mood = NULL, color = NULL, bg = NULL, bio = NULL, handle = NULL, email = NULL, account = NULL, admin = 0, mod = 0, banned = 1, "left" = 1 WHERE id = ?',
      ).run('Compte supprimé', id)
      if (led && !db.query('SELECT 1 FROM members WHERE admin = 1 AND id != ? LIMIT 1').get(LEGACY_MODBOT_ID)) {
        promoteHeir()
      }
    })()
    return true
  }
  return { recordUnsaid, recentUnsaid, unsay, forgetMember, anonymizeMember }
}
