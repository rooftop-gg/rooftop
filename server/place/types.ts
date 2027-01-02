import type { CountKind } from '../counts/individual-activity'
/** What a place is made of, as the rest of the server sees it. */
import type { Server, ServerWebSocket } from 'bun'
import type { AccountVerifyKey } from '../../shared/account'
import type { RoomNotifyMode } from '../../shared/home'
import type { CatchupChannelItem } from '../../shared/home-catchup'
import type { MessagePersona } from '../../shared/profiles'
import type { AdminInspectInfo, AuthMethodsInfo, Category, Channel, ChannelOverride, ClientMessage, FileRef, Reaction, Role, ServerInfo, WebhookEmbed, WebhookSummary } from '../../shared/protocol'
import type { PermName } from '../../shared/roles'
import type { SearchSort } from '../../shared/search'
import type { OwnSound } from '../../shared/soundbox'
import type { ReportInput } from '../admin/reports'
import type { Media } from '../calls/media'
import type { First } from '../counts/steps'
import type { Rating } from '../counts/usage'
import type { BlobStore } from '../files/blob'
import type { HomeSession } from '../home/types'
import type { Mailer } from '../services/mail'
import type { SafetyEngine } from '../services/safety'
import type { openCatchup } from './catchup'
import type { openDoor } from './door'
import type { openPlaceE2ee } from './e2ee'
import type { openEvents } from './events'
import type { openFiles } from './files'
import type { openHooks } from './hooks'
import type { openMembers } from './members'
import type { openModeration } from './moderation'
import type { openNotify } from './notify'
import type { openPage } from './page'
import type { openReads } from './reads'
import type { openRights } from './rights'
import type { openRooms } from './rooms'
import type { openPlaceSafety } from './safety'
import type { openState } from './state'
import type { MemberRow, Store } from './store'
import type { openVoice } from './voice'
import type { openWatch } from './watch'

/** A tag said to someone away from the place: where, by whom, and the line. */
export interface Tagged { base: string; server: string; room: string; roomId: string; channel: string; message: number; from: string; fromAccount: string; text: string; reply?: true; present?: true }

/** Normalized channel message returned by the scoped AI agent HTTP API. */
export interface AgentChannelNote {
  id: number
  from: string
  authorName: string
  text: string
  at: number
  files?: FileRef[]
  reply?: { id: number; author: string; name: string; text: string; gone?: true }
  edited?: number
  reactions?: Reaction[]
}

/** One readable text channel of a server, as exposed to an authenticated AI agent. */
export interface AgentChannelSummary {
  channelId: string
  name: string
  unread: number
  mentions: number
  canWrite: boolean
}

export interface AgentServerSummary {
  slug: string
  name: string
  address: string
  access: 'public' | 'private'
  about: string
  tags: string[]
  open: boolean
  isOwner: boolean
  canManage: boolean
  canManageChannels: boolean
  canManageRoles: boolean
  members: number
  rooms: number
}

export interface AgentServerChannel {
  id: string
  name: string
  kind: 'text' | 'voice'
  categoryId: string | null
  position: number
  topic: string
  readonly: boolean
  access: 'all' | 'roles' | 'key'
  bitrate: number
  muteOnJoin: boolean
  tags: string[]
  stylePolicy: string
  canWrite: boolean
}

export interface AgentServerRole {
  id: string
  name: string
  color: string
  badge: string
  hoist: boolean
  position: number
  isSystem: boolean
  isDefault: boolean
  perms: number
  permissions: PermName[]
}

export interface AgentServerEmoji {
  id: string
  name: string
  fileId: string
  url: string
  createdAt: number
}

export interface AgentServerDetail extends AgentServerSummary {
  icon: string | null
  iconUrl: string | null
  banner: string | null
  bannerUrl: string | null
  site: string
  rules: string[]
  afkChannelId: string | null
  afkTimeoutSecs: number
  inviteUrl: string | null
  categories: Category[]
  channels: AgentServerChannel[]
  roles: AgentServerRole[]
  emojis: AgentServerEmoji[]
}

export type AgentActionResult<T> = ({ ok: true } & T) | { ok: false; status: number; error: string }

export interface AgentChannelInput {
  name: string
  kind?: 'text' | 'voice'
  categoryId?: string | null
  topic?: string
  readonly?: boolean
  access?: 'all' | 'roles' | 'key'
  bitrate?: number
  muteOnJoin?: boolean
  tags?: string[]
  stylePolicy?: string
  afk?: boolean
}

export interface AgentCategorySetupInput {
  name: string
  channels?: AgentChannelInput[]
}

