/**
 * Zero-transcode fragmented MP4 (ISO BMFF fMP4) reader & keyframe-aligned cutter for browser
 * `MediaRecorder` (`video/mp4;codecs=avc1,mp4a.40.2` on Chrome/Edge/Safari).
 *
 * Parses the `ftyp + moov` init segment and every `(moof + mdat)` media fragment, detects sync
 * (IDR keyframe) fragments, rebases `tfdt` decode timestamps to 0 and renumbers `mfhd` sequence
 * numbers at cut time so trimmed MP4 clips play natively on iPhone/Safari, Desktop, Web, and Android.
 */

export interface Mp4TrackMeta {
  id: number
  isVideo: boolean
  timescale: number
  defaultSampleDuration: number
  defaultSampleFlags: number
}

export interface Mp4Fragment {
  /** Offset and length of `moof + mdat` bytes inside the source buffer. */
  start: number
  end: number
  /** Length of the `moof` box at `start` (for fast in-place `tfdt` / `mfhd` patching on a copy). */
  moofLen: number
  /** Relative start time in ms from the first sync fragment (0 ms). */
  atMs: number
  /** Duration of this fragment in ms. */
  durationMs: number
  /** True when the video track in this fragment opens on an IDR sync sample. */
  isKey: boolean
  /** True when this fragment contains video samples (audio-only fragments never open a cut). */
  hasVideo: boolean
  /** Per-track raw baseMediaDecodeTime ticks before rebasing. */
  trackDecodeTicks: Map<number, bigint>
}

export interface Mp4Film {
  source: Uint8Array
  init: Uint8Array
  tracks: Map<number, Mp4TrackMeta>
  videoTrackId: number
  fragments: Mp4Fragment[]
  length: number
}

interface Box {
  type: string
  start: number
  body: number
  end: number
}

function readBox(buf: Uint8Array, dv: DataView, at: number, limit: number): Box | null {
  if (at + 8 > limit) return null
  let size = dv.getUint32(at)
  const type = String.fromCharCode(buf[at + 4]!, buf[at + 5]!, buf[at + 6]!, buf[at + 7]!)
  let body = at + 8
  if (size === 1) {
    if (at + 16 > limit) return null
    const big = dv.getBigUint64(at + 8)
    if (big > BigInt(limit - at)) return null
    size = Number(big)
    body = at + 16
  } else if (size === 0) {
    size = limit - at
  }
  if (size < 8 || at + size > limit) return null
  return { type, start: at, body, end: at + size }
}

function iterBoxes(buf: Uint8Array, dv: DataView, start: number, end: number): Box[] {
  const out: Box[] = []
  for (let at = start; at < end;) {
    const b = readBox(buf, dv, at, end)
    if (!b) break
    out.push(b)
    at = b.end
  }
  return out
}

function parseMoovTracks(buf: Uint8Array, dv: DataView, moov: Box): Map<number, Mp4TrackMeta> {
  const tracks = new Map<number, Mp4TrackMeta>()
  const trexDefaults = new Map<number, { dur: number; flags: number }>()

  for (const child of iterBoxes(buf, dv, moov.body, moov.end)) {
    if (child.type === 'mvex') {
      for (const mv of iterBoxes(buf, dv, child.body, child.end)) {
        if (mv.type === 'trex' && mv.body + 24 <= mv.end) {
          const trackId = dv.getUint32(mv.body + 4)
          const dur = dv.getUint32(mv.body + 12)
          const flags = dv.getUint32(mv.body + 20)
          trexDefaults.set(trackId, { dur, flags })
        }
      }
    }
  }

  for (const child of iterBoxes(buf, dv, moov.body, moov.end)) {
    if (child.type !== 'trak') continue
    let id = 0
    let isVideo = false
    let timescale = 90_000
    for (const tb of iterBoxes(buf, dv, child.body, child.end)) {
      if (tb.type === 'tkhd' && tb.body + 16 <= tb.end) {
        const ver = buf[tb.body]!
        id = ver === 1 ? (tb.body + 24 <= tb.end ? dv.getUint32(tb.body + 20) : 0) : dv.getUint32(tb.body + 12)
      } else if (tb.type === 'mdia') {
        for (const mb of iterBoxes(buf, dv, tb.body, tb.end)) {
          if (mb.type === 'mdhd' && mb.body + 16 <= mb.end) {
            const ver = buf[mb.body]!
            timescale = ver === 1
              ? (mb.body + 24 <= mb.end ? dv.getUint32(mb.body + 20) : 90_000)
              : dv.getUint32(mb.body + 12)
          } else if (mb.type === 'hdlr' && mb.body + 12 <= mb.end) {
            const hdlr = String.fromCharCode(buf[mb.body + 8]!, buf[mb.body + 9]!, buf[mb.body + 10]!, buf[mb.body + 11]!)
            if (hdlr === 'vide') isVideo = true
          }
        }
      }
    }
    if (id > 0) {
      const def = trexDefaults.get(id)
      tracks.set(id, {
        id,
        isVideo,
        timescale: Math.max(1, timescale),
        defaultSampleDuration: def?.dur ?? 0,
        defaultSampleFlags: def?.flags ?? 0,
      })
    }
  }
  return tracks
}

