/** Pure touch-gesture helpers for mobile bottom sheets (`src/menu.ts`). */

export const SHEET_DRAG_MIN_Y = 14

/**
 * Decides when a downward touch movement inside `#menu.sheet` transitions from a normal button tap
 * (which may jitter a few pixels on Android/iOS) into an intentional sheet dismiss drag.
 */
export function shouldStartSheetDrag(dy: number, dx: number): boolean {
  return dy > SHEET_DRAG_MIN_Y && dy > Math.abs(dx)
}