export interface AgentRoleInput {
  name: string
  color?: string
  badge?: string
  hoist?: boolean
  perms?: number
  permissions?: string[]
}

export interface AgentServerSetupInput {
  about?: string
  site?: string
  rules?: string[]
  replaceDefault?: boolean
  categories?: AgentCategorySetupInput[]
  channels?: AgentChannelInput[]
  roles?: AgentRoleInput[]
}

export interface AgentServerSettingsPatch {
  name?: string
  about?: string
  access?: 'public' | 'private'
  tags?: string[]
  site?: string | null
  icon?: null
  banner?: null
  rules?: string[]
  afkChannelId?: string | null
  afkTimeoutSecs?: number
  rotateInvite?: boolean
  remove?: boolean
}

export interface AgentChannelUpdatePatch {
  name?: string
  categoryId?: string | null
  topic?: string
  readonly?: boolean
  access?: 'all' | 'roles' | 'key'
  bitrate?: number
  muteOnJoin?: boolean
  tags?: string[]
  stylePolicy?: string
}

export interface AgentRoleUpdatePatch {
  name?: string
  color?: string
  badge?: string
  hoist?: boolean
  perms?: number
  permissions?: string[]
}

/** One search hit inside a server text channel (or child thread) for an authenticated account or AI agent. */
export interface AgentChannelHit {
  channelId: string
  channelName: string
  parentChannelId?: string
  id: number
  from: string
  authorName: string
  text: string
  at: number
  files?: FileRef[]
  embeds?: WebhookEmbed[]
  pinned?: boolean
}

