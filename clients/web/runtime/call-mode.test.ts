import { describe, expect, test } from 'bun:test'
import {
  hasLiveAudioTrack,
  resolveHeadToggle,
  resolveMicToggle,
  shouldIgnoreLocalTrackMutedEvent,
} from './call-mode'

describe('voice controls (mute, unmute, deafen, undeafen, dead mic recovery)', () => {
  test('hasLiveAudioTrack distinguishes live tracks from ended tracks', () => {
    expect(hasLiveAudioTrack(undefined)).toBe(false)
    expect(hasLiveAudioTrack([])).toBe(false)
    expect(hasLiveAudioTrack([{ readyState: 'ended' }])).toBe(false)
    expect(hasLiveAudioTrack([{ readyState: 'ended' }, { readyState: 'live' }])).toBe(true)
  })

  test('resolveMicToggle mutes, unmutes, undeafens on unmute, and recovers dead or missing mic tracks', () => {
    // Live call -> mute
    expect(resolveMicToggle({
      inCall: true, canTalk: true, pttOnTouch: false, listening: false, hasLiveMic: true,
      voiceMuted: false, voiceDeafened: false, savedMicOn: true, savedHeadOff: false,
    })).toEqual({ kind: 'set-mute', nextMuted: true, nextMicOn: false, clearHeadOff: false, unblockAudio: false })

    // Muted in call (even if savedMicOn was stale true) -> unmute & unblock audio
    expect(resolveMicToggle({
      inCall: true, canTalk: true, pttOnTouch: false, listening: false, hasLiveMic: true,
      voiceMuted: true, voiceDeafened: false, savedMicOn: true, savedHeadOff: false,
    })).toEqual({ kind: 'set-mute', nextMuted: false, nextMicOn: true, clearHeadOff: true, unblockAudio: true })

    // Deafened in call with live mic -> unmute ALSO clears headOff and unblocks audio
    expect(resolveMicToggle({
      inCall: true, canTalk: true, pttOnTouch: false, listening: false, hasLiveMic: true,
      voiceMuted: true, voiceDeafened: true, savedMicOn: true, savedHeadOff: true,
    })).toEqual({ kind: 'set-mute', nextMuted: false, nextMicOn: true, clearHeadOff: true, unblockAudio: true })

    // Deafened AND listening (no mic on join) -> recover-mic WITH clearDeafen=true
    expect(resolveMicToggle({
      inCall: true, canTalk: true, pttOnTouch: false, listening: true, hasLiveMic: false,
      voiceMuted: true, voiceDeafened: true, savedMicOn: false, savedHeadOff: true,
    })).toEqual({ kind: 'recover-mic', clearDeafen: true })

    // Ended foreground mic track (hasLiveMic=false, muted=true) -> recover-mic instead of toggling a dead track
    expect(resolveMicToggle({
      inCall: true, canTalk: true, pttOnTouch: false, listening: false, hasLiveMic: false,
      voiceMuted: true, voiceDeafened: false, savedMicOn: false, savedHeadOff: false,
    })).toEqual({ kind: 'recover-mic', clearDeafen: false })

    // AFK / server-muted and touch PTT stay blocked cleanly
    expect(resolveMicToggle({
      inCall: true, canTalk: false, pttOnTouch: false, listening: false, hasLiveMic: true,
      voiceMuted: true, voiceDeafened: false, savedMicOn: false, savedHeadOff: false,
    })).toEqual({ kind: 'blocked', reason: 'cannot-talk' })

    expect(resolveMicToggle({
      inCall: true, canTalk: true, pttOnTouch: true, listening: false, hasLiveMic: true,
      voiceMuted: true, voiceDeafened: false, savedMicOn: false, savedHeadOff: false,
    })).toEqual({ kind: 'blocked', reason: 'ptt' })

    // AFK / server-muted takes precedence over touch PTT so users get the accurate reason
    expect(resolveMicToggle({
      inCall: true, canTalk: false, pttOnTouch: true, listening: false, hasLiveMic: true,
      voiceMuted: true, voiceDeafened: false, savedMicOn: false, savedHeadOff: false,
    })).toEqual({ kind: 'blocked', reason: 'cannot-talk' })

    // Outside call: unmuting while pre-deafened clears savedHeadOff
    expect(resolveMicToggle({
      inCall: false, canTalk: true, pttOnTouch: false, listening: false, hasLiveMic: false,
      voiceMuted: false, voiceDeafened: false, savedMicOn: true, savedHeadOff: true,
    })).toEqual({ kind: 'set-mute', nextMuted: false, nextMicOn: true, clearHeadOff: true, unblockAudio: false })
  })

  test('resolveHeadToggle deafens, undeafens with audio unblock, and refuses while server-deafened', () => {
    expect(resolveHeadToggle({
      inCall: true, voiceDeafened: false, serverDeafened: false, savedHeadOff: false,
    })).toEqual({ kind: 'set-deafen', nextDeafened: true, unblockAudio: false })

    expect(resolveHeadToggle({
      inCall: true, voiceDeafened: true, serverDeafened: false, savedHeadOff: true,
    })).toEqual({ kind: 'set-deafen', nextDeafened: false, unblockAudio: true })

    expect(resolveHeadToggle({
      inCall: true, voiceDeafened: true, serverDeafened: true, savedHeadOff: false,
    })).toEqual({ kind: 'blocked-server-deafen' })

    expect(resolveHeadToggle({
      inCall: false, voiceDeafened: false, serverDeafened: false, savedHeadOff: false,
    })).toEqual({ kind: 'set-deafen', nextDeafened: true, unblockAudio: false })
  })

  test('shouldIgnoreLocalTrackMutedEvent prevents self-mute echo and iOS CallKit false re-mutes', () => {
    expect(shouldIgnoreLocalTrackMutedEvent({ ios: false, localMuteAgeMs: 5000, alreadyMuted: true, alreadyDeafened: false })).toBe(true)
    expect(shouldIgnoreLocalTrackMutedEvent({ ios: false, localMuteAgeMs: 300, alreadyMuted: false, alreadyDeafened: false })).toBe(true)
    expect(shouldIgnoreLocalTrackMutedEvent({ ios: false, localMuteAgeMs: 5000, alreadyMuted: false, alreadyDeafened: false })).toBe(false)
    expect(shouldIgnoreLocalTrackMutedEvent({ ios: true, localMuteAgeMs: 5000, alreadyMuted: false, alreadyDeafened: false })).toBe(true)
  })
})
