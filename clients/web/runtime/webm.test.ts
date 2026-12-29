import { expect, test } from 'bun:test'
import { boundsAfter, cutWebm, joinWebm, readWebm, startAfter, startBefore, type Film, type Packet } from './webm'
import { cleanClipFilename, shouldBufferWebVideoClips, webMemoryTierForGb } from './clip-film'

function film(seconds: number): Film {
  const packets: Packet[] = []
  for (let at = 0; at < seconds * 1000; at += 100) {
    packets.push({ track: 1, at, key: at % 1000 === 0, data: Uint8Array.of(1, at / 100 & 0xFF, at / 100 >> 8) })
  }
  for (let at = 0; at < seconds * 1000; at += 20) {
    packets.push({ track: 2, at, key: true, data: Uint8Array.of(2, at / 20 & 0xFF, at / 20 >> 8) })
  }
  packets.sort((a, z) => a.at - z.at)
  const track = (number: number, type: number): Uint8Array => Uint8Array.of(0xAE, 0x86, 0xD7, 0x81, number, 0x83, 0x81, type)
  return { tracks: [track(1, 1), track(2, 2)], picture: 1, packets, length: seconds * 1000 }
}

test('a cut opens on a key picture and holds that part alone, in time with its sound', () => {
  const whole = film(90)
  const cut = readWebm(cutWebm(whole, 12_400, 40_000))!
  expect(cut.length).toBe(28_000)
  expect(cut.tracks).toEqual(whole.tracks)
  expect(cut.packets).toEqual(
    whole.packets
      .filter((p) => p.at >= 12_000 && p.at < 40_000)
      .map((p) => ({ ...p, at: p.at - 12_000 })),
  )
})

test('one picture a minute, and a cluster that would last too long, keep their times', () => {
  const still = film(70)
  still.packets = still.packets.filter((p) => p.track === 2 || p.at === 0)
  const again = readWebm(cutWebm(still, 0, 70_000))!
  expect(again.packets).toEqual(still.packets)
})

test('what a browser writes as it goes is read: open lengths, non-zero starts, truncated tails', () => {
  const block = (time: number, key: boolean, data: number): number[] => [0xA3, 0x85, 0x81, time >> 8, time & 0xFF, key ? 0x80 : 0, data]
  const bytes = Uint8Array.from([
    0x1A, 0x45, 0xDF, 0xA3, 0x80,
    0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
    0x16, 0x54, 0xAE, 0x6B, 0x88, 0xAE, 0x86, 0xD7, 0x81, 0x01, 0x83, 0x81, 0x01,
    0x1F, 0x43, 0xB6, 0x75, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xE7, 0x82, 0x03, 0xE8,
    ...block(0, false, 7), ...block(40, true, 8),
    0x1F, 0x43, 0xB6, 0x75, 0xFF, 0xE7, 0x82, 0x07, 0xD0,
    0xA0, 0x89, 0xA1, 0x85, 0x81, 0, 0, 0, 9, 0xFB, 0x81, 1,
    0xA3, 0x99, 0x81, 0,
  ])
  const read = readWebm(bytes)!
  expect(read.packets.map((p) => [p.at, p.key, p.data[0]!])).toEqual([[0, true, 8], [960, false, 9]])
  expect(readWebm(Uint8Array.of(0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70))).toBeNull()
  expect(readWebm(new Uint8Array())).toBeNull()
})

test('bounds stay within 5..60s (and 5..30s on low-RAM tier), starting on a key picture', () => {
  const whole = film(90)
  let now = { from: 60_000, to: 90_000 }
  for (const [moved, at] of [['from', 3_333], ['to', 1_000], ['from', 89_000], ['to', 90_000], ['from', 0], ['to', 88_888]] as const) {
    now = boundsAfter(whole, now, moved, at, 60_000)
    const long = now.to - now.from
    expect([moved, at, long >= 5_000 && long <= 60_000, startBefore(whole, now.from) === now.from]).toEqual([moved, at, true, true])
  }
  // Low-RAM 30s tier cap
  let low = { from: 60_000, to: 90_000 }
  for (let at = 0; at <= 90_000; at += 1700) {
    low = boundsAfter(whole, low, 'from', at, 30_000)
    expect(low.to - low.from).toBeGreaterThanOrEqual(5_000)
    expect(low.to - low.from).toBeLessThanOrEqual(30_000)
  }
  expect(startAfter(whole, 1)).toBe(1_000)
})

test('a rolling WebM recording rejoins cleanly at the next cluster from arbitrary byte cuts', () => {
  const cluster = (at: number): number[] => [0x1F, 0x43, 0xB6, 0x75, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xE7, 0x82, at >> 8, at & 0xFF, 0xA3, 0x85, 0x81, 0, 0, 0x80, at / 1000]
  const head = [0x1A, 0x45, 0xDF, 0xA3, 0x80, 0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x16, 0x54, 0xAE, 0x6B, 0x88, 0xAE, 0x86, 0xD7, 0x81, 0x01, 0x83, 0x81, 0x01]
  const later = [...cluster(5000), ...cluster(6000), ...cluster(7000)]
  const seen = (cut: number): number[] => readWebm(joinWebm(Uint8Array.from([...head, ...cluster(1000)]), Uint8Array.from(later.slice(cut))))!.packets.map((p) => p.data[0]!)
  expect(seen(0)).toEqual([5, 6, 7])
  for (let cut = 1; cut <= 23; cut++) expect(seen(cut)).toEqual([6, 7])
})

test('Web video clip privacy gate & RAM tier match Desktop V1 invariants', () => {
  expect(shouldBufferWebVideoClips(false, true, false, false, false)).toBe(false)
  expect(shouldBufferWebVideoClips(true, false, false, false, true)).toBe(false)
  expect(shouldBufferWebVideoClips(true, true, true, false, true)).toBe(false)
  expect(shouldBufferWebVideoClips(true, true, false, false, false)).toBe(true)
  // E2EE call blocks video clip buffer unless explicitly opted in
  expect(shouldBufferWebVideoClips(true, true, false, true, false)).toBe(false)
  expect(shouldBufferWebVideoClips(true, true, false, true, true)).toBe(true)

  expect(webMemoryTierForGb(4).budgetBytes).toBe(32 * 1024 * 1024)
  expect(webMemoryTierForGb(4).longestMs).toBe(30_000)
  expect(webMemoryTierForGb(8).longestMs).toBe(30_000)
  expect(webMemoryTierForGb(16).budgetBytes).toBe(64 * 1024 * 1024)
  expect(webMemoryTierForGb(16).longestMs).toBe(60_000)

  expect(cleanClipFilename('Le saut de Nora', 'mp4')).toBe('Clip - Le saut de Nora.mp4')
  expect(cleanClipFilename('Clip de Nora', 'mp4')).toBe('Clip de Nora.mp4')
  expect(cleanClipFilename('  ', 'webm')).toBe('Clip.webm')
})