/** What a place is given by whoever opens it. */
export interface Given {
  /** Compatibility fixtures only. A converted store never accepts keys again. */
  legacyRoomKeys?: boolean
  data: string
  store: Store
  password: string
  accountKey: AccountVerifyKey
  /** The address people open it at, when it is known: its links and its passkeys go by it. */
  url?: string
  mail: Mailer | null
  /** Optional hot-reloadable mailer resolver (takes precedence over static `mail`). */
  getMail?: () => Mailer | null
  /** Hot-reloadable authentication methods advertised on `/api/info`. */
  getAuthMethods?: () => AuthMethodsInfo
  /** True when this standalone server also exposes `/api/home` (friends, DMs, 1:1 calls). */
  hasHome?: () => boolean
  /** True when this server runs as a standalone self-hosted VPS instance (no multi-tenant places or platform extension). */
  isStandalone?: () => boolean
  /** Standalone guest WS access guard; when explicitly false, unsigned guest hellos are refused. */
  allowGuest?: () => boolean
  media: Media
  /** One of the client's files. */
  file: (path: string) => Promise<Response | null>
  /** Told when the place gets somewhere a host of places counts: its creator in, a friend in, a call of two. */
  reached?: (step: Exclude<First, 'created'>) => void
  /**
   * Someone new comes in only with the key an invitation carries. For a place whose address
   * anyone can find (a place on a host of places has its name in its address, and a certificate
   * that says so in public): the address alone must not be the way in.
   */
  byInvitation?: boolean
  /** An account came in as one of the space's own: by a friend's link, or as the one who created it. */
  onCame?: (account: string) => void
  /** An account came in any other way (the shared hub, a public space, a member back): recorded once without overwriting an existing row or pushing on reconnect. */
  onVisited?: (account: string) => void
  /** An account left the space (/api/leave). */
  onLeft?: (account: string) => void
  /** True on the shared open hub when this account explicitly left it (prevents background auto-rejoin). */
  hasLeftMain?: (account: string) => boolean
  /** A text channel read to its end from a phone's app. */
  onReadOnPhone?: (account: string, channel: string) => void
  /** Channels (or the whole space) cleared to zero unread from any device: dismisses stale phone notifications and updates badges. */
  onRoomsCleared?: (account: string, channels: readonly string[], allSpace?: boolean) => void
  /** An account's exact remaining per-channel unread/mention counts (on join, read, readall, and last-socket close). */
  onReadsChanged?: (account: string, reads: { channel: string; roomId?: string; unread: number; tagged: number }[]) => void
  /** The place's public card (name, icon, about, access, tags) changed; `listChanged` is true when rail/list metadata changed. */
  onCardChanged?: (listChanged: boolean) => void
  /** On a host of places: everything here is to be deleted, its creator asked. */
  remove?: () => void
  /**
   * The place everyone shares, named Rooftop: someone on a Rooftop account comes in with no invitation and makes rooms of
   * their own, which they lead; its moderators keep every room. Someone without an account still comes by a link.
   */
  open?: boolean
  /** Override the voice participant cap for this place (defaults to CALL_MAX). */
  callMax?: number
  /** Where a report says it came from, and where its pictures are: the place's address ('' for a server's own, when it has none). */
  address: string
  /** A report handed to whoever runs the server: false when its author reported too much today. */
  report: (given: ReportInput) => boolean
  /** True when this reporter is a guest or an account younger than 24 h (tightened report quota + mandatory profile reason). */
  isNewReporter?: (by: string) => boolean
  /** True when this reporter (or a strong linked alt) has a confirmed abuse strike and future reports must be silently ignored. */
  reportMuted?: (by: string, why?: string) => boolean
  /** Anti-burst cooldown in ms between two distinct reports from the same non-staff reporter (default 30 000). */
  reportCooldownMs?: number
  /** Seconds left in the global anti-burst report cooldown for `by` (0 when clear). */
  reportWaitSeconds?: (by: string, now?: number) => number
  /** True when this reporter already has an identical open report in reports.db (deduped before cooldown/quota). */
  reportSame?: (given: ReportInput) => boolean
  /** An account whoever runs the server turned away from all of it. */
  barred: (account: string) => boolean
  /** True when `author` must be invisible to `viewer` (shadowban, mutual isolation, or block). */
  hiddenFrom?: (authorAccount: string | null, viewerAccount: string | null) => boolean
  /** Someone tagged who is not here: the front desk tells their account, wherever they are in the app. */
  tagged?: (account: string, what: Tagged) => void
  /** Message posted in a permanent room: notifies phones of members who keep 'all' notifications on that room (`webhook`: a webhook or a bot, throttled per room). */
  roomMessage?: (accounts: string[], what: { base: string; room: string; roomId: string; from: string; fromAccount?: string; text: string; attach?: 'picture' | 'file'; defaultNotify?: 'all' | 'mentions' | 'muted'; webhook?: boolean; presentAccounts?: ReadonlySet<string> }) => void
  /** On the shared hub, how long an empty user-created room stays before closing automatically. */
  ephemeralMs?: number
  /** How long a dropped voice seat stays held before removal from UI and LiveKit together. */
  voiceGraceMs?: number
  /** Injectable wall-clock function (ms) for deterministic AFK inactivity tests; defaults to `Date.now`. */
  now?: () => number
  /** How often to sweep seated voice members for AFK auto-move, in ms (default 15 s; 0 disables background interval). */
  afkCheckIntervalMs?: number
  /** How often the card's numbers may be told again, in ms (default 10 s; 0 never). */
  numbersEveryMs?: number
  /** Canonical account avatars owned by the host's front desk: one avatar per account across every hosted place. */
  accountAvatar?: {
    bannerOf?: (account: string) => string | null | undefined
    of: (account: string) => string | null | undefined
    serve: (id: string, request: Request) => Promise<Response> | Response | null
    has?: (id: string) => boolean
  }
  /** Canonical account status phrases from the front desk. `set` is only provided on the shared main hub. */
  accountMood?: {
    of: (account: string) => string | null | undefined
    set?: (account: string, mood: string) => boolean
  }
  /** Canonical active profile display name from the front desk so new/returning joins reflect renames immediately. */
  accountDisplayName?: {
    of: (account: string) => string | null | undefined
  }
  /**
   * Runs `look`, which asks the questions below about many accounts, with what answers them read ahead in one go.
   * `look` only reads, and waits for nothing: what it would write would not be seen until it is over.
   */
  accountsTogether?: <T>(accounts: readonly string[], look: () => T) => T
  /** True when an account is currently online at the front desk (shared presence across every space it belongs to). */
  accountOnline?: (account: string) => boolean
  /** True when an account explicitly chose invisible mode at the front desk (suppresses server online dots unless in voice). */
  accountInvisible?: (account: string) => boolean
  /** The status an account shows at the front desk while online: away or busy, nothing when simply online. */
  accountStatus?: (account: string) => 'away' | 'busy' | undefined
  /** Staff-only client version/platform label for an account (never sent to non-staff viewers). */
  accountClient?: (account: string) => string | null
  /** One's own sound as the host's front desk keeps it: null when it is not that account's; undefined without a front desk here. */
  ownSound?: (account: string, file: string) => OwnSound | null | undefined
  /** Banned from a room here, or no longer: the front desk says again where one's friends are, that room said or not. */
  roomBanned?: (account: string) => void
  /** This account just entered a voice channel here: evict any active voice seat on other places or DM calls. */
  onVoiceEntered?: (account: string) => void
  /** Installed only on the official Hub. */
  onHubActivity?: (account: string, posted: boolean, sid: string | null, ua: string) => void
  onMetricAction?: (account: string, sid: string | null, ua: string, kind: CountKind, key: string) => void
  onMetricActivity?: (account: string, sid: string | null, ua: string) => void
  onMetricSeat?: (account: string | null, member: string, room: string, sid: string | null, ua: string, screen: boolean, camera?: boolean) => void
  /** Someone sat down in a voice channel here, moved, or got up (null): for the usage numbers. */
  onSeat?: (account: string | null, member: string, from: string | null, to: string | null) => void
  /** Whether anyone in a voice channel here is sharing their screen: for the usage numbers. */
  onStream?: (room: string, active: boolean) => void
  /** The 0-5 note after voice (usage.db): who is asked, and their answers. */
  rating?: Rating
  /** Optional anonymous aggregate UX counter hook (zero PII). */
  onTelemetry?: (event: string, detail?: string) => void
  /** Object storage (S3/R2) adapter and namespace prefix for this place's files. */
  blob: BlobStore
  blobNamespace: string
  /** Short slug identifying this place in admin tools (e.g. 'hub', 'guild', 'root'). */
  slug: string
  /** Records an anti-evasion signal (IP/device) when an account authenticates here. */
  onSignal?: (account: string, kind: 'ip' | 'device', value: string) => void
  /** Records verified account identity metadata (email, createdAt) from an ES256 pass. */
  onProfile?: (account: string, email?: string, createdAt?: number) => void
  /** An account signed in here, by the name its pass carries: the Rooftop team's five are put in the team. */
  onArrived?: (account: string, name: string) => void
  /** True when this account has platform staff inspection permission (`users.view`). */
  isStaff?: (account: string) => boolean
  /** Hot-reloadable max bytes allowed per uploaded public file on this server (default 1100 MiB). */
  getUploadMaxBytes?: () => number
  /** True when this account is a Platform Owner (`owner` in admin_roles): full owner rights in every shared hub room. */
  isPlatformOwner?: (account: string) => boolean
  /** True when this verified account holds the permanent Early Adopter '26 badge. */
  hasEarly26?: (account: string) => boolean
  /** True when this verified account has unlocked the Out 4 Blood profile badge. */
  hasO4bBadge?: (account: string) => boolean
  /** True when this verified account has unlocked the Werewolf profile badge. */
  hasWerewolfBadge?: (account: string) => boolean
  /** True when this account's session ID was recently revoked (remotely signed out). */
  isSidRevoked?: (account: string, sid?: string) => boolean
  /** True while this account exists and this session is open, where accounts are kept here. Elsewhere nobody can say. */
  stands?: (account: string, sid?: string) => boolean
  /** Staff-only inspection dossier lookup for a member on this place. */
  inspectMember?: (actor: string, targetAccount: string | null, member: MemberRow) => AdminInspectInfo | null
  /** True when server-side chat translation is configured (`POST /api/translate`). */
  translateEnabled?: () => boolean
  /** Automated Trust & Safety shield (`Auto-Guard`) for public/open spaces. */
  safety?: {
    engine: SafetyEngine
    enabled: () => boolean
    accountCreatedAt: (account: string) => number | null
    autoShadowban: (account: string, reason: string, durationHours?: number, meta?: Record<string, unknown>) => boolean
    isShadowbanned: (account: string) => boolean
    isAutoExempt: (account: string) => boolean
    alert: (info: { place: string; category: string; action: string; source: 'local' | 'llm' | 'raid' }) => void
    onError: (err: unknown) => void
  }
}

