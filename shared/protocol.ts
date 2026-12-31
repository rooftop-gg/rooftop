/**
 * What the server and its clients say to each other, over one WebSocket (`/ws`), as JSON.
 *
 * A client proves who it is with a key it made itself (ECDSA P-256, kept on the device): the
 * server sends a nonce, the client signs it. No email, no account server: a member is a key and
 * a name, like a classic voice server.
 */

import type { ChatStyleView, MessagePersona } from './profiles'
import type { MlsClientOp, MlsServerOp } from './mls'
import type { E2eeServerOp, EncryptedMessageEnvelope, PlaceE2eeClientOp } from './e2ee'
import type { Played } from './soundbox'
import type { RadioClientOp, RadioState } from './radio'
import type { SearchSort } from './search'
import type { WatchClientOp, WatchState } from './watch'
import type { PasskeyMade, PasskeyProof, PasskeyRef, PublicKey } from './protocol/keys'
import type { FileAttachmentMeta } from './protocol/files'
import type { ChannelRead, Message, Reaction } from './protocol/messages'
import type { ModLogEntry, RateClient, RateServer, ReportWhy, RoomReport } from './protocol/reports'
import type { VoiceState } from './protocol/voice'
import type { Category, Channel, PlaceCapabilities, RoomTag, ServerInfo } from './protocol/rooms'
import type { AdminInspectInfo, Member, Role } from './protocol/members'
import type { CustomEmoji } from './protocol/text'
import type { WebhookSummary } from './protocol/webhooks'
import type { EventLocationKind, EventRecurrence, EventReminderPhase, EventRsvpStatus, EventStatus, ServerEvent } from './protocol/events'

