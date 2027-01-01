/** Rooms and their categories, the place's own card, and its front desk. */

import type { WatchState } from '../watch'
import type { RadioState } from '../radio'
import type { ChatStyleView } from '../profiles'
import type { ChannelOverride } from './members'
import type { VoiceRegion } from './voice'

/** Discovery categories for permanent/public rooms. */
export const ROOM_TAGS = ['general', 'gaming', 'chill', 'work', 'music', 'stream'] as const

export type RoomTag = (typeof ROOM_TAGS)[number]

export const isRoomTag = (raw: unknown): raw is RoomTag => (ROOM_TAGS as readonly unknown[]).includes(raw)

export const MAX_CUSTOM_TAGS = 5

export function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const clean = String(item ?? '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 20)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= MAX_CUSTOM_TAGS) break
  }
  return out
}

/**
 * Server-authoritative place-wide moderation and management capabilities for the connected viewer.
 * Computed once on the server (`computePlaceCapabilities`) and pushed in `welcome` and live `caps` updates so
 * Web, Desktop, and Mobile never diverge from server enforcement.
 */
export interface PlaceCapabilities {
  /** Create, reorder, move, or clone channels, and create/rename/delete/reorder categories. */
  manageChannels: boolean
  /** Create, edit, delete, reorder, or assign server roles. */
  manageRoles: boolean
  /** Edit server settings (name, icon, banner, about, site, rules, access, tags, invite link). */
  manageServer: boolean
  /** Configure server AFK channel and inactivity timeout. */
  manageAfk: boolean
  /** Add or delete server custom emojis. */
  manageEmojis: boolean
  /** Read the server-wide moderation audit log. */
  viewAuditLog: boolean
  /** Ban members from the server or lift server bans (per-target hierarchy still applies). */
  banMembers: boolean
  /** Remove/kick members from a private server (always false on the shared open hub). */
  removeMembers: boolean
  /** Permanently delete this server (real owner only, never on the shared open hub). */
  deleteServer: boolean
  /** Transfer server ownership (real owner only, never on the shared open hub). */
  transferServer: boolean
  /** Copy/share the server invite link. */
  createInvite: boolean
  /** Rename another member on this server (open hub: Admin/Owner only; private server: Mod+). */
  renameOthers: boolean
  /** Set arbitrary mood text on another member (private server only; on open hub only clearing is allowed). */
  setOthersMood: boolean
  /** Create, edit, cancel, delete, or send targeted invitations for server events (Owner, Admin, Mod). */
  manageEvents?: boolean
}

/**
 * Server-authoritative per-channel capabilities for the connected viewer, attached directly to every `Channel`
 * delivered by `welcome` and `channels` broadcasts (`computeChannelCapabilities`).
 */
export interface ChannelCapabilities {
  /** Edit room settings (topic, picture, banner, bg, bitrate, style, tags, modes). */
  edit: boolean
  /** Rename this channel (false for the shared hub's permanent voice Lobby; false for game rooms without manageChannels). */
  rename: boolean
  /** Delete this channel (false for the shared hub's permanent voice Lobby or the last remaining text channel). */
  delete: boolean
  /** Open and edit the « Accès » tab (role/member permission overrides). */
  manageAccess: boolean
  /** Change « Qui entre ici » (all / roles / key) or rotate the room key. */
  changeAccessMode: boolean
  /** Lock this channel to key-only (`access: 'key'`); false for the shared hub's permanent voice Lobby. */
  lockWithKey: boolean
  /** View and act on room moderation (reports, modlog, room bans/pauses, unban). */
  moderate: boolean
  /** List, create, update, rotate, test, or delete room webhooks. */
  manageWebhooks: boolean
  /** Delete other members' messages in this channel. */
  deleteOthersMsg: boolean
  /** Bulk purge `/delete N` in this text channel. */
  purgeMessages: boolean
  /** Pin or unpin messages in this text channel. */
  pinMessages: boolean
  /** Send messages in this channel (ignoring temporary pause). */
  write: boolean
  /** Speak and send voice nudges in this voice channel (ignoring temporary mute/pause). */
  speak?: boolean
  /** Attach files/media in this channel. */
  attachFiles: boolean
  /** Name/remove room-level mods or transfer ownership of a user-owned room. */
  manageRoomMods: boolean
  /** True only for the shared hub's permanent unowned voice Lobby (pinned first, never renamed/deleted/key-locked). */
  permanentLobby: boolean
}