/** A single member currently connected to or seated in voice on a place (no email, IP, or location). */
export interface LivePlaceMember {
  id: string
  account: string | null
  name: string
  guest: boolean
  voice?: string
  screen?: boolean
  cam?: boolean
}

/** A place, open: what a listener hands its requests and its sockets to. */
export interface Live {
  slug: string
  address: string
  store: Store
  info: () => ServerInfo
  answer: (request: Request, bun: Listener) => Promise<Response | undefined>
  open: (ws: ServerWebSocket<Session>) => void
  message: (ws: ServerWebSocket<Session>, raw: string | Buffer) => void
  close: (ws: ServerWebSocket<Session>) => void
  /** Whether a member is currently authorized in a voice channel (active or within the disconnect grace window). */
  inVoice: (channel: string, id: string) => boolean
  /** What someone seated in a call may send out there (their voice, their screen), or null when they are not in it. */
  publishIn: (channel: string, id: string) => { speak: boolean; stream: boolean } | null
  /** Configured voice SFU region slug for a channel (`''` when using the server's default region). */
  roomRegion?: (channel: string) => string
  /** How many are here now, and how many of them in voice (the bot is nobody). */
  people: () => { online: number; voice: number }
  /** Who is currently connected here or seated in voice (the bot is excluded, zero PII). */
  presence: () => LivePlaceMember[]
  /** Nobody here, at the door or in, and nobody in voice: the place may close. */
  idle: () => boolean
  /** This account entered a voice room/call elsewhere: drop any voice seat held here and notify its holder. */
  evictVoice: (account: string) => void
  /** Broadcast a planned server restart countdown to every live socket in this place. */
  announceReboot: (at: number, seconds: number, reason?: string) => number
  /** Run one pass of the AFK inactivity auto-move check; returns how many members were moved. */
  checkAfk: () => number
  /** Run one pass of the scheduled events reminder/status sweep; returns how many reminders were delivered. */
  checkEvents: () => number
  /** Everyone is sent away and the file is closed. When `gone` is true, clients receive `gone` and media rooms close first. */
  shut: (gone?: boolean) => void
  /** Whoever runs the server takes a message back, as a moderator would: false when it is gone already. */
  drop: (message: number) => boolean
  /** Whoever runs the server turns a member away from here, as an admin's ban would. */
  ban: (member: string) => void
  /** Clear a place-level ban on a member (including guests without an account) and announce live. */
  unban: (member: string) => void
  /** An account was barred from all of it: out of here now, from every device. */
  putOutAccount: (account: string) => void
  /** An account was unbarred: clear any place-level ban flag too and announce live. */
  unbanAccount: (account: string) => void
  /** An account its owner deleted: out of here, and nothing it wrote or posted stays. */
  forgetAccount: (account: string) => void
  /** An account purged by a platform Owner: kicked and anonymized, preserving historical messages under « Compte supprimé ». */
  purgeAccountKeepMessages: (account: string) => void
  /** Hide a shadowbanned account's recent messages live on all other connected screens without deleting DB rows. */
  hideAccountMessagesLive: (account: string) => number
  /** The account's canonical avatar changed at the front desk: sync here and announce live. */
  syncAvatar: (account: string, avatar: string | null) => void
  /** The account's personal status phrase changed at the front desk: announce live where inherited. */
  syncMood: (account: string, mood: string) => void
  /** The account's verified @handle changed at the front desk: update handle (and name when following handle) and announce live. */
  syncHandle: (account: string, handle: string, prevHandle?: string, passExp?: number) => void
  /** The account's active profile display name changed at the front desk: sync member name and announce live. */
  syncDisplayName: (account: string, displayName: string) => void
  /** The account's global front-desk online state changed: announce live if currently visible and not locally connected. */
  syncPresence: (account: string) => void
  /** The account's shown status (away, busy or neither) changed at the front desk: its member is announced again. */
  syncStatus: (account: string) => void
  /** The account's permanent profile badges changed: announce live across connected clients. */
  syncBadges: (account: string) => void
  /** The account's active client version/platform label changed: push updated metadata to connected staff sockets only. */
  syncClient: (account: string) => void
  /** A specific session of this account was remotely revoked: disconnect its sockets and voice seat immediately. */
  kickSession: (account: string, sid: string) => void
  /** All other sessions of this account were remotely revoked: disconnect every socket except keepSid immediately. */
  kickOtherSessions: (account: string, keepSid: string | null) => void
  /** Read raw avatar bytes stored in this place (local disk or R2) for same-origin admin preview. */
  avatarBytes: (id: string) => Promise<{ bytes: Uint8Array; type: string } | null>
  /** Resolve the active member ID associated with a live WebSocket upload bearer token, or null if invalid/closed. */
  memberForUpload: (token: string) => string | null
  /** Resolve live session details (`memberId`, `sid`, `accountAuthed`) for an active WebSocket upload bearer token. */
  sessionForUpload: (token: string) => { memberId: string; sid: string | null; accountAuthed: boolean } | null
  /** Push live platform staff status (`users.view`) to all connected sockets of an account. */
  syncStaff: (account: string, staff: boolean) => void
  /** Set an account's per-place role (`member` | `mod` | `admin` | `owner`) and announce live; false when not a member. */
  setAccountPlaceRole: (account: string, role: 'member' | 'mod' | 'admin' | 'owner') => boolean
  /** Mark every readable text channel read for an account and sync home unread counters; false when not an active member. */
  markAllReadForAccount: (account: string) => boolean
  /** Multi-server Home Catch-up rows for this account (all visible text channels + voice rooms paired with chat). */
  catchupForAccount: (
    account: string,
    opts?: {
      slug?: string
      roomNotify?: (roomId: string, fallback: RoomNotifyMode) => RoomNotifyMode
    },
  ) => CatchupChannelItem[]
  /** Readable text channels of this place for an active member account, with unread counts and write permission. */
  agentChannelsForAccount: (
    account: string,
    roomNotify?: (roomId: string, fallback: RoomNotifyMode) => RoomNotifyMode,
  ) => { serverName: string; channels: AgentChannelSummary[] } | null
  /** Resolve one readable text channel by id for an active member account without scanning history or other servers. */
  agentChannelMeta: (account: string, channelId: string) => { serverName: string; channelName: string; canWrite: boolean } | null
  /** Paginated history of one readable text channel for an active member account. */
  agentReadChannel: (
    account: string,
    channelId: string,
    opts: { limit: number; before?: number; roomNotify?: (roomId: string, fallback: RoomNotifyMode) => RoomNotifyMode },
  ) => { serverName: string; channelName: string; canWrite: boolean; unread: number; mentions: number; notes: AgentChannelNote[]; more: boolean } | null
  /** Unread messages of one readable text channel for an active member account (newest `limit`, ascending). */
  agentUnreadChannelNotes: (account: string, channelId: string, limit: number) => AgentChannelNote[]
  /** Search across all readable text channels and child threads of this place for an active member account. */
  agentSearchChannels: (account: string, query: string, limit: number, sort?: SearchSort) => { serverName: string; hits: AgentChannelHit[] } | null
  /** Mark one readable text channel read for an active member account and sync unread counters live. */
  agentMarkChannelRead: (account: string, channelId: string) => boolean
  /** Verify read + write + unpaused permissions on a text channel before saving an agent draft or posting. */
  agentCanWriteChannel: (account: string, channelId: string) => { ok: true } | { ok: false; status: number; error: string }
  /** Upload an attachment to a readable, writable, non-encrypted text channel as an active member account (enforces PERM.ATTACH_FILES & full antivirus scan). */
  agentUploadChannelFile: (
    account: string,
    channelId: string,
    request: Request,
    url: URL,
  ) => Promise<{ ok: true; file: FileRef } | { ok: false; status: number; error: string; code?: string }>
  /** Post a message (text and/or uploaded attachments) to a readable, writable text channel as an active member account (enforces slowmode & broadcasts live). */
  agentSendChannel: (
    account: string,
    channelId: string,
    text: string,
    reply?: number,
    persona?: MessagePersona,
    files?: string[],
  ) => { ok: true; note: AgentChannelNote } | { ok: false; status: number; error: string; wait?: number }
  /** Summary of this server for an authenticated AI agent (null if account is neither member nor owner). */
  agentServerSummary: (account: string) => AgentServerSummary | null
  /** Full server structure (settings, categories, channels, roles, invite link) for an authenticated AI agent. */
  agentServerDetail: (account: string, appOrigin: string, includePrivateInvite?: boolean) => AgentServerDetail | null
  /** Apply declarative initial setup (about, site, rules, categories, channels, roles) right after creating a server. */
  agentBootstrapServer: (account: string, accountName: string, appOrigin: string, setup: AgentServerSetupInput) => AgentActionResult<{ server: AgentServerDetail }>
  /** Update server settings or rotate invite link (never deletes a server). */
  agentUpdateServerSettings: (account: string, accountName: string, appOrigin: string, patch: AgentServerSettingsPatch) => Promise<AgentActionResult<{ server: AgentServerDetail }>>
  /** Upload/replace or clear the server icon or banner image (admin/owner only). */
  agentSetServerMedia: (
    account: string,
    accountName: string,
    appOrigin: string,
    kind: 'icon' | 'banner',
    bytes: Uint8Array | null,
    dims?: { width?: number; height?: number },
  ) => Promise<AgentActionResult<{ server: AgentServerDetail; file?: FileRef }>>
  /** List custom emojis of this server for a member/owner. */
  agentListEmojis: (account: string) => AgentServerEmoji[] | null
  /** Upload and add a custom emoji to this server (admin/owner only). */
  agentAddEmoji: (
    account: string,
    accountName: string,
    name: unknown,
    bytes: Uint8Array,
    dims?: { width?: number; height?: number },
  ) => Promise<AgentActionResult<{ emoji: AgentServerEmoji }>>
  /** Delete a custom emoji from this server (admin/owner only). */
  agentDeleteEmoji: (account: string, accountName: string, emojiId: string) => AgentActionResult<{ deleted: string }>
  /** Create a category in a server where the account may manage channels. */
  agentCreateCategory: (account: string, accountName: string, name: unknown) => AgentActionResult<{ category: Category }>
  /** Rename a category in this server. */
  agentRenameCategory: (account: string, accountName: string, categoryId: string, name: unknown) => AgentActionResult<{ category: Category }>
  /** Delete a category (keeps its channels uncategorized). */
  agentDeleteCategory: (account: string, accountName: string, categoryId: string) => AgentActionResult<{ deleted: string }>
  /** Reorder categories in this server. */
  agentReorderCategories: (account: string, accountName: string, ids: unknown) => AgentActionResult<{ categories: Category[] }>
  /** Create a text or voice channel in this server. */
  agentCreateChannel: (account: string, accountName: string, input: AgentChannelInput) => AgentActionResult<{ channel: AgentServerChannel }>
  /** Update a channel in this server. */
  agentUpdateChannel: (account: string, accountName: string, channelId: string, patch: AgentChannelUpdatePatch) => AgentActionResult<{ channel: AgentServerChannel }>
  /** Upload/replace or clear a channel image in this server. */
  agentSetChannelImage: (
    account: string,
    accountName: string,
    channelId: string,
    bytes: Uint8Array | null,
    dims?: { width?: number; height?: number },
  ) => Promise<AgentActionResult<{ channel: AgentServerChannel; file?: FileRef }>>
  /** Delete a text or voice channel in this server. */
  agentDeleteChannel: (account: string, accountName: string, channelId: string) => AgentActionResult<{ deleted: string }>
  /** Reorder text or voice channels in this server. */
  agentReorderChannels: (account: string, accountName: string, kind: unknown, ids: unknown) => AgentActionResult<{ channels: AgentServerChannel[] }>
  /** Create a custom role in this server. */
  agentCreateRole: (account: string, accountName: string, input: AgentRoleInput) => AgentActionResult<{ role: AgentServerRole }>
  /** Update a role in this server. */
  agentUpdateRole: (account: string, accountName: string, roleId: string, patch: AgentRoleUpdatePatch) => AgentActionResult<{ role: AgentServerRole }>
  /** Delete a custom role in this server. */
  agentDeleteRole: (account: string, accountName: string, roleId: string) => AgentActionResult<{ deleted: string }>
  /** Reorder custom roles in this server. */
  agentReorderRoles: (account: string, accountName: string, ids: unknown) => AgentActionResult<{ roles: AgentServerRole[] }>
  /** List incoming webhooks of a text channel (summaries only, zero secret tokens). */
  agentListWebhooks: (account: string, accountName: string, channelId: string) => AgentActionResult<{ webhooks: WebhookSummary[] }>
  /** Create an incoming webhook on a text channel (secret URLs returned once). */
  agentCreateWebhook: (account: string, accountName: string, channelId: string, input: AgentWebhookInput) => AgentActionResult<AgentWebhookSecretResult>
  /** Update an incoming webhook on a text channel. */
  agentUpdateWebhook: (account: string, accountName: string, channelId: string, webhookId: string, patch: AgentWebhookUpdatePatch) => AgentActionResult<{ webhook: WebhookSummary }>
  /** Upload/replace or clear an incoming webhook avatar on a text channel. */
  agentSetWebhookAvatar: (
    account: string,
    accountName: string,
    channelId: string,
    webhookId: string,
    bytes: Uint8Array | null,
    dims?: { width?: number; height?: number },
  ) => Promise<AgentActionResult<{ webhook: WebhookSummary; file?: FileRef }>>
  /** Rotate an incoming webhook token (new secret URLs returned once). */
  agentRotateWebhook: (account: string, accountName: string, channelId: string, webhookId: string) => AgentActionResult<AgentWebhookSecretResult>
  /** Delete an incoming webhook on a text channel. */
  agentDeleteWebhook: (account: string, accountName: string, channelId: string, webhookId: string) => AgentActionResult<{ deleted: string }>
}

