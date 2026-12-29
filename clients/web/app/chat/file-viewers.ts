/** What the conversation opens large, and what the viewer's buttons do with it. The window itself is src/viewer.ts. */
import { fileExt } from '../../../../shared/protocol'
import { t, tr } from '../../words'
import type { ViewerDeps, ViewerFile } from '../../viewer'
import { albumOf } from '../../viewer-moves'
import { copyPicture, rooftop, saveAttachment, savePicture, viewer } from '../core'
import '../shell'
import { DECRYPTING_URL, iconButton, PREVIEW_TEXT_EXTS, reportError, showNotice, showNoticeToast } from '../index'

export function canPreviewFile(name: string, type: string): 'pdf' | 'text' | null {
  const mime = (type || '').toLowerCase()
  const ext = fileExt(name)
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (mime.startsWith('text/') || mime === 'application/json' || PREVIEW_TEXT_EXTS.has(ext)) return 'text'
  return null
}
export function pauseOtherMedia(except?: HTMLMediaElement): void {
  for (const el of document.querySelectorAll<HTMLMediaElement>(':is(#lines, .dmd-out) .mediacard :is(video, audio)')) {
    if (el !== except && !el.paused) el.pause()
  }
}

/** The address that makes the server send a file to keep. One deciphered here has none: it is already on this machine. */
export const downloadUrl = (url: string): string => /^https?:/.test(url) ? `${url}${url.includes('?') ? '&' : '?'}download=1` : url

/** A file of the conversation as the viewer takes it, read on what the line shows. */
function shown(node: HTMLElement): ViewerFile & { hidden: boolean } {
  const { fileUrl, fileName, fileType = '', fileSize } = node.dataset
  const source = node.querySelector('video') ?? undefined
  const kind = node instanceof HTMLImageElement ? 'image' : source ? 'video' : canPreviewFile(fileName ?? '', fileType) ?? 'text'
  const url = node instanceof HTMLImageElement ? node.src : fileUrl!
  return { kind, url, name: fileName, type: fileType, size: fileSize, source, poster: source?.poster || undefined, hidden: url === DECRYPTING_URL || !!node.closest('.att-spoiler') }
}
/** Opens a picture, a video or a document of a message; pictures and videos bring the others of the same message along. */
export function openLarge(node: HTMLElement): void {
  const opened = shown(node)
  if (opened.url === DECRYPTING_URL) { showNotice(tr('Déchiffrement en cours, réessaie dans un instant', 'Still decrypting, try again in a moment')); return }
  const line = node.closest('p[data-message]')
  if (!line || (opened.kind !== 'image' && opened.kind !== 'video')) { viewer.open(opened); return }
  const nodes = [...line.querySelectorAll<HTMLElement>('.pic, .mediacard.video')], all = nodes.map((one) => (one === node ? opened : shown(one)))
  const { files, at } = albumOf(all, opened)
  viewer.open(files, at)
}

/** The last file read, kept until another one is: copying, saving and sharing it do not download it again. */
let kept: { url: string; blob: Promise<Blob> } | null = null
function blobOf(url: string): Promise<Blob> {
  if (kept?.url === url) return kept.blob
  const blob = fetch(url).then((answer) => { if (!answer.ok) throw new Error(`HTTP ${answer.status}`); return answer.blob() })
  kept = { url, blob }
  blob.catch(() => { if (kept?.blob === blob) kept = null })
  return blob
}
const nameOf = (file: ViewerFile, type: string): string =>
  file.name || `rooftop.${({ 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'video/mp4': 'mp4' } as Record<string, string>)[type] ?? 'png'}`

async function share(file: ViewerFile): Promise<void> {
  try {
    const blob = await blobOf(file.url), type = file.type || blob.type
    const done = await rooftop.share(new File([blob], nameOf(file, type), { type }))
    // A long file outlives the press that asked for it: it is here now, the next press shares it at once.
    if (done === 'again') showNoticeToast(tr('Le fichier est prêt : appuie encore sur Partager', 'The file is ready: press Share again'))
    else if (done === 'refused') showNotice(tr('Impossible de partager ce fichier ici, télécharge-le', 'This file cannot be shared from here, download it'))
  } catch (error) {
    reportError('viewer', error)
    showNotice(t.fileDownloadFailed)
  }
}
export const viewerDeps: ViewerDeps = {
  opened: () => pauseOtherMedia(),
  // Its kind alone: neither its name nor its address leaves this machine.
  failed: (file, error) => reportError('viewer', `${file.kind}: ${error instanceof Error ? error.message : 'not shown'}`),
  bytes: async (file) => (await blobOf(file.url)).arrayBuffer(),
  can(what, file) {
    if (what === 'save') return rooftop.canSave()
    if (what === 'share') return rooftop.canShare(nameOf(file, file.type || 'image/png'), file.type || (file.kind === 'image' ? 'image/png' : ''))
    // Deciphered here, a picture has no address another tab could open. A document is opened from what was read.
    if (what === 'open') return file.kind === 'pdf' || file.kind === 'text' || /^https?:/.test(file.url)
    return true
  },
  run(what, file, button, text) {
    if (what === 'share') void share(file)
    else if (what === 'save') void (file.kind === 'image' && !file.name ? savePicture(file.url) : saveAttachment(downloadUrl(file.url), nameOf(file, file.type ?? ''), file.type ?? '', button))
    else if (what === 'open') {
      if (file.kind === 'image' || file.kind === 'video') void rooftop.open(file.url)
      else void blobOf(file.url).then(async (blob) => rooftop.openFile(nameOf(file, blob.type), await blob.arrayBuffer(), file.type)).catch(() => showNotice(t.fileDownloadFailed))
    } else if (text === undefined) void copyPicture(file.url, button)
    else void rooftop.copy(text).then(() => {
      iconButton(button, 'check', t.copied)
      setTimeout(() => iconButton(button, 'copy', t.copyText), 1500)
    })
  },
}
