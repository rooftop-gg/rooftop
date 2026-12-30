import { afterAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { probeVideoDimensions, serveStoredFile } from './range'
import { attachmentType } from './kinds'
import {
  canAttachFile, downloadDisposition, fileBadge, isModel3dType, isVideoType,
  UPLOAD_INFLIGHT_MAX, UPLOAD_MAX, UPLOAD_MEMBER_BYTES_10M, UPLOAD_STANDARD_MAX, UPLOAD_UNTRUSTED_MAX,
} from '../../shared/protocol'
import { acquireUploadSlot } from './blob'
import { buildRecordingFilename, formatClock, formatSavedText, hasSavedText, isVideoClip, pickRecorderMime } from '../../shared/recorder'

const dir = mkdtempSync(join(tmpdir(), 'rooftop-range-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('HTTP Range / 206 media serving (inline clips & iOS Safari seeking)', () => {
  const payload = new Uint8Array(64)
  for (let i = 0; i < payload.length; i += 1) payload[i] = i
  const videoPath = join(dir, 'clip.webm')
  writeFileSync(videoPath, payload)

  test('serves 200 with inline disposition and Accept-Ranges for video/webm', async () => {
    const res = serveStoredFile(new Request('https://hub.rooftop.gg/files/abc'), videoPath, { type: 'video/webm', name: 'clip-salon.webm' })
    expect(res.status).toBe(200)
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('content-length')).toBe('64')
    expect(res.headers.get('content-disposition')).toContain('inline;')
    expect(res.headers.get('content-disposition')).toContain('clip-salon.webm')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; media-src 'self'; sandbox")
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect(bytes.length).toBe(64)
    expect(bytes[0]).toBe(0)
    expect(bytes[63]).toBe(63)
  })

  test('switches to attachment disposition when ?download=1 is requested', () => {
    const res = serveStoredFile(new Request('https://hub.rooftop.gg/files/abc?download=1'), videoPath, { type: 'video/webm', name: 'clip-salon.webm' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment;')
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
  })

  test('serves 206 Partial Content for bounded, open-ended, and suffix byte ranges', async () => {
    const bounded = serveStoredFile(new Request('https://hub.rooftop.gg/files/abc', { headers: { range: 'bytes=10-19' } }), videoPath, { type: 'video/webm', name: 'clip.webm' })
    expect(bounded.status).toBe(206)
    expect(bounded.headers.get('content-range')).toBe('bytes 10-19/64')
    expect(bounded.headers.get('content-length')).toBe('10')
    expect([...new Uint8Array(await bounded.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19])

    const openEnded = serveStoredFile(new Request('https://hub.rooftop.gg/files/abc', { headers: { range: 'bytes=60-' } }), videoPath, { type: 'video/webm', name: 'clip.webm' })
    expect(openEnded.status).toBe(206)
    expect(openEnded.headers.get('content-range')).toBe('bytes 60-63/64')
    expect([...new Uint8Array(await openEnded.arrayBuffer())]).toEqual([60, 61, 62, 63])

    const suffix = serveStoredFile(new Request('https://hub.rooftop.gg/files/abc', { headers: { range: 'bytes=-4' } }), videoPath, { type: 'video/webm', name: 'clip.webm' })
    expect(suffix.status).toBe(206)
    expect(suffix.headers.get('content-range')).toBe('bytes 60-63/64')
    expect([...new Uint8Array(await suffix.arrayBuffer())]).toEqual([60, 61, 62, 63])
  })

  test('returns 416 for unsatisfiable ranges and empty body for HEAD', async () => {
    const bad = serveStoredFile(new Request('https://hub.rooftop.gg/files/abc', { headers: { range: 'bytes=100-120' } }), videoPath, { type: 'video/webm', name: 'clip.webm' })
    expect(bad.status).toBe(416)
    expect(bad.headers.get('content-range')).toBe('bytes */64')

    const head = serveStoredFile(new Request('https://hub.rooftop.gg/files/abc', { method: 'HEAD' }), videoPath, { type: 'video/webm', name: 'clip.webm' })
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('64')
    expect((await head.arrayBuffer()).byteLength).toBe(0)
  })

  test('keeps PDFs as attachment downloads while sniffing audio/webm (.weba) and audio/mp4 (.m4a)', () => {
    const pdf = serveStoredFile(new Request('https://hub.rooftop.gg/files/pdf'), videoPath, { type: 'application/pdf', name: 'notes.pdf' })
    expect(pdf.headers.get('content-disposition')).toContain('attachment;')
    expect(pdf.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")

    const ebml = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00, 0x00, 0x00])
    expect(attachmentType(ebml, 'clip.webm')).toBe('video/webm')
    expect(attachmentType(ebml, 'clip.mkv')).toBe('video/webm')
    expect(attachmentType(ebml, 'clip.weba')).toBe('audio/webm')

    const ftyp = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d])
    expect(attachmentType(ftyp, 'clip.mp4')).toBe('video/mp4')
    expect(attachmentType(ftyp, 'iphone.mov')).toBe('video/mp4')
    expect(attachmentType(ftyp, 'movie.m4v')).toBe('video/mp4')
    expect(attachmentType(ftyp, 'voice.m4a')).toBe('audio/mp4')

    // A phone photo sits in the same container: it was kept as a video that never played.
    for (const brand of ['heic', 'mif1', 'avif']) {
      const photo = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, ...Buffer.from(brand)])
      expect(attachmentType(photo, 'IMG_0042.HEIC')).toBe('application/octet-stream')
    }

    const legacyMov = new Uint8Array([0x00, 0x00, 0x00, 0x08, 0x77, 0x69, 0x64, 0x65, 0x00, 0x00, 0x00, 0x00])
    expect(attachmentType(legacyMov, 'screen.mov')).toBe('video/mp4')
    expect(attachmentType(legacyMov, 'fake.exe')).toBeNull()

    const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02])
    expect(attachmentType(ogg, 'voice.ogg')).toBe('audio/ogg')
    expect(attachmentType(ogg, 'voice.opus')).toBe('audio/ogg')
    expect(attachmentType(ogg, 'clip.ogv')).toBe('video/ogg')

    const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0x00, 0x00])
    expect(attachmentType(flac, 'track.flac')).toBe('audio/flac')

    const wav = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45])
    expect(attachmentType(wav, 'kick.wav')).toBe('audio/wav')
    const aiff = new Uint8Array([0x46, 0x4f, 0x52, 0x4d, 0x00, 0x00, 0x00, 0x24, 0x41, 0x49, 0x46, 0x46])
    expect(attachmentType(aiff, 'synth.aiff')).toBe('audio/aiff')
    expect(canAttachFile({ name: 'kick.wav', type: 'audio/wav' })).toBe(true)
    expect(canAttachFile({ name: 'voice.opus', type: '' })).toBe(true)
    expect(canAttachFile({ name: 'synth.aiff', type: '' })).toBe(true)

    expect(UPLOAD_MAX).toBe(500 * 1024 * 1024)
    expect(UPLOAD_STANDARD_MAX).toBe(100 * 1024 * 1024)
    expect(UPLOAD_UNTRUSTED_MAX).toBe(25 * 1024 * 1024)
    expect(UPLOAD_MEMBER_BYTES_10M).toBe(600 * 1024 * 1024)
    expect(UPLOAD_INFLIGHT_MAX).toBe(128 * 1024 * 1024)
    const s1 = acquireUploadSlot(64 * 1024 * 1024, UPLOAD_INFLIGHT_MAX)
    const s2 = acquireUploadSlot(64 * 1024 * 1024, UPLOAD_INFLIGHT_MAX)
    const s3 = acquireUploadSlot(1024, UPLOAD_INFLIGHT_MAX)
    expect(s1).not.toBeNull()
    expect(s2).not.toBeNull()
    expect(s3).toBeNull()
    s1!(); s1!()
    const s4 = acquireUploadSlot(40 * 1024 * 1024, UPLOAD_INFLIGHT_MAX)
    expect(s4).not.toBeNull()
    s2!(); s4!()
    expect(isVideoType('video/mp4')).toBe(true)
    expect(isVideoType('video/webm')).toBe(true)
    expect(isVideoType('video/ogg')).toBe(true)
    expect(isVideoType('video/quicktime')).toBe(true)
    expect(canAttachFile({ name: 'demo.mp4', type: 'video/mp4' })).toBe(true)
    expect(canAttachFile({ name: 'capture.mov', type: 'video/quicktime' })).toBe(true)
    expect(canAttachFile({ name: 'clip.mkv', type: '' })).toBe(true)
    expect(canAttachFile({ name: 'untitled', type: 'video/mp4' })).toBe(true)
    expect(canAttachFile({ name: 'evil.exe', type: 'application/octet-stream' })).toBe(false)
    expect(canAttachFile({ name: 'bad.svg', type: 'image/svg+xml' })).toBe(false)
  })

  test('sniffs and allows all 10 3D model formats (GLB, GLTF, OBJ, FBX, STL, USDZ, PLY, 3MF, DAE, BLEND)', () => {
    const enc = (s: string) => new TextEncoder().encode(s)
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00])
    const gzip = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00])
    const zstd = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x58, 0x00, 0x00])

    // GLB (glTF binary magic)
    expect(attachmentType(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]), 'scene.glb')).toBe('model/gltf-binary')
    // GLTF, OBJ, DAE (UTF-8 text)
    expect(attachmentType(enc('{"asset":{"version":"2.0"}}'), 'scene.gltf')).toBe('model/gltf+json')
    expect(attachmentType(enc('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'), 'mesh.obj')).toBe('model/obj')
    expect(attachmentType(enc('<?xml version="1.0"?><COLLADA version="1.4.1"/>'), 'rig.dae')).toBe('model/vnd.collada+xml')

    // FBX (binary magic & ASCII text)
    const fbxBin = new Uint8Array([
      0x4b, 0x61, 0x79, 0x64, 0x61, 0x72, 0x61, 0x20, 0x46, 0x42, 0x58, 0x20,
      0x42, 0x69, 0x6e, 0x61, 0x72, 0x79, 0x20, 0x20, 0x00, 0x1a, 0x00,
    ])
    expect(attachmentType(fbxBin, 'char.fbx')).toBe('application/vnd.autodesk.fbx')
    expect(attachmentType(enc('; FBX 7.4.0 project file\nFBXHeaderExtension: {}\n'), 'char.fbx')).toBe('application/vnd.autodesk.fbx')

    // STL (ASCII & valid binary, rejecting malformed binary)
    expect(attachmentType(enc('solid cube\nendsolid cube\n'), 'part.stl')).toBe('model/stl')
    const stlBin = new Uint8Array(84 + 2 * 50)
    new DataView(stlBin.buffer).setUint32(80, 2, true)
    expect(attachmentType(stlBin, 'part.stl')).toBe('model/stl')
    const badStlBin = new Uint8Array(100)
    new DataView(badStlBin.buffer).setUint32(80, 2, true)
    expect(attachmentType(badStlBin, 'part.stl')).toBeNull()

    // USDZ & 3MF (ZIP containers, without breaking normal .zip)
    expect(attachmentType(zip, 'chair.usdz')).toBe('model/vnd.usdz+zip')
    expect(attachmentType(zip, 'bracket.3mf')).toBe('model/3mf')
    expect(attachmentType(zip, 'archive.zip')).toBe('application/zip')

    // PLY (LF & CRLF headers)
    expect(attachmentType(enc('ply\nformat ascii 1.0\n'), 'scan.ply')).toBe('model/ply')
    expect(attachmentType(enc('ply\r\nformat binary_little_endian 1.0\r\n'), 'scan.ply')).toBe('model/ply')

    // BLEND (raw BLENDER, gzip-compressed, zstd-compressed; normal .gz and non-blend zstd unaffected)
    expect(attachmentType(enc('BLENDER-v306REND'), 'world.blend')).toBe('application/x-blender')
    expect(attachmentType(gzip, 'world.blend')).toBe('application/x-blender')
    expect(attachmentType(zstd, 'world.blend')).toBe('application/x-blender')
    expect(attachmentType(gzip, 'logs.gz')).toBe('application/gzip')
    expect(attachmentType(zstd, 'evil.exe')).toBeNull()

    // Reject executable binaries (PE/ELF/Mach-O) masquerading as binary .stl
    const spoofedPeStl = new Uint8Array(84 + 2 * 50)
    spoofedPeStl[0] = 0x4d
    spoofedPeStl[1] = 0x5a
    new DataView(spoofedPeStl.buffer).setUint32(80, 2, true)
    expect(attachmentType(spoofedPeStl, 'part.stl')).toBeNull()
    const spoofedElfStl = new Uint8Array(84 + 1 * 50)
    spoofedElfStl.set([0x7f, 0x45, 0x4c, 0x46], 0)
    new DataView(spoofedElfStl.buffer).setUint32(80, 1, true)
    expect(attachmentType(spoofedElfStl, 'part.stl')).toBeNull()

    // canAttachFile, isModel3dType, fileBadge, downloadDisposition
    for (const ext of ['glb', 'gltf', 'obj', 'fbx', 'stl', 'usdz', 'ply', '3mf', 'dae', 'blend']) {
      expect(canAttachFile({ name: `asset.${ext}`, type: '' })).toBe(true)
    }
    expect(canAttachFile({ name: 'unnamed', type: 'model/gltf-binary' })).toBe(true)
    expect(canAttachFile({ name: 'unnamed', type: 'application/x-blender' })).toBe(true)
    expect(canAttachFile({ name: 'unnamed', type: 'application/vnd.autodesk.fbx' })).toBe(true)
    expect(isModel3dType('model/gltf-binary')).toBe(true)
    expect(isModel3dType('application/x-blender')).toBe(true)
    expect(isModel3dType('application/vnd.autodesk.fbx')).toBe(true)
    expect(isModel3dType('application/zip')).toBe(false)
    expect(fileBadge({ name: 'scene.blend', type: 'application/x-blender' })).toBe('BLEND')
    expect(fileBadge({ name: '', type: 'model/gltf-binary' })).toBe('3D')
    expect(downloadDisposition('', 'model/gltf-binary')).toContain('rooftop-file.glb')
    expect(downloadDisposition('', 'application/x-blender')).toContain('rooftop-file.blend')
  })
})

