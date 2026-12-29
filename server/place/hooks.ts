import type { Channel } from '../../shared/protocol'
import type { Place } from './types'
import { WebhookRateLimiter } from './webhooks'

/** Webhooks: the text a webhook writes in, and how often it may. */
export const openHooks = (place: Place) => {
  const { store } = place

  /**
   * Resolve the target text channel for a webhook command without ever allowing a user-owned room
   * on the shared hub to hijack the fallback `general` channel.
   */
  const webhookTargetChannel = (channelId: string): { room: Channel | null; text: Channel } | null => {
    const ch = store.channel(channelId)
    if (!ch || ch.kind !== 'text' || ch.encrypted) return null
    return { room: ch, text: ch }
  }
  const webhookLimiter = new WebhookRateLimiter()

  return { webhookTargetChannel, webhookLimiter }
}
