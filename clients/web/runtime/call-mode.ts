/**
 * Pure voice-control state transitions (mic toggle, headset deafen, track liveness, mute echo guard).
 */

/** True when at least one audio track is still live (not ended by an OS audio-session interruption). */
export function hasLiveAudioTrack(tracks: readonly { readyState?: string }[] | null | undefined): boolean {
  return Boolean(tracks && tracks.some((t) => t.readyState === 'live'))
}

export type MicToggleAction =
  | { kind: 'blocked'; reason: 'ptt' | 'cannot-talk' }
  | { kind: 'recover-mic'; clearDeafen: boolean }
  | { kind: 'set-mute'; nextMuted: boolean; nextMicOn: boolean; clearHeadOff: boolean; unblockAudio: boolean }

/**
 * Pure state transition for the main Mic toggle (`#mic`, `#vb-mic`, dock mic).
 * Handles deafened + listening or ended mic tracks so users never get trapped unable to unmute.
 */
export function resolveMicToggle(opts: {
  inCall: boolean
  canTalk: boolean
  pttOnTouch: boolean
  listening: boolean
  hasLiveMic: boolean
  voiceMuted: boolean
  voiceDeafened: boolean
  savedMicOn: boolean
  savedHeadOff: boolean
}): MicToggleAction {
  if (!opts.inCall) {
    const nextMicOn = opts.savedHeadOff ? true : !opts.savedMicOn
    return {
      kind: 'set-mute',
      nextMuted: !nextMicOn,
      nextMicOn,
      clearHeadOff: nextMicOn,
      unblockAudio: false,
    }
  }
  if (!opts.canTalk) return { kind: 'blocked', reason: 'cannot-talk' }
  if (opts.pttOnTouch) return { kind: 'blocked', reason: 'ptt' }
  if (opts.listening || (!opts.hasLiveMic && (opts.voiceMuted || opts.voiceDeafened))) {
    return { kind: 'recover-mic', clearDeafen: opts.voiceDeafened }
  }
  const currentlyActive = !opts.voiceMuted && !opts.voiceDeafened
  const nextMicOn = !currentlyActive
  return {
    kind: 'set-mute',
    nextMuted: !nextMicOn,
    nextMicOn,
    clearHeadOff: nextMicOn,
    unblockAudio: nextMicOn,
  }
}

export type HeadToggleAction =
  | { kind: 'blocked-server-deafen' }
  | { kind: 'set-deafen'; nextDeafened: boolean; unblockAudio: boolean }

/**
 * Pure state transition for the Headset / Deafen toggle (`#head`, `#vb-head`, dock headset).
 * Guarantees undeafening always triggers audio element unblock/replay inside the user gesture and
 * never leaves `#mic` visually stuck muted when the underlying voice mute state restores to live.
 */
export function resolveHeadToggle(opts: {
  inCall: boolean
  voiceDeafened: boolean
  serverDeafened: boolean
  savedHeadOff: boolean
}): HeadToggleAction {
  if (!opts.inCall) {
    return {
      kind: 'set-deafen',
      nextDeafened: !opts.savedHeadOff,
      unblockAudio: false,
    }
  }
  if (opts.serverDeafened) {
    return { kind: 'blocked-server-deafen' }
  }
  const nextDeafened = !opts.voiceDeafened
  return {
    kind: 'set-deafen',
    nextDeafened,
    unblockAudio: !nextDeafened,
  }
}

/**
 * Decides whether a LiveKit `RoomEvent.TrackMuted` event on the local microphone should be ignored.
 * Prevents our own local `micPub.mute()` echo (which arrives asynchronously after an unmute) and
 * transient iOS WebKit audio-session track-mute interrupts from forcibly re-muting the user.
 */
export function shouldIgnoreLocalTrackMutedEvent(opts: {
  ios: boolean
  localMuteAgeMs: number
  alreadyMuted: boolean
  alreadyDeafened: boolean
}): boolean {
  if (opts.alreadyMuted || opts.alreadyDeafened) return true
  if (opts.localMuteAgeMs >= 0 && opts.localMuteAgeMs < 1500) return true
  if (opts.ios) return true
  return false
}