// Each subject in a file of its own (`protocol/`); the messages themselves stay here, and this file exports all of it.
export {
  isAfkRoom, AFK_TIMEOUT_OPTIONS, type AfkTimeoutSecs, VOICE_ACTIVITY_EVERY_MS, cleanAfkTimeoutSecs, isAfkChannel,
  CALL_MAX, type VoiceState, mayTalk, VOICE_BITRATE_MIN, VOICE_BITRATE_MAX,
  VOICE_BITRATE_DEFAULT, VOICE_BITRATE_PRESETS, type VoiceRegion, cleanVoiceRegion,
} from './protocol/voice'
export {
  UPLOAD_MAX, UPLOAD_E2EE_MAX, UPLOAD_STANDARD_MAX, UPLOAD_POST_MAX,
  UPLOAD_LIMIT_MIN_MB, UPLOAD_LIMIT_MAX_MB, UPLOAD_LIMIT_DEFAULT_MB,
  UPLOAD_MULTIPART_THRESHOLD, UPLOAD_PART_SIZE,
  UPLOAD_MEMBER_BYTES_10M, UPLOAD_MEMBER_BYTES_24H, UPLOAD_MEMBER_BYTES_30D, UPLOAD_INFLIGHT_MAX,
  maxUploadBytesFor, FILES_MAX, FILE_NAME_MAX, FILE_ALT_MAX, cleanFileAlt,
  isSpoilerFileName, isImageType, isVideoType, isAudioType, isModel3dType, ATTACHMENT_EXTENSIONS, ATTACHMENT_ACCEPT,
  cleanFileName, pictureName, fileExt, canAttachFile, fileBadge, formatFileSize, downloadDisposition, type FileRef,
  type FileAttachmentMeta, cleanFileMeta,
} from './protocol/files'
export {
  MESSAGE_MAX, PURGE_MAX, parseDeleteCommand, HISTORY_PAGE, PINS_MAX, REACTIONS_MAX, type Gif,
  gifText, gifIn, type Reaction, type ReplyRef, replyImageId, replySnippet,
  type SystemEventKind, type SystemEvent, formatSystemEvent,
  type Message, type ChannelRead,
} from './protocol/messages'
export {
  type InviteRef, type InviteHostScope, inviteInLink, extractInvites, inviteTargetName,
} from './protocol/invites'
export {
  REPORT_WHYS, type ReportWhy, isReportWhy, reportWhyOf, GRAVE_WHYS, REPORT_DETAIL_MIN, REPORT_DETAIL_MAX, cleanReportDetail,
  type RoomReport, RATE_REASONS, type RateReason, RATE_TEXT_MAX, type RateClient, type RateServer, type ModLogEntry,
} from './protocol/reports'
export {
  type Member, type Role, type ChannelOverride, type AdminHandleChange, type AdminInspectInfo,
} from './protocol/members'
export {
  type PublicKey, type PasskeyRef, type PasskeyProof, type PasskeyMade, CODE_TTL, CODE_LENGTH, QR_TTL, NONCE_MAX,
  cleanNonce,
} from './protocol/keys'
export {
  ROOM_TAGS, type RoomTag, isRoomTag, MAX_CUSTOM_TAGS, cleanTags, type PlaceCapabilities, type ChannelCapabilities,
  type Category, type Channel, type AuthMethodsInfo, type ServerInfo, type FrontInfo, tokenRoom,
  type HostingSmtpConfig, type HostingAuthMethods, type HostingUploadLimit, type HostingVoiceNode, type HostingAccount, type HostingSnapshot,
} from './protocol/rooms'
export {
  type WebhookEmbedField, type WebhookWorkflowState, type WebhookWorkflowStepState, type WebhookWorkflowStep,
  type WebhookWorkflow, type WebhookEmbed, type WebhookMeta, type WebhookSummary,
} from './protocol/webhooks'
export {
  EVENTS_MAX, EVENT_TITLE_MAX, EVENT_DESC_MAX, EVENT_LOCATION_MAX, EVENT_DURATION_MIN_MS, EVENT_DURATION_DEFAULT_MS,
  EVENT_DURATION_MAX_MS, EVENT_RECURRENCE_COUNT_MAX, EVENT_INVITE_MEMBERS_MAX, EVENT_INVITE_ROLES_MAX,
  EVENT_CANCELLED_DATES_MAX, isEventRecurrenceFreq, isEventRsvpStatus, isEventStatus, cleanEventTitle,
  cleanEventDescription, cleanEventLocation, cleanEventIdList, cleanEventRecurrence, clampEventTimes,
  computeEventOccurrences, nextEventOccurrence, withNextOccurrence, isEventUpcomingOrLive,
  type EventLocationKind, type EventRecurrenceFreq, type EventStatus, type EventRsvpStatus, type EventReminderPhase,
  type EventRecurrence, type EventRsvp, type ServerEvent, type EventOccurrence,
} from './protocol/events'
export {
  NAME_MAX, cleanMessageText, type CustomEmoji, CUSTOM_EMOJIS_MAX, CUSTOM_EMOJI_NAME_RE, CUSTOM_EMOJI_TOKEN_RE,
  cleanCustomEmojiName, customEmojiTokenName, cleanName, ABOUT_MAX, cutText, cleanAbout, SITE_MAX, cleanSite,
  RULES_MAX, RULE_MAX, cleanRules, TOPIC_MAX, cleanTopic, isEmoji,
} from './protocol/text'

export {
  EMPTY_VOICE_E2EE_STATE, isValidMlsPayload, MLS_BATCH_MAX, MLS_PAYLOAD_MAX_B64, VOICE_MLS_SUITE,
  VOICE_SFRAME_KEY_RING_SIZE, VOICE_SFRAME_RATCHET_SALT, voiceMlsScope,
  type MlsClientOp, type MlsPendingPeer, type MlsServerOp, type VoiceE2eeState, type VoiceMlsSuite,
} from './mls'
export { CUSTOM_RADIOS_MAX, CUSTOM_RADIO_NAME_MAX, RADIO_GENRE_MAX, RADIO_PRESETS, RADIO_TITLE_MAX, RADIO_URL_MAX, cleanCustomRadioName, cleanRadioGenre, cleanRadioTitle, findRadioPreset, parseRadioStreamUrl, visibleCustomRadios, type CustomRadio, type RadioClientOp, type RadioPreset, type RadioState } from './radio'

