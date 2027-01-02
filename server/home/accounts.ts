import { join } from 'node:path'
import type { FileRef } from '../../shared/protocol'
import { letGoUnshown, type Shows, stillShown } from '../files/unshown'
import type { Home } from './types'

/** Everything private messages show a file in, besides a video showing its poster. */
const HOME_SHOWS: Shows = {
  said: { table: 'notes', columns: ['files', 'sound', 'persona'] },
  worn: ['SELECT avatar AS id FROM people', 'SELECT profile_banner AS id FROM people', 'SELECT avatar AS id FROM profiles', 'SELECT file AS id FROM sounds'],
}

/** An account that leaves for good. */
export const accountsOf = (home: Home) => {
  const { blob, filesDir, db, roomPushAt } = home

  const removeConversations = (account: string): void => {
    for (const found of home.friends.linksOf(account)) home.friends.remove(account, home.friends.otherOf(found, account), false)
    const peers = db.query('SELECT CASE WHEN one = ?1 THEN other ELSE one END AS peer FROM dm_history WHERE one = ?1 OR other = ?1').all(account) as { peer: string }[]
    db.query('DELETE FROM dm_history WHERE one = ?1 OR other = ?1').run(account)
    for (const { peer } of peers) {
      home.tellAll(peer, { t: 'gone', id: account })
      home.rights.tellDmRequests(peer)
    }
  }

  const pruneUnusedFiles = (candidates: Set<string>, removed: Pick<FileRef, 'id' | 'type'>[]): void => {
    for (const file of [...candidates]) {
      const poster = home.files.fileRow(file)?.poster
      if (poster) candidates.add(poster)
    }
    const kept = [...candidates].map((file) => home.files.fileRow(file)).filter((file) => file !== null)
    for (const { id, type } of letGoUnshown(db, kept, (ids) => stillShown(db, ids, HOME_SHOWS))) removed.push({ id, type })
  }

  return {
    /**
     * An account its owner deleted: their friendships and requests, both sides of their conversations with the pictures
     * in them, who they blocked and who blocked them, their phones, their face. Their friends see them go.
     */
    forget(account: string): void {
      removeConversations(account)
      for (const id of home.groups.groupsOf(account)) home.groups.leaveGroup(account, id)
      const key = home.call.seatOf(account)
      if (key) home.call.unseat(key, account)
      const notes = db.query('SELECT files FROM notes WHERE one = ?1 OR other = ?1').all(account) as { files: string | null }[]
      const candidates = new Set<string>([
        ...notes.flatMap((note) => (note.files ? (JSON.parse(note.files) as string[]) : [])),
        ...(db.query('SELECT id FROM files WHERE author = ?').all(account) as { id: string }[]).map((one) => one.id),
      ])
      const removed: Pick<FileRef, 'id' | 'type'>[] = []
      db.transaction(() => {
        home.e2ee.clearOwnerInTx(account)
        db.query('DELETE FROM reactions WHERE who = ?1 OR note IN (SELECT id FROM notes WHERE one = ?1 OR other = ?1 OR author = ?1)').run(account)
        db.query('DELETE FROM notes WHERE one = ?1 OR other = ?1 OR author = ?1').run(account)
        db.query('DELETE FROM sounds WHERE account = ?').run(account)
        db.query('DELETE FROM reads WHERE who = ?1 OR other = ?1').run(account)
        db.query('DELETE FROM agent_drafts WHERE who = ?1 OR other = ?1').run(account)
        db.query('DELETE FROM room_prefs WHERE account = ?').run(account)
        db.query('DELETE FROM dm_prefs WHERE me = ?1 OR with_id = ?1').run(account)
        db.query('DELETE FROM space_folders WHERE account = ?').run(account)
        db.query('DELETE FROM profiles WHERE account = ?').run(account)
        db.query('DELETE FROM server_profiles WHERE account = ?').run(account)
        db.query('DELETE FROM activity_days WHERE account = ?').run(account)
        db.query('DELETE FROM spaces WHERE account = ?').run(account)
        db.query('DELETE FROM hub_left WHERE account = ?').run(account)
        db.query('DELETE FROM desktop_clients WHERE account = ?').run(account)
        db.query('DELETE FROM blocks WHERE who = ?1 OR whom = ?1').run(account)
        db.query('DELETE FROM dm_requests WHERE from_id = ?1 OR to_id = ?1').run(account)
        db.query('DELETE FROM game_achievements WHERE account = ?').run(account)
        db.query('DELETE FROM devices WHERE account = ?').run(account)
        db.query('DELETE FROM people WHERE account = ?').run(account)
        // The same bytes are kept once: a picture stays while another conversation, face, or video poster shows it.
        pruneUnusedFiles(candidates, removed)
      })()
      for (const item of removed) if (/^[0-9a-f]{32}$/.test(item.id)) void blob.remove('home', item, join(filesDir, item.id))
      for (const k of [...roomPushAt.keys()]) if (k.startsWith(`${account}\n`)) roomPushAt.delete(k)
      home.presence.forceOffline(account, 1000)
    },
    /**
     * An account purged by a platform Owner: kicks live sessions, removes friendships, groups, DMs, devices,
     * blocks, and profile, while keeping historical group messages intact under « Compte supprimé ».
     */
    purgeAccountKeepNotes(account: string): void {
      removeConversations(account)
      for (const id of home.groups.groupsOf(account)) home.groups.leaveGroup(account, id)
      const key = home.call.seatOf(account)
      if (key) home.call.unseat(key, account)
      const dmNotes = db.query('SELECT files FROM notes WHERE (one = ?1 OR other = ?1) AND one != other').all(account) as { files: string | null }[]
      const candidates = new Set<string>([
        ...dmNotes.flatMap((note) => (note.files ? (JSON.parse(note.files) as string[]) : [])),
        ...(db.query('SELECT id FROM files WHERE author = ?').all(account) as { id: string }[]).map((one) => one.id),
      ])
      const removed: Pick<FileRef, 'id' | 'type'>[] = []
      db.transaction(() => {
        home.e2ee.clearOwnerInTx(account)
        // Rewriting `author = 'deleted'` keeps zero deleted-account IDs in SQLite; `rooftop-crypto`'s
        // historical decrypt path recovers the Ed25519 sender identity locally from `epoch_sender_keys`
        // matched against `envelope.sender_device` so remaining group members still decrypt past E2EE notes.
        db.query("UPDATE notes SET author = 'deleted', persona = NULL, nonce = NULL WHERE one = other AND author = ?").run(account)
        db.query('DELETE FROM reactions WHERE who = ?1 OR note IN (SELECT id FROM notes WHERE (one = ?1 OR other = ?1) AND one != other)').run(account)
        db.query('DELETE FROM notes WHERE (one = ?1 OR other = ?1) AND one != other').run(account)
        db.query('DELETE FROM sounds WHERE account = ?').run(account)
        db.query('DELETE FROM reads WHERE who = ?1 OR other = ?1').run(account)
        db.query('DELETE FROM agent_drafts WHERE who = ?1 OR other = ?1').run(account)
        db.query('DELETE FROM room_prefs WHERE account = ?').run(account)
        db.query('DELETE FROM dm_prefs WHERE me = ?1 OR with_id = ?1').run(account)
        db.query('DELETE FROM space_folders WHERE account = ?').run(account)
        db.query('DELETE FROM spaces WHERE account = ?').run(account)
        db.query('DELETE FROM desktop_clients WHERE account = ?').run(account)
        db.query('DELETE FROM profiles WHERE account = ?').run(account)
        db.query('DELETE FROM server_profiles WHERE account = ?').run(account)
        db.query('DELETE FROM activity_days WHERE account = ?').run(account)
        db.query('DELETE FROM hub_left WHERE account = ?').run(account)
        db.query('DELETE FROM blocks WHERE who = ?1 OR whom = ?1').run(account)
        db.query('DELETE FROM dm_requests WHERE from_id = ?1 OR to_id = ?1').run(account)
        db.query('DELETE FROM game_achievements WHERE account = ?').run(account)
        db.query('DELETE FROM devices WHERE account = ?').run(account)
        db.query('DELETE FROM people WHERE account = ?').run(account)
        pruneUnusedFiles(candidates, removed)
      })()
      for (const item of removed) if (/^[0-9a-f]{32}$/.test(item.id)) void blob.remove('home', item, join(filesDir, item.id))
      home.presence.forceOffline(account, 4001, true)
    },
  }
}
