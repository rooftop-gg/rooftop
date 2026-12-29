import { describe, expect, test } from 'bun:test'
import { collectDmSharedItems, dmInfoEffectiveOpen, estimateMessageLines, groupRowPill, longMessageStats } from './dm-ui'
import type { Note } from './home'

describe('dmInfoEffectiveOpen', () => {
  test('auto-opens only on wide screens >= 1600px when unset and honors explicit overrides', () => {
    expect(dmInfoEffectiveOpen('', 1280)).toBe(false)
    expect(dmInfoEffectiveOpen(null, 1599)).toBe(false)
    expect(dmInfoEffectiveOpen(undefined, 1600)).toBe(true)
    expect(dmInfoEffectiveOpen('', 2560)).toBe(true)
    expect(dmInfoEffectiveOpen('1', 390)).toBe(true)
    expect(dmInfoEffectiveOpen('0', 2560)).toBe(false)
  })
})

describe('longMessageStats', () => {
  test('never folds empty or short normal messages', () => {
    expect(longMessageStats('')).toEqual({ collapsible: false, lines: 0 })
    expect(longMessageStats('Salut, chaud pour un vocal ?').collapsible).toBe(false)
    const tenLines = Array.from({ length: 10 }, (_, i) => `Point ${i + 1}`).join('\n')
    expect(longMessageStats(tenLines).collapsible).toBe(false)
    expect(estimateMessageLines(tenLines)).toBe(10)
  })

  test('folds long multi-line and long single-paragraph messages', () => {
    const longLines = Array.from({ length: 20 }, (_, i) => `Item ${i + 1} avec détails complets`).join('\n')
    const stats = longMessageStats(longLines)
    expect(stats.collapsible).toBe(true)
    expect(stats.lines).toBe(20)

    const longPara = 'Résumé complet avec accents éàù et emojis 🔥 '.repeat(24)
    const paraStats = longMessageStats(longPara)
    expect(paraStats.collapsible).toBe(true)
    expect(paraStats.lines).toBeGreaterThan(14)
  })
})

describe('collectDmSharedItems', () => {
  test('returns empty sections cleanly for empty conversations', () => {
    const out = collectDmSharedItems([], (id) => `/f/${id}`, () => undefined, (s) => s)
    expect(out).toEqual({ images: [], files: [], links: [] })
  })

  test('extracts images, files, and deduplicated links newest first', () => {
    const notes: Note[] = [
      { id: 1, from: 'a', text: 'Check https://docs.example.com/th/ and https://guild.example.org', at: 1000 },
      {
        id: 2,
        from: 'b',
        text: 'Media',
        at: 2000,
        files: [
          { id: 'img1', type: 'image/png', name: 'shot.png', size: 12000, width: 800, height: 600 },
          { id: 'doc1', type: 'application/pdf', name: 'brief.pdf', size: 50000, width: 0, height: 0 },
        ],
      },
      { id: 3, from: 'a', text: 'Again https://docs.example.com/th/ and https://github.com/example', at: 3000 },
    ]
    const out = collectDmSharedItems(notes, (id) => `/files/${id}`, () => undefined, (s) => s)
    expect(out.images).toEqual([{ id: 'img1', url: '/files/img1' }])
    expect(out.files).toEqual([{ id: 'doc1', name: 'brief.pdf', size: 50000, type: 'application/pdf', url: '/files/doc1' }])
    expect(out.links.map((l) => l.host)).toEqual(['docs.example.com', 'github.com', 'guild.example.org'])
  })
})

describe('groupRowPill', () => {
  test('a group line has a pill only for unread messages, never its member count', () => {
    expect(groupRowPill(0, true)).toBeNull()
    expect(groupRowPill(2, true)).toBe('2')
    expect(groupRowPill(150, true)).toBe('99+')
    expect(groupRowPill(2, false)).toBeNull()
  })
})
