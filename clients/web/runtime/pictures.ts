import { stripImageMetadata } from '../../../shared/image-meta'

/**
 * Pictures on their way to the server: measured, metadata-stripped, and smartly compressed when
 * oversized (> 2560 px) or heavy (> 600 KB). Animated GIF/WebP/APNG are never rasterized,
 * transparency is preserved (WebP/PNG instead of opaque JPEG), and unresized uploads never bloat.
 */
export interface Picture { blob: Blob; width: number; height: number; url: string }

export const LONGEST = 2560
const MAX_EXTREME_PIXELS = LONGEST * LONGEST
const MAX_EXTREME_EDGE = 8192
export const HEAVY = 600_000

/**
 * Aspect-safe target dimensions matching Desktop/iOS/Android:
 * - Standard aspect ratios (<= 3:1) cap longest side at 2560 px.
 * - Ultra-tall/wide scrolling screenshots (> 3:1) bound total pixels to 2560*2560 and max edge to 8192 px.
 */
export function computeSmartTargetDims(width: number, height: number): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width, height }
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  if (long <= LONGEST) return { width, height }
  const ratio = long / short
  const scale = ratio > 3
    ? Math.min(Math.sqrt(MAX_EXTREME_PIXELS / (width * height)), MAX_EXTREME_EDGE / long, 1)
    : LONGEST / long
  if (scale >= 0.999) return { width, height }
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/** Update filename extension when smart compression changes the image MIME type (e.g. PNG -> JPEG/WebP). */
export function replaceFileExtensionForMime(name: string, mime: string): string {
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : mime === 'image/gif' ? 'gif' : ''
  if (!ext) return name
  const clean = name.trim() || `image.${ext}`
  const dot = clean.lastIndexOf('.')
  if (dot > 0) {
    const cur = clean.slice(dot + 1).toLowerCase()
    if (cur === ext || (ext === 'jpg' && cur === 'jpeg')) return clean
    return `${clean.slice(0, dot)}.${ext}`
  }
  return `${clean}.${ext}`
}

/** True when bytes start with a GIF87a/GIF89a magic header (even if MIME type was mislabelled). */
export function isGifBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
}

/** True when a WebP file contains multi-frame animation (`VP8X` animation bit `0x02` or `ANIM`/`ANMF`). */
export function isAnimatedWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false
  if (bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46) return false
  if (bytes[8] !== 0x57 || bytes[9] !== 0x45 || bytes[10] !== 0x42 || bytes[11] !== 0x50) return false
  let pos = 12
  while (pos + 8 <= bytes.length) {
    const c0 = bytes[pos]!, c1 = bytes[pos + 1]!, c2 = bytes[pos + 2]!, c3 = bytes[pos + 3]!
    const size = (bytes[pos + 4]! | (bytes[pos + 5]! << 8) | (bytes[pos + 6]! << 16) | (bytes[pos + 7]! << 24)) >>> 0
    const end = pos + 8 + size + (size & 1)
    if (end > bytes.length) break
    // ANIM or ANMF
    if (c0 === 0x41 && c1 === 0x4E && ((c2 === 0x49 && c3 === 0x4D) || (c2 === 0x4D && c3 === 0x46))) return true
    // VP8X animation bit 0x02
    if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58 && size >= 1 && (bytes[pos + 8]! & 0x02) !== 0) return true
    pos = end
  }
  return false
}

/** True when a PNG file is an APNG (`acTL` chunk before `IDAT`). */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false
  if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4E || bytes[3] !== 0x47) return false
  let pos = 8
  while (pos + 12 <= bytes.length) {
    const len = ((bytes[pos]! << 24) | (bytes[pos + 1]! << 16) | (bytes[pos + 2]! << 8) | bytes[pos + 3]!) >>> 0
    const end = pos + 12 + len
    if (end > bytes.length) break
    const c0 = bytes[pos + 4]!, c1 = bytes[pos + 5]!, c2 = bytes[pos + 6]!, c3 = bytes[pos + 7]!
    if (c0 === 0x61 && c1 === 0x63 && c2 === 0x54 && c3 === 0x4C) return true
    if ((c0 === 0x49 && c1 === 0x44 && c2 === 0x41 && c3 === 0x54) || (c0 === 0x49 && c1 === 0x45 && c2 === 0x4E && c3 === 0x44)) break
    pos = end
  }
  return false
}

const canvasToBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality))

const canvasHasMeaningfulAlpha = (pen: CanvasRenderingContext2D, width: number, height: number): boolean => {
  try {
    const data = pen.getImageData(0, 0, width, height).data
    for (let i = 3; i < data.length; i += 4) {
      if (data[i]! < 250) return true
    }
    return false
  } catch {
    // Fail-safe: if pixel readback fails, assume alpha may be present so transparency is never flattened to black.
    return true
  }
}

