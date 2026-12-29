import { downloadDisposition, isAudioType, isImageType, isVideoType, type FileRef } from '../../shared/protocol'

/**
 * Serve a stored content-addressed file with full HTTP Range / 206 Partial Content support
 * (required for video/audio seeking and mandatory for iOS Safari / WKWebView `<video>` & `<audio>` playback).
 */
export function serveStoredFile(request: Request, filePath: string, found: Pick<FileRef, 'type' | 'name'>, options?: { allowInlineWav?: boolean }): Response {
  const file = Bun.file(filePath)
  const total = file.size
  const forceDownload = new URL(request.url).searchParams.get('download') === '1'
  const inlineMedia = isImageType(found.type) || isVideoType(found.type) || isAudioType(found.type) || (!!options?.allowInlineWav && found.type === 'audio/wav')
  const normalizedType = found.type.split(';')[0]!.trim().toLowerCase()
  const inlinePlayable = !forceDownload && (isVideoType(normalizedType) || isAudioType(normalizedType))
  const headers: Record<string, string> = {
    'Content-Type': found.type,
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    // Allow `media-src 'self'` on inline audio/video so direct browser opens can load the synthetic media document while keeping `sandbox`.
    'Content-Security-Policy': inlinePlayable ? "default-src 'none'; media-src 'self'; sandbox" : "default-src 'none'; sandbox",
    'Access-Control-Allow-Origin': '*',
    'Accept-Ranges': 'bytes',
  }
  if (forceDownload || !inlineMedia) {
    headers['Content-Disposition'] = downloadDisposition(found.name ?? '', found.type, 'attachment')
    headers['Access-Control-Expose-Headers'] = 'Content-Disposition, Content-Range, Accept-Ranges'
  } else if (isVideoType(found.type) || isAudioType(found.type)) {
    headers['Content-Disposition'] = downloadDisposition(found.name ?? '', found.type, 'inline')
    headers['Access-Control-Expose-Headers'] = 'Content-Disposition, Content-Range, Accept-Ranges'
  }

  const headOnly = request.method === 'HEAD'
  const range = request.headers.get('range')
  if (range && total > 0) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range.trim())
    if (!match || (!match[1] && !match[2])) {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${total}` } })
    }
    let start: number
    let end: number
    if (!match[1]) {
      const suffix = Number(match[2])
      if (!Number.isFinite(suffix) || suffix <= 0) {
        return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${total}` } })
      }
      start = Math.max(0, total - suffix)
      end = total - 1
    } else {
      start = Number(match[1])
      end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || start > end) {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${total}` } })
    }
    const len = end - start + 1
    headers['Content-Range'] = `bytes ${start}-${end}/${total}`
    headers['Content-Length'] = String(len)
    return new Response(headOnly ? null : file.slice(start, end + 1), { status: 206, headers })
  }

  headers['Content-Length'] = String(total)
  return new Response(headOnly ? null : file, { status: 200, headers })
}

const MAX_VIDEO_DIM = 20_000
const MAX_CONTAINER_NODES = 4096

function readMp4Dimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let visited = 0
  const walk = (start: number, end: number, target: 'moov' | 'trak' | 'tkhd'): { width: number; height: number } | null => {
    let pos = start
    while (pos + 8 <= end && visited < MAX_CONTAINER_NODES) {
      visited += 1
      const rawSize = view.getUint32(pos, false)
      const tag = String.fromCharCode(bytes[pos + 4]!, bytes[pos + 5]!, bytes[pos + 6]!, bytes[pos + 7]!)
      let header = 8
      let boxSize: number
      if (rawSize === 1) {
        if (pos + 16 > end) break
        const ext = Number(view.getBigUint64(pos + 8, false))
        if (!Number.isSafeInteger(ext)) break
        boxSize = ext
        header = 16
      } else if (rawSize === 0) {
        boxSize = end - pos
      } else {
        boxSize = rawSize
      }
      if (boxSize < header || pos + boxSize > end) break
      const bodyStart = pos + header
      const bodyEnd = pos + boxSize
      if (tag === target) {
        if (target === 'moov') {
          const found = walk(bodyStart, bodyEnd, 'trak')
          if (found) return found
        } else if (target === 'trak') {
          const found = walk(bodyStart, bodyEnd, 'tkhd')
          if (found) return found
        } else if (bodyEnd - bodyStart >= 84) {
          const version = bytes[bodyStart]!
          const isV1 = version === 1
          if (version === 0 || (isV1 && bodyEnd - bodyStart >= 96)) {
            const mOff = bodyStart + (isV1 ? 52 : 40)
            const wOff = bodyStart + (isV1 ? 88 : 76)
            let width = Math.round(view.getUint32(wOff, false) / 65_536)
            let height = Math.round(view.getUint32(wOff + 4, false) / 65_536)
            if (width > 0 && height > 0) {
              const a = view.getInt32(mOff, false)
              const b = view.getInt32(mOff + 4, false)
              const c = view.getInt32(mOff + 12, false)
              const d = view.getInt32(mOff + 16, false)
              if (a === 0 && d === 0 && b !== 0 && c !== 0) {
                const tmp = width
                width = height
                height = tmp
              }
              if (width <= MAX_VIDEO_DIM && height <= MAX_VIDEO_DIM) return { width, height }
            }
          }
        }
      }
      pos = bodyEnd
    }
    return null
  }
  return walk(0, bytes.length, 'moov')
}

function readEbmlVint(bytes: Uint8Array, pos: number, end: number, keepMarker: boolean, maxLen: number): { value: number | null; next: number } | null {
  if (pos >= end) return null
  const first = bytes[pos]!
  if (first === 0) return null
  let len = 1
  while (len <= maxLen && (first & (0x80 >> (len - 1))) === 0) len += 1
  if (len > maxLen || pos + len > end) return null
  const mask = (0x80 >> (len - 1)) - 1
  let val = keepMarker ? first : (first & mask)
  let allOnes = !keepMarker && (first & mask) === mask
  for (let i = 1; i < len; i += 1) {
    const b = bytes[pos + i]!
    val = val * 256 + b
    if (b !== 0xff) allOnes = false
  }
  if (!allOnes && !Number.isSafeInteger(val)) return null
  return { value: allOnes ? null : val, next: pos + len }
}

function readEbmlUint(bytes: Uint8Array, pos: number, len: number): number | null {
  if (len <= 0 || len > 6 || pos + len > bytes.length) return null
  let val = 0
  for (let i = 0; i < len; i += 1) val = val * 256 + bytes[pos + i]!
  return Number.isSafeInteger(val) ? val : null
}

function readWebmDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  let visited = 0
  const walk = (start: number, end: number, wantId: number): { width: number; height: number } | null => {
    let pos = start
    while (pos < end && visited < MAX_CONTAINER_NODES) {
      visited += 1
      const idTok = readEbmlVint(bytes, pos, end, true, 4)
      if (!idTok || idTok.value === null) break
      const szTok = readEbmlVint(bytes, idTok.next, end, false, 8)
      if (!szTok) break
      const bodyStart = szTok.next
      const bodyEnd = szTok.value === null ? end : Math.min(end, bodyStart + szTok.value)
      if (idTok.value === wantId) {
        if (wantId === 0x18538067) {
          const found = walk(bodyStart, bodyEnd, 0x1654ae6b)
          if (found) return found
        } else if (wantId === 0x1654ae6b) {
          const found = walk(bodyStart, bodyEnd, 0xae)
          if (found) return found
        } else if (wantId === 0xae) {
          const found = walk(bodyStart, bodyEnd, 0xe0)
          if (found) return found
        } else if (wantId === 0xe0) {
          let pixelW = 0
          let pixelH = 0
          let dispW = 0
          let dispH = 0
          let dispUnit = 0
          let vp = bodyStart
          while (vp < bodyEnd && visited < MAX_CONTAINER_NODES) {
            visited += 1
            const vid = readEbmlVint(bytes, vp, bodyEnd, true, 4)
            if (!vid || vid.value === null) break
            const vsz = readEbmlVint(bytes, vid.next, bodyEnd, false, 8)
            if (!vsz || vsz.value === null) break
            const vend = vsz.next + vsz.value
            if (vend > bodyEnd) break
            const n = readEbmlUint(bytes, vsz.next, vsz.value)
            if (n !== null) {
              if (vid.value === 0xb0) pixelW = n
              else if (vid.value === 0xba) pixelH = n
              else if (vid.value === 0x54b0) dispW = n
              else if (vid.value === 0x54ba) dispH = n
              else if (vid.value === 0x54b2) dispUnit = n
            }
            vp = vend
          }
          const width = dispUnit === 0 && dispW > 0 && dispH > 0 ? dispW : pixelW
          const height = dispUnit === 0 && dispW > 0 && dispH > 0 ? dispH : pixelH
          if (width > 0 && height > 0 && width <= MAX_VIDEO_DIM && height <= MAX_VIDEO_DIM) {
            return { width, height }
          }
        }
      }
      if (bodyEnd <= pos) break
      pos = bodyEnd
    }
    return null
  }
  return walk(0, bytes.length, 0x18538067)
}

/** Extract display width/height (accounting for MP4 rotation) from an uploaded MP4/MOV or WebM buffer without external tools. */
export function probeVideoDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } | null {
  const clean = mime.split(';')[0]!.trim().toLowerCase()
  if (clean === 'video/mp4' || clean === 'video/quicktime') return readMp4Dimensions(bytes)
  if (clean === 'video/webm') return readWebmDimensions(bytes)
  return null
}
