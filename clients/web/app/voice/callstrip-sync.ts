/** Pure structural signature and in-place speaking-ring sync for the DM call strip. */

export interface CallStripSeatState {
  id: string
  hasCam: boolean
  pinned: boolean
  muted: boolean
}

export interface CallStripKeyInput {
  conv: string
  people: readonly unknown[]
  mine: boolean
  callSince: number
  anyCam: boolean
  hideNonVideoTiles: boolean
  watching: readonly string[]
  camMirror: boolean
  facing: string
  seats: readonly CallStripSeatState[]
  lang: string
}

/**
 * Structural DOM key for `#callstrip`. Intentionally excludes fast-changing voice activity (`speaking`)
 * and ping so live speaking flickers never destroy and recreate interactive buttons (`.watch`, `.seat`)
 * mid-click.
 */
export function callStripRenderKey(input: CallStripKeyInput): string {
  return JSON.stringify([
    input.conv,
    input.people,
    input.mine,
    input.callSince,
    input.anyCam,
    input.hideNonVideoTiles,
    input.watching,
    input.camMirror,
    input.facing,
    input.mine ? input.seats.map((s) => [s.id, s.hasCam, s.pinned, s.muted]) : [],
    input.lang,
  ])
}

export interface SeatClassTarget {
  classList: { toggle(name: string, force?: boolean): boolean }
}

/** Updates `.talking` in place on existing call-strip seat elements without rebuilding the strip DOM. */
export function syncCallStripTalking(
  findSeat: (id: string) => SeatClassTarget | null,
  ids: readonly string[],
  mine: boolean,
  speaking: (id: string) => boolean,
): void {
  for (const id of ids) {
    findSeat(id)?.classList.toggle('talking', mine && speaking(id))
  }
}