export interface Category {
  id: string
  name: string
  position: number
}

export interface Channel {
  id: string
  name: string
  kind: 'text' | 'voice'
  position: number
  /** Optional parent category id; omitted/null renders in default uncategorized Text/Voice sections. */
  categoryId?: string
  /** An ephemeral room: closes automatically after a short grace period once the last person leaves. */
  ephemeral?: true
  /** Who made it, in the place everyone shares: they lead it (its name, its mods, deleted), its op as on IRC. */
  owner?: string
  /** A voice room's own text channel, by id: its chat, never found by name. */
  textId?: string
  /** Room-level moderators appointed by the owner: kick/ban/mute/pause in this room, pin/delete messages. */
  mods?: string[]
  /** Member IDs who have already joined/visited this room (sent on shared hubs to scope @mentions). */
  visitors?: string[]
  /** How many reports wait in its « Reports » list: to its owner and mods alone. */
  reports?: number
  /** Who is paused in this room, and until when (ms): all of them to its owner and mods, one's own to oneself. */
  pauses?: Record<string, number>
  /** Member ids banned from this room alone (sent only to its owner and mods). */
  bans?: string[]
  /** Who a mod muted here (member ids): their mic stays off until a mod gives it back. To its owner and mods alone. */
  hushed?: string[]
  /** Who a mod server-deafened here (member ids): both mic and incoming audio stay off until a mod lifts it. To its owner and mods alone. */
  serverDeafened?: string[]
  /** Who put each ban (member id), so only who may lift one is offered « Unban »: to its owner and mods alone. */
  bannedBy?: Record<string, string>
  /** Announcement mode: only owner, room mods, and global moderators may write in this room's text channel. */
  readonly?: true
  /**
   * Who comes in (M1, its owner's or the server's admins' choice): everyone by their line in « Accès » when omitted,
   * `roles` the roles ticked in « Voir » and never a guest, `key` whoever holds its key (and the staff).
   */
  access?: 'roles' | 'key'
  /** `access: 'key'` as apps from before it read it: sent for them alone, nothing here reads it. */
  closed?: true
  /** Member ids admitted to this private room (sent only to its owner and mods). */
  keys?: string[]
  /** Only the viewer's own grant, independent of role-based access. */
  hasRoomKey?: true
  /** Secret invite code for this private room (sent only to members allowed to share its link). */
  inviteCode?: string
  /** When set, only its owner and its mods share its link. */
  noInvite?: true
  /** Watch Together / Music room mode: everyone joins muted by default (mic can still be unmuted unless hushed). */
  muteOnJoin?: true
  /** Chill / Listen-only mode: microphones stay locked (nobody can unmute), while Watch Together and Radio keep working. */
  micLocked?: true
  /** When true, only the room owner and mods (outranking) can kick; when omitted, any signed-in member in the voice call may kick another participant with a 10 s cooldown. */
  modKickOnly?: true
  /** Active synchronized Watch Together (YouTube) session in this voice room, if any. */
  watch?: WatchState
  /** Active background Radio / Ambiance stream in this voice room (direct HTTPS audio, plays across tabs). */
  radio?: RadioState
  /** Optional discovery tag for public rooms. */
  tag?: RoomTag
  /** Custom free-form discovery tags for public rooms/servers in Explorer (up to 5). */
  tags?: string[]
  /** Optional per-role / per-member permission overrides for this channel (omitted when empty). */
  overrides?: ChannelOverride[]
  /** Pinned message id in this room's paired text channel: the latest pinned (`pins[0]`). */
  pinnedMsg?: number
  /** All of its pinned messages, the latest pinned first, up to PINS_MAX. */
  pins?: number[]
  /** What is happening in this room right now, IRC-style; cleared automatically when the last person leaves. */
  topic?: string
  /** Epoch ms when the current voice session in this room started; omitted when nobody is in voice. */
  voiceStartedAt?: number
  /** Opus audio bitrate in bps for this voice channel (8000–384000, default 64000). */
  bitrate?: number
  /** The room's picture, a file of the server (`/files/<id>`), put by whoever leads it. Without one, its icon. */
  image?: string
  /** Optional custom room background accent tint (#RRGGBB), adapted safely to Obsidian/Paper. */
  bg?: string
  /** Optional custom room header banner image (server file ID `/files/<id>`). */
  banner?: string
  /** Expressive chat style policy for this room: 'full' (default), 'subtle', or 'sober'. */
  stylePolicy?: ChatStyleView
  /** Opt-in post-quantum E2EE private text channel (`mls-xwing-dm-v1`). Never turned public once enabled. */
  encrypted?: true
  /** Server-authoritative effective capabilities for the connected viewer on this channel. */
  caps?: ChannelCapabilities
}

