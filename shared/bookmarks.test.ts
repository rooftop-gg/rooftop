import { describe, expect, it } from 'bun:test'
import {
  BOOKMARKS_MAX,
  adjacentChannelId,
  formatPlaybackRate,
  formatVoiceDuration,
  isBookmarked,
  nextAudioPlaybackRate,
  parseBookmarks,
  removeBookmark,
  toggleBookmark,
  voiceNoteFileName,
  type BookmarkItem,
} from './bookmarks'

describe('shared/bookmarks & voice/shortcut helpers', () => {
  it('toggles, deduplicates, and caps bookmarks at BOOKMARKS_MAX', () => {
    let list: BookmarkItem[] = []
    const first: BookmarkItem = {
      spaceBase: 'https://hub.rooftop.gg',
      channelId: 'ch-1',
      channelName: 'général',
      msgId: 42,
      author: 'Nico',
      text: 'Important decision for release',
      at: 1700000000000,
    }
    const r1 = toggleBookmark(list, first)
    expect(r1.added).toBe(true)
    expect(r1.items.length).toBe(1)
    expect(isBookmarked(r1.items, 'https://hub.rooftop.gg', 'ch-1', 42)).toBe(true)

    // Toggling the same bookmark removes it
    const r2 = toggleBookmark(r1.items, first)
    expect(r2.added).toBe(false)
    expect(r2.items.length).toBe(0)
    expect(isBookmarked(r2.items, 'https://hub.rooftop.gg', 'ch-1', 42)).toBe(false)

    // Cap at BOOKMARKS_MAX (100), newest first
    list = []
    for (let i = 1; i <= BOOKMARKS_MAX + 15; i++) {
      list = toggleBookmark(list, { ...first, msgId: i }).items
    }
    expect(list.length).toBe(BOOKMARKS_MAX)
    expect(list[0]!.msgId).toBe(BOOKMARKS_MAX + 15)
    expect(list[list.length - 1]!.msgId).toBe(16)

    // Remove specific bookmark
    const afterRemove = removeBookmark(list, 'https://hub.rooftop.gg', 'ch-1', BOOKMARKS_MAX + 15)
    expect(afterRemove.length).toBe(BOOKMARKS_MAX - 1)
    expect(isBookmarked(afterRemove, 'https://hub.rooftop.gg', 'ch-1', BOOKMARKS_MAX + 15)).toBe(false)
  })

  it('parseBookmarks rejects corrupt entries and deduplicates', () => {
    const parsed = parseBookmarks([
      null,
      'bad',
      { spaceBase: 'https://a.gg', channelId: '', msgId: 1 },
      { spaceBase: 'https://a.gg', channelId: 'c1', msgId: 0 },
      { spaceBase: 'https://a.gg', channelId: 'c1', channelName: 'general', msgId: 10, author: 'Alice', text: '  hello   world  ', at: 123 },
      { spaceBase: 'HTTPS://A.GG', channelId: 'c1', channelName: 'dup', msgId: 10, author: 'Alice', text: 'dup', at: 124 },
      { spaceBase: '', channelId: 'dm-user', channelName: 'Bob', msgId: 99, author: 'Bob', text: 'yo', at: 456, isDm: true },
    ])
    expect(parsed.length).toBe(2)
    expect(parsed[0]!.text).toBe('hello world')
    expect(parsed[1]!.isDm).toBe(true)
  })

  it('cycles audio playback rates 1x -> 1.5x -> 2x -> 1x', () => {
    expect(nextAudioPlaybackRate(1)).toBe(1.5)
    expect(nextAudioPlaybackRate(1.5)).toBe(2)
    expect(nextAudioPlaybackRate(2)).toBe(1)
    expect(formatPlaybackRate(1)).toBe('1x')
    expect(formatPlaybackRate(1.5)).toBe('1.5x')
    expect(formatPlaybackRate(2)).toBe('2x')
  })

  it('formats voice duration and filename cleanly', () => {
    expect(formatVoiceDuration(0)).toBe('0:00')
    expect(formatVoiceDuration(9)).toBe('0:09')
    expect(formatVoiceDuration(12)).toBe('0:12')
    expect(formatVoiceDuration(65)).toBe('1:05')
    expect(formatVoiceDuration(180)).toBe('2:00')
    const d = new Date(2026, 4, 3, 9, 7, 5)
    expect(voiceNoteFileName(d, 'webm')).toBe('vocal-20260503-090705.webm')
    expect(voiceNoteFileName(d, '.ogg')).toBe('vocal-20260503-090705.ogg')
  })

  it('computes adjacent channel id for Alt+ArrowUp/Down with wrap-around', () => {
    const ids = ['a', 'b', 'c']
    expect(adjacentChannelId(ids, 'a', 1)).toBe('b')
    expect(adjacentChannelId(ids, 'c', 1)).toBe('a')
    expect(adjacentChannelId(ids, 'a', -1)).toBe('c')
    expect(adjacentChannelId(ids, 'b', -1)).toBe('a')
    expect(adjacentChannelId(ids, null, 1)).toBe('a')
    expect(adjacentChannelId(ids, null, -1)).toBe('c')
    expect(adjacentChannelId(['only'], 'only', 1)).toBeNull()
    expect(adjacentChannelId([], 'a', 1)).toBeNull()
  })
})