export interface AgentWebhookInput {
  name: unknown
  color?: unknown
  githubSecret?: unknown
}

export interface AgentWebhookUpdatePatch {
  name?: unknown
  color?: unknown
  enabled?: unknown
  githubSecret?: unknown
}

export interface AgentWebhookSecretResult {
  webhook: WebhookSummary
  url: string
  githubUrl: string
}

/** One connection, at the door or in. */
export interface Session {
  /** The place this connection came to. */
  at: Live
  /** The doorkeeper's number for it, when one is in front (`readHeldPass`). */
  line?: string
  nonce: string
  id: string | null
  /** Public session id carried by the Rooftop account pass, for live multi-device revocation. */
  sid: string | null
  /** True only when this WebSocket authenticated with a verified ES256 Rooftop account pass (never bare device key). */
  accountAuthed?: boolean
  /** Client IP address extracted from proxy/socket headers on WS upgrade. */
  ip?: string
  /** Trusted ISO-3166 alpha-2 country code from reverse proxy on WS upgrade (used for Auto voice region routing). */
  country?: string
  /** Public origin seen on WS upgrade (fallback when `given.address` is unset on self-hosted servers). */
  origin?: string
  /** Rooftop's app on a phone, by its own name on WS upgrade. */
  phone: boolean
  /** False while the client keeps this socket warm in its multi-server pool without looking at it (defaults true). */
  viewing?: boolean
  metricUA?: string
  /** The key this device signed in with: the same device back on a new connection carries it again. */
  key: string | null
  /** The address passkeys are tied to for this connection, and what a new passkey must sign. */
  rp: string
  enrol: string
  /** What lets this connection post pictures over HTTP while it lasts. */
  upload: string
  /** How many codes this connection asked to have mailed. */
  mails: number
  /** At the door with a QR code on screen: the pass it carries. */
  pass: string
  /** What this socket may still send right now. */
  tokens: number
  stamp: number
  /** Active E2EE device ID published on this connection (for encrypted private channels). */
  e2eeDeviceId?: string
}

