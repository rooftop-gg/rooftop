/** The place's SQLite file: opened, its tables made and brought up to date once, and its key/value settings. */

import { mkdirSync } from 'node:fs'
import { Database } from 'bun:sqlite'
import { join } from 'node:path'
import { loadOrCreateWebhookKey } from '../webhooks'
import { initE2eeTables } from '../../crypto/e2ee-store'
import { DEFAULT_MOD_PERMS, GUEST_TARGET, PERM, ROOM_MOD_OVERRIDE_ALLOW, SYSTEM_ROLE_IDS, SYSTEM_ROLES_SEED } from '../../../shared/roles'
import { buildSearchMeta } from '../../../shared/search'
import type { FileRef, WebhookEmbed } from '../../../shared/protocol'

export function databasePart(dir: string) {
  mkdirSync(dir, { recursive: true })
  const db = new Database(join(dir, 'rooftop.db'), { create: true })
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -16000; PRAGMA mmap_size = 67108864;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, name TEXT NOT NULL, admin INTEGER NOT NULL DEFAULT 0, joined INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, position INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL, author TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS messages_by_channel ON messages (channel, id);
    CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, type TEXT NOT NULL, size INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, author TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reactions (message INTEGER NOT NULL, member TEXT NOT NULL, emoji TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (message, member, emoji));
    CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, member TEXT NOT NULL, key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL, added INTEGER NOT NULL, used INTEGER, created_sid TEXT);
    CREATE INDEX IF NOT EXISTS passkeys_by_member ON passkeys (member);
    CREATE TABLE IF NOT EXISTS devices (key TEXT PRIMARY KEY, member TEXT NOT NULL, added INTEGER NOT NULL, local INTEGER NOT NULL DEFAULT 0, created_sid TEXT);
  `)
  // A database made before pictures existed gains its columns here.
  const has = (table: string, column: string): boolean => (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((item) => item.name === column)
  if (!has('devices', 'local')) db.exec('ALTER TABLE devices ADD COLUMN local INTEGER NOT NULL DEFAULT 0')
  if (!has('devices', 'created_sid')) db.exec('ALTER TABLE devices ADD COLUMN created_sid TEXT')
  if (!has('members', 'email_sid')) db.exec('ALTER TABLE members ADD COLUMN email_sid TEXT')
  if (!has('messages', 'files')) db.exec('ALTER TABLE messages ADD COLUMN files TEXT')
  if (!has('messages', 'reply')) db.exec('ALTER TABLE messages ADD COLUMN reply INTEGER')
  // What a line is when it is not words: a wizz, written in the room's text.
  if (!has('messages', 'kind')) db.exec('ALTER TABLE messages ADD COLUMN kind TEXT')
  // Which sound a sound line is: one of Rooftop's ({ box }) or someone's own ({ file, name }).
  if (!has('messages', 'sound')) db.exec('ALTER TABLE messages ADD COLUMN sound TEXT')
  // Structured room system event payload ({ kind, target, actor?, reason?, to? }).
  if (!has('messages', 'event')) db.exec('ALTER TABLE messages ADD COLUMN event TEXT')
  // When its author last changed its words: null for a message never edited.
  if (!has('messages', 'edited')) db.exec('ALTER TABLE messages ADD COLUMN edited INTEGER')
  // The sender's own name for a send: the same send come again is the message already written.
  if (!has('messages', 'nonce')) db.exec('ALTER TABLE messages ADD COLUMN nonce TEXT')
  // A reply that does not tell the one it answers (« @ prévenir » turned off): 1, else null.
  if (!has('messages', 'quiet')) db.exec('ALTER TABLE messages ADD COLUMN quiet INTEGER')
  // Silent message (@silent): suppresses notifications and mention pings.
  if (!has('messages', 'silent')) db.exec('ALTER TABLE messages ADD COLUMN silent INTEGER')
  // Forwarded message source provenance metadata (JSON ForwardRef).
  if (!has('messages', 'forwarded')) db.exec('ALTER TABLE messages ADD COLUMN forwarded TEXT')
  // Frozen character/style snapshot at send time so switching profiles never rewrites RP history.
  if (!has('messages', 'persona')) db.exec('ALTER TABLE messages ADD COLUMN persona TEXT')
  // Incoming webhook sender display name, accent color, avatar file id, and structured embed cards.
  if (!has('messages', 'hook_name')) db.exec('ALTER TABLE messages ADD COLUMN hook_name TEXT')
  if (!has('messages', 'hook_color')) db.exec('ALTER TABLE messages ADD COLUMN hook_color TEXT')
  if (!has('messages', 'hook_avatar')) db.exec('ALTER TABLE messages ADD COLUMN hook_avatar TEXT')
  if (!has('messages', 'embeds')) db.exec('ALTER TABLE messages ADD COLUMN embeds TEXT')
  if (!has('messages', 'poll_json')) db.exec('ALTER TABLE messages ADD COLUMN poll_json TEXT')
  if (!has('messages', 'e2ee')) db.exec('ALTER TABLE messages ADD COLUMN e2ee TEXT')
  // Frozen broadcast authorization at send time ('everyone' | 'here' | null): keeps unread mention
  // counts immutable across role changes and prevents retroactive phantom badges on legacy messages.
  if (!has('messages', 'broadcast')) db.exec('ALTER TABLE messages ADD COLUMN broadcast TEXT')
  // Derived searchable tokens for non-E2EE attachments (filenames, alt text) and embeds (never populated for E2EE).
  if (!has('messages', 'search_meta')) db.exec("ALTER TABLE messages ADD COLUMN search_meta TEXT NOT NULL DEFAULT ''")
  if (!has('passkeys', 'created_sid')) db.exec('ALTER TABLE passkeys ADD COLUMN created_sid TEXT')
  initE2eeTables(db, false)
  const webhookKey = loadOrCreateWebhookKey(join(dir, 'rooftop.db'))
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      room TEXT,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#5B6CFA',
      avatar TEXT,
      token_hash TEXT NOT NULL,
      token_hint TEXT NOT NULL,
      github_secret_enc TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      message_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS webhooks_by_channel ON webhooks (channel, created_at);
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      parent_channel TEXT NOT NULL,
      parent_message_id INTEGER NOT NULL UNIQUE,
      name TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      message_count INTEGER NOT NULL DEFAULT 0,
      last_message_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS threads_by_parent_channel ON threads (parent_channel);
  `)
  // Whether a thread's name was chosen by who opened it: not chosen, it is made of the words of the message above it.
  if (!has('threads', 'named')) db.exec('ALTER TABLE threads ADD COLUMN named INTEGER NOT NULL DEFAULT 0')
  if (!has('webhooks', 'room')) db.exec('ALTER TABLE webhooks ADD COLUMN room TEXT')
  if (!has('webhooks', 'avatar')) db.exec('ALTER TABLE webhooks ADD COLUMN avatar TEXT')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS messages_by_nonce ON messages (author, nonce) WHERE nonce IS NOT NULL')
  if (!has('members', 'avatar')) db.exec('ALTER TABLE members ADD COLUMN avatar TEXT')
  if (!has('members', 'mod')) db.exec('ALTER TABLE members ADD COLUMN mod INTEGER NOT NULL DEFAULT 0')
  if (!has('members', 'banned')) db.exec('ALTER TABLE members ADD COLUMN banned INTEGER NOT NULL DEFAULT 0')
  if (!has('members', 'email')) db.exec('ALTER TABLE members ADD COLUMN email TEXT')
  if (!has('members', 'account')) db.exec('ALTER TABLE members ADD COLUMN account TEXT')
  if (!has('members', 'left')) db.exec('ALTER TABLE members ADD COLUMN "left" INTEGER NOT NULL DEFAULT 0')
  // Named by whoever leads the server: kept, whatever the member or their account says after.
  if (!has('members', 'named')) db.exec('ALTER TABLE members ADD COLUMN named INTEGER NOT NULL DEFAULT 0')
  if (!has('members', 'mood')) db.exec('ALTER TABLE members ADD COLUMN mood TEXT')
  // When someone was last here: a guest away for a week needs the link again.
  if (!has('members', 'seen')) db.exec('ALTER TABLE members ADD COLUMN seen INTEGER')
  if (!has('members', 'persona_avatar')) db.exec('ALTER TABLE members ADD COLUMN persona_avatar TEXT')
  if (!has('members', 'color')) db.exec('ALTER TABLE members ADD COLUMN color TEXT')
  if (!has('members', 'bg')) db.exec('ALTER TABLE members ADD COLUMN bg TEXT')
  if (!has('members', 'bio')) db.exec('ALTER TABLE members ADD COLUMN bio TEXT')
  if (!has('members', 'handle')) db.exec('ALTER TABLE members ADD COLUMN handle TEXT')
  // Explicit place-specific self-rename: preserved across reconnects and handle changes until cleared.
  // Backfill pre-existing rows whose name already diverged from their verified handle so upgrades never clobber local nicknames
  // (rejoining with a matching home display name or handle clears `local_name` automatically).
  if (!has('members', 'local_name')) {
    db.exec('ALTER TABLE members ADD COLUMN local_name INTEGER NOT NULL DEFAULT 0')
    db.exec("UPDATE members SET local_name = 1 WHERE account IS NOT NULL AND handle IS NOT NULL AND handle <> '' AND lower(name) <> lower(handle)")
  }
  if (!has('members', 'handle_exp')) db.exec('ALTER TABLE members ADD COLUMN handle_exp REAL')
  if (!has('channels', 'ephemeral')) db.exec('ALTER TABLE channels ADD COLUMN ephemeral INTEGER NOT NULL DEFAULT 0')
  // Legacy staff-only / hidden flags are gone; who comes in is `access` (below), a key with `invite_code` + `room_keys`.
  for (const gone of ['staff_only', 'hidden']) if (has('channels', gone)) db.exec(`ALTER TABLE channels DROP COLUMN ${gone}`)
  // Migrate ancient `room_keys(channel, member)` table if present into `room_keys(room, member, at)`.
  if (has('room_keys', 'channel') && !has('room_keys', 'room')) {
    const legacyKeys = db.query('SELECT channel, member FROM room_keys').all() as { channel: string; member: string }[]
    db.exec('DROP TABLE room_keys')
    db.exec('CREATE TABLE room_keys (room TEXT NOT NULL, member TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (room, member))')
    for (const row of legacyKeys) {
      db.query('INSERT OR IGNORE INTO room_keys (room, member, at) VALUES (?, ?, ?)').run(row.channel, row.member, Date.now())
    }
  }
  if (!has('channels', 'tags')) db.exec("ALTER TABLE channels ADD COLUMN tags TEXT NOT NULL DEFAULT ''")
  // The moderated room (IRC's +m and +v) is gone: who had its voice is forgotten, its column no longer read.
  db.exec('DROP TABLE IF EXISTS room_voices')
  // Where each member stopped reading each text channel, for all their devices.
  db.exec('CREATE TABLE IF NOT EXISTS channel_reads (member TEXT NOT NULL, channel TEXT NOT NULL, up_to INTEGER NOT NULL, PRIMARY KEY (member, channel))')
  // The words of every non-E2EE message (text + attachment filenames/alt + embed text), for search: case and accents
  // aside. Kept in step by SQLite triggers, and a message taken back leaves nothing of its words in it (secure-delete).
  const ftsV2 = (db.query("SELECT value FROM settings WHERE key = 'messages_fts_v2'").get() as { value: string } | null)?.value === '1'
  const searchExists = !!(db.query("SELECT 1 FROM sqlite_master WHERE name = 'messages_fts'").get())
  if (!ftsV2 || !searchExists) {
    db.transaction(() => {
      // Backfill searchable metadata for pre-existing non-E2EE messages that carry files or embeds.
      const rows = db.query("SELECT id, files, embeds FROM messages WHERE e2ee IS NULL AND (files IS NOT NULL OR embeds IS NOT NULL)").all() as {
        id: number
        files: string | null
        embeds: string | null
      }[]
      if (rows.length) {
        const updateMeta = db.query('UPDATE messages SET search_meta = ? WHERE id = ?')
        for (const row of rows) {
          let files: FileRef[] | null = null
          let embeds: WebhookEmbed[] | null = null
          if (row.files) { try { files = JSON.parse(row.files) as FileRef[] } catch { /* ignore */ } }
          if (row.embeds) { try { embeds = JSON.parse(row.embeds) as WebhookEmbed[] } catch { /* ignore */ } }
          const meta = buildSearchMeta(files, embeds)
          if (meta) updateMeta.run(meta, row.id)
        }
      }
      // Always guarantee E2EE rows have zero searchable metadata.
      db.exec("UPDATE messages SET search_meta = '' WHERE e2ee IS NOT NULL AND search_meta != ''")
      db.exec(`
        DROP TRIGGER IF EXISTS messages_fts_in;
        DROP TRIGGER IF EXISTS messages_fts_out;
        DROP TRIGGER IF EXISTS messages_fts_edit;
        DROP TABLE IF EXISTS messages_fts;
        CREATE VIRTUAL TABLE messages_fts USING fts5(text, search_meta, content='messages', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
        CREATE TRIGGER messages_fts_in AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts (rowid, text, search_meta) VALUES (new.id, new.text, new.search_meta);
        END;
        CREATE TRIGGER messages_fts_out AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts (messages_fts, rowid, text, search_meta) VALUES ('delete', old.id, old.text, old.search_meta);
        END;
        CREATE TRIGGER messages_fts_edit AFTER UPDATE OF text, search_meta ON messages BEGIN
          INSERT INTO messages_fts (messages_fts, rowid, text, search_meta) VALUES ('delete', old.id, old.text, old.search_meta);
          INSERT INTO messages_fts (rowid, text, search_meta) VALUES (new.id, new.text, new.search_meta);
        END;
        INSERT INTO messages_fts (messages_fts, rank) VALUES ('secure-delete', 1);
        INSERT INTO messages_fts (messages_fts) VALUES ('rebuild');
      `)
      db.query("INSERT INTO settings (key, value) VALUES ('messages_fts_v2', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run()
    })()
  }
  db.exec('CREATE TABLE IF NOT EXISTS room_mods (channel TEXT NOT NULL, member TEXT NOT NULL, PRIMARY KEY (channel, member))')
  db.exec('CREATE TABLE IF NOT EXISTS room_bans (channel TEXT NOT NULL, member TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, member))')
  // A room's pinned messages (up to PINS_MAX), the latest pinned first. A message taken back is unpinned with it.
  const pinsMade = !(db.query("SELECT 1 FROM sqlite_master WHERE name = 'room_pins'").get())
  db.exec(`
    CREATE TABLE IF NOT EXISTS room_pins (channel TEXT NOT NULL, message INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (channel, message));
    CREATE TRIGGER IF NOT EXISTS room_pins_out AFTER DELETE ON messages BEGIN DELETE FROM room_pins WHERE message = old.id; END;
  `)
  // Who banned: a ban is lifted by the owner, or by whoever put it (question 6). Older bans say nobody: the owner's.
  if (!has('room_bans', 'by')) db.exec('ALTER TABLE room_bans ADD COLUMN by TEXT')
  if (!has('members', 'banned_by')) db.exec('ALTER TABLE members ADD COLUMN banned_by TEXT')
  if (!has('members', 'ban_note')) db.exec('ALTER TABLE members ADD COLUMN ban_note TEXT')
  // A room's moderation log: every action of its owner, its mods and ModBot, kept MOD_LOG_DAYS days.
  db.exec('CREATE TABLE IF NOT EXISTS mod_log (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, at INTEGER NOT NULL, actor TEXT NOT NULL, actor_name TEXT NOT NULL, target TEXT, target_name TEXT, action TEXT NOT NULL, detail TEXT, reason TEXT)')
  db.exec('CREATE INDEX IF NOT EXISTS mod_log_by_room ON mod_log (room, id DESC)')
  // Someone paused in a room by its owner or a mod: they read, but neither write nor talk there until `until` (ms).
  // What people report in a room, for its owner and mods ('' for the place's own): open until one of them acts.
  db.exec('CREATE TABLE IF NOT EXISTS room_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, at INTEGER NOT NULL, why TEXT NOT NULL, by TEXT NOT NULL, target TEXT NOT NULL, target_name TEXT NOT NULL, message INTEGER, text TEXT NOT NULL, state TEXT NOT NULL DEFAULT \'open\', done_by TEXT)')
  db.exec('CREATE INDEX IF NOT EXISTS room_reports_open ON room_reports (room, state)')
  db.exec('CREATE TABLE IF NOT EXISTS pauses (room TEXT NOT NULL, member TEXT NOT NULL, until INTEGER NOT NULL, reason TEXT NOT NULL, by TEXT, PRIMARY KEY (room, member))')
  // ModBot kept its own log and timeouts: they are the room's moderation log and its pauses now, ModBot as their actor.
  const table = (name: string): boolean => !!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  const LEGACY_MODBOT_ID = 'bot:mod'
  if (table('bot_logs')) {
    db.transaction(() => {
      db.query(`INSERT INTO mod_log (room, at, actor, actor_name, target_name, action, reason)
        SELECT channel, at, CASE WHEN actor = ? THEN ? ELSE '' END, actor, NULLIF(target, ''), action, NULLIF(reason, '') FROM bot_logs ORDER BY id`).run('ModBot', LEGACY_MODBOT_ID)
      db.exec('DROP TABLE bot_logs')
    })()
  }
  if (table('bot_timeouts')) {
    db.transaction(() => {
      db.query('INSERT OR IGNORE INTO pauses (room, member, until, reason, by) SELECT channel, member, until, reason, ? FROM bot_timeouts').run(LEGACY_MODBOT_ID)
      db.exec('DROP TABLE bot_timeouts')
    })()
  }
  // Who made a room, in the place everyone shares: they lead it.
  if (!has('channels', 'owner')) db.exec('ALTER TABLE channels ADD COLUMN owner TEXT')
  if (!has('channels', 'topic')) db.exec("ALTER TABLE channels ADD COLUMN topic TEXT NOT NULL DEFAULT ''")
  if (!has('channels', 'readonly')) db.exec('ALTER TABLE channels ADD COLUMN readonly INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'no_invite')) db.exec('ALTER TABLE channels ADD COLUMN no_invite INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'invite_code')) db.exec("ALTER TABLE channels ADD COLUMN invite_code TEXT NOT NULL DEFAULT ''")
  db.exec('CREATE TABLE IF NOT EXISTS room_keys (room TEXT NOT NULL, member TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (room, member))')
  db.exec('CREATE INDEX IF NOT EXISTS room_keys_by_member ON room_keys (member)')
  if (!has('channels', 'mute_on_join')) db.exec('ALTER TABLE channels ADD COLUMN mute_on_join INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'mic_locked')) db.exec('ALTER TABLE channels ADD COLUMN mic_locked INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'mod_kick_only')) db.exec('ALTER TABLE channels ADD COLUMN mod_kick_only INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'user_limit')) db.exec('ALTER TABLE channels ADD COLUMN user_limit INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'bitrate')) db.exec('ALTER TABLE channels ADD COLUMN bitrate INTEGER NOT NULL DEFAULT 64000')
  if (!has('channels', 'region')) db.exec("ALTER TABLE channels ADD COLUMN region TEXT NOT NULL DEFAULT ''")
  if (!has('channels', 'slow')) db.exec('ALTER TABLE channels ADD COLUMN slow INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'tag')) db.exec("ALTER TABLE channels ADD COLUMN tag TEXT NOT NULL DEFAULT ''")
  if (!has('channels', 'pinned_msg')) db.exec('ALTER TABLE channels ADD COLUMN pinned_msg INTEGER')
  // The one pin a room had before there could be more becomes its first.
  if (pinsMade) db.exec('INSERT OR IGNORE INTO room_pins (channel, message, at) SELECT id, pinned_msg, 0 FROM channels WHERE pinned_msg IS NOT NULL')
  if (!has('channels', 'image')) db.exec('ALTER TABLE channels ADD COLUMN image TEXT')
  // A voice room's own text, by id: set once, never looked up by name.
  if (!has('channels', 'text_id')) db.exec('ALTER TABLE channels ADD COLUMN text_id TEXT')
  db.exec('CREATE INDEX IF NOT EXISTS channels_by_text ON channels (text_id)')
  if (!has('channels', 'bg')) db.exec('ALTER TABLE channels ADD COLUMN bg TEXT')
  if (!has('channels', 'banner')) db.exec('ALTER TABLE channels ADD COLUMN banner TEXT')
  if (!has('channels', 'style_policy')) db.exec("ALTER TABLE channels ADD COLUMN style_policy TEXT NOT NULL DEFAULT 'full'")
  db.exec('CREATE TABLE IF NOT EXISTS categories (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0)')
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      color TEXT NOT NULL,
      badge TEXT NOT NULL DEFAULT '',
      icon TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL,
      hoist INTEGER NOT NULL DEFAULT 0,
      perms_mask INTEGER NOT NULL DEFAULT 0,
      is_default INTEGER NOT NULL DEFAULT 0,
      is_system INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS member_roles (
      member_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      PRIMARY KEY (member_id, role_id)
    );
    CREATE TABLE IF NOT EXISTS channel_overrides (
      channel_id TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      allow_mask INTEGER NOT NULL DEFAULT 0,
      deny_mask INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (channel_id, target_kind, target_id)
    );
    CREATE INDEX IF NOT EXISTS member_roles_by_role ON member_roles (role_id);
    CREATE INDEX IF NOT EXISTS channel_overrides_by_channel ON channel_overrides (channel_id);
    CREATE TABLE IF NOT EXISTS deleted_messages (
      channel TEXT NOT NULL,
      message INTEGER NOT NULL,
      at INTEGER NOT NULL,
      parent_channel TEXT,
      PRIMARY KEY (channel, message)
    );
    CREATE INDEX IF NOT EXISTS deleted_messages_at ON deleted_messages (at);
  `)
  if (!has('deleted_messages', 'parent_channel')) db.exec('ALTER TABLE deleted_messages ADD COLUMN parent_channel TEXT')
  // A place made before the roles (people in it already) gets the Moderator it had, never « Gérer les salons » on top.
  const olderPlace = !!db.query('SELECT 1 FROM members LIMIT 1').get()
  for (const one of SYSTEM_ROLES_SEED) {
    const seed = one.id === SYSTEM_ROLE_IDS.MOD && olderPlace ? { ...one, perms: DEFAULT_MOD_PERMS } : one
    db.query('INSERT OR IGNORE INTO roles (id, name, color, badge, icon, position, hoist, perms_mask, is_default, is_system) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      seed.id, seed.name, seed.color, seed.badge ?? '', seed.icon ?? '', seed.position, seed.hoist ? 1 : 0, seed.perms, seed.isDefault ? 1 : 0, seed.isSystem ? 1 : 0,
    )
  }
  // Moderators manage the channels on places made since 19 Dec. 2026 (`SYSTEM_ROLES_SEED`); nothing says whether an
  // older Moderator role was ever changed, so an older place keeps its own.
  const migratedRoles = (db.query("SELECT value FROM settings WHERE key = 'roles_migrated_v1'").get() as { value: string } | null)?.value
  if (migratedRoles !== '1') {
    db.transaction(() => {
      db.query(`INSERT OR IGNORE INTO member_roles (member_id, role_id) SELECT id, 'owner' FROM members WHERE admin = 1 AND "left" = 0 AND id != ?`).run(LEGACY_MODBOT_ID)
      // On account-backed servers, skip stale unlinked guest rows that accidentally hold mod=1.
      const hasAccounts = !!db.query('SELECT 1 FROM members WHERE account IS NOT NULL LIMIT 1').get()
      if (hasAccounts) {
        db.query(`INSERT OR IGNORE INTO member_roles (member_id, role_id) SELECT id, 'mod' FROM members WHERE mod = 1 AND account IS NOT NULL AND "left" = 0 AND id != ?`).run(LEGACY_MODBOT_ID)
      } else {
        db.query(`INSERT OR IGNORE INTO member_roles (member_id, role_id) SELECT id, 'mod' FROM members WHERE mod = 1 AND "left" = 0 AND id != ?`).run(LEGACY_MODBOT_ID)
      }
      db.query(`INSERT OR IGNORE INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) SELECT channel, 'member', member, ?, 0 FROM room_mods`).run(ROOM_MOD_OVERRIDE_ALLOW)
      db.query("INSERT INTO settings (key, value) VALUES ('roles_migrated_v1', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run()
    })()
  }
  // Split TIMEOUT (bit 13) from TIMEOUT_BAN (bit 11): backfill bit 13 on existing roles and channel overrides
  // (both allow_mask and deny_mask) that already carry bit 11 so upgrades preserve every existing rule cleanly.
  const timeoutSplitDone = (db.query("SELECT value FROM settings WHERE key = 'perms_split_timeout_v1'").get() as { value: string } | null)?.value === '1'
  if (!timeoutSplitDone) {
    const banBit = PERM.TIMEOUT_BAN
    const timeoutBit = PERM.TIMEOUT
    db.transaction(() => {
      db.exec(`UPDATE roles SET perms_mask = perms_mask | ${timeoutBit} WHERE (perms_mask & ${banBit}) != 0`)
      db.exec(`UPDATE channel_overrides SET allow_mask = allow_mask | ${timeoutBit} WHERE (allow_mask & ${banBit}) != 0`)
      db.exec(`UPDATE channel_overrides SET deny_mask = deny_mask | ${timeoutBit} WHERE (deny_mask & ${banBit}) != 0`)
      db.query("INSERT INTO settings (key, value) VALUES ('perms_split_timeout_v1', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run()
    })()
  }
  // Persistent anti-nuke freezes: if a compromised non-owner mod/admin trips destructive rate limits,
  // their destructive moderation actions stay frozen across server restarts until the Owner clears them.
  db.exec('CREATE TABLE IF NOT EXISTS anti_nuke_freezes (member TEXT PRIMARY KEY, until INTEGER NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)')
  // M1 (20 Dec. 2026): who comes in is a field of the room. A key stays a key; the members' « Voir » unticked becomes
  // « Rôles choisis » and leaves their line (the mode says it now); guests turned away become their own line's « Voir ».
  // The columns before « Accès » stay written (`mirrorAccess`), so the previous version, put back, opens nothing.
  if (!has('channels', 'no_guests')) db.exec('ALTER TABLE channels ADD COLUMN no_guests INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'closed')) db.exec('ALTER TABLE channels ADD COLUMN closed INTEGER NOT NULL DEFAULT 0')
  if (!has('channels', 'access')) {
    const view = PERM.VIEW_CHANNEL
    db.transaction(() => {
      db.exec("ALTER TABLE channels ADD COLUMN access TEXT NOT NULL DEFAULT 'all'")
      db.exec("UPDATE channels SET access = 'key' WHERE closed = 1")
      db.exec(`UPDATE channels SET access = 'roles' WHERE access = 'all' AND id IN (SELECT channel_id FROM channel_overrides WHERE target_kind = 'role' AND target_id = 'member' AND (deny_mask & ${view}) != 0)`)
      db.exec(`INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) SELECT id, 'role', '${GUEST_TARGET}', 0, ${view} FROM channels WHERE no_guests = 1 ON CONFLICT (channel_id, target_kind, target_id) DO UPDATE SET allow_mask = allow_mask & ~${view}, deny_mask = deny_mask | ${view}`)
    })()
  }
  // Back from the previous version (it only writes `closed` and `no_guests`): what it closed stays closed, every time
  // the place opens; nothing is ever opened here.
  {
    const view = PERM.VIEW_CHANNEL
    db.exec("UPDATE channels SET access = 'key' WHERE closed = 1 AND access != 'key'")
    db.exec(`INSERT INTO channel_overrides (channel_id, target_kind, target_id, allow_mask, deny_mask) SELECT id, 'role', '${GUEST_TARGET}', 0, ${view} FROM channels WHERE no_guests = 1 AND access != 'roles' AND NOT EXISTS (SELECT 1 FROM channel_overrides o WHERE o.channel_id = channels.id AND o.target_kind = 'role' AND o.target_id = '${GUEST_TARGET}' AND (o.deny_mask & ${view}) != 0) ON CONFLICT (channel_id, target_kind, target_id) DO UPDATE SET allow_mask = allow_mask & ~${view}, deny_mask = deny_mask | ${view}`)
  }
  // One-time unread baseline cutoff for pre-existing places upgrading to post-join unreads:
  // pre-upgrade messages stay read in never-opened channels while fresh places anchor at member.joined.
  let readsPostJoinAt = 0
  const savedReadsCutoff = (db.query("SELECT value FROM settings WHERE key = 'reads_post_join_v1'").get() as { value: string } | null)?.value
  if (savedReadsCutoff !== undefined) {
    readsPostJoinAt = Number(savedReadsCutoff) || 0
  } else {
    const maxPreMsg = (db.query('SELECT COALESCE(MAX(at), 0) AS at FROM messages').get() as { at: number } | null)?.at ?? 0
    readsPostJoinAt = maxPreMsg > 0 ? Math.max(maxPreMsg, Date.now()) : 0
    db.query("INSERT INTO settings (key, value) VALUES ('reads_post_join_v1', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(readsPostJoinAt))
  }
  if (!has('channels', 'category_id')) db.exec('ALTER TABLE channels ADD COLUMN category_id TEXT')
  if (!has('channels', 'encrypted')) db.exec('ALTER TABLE channels ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0')
  if (!has('files', 'name')) db.exec('ALTER TABLE files ADD COLUMN name TEXT')
  if (!has('files', 'poster')) db.exec('ALTER TABLE files ADD COLUMN poster TEXT')
  if (!has('files', 'encrypted')) db.exec('ALTER TABLE files ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS members_by_account ON members (account) WHERE account IS NOT NULL')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS members_by_email ON members (email) WHERE email IS NOT NULL')
  // Which members have joined/visited each room (used on shared hubs to scope @mentions to room participants).
  const visitorsMade = !(db.query("SELECT 1 FROM sqlite_master WHERE name = 'room_visitors'").get())
  db.exec('CREATE TABLE IF NOT EXISTS room_visitors (room TEXT NOT NULL, member TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (room, member))')
  db.exec('CREATE INDEX IF NOT EXISTS room_visitors_by_member ON room_visitors (member)')
  db.exec(`
    CREATE TABLE IF NOT EXISTS custom_emojis (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      file_id TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL,
      location_kind TEXT NOT NULL DEFAULT 'voice',
      channel_id TEXT,
      location TEXT NOT NULL DEFAULT '',
      recurrence_json TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled',
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      invited_members_json TEXT NOT NULL DEFAULT '[]',
      invited_roles_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE INDEX IF NOT EXISTS events_by_start ON events (start_at);
    CREATE TABLE IF NOT EXISTS event_rsvps (
      event_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      status TEXT NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (event_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS event_calendar_tokens (
      member_id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      token_raw TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS event_reminders_sent (
      event_id TEXT NOT NULL,
      occurrence_start INTEGER NOT NULL,
      phase TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      PRIMARY KEY (event_id, occurrence_start, phase)
    );
  `)
  if (visitorsMade) {
    const seedAt = Date.now()
    db.exec(`INSERT OR IGNORE INTO room_visitors (room, member, at) SELECT id, owner, ${seedAt} FROM channels WHERE owner IS NOT NULL AND owner != ''`)
    db.exec(`INSERT OR IGNORE INTO room_visitors (room, member, at) SELECT channel, member, ${seedAt} FROM room_mods`)
    const allCh = db.query('SELECT id, name, kind, owner FROM channels').all() as { id: string; name: string; kind: string; owner: string | null }[]
    const voicesByName = new Map<string, { id: string; owner: string | null }[]>()
    for (const c of allCh) {
      if (c.kind !== 'voice') continue
      const k = c.name.trim().toLowerCase()
      const list = voicesByName.get(k) ?? []
      list.push({ id: c.id, owner: c.owner })
      voicesByName.set(k, list)
    }
    for (const c of allCh) {
      if (c.kind !== 'text') continue
      const matches = voicesByName.get(c.name.trim().toLowerCase()) ?? []
      const targetId = (matches.find((v) => v.owner === c.owner) ?? matches[0])?.id ?? c.id
      db.query('INSERT OR IGNORE INTO room_visitors (room, member, at) SELECT ?, author, ? FROM (SELECT DISTINCT author FROM messages WHERE channel = ? AND author != ?)').run(targetId, seedAt, c.id, LEGACY_MODBOT_ID)
      db.query('INSERT OR IGNORE INTO room_visitors (room, member, at) SELECT ?, member, ? FROM channel_reads WHERE channel = ?').run(targetId, seedAt, c.id)
    }
  }

  // Remove legacy voice join/leave system lines (no longer emitted; keep kick/ban/move/pin).
  db.exec(`DELETE FROM messages WHERE kind = 'event' AND (event LIKE '%"kind":"join"%' OR event LIKE '%"kind":"leave"%')`)
  // Remove pre-existing empty threads (0 replies) so startup leaves zero orphan pills.
  db.exec('DELETE FROM threads WHERE message_count = 0 AND NOT EXISTS (SELECT 1 FROM messages WHERE channel = threads.id)')
  // Idempotent migration: retire legacy unlinked anonymous guest rows (`account IS NULL`, `email IS NULL`,
  // `admin = 0`) as `left = 1` without deleting them so past messages keep their author name.
  // Legacy unlinked owners (`admin = 1`) are preserved so self-hosters never lose server ownership.
  db.transaction(() => {
    db.query(
      `DELETE FROM member_roles WHERE role_id != 'owner' AND member_id IN (
        SELECT id FROM members WHERE "left" = 0 AND account IS NULL AND email IS NULL AND admin = 0 AND id != ?
      )`,
    ).run(LEGACY_MODBOT_ID)
    db.query(
      'UPDATE members SET "left" = 1, mod = 0 WHERE "left" = 0 AND account IS NULL AND email IS NULL AND admin = 0 AND id != ?',
    ).run(LEGACY_MODBOT_ID)
  })()

  // Purge orphaned channel_reads left behind by deleted channels/threads or forgotten members,
  // and reclaim freed SQLite pages + WAL once large batches are removed.
  const prunedReads = db
    .query(
      `DELETE FROM channel_reads
       WHERE (channel NOT IN (SELECT id FROM channels) AND channel NOT IN (SELECT id FROM threads))
          OR member NOT IN (SELECT id FROM members)`,
    )
    .run().changes
  if (prunedReads >= 500) {
    try {
      db.exec('VACUUM')
    } catch {
      // Non-fatal if another transaction holds a read snapshot during startup.
    }
  }
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } catch {
    // Non-fatal if another connection holds a WAL read mark during startup.
  }

  const settingRevs = new Map<string, number>()
  const settingRev = (key: string): number => settingRevs.get(key) ?? 0
  const setting = (key: string): string | null =>
    (db.query('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | null)?.value ?? null
  const setSetting = (key: string, value: string): void => {
    db.query('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value)
    settingRevs.set(key, (settingRevs.get(key) ?? 0) + 1)
  }
  return { db, webhookKey, LEGACY_MODBOT_ID, readsPostJoinAt, settingRev, setting, setSetting }
}

export type DatabasePart = ReturnType<typeof databasePart>
