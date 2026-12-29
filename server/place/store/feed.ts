/** The feed of recent messages, and the channels it picks from. */

import type { Database } from 'bun:sqlite'
import { cleanMessagePersona, DEFAULT_PROFILE_ID } from '../../../shared/profiles'
import type { FileRef, WebhookEmbed } from '../../../shared/protocol'

/** A message that may stand for its channel on the Home catch-up. */
interface ChannelCandidate {
  id: number
  channel: string
  author: string
  authorName: string
  text: string
  at: number
  kind: string | null
  files: FileRef[]
  hookAvatar: string | null
  hookColor: string | null
  personaAvatar: string | null
  personaIsAlt: boolean
  embedSnippet: string | null
}

export function feedPart(db: Database) {
  /** Latest non-event visible message candidates per channel (excluding banned and hidden authors in SQL). */
  const latestChannelCandidates = (
    channelIds: readonly string[],
    perChannel = 1,
    excludedAuthors: readonly string[] = [],
  ): Map<string, ChannelCandidate[]> => {
    const out = new Map<string, ChannelCandidate[]>()
    if (!channelIds.length) return out
    const placeholders = channelIds.map(() => '?').join(', ')
    const excludeClause = excludedAuthors.length
      ? ` AND m.author NOT IN (${excludedAuthors.map(() => '?').join(', ')})`
      : ''
    const rows = db.query(
      `SELECT id, channel, author, author_name, text, at, kind, files, hook_avatar, hook_color, persona, embeds
         FROM (
           SELECT m.id, m.channel, m.author,
                  COALESCE(NULLIF(m.hook_name, ''), p.name, NULLIF(m.author, ''), 'Anonyme') AS author_name,
                  m.text, m.at, m.kind, m.files,
                  CASE WHEN w.id IS NOT NULL THEN w.avatar ELSE m.hook_avatar END AS hook_avatar,
                  COALESCE(w.color, m.hook_color) AS hook_color,
                  m.persona, m.embeds,
                  ROW_NUMBER() OVER (PARTITION BY m.channel ORDER BY m.id DESC) AS rn
             FROM messages m
             LEFT JOIN members p ON p.id = m.author
             LEFT JOIN webhooks w ON substr(m.author, 1, 5) = 'hook:' AND w.id = substr(m.author, 6)
            WHERE m.channel IN (${placeholders})${excludeClause}
              AND (m.kind IS NULL OR m.kind NOT IN ('sound', 'muzzle', 'event'))
              AND (p.banned IS NULL OR p.banned = 0)
              AND (
                trim(m.text) != ''
                OR (m.files IS NOT NULL AND m.files != '' AND m.files != '[]')
                OR (m.embeds IS NOT NULL AND m.embeds != '' AND m.embeds != '[]')
                OR m.kind IN ('voice_note', 'audio')
              )
         )
        WHERE rn <= ?
        ORDER BY channel ASC, id DESC`,
    ).all(...channelIds, ...excludedAuthors, Math.max(1, Math.min(10, perChannel))) as Array<{
      id: number
      channel: string
      author: string
      author_name: string
      text: string
      at: number
      kind: string | null
      files: string | null
      hook_avatar: string | null
      hook_color: string | null
      persona: string | null
      embeds: string | null
    }>
    for (const r of rows) {
      let files: FileRef[] = []
      if (r.files) {
        try {
          const parsed = JSON.parse(r.files) as unknown
          if (Array.isArray(parsed)) files = parsed as FileRef[]
        } catch { /* ignore malformed files JSON */ }
      }
      let personaAvatar: string | null = null
      let personaIsAlt = false
      let authorName = r.author_name
      if (r.persona && !r.author.startsWith('hook:')) {
        try {
          const parsed = cleanMessagePersona(JSON.parse(r.persona))
          if (parsed?.name) authorName = parsed.name
          if (parsed?.avatar) personaAvatar = parsed.avatar
          if (parsed && parsed.id !== DEFAULT_PROFILE_ID) personaIsAlt = true
        } catch { /* ignore malformed persona JSON */ }
      }
      let embedSnippet: string | null = null
      if (r.embeds) {
        try {
          const parsed = JSON.parse(r.embeds) as WebhookEmbed[]
          if (Array.isArray(parsed) && parsed.length > 0) {
            const first = parsed[0]
            const title = typeof first?.title === 'string' ? first.title.trim() : ''
            const desc = typeof first?.description === 'string' ? first.description.trim() : ''
            const raw = title || desc
            if (raw) embedSnippet = raw
          }
        } catch { /* ignore malformed embeds JSON */ }
      }
      const list = out.get(r.channel) ?? []
      list.push({
        id: r.id,
        channel: r.channel,
        author: r.author,
        authorName,
        text: r.text,
        at: r.at,
        kind: r.kind,
        files,
        hookAvatar: r.hook_avatar && r.hook_avatar.trim() ? r.hook_avatar.trim() : null,
        hookColor: r.hook_color && r.hook_color.trim() ? r.hook_color.trim() : null,
        personaAvatar,
        personaIsAlt,
        embedSnippet,
      })
      out.set(r.channel, list)
    }
    return out
  }
  return { latestChannelCandidates }
}
