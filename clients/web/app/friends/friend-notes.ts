/** Private notes about friends: stored on this device only, never sent anywhere. */

import { keptWords } from './kept-words'

export const FRIEND_NOTES_KEY = 'rooftop.friendNotes'
const notes = keptWords(FRIEND_NOTES_KEY, 200)

/** The private note about a friend on this device, '' when there is none. */
export function noteOf(id: string): string {
  const map = notes.all()
  return Object.hasOwn(map, id) ? map[id]! : ''
}

/** Set a private note: trimmed, 200 characters max; an empty value removes it. */
export const setNote = notes.set
