/**
 * Lossless binary image metadata stripper (JPEG EXIF/GPS/XMP/IPTC/COM, PNG eXIf/tEXt/iTXt/zTXt/tIME, WebP EXIF/XMP).
 *
 * Preserves pixel data, ICC color profiles, animations (APNG / animated WebP / GIF), and non-default JPEG EXIF
 * orientation (re-emitted as a minimal 36-byte orientation-only APP1 with zero camera/GPS/timestamp fields).
 */

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const SAFE_PNG_ANCILLARY = new Set([
  'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'pHYs', 'bKGD', 'sBIT', 'hIST',
  'acTL', 'fcTL', 'fdAT',
])

function asciiAt(bytes: Uint8Array, offset: number, len: number): string {
  let out = ''
  for (let i = 0; i < len; i += 1) out += String.fromCharCode(bytes[offset + i]!)
  return out
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  let total = 0
  for (const c of chunks) total += c.byteLength
  const out = new Uint8Array(total)
  let pos = 0
  for (const c of chunks) {
    out.set(c, pos)
    pos += c.byteLength
  }
  return out
}

/** Extract EXIF IFD0 Orientation (1..8) from a JPEG APP1 payload (after the 2-byte length). */
function readExifOrientation(payload: Uint8Array): number | null {
  if (payload.byteLength < 14) return null
  if (asciiAt(payload, 0, 6) !== 'Exif\0\0') return null
  const tiff = 6
  const endian = asciiAt(payload, tiff, 2)
  if (endian !== 'II' && endian !== 'MM') return null
  const little = endian === 'II'
  const view = new DataView(payload.buffer, payload.byteOffset + tiff, payload.byteLength - tiff)
  if (view.byteLength < 8) return null
  if (view.getUint16(2, little) !== 0x002a) return null
  const ifd0 = view.getUint32(4, little)
  if (ifd0 < 8 || ifd0 + 2 > view.byteLength) return null
  const count = view.getUint16(ifd0, little)
  for (let i = 0; i < count; i += 1) {
    const entry = ifd0 + 2 + i * 12
    if (entry + 12 > view.byteLength) break
    const tag = view.getUint16(entry, little)
    if (tag === 0x0112) {
      const type = view.getUint16(entry + 2, little)
      const num = view.getUint32(entry + 4, little)
      if (type === 3 && num >= 1) {
        const val = view.getUint16(entry + 8, little)
        return val >= 1 && val <= 8 ? val : null
      }
      return null
    }
  }
  return null
}

/** Build a minimal EXIF APP1 segment holding ONLY the Orientation tag (zero GPS, device, date, or thumbnail). */
function buildOrientationApp1(orientation: number): Uint8Array {
  // 2 (FF E1) + 2 (len=34) + 6 ("Exif\0\0") + 8 (TIFF header) + 2 (1 entry) + 12 (Orientation tag) + 4 (next IFD=0) = 36 bytes
  const buf = new Uint8Array(36)
  buf[0] = 0xff
  buf[1] = 0xe1
  buf[2] = 0x00
  buf[3] = 0x22 // 34
  buf[4] = 0x45 // E
  buf[5] = 0x78 // x
  buf[6] = 0x69 // i
  buf[7] = 0x66 // f
  buf[8] = 0x00
  buf[9] = 0x00
  // Big-endian TIFF header
  buf[10] = 0x4d // M
  buf[11] = 0x4d // M
  buf[12] = 0x00
  buf[13] = 0x2a
  buf[14] = 0x00
  buf[15] = 0x00
  buf[16] = 0x00
  buf[17] = 0x08 // IFD0 offset = 8
  // IFD0: 1 entry
  buf[18] = 0x00
  buf[19] = 0x01
  // Tag 0x0112 (Orientation), type 3 (SHORT), count 1, value = orientation (big-endian in first 2 bytes)
  buf[20] = 0x01
  buf[21] = 0x12
  buf[22] = 0x00
  buf[23] = 0x03
  buf[24] = 0x00
  buf[25] = 0x00
  buf[26] = 0x00
  buf[27] = 0x01
  buf[28] = 0x00
  buf[29] = orientation & 0xff
  buf[30] = 0x00
  buf[31] = 0x00
  // Next IFD = 0
  buf[32] = 0x00
  buf[33] = 0x00
  buf[34] = 0x00
  buf[35] = 0x00
  return buf
}