const drawn = async (
  source: ImageBitmap | HTMLImageElement,
  width: number,
  height: number,
  options?: { crop?: { x: number; y: number; side: number }; checkAlpha?: boolean },
): Promise<Blob> => {
  const canvas = Object.assign(document.createElement('canvas'), { width, height })
  const pen = canvas.getContext('2d')
  if (!pen) throw new Error('could not prepare the picture')
  if (options?.crop) pen.drawImage(source, options.crop.x, options.crop.y, options.crop.side, options.crop.side, 0, 0, width, height)
  else pen.drawImage(source, 0, 0, width, height)
  if (options?.checkAlpha && canvasHasMeaningfulAlpha(pen, width, height)) {
    const webp = await canvasToBlob(canvas, 'image/webp', 0.85)
    if (webp && webp.type === 'image/webp') return webp
    const png = await canvasToBlob(canvas, 'image/png')
    if (png) return png
  }
  const jpeg = await canvasToBlob(canvas, 'image/jpeg', 0.85)
  if (!jpeg) throw new Error('could not prepare the picture')
  return jpeg
}

const loadImageFallback = (file: Blob): Promise<HTMLImageElement> => new Promise((resolve, reject) => {
  const reader = new FileReader()
  reader.onerror = () => reject(reader.error ?? new Error('could not read the picture'))
  reader.onload = () => {
    const src = reader.result
    if (typeof src !== 'string') {
      reject(new Error('could not read the picture'))
      return
    }
    const img = new Image()
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img)
      else reject(new Error('could not decode the picture'))
    }
    img.onerror = () => reject(new Error('could not decode the picture'))
    img.src = src
  }
  reader.readAsDataURL(file)
})

async function decodeImage(file: Blob): Promise<{ source: ImageBitmap | HTMLImageElement; width: number; height: number; close: () => void }> {
  let bitmapErr: unknown
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      if (bitmap.width > 0 && bitmap.height > 0) {
        return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() }
      }
      bitmap.close()
      bitmapErr = new Error('empty image bitmap')
    } catch (err) {
      bitmapErr = err
    }
  }
  try {
    const img = await loadImageFallback(file)
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} }
  } catch (fallbackErr) {
    const fallbackMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
    const bitmapMsg = bitmapErr instanceof Error ? bitmapErr.message : bitmapErr ? String(bitmapErr) : 'createImageBitmap unavailable'
    throw new Error(`could not decode the picture (${fallbackMsg}; ${bitmapMsg})`)
  }
}

/** True when a JPEG carries an EXIF Orientation tag != 1 (2..8), meaning raw EXIF stripping would rotate pixels sideways. */
function jpegHasRotatedExif(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return false
  let i = 2
  while (i + 4 <= bytes.length && bytes[i] === 0xFF) {
    const marker = bytes[i + 1]!
    if (marker === 0xDA || marker === 0xD9) break
    const segLen = (bytes[i + 2]! << 8) | bytes[i + 3]!
    if (segLen < 2 || i + 2 + segLen > bytes.length) break
    if (marker === 0xE1 && segLen >= 16
      && bytes[i + 4] === 0x45 && bytes[i + 5] === 0x78 && bytes[i + 6] === 0x69
      && bytes[i + 7] === 0x66 && bytes[i + 8] === 0x00 && bytes[i + 9] === 0x00) {
      const base = i + 10
      const end = i + 2 + segLen
      const le = bytes[base] === 0x49 && bytes[base + 1] === 0x49
      const be = bytes[base] === 0x4D && bytes[base + 1] === 0x4D
      if (le || be) {
        const u16 = (o: number): number => le ? (bytes[o]! | (bytes[o + 1]! << 8)) : ((bytes[o]! << 8) | bytes[o + 1]!)
        const u32 = (o: number): number => le
          ? ((bytes[o]! | (bytes[o + 1]! << 8) | (bytes[o + 2]! << 16) | (bytes[o + 3]! << 24)) >>> 0)
          : (((bytes[o]! << 24) | (bytes[o + 1]! << 16) | (bytes[o + 2]! << 8) | bytes[o + 3]!) >>> 0)
        if (base + 8 <= end) {
          const ifd = base + u32(base + 4)
          if (ifd + 2 <= end) {
            const count = Math.min(64, u16(ifd))
            for (let idx = 0; idx < count; idx += 1) {
              const entry = ifd + 2 + idx * 12
              if (entry + 12 > end) break
              if (u16(entry) === 0x0112) {
                const orient = u16(entry + 8)
                return orient >= 2 && orient <= 8
              }
            }
          }
        }
      }
    }
    i += 2 + segLen
  }
  return false
}

