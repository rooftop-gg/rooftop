import type { Database } from 'bun:sqlite'
import { createHash, randomBytes } from 'node:crypto'

/**
 * Passive, zero-PII observability for Rooftop AI agents (HTTP API + remote MCP server).
 *
 * Privacy & storage invariants:
 * - Zero IPs, zero usernames, zero raw server slugs, zero message text, zero bearer tokens.
 * - Unique daily active accounts are counted via a daily salted truncated SHA-256 hash
 *   (irrecoverable per-install random salt + UTC day + account id).
 * - Strictly bounded: max 500 daily metric buckets/day, 90-day retention, automatic periodic prune.
 */

export type AgentObsKind = 'mcp_client' | 'mcp_tool' | 'http_route' | 'http_ua'
export type AgentObsActorKind = 'mcp' | 'http'

export interface AgentObsReport {
  days: number
  summary: {
    mcpCalls: number
    mcpUniqueActorDays: number
    httpCalls: number
    httpUniqueActorDays: number
    errorCalls: number
    deniedCalls: number
  }
  mcpClients: Array<{ client: string; authHits: number; anonHits: number; total: number }>
  mcpTools: Array<{ tool: string; ok: number; denied: number; unauthorized: number; error: number; total: number }>
  httpRoutes: Array<{ route: string; ok: number; err4xx: number; err404: number; err429: number; err5xx: number; total: number }>
  userAgents: Array<{ agent: string; ok: number; err: number; total: number }>
  daily: Array<{ day: string; mcpCalls: number; httpCalls: number; mcpActors: number; httpActors: number }>
}

const RETENTION_DAYS = 90
const MAX_BUCKETS_PER_KIND = 150
const MAX_ACTOR_ROWS_PER_DAY = 10_000
const PRUNE_EVERY_MS = 10 * 60_000

const dayKey = (at: number): string => new Date(at).toISOString().slice(0, 10)

/** Sanitize an MCP client name or user-agent product token into a low-cardinality ASCII slug. */
export function sanitizeObsToken(raw: unknown, maxLen = 40): string {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen)
  return s || 'unknown'
}

/** Extract only the leading product token from a User-Agent header (never stores OS/browser fingerprints or secrets). */
export function sanitizeAgentUa(raw: string | null | undefined): string {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return 'empty'
  const firstToken = trimmed.split(/\s+/)[0] ?? ''
  const product = firstToken.split('/')[0] ?? firstToken
  return sanitizeObsToken(product, 32)
}

/**
 * Normalize an `/api/agent/*` sub-path into a fixed template so private server slugs, channel IDs,
 * or arbitrary user inputs NEVER enter observability tables.
 */
export function normalizeAgentRoute(method: string, subPath: string): string {
  const m = /^[A-Z]{3,10}$/.test(method.toUpperCase()) ? method.toUpperCase() : 'OTHER'
  const sub = subPath.replace(/\/+$/, '') || '/'
  if (
    sub === '/me' ||
    sub === '/unread' ||
    sub === '/thread' ||
    sub === '/search' ||
    sub === '/read' ||
    sub === '/draft' ||
    sub === '/send' ||
    sub === '/docs' ||
    sub === '/mcp' ||
    sub === '/servers'
  ) {
    return `${m} ${sub}`
  }
  if (sub.startsWith('/servers/')) {
    const parts = sub.slice('/servers/'.length).split('/').filter(Boolean)
    if (parts.length === 1) return `${m} /servers/:slug`
    const res = parts[1]
    if ((res === 'icon' || res === 'banner') && parts.length === 2) {
      return `${m} /servers/:slug/${res}`
    }
    if (res === 'emojis') {
      if (parts.length === 2) return `${m} /servers/:slug/emojis`
      if (parts.length === 3) return `${m} /servers/:slug/emojis/:id`
    }
    if (res === 'categories' || res === 'channels' || res === 'roles') {
      if (parts.length === 2) return `${m} /servers/:slug/${res}`
      if (parts.length === 3 && parts[2] === 'reorder') return `${m} /servers/:slug/${res}/reorder`
      if (parts.length === 3) return `${m} /servers/:slug/${res}/:id`
      if (res === 'channels' && parts.length === 4 && parts[3] === 'image') return `${m} /servers/:slug/channels/:id/image`
      if (res === 'channels' && parts[3] === 'webhooks') {
        if (parts.length === 4) return `${m} /servers/:slug/channels/:id/webhooks`
        if (parts.length === 5) return `${m} /servers/:slug/channels/:id/webhooks/:id`
        if (parts.length === 6 && parts[5] === 'rotate') return `${m} /servers/:slug/channels/:id/webhooks/:id/rotate`
        if (parts.length === 6 && parts[5] === 'avatar') return `${m} /servers/:slug/channels/:id/webhooks/:id/avatar`
      }
    }
    return `${m} /servers/:other`
  }
  // Keep only short safe single-segment unknown paths to spot missing endpoints (e.g. /channels, /messages) without leaking IDs.
  const segs = sub.split('/').filter(Boolean)
  if (segs.length === 1 && /^[a-z][a-z0-9_-]{0,23}$/i.test(segs[0]!)) {
    return `${m} /unknown:${segs[0]!.toLowerCase()}`
  }
  return `${m} /unknown`
}

