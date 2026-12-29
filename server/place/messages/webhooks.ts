import type { ServerWebSocket } from 'bun'
import { isImageType } from '../../../shared/protocol'
import { cleanWebhookColor, cleanWebhookName, WEBHOOK_MAX_PER_CHANNEL, WEBHOOK_MAX_PER_SPACE } from '../../../shared/webhooks'
import type { Handlers, Place, Session } from '../types'
import { generateWebhookId, generateWebhookToken, hashWebhookToken } from '../webhooks'

/** The webhooks of a room, for whoever runs it. */
export const webhooksMessages = (place: Place) => {
  const { given, store, tell, fail } = place
  const webhookUrls = (ws: ServerWebSocket<Session>, hookId: string, token: string): { url: string; githubUrl: string } => {
    const base = (given.address || ws.data.origin || '').replace(/\/$/, '')
    const url = `${base}/api/webhooks/${hookId}/${token}`
    return { url, githubUrl: `${url}/github` }
  }
  return {
    webhooks({ ws, id, me }, message) {
      const target = typeof message.channel === 'string' ? place.hooks.webhookTargetChannel(message.channel) : null
      if (!target) return fail(ws, 'bad')
      if (!place.rights.channelCaps(id, target.room ?? target.text, { member: me }).manageWebhooks) return fail(ws, 'forbidden')
      tell(ws, { t: 'webhooks', channel: message.channel, hooks: store.webhooks(target.text.id) })
    },
    webhook_create({ ws, id, me }, message) {
      const target = typeof message.channel === 'string' ? place.hooks.webhookTargetChannel(message.channel) : null
      if (!target) return fail(ws, 'bad')
      if (!place.rights.channelCaps(id, target.room ?? target.text, { member: me }).manageWebhooks) return fail(ws, 'forbidden')
      const name = cleanWebhookName(message.name)
      if (!name) return fail(ws, 'bad')
      if (store.webhooks(target.text.id).length >= WEBHOOK_MAX_PER_CHANNEL || store.webhookCount() >= WEBHOOK_MAX_PER_SPACE) {
        return fail(ws, 'webhooks_max')
      }
      const color = cleanWebhookColor(message.color)
      const avatar = message.avatar === undefined || message.avatar === null ? null : store.file(String(message.avatar))
      if (message.avatar !== undefined && message.avatar !== null && (!avatar || !isImageType(avatar.type))) return fail(ws, 'bad')
      const rawSecret = typeof message.githubSecret === 'string' ? message.githubSecret.trim() : ''
      if (rawSecret && (rawSecret.length < 8 || rawSecret.length > 128)) return fail(ws, 'bad')
      const hookId = generateWebhookId()
      const token = generateWebhookToken()
      store.createWebhook({
        id: hookId,
        channel: target.text.id,
        room: target.room?.id ?? null,
        name,
        color,
        ...(avatar ? { avatar: avatar.id } : {}),
        tokenHash: hashWebhookToken(token),
        tokenHint: token.slice(-4),
        ...(rawSecret ? { githubSecret: rawSecret } : {}),
        createdBy: id,
      })
      if (avatar) given.onTelemetry?.('feat_webhook', 'avatar_set')
      place.moderation.logMod(target.room?.id ?? '', me, 'webhook-create', null, name)
      const urls = webhookUrls(ws, hookId, token)
      tell(ws, { t: 'webhooks', channel: message.channel, hooks: store.webhooks(target.text.id) })
      tell(ws, { t: 'webhook_secret', channel: message.channel, id: hookId, ...urls })
    },
    webhook_update({ ws, id, me }, message) {
      const target = typeof message.channel === 'string' ? place.hooks.webhookTargetChannel(message.channel) : null
      if (!target || typeof message.id !== 'string') return fail(ws, 'bad')
      if (!place.rights.channelCaps(id, target.room ?? target.text, { member: me }).manageWebhooks) return fail(ws, 'forbidden')
      const existing = store.webhook(message.id)
      if (!existing || existing.channel !== target.text.id) return fail(ws, 'bad')
      const patch: { name?: string; color?: string; avatar?: string | null; enabled?: boolean; githubSecret?: string | null } = {}
      if (message.name !== undefined) {
        const name = cleanWebhookName(message.name)
        if (!name) return fail(ws, 'bad')
        patch.name = name
      }
      if (message.color !== undefined) patch.color = cleanWebhookColor(message.color)
      if (message.avatar !== undefined) {
        const avatar = message.avatar === null ? null : store.file(String(message.avatar))
        if (message.avatar !== null && (!avatar || !isImageType(avatar.type))) return fail(ws, 'bad')
        patch.avatar = avatar?.id ?? null
      }
      if (typeof message.enabled === 'boolean') patch.enabled = message.enabled
      if (message.githubSecret !== undefined) {
        if (message.githubSecret === null || message.githubSecret === '') {
          patch.githubSecret = null
        } else if (typeof message.githubSecret === 'string') {
          const trimmed = message.githubSecret.trim()
          if (trimmed.length < 8 || trimmed.length > 128) return fail(ws, 'bad')
          patch.githubSecret = trimmed
        } else {
          return fail(ws, 'bad')
        }
      }
      const updated = store.updateWebhook(message.id, target.text.id, patch)
      if (!updated) return fail(ws, 'bad')
      if (patch.avatar !== undefined) {
        if (existing.avatar && existing.avatar !== patch.avatar) {
          place.rooms.letGo(existing.avatar)
        }
        place.rooms.toWhoMay(target.text.id, { t: 'webhook_avatar', channel: target.text.id, id: updated.id, avatar: updated.avatar ?? null })
        given.onTelemetry?.('feat_webhook', patch.avatar ? 'avatar_set' : 'avatar_clear')
      }
      if (patch.enabled !== undefined) {
        place.moderation.logMod(target.room?.id ?? '', me, patch.enabled ? 'webhook-resume' : 'webhook-pause', null, updated.name)
      }
      tell(ws, { t: 'webhooks', channel: message.channel, hooks: store.webhooks(target.text.id) })
    },
    webhook_rotate({ ws, id, me }, message) {
      const target = typeof message.channel === 'string' ? place.hooks.webhookTargetChannel(message.channel) : null
      if (!target || typeof message.id !== 'string') return fail(ws, 'bad')
      if (!place.rights.channelCaps(id, target.room ?? target.text, { member: me }).manageWebhooks) return fail(ws, 'forbidden')
      const token = generateWebhookToken()
      const rotated = store.rotateWebhook(message.id, target.text.id, hashWebhookToken(token), token.slice(-4))
      if (!rotated) return fail(ws, 'bad')
      place.moderation.logMod(target.room?.id ?? '', me, 'webhook-rotate', null, rotated.name)
      const urls = webhookUrls(ws, rotated.id, token)
      tell(ws, { t: 'webhooks', channel: message.channel, hooks: store.webhooks(target.text.id) })
      tell(ws, { t: 'webhook_secret', channel: message.channel, id: rotated.id, ...urls, rotated: true })
    },
    webhook_test({ ws, id, me }, message) {
      const target = typeof message.channel === 'string' ? place.hooks.webhookTargetChannel(message.channel) : null
      if (!target || typeof message.id !== 'string') return fail(ws, 'bad')
      if (!place.rights.channelCaps(id, target.room ?? target.text, { member: me }).manageWebhooks) return fail(ws, 'forbidden')
      const hook = store.webhook(message.id)
      if (!hook || hook.channel !== target.text.id) return fail(ws, 'bad')
      if (!hook.enabled) return fail(ws, 'forbidden')
      const colorNum = Number.parseInt(hook.color.replace('#', ''), 16)
      const said = store.writeWebhookMessage(target.text.id, hook.id, hook.name, hook.color, '', [{
        title: `${hook.name} · Test réussi`,
        description: 'Ton webhook entrant est connecté et prêt à recevoir des alertes compatibles Discord ou GitHub.',
        color: Number.isFinite(colorNum) ? colorNum : 0x22C55E,
        fields: [
          { name: 'Salon', value: target.room?.name ?? target.text.name, inline: true },
          { name: 'Statut', value: 'Opérationnel', inline: true },
        ],
        footer: `Testé par ${me.name}`,
        timestamp: new Date().toISOString(),
      }], hook.avatar)
      place.rooms.toWhoMay(target.text.id, { t: 'message', message: said })
      tell(ws, { t: 'webhooks', channel: message.channel, hooks: store.webhooks(target.text.id) })
    },
    webhook_delete({ ws, id, me }, message) {
      const target = typeof message.channel === 'string' ? place.hooks.webhookTargetChannel(message.channel) : null
      if (!target || typeof message.id !== 'string') return fail(ws, 'bad')
      if (!place.rights.channelCaps(id, target.room ?? target.text, { member: me }).manageWebhooks) return fail(ws, 'forbidden')
      const existing = store.webhook(message.id)
      if (!existing || !store.deleteWebhook(message.id, target.text.id)) return fail(ws, 'bad')
      if (existing.avatar) place.rooms.letGo(existing.avatar)
      place.moderation.logMod(target.room?.id ?? '', me, 'webhook-delete', null, existing.name)
      tell(ws, { t: 'webhooks', channel: message.channel, hooks: store.webhooks(target.text.id) })
    },
  } satisfies Partial<Handlers>
}
