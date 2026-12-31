/** What a file really is, read from its bytes. */
import { fileExt } from '../../shared/protocol'

/** What a picture really is, read from its first bytes: the only kinds kept as inline pictures or avatars. */
export function pictureType(bytes: Uint8Array): string | null {
  const starts = (...head: number[]): boolean => bytes.length >= head.length && head.every((byte, index) => bytes[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return null
}

const TEXT_EXTENSIONS: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  json: 'application/json; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  yaml: 'text/plain; charset=utf-8',
  yml: 'text/plain; charset=utf-8',
  toml: 'text/plain; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  cfg: 'text/plain; charset=utf-8',
  conf: 'text/plain; charset=utf-8',
  gltf: 'model/gltf+json',
  obj: 'model/obj',
  dae: 'model/vnd.collada+xml',
}

const OOXML_EXTENSIONS: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

function looksLikeText(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, 65_536))
  for (let i = 0; i < sample.length; i += 1) if (sample[i] === 0) return false
  try { new TextDecoder('utf-8', { fatal: true }).decode(sample); return true } catch { return false }
}

/** Check if bytes start with a valid ISO BMFF / QuickTime top-level atom (`ftyp`, `wide`, `moov`, `mdat`, `free`, `skip`, `pnot`). */
function isIsoBmff(bytes: Uint8Array, ext: string): boolean {
  if (bytes.length < 12) return false
  const tag = String.fromCharCode(bytes[4]!, bytes[5]!, bytes[6]!, bytes[7]!)
  if (tag === 'ftyp') return true
  if ((ext === 'mov' || ext === 'mp4' || ext === 'm4v') && (tag === 'wide' || tag === 'moov' || tag === 'mdat' || tag === 'free' || tag === 'skip' || tag === 'pnot')) {
    const size = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0
    return size === 0 || size === 1 || (size >= 8 && size <= bytes.length)
  }
  return false
}

/** A photo in an ISO container, by its major brand: HEIC, HEIF or AVIF. */
function isStillPhoto(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') return false
  return ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1', 'avif', 'avis'].includes(String.fromCharCode(...bytes.subarray(8, 12)))
}

/** What an uploaded chat file really is, read from its bytes (and safe extension for text/OOXML): never HTML, SVG, or executables. */
export function attachmentType(bytes: Uint8Array, rawName?: string, totalSize?: number): string | null {
  const picture = pictureType(bytes)
  if (picture) return picture
  const starts = (...head: number[]): boolean => bytes.length >= head.length && head.every((byte, index) => bytes[index] === byte)
  const ext = rawName ? fileExt(rawName) : ''
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf'
  if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06)) {
    if (ext === 'usdz') return 'model/vnd.usdz+zip'
    if (ext === '3mf') return 'model/3mf'
    return OOXML_EXTENSIONS[ext] ?? 'application/zip'
  }
  if (starts(0x1f, 0x8b)) return ext === 'blend' ? 'application/x-blender' : 'application/gzip'
  if (starts(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return 'application/x-7z-compressed'
  // 3D models: GLB, Blender (raw/zstd; gzip handled above), FBX (binary/ASCII), PLY, STL (ASCII/binary).
  if (starts(0x67, 0x6c, 0x54, 0x46)) return 'model/gltf-binary'
  if (starts(0x42, 0x4c, 0x45, 0x4e, 0x44, 0x45, 0x52) || (ext === 'blend' && starts(0x28, 0xb5, 0x2f, 0xfd))) return 'application/x-blender'
  if (starts(0x4b, 0x61, 0x79, 0x64, 0x61, 0x72, 0x61, 0x20, 0x46, 0x42, 0x58, 0x20, 0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x20, 0x20, 0x00) || (ext === 'fbx' && looksLikeText(bytes))) return 'application/vnd.autodesk.fbx'
  if (starts(0x70, 0x6c, 0x79, 0x0a) || starts(0x70, 0x6c, 0x79, 0x0d)) return 'model/ply'
  if (ext === 'stl') {
    const execMagic = starts(0x4d, 0x5a) // PE / MZ
      || starts(0x7f, 0x45, 0x4c, 0x46) // ELF
      || starts(0xfe, 0xed, 0xfa, 0xce) || starts(0xfe, 0xed, 0xfa, 0xcf) // Mach-O BE
      || starts(0xce, 0xfa, 0xed, 0xfe) || starts(0xcf, 0xfa, 0xed, 0xfe) // Mach-O LE
      || starts(0xca, 0xfe, 0xba, 0xbe) // Mach-O fat / Java class
    const expectedLen = typeof totalSize === 'number' && totalSize >= bytes.length ? totalSize : bytes.length
    if (looksLikeText(bytes) || (!execMagic && bytes.length >= 84 && 84 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true) * 50 === expectedLen)) return 'model/stl'
  }
  // Phone photos (HEIC, AVIF) share the container of MP4 but are no video, and most screens cannot show them: a file to download.
  if (isStillPhoto(bytes)) return 'application/octet-stream'
  // MP4, M4V, M4A, and QuickTime MOV: serve MOV as video/mp4 so Chromium/Firefox/Safari all play H.264/AAC inline.
  if (isIsoBmff(bytes, ext)) return ext === 'm4a' ? 'audio/mp4' : 'video/mp4'
  // EBML container: WebM, WebA, and Matroska (.mkv, playable inline in Chromium as video/webm).
  if (starts(0x1a, 0x45, 0xdf, 0xa3)) return ext === 'weba' ? 'audio/webm' : 'video/webm'
  if (starts(0x4f, 0x67, 0x67, 0x53)) return ext === 'ogv' ? 'video/ogg' : 'audio/ogg'
  if (starts(0x66, 0x4c, 0x61, 0x43)) return 'audio/flac'
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes.length >= 12 && bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45) return 'audio/wav'
  if (starts(0x46, 0x4f, 0x52, 0x4d) && bytes.length >= 12 && bytes[8] === 0x41 && bytes[9] === 0x49 && bytes[10] === 0x46 && (bytes[11] === 0x46 || bytes[11] === 0x43)) return 'audio/aiff'
  if (starts(0x49, 0x44, 0x33) || (ext === 'mp3' && bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)) return 'audio/mpeg'
  if (ext === 'aac' && bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0) return 'audio/aac'
  const textType = TEXT_EXTENSIONS[ext]
  if (textType && looksLikeText(bytes)) return textType
  return null
}
