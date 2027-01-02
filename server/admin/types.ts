import type { AccountProof } from '../account/service'
/** What the back office is made of, as the rest of the server sees it. */
import type { AccountVerifyKey } from '../../shared/account'
import type { UsageReport } from '../counts/usage'
import type { LiveSnapshot } from '../host/numbers'
import type { AgentObsReport } from '../home/agent-obs'
import type { openAlts } from './alts'
import type { openAudit } from './audit'
import type { openDashboard } from './dashboard'
import type { openDoor } from './door'
import type { openDossier } from './dossier'
import type { AdminExtension, AdminExtensionFactory, AdminServersSnapshot } from './extension'
import type { openFaces } from './faces'
import type { openForget } from './forget'
import type { openHandles } from './handles'
import type { openInventory } from './inventory'
import type { openProfiles } from './profiles'
import type { PlaceRole } from './rights'
import type { Asked, Report, ReportState } from './reports'
import type { openSanctions } from './sanctions'
import type { openSignals } from './signals'
import type { openState } from './state'
import type { openStream } from './stream'
import type { openTeam } from './team'

export interface KnownAccount {
  account: string
  name: string
  avatar?: string | null
  seen: number
}

export interface KnownPlace {
  slug: string
  name: string
  address: string
  open?: boolean
  memberCount: number
}

export interface AccountPlaceMembership {
  slug: string
  name: string
  role: PlaceRole
  joined: number
}

export interface AdminReportItem extends Report {
  reporterStrikes: number
  reporterMuted: boolean
  reporterNew: boolean
}

export interface AdminHooks {
  listAccounts: () => KnownAccount[]
  /** Incomplete sign-ups (email verified, username not chosen yet) kept out of `listAccounts()`. */
  pendingSignups?: () => number
  /** The accounts that go by a pseudo, read by that pseudo (never every account): for seeded owners/team at start. */
  accountsNamed?: (name: string) => string[]
  nameOf: (account: string) => string
  profileBannerOf?: (account: string) => string | null | undefined
  serveAvatar?: (id: string, request: Request) => Response | Promise<Response | null> | null
  /** Optional stored attachment viewer exposed to admin extensions. */
  serveFeedback?: (name: string, asJson: boolean) => Response
  isBarred: (account: string) => boolean
  barAccount: (account: string, reason: string) => void
  liftAccount: (account: string) => void
  /** Permanently purge an account's profile/memberships/sessions while preserving messages as « Compte supprimé ». */
  deleteAccount?: (account: string) => void
  listPlaces?: () => KnownPlace[]
  placesOf?: (account: string) => AccountPlaceMembership[]
  /** Update an account's per-server role (`member` | `mod` | `admin` | `owner`) on a hosted place. */
  setPlaceRole?: (slug: string, account: string, role: PlaceRole) => 'ok' | 'not_found' | 'not_member'
  /** Called whenever an account's effective `users.view` staff status may have changed (a role update). */
  onStaffChanged?: (account: string, staff: boolean) => void
  /** Called whenever an account's shadowban status changes (manual admin, Auto-Guard, or Auto-Shield). */
  onShadowbanChanged?: (account: string, on: boolean) => void
  /** Staff-only client version/platform label for an account (e.g. `v1460 · Linux`, `Web`). */
  clientOf?: (account: string) => string | null
  /** True when this account's session ID was recently revoked (remotely signed out). */
  isSidRevoked?: (account: string, sid?: string) => boolean
  /** This server's own accounts, to ask again who holds a session. Without it, a pass is enough. */
  proof?: AccountProof
  accountKey?: AccountVerifyKey
  address?: string
  /** Optional explicit web origins allowed to call /api/admin/* via CORS (defaults to url.origin + env ROOFTOP_APP_ORIGIN / ROOFTOP_PLACES). */
  allowedOrigins?: Iterable<string>
  signalSalt?: string
  /** Optional support messaging hook exposed to admin extensions. */
  sendSupport?: (account: string, text: string, quote: string) => boolean
  /** Optional fetch implementation override (for tests or extensions). */
  fetch?: typeof fetch
  /** Optional external domain/keys passed through to admin extensions. */
  site?: string
  zenhookKey?: string
  feedbackDesk?: { key: string; origin?: string; pictures: (id: string) => Uint8Array[] }
  buildsSecret?: string
  githubSecret?: string
  /** Optional external admin extension path (`ROOFTOP_ADMIN_EXTENSION`) or in-process factory. */
  extension?: string | AdminExtensionFactory
  /** Optional dedicated hostname (`ROOFTOP_ADMIN_EXTENSION_HOST`) isolating the admin extension UI/APIs from `/admin`. */
  extensionHost?: string
  /** Public web app origin (used to link back to the client from a dedicated extension host). */
  appOrigin?: string
  /** Accounts active over a day, a week, a month, a year, and each of the last 30 days. Null where nobody counts them. */
  activeAccounts?: (now: number) => ActiveAccounts | null
  /** Which versions and systems the accounts of the last 7 days use. */
  adoption?: (now: number) => Adoption | null
  /** Exact 7d active account count for one specific normalized build version. */
  activeVersionCount?: (version: string, now: number) => number | null
  /** Who is here now, for the live tab. */
  live?: () => LiveSnapshot | null
  /** Live health and load of every configured LiveKit SFU voice node. */
  voiceNodes?: () => Promise<import('../calls/media').VoiceNodeStatus[]>
  /** Full host + regional place-host + voice/video media node telemetry snapshot for `/admin/nodes`. */
  nodes?: (force?: boolean) => Promise<import('../host/node-metrics').NodesSnapshot>
  /** Optional usage & metrics hooks exposed to admin extensions. */
  usage?: () => AdminUsage | null
  communicationsUsage?: (platform: import('../counts/usage-metrics').MetricPlatform, period: Exclude<import('../counts/usage-metrics').MetricPeriod, 'live'>, now: number) => import('../counts/communications').ActivitySeries | null
  individualUsage?: (platform: import('../counts/usage-metrics').MetricPlatform, from: number, to: number) => ReturnType<ReturnType<typeof import('../counts/usage-metrics').openUsageMetrics>['individualReport']> | null
  filteredUsage?: (platform: import('../counts/usage-metrics').MetricPlatform, period: import('../counts/usage-metrics').MetricPeriod) => import('../counts/usage-metrics').FilteredUsage | null
  serversSnapshot?: (platform: string, period: string) => AdminServersSnapshot | null
  /** When, from which link and from which country people signed up: internal accounts left out, no account named. */
  signupOrigins?: () => { at: number; source: string; country: string }[] | null
  /** The same sign-ups with their first week in voice and whether they came back after it, no account named. `since`: voice is on record from there. */
  signupJourneys?: () => { since: number | null; rows: ({ at: number; source: string } & import('../counts/usage').FirstWeek)[] } | null
  /** Live audio health, 7d frictions, and auto-audio incidents for GET /api/admin/audio. */
  audioMetrics?: () => AdminAudioPayload | null
  /** Our own internal accounts, excluded from public metrics. */
  internal?: () => ReadonlySet<string>
  agentMetrics?: (days?: number) => AgentObsReport | null
  /** True when the account owns the standalone self-hosted server (claimed via owner link). */
  isServerOwner?: (account: string) => boolean
  /** Every account `isServerOwner` says yes to, read at once. */
  serverOwners?: () => readonly string[]
  /** Serve prebuilt static /admin assets from embedded binary or disk; falls back to in-memory bundle in dev/test. */
  serveAdminAsset?: (path: string) => Promise<Response | null>
  /** Path back to the Rooftop web client (`/app/` on hosted rooftop.gg, `/` on standalone self-hosted servers). */
  appHref?: string
  /** True when running as a standalone self-hosted instance (no multi-tenant hosted cloud hub). */
  standalone?: boolean
  /** Current Rooftop server build number (e.g. "3514"). */
  version?: string
  /** User safety reports queue for GET /api/admin/reports. */
  listReports?: (all?: boolean) => AdminReportItem[]
  /** Look up one safety report by ID (independent of list pagination). */
  getReport?: (id: number) => AdminReportItem | null
  /** Execute a moderation decision on a safety report immediately (POST /api/admin/reports/:id/decide). */
  decideReport?: (id: number, decision: Asked) => { ok: true; state: ReportState } | { ok: false; reason: 'not_found' | 'invalid_state' | 'pending_decision' | 'no_message' | 'unavailable'; state?: ReportState; asked?: Asked }
  /** Live hot-reloadable SMTP configuration & test delivery service. */
  smtp?: import('../services/mail').MailService
  /** Live hot-reloadable login methods policy service. */
  authMethods?: import('../services/auth-methods').AuthMethodsService
}

