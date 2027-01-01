import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DM_WINDOWS_MAX, dockArrive, dockClose, dockFit, dockOpen, dockRecent, dockReduce, emptyDock } from './dm-dock-state'

const root = resolve(import.meta.dir, '../../../..')
const read = (rel: string): string => readFileSync(resolve(root, rel), 'utf8')

test('a message gives its conversation one bubble, the newest nearest the corner, and opens nothing', () => {
  const dock = dockArrive(dockArrive(dockArrive(emptyDock, 'ludus'), 'patrick'), 'ludus')
  expect(dock.bubbles).toEqual(['patrick', 'ludus'])
  expect(dock.open).toEqual([])
  // A conversation open in its window keeps its place.
  const open = dockOpen(dock, 'patrick')
  expect(dockArrive(open, 'patrick')).toBe(open)
})

test('two windows at most: opening a third folds the oldest back into its bubble', () => {
  expect(DM_WINDOWS_MAX).toBe(2)
  let dock = emptyDock
  for (const id of ['a', 'b', 'c']) dock = dockOpen(dockArrive(dock, id), id)
  expect(dock.open).toEqual(['b', 'c'])
  expect(dock.bubbles).toEqual(['a', 'b', 'c'])
  // Opened again, the oldest is the newest now.
  dock = dockOpen(dock, 'b')
  expect(dock.open).toEqual(['c', 'b'])
})

test('closing promotes the shortcut and never reopens a dismissed chat', () => {
  const dock = dockRecent(dockOpen(dockOpen(emptyDock, 'a'), 'b'), 'a')
  expect(dock).toEqual({ bubbles: ['b', 'a'], open: ['b'] })
  const dismissed = dockClose(dock, 'a')
  expect(dockRecent(dismissed, 'a')).toBe(dismissed)
})

test('dismissing an avatar removes the shortcut and folding keeps it', () => {
  let dock = dockOpen(dockOpen(emptyDock, 'a'), 'b')
  dock = dockReduce(dock, 'a')
  expect(dock).toEqual({ bubbles: ['a', 'b'], open: ['b'] })
  dock = dockClose(dock, 'b')
  expect(dock).toEqual({ bubbles: ['a'], open: [] })
  expect(dockClose(dock, 'nobody')).toBe(dock)
})

test('a phone has one panel: the newest conversation stays in it', () => {
  let dock = dockOpen(dockOpen(emptyDock, 'a'), 'b')
  dock = dockFit(dock, 1)
  expect(dock.open).toEqual(['b'])
  expect(dockOpen(dock, 'a', 1).open).toEqual(['a'])
})

test('DM dock reuses the canonical TalkView component on Web and shared row pipeline on Desktop (zero duplicate message renderers)', () => {
  const dmDockTs = read('clients/web/app/chat/dm-dock.ts')
  expect(dmDockTs).toContain('talkView(')
  expect(dmDockTs).toContain('wireLines(')
  expect(dmDockTs).not.toContain('function paintNotes')
  expect(dmDockTs).not.toContain('function noteWords')
  expect(dmDockTs).not.toContain('function authorOf')

  const dmDockCss = read('clients/web/app/chat/dm-dock.css')
  for (const dead of [/\.dmd-msg\b/, /\.dmd-line\b/, /\.dmd-out\b/, /\.dmd-av\b/, /\.dmd-col\b/, /\.dmd-meta\b/, /\.dmd-who\b/, /\.dmd-time\b/, /\.dmd-event\b/]) {
    expect(dmDockCss).not.toMatch(dead)
  }

  const dmsCss = read('clients/web/app/chat/dms.css')
  expect(dmsCss).toContain(':is(#talk, .dmd-win).dm-bubbles :is(#lines, .lines) > p.dm-mine')
  expect(dmsCss).not.toMatch(/^ *html\.sober #talk\.dm-bubbles #lines/m)
  // The narrow cards of a phone are a small window's too.
  expect(read('clients/web/app/chat/lines.css')).toContain(':is(#win.compact, #win.extended.inroom, .dmd-win) .lines .linkcard')

  const desktopMod = read('clients/desktop/src/ui/room/mod.rs')
  const desktopBubble = read('clients/desktop/src/ui/room/chat_line/dm_bubble.rs')
  const desktopActions = read('clients/desktop/src/ui/room/chat_line/actions.rs')
  const desktopCol = read('clients/desktop/src/ui/room/chat_column/mod.rs')
  expect(desktopMod).not.toContain('compact_dock:')
  expect(desktopBubble).not.toContain('compact_dock')
  expect(desktopActions).not.toContain('compact_dock')
  expect(desktopCol).toContain('build_chat_rows(')
  expect(desktopCol).toContain('render_row_content(')
})
