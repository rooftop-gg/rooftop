/** Messages: writing one, its replies and reactions. */

import type { Database } from 'bun:sqlite'
import { type FileRef, type Message, type Reaction, replyImageId, type ReplyRef, replySnippet, type SystemEvent, type WebhookEmbed } from '../../../shared/protocol'
import { cleanMessagePersona, type MessagePersona } from '../../../shared/profiles'
import { isValidEncryptedEnvelope, type EncryptedMessageEnvelope } from '../../../shared/e2ee'
import { webhookIdFromAuthor } from '../../../shared/webhooks'
import { buildSearchMeta } from '../../../shared/search'
import type { Played } from '../../../shared/soundbox'

export type RawMessage = Omit<Message, 'files' | 'reactions' | 'reply' | 'wizz' | 'sound' | 'event' | 'edited' | 'quiet' | 'embeds' | 'webhook' | 'persona' | 'e2ee'> & { files: string | null; reply: number | null; kind: string | null; sound: string | null; event: string | null; edited: number | null; quiet: number | null; hook_color: string | null; hook_avatar: string | null; embeds: string | null; persona: string | null; e2ee: string | null }

export function messagesPart(db: Database) {
  /** The emoji under some messages, by message, in the order each emoji first came. */
  const reactionsOf = (ids: number[]): Map<number, Reaction[]> => {
    const out = new Map<number, Reaction[]>()
    if (!ids.length) return out
    const rows = db.query(`SELECT message, emoji, member FROM reactions WHERE message IN (${ids.map(() => '?').join(',')}) ORDER BY at, rowid`).all(...ids) as { message: number; emoji: string; member: string }[]
    for (const row of rows) {
      const list = out.get(row.message) ?? []
      const found = list.find((item) => item.emoji === row.emoji)
      if (found) found.by.push(row.member)
      else list.push({ emoji: row.emoji, by: [row.member] })
      out.set(row.message, list)
    }
    return out
  }
  const repliesOf = (rows: RawMessage[]): Map<string, ReplyRef> => {
    const out = new Map<string, ReplyRef>()
    const wanted = [...new Set(rows.map((row) => row.reply).filter((id): id is number => typeof id === 'number' && id > 0))]
    if (!wanted.length) return out
    const found = db.query(`SELECT m.id, m.channel, m.author, COALESCE(m.hook_name, p.name, '?') AS name, m.text, m.files, m.embeds, m.e2ee FROM messages m LEFT JOIN members p ON p.id = m.author WHERE m.id IN (${wanted.map(() => '?').join(',')})`).all(...wanted) as { id: number; channel: string; author: string; name: string; text: string; files: string | null; embeds: string | null; e2ee: string | null }[]
    for (const parent of found) {
      if (parent.e2ee) {
        out.set(`${parent.channel}:${parent.id}`, {
          id: parent.id,
          author: parent.author,
          name: parent.name,
          text: '🔒',
        })
        continue
      }
      const files = parent.files ? (JSON.parse(parent.files) as FileRef[]) : []
      let embeds: WebhookEmbed[] | undefined
      if (parent.embeds) { try { embeds = JSON.parse(parent.embeds) as WebhookEmbed[] } catch { /* ignore */ } }
      const image = replyImageId(files)
      out.set(`${parent.channel}:${parent.id}`, {
        id: parent.id,
        author: parent.author,
        name: parent.name,
        text: replySnippet(parent.text, files, embeds),
        ...(image ? { image } : {}),
      })
    }
    return out
  }
  const toMessages = (rows: RawMessage[]): Message[] => {
    const ids = rows.map((row) => row.id)
    const reactions = reactionsOf(ids)
    const replies = repliesOf(rows)
    return rows.map(({ files, reply, kind, sound, event: rawEvent, edited, quiet, hook_color, hook_avatar, embeds: rawEmbeds, persona: rawPersona, e2ee: rawE2ee, ...row }) => {
      const pictures = files ? (JSON.parse(files) as FileRef[]) : []
      const under = reactions.get(row.id)
      const ref = reply ? (replies.get(`${row.channel}:${reply}`) ?? { id: reply, author: '', name: '', text: '', gone: true as const }) : undefined
      let embeds: WebhookEmbed[] | undefined
      if (rawEmbeds) { try { const parsed = JSON.parse(rawEmbeds) as WebhookEmbed[]; if (Array.isArray(parsed) && parsed.length) embeds = parsed } catch { /* ignore */ } }
      let persona: MessagePersona | undefined
      if (rawPersona) { try { persona = cleanMessagePersona(JSON.parse(rawPersona)) } catch { /* ignore */ } }
      let event: SystemEvent | undefined
      if (kind === 'event' && rawEvent) {
        try {
          const parsed = JSON.parse(rawEvent) as SystemEvent
          if (parsed && typeof parsed.kind === 'string' && typeof parsed.target === 'string') event = parsed
        } catch { /* ignore */ }
      }
      const hookId = webhookIdFromAuthor(row.author)
      const webhook = hookId
        ? { id: hookId, ...(hook_color ? { color: hook_color } : {}), ...(hook_avatar ? { avatar: hook_avatar } : {}) }
        : undefined
      let e2ee: EncryptedMessageEnvelope | undefined
      if (rawE2ee) {
        try {
          const parsed = JSON.parse(rawE2ee) as unknown
          if (isValidEncryptedEnvelope(parsed)) e2ee = parsed
        } catch { /* ignore */ }
      }
      return { ...row, ...(pictures.length ? { files: pictures } : {}), ...(under ? { reactions: under } : {}), ...(ref ? { reply: ref } : {}), ...(ref && quiet ? { quiet: true as const } : {}), ...(kind === 'wizz' ? { wizz: true as const } : {}), ...(kind === 'sound' && sound ? { sound: JSON.parse(sound) as Played } : {}), ...(event ? { event } : {}), ...(embeds ? { embeds } : {}), ...(webhook ? { webhook } : {}), ...(edited ? { edited } : {}), ...(persona ? { persona } : {}), ...(e2ee ? { e2ee } : {}) }
    })
  }
  const read = "SELECT m.id, m.channel, m.author, COALESCE(m.hook_name, p.name, '?') AS name, m.text, m.at, m.files, m.reply, m.kind, m.sound, m.event, m.edited, m.quiet, m.hook_color, CASE WHEN w.id IS NOT NULL THEN w.avatar ELSE m.hook_avatar END AS hook_avatar, m.embeds, m.persona, m.e2ee FROM messages m LEFT JOIN members p ON p.id = m.author LEFT JOIN webhooks w ON substr(m.author, 1, 5) = 'hook:' AND w.id = substr(m.author, 6)"
  const message = (id: number): Message | null => toMessages(db.query(`${read} WHERE m.id = ?`).all(id) as RawMessage[])[0] ?? null
  const write = (channelId: string, author: string, text: string, files: FileRef[] = [], reply?: number, kind?: 'wizz' | { sound: Played } | { event: SystemEvent }, nonce?: string, quiet?: boolean, persona?: MessagePersona | null, e2ee?: EncryptedMessageEnvelope | null, broadcast?: 'everyone' | 'here' | null): Message => {
    // Defense-in-depth store invariant: every non-event caller targeting text channels (`chat.ts`,
    // `accounts.ts` checkWritePermission, `answers/feed.ts`, `store/webhooks.ts`) rejects encrypted
    // channels with a structured protocol/HTTP error first; `voice.ts` wizz/sound never calls `write()`.
    const chEnc = db.query('SELECT encrypted FROM channels WHERE id = ?').get(channelId) as { encrypted: number } | null
    const isSystemEvent = typeof kind === 'object' && kind !== null && 'event' in kind
    if (chEnc?.encrypted && !e2ee && !isSystemEvent) {
      throw new Error('plaintext write refused on encrypted channel')
    }
    const validReply = reply && db.query('SELECT 1 FROM messages WHERE id = ? AND channel = ?').get(reply, channelId) ? reply : null
    const kindCol = typeof kind === 'object' ? ('sound' in kind ? 'sound' : 'event') : kind ?? null
    const soundCol = typeof kind === 'object' && 'sound' in kind ? JSON.stringify(kind.sound) : null
    const eventCol = typeof kind === 'object' && 'event' in kind ? JSON.stringify(kind.event) : null
    const searchMeta = e2ee ? '' : buildSearchMeta(files, undefined)
    const broadcastCol = !e2ee && (broadcast === 'everyone' || broadcast === 'here') ? broadcast : null
    const { lastInsertRowid } = db.query('INSERT INTO messages (channel, author, text, at, files, reply, kind, sound, event, nonce, quiet, persona, e2ee, search_meta, broadcast) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(channelId, author, e2ee ? '' : text, Date.now(), files.length ? JSON.stringify(files) : null, validReply, kindCol, soundCol, eventCol, nonce ?? null, validReply && quiet ? 1 : null, persona ? JSON.stringify(persona) : null, e2ee ? JSON.stringify(e2ee) : null, searchMeta, broadcastCol)
    const said = message(Number(lastInsertRowid))!
    return nonce ? { ...said, nonce } : said
  }
  /** Someone's emoji under a message: put if it was not there, taken back if it was. */
  const react = (id: number, memberId: string, emoji: string): void => {
    const gone = db.query('DELETE FROM reactions WHERE message = ? AND member = ? AND emoji = ?').run(id, memberId, emoji)
    if (!gone.changes) db.query('INSERT INTO reactions (message, member, emoji, at) VALUES (?, ?, ?, ?)').run(id, memberId, emoji, Date.now())
  }
  return {
    reactionsOf, toMessages, read, message, write, react,
  }
}

export type MessagesPart = ReturnType<typeof messagesPart>
