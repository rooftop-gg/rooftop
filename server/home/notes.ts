import type { ServerWebSocket } from 'bun'
import { isValidEncryptedEnvelope, type EncryptedMessageEnvelope } from '../../shared/e2ee'
import { isGroupId, type LastNotePreview, type LastPreviewKind, type Note } from '../../shared/home'
import { cleanMessagePersona, type MessagePersona } from '../../shared/profiles'
import {
  cleanFileMeta, cleanMessageText, gifIn, HISTORY_PAGE, isEmoji, isImageType, MESSAGE_MAX, pictureName, REACTIONS_MAX, replyImageId, replySnippet, type FileAttachmentMeta,
  type Reaction, type ReplyRef,
} from '../../shared/protocol'
import { STARTERS, type Played } from '../../shared/soundbox'
import { pair } from './keys'
import type { Home, HomeSession } from './types'

/** The messages kept: read, edited, taken back, answered with a reaction, pinned. */
export const openNotes = (home: Home) => {
  const { db, tell, tellAll } = home
  const { onTelemetry } = home.given

  /** Cap embedded E2EE preview envelopes in `welcome` so large payloads never bloat initial sync. */
  const E2EE_PREVIEW_ENVELOPE_MAX_BYTES = 4096

  /** Where a conversation's notes are kept: the two accounts in order, or the group's id twice. */
  const keyOf = (me: string, other: string): [string, string] => (isGroupId(other) ? [other, other] : pair(me, other))
  /** Collect hidden authors among recent incoming notes so unread, lastSummary, and markUnread share one visibility filter. */
  const hiddenIncomingAuthors = (who: string, one: string, two: string, afterId: number): string[] => {
    const authors = db.query(
      "SELECT DISTINCT author FROM notes WHERE one = ? AND other = ? AND author != ? AND id > ? AND (kind IS NULL OR kind NOT IN ('heard', 'system', 'pin'))",
    ).all(one, two, who, afterId) as { author: string }[]
    return authors.map((r) => r.author).filter((a) => home.rights.isHidden(a, who))
  }
  const unread = (who: string, other: string): number => {
    const [one, two] = keyOf(who, other)
    const seen = (db.query('SELECT up_to FROM reads WHERE who = ? AND other = ?').get(who, other) as { up_to: number } | null)?.up_to ?? 0
    const hidden = hiddenIncomingAuthors(who, one, two, seen)
    // A sound played to a call, a discreet group system line, or a hidden/shadowbanned author never waits to be read.
    if (hidden.length === 0) {
      return (db.query("SELECT COUNT(*) AS n FROM notes WHERE one = ? AND other = ? AND author != ? AND id > ? AND (kind IS NULL OR kind NOT IN ('heard', 'system', 'pin'))").get(one, two, who, seen) as { n: number }).n
    }
    return (db.query("SELECT COUNT(*) AS n FROM notes WHERE one = ? AND other = ? AND author != ? AND id > ? AND (kind IS NULL OR kind NOT IN ('heard', 'system', 'pin')) AND author NOT IN (SELECT value FROM json_each(?))").get(one, two, who, seen, JSON.stringify(hidden)) as { n: number }).n
  }
  /**
   * Timestamp (ms) and lightweight preview of the newest note `who` can see in a DM or group conversation
   * (zero/omitted when none), synced across every device. Read from its end in one indexed query; notes by
   * someone hidden from `who` are stepped over so shadowbans/blocks never leak through time or preview.
   * For E2EE notes, `text` stays empty and small wire `e2ee` envelopes (<= 4 KB) are embedded for local decryption.
   */
  const lastSummary = (who: string, other: string): { lastAt: number; lastPreview?: LastNotePreview } => {
    const [one, two] = keyOf(who, other)
    const hidden: string[] = []
    for (;;) {
      const last = db.query("SELECT id, author, text, files, at, kind, sound, persona, call_duration, call_missed, e2ee FROM notes WHERE one = ? AND other = ? AND (kind IS NULL OR kind != 'heard') AND author NOT IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1").get(one, two, JSON.stringify(hidden)) as {
        id: number; author: string; text: string; files: string | null; at: number; kind: string | null;
        sound: string | null; persona: string | null; call_duration: number | null; call_missed: number | null; e2ee: string | null
      } | null
      if (!last) return { lastAt: 0 }
      if (home.rights.isHidden(last.author, who)) {
        hidden.push(last.author)
        continue
      }
      let fromName = last.author === 'deleted' ? '' : (home.people.shownName(last.author) || '')
      if (last.e2ee) {
        let e2ee: EncryptedMessageEnvelope | undefined
        if (last.e2ee.length <= E2EE_PREVIEW_ENVELOPE_MAX_BYTES) {
          try {
            const parsed = JSON.parse(last.e2ee) as unknown
            if (isValidEncryptedEnvelope(parsed)) e2ee = parsed
          } catch { /* ignore */ }
        }
        return {
          lastAt: last.at,
          lastPreview: {
            id: last.id,
            from: last.author,
            ...(fromName ? { fromName } : {}),
            text: '',
            at: last.at,
            kind: 'e2ee',
            ...(e2ee ? { e2ee } : {}),
          },
        }
      }
      if (last.persona) {
        try {
          const p = cleanMessagePersona(JSON.parse(last.persona))
          if (p?.name?.trim()) fromName = p.name.trim()
        } catch { /* ignore */ }
      }
      const singleLine = (s: string): string => s.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140)
      let kind: LastPreviewKind = 'text'
      let text = ''
      let fileCount: number | undefined
      let callDurationSec: number | undefined
      if (last.kind === 'wizz') {
        kind = 'wizz'
      } else if (last.kind === 'sound') {
        kind = 'sound'
        if (last.sound) {
          try {
            const played = JSON.parse(last.sound) as Played
            text = 'box' in played ? (STARTERS.find((s) => s.id === played.box)?.en ?? '') : (played.name ?? '')
          } catch { /* ignore */ }
        }
      } else if (last.kind === 'call') {
        kind = last.call_missed ? 'call_missed' : 'call'
        if (typeof last.call_duration === 'number') callDurationSec = last.call_duration
      } else if (last.kind === 'pin') {
        kind = 'pin'
      } else if (last.kind === 'system') {
        kind = 'system'
        text = singleLine(last.text)
      } else if (gifIn(last.text)) {
        kind = 'gif'
      } else {
        text = singleLine(last.text)
        if (!text && last.files) {
          try {
            const ids = JSON.parse(last.files) as string[]
            if (Array.isArray(ids) && ids.length > 0) {
              fileCount = ids.length
              const first = home.files.fileRow(ids[0]!)
              const mime = first?.type ?? ''
              if (mime.startsWith('image/')) kind = 'image'
              else if (mime.startsWith('video/')) kind = 'video'
              else if (mime.startsWith('audio/')) kind = 'audio'
              else kind = 'file'
            }
          } catch { /* ignore */ }
        }
      }
      return {
        lastAt: last.at,
        lastPreview: {
          id: last.id,
          from: last.author,
          ...(fromName ? { fromName } : {}),
          text,
          at: last.at,
          kind,
          ...(fileCount && fileCount > 1 ? { fileCount } : {}),
          ...(callDurationSec !== undefined ? { callDurationSec } : {}),
        },
      }
    }
  }
  const lastAt = (who: string, other: string): number => lastSummary(who, other).lastAt
  /** The emoji under each of these messages, in the order they were first put there. */
  const reactionsOf = (ids: number[]): Map<number, Reaction[]> => {
    const out = new Map<number, Reaction[]>()
    if (!ids.length) return out
    const rows = db.query(`SELECT note, emoji, who FROM reactions WHERE note IN (${ids.map(() => '?').join(',')}) ORDER BY at, rowid`).all(...ids) as { note: number; emoji: string; who: string }[]
    for (const one of rows) {
      const under = out.get(one.note) ?? []
      const same = under.find((item) => item.emoji === one.emoji)
      if (same) same.by.push(one.who)
      else under.push({ emoji: one.emoji, by: [one.who] })
      out.set(one.note, under)
    }
    return out
  }
  const repliesOf = (one: string, two: string, ids: number[]): Map<number, ReplyRef> => {
    const out = new Map<number, ReplyRef>()
    const wanted = [...new Set(ids.filter((id) => id > 0))]
    if (!wanted.length) return out
    const rows = db.query(`SELECT n.id, n.author, COALESCE(p.name, CASE WHEN n.author = 'deleted' THEN 'Compte supprimé' ELSE '' END) AS name, n.text, n.files, n.file_meta, n.e2ee FROM notes n LEFT JOIN people p ON p.account = n.author WHERE n.one = ? AND n.other = ? AND n.id IN (${wanted.map(() => '?').join(',')})`).all(one, two, ...wanted) as { id: number; author: string; name: string; text: string; files: string | null; file_meta: string | null; e2ee: string | null }[]
    for (const parent of rows) {
      if (parent.e2ee) {
        out.set(parent.id, {
          id: parent.id,
          author: parent.author,
          name: parent.name,
          text: '🔒',
        })
        continue
      }
      let fmeta: Record<string, FileAttachmentMeta> = {}
      if (parent.file_meta) { try { fmeta = cleanFileMeta(JSON.parse(parent.file_meta)) } catch { /* ignore */ } }
      const files = parent.files ? (JSON.parse(parent.files) as string[]).flatMap((id) => {
        const file = home.files.fileRow(id)
        if (!file) return []
        const m = fmeta[id]
        return m?.spoiler ? [{ ...file, spoiler: true }] : [file]
      }) : []
      const image = replyImageId(files)
      out.set(parent.id, {
        id: parent.id,
        author: parent.author,
        name: parent.name,
        text: replySnippet(parent.text, files),
        ...(image ? { image } : {}),
      })
    }
    return out
  }
  const NOTE_COLS = 'id, author, text, files, at, kind, sound, reply, edited, persona, file_meta, pinned, call_duration, call_missed, e2ee'
  const noteOf = (raw: { id: number; author: string; text: string; files: string | null; at: number; kind?: string | null; sound?: string | null; reply?: number | null; edited?: number | null; persona?: string | null; file_meta?: string | null; pinned?: number | null; call_duration?: number | null; call_missed?: number | null; e2ee?: string | null }, reactions?: Reaction[], reply?: ReplyRef): Note => {
    let fmeta: Record<string, FileAttachmentMeta> = {}
    if (raw.file_meta) { try { fmeta = cleanFileMeta(JSON.parse(raw.file_meta)) } catch { /* ignore */ } }
    const files = raw.files ? (JSON.parse(raw.files) as string[]).flatMap((id) => {
      const file = home.files.fileRow(id)
      if (!file) return []
      const m = fmeta[id]
      if (!m) return [file]
      return [{ ...file, ...(m.spoiler ? { spoiler: true } : {}), ...(m.alt ? { alt: m.alt } : {}), ...(m.name && isImageType(file.type) ? { name: pictureName(m.name, file.type) } : {}) }]
    }) : []
    const played = (raw.kind === 'sound' || raw.kind === 'heard') && raw.sound ? JSON.parse(raw.sound) as Played : null
    let persona: MessagePersona | undefined
    if (raw.persona) { try { persona = cleanMessagePersona(JSON.parse(raw.persona)) } catch { /* ignore */ } }
    let e2ee: EncryptedMessageEnvelope | undefined
    if (raw.e2ee) {
      try {
        const parsed = JSON.parse(raw.e2ee) as unknown
        if (isValidEncryptedEnvelope(parsed)) e2ee = parsed
      } catch { /* ignore */ }
    }
    return {
      id: raw.id, from: raw.author, text: raw.text, at: raw.at, ...(files.length ? { files } : {}), ...(reactions?.length ? { reactions } : {}),
      ...(raw.kind === 'wizz' ? { wizz: true as const } : {}), ...(played ? (raw.kind === 'heard' ? { heard: played } : { sound: played }) : {}), ...(raw.kind === 'call' ? { call: true as const } : {}), ...(raw.kind === 'system' ? { system: true as const } : {}), ...(raw.kind === 'pin' ? { system: true as const, pin: true as const } : {}),
      ...(typeof raw.call_duration === 'number' ? { callDurationSec: raw.call_duration } : {}),
      ...(raw.call_missed ? { callMissed: true as const } : {}),
      ...(reply ? { reply } : {}), ...(raw.edited ? { edited: raw.edited } : {}), ...(persona ? { persona } : {}),
      ...(raw.pinned ? { pinned: true } : {}),
      ...(e2ee ? { e2ee } : {}),
    }
  }
  const hydrateNotes = (one: string, two: string, rows: Parameters<typeof noteOf>[0][]): Note[] => {
    const under = reactionsOf(rows.map((raw) => raw.id))
    const refs = repliesOf(one, two, rows.map((raw) => raw.reply ?? 0))
    return rows.map((raw) => {
      const ref = raw.reply ? (refs.get(raw.reply) ?? { id: raw.reply, author: '', name: '', text: '', gone: true as const }) : undefined
      return noteOf(raw, under.get(raw.id), ref)
    })
  }
  const page = (me: string, other: string, before: number): { notes: Note[]; more: boolean } => {
    const [one, two] = keyOf(me, other)
    const rows = db.query(`SELECT ${NOTE_COLS} FROM notes WHERE one = ? AND other = ? AND id < ? ORDER BY id DESC LIMIT ?`).all(one, two, before, HISTORY_PAGE + 1) as Parameters<typeof noteOf>[0][]
    const kept = rows.slice(0, HISTORY_PAGE).filter((raw) => !home.rights.isHidden(raw.author, me)).reverse()
    return {
      notes: hydrateNotes(one, two, kept),
      more: rows.length > HISTORY_PAGE,
    }
  }
  const pageAfter = (me: string, other: string, after: number, limit = Number.MAX_SAFE_INTEGER): { notes: Note[]; newer: boolean } => {
    const [one, two] = keyOf(me, other)
    const rows = db.query(`SELECT ${NOTE_COLS} FROM notes WHERE one = ? AND other = ? AND id > ? AND id <= ? ORDER BY id ASC LIMIT ?`).all(one, two, after, limit, HISTORY_PAGE + 1) as Parameters<typeof noteOf>[0][]
    const kept = rows.slice(0, HISTORY_PAGE).filter((raw) => !home.rights.isHidden(raw.author, me))
    return {
      notes: hydrateNotes(one, two, kept),
      newer: rows.length > HISTORY_PAGE,
    }
  }
  /** The page centered on a DM/group note: half before (including target) and half after; null if gone or hidden. */
  const pageAround = (me: string, other: string, id: number, limit = Number.MAX_SAFE_INTEGER): { notes: Note[]; more: boolean; newer: boolean } | null => {
    const [one, two] = keyOf(me, other)
    if (id > limit) return null
    const half = Math.floor(HISTORY_PAGE / 2)
    const older = db.query(`SELECT ${NOTE_COLS} FROM notes WHERE one = ? AND other = ? AND id <= ? ORDER BY id DESC LIMIT ?`).all(one, two, id, half + 1) as Parameters<typeof noteOf>[0][]
    if (older[0]?.id !== id || home.rights.isHidden(older[0].author, me)) return null
    const newer = db.query(`SELECT ${NOTE_COLS} FROM notes WHERE one = ? AND other = ? AND id > ? AND id <= ? ORDER BY id ASC LIMIT ?`).all(one, two, id, limit, half + 1) as Parameters<typeof noteOf>[0][]
    const keptOlder = older.slice(0, half).filter((raw) => !home.rights.isHidden(raw.author, me)).reverse()
    const keptNewer = newer.slice(0, half).filter((raw) => !home.rights.isHidden(raw.author, me))
    return {
      notes: hydrateNotes(one, two, [...keptOlder, ...keptNewer]),
      more: older.length > half,
      newer: newer.length > half,
    }
  }
  const markRead = (me: string, other: string, upTo?: number, force?: boolean, by?: HomeSession, markUnread = false): void => {
    const prevUnread = markUnread ? 0 : unread(me, other)
    const [one, two] = keyOf(me, other)
    const last = (db.query('SELECT MAX(id) AS id FROM notes WHERE one = ? AND other = ?').get(one, two) as { id: number | null }).id ?? 0
    let target = last
    if (markUnread) {
      const prev = (db.query('SELECT up_to FROM reads WHERE who = ? AND other = ?').get(me, other) as { up_to: number } | null)?.up_to ?? 0
      const hidden: string[] = []
      let lastIncoming = 0
      for (;;) {
        const row = db.query("SELECT id, author FROM notes WHERE one = ? AND other = ? AND author != ? AND (kind IS NULL OR kind NOT IN ('heard', 'system', 'pin')) AND author NOT IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1").get(one, two, me, JSON.stringify(hidden)) as { id: number; author: string } | null
        if (!row) break
        if (home.rights.isHidden(row.author, me)) {
          hidden.push(row.author)
          continue
        }
        lastIncoming = row.id
        break
      }
      if (lastIncoming <= 0) {
        tellAll(me, { t: 'read', with: other, unread: unread(me, other), upTo: prev })
        return
      }
      // Never advance the cursor forward (e.g. a stale mark-unread must not reduce 5 unread down to 1).
      target = Math.min(prev, lastIncoming - 1)
    } else if (typeof upTo === 'number' && Number.isFinite(upTo) && upTo >= 0) {
      const requested = Math.min(last, Math.max(0, Math.floor(upTo)))
      if (force !== false) {
        target = requested
      } else {
        const prev = (db.query('SELECT up_to FROM reads WHERE who = ? AND other = ?').get(me, other) as { up_to: number } | null)?.up_to ?? 0
        target = Math.max(prev, requested)
      }
    }
    db.query('INSERT INTO reads (who, other, up_to) VALUES (?, ?, ?) ON CONFLICT (who, other) DO UPDATE SET up_to = excluded.up_to').run(me, other, target)
    const left = unread(me, other)
    if (!left && by?.looking && home.push.isPhone(by)) home.push.dropHeld(me, (key) => key === `dm:${other}`)
    if (!markUnread && !left && prevUnread > 0) home.push.clearOnPhones(me, [`dm:${other}`])
    tellAll(me, { t: 'read', with: other, unread: left, upTo: target })
  }
  /** Still `bad`, which the apps already installed know how to say; the newer ones take the message off the screen. */
  const goneNote = (ws: ServerWebSocket<HomeSession>, other: string, id: number): void => tell(ws, { t: 'error', code: 'bad', ...(Number.isInteger(id) ? { gone: { with: other, id } } : {}) })
  /** An emoji under a message of a conversation between friends, or taken back: both of them see it at once. */
  function react(ws: ServerWebSocket<HomeSession>, me: string, other: string, id: number, emoji: unknown): void {
    if (!home.rights.othersIn(me, other)) return tell(ws, { t: 'error', code: 'friends' })
    const [one, two] = keyOf(me, other)
    if (!isEmoji(emoji)) return tell(ws, { t: 'error', code: 'bad' })
    if (!db.query('SELECT 1 FROM notes WHERE id = ? AND one = ? AND other = ?').get(id, one, two)) return goneNote(ws, other, id)
    const under = reactionsOf([id]).get(id) ?? []
    if (!under.some((item) => item.emoji === emoji) && under.length >= REACTIONS_MAX) return tell(ws, { t: 'error', code: 'bad' })
    const gone = db.query('DELETE FROM reactions WHERE note = ? AND who = ? AND emoji = ?').run(id, me, emoji)
    if (!gone.changes) {
      db.query('INSERT INTO reactions (note, who, emoji, at) VALUES (?, ?, ?, ?)').run(id, me, emoji, Date.now())
      try{home.given.onMetricAction?.(me,ws.data.metricPlatform??'unknown','reaction',JSON.stringify([id,emoji]))}catch{/* telemetry */}
      onTelemetry?.('feat_reaction', 'dm')
    }
    const reactions = reactionsOf([id]).get(id) ?? []
    home.rights.tellIn(me, other, (known) => ({ t: 'reactions', with: known, note: id, reactions }))
  }
  /** One's own note in a conversation, or why not: not in it any more, no such note there, someone else's. */
  function ownNote(ws: ServerWebSocket<HomeSession>, me: string, other: string, id: number): Parameters<typeof noteOf>[0] | null {
    if (!home.rights.mayRead(me, other)) { tell(ws, { t: 'error', code: 'friends' }); return null }
    const [one, two] = keyOf(me, other)
    const raw = Number.isInteger(id) ? db.query(`SELECT ${NOTE_COLS} FROM notes WHERE id = ? AND one = ? AND other = ?`).get(id, one, two) as Parameters<typeof noteOf>[0] | null : null
    if (!raw) { goneNote(ws, other, id); return null }
    if (raw.author !== me) { tell(ws, { t: 'error', code: 'forbidden' }); return null }
    return raw
  }
  /** One's own note deleted for good, with what was put under it: gone from the conversation on every screen. */
  function unsay(ws: ServerWebSocket<HomeSession>, me: string, other: string, id: number): void {
    const raw = ownNote(ws, me, other, id)
    if (!raw) return
    if (raw.kind === 'system' || raw.kind === 'pin') return tell(ws, { t: 'error', code: 'bad' })
    db.query('DELETE FROM reactions WHERE note = ?').run(raw.id)
    db.query('DELETE FROM notes WHERE id = ?').run(raw.id)
    home.rights.tellIn(me, other, (known, viewer) => {
      const { lastAt, lastPreview } = lastSummary(viewer, known)
      return { t: 'unnoted', with: known, id: raw.id, lastAt, lastPreview: lastPreview ?? null }
    })
  }
  /** New words for one's own note, marked as edited now: the whole note told to everyone of the conversation. */
  function edit(ws: ServerWebSocket<HomeSession>, me: string, other: string, id: number, typed: unknown, rawE2ee?: unknown): void {
    const raw = ownNote(ws, me, other, id)
    if (!raw) return
    const [one, two] = keyOf(me, other)
    if (raw.e2ee) {
      if (raw.kind || !isValidEncryptedEnvelope(rawE2ee) || !home.e2ee.isActiveDevice(me, rawE2ee.sender_device)) {
        return tell(ws, { t: 'error', code: 'bad' })
      }
      const edited = Date.now()
      const e2eeJson = JSON.stringify(rawE2ee)
      db.query("UPDATE notes SET text = '', e2ee = ?, edited = ? WHERE id = ?").run(e2eeJson, edited, raw.id)
      const ref = raw.reply ? (repliesOf(one, two, [raw.reply]).get(raw.reply) ?? { id: raw.reply, author: '', name: '', text: '', gone: true as const }) : undefined
      const note = noteOf({ ...raw, text: '', e2ee: e2eeJson, edited }, reactionsOf([raw.id]).get(raw.id), ref)
      home.rights.tellIn(me, other, (known) => ({ t: 'edited', with: known, note }))
      return
    }
    if (rawE2ee !== undefined) return tell(ws, { t: 'error', code: 'bad' })
    if (home.e2ee.isDmE2eeEnabled(me, other)) {
      return tell(ws, { t: 'error', code: 'e2ee_required' })
    }
    const text = cleanMessageText(typed)
    if (raw.kind || (!text && !raw.files) || text.length > MESSAGE_MAX) return tell(ws, { t: 'error', code: 'bad' })
    const edited = Date.now()
    db.query('UPDATE notes SET text = ?, edited = ? WHERE id = ?').run(text, edited, raw.id)
    const ref = raw.reply ? (repliesOf(one, two, [raw.reply]).get(raw.reply) ?? { id: raw.reply, author: '', name: '', text: '', gone: true as const }) : undefined
    const note = noteOf({ ...raw, text, edited }, reactionsOf([raw.id]).get(raw.id), ref)
    home.rights.tellIn(me, other, (known) => ({ t: 'edited', with: known, note }))
  }
  /** Pin or unpin a note inside a DM or group conversation: broadcast to all participants. */
  function pinDm(ws: ServerWebSocket<HomeSession>, me: string, other: string, id: number, on: boolean): void {
    if (!home.rights.othersIn(me, other)) return tell(ws, { t: 'error', code: 'friends' })
    const [one, two] = keyOf(me, other)
    const row = Number.isInteger(id) ? db.query('SELECT kind, pinned FROM notes WHERE id = ? AND one = ? AND other = ?').get(id, one, two) as { kind: string | null; pinned: number | null } | null : null
    if (!row) return goneNote(ws, other, id)
    if (row.kind === 'system' || row.kind === 'pin') return tell(ws, { t: 'error', code: 'bad' })
    const pinned = on ? 1 : 0
    db.query('UPDATE notes SET pinned = ?, pinned_by = ?, pinned_at = ? WHERE id = ?').run(
      pinned,
      on ? me : null,
      on ? Date.now() : null,
      id,
    )
    home.rights.tellIn(me, other, (known) => ({ t: 'dm_pinned', with: known, id, on }))
    // Written in the conversation: « X pinned a message », its reply leading to the note pinned.
    // Its words are for apps from before, which show it as a discreet system line.
    if (on && !row.pinned) {
      home.say.post(me, other, { text: `${home.people.shownName(me) || me} a épinglé un message.`, kind: 'pin', reply: id })
      onTelemetry?.('feat_pins', 'dm')
    }
  }
  /** Return all pinned notes in a DM or group conversation. */
  function dmPins(ws: ServerWebSocket<HomeSession>, me: string, other: string, shown = false): void {
    if (!home.rights.mayRead(me, other)) return tell(ws, { t: 'error', code: 'friends' })
    if (shown) onTelemetry?.('feat_pins', 'shown')
    const [one, two] = keyOf(me, other)
    const rows = db
      .query(`SELECT ${NOTE_COLS} FROM notes WHERE one = ? AND other = ? AND pinned = 1 ORDER BY COALESCE(pinned_at, at) DESC, id DESC LIMIT 50`)
      .all(one, two) as Parameters<typeof noteOf>[0][]
    const kept = rows.filter((raw) => !home.rights.isHidden(raw.author, me))
    tell(ws, { t: 'dm_pins', with: other, notes: hydrateNotes(one, two, kept) })
  }

  return { keyOf, unread, lastAt, lastSummary, reactionsOf, repliesOf, NOTE_COLS, noteOf, hydrateNotes, page, pageAfter, pageAround, markRead, react, unsay, edit, pinDm, dmPins }
}

