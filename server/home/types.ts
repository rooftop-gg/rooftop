import type { CountKind } from '../counts/individual-activity'
/** What home is made of, as the rest of the server sees it. */
import type { ServerWebSocket } from 'bun'
import type { AccountVerifyKey } from '../../shared/account'
import type { InventorySnapshot, LootCrate, OwnedBadge } from '../../shared/badges'
import type { DeskState } from '../../shared/desk'
import type { DesktopEngine, DeviceKind, HomeClient, InCall, RoomNotifyMode, Where } from '../../shared/home'
import type { MessagePersona } from '../../shared/profiles'
import type { AdminInspectInfo, Category, FileRef, WebhookEmbed, WebhookSummary } from '../../shared/protocol'
import type { SearchSort } from '../../shared/search'
import type { ReportInput } from '../admin/reports'
import type { Media } from '../calls/media'
import type { Rating } from '../counts/usage'
import type { BlobStore } from '../files/blob'
import type {
  AgentActionResult, AgentChannelInput, AgentChannelNote, AgentChannelSummary, AgentChannelUpdatePatch, AgentRoleInput, AgentRoleUpdatePatch,
  AgentServerChannel, AgentServerDetail, AgentServerEmoji, AgentServerRole, AgentServerSettingsPatch, AgentServerSetupInput, AgentServerSummary,
  AgentWebhookInput, AgentWebhookSecretResult, AgentWebhookUpdatePatch,
} from '../place/types'
import type { Push } from '../services/push'
import type { DesktopClientAlert } from '../services/zenhook'
import type { openCalls } from './call'
import type { openDevices } from './devices'
import type { openDoor } from './door'
import type { openHomeE2ee } from './e2ee'
import type { openFiles } from './files'
import type { openFriends } from './friends'
import type { openGroups } from './groups'
import type { openNotes } from './notes'
import type { openPeople } from './people'
import type { openPrefs } from './prefs'
import type { openPresence } from './presence'
import type { openProfiles } from './profiles'
import type { openPushes } from './push'
import type { openRights } from './rights'
import type { openSay } from './say'
import type { openSearch } from './search'
import type { openSpaces } from './spaces'
import type { openState } from './state'
import type { openSupport } from './support'

/** One connection to home, and what is known of it. */
export interface HomeSession {
  home: true
  /** The doorkeeper's number for it, when one is in front (`readHeldPass`). */
  line?: string
  account: string | null
  sid: string | null
  /** Background one-shot socket (e.g. notification quick-reply/mark-read): never flips offline presence to online. */
  silent?: boolean
  metricPlatform?: string
  device: { kind: DeviceKind; os: string; browser?: string; version?: string; engine?: DesktopEngine; connectedAt: number } | null
  where?: { base?: string; room?: string; afk?: boolean }
  upload: string
  stamp: number
  tokens: number
  /** The kind of request being answered right now: a `bad` told meanwhile says it (`about`). */
  asking?: HomeClient['t']
  looking: boolean
  autoAway: boolean
  /** Set when this socket registered a mobile push token (marks it as a phone session even without a device hint). */
  pushToken?: string
  /** A computer's app: whether one is at it, and since when (server time). */
  desk?: { state: DeskState; since: number }
  /** Active E2EE messaging device ID registered on this Home WebSocket. */
  e2eeDeviceId?: string
  /** Public origin observed on WebSocket upgrade (used for authoritative E2EE scope binding). */
  origin?: string
  /** Request hostname observed on WS upgrade when running standalone without a pinned front domain. */
  audience?: string
  /** Trusted ISO-3166 alpha-2 country code from reverse proxy on WS upgrade (used for Auto voice region routing). */
  country?: string
  ip?: string
  ua?: string
}