/** A browser's signalling on its way to the media server: what comes before the way is open waits. */
export interface Pipe {
  pipe: string
  up: WebSocket | null
  held: (string | Buffer)[]
  auth?: string
  ip?: string
}

/** What listens for every place at once, and hands each connection over. */
export type Listener = Server<Session | Pipe | HomeSession>

/** A member with the roles they hold here. */
export type RichMember = MemberRow & { platformOwner?: true; roleIds?: string[] }

/** The channels as they are now, read once for every viewer. */
export type ChannelViewCtx = {
  all: Channel[]
  waiting: Map<string, number>
  banners: Map<string, Record<string, string>>
  hushedIn: Map<string, string[]>
  deafenedIn: Map<string, string[]>
  paused: Map<string, Record<string, number>>
  visitorsByChannel: Map<string, Set<string>> | null
  occupiedVoice: Set<string>
  roles: Role[]
  overrides: Map<string, ChannelOverride[]>
}

/** Who sent a message, and what they are here. */
export interface From {
  ws: ServerWebSocket<Session>
  id: string
  me: RichMember
  /** Whoever owns the place itself: its owner on a server of one's own, the hub's on the hub (its own rooms alone). */
  placeOwner: boolean
  /** Holds the `admin` role, below the owner: settings, channels and webhooks, never deleting or handing over the server. */
  placeAdmin: boolean
  ownsOrAdmin: (room: Channel | null | undefined) => boolean
  /** Whether they own the place; told no when they do not. */
  admin: () => boolean
}

