/** Reading what was written: history, search, who visited, what each one has read. */

import type { Database } from 'bun:sqlite'
import { HISTORY_PAGE, type Message } from '../../../shared/protocol'
import type { EncryptedMessageEnvelope } from '../../../shared/e2ee'
import { foldWord, ftsMatch, SEARCH_PAGE, type SearchHas, type SearchSort } from '../../../shared/search'
import { tagsIn } from '../../../shared/mentions'
import type { MessagesPart, RawMessage } from './messages'
import type { DatabasePart } from './database'

/** What it uses of the parts before it. */
type Uses = Pick<DatabasePart, 'LEGACY_MODBOT_ID'>
  & Pick<MessagesPart, 'message' | 'read' | 'toMessages'>

export function historyPart(db: Database, { LEGACY_MODBOT_ID, message, read, toMessages }: Uses) {
  /** The message a send of this author already wrote, when the same send comes again. */
  const sentAs = (author: string, nonce: string): Message | null => {
    const found = db.query('SELECT id FROM messages WHERE author = ? AND nonce = ?').get(author, nonce) as { id: number } | null
    const said = found ? message(found.id) : null
    return said ? { ...said, nonce } : null
  }
  /** A page of a channel, oldest first, ending just before `before` (or at the latest message). */
  /** When someone else last wrote here: all a server's row needs to say there is something new. */
  /** When someone else last wrote, leaving out the texts this member may not read. */
  const writtenByOthers = (member: string, hidden: string[] = []): number =>
    (db.query(`SELECT at FROM messages WHERE author != ?${hidden.length ? ` AND channel NOT IN (${hidden.map(() => '?').join(', ')})` : ''} ORDER BY id DESC LIMIT 1`).get(member, ...hidden) as { at: number } | null)?.at ?? 0
  /** When someone other than this member last wrote in one channel: what makes a room new to them. */
  const writtenIn = (channelId: string, member: string): number =>
    (db.query('SELECT at FROM messages WHERE channel = ? AND author != ? ORDER BY id DESC LIMIT 1').get(channelId, member) as { at: number } | null)?.at ?? 0
  const NO_JOIN_LEAVE = `(m.kind IS NULL OR m.kind != 'event' OR (COALESCE(m.event, '') NOT LIKE '%"kind":"join"%' AND COALESCE(m.event, '') NOT LIKE '%"kind":"leave"%'))`
  const history = (channelId: string, before?: number): { messages: Message[]; more: boolean } => {
    const rows = db.query(`${read} WHERE m.channel = ? AND m.id < ? AND ${NO_JOIN_LEAVE} ORDER BY m.id DESC LIMIT ?`).all(channelId, before ?? Number.MAX_SAFE_INTEGER, HISTORY_PAGE + 1) as RawMessage[]
    const more = rows.length > HISTORY_PAGE
    return { messages: toMessages(rows.slice(0, HISTORY_PAGE).reverse()), more }
  }
  /** The page around a message: it and what came just before, then what came just after; null if it is not there. */
  const historyAround = (channelId: string, id: number): { messages: Message[]; more: boolean; newer: boolean } | null => {
    const half = Math.floor(HISTORY_PAGE / 2)
    const older = db.query(`${read} WHERE m.channel = ? AND m.id <= ? AND ${NO_JOIN_LEAVE} ORDER BY m.id DESC LIMIT ?`).all(channelId, id, half + 1) as RawMessage[]
    if (older[0]?.id !== id) return null
    const newer = db.query(`${read} WHERE m.channel = ? AND m.id > ? AND ${NO_JOIN_LEAVE} ORDER BY m.id ASC LIMIT ?`).all(channelId, id, half + 1) as RawMessage[]
    return { messages: toMessages([...older.slice(0, half).reverse(), ...newer.slice(0, half)]), more: older.length > half, newer: newer.length > half }
  }
  /** The page after a message, toward the present. */
  const historyAfter = (channelId: string, after: number): { messages: Message[]; newer: boolean } => {
    const rows = db.query(`${read} WHERE m.channel = ? AND m.id > ? AND ${NO_JOIN_LEAVE} ORDER BY m.id ASC LIMIT ?`).all(channelId, after, HISTORY_PAGE + 1) as RawMessage[]
    return { messages: toMessages(rows.slice(0, HISTORY_PAGE)), newer: rows.length > HISTORY_PAGE }
  }
  /** Threads belonging to any of these parent channels (so search also finds documents & replies sent in threads). */
  const threadsFor = (channelIds: readonly string[]): { id: string; parent: string; name: string }[] => {
    if (!channelIds.length) return []
    return db.query(
      `SELECT id, parent_channel AS parent, name FROM threads WHERE parent_channel IN (${channelIds.map(() => '?').join(', ')})`,
    ).all(...channelIds) as { id: string; parent: string; name: string }[]
  }
  /**
   * Whether a search reads the messages one after the other, rather than channel by channel. By channel, SQLite fetches
   * every message of theirs and sorts them before it gives the first; one after the other, it stops at a full page. A
   * message fetched by channel costs about five times one read in passing (measured on 400 000), so channels that hold
   * less than a fifth of what was written are still read by channel.
   */
  const readsInPassing = (channels: readonly string[]): boolean => {
    const fifth = Math.ceil(((db.query('SELECT MAX(id) AS id FROM messages').get() as { id: number | null }).id ?? 0) / 5)
    const held = db.query(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE channel IN (${channels.map(() => '?').join(', ')}) LIMIT ?)`).get(...channels, fifth) as { n: number }
    return held.n >= fifth
  }
  /**
   * Messages of these channels (and optional child threads) that match a search, newest or oldest first, paginated by
   * `before`. Unquoted words prefix-match text, attachment filenames, alt text, and embeds; quoted words match exact
   * whole words or phrases. Sound lines, wizzes, and E2EE messages are left out on the server.
   */
  const search = (
    channels: readonly string[],
    query: {
      words: readonly string[]
      exact?: readonly boolean[]
      authors?: readonly string[]
      mentions?: string
      pinned?: boolean
      has?: SearchHas
      since?: number
      until?: number
    },
    before?: number,
    sort: SearchSort = 'newest',
  ): { messages: Message[]; more: boolean } => {
    if (!channels.length || (query.authors && !query.authors.length)) return { messages: [], more: false }
    const asc = sort === 'oldest'
    const order = asc ? 'ASC' : 'DESC'
    const where: string[] = [asc ? 'm.id > ?' : 'm.id < ?', 'm.kind IS NULL', 'm.e2ee IS NULL']
    const args: (string | number)[] = [asc ? (before ?? 0) : (before ?? Number.MAX_SAFE_INTEGER)]
    const cursorArgIdx = 0
    if (query.words.length) {
      const expr = ftsMatch(query.words, query.exact)
      if (!expr) return { messages: [], more: false }
      where.push('m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)')
      args.push(expr)
    }
    if (query.authors) { where.push(`m.author IN (${query.authors.map(() => '?').join(', ')})`); args.push(...query.authors) }
    const mentionRaw = query.mentions?.trim() ?? ''
    const mentionNeedle = mentionRaw ? foldWord(mentionRaw) : ''
    if (mentionNeedle) {
      where.push(`instr(m.text, '@') > 0`)
      const mentionExpr = ftsMatch([mentionRaw], [true])
      if (mentionExpr) {
        where.push('m.id IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)')
        args.push(mentionExpr)
      }
    }
    if (query.pinned === true) where.push('m.id IN (SELECT message FROM room_pins)')
    if (query.pinned === false) where.push('m.id NOT IN (SELECT message FROM room_pins)')
    if (query.has === 'file') where.push("m.files IS NOT NULL AND m.files != '' AND m.files != '[]'")
    if (query.has === 'image') where.push(`m.files LIKE '%"type":"image/%'`)
    if (query.has === 'video') where.push(`m.files LIKE '%"type":"video/%'`)
    if (query.has === 'audio') where.push(`m.files LIKE '%"type":"audio/%'`)
    if (query.has === 'embed') where.push(`(m.embeds IS NOT NULL AND length(m.embeds) > 2)`)
    if (query.since !== undefined) { where.push('m.at >= ?'); args.push(query.since) }
    if (query.until !== undefined && Number.isFinite(query.until)) { where.push('m.at < ?'); args.push(query.until) }
    // Words, a name or pins already say which messages to fetch. The « + » keeps SQLite from going by channel: with words
    // it would look for every message that has them once per channel.
    const chosen = query.words.length > 0 || !!mentionNeedle || query.pinned === true
    const inPassing = channels.length > 1 && (chosen || readsInPassing(channels))
    // After the others, since a list is long to compare, except the links: looking for them reads the whole text.
    where.push(`${inPassing ? '+' : ''}m.channel IN (${channels.map(() => '?').join(', ')})`)
    args.push(...channels)
    if (query.has === 'link') where.push(`(instr(m.text, 'http://') > 0 OR instr(m.text, 'https://') > 0 OR m.text LIKE '%www.%')`)
    try {
      if (!mentionNeedle) {
        const rows = db.query(`${read} WHERE ${where.join(' AND ')} ORDER BY m.id ${order} LIMIT ?`).all(...args, SEARCH_PAGE + 1) as RawMessage[]
        return { messages: toMessages(rows.slice(0, SEARCH_PAGE)), more: rows.length > SEARCH_PAGE }
      }
      const matched: RawMessage[] = []
      let cursor = asc ? (before ?? 0) : (before ?? Number.MAX_SAFE_INTEGER)
      const batchSize = (SEARCH_PAGE + 1) * 4
      while (matched.length < SEARCH_PAGE + 1) {
        const batchArgs = [...args]
        batchArgs[cursorArgIdx] = cursor
        const rows = db.query(`${read} WHERE ${where.join(' AND ')} ORDER BY m.id ${order} LIMIT ?`).all(...batchArgs, batchSize) as RawMessage[]
        if (!rows.length) break
        for (const row of rows) {
          if (tagsIn(row.text, [mentionRaw]).some((tag) => foldWord(tag.name) === mentionNeedle)) {
            matched.push(row)
            if (matched.length >= SEARCH_PAGE + 1) break
          }
        }
        if (rows.length < batchSize) break
        cursor = rows[rows.length - 1]!.id
      }
      return { messages: toMessages(matched.slice(0, SEARCH_PAGE)), more: matched.length > SEARCH_PAGE }
    } catch {
      // Words the index cannot read (only signs): nothing found.
      return { messages: [], more: false }
    }
  }
  /** The last message of a channel (0 for none). */
  const latestIn = (channelId: string): number =>
    (db.query('SELECT MAX(id) AS id FROM messages WHERE channel = ?').get(channelId) as { id: number | null } | null)?.id ?? 0
  /** The last message of a channel written at or before `at` (0 for none). */
  const latestAtOrBefore = (channelId: string, at: number): number =>
    (db.query('SELECT MAX(id) AS id FROM messages WHERE channel = ? AND at <= ?').get(channelId, at) as { id: number | null } | null)?.id ?? 0
  /** Record that a member has joined/opened a room; returns true on first visit for that room. */
  const recordRoomVisitor = (roomId: string, memberId: string, at = Date.now()): boolean => {
    if (!roomId || !memberId || memberId === LEGACY_MODBOT_ID) return false
    const res = db.query('INSERT OR IGNORE INTO room_visitors (room, member, at) VALUES (?, ?, ?)').run(roomId, memberId, at)
    return res.changes > 0
  }
  const roomVisitorIds = (roomId: string): string[] =>
    (db.query('SELECT member FROM room_visitors WHERE room = ?').all(roomId) as { member: string }[]).map((r) => r.member)
  const allRoomVisitors = (): Map<string, string[]> => {
    const out = new Map<string, string[]>()
    for (const row of db.query('SELECT room, member FROM room_visitors').all() as { room: string; member: string }[]) {
      const list = out.get(row.room)
      if (list) list.push(row.member)
      else out.set(row.room, [row.member])
    }
    return out
  }
  /** Where a member stopped reading a channel, or null if they never had it on screen. */
  const readUpTo = (member: string, channelId: string): number | null =>
    (db.query('SELECT up_to FROM channel_reads WHERE member = ? AND channel = ?').get(member, channelId) as { up_to: number } | null)?.up_to ?? null
  /** The mark moved forward (or rewound when `rewind` is true): what it is now. */
  const setReadUpTo = (member: string, channelId: string, upTo: number, rewind = false): number => {
    if (rewind) {
      db.query('INSERT INTO channel_reads (member, channel, up_to) VALUES (?, ?, ?) ON CONFLICT (member, channel) DO UPDATE SET up_to = excluded.up_to').run(member, channelId, upTo)
    } else {
      db.query('INSERT INTO channel_reads (member, channel, up_to) VALUES (?, ?, ?) ON CONFLICT (member, channel) DO UPDATE SET up_to = MAX(up_to, excluded.up_to)').run(member, channelId, upTo)
    }
    return readUpTo(member, channelId) ?? upTo
  }
  /**
   * What others wrote in a channel after a message (sound lines left out), the latest `most` of them, with whom a reply
   * answers and whether it tells them.
   */
  const writtenAfter = (channelId: string, member: string, after: number, most = 1000): { author: string; at: number; text: string; replyTo: string | null; quiet: number | null; broadcast: 'everyone' | 'here' | null }[] =>
    db.query("SELECT m.author, m.at, m.text, r.author AS replyTo, m.quiet, m.broadcast FROM messages m LEFT JOIN messages r ON r.id = m.reply WHERE m.channel = ? AND m.id > ? AND m.author != ? AND (m.kind IS NULL OR m.kind NOT IN ('sound', 'muzzle', 'event')) ORDER BY m.id DESC LIMIT ?").all(channelId, after, member, most) as { author: string; at: number; text: string; replyTo: string | null; quiet: number | null; broadcast: 'everyone' | 'here' | null }[]
  /** New words (or new E2EE envelope) for a message, marked as edited now; the old content is not kept. */
  const edit = (id: number, text: string, e2ee?: EncryptedMessageEnvelope | null): Message | null => {
    if (e2ee) {
      db.query("UPDATE messages SET text = '', search_meta = '', e2ee = ?, edited = ? WHERE id = ?").run(JSON.stringify(e2ee), Date.now(), id)
    } else {
      db.query('UPDATE messages SET text = ?, edited = ? WHERE id = ?').run(text, Date.now(), id)
    }
    return message(id)
  }
  /** A message taken back, with what was put under it. Pictures stay on disk: another message may show the same one. */
  /** What someone wrote in a channel since then, newest first: what « ban and wipe » takes away. */
  const saidSince = (channel: string, author: string, since: number): number[] =>
    (db.query("SELECT id FROM messages WHERE channel = ? AND author = ? AND at >= ? AND (kind IS NULL OR kind != 'event') ORDER BY id DESC").all(channel, author, since) as { id: number }[]).map((one) => one.id)
  /** The ids of a channel's last `count` messages, newest first: what `/delete N` takes away. Its events stay. */
  const lastSaid = (channel: string, count: number): number[] =>
    (db.query("SELECT id FROM messages WHERE channel = ? AND (kind IS NULL OR kind != 'event') ORDER BY id DESC LIMIT ?").all(channel, Math.max(0, Math.floor(count))) as { id: number }[]).map((one) => one.id)
  /** Newest messages authored by a member across all channels and threads (for live shadowban eviction). */
  const messagesByAuthor = (author: string, limit = 500): { id: number; channel: string }[] =>
    db.query("SELECT id, channel FROM messages WHERE author = ? AND (kind IS NULL OR kind != 'event') ORDER BY id DESC LIMIT ?").all(author, Math.max(1, Math.min(2000, limit))) as { id: number; channel: string }[]
  const seen = (id: string): number => {
    const row = db.query('SELECT seen, joined FROM members WHERE id = ?').get(id) as { seen: number | null; joined: number } | null
    return row ? row.seen ?? row.joined ?? 0 : 0
  }
  const setSeen = (id: string, at = Date.now()): void => { db.query('UPDATE members SET seen = ? WHERE id = ?').run(at, id) }
  return {
    sentAs, writtenByOthers, writtenIn, history, historyAround, historyAfter, threadsFor, search, latestIn, latestAtOrBefore,
    recordRoomVisitor, roomVisitorIds, allRoomVisitors, readUpTo, setReadUpTo, writtenAfter, edit, saidSince,
    lastSaid, messagesByAuthor, seen, setSeen,
  }
}
