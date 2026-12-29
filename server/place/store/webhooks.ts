/** Webhooks: made, changed, and the messages they post. */

import type { Database } from 'bun:sqlite'
import type { WebhookRow } from '../store'
import type { Message, WebhookEmbed, WebhookSummary } from '../../../shared/protocol'
import { decryptSecret, encryptSecret } from '../webhooks'
import { buildSearchMeta } from '../../../shared/search'
import { WEBHOOK_AUTHOR_PREFIX } from '../../../shared/webhooks'
import type { DatabasePart } from './database'
import type { MessagesPart } from './messages'

/** What it uses of the parts before it. */
type Uses = Pick<DatabasePart, 'webhookKey'>
  & Pick<MessagesPart, 'message'>

export function webhooksPart(db: Database, { webhookKey, message }: Uses) {
  type RawWebhook = { id: string; channel: string; name: string; color: string; avatar: string | null; token_hash: string; token_hint: string; github_secret_enc: string | null; enabled: number; created_by: string; created_at: number; last_used_at: number | null; message_count: number }
  const toWebhookRow = (r: RawWebhook | null): WebhookRow | null => r ? {
    id: r.id, channel: r.channel, name: r.name, color: r.color, avatar: r.avatar ?? null,
    tokenHash: r.token_hash, tokenHint: r.token_hint,
    githubSecretEnc: r.github_secret_enc,
    enabled: r.enabled === 1, createdBy: r.created_by, createdAt: r.created_at,
    lastUsedAt: r.last_used_at, messageCount: r.message_count,
  } : null
  const toWebhookSummary = (r: WebhookRow): WebhookSummary => ({
    id: r.id, channel: r.channel, name: r.name, color: r.color,
    ...(r.avatar ? { avatar: r.avatar } : {}),
    enabled: r.enabled, createdBy: r.createdBy, createdAt: r.createdAt,
    ...(r.lastUsedAt ? { lastUsedAt: r.lastUsedAt } : {}),
    messageCount: r.messageCount, tokenHint: r.tokenHint,
    ...(r.githubSecretEnc ? { hasGithubSecret: true } : {}),
  })
  const webhook = (id: string): WebhookRow | null =>
    toWebhookRow(db.query('SELECT id, channel, name, color, avatar, token_hash, token_hint, github_secret_enc, enabled, created_by, created_at, last_used_at, message_count FROM webhooks WHERE id = ?').get(id) as RawWebhook | null)
  const webhooks = (channelId: string): WebhookSummary[] =>
    (db.query('SELECT id, channel, name, color, avatar, token_hash, token_hint, github_secret_enc, enabled, created_by, created_at, last_used_at, message_count FROM webhooks WHERE channel = ? ORDER BY created_at ASC').all(channelId) as RawWebhook[]).map((r) => toWebhookSummary(toWebhookRow(r)!))
  const webhookAvatarsFor = (id: string): string[] => {
    const out = new Set<string>()
    for (const r of db.query('SELECT DISTINCT avatar FROM webhooks WHERE (channel = ? OR room = ?) AND avatar IS NOT NULL').all(id, id) as { avatar: string }[]) out.add(r.avatar)
    for (const r of db.query('SELECT DISTINCT hook_avatar FROM messages WHERE channel = ? AND hook_avatar IS NOT NULL').all(id) as { hook_avatar: string }[]) out.add(r.hook_avatar)
    return [...out]
  }
  /** A room's webhooks write in its own text from now on. */
  const moveRoomWebhooks = (roomId: string, textId: string): void => {
    db.query('UPDATE webhooks SET channel = ? WHERE room = ? AND channel != ?').run(textId, roomId, textId)
  }
  const webhookCount = (): number =>
    (db.query('SELECT COUNT(*) AS n FROM webhooks').get() as { n: number }).n
  const createWebhook = (entry: { id: string; channel: string; room?: string | null; name: string; color: string; avatar?: string | null; tokenHash: string; tokenHint: string; githubSecret?: string; createdBy: string }): WebhookSummary => {
    const encSecret = entry.githubSecret ? encryptSecret(entry.githubSecret, webhookKey) : null
    db.query('INSERT INTO webhooks (id, channel, room, name, color, avatar, token_hash, token_hint, github_secret_enc, enabled, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)').run(
      entry.id, entry.channel, entry.room ?? null, entry.name, entry.color, entry.avatar ?? null, entry.tokenHash, entry.tokenHint, encSecret, entry.createdBy, Date.now(),
    )
    return toWebhookSummary(webhook(entry.id)!)
  }
  const updateWebhook = (id: string, channelId: string, patch: { name?: string; color?: string; avatar?: string | null; enabled?: boolean; githubSecret?: string | null }): WebhookSummary | null => {
    const existing = webhook(id)
    if (!existing || existing.channel !== channelId) return null
    if (patch.name !== undefined) db.query('UPDATE webhooks SET name = ? WHERE id = ?').run(patch.name, id)
    if (patch.color !== undefined) db.query('UPDATE webhooks SET color = ? WHERE id = ?').run(patch.color, id)
    if (patch.avatar !== undefined) {
      const nextAvatar = patch.avatar
      db.transaction(() => {
        db.query('UPDATE webhooks SET avatar = ? WHERE id = ?').run(nextAvatar, id)
        db.query('UPDATE messages SET hook_avatar = ? WHERE channel = ? AND author = ?').run(nextAvatar, channelId, `${WEBHOOK_AUTHOR_PREFIX}${id}`)
      })()
    }
    if (patch.enabled !== undefined) db.query('UPDATE webhooks SET enabled = ? WHERE id = ?').run(patch.enabled ? 1 : 0, id)
    if (patch.githubSecret !== undefined) {
      const enc = patch.githubSecret ? encryptSecret(patch.githubSecret, webhookKey) : null
      db.query('UPDATE webhooks SET github_secret_enc = ? WHERE id = ?').run(enc, id)
    }
    const fresh = webhook(id)
    return fresh ? toWebhookSummary(fresh) : null
  }
  const rotateWebhook = (id: string, channelId: string, tokenHash: string, tokenHint: string): WebhookSummary | null => {
    const existing = webhook(id)
    if (!existing || existing.channel !== channelId) return null
    db.query('UPDATE webhooks SET token_hash = ?, token_hint = ? WHERE id = ?').run(tokenHash, tokenHint, id)
    const fresh = webhook(id)
    return fresh ? toWebhookSummary(fresh) : null
  }
  const deleteWebhook = (id: string, channelId: string): boolean =>
    db.query('DELETE FROM webhooks WHERE id = ? AND channel = ?').run(id, channelId).changes > 0
  const webhookGithubSecret = (row: WebhookRow): string | null =>
    row.githubSecretEnc ? decryptSecret(row.githubSecretEnc, webhookKey) : null
  const writeWebhookMessage = (channelId: string, hookId: string, displayName: string, hookColor: string, text: string, embeds: WebhookEmbed[], hookAvatar: string | null = null): Message => {
    const chEnc = db.query('SELECT encrypted FROM channels WHERE id = ?').get(channelId) as { encrypted: number } | null
    if (chEnc?.encrypted) {
      throw new Error('webhook write refused on encrypted channel')
    }
    const now = Date.now()
    const author = `${WEBHOOK_AUTHOR_PREFIX}${hookId}`
    let msgId = 0
    const searchMeta = buildSearchMeta(undefined, embeds)
    db.transaction(() => {
      const { lastInsertRowid } = db.query('INSERT INTO messages (channel, author, text, at, hook_name, hook_color, hook_avatar, embeds, search_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        channelId, author, text, now, displayName, hookColor, hookAvatar, embeds.length ? JSON.stringify(embeds) : null, searchMeta,
      )
      msgId = Number(lastInsertRowid)
      db.query('UPDATE webhooks SET last_used_at = ?, message_count = message_count + 1 WHERE id = ?').run(now, hookId)
    })()
    return message(msgId)!
  }
  const editWebhookMessage = (msgId: number, hookId: string, text: string, embeds: WebhookEmbed[]): Message | null => {
    const author = `${WEBHOOK_AUTHOR_PREFIX}${hookId}`
    const searchMeta = buildSearchMeta(undefined, embeds)
    const res = db.query('UPDATE messages SET text = ?, embeds = ?, search_meta = ?, edited = ? WHERE id = ? AND author = ?').run(
      text, embeds.length ? JSON.stringify(embeds) : null, searchMeta, Date.now(), msgId, author,
    )
    if (!res.changes) return null
    return message(msgId)
  }
  const deleteWebhookMessage = (msgId: number, hookId: string): { deleted: boolean; channel?: string } => {
    const author = `${WEBHOOK_AUTHOR_PREFIX}${hookId}`
    const existing = db.query('SELECT channel FROM messages WHERE id = ? AND author = ?').get(msgId, author) as { channel: string } | null
    if (!existing) return { deleted: false }
    db.transaction(() => {
      db.query('DELETE FROM reactions WHERE message = ?').run(msgId)
      db.query('DELETE FROM room_pins WHERE message = ?').run(msgId)
      db.query('DELETE FROM messages WHERE id = ? AND author = ?').run(msgId, author)
    })()
    return { deleted: true, channel: existing.channel }
  }
  return {
    webhook, webhooks, webhookAvatarsFor, moveRoomWebhooks, webhookCount, createWebhook, updateWebhook,
    rotateWebhook, deleteWebhook, webhookGithubSecret, writeWebhookMessage, editWebhookMessage,
    deleteWebhookMessage,
  }
}
