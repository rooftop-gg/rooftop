/**
 * The private messages' bubbles and their small windows, as data: one bubble per conversation opened or written in,
 * at most `max` windows open (two on a computer, the one panel on a phone). The same rules as the desktop app
 * (native/src/ui/dm_dock.rs, the same tests).
 */
export interface DmDock {
  /** The conversations with a bubble, the newest last (nearest the corner). */
  readonly bubbles: readonly string[]
  /** The conversations open in a window, the oldest first. */
  readonly open: readonly string[]
}

export const DM_WINDOWS_MAX = 2
export const emptyDock: DmDock = { bubbles: [], open: [] }

/** A message arrives: its conversation's bubble comes nearest the corner (one bubble each). Nothing opens by itself;
 * an open window stays where it is. */
export function dockArrive(dock: DmDock, id: string): DmDock {
  if (dock.open.includes(id) || dock.bubbles.at(-1) === id) return dock
  return { ...dock, bubbles: [...dock.bubbles.filter((one) => one !== id), id] }
}

/** A bubble opens its window; past `max`, the oldest window goes back into its bubble. */
export function dockOpen(dock: DmDock, id: string, max = DM_WINDOWS_MAX): DmDock {
  const bubbles = dock.bubbles.includes(id) ? dock.bubbles : [...dock.bubbles, id]
  const open = [...dock.open.filter((one) => one !== id), id]
  return { bubbles, open: open.slice(Math.max(0, open.length - Math.max(1, max))) }
}

/** A window folded back into its bubble. */
export function dockReduce(dock: DmDock, id: string): DmDock {
  return dock.open.includes(id) ? { ...dock, open: dock.open.filter((one) => one !== id) } : dock
}

/** Close the panel while promoting its shortcut. Late events never revive a dismissed bubble. */
export function dockRecent(dock: DmDock, id: string): DmDock {
  return dock.open.includes(id) ? dockArrive(dockReduce(dock, id), id) : dock
}

/** Explicit dismissal or transfer to Messages also removes the shortcut. */
export function dockClose(dock: DmDock, id: string): DmDock {
  if (!dock.bubbles.includes(id) && !dock.open.includes(id)) return dock
  return { bubbles: dock.bubbles.filter((one) => one !== id), open: dock.open.filter((one) => one !== id) }
}

/** Fewer windows allowed (a computer's window narrowed to a phone): the newest stay open. */
export function dockFit(dock: DmDock, max: number): DmDock {
  return dock.open.length > max ? { ...dock, open: dock.open.slice(dock.open.length - Math.max(0, max)) } : dock
}
