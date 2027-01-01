import type { WebhookEmbed, WebhookEmbedField, WebhookWorkflow, WebhookWorkflowState, WebhookWorkflowStep, WebhookWorkflowStepState } from './protocol'

/** Author id prefix for messages posted through an incoming webhook (never collides with user ids). */
export const WEBHOOK_AUTHOR_PREFIX = 'hook:'

export const webhookIdFromAuthor = (author: string): string | null =>
  author.startsWith(WEBHOOK_AUTHOR_PREFIX) && author.length > WEBHOOK_AUTHOR_PREFIX.length
    ? author.slice(WEBHOOK_AUTHOR_PREFIX.length)
    : null

/** Strict id and token formats accepted on public webhook HTTP routes. */
export const WEBHOOK_ID_RE = /^wh_[A-Za-z0-9_-]{12,32}$/
export const WEBHOOK_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/

/** Hard resource and payload limits to stop abuse and DoS before parsing. */
export const WEBHOOK_MAX_BODY_BYTES = 32 * 1024
/** Native GitHub webhook envelopes embed full PR, repo, and commit metadata and routinely exceed 32 KB. */
export const WEBHOOK_GITHUB_MAX_BODY_BYTES = 1024 * 1024
export const WEBHOOK_MAX_PER_CHANNEL = 10
export const WEBHOOK_MAX_PER_SPACE = 30
export const WEBHOOK_NAME_MAX = 48
export const WEBHOOK_CONTENT_MAX = 2000
export const WEBHOOK_EMBEDS_MAX = 4
export const WEBHOOK_EMBED_TITLE_MAX = 160
export const WEBHOOK_EMBED_DESC_MAX = 1200
export const WEBHOOK_EMBED_FIELDS_MAX = 10
export const WEBHOOK_EMBED_FIELD_NAME_MAX = 80
export const WEBHOOK_EMBED_FIELD_VALUE_MAX = 300
export const WEBHOOK_EMBED_FOOTER_MAX = 120
export const WEBHOOK_EMBED_TOTAL_CHARS_MAX = 6000
export const WEBHOOK_WORKFLOW_STEPS_MAX = 12
export const WEBHOOK_WORKFLOW_STEP_NAME_MAX = 40
export const WEBHOOK_WORKFLOW_STEP_INFO_MAX = 80
export const WEBHOOK_WORKFLOW_ERROR_MAX = 1200
/** Running workflow embeds with no update for 1 hour are treated as stale/timed-out on render. */
export const WEBHOOK_WORKFLOW_STALE_MS = 60 * 60 * 1000
export const WEBHOOK_URL_MAX = 1024

/** Curated accent palette for webhook avatars and cards (zero untrusted external avatar loads). */
export const WEBHOOK_COLORS = [
  '#5B6CFA',
  '#22C55E',
  '#F59E0B',
  '#EF4444',
  '#06B6D4',
  '#A855F7',
  '#EC4899',
  '#64748B',
] as const

/** Curated allowlist of built-in Rooftop Blade icon names accepted on webhook embeds (zero external icon URLs). */
export const WEBHOOK_ICONS = [
  'rocket',
  'server',
  'package',
  'terminal',
  'globe',
  'bar-chart',
  'shield',
  'sparkles',
  'download',
  'gamepad-2',
  'zap',
  'bot',
  'bell',
  'info',
  'flag',
] as const

const WEBHOOK_ICON_SET = new Set<string>(WEBHOOK_ICONS)

/** Strict 32-hex server-hosted file ID format accepted for embed thumbnails and author avatars. */
export const WEBHOOK_FILE_ID_RE = /^[0-9a-f]{32}$/

/** Validate an optional server-hosted webhook embed image file ID (never accepts raw external URLs). */
export function cleanWebhookFileId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().toLowerCase()
  return WEBHOOK_FILE_ID_RE.test(trimmed) ? trimmed : undefined
}

/** Validate a GitHub avatar URL strictly against GitHub's avatar CDN (zero SSRF / arbitrary host fetches). */
export function safeGithubAvatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 512) return undefined
  try {
    const u = new URL(trimmed)
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return undefined
    if (u.hostname.toLowerCase() !== 'avatars.githubusercontent.com') return undefined
    if (!/^\/[A-Za-z0-9/_-]+$/.test(u.pathname)) return undefined
    u.searchParams.set('s', '96')
    u.hash = ''
    return u.toString()
  } catch {
    return undefined
  }
}

