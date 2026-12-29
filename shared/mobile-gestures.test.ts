import { describe, expect, test } from 'bun:test'
import {
  clampSwipeReplyOffset,
  groupChannelsByCategory,
  moveChannelInList,
  shouldCancelVoiceSlide,
  shouldTriggerSwipeReply,
  type CategoryLike,
  type ChannelLike,
} from './mobile-gestures'

describe('mobile swipe-to-reply helpers', () => {
  test('triggers only on a left swipe >= 56px that stays more sideways than vertical', () => {
    expect(shouldTriggerSwipeReply(-56, 0)).toBe(true)
    expect(shouldTriggerSwipeReply(-80, -18)).toBe(true)
    expect(shouldTriggerSwipeReply(-55, 0)).toBe(false)
    expect(shouldTriggerSwipeReply(60, 0)).toBe(false)
    expect(shouldTriggerSwipeReply(-70, 40)).toBe(false)
    expect(shouldTriggerSwipeReply(-70, -36)).toBe(false)
  })

  // Testers (2009): a thumb swiping a message sideways drifts down as it goes; the reply was lost past 24 px.
  test('a long sideways swipe that drifts with the thumb still replies', () => {
    expect(shouldTriggerSwipeReply(-120, 30)).toBe(true)
    expect(shouldTriggerSwipeReply(-90, -40)).toBe(true)
  })

  test('clamps visual swipe offset to [-76, 0]', () => {
    expect(clampSwipeReplyOffset(20)).toBe(0)
    expect(clampSwipeReplyOffset(0)).toBe(0)
    expect(clampSwipeReplyOffset(-32.4)).toBe(-32)
    expect(clampSwipeReplyOffset(-140)).toBe(-76)
  })
})

describe('hold-to-record slide-to-cancel', () => {
  test('cancels when slid left by at least 80px', () => {
    expect(shouldCancelVoiceSlide(-80)).toBe(true)
    expect(shouldCancelVoiceSlide(-120)).toBe(true)
    expect(shouldCancelVoiceSlide(-79)).toBe(false)
    expect(shouldCancelVoiceSlide(40)).toBe(false)
  })
})

describe('channel category grouping & touch reordering', () => {
  test('groups uncategorized text, uncategorized voice, and sorted custom categories', () => {
    const cats: CategoryLike[] = [
      { id: 'c2', name: 'Gaming', position: 2 },
      { id: 'c1', name: 'General', position: 1 },
    ]
    const channels: ChannelLike[] = [
      { id: 'v2', name: 'Lounge', kind: 'voice', position: 2 },
      { id: 't1', name: 'announcements', kind: 'text', position: 1 },
      { id: 'v1', name: 'Lobby', kind: 'voice', position: 1 },
      { id: 'g1', name: 'valorant', kind: 'voice', position: 1, categoryId: 'c2' },
      { id: 'g2', name: 'clips', kind: 'text', position: 2, categoryId: 'c2' },
      { id: 'orphan', name: 'lost', kind: 'text', position: 3, categoryId: 'deleted-cat' },
    ]
    const res = groupChannelsByCategory(channels, cats, 'en')
    expect(res.uncategorizedText.map((c) => c.id)).toEqual(['t1', 'orphan'])
    expect(res.uncategorizedVoice.map((c) => c.id)).toEqual(['v1', 'v2'])
    expect(res.categories.map((g) => g.category.id)).toEqual(['c1', 'c2'])
    expect(res.categories[0]!.channels).toEqual([])
    expect(res.categories[1]!.channels.map((c) => c.id)).toEqual(['g1', 'g2'])
  })

  test('preserves voice above text inside a category when voice has lower position', () => {
    const cats: CategoryLike[] = [{ id: 'c1', name: 'Rooms', position: 0 }]
    const channels: ChannelLike[] = [
      { id: 't1', name: 'general', kind: 'text', position: 1, categoryId: 'c1' },
      { id: 'v1', name: 'voice-top', kind: 'voice', position: 0, categoryId: 'c1' },
    ]
    const res = groupChannelsByCategory(channels, cats, 'en')
    expect(res.categories[0]!.channels.map((c) => c.id)).toEqual(['v1', 't1'])
  })

  test('moveChannelInList swaps adjacent items and respects pinnedFirstId', () => {
    expect(moveChannelInList(['a', 'b', 'c'], 'b', 'up')).toEqual(['b', 'a', 'c'])
    expect(moveChannelInList(['a', 'b', 'c'], 'b', 'down')).toEqual(['a', 'c', 'b'])
    expect(moveChannelInList(['a', 'b', 'c'], 'a', 'up')).toBe(null)
    expect(moveChannelInList(['a', 'b', 'c'], 'c', 'down')).toBe(null)
    expect(moveChannelInList(['lobby', 'a', 'b'], 'a', 'up', 'lobby')).toBe(null)
    expect(moveChannelInList(['lobby', 'a', 'b'], 'lobby', 'down', 'lobby')).toBe(null)
    expect(moveChannelInList(['lobby', 'a', 'b'], 'b', 'up', 'lobby')).toEqual(['lobby', 'b', 'a'])
  })
})
