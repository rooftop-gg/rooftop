/** Voice rooms: who may talk, the AFK room, the bitrate. */

import type { Channel } from './rooms'

/** Where someone says they stepped away: nobody talks there, whatever their client does. */
export const isAfkRoom = (name: string | undefined): boolean => name?.trim().toLowerCase() === 'afk'

/** Allowed server-side AFK auto-move inactivity timeouts in seconds (`0` = disabled). */
export const AFK_TIMEOUT_OPTIONS = [0, 60, 300, 900, 1800, 3600] as const

export type AfkTimeoutSecs = (typeof AFK_TIMEOUT_OPTIONS)[number]

/** How often, at most, a client that is talking says so (`voice_activity`). The server sweeps every 15 s and its
 * shortest AFK timeout is 60 s, so a speaker is never moved to the AFK room. */
export const VOICE_ACTIVITY_EVERY_MS = 20_000

/** Validate a server AFK timeout value against `AFK_TIMEOUT_OPTIONS`, or return null if invalid. */
export const cleanAfkTimeoutSecs = (raw: unknown): AfkTimeoutSecs | null => {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null
  return (AFK_TIMEOUT_OPTIONS as readonly number[]).includes(raw) ? (raw as AfkTimeoutSecs) : null
}

/** True when a channel acts as the server's AFK room (either configured via `info.afkChannelId` or legacy name `"AFK"`). */
export const isAfkChannel = (
  ch: { id?: string; name?: string } | null | undefined,
  info?: { afkChannelId?: string | null } | null,
): boolean => {
  if (!ch) return false
  if (info?.afkChannelId && ch.id === info.afkChannelId) return true
  return isAfkRoom(ch.name)
}

/**
 * The most people one voice channel holds. Everyone sends their voice, their camera and their
 * screen once, to the media server, which passes them on: what a call costs each person no
 * longer grows with the number of people in it. Fifty is a first limit, not a measured one.
 */
export const CALL_MAX = 50

export interface VoiceState {
  channel: string
  muted: boolean
  deafened: boolean
  /** Server-enforced deafen by a moderator: mutes both mic and incoming playback until lifted by a mod. */
  serverDeafened?: true
  /** In the call without a microphone: hearing it. */
  listen?: boolean
  /** Their camera is on; they share a screen. */
  cam?: boolean
  screen?: boolean
  /** The layers their screen goes out in, smallest first (« 360p30,720p60,1080p60 »): what a viewer can pick. */
  layers?: string
  /** Their signalling socket dropped briefly: seat held during the grace window while media keeps running. */
  reconnecting?: boolean
  /** Peer opted out of having their voice included in other members' local recordings and clips. */
  noClips?: true
  /** Peer is actively recording the current voice room locally. */
  recording?: true
}

/** Whether someone's voice goes out in a room: never in AFK or a mic-locked Chill room. */
export const mayTalk = (
  room: Channel | null | undefined,
  _member?: { id: string } | null,
  info?: { afkChannelId?: string | null } | null,
): boolean => !isAfkChannel(room, info) && !room?.micLocked

/** Voice channel Opus audio bitrate bounds and UI presets (bps). */
export const VOICE_BITRATE_MIN = 8_000

export const VOICE_BITRATE_MAX = 384_000

export const VOICE_BITRATE_DEFAULT = 64_000

export const VOICE_BITRATE_PRESETS = [32_000, 64_000, 96_000, 128_000, 256_000, 384_000] as const

/** One selectable voice SFU region advertised by a multi-region Rooftop server. */
export interface VoiceRegion {
  /** Stable lowercase slug (e.g. 'eu-central', 'ap-singapore', 'ap-tokyo', 'us-east'). */
  id: string
  /** Display label shown in the room region picker (e.g. 'Europe', 'Singapore', 'Tokyo'). */
  label: string
}

/** Validate and normalize a voice region slug (`''` = server default / auto). */
export const cleanVoiceRegion = (raw: unknown): string => {
  if (typeof raw !== 'string') return ''
  const slug = raw.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9-]{0,31}$/.test(slug) ? slug : ''
}