/** Extract allowlisted GitHub avatar URLs (repo owner logo + actor face) from a raw GitHub webhook payload. */
export function extractGithubAvatarUrls(raw: unknown): { repo?: string; author?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const rec = raw as Record<string, unknown>
  const repoObj = rec.repository && typeof rec.repository === 'object' ? (rec.repository as Record<string, unknown>) : null
  const ownerObj = repoObj?.owner && typeof repoObj.owner === 'object' ? (repoObj.owner as Record<string, unknown>) : null
  const orgObj = rec.organization && typeof rec.organization === 'object' ? (rec.organization as Record<string, unknown>) : null
  const senderObj = rec.sender && typeof rec.sender === 'object' ? (rec.sender as Record<string, unknown>) : null
  const reviewObj = rec.review && typeof rec.review === 'object' ? (rec.review as Record<string, unknown>) : null
  const reviewUser = reviewObj?.user && typeof reviewObj.user === 'object' ? (reviewObj.user as Record<string, unknown>) : null
  const commentObj = rec.comment && typeof rec.comment === 'object' ? (rec.comment as Record<string, unknown>) : null
  const commentUser = commentObj?.user && typeof commentObj.user === 'object' ? (commentObj.user as Record<string, unknown>) : null
  const repo = safeGithubAvatarUrl(ownerObj?.avatar_url) ?? safeGithubAvatarUrl(orgObj?.avatar_url)
  const author = safeGithubAvatarUrl(senderObj?.avatar_url)
    ?? safeGithubAvatarUrl(reviewUser?.avatar_url)
    ?? safeGithubAvatarUrl(commentUser?.avatar_url)
  return {
    ...(repo ? { repo } : {}),
    ...(author ? { author } : {}),
  }
}

/** Validate an optional webhook icon name against the built-in Rooftop Blade icon allowlist. */
export function cleanWebhookIcon(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim().toLowerCase()
  return WEBHOOK_ICON_SET.has(trimmed) ? trimmed : undefined
}

const LEVEL_COLORS: Record<string, number> = {
  info: 0x5B6CFA,
  success: 0x22C55E,
  warning: 0xF59E0B,
  error: 0xEF4444,
}

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[a-zA-Z]/g
const UNSAFE_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\uFEFF]/g
const POISON_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const WORKFLOW_STATES = new Set<WebhookWorkflowState>(['running', 'passed', 'failed', 'cancelled'])
const WORKFLOW_STEP_STATES = new Set<WebhookWorkflowStepState>(['pending', 'running', 'done', 'failed', 'skipped'])

/** Strip ANSI terminal color sequences, NUL, C0/C1 control chars, and Unicode bidirectional spoofing overrides. */
export function stripUnsafeChars(raw: string): string {
  return raw.replace(ANSI_ESCAPE_RE, '').replace(UNSAFE_CHARS_RE, '')
}

/** Clean a webhook display name (one line, no control or bidi spoofing chars, bounded). */
export function cleanWebhookName(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return stripUnsafeChars(raw).replace(/\s+/g, ' ').trim().slice(0, WEBHOOK_NAME_MAX)
}

/** Validate a hex accent color from the curated palette (or any strict `#RRGGBB`), falling back to default indigo. */
export function cleanWebhookColor(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toUpperCase()
    if (/^#[0-9A-F]{6}$/.test(trimmed)) return trimmed
  }
  return WEBHOOK_COLORS[0]
}

/** Format a validated 24-bit embed color integer as `#RRGGBB`. */
export function embedColorHex(color: number | undefined, fallback: string = WEBHOOK_COLORS[0]): string {
  if (typeof color !== 'number' || !Number.isFinite(color)) return fallback
  const clamped = Math.max(0, Math.min(0xFFFFFF, Math.floor(color)))
  return `#${clamped.toString(16).padStart(6, '0')}`
}

/**
 * Parse JSON safely while rejecting prototype-pollution keys and capping nesting depth.
 * Returns `null` on invalid JSON or excessive nesting.
 */
export function safeJsonParse(raw: string, maxDepth = 16): unknown | null {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i)
    if (inString) {
      if (escaped) escaped = false
      else if (ch === 92) escaped = true // '\'
      else if (ch === 34) inString = false // '"'
      continue
    }
    if (ch === 34) inString = true
    else if (ch === 123 || ch === 91) {
      depth++
      if (depth > maxDepth) return null
    } else if (ch === 125 || ch === 93) {
      depth--
    }
  }
  try {
    return JSON.parse(raw, (key, value) => (POISON_KEYS.has(key) ? undefined : value))
  } catch {
    return null
  }
}

