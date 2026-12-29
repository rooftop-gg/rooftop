/** Pure voice-channel lifecycle guards across multi-server browsing (web & mobile). */

export interface ChannelLike {
  id: string
  kind: 'text' | 'voice'
}

/**
 * Whether a `channels` broadcast from either the viewed server (`fromVoiceNet = false`) or the
 * background voice server (`fromVoiceNet = true`) means the active voice room was deleted.
 *
 * Regression guard: creating or updating channels on another server while
 * talking in voice elsewhere (`voiceAway = true`) broadcasts that other server's `channels` list
 * on `net`. It must NEVER disconnect the active voice call on `voiceNet`.
 */
export function shouldLeaveVoiceOnChannels(params: {
  voiceChannel: string | null | undefined
  voiceCall: string | null | undefined
  voiceAway: boolean
  fromVoiceNet: boolean
  channels: readonly ChannelLike[]
}): boolean {
  const { voiceChannel, voiceCall, voiceAway, fromVoiceNet, channels } = params
  if (!voiceChannel || voiceCall) return false
  // Ignore channel lists from the server we are NOT talking in.
  if (fromVoiceNet !== voiceAway) return false
  return !channels.some((c) => c.kind === 'voice' && c.id === voiceChannel)
}

/**
 * Whether creating a voice room should auto-join it once the server confirms creation.
 * Never yank the user out of an active voice room or DM call just because they created a channel.
 */
export function shouldAutoJoinCreatedVoiceRoom(params: {
  voiceChannel: string | null | undefined
  voiceCall: string | null | undefined
}): boolean {
  return !params.voiceChannel && !params.voiceCall
}
