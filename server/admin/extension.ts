import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { Asked, rawJson } from './answers/http'
import type { Caller } from './door'
import type { Office } from './types'

export type JsonResponder = typeof rawJson

export interface FeedbackSubmission {
  id: string
  source?: string
  authorName?: string
  author?: string
  text?: string
  view?: string
  version?: string
  platform?: string
  size?: string
  viewerUrl?: string
  shotUrl?: string
  diagnostics?: string
  spoken?: boolean
  at?: number
}

export interface AccountFeedbackEntry {
  id: string
  text: string
  status: 'open' | 'backlog' | 'todo' | 'in_progress' | 'done' | 'wontfix'
  created: number
  messages: Array<{ direction: 'in' | 'out'; author_name: string; text: string; created: number }>
}

export interface AnsweredAccountFeedback {
  viewer_url: string
  view: string
  version: string
  platform: string
}

export interface IncidentReportInput {
  where: string
  message: string
  system: string
  version: string
  clientIp: string
  now?: number
}

export type IncidentStream = 'user_fault' | 'tech_anomaly' | 'normal_event'

export interface AdminIncidentResult {
  fingerprint: string
  stream: IncidentStream
  status: 'open' | 'resolved' | 'regressed'
  liveVersion?: string
  normalizedVersion: string
  uniqueDevices: number
  occurrences: number
  needsRegressionAlert: boolean
  resolvedVersion: string
}

export interface AdminServersSnapshot {
  spaces: Array<{
    folder: string
    slug: string
    created: number
    card: {
      called: string
      access: 'public' | 'private'
      tags: string[]
      about: string
      owner: string | null
      members: number
      rooms: number
      locked: boolean
      shared: boolean
    }
    onlineNow: number
    voiceNow: number
    ownerName: string
  }>
  deleted: number
  internalIds: ReadonlySet<string>
  firsts: ReadonlyMap<string, { created: number | null; entered: number | null; friend: number | null; call: number | null }>
  askedByDay: ReadonlyMap<string, number>
  roomFolders: ReadonlyMap<string, string>
  voicePeriod: ReadonlyMap<string, { voiceMs: number; streamMs: number; peakPeople: number; days: Set<string>; lastAt: number }>
  voiceAllTime: ReadonlyMap<string, { voiceMs: number; streamMs: number; peakPeople: number; days: Set<string>; lastAt: number }>
  funnelRows: ReadonlyArray<{ day: string; system: string; detail: string; count: number }>
  funnelFirstDay: string | null
}

export interface AdminExtensionUI {
  /** Short brand badge shown beside the Rooftop logo on the extension UI (defaults to `Admin`). */
  brandLabel?: string
  /** Browser document title for the extension UI (defaults to `Rooftop Admin`). */
  title?: string
  /** Extra navigation buttons appended right after Dashboard in `.nav-links`. */
  navHtml?: string
  /** Extra chips inserted inside existing subtab groups (`moderation`, `metrics`, `infrastructure`, `team`). */
  subtabsHtml?: Partial<Record<'moderation' | 'metrics' | 'infrastructure' | 'team', string>>
  /** Extra buttons appended into the Roles tab toolbar (e.g. team signature editor). */
  rolesToolbarHtml?: string
  /** Extra `<section class="panel" id="tab-...">` elements appended inside `<main class="main">`. */
  panelsHtml?: string
  /** Extra modal dialogs appended before the toast container. */
  modalsHtml?: string
  /** Authenticated stylesheet served at `/admin/ext.css`. */
  css?: string
  /** Authenticated script served at `/admin/ext.js`. */
  js?: string
  /** Deterministic content hash used for immutable `?v=<hash>` URLs. */
  hash: string
  /** Optional extra locale translation maps served at `/admin/ext-lang/<code>.json`. */
  langs?: Record<string, Record<string, string>>
}

export interface AdminExtensionHelpers {
  readBody: (request: Request, maxBytes?: number) => Promise<Record<string, unknown>>
  readBoundedJson: (request: Request, maxBytes: number, timeoutMs?: number) => Promise<{ ok: true; value: unknown } | { ok: false; reason: string }>
  readBoundedText: (request: Request, maxBytes: number, timeoutMs?: number) => Promise<string | null>
  rawJson: JsonResponder
  sameOrigin: (request: Request, url: URL, allowedOrigins?: Iterable<string>) => boolean
  SEC_HEADERS: Record<string, string>
  metricQuery: (platform: string | null, period: string | null) => { platform: string; period: string } | null
  presentCommunications: (series: unknown, names: Map<string, string> | null) => unknown
  reportRateKey: (ip: string) => string
  feedbackSent: (info: { name: string; text: string; url: string; view?: string; version?: string; platform?: string }) => void
  incidentResolved: (info: { fingerprint: string; where: string; platform: string; resolvedVersion: string; note: string; occurrences: number; uniqueDevices: number }) => void
  classifyErrorStream: (where: string, message: string, version?: string) => IncidentStream
  incidentFingerprint: (where: string, message: string, system?: string) => string
  maskedKeyReport: (message: string) => string | null
  scrubSensitiveText: (raw: string, maxLen?: number) => string
  CONFIRMED_CRASH_WHERE_TAGS: ReadonlySet<string>
  INFERRED_CRASH_WHERE_TAGS: ReadonlySet<string>
  CRASH_WHERE_TAGS: ReadonlySet<string>
}

