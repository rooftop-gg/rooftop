/**
 * Server-side chat translation via any OpenAI-compatible provider (OpenRouter, Ollama, llama.cpp, vLLM).
 *
 * Open-core design:
 * - Zero hardcoded vendor lock-in: configure ROOFTOP_TRANSLATE_URL, ROOFTOP_TRANSLATE_KEY, ROOFTOP_TRANSLATE_MODEL.
 * - Default model on managed OpenRouter: `google/gemma-4-26b-a4b-it` (Apache 2.0 open-weights).
 * - Self-hosted servers without config cleanly report `translate: false` on `/api/info` (UI hides the control).
 * - Self-hosted servers pointing ROOFTOP_TRANSLATE_URL to localhost/127.0.0.1/::1 need no API key.
 *
 * Spend & abuse guardrails:
 * - Persistent bounded SQLite cache (`translate.db`, max 50,000 rows) shared across all users in a room.
 * - In-flight request deduplication so a 50-person room triggers 1 upstream call, not 50.
 * - Persistent per-account daily quota (default 250 uncached calls/day; 600/day for platform staff and
 *   server moderators/admins; optional per-account overrides via ROOFTOP_TRANSLATE_USER_LIMITS=`accountId:limit,...`;
 *   cache hits and non-prose messages are always free, and upstream failures refund daily quota).
 * - Rolling per-account burst cap on uncached calls (default 60/min; 120/min for staff/mods) so client loops cannot drain a daily budget.
 * - Persistent global daily cap (default 10,000 uncached calls/day; overrides never exceed the global cap).
 * - Input length cap (1,000 chars) and strict allowlisted target languages.
 * - An answer the provider cut is refused and never cached, but still counts for the day: it was paid for.
 */
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  normalizeTranslateLang,
  TRANSLATE_GLOBAL_DAILY_LIMIT,
  TRANSLATE_MAX_CHARS,
  TRANSLATE_STAFF_DAILY_LIMIT,
  TRANSLATE_USER_DAILY_LIMIT,
  translateLangInfo,
  type TranslateLang,
} from '../../shared/translate'

export const DEFAULT_TRANSLATE_URL = 'https://openrouter.ai/api/v1/chat/completions'
export const DEFAULT_TRANSLATE_MODEL = 'google/gemma-4-26b-a4b-it'
const DEFAULT_CACHE_MAX_ROWS = 50_000
const DEFAULT_USER_BURST_LIMIT = 60
const DEFAULT_USER_BURST_WINDOW_MS = 60_000
const DEFAULT_BURST_MAX_SCOPES = 4_096
const UPSTREAM_TIMEOUT_MS = 12_000
const QUOTA_RETENTION_DAYS = 14
const ANSWER_TOKENS_MIN = 320
/**
 * Room left for the answer, per character of the message. 1,000 characters of Japanese or Chinese make
 * about 2,500 in English, so some 600 tokens at 4 characters each; models that know a script badly take
 * up to three times that. It is a ceiling: only what is written is paid for.
 */
const ANSWER_TOKENS_PER_CHAR = 2
/** Why a provider says it stopped before the end. Local servers may say nothing, or use words of their own. */
const CUT_SHORT = new Set(['length', 'content_filter', 'error'])

export interface TranslatorOptions {
  /** Data directory where `translate.db` is stored (use `:memory:` in unit tests via `dbPath`). */
  dir?: string
  dbPath?: string
  apiUrl?: string
  apiKey?: string
  model?: string
  disabled?: boolean
  userDailyLimit?: number
  /** Higher daily quota for platform staff and active server moderators/admins (default 600). */
  staffDailyLimit?: number
  /** Optional per-account daily quota overrides keyed by account ID (or ROOFTOP_TRANSLATE_USER_LIMITS env). */
  userDailyLimits?: Record<string, number>
  /** Max uncached upstream calls per user inside `userBurstWindowMs` (default 60/min). */
  userBurstLimit?: number
  userBurstWindowMs?: number
  /** Max distinct scopes retained in the in-memory burst tracker (default 4,096). */
  burstMaxScopes?: number
  globalDailyLimit?: number
  maxChars?: number
  cacheMaxRows?: number
  /** Override fetch for deterministic tests. */
  fetchImpl?: typeof fetch
  /** Optional clock override for quota-day tests. */
  now?: () => number
  /** Optional usage telemetry hook (`cache` | `api` | `quota` | `error`). */
  onUsage?: (kind: 'cache' | 'api' | 'quota' | 'error') => void
}