/** What the door answers itself (sockets.ts). Every other message has its handler in messages/: one without does not compile. */
type AtTheDoor = 'hello' | 'email' | 'qr' | 'ping' | 'viewing'
export type Handlers = { [T in Exclude<ClientMessage['t'], AtTheDoor>]: (from: From, message: Extract<ClientMessage, { t: T }>) => void }

/** What a place can do, by subject: one file each. */
export interface Parts {
  members: ReturnType<typeof openMembers>
  rights: ReturnType<typeof openRights>
  rooms: ReturnType<typeof openRooms>
  voice: ReturnType<typeof openVoice>
  moderation: ReturnType<typeof openModeration>
  safety: ReturnType<typeof openPlaceSafety>
  reads: ReturnType<typeof openReads>
  notify: ReturnType<typeof openNotify>
  catchup: ReturnType<typeof openCatchup>
  watch: ReturnType<typeof openWatch>
  hooks: ReturnType<typeof openHooks>
  door: ReturnType<typeof openDoor>
  page: ReturnType<typeof openPage>
  files: ReturnType<typeof openFiles>
  e2ee: ReturnType<typeof openPlaceE2ee>
  events: ReturnType<typeof openEvents>
}

/** A place while it is open: what it holds, and what it can do. */
export interface Place extends ReturnType<typeof openState>, Parts {}
