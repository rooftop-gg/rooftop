/**
 * Unified zero-transcode browser clip container layer (fragmented MP4 H.264+AAC preferred, WebM fallback)
 * plus RAM-adaptive budget & privacy gate shared by `recorder.ts` and `clip-cut.ts`.
 */
import {
  CLIP_LONGEST,
  CLIP_SHORTEST,
  cutWebm,
  estimateWebmBytes,
  joinWebm,
  readWebm,
  startAfter as webmStartAfter,
  startBefore as webmStartBefore,
  type Film as WebmFilm,
} from './webm'
import {
  cutMp4,
  estimateMp4Bytes,
  joinMp4,
  mp4StartAfter,
  mp4StartBefore,
  readMp4Film,
} from './mp4-clip'

export const CLIP_SHORTEST_MS = CLIP_SHORTEST
export const CLIP_DEFAULT_MS = 30_000
/** Headroom under 25 MB `UPLOAD_MAX` so AES-256-GCM encryption framing always fits cleanly. */
export const CLIP_MAX_BYTES = 24 * 1024 * 1024

export interface WebMemoryTier {
  lowRam: boolean
  budgetBytes: number
  keptMs: number
  longestMs: number
}

export function webMemoryTierForGb(deviceMemoryGb?: number, isPhone = false): WebMemoryTier {
  const lowRam = isPhone || (typeof deviceMemoryGb === 'number' && deviceMemoryGb > 0 && deviceMemoryGb <= 8)
  return {
    lowRam,
    budgetBytes: lowRam ? 32 * 1024 * 1024 : 64 * 1024 * 1024,
    keptMs: lowRam ? 30_000 : 90_000,
    longestMs: lowRam ? 30_000 : CLIP_LONGEST,
  }
}

export function detectWebMemoryTier(isPhone = false): WebMemoryTier {
  const gb = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory
    : undefined
  return webMemoryTierForGb(gb, isPhone)
}

/**
 * Picks the lightest widely playable MediaRecorder MIME for video clips:
 * prefers H.264 + AAC fragmented MP4 (plays natively on iPhone/Safari, Desktop, Web, Android),
 * falling back to fast VP8/H.264 WebM on browsers without AAC MediaRecorder (e.g. Firefox/Linux Chromium).
 */
export function pickVideoClipMime(
  isSupported: (mime: string) => boolean = (m) =>
    typeof MediaRecorder !== 'undefined' ? MediaRecorder.isTypeSupported(m) : false,
): { mimeType: string; ext: 'mp4' | 'webm' } {
  const candidates: Array<{ mimeType: string; ext: 'mp4' | 'webm' }> = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1.4D401F,mp4a.40.2', ext: 'mp4' },
    { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', ext: 'mp4' },
    { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' },
    { mimeType: 'video/webm;codecs=h264,opus', ext: 'webm' },
    { mimeType: 'video/webm', ext: 'webm' },
  ]
  for (const item of candidates) {
    try { if (isSupported(item.mimeType)) return item } catch { /* ignore */ }
  }
  return { mimeType: '', ext: 'webm' }
}

/** Pure gating helper matching Desktop V1: off by default, never buffers in E2EE unless explicitly enabled. */
export function shouldBufferWebVideoClips(
  enabled: boolean,
  inVoice: boolean,
  isPhone: boolean,
  callIsE2ee: boolean,
  allowInE2ee: boolean,
): boolean {
  return enabled && inVoice && !isPhone && (!callIsE2ee || allowInE2ee)
}

export interface ClipFilm {
  readonly ext: 'mp4' | 'webm'
  readonly mime: string
  readonly length: number
  startBefore(ms: number): number
  startAfter(ms: number): number
  estimateBytes(fromMs: number, toMs: number): number
  cut(fromMs: number, toMs: number): Uint8Array<ArrayBuffer>
}

export function parseClipFilm(bytes: Uint8Array, mime = ''): ClipFilm | null {
  const mp4 = readMp4Film(bytes)
  if (mp4) {
    return {
      ext: 'mp4',
      mime: mime.includes('mp4') ? mime : 'video/mp4',
      length: mp4.length,
      startBefore: (ms) => mp4StartBefore(mp4, ms),
      startAfter: (ms) => mp4StartAfter(mp4, ms),
      estimateBytes: (from, to) => estimateMp4Bytes(mp4, from, to),
      cut: (from, to) => cutMp4(mp4, from, to),
    }
  }
  const webm: WebmFilm | null = readWebm(bytes)
  if (webm) {
    return {
      ext: 'webm',
      mime: mime.includes('webm') ? mime : 'video/webm',
      length: webm.length,
      startBefore: (ms) => webmStartBefore(webm, ms),
      startAfter: (ms) => webmStartAfter(webm, ms),
      estimateBytes: (from, to) => estimateWebmBytes(webm, from, to),
      cut: (from, to) => cutWebm(webm, from, to),
    }
  }
  return null
}

export function joinRollingMedia(began: Uint8Array, tail: Uint8Array, ext: 'mp4' | 'webm'): Uint8Array<ArrayBuffer> {
  return ext === 'mp4' ? joinMp4(began, tail) : joinWebm(began, tail)
}

export function boundsAfterFilm(
  film: ClipFilm,
  now: { from: number; to: number },
  moved: 'from' | 'to',
  at: number,
  maxMs = CLIP_LONGEST,
): { from: number; to: number } {
  const cap = Math.max(CLIP_SHORTEST_MS, maxMs)
  if (moved === 'from') {
    const from = film.startBefore(Math.min(at, Math.max(0, film.length - CLIP_SHORTEST_MS)))
    return { from, to: Math.min(film.length, Math.max(from + CLIP_SHORTEST_MS, Math.min(now.to, from + cap))) }
  }
  const to = Math.max(CLIP_SHORTEST_MS, Math.min(at, film.length))
  const from = Math.max(
    film.startBefore(Math.min(now.from, Math.max(0, to - CLIP_SHORTEST_MS))),
    film.startAfter(Math.max(0, to - cap)),
  )
  return { from: Math.min(from, film.startBefore(Math.max(0, to - CLIP_SHORTEST_MS))), to }
}

/** Clean filename without duplicating a leading `Clip` prefix (matches Desktop V1). */
export function cleanClipFilename(title: string, ext: string): string {
  const clean = title
    .replace(/[^\p{L}\p{N} _'!.-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  const stem = !clean
    ? 'Clip'
    : /^clip(?:$|[\s\-_])/i.test(clean)
      ? clean
      : `Clip - ${clean}`
  return `${stem}.${ext}`
}
