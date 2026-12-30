/** The app's start: what it loads, its identity, its connections, its theme, and the waits before anything shows. */
// Every module the app loaded, in the order it always loaded them: a bare import only keeps that order.
import { createNet } from '../runtime/net'
import '../radio-engine'
import '../watch-ui'
import { createPool, switchNet } from '../spaces'
import '../server-settings'
import '../../../shared/voice-switch'
import '../../../shared/spaces'
import { createVoice } from '../runtime/voice/voice'
import '../../../shared/screen-quality'
import '../../../shared/multiscreen'
import '../stream-popout'
import '../runtime/home'
import { loadIdentity } from '../runtime/identity'
import '../runtime/pictures'
import { syncIosAudioSession, setSoundOutput } from '../runtime/sounds'
import { fileExt, type FileRef, isModel3dType, type Channel } from '../../../shared/protocol'
import '../../../shared/emoji-shortcodes'
import '../../../shared/timestamps'
import '../../../shared/webhooks'
import '../../../shared/roles'
import '../roles-ui'
import '../runtime/emoji'
import '../runtime/frecency'
import '../../../shared/home'
import '../../../shared/dm-ui'
import '../../../shared/messages-order'
import '../../../shared/hotkeys'
import '../../../shared/soundbox'
import '../runtime/soundbox'
import '../../../shared/desk'
import '../../../shared/mentions'
import '../../../shared/format'
import '../../../shared/search'
import '../../../shared/routes'
import { el } from '../element'
import { textButton } from '../buttons'
import type { RooftopApi } from '../bridge'
import '../runtime/recorder'
import '../icons'
import '../../../shared/mobile-gestures'
import '../../../shared/faces'
import '../../../shared/invite-door'
import '../../../shared/bookmarks'
import '../../../shared/banners'
import '../../../shared/translate'
import '../../../shared/profiles'
import '../chatstyle-ui'
import '../../../shared/links'
import '../links'
import '../menu'
import '../rec-ui'
import '../feedback'
import '../rate'
import { startViewer } from '../viewer'
import { t, tr } from '../words'
import { type ThemeChoice, normalizeThemeChoice, resolveTheme } from '../themes'
import '../scene'
import { applyAmbiance, asBlob, iconButton, paint, paintStyleButton, reportTelemetry, rooms, showNotice, showNoticeToast, shownRoomId, viewerDeps } from './index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const coreState = {} as {
  dockCamPreviewOn: boolean
  inAppPipDismissedKey: string
  stagedFor: string
  staged: StagedFile[]
}

declare global { interface Window { rooftop: RooftopApi; __rooftop: unknown } }
export const rooftop = window.rooftop
export const $ = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document): T => root.querySelector(s) as T

export const make = el
export const act = (label: string, first: boolean, onClick: () => void): HTMLButtonElement =>
  textButton(first ? 'act first b b-main' : 'act b b-soft', label, onClick)
/** Copy a picture to the OS clipboard as PNG (falling back to its URL when ClipboardItem image write is unavailable). */
export async function copyPicture(src: string, button?: HTMLButtonElement | null): Promise<void> {
  const flashCopied = (): void => {
    showNoticeToast(t.copied)
    if (button && button.isConnected) {
      button.classList.add('copied')
      iconButton(button, 'check', t.copied)
      setTimeout(() => {
        if (!button.isConnected) return
        button.classList.remove('copied')
        iconButton(button, 'copy', t.copyImage)
      }, 1600)
    }
  }
  try {
    let blob: Blob
    if (src.startsWith('data:')) {
      blob = asBlob(src)
    } else {
      const res = await fetch(src)
      if (!res.ok) throw new Error('fetch')
      blob = await res.blob()
    }
    let pngBlob = blob.type === 'image/png' ? blob : null
    if (!pngBlob) {
      const bmp = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = bmp.width
      canvas.height = bmp.height
      canvas.getContext('2d')?.drawImage(bmp, 0, 0)
      bmp.close()
      pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    }
    if (pngBlob && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })])
      flashCopied()
      return
    }
  } catch (error) { console.warn('[copy-image]', error) }
  // Its address, then, when it has one that opens elsewhere.
  if (!/^https?:/.test(src)) { showNotice(tr("Impossible de copier l'image ici", 'Could not copy the image here')); return }
  void rooftop.copy(src)
  flashCopied()
}

