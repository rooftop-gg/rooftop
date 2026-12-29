/**
 * Whether one is at the computer. The computer's apps say
 * « active » (with when they last saw a hand on the keyboard or mouse), « locked » (with since when), or « unknown » when
 * they cannot tell (Linux under Wayland, a browser page out of sight): then the phone rings, as it would without them.
 */
export const DESK_STATES = ['active', 'locked', 'unknown'] as const
export type DeskState = (typeof DESK_STATES)[number]
export const isDeskState = (raw: unknown): raw is DeskState => (DESK_STATES as readonly unknown[]).includes(raw)

/** The phone rings 1 min after the computer is locked, or 10 min after the last hand on it. */
export const DESK_HOLD = { locked: 60_000, idle: 10 * 60_000 }

/** Until when a computer in this state keeps the phone quiet (0: it does not). */
export const deskHoldsUntil = (state: DeskState, since: number, hold: { locked: number; idle: number } = DESK_HOLD): number =>
  state === 'active' ? since + hold.idle : state === 'locked' ? since + hold.locked : 0

/**
 * What a browser page can say: it sees only its own page. In sight and in focus, it is « active » since its last input;
 * elsewhere it does not know where one is.
 */
export function pageDesk(visible: boolean, focused: boolean, idleMs: number): { state: DeskState; ago: number } {
  return visible && focused ? { state: 'active', ago: Math.max(0, Math.round(idleMs)) } : { state: 'unknown', ago: 0 }
}

/**
 * Whether to tell the server again: a new state, or (« active ») a hand seen again more than 30 s after the one it knows,
 * so it never lags a minute behind and the line stays quiet the rest of the time.
 */
export function deskNews(last: { state: DeskState; since: number } | null, next: { state: DeskState; since: number }): boolean {
  if (!last || last.state !== next.state) return true
  return next.state === 'active' && next.since - last.since > 30_000
}
