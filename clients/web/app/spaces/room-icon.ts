import { type Channel, isAfkChannel } from '../../../../shared/protocol'

/** A room's icon in the list: a hash for text, the speaker struck through for the AFK room, waves while someone is live. */
export const roomIcon = (room: Channel, info: { afkChannelId?: string | null } | null | undefined, live: boolean): string =>
  room.kind === 'text' ? 'hash' : isAfkChannel(room, info) ? 'volume-x' : live ? 'audio-lines' : 'volume-2'

export type RoomImageTone = 'normal' | 'dark-on-transparent' | 'light-on-transparent'

/** Classify transparent monochrome/near-black or near-white room icons so CSS can add an adaptive backing plate. */
export function classifyRgbaTone(rgba: Uint8ClampedArray): RoomImageTone {
  const total = Math.floor(rgba.length / 4)
  if (total === 0) return 'normal'
  let transparent = 0
  let opaque = 0
  let lumaSum = 0
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const a = rgba[i + 3]!
    if (a < 32) {
      transparent += 1
    } else if (a >= 128) {
      opaque += 1
      lumaSum += (0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!) / 255
    }
  }
  if (transparent * 100 < total * 15 || opaque * 100 < total * 3) return 'normal'
  const meanLuma = lumaSum / opaque
  if (meanLuma < 0.24) return 'dark-on-transparent'
  if (meanLuma > 0.82) return 'light-on-transparent'
  return 'normal'
}