const isPrivateIpv4 = (host: string): boolean => {
  const parts = host.split('.')
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return false
  const nums = parts.map((p) => Number(p))
  if (nums.some((n) => n < 0 || n > 255)) return true
  const [a, b] = nums as [number, number, number, number]
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  )
}

/**
 * Strict URL allowlist for webhook card links:
 * - HTTPS only (no javascript:, data:, file:, rooftop:, http:)
 * - No userinfo credentials (`user:pass@`)
 * - No localhost, single-label intranet hosts, `.local` / `.internal`, or private/link-local/loopback IP literals
 */
export function safeWebhookUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = stripUnsafeChars(raw).trim()
  if (!trimmed || trimmed.length > WEBHOOK_URL_MAX) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:') return undefined
  if (parsed.username || parsed.password) return undefined
  const host = parsed.hostname.toLowerCase()
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.home.arpa')) {
    return undefined
  }
  // Reject IPv6 literals and bare integer/hex/private IPv4 literals.
  if (host.startsWith('[') || host.includes(':')) return undefined
  if (/^(?:0x[0-9a-f]+|\d+)$/.test(host)) return undefined
  if (isPrivateIpv4(host)) return undefined
  if (!host.includes('.')) return undefined
  return parsed.toString()
}

/** Extract visible ASCII/Punycode hostname for link buttons so homograph/phishing domains cannot hide behind link text. */
export function webhookDisplayHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** A webhook's card or a bot's line: counted unread, but it rings only when it tags you or its room is set to « Tous » (as on Discord and Slack). */
export function fromMachine(said: { author: string; webhook?: unknown }): boolean {
  return !!said.webhook || said.author.startsWith(WEBHOOK_AUTHOR_PREFIX) || said.author.startsWith('bot:')
}

/** Neutralize mass-mention triggers so external webhooks can never ping everyone in a room. */
export function neutralizeMassMentions(text: string): string {
  // Any non-word character before « @ » counts, as it does for a tag (« Info :@tous »).
  return text.replace(/(^|[^\p{L}\p{N}_])@(everyone|here|all|channel|tous|ici)(?![\p{L}\p{N}_])/giu, '$1@\u200B$2')
}

function cleanBlockText(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return ''
  return neutralizeMassMentions(stripUnsafeChars(raw).replace(/\r\n?/g, '\n')).trim().slice(0, max)
}

function parseColor(raw: unknown, level?: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw)
    if (n >= 0 && n <= 0xFFFFFF) return n
  }
  if (typeof raw === 'string') {
    const m = /^#?([0-9a-fA-F]{6})$/.exec(raw.trim())
    if (m) return Number.parseInt(m[1]!, 16)
  }
  if (typeof level === 'string') {
    const c = LEVEL_COLORS[level.trim().toLowerCase()]
    if (c !== undefined) return c
  }
  return undefined
}

function parseTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64) return undefined
  const ms = Date.parse(trimmed)
  if (!Number.isFinite(ms)) return undefined
  return new Date(ms).toISOString()
}

function parseEmbedFields(raw: unknown): WebhookEmbedField[] {
  const out: WebhookEmbedField[] = []
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (out.length >= WEBHOOK_EMBED_FIELDS_MAX) break
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const name = cleanBlockText(rec.name ?? rec.label, WEBHOOK_EMBED_FIELD_NAME_MAX).replace(/\n+/g, ' ')
      const value = cleanBlockText(rec.value, WEBHOOK_EMBED_FIELD_VALUE_MAX)
      if (!name || !value) continue
      out.push({ name, value, ...(rec.inline === true ? { inline: true } : {}) })
    }
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (out.length >= WEBHOOK_EMBED_FIELDS_MAX) break
      const name = cleanBlockText(k, WEBHOOK_EMBED_FIELD_NAME_MAX).replace(/\n+/g, ' ')
      const value = cleanBlockText(typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '', WEBHOOK_EMBED_FIELD_VALUE_MAX)
      if (!name || !value) continue
      out.push({ name, value, inline: true })
    }
  }
  return out
}

