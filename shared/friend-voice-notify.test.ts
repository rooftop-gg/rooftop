import { describe, expect, test } from 'bun:test'
import { FRIEND_VOICE_EVENING_COOLDOWN_MS, shouldNotifyFriendVoice } from './friend-voice-notify'

const baseInput = () => ({
  enabled: true,
  silenced: false,
  quietReconnect: false,
  selfInVoice: false,
  isOfficial: false,
  isMutedFriend: false,
  prevRoomId: null as string | null,
  nextRoomId: 'room-1' as string | null,
  roomName: 'Chill',
  base: 'https://hub.rooftop.gg',
  nowMs: 1_700_000_000_000,
  lastNotifiedAt: 0,
})

describe('shouldNotifyFriendVoice', () => {
  test('fires when a friend enters a non-AFK voice room and no evening alert was sent yet', () => {
    expect(shouldNotifyFriendVoice(baseInput())).toBe(true)
  })

  test('enforces at most one alert per 6-hour evening window across all friends', () => {
    const t0 = 1_700_000_000_000
    expect(shouldNotifyFriendVoice({ ...baseInput(), nowMs: t0 + 10 * 60_000, lastNotifiedAt: t0 })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), nowMs: t0 + FRIEND_VOICE_EVENING_COOLDOWN_MS - 1, lastNotifiedAt: t0 })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), nowMs: t0 + FRIEND_VOICE_EVENING_COOLDOWN_MS, lastNotifiedAt: t0 })).toBe(true)
  })

  test('blocks when disabled, silenced, reconnecting, self already in voice, AFK, muted, or official', () => {
    expect(shouldNotifyFriendVoice({ ...baseInput(), enabled: false })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), silenced: true })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), quietReconnect: true })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), selfInVoice: true })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), isOfficial: true })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), isMutedFriend: true })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), roomName: 'AFK' })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), roomName: ' afk ' })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), prevRoomId: 'room-0', nextRoomId: 'room-1' })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), nextRoomId: null })).toBe(false)
    expect(shouldNotifyFriendVoice({ ...baseInput(), base: '' })).toBe(false)
  })
})
