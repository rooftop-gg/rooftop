/**
 * Ctrl+V with a picture, the conversation on screen: it goes with the next message, wherever the focus was (a line
 * clicked, the page itself). A field one types in keeps its own paste.
 */
export interface PasteSpot { tagName: string; isContentEditable?: boolean; type?: string }

const TYPED = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', ''])

/** Whether the paste's target is a place one types in (it keeps its paste) rather than the page. */
export function typesHere(spot: PasteSpot | null): boolean {
  if (!spot) return false
  if (spot.isContentEditable) return true
  const tag = spot.tagName.toUpperCase()
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true
  return tag === 'INPUT' && TYPED.has((spot.type ?? '').toLowerCase())
}