function parseMoof(
  buf: Uint8Array,
  dv: DataView,
  moof: Box,
  tracks: Map<number, Mp4TrackMeta>,
  videoTrackId: number,
): {
  hasVideo: boolean
  isKey: boolean
  videoTicks: bigint | null
  videoDurTicks: number
  trackDecodeTicks: Map<number, bigint>
} {
  let hasVideo = false
  let isKey = false
  let videoTicks: bigint | null = null
  let videoDurTicks = 0
  const trackDecodeTicks = new Map<number, bigint>()

  for (const child of iterBoxes(buf, dv, moof.body, moof.end)) {
    if (child.type !== 'traf') continue
    let trackId = 0
    let tfhdFlags = 0
    let tfhdDefaultDur = 0
    let tfhdDefaultSampleFlags: number | null = null
    let baseTime: bigint | null = null
    let firstSampleFlags: number | null = null
    let totalDur = 0
    let sampleCount = 0

    for (const tb of iterBoxes(buf, dv, child.body, child.end)) {
      if (tb.type === 'tfhd' && tb.body + 8 <= tb.end) {
        tfhdFlags = (buf[tb.body + 1]! << 16) | (buf[tb.body + 2]! << 8) | buf[tb.body + 3]!
        trackId = dv.getUint32(tb.body + 4)
        let p = tb.body + 8
        if (tfhdFlags & 0x000001) p += 8 // base-data-offset
        if (tfhdFlags & 0x000002) p += 4 // sample-description-index
        if (tfhdFlags & 0x000008 && p + 4 <= tb.end) { tfhdDefaultDur = dv.getUint32(p); p += 4 }
        if (tfhdFlags & 0x000010) p += 4 // default-sample-size
        if (tfhdFlags & 0x000020 && p + 4 <= tb.end) { tfhdDefaultSampleFlags = dv.getUint32(p); p += 4 }
      } else if (tb.type === 'tfdt' && tb.body + 8 <= tb.end) {
        const ver = buf[tb.body]!
        if (ver === 1 && tb.body + 12 <= tb.end) baseTime = dv.getBigUint64(tb.body + 4)
        else baseTime = BigInt(dv.getUint32(tb.body + 4))
      } else if (tb.type === 'trun' && tb.body + 8 <= tb.end) {
        const trunFlags = (buf[tb.body + 1]! << 16) | (buf[tb.body + 2]! << 8) | buf[tb.body + 3]!
        const count = dv.getUint32(tb.body + 4)
        sampleCount += count
        let p = tb.body + 8
        if (trunFlags & 0x000001) p += 4 // data-offset
        if (trunFlags & 0x000004 && p + 4 <= tb.end) {
          if (firstSampleFlags === null) firstSampleFlags = dv.getUint32(p)
          p += 4
        }
        const hasDur = !!(trunFlags & 0x000100)
        const hasSize = !!(trunFlags & 0x000200)
        const hasFlags = !!(trunFlags & 0x000400)
        const hasCto = !!(trunFlags & 0x000800)
        const defDur = tfhdDefaultDur || tracks.get(trackId)?.defaultSampleDuration || 0
        for (let i = 0; i < count; i++) {
          if (hasDur && p + 4 <= tb.end) { totalDur += dv.getUint32(p); p += 4 }
          else totalDur += defDur
          if (hasSize) p += 4
          if (hasFlags && p + 4 <= tb.end) {
            if (i === 0 && firstSampleFlags === null) firstSampleFlags = dv.getUint32(p)
            p += 4
          }
          if (hasCto) p += 4
        }
      }
    }

    if (trackId > 0 && baseTime !== null) trackDecodeTicks.set(trackId, baseTime)
    if (trackId === videoTrackId && sampleCount > 0) {
      hasVideo = true
      videoTicks = baseTime
      videoDurTicks = totalDur
      const meta = tracks.get(trackId)
      const effectiveFlags = firstSampleFlags ?? tfhdDefaultSampleFlags ?? meta?.defaultSampleFlags ?? 0
      // ISO/IEC 14496-12: bit 16 (0x00010000) is `sample_is_non_sync_sample` (0 = sync/IDR keyframe).
      isKey = (effectiveFlags & 0x00010000) === 0
    }
  }

  return { hasVideo, isKey, videoTicks, videoDurTicks, trackDecodeTicks }
}

