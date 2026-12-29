/** What a gesture or a key does in the viewer, decided apart from the page. `zoom` is 1 at rest, the file fitted to the window. */

export const ZOOM_MOST = 8
/** What a double click or a double tap goes to. */
export const ZOOM_TAP = 2.5
/** One press of + or -. */
export const ZOOM_STEP = 1.25
/** A drag closes past this many pixels, or this fast (pixels per millisecond). */
const CLOSE_FAR = 120, CLOSE_FAST = 0.8
/** A swipe turns to the next one past this part of the width, or this fast. */
const TURN_PART = 0.25, TURN_FAST = 0.5
/** Too short to be anything but a hand that shakes. */
const FLICK_LEAST = 24

export interface Size { width: number; height: number }
export interface Place { scale: number; x: number; y: number }
export type ViewerKind = 'image' | 'video' | 'pdf' | 'text'

export const zoomedIn = (zoom: number): boolean => zoom > 1.001

/** Smaller than the window: in its middle. Larger: its edges never come inside the window. */
export function held(place: Place, natural: Size, room: Size): Place {
  const along = (at: number, file: number, window: number): number =>
    file <= window ? (window - file) / 2 : Math.min(0, Math.max(window - file, at))
  return { scale: place.scale, x: along(place.x, natural.width * place.scale, room.width), y: along(place.y, natural.height * place.scale, room.height) }
}

/** The same place at another scale, the point (px, py) staying under the pointer. */
export function around(place: Place, scale: number, px: number, py: number): Place {
  return { scale, x: px - ((px - place.x) * scale) / place.scale, y: py - ((py - place.y) * scale) / place.scale }
}

/** A drag keeps the direction it starts in. */
export function axisOf(dx: number, dy: number): 'x' | 'y' | null {
  if (Math.hypot(dx, dy) < 8) return null
  return Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
}

/** A drag up or down lets the file go, only when it is not zoomed: zoomed, it moves inside the picture. */
export function closes(dy: number, speed: number, zoom: number): boolean {
  if (zoomedIn(zoom)) return false
  return Math.abs(dy) > CLOSE_FAR || (Math.abs(dy) > FLICK_LEAST && Math.abs(speed) > CLOSE_FAST && Math.sign(speed) === Math.sign(dy))
}

/** How much of the dark is left behind a file being dragged away. */
export const shade = (dy: number): number => 1 - Math.min(Math.abs(dy) / 400, 0.8)

/** 1: the next one, -1: the one before, 0: it stays. */
export function turns(dx: number, speed: number, width: number, zoom: number, at: number, count: number): -1 | 0 | 1 {
  if (zoomedIn(zoom) || !dx) return 0
  const far = Math.abs(dx) > width * TURN_PART
  const fast = Math.abs(dx) > FLICK_LEAST && Math.abs(speed) > TURN_FAST && Math.sign(speed) === Math.sign(dx)
  const way = dx < 0 ? 1 : -1
  return (far || fast) && at + way >= 0 && at + way < count ? way : 0
}

/** How far the file goes with the finger: past the first and the last it resists. */
export const pulled = (dx: number, at: number, count: number): number =>
  (dx > 0 && at === 0) || (dx < 0 && at === count - 1) ? dx * 0.3 : dx

/** A mouse wheel zooms, notch by notch. Two fingers on a trackpad send small steps: they move a zoomed picture. */
export const isNotch = (wheel: { deltaMode: number; deltaX: number; deltaY: number }): boolean =>
  wheel.deltaMode !== 0 || (wheel.deltaX === 0 && Math.abs(wheel.deltaY) >= 50)

export type ViewerAct = 'close' | 'before' | 'after' | 'in' | 'out' | 'fit' | 'play' | 'back' | 'forward' | 'left' | 'right' | 'up' | 'down'
export interface Press { key: string; code?: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }
/** What a key does on what is shown; null leaves it to the browser. */
export function keyAct(press: Press, shown: { kind: ViewerKind; zoom: number; count: number }): ViewerAct | null {
  if (press.ctrlKey || press.metaKey || press.altKey) return null
  const { key, code } = press
  if (key === 'Escape') return 'close'
  if (shown.kind === 'image') {
    if (key === '+' || key === '=') return 'in'
    if (key === '-' || key === '_') return 'out'
    if (key === '0' || code === 'Digit0' || code === 'Numpad0') return 'fit'
    const pan = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const)[key as 'ArrowLeft']
    if (pan && zoomedIn(shown.zoom)) return pan
  }
  if (shown.kind === 'video' && (key === ' ' || code === 'Space')) return 'play'
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    if (shown.count > 1) return key === 'ArrowLeft' ? 'before' : 'after'
    if (shown.kind === 'video') return key === 'ArrowLeft' ? 'back' : 'forward'
  }
  return null
}

/** The pictures and videos of a message one after the other, from the one pressed; one still hidden is left out. */
export function albumOf<T extends { hidden: boolean }>(all: readonly T[], opened: T): { files: T[]; at: number } {
  const files = all.filter((one) => one === opened || !one.hidden)
  const at = files.indexOf(opened)
  return at < 0 ? { files: [opened], at: 0 } : { files, at }
}
