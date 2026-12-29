import { expect, test } from 'bun:test'
import {
  cleanCatchupSnippet,
  detectCatchupMediaKind,
  extractCatchupMediaPreview,
  filterCatchupItems,
  sortCatchupItems,
  type CatchupChannelItem,
} from './home-catchup'

const mkItem = (over: Partial<CatchupChannelItem>): CatchupChannelItem => ({
  serverSlug: 'squad',
  serverName: 'Squad',
  channelId: 'ch1',
  textChannelId: 'ch1',
  channelName: 'rooftop',
  channelKind: 'text',
  unread: 0,
  mentions: 0,
  lastAt: 1_000,
  liveCount: 0,
  ...over,
})

test('sortCatchupItems prioritizes mentions, then unread, then live voice, then recent non-muted, then muted', () => {
  const sorted = sortCatchupItems([
    mkItem({ channelId: 'muted', channelName: 'muted', muted: true, lastAt: 9_999 }),
    mkItem({ channelId: 'recent', channelName: 'recent', lastAt: 5_000 }),
    mkItem({ channelId: 'live', channelName: 'Lobby', channelKind: 'voice', liveCount: 2, lastAt: 2_000 }),
    mkItem({ channelId: 'unread-old', channelName: 'general', unread: 3, lastAt: 3_000 }),
    mkItem({ channelId: 'unread-new', channelName: 'rooftop', unread: 1, lastAt: 8_000 }),
    mkItem({ channelId: 'mention', channelName: 'updates', unread: 1, mentions: 1, lastAt: 1_500 }),
  ])
  expect(sorted.map((i) => i.channelId)).toEqual([
    'mention',
    'unread-new',
    'unread-old',
    'live',
    'recent',
    'muted',
  ])
})

test('filterCatchupItems filters by server slug and unread-only flag', () => {
  const items = [
    mkItem({ serverSlug: 'squad', channelId: 'c1', unread: 2 }),
    mkItem({ serverSlug: 'squad', channelId: 'c2', unread: 0 }),
    mkItem({ serverSlug: 'nuts', channelId: 'n1', unread: 0, mentions: 1 }),
    mkItem({ serverSlug: 'hub', channelId: 'h1', unread: 0, liveCount: 3 }),
  ]
  expect(filterCatchupItems(items, 'squad', false).map((i) => i.channelId)).toEqual(['c1', 'c2'])
  expect(filterCatchupItems(items, null, true).map((i) => i.channelId)).toEqual(['c1', 'n1'])
  expect(filterCatchupItems(items, 'squad', true).map((i) => i.channelId)).toEqual(['c1'])
})

test('cleanCatchupSnippet flattens markdown, strips code blocks, and truncates cleanly', () => {
  expect(cleanCatchupSnippet('**Salut** [le lien](https://rooftop.gg)\n```ts\nconst x = 1\n```')).toBe('Salut le lien [code]')
  expect(cleanCatchupSnippet('![shot](https://media.rooftop.gg/a.png)   ')).toBe('')
  const long = 'a'.repeat(300)
  const out = cleanCatchupSnippet(long, 20)
  expect(out.length).toBe(20)
  expect(out.endsWith('…')).toBe(true)
})

test('detectCatchupMediaKind identifies voice notes, files, and inline media URLs', () => {
  expect(detectCatchupMediaKind({ kind: 'voice_note' })).toBe('audio')
  expect(detectCatchupMediaKind({ files: [{ type: 'image/webp' }] })).toBe('image')
  expect(detectCatchupMediaKind({ files: [{ type: 'video/mp4' }, { type: 'image/png' }] })).toBe('video')
  expect(detectCatchupMediaKind({ files: [{ type: 'application/pdf' }] })).toBe('file')
  expect(detectCatchupMediaKind({ text: 'check https://example.com/pic.png' })).toBe('image')
  expect(detectCatchupMediaKind({ text: 'plain chat line' })).toBeUndefined()
})

test('extractCatchupMediaPreview returns safe image file IDs, counts, and HTTPS inline image URLs', () => {
  expect(extractCatchupMediaPreview({
    files: [
      { id: 'img_one-1', type: 'image/png' },
      { id: 'doc1', type: 'application/pdf' },
      { id: 'img_two-2', type: 'image/jpeg' },
    ],
  })).toEqual({ url: 'img_one-1', count: 2 })
  expect(extractCatchupMediaPreview({
    files: [{ id: '../evil', type: 'image/png' }],
  })).toBeUndefined()
  expect(extractCatchupMediaPreview({
    text: 'Look at ![shot](https://cdn.example.com/photo.webp)',
  })).toEqual({ url: 'https://cdn.example.com/photo.webp', count: 1 })
  expect(extractCatchupMediaPreview({
    text: 'Direct https://media.tenor.com/abc/fun.gif!',
  })).toEqual({ url: 'https://media.tenor.com/abc/fun.gif', count: 1 })
  expect(extractCatchupMediaPreview({
    text: 'Insecure http://example.com/pic.png',
  })).toBeUndefined()
})

test('filterCatchupItems excludes hidden servers from All while keeping explicit server filter intact', () => {
  const items = [
    { serverSlug: 'hub', serverName: 'Rooftop', channelId: 'c1', textChannelId: 'c1', channelName: 'general', channelKind: 'text' as const, unread: 2, mentions: 0, lastAt: 200, liveCount: 0 },
    { serverSlug: 'noisy', serverName: 'Noisy', channelId: 'c2', textChannelId: 'c2', channelName: 'spam', channelKind: 'text' as const, unread: 5, mentions: 1, lastAt: 300, liveCount: 0 },
    { serverSlug: 'friends', serverName: 'Friends', channelId: 'c3', textChannelId: 'c3', channelName: 'chat', channelKind: 'text' as const, unread: 0, mentions: 0, lastAt: 100, liveCount: 0 },
  ]
  const hidden = new Set(['noisy'])
  expect(filterCatchupItems(items, null, false, hidden).map((x) => x.serverSlug)).toEqual(['hub', 'friends'])
  expect(filterCatchupItems(items, null, true, hidden).map((x) => x.serverSlug)).toEqual(['hub'])
  // Explicitly selecting a hidden server still displays its updates
  expect(filterCatchupItems(items, 'noisy', false, hidden).map((x) => x.serverSlug)).toEqual(['noisy'])
})
