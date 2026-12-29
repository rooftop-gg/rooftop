import { parseGithubWebhookPayload, parseWebhookPayload, safeJsonParse } from '../../../shared/webhooks'
import { trustedClientIp } from '../request'
import type { Listener, Place } from '../types'
import { parseWebhookRoute, readBoundedBody, verifyGithubSignature, verifyWebhookToken, webhookEmpty, webhookJson } from '../webhooks'

/** What another program writes here through a webhook, the way Discord and GitHub do. */
export const webhookAnswers = (place: Place) => {
  const { given, store } = place

  async function webhook(request: Request, url: URL, pathname: string, bun: Listener): Promise<Response> {
    const ip = trustedClientIp(request, bun) || 'unknown'
    const lock = place.hooks.webhookLimiter.checkAuthLock(ip)
    if (!lock.allowed) {
      return webhookJson(429, { error: 'Too many invalid attempts' }, { 'Retry-After': String(lock.retryAfterSec) })
    }
    const route = parseWebhookRoute(pathname)
    if (!route) {
      place.hooks.webhookLimiter.recordAuthFailure(ip)
      return webhookJson(404, { error: 'Unknown webhook' })
    }
    const hook = store.webhook(route.id)
    if (!hook || !verifyWebhookToken(route.token, hook.tokenHash) || !store.channel(hook.channel)) {
      place.hooks.webhookLimiter.recordAuthFailure(ip)
      return webhookJson(404, { error: 'Unknown webhook' })
    }
    const rl = place.hooks.webhookLimiter.consume(hook.id, ip)
    if (!rl.allowed) {
      return webhookJson(429, { error: 'Rate limit exceeded', retry_after: rl.retryAfterSec }, {
        'Retry-After': String(rl.retryAfterSec),
        'X-RateLimit-Remaining': '0',
      })
    }
    const rlHeaders = { 'X-RateLimit-Remaining': String(rl.remaining) }
    if (route.kind === 'execute' && request.method === 'GET') {
      return webhookJson(200, { id: hook.id, name: hook.name, channel: hook.channel, enabled: hook.enabled }, rlHeaders)
    }
    if (!hook.enabled) {
      return webhookJson(403, { error: 'Webhook is paused' }, rlHeaders)
    }
    // Re-check webhook state after async body read so a pause, rotation, or room delete during
    // a slow HTTP upload can never race a stale message through (TOCTOU protection).
    const reverifyHook = (): Response | null => {
      const fresh = store.webhook(hook.id)
      if (!fresh || fresh.tokenHash !== hook.tokenHash || !store.channel(fresh.channel)) {
        return webhookJson(404, { error: 'Unknown webhook' }, rlHeaders)
      }
      if (!fresh.enabled) return webhookJson(403, { error: 'Webhook is paused' }, rlHeaders)
      return null
    }
    if (route.kind === 'message') {
      if (request.method === 'DELETE') {
        const textCh = store.channel(hook.channel)
        const wasPinned = !!textCh?.pins?.includes(route.messageId)
        const removed = store.deleteWebhookMessage(route.messageId, hook.id)
        if (!removed.deleted || !removed.channel) return webhookJson(404, { error: 'Message not found' }, rlHeaders)
        place.rooms.toWhoMay(removed.channel, { t: 'unsaid', channel: removed.channel, message: route.messageId })
        if (wasPinned) place.rooms.broadcastChannels()
        return webhookEmpty(204, rlHeaders)
      }
      if (request.method !== 'PATCH') return webhookJson(405, { error: 'Method not allowed' }, rlHeaders)
      const ctype = (request.headers.get('content-type') ?? '').toLowerCase()
      if (!ctype.startsWith('application/json')) return webhookJson(415, { error: 'Content-Type must be application/json' }, rlHeaders)
      const body = await readBoundedBody(request)
      if (!body.ok) return webhookJson(body.status, { error: body.error }, rlHeaders)
      const stale = reverifyHook()
      if (stale) return stale
      const rawJson = safeJsonParse(body.text)
      if (rawJson === null) return webhookJson(400, { error: 'Invalid JSON' }, rlHeaders)
      const parsed = parseWebhookPayload(rawJson)
      if (!parsed.ok) return webhookJson(400, { error: parsed.error }, rlHeaders)
      const edited = store.editWebhookMessage(route.messageId, hook.id, parsed.data.text, parsed.data.embeds)
      if (!edited) return webhookJson(404, { error: 'Message not found' }, rlHeaders)
      // An edit never rings and Slack: a build card going from running to passed or failed stays on the card.
      place.rooms.toWhoMay(edited.channel, { t: 'edited', channel: edited.channel, message: edited })
      return webhookJson(200, { id: edited.id, channel: edited.channel, at: edited.at, edited: edited.edited }, rlHeaders)
    }
    if (request.method !== 'POST') return webhookJson(405, { error: 'Method not allowed' }, rlHeaders)
    const ctype = (request.headers.get('content-type') ?? '').toLowerCase()
    if (!ctype.startsWith('application/json')) return webhookJson(415, { error: 'Content-Type must be application/json' }, rlHeaders)
    const body = await readBoundedBody(request)
    if (!body.ok) return webhookJson(body.status, { error: body.error }, rlHeaders)
    const stale = reverifyHook()
    if (stale) return stale
    if (route.kind === 'github' && hook.githubSecretEnc) {
      // Fail CLOSED if a webhook has a configured GitHub HMAC secret whose decryption fails.
      const secret = store.webhookGithubSecret(hook)
      if (!secret || !verifyGithubSignature(secret, body.bytes, request.headers.get('x-hub-signature-256'))) {
        return webhookJson(401, { error: 'Invalid signature' }, rlHeaders)
      }
    }
    const rawJson = safeJsonParse(body.text)
    if (rawJson === null) return webhookJson(400, { error: 'Invalid JSON' }, rlHeaders)
    const parsed = route.kind === 'github'
      ? parseGithubWebhookPayload(request.headers.get('x-github-event') ?? '', rawJson)
      : parseWebhookPayload(rawJson)
    if (!parsed.ok) return webhookJson(400, { error: parsed.error }, rlHeaders)
    if ('skipped' in parsed && parsed.skipped) return webhookEmpty(204, rlHeaders)
    const currentHook = store.webhook(hook.id) ?? hook
    const displayName = parsed.data.username || currentHook.name
    const quiet = parsed.data.quiet === true || url.searchParams.get('quiet') === 'true'
    const said = store.writeWebhookMessage(currentHook.channel, currentHook.id, displayName, currentHook.color, parsed.data.text, parsed.data.embeds, currentHook.avatar)
    place.rooms.toWhoMay(said.channel, { t: 'message', message: said })
    if (!quiet) place.notify.tellRoomMessage(said, place.notify.tellTagged(said))
    given.onTelemetry?.('feat_webhook', 'room')
    if (url.searchParams.get('wait') === 'true') {
      return webhookJson(200, { id: said.id, channel: said.channel, at: said.at }, rlHeaders)
    }
    return webhookEmpty(204, rlHeaders)
  }

  return { webhook }
}