function parseWorkflow(raw: unknown): WebhookWorkflow | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rec = raw as Record<string, unknown>
  const stateRaw = typeof rec.state === 'string' ? rec.state.trim().toLowerCase() : ''
  if (!WORKFLOW_STATES.has(stateRaw as WebhookWorkflowState)) return undefined
  const state = stateRaw as WebhookWorkflowState
  if (!Array.isArray(rec.steps)) return undefined
  const steps: WebhookWorkflowStep[] = []
  for (const item of rec.steps) {
    if (steps.length >= WEBHOOK_WORKFLOW_STEPS_MAX) break
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const s = item as Record<string, unknown>
    const name = cleanBlockText(s.name, WEBHOOK_WORKFLOW_STEP_NAME_MAX).replace(/\n+/g, ' ')
    const stRaw = typeof s.state === 'string' ? s.state.trim().toLowerCase() : ''
    if (!name || !WORKFLOW_STEP_STATES.has(stRaw as WebhookWorkflowStepState)) continue
    const step: WebhookWorkflowStep = { name, state: stRaw as WebhookWorkflowStepState }
    if (typeof s.seconds === 'number' && Number.isFinite(s.seconds) && s.seconds >= 0) {
      step.seconds = Math.min(86_400, Math.floor(s.seconds))
    }
    const info = cleanBlockText(s.info, WEBHOOK_WORKFLOW_STEP_INFO_MAX).replace(/\n+/g, ' ')
    if (info) step.info = info
    steps.push(step)
  }
  if (!steps.length) return undefined
  // Normalize any lingering "running" step when the workflow itself is already terminal.
  // Only mark leftover "running" steps as failed when no step is explicitly failed; otherwise abort them as skipped.
  if (state !== 'running') {
    const hasExplicitFailed = state === 'failed' && steps.some((s) => s.state === 'failed')
    for (const step of steps) {
      if (step.state === 'running') {
        step.state = state === 'passed' ? 'done' : state === 'failed' && !hasExplicitFailed ? 'failed' : 'skipped'
      }
    }
  }
  const error = cleanBlockText(rec.error, WEBHOOK_WORKFLOW_ERROR_MAX)
  return { state, steps, ...(error ? { error } : {}) }
}

function parseSingleEmbed(raw: unknown): WebhookEmbed | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const title = cleanBlockText(rec.title, WEBHOOK_EMBED_TITLE_MAX).replace(/\n+/g, ' ')
  const description = cleanBlockText(rec.description ?? rec.message, WEBHOOK_EMBED_DESC_MAX)
  const url = safeWebhookUrl(rec.url ?? rec.linkUrl)
  const color = parseColor(rec.color, rec.level)
  const icon = cleanWebhookIcon(rec.icon)
  const thumbnail = cleanWebhookFileId(rec.thumbnail)
  const authorAvatar = cleanWebhookFileId(rec.authorAvatar)
  const fields = parseEmbedFields(rec.fields)
  const workflow = parseWorkflow(rec.workflow)
  const footerRaw = rec.footer && typeof rec.footer === 'object' && !Array.isArray(rec.footer)
    ? (rec.footer as Record<string, unknown>).text
    : rec.footer
  const footer = cleanBlockText(footerRaw, WEBHOOK_EMBED_FOOTER_MAX).replace(/\n+/g, ' ')
  const timestamp = parseTimestamp(rec.timestamp)
  if (!title && !description && !fields.length && !workflow && !footer) return null
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(url ? { url } : {}),
    ...(color !== undefined ? { color } : {}),
    ...(icon ? { icon } : {}),
    ...(thumbnail ? { thumbnail } : {}),
    ...(authorAvatar ? { authorAvatar } : {}),
    ...(fields.length ? { fields } : {}),
    ...(workflow ? { workflow } : {}),
    ...(footer ? { footer } : {}),
    ...(timestamp ? { timestamp } : {}),
  }
}

export interface ParsedWebhookMessage {
  text: string
  username?: string
  embeds: WebhookEmbed[]
  quiet?: boolean
}

/**
 * Parse a Discord-compatible (or simple `{ text }` / `{ title, message }` curl) incoming webhook JSON object.
 * Strictly strips untrusted image/avatar URLs, unsafe schemes, control/bidi characters, and enforces hard size bounds.
 */
