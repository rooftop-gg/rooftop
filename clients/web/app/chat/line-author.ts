import { DEFAULT_PROFILE_ID } from '../../../../shared/profiles'
import type { Message } from '../../../../shared/protocol'

/** Who a line shows as its author, in the chat and over a stream alike:
 *  - Default-profile persona (carrying style/color with no explicit avatar) inherits the author's live picture.
 *  - RP alt personas (`persona.id !== 'default'`) keep their own avatar (or name-derived default) so they never
 *    leak the real account's avatar behind the alt's name. */
export function lineAuthor(
  message: Pick<Message, 'author' | 'name' | 'persona'>,
  pictureOf: (author: string) => string | undefined,
  avatarOf: (avatar: string | undefined) => string | undefined,
): { name: string; picture: string | undefined } {
  const persona = message.persona
  if (persona) {
    const personaPic = persona.avatar ? avatarOf(persona.avatar) : undefined
    const isDefaultProfile = persona.id === DEFAULT_PROFILE_ID
    return {
      name: persona.name || message.name,
      picture: personaPic ?? (isDefaultProfile ? pictureOf(message.author) : undefined),
    }
  }
  return { name: message.name, picture: pictureOf(message.author) }
}