/** What home may ask the places about: never more than whether someone belongs to one, and what it is called. */
export interface PlacesView {
  /** A place at this address, and its room if it has one of that name: never a room the one who looks is banned from. */
  describe(base: string, room: string | undefined, viewer?: string): Omit<Where, 'base'> | null
  belongs(base: string, account: string): boolean
  /** What a space of this hub is now, by the name in its address, from the index: null when there is none. */
  card?(slug: string): { name: string; access: 'public' | 'private'; owner: string | null; icon?: string; banner?: string } | null
  /** Async fallback card lookup for remote regional place hosts when the slug is not yet cached locally. */
  fetchCard?(slug: string): Promise<{ name: string; access: 'public' | 'private'; owner: string | null; icon?: string; banner?: string } | null>
  /** Default notification mode for a room when no explicit preference exists (shared public Hub rooms default to 'mentions'). */
  defaultRoomNotify?(room: string): RoomNotifyMode
  /** True when two accounts currently share at least one server. */
  sharesServer?(a: string, b: string): boolean
  /** True when two accounts share at least one private (non-open, non-public) server. */
  sharesPrivateServer?(a: string, b: string): boolean
  /** Mark every readable text channel of a space as read for an account (returns false when unknown or not a member). */
  markAllRead?(slug: string, account: string): boolean
  /** Readable server text channels across this account's active spaces, for `/api/agent/*`. */
  agentSpaces?(
    slugs: readonly string[],
    account: string,
    roomNotify?: (roomId: string, fallback: RoomNotifyMode) => RoomNotifyMode,
  ): Array<{ slug: string; name: string; channels: AgentChannelSummary[] }>
  agentChannelMeta?(
    slug: string,
    channelId: string,
    account: string,
  ): { serverName: string; channelName: string; canWrite: boolean } | null
  agentReadChannel?(
    slug: string,
    channelId: string,
    account: string,
    opts: { limit: number; before?: number; roomNotify?: (roomId: string, fallback: RoomNotifyMode) => RoomNotifyMode },
  ): { serverName: string; channelName: string; canWrite: boolean; unread: number; mentions: number; notes: AgentChannelNote[]; more: boolean } | null
  agentUnreadChannelNotes?(slug: string, channelId: string, account: string, limit: number): AgentChannelNote[]
  agentSearchChannels?(
    slugs: readonly string[],
    account: string,
    query: string,
    limit: number,
    sort?: SearchSort,
  ): Array<{ slug: string; serverName: string; channelId: string; channelName: string; parentChannelId?: string; id: number; from: string; authorName: string; text: string; at: number; files?: FileRef[]; embeds?: WebhookEmbed[] }>
  agentMarkChannelRead?(slug: string, channelId: string, account: string): boolean
  agentCanWriteChannel?(slug: string, channelId: string, account: string): { ok: true } | { ok: false; status: number; error: string }
  agentUploadChannelFile?(
    slug: string,
    channelId: string,
    account: string,
    request: Request,
    url: URL,
  ): Promise<{ ok: true; file: FileRef } | { ok: false; status: number; error: string; code?: string }>
  agentSendChannel?(
    slug: string,
    channelId: string,
    account: string,
    text: string,
    reply?: number,
    persona?: MessagePersona,
    files?: string[],
  ): { ok: true; note: AgentChannelNote } | { ok: false; status: number; error: string; wait?: number }
  /** List servers owned by or containing this account, for `/api/agent/servers`. */
  agentListServers?(slugs: readonly string[], account: string): AgentServerSummary[]
  /** Full server structure for `/api/agent/servers/:slug`. */
  agentGetServer?(slug: string, account: string, includePrivateInvite?: boolean): AgentServerDetail | null
  /** Create a new hosted server (optionally with one-shot setup) owned by this account. */
  agentCreateServer?(
    account: string,
    accountName: string,
    request: Request,
    url: URL,
    input: { name: unknown; access?: unknown; tags?: unknown; lang?: unknown } & AgentServerSetupInput,
  ): Promise<AgentActionResult<{ server: AgentServerDetail }>>
  agentUpdateServer?(slug: string, account: string, accountName: string, patch: AgentServerSettingsPatch): Promise<AgentActionResult<{ server: AgentServerDetail }>>
  agentSetServerMedia?(
    slug: string,
    account: string,
    accountName: string,
    kind: 'icon' | 'banner',
    bytes: Uint8Array | null,
    dims?: { width?: number; height?: number },
  ): Promise<AgentActionResult<{ server: AgentServerDetail; file?: FileRef }>>
  agentListEmojis?(slug: string, account: string): AgentServerEmoji[] | null
  agentAddEmoji?(
    slug: string,
    account: string,
    accountName: string,
    name: unknown,
    bytes: Uint8Array,
    dims?: { width?: number; height?: number },
  ): Promise<AgentActionResult<{ emoji: AgentServerEmoji }>>
  agentDeleteEmoji?(slug: string, account: string, accountName: string, emojiId: string): AgentActionResult<{ deleted: string }>
  agentCreateCategory?(slug: string, account: string, accountName: string, name: unknown): AgentActionResult<{ category: Category }>
  agentRenameCategory?(slug: string, account: string, accountName: string, categoryId: string, name: unknown): AgentActionResult<{ category: Category }>
  agentDeleteCategory?(slug: string, account: string, accountName: string, categoryId: string): AgentActionResult<{ deleted: string }>
  agentReorderCategories?(slug: string, account: string, accountName: string, ids: unknown): AgentActionResult<{ categories: Category[] }>
  agentCreateChannel?(slug: string, account: string, accountName: string, input: AgentChannelInput): AgentActionResult<{ channel: AgentServerChannel }>
  agentUpdateChannel?(slug: string, account: string, accountName: string, channelId: string, patch: AgentChannelUpdatePatch): AgentActionResult<{ channel: AgentServerChannel }>
  agentSetChannelImage?(
    slug: string,
    account: string,
    accountName: string,
    channelId: string,
    bytes: Uint8Array | null,
    dims?: { width?: number; height?: number },
  ): Promise<AgentActionResult<{ channel: AgentServerChannel; file?: FileRef }>>
  agentDeleteChannel?(slug: string, account: string, accountName: string, channelId: string): AgentActionResult<{ deleted: string }>
  agentReorderChannels?(slug: string, account: string, accountName: string, kind: unknown, ids: unknown): AgentActionResult<{ channels: AgentServerChannel[] }>
  agentCreateRole?(slug: string, account: string, accountName: string, input: AgentRoleInput): AgentActionResult<{ role: AgentServerRole }>
  agentUpdateRole?(slug: string, account: string, accountName: string, roleId: string, patch: AgentRoleUpdatePatch): AgentActionResult<{ role: AgentServerRole }>
  agentDeleteRole?(slug: string, account: string, accountName: string, roleId: string): AgentActionResult<{ deleted: string }>
  agentReorderRoles?(slug: string, account: string, accountName: string, ids: unknown): AgentActionResult<{ roles: AgentServerRole[] }>
  agentListWebhooks?(slug: string, account: string, accountName: string, channelId: string): AgentActionResult<{ webhooks: WebhookSummary[] }>
  agentCreateWebhook?(slug: string, account: string, accountName: string, channelId: string, input: AgentWebhookInput): AgentActionResult<AgentWebhookSecretResult>
  agentUpdateWebhook?(slug: string, account: string, accountName: string, channelId: string, webhookId: string, patch: AgentWebhookUpdatePatch): AgentActionResult<{ webhook: WebhookSummary }>
  agentSetWebhookAvatar?(
    slug: string,
    account: string,
    accountName: string,
    channelId: string,
    webhookId: string,
    bytes: Uint8Array | null,
    dims?: { width?: number; height?: number },
  ): Promise<AgentActionResult<{ webhook: WebhookSummary; file?: FileRef }>>
  agentRotateWebhook?(slug: string, account: string, accountName: string, channelId: string, webhookId: string): AgentActionResult<AgentWebhookSecretResult>
  agentDeleteWebhook?(slug: string, account: string, accountName: string, channelId: string, webhookId: string): AgentActionResult<{ deleted: string }>
}