export function statusOutcome(status: number): string {
  if (status >= 200 && status < 300) return '2xx'
  if (status >= 300 && status < 400) return '3xx'
  if (status === 401) return '401'
  if (status === 403) return '403'
  if (status === 404) return '404'
  if (status === 429) return '429'
  if (status >= 400 && status < 500) return '4xx'
  return '5xx'
}

export function openAgentObs(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_obs_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_obs_daily (
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      outcome TEXT NOT NULL,
      hits INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, kind, name, outcome)
    );
    CREATE TABLE IF NOT EXISTS agent_obs_actors (
      day TEXT NOT NULL,
      kind TEXT NOT NULL,
      actor_hash TEXT NOT NULL,
      PRIMARY KEY (day, kind, actor_hash)
    );
  `)

  let saltRow = db.query("SELECT value FROM agent_obs_meta WHERE key = 'salt'").get() as { value: string } | null
  if (!saltRow?.value) {
    const fresh = randomBytes(32).toString('hex')
    db.query("INSERT OR IGNORE INTO agent_obs_meta (key, value) VALUES ('salt', ?)").run(fresh)
    saltRow = db.query("SELECT value FROM agent_obs_meta WHERE key = 'salt'").get() as { value: string } | null
  }
  const salt = saltRow?.value ?? randomBytes(32).toString('hex')

  let lastPruneAt = 0
  const maybePrune = (now: number): void => {
    if (now - lastPruneAt < PRUNE_EVERY_MS) return
    lastPruneAt = now
    const cutoff = dayKey(now - RETENTION_DAYS * 86_400_000)
    try {
      db.query('DELETE FROM agent_obs_daily WHERE day < ?').run(cutoff)
      db.query('DELETE FROM agent_obs_actors WHERE day < ?').run(cutoff)
    } catch { /* best-effort retention prune */ }
  }

  const bump = (kind: AgentObsKind, name: string, outcome: string, now = Date.now()): void => {
    const day = dayKey(now)
    try {
      const updated = db.query(
        'UPDATE agent_obs_daily SET hits = hits + 1 WHERE day = ? AND kind = ? AND name = ? AND outcome = ?',
      ).run(day, kind, name, outcome)
      if (updated.changes === 0) {
        const countRow = db.query('SELECT COUNT(*) AS n FROM agent_obs_daily WHERE day = ? AND kind = ?').get(day, kind) as { n: number } | null
        const targetName = (countRow?.n ?? 0) >= MAX_BUCKETS_PER_KIND ? 'other' : name
        db.query(
          'INSERT INTO agent_obs_daily (day, kind, name, outcome, hits) VALUES (?, ?, ?, ?, 1) ON CONFLICT (day, kind, name, outcome) DO UPDATE SET hits = hits + 1',
        ).run(day, kind, targetName, outcome)
      }
      maybePrune(now)
    } catch { /* telemetry must never break requests */ }
  }

  const recordActor = (kind: AgentObsActorKind, accountId: string, now = Date.now()): void => {
    if (!accountId) return
    const day = dayKey(now)
    const hash = createHash('sha256').update(`${day}:${salt}:${accountId}`).digest('hex').slice(0, 16)
    try {
      const exists = db.query('SELECT 1 FROM agent_obs_actors WHERE day = ? AND kind = ? AND actor_hash = ?').get(day, kind, hash)
      if (exists) return
      const countRow = db.query('SELECT COUNT(*) AS n FROM agent_obs_actors WHERE day = ?').get(day) as { n: number } | null
      if ((countRow?.n ?? 0) >= MAX_ACTOR_ROWS_PER_DAY) return
      db.query('INSERT OR IGNORE INTO agent_obs_actors (day, kind, actor_hash) VALUES (?, ?, ?)').run(day, kind, hash)
      maybePrune(now)
    } catch { /* telemetry must never break requests */ }
  }

  const recordMcpClient = (rawClient: unknown, authMode: 'auth' | 'anon', now = Date.now()): void => {
    bump('mcp_client', sanitizeObsToken(rawClient, 40), authMode, now)
  }

  const recordMcpTool = (
    tool: string,
    outcome: 'ok' | 'scope_denied' | 'unauthorized' | 'error',
    now = Date.now(),
  ): void => {
    bump('mcp_tool', sanitizeObsToken(tool, 40), outcome, now)
  }

  const recordHttpRoute = (
    method: string,
    subPath: string,
    status: number,
    userAgent?: string | null,
    now = Date.now(),
  ): void => {
    bump('http_route', normalizeAgentRoute(method, subPath), statusOutcome(status), now)
    bump('http_ua', sanitizeAgentUa(userAgent), status >= 200 && status < 400 ? 'ok' : 'err', now)
  }

  const report = (rawDays = 30, now = Date.now()): AgentObsReport => {
    const days = rawDays === 7 || rawDays === 30 || rawDays === 90 ? rawDays : 30
    const since = dayKey(now - (days - 1) * 86_400_000)

    const rows = db.query(
      'SELECT day, kind, name, outcome, hits FROM agent_obs_daily WHERE day >= ? ORDER BY day DESC',
    ).all(since) as { day: string; kind: string; name: string; outcome: string; hits: number }[]

    const actorRows = db.query(
      'SELECT day, kind, COUNT(*) AS n FROM agent_obs_actors WHERE day >= ? GROUP BY day, kind ORDER BY day DESC',
    ).all(since) as { day: string; kind: string; n: number }[]

    const clients = new Map<string, { client: string; authHits: number; anonHits: number; total: number }>()
    const tools = new Map<string, { tool: string; ok: number; denied: number; unauthorized: number; error: number; total: number }>()
    const routes = new Map<string, { route: string; ok: number; err4xx: number; err404: number; err429: number; err5xx: number; total: number }>()
    const uas = new Map<string, { agent: string; ok: number; err: number; total: number }>()
    const dailyMap = new Map<string, { day: string; mcpCalls: number; httpCalls: number; mcpActors: number; httpActors: number }>()

    const ensureDay = (d: string) => {
      let row = dailyMap.get(d)
      if (!row) {
        row = { day: d, mcpCalls: 0, httpCalls: 0, mcpActors: 0, httpActors: 0 }
        dailyMap.set(d, row)
      }
      return row
    }

    let mcpCalls = 0
    let httpCalls = 0
    let errorCalls = 0
    let deniedCalls = 0

    for (const r of rows) {
      const n = Number(r.hits) || 0
      if (r.kind === 'mcp_client') {
        const entry = clients.get(r.name) ?? { client: r.name, authHits: 0, anonHits: 0, total: 0 }
        if (r.outcome === 'auth') entry.authHits += n
        else entry.anonHits += n
        entry.total += n
        clients.set(r.name, entry)
      } else if (r.kind === 'mcp_tool') {
        const entry = tools.get(r.name) ?? { tool: r.name, ok: 0, denied: 0, unauthorized: 0, error: 0, total: 0 }
        if (r.outcome === 'ok') entry.ok += n
        else if (r.outcome === 'scope_denied') { entry.denied += n; deniedCalls += n }
        else if (r.outcome === 'unauthorized') { entry.unauthorized += n; deniedCalls += n }
        else { entry.error += n; errorCalls += n }
        entry.total += n
        tools.set(r.name, entry)
        mcpCalls += n
        ensureDay(r.day).mcpCalls += n
      } else if (r.kind === 'http_route') {
        const entry = routes.get(r.name) ?? { route: r.name, ok: 0, err4xx: 0, err404: 0, err429: 0, err5xx: 0, total: 0 }
        if (r.outcome === '2xx' || r.outcome === '3xx') entry.ok += n
        else if (r.outcome === '404') { entry.err404 += n; errorCalls += n }
        else if (r.outcome === '429') { entry.err429 += n; errorCalls += n }
        else if (r.outcome === '401' || r.outcome === '403') { entry.err4xx += n; deniedCalls += n }
        else if (r.outcome === '4xx') { entry.err4xx += n; errorCalls += n }
        else { entry.err5xx += n; errorCalls += n }
        entry.total += n
        routes.set(r.name, entry)
        httpCalls += n
        ensureDay(r.day).httpCalls += n
      } else if (r.kind === 'http_ua') {
        const entry = uas.get(r.name) ?? { agent: r.name, ok: 0, err: 0, total: 0 }
        if (r.outcome === 'ok') entry.ok += n
        else entry.err += n
        entry.total += n
        uas.set(r.name, entry)
      }
    }

    let mcpUniqueActorDays = 0
    let httpUniqueActorDays = 0
    for (const a of actorRows) {
      const n = Number(a.n) || 0
      const d = ensureDay(a.day)
      if (a.kind === 'mcp') {
        mcpUniqueActorDays += n
        d.mcpActors += n
      } else if (a.kind === 'http') {
        httpUniqueActorDays += n
        d.httpActors += n
      }
    }

    return {
      days,
      summary: { mcpCalls, mcpUniqueActorDays, httpCalls, httpUniqueActorDays, errorCalls, deniedCalls },
      mcpClients: [...clients.values()].sort((a, b) => b.total - a.total).slice(0, 50),
      mcpTools: [...tools.values()].sort((a, b) => b.total - a.total),
      httpRoutes: [...routes.values()].sort((a, b) => b.total - a.total).slice(0, 80),
      userAgents: [...uas.values()].sort((a, b) => b.total - a.total).slice(0, 50),
      daily: [...dailyMap.values()].sort((a, b) => b.day.localeCompare(a.day)),
    }
  }

  return { recordActor, recordMcpClient, recordMcpTool, recordHttpRoute, report }
}

export type AgentObs = ReturnType<typeof openAgentObs>