export {
  WATCH_DRIFT_SEEK_MS, WATCH_PRESETS, WATCH_QUEUE_MAX, WATCH_TITLE_MAX,
  cleanWatchTitle, detectWatchScrub,
  isValidTwitchParent, parseTwitchTarget, parseWatchTarget,
  parseYouTubeVideoId, twitchChatEmbedUrl, twitchEmbedUrl, twitchThumbnailUrl,
  watchExternalUrl, watchMountStartSec, watchPositionMs, watchThumbnailUrl, youtubeEmbedUrl, youtubeThumbnailUrl,
  type ParsedWatchTarget, type WatchClientOp, type WatchMediaKind,
  type WatchPreset, type WatchProvider, type WatchQueueItem, type WatchState,
} from './watch'

export const PROTOCOL = 2

export type Refusal = 'password' | 'protocol' | 'identity' | 'name' | 'removed' | 'left' | 'banned' | 'passkey' | 'code' | 'invite' | 'gone'

/** The four profiles of a room in an app from before « Accès » (`role` `preset`). */
export type OldRoomPreset = 'open' | 'announcements' | 'private' | 'calm'

export type ClientMessage =
  /**
   * `name` is how a new member is called. Coming into an account that exists, with its passkey
   * (signed over the same nonce) or with a code, the name is left empty and the account's is kept.
   */
  | { t: 'hello'; protocol: number; key: PublicKey; signature: string; name: string; password?: string; admin?: string; invite?: string; account?: string; passkey?: PasskeyProof; code?: string; email?: string; emailCode?: string; rejoin?: true }
  /**
   * At the door, with nothing typed: show who this device is and wait. The answer is a pass to
   * put in a QR code; a device already in scans it, approves, and this device comes in as them.
   */
  | { t: 'qr'; protocol: number; key: PublicKey; signature: string; password?: string }
  /** Let the device that shows this pass into my account. */
  | { t: 'approve'; pass: string }
  /**
   * An account by email, at the door or once in. With an address alone: mail me a code. With
   * the code: is it right, and is there an account under this address already (at the door), or
   * make this address my account's (once in). The hello that follows carries both.
   */
  | { t: 'email'; email: string; code?: string; lang?: 'fr' | 'en' }
  /** Ask for what a new passkey must sign (`begin`), hand the passkey made (`add`), or take one away. */
  | { t: 'passkey'; op: 'begin' }
  | { t: 'passkey'; op: 'add'; made: PasskeyMade }
  | { t: 'passkey'; op: 'remove'; id: string }
  /** Ask for a code that lets one more device into this account. */
  | { t: 'device'; op: 'code' }
  /**
   * Words for a room's text. `nonce`: the sender's own name for this send (at most 64 characters), so a message sent
   * again after a dropped connection is written once: the server answers a nonce it already has with the message it
   * wrote then, to the sender alone.
   * For E2EE sends (`e2ee` set), `text` must be `''` and plaintext metadata (`fileMeta`, `forwardedFrom`, `persona`)
   * are forbidden on the wire (attachment alt text/spoiler live inside the encrypted envelope).
   */
  | { t: 'say'; channel: string; text: string; files?: string[]; fileMeta?: Record<string, FileAttachmentMeta>; reply?: number; nonce?: string; quiet?: true; persona?: MessagePersona; e2ee?: undefined }
  | { t: 'say'; channel: string; text: ''; files?: string[]; fileMeta?: never; reply?: number; nonce?: string; quiet?: true; persona?: never; e2ee: EncryptedMessageEnvelope }
  /** Put an emoji under a message, or take yours back. */
  | { t: 'react'; message: number; emoji: string }
  /** Still writing in a channel: said again every few seconds while it lasts. */
  | { t: 'typing'; channel: string }
  | { t: 'avatar'; file: string | null }
  /** Apply active profile presentation on this server (name, avatar/preset, mood, primary color). */
  | { t: 'profile'; name?: string; avatar?: string | null; mood?: string | null; color?: string | null }
  /**
   * Change or take back a message written in a room's text.
   * - `edit`: new words for one's own message (its author alone, no time limit). The words are cleaned and bounded as in
   *   `say`; empty words are refused unless the message carries files. A wizz or a sound line is not words: refused.
   *   Everyone who may read the room gets `edited` with the whole message, `edited` set to when; history replays the new
   *   words with the same mark, the old words are not kept. An edit tags nobody anew.
   * - `unsay`: the message deleted for good, with its reactions and its pin: its author, a moderator, an admin, or
   *   whoever leads its room (owner, room moderator). Everyone who may read the room gets `unsaid`; history no longer has
   *   it, and a reply to it shows `reply.gone`.
   * Refusals, as `error`: `bad` (no such message, or words refused), `forbidden` (not allowed to),
   * `banned_room` (no longer reads the room), `readonly` (announcement room, for an edit).
   */
  | { t: 'edit'; message: number; text: string; e2ee?: undefined }
  | { t: 'edit'; message: number; text: ''; e2ee: EncryptedMessageEnvelope }
  | { t: 'unsay'; message: number }
  /** `/delete N`: the last N messages of a text channel (1 to PURGE_MAX), for whoever may manage messages there. Each one goes as `unsaid`. */
  | { t: 'purge'; channel: string; count: number }
  /** Tell whoever runs the server about a message here, or a member: for plaintext messages the server keeps a snapshot; for E2EE messages (`text: ''`) the server holds no plaintext so the reporter may include any voluntary excerpt in `detail`. */
  | { t: 'report'; why: ReportWhy; message?: number; member?: string; channel?: string; detail?: string; nonce?: string }
  /** A room's open reports ('' for the place's own), for its owner and its mods. */
  | { t: 'reports'; channel: string }
  /** What the owner or a mod does with a report: delete the message, pause its author, or let it go. */
  | { t: 'report_act'; id: number; act: 'delete' | 'pause' | 'dismiss'; minutes?: number }
  /** Keep the place livable: remove someone (they may come back), ban or unban them, edit a ban note, name or unname a moderator, or transfer server ownership (owner only). */
  | { t: 'moderate'; op: 'remove' | 'ban' | 'unban' | 'mod' | 'unmod' | 'transfer' | 'ban-note'; member: string; note?: string }
  /** Bring someone in a call into another voice channel: an admin, or a moderator, over someone of lower rank. */
  | { t: 'move'; member: string; channel: string }
  /** What this room is about right now, IRC's /topic: whoever leads it or is inside. Empty clears it. */
  | { t: 'topic'; channel: string; topic: string }
  /**
   * A page of a text channel: the latest, or older than `before`, or newer than `after` (back to the present), or the
   * one `around` a message (a link to it, a search result, a pin), that message in the middle.
   */
  | { t: 'history'; channel: string; before?: number; after?: number; around?: number }
  /** A room's moderation log, newest first: its owner and its mods alone. */
  | { t: 'modlog'; channel: string }
  /** Search the texts one may read (`shared/search.ts` says how it is read), newest or oldest first, paginated by `before`. */
  | { t: 'search'; q: string; before?: number; sort?: SearchSort }
  /** A room's pinned messages, to list them (« 3 épinglés ▾ »). */
  | { t: 'pins'; channel: string; shown?: boolean }
  /**
   * Read up to this message of a text channel, on this device: the mark is the member's, on every device. Moves forward
   * unless `rewind: true` (mark as unread from a message). The server answers every socket of the member with `read`.
   */
  | { t: 'read'; channel: string; upTo: number; rewind?: boolean }
  /** Every text channel of the place read up to its last message (« Tout marquer comme lu »): answered with `reads`. */
  | { t: 'readall' }
  /** Enter a voice channel (the answer is a « media » pass), say what changed, or leave it (null). */
  /** `resume`: where one already was, said again (a reconnect, a mute): it never moves the call from another device. */
  | { t: 'voice'; state: VoiceState | null; resume?: boolean }
  /** Heartbeat ping from a seated voice client reporting active speech/interaction to reset the server AFK timer. */
  | { t: 'voice_activity' }
  /** The pass again, for the call this device is in: the media server lost us, or the pass got old. */
  | { t: 'media' }
  /** Untrusted MLS Delivery Service signaling for post-quantum voice/video/screen E2EE (`mls-xwing-sframe-v1`). */
  | ({ t: 'mls'; channel: string } & MlsClientOp)
  /** Untrusted persistent E2EE Delivery Service signaling for opt-in encrypted private channels (`mls-xwing-dm-v1`). */
  | ({ t: 'e2ee' } & PlaceE2eeClientOp)
  /** One's own name here; with `member`, someone else's, by whoever outranks them or an admin, and theirs to keep. */
  | { t: 'rename'; name: string; member?: string }
  /** Personal status phrase on this place (and account when edited by an admin on the main hub). Empty clears it. */
  | { t: 'set_mood'; member: string; mood: string }
  | { t: 'claim'; key: string }
  | { t: 'channel'; op: 'create'; name: string; kind: 'text' | 'voice'; ephemeral?: boolean; tag?: RoomTag | ''; tags?: string[]; readonly?: boolean; noInvite?: boolean; closed?: boolean; encrypted?: boolean; muteOnJoin?: boolean; micLocked?: boolean; modKickOnly?: boolean; categoryId?: string | null }
  | { t: 'channel'; op: 'rename'; id: string; name: string }
  | { t: 'channel'; op: 'delete'; id: string }
  | { t: 'channel'; op: 'reorder'; kind: 'text' | 'voice' | 'all'; ids: string[] }
  | { t: 'channel'; op: 'set_category'; id: string; categoryId: string | null }
  | { t: 'channel'; op: 'clone'; id: string }
  | { t: 'category'; op: 'create'; name: string }
  | { t: 'category'; op: 'rename'; id: string; name: string }
  | { t: 'category'; op: 'delete'; id: string }
  | { t: 'category'; op: 'reorder'; ids: string[] }
  | { t: 'role'; op: 'create'; name: string; color?: string; badge?: string; hoist?: boolean; perms?: number; permsV2?: boolean }
  | { t: 'role'; op: 'update'; id: string; name?: string; color?: string; badge?: string; hoist?: boolean; perms?: number; permsV2?: boolean }
  | { t: 'role'; op: 'delete'; id: string }
  | { t: 'role'; op: 'reorder'; ids: string[] }
  | { t: 'role'; op: 'assign'; member: string; roleIds: string[] }
  /** The « Accès » tab: who comes in, then one box of the grid (a role's or the guests' line, one of the four). */
  | { t: 'role'; op: 'access'; channel: string; who: 'all' | 'roles' | 'key' }
  | { t: 'role'; op: 'cell'; channel: string; targetId: string; perm: number; on: boolean }
  /** An app from before « Accès »: one of its four profiles, for the room's owner or the server's admins. */
  | { t: 'role'; op: 'preset'; channel: string; preset: OldRoomPreset }
  | { t: 'role'; op: 'override'; channel: string; targetKind: 'role' | 'member'; targetId: string; allow: number; deny: number; permsV2?: boolean }
  | { t: 'role'; op: 'override_clear'; channel: string; targetKind: 'role' | 'member'; targetId: string }
  /** Room-scoped moderation and roles (owner / room mod / global mod): kick/ban/mute/deafen/pause in this room, appoint room mods, transfer ownership. */
  | { t: 'room'; op: 'mod' | 'unmod' | 'kick' | 'ban' | 'unban' | 'transfer' | 'mute' | 'unmute' | 'deafen' | 'undeafen' | 'pause' | 'unpause'; channel: string; member: string; minutes?: number; reason?: string; purge?: boolean }
  /** Room-level switches (owner / room mod): announcement mode, invite toggle, privacy, mute-on-join, user limit, bitrate, discovery tag, pinned message, reset room invite code, or picture. */
  | { t: 'roomcfg'; channel: string; closed?: boolean; noGuests?: boolean; grant?: string; revoke?: string; rotateKey?: true; readonly?: boolean; noInvite?: boolean; muteOnJoin?: boolean; micLocked?: boolean; modKickOnly?: boolean; bitrate?: number; tag?: RoomTag | ''; tags?: string[]; pin?: number | null; unpin?: number; image?: string | null; bg?: string | null; banner?: string | null; stylePolicy?: ChatStyleView }
  /** Unlock a private room using its secret invite key (`#r=<roomId>&rk=<key>`). */
  | { t: 'room_unlock'; channel: string; key: string }
  /** Synchronized Watch Together (official YouTube IFrame player) controls & shared queue. */
  | ({ t: 'watch'; channel: string } & WatchClientOp)
  /** Background Radio / Ambiance stream controls (direct HTTPS Icecast/MP3/AAC/Ogg streams). */
  | ({ t: 'radio'; channel: string } & RadioClientOp)
  /** What runs the place, admins alone: its name, picture, sentence, access mode, tags, and AFK settings; `newInvite` makes every link sent so far stop working; `remove` deletes the place, on a host of places. */
  | { t: 'server'; name?: string; icon?: string | null; about?: string; banner?: string | null; site?: string; rules?: string[]; access?: 'public' | 'private' | 'link'; tags?: string[]; afkChannelId?: string | null; afkTimeoutSecs?: number; newInvite?: boolean; remove?: boolean }
  /** Update server-level voice/AFK settings (place owner or staff). */
  | { t: 'settings'; afkChannelId?: string | null; afkTimeoutSecs?: number }
  /** Custom server emojis management (place owner or staff): add an uploaded image under `:name:` or delete by id. */
  | { t: 'emoji'; op: 'add'; name: string; fileId: string }
  | { t: 'emoji'; op: 'delete'; id: string }
  /** Shake the windows of everyone in the call one is in, with a sound: one every ten seconds per person and room. */
  | { t: 'wizz'; channel: string }
  /** A sound of the soundbox one just played to the room's call, to be written in its text: one every two seconds per person and room. `streamed` marks real-time WebRTC audio casting so peers show UI feedback without double-playing. */
  | { t: 'sound'; channel: string; sound: Played; streamed?: boolean }
  /** Staff-only (`users.view`): inspect a member's email, IPs, account age, linked alts, and server roles. */
  | { t: 'inspect'; member: string }
  /** Incoming webhooks management (room owner alone): list, create, update, rotate secret, test card, delete. */
  | { t: 'webhooks'; channel: string }
  | { t: 'webhook_create'; channel: string; name: string; color?: string; avatar?: string | null; githubSecret?: string }
  | { t: 'webhook_update'; channel: string; id: string; name?: string; color?: string; avatar?: string | null; enabled?: boolean; githubSecret?: string | null }
  | { t: 'webhook_rotate'; channel: string; id: string }
  | { t: 'webhook_test'; channel: string; id: string }
  | { t: 'webhook_delete'; channel: string; id: string }
  /** Scheduled server events: list, create, update, cancel occurrence, delete, RSVP, targeted invite, and personal iCalendar feed link. */
  | { t: 'events' }
  | { t: 'event_create'; title: string; description?: string; startAt: number; endAt?: number; locationKind: EventLocationKind; channelId?: string; location?: string; recurrence?: EventRecurrence; invitedMemberIds?: string[]; invitedRoleIds?: string[]; shareChannelId?: string }
  | { t: 'event_update'; id: string; title?: string; description?: string; startAt?: number; endAt?: number; locationKind?: EventLocationKind; channelId?: string; location?: string; recurrence?: EventRecurrence | null; invitedMemberIds?: string[]; invitedRoleIds?: string[]; status?: EventStatus; cancelOccurrenceAt?: number }
  | { t: 'event_delete'; id: string }
  | { t: 'event_rsvp'; id: string; status: EventRsvpStatus | 'none' }
  | { t: 'event_invite'; id: string; memberIds?: string[]; roleIds?: string[]; channelId?: string }
  | { t: 'event_calendar_token'; rotate?: true }
  /** Application-level keepalive through proxies/NAT so idle sockets never die silently. */
  | { t: 'ping' }
  /** Foreground view state of a pooled place socket: false while parked warm in the background pool so unread badges stay live on all devices. */
  | { t: 'viewing'; on: boolean }
  | RateClient