export interface Options {
  folder: string
  /** The address a pass must be signed for. */
  address: string
  accountKey: AccountVerifyKey
  places: PlacesView
  pictureType: (bytes: Uint8Array) => string | null
  fileType?: (bytes: Uint8Array, name?: string) => string | null
  /** Two more people are friends: how many pairs there are, and how many messages they wrote. */
  onFriends?: (friendships: number, messages: number) => void
  /** An account changed or removed its canonical avatar: hosted places sync and announce live. */
  onAvatar?: (account: string, avatar: string | null) => void
  /** An account changed or cleared its personal status phrase: hosted places sync and announce live. */
  onMood?: (account: string, mood: string) => void
  /** An account changed its verified @handle: hosted places sync handle (and name when following handle) live. */
  onHandle?: (account: string, handle: string, prevHandle?: string, passExp?: number) => void
  /** An account changed its active profile display name: hosted places sync member name live. */
  onDisplayName?: (account: string, displayName: string) => void
  /** An account crossed offline <-> online at the front desk (first socket opened / last socket closed). */
  onPresence?: (account: string, online: boolean) => void
  /** The status an account shows while online (away, busy or neither) changed: hosted places announce its member again. */
  onStatus?: (account: string) => void
  /** An account's active client version/platform label changed (staff-only metadata refresh). */
  onClient?: (account: string) => void
  /** A specific session was remotely revoked by the account owner: disconnect its voice/room sockets immediately. */
  onKickDevice?: (account: string, sid: string) => void
  /** All other sessions of this account were remotely revoked: disconnect every voice/room socket except keepSid. */
  onKickOtherDevices?: (account: string, keepSid: string | null) => void
  /** This account just entered a DM/group call: evict any active voice seat on hosted server places. */
  onVoiceEntered?: (account: string) => void
  /** Someone sat down in a call (`inside`) or got up from it, the call named as its media room is: for the usage numbers. */
  onSeat?: (account: string, room: string, inside: boolean) => void
  /** Whether anyone in a call is sharing their screen: for the usage numbers. */
  onStream?: (room: string, active: boolean) => void
  /** An account opened the app, in this version and on this platform: for the usage numbers. */
  onAppDay?: (account: string, version: string, platform: string, sid?: string | null, metricPlatform?: string) => void
  onMetricAction?: (account: string, platform: string, kind: CountKind, key: string) => void
  onMetricActivity?: (account: string, platform: string) => void
  onMetricSeat?: (account: string, room: string, platform: string, screen: boolean, version?: string, camera?: boolean, callType?: 'duo'|'multi') => void
  onCallStartMetric?: (caller:string,other:string,id:number,device:string,at:number)=>void
  onCallEndMetric?: (caller:string,id:number,seconds:number)=>void
  /** The 0-5 note after voice (usage.db): who is asked, and their answers. */
  rating?: Rating
  /** The pseudo as the account service spells it, null for a pseudo nobody has. Throws when it cannot say. */
  accountNamed: (name: string) => Promise<string | null>
  /** What reaches a phone whose app is not running. */
  push?: Push
  /** How long a computer keeps the phone quiet: locked, and since the last hand on it (DESK_HOLD; shorter in tests). */
  deskHold?: { locked: number; idle: number }
  /** How long an account stays online after its last socket closes or across a graceful restart (PRESENCE_GRACE; 0 disables grace in tests). */
  presenceGraceMs?: number
  /** A phone could not be reached, for another reason than the app having left it. */
  onPushFailed?: (platform: string, why: string) => void
  /** A report handed to whoever runs the server: false when its author reported too much today. */
  report?: (given: ReportInput) => boolean
  /** True when this reporter is an account younger than 24 h (tightened report quota + mandatory profile reason). */
  isNewReporter?: (by: string) => boolean
  /** Authoritative account signup timestamp (ms) for anti-spam gates such as 48 h new-account DM request gating. */
  accountCreatedAt?: (account: string) => number | null
  /** Minimum account age in ms before sending cold DM message requests (defaults to DM_REQUEST_MIN_AGE_MS = 48 h; overridable in tests). */
  dmRequestMinAgeMs?: number
  /** Seconds left in the 30 s anti-burst report cooldown for `by` (0 when clear or exempt). */
  reportWaitSeconds?: (by: string, now?: number) => number
  /** True when `given` duplicates an already-open report by the same reporter. */
  reportSame?: (given: ReportInput) => boolean
  /** An account whoever runs the server turned away from all of it. */
  barred?: (account: string) => boolean
  /** True while this account exists and this session is open, where accounts are kept here. Elsewhere nobody can say. */
  stands?: (account: string, sid?: string) => boolean
  /** True when `author` must be invisible to `viewer` (shadowban or mutual isolation). */
  hiddenFrom?: (author: string, viewer: string) => boolean
  /** Records a hashed anti-evasion signal (IP/device) for an account on connect. */
  onSignal?: (account: string, kind: 'ip' | 'device', value: string) => void
  /** Records verified account identity metadata (email, createdAt) from an ES256 pass. */
  onProfile?: (account: string, email?: string, createdAt?: number) => void
  /** An account signed in here, by the name its pass carries: the Rooftop team's five are put in the team. */
  onArrived?: (account: string, name: string) => void
  /** True when this account has platform staff inspection permission (`users.view`). */
  isStaff?: (account: string) => boolean
  /** Hot-reloadable max bytes allowed per uploaded public file on this server (default 1100 MiB). */
  getUploadMaxBytes?: () => number
  /** Permanent Early Adopter '26 profile badge check. */
  hasEarly26?: (account: string) => boolean
  /** Out 4 Blood profile badge check. */
  hasO4bBadge?: (account: string) => boolean
  /** Werewolf profile badge check. */
  hasWerewolfBadge?: (account: string) => boolean
  /** Staff-only inspection dossier lookup for any account. */
  inspectAccount?: (actor: string, account: string) => AdminInspectInfo | null
  /** Called once when a desktop user migrates to Rust or connects on legacy Electron (deduplicated in SQLite). */
  onDesktopClient?: (event: DesktopClientAlert) => void
  /** Optional anonymous aggregate UX counter hook (zero PII). */
  onTelemetry?: (event: string, detail?: string) => void
  /** Our own accounts (`counts/internal.ts`): their days, their calls to the agents' API and what they send count nowhere. */
  internal?: (account: string) => boolean
  /** The media server: calls between friends and in groups go through it, as a room's do. */
  media?: Media
  /** Optional object storage (S3/R2) adapter; defaults to env config with local-disk fallback. */
  blob?: BlobStore
  /** Optional slug of the shared main hub space (allowed for `space_read` before first entry, and tracked via `hub_left` when left). */
  mainSlug?: string
  /** Optional hook invoked when a user replies to Support Rooftop (in addition to best-effort HTTP forwarding). */
  onSupportReply?: (payload: SupportReplyPayload) => void | Promise<void>
  /** Account lootboxes, owned badges, and live voice progress lookup. */
  inventoryOf?: (account: string) => InventorySnapshot
  /** Atomically crack open an earned lootbox crate and claim its reward. */
  openLoot?: (account: string, lootId: string) => { crate: LootCrate; badge?: OwnedBadge } | null
  /** Show or hide an owned profile badge across member rows and profile cards. */
  setBadgeEquipped?: (account: string, badge: string, equipped: boolean) => OwnedBadge | null
  /** Allowed browser origins for Streamable HTTP MCP CSRF / DNS-rebinding checks. */
  allowedOrigins?: ReadonlySet<string>
  /** Server version string advertised in MCP serverInfo. */
  version?: string
}