/**
 * Where the pixels that start at `from` end: at the next marker that is not part of them. A zero after FF, and the
 * restart marks, belong to the pixels; so does a marker no JPEG uses, which only a damaged photo holds.
 */
function endOfPixels(bytes: Uint8Array, from: number): number {
  let at = bytes.indexOf(0xff, from)
  while (at !== -1) {
    let next = at + 1
    while (bytes[next] === 0xff) next += 1
    const marker = bytes[next] ?? 0
    if (marker === 0xfe || (marker >= 0xc0 && marker < 0xf0 && !(marker >= 0xd0 && marker <= 0xd7))) return at
    at = bytes.indexOf(0xff, next + 1)
  }
  return bytes.byteLength
}

/**
 * Walks the whole file as a decoder does: bytes lost between two blocks are passed over, blocks after the pixels are
 * read like those before, and the photo stops at its end. What some phones write behind it (a second picture, a video)
 * says its own place and date, and nobody sees it.
 */
function stripJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes
  const kept: Uint8Array[] = [bytes.subarray(0, 2)]
  let orientation: number | null = null
  let strippedAny = false
  let sawPixels = false
  let pos = 2

  while (pos < bytes.byteLength) {
    const start = bytes.indexOf(0xff, pos)
    if (start !== pos) strippedAny = true
    if (start === -1) break
    pos = start
    while (bytes[pos] === 0xff) pos += 1
    if (pos >= bytes.byteLength) break
    const marker = bytes[pos]!
    pos += 1
    if (marker === 0x00) {
      // Lost bytes too: outside the pixels, FF 00 starts nothing.
      strippedAny = true
      continue
    }

    // The end, or the beginning of another picture when the end of this one is missing.
    if (marker === 0xd9 || (marker === 0xd8 && sawPixels)) {
      kept.push(new Uint8Array([0xff, 0xd9]))
      if (marker === 0xd8 || pos < bytes.byteLength) strippedAny = true
      break
    }

    // Standalone markers without length (RST0..RST7, SOI, TEM)
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      kept.push(new Uint8Array([0xff, marker]))
      continue
    }

    const segLen = pos + 2 <= bytes.byteLength ? (bytes[pos]! << 8) | bytes[pos + 1]! : 0
    const whole = segLen >= 2 && pos + segLen <= bytes.byteLength

    // Start of Scan: its header, then the pixels, verbatim.
    if (marker === 0xda) {
      const end = endOfPixels(bytes, whole ? pos + segLen : pos)
      kept.push(bytes.subarray(pos - 2, end))
      sawPixels = true
      pos = end
      continue
    }

    if (!whole) {
      // Cut short before its pixels, it is no picture. After them, the rest of this block shows nothing.
      if (!sawPixels) return bytes
      strippedAny = true
      break
    }
    const payload = bytes.subarray(pos + 2, pos + segLen)
    const fullSeg = bytes.subarray(pos - 2, pos + segLen)
    pos += segLen

    if (marker === 0xe1) {
      // APP1: EXIF or XMP — always strip; preserve only non-default orientation tag.
      if (orientation === null && !sawPixels) orientation = readExifOrientation(payload)
      strippedAny = true
      continue
    }
    if (marker === 0xe2) {
      // APP2: keep ICC_PROFILE color profiles, drop everything else (MPF, FlashPix, etc.).
      if (payload.byteLength >= 12 && asciiAt(payload, 0, 12) === 'ICC_PROFILE\0') {
        kept.push(fullSeg)
      } else {
        strippedAny = true
      }
      continue
    }
    if (marker === 0xe0 || marker === 0xee) {
      // APP0 (JFIF) and APP14 (Adobe color transform): keep.
      kept.push(fullSeg)
      continue
    }
    if ((marker >= 0xe3 && marker <= 0xef) || marker === 0xfe) {
      // APP3..APP13 (IPTC/Photoshop), APP15, COM comments: strip.
      strippedAny = true
      continue
    }
    kept.push(fullSeg)
  }

  if (!strippedAny || !sawPixels) return bytes
  if (orientation && orientation >= 2 && orientation <= 8) kept.splice(1, 0, buildOrientationApp1(orientation))
  return concatChunks(kept)
}