/** And what the rest of the server asks of it. */
export const notesOf = (home: Home) => {
  const { db, tellAll } = home

  return {
    /** Whoever runs the server takes a private message back: gone for both. */
    dropNote(id: number): void {
      const found = db.query('SELECT one, other FROM notes WHERE id = ?').get(id) as { one: string; other: string } | null
      if (!found) return
      db.query('DELETE FROM notes WHERE id = ?').run(id)
      db.query('DELETE FROM reactions WHERE note = ?').run(id)
      home.rights.tellIn(found.one, found.other, (known, viewer) => {
        const { lastAt, lastPreview } = home.notes.lastSummary(viewer, known)
        return { t: 'unnoted', with: known, id, lastAt, lastPreview: lastPreview ?? null }
      })
    },
    /** Hide a shadowbanned account's recent DM/group notes live on other connected screens without deleting DB rows. */
    hideAccountNotesLive(account: string): number {
      if (!account) return 0
      const recent = db.query('SELECT id, one, other FROM notes WHERE author = ? ORDER BY id DESC LIMIT 500').all(account) as { id: number; one: string; other: string }[]
      const groupMembersCache = new Map<string, string[]>()
      const summaryCache = new Map<string, { lastAt: number; lastPreview?: LastNotePreview }>()
      const summaryFor = (viewer: string, conv: string): { lastAt: number; lastPreview?: LastNotePreview } => {
        const k = `${viewer}\0${conv}`
        let s = summaryCache.get(k)
        if (!s) {
          s = home.notes.lastSummary(viewer, conv)
          summaryCache.set(k, s)
        }
        return s
      }
      for (const one of recent) {
        if (one.one === one.other && isGroupId(one.one)) {
          let members = groupMembersCache.get(one.one)
          if (!members) {
            members = home.groups.membersOf(one.one)
            groupMembersCache.set(one.one, members)
          }
          for (const member of members) {
            if (member !== account) {
              const { lastAt, lastPreview } = summaryFor(member, one.one)
              tellAll(member, { t: 'unnoted', with: one.one, id: one.id, lastAt, lastPreview: lastPreview ?? null })
            }
          }
        } else {
          const peer = one.one === account ? one.other : one.one
          if (peer && peer !== account) {
            const { lastAt, lastPreview } = summaryFor(peer, account)
            tellAll(peer, { t: 'unnoted', with: account, id: one.id, lastAt, lastPreview: lastPreview ?? null })
          }
        }
      }
      const pendingTargets = db.query("SELECT DISTINCT to_id FROM dm_requests WHERE from_id = ? AND status = 'pending'").all(account) as { to_id: string }[]
      for (const { to_id } of pendingTargets) {
        if (to_id && to_id !== account) home.rights.tellDmRequests(to_id)
      }
      return recent.length
    },
  }
}
