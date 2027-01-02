/** Framing one's own photo, inside the profile card: dragged and zoomed there, with how it will look beside. */
import { plainGlyphButton, textButton } from '../../buttons'
import { square } from '../../runtime/pictures'
import { computeCropRect, renderCroppedBlob, CROP_MAX_ZOOM, CROP_MIN_ZOOM, CROP_STAGE_SIZE } from '../../server-settings'
import { t } from '../../words'
import { make } from '../core'
import { applyMyPhoto, friendsProfileState, home, pickPicture, showNoticeToast, tr } from '../index'

/** The picture being framed: it outlives a redraw of the settings, which may come while it is dragged. */
export interface PhotoCrop {
  banner?: boolean
  file: File
  url: string
  width: number
  height: number
  zoom: number
  panX: number
  panY: number
  busy: boolean
}

const badPicture = (): string => tr('Impossible de lire cette image', 'Could not read this image')
/** Side of the small round picture beside the frame. */
const PREVIEW = 44

export function dropPhotoCrop(): void {
  if (friendsProfileState.photoCrop) URL.revokeObjectURL(friendsProfileState.photoCrop.url)
  friendsProfileState.photoCrop = null
}

/** Picks a picture and frames it in the card. A picker closed without a choice changes nothing. */
export function pickMyPhoto(again: () => void, banner = false): void {
  const account = home.me
  pickPicture(async (file) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.src = url
    const read = await image.decode().then(() => image.naturalWidth > 0, () => false)
    if (account !== home.me) { URL.revokeObjectURL(url); return }
    if (!read) {
      URL.revokeObjectURL(url)
      showNoticeToast(badPicture(), 'warn')
      return
    }
    dropPhotoCrop()
    friendsProfileState.photoCrop = { banner, file, url, width: image.naturalWidth, height: image.naturalHeight, zoom: CROP_MIN_ZOOM, panX: 0, panY: 0, busy: false }
    friendsProfileState.photoPanel = true
    again()
  })
}

