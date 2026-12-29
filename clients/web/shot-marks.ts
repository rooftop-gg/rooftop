/**
 * What is drawn on a feedback's screenshot: circled in red, or hidden under a black box. Kept beside the picture, in
 * shares of its width and height, until it is sent: then the marks are part of its pixels and the original stays here.
 */
export type MarkTool = 'circle' | 'hide'
export interface Point { x: number; y: number }
export interface Mark { tool: MarkTool; points: Point[] }

export const CIRCLE_RED = '#FF3B30'
const clamp = (n: number): number => Math.min(1, Math.max(0, n))

export const beginMark = (tool: MarkTool, at: Point): Mark => ({ tool, points: [{ x: clamp(at.x), y: clamp(at.y) }] })
/** A red line follows the finger; a box goes from where it began to where it is. */
export function extendMark(mark: Mark, to: Point): void {
  const point = { x: clamp(to.x), y: clamp(to.y) }
  if (mark.tool === 'hide') mark.points = [mark.points[0]!, point]
  else mark.points.push(point)
}
export function boxOf(mark: Mark): { x: number; y: number; w: number; h: number } {
  const a = mark.points[0]!
  const b = mark.points.at(-1)!
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}
/** A press without a move is no mark. */
export function worthKeeping(mark: Mark): boolean {
  if (mark.points.length < 2) return false
  if (mark.tool === 'hide') { const box = boxOf(mark); return box.w > 0.004 && box.h > 0.004 }
  return mark.points.some((one) => Math.abs(one.x - mark.points[0]!.x) + Math.abs(one.y - mark.points[0]!.y) > 0.008)
}

type Pen = Pick<CanvasRenderingContext2D, 'fillRect' | 'beginPath' | 'moveTo' | 'lineTo' | 'stroke'> & { fillStyle: unknown; strokeStyle: unknown; lineWidth: number; lineCap: string; lineJoin: string }
export function drawMarks(pen: Pen, width: number, height: number, marks: readonly Mark[]): void {
  // The lines first: a box hides what is under it, a line included.
  pen.strokeStyle = CIRCLE_RED
  pen.lineWidth = Math.max(3, Math.min(width, height) * 0.008)
  pen.lineCap = 'round'
  pen.lineJoin = 'round'
  for (const mark of marks) {
    if (mark.tool !== 'circle') continue
    pen.beginPath()
    mark.points.forEach((one, i) => { if (i) pen.lineTo(one.x * width, one.y * height); else pen.moveTo(one.x * width, one.y * height) })
    pen.stroke()
  }
  pen.fillStyle = '#000'
  for (const mark of marks) {
    if (mark.tool !== 'hide') continue
    const box = boxOf(mark)
    // Whole pixels, outwards: no edge lets what is under it show through.
    const x = Math.floor(box.x * width), y = Math.floor(box.y * height)
    pen.fillRect(x, y, Math.ceil((box.x + box.w) * width) - x, Math.ceil((box.y + box.h) * height) - y)
  }
}

/** The picture with its marks in it. It throws rather than give back a picture whose hidden parts would show. */
export async function burnMarks(data: string, marks: readonly Mark[]): Promise<string> {
  if (!marks.length) return data
  const image = new Image()
  image.src = data
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  const pen = canvas.getContext('2d')
  if (!pen || !canvas.width || !canvas.height) throw new Error('no canvas for the marks')
  pen.drawImage(image, 0, 0)
  drawMarks(pen, canvas.width, canvas.height, marks)
  const out = canvas.toDataURL('image/jpeg', 0.85)
  if (!out.startsWith('data:image/jpeg')) throw new Error('the marked picture could not be made')
  return out
}