function stripPng(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 8) return bytes
  for (let i = 0; i < 8; i += 1) if (bytes[i] !== PNG_SIG[i]) return bytes
  if (bytes.byteLength < 16 || asciiAt(bytes, 12, 4) !== 'IHDR') return bytes
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kept: Uint8Array[] = [bytes.subarray(0, 8)]
  let pos = 8
  let strippedAny = false

  while (pos + 12 <= bytes.byteLength) {
    const len = view.getUint32(pos, false)
    // Cut short, its last chunk is what is left of it.
    const total = Math.min(12 + len, bytes.byteLength - pos)
    const type = asciiAt(bytes, pos + 4, 4)
    const isCritical = (bytes[pos + 4]! & 0x20) === 0
    if (isCritical || SAFE_PNG_ANCILLARY.has(type)) {
      kept.push(bytes.subarray(pos, pos + total))
    } else {
      strippedAny = true
    }
    pos += total
    if (type === 'IEND') break
  }

  // What follows the end is no part of the picture.
  if (pos < bytes.byteLength) strippedAny = true
  return strippedAny ? concatChunks(kept) : bytes
}

function stripWebp(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 12) return bytes
  if (asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WEBP') return bytes
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kept: Uint8Array[] = []
  let pos = 12
  // The file says where it ends: what follows is no part of the picture.
  const said = 8 + view.getUint32(4, true)
  const end = said >= 20 ? Math.min(bytes.byteLength, said) : bytes.byteLength
  let strippedAny = end < bytes.byteLength

  while (pos + 8 <= end) {
    const fourCC = asciiAt(bytes, pos, 4)
    const size = view.getUint32(pos + 4, true)
    // Cut short, its last chunk is what is left of it.
    const padded = Math.min(size + (size & 1), end - pos - 8)
    if (fourCC === 'EXIF' || fourCC === 'XMP ') {
      strippedAny = true
    } else if (fourCC === 'VP8X' && size >= 10) {
      const copy = bytes.slice(pos, pos + 8 + padded)
      // Clear XMP (bit 2 = 0x04) and EXIF (bit 3 = 0x08) flags in VP8X payload byte 0.
      if ((copy[8]! & 0x0c) !== 0) {
        copy[8] = copy[8]! & ~0x0c
        strippedAny = true
      }
      kept.push(copy)
    } else {
      kept.push(bytes.subarray(pos, pos + 8 + padded))
    }
    pos += 8 + padded
  }

  if (!strippedAny) return bytes
  const body = concatChunks(kept)
  const out = new Uint8Array(12 + body.byteLength)
  out.set(bytes.subarray(0, 12), 0)
  out.set(body, 12)
  new DataView(out.buffer).setUint32(4, out.byteLength - 8, true)
  return out
}

/**
 * Strip privacy-sensitive metadata (EXIF/GPS, XMP, IPTC, comments, PNG text/time chunks) losslessly from
 * JPEG, PNG, and WebP buffers. Non-image or unsupported formats are returned untouched.
 *
 * What the bytes are decides, never the type they are announced with: a browser takes it from the file's name, so a
 * photo named `.png` kept the place it was taken at.
 */
export function stripImageMetadata(bytes: Uint8Array, _announced?: string): Uint8Array {
  if (bytes.byteLength < 8) return bytes
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes)
  if (bytes[0] === 0x89 && asciiAt(bytes, 1, 3) === 'PNG') return stripPng(bytes)
  if (bytes.byteLength >= 12 && asciiAt(bytes, 0, 4) === 'RIFF' && asciiAt(bytes, 8, 4) === 'WEBP') return stripWebp(bytes)
  return bytes
}
