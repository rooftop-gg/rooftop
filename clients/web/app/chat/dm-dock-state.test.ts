import { expect, test } from 'bun:test'
import { DM_WINDOWS_MAX, dockArrive, dockClose, dockFit, dockOpen, dockReduce, emptyDock } from './dm-dock-state'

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

test('closing a window takes its bubble away; folding it keeps the bubble', () => {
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
