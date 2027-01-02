import { describe, expect, test } from 'bun:test'
import { stripImageMetadata } from './image-meta'

const enc = (s: string) => new TextEncoder().encode(s)

function buildJpeg(segments: Uint8Array[]): Uint8Array {
  const soi = new Uint8Array([0xff, 0xd8])
  const sos = new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xde, 0xad, 0xff, 0xd9])
  const all = [soi, ...segments, sos]
  const total = all.reduce((n, b) => n + b.byteLength, 0)
  const out = new Uint8Array(total)
  let p = 0
  for (const b of all) { out.set(b, p); p += b.byteLength }
  return out
}

function jpegSeg(marker: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.byteLength)
  out[0] = 0xff
  out[1] = marker
  const len = payload.byteLength + 2
  out[2] = (len >> 8) & 0xff
  out[3] = len & 0xff
  out.set(payload, 4)
  return out
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength)
  new DataView(out.buffer).setUint32(0, data.byteLength, false)
  out.set(enc(type), 4)
  out.set(data, 8)
  // Dummy CRC is fine for chunk walker tests.
  return out
}

function webpChunk(fourCC: string, data: Uint8Array): Uint8Array {
  const pad = data.byteLength & 1
  const out = new Uint8Array(8 + data.byteLength + pad)
  out.set(enc(fourCC), 0)
  new DataView(out.buffer).setUint32(4, data.byteLength, true)
  out.set(data, 8)
  return out
}

