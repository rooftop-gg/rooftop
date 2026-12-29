/**
 * Pure helpers for mobile swipe gestures, hold-to-record voice notes,
 * and touch-friendly channel categorization & reordering.
 */

export const SWIPE_REPLY_MIN_X = 56
export const SWIPE_REPLY_MAX_OFFSET = 76

export const HOLD_TO_RECORD_MS = 250
export const SLIDE_TO_CANCEL_PX = 80

/**
 * True when a horizontal left-swipe on a message should trigger swipe-to-reply.
 * The thumb drifts as it travels: the swipe holds as long as it stays at least twice as sideways as vertical.
 */
export function shouldTriggerSwipeReply(dx: number, dy: number): boolean {
  return dx <= -SWIPE_REPLY_MIN_X && Math.abs(dy) < Math.abs(dx) / 2
}

/** Clamped negative translateX offset (px) for visual feedback during swipe-to-reply. */
export function clampSwipeReplyOffset(dx: number): number {
  if (dx >= 0) return 0
  return Math.max(-SWIPE_REPLY_MAX_OFFSET, Math.round(dx))
}

/** True when sliding left during hold-to-record crosses the cancel threshold. */
export function shouldCancelVoiceSlide(dx: number): boolean {
  return dx <= -SLIDE_TO_CANCEL_PX
}

export interface CategoryLike {
  id: string
  name: string
  position: number
}

export interface ChannelLike {
  id: string
  name: string
  kind: 'text' | 'voice'
  position: number
  categoryId?: string | null
}

export interface GroupedChannels<C extends ChannelLike, Cat extends CategoryLike> {
  uncategorizedText: C[]
  uncategorizedVoice: C[]
  categories: Array<{ category: Cat; channels: C[] }>
}

/**
 * Group channels into uncategorized text, uncategorized voice, and sorted custom categories.
 * Channels with an unknown/deleted categoryId fall back to uncategorized.
 */
export function groupChannelsByCategory<C extends ChannelLike, Cat extends CategoryLike>(
  channels: readonly C[],
  categories: readonly Cat[],
  locale = 'en',
): GroupedChannels<C, Cat> {
  const sortedCats = [...categories].sort(
    (a, b) => (a.position - b.position) || a.name.localeCompare(b.name, locale),
  )
  const validCatIds = new Set(sortedCats.map((c) => c.id))
  const byOrder = (a: C, b: C): number => (a.position - b.position) || a.name.localeCompare(b.name, locale)

  const uncategorizedText: C[] = []
  const uncategorizedVoice: C[] = []
  const catBuckets = new Map<string, C[]>()
  for (const cat of sortedCats) catBuckets.set(cat.id, [])

  for (const ch of channels) {
    const cid = ch.categoryId && validCatIds.has(ch.categoryId) ? ch.categoryId : null
    if (cid) {
      catBuckets.get(cid)!.push(ch)
    } else if (ch.kind === 'text') {
      uncategorizedText.push(ch)
    } else {
      uncategorizedVoice.push(ch)
    }
  }

  uncategorizedText.sort(byOrder)
  uncategorizedVoice.sort(byOrder)

  const groupedCats = sortedCats.map((category) => {
    const bucket = [...catBuckets.get(category.id)!].sort(byOrder)
    return { category, channels: bucket }
  })

  return {
    uncategorizedText,
    uncategorizedVoice,
    categories: groupedCats,
  }
}

/**
 * Move a channel one step up or down in an ordered list of channel IDs.
 * Respects an optional pinnedFirstId (e.g. the hub Lobby) that cannot be displaced from index 0.
 * Returns null if the move is not possible (already at boundary or not found).
 */
export function moveChannelInList(
  ids: readonly string[],
  channelId: string,
  direction: 'up' | 'down',
  pinnedFirstId?: string | null,
): string[] | null {
  const idx = ids.indexOf(channelId)
  if (idx === -1) return null
  if (pinnedFirstId && channelId === pinnedFirstId) return null
  const targetIdx = direction === 'up' ? idx - 1 : idx + 1
  if (targetIdx < 0 || targetIdx >= ids.length) return null
  if (pinnedFirstId && targetIdx === 0 && ids[0] === pinnedFirstId) return null
  const next = [...ids]
  const tmp = next[targetIdx]!
  next[targetIdx] = next[idx]!
  next[idx] = tmp
  return next
}
