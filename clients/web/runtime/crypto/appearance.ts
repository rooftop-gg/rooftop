import { cleanChatStyle, cleanHex, DEFAULT_PROFILE_ID, type MessagePersona } from '../../../../shared/profiles'
import type { E2eeDecryptedMessage } from '../../../../shared/e2ee'

/** How a message looks, as it travels inside the encrypted part: a colour and a writing style, never who wrote it. */
export type Appearance = NonNullable<E2eeDecryptedMessage['appearance']>

/** What to put in the encrypted part, or read from it: unknown or broken values are left out, and never hide the words. */
export function cleanAppearance(raw: unknown): Appearance | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const { color: rawColor, style: rawStyle } = raw as { color?: unknown; style?: unknown }
  const color = cleanHex(rawColor)
  const style = cleanChatStyle(rawStyle)
  return color || style ? { ...(color ? { color } : {}), ...(style ? { style } : {}) } : undefined
}

/** The same for the line on screen. The name and the picture still come from the conversation, so the empty name and the
 *  default profile stand for « the author »: whoever writes cannot pass for someone else from inside the encrypted part. */
export function personaOfAppearance(raw: unknown): MessagePersona | undefined {
  const look = cleanAppearance(raw)
  return look && { id: DEFAULT_PROFILE_ID, name: '', ...look }
}