export interface TranslateSuccess {
  text: string
  targetLang: TranslateLang
  cached: boolean
  sameLanguage?: boolean
}

export interface TranslateHandleOptions {
  /** True for platform staff/owners and server moderators/admins (grants `staffDailyLimit` and 2x burst headroom). */
  elevated?: boolean
}

export interface Translator {
  enabled(): boolean
  handle(request: Request, who: string, handleOptions?: TranslateHandleOptions): Promise<Response>
  stats(day?: string): { requests: number; cacheHits: number; apiCalls: number; quotaBlocks: number; errors: number; cachedRows: number; trackedBurstScopes: number }
  close(): void
}

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Max-Age': '86400',
  'Cache-Control': 'no-store',
}

function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    const host = u.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

function isOpenRouterUrl(raw: string): boolean {
  try {
    const u = new URL(raw)
    return u.hostname === 'openrouter.ai' || u.hostname.endsWith('.openrouter.ai')
  } catch {
    return false
  }
}

function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10)
}

const NON_PROSE_URL_RE = /https?:\/\/\S+|\bwww\.\S+/gi
const NON_PROSE_MENTION_RE = /@[\p{L}\p{N}_.-]{2,32}/gu
const ANY_LETTER_RE = /\p{L}/u

/** True when text has zero translatable letters (pure URLs, @mentions, emojis, digits, punctuation). */
function hasNoTranslatableText(raw: string): boolean {
  const stripped = raw
    .replace(NON_PROSE_URL_RE, ' ')
    .replace(NON_PROSE_MENTION_RE, ' ')
    .trim()
  return !stripped || !ANY_LETTER_RE.test(stripped)
}

function answerTokens(text: string): number {
  return Math.max(ANSWER_TOKENS_MIN, text.length * ANSWER_TOKENS_PER_CHAR)
}

function cleanTranslatedOutput(raw: string): string {
  return raw
    .replace(/^["«“]|["»”]$/g, '')
    .replace(/^(Translation|Traduction)\s*:\s*/i, '')
    .trim()
}

function positiveInt(raw: number | undefined, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback
}

function envPositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/**
 * Parse per-account daily limits from `ROOFTOP_TRANSLATE_USER_LIMITS` (`accountId:limit,accountId2:limit`)
 * or an explicit record. Invalid or non-positive entries are ignored; stored in a Map to avoid prototype keys.
 */
function parseUserDailyLimits(
  explicit: Record<string, number> | undefined,
  envRaw: string | undefined,
): Map<string, number> {
  const out = new Map<string, number>()
  if (explicit !== undefined) {
    for (const [k, v] of Object.entries(explicit)) {
      const id = k.trim()
      if (!id || typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) continue
      out.set(id, v)
    }
    return out
  }
  if (!envRaw) return out
  for (const part of envRaw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const sep = trimmed.lastIndexOf(':')
    if (sep <= 0) continue
    const id = trimmed.slice(0, sep).trim()
    const rawLimit = trimmed.slice(sep + 1).trim()
    if (!id || !/^\d+$/.test(rawLimit)) continue
    const limit = Number(rawLimit)
    if (!Number.isSafeInteger(limit) || limit <= 0) continue
    out.set(id, limit)
  }
  return out
}