describe('recorder helpers', () => {
  test('pickRecorderMime selects WebM VP9/Opus on Chromium and MP4 on Safari/iOS', () => {
    expect(pickRecorderMime(true, (m) => m === 'video/webm;codecs=vp9,opus')).toEqual({ mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' })
    expect(pickRecorderMime(true, (m) => m === 'video/mp4')).toEqual({ mimeType: 'video/mp4', ext: 'mp4' })
    expect(pickRecorderMime(false, (m) => m === 'audio/webm;codecs=opus')).toEqual({ mimeType: 'audio/webm;codecs=opus', ext: 'weba' })
    expect(pickRecorderMime(false, (m) => m === 'audio/mp4')).toEqual({ mimeType: 'audio/mp4', ext: 'm4a' })
  })

  test('formats recording clocks, chapter timelines, and safe filenames', () => {
    expect(formatClock(0)).toBe('00:00')
    expect(formatClock(65_000)).toBe('01:05')
    expect(formatClock(3_723_000)).toBe('1:02:03')
    expect(buildRecordingFilename('Clip · Salon Général · 19h42', 'webm')).toBe('clip-salon-general-19h42.webm')
  })
})

test('only a video clip opens in « Faire un clip »: a recorded call and a sound go to the library', () => {
  expect(isVideoClip({ kind: 'clip', hasVideo: true })).toBe(true)
  expect(isVideoClip({ kind: 'clip', hasVideo: false })).toBe(false)
  expect(isVideoClip({ kind: 'recording', hasVideo: true })).toBe(false)
})

describe('what the Studio wrote about a recording', () => {
  const heads = { recap: 'Summary', marks: 'Marked moments', transcript: 'Transcript' }

  test('goes whole into one text file', () => {
    const one = { title: 'Weekly Sync', recap: 'We ship on Monday.', transcript: 'Alex: hello', marks: [{ id: '1', atMs: 125_000, label: 'Decision', speakers: ['Alex', 'Nico'] }] }
    expect(hasSavedText(one)).toBe(true)
    expect(formatSavedText(one, heads)).toBe('# Weekly Sync\n\n## Summary\n\nWe ship on Monday.\n\n## Marked moments\n\n- 02:05  Decision (Alex, Nico)\n\n## Transcript\n\nAlex: hello\n')
  })

  test('a recording without words offers none', () => {
    expect(hasSavedText({ title: 'Clip', recap: ' ', transcript: '', marks: [] })).toBe(false)
    expect(formatSavedText({ title: 'Clip', transcript: 'Hi' }, heads)).not.toContain('Summary')
  })
})

describe('probeVideoDimensions', () => {
  const mp4Box = (tag: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(8 + body.length)
    new DataView(out.buffer).setUint32(0, out.length, false)
    for (let i = 0; i < 4; i += 1) out[4 + i] = tag.charCodeAt(i)
    out.set(body, 8)
    return out
  }
  const concat = (...parts: Uint8Array[]): Uint8Array => {
    const total = parts.reduce((n, p) => n + p.length, 0)
    const out = new Uint8Array(total)
    let off = 0
    for (const p of parts) { out.set(p, off); off += p.length }
    return out
  }
  const makeTkhd = (w: number, h: number, rotated90 = false): Uint8Array => {
    const body = new Uint8Array(84)
    const v = new DataView(body.buffer)
    if (rotated90) {
      v.setInt32(40, 0, false)
      v.setInt32(44, 0x00010000, false)
      v.setInt32(52, -0x00010000, false)
      v.setInt32(56, 0, false)
    } else {
      v.setInt32(40, 0x00010000, false)
      v.setInt32(56, 0x00010000, false)
    }
    v.setUint32(76, w * 65_536, false)
    v.setUint32(80, h * 65_536, false)
    return mp4Box('tkhd', body)
  }

  test('reads MP4/MOV dimensions (skips audio tracks, honors 90-degree rotation) and WebM EBML dimensions', () => {
    const mp4 = concat(
      mp4Box('ftyp', new Uint8Array(16)),
      mp4Box('moov', concat(mp4Box('trak', makeTkhd(0, 0)), mp4Box('trak', makeTkhd(1080, 1080)))),
    )
    expect(probeVideoDimensions(mp4, 'video/mp4')).toEqual({ width: 1080, height: 1080 })

    const portrait = mp4Box('moov', mp4Box('trak', makeTkhd(1920, 1080, true)))
    expect(probeVideoDimensions(portrait, 'video/quicktime')).toEqual({ width: 1080, height: 1920 })

    // Minimal WebM Segment -> Tracks -> TrackEntry -> Video (PixelWidth=1280, PixelHeight=720)
    const ebml = new Uint8Array([
      0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, // Segment (unknown size)
      0x16, 0x54, 0xae, 0x6b, 0x8c, // Tracks (12 bytes)
      0xae, 0x8a, // TrackEntry (10 bytes)
      0xe0, 0x88, // Video (8 bytes)
      0xb0, 0x82, 0x05, 0x00, // PixelWidth = 1280
      0xba, 0x82, 0x02, 0xd0, // PixelHeight = 720
    ])
    expect(probeVideoDimensions(ebml, 'video/webm')).toEqual({ width: 1280, height: 720 })
    expect(probeVideoDimensions(new Uint8Array([0, 0, 0, 0]), 'video/mp4')).toBeNull()
    expect(probeVideoDimensions(new Uint8Array([0xff, 0xff]), 'video/webm')).toBeNull()
    expect(probeVideoDimensions(mp4, 'video/ogg')).toBeNull()
  })
})
