import { isImageType, type WebhookEmbed } from '../../../shared/protocol'
import {
  extractGithubAvatarUrls,
  parseGithubWebhookPayload,
  parseWebhookPayload,
  safeGithubAvatarUrl,
  safeJsonParse,
  WEBHOOK_AUTHOR_PREFIX,
  WEBHOOK_GITHUB_MAX_BODY_BYTES,
  WEBHOOK_MAX_BODY_BYTES,
} from '../../../shared/webhooks'
import { trustedClientIp } from '../request'
import type { Listener, Place } from '../types'
import { parseWebhookRoute, readBoundedBody, verifyGithubSignature, verifyWebhookToken, webhookEmpty, webhookJson } from '../webhooks'

const GITHUB_AVATAR_MAX_BYTES = 256 * 1024
const GITHUB_AVATAR_TIMEOUT_MS = 2_500
const GITHUB_AVATAR_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const GITHUB_AVATAR_CACHE_MAX = 256

async function readImageBytesBounded(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > maxBytes) return null
  const body = response.body
  if (!body) return null
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        try { await reader.cancel() } catch { /* ignore */ }
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  }
  if (total === 0) return null
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

/** What another program writes here through a webhook, the way Discord and GitHub do. */
export const webhookAnswers = (place: Place) => {
  const { given, store } = place
  const githubAvatarCache = new Map<string, { id: string; at: number }>()
  const githubAvatarInFlight = new Map<string, Promise<string | null>>()

  /** Strip embed image IDs that do not refer to an existing stored image on this place. */
  const keepStoredEmbedImages = (embeds: WebhookEmbed[]): WebhookEmbed[] => embeds.map((emb) => {
    const thumb = emb.thumbnail ? store.file(emb.thumbnail) : undefined
    const author = emb.authorAvatar ? store.file(emb.authorAvatar) : undefined
    const validThumb = thumb && isImageType(thumb.type) ? emb.thumbnail : undefined
    const validAuthor = author && isImageType(author.type) ? emb.authorAvatar : undefined
    if (validThumb === emb.thumbnail && validAuthor === emb.authorAvatar) return emb
    const next: WebhookEmbed = { ...emb }
    if (validThumb) next.thumbnail = validThumb
    else delete next.thumbnail
    if (validAuthor) next.authorAvatar = validAuthor
    else delete next.authorAvatar
    return next
  })

  /** Fetch an allowlisted GitHub avatar once and cache it as a local place image file (zero client IP leak, fail-soft). */
  const cacheGithubAvatar = (rawUrl: string | undefined, hookId: string): Promise<string | null> => {
    const safeUrl = safeGithubAvatarUrl(rawUrl)
    if (!safeUrl) return Promise.resolve(null)
    const now = Date.now()
    const cached = githubAvatarCache.get(safeUrl)
    if (cached && now - cached.at < GITHUB_AVATAR_CACHE_TTL_MS && store.file(cached.id)) {
      return Promise.resolve(cached.id)
    }
    const existing = githubAvatarInFlight.get(safeUrl)
    if (existing) return existing
    const job = (async (): Promise<string | null> => {
      try {
        const res = await fetch(safeUrl, {
          redirect: 'error',
          headers: { accept: 'image/*' },
          signal: AbortSignal.timeout(GITHUB_AVATAR_TIMEOUT_MS),
        })
        if (!res.ok) return null
        const bytes = await readImageBytesBounded(res, GITHUB_AVATAR_MAX_BYTES)
        if (!bytes) return null
        const id = await place.files.keepImage(bytes, `${WEBHOOK_AUTHOR_PREFIX}${hookId}`, GITHUB_AVATAR_MAX_BYTES)
        if (!id) return null
        if (githubAvatarCache.size >= GITHUB_AVATAR_CACHE_MAX) {
          const cutoff = Date.now() - GITHUB_AVATAR_CACHE_TTL_MS
          for (const [k, v] of githubAvatarCache) if (v.at <= cutoff) githubAvatarCache.delete(k)
          while (githubAvatarCache.size >= GITHUB_AVATAR_CACHE_MAX) {
            const oldest = githubAvatarCache.keys().next().value
            if (!oldest) break
            githubAvatarCache.delete(oldest)
          }
        }
        githubAvatarCache.set(safeUrl, { id, at: Date.now() })
        return id
      } catch {
        return null
      } finally {
        githubAvatarInFlight.delete(safeUrl)
      }
    })()
    githubAvatarInFlight.set(safeUrl, job)
    return job
  }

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
      const edited = store.editWebhookMessage(route.messageId, hook.id, parsed.data.text, keepStoredEmbedImages(parsed.data.embeds))
      if (!edited) return webhookJson(404, { error: 'Message not found' }, rlHeaders)
      // An edit never rings and Slack: a build card going from running to passed or failed stays on the card.
      place.rooms.toWhoMay(edited.channel, { t: 'edited', channel: edited.channel, message: edited })
      return webhookJson(200, { id: edited.id, channel: edited.channel, at: edited.at, edited: edited.edited }, rlHeaders)
    }
    if (request.method !== 'POST') return webhookJson(405, { error: 'Method not allowed' }, rlHeaders)
    const ctype = (request.headers.get('content-type') ?? '').toLowerCase()
    if (!ctype.startsWith('application/json')) return webhookJson(415, { error: 'Content-Type must be application/json' }, rlHeaders)
    const maxBodyBytes = route.kind === 'github' ? WEBHOOK_GITHUB_MAX_BODY_BYTES : WEBHOOK_MAX_BODY_BYTES
    const body = await readBoundedBody(request, maxBodyBytes)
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
    let embeds = parsed.data.embeds
    if (route.kind === 'github' && embeds.length > 0) {
      const avatars = extractGithubAvatarUrls(rawJson)
      if (avatars.repo || avatars.author) {
        const [thumbId, authorId] = await Promise.all([
          cacheGithubAvatar(avatars.repo, hook.id),
          cacheGithubAvatar(avatars.author, hook.id),
        ])
        const staleAfterFetch = reverifyHook()
        if (staleAfterFetch) return staleAfterFetch
        if (thumbId || authorId) {
          const [first, ...rest] = embeds
          embeds = [{
            ...first!,
            ...(thumbId ? { thumbnail: thumbId } : {}),
            ...(authorId ? { authorAvatar: authorId } : {}),
          }, ...rest]
        }
      }
    } else if (embeds.length > 0) {
      embeds = keepStoredEmbedImages(embeds)
    }
    const currentHook = store.webhook(hook.id) ?? hook
    const displayName = parsed.data.username || currentHook.name
    const quiet = parsed.data.quiet === true || url.searchParams.get('quiet') === 'true'
    const said = store.writeWebhookMessage(currentHook.channel, currentHook.id, displayName, currentHook.color, parsed.data.text, embeds, currentHook.avatar)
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