function resolveConfig(options: TranslatorOptions): {
  enabled: boolean
  apiUrl: string
  apiKey: string
  model: string
  userDailyLimit: number
  staffDailyLimit: number
  userDailyLimits: Map<string, number>
  userBurstLimit: number
  userBurstWindowMs: number
  burstMaxScopes: number
  globalDailyLimit: number
  maxChars: number
  cacheMaxRows: number
} {
  const disabled = options.disabled ?? (process.env.ROOFTOP_TRANSLATE_DISABLED === '1' || process.env.ROOFTOP_TRANSLATE_DISABLED === 'true')
  const explicitUrl = (options.apiUrl ?? process.env.ROOFTOP_TRANSLATE_URL ?? '').trim()
  const apiUrl = explicitUrl || DEFAULT_TRANSLATE_URL
  const explicitKey = (options.apiKey ?? process.env.ROOFTOP_TRANSLATE_KEY ?? '').trim()
  const fallbackOpenRouterKey = (!explicitUrl || isOpenRouterUrl(apiUrl))
    ? (process.env.OPENROUTER_API_KEY ?? '').trim()
    : ''
  const apiKey = explicitKey || fallbackOpenRouterKey
  const model = (options.model ?? process.env.ROOFTOP_TRANSLATE_MODEL ?? '').trim() || DEFAULT_TRANSLATE_MODEL
  const enabled = !disabled && (apiKey.length > 0 || (explicitUrl.length > 0 && isLoopbackUrl(apiUrl)))
  return {
    enabled,
    apiUrl,
    apiKey,
    model,
    userDailyLimit: positiveInt(options.userDailyLimit, envPositiveInt(process.env.ROOFTOP_TRANSLATE_USER_DAILY_LIMIT, TRANSLATE_USER_DAILY_LIMIT)),
    staffDailyLimit: positiveInt(options.staffDailyLimit, envPositiveInt(process.env.ROOFTOP_TRANSLATE_STAFF_DAILY_LIMIT, TRANSLATE_STAFF_DAILY_LIMIT)),
    userDailyLimits: parseUserDailyLimits(options.userDailyLimits, process.env.ROOFTOP_TRANSLATE_USER_LIMITS),
    userBurstLimit: positiveInt(options.userBurstLimit, envPositiveInt(process.env.ROOFTOP_TRANSLATE_USER_BURST_LIMIT, DEFAULT_USER_BURST_LIMIT)),
    userBurstWindowMs: positiveInt(options.userBurstWindowMs, DEFAULT_USER_BURST_WINDOW_MS),
    burstMaxScopes: positiveInt(options.burstMaxScopes, DEFAULT_BURST_MAX_SCOPES),
    globalDailyLimit: positiveInt(options.globalDailyLimit, envPositiveInt(process.env.ROOFTOP_TRANSLATE_GLOBAL_DAILY_LIMIT, TRANSLATE_GLOBAL_DAILY_LIMIT)),
    maxChars: positiveInt(options.maxChars, envPositiveInt(process.env.ROOFTOP_TRANSLATE_MAX_CHARS, TRANSLATE_MAX_CHARS)),
    cacheMaxRows: Math.max(10, options.cacheMaxRows ?? DEFAULT_CACHE_MAX_ROWS),
  }
}