/** Server-configured authentication methods advertised before login (`/api/info` and `/account/auth/methods`). */
export interface AuthMethodsInfo {
  /** Passwordless 6-digit email verification code. */
  emailCode: boolean
  /** Email + password sign-in & sign-up (Argon2id hashed, zero SMTP required). */
  emailPassword: boolean
  /** WebAuthn Passkey sign-in for accounts with a registered passkey. */
  passkey: boolean
  /** True when email code delivery is ready right now (SMTP/Resend/log-code or initial owner bootstrap). */
  emailCodeReady?: boolean
}

/** What a server says about itself before anyone is let in (`/api/info`, and with the nonce). */
export interface ServerInfo {
  app: 'rooftop'
  protocol: number
  name: string
  /** A password is asked at the door. */
  password: boolean
  /** The server's picture, a file of its own. */
  icon?: string
  /** One sentence by whoever runs it: who they are, what they play. */
  about?: string
  /** The picture across the top of its card, a file of its own (an image or a GIF). */
  banner?: string
  /** Its own address on the web, linked from its card. */
  site?: string
  /** A short list written by whoever runs it, read once on arrival and again when it changes. */
  rules?: string[]
  /** How many people are connected right now, how many belong here and how many rooms they talk in: what the door says before anyone enters. */
  online?: number
  members?: number
  rooms?: number
  /** The server can mail a code: accounts are an email address here. */
  mail?: boolean
  /** Someone new comes in only with an invitation, which carries a key: the address alone is not a way in. */
  invitation?: boolean
  /** The address passkeys of this server are tied to, as seen by whoever asks (`/api/info`). */
  rp?: string
  /** The place everyone shares: anyone on a Rooftop account comes in, with no invitation, and makes rooms of their own. */
  open?: true
  /** True when this hosted place can be permanently deleted by its owner (`server.remove`). */
  removable?: true
  /** Temporary isolated guest room: private, invite-only, auto-deleted when empty or after its lifetime. */
  ephemeral?: true
  /** How many are in voice here now (the bot is nobody). */
  voice?: number
  /** Discovery & entry mode for hosted places: `public` listed and 1-click join with an account, `private` by its link only (an old `link` reads private). */
  access?: 'public' | 'private'
  /** Custom discovery tags for this server. */
  tags?: string[]
  /** True when server-side chat translation is configured and available (`POST /api/translate`). */
  translate?: boolean
  /** Configured voice channel ID acting as this server's AFK channel (`null`/absent = legacy name-based fallback only). */
  afkChannelId?: string | null
  /** Inactivity timeout in seconds before auto-moving idle voice members into `afkChannelId` (`0`/absent = disabled). */
  afkTimeoutSecs?: number
  /** False when KLIPY GIF search is not configured (`ROOFTOP_KLIPY_KEY`). */
  gifs?: boolean
  /** False when product feedback delivery is not configured (admin extension / feedback desk / mail). */
  feedback?: boolean
  /** Selectable voice SFU regions advertised when this server runs multiple regional LiveKit nodes. */
  regions?: VoiceRegion[]
  /** True when this server directly serves `/api/home` (friends, DMs, group calls, and agent API) on its own origin. */
  home?: true
  /** True when this server runs as a standalone self-hosted VPS instance (unlocks in-app Self-hosted VPS settings for its owner). */
  standalone?: true
  /** Server-configured authentication methods enabled on this host. */
  auth?: AuthMethodsInfo
  /** Effective max bytes allowed per uploaded public file on this server (default 1100 MiB; operator-configurable on self-hosted). */
  uploadMaxBytes?: number
}