export interface ActiveAccounts { dau: number; wau: number; mau: number; yau: number; series30d: { at: string; dau: number; wau: number; mau: number }[] }
export interface Adoption { versions: { value: string; count: number }[]; os: { value: string; count: number }[] }

export interface AdminAudioIncident {
  id: string
  at: number
  kind: string
  detail: string
  platform: string
  version: string
  authorName: string
  forwarded: boolean
}

export interface AdminAudioPayload {
  at: number
  live: { people: number; rooms: number }
  streamCalls: UsageReport['streamCalls']
  ratings: {
    avgWeek: number | null
    countWeek: number
    soundIssuesWeek: number
  }
  frictions7d: {
    totals: Record<string, number>
    bySystem: Record<string, Record<string, number>>
  }
  incidents: AdminAudioIncident[]
}

export type AdminUsage = UsageReport & {
  activity: { since: string | null; days: { day: string; active: number }[]; weeks: { week: string; active: number; fresh: number; d1: number | null; d7: number | null }[] } | null
  numbers: { dau: number; wau: number; mau: number; stickiness: number } | null
}

export interface ProfileRow {
  account: string
  email: string | null
  canonical_email: string | null
  created_at: number
  location: string | null
  os: string | null
  updated: number
}

export interface IpRow {
  ip: string
  subnet: string
  first_seen: number
  last_seen: number
  hits: number
}

/** What the back office can do, by subject: one file each. */
export interface Parts {
  audit: ReturnType<typeof openAudit>
  team: ReturnType<typeof openTeam>
  sanctions: ReturnType<typeof openSanctions>
  profiles: ReturnType<typeof openProfiles>
  handles: ReturnType<typeof openHandles>
  signals: ReturnType<typeof openSignals>
  inventory: ReturnType<typeof openInventory>
  alts: ReturnType<typeof openAlts>
  dossier: ReturnType<typeof openDossier>
  forget: ReturnType<typeof openForget>
  door: ReturnType<typeof openDoor>
  dashboard: ReturnType<typeof openDashboard>
  faces: ReturnType<typeof openFaces>
  stream: ReturnType<typeof openStream>
  extension: AdminExtension | null
}

/** The back office while it is open: what it holds, and what it can do. */
export interface Office extends ReturnType<typeof openState>, Parts {}