export type ErrorCode = 'call_full' | 'no_media' | 'call_moved' | 'forbidden' | 'slow_down' | 'bad' | 'detail_required' | 'name_taken' | 'banned_room' | 'private_room' | 'readonly' | 'paused' | 'no_guests' | 'pins_max' | 'webhooks_max' | 'closed' | 'emojis_max' | 'roles_max' | 'events_max'

export type ServerMessage =
  /** `rp` is the address passkeys of this server are tied to. */
  | { t: 'challenge'; nonce: string; info: ServerInfo; rp?: string }
  /** Confirmation that a private room invite key was accepted and the member is now admitted. */
  | { t: 'room_unlocked'; channel: string }
  /** Your own account: its email when it has one, its passkeys, and after `begin` what a new one must sign. */
  | { t: 'account'; passkeys: PasskeyRef[]; email?: string; challenge?: string }
  /**
   * The answer about an email. `sent`: a code was mailed. `slow`: asked too often. `off`: this
   * server has no mail. `bad`: not an address, or the mail did not leave. To a code: `wrong`,
   * or at the door `known` (an account exists) or `new`, and once in `saved` (the address is
   * now yours) or `taken` (it is another account's: sign in to it instead).
   */
  | { t: 'email'; state: 'sent' | 'slow' | 'off' | 'bad' | 'wrong' | 'known' | 'new' | 'saved' | 'taken' }
  | { t: 'code'; code: string; until: number }
  /**
   * To a device waiting at the door: the pass its QR code carries, until when, and something
   * new to sign should it come in another way after all. To whoever approved: whether it worked.
   */
  | { t: 'qr'; pass: string; until: number; nonce: string }
  | { t: 'approved'; ok: boolean }
  /** `upload` lets this connection post pictures to `/api/files` (as a Bearer token) while it lasts. */
  | { t: 'welcome'; me: string; info: ServerInfo; channels: Channel[]; categories?: Category[]; roles?: Role[]; members: Member[]; emojis?: CustomEmoji[]; events?: ServerEvent[]; upload?: string; invite?: string; staff?: true; caps?: PlaceCapabilities }
  /** Live update of the viewer's server-authoritative place capabilities when roles, ownership, or staff status change. */
  | { t: 'caps'; caps: PlaceCapabilities }
  /**
   * The way into a call: where the media server is (an address of its own, or a path of this
   * server's) and a pass for the room of one voice channel, good for this member alone.
   */
  | { t: 'media'; channel: string; url: string; token: string; /** Voice MLS E2EE suite advertised & required by this server so clients fail closed before publishing media. */ e2eeSuite?: string }
  /** Untrusted MLS Delivery Service broadcast/delivery for voice/video/screen E2EE (`mls-xwing-sframe-v1`). */
  | ({ t: 'mls'; channel: string } & MlsServerOp)
  /** Untrusted persistent E2EE Delivery Service response/broadcast for opt-in encrypted private channels. */
  | ({ t: 'e2ee' } & E2eeServerOp)
  /** Someone who may brought you into this voice channel (or server AFK auto-move when `afk: true`): your client walks there, like any other move. */
  | { t: 'move'; channel: string; afk?: true }
  /** Ejected (or banned) from one room alone without disconnecting from Rooftop. */
  | { t: 'room_kicked'; channel: string; banned?: true }
  /** Someone was kicked or banned from a room or the server: plays the sniper (kick) or bomb (ban) cue for peers in the call and the actor. */
  | { t: 'sanction'; kind: 'kick' | 'ban'; channel?: string; member: string; actor?: string }
  /** Planned server restart countdown broadcast to all connected clients before shutdown/update. */
  | { t: 'server_reboot'; at: number; seconds: number; reason?: string }
  /** Force-muted by a room moderator: client mutes local microphone cleanly. */
  | { t: 'room_muted'; channel: string }
  /** A mod lifted the mute they put on you in this room: your mic may go on again. */
  | { t: 'room_unmuted'; channel: string }
  /** Force-deafened by a room moderator: client mutes both mic and incoming voice audio cleanly. */
  | { t: 'room_deafened'; channel: string }
  /** A mod lifted the server deafen they put on you in this room: incoming voice audio may resume. */
  | { t: 'room_undeafened'; channel: string }
  | { t: 'modlog'; channel: string; entries: ModLogEntry[] }
  /** Paused in this room until then (ms), by its owner or a mod: you read, but neither write nor talk; null: lifted. */
  | { t: 'paused'; channel: string; until: number | null }
  /** The link was changed: the key an invitation carries from now on. */
  | { t: 'invite'; invite: string }
  | { t: 'refused'; reason: Refusal }
  | { t: 'member'; member: Member }
  | { t: 'channels'; channels: Channel[]; categories?: Category[] }
  | { t: 'categories'; categories: Category[] }
  | { t: 'roles'; roles: Role[] }
  /** Live update of the server's custom emojis list (broadcast on add/delete). */
  | { t: 'emojis'; emojis: CustomEmoji[] }
  | { t: 'info'; info: ServerInfo }
  /** The card's numbers again (who is connected, who belongs, who is in a call): a small message of their own, on a timer. */
  | { t: 'numbers'; online: number; members: number; voice: number }
  | { t: 'message'; message: Message }
  /** Where the member stopped reading in each text channel they may read, said after `welcome`. */
  | { t: 'reads'; reads: ChannelRead[] }
  /** One channel's mark moved (here or on another device of the member's). */
  | ({ t: 'read'; rewind?: boolean } & ChannelRead)
  | { t: 'reactions'; channel: string; message: number; reactions: Reaction[] }
  /** A message of the room's text got new words: put this one in place of the one with its id. */
  | { t: 'edited'; channel: string; message: Message }
  | { t: 'unsaid'; channel: string; message: number }
  /** A report was received (`nonce` echoed when the client sent one). */
  | { t: 'reported'; nonce?: string }
  | { t: 'reports'; channel: string; entries: RoomReport[] }
  | { t: 'typing'; channel: string; member: string }
  /**
   * `more`: older lines exist. `newer`: lines after these exist (a page `around` or `after`, not the present). A page
   * `around` a message that is not there (deleted) is empty.
   */
  | { t: 'history'; channel: string; messages: Message[]; more: boolean; newer?: boolean; around?: number; after?: number; before?: number }
  /** What a search found, with the words to light up in it. `before`: the page cursor asked; `sort`: order used. */
  | { t: 'found'; q: string; messages: Message[]; more: boolean; words: string[]; before?: number; sort?: SearchSort }
  /** A room's pinned messages, the latest pinned first (`channel`: the room). */
  | { t: 'pins'; channel: string; messages: Message[] }
  /** `wait`: seconds left, and `channel`: where, for `slow_down`. `nonce`: the `say` refused, when it carried one. */
  | { t: 'error'; code: ErrorCode; wait?: number; channel?: string; nonce?: string }
  /** A send taken without a message written (a bot command, a line only its author sees): it is no longer waiting. */
  | { t: 'taken'; nonce: string }
  /** Someone in the call one is in shook it: the window shakes, with a sound. An app from before does not know it. */
  | { t: 'wizz'; channel: string; from: string }
  /** Someone in the call one is in played a soundbox sound: reliable WS relay alongside LiveKit data packets. */
  | { t: 'sound'; channel: string; from: string; sound: Played }
  /** Someone in the call streamed a soundbox clip live over WebRTC audio: show UI indicator only (no local audio replay). */
  | { t: 'sound_ui'; channel: string; from: string; sound: Played }
  /** Staff-only inspection dossier for a member. */
  | { t: 'inspected'; info: AdminInspectInfo }
  /** Room owner's incoming webhooks list (never includes secret tokens). */
  | { t: 'webhooks'; channel: string; hooks: WebhookSummary[] }
  /** One-time secret URL emitted strictly to the owner socket on webhook creation or token rotation. */
  | { t: 'webhook_secret'; channel: string; id: string; url: string; githubUrl: string; rotated?: true }
  /** Public live broadcast when a webhook's custom avatar is updated or cleared so all viewers refresh immediately. */
  | { t: 'webhook_avatar'; channel: string; id: string; avatar: string | null }
  /** Live synchronized Watch Together update for a voice room (`null` when stopped). */
  | { t: 'watch'; channel: string; watch: WatchState | null }
  /** Live background Radio update for a voice room (`null` when stopped). */
  | { t: 'radio'; channel: string; radio: RadioState | null }
  /** Live update of whether this account currently holds platform staff inspection permission (`users.view`). */
  | { t: 'staff'; staff: boolean }
  /** Live update of this server's visible scheduled events. */
  | { t: 'events'; events: ServerEvent[] }
  /** Personal & server iCalendar subscription feed URLs (`.ics` / `webcal://`) sent strictly to the requesting member. */
  | { t: 'event_calendar'; url: string; personalUrl: string }
  /** Real-time event invitation or reminder (`invited`, `soon` = 15 min before, `live` = started). */
  | { t: 'event_reminder'; event: ServerEvent; phase: EventReminderPhase; occurrenceStartAt: number }
  | { t: 'pong' }
  | RateServer