export function openTranslator(options: TranslatorOptions = {}): Translator {
  const fetchImpl = options.fetchImpl ?? fetch
  const nowFn = options.now ?? (() => Date.now())
  const dbPath = options.dbPath ?? (options.dir ? (mkdirSync(options.dir, { recursive: true }), join(options.dir, 'translate.db')) : ':memory:')
  const db = new Database(dbPath)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;')
  db.exec(`
    CREATE TABLE IF NOT EXISTS translations (
      cache_key TEXT PRIMARY KEY,
      target_lang TEXT NOT NULL,
      translated TEXT NOT NULL,
      model TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_translations_created ON translations(created_at);
    CREATE TABLE IF NOT EXISTS translate_quota (
      day TEXT NOT NULL,
      scope TEXT NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, scope)
    );
    CREATE TABLE IF NOT EXISTS translate_stats (
      day TEXT PRIMARY KEY,
      requests INTEGER NOT NULL DEFAULT 0,
      cache_hits INTEGER NOT NULL DEFAULT 0,
      api_calls INTEGER NOT NULL DEFAULT 0,
      quota_blocks INTEGER NOT NULL DEFAULT 0,
      errors INTEGER NOT NULL DEFAULT 0
    );
  `)

  const qGetCache = db.query<{ translated: string; model: string }, [string]>(
    'SELECT translated, model FROM translations WHERE cache_key = ?',
  )
  const qPutCache = db.query(
    'INSERT OR REPLACE INTO translations (cache_key, target_lang, translated, model, created_at) VALUES (?, ?, ?, ?, ?)',
  )
  const qCountCache = db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM translations')
  const qPruneCache = db.query(
    'DELETE FROM translations WHERE cache_key IN (SELECT cache_key FROM translations ORDER BY created_at ASC LIMIT ?)',
  )
  const qGetQuota = db.query<{ count: number }, [string, string]>(
    'SELECT count FROM translate_quota WHERE day = ? AND scope = ?',
  )
  const qIncQuota = db.query(
    'INSERT INTO translate_quota (day, scope, count) VALUES (?, ?, 1) ON CONFLICT(day, scope) DO UPDATE SET count = count + 1',
  )
  const qDecQuota = db.query(
    'UPDATE translate_quota SET count = MAX(0, count - 1) WHERE day = ? AND scope = ?',
  )
  const qPruneQuota = db.query('DELETE FROM translate_quota WHERE day < ?')
  const qBumpStat = db.query(`
    INSERT INTO translate_stats (day, requests, cache_hits, api_calls, quota_blocks, errors)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET
      requests = requests + excluded.requests,
      cache_hits = cache_hits + excluded.cache_hits,
      api_calls = api_calls + excluded.api_calls,
      quota_blocks = quota_blocks + excluded.quota_blocks,
      errors = errors + excluded.errors
  `)
  const qReadStat = db.query<{ requests: number; cache_hits: number; api_calls: number; quota_blocks: number; errors: number }, [string]>(
    'SELECT requests, cache_hits, api_calls, quota_blocks, errors FROM translate_stats WHERE day = ?',
  )

  const inFlight = new Map<string, Promise<{ text: string; model: string } | { error: string; status: number }>>()
  const burstHits = new Map<string, number[]>()
  let lastPruneDay = ''

  const pruneBurstEntries = (hits: number[], cutoff: number): number[] => {
    let firstValid = 0
    while (firstValid < hits.length && hits[firstValid]! <= cutoff) firstValid += 1
    return firstValid === 0 ? hits : hits.slice(firstValid)
  }

  const checkBurst = (userScope: string, nowMs: number, limit: number, windowMs: number): number | null => {
    const existing = burstHits.get(userScope)
    if (!existing) return null
    const active = pruneBurstEntries(existing, nowMs - windowMs)
    if (active.length === 0) {
      burstHits.delete(userScope)
      return null
    }
    if (active !== existing) burstHits.set(userScope, active)
    if (active.length < limit) return null
    const maxSec = Math.max(1, Math.ceil(windowMs / 1000))
    const waitMs = active[active.length - limit]! + windowMs - nowMs
    return Math.max(1, Math.min(maxSec, Math.ceil(waitMs / 1000)))
  }

  const recordBurst = (userScope: string, nowMs: number, windowMs: number, maxScopes: number): void => {
    const cutoff = nowMs - windowMs
    const existing = burstHits.get(userScope)
    const active = existing ? pruneBurstEntries(existing, cutoff) : []
    active.push(nowMs)
    burstHits.delete(userScope)
    burstHits.set(userScope, active)
    if (burstHits.size > maxScopes) {
      for (const [k, list] of burstHits) {
        if (list.length === 0 || list[list.length - 1]! <= cutoff) burstHits.delete(k)
        if (burstHits.size <= maxScopes) break
      }
      while (burstHits.size > maxScopes) {
        const oldestKey = burstHits.keys().next().value
        if (!oldestKey) break
        burstHits.delete(oldestKey)
      }
    }
  }

  const bump = (day: string, fields: { req?: number; hit?: number; api?: number; quota?: number; err?: number }) => {
    qBumpStat.run(day, fields.req ?? 0, fields.hit ?? 0, fields.api ?? 0, fields.quota ?? 0, fields.err ?? 0)
  }

  const pruneBounded = (day: string, maxRows: number) => {
    const count = qCountCache.get()?.n ?? 0
    if (count > maxRows) {
      const excess = count - Math.floor(maxRows * 0.9)
      if (excess > 0) qPruneCache.run(excess)
    }
    if (lastPruneDay !== day) {
      lastPruneDay = day
      const cutoff = utcDay(nowFn() - QUOTA_RETENTION_DAYS * 86_400_000)
      qPruneQuota.run(cutoff)
    }
  }

  type QuotaVerdict =
    | { status: 'ok' }
    | { status: 'quota_global' | 'quota_user' }
    | { status: 'quota_burst'; retryAfter: number }

  const reserveQuota = db.transaction((
    day: string,
    userScope: string,
    userLimit: number,
    globalLimit: number,
    nowMs: number,
    burstLimit: number,
    burstWindowMs: number,
  ): QuotaVerdict => {
    const g = qGetQuota.get(day, 'global')?.count ?? 0
    if (g >= globalLimit) return { status: 'quota_global' }
    const u = qGetQuota.get(day, userScope)?.count ?? 0
    if (u >= userLimit) return { status: 'quota_user' }
    const retryAfter = checkBurst(userScope, nowMs, burstLimit, burstWindowMs)
    if (retryAfter !== null) return { status: 'quota_burst', retryAfter }
    qIncQuota.run(day, 'global')
    qIncQuota.run(day, userScope)
    return { status: 'ok' }
  })

  const refundDailyQuota = db.transaction((day: string, userScope: string) => {
    qDecQuota.run(day, 'global')
    qDecQuota.run(day, userScope)
  })

  const callUpstream = async (
    cfg: ReturnType<typeof resolveConfig>,
    text: string,
    targetLang: TranslateLang,
  ): Promise<{ text: string; model: string } | { error: string; status: number }> => {
    const langInfo = translateLangInfo(targetLang)!
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`
    if (isOpenRouterUrl(cfg.apiUrl)) {
      headers['HTTP-Referer'] = 'https://rooftop.gg'
      headers['X-Title'] = 'Rooftop Chat Translation'
    }
    const payload: Record<string, unknown> = {
      model: cfg.model,
      temperature: 0.2,
      max_tokens: answerTokens(text),
      messages: [
        {
          role: 'system',
          content: `You are a live chat translator. Translate the message into natural, idiomatic ${langInfo.english} matching casual chat and gaming slang. Always translate all words accurately, including actions inside *...* and side notes inside (( ... )), while keeping the delimiters *...*, (( ... )), @mentions, URLs, and emojis intact. If the message is already in ${langInfo.english}, return it unchanged. Output ONLY the translated message, nothing else.`,
        },
        {
          role: 'user',
          content: `Translate to ${langInfo.english}:\n${text}`,
        },
      ],
    }
    if (isOpenRouterUrl(cfg.apiUrl)) {
      payload.reasoning = { enabled: false }
    }
    let resp: Response
    try {
      resp = await fetchImpl(cfg.apiUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      })
    } catch {
      return { error: 'upstream_timeout', status: 502 }
    }
    if (!resp.ok) {
      return { error: resp.status === 429 ? 'upstream_limit' : 'upstream_error', status: resp.status === 429 ? 429 : 502 }
    }
    const data = (await resp.json().catch(() => null)) as { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown }> } | null
    if (CUT_SHORT.has(String(data?.choices?.[0]?.finish_reason))) return { error: 'upstream_cut', status: 502 }
    const raw = typeof data?.choices?.[0]?.message?.content === 'string' ? data.choices[0].message.content : ''
    const out = cleanTranslatedOutput(raw)
    if (!out) return { error: 'upstream_empty', status: 502 }
    return { text: out, model: cfg.model }
  }

  return {
    enabled(): boolean {
      return resolveConfig(options).enabled
    },

    async handle(request: Request, who: string, handleOptions?: TranslateHandleOptions): Promise<Response> {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
      if (request.method !== 'POST') return Response.json({ error: 'method' }, { status: 405, headers: CORS })

      const cfg = resolveConfig(options)
      if (!cfg.enabled) return Response.json({ error: 'unconfigured' }, { status: 503, headers: CORS })

      let body: { text?: unknown; targetLang?: unknown }
      try {
        const raw = await request.text()
        if (raw.length > cfg.maxChars * 4 + 256) return Response.json({ error: 'too_long' }, { status: 413, headers: CORS })
        body = JSON.parse(raw) as { text?: unknown; targetLang?: unknown }
      } catch {
        return Response.json({ error: 'bad_json' }, { status: 400, headers: CORS })
      }

      const targetLang = normalizeTranslateLang(typeof body.targetLang === 'string' ? body.targetLang : '')
      if (!targetLang) return Response.json({ error: 'bad_lang' }, { status: 400, headers: CORS })

      const rawText = typeof body.text === 'string' ? body.text.trim() : ''
      if (!rawText) return Response.json({ error: 'empty' }, { status: 400, headers: CORS })
      if (rawText.length > cfg.maxChars) return Response.json({ error: 'too_long' }, { status: 413, headers: CORS })

      const nowMs = nowFn()
      const day = utcDay(nowMs)

      // 0. Non-prose input (URLs, @mentions, emojis, digits, punctuation only): instant, zero upstream/quota cost
      if (hasNoTranslatableText(rawText)) {
        bump(day, { req: 1, hit: 1 })
        options.onUsage?.('cache')
        return Response.json(
          { text: rawText, targetLang, cached: true, sameLanguage: true } satisfies TranslateSuccess,
          { headers: CORS },
        )
      }

      const normalizedForCache = rawText.normalize('NFC').replace(/\s+/g, ' ')
      // Long messages once had room for 320 tokens whatever their length: what was kept then may be cut, so it is left behind.
      const whole = answerTokens(normalizedForCache) > ANSWER_TOKENS_MIN ? 'whole\0' : ''
      const cacheKey = createHash('sha256').update(`${whole}${targetLang}\0${normalizedForCache}`).digest('hex')

      // 1. Permanent SQLite cache hit: instant, free, never consumes daily quota
      const cached = qGetCache.get(cacheKey)
      if (cached) {
        bump(day, { req: 1, hit: 1 })
        options.onUsage?.('cache')
        return Response.json(
          {
            text: cached.translated,
            targetLang,
            cached: true,
            sameLanguage: cached.translated.trim().toLowerCase() === rawText.toLowerCase(),
          } satisfies TranslateSuccess,
          { headers: CORS },
        )
      }

      // 2. Join an in-flight identical request (e.g. 20 people in the same room) without double-billing
      const pending = inFlight.get(cacheKey)
      if (pending) {
        const shared = await pending
        if ('error' in shared) {
          bump(day, { req: 1, err: 1 })
          return Response.json({ error: shared.error }, { status: shared.status, headers: CORS })
        }
        bump(day, { req: 1, hit: 1 })
        options.onUsage?.('cache')
        return Response.json(
          {
            text: shared.text,
            targetLang,
            cached: true,
            sameLanguage: shared.text.trim().toLowerCase() === rawText.toLowerCase(),
          } satisfies TranslateSuccess,
          { headers: CORS },
        )
      }

      // 3. Enforce persistent per-user/global daily quotas and per-user rolling burst cap before touching upstream
      const accountKey = (who || 'anon').slice(0, 120)
      const userScope = `u:${accountKey}`
      const elevated = Boolean(handleOptions?.elevated)
      const overrideLimit = who ? cfg.userDailyLimits.get(accountKey) : undefined
      const baseDailyLimit = elevated ? Math.max(cfg.staffDailyLimit, cfg.userDailyLimit) : cfg.userDailyLimit
      const effectiveUserLimit = Math.min(overrideLimit ?? baseDailyLimit, cfg.globalDailyLimit)
      const effectiveBurstLimit = elevated ? cfg.userBurstLimit * 2 : cfg.userBurstLimit
      const verdict = reserveQuota(
        day,
        userScope,
        effectiveUserLimit,
        cfg.globalDailyLimit,
        nowMs,
        effectiveBurstLimit,
        cfg.userBurstWindowMs,
      )
      if (verdict.status !== 'ok') {
        bump(day, { req: 1, quota: 1 })
        options.onUsage?.('quota')
        if (verdict.status === 'quota_burst') {
          return Response.json(
            { error: 'quota_user', reason: 'burst', retryAfter: verdict.retryAfter },
            { status: 429, headers: { ...CORS, 'Retry-After': String(verdict.retryAfter) } },
          )
        }
        return Response.json({ error: verdict.status }, { status: 429, headers: CORS })
      }
      recordBurst(userScope, nowMs, cfg.userBurstWindowMs, cfg.burstMaxScopes)

      const work = callUpstream(cfg, rawText, targetLang)
      inFlight.set(cacheKey, work)
      try {
        const result = await work
        if ('error' in result) {
          if (result.error !== 'upstream_cut') refundDailyQuota(day, userScope)
          bump(day, { req: 1, api: 1, err: 1 })
          options.onUsage?.('error')
          return Response.json({ error: result.error }, { status: result.status, headers: CORS })
        }
        qPutCache.run(cacheKey, targetLang, result.text, result.model, nowFn())
        pruneBounded(day, cfg.cacheMaxRows)
        bump(day, { req: 1, api: 1 })
        options.onUsage?.('api')
        return Response.json(
          {
            text: result.text,
            targetLang,
            cached: false,
            sameLanguage: result.text.trim().toLowerCase() === rawText.toLowerCase(),
          } satisfies TranslateSuccess,
          { headers: CORS },
        )
      } finally {
        inFlight.delete(cacheKey)
      }
    },

    stats(day?: string) {
      const d = day ?? utcDay(nowFn())
      const row = qReadStat.get(d)
      const cachedRows = qCountCache.get()?.n ?? 0
      return {
        requests: row?.requests ?? 0,
        cacheHits: row?.cache_hits ?? 0,
        apiCalls: row?.api_calls ?? 0,
        quotaBlocks: row?.quota_blocks ?? 0,
        errors: row?.errors ?? 0,
        cachedRows,
        trackedBurstScopes: burstHits.size,
      }
    },

    close(): void {
      db.close()
    },
  }
}
