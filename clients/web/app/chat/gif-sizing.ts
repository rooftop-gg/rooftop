/** Pure GIF display sizing shared by chat messages so aspect ratio is never distorted. */
export const GIF_MAX_WIDTH = 320
export const GIF_MAX_HEIGHT = 260

/** Computes the exact display width inside `GIF_MAX_WIDTH x GIF_MAX_HEIGHT` without upscaling. */
export function fitGifDisplayWidth(width: number, height: number): number | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  return Math.max(32, Math.round(Math.min(width, GIF_MAX_WIDTH, (GIF_MAX_HEIGHT * width) / height)))
}
