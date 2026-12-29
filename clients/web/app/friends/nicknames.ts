/** Local nicknames for friends: stored on this device only, never sent anywhere. */

import { keptWords } from './kept-words'

export const FRIEND_NICKNAMES_KEY = 'rooftop.friendNicknames'
const nicknames = keptWords(FRIEND_NICKNAMES_KEY, 32)

/** Every nickname at once, for the views that repaint only when what they show changed. */
export function nicknamesSig(): string {
  try { return globalThis.localStorage?.getItem(FRIEND_NICKNAMES_KEY) ?? '' } catch { return '' }
}

/** The nickname of a friend on this device, '' when there is none. */
export function nicknameOf(id: string): string {
  const map = nicknames.all()
  return Object.hasOwn(map, id) ? map[id]! : ''
}

/** Set a nickname: trimmed, 32 characters max; an empty value removes it. */
export const setNickname = nicknames.set

/** The name to show for a friend: their local nickname when there is one, else their name. */
export function shownName(friend: { id: string; name: string }): string {
  return nicknameOf(friend.id) || friend.name
}

/** Whether a friend matches a search query: their name or their local nickname contains it. */
export function matchesFriend(friend: { id: string; name: string }, q: string, fold: (s: string) => string): boolean {
  if (fold(friend.name).includes(q)) return true
  const nick = nicknameOf(friend.id)
  return nick !== '' && fold(nick).includes(q)
}
