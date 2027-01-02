import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import { initE2eeTables } from '../crypto/e2ee-store'

/** The file home keeps everything in, brought up to date when it is opened. */
export const openSchema = (folder: string) => {
  const db = new Database(join(folder, 'home.db'), { create: true })
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS people (account TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL, avatar TEXT, seen INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS people_by_name ON people (name_key);
    CREATE TABLE IF NOT EXISTS links (one TEXT NOT NULL, other TEXT NOT NULL, asked_by TEXT, at INTEGER NOT NULL, PRIMARY KEY (one, other));
    CREATE INDEX IF NOT EXISTS links_by_other ON links (other);
    CREATE TABLE IF NOT EXISTS blocks (who TEXT NOT NULL, whom TEXT NOT NULL, PRIMARY KEY (who, whom));
    CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, one TEXT NOT NULL, other TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, files TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS notes_by_pair ON notes (one, other, id);
    CREATE TABLE IF NOT EXISTS reads (who TEXT NOT NULL, other TEXT NOT NULL, up_to INTEGER NOT NULL, PRIMARY KEY (who, other));
    CREATE TABLE IF NOT EXISTS devices (token TEXT PRIMARY KEY, account TEXT NOT NULL, platform TEXT NOT NULL, key TEXT NOT NULL, lang TEXT NOT NULL, text INTEGER NOT NULL, sandbox INTEGER NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS devices_by_account ON devices (account);
    CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, type TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, author TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reactions (note INTEGER NOT NULL, who TEXT NOT NULL, emoji TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (note, who, emoji));
  `)
  // What a note is when it is not words: 'wizz', a wizz written in the conversation as MSN wrote it.
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'kind'").get()) db.exec('ALTER TABLE notes ADD COLUMN kind TEXT')
  // Optional iOS PushKit VoIP token for full-screen native CallKit incoming rings on 1:1 and group DM calls.
  if (!db.query("SELECT 1 FROM pragma_table_info('devices') WHERE name = 'voip_token'").get()) db.exec('ALTER TABLE devices ADD COLUMN voip_token TEXT')
  // A sound of the soundbox sent in a conversation: which one ({ box } or { file, name }); of kind 'heard' when it was
  // played to the conversation's call.
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'sound'").get()) db.exec('ALTER TABLE notes ADD COLUMN sound TEXT')
  // Optional parent note id when replying to a specific message in this conversation.
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'reply'").get()) db.exec('ALTER TABLE notes ADD COLUMN reply INTEGER')
  // When its author last changed its words: null for a note never edited.
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'edited'").get()) db.exec('ALTER TABLE notes ADD COLUMN edited INTEGER')
  // The sender's own name for a send: the same send come again is the note already written.
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'nonce'").get()) db.exec('ALTER TABLE notes ADD COLUMN nonce TEXT')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS notes_by_nonce ON notes (author, nonce) WHERE nonce IS NOT NULL')
  // Frozen character/style snapshot at send time so switching profiles never rewrites RP history.
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'persona'").get()) db.exec('ALTER TABLE notes ADD COLUMN persona TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'silent'").get()) db.exec('ALTER TABLE notes ADD COLUMN silent INTEGER')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'forwarded'").get()) db.exec('ALTER TABLE notes ADD COLUMN forwarded TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'file_meta'").get()) db.exec('ALTER TABLE notes ADD COLUMN file_meta TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'pinned'").get()) db.exec('ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'pinned_by'").get()) db.exec('ALTER TABLE notes ADD COLUMN pinned_by TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'pinned_at'").get()) db.exec('ALTER TABLE notes ADD COLUMN pinned_at INTEGER')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'call_duration'").get()) db.exec('ALTER TABLE notes ADD COLUMN call_duration INTEGER')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'call_missed'").get()) db.exec('ALTER TABLE notes ADD COLUMN call_missed INTEGER')
  if (!db.query("SELECT 1 FROM pragma_table_info('notes') WHERE name = 'e2ee'").get()) db.exec('ALTER TABLE notes ADD COLUMN e2ee TEXT')
  // Non-image attachments carry their original filename and byte size.
  if (!db.query("SELECT 1 FROM pragma_table_info('files') WHERE name = 'name'").get()) db.exec('ALTER TABLE files ADD COLUMN name TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('files') WHERE name = 'size'").get()) db.exec('ALTER TABLE files ADD COLUMN size INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('files') WHERE name = 'poster'").get()) db.exec('ALTER TABLE files ADD COLUMN poster TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('files') WHERE name = 'encrypted'").get()) db.exec('ALTER TABLE files ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0')
  initE2eeTables(db, true)
  // Short MSN-style personal status message, persisted manual presence, mood emoji/expiry, and synced active profile presentation kept on the account.
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'mood'").get()) db.exec('ALTER TABLE people ADD COLUMN mood TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'mood_emoji'").get()) db.exec('ALTER TABLE people ADD COLUMN mood_emoji TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'mood_until'").get()) db.exec('ALTER TABLE people ADD COLUMN mood_until INTEGER')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'status'").get()) db.exec('ALTER TABLE people ADD COLUMN status TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'profile_banner'").get()) db.exec('ALTER TABLE people ADD COLUMN profile_banner TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'color'").get()) db.exec('ALTER TABLE people ADD COLUMN color TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'bg'").get()) db.exec('ALTER TABLE people ADD COLUMN bg TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'bio'").get()) db.exec('ALTER TABLE people ADD COLUMN bio TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'display_name'").get()) db.exec('ALTER TABLE people ADD COLUMN display_name TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'handle_exp'").get()) db.exec('ALTER TABLE people ADD COLUMN handle_exp REAL')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'active_profile'").get()) db.exec('ALTER TABLE people ADD COLUMN active_profile TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'onboarded_at'").get()) db.exec('ALTER TABLE people ADD COLUMN onboarded_at INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'dm_privacy'").get()) db.exec("ALTER TABLE people ADD COLUMN dm_privacy TEXT NOT NULL DEFAULT 'private_servers'")
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'created_at'").get()) db.exec('ALTER TABLE people ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'friend_privacy'").get()) db.exec("ALTER TABLE people ADD COLUMN friend_privacy TEXT NOT NULL DEFAULT 'everyone'")
  if (!db.query("SELECT 1 FROM pragma_table_info('people') WHERE name = 'space_order'").get()) db.exec('ALTER TABLE people ADD COLUMN space_order TEXT')
  // Groups: a conversation of several, its notes kept under its id twice (one = other = 'g:…').
  db.exec(`
    CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS group_members (grp TEXT NOT NULL, account TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (grp, account));
    CREATE INDEX IF NOT EXISTS group_members_by_account ON group_members (account);
    CREATE TABLE IF NOT EXISTS sounds (account TEXT NOT NULL, file TEXT NOT NULL, name TEXT NOT NULL, emoji TEXT, at INTEGER NOT NULL, PRIMARY KEY (account, file));
    CREATE TABLE IF NOT EXISTS activity_days (account TEXT NOT NULL, day TEXT NOT NULL, PRIMARY KEY (account, day));
    CREATE INDEX IF NOT EXISTS activity_days_by_day ON activity_days (day);
    CREATE TABLE IF NOT EXISTS agent_drafts (who TEXT NOT NULL, other TEXT NOT NULL, text TEXT NOT NULL, reply INTEGER, at INTEGER NOT NULL, PRIMARY KEY (who, other));
    CREATE TABLE IF NOT EXISTS room_prefs (account TEXT NOT NULL, room TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, notify TEXT NOT NULL DEFAULT 'all', at INTEGER NOT NULL, PRIMARY KEY (account, room));
    CREATE TABLE IF NOT EXISTS dm_prefs (me TEXT NOT NULL, with_id TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, muted INTEGER NOT NULL DEFAULT 0, muted_until INTEGER, at INTEGER NOT NULL, PRIMARY KEY (me, with_id));
    CREATE TABLE IF NOT EXISTS space_folders (account TEXT PRIMARY KEY, folders TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS dm_e2ee_optin (conv_key TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, updated_by TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS spaces (account TEXT NOT NULL, slug TEXT NOT NULL, kind TEXT NOT NULL, talked INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL, PRIMARY KEY (account, slug));
    CREATE INDEX IF NOT EXISTS spaces_by_slug ON spaces (slug);
    CREATE TABLE IF NOT EXISTS hub_left (account TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS desktop_clients (account TEXT PRIMARY KEY, name TEXT NOT NULL, engine TEXT NOT NULL, os TEXT NOT NULL, version TEXT NOT NULL, prev_engine TEXT, first_rust_at INTEGER, notified_key TEXT, seen_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS profiles (account TEXT NOT NULL, id TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, avatar TEXT, mood TEXT, bio TEXT, color TEXT NOT NULL, bg TEXT, prefix TEXT, style TEXT, updated INTEGER NOT NULL, PRIMARY KEY (account, id));
    CREATE TABLE IF NOT EXISTS server_profiles (account TEXT NOT NULL, base TEXT NOT NULL, profile_id TEXT NOT NULL, PRIMARY KEY (account, base));
    CREATE TABLE IF NOT EXISTS dm_requests (from_id TEXT NOT NULL, to_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', at INTEGER NOT NULL, PRIMARY KEY (from_id, to_id));
    CREATE INDEX IF NOT EXISTS dm_requests_by_to ON dm_requests (to_id, status);
    CREATE TABLE IF NOT EXISTS game_achievements (account TEXT NOT NULL, game_id TEXT NOT NULL, achievement_id TEXT NOT NULL, unlocked_at INTEGER NOT NULL, source TEXT NOT NULL DEFAULT 'sdk', PRIMARY KEY (account, game_id, achievement_id));
    CREATE INDEX IF NOT EXISTS game_achievements_by_game ON game_achievements (game_id, achievement_id);
    CREATE TABLE IF NOT EXISTS home_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `)
  const loadOrCreateHomeSalt = (): string => {
    const existing = db.query("SELECT value FROM home_meta WHERE key = 'file_id_salt'").get() as { value: string } | null
    if (existing?.value) return existing.value
    const generated = randomBytes(32).toString('hex')
    db.query("INSERT OR REPLACE INTO home_meta (key, value) VALUES ('file_id_salt', ?)").run(generated)
    return generated
  }
  const homeFileSalt = loadOrCreateHomeSalt()
  if (!db.query("SELECT 1 FROM pragma_table_info('groups') WHERE name = 'owner'").get()) db.exec('ALTER TABLE groups ADD COLUMN owner TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('groups') WHERE name = 'icon'").get()) db.exec('ALTER TABLE groups ADD COLUMN icon TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('groups') WHERE name = 'ephemeral'").get()) db.exec('ALTER TABLE groups ADD COLUMN ephemeral INTEGER NOT NULL DEFAULT 0')
  // A room cut for a while: until when (ms), and the mode it goes back to.
  if (!db.query("SELECT 1 FROM pragma_table_info('room_prefs') WHERE name = 'until'").get()) db.exec('ALTER TABLE room_prefs ADD COLUMN until INTEGER')
  if (!db.query("SELECT 1 FROM pragma_table_info('room_prefs') WHERE name = 'back'").get()) db.exec('ALTER TABLE room_prefs ADD COLUMN back TEXT')
  if (!db.query("SELECT 1 FROM pragma_table_info('spaces') WHERE name = 'unread'").get()) db.exec('ALTER TABLE spaces ADD COLUMN unread INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('spaces') WHERE name = 'mentions'").get()) db.exec('ALTER TABLE spaces ADD COLUMN mentions INTEGER NOT NULL DEFAULT 0')
  // Distinguish an explicit user choice from pre-1167 rows that wrote implicit 'all' on pin or timed-mute back.
  if (!db.query("SELECT 1 FROM pragma_table_info('room_prefs') WHERE name = 'notify_explicit'").get()) db.exec('ALTER TABLE room_prefs ADD COLUMN notify_explicit INTEGER NOT NULL DEFAULT 0')
  // Synced room following, hiding, and visit tracking.
  if (!db.query("SELECT 1 FROM pragma_table_info('room_prefs') WHERE name = 'followed'").get()) db.exec('ALTER TABLE room_prefs ADD COLUMN followed INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('room_prefs') WHERE name = 'hidden'").get()) db.exec('ALTER TABLE room_prefs ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('room_prefs') WHERE name = 'last_visited'").get()) db.exec('ALTER TABLE room_prefs ADD COLUMN last_visited INTEGER NOT NULL DEFAULT 0')
  if (!db.query("SELECT 1 FROM pragma_table_info('room_prefs') WHERE name = 'visits'").get()) db.exec('ALTER TABLE room_prefs ADD COLUMN visits INTEGER NOT NULL DEFAULT 0')
  // Ephemeral temporary conferences live only as long as their in-memory call: purge any orphans left by a restart.
  db.transaction(() => {
    db.query('DELETE FROM group_members WHERE grp IN (SELECT id FROM groups WHERE ephemeral = 1)').run()
    db.query('DELETE FROM reactions WHERE note IN (SELECT id FROM notes WHERE one IN (SELECT id FROM groups WHERE ephemeral = 1) AND other = one)').run()
    db.query('DELETE FROM notes WHERE one IN (SELECT id FROM groups WHERE ephemeral = 1) AND other = one').run()
    db.query('DELETE FROM reads WHERE other IN (SELECT id FROM groups WHERE ephemeral = 1)').run()
    db.query('DELETE FROM groups WHERE ephemeral = 1').run()
  })()
  // One-shot migration (v1 / Rooftop 1228): before 1228, changing @handle updated people.name without updating
  // profiles(id = 'default').name, and syncActiveToPeople forced people.display_name = NULL for the default profile.
  // Reconcile any stale default profile names to people.name once on upgrade so subsequent profile edits never
  // resurrect an old @handle as a visible displayName, while preserving post-1228 custom default displayNames.
  const schemaVersion = (db.query('PRAGMA user_version').get() as { user_version: number } | null)?.user_version ?? 0
  if (schemaVersion < 1) {
    db.transaction(() => {
      db.query(`
        UPDATE profiles
        SET name = (SELECT p.name FROM people p WHERE p.account = profiles.account)
        WHERE id = ?
          AND EXISTS (
            SELECT 1 FROM people p
            WHERE p.account = profiles.account AND p.name != profiles.name
          )
      `).run(DEFAULT_PROFILE_ID)
      db.exec('PRAGMA user_version = 1')
    })()
  }
  // One-shot migration (v2): switch default DM privacy from 'servers' to 'friends' because every
  // new account joins the official public Rooftop hub automatically, so 'servers' exposed everyone
  // to cold DM requests from any newcomer. Preserves explicit 'everyone' settings and allows users
  // to opt back into 'servers' afterwards.
  if (schemaVersion < 2) {
    db.transaction(() => {
      db.query("UPDATE people SET dm_privacy = 'friends' WHERE dm_privacy = 'servers'").run()
      db.exec('PRAGMA user_version = 2')
    })()
  }
  // Keep the last note at the time of removal. Later ignored requests must not enter this snapshot.
  if (schemaVersion < 3) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS dm_history (one TEXT NOT NULL, other TEXT NOT NULL, last_id INTEGER NOT NULL, PRIMARY KEY (one, other));
        CREATE INDEX IF NOT EXISTS dm_history_by_other ON dm_history (other);
        INSERT OR IGNORE INTO dm_history (one, other, last_id)
        SELECT one, other, last_id FROM (SELECT one, other, MAX(id) AS last_id FROM notes WHERE one <> other GROUP BY one, other) n
        WHERE NOT EXISTS (SELECT 1 FROM links l WHERE l.one=n.one AND l.other=n.other AND l.asked_by IS NULL)
          AND NOT EXISTS (SELECT 1 FROM dm_requests r WHERE (r.from_id=n.one AND r.to_id=n.other) OR (r.from_id=n.other AND r.to_id=n.one))
          AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.who=n.one AND b.whom=n.other) OR (b.who=n.other AND b.whom=n.one));
        PRAGMA user_version = 3;
      `)
    })()
  }
  // One-shot migration (v4): upgrade legacy 'friends' default to 'private_servers' so members of
  // shared private servers can exchange silent 1-message DM requests by default, while keeping the
  // open public Rooftop Hub OFF by default (and preserving explicit 'servers' / 'everyone' choices).
  if (schemaVersion < 4) {
    db.transaction(() => {
      db.query("UPDATE people SET dm_privacy = 'private_servers' WHERE dm_privacy = 'friends'").run()
      db.exec('PRAGMA user_version = 4')
    })()
  }
  return { db, homeFileSalt }
}
