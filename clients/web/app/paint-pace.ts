/**
 * How long what the servers say may wait to be drawn, when something was drawn just before. Under a tenth of a second,
 * a change still looks immediate; and a hundred people who come back with a server cost ten drawings, not a hundred.
 */
export const DRAW_EVERY = 100

export interface Pace {
  /** Something came from a server: drawn in a moment, with the rest of what comes, at most `DRAW_EVERY` after the last drawing. */
  soon(draw: () => void): void
  /** Everything is being drawn, whoever asked: nothing waits any more. To call as the drawing starts. */
  started(): void
  /** The drawing is over: the time before the next one counts from here. */
  ended(): void
}

export function pace(now: () => number = () => performance.now()): Pace {
  let drawn = -Infinity
  let waiting: ReturnType<typeof setTimeout> | undefined
  return {
    soon(draw) {
      // Never on the spot: after a slow drawing (an old phone, thousands of members) messages are already waiting in
      // line, and each would be drawn alone. A timer lets them through first. Not a frame: a hidden tab has none, and
      // still counts in its title what is unread.
      waiting ??= setTimeout(draw, Math.max(0, drawn + DRAW_EVERY - now()))
    },
    started() { clearTimeout(waiting); waiting = undefined },
    ended() { drawn = now() },
  }
}

/** The window's own (paint.ts). */
export const paced = pace()
