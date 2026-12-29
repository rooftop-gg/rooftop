/**
 * Zero-transcode WebM packet reader & keyframe-aligned cutter for browser MediaRecorder clips.
 * Reads live streaming EBML clusters (even open-length clusters without Duration/Cues) and writes
 * a clean, seekable WebM with exact Duration and Cues index without ever re-encoding video/audio.
 */

export interface Packet { track: number; at: number; key: boolean; data: Uint8Array }
export interface Film {
  /** Each TrackEntry as emitted by the browser. */
  tracks: Uint8Array[]
  picture: number
  /** Packets sorted by timestamp, shifted so the first video keyframe starts at 0 ms. */
  packets: Packet[]
  length: number
}

const SEGMENT = 0x18538067, CLUSTER = 0x1F43B675, INFO = 0x1549A966, TRACKS = 0x1654AE6B, GROUP = 0xA0
const INSIDE = new Set([SEGMENT, CLUSTER, INFO, TRACKS, GROUP])
/** SimpleBlock timestamps are signed 16-bit ms offsets relative to cluster timecode. */
const CLUSTER_MOST = 30_000

function element(b: Uint8Array, at: number): { id: number; body: number; end: number } | null {
  const idBytes = Math.clz32(b[at] ?? 0) - 23
  if (idBytes > 4 || at + idBytes >= b.length) return null
  let id = 0
  for (let i = 0; i < idBytes; i++) id = id * 256 + b[at + i]!
  const from = at + idBytes, first = b[from]!
  const sizeBytes = Math.clz32(first) - 23
  if (sizeBytes > 8 || from + sizeBytes > b.length) return null
  let size = first & (0xFF >> sizeBytes), open = size === (0xFF >> sizeBytes)
  for (let i = 1; i < sizeBytes; i++) { size = size * 256 + b[from + i]!; open &&= b[from + i] === 0xFF }
  const body = from + sizeBytes
  return { id, body, end: open ? b.length : body + size }
}

const uint = (b: Uint8Array, from: number, to: number): number => {
  let n = 0
  for (let i = from; i < to; i++) n = n * 256 + b[i]!
  return n
}

export function readWebm(b: Uint8Array): Film | null {
  if (uint(b, 0, 4) !== 0x1A45DFA3) return null
  const tracks: Uint8Array[] = []
  const packets: Packet[] = []
  let picture = 0, scale = 1_000_000, cluster = 0
  for (let at = 0; at < b.length;) {
    const one = element(b, at)
    if (!one) break
    const { id, body, end } = one
    if (INSIDE.has(id)) { at = body; continue }
    if (end > b.length) break
    if (id === 0x2AD7B1) scale = uint(b, body, end)
    else if (id === 0xE7) cluster = uint(b, body, end)
    else if (id === 0xAE) {
      let number = 0, type = 0
      for (let i = body; i < end;) {
        const part = element(b, i)
        if (!part || part.end > end) break
        if (part.id === 0xD7) number = uint(b, part.body, part.end)
        if (part.id === 0x83) type = uint(b, part.body, part.end)
        i = part.end
      }
      if (type === 1) picture = number
      tracks.push(b.subarray(at, end))
    } else if (id === 0xA3 || id === 0xA1) {
      const track = b[body]! & 0x7F, flags = b[body + 3]!
      if (!(b[body]! & 0x80) || flags & 0x06) return null
      const time = (((b[body + 1]! << 8) | b[body + 2]!) << 16) >> 16
      packets.push({
        track,
        at: Math.round((cluster + time) * scale / 1e6),
        key: id === 0xA1 || !!(flags & 0x80),
        data: b.subarray(body + 4, end),
      })
    } else if (id === 0xFB && packets.length) packets[packets.length - 1]!.key = false
    at = end
  }
  const first = packets.find((p) => p.track === picture && p.key)
  if (!picture || !first) return null
  const zero = first.at
  const kept = packets
    .filter((p) => p.at >= zero)
    .map((p) => ({ ...p, at: p.at - zero }))
    .sort((a, z) => a.at - z.at)
  return { tracks, picture, packets: kept, length: kept[kept.length - 1]!.at + 20 }
}

function firstCluster(b: Uint8Array): number {
  for (let at = 0; at + 4 < b.length; at++) {
    if (b[at] !== 0x1F || uint(b, at, at + 4) !== CLUSTER) continue
    const one = element(b, at)
    if (one && b[one.body] === 0xE7) return at
  }
  return b.length
}

/** Splices the EBML/Tracks header from the first chunk with the next clean Cluster in the tail. */
export function joinWebm(began: Uint8Array, since: Uint8Array): Uint8Array<ArrayBuffer> {
  const head = began.subarray(0, firstCluster(began))
  const rest = since.subarray(firstCluster(since))
  const whole = new Uint8Array(head.length + rest.length)
  whole.set(head)
  whole.set(rest, head.length)
  return whole
}

