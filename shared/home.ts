import type { InventorySnapshot, LootCrate } from './badges'
import type { DeskState } from './desk'
import type { E2eeClientOp, E2eeServerOp, EncryptedMessageEnvelope } from './e2ee'
import type { MlsClientOp, MlsServerOp } from './mls'
import type { AdminInspectInfo, FileAttachmentMeta, FileRef, RateClient, RateServer, Reaction, ReplyRef, ReportWhy, WebhookEmbed } from './protocol'
import type { SearchHas, SearchSort } from './search'
import type { MessagePersona, Profile, ProfileInput } from './profiles'
import type { OwnSound, Played } from './soundbox'
import type { SpaceFolder } from './space-folders'
import type { SpaceEntry } from './spaces'

/**
 * Friends and what they write to each other. It belongs to the person, not to a server: one
 * connection per device, to the front desk, on their Rooftop account. Someone is connected or not,
 * with MSN-style presence (online, away, busy, invisible) and an optional short personal message.
 */
export const PRESENCE_STATUSES = ['online', 'away', 'busy', 'invisible'] as const
export type PresenceStatus = (typeof PRESENCE_STATUSES)[number]
export const isPresenceStatus = (raw: unknown): raw is PresenceStatus =>
  (PRESENCE_STATUSES as readonly unknown[]).includes(raw)

/** Longest personal status message shown under a person's name (MSN-style). */
export const MOOD_MAX = 80
export const MOOD_EMOJI_MAX = 16
export const cleanMood = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MOOD_MAX) : ''
export const cleanMoodEmoji = (raw: unknown): string =>
  typeof raw === 'string' ? raw.replace(/[\r\n\t\s]+/g, '').trim().slice(0, MOOD_EMOJI_MAX) : ''

export const MOOD_EXPIRIES = ['30m', '1h', '4h', 'today', 'never'] as const
export type MoodExpiry = (typeof MOOD_EXPIRIES)[number]
export function moodExpiryEnd(choice: MoodExpiry, now: Date = new Date()): number | null {
  if (choice === 'never') return null
  if (choice === 'today') {
    const end = new Date(now)
    end.setHours(23, 59, 59, 999)
    return end.getTime()
  }
  return now.getTime() + { '30m': 30, '1h': 60, '4h': 240 }[choice] * 60_000
}

/** Account-synced per-DM / group preferences: pin, close/hide, and mute/snooze. */
export interface DmPref {
  with: string
  pinned?: boolean
  hidden?: boolean
  muted?: boolean
  mutedUntil?: number
}

export const isDmMuted = (pref: Pick<DmPref, 'muted' | 'mutedUntil'> | undefined, now = Date.now()): boolean =>
  !!pref && (pref.muted === true || (typeof pref.mutedUntil === 'number' && pref.mutedUntil > now))

/**
 * The account's servers column, the same on every device: its order (`spaceOrder`, for apps that know no folders) and its
 * folders. Which folders are open is each device's own.
 */
export interface SpaceLayout {
  order: string[]
  folders: SpaceFolder[]
  /** When it last changed, by the server's clock, later at each write; 0: the account never saved folders. */
  at: number
}
/** So many servers are placed, and so many folders kept. */
export const SPACE_LAYOUT_MAX = 100

/** Who may initiate a direct message with this account. */
export const DM_PRIVACY_MODES = ['friends', 'private_servers', 'servers', 'everyone'] as const
export type DmPrivacy = (typeof DM_PRIVACY_MODES)[number]
export const DEFAULT_DM_PRIVACY: DmPrivacy = 'private_servers'
export const isDmPrivacy = (raw: unknown): raw is DmPrivacy =>
  (DM_PRIVACY_MODES as readonly unknown[]).includes(raw)

/** Anti-spam caps on cold DM message requests before acceptance. */
export const DM_REQUESTS_PER_DAY = 5
export const DM_REQUEST_MIN_AGE_MS = 48 * 60 * 60 * 1000

const DM_LINK_RE = /(?:https?:\/\/|www\.|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|io|gg|app|dev|co|fr|de|es|uk|jp|cn|ru|me|tv|xyz|info|biz|ai|sh|ly|to|cc|link|click|site|online|top|shop|store|pro|live|cloud|page|vip)\b(?:\/[^\s]*)?)/i

/** True when a cold DM message request contains a URL or domain link (disallowed before acceptance). */
export const hasLinkInDmRequest = (text: string): boolean => DM_LINK_RE.test(text)

