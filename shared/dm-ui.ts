/** Pure helpers for 1-on-1 DM reading layout, long-message folding, and DM info panel data extraction. */
import type { Note } from './home'

export const DM_INFO_AUTO_MIN_VP = 1600
export const DM_INFO_DOCK_MIN_VP = 1040
export const LONG_MSG_WRAP_COLS = 72
export const LONG_MSG_FOLD_LINES = 14
export const LONG_MSG_FOLD_CHARS = 850

/** Effective visibility of the collapsible 1-on-1 DM right info panel. */
export function dmInfoEffectiveOpen(pref: string | null | undefined, viewportWidth: number): boolean {
  if (pref === '1') return true
  if (pref === '0') return false
  return viewportWidth >= DM_INFO_AUTO_MIN_VP
}

/**
 * The pill at the end of a group's line in Messages shows only unread messages, never member count
 * (which stays in the subtitle below the group name so it is not mistaken for notifications).
 */
export function groupRowPill(unread: number, marksOn: boolean): string | null {
  if (!marksOn || !(unread > 0)) return null
  return unread > 99 ? '99+' : String(unread)
}

/** Estimate visual wrapped line count at `cols` characters per line. */
export function estimateMessageLines(text: string, cols = LONG_MSG_WRAP_COLS): number {
  const width = Math.max(1, cols)
  let total = 0
  for (const line of text.split('\n')) {
    const chars = [...line].length
    total += chars === 0 ? 1 : Math.ceil(chars / width)
  }
  return total
}

/** Decide whether a message text is long enough to offer a non-destructive "Show more" fold. */
export function longMessageStats(text: string): { collapsible: boolean; lines: number } {
  const trimmed = text.trim()
  if (!trimmed) return { collapsible: false, lines: 0 }
  const lines = estimateMessageLines(trimmed, LONG_MSG_WRAP_COLS)
  const chars = [...trimmed].length
  const collapsible = lines > LONG_MSG_FOLD_LINES || chars > LONG_MSG_FOLD_CHARS
  return { collapsible, lines: collapsible ? Math.max(lines, LONG_MSG_FOLD_LINES + 1) : lines }
}

export interface DmSharedImage {
  id: string
  url: string
}

export interface DmSharedFile {
  id: string
  name: string
  size?: number
  type: string
  url: string
}

export interface DmSharedLink {
  url: string
  host: string
}

export interface DmSharedItems {
  images: DmSharedImage[]
  files: DmSharedFile[]
  links: DmSharedLink[]
}

/** Extract real shared images/GIFs, files, and deduplicated external links from loaded DM notes (newest first). */
export function collectDmSharedItems(
  notes: readonly Note[],
  fileUrl: (id: string) => string,
  gifIn: (text: string) => string | undefined,
  stripInvites: (text: string) => string,
): DmSharedItems {
  const images: DmSharedImage[] = []
  const files: DmSharedFile[] = []
  const links: DmSharedLink[] = []
  const seenUrls = new Set<string>()
  const seenImgs = new Set<string>()

  for (let i = notes.length - 1; i >= 0; i -= 1) {
    const note = notes[i]!
    const noteFiles = note.files ?? []
    for (let j = noteFiles.length - 1; j >= 0; j -= 1) {
      const f = noteFiles[j]!
      const url = fileUrl(f.id)
      if (f.type.startsWith('image/')) {
        if (images.length < 12 && !seenImgs.has(url)) {
          seenImgs.add(url)
          images.push({ id: f.id, url })
        }
      } else if (files.length < 8) {
        files.push({
          id: f.id,
          name: f.name || f.id,
          size: f.size,
          type: f.type,
          url,
        })
      }
    }
    if (note.text) {
      const gif = gifIn(note.text)
      if (gif) {
        if (images.length < 12 && !seenImgs.has(gif)) {
          seenImgs.add(gif)
          images.push({ id: `gif-${note.id}`, url: gif })
        }
      } else {
        const clean = stripInvites(note.text)
        for (const tok of clean.split(/\s+/)) {
          if (links.length >= 8) break
          const raw = tok.replace(/^<+|>+$/g, '')
          if (!/^https?:\/\//i.test(raw)) continue
          const cleaned = raw.replace(/[.,)\];!]+$/, '')
          if (!cleaned || gifIn(cleaned)) continue
          try {
            const parsed = new URL(cleaned)
            if (!seenUrls.has(cleaned)) {
              seenUrls.add(cleaned)
              links.push({ url: cleaned, host: parsed.hostname.replace(/^www\./i, '') })
            }
          } catch {
            // Skip malformed URLs
          }
        }
      }
    }
    if (images.length >= 12 && files.length >= 8 && links.length >= 8) break
  }

  return { images, files, links }
}