/** Finds the byte offset of the first `moof` box in a fragmented MP4 stream. */
export function firstMoofOffset(buf: Uint8Array): number {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  for (let at = 0; at + 8 <= buf.length;) {
    const b = readBox(buf, dv, at, buf.length)
    if (!b) break
    if (b.type === 'moof') return b.start
    at = b.end
  }
  return buf.length
}

/** Joins the `ftyp+moov` init segment from the opening chunk with the next clean `moof` in `tail`. */
export function joinMp4(began: Uint8Array, tail: Uint8Array): Uint8Array<ArrayBuffer> {
  const initEnd = firstMoofOffset(began)
  const head = began.subarray(0, initEnd)
  // Scan for the first valid `moof` header inside `tail` (handles arbitrary chunk boundaries).
  let tailStart = tail.length
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  for (let at = 0; at + 8 <= tail.length;) {
    const b = readBox(tail, dv, at, tail.length)
    if (b && b.type === 'moof') { tailStart = b.start; break }
    if (b && b.end > at) { at = b.end; continue }
    at += 1
  }
  const rest = tail.subarray(tailStart)
  const out = new Uint8Array(head.length + rest.length)
  out.set(head)
  out.set(rest, head.length)
  return out
}

export function readMp4Film(buf: Uint8Array): Mp4Film | null {
  if (buf.length < 16) return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const top = iterBoxes(buf, dv, 0, buf.length)
  const ftyp = top.find((b) => b.type === 'ftyp')
  const moov = top.find((b) => b.type === 'moov')
  if (!ftyp || !moov) return null

  const tracks = parseMoovTracks(buf, dv, moov)
  const videoMeta = [...tracks.values()].find((t) => t.isVideo)
  if (!videoMeta) return null

  const initEnd = moov.end
  const init = buf.subarray(0, initEnd)

  interface RawFrag {
    start: number
    end: number
    moofLen: number
    hasVideo: boolean
    isKey: boolean
    videoTicks: bigint | null
    videoDurTicks: number
    trackDecodeTicks: Map<number, bigint>
  }
  const raw: RawFrag[] = []
  for (let i = 0; i < top.length; i++) {
    const box = top[i]!
    if (box.type !== 'moof') continue
    const next = top[i + 1]
    if (!next || next.type !== 'mdat') continue
    const parsed = parseMoof(buf, dv, box, tracks, videoMeta.id)
    raw.push({
      start: box.start,
      end: next.end,
      moofLen: box.end - box.start,
      ...parsed,
    })
    i += 1
  }

  const firstKeyIdx = raw.findIndex((f) => f.hasVideo && f.isKey)
  if (firstKeyIdx < 0) return null
  const keptRaw = raw.slice(firstKeyIdx)
  const ts = videoMeta.timescale
  const firstVideoTicks = keptRaw[0]!.videoTicks ?? 0n

  let cursorMs = 0
  const fragments: Mp4Fragment[] = []
  for (let i = 0; i < keptRaw.length; i++) {
    const f = keptRaw[i]!
    let atMs: number
    if (f.videoTicks !== null) {
      const delta = f.videoTicks >= firstVideoTicks ? f.videoTicks - firstVideoTicks : 0n
      atMs = Math.round(Number(delta) * 1000 / ts)
    } else {
      atMs = cursorMs
    }
    let durationMs = f.videoDurTicks > 0 ? Math.round(f.videoDurTicks * 1000 / ts) : 0
    if (durationMs === 0) {
      const nextWithTime = keptRaw.slice(i + 1).find((n) => n.videoTicks !== null)
      if (nextWithTime && nextWithTime.videoTicks !== null && f.videoTicks !== null && nextWithTime.videoTicks > f.videoTicks) {
        durationMs = Math.round(Number(nextWithTime.videoTicks - f.videoTicks) * 1000 / ts)
      } else {
        durationMs = 500
      }
    }
    cursorMs = Math.max(cursorMs, atMs + durationMs)
    fragments.push({
      start: f.start,
      end: f.end,
      moofLen: f.moofLen,
      atMs,
      durationMs,
      isKey: f.isKey,
      hasVideo: f.hasVideo,
      trackDecodeTicks: f.trackDecodeTicks,
    })
  }
  const last = fragments[fragments.length - 1]!
  const length = Math.max(cursorMs, last.atMs + last.durationMs)
  return { source: buf, init, tracks, videoTrackId: videoMeta.id, fragments, length }
}

