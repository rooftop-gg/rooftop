/** Geometry check for clicking the black letterbox/pillarbox margins of an `object-fit: contain` video. */

export interface BoxRect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * Returns true when `(clientX, clientY)` falls outside the rendered picture of an `object-fit: contain`
 * video element (i.e. inside its black pillarbox or letterbox bars). Returns false when video dimensions
 * are unknown so an unloaded stream never exits fullscreen on click.
 */
export function isClickInVideoLetterbox(
  rect: BoxRect,
  videoWidth: number,
  videoHeight: number,
  clientX: number,
  clientY: number,
): boolean {
  if (rect.width <= 0 || rect.height <= 0 || videoWidth <= 0 || videoHeight <= 0) return false
  const videoRatio = videoWidth / videoHeight
  const boxRatio = rect.width / rect.height
  let drawnLeft = rect.left
  let drawnRight = rect.left + rect.width
  let drawnTop = rect.top
  let drawnBottom = rect.top + rect.height
  if (boxRatio > videoRatio) {
    const drawnW = rect.height * videoRatio
    const padX = (rect.width - drawnW) / 2
    drawnLeft += padX
    drawnRight -= padX
  } else if (boxRatio < videoRatio) {
    const drawnH = rect.width / videoRatio
    const padY = (rect.height - drawnH) / 2
    drawnTop += padY
    drawnBottom -= padY
  }
  return clientX < drawnLeft || clientX > drawnRight || clientY < drawnTop || clientY > drawnBottom
}