export function startBefore(film: Film, ms: number): number {
  let start = 0
  for (const p of film.packets) {
    if (p.at > ms) break
    if (p.key && p.track === film.picture) start = p.at
  }
  return start
}

export const startAfter = (film: Film, ms: number): number =>
  film.packets.find((p) => p.key && p.track === film.picture && p.at >= ms)?.at ?? startBefore(film, ms)

export const CLIP_SHORTEST = 5_000
export const CLIP_LONGEST = 60_000

export function boundsAfter(
  film: Film,
  now: { from: number; to: number },
  moved: 'from' | 'to',
  at: number,
  maxMs = CLIP_LONGEST,
): { from: number; to: number } {
  const cap = Math.max(CLIP_SHORTEST, maxMs)
  if (moved === 'from') {
    const from = startBefore(film, Math.min(at, Math.max(0, film.length - CLIP_SHORTEST)))
    return { from, to: Math.min(film.length, Math.max(from + CLIP_SHORTEST, Math.min(now.to, from + cap))) }
  }
  const to = Math.max(CLIP_SHORTEST, Math.min(at, film.length))
  const from = Math.max(
    startBefore(film, Math.min(now.from, Math.max(0, to - CLIP_SHORTEST))),
    startAfter(film, Math.max(0, to - cap)),
  )
  return { from: Math.min(from, startBefore(film, Math.max(0, to - CLIP_SHORTEST))), to }
}

export function estimateWebmBytes(film: Film, from: number, to: number): number {
  const start = startBefore(film, from), end = Math.min(to, film.length)
  let total = 2048
  for (const t of film.tracks) total += t.length
  for (const p of film.packets) {
    if (p.at < start) continue
    if (p.at >= end) break
    total += p.data.length + 14
  }
  return total
}

class Bytes {
  parts: Uint8Array[] = []
  size = 0
  push(...parts: Uint8Array[]): void { for (const part of parts) { this.parts.push(part); this.size += part.length } }
  put(id: number, content: Bytes | Uint8Array | string): this {
    const inside = typeof content === 'string' ? new TextEncoder().encode(content) : content
    const size = inside instanceof Bytes ? inside.size : inside.length
    const head: number[] = []
    for (let shift = 24; shift >= 0; shift -= 8) { const byte = (id >>> shift) & 0xFF; if (byte || head.length) head.push(byte) }
    head.push(0x04, (size / 2 ** 32) & 0xFF, (size >>> 24) & 0xFF, (size >>> 16) & 0xFF, (size >>> 8) & 0xFF, size & 0xFF)
    this.push(Uint8Array.from(head))
    if (inside instanceof Bytes) this.push(...inside.parts)
    else this.push(inside)
    return this
  }
  uint(id: number, n: number): this {
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setBigUint64(0, BigInt(n))
    return this.put(id, bytes)
  }
  whole(): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(this.size)
    let at = 0
    for (const part of this.parts) { out.set(part, at); at += part.length }
    return out
  }
}

export function cutWebm(film: Film, from: number, to: number): Uint8Array<ArrayBuffer> {
  const start = startBefore(film, from), end = Math.min(to, film.length)
  const kept = film.packets.filter((p) => p.at >= start && p.at < end)
  const length = new Uint8Array(8)
  new DataView(length.buffer).setFloat64(0, Math.max(20, end - start))
  const tracks = new Bytes()
  tracks.push(...film.tracks)
  const body = new Bytes()
    .put(INFO, new Bytes().uint(0x2AD7B1, 1_000_000).put(0x4489, length).put(0x4D80, 'Rooftop').put(0x5741, 'Rooftop'))
    .put(TRACKS, tracks)
  const index = new Bytes()
  for (let i = 0; i < kept.length;) {
    const opens = kept[i]!, at = opens.at - start
    const cluster = new Bytes().uint(0xE7, at)
    if (opens.track === film.picture && opens.key) {
      index.put(0xBB, new Bytes().uint(0xB3, at).put(0xB7, new Bytes().uint(0xF7, film.picture).uint(0xF1, body.size)))
    }
    do {
      const p = kept[i]!, time = p.at - opens.at
      const block = new Bytes()
      block.push(Uint8Array.of(0x80 | p.track, time >> 8, time & 0xFF, p.key || p.track !== film.picture ? 0x80 : 0), p.data)
      cluster.put(0xA3, block)
      i += 1
    } while (i < kept.length && kept[i]!.at - opens.at < CLUSTER_MOST && !(kept[i]!.key && kept[i]!.track === film.picture))
    body.put(CLUSTER, cluster)
  }
  body.put(0x1C53BB6B, index)
  return new Bytes()
    .put(0x1A45DFA3, new Bytes().uint(0x4286, 1).uint(0x42F7, 1).uint(0x42F2, 4).uint(0x42F3, 8).put(0x4282, 'webm').uint(0x4287, 4).uint(0x4285, 2))
    .put(SEGMENT, body)
    .whole()
}