/** The picture seen large, kept on this machine: named by the moment, its kind from what it is. */
export async function savePicture(src: string): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>('#viewersave')
  if (button) button.disabled = true
  try {
    let blob: Blob
    if (src.startsWith('data:')) {
      blob = asBlob(src)
    } else {
      try {
        const response = await fetch(src)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        blob = await response.blob()
      } catch (fetchError) {
        console.warn('[save]', fetchError)
        // Open unmodified URL (mutating query params would invalidate presigned URLs).
        if (/^https?:/.test(src)) void rooftop.open(src)
        return
      }
    }
    const kind = ({ 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp' } as Record<string, string>)[blob.type] ?? 'jpg'
    const saved = await rooftop.save(`rooftop-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${kind}`, await blob.arrayBuffer(), blob.type)
    if (saved && button && button.isConnected) {
      iconButton(button, 'check', t.saved)
      setTimeout(() => { if (button.isConnected) iconButton(button, 'download', t.savePicture) }, 1600)
    }
  } catch (error) {
    console.warn('[save]', error)
  } finally {
    if (button && button.isConnected) button.disabled = false
  }
}
/** A non-image file from a conversation, saved with its original filename (or opened externally when saving is unavailable). */
export async function saveAttachment(src: string, name: string, type: string, button?: HTMLButtonElement): Promise<void> {
  if (!rooftop.canSave()) { void rooftop.open(src); return }
  if (button) button.disabled = true
  try {
    const response = await fetch(src)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const saved = await rooftop.save(name, await response.arrayBuffer(), type)
    if (saved && button && button.isConnected) {
      iconButton(button, 'check', t.saved)
      button.classList.add('saved')
      setTimeout(() => {
        if (!button.isConnected) return
        button.classList.remove('saved')
        iconButton(button, 'download', t.downloadFile)
      }, 1800)
    }
  } catch (error) {
    console.warn('[save]', error)
    showNotice(t.fileDownloadFailed)
  } finally {
    if (button && button.isConnected) button.disabled = false
  }
}
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'ogv'])
const AUDIO_EXTENSIONS = new Set(['weba', 'm4a', 'mp3', 'ogg', 'oga', 'opus', 'aac', 'flac', 'wav', 'aif', 'aiff'])
const MODEL_3D_EXTENSIONS = new Set(['glb', 'gltf', 'obj', 'fbx', 'stl', 'usdz', 'ply', '3mf', 'dae', 'blend'])
export const isImageFile = (file: File): boolean => {
  const type = file.type.toLowerCase()
  if (type === 'image/png' || type === 'image/jpeg' || type === 'image/gif' || type === 'image/webp') return true
  if (type.startsWith('image/') && type !== 'image/svg+xml') return true
  // Windows gives a HEIC no type: its name says it is a photo, or it would leave with the place it was taken at.
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'avif'].includes(fileExt(file.name))
}
export const isVideoFile = (file: File): boolean => {
  const type = file.type.toLowerCase()
  if (type.startsWith('video/')) return true
  return VIDEO_EXTENSIONS.has(fileExt(file.name))
}
export const fileKind = (file: Pick<FileRef, 'type' | 'name'>): string => {
  const ext = fileExt(file.name ?? '')
  if (file.type === 'application/pdf' || ext === 'pdf') return 'pdf'
  if (isModel3dType(file.type) || MODEL_3D_EXTENSIONS.has(ext)) return '3d'
  if (ext === 'zip' || ext === 'gz' || ext === 'tgz' || ext === '7z' || file.type.includes('zip') || file.type.includes('gzip')) return 'zip'
  if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') return 'office'
  if (file.type.startsWith('video/') || file.type.startsWith('audio/') || VIDEO_EXTENSIONS.has(ext) || AUDIO_EXTENSIONS.has(ext)) return 'media'
  return 'doc'
}
/** Probe video dimensions, duration, and a small first-frame poster for composer staging (best-effort, non-blocking). */
export function probeVideoMeta(file: File): Promise<{ width: number; height: number; duration: number; poster: string }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'metadata'
    let settled = false
    const finish = (width = 0, height = 0, duration = 0, poster = ''): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.pause()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
      resolve({ width, height, duration, poster })
    }
    const timer = setTimeout(() => finish(video.videoWidth || 0, video.videoHeight || 0, Number.isFinite(video.duration) ? video.duration : 0, ''), 2500)
    let seeking = false
    const captureFrame = (): void => {
      const w = video.videoWidth || 0
      const h = video.videoHeight || 0
      const dur = Number.isFinite(video.duration) ? video.duration : 0
      let poster = ''
      if (w > 0 && h > 0) {
        try {
          const maxSide = 224
          const scale = Math.min(1, maxSide / Math.max(w, h))
          const cw = Math.max(1, Math.round(w * scale))
          const ch = Math.max(1, Math.round(h * scale))
          const canvas = Object.assign(document.createElement('canvas'), { width: cw, height: ch })
          canvas.getContext('2d')?.drawImage(video, 0, 0, cw, ch)
          poster = canvas.toDataURL('image/jpeg', 0.82)
        } catch { /* unsupported codec for canvas frame capture */ }
      }
      finish(w, h, dur, poster)
    }
    video.addEventListener('loadedmetadata', () => {
      const target = Number.isFinite(video.duration) && video.duration > 0.3 ? Math.min(0.8, video.duration * 0.15) : 0
      if (target > 0) {
        seeking = true
        try { video.currentTime = target; return } catch { seeking = false }
      }
      if (video.readyState >= 2) captureFrame()
    }, { once: true })
    video.addEventListener('loadeddata', () => { if (!seeking) captureFrame() }, { once: true })
    video.addEventListener('seeked', captureFrame, { once: true })
    video.addEventListener('error', () => finish(), { once: true })
    video.src = url
  })
}
/** A picture of the text, seen large (src/viewer.ts). */
export const viewer = startViewer(document.getElementById('viewer')!, {
  run: (...asked) => viewerDeps.run(...asked), can: (...asked) => viewerDeps.can(...asked), bytes: (file) => viewerDeps.bytes(file), opened: () => viewerDeps.opened(), failed: (...asked) => viewerDeps.failed(...asked),
})
export const kept = {
  get: (key: string): string => { try { return localStorage.getItem(key) ?? '' } catch { return '' } },
  set: (key: string, value: string): void => { try { localStorage.setItem(key, value) } catch { /* for this launch only */ } },
  drop: (key: string): void => { try { localStorage.removeItem(key) } catch { /* ignore */ } },
}
export const norm = (name: string): string => name.trim().toLowerCase()
const LOBBY_GUIDE_COLLAPSED = 'rooftop.lobby.guide.collapsed'
const HIDE_NON_VIDEO_KEY = 'rooftop.hideNonVideoTiles'
export let hideNonVideoTiles = kept.get(HIDE_NON_VIDEO_KEY) === '1'
coreState.dockCamPreviewOn = false
coreState.inAppPipDismissedKey = ''
export function toggleHideNonVideoTiles(): void {
  hideNonVideoTiles = !hideNonVideoTiles
  kept.set(HIDE_NON_VIDEO_KEY, hideNonVideoTiles ? '1' : '0')
  paint()
}
export function isUniversalLobbyRoom(room: Channel | undefined = rooms().find((r) => r.id === shownRoomId())): boolean {
  return !!room && room.kind === 'voice' && norm(room.name) === 'lobby' && !room.owner
}
export function isLobbyGuideCollapsed(): boolean {
  return kept.get(LOBBY_GUIDE_COLLAPSED) === '1'
}
export function toggleLobbyGuide(): void {
  const next = !isLobbyGuideCollapsed()
  kept.set(LOBBY_GUIDE_COLLAPSED, next ? '1' : '0')
  reportTelemetry('ux_lobby_guide_action', 'toggle_guide')
  paint()
}
/** Files waiting above the text to go out with it (the tray, under « files pasted, dropped or chosen »). */
export interface StagedFile { file: File; url: string; image: boolean; video: boolean; width?: number; height?: number; duration?: number; poster?: string; spoiler?: boolean; alt?: string; hd?: boolean }
coreState.staged = []
/** The conversation the files were put in: another one on screen leaves them behind. */
coreState.stagedFor = ''