/** Who may send a friend request to this account. */
export const FRIEND_PRIVACY_MODES = ['everyone', 'servers', 'nobody'] as const
export type FriendPrivacy = (typeof FRIEND_PRIVACY_MODES)[number]
export const isFriendPrivacy = (raw: unknown): raw is FriendPrivacy =>
  (FRIEND_PRIVACY_MODES as readonly unknown[]).includes(raw)

/** A pending incoming message request from a non-friend. */
export interface DmRequest {
  /** Absent for incoming requests. History never grants the right to send. */
  mode?: 'history' | 'compose'
  from: string
  name: string
  avatar?: string
  preview: string
  at: number
  unread: number
}

/** Format a DM/group call duration in seconds cleanly in FR or EN (e.g. "12 min 34 s" / "12m 34s"). */
export function formatCallDuration(seconds: number, lang: 'fr' | 'en' = 'fr'): string {
  const total = Math.max(0, Math.round(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (lang === 'en') {
    if (h > 0) return `${h}h ${m}m`
    if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`
    return `${s}s`
  }
  if (h > 0) return `${h} h ${m} min`
  if (m > 0) return s > 0 ? `${m} min ${s} s` : `${m} min`
  return `${s} s`
}

/** Per-room notification levels synced per account across every device. */
export const ROOM_NOTIFY_MODES = ['all', 'mentions', 'muted'] as const
export type RoomNotifyMode = (typeof ROOM_NOTIFY_MODES)[number]
export const isRoomNotifyMode = (raw: unknown): raw is RoomNotifyMode =>
  (ROOM_NOTIFY_MODES as readonly unknown[]).includes(raw)

/** Account-synced favorite/pinned flag, follow/hide/visit state, and notification mode for a room. */
export interface RoomPref {
  room: string
  pinned: boolean
  notify: RoomNotifyMode
  /** Set for a while (« Couper 1 h »): `notify` holds until then (ms), then the room is back to `back`. */
  until?: number
  back?: RoomNotifyMode
  followed?: boolean
  hidden?: boolean
  lastVisited?: number
  visits?: number
}

/** A room cut for a while is cut for a week at most. */
export const SNOOZE_MAX = 7 * 24 * 60 * 60 * 1000
/** « Couper pour… »: 15 min, 1 h, 8 h, or until tomorrow 8 h. */
export const SNOOZES = ['15m', '1h', '8h', 'tomorrow'] as const
export type Snooze = (typeof SNOOZES)[number]
/**
 * When a cut chosen now ends: « jusqu'à demain » is the next morning at 8 h, in the device's own time (chosen in the
 * small hours, that is this very morning: the night is still the evening before).
 */
export function snoozeEnd(choice: Snooze, now: Date = new Date()): number {
  if (choice === 'tomorrow') {
    const end = new Date(now)
    if (now.getHours() >= 4) end.setDate(end.getDate() + 1)
    end.setHours(8, 0, 0, 0)
    return end.getTime()
  }
  return now.getTime() + { '15m': 15, '1h': 60, '8h': 480 }[choice] * 60_000
}
/** What a room's setting says now: a cut for a while is over at `until`, and the room is back to what it was. */
export const notifyNow = (pref: Pick<RoomPref, 'notify' | 'until' | 'back'> | undefined, now = Date.now()): RoomNotifyMode =>
  !pref ? 'all' : pref.until && now >= pref.until ? (pref.back ?? 'all') : pref.notify

/** Account-synced `room_prefs` key for muting an entire server across desktop, web, iOS, and Android. */
export const spaceNotifyKey = (slug: string): string => {
  const clean = slug.trim().toLowerCase()
  return clean ? `space:${clean}` : ''
}

export type DeviceKind = 'desktop' | 'web' | 'ios' | 'android' | 'agent'
export interface AgentDraft {
  with: string
  text: string
  reply?: number
  at: number
}
export type DesktopEngine = 'rust' | 'electron'
export interface DeviceHint {
  kind?: DeviceKind
  os?: string
  browser?: string
  version?: string
  engine?: DesktopEngine
}
export interface LiveDevice {
  id: string
  kind: DeviceKind
  os: string
  browser?: string
  version?: string
  engine?: DesktopEngine
  connectedAt: number
  where?: Where
  current?: true
}

export interface Where {
  base: string
  server: string
  /** The room's name, and its id to go straight to it. */
  room?: string
  roomId?: string
}

/** Official Rooftop Support system DM account (text-only, never requires a friendship link). */
export const SUPPORT_BOT_ID = 'sys-rooftop-support'
export const SUPPORT_BOT_NAME = 'Support Rooftop'

export type LastPreviewKind =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'file'
  | 'gif'
  | 'wizz'
  | 'sound'
  | 'call'
  | 'call_missed'
  | 'pin'
  | 'system'
  | 'e2ee'

/** Lightweight summary of the latest visible message in a DM or group conversation, synced on `welcome`. */
export interface LastNotePreview {
  id: number
  from: string
  /** Resolved author display name (used in group rows before opening message history). */
  fromName?: string
  /** Single-line plaintext excerpt (<= 140 chars). Always `''` when `e2ee` is present. */
  text: string
  at: number
  kind?: LastPreviewKind
  /** Non-E2EE attachment count when previewing media/files without caption text. */
  fileCount?: number
  /** Duration in seconds for completed DM/group calls. */
  callDurationSec?: number
  /** Post-quantum E2EE envelope so clients decrypt the conversation preview locally (zero server plaintext). */
  e2ee?: EncryptedMessageEnvelope
}

export interface Person {
  /** Optional 3:1 image in Home storage. The accent remains the fallback. */
  profileBanner?: string
  id: string
  name: string
  avatar?: string
  online: boolean
  afk?: boolean
  /** Official Rooftop system account (e.g. Support Rooftop): text-only, verified badge. */
  official?: true
  /** Verified Rooftop team member (owner/staff): strictly visual anti-scam badge, never grants private-server powers. */
  rooftopTeam?: true
  /** Permanent Early Adopter '26 profile badge. */
  early26?: true
  /** Out 4 Blood achievement reward profile badge. */
  o4b?: true
  /** Werewolf achievement reward profile badge. */
  werewolf?: true
  /** Live presence when online: 'online' (default), 'away', 'busy' (Do Not Disturb), or 'invisible'. */
  status?: PresenceStatus
  /** Short personal status message shown under their name while connected. */
  mood?: string
  /** Optional emoji shown alongside the personal status message. */
  moodEmoji?: string
  /** Optional expiry timestamp (ms) after which the personal status message clears automatically. */
  moodUntil?: number
  /** Optional active alt display name when different from their account @pseudo. */
  displayName?: string
  /** Synced primary profile color (#RRGGBB). */
  color?: string
  where?: Where
  /** What they wrote that was not read yet. */
  unread: number
  /** Server-synced timestamp (ms) of the latest message in this conversation (omitted when none). */
  lastAt?: number
  /** Server-synced summary of the latest visible message in this conversation (omitted when none). */
  lastPreview?: LastNotePreview
}

/** Normalized MSN presence for any friend or self: offline, online, away, busy, or invisible. */
export function personStatus(person: Pick<Person, 'online' | 'afk' | 'status'>): PresenceStatus | 'offline' {
  if (!person.online) return 'offline'
  if (person.status === 'invisible') return 'invisible'
  if (person.status === 'busy') return 'busy'
  if (person.status === 'away' || person.afk) return 'away'
  return 'online'
}

export interface Note {
  id: number
  from: string
  text: string
  at: number
  files?: FileRef[]
  /** Who put which emoji under it: the two of them, by account. */
  reactions?: Reaction[]
  /** A wizz, written in the conversation: its text is for apps from before. */
  wizz?: true
  /** A sound of the soundbox, played when it arrives: its text is for apps from before. */
  sound?: Played
  /** A sound played to the conversation's call, kept as a line of it: heard there already, never played on arrival, never
   * waiting to be read. Its text is for apps from before, which see it as words. */
  heard?: Played
  /** A call started here, written in the conversation. */
  call?: true
  /** Duration of a completed call in seconds (set once the call ends after being answered). */
  callDurationSec?: number
  /** True when the call ended / timed out / was declined without any callee joining. */
  callMissed?: true
  /** Discreet system event line in a group conversation (member added/left/removed, renamed, owner transferred). */
  system?: true
  /** With `system`: « X pinned a message », written by who pinned it; its `reply` is the note pinned. */
  pin?: true
  /** The message this note replies to, if any. */
  reply?: ReplyRef
  /** When its author last changed its words (ms): shown as « edited ». Absent for a note never edited. */
  edited?: number
  /** The sender's `nonce` of the `say` that wrote it, on the live note only. */
  nonce?: string
  /** Frozen character/style snapshot at send time so switching profiles never rewrites RP history. */
  persona?: MessagePersona
  /** Whether this note is pinned in the DM/group conversation. */
  pinned?: boolean
  /** Post-quantum OpenMLS X-Wing encrypted message envelope (`text` stays empty on server). */
  e2ee?: EncryptedMessageEnvelope
  /** Conversation target id when returned inside a multi-conversation search (`with: '*'`). */
  with?: string
}

export type GlobalSearchScope = 'all' | 'dms' | 'servers'

/** One message hit returned by unified cross-DM / cross-server search (`search_all_results`). */
export interface GlobalSearchHit {
  kind: 'dm' | 'group' | 'channel'
  /** Friend/group id for DMs & groups, or channel/thread id for server channels. */
  with: string
  /** Display name of the friend, group, or channel/thread. */
  chatName: string
  serverSlug?: string
  serverName?: string
  serverUrl?: string
  /** Parent text channel id when the hit lives inside a thread. */
  parentChannelId?: string
  id: number
  from: string
  name: string
  text: string
  at: number
  files?: FileRef[]
  embeds?: WebhookEmbed[]
  pinned?: boolean
}

export interface MutualFriend {
  id: string
  name: string
  avatar?: string
}

export interface MutualServer {
  address: string
  name: string
  icon?: string
}

/** A conversation of several friends: its id starts with « g: », where a friend's is their account. */
export interface Group {
  id: string
  /** Given by one of them; empty, it is called by the names of who is in it. */
  name: string
  /** Optional custom icon (uploaded file id, preset avatar, or emoji). */
  icon?: string
  /** Creator (or oldest remaining member) who may remove members from the group. */
  owner?: string
  people: { id: string; name: string; avatar?: string; rooftopTeam?: true }[]
  unread: number
  /** Server-synced timestamp (ms) of the latest message in this group (omitted when none). */
  lastAt?: number
  /** Server-synced summary of the latest visible message in this group (omitted when none). */
  lastPreview?: LastNotePreview
}
export const GROUP_MAX = 10
export const isGroupId = (id: string): boolean => id.startsWith('g:')

/** Someone in a call of a conversation: how they sound, and what they show. */
export interface InCall { id: string; muted: boolean; deafened: boolean; listen?: boolean; cam?: boolean; screen?: boolean; layers?: string; noClips?: true; recording?: true }

/** `forbidden`: the note is someone else's (to `edit` or `unsay` it). */
export type HomeError = 'nobody' | 'self' | 'friends' | 'slow' | 'slow_down' | 'unsure' | 'bad' | 'detail_required' | 'full' | 'no_media' | 'forbidden' | 'sound_limit' | 'e2ee_required' | 'request_pending' | 'request_text_only' | 'request_too_new'

/** The pseudo in what someone typed or pasted: MaT, @MaT, rooftop.gg/i/@MaT, rooftop.gg/player/MaT. */
export function pseudoIn(typed: string): string {
  const said = typed.trim()
  const path = /^(?:[a-z]+:\/\/)?[^/@\s]+\.[^/\s]+(\/[^?#\s]*)/i.exec(said)?.[1] ?? ''
  const found = /^\/(?:i\/(?:@|%40)|player\/)([^/]+)\/?$/i.exec(path)?.[1]
  try { return (found ? decodeURIComponent(found) : said).replace(/^@/, '') } catch { return said }
}

export type HomeClient =
  | { t: 'hello'; pass: string; device?: DeviceHint; silent?: boolean }
  /** A computer's app: one is at it (« active », the last hand `ago` ms back), it is « locked » (`ago` ms back), or it cannot tell. */
  | { t: 'desk'; state: DeskState; ago: number }
  /** Explicitly join a public server from the directory so it is added to one's synced space list immediately (including regional hosts). */
  | { t: 'space_join'; slug: string }
  /** Off one's list of spaces, once out of it (the space itself is left by /api/leave). Older apps say it alone, « Retirer de la liste »: still a member, the list has it again at the next notification. */
  | { t: 'space_drop'; slug: string }
  /** Mark every readable text channel of a space as read without switching to it. */
  | { t: 'space_read'; slug: string }
  /** Save the user's custom drag-and-drop server rail order so every device displays spaces in the exact same order. */
  | { t: 'space_order'; order: string[] }
  /** The order and the folders together, instead of `space_order`, after the person changed them (never in answer to a received layout): the last write wins. */
  | { t: 'space_layout'; order: string[]; folders: SpaceFolder[] }
  /** Ask someone by their pseudo; when they asked first, this says yes. */
  | { t: 'add'; name: string }
  /** Say yes to someone who asked. */
  | { t: 'accept'; id: string }
  /** No to someone who asked, back on what we asked, or the end of a friendship. */
  | { t: 'remove'; id: string }
  /** `id` is an account id, or `name:<accountHandle>` for someone met on a server, friend or not. Said twice, it changes nothing.
   * `nonce` comes back on its error, so a refused block is not taken for a refused friend request. */
  | { t: 'block'; id: string; on: boolean; nonce?: string }
  /** Tell whoever runs the server about someone, or about one of their messages to me (for E2EE notes, server holds no plaintext so any voluntary excerpt is submitted in `detail`). */
  | { t: 'report'; why: ReportWhy; with: string; note?: number; detail?: string; nonce?: string }
  /** `to` is a friend or a group; `sound`: a sound of the soundbox instead of words, `call` when it was played to the
   * conversation's call one is in, its line then one every two seconds; `streamed` when audio is cast live over WebRTC; `reply`: parent note id.
   * `nonce`: the sender's own name for this send, as in a room's `say`: the same send come again is the note already written.
   * For E2EE sends (`e2ee` set), `text` must be `''` and plaintext metadata (`fileMeta`, `persona`) are forbidden on the wire. */
  | { t: 'say'; to: string; text: string; files?: string[]; fileMeta?: Record<string, FileAttachmentMeta>; sound?: Played; call?: true; streamed?: boolean; reply?: number; nonce?: string; persona?: MessagePersona; e2ee?: undefined }
  | { t: 'say'; to: string; text: ''; files?: string[]; fileMeta?: never; sound?: never; call?: never; streamed?: never; reply?: number; nonce?: string; persona?: never; e2ee: EncryptedMessageEnvelope }
  /** A group with this friend and these, or these added to a group (`with` is its id). Only one's friends. */
  | { t: 'group'; with: string; add: string[]; name?: string; icon?: string }
  | { t: 'leavegroup'; group: string }
  | { t: 'kickgroup'; group: string; who: string }
  | { t: 'namegroup'; group: string; name?: string; icon?: string | null }
  | { t: 'icongroup'; group: string; icon: string | null }
  | { t: 'transfergroup'; group: string; to: string }
  /** One of one's own sounds, kept or renamed (its file uploaded with `?sound`); or let go. */
  | { t: 'sound'; file: string; name: string; emoji?: string }
  | { t: 'unsound'; file: string }
  /** In the call of a conversation (started when nobody is in it, which rings the others), how one sounds; null to leave it. */
  | { t: 'voice'; with: string; muted: boolean; deafened: boolean; listen?: boolean; cam?: boolean; screen?: boolean; layers?: string; noClips?: true; recording?: true; resume?: boolean }
  | { t: 'voice'; with: null }
  /** The way into the call's room asked again. */
  | { t: 'media'; with: string }
  /** Untrusted MLS Delivery Service signaling for post-quantum DM/group call E2EE (`mls-xwing-sframe-v1`). */
  | ({ t: 'mls'; with: string } & MlsClientOp)
  /** Persistent post-quantum E2EE messaging (Device KeyPackages, MLS commits/welcomes, opaque AMK vault). */
  | ({ t: 'e2ee' } & E2eeClientOp)
  /** Not taking this call: the ringing stops on every device of mine. */
  | { t: 'decline'; with: string }
  /** Re-ring unjoined participants of an active DM/group call (15s cooldown). */
  | { t: 'ring'; with: string; target?: string }
  /** Update account DM and friend-request privacy settings. */
  | { t: 'set_privacy'; dmPrivacy?: DmPrivacy; friendPrivacy?: FriendPrivacy }
  /** Accept, silently ignore, or block an incoming DM message request. */
  | { t: 'dm_start'; name: string }
  | { t: 'dm_request_action'; from: string; action: 'accept' | 'ignore' | 'block' }
  /** Shake a friend's window, or a group's windows, with a sound: one every ten seconds from one person to a conversation. */
  | { t: 'wizz'; to: string }
  /** Ephemeral indicator while writing in a DM or group conversation. */
  | { t: 'typing'; to: string }
  /** An emoji under one of the messages of a conversation, or taken back when it was already mine. */
  | { t: 'react'; with: string; note: number; emoji: string }
  /**
   * One's own note in a conversation (`with`: the friend, or the group's id), deleted for good with its reactions: its
   * author alone, no time limit, nobody else (not a group's owner). Everyone of the conversation, every device, gets
   * `unnoted`; `open` and `older` no longer have it, and a reply to it shows `reply.gone`.
   * Refusals, as `error`: `friends` (not in this conversation any more), `bad` (no such note in it), `forbidden` (not
   * one's own).
   */
  | { t: 'unsay'; with: string; note: number }
  /**
   * New words for one's own note in a conversation: its author alone, no time limit. Cleaned as in `say`, at most
   * MESSAGE_MAX; empty words only when it carries files. A wizz, a sound or a call line is not words: refused (`bad`).
   * Everyone of the conversation, every device, gets `edited` with the whole note, `edited` set to when; `open` and
   * `older` replay the new words with the same mark, the old words are not kept. Same refusals as `unsay`.
   */
  | { t: 'edit'; with: string; note: number; text: string; e2ee?: undefined }
  | { t: 'edit'; with: string; note: number; text: ''; e2ee: EncryptedMessageEnvelope }
  /** Their conversation on screen: its last page (or incremental delta after `after`), and what it holds is read. */
  | { t: 'open'; with: string; after?: number; around?: number }
  | { t: 'older'; with: string; before: number }
  /** Mark a conversation read up to its latest note, move the read cursor to `upTo`, or set `unread: true` to mark the latest incoming message unread. */
  | { t: 'read'; with: string; upTo?: number; force?: boolean; unread?: boolean }
  /** Full-text search inside a DM or group conversation (`with: '*'` searches all readable DMs and groups). */
  | { t: 'search_dm'; with: string; q: string; from?: string; has?: SearchHas; pinned?: boolean; sort?: SearchSort; limit?: number }
  /** Unified global search across all readable DMs, groups, and servers of this account. */
  | { t: 'search_all'; q: string; scope?: GlobalSearchScope; sort?: SearchSort; limit?: number }
  /** Pin or unpin a note inside a DM or group conversation. */
  | { t: 'pin_dm'; with: string; id: number; on: boolean }
  /** Fetch all pinned notes in a DM or group conversation; `shown`: asked by opening its pinned-messages panel. */
  | { t: 'dm_pins'; with: string; shown?: boolean }
  /** Fetch mutual friends and mutual servers with another person. */
  | { t: 'mutuals'; person: string }
  /** Clear a pending AI-agent draft once sent or dismissed on any open device. */
  | { t: 'cleardraft'; with: string }
  /** The room is its id. */
  | { t: 'where'; base?: string; room?: string; afk?: boolean }
  /** Set MSN-style live status (manual or idle auto-away) and/or short personal message with optional emoji & expiry. */
  | { t: 'presence'; status?: PresenceStatus; auto?: boolean; mood?: string; moodEmoji?: string | null; moodUntil?: number | null }
  | { t: 'avatar'; file: string | null }
  /** Update the user's profile (synced across all devices). */
  | { t: 'profile_save'; profile: ProfileInput }
  /** Remotely disconnect a specific other device immediately (paired with session revocation on the account service). */
  | { t: 'kick_device'; id: string }
  /** Remotely disconnect every other live device immediately. */
  | { t: 'kick_other_devices' }
  /** This phone can be reached when its app is not running. `key` closes what Apple or Google carry; `text`: the words, or only who; `voipToken`: optional iOS PushKit VoIP token for native incoming CallKit rings. */
  | { t: 'device'; token: string; platform: 'ios' | 'android'; key: string; lang: string; text: boolean; sandbox: boolean; voipToken?: string }
  | { t: 'undevice'; token: string }
  /** Whether the person is looking at Rooftop on this connection: nobody looking, the phones are told. */
  | { t: 'looking'; on: boolean }
  /** Account-synced favorite/pin, follow/hide/visit, and notification preference for a room. */
  | { t: 'roompref'; room: string; pinned?: boolean; notify?: RoomNotifyMode; until?: number; followed?: boolean; hidden?: boolean; visited?: true }
  /** Account-synced per-DM / group preference: pin, hide/close, or mute/snooze. */
  | { t: 'dm_pref'; with: string; pinned?: boolean; hidden?: boolean; muted?: boolean; mutedUntil?: number | null }
  /** Explicitly enable or disable opt-in post-quantum E2EE for new messages in a DM or group conversation. */
  | { t: 'dm_e2ee'; with: string; enabled: boolean; deviceId?: string; ts?: number; sig?: string }
  /** Mark account onboarding as completed (persisted across devices). */
  | { t: 'onboarded' }
  /** Send a test push notification to all registered phones of this account and report the exact verdict. */
  | { t: 'push_test' }
  /** Staff-only (`users.view`): inspect an account's email, IPs, account age, linked alts, and server roles. */
  | { t: 'inspect'; account: string }
  /** Crack open an earned lootbox crate in the account's inventory and claim its reward. */
  | { t: 'loot_open'; id: string }
  /** Toggle whether an owned profile badge is displayed on the user's profile and member rows. */
  | { t: 'badge_equip'; badge: string; equipped: boolean }
  /** Request a fresh inventory + live voice progress snapshot (e.g. when opening the Loot tab). */
  | { t: 'inventory_refresh' }
  /** Application-level keepalive through proxies/NAT so idle sockets never die silently. */
  | { t: 'ping' }
  /** The 0-5 note after voice, as on a place's connection (shared/protocol/reports.ts). */
  | RateClient

export interface PushPhonesCount { ios: number; android: number }

export type HomeServer =
  | { t: 'welcome'; me: string; friends: Person[]; asks: Person[]; asked: Person[]; blocked?: Person[]; upload: string; groups?: Group[]; sounds?: OwnSound[]; status?: PresenceStatus; manual?: PresenceStatus; mood?: string; moodEmoji?: string; moodUntil?: number; avatar?: string | null; deviceId?: string; devices?: LiveDevice[]; drafts?: AgentDraft[]; roomPrefs?: RoomPref[]; dmPrefs?: DmPref[]; dmE2ee?: string[]; onboardedAt?: number; pushPhones?: PushPhonesCount; staff?: true; spaces?: SpaceEntry[]; spaceOrder?: string[]; spaceLayout?: SpaceLayout; hubLeft?: true; profiles?: Profile[]; dmPrivacy?: DmPrivacy; friendPrivacy?: FriendPrivacy; dmRequests?: DmRequest[]; dmHistory?: DmRequest[]; inventory?: InventorySnapshot }
  /** Shared opt-in post-quantum E2EE state update for a DM or group conversation. */
  | { t: 'dm_e2ee'; with: string; enabled: boolean; by: string; deviceId?: string; ts?: number; sig?: string }
  /** Account lootboxes, owned badges, and live unlock progress synced across all open devices. */
  | { t: 'inventory'; inventory: InventorySnapshot }
  /** Direct confirmation after cracking open a lootbox crate, paired with the refreshed inventory. */
  | { t: 'loot_opened'; crate: LootCrate; inventory: InventorySnapshot }
  /** Updated blocked users list synced across all open devices of this account. */
  | { t: 'blocked'; blocked: Person[] }
  /** Account-synced per-DM / group preference update across all open devices. */
  | { t: 'dm_pref'; pref: DmPref }
  /** Updated DM / friend-request privacy settings synced across all devices. */
  | { t: 'privacy'; dmPrivacy: DmPrivacy; friendPrivacy: FriendPrivacy }
  /** Pending incoming DM message requests from non-friends. */
  | { t: 'dm_requests'; requests: DmRequest[]; dmHistory?: DmRequest[]; start?: DmRequest }
  /** One's spaces, all of them, each time the list changes (shared/spaces.ts orders them). `hubLeft` is true after explicitly leaving the shared hub. */
  | { t: 'spaces'; list: SpaceEntry[]; spaceOrder?: string[]; hubLeft?: true }
  /** The account's order and folders as just saved, from `space_layout` or `space_order`, for every open device, the one that sent it included. */
  | ({ t: 'space_layout' } & SpaceLayout)
  /** Synced user profile across all devices. */
  | { t: 'profiles'; profiles: Profile[] }
  /** Updated count of registered mobile push devices for this account. */
  | { t: 'push_phones'; ios: number; android: number }
  /** Result of a manual test push triggered from Settings. */
  | { t: 'push_tested'; sent: number; failed: number; gone: number; count: number; detail?: string }
  /** Account-synced favorite/pin or notification update for one room across all open devices. */
  | { t: 'roompref'; pref: RoomPref }
  /** A draft written by the user's connected AI agent, ready to review and press Enter in the composer. */
  | { t: 'draft'; with: string; text: string; reply?: number; at: number }
  /** One's own live presence, personal message, and canonical account avatar, synced across every open device. */
  | { t: 'self'; status: PresenceStatus; manual: PresenceStatus; mood?: string; moodEmoji?: string; moodUntil?: number; avatar?: string | null }
  /** Live connected devices of this account, updated in real time as devices join, move rooms, or leave. */
  | { t: 'devices'; devices: LiveDevice[] }
  /** This device was remotely signed out from another device of the same account. */
  | { t: 'revoked' }
  /** Planned server restart countdown broadcast to all connected Home/Messages clients before shutdown/update. */
  | { t: 'server_reboot'; at: number; seconds: number; reason?: string }
  /** `open`: the device that made it opens it. */
  | { t: 'group'; group: Group; open?: true }
  /** Out of the group: left, kicked by the owner, or the group is no more. */
  | { t: 'ungroup'; id: string; kicked?: true }
  | { t: 'sounds'; sounds: OwnSound[] }
  /** Who is in the call of a conversation now; nobody when it is over. `startedAt` is the epoch ms the call became active. */
  | { t: 'call'; with: string; people: InCall[]; startedAt?: number }
  /** Someone calls: it rings until one answers or declines, or the call ends. */
  | { t: 'ring'; with: string; from: string }
  | { t: 'unring'; with: string }
  /** Tagged in a room's text on a server one is not on: where, by whom, the line. */
  | { t: 'tagged'; base: string; server: string; room: string; roomId: string; channel: string; message: number; from: string; text: string; reply?: true }
  /** Live unread activity ping from a permanent room/channel in another space (never carries message body). */
  | { t: 'space_activity'; base: string; slug: string; roomId: string; room: string; from: string; unread: number; mentions: number }
  /** The pass to the call's room, on the media server. */
  | { t: 'media'; with: string; url: string; token: string; /** Voice MLS E2EE suite advertised & required by this server so clients fail closed before publishing media. */ e2eeSuite?: string }
  /** Untrusted MLS Delivery Service broadcast/delivery for post-quantum DM/group call E2EE (`mls-xwing-sframe-v1`). */
  | ({ t: 'mls'; with: string } & MlsServerOp)
  /** Persistent post-quantum E2EE messaging & opaque account vault responses/events. */
  | ({ t: 'e2ee' } & E2eeServerOp)
  /** This call went on on another device of mine. */
  | { t: 'moved'; with: string }
  | { t: 'person'; as: 'friend' | 'ask' | 'asked'; person: Person }
  | { t: 'gone'; id: string }
  | { t: 'note'; with: string; note: Note }
  /** A friend shook this window; in a group, `with` is the group and `from` who shook it. */
  | { t: 'wizz'; with: string; from?: string }
  /** Someone in this DM/group call played a soundbox clip (reliable WS fallback when audio was not streamed over WebRTC). */
  | { t: 'sound'; with: string; from: string; sound: Played }
  /** Someone in this DM/group call streamed a soundbox clip live over WebRTC audio (UI indicator only, no double playback). */
  | { t: 'sound_ui'; with: string; from: string; sound: Played }
  /** Someone in this conversation is currently writing. */
  | { t: 'typing'; with: string; from: string }
  /** What is under a message of the conversation now. */
  | { t: 'reactions'; with: string; note: number; reactions: Reaction[] }
  /** A message deleted for good: by its author (`unsay`), or by whoever runs the server. Take it off the screen and refresh the conversation preview. */
  | { t: 'unnoted'; with: string; id: number; lastAt?: number; lastPreview?: LastNotePreview | null }
  /** A note of the conversation got new words from its author: put this one in place of the one with its id. */
  | { t: 'edited'; with: string; note: Note }
  | { t: 'notes'; with: string; notes: Note[]; more: boolean; newer?: boolean; before?: number; after?: number; around?: number }
  | { t: 'read'; with: string; unread?: number; upTo?: number }
  /** Results of a DM/group full-text search. */
  | { t: 'dm_search_results'; with: string; q: string; results: Note[] }
  /** Results of a unified cross-DM / cross-server full-text search. */
  | { t: 'search_all_results'; q: string; scope: GlobalSearchScope; sort: SearchSort; words: string[]; results: GlobalSearchHit[] }
  /** A note in a DM/group conversation was pinned or unpinned. */
  | { t: 'dm_pinned'; with: string; id: number; on: boolean }
  /** All pinned notes in a DM/group conversation. */
  | { t: 'dm_pins'; with: string; notes: Note[] }
  /** Mutual friends and mutual servers shared with `person`. */
  | { t: 'mutuals'; person: string; profileBanner?: string; friends: MutualFriend[]; servers: MutualServer[] }
  /** `nonce`: the `say` or `report` refused, when it carried one; `wait`: seconds left on `slow_down`; `about`: the kind of request a `bad` answers; `gone`: the note it was for, no longer in that conversation. */
  | { t: 'error'; code: HomeError; nonce?: string; wait?: number; about?: HomeClient['t']; gone?: { with: string; id: number } }
  | { t: 'refused' }
  /** A report was received (`nonce` echoed when the client sent one). */
  | { t: 'reported'; nonce?: string }
  /** Staff-only inspection dossier for an account. */
  | { t: 'inspected'; info: AdminInspectInfo }
  /** Live update of whether this account currently holds platform staff inspection permission (`users.view`). */
  | { t: 'staff'; staff: boolean }
  | { t: 'pong' }
  | RateServer