/** Public snapshot of a standalone self-hosted VPS managed directly inside Server settings. */
export interface HostingSmtpConfig {
  configured: boolean
  source: 'admin' | 'env' | 'resend' | 'none'
  host: string
  port: number
  secure: boolean
  requireTLS?: boolean
  user: string
  hasPass: boolean
  from: string
}

export interface HostingAuthMethods {
  emailCode: boolean
  emailPassword: boolean
  passkey: boolean
  source: 'admin' | 'env' | 'default'
}

export interface HostingUploadLimit {
  maxMb: number
  maxBytes: number
  source: 'admin' | 'env' | 'default'
}

export interface HostingVoiceNode {
  id: string
  label: string
  up: boolean
  latencyMs: number | null
  rooms: number
  participants: number
}

export interface HostingAccount {
  id: string
  name: string
  email: string
  createdAt: number
  role: 'owner' | 'member'
  banned: boolean
  online: boolean
}

export interface HostingSnapshot {
  version: string
  url: string
  upgradeCommand: string
  authMethods: HostingAuthMethods
  smtp: HostingSmtpConfig
  uploadLimit?: HostingUploadLimit
  health: {
    online: number
    voice: number
    streaming: number
    accounts: number
    voiceReady: boolean
    voiceNodes: HostingVoiceNode[]
  }
  accounts: HostingAccount[]
}

/**
 * What answers at the address where places are created, on a server that hosts those of other
 * people (`/api/info` there): not a place, its front desk.
 */
export interface FrontInfo {
  app: 'rooftop'
  protocol: number
  /** The domain places are created under: one called « night-shift » is at night-shift.<places>. */
  places: string
  /** The place everyone shares, its rooms in place of servers: where the app's Communities half opens. */
  main?: string
  /** True when server-side chat translation is configured and available (`POST /api/translate`). */
  translate?: boolean
  /** False when KLIPY GIF search is not configured. */
  gifs?: boolean
  /** False when product feedback delivery is not configured. */
  feedback?: boolean
  /** Server-configured authentication methods enabled on this host. */
  auth?: AuthMethodsInfo
  /** Effective max bytes allowed per uploaded public file on this host (default 1100 MiB). */
  uploadMaxBytes?: number
  /** Selectable regional place hosts advertised when this front desk spans multiple autonomous regional servers. */
  hostRegions?: VoiceRegion[]
}

/** Extract the LiveKit room name (`video.room`) from a signed JWT payload without verifying it (room-identity matching only). */
export function tokenRoom(jwt: string): string | null {
  try {
    const body = jwt.split('.')[1]
    if (!body) return null
    const base64 = body.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '==='.slice((base64.length + 3) % 4)
    const raw = atob(padded)
    const bytes = Uint8Array.from(raw, (ch) => ch.charCodeAt(0))
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { video?: { room?: unknown } }
    return typeof claims.video?.room === 'string' && claims.video.room ? claims.video.room : null
  } catch { return null }
}
