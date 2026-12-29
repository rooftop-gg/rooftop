/** Pure, DOM-free helpers for Rooftop meeting recording & instant moment clipping. */

export type ClipSeconds = 15 | 30 | 60

export interface MomentMark {
  id: string
  atMs: number
  label: string
  speakers: string[]
}

export function pickRecorderMime(
  hasVideo: boolean,
  isSupported: (mime: string) => boolean = (m) =>
    typeof globalThis !== 'undefined' && typeof (globalThis as { MediaRecorder?: { isTypeSupported(t: string): boolean } }).MediaRecorder !== 'undefined'
      ? (globalThis as unknown as { MediaRecorder: { isTypeSupported(t: string): boolean } }).MediaRecorder.isTypeSupported(m)
      : false,
): { mimeType: string; ext: 'webm' | 'mp4' | 'weba' | 'm4a' } {
  const candidates: Array<{ mimeType: string; ext: 'webm' | 'mp4' | 'weba' | 'm4a' }> = hasVideo
    ? [
        { mimeType: 'video/webm;codecs=vp9,opus', ext: 'webm' },
        { mimeType: 'video/webm;codecs=vp8,opus', ext: 'webm' },
        { mimeType: 'video/webm;codecs=h264,opus', ext: 'webm' },
        { mimeType: 'video/webm', ext: 'webm' },
        { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
        { mimeType: 'video/mp4', ext: 'mp4' },
      ]
    : [
        { mimeType: 'audio/webm;codecs=opus', ext: 'weba' },
        { mimeType: 'audio/webm', ext: 'weba' },
        { mimeType: 'audio/mp4;codecs=mp4a.40.2', ext: 'm4a' },
        { mimeType: 'audio/mp4', ext: 'm4a' },
      ]
  for (const item of candidates) {
    try { if (isSupported(item.mimeType)) return item } catch { /* ignore */ }
  }
  return { mimeType: '', ext: hasVideo ? 'webm' : 'weba' }
}

export function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/** A video clip has a start and an end to choose, in « Faire un clip »; a sound or a recorded call only plays, from the library. */
export const isVideoClip = (one: { kind: 'recording' | 'clip'; hasVideo: boolean }): boolean => one.kind === 'clip' && one.hasVideo

/** What the Studio wrote beside a recording, before it left. */
export interface SavedText {
  title: string
  recap?: string
  transcript?: string
  marks?: readonly MomentMark[]
}

export const hasSavedText = (one: SavedText): boolean => !!(one.recap?.trim() || one.transcript?.trim() || one.marks?.length)

/** The summary, the marked moments and the transcript of a recording, in one text file. */
export function formatSavedText(one: SavedText, heads: { recap: string; marks: string; transcript: string }): string {
  const marks = (one.marks ?? []).map((mark) => `- ${formatClock(mark.atMs)}  ${mark.label}${mark.speakers.length ? ` (${mark.speakers.join(', ')})` : ''}`).join('\n')
  const part = (head: string, text = ''): string[] => text.trim() ? [`## ${head}`, text.trim()] : []
  return `${[`# ${one.title}`, ...part(heads.recap, one.recap), ...part(heads.marks, marks), ...part(heads.transcript, one.transcript)].join('\n\n')}\n`
}

export function buildRecordingFilename(title: string, ext: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'rooftop-clip'
  return `${slug}.${ext}`
}
