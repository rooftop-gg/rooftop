/**
 * Web video clip trim widget mounted inside `#recmodal` (`data-feature="room.video_clip"`):
 * 10-frame filmstrip scrubber, Start/End sliders clamped to the host RAM tier (30s or 60s),
 * local replay with sound, live estimated file size under the 24 MB chat cap, and zero-transcode export.
 */
import { formatFileSize } from '../../shared/protocol'
import { el as make } from './element'
import { icon } from './icons'
import {
  boundsAfterFilm,
  CLIP_DEFAULT_MS,
  CLIP_MAX_BYTES,
  type ClipFilm,
} from './runtime/clip-film'
import { lang, tr } from './words'

const STRIP = 10

export interface ClipCutHooks {
  film: ClipFilm
  video: HTMLVideoElement
  maxClipMs: number
  chatEncrypted: boolean
  /** Initial selection when reopening a clip from the local library. */
  cut: { from: number; to: number } | null
  keepCut(cut: { from: number; to: number }): void
  onBoundsChange?(state: { from: number; to: number; estimatedBytes: number; overCap: boolean }): void
}

export interface ClipCutter {
  el: HTMLElement
  file(): Uint8Array<ArrayBuffer>
  blob(): Blob
  readonly ext: 'mp4' | 'webm'
  readonly mime: string
  span(): number
  estimatedBytes(): number
  overCap(): boolean
  stop(): void
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

async function drawStrip(src: string, film: ClipFilm, into: HTMLCanvasElement[]): Promise<void> {
  const probe = document.createElement('video')
  probe.muted = true
  probe.preload = 'auto'
  probe.src = src
  const once = (event: string): Promise<unknown> =>
    new Promise((next) => {
      probe.addEventListener(event, next, { once: true })
      setTimeout(next, 2500)
    })
  await once('loadeddata')
  for (const [i, canvas] of into.entries()) {
    if (!canvas.isConnected) break
    probe.currentTime = (film.length * (2 * i + 1)) / (2 * STRIP) / 1000
    await once('seeked')
    try {
      canvas.getContext('2d')?.drawImage(probe, 0, 0, canvas.width, canvas.height)
    } catch { /* ignore transient decode frames */ }
  }
  probe.removeAttribute('src')
  probe.load()
}

export function createClipCut(hooks: ClipCutHooks): ClipCutter {
  const { film, video, maxClipMs } = hooks
  const defaultSpan = Math.min(CLIP_DEFAULT_MS, maxClipMs, film.length)
  let bounds = hooks.cut ?? {
    from: film.startBefore(Math.max(0, film.length - defaultSpan)),
    to: film.length,
  }
  if (bounds.to - bounds.from > maxClipMs) {
    bounds = { ...bounds, from: film.startAfter(Math.max(0, bounds.to - maxClipMs)) }
  }

  const el = make('div', 'clipcut')
  el.dataset.feature = 'room.video_clip'

  const header = make('div', 'clipcut-head')
  const lenGroup = make('div', 'clipcut-len')
  const longEl = make('b', '')
  const sepEl = make('span', 'clipcut-sep', '·')
  const sizeEl = make('span', 'clipcut-size')
  lenGroup.append(longEl, sepEl, sizeEl)
  const rangeHint = make('small', 'clipcut-hint', tr('de 5 à {0} secondes', 'from 5 to {0} seconds').replace('{0}', String(Math.round(maxClipMs / 1000))))
  header.append(lenGroup, rangeHint)

  const strip = make('div', 'clipcut-strip')
  strip.dir = 'ltr'
  const pictures = Array.from({ length: STRIP }, () => {
    const one = make('canvas', '')
    one.width = 128
    one.height = 72
    one.setAttribute('aria-hidden', 'true')
    return one
  })
  const kept = make('i', 'clipcut-kept')
  const range = (name: string): HTMLInputElement => {
    const one = make('input', 'clipcut-bound')
    one.type = 'range'
    one.min = '0'
    one.max = String(film.length)
    one.step = '100'
    one.setAttribute('aria-label', name)
    return one
  }
  const from = range(tr('Début', 'Start at'))
  const to = range(tr('Fin', 'End at'))
  strip.append(...pictures, kept, from, to)

  const said = make('div', 'clipcut-said')
  const starts = make('span', '')
  const ends = make('span', '')
  const again = make('button', 'b b-soft b-sm clipcut-again') as HTMLButtonElement
  again.type = 'button'
  const setAgainLabel = (isPlaying: boolean): void => {
    again.innerHTML = `${icon(isPlaying ? 'pause' : 'play')}<span></span>`
    again.querySelector('span')!.textContent = isPlaying ? tr('Pause', 'Pause') : tr('Lire l\'extrait', 'Play preview')
  }
  setAgainLabel(false)
  said.append(starts, again, ends)

  const about = make('p', 'clipcut-about', hooks.chatEncrypted
    ? tr(
        'Le clip contient aussi les voix de l\'appel. Envoyé ici, il est chiffré de bout en bout comme ce salon.',
        'The clip also holds the voices of the call. Sent here, it is end-to-end encrypted like this chat.',
      )
    : tr(
        'Le clip contient aussi les voix de l\'appel. Envoyé dans le chat, il suit exactement la confidentialité du salon.',
        'The clip also holds the voices of the call. Sent in chat, it uses the exact same privacy as images and videos.',
      ))

  el.append(header, strip, said, about)

  const playing = (): boolean => !video.paused && !video.ended
  const stop = (): void => {
    video.pause()
    setAgainLabel(false)
  }
  const play = (): void => {
    video.currentTime = bounds.from / 1000
    void video.play().then(() => setAgainLabel(true)).catch(() => setAgainLabel(false))
  }

  const paint = (): void => {
    const span = Math.max(0, bounds.to - bounds.from)
    const est = film.estimateBytes(bounds.from, bounds.to)
    const over = est > CLIP_MAX_BYTES
    const pct = (ms: number): string => `${((ms / Math.max(1, film.length)) * 100).toFixed(2)}%`
    kept.style.left = pct(bounds.from)
    kept.style.right = pct(Math.max(0, film.length - bounds.to))
    from.value = String(bounds.from)
    to.value = String(bounds.to)
    longEl.textContent = tr('Durée du clip : {0} s', 'Clip length: {0} s').replace('{0}', String(Math.max(1, Math.ceil(span / 1000))))
    sizeEl.textContent = `~${formatFileSize(est, lang)}`
    sizeEl.classList.toggle('over', over)
    starts.textContent = `${tr('Début', 'Start at')} ${clock(bounds.from)}`
    ends.textContent = `${tr('Fin', 'End at')} ${clock(bounds.to)}`
    hooks.onBoundsChange?.({ from: bounds.from, to: bounds.to, estimatedBytes: est, overCap: over })
  }

  const moved = (which: 'from' | 'to', at: number): void => {
    bounds = boundsAfterFilm(film, bounds, which, at, maxClipMs)
    stop()
    video.currentTime = (which === 'from' ? bounds.from : Math.max(bounds.from, bounds.to - 50)) / 1000
    paint()
  }

  from.addEventListener('input', () => moved('from', Number(from.value)))
  to.addEventListener('input', () => moved('to', Number(to.value)))
  for (const one of [from, to]) one.addEventListener('change', () => hooks.keepCut(bounds))
  from.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowUp') return
    ev.preventDefault()
    moved('from', film.startAfter(bounds.from + 1))
    hooks.keepCut(bounds)
  })
  strip.addEventListener('click', (ev) => {
    if (ev.target instanceof HTMLInputElement) return
    const box = strip.getBoundingClientRect()
    const at = ((ev.clientX - box.left) / Math.max(1, box.width)) * film.length
    moved(Math.abs(at - bounds.from) <= Math.abs(at - bounds.to) ? 'from' : 'to', at)
    hooks.keepCut(bounds)
  })
  again.addEventListener('click', () => { if (playing()) stop(); else play() })
  video.addEventListener('click', () => { if (playing()) stop(); else play() })
  video.addEventListener('timeupdate', () => {
    if (playing() && video.currentTime * 1000 >= bounds.to) {
      stop()
      video.currentTime = bounds.from / 1000
    }
  })
  video.addEventListener('ended', stop)
  video.addEventListener('loadedmetadata', () => { video.currentTime = bounds.from / 1000 }, { once: true })

  paint()
  requestAnimationFrame(() => void drawStrip(video.src, film, pictures))

  return {
    el,
    ext: film.ext,
    mime: film.mime,
    file: () => film.cut(bounds.from, bounds.to),
    blob: () => new Blob([film.cut(bounds.from, bounds.to)], { type: film.mime }),
    span: () => Math.max(0, bounds.to - bounds.from),
    estimatedBytes: () => film.estimateBytes(bounds.from, bounds.to),
    overCap: () => film.estimateBytes(bounds.from, bounds.to) > CLIP_MAX_BYTES,
    stop,
  }
}