export function parseWebhookPayload(raw: unknown): { ok: true; data: ParsedWebhookMessage } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Payload must be a JSON object' }
  }
  const rec = raw as Record<string, unknown>
  const username = cleanWebhookName(rec.username) || undefined
  const text = cleanBlockText(rec.content ?? rec.text, WEBHOOK_CONTENT_MAX)
  const quiet = rec.quiet === true

  const embeds: WebhookEmbed[] = []
  let totalEmbedChars = 0
  if (Array.isArray(rec.embeds)) {
    const embedChars = (e: WebhookEmbed): number =>
      (e.title?.length ?? 0) +
      (e.description?.length ?? 0) +
      (e.footer?.length ?? 0) +
      (e.fields?.reduce((sum, f) => sum + f.name.length + f.value.length, 0) ?? 0) +
      (e.workflow ? (e.workflow.error?.length ?? 0) + e.workflow.steps.reduce((sum, s) => sum + s.name.length + (s.info?.length ?? 0), 0) : 0)

    for (const item of rec.embeds.slice(0, WEBHOOK_EMBEDS_MAX)) {
      const embed = parseSingleEmbed(item)
      if (!embed) continue
      let chars = embedChars(embed)
      const remaining = WEBHOOK_EMBED_TOTAL_CHARS_MAX - totalEmbedChars
      if (chars > remaining) {
        // Trim variable body text (description / workflow error) to fit the budget rather than dropping a terminal update.
        let excess = chars - remaining
        if (excess > 0 && embed.description) {
          const cut = Math.min(embed.description.length, excess)
          embed.description = embed.description.slice(0, embed.description.length - cut).trimEnd() || undefined
          excess -= cut
        }
        if (excess > 0 && embed.workflow?.error) {
          const cut = Math.min(embed.workflow.error.length, excess)
          embed.workflow.error = embed.workflow.error.slice(0, embed.workflow.error.length - cut).trimEnd() || undefined
        }
        chars = embedChars(embed)
        if (chars > remaining) break
        if (!embed.title && !embed.description && !embed.fields?.length && !embed.workflow && !embed.footer) break
      }
      totalEmbedChars += chars
      embeds.push(embed)
    }
  } else if (!text && (typeof rec.title === 'string' || typeof rec.message === 'string' || rec.workflow)) {
    const embed = parseSingleEmbed(rec)
    if (embed) embeds.push(embed)
  }

  if (!text && embeds.length === 0) {
    return { ok: false, error: 'Message must include non-empty content or at least one embed' }
  }
  return { ok: true, data: { text, ...(username ? { username } : {}), embeds, ...(quiet ? { quiet: true } : {}) } }
}

