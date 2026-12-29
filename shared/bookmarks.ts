/**
 * Pure helpers for personal message bookmarks, unified inbox,
 * voice note naming/formatting, audio playback speed cycling,
 * and channel keyboard navigation.
 */

export const BOOKMARKS_MAX = 100
export const VOICE_NOTE_MAX_SECS = 120

export interface BookmarkItem {
  spaceBase: string
  channelId: string
  channelName: string
  msgId: number
  author: string
  text: string
  at: number
  isDm?: boolean
}

export const AUDIO_PLAYBACK_RATES = [1, 1.5, 2] as const
export type AudioPlaybackRate = (typeof AUDIO_PLAYBACK_RATES)[number]

/** Cycle inline audio playback speed: 1x -> 1.5x -> 2x -> 1x. */
export function nextAudioPlaybackRate(current: number): AudioPlaybackRate {
  if (Math.abs(current - 1) < 0.05) return 1.5
  if (Math.abs(current - 1.5) < 0.05) return 2
  return 1
}

/** Compact pill label for audio playback speed. */
export function formatPlaybackRate(rate: number): string {
  if (Math.abs(rate - 1.5) < 0.05) return '1.5x'
  if (Math.abs(rate - 2) < 0.05) return '2x'
  return '1x'
}

/** Format elapsed recording duration in `m:ss` (clamped at 0..VOICE_NOTE_MAX_SECS). */
export function formatVoiceDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.min(VOICE_NOTE_MAX_SECS, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0)))
  const mins = Math.floor(clamped / 60)
  const secs = clamped % 60
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`
}

/** Deterministic voice message filename: `vocal-YYYYMMDD-HHMMSS.<ext>`. */
export function voiceNoteFileName(date: Date, ext: string): string {
  const pad = (n: number): string => (n < 10 ? `0${n}` : String(n))
  const yyyy = date.getFullYear()
  const mm = pad(date.getMonth() + 1)
  const dd = pad(date.getDate())
  const hh = pad(date.getHours())
  const mi = pad(date.getMinutes())
  const ss = pad(date.getSeconds())
  const cleanExt = ext.replace(/^\.+/, '').toLowerCase() || 'webm'
  return `vocal-${yyyy}${mm}${dd}-${hh}${mi}${ss}.${cleanExt}`
}

function cleanBookmarkText(raw: string, maxLen: number): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  if (trimmed.length <= maxLen) return trimmed
  return `${trimmed.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

export function bookmarkKey(spaceBase: string, channelId: string, msgId: number): string {
  return `${spaceBase.trim().toLowerCase()}|${channelId.trim()}|${Math.trunc(msgId)}`
}

export function isBookmarked(
  list: readonly BookmarkItem[],
  spaceBase: string,
  channelId: string,
  msgId: number,
): boolean {
  const key = bookmarkKey(spaceBase, channelId, msgId)
  return list.some((b) => bookmarkKey(b.spaceBase, b.channelId, b.msgId) === key)
}

/** Add bookmark if absent (newest first, capped to BOOKMARKS_MAX) or remove if present. */
export function toggleBookmark(
  list: readonly BookmarkItem[],
  item: BookmarkItem,
): { items: BookmarkItem[]; added: boolean } {
  const key = bookmarkKey(item.spaceBase, item.channelId, item.msgId)
  if (list.some((b) => bookmarkKey(b.spaceBase, b.channelId, b.msgId) === key)) {
    return {
      items: list.filter((b) => bookmarkKey(b.spaceBase, b.channelId, b.msgId) !== key),
      added: false,
    }
  }
  const normalized: BookmarkItem = {
    spaceBase: item.spaceBase.trim(),
    channelId: item.channelId.trim(),
    channelName: cleanBookmarkText(item.channelName || 'salon', 80),
    msgId: Math.trunc(item.msgId),
    author: cleanBookmarkText(item.author || '?', 64),
    text: cleanBookmarkText(item.text || '', 240),
    at: Number.isFinite(item.at) && item.at > 0 ? Math.trunc(item.at) : Date.now(),
    ...(item.isDm ? { isDm: true } : {}),
  }
  const next = [normalized, ...list].slice(0, BOOKMARKS_MAX)
  return { items: next, added: true }
}

export function removeBookmark(
  list: readonly BookmarkItem[],
  spaceBase: string,
  channelId: string,
  msgId: number,
): BookmarkItem[] {
  const key = bookmarkKey(spaceBase, channelId, msgId)
  return list.filter((b) => bookmarkKey(b.spaceBase, b.channelId, b.msgId) !== key)
}

/** Validate, deduplicate, and bound bookmarks loaded from storage. */
export function parseBookmarks(raw: unknown): BookmarkItem[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: BookmarkItem[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const spaceBase = typeof rec.spaceBase === 'string' ? rec.spaceBase.trim() : ''
    const channelId = typeof rec.channelId === 'string' ? rec.channelId.trim() : ''
    const msgId = typeof rec.msgId === 'number' && Number.isFinite(rec.msgId) ? Math.trunc(rec.msgId) : 0
    if (!channelId || msgId <= 0) continue
    const key = bookmarkKey(spaceBase, channelId, msgId)
    if (seen.has(key)) continue
    seen.add(key)
    const channelName = typeof rec.channelName === 'string' ? cleanBookmarkText(rec.channelName, 80) : channelId
    const author = typeof rec.author === 'string' ? cleanBookmarkText(rec.author, 64) : '?'
    const text = typeof rec.text === 'string' ? cleanBookmarkText(rec.text, 240) : ''
    const at = typeof rec.at === 'number' && Number.isFinite(rec.at) && rec.at > 0 ? Math.trunc(rec.at) : 0
    const isDm = rec.isDm === true
    out.push({
      spaceBase,
      channelId,
      channelName: channelName || channelId,
      msgId,
      author: author || '?',
      text,
      at,
      ...(isDm ? { isDm: true } : {}),
    })
    if (out.length >= BOOKMARKS_MAX) break
  }
  return out
}

/**
 * Pick the previous (-1) or next (+1) channel id in the current server's ordered channel list,
 * wrapping cleanly at the ends. Returns null when there are fewer than 2 channels (or 0).
 */
export function adjacentChannelId(
  ids: readonly string[],
  currentId: string | null | undefined,
  delta: -1 | 1,
): string | null {
  if (ids.length === 0) return null
  if (!currentId) return delta > 0 ? ids[0]! : ids[ids.length - 1]!
  const idx = ids.indexOf(currentId)
  if (idx < 0) return delta > 0 ? ids[0]! : ids[ids.length - 1]!
  if (ids.length === 1) return null
  const next = (idx + delta + ids.length) % ids.length
  return ids[next] ?? null
}
