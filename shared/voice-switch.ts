/** Whether joining this voice room would leave another one, or a call. */
export function voiceIsElsewhere(
  activeChannel: string | null | undefined,
  voiceAway: boolean,
  activeCall: string | null | undefined,
  targetChannelId: string,
): boolean {
  if (activeCall) return true
  return Boolean(activeChannel && (activeChannel !== targetChannelId || voiceAway))
}