export function mp4StartBefore(film: Mp4Film, ms: number): number {
  let start = 0
  for (const f of film.fragments) {
    if (f.atMs > ms) break
    if (f.hasVideo && f.isKey) start = f.atMs
  }
  return start
}

export function mp4StartAfter(film: Mp4Film, ms: number): number {
  return film.fragments.find((f) => f.hasVideo && f.isKey && f.atMs >= ms)?.atMs ?? mp4StartBefore(film, ms)
}

export function estimateMp4Bytes(film: Mp4Film, fromMs: number, toMs: number): number {
  const start = mp4StartBefore(film, fromMs)
  const end = Math.min(toMs, film.length)
  let total = film.init.length
  for (const f of film.fragments) {
    if (f.atMs < start) continue
    if (f.atMs >= end) break
    total += f.end - f.start
  }
  return total
}

/** Rewrites `mfhd.sequence_number` and subtracts per-track `originTicks` from every `tfdt` inside a `moof` copy. */
function patchMoof(moofCopy: Uint8Array, seqNumber: number, originTicks: Map<number, bigint>): void {
  const dv = new DataView(moofCopy.buffer, moofCopy.byteOffset, moofCopy.byteLength)
  const root = readBox(moofCopy, dv, 0, moofCopy.length)
  if (!root || root.type !== 'moof') return
  for (const child of iterBoxes(moofCopy, dv, root.body, root.end)) {
    if (child.type === 'mfhd' && child.body + 8 <= child.end) {
      dv.setUint32(child.body + 4, seqNumber)
    } else if (child.type === 'traf') {
      let trackId = 0
      for (const tb of iterBoxes(moofCopy, dv, child.body, child.end)) {
        if (tb.type === 'tfhd' && tb.body + 8 <= tb.end) {
          trackId = dv.getUint32(tb.body + 4)
        } else if (tb.type === 'tfdt' && tb.body + 8 <= tb.end) {
          const origin = originTicks.get(trackId) ?? 0n
          const ver = moofCopy[tb.body]!
          if (ver === 1 && tb.body + 12 <= tb.end) {
            const cur = dv.getBigUint64(tb.body + 4)
            dv.setBigUint64(tb.body + 4, cur >= origin ? cur - origin : 0n)
          } else {
            const cur = BigInt(dv.getUint32(tb.body + 4))
            dv.setUint32(tb.body + 4, Number(cur >= origin ? cur - origin : 0n))
          }
        }
      }
    }
  }
}

/** Zero-transcode fragment slice `[fromMs..toMs]` with rebased decode timestamps starting cleanly at 0. */
export function cutMp4(film: Mp4Film, fromMs: number, toMs: number): Uint8Array<ArrayBuffer> {
  const start = mp4StartBefore(film, fromMs)
  const end = Math.min(toMs, film.length)
  const firstIdx = film.fragments.findIndex((f) => f.hasVideo && f.isKey && f.atMs >= start)
  if (firstIdx < 0) return new Uint8Array(0)
  const slice: Mp4Fragment[] = []
  for (let i = firstIdx; i < film.fragments.length; i++) {
    const f = film.fragments[i]!
    if (slice.length > 0 && f.atMs >= end) break
    slice.push(f)
  }
  if (!slice.length) return new Uint8Array(0)

  // Compute each track's earliest decode tick within the cut so every track starts smoothly at 0.
  const originTicks = new Map<number, bigint>()
  for (const f of slice) {
    for (const [tid, ticks] of f.trackDecodeTicks) {
      if (!originTicks.has(tid)) originTicks.set(tid, ticks)
    }
  }

  let total = film.init.length
  for (const f of slice) total += f.end - f.start
  const out = new Uint8Array(total)
  out.set(film.init, 0)
  let offset = film.init.length
  let seq = 1
  for (const f of slice) {
    const segLen = f.end - f.start
    out.set(film.source.subarray(f.start, f.end), offset)
    patchMoof(out.subarray(offset, offset + f.moofLen), seq++, originTicks)
    offset += segLen
  }
  return out
}
