/** Where a channel's words go: strictly a text channel itself. Voice channels have no embedded text chat. */
export function roomTextIn<T extends { id: string; kind: string; textId?: string }>(_channels: readonly T[], room: T | undefined): T | undefined {
  if (!room || room.kind !== 'text') return undefined
  return room
}