export interface AdminExtensionContext {
  office: Office
  helpers: AdminExtensionHelpers
}

export interface AdminExtension {
  /** Optional machine-authenticated routes (e.g. build ingest, webhooks) checked before user session auth. */
  publicRoute?: (request: Request, url: URL, json: JsonResponder) => Promise<Response | null> | Response | null
  /** Optional custom routes checked after actor resolution and before JSON 401 (e.g. authenticated HTML/image viewer). */
  rawRoute?: (request: Request, url: URL, actor: string | null, path: string, doorHtml: () => Promise<Response | null>) => Promise<Response | null> | Response | null
  /** Authenticated `/api/admin/*` routes. */
  route?: (asked: Asked, path: string, caller: Caller) => Promise<Response | null> | Response | null
  /** Allow scoped agent Bearer tokens (`team` scope) to access matching `/api/admin/*` paths. */
  agentRouteAllowed?: (path: string) => boolean
  /** Mark destructive extension actions as requiring recent identity proof (15-min window). */
  isGrave?: (method: string, path: string) => boolean
  /** Stream notification topic emitted after an authenticated mutation (`work`, `people`, `builds`). */
  streamTopicFor?: (path: string) => 'work' | 'people' | 'builds' | null
  /** Extra properties merged into `/api/admin/me`. */
  meExtra?: (actor: string) => Record<string, unknown>
  /** Extra properties merged into `/api/admin/overview`. */
  overviewExtra?: (actor: string) => Record<string, unknown>
  /** Extra properties merged into `/api/admin/dashboard`. */
  dashboardExtra?: (actor: string) => Promise<Record<string, unknown>> | Record<string, unknown>
  /** Extra fields merged into user dossier (`GET /api/admin/users/:id`). */
  inspectUserExtra?: (actor: string, account: string) => Record<string, unknown>
  /** Extra account IDs matching a display-name lookup (`GET /api/admin/users/lookup`). */
  lookupAccounts?: (actor: string, queryLower: string) => string[]
  /** Remove or anonymize extension rows inside the active SQLite transaction when an account is forgotten or deleted. */
  eraseAccountRows?: (account: string, mode: 'forget' | 'delete') => void
  /** Allow `/api/admin/face/github/:login` only for GitHub logins known to the extension. */
  knowsGithubLogin?: (login: string) => boolean
  /** Host lifecycle hooks for optional extension integrations. */
  onFeedback?: (item: FeedbackSubmission) => string | null
  hasExternalFeedbackDesk?: () => boolean
  onSupportReply?: (account: string, authorName: string, text: string, files: string[]) => string | null
  onFeedbackCountAnswers?: (account: string) => void
  getAccountFeedbacks?: (account: string, markSeen: boolean) => { unread: number; items: AccountFeedbackEntry[] }
  answerAccountFeedback?: (account: string, authorName: string, id: string, text: string) => AnsweredAccountFeedback | null
  recordIncident?: (input: IncidentReportInput) => AdminIncidentResult | null
  markRegressionNotified?: (fingerprint: string, version: string) => void
  /** Authenticated UI assets injected only when an admin session is verified. */
  ui?: AdminExtensionUI
  /** Release timers and background watchers on shutdown. */
  stop?: () => void
}

export type AdminExtensionFactory = (ctx: AdminExtensionContext) => AdminExtension

export function loadAdminExtensionFactory(spec: string | AdminExtensionFactory | undefined): AdminExtensionFactory | null {
  if (!spec) return null
  if (typeof spec === 'function') return spec
  const trimmed = spec.trim()
  if (!trimmed) return null
  const fullPath = resolve(trimmed)
  if (!existsSync(fullPath)) {
    throw new Error(`ROOFTOP_ADMIN_EXTENSION file not found: ${fullPath}`)
  }
  const req = createRequire(import.meta.url)
  const mod = req(fullPath) as { default?: unknown; createAdminExtension?: unknown }
  const factory = typeof mod.createAdminExtension === 'function'
    ? mod.createAdminExtension
    : typeof mod.default === 'function'
      ? mod.default
      : null
  if (!factory) {
    throw new Error(`ROOFTOP_ADMIN_EXTENSION must export createAdminExtension(ctx) or default function: ${fullPath}`)
  }
  return factory as AdminExtensionFactory
}
