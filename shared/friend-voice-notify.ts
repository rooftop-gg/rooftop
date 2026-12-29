/**
 * Pure gating rules for the "a friend joined voice" one-click notification.
 * Caps alerts to at most once per evening (6 h rolling window) across all friends,
 * never alerts when already in voice, busy, muted, reconnecting, or on AFK rooms.
 */
import { isAfkRoom } from './protocol/voice'

/** Rolling anti-spam window: at most one friend-in-voice alert per evening (6 hours). */
export const FRIEND_VOICE_EVENING_COOLDOWN_MS = 6 * 3_600_000

export interface FriendVoiceNotifyInput {
  enabled: boolean
  silenced: boolean
  quietReconnect: boolean
  selfInVoice: boolean
  isOfficial: boolean
  isMutedFriend: boolean
  prevRoomId: string | null
  nextRoomId: string | null
  roomName: string | null | undefined
  base: string | null | undefined
  nowMs: number
  lastNotifiedAt: number
}

/** True when a friend's live voice transition should trigger a one-click join alert. */
export function shouldNotifyFriendVoice(input: FriendVoiceNotifyInput): boolean {
  if (!input.enabled || input.silenced || input.quietReconnect || input.selfInVoice) return false
  if (input.isOfficial || input.isMutedFriend) return false
  if (!input.nextRoomId || !input.roomName?.trim() || !input.base?.trim()) return false
  if (input.prevRoomId === input.nextRoomId) return false
  // Only fire when entering voice from outside voice (switching rooms mid-session never re-pings).
  if (input.prevRoomId !== null) return false
  if (isAfkRoom(input.roomName)) return false
  if (input.lastNotifiedAt > 0 && input.nowMs - input.lastNotifiedAt < FRIEND_VOICE_EVENING_COOLDOWN_MS) return false
  return true
}
