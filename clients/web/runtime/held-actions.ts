import type { ClientMessage } from '../../../shared/protocol'

/** A server update is over in seconds: shorter than this, a cut is not shown. */
export const SHORT_CUT = 8000
const HELD_FOR = 15_000
const MOST = 48
const WAITS = new Set<ClientMessage['t']>(['react', 'unsay', 'edit', 'read', 'readall'])

/**
 * What someone did while the server was away for a few seconds (an update): it goes once the server is back, as messages
 * do. Only what means the same a moment later, and not what was done longer ago (the same rule on the desktop, `net.rs`,
 * and on Android, `HeldActions.kt`).
 */
export function createHeldActions(now: () => number = Date.now): { keep(action: ClientMessage): boolean; take(): ClientMessage[]; clear(): void } {
  let held: { at: number; action: ClientMessage }[] = []
  return {
    /** True when it waits here. What was sealed does not: its keys may have changed meanwhile. */
    keep(action) {
      if (!WAITS.has(action.t) || ('e2ee' in action && action.e2ee)) return false
      held = [...held, { at: now(), action }].slice(-MOST)
      return true
    },
    take() {
      const due = held.filter((one) => now() - one.at < HELD_FOR).map((one) => one.action)
      held = []
      return due
    },
    clear() { held = [] },
  }
}