/** A picture for a message: as it is when it is reasonable or HD/Original was chosen, smartly compressed otherwise. */
export async function prepare(file: Blob, opts?: { hd?: boolean }): Promise<Picture> {
  // An iPhone photo (HEIC) outside Safari: refused for good, and never sent as it is, which would give its place away.
  const bitmap = await createImageBitmap(file).catch((error: unknown) => { throw Object.assign(new Error('could not decode the picture', { cause: error }), { status: 415 }) })
  const { width, height } = bitmap
  const raw = new Uint8Array(await file.arrayBuffer())
  if (file.type === 'image/gif' || isGifBytes(raw)) {
    bitmap.close()
    const gifBlob = file.type === 'image/gif' ? file : new Blob([raw.buffer as ArrayBuffer], { type: 'image/gif' })
    return { blob: gifBlob, width, height, url: URL.createObjectURL(gifBlob) }
  }
  const rotatedJpeg = (file.type === 'image/jpeg' || file.type === 'image/jpg') && jpegHasRotatedExif(raw)
  const clean = stripImageMetadata(raw, file.type || undefined)
  const cleanBlob = clean === raw ? file : new Blob([clean.buffer as ArrayBuffer], { type: file.type || 'application/octet-stream' })
  const animated = isAnimatedWebp(raw) || isAnimatedPng(raw)
  const webSafeOriginal = file.type === 'image/png' || file.type === 'image/jpeg' || file.type === 'image/webp'
  if (opts?.hd && webSafeOriginal && cleanBlob.size <= 100 * 1024 * 1024) {
    if (rotatedJpeg) {
      // Bake EXIF orientation into upright full-resolution pixels at q95 with zero metadata.
      try {
        const upright = await drawn(bitmap, width, height, { checkAlpha: false })
        return { blob: upright, width, height, url: URL.createObjectURL(upright) }
      } finally {
        bitmap.close()
      }
    }
    bitmap.close()
    return { blob: cleanBlob, width, height, url: URL.createObjectURL(cleanBlob) }
  }
  const target = computeSmartTargetDims(width, height)
  const needsResize = target.width !== width || target.height !== height
  if (animated || (cleanBlob.size <= HEAVY && !needsResize)) {
    bitmap.close()
    return { blob: cleanBlob, width, height, url: URL.createObjectURL(cleanBlob) }
  }
  const outW = target.width
  const outH = target.height
  const mayHaveAlpha = file.type !== 'image/jpeg' && file.type !== 'image/jpg'
  let smaller: Blob
  try {
    smaller = await drawn(bitmap, outW, outH, { checkAlpha: mayHaveAlpha })
  } finally {
    bitmap.close()
  }
  if (!needsResize && smaller.size >= cleanBlob.size) {
    return { blob: cleanBlob, width, height, url: URL.createObjectURL(cleanBlob) }
  }
  return { blob: smaller, width: outW, height: outH, url: URL.createObjectURL(smaller) }
}

/** How large a photo or a server's picture is kept: seen large, it stays sharp (it was 256 px until 191). */
export const SQUARE = 512

/** A photo of someone, or a server's picture, SQUARE px: the square framed in it, else the middle one. */
export async function square(file: Blob, framed?: { x: number; y: number; side: number }): Promise<Picture> {
  const { source, width, height, close } = await decodeImage(file)
  try {
    const side = Math.min(width, height)
    const blob = await drawn(source, SQUARE, SQUARE, { crop: framed ?? { x: (width - side) / 2, y: (height - side) / 2, side } })
    return { blob, width: SQUARE, height: SQUARE, url: URL.createObjectURL(blob) }
  } finally {
    close()
  }
}

/** Render once so both previews and the upload use exactly the same pixels. */
export async function roomBanner(file: Blob): Promise<Blob> {
  const { source, width, height, close } = await decodeImage(file)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 200
    const context = canvas.getContext('2d')
    if (!context) throw new Error('canvas unavailable')
    const w = Math.min(width, height * 8)
    const h = Math.min(height, width / 8)
    context.drawImage(source, (width - w) / 2, (height - h) / 2, w, h, 0, 0, 1600, 200)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('banner encoding failed')), 'image/png')
    })
  } finally {
    close()
  }
}

/** Every file in what was pasted or dropped (images, PDFs, documents). */
export const filesIn = (data: DataTransfer | null): File[] => [...(data?.files ?? [])]