/** Palette or the system's, chosen in Settings → Appearance. Obsidian (dark) unless asked: a Linux desktop that states
 *  no preference reads as light, which would have turned everyone light. The sign-in keeps its scene, dark, in all themes. */
export const THEME = 'rooftop.theme'
const lightSystem = matchMedia('(prefers-color-scheme: light)')
export const themeChosen = (): ThemeChoice => normalizeThemeChoice(kept.get(THEME))
export function applyTheme(): void {
  const resolved = resolveTheme(themeChosen(), lightSystem.matches)
  document.documentElement.dataset.theme = resolved.mode
  document.documentElement.dataset.palette = resolved.id
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = resolved.swatch.bg
  try { applyAmbiance() } catch { /* early boot before ambiances module initializes */ }
  try { paintStyleButton() } catch { /* early boot before DOM ready */ }
}
lightSystem.addEventListener('change', applyTheme)
applyTheme()

export const FONT_SIZE = 'rooftop.fontSize'
export const FONT_SIZES = [12, 14, 16, 18, 20] as const
export type FontSizePx = (typeof FONT_SIZES)[number]
export const fontSizeChosen = (): FontSizePx => {
  const n = Number(kept.get(FONT_SIZE))
  return (FONT_SIZES as readonly number[]).includes(n) ? (n as FontSizePx) : 14
}
export function applyFontSize(size: FontSizePx = fontSizeChosen()): void {
  const scale = size / 14
  const root = document.documentElement
  root.style.setProperty('--font-scale', scale.toFixed(4))
  root.style.setProperty('--chat-font-size', `${size}px`)
  root.style.setProperty('--chat-line-height', `${Math.round(size * 1.43)}px`)
}
applyFontSize()

// First launch defaults to open mic with DeepFilterNet3 AI noise filter (voice/state.ts); Push-to-Talk stays 1 click away in Settings.
const identity = await loadIdentity()
/**
 * One connection per space (src/spaces.ts): `net` is the space on screen, `voiceNet` the space one talks in. They are the
 * same connection until one looks at another space; the call stays on its own (E11).
 */
const firstNet = createNet(identity)
// The three last spaces looked at stay connected (the one on screen and two more), and the call's: coming back is at once (E12).
export const spacePool = createPool(() => createNet(identity), 3, firstNet)
export const net = switchNet(firstNet)
export const voiceNet = switchNet(net.current)
export const voice = createVoice(voiceNet)
/** The room our call was last in, kept once it ended: a call that went on on another device of ours is taken back from here. */
export let lastRoomCall: string | null = null
voice.onChange(() => {
  if (voice.channel && !voice.call) lastRoomCall = voice.channel
  syncIosAudioSession(!!voice.channel || !!voice.call)
})
syncIosAudioSession(false)
setSoundOutput(voice.devices.output)
export const addresses = await rooftop.addresses()
// The version, always in sight: bottom right, in the big window, the small one and filling the screen.
$('#corner').textContent = `Rooftop ${addresses.version}`
