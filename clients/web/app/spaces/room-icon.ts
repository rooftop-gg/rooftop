import { type Channel, isAfkChannel } from '../../../../shared/protocol'

/** A room's icon in the list: a hash for text, the speaker struck through for the AFK room, waves while someone is live. */
export const roomIcon = (room: Channel, info: { afkChannelId?: string | null } | null | undefined, live: boolean): string =>
  room.kind === 'text' ? 'hash' : isAfkChannel(room, info) ? 'volume-x' : live ? 'audio-lines' : 'volume-2'