/** Format a native GitHub webhook event (`X-GitHub-Event`) into a clean standard Rooftop embed message. */
export function parseGithubWebhookPayload(
  eventHeader: string,
  raw: unknown,
): { ok: true; data: ParsedWebhookMessage; skipped?: boolean } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'GitHub payload must be a JSON object' }
  }
  const ev = eventHeader.trim().toLowerCase()
  const rec = raw as Record<string, unknown>
  const repoObj = rec.repository && typeof rec.repository === 'object' ? (rec.repository as Record<string, unknown>) : null
  const repoName = cleanBlockText(repoObj?.full_name ?? repoObj?.name, 100) || 'GitHub'
  const repoUrl = safeWebhookUrl(repoObj?.html_url)
  const senderObj = rec.sender && typeof rec.sender === 'object' ? (rec.sender as Record<string, unknown>) : null
  const sender = cleanBlockText(senderObj?.login, 60)

  const finish = (embed: WebhookEmbed): { ok: true; data: ParsedWebhookMessage } => ({
    ok: true,
    data: { text: '', username: 'GitHub', embeds: [embed] },
  })

  if (ev === 'ping') {
    const zen = cleanBlockText(rec.zen, 240)
    return finish({
      title: `${repoName} · Webhook connecté`,
      description: zen || 'La connexion GitHub est active.',
      ...(repoUrl ? { url: repoUrl } : {}),
      color: LEVEL_COLORS.success,
      ...(sender ? { footer: `Configuré par ${sender}` } : {}),
    })
  }

  if (ev === 'release') {
    const action = typeof rec.action === 'string' ? rec.action : ''
    if (action && action !== 'published' && action !== 'released') {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const rel = rec.release && typeof rec.release === 'object' ? (rec.release as Record<string, unknown>) : null
    if (!rel) return { ok: false, error: 'Missing release object' }
    const tag = cleanBlockText(rel.tag_name ?? rel.name, 80) || 'Release'
    const relName = cleanBlockText(rel.name, 120)
    const body = cleanBlockText(rel.body, 600)
    const url = safeWebhookUrl(rel.html_url) ?? repoUrl
    return finish({
      title: `${repoName} · ${relName && relName !== tag ? `${tag} (${relName})` : tag}`,
      ...(body ? { description: body } : { description: `Nouvelle version publiée : ${tag}` }),
      ...(url ? { url } : {}),
      color: LEVEL_COLORS.success,
      fields: [
        { name: 'Version', value: tag, inline: true },
        ...(rel.prerelease === true ? [{ name: 'Canal', value: 'Pre-release', inline: true }] : []),
        ...(sender ? [{ name: 'Par', value: sender, inline: true }] : []),
      ],
      footer: 'GitHub Release',
      ...(parseTimestamp(rel.published_at) ? { timestamp: parseTimestamp(rel.published_at) } : {}),
    })
  }

  if (ev === 'push') {
    const ref = typeof rec.ref === 'string' ? rec.ref.replace(/^refs\/heads\//, '') : ''
    const commits = Array.isArray(rec.commits) ? rec.commits : []
    if (rec.deleted === true || commits.length === 0) {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const lines: string[] = []
    for (const c of commits.slice(0, 4)) {
      if (!c || typeof c !== 'object') continue
      const cr = c as Record<string, unknown>
      const sha = typeof cr.id === 'string' ? cr.id.slice(0, 7) : ''
      const msg = cleanBlockText(typeof cr.message === 'string' ? cr.message.split('\n')[0] : '', 110)
      if (msg) lines.push(sha ? `${sha} ${msg}` : msg)
    }
    if (commits.length > 4) lines.push(`+${commits.length - 4} autres commits`)
    const compareUrl = safeWebhookUrl(rec.compare) ?? repoUrl
    return finish({
      title: `${repoName}${ref ? `:${ref}` : ''} · ${commits.length} commit${commits.length > 1 ? 's' : ''}`,
      description: lines.join('\n') || 'Nouveaux commits poussés.',
      ...(compareUrl ? { url: compareUrl } : {}),
      color: LEVEL_COLORS.info,
      ...(sender ? { footer: `Poussé par ${sender}` } : {}),
    })
  }

  if (ev === 'pull_request') {
    const action = typeof rec.action === 'string' ? rec.action : ''
    const pr = rec.pull_request && typeof rec.pull_request === 'object' ? (rec.pull_request as Record<string, unknown>) : null
    if (!pr) return { ok: false, error: 'Missing pull_request object' }
    if (!['opened', 'closed', 'reopened'].includes(action)) {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const merged = action === 'closed' && pr.merged === true
    const num = typeof pr.number === 'number' ? `#${pr.number}` : 'PR'
    const title = cleanBlockText(pr.title, 120)
    const url = safeWebhookUrl(pr.html_url) ?? repoUrl
    const status = merged ? 'Fusionnée' : action === 'closed' ? 'Fermée' : action === 'reopened' ? 'Rouverte' : 'Ouverte'
    return finish({
      title: `${repoName} · PR ${num} ${status}`,
      ...(title ? { description: title } : {}),
      ...(url ? { url } : {}),
      color: merged ? 0xA855F7 : action === 'closed' ? LEVEL_COLORS.error : LEVEL_COLORS.success,
      ...(sender ? { footer: `Par ${sender}` } : {}),
    })
  }

  if (ev === 'pull_request_review') {
    const action = typeof rec.action === 'string' ? rec.action : ''
    const review = rec.review && typeof rec.review === 'object' ? (rec.review as Record<string, unknown>) : null
    const pr = rec.pull_request && typeof rec.pull_request === 'object' ? (rec.pull_request as Record<string, unknown>) : null
    if (!review || !pr) return { ok: false, error: 'Missing pull_request_review objects' }
    if (action !== 'submitted') {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const state = typeof review.state === 'string' ? review.state.trim().toLowerCase() : ''
    const body = cleanBlockText(review.body, 400)
    if (!['approved', 'changes_requested', 'commented'].includes(state) || (state === 'commented' && !body)) {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const num = typeof pr.number === 'number' ? `#${pr.number}` : 'PR'
    const prTitle = cleanBlockText(pr.title, 120)
    const url = safeWebhookUrl(review.html_url) ?? safeWebhookUrl(pr.html_url) ?? repoUrl
    const status = state === 'approved' ? 'Approuvée' : state === 'changes_requested' ? 'Modifications demandées' : 'Commentée'
    const color = state === 'approved' ? LEVEL_COLORS.success : state === 'changes_requested' ? LEVEL_COLORS.warning : LEVEL_COLORS.info
    const description = prTitle && body ? `${prTitle}\n\n${body}` : body || prTitle
    const authorObj = review.user && typeof review.user === 'object' ? (review.user as Record<string, unknown>) : null
    const reviewer = cleanBlockText(authorObj?.login, 60) || sender
    return finish({
      title: `${repoName} · PR ${num} ${status}`,
      ...(description ? { description } : {}),
      ...(url ? { url } : {}),
      color,
      ...(reviewer ? { footer: `Par ${reviewer}` } : {}),
      ...(parseTimestamp(review.submitted_at) ? { timestamp: parseTimestamp(review.submitted_at) } : {}),
    })
  }

  if (ev === 'issue_comment') {
    const action = typeof rec.action === 'string' ? rec.action : ''
    const comment = rec.comment && typeof rec.comment === 'object' ? (rec.comment as Record<string, unknown>) : null
    const issue = rec.issue && typeof rec.issue === 'object' ? (rec.issue as Record<string, unknown>) : null
    if (!comment || !issue) return { ok: false, error: 'Missing issue_comment objects' }
    if (action !== 'created') {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const body = cleanBlockText(comment.body, 400)
    if (!body) {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const isPr = !!(issue.pull_request && typeof issue.pull_request === 'object')
    const kind = isPr ? 'PR' : 'Issue'
    const num = typeof issue.number === 'number' ? `#${issue.number}` : kind
    const issueTitle = cleanBlockText(issue.title, 120)
    const url = safeWebhookUrl(comment.html_url) ?? safeWebhookUrl(issue.html_url) ?? repoUrl
    const description = issueTitle ? `${issueTitle}\n\n${body}` : body
    const authorObj = comment.user && typeof comment.user === 'object' ? (comment.user as Record<string, unknown>) : null
    const commenter = cleanBlockText(authorObj?.login, 60) || sender
    return finish({
      title: `${repoName} · ${kind} ${num} Commentée`,
      description,
      ...(url ? { url } : {}),
      color: LEVEL_COLORS.info,
      ...(commenter ? { footer: `Par ${commenter}` } : {}),
      ...(parseTimestamp(comment.created_at) ? { timestamp: parseTimestamp(comment.created_at) } : {}),
    })
  }

  if (ev === 'pull_request_review_comment') {
    const action = typeof rec.action === 'string' ? rec.action : ''
    const comment = rec.comment && typeof rec.comment === 'object' ? (rec.comment as Record<string, unknown>) : null
    const pr = rec.pull_request && typeof rec.pull_request === 'object' ? (rec.pull_request as Record<string, unknown>) : null
    if (!comment || !pr) return { ok: false, error: 'Missing pull_request_review_comment objects' }
    if (action !== 'created') {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const body = cleanBlockText(comment.body, 400)
    if (!body) {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const num = typeof pr.number === 'number' ? `#${pr.number}` : 'PR'
    const prTitle = cleanBlockText(pr.title, 120)
    const path = cleanBlockText(comment.path, 120)
    const rawLine = typeof comment.line === 'number' && Number.isFinite(comment.line)
      ? comment.line
      : typeof comment.original_line === 'number' && Number.isFinite(comment.original_line)
        ? comment.original_line
        : null
    const location = path ? (rawLine && rawLine > 0 ? `${path}:${Math.floor(rawLine)}` : path) : ''
    const header = [prTitle, location].filter(Boolean).join(' · ')
    const description = header ? `${header}\n\n${body}` : body
    const url = safeWebhookUrl(comment.html_url) ?? safeWebhookUrl(pr.html_url) ?? repoUrl
    const authorObj = comment.user && typeof comment.user === 'object' ? (comment.user as Record<string, unknown>) : null
    const commenter = cleanBlockText(authorObj?.login, 60) || sender
    return finish({
      title: `${repoName} · PR ${num} Commentée`,
      description,
      ...(url ? { url } : {}),
      color: LEVEL_COLORS.info,
      ...(commenter ? { footer: `Par ${commenter}` } : {}),
      ...(parseTimestamp(comment.created_at) ? { timestamp: parseTimestamp(comment.created_at) } : {}),
    })
  }

  if (ev === 'workflow_run') {
    const action = typeof rec.action === 'string' ? rec.action : ''
    const run = rec.workflow_run && typeof rec.workflow_run === 'object' ? (rec.workflow_run as Record<string, unknown>) : null
    if (!run || action !== 'completed') {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const name = cleanBlockText(run.name, 100) || 'Workflow'
    const conclusion = cleanBlockText(run.conclusion, 40) || 'completed'
    const branch = cleanBlockText(run.head_branch, 60)
    const url = safeWebhookUrl(run.html_url) ?? repoUrl
    const ok = conclusion === 'success'
    return finish({
      title: `${repoName} · ${name} (${conclusion})`,
      ...(url ? { url } : {}),
      color: ok ? LEVEL_COLORS.success : conclusion === 'cancelled' ? LEVEL_COLORS.warning : LEVEL_COLORS.error,
      fields: [
        ...(branch ? [{ name: 'Branche', value: branch, inline: true }] : []),
        { name: 'Statut', value: conclusion, inline: true },
      ],
      footer: 'GitHub Actions',
    })
  }

  if (ev === 'issues') {
    const action = typeof rec.action === 'string' ? rec.action : ''
    const issue = rec.issue && typeof rec.issue === 'object' ? (rec.issue as Record<string, unknown>) : null
    if (!issue || !['opened', 'closed', 'reopened'].includes(action)) {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const num = typeof issue.number === 'number' ? `#${issue.number}` : 'Issue'
    const title = cleanBlockText(issue.title, 120)
    const url = safeWebhookUrl(issue.html_url) ?? repoUrl
    return finish({
      title: `${repoName} · Issue ${num} (${action})`,
      ...(title ? { description: title } : {}),
      ...(url ? { url } : {}),
      color: action === 'closed' ? 0xA855F7 : LEVEL_COLORS.warning,
      ...(sender ? { footer: `Par ${sender}` } : {}),
    })
  }

  if (ev === 'deployment_status') {
    const dep = rec.deployment_status && typeof rec.deployment_status === 'object' ? (rec.deployment_status as Record<string, unknown>) : null
    if (!dep) return { ok: false, error: 'Missing deployment_status' }
    const state = cleanBlockText(dep.state, 40)
    if (!['success', 'failure', 'error'].includes(state)) {
      return { ok: true, data: { text: '', embeds: [] }, skipped: true }
    }
    const env = cleanBlockText(dep.environment, 60) || 'production'
    const desc = cleanBlockText(dep.description, 240)
    const url = safeWebhookUrl(dep.environment_url ?? dep.target_url) ?? repoUrl
    return finish({
      title: `${repoName} · Déploiement ${env} (${state})`,
      ...(desc ? { description: desc } : {}),
      ...(url ? { url } : {}),
      color: state === 'success' ? LEVEL_COLORS.success : LEVEL_COLORS.error,
      footer: 'GitHub Deployment',
    })
  }

  return { ok: true, data: { text: '', embeds: [] }, skipped: true }
}

/** Format a workflow duration compactly (`42s`, `2m 08s`). */
export function formatWorkflowDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  const rem = s % 60
  return rem > 0 ? `${m}m ${String(rem).padStart(2, '0')}s` : `${m}m`
}

/** One-line plain summary of a workflow embed (used for push alerts, reply snippets, and card badges). */
export function webhookWorkflowSummary(wf: WebhookWorkflow): string {
  if (wf.state === 'failed') {
    const failed = wf.steps.find((s) => s.state === 'failed')
    return failed ? `failed at ${failed.name}` : 'failed'
  }
  const total = wf.steps.reduce((n, s) => n + (s.seconds ?? 0), 0)
  if (wf.state === 'passed') return total > 0 ? `live · ${formatWorkflowDuration(total)}` : 'live'
  if (wf.state === 'cancelled') return total > 0 ? `cancelled · ${formatWorkflowDuration(total)}` : 'cancelled'
  const doneCount = wf.steps.filter((s) => s.state === 'done').length
  const current = wf.steps.find((s) => s.state === 'running')
  return `${doneCount}/${wf.steps.length}${current ? ` · ${current.name}` : ''}`
}

/** One-line plain summary of webhook embeds (for reply snippets, notifications, and search fallback). */
export function webhookEmbedSummary(embeds?: WebhookEmbed[]): string {
  if (!embeds?.length) return ''
  // Never announce a multi-embed failure as a success: prioritize any failed workflow embed first.
  const lead = embeds.find((e) => e.workflow?.state === 'failed') ?? embeds[0]!
  if (lead.workflow) {
    const wfSum = webhookWorkflowSummary(lead.workflow)
    const head = lead.title ? `${lead.title} · ${wfSum}` : wfSum
    return head.replace(/\s+/g, ' ').trim().slice(0, 140)
  }
  return (lead.title || lead.description || lead.fields?.[0]?.value || '').replace(/\s+/g, ' ').trim().slice(0, 140)
}