export function photoCropStep(crop: PhotoCrop, name: string, again: () => void): HTMLElement {
  const box = make('div', 'prof-panel prof-crop')
  const stage = make('div', 'prof-crop-stage')
  const title = crop.banner ? tr('Recadrer la bannière', 'Crop banner') : tr('Recadrer ta photo', 'Crop your photo')
  const height = crop.banner ? CROP_STAGE_SIZE / 3 : CROP_STAGE_SIZE
  if (crop.banner) stage.style.height = `${height}px`
  const rect = () => computeCropRect(crop.width, crop.height, crop.zoom, crop.panX, crop.panY, CROP_STAGE_SIZE, height)
  stage.tabIndex = 0
  stage.setAttribute('role', 'img')
  stage.setAttribute('aria-label', title)
  const picture = make('img', 'prof-crop-img')
  const small = make('span', 'prof-crop-face')
  const smallPicture = make('img', 'prof-crop-img')
  for (const img of [picture, smallPicture]) { img.src = crop.url; img.alt = ''; img.draggable = false }
  stage.append(picture)
  if (!crop.banner) stage.append(make('i', 'prof-crop-ring'))
  small.append(smallPicture)

  const zoom = make('input', 'prof-crop-zoom')
  zoom.type = 'range'
  zoom.min = String(CROP_MIN_ZOOM)
  zoom.max = String(CROP_MAX_ZOOM)
  zoom.step = '0.01'
  zoom.setAttribute('aria-label', 'Zoom')

  const place = (): void => {
    const r = rect()
    crop.panX = r.panX
    crop.panY = r.panY
    for (const [img, side] of [[picture, CROP_STAGE_SIZE], [smallPicture, PREVIEW]] as const) {
      const k = side / CROP_STAGE_SIZE
      img.style.width = `${r.dispW * k}px`
      img.style.height = `${r.dispH * k}px`
      img.style.transform = `translate(calc(-50% + ${r.panX * k}px), calc(-50% + ${r.panY * k}px))`
    }
    zoom.value = String(crop.zoom)
    zoom.style.setProperty('--filled', `${((crop.zoom - CROP_MIN_ZOOM) / (CROP_MAX_ZOOM - CROP_MIN_ZOOM)) * 100}%`)
  }
  const zoomTo = (to: number): void => {
    const next = Math.max(CROP_MIN_ZOOM, Math.min(CROP_MAX_ZOOM, to))
    // What is in the middle stays in the middle.
    crop.panX *= next / crop.zoom
    crop.panY *= next / crop.zoom
    crop.zoom = next
    place()
  }

  // One finger or the mouse drags, two fingers zoom.
  const held = new Map<number, { x: number; y: number }>()
  const apart = (): number => { const [a, b] = [...held.values()]; return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0 }
  stage.addEventListener('pointerdown', (e) => {
    if (crop.busy) return
    e.preventDefault()
    stage.focus({ preventScroll: true })
    stage.setPointerCapture(e.pointerId)
    held.set(e.pointerId, { x: e.clientX, y: e.clientY })
  })
  stage.addEventListener('pointermove', (e) => {
    const from = held.get(e.pointerId)
    if (!from || crop.busy) return
    const before = apart()
    held.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (held.size > 1) {
      if (before > 0) zoomTo(crop.zoom * (apart() / before))
      return
    }
    crop.panX += e.clientX - from.x
    crop.panY += e.clientY - from.y
    place()
  })
  const letGo = (e: PointerEvent): void => { held.delete(e.pointerId) }
  stage.addEventListener('pointerup', letGo)
  stage.addEventListener('pointercancel', letGo)
  stage.addEventListener('lostpointercapture', letGo)
  stage.addEventListener('wheel', (e) => {
    e.preventDefault()
    if (!crop.busy && e.deltaY) zoomTo(crop.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08))
  }, { passive: false })
  stage.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key]
    if (!step || crop.busy) return
    e.preventDefault()
    crop.panX += step[0]!
    crop.panY += step[1]!
    place()
  })
  zoom.addEventListener('input', () => zoomTo(Number(zoom.value)))

  const side = make('div', 'prof-crop-side')
  const who = make('div', 'prof-crop-who')
  const words = make('span', 'prof-crop-words')
  words.append(make('b', '', name), make('small', '', tr('Aperçu en vocal et dans le chat', 'Preview in voice and chat')))
  who.append(small, words)
  const zoomRow = make('div', 'prof-crop-row')
  const centre = textButton('b b-quiet b-sm prof-link', tr('Recentrer', 'Recenter'), () => { crop.zoom = CROP_MIN_ZOOM; crop.panX = 0; crop.panY = 0; place() })
  zoomRow.append(
    plainGlyphButton('b b-quiet b-icon b-sm', 'minus', tr('Dézoomer', 'Zoom out'), () => zoomTo(crop.zoom - 0.25)), zoom,
    plainGlyphButton('b b-quiet b-icon b-sm', 'plus', tr('Zoomer', 'Zoom in'), () => zoomTo(crop.zoom + 0.25)), centre,
  )
  const other = textButton('b b-soft b-sm', tr('Autre image', 'Other image'), () => pickMyPhoto(again, crop.banner))
  const cancel = textButton('b b-soft b-sm', t.cancel, () => { dropPhotoCrop(); again() })
  const apply = textButton('b b-main b-sm prof-crop-apply', tr('Appliquer', 'Apply'), () => {
    if (crop.busy) return
    crop.busy = true
    for (const b of [other, cancel, apply]) b.disabled = true
    const r = rect()
    const owner = home.me
    const makeCrop = async (): Promise<void> => {
      if (crop.banner) {
        await picture.decode()
        const made = await renderCroppedBlob(picture, r, crop.file.type, true)
        const current = () => friendsProfileState.photoCrop === crop && !!owner && home.me === owner
        if (!current()) throw new Error('offline')
        const sent = await home.upload(made.blob, made.width, made.height, AbortSignal.timeout(45_000))
        if (!current()) throw new Error('offline')
        if (!home.saveProfile({ profileBanner: sent.id })) throw new Error('offline')
        dropPhotoCrop()
        again()
        return
      }
      const made = await square(crop.file, { x: r.sx, y: r.sy, side: r.side })
      URL.revokeObjectURL(made.url)
      // Cancelled, or another picture chosen meanwhile: this one is not wanted any more.
      if (friendsProfileState.photoCrop !== crop) return
      dropPhotoCrop()
      await applyMyPhoto(made.blob)
      again()
    }
    void makeCrop().catch(() => {
      if (friendsProfileState.photoCrop !== crop) return
      crop.busy = false
      again()
      showNoticeToast(crop.banner ? tr('Échec de l’envoi, réessaie.', 'Upload failed, try again.') : badPicture(), 'warn')
    })
  })
  for (const b of [other, cancel, apply]) b.disabled = crop.busy
  const acts = make('div', 'prof-crop-row')
  acts.append(other, make('span', 'grow'), cancel, apply)
  const about = matchMedia('(pointer: coarse)').matches
    ? tr('Glisse pour la centrer, pince pour zoomer.', 'Drag to center it, pinch to zoom.')
    : tr("Glisse l'image pour la centrer, molette pour zoomer.", 'Drag the image to center it, scroll to zoom.')
  const head = make('div', 'prof-crop-head')
  head.append(make('b', '', title), make('small', '', about))
  side.append(head)
  if (!crop.banner) side.append(who)
  side.append(zoomRow, acts)
  box.append(stage, side)
  place()
  return box
}