describe('stripImageMetadata', () => {
  test('strips JPEG EXIF GPS/camera, XMP, IPTC, and COM while keeping JFIF + ICC + orientation', () => {
    // Build an EXIF APP1 containing orientation=6 AND a fake GPS/camera string.
    const exif = new Uint8Array(80)
    exif.set(enc('Exif\0\0MM'), 0)
    exif[8] = 0x00; exif[9] = 0x2a // magic 42
    exif[13] = 0x08 // IFD0 offset = 8
    exif[15] = 0x02 // 2 entries
    // Entry 1: Orientation = 6
    exif[16] = 0x01; exif[17] = 0x12; exif[19] = 0x03; exif[23] = 0x01; exif[25] = 0x06
    // Entry 2: GPS / Camera secret text
    exif.set(enc('GPS:48.8058,2.4375;iPhone'), 44)

    const jfif = jpegSeg(0xe0, enc('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'))
    const icc = jpegSeg(0xe2, enc('ICC_PROFILE\0\x01\x01COLOR'))
    const xmp = jpegSeg(0xe1, enc('http://ns.adobe.com/xap/1.0/\0<secret-author>'))
    const iptc = jpegSeg(0xed, enc('Photoshop 3.0\0SECRET_IPTC'))
    const com = jpegSeg(0xfe, enc('Captured on secret-laptop'))

    const raw = buildJpeg([jfif, jpegSeg(0xe1, exif), icc, xmp, iptc, com])
    const clean = stripImageMetadata(raw, 'image/jpeg')
    const txt = new TextDecoder('latin1').decode(clean)

    expect(txt).not.toContain('GPS:48.8058')
    expect(txt).not.toContain('iPhone')
    expect(txt).not.toContain('secret-author')
    expect(txt).not.toContain('SECRET_IPTC')
    expect(txt).not.toContain('secret-laptop')
    expect(txt).toContain('JFIF')
    expect(txt).toContain('ICC_PROFILE')
    // Orientation=6 preserved in minimal synthetic 36-byte APP1
    expect(txt).toContain('Exif\0\0MM')
    expect(clean.byteLength).toBeLessThan(raw.byteLength)
  })

  test('drops JPEG APP1 completely when orientation is default (1) or absent', () => {
    const xmp = jpegSeg(0xe1, enc('Exif\0\0SECRET_NO_ORIENTATION'))
    const raw = buildJpeg([xmp])
    const clean = stripImageMetadata(raw, 'image/jpeg')
    const txt = new TextDecoder('latin1').decode(clean)
    expect(txt).not.toContain('Exif')
    expect(txt).not.toContain('SECRET_NO_ORIENTATION')
  })

  test('strips PNG eXIf, tEXt, iTXt, zTXt, tIME while keeping IHDR, sRGB, IDAT, IEND', () => {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    const chunks = [
      sig,
      pngChunk('IHDR', new Uint8Array(13)),
      pngChunk('sRGB', new Uint8Array([0])),
      pngChunk('eXIf', enc('GPS_COORDS_SECRET')),
      pngChunk('tEXt', enc('Author\0Alice')),
      pngChunk('iTXt', enc('XML:com.adobe.xmp\0secret')),
      pngChunk('tIME', new Uint8Array([0x07, 0xea, 12, 15, 10, 0, 0])),
      pngChunk('IDAT', new Uint8Array([1, 2, 3, 4])),
      pngChunk('IEND', new Uint8Array(0)),
    ]
    const total = chunks.reduce((n, c) => n + c.byteLength, 0)
    const raw = new Uint8Array(total)
    let p = 0
    for (const c of chunks) { raw.set(c, p); p += c.byteLength }

    const clean = stripImageMetadata(raw, 'image/png')
    const txt = new TextDecoder('latin1').decode(clean)
    expect(txt).toContain('IHDR')
    expect(txt).toContain('sRGB')
    expect(txt).toContain('IDAT')
    expect(txt).toContain('IEND')
    expect(txt).not.toContain('GPS_COORDS_SECRET')
    expect(txt).not.toContain('Author\0Alice')
    expect(txt).not.toContain('com.adobe.xmp')
    expect(txt).not.toContain('tIME')
  })

  test('strips WebP EXIF and XMP chunks and clears VP8X flags', () => {
    const vp8xPayload = new Uint8Array(10)
    vp8xPayload[0] = 0x2c // ICC (0x20) + EXIF (0x08) + XMP (0x04)
    const parts = [
      webpChunk('VP8X', vp8xPayload),
      webpChunk('VP8 ', new Uint8Array([0x11, 0x22, 0x33, 0x44])),
      webpChunk('EXIF', enc('SECRET_WEBP_GPS')),
      webpChunk('XMP ', enc('<xmp>SECRET_WEBP_XMP</xmp>')),
    ]
    const bodyLen = parts.reduce((n, b) => n + b.byteLength, 0)
    const raw = new Uint8Array(12 + bodyLen)
    raw.set(enc('RIFF'), 0)
    new DataView(raw.buffer).setUint32(4, 4 + bodyLen, true)
    raw.set(enc('WEBP'), 8)
    let p = 12
    for (const part of parts) { raw.set(part, p); p += part.byteLength }

    const clean = stripImageMetadata(raw, 'image/webp')
    const txt = new TextDecoder('latin1').decode(clean)
    expect(txt).not.toContain('SECRET_WEBP_GPS')
    expect(txt).not.toContain('SECRET_WEBP_XMP')
    expect(new DataView(clean.buffer).getUint32(4, true)).toBe(clean.byteLength - 8)
    // VP8X flag keeps ICC (0x20) and clears EXIF (0x08) + XMP (0x04)
    expect(clean[20]).toBe(0x20)
  })

  test('cleans a picture by what it is, whatever type it is announced with', () => {
    const jpeg = buildJpeg([jpegSeg(0xfe, enc('SECRET_PLACE'))])
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...pngChunk('IHDR', new Uint8Array(13)), ...pngChunk('tEXt', enc('SECRET_PLACE')), ...pngChunk('IEND', new Uint8Array(0))])
    const chunks = [...webpChunk('VP8L', new Uint8Array(4)), ...webpChunk('EXIF', enc('SECRET_PLACE'))]
    const webp = new Uint8Array([...enc('RIFF'), 4 + chunks.length, 0, 0, 0, ...enc('WEBP'), ...chunks])
    for (const raw of [jpeg, png, webp]) {
      for (const announced of [undefined, '', 'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'IMAGE/PNG', 'application/octet-stream']) {
        const clean = stripImageMetadata(raw, announced)
        expect(new TextDecoder('latin1').decode(clean)).not.toContain('SECRET_PLACE')
        expect(clean.subarray(0, 2)).toEqual(raw.subarray(0, 2))
      }
    }
  })

  const SECRET = enc('SECRET_PLACE')
  const join = (...parts: ArrayLike<number>[]): Uint8Array => new Uint8Array(parts.flatMap((one) => Array.from(one)))
  const letters = (bytes: Uint8Array): string => new TextDecoder('latin1').decode(bytes)
  const SOI = [0xff, 0xd8], EOI = [0xff, 0xd9]
  const exif = (orientation: number): Uint8Array => jpegSeg(0xe1, join(enc('Exif\0\0MM'), [0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0], SECRET))
  const tables = jpegSeg(0xdb, new Uint8Array([0, 16, 11, 10]))
  // Pixels with all that looks like a marker and is none: a stuffed FF, restart marks, fill bytes, and the letters of no block.
  const scan = join(jpegSeg(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])), [0x12, 0xff, 0x00, 0xe1, 0xff, 0xd0, 0x34, 0xff, 0xff, 0xd7, 0x56, 0xff, 0xff, 0x00, 0x78])

  test('a JPEG with stray bytes between its blocks is cleaned, and turned the right way', () => {
    for (const stray of [[0], [1, 2, 3], [0xff, 0x00], [0x00, 0xff, 0xff, 0x00, 0xe1], Array.from(SECRET)]) {
      const wanted = join(SOI, tables, scan, EOI)
      expect(stripImageMetadata(join(SOI, stray, jpegSeg(0xfe, SECRET), stray, tables, stray, scan, EOI))).toEqual(wanted)
      const turned = stripImageMetadata(join(SOI, tables, stray, exif(6), stray, scan, EOI))
      expect(letters(turned)).not.toContain('SECRET_PLACE')
      expect(turned.byteLength).toBe(wanted.byteLength + 36)
    }
  })

  test('a JPEG with a block after its pixels is cleaned, and every scan of a progressive one stays', () => {
    const wanted = join(SOI, tables, scan, tables, scan, EOI)
    for (const said of [jpegSeg(0xfe, SECRET), exif(6), jpegSeg(0xed, SECRET), jpegSeg(0xe2, join(enc('MPF\0'), SECRET))]) {
      // Which way up it lies is read before the pixels only, as a decoder does: nothing turns it here.
      expect(stripImageMetadata(join(SOI, tables, scan, said, tables, said, scan, said, EOI))).toEqual(wanted)
    }
  })

  test('what a phone writes behind a JPEG goes: a second picture, a video, words', () => {
    const wanted = join(SOI, tables, scan, EOI)
    const second = join(SOI, exif(3), tables, scan, EOI)
    for (const behind of [second, join([0, 0, 0], second, second), join(enc('....ftypmp42'), SECRET), SECRET, new Uint8Array([0])]) {
      expect(stripImageMetadata(join(SOI, tables, scan, EOI, behind))).toEqual(wanted)
    }
    // The end of the first is missing: it stops where the second begins.
    expect(stripImageMetadata(join(SOI, tables, scan, second))).toEqual(wanted)
  })

  test('a clean picture comes back as it was, and a cut one loses only what it says', () => {
    const png = join([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', new Uint8Array(13)), pngChunk('IDAT', new Uint8Array(20)))
    const end = pngChunk('IEND', new Uint8Array(0))
    for (const clean of [join(SOI, tables, scan, EOI), join(SOI, tables, scan), join(png, end), png, png.subarray(0, -9)]) expect(stripImageMetadata(clean)).toBe(clean)
    // Arrived in part: shown in part all the same.
    expect(stripImageMetadata(join(SOI, exif(1), tables, scan))).toEqual(join(SOI, tables, scan))
    expect(stripImageMetadata(join(SOI, tables, scan, exif(1).subarray(0, -4)))).toEqual(join(SOI, tables, scan))
    expect(stripImageMetadata(join(png, pngChunk('tEXt', SECRET).subarray(0, -6)))).toEqual(png)
    expect(stripImageMetadata(join(png, pngChunk('tEXt', SECRET)))).toEqual(png)
    // A damaged photo: a mark no JPEG uses stays among the pixels.
    const damaged = join(SOI, tables, scan, [0xff, 0x05, 0x11, 0xff, 0xf7, 0x22], EOI)
    expect(stripImageMetadata(damaged)).toBe(damaged)
  })

  test('words after the end of a PNG or of a WebP go', () => {
    const png = join([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], pngChunk('IHDR', new Uint8Array(13)), pngChunk('IDAT', new Uint8Array(20)), pngChunk('IEND', new Uint8Array(0)))
    const pixels = webpChunk('VP8L', new Uint8Array(4))
    const webp = (...chunks: Uint8Array[]): Uint8Array => { const body = join(...chunks); return join(enc('RIFF'), [4 + body.length, 0, 0, 0], enc('WEBP'), body) }
    for (const behind of [SECRET, pngChunk('tEXt', SECRET), webpChunk('EXIF', SECRET), new Uint8Array([0])]) {
      expect(stripImageMetadata(join(png, behind))).toEqual(png)
      expect(stripImageMetadata(join(webp(pixels), behind))).toEqual(webp(pixels))
    }
    // The last block of a WebP, cut short.
    expect(stripImageMetadata(webp(pixels, webpChunk('EXIF', SECRET)).subarray(0, -3))).toEqual(webp(pixels))
  })

  test('a large photo is cleaned in a moment', () => {
    // 12 MB of pixels at their worst: a stuffed FF every other byte.
    const pixels = new Uint8Array(12_000_000)
    for (let i = 0; i < pixels.length; i += 2) pixels[i] = 0xff
    const photo = new Uint8Array(pixels.length + 200)
    const head = join(SOI, exif(1), jpegSeg(0xda, new Uint8Array(6)))
    photo.set(head); photo.set(pixels, head.length); photo.set(EOI, head.length + pixels.length)
    const began = performance.now()
    const clean = stripImageMetadata(photo.subarray(0, head.length + pixels.length + 2))
    expect(performance.now() - began).toBeLessThan(2000)
    expect(clean.byteLength).toBe(2 + 10 + pixels.length + 2)
  })

  test('what is no picture comes back as it was, even announced as one', () => {
    for (const raw of [new Uint8Array(0), new Uint8Array([0xff, 0xd8]), enc('RIFF....WAVEfmt SECRET'), join([0x89], enc('PNG\r\n\x1a\n and some words')), enc('GIF89a.....'), enc('just some words')]) {
      expect(stripImageMetadata(raw, 'image/jpeg')).toBe(raw)
      expect(stripImageMetadata(raw, 'image/webp')).toBe(raw)
    }
  })
})