export interface SupportReplyPayload {
  app: 'rooftop'
  authorAccount: string
  authorName: string
  text: string
  files: string[]
  noteId: number
}

export interface Link { one: string; other: string; asked_by: string | null; at: number }

/** A phone whose app is not running: never silenced by desktop/web being open; only suppressed when a phone itself is in foreground. */
export interface DeviceRow { token: string; platform: 'ios' | 'android'; key: string; lang: string; text: number; sandbox: number; voip_token?: string | null }

/** Calls: a conversation's, on the media server, as a room's are. Starting one rings the others; it lasts while someone is in it. */
export interface Seat { ws: ServerWebSocket<HomeSession> | null; state: InCall; left?: ReturnType<typeof setTimeout> }

export interface CallMeta { noteId: number; caller: string; other: string; startedAt: number; answeredAt: number | null; answered: boolean; finalized: boolean }

/** What home can do, by subject: one file each. */
export interface Parts {
  people: ReturnType<typeof openPeople>
  profiles: ReturnType<typeof openProfiles>
  friends: ReturnType<typeof openFriends>
  rights: ReturnType<typeof openRights>
  groups: ReturnType<typeof openGroups>
  presence: ReturnType<typeof openPresence>
  devices: ReturnType<typeof openDevices>
  push: ReturnType<typeof openPushes>
  spaces: ReturnType<typeof openSpaces>
  prefs: ReturnType<typeof openPrefs>
  notes: ReturnType<typeof openNotes>
  say: ReturnType<typeof openSay>
  search: ReturnType<typeof openSearch>
  support: ReturnType<typeof openSupport>
  call: ReturnType<typeof openCalls>
  e2ee: ReturnType<typeof openHomeE2ee>
  files: ReturnType<typeof openFiles>
  door: ReturnType<typeof openDoor>
}

/** Home while it is open: what it holds, and what it can do. */
export interface Home extends ReturnType<typeof openState>, Parts {}
