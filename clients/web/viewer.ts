/**
 * A file seen large over the window: a picture, a video, a PDF or a text, in the same window. Its name on the left, what
 * one does with it on the right. The pictures and videos of a message follow each other: arrows, or a swipe.
 *
 * A picture is fitted to the window, never enlarged at rest. The wheel zooms around the pointer, a double click or a
 * double tap zooms in and back, a drag moves it once zoomed, two fingers pinch it. At rest, a drag up or down closes.
 * Escape, the cross or a click beside it closes too. What each gesture and key means is in viewer-moves.ts.
 */
import { isMarkdownFile, parseMarkdownDoc, type MdBlock, type MdInline } from '../../shared/markdown-doc'
import { type Place, type Size, type ViewerKind, ZOOM_MOST, ZOOM_STEP, ZOOM_TAP, around, axisOf, closes, held, isNotch, keyAct, pulled, shade, turns, zoomedIn } from './viewer-moves'
import { glyphButton, textButton } from './buttons'
import { el } from './element'
import { icon } from './icons'
import { t, tr } from './words'

export interface ViewerFile {
  kind: ViewerKind
  url: string
  name?: string
  type?: string
  /** As said under the name: « 1,2 Mo ». */
  size?: string
  poster?: string
  /** The player it comes from, in the conversation: the video goes on from there, and back. */
  source?: HTMLVideoElement
}
export type ViewerDo = 'copy' | 'save' | 'share' | 'open'
export interface ViewerDeps {
  /** What a button does, once the file is there. `text` is what a text file says. */
  run(what: ViewerDo, file: ViewerFile, button: HTMLButtonElement, text?: string): void
  can(what: ViewerDo, file: ViewerFile): boolean
  /** The bytes of a document. */
  bytes(file: ViewerFile): Promise<ArrayBuffer>
  /** It opens: whatever plays in the conversation stops. */
  opened(): void
  /** A file that could not be shown. */
  failed(file: ViewerFile, error?: unknown): void
}
export interface Viewer {
  open(files: string | ViewerFile | readonly ViewerFile[], at?: number): void
  close(): void
  /** A key pressed while it shows: true once it did something. */
  key(event: KeyboardEvent): boolean
  readonly shown: boolean
  readonly file: ViewerFile | null
}

/** A text longer than this is downloaded, not shown. */
const TEXT_MOST = 512 * 1024
const VIDEO_VOL_KEY = 'rooftop.videoVolume'
const VIDEO_MUTE_KEY = 'rooftop.videoMuted'
const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches

function readSavedVideoAudio(): { volume: number; muted: boolean } {
  try {
    const raw = Number(localStorage.getItem(VIDEO_VOL_KEY))
    const volume = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1
    const muted = localStorage.getItem(VIDEO_MUTE_KEY) === '1'
    return { volume, muted }
  } catch {
    return { volume: 1, muted: false }
  }
}

function saveVideoAudio(video: HTMLVideoElement): void {
  try {
    if (Number.isFinite(video.volume)) localStorage.setItem(VIDEO_VOL_KEY, String(Math.max(0, Math.min(1, video.volume))))
    localStorage.setItem(VIDEO_MUTE_KEY, video.muted ? '1' : '0')
  } catch { /* private storage */ }
}

const dress = (button: HTMLButtonElement, glyph: string, says: string): void => { button.innerHTML = icon(glyph); button.title = says; button.setAttribute('aria-label', says); button.classList.remove('copied', 'saved') }

interface Slide { file: ViewerFile; box: HTMLElement; image?: HTMLImageElement; video?: HTMLVideoElement; text?: string; markdown?: boolean; raw?: boolean; blocks?: MdBlock[]; blob?: string; fit: number; place: Place }

/** Render parsed Markdown inlines into safe DOM nodes (strictly textContent, zero innerHTML). */
function appendMdInlines(parent: HTMLElement, items: readonly MdInline[]): void {
  for (const item of items) {
    if (item.kind === 'text') {
      parent.append(document.createTextNode(item.text))
    } else if (item.kind === 'code') {
      const code = document.createElement('code')
      code.textContent = item.text
      parent.append(code)
    } else if (item.kind === 'bold' || item.kind === 'italic' || item.kind === 'strike') {
      const tag = item.kind === 'bold' ? 'strong' : item.kind === 'italic' ? 'em' : 'del'
      const node = document.createElement(tag)
      appendMdInlines(node, item.children)
      parent.append(node)
    } else if (item.kind === 'link') {
      const a = document.createElement('a')
      a.href = item.href
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = item.label
      parent.append(a)
    } else if (item.kind === 'image') {
      const badge = el('span', 'vmd-img', item.alt)
      parent.append(badge)
    }
  }
}

/** Build a safe, styled Markdown document sheet from parsed blocks. */
function buildMarkdownSheet(blocks: readonly MdBlock[]): HTMLElement {
  const sheet = el('article', 'viewertext viewermd')
  sheet.tabIndex = 0
  for (const block of blocks) {
    if (block.kind === 'heading') {
      const tag = (`h${block.level}`) as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'
      const h = document.createElement(tag)
      appendMdInlines(h, block.children)
      sheet.append(h)
    } else if (block.kind === 'paragraph') {
      const p = document.createElement('p')
      appendMdInlines(p, block.children)
      sheet.append(p)
    } else if (block.kind === 'code') {
      const wrap = el('div', 'vmd-code')
      if (block.lang) wrap.append(el('div', 'vmd-code-lang', block.lang))
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      code.textContent = block.text
      pre.append(code)
      wrap.append(pre)
      sheet.append(wrap)
    } else if (block.kind === 'quote') {
      const bq = document.createElement('blockquote')
      for (const line of block.lines) {
        const p = document.createElement('p')
        appendMdInlines(p, line)
        bq.append(p)
      }
      sheet.append(bq)
    } else if (block.kind === 'list') {
      const list = document.createElement(block.ordered ? 'ol' : 'ul')
      for (const item of block.items) {
        const li = document.createElement('li')
        if (item.indent > 0) li.style.marginInlineStart = `${item.indent * 18}px`
        if (item.checked !== undefined) {
          li.className = 'vmd-task'
          const box = el('span', item.checked ? 'vmd-check on' : 'vmd-check', item.checked ? '✓' : '')
          box.setAttribute('aria-hidden', 'true')
          const span = document.createElement('span')
          appendMdInlines(span, item.children)
          li.append(box, span)
        } else {
          appendMdInlines(li, item.children)
        }
        list.append(li)
      }
      sheet.append(list)
    } else if (block.kind === 'table') {
      const wrap = el('div', 'vmd-table-wrap')
      const table = document.createElement('table')
      const thead = document.createElement('thead')
      const htr = document.createElement('tr')
      block.headers.forEach((cell, idx) => {
        const th = document.createElement('th')
        const al = block.align[idx]
        if (al && al !== 'left') th.style.textAlign = al
        appendMdInlines(th, cell)
        htr.append(th)
      })
      thead.append(htr)
      table.append(thead)
      if (block.rows.length) {
        const tbody = document.createElement('tbody')
        for (const row of block.rows) {
          const trEl = document.createElement('tr')
          row.forEach((cell, idx) => {
            const td = document.createElement('td')
            const al = block.align[idx]
            if (al && al !== 'left') td.style.textAlign = al
            appendMdInlines(td, cell)
            trEl.append(td)
          })
          tbody.append(trEl)
        }
        table.append(tbody)
      }
      wrap.append(table)
      sheet.append(wrap)
    } else if (block.kind === 'hr') {
      sheet.append(document.createElement('hr'))
    }
  }
  return sheet
}

export function startViewer(box: HTMLElement, deps: ViewerDeps): Viewer {
  const part = <T extends HTMLElement>(id: string): T => box.querySelector<T>(`#${id}`)!
  const stage = part('viewerstage'), title = part('viewername'), says = part('viewersays'), tool = part('viewertool')
  const modeBtn = part<HTMLButtonElement>('viewermode')
  const buttons: Record<ViewerDo, HTMLButtonElement> = { copy: part('viewercopy'), save: part('viewersave'), share: part('viewershare'), open: part('vieweropen') }
  const before = part<HTMLButtonElement>('viewerbefore'), after = part<HTMLButtonElement>('viewerafter')
  let files: readonly ViewerFile[] = [], at = 0, slides = new Map<number, Slide>(), cameFrom: HTMLElement | null = null
  let leaving = 0

  const now = (): Slide | undefined => slides.get(at)
  const room = (): DOMRect => stage.getBoundingClientRect()
  const zoomOf = (slide: Slide | undefined): number => slide?.image && slide.fit ? slide.place.scale / slide.fit : 1
  const natural = (image: HTMLImageElement): Size => ({ width: image.naturalWidth, height: image.naturalHeight })

  // ---- a picture in its place
  function put(slide: Slide, place = slide.place): void {
    if (!slide.image) return
    slide.place = held(place, natural(slide.image), room())
    const { x, y, scale } = slide.place
    slide.image.style.transform = `translate(${x}px, ${y}px) scale(${scale})`
    if (slide !== now()) return
    const zoom = zoomOf(slide)
    box.classList.toggle('zoomed', zoomedIn(zoom))
    percent.textContent = `${Math.round(zoom * 100)} %`
    less.disabled = !zoomedIn(zoom)
    more.disabled = zoom >= ZOOM_MOST - 0.001
  }
  function fit(slide: Slide): void {
    const { width, height } = room(), size = slide.image && natural(slide.image)
    if (!size?.width || !width) return
    // Beside it, room for the arrows; over and under it, for the bars. A phone gives it its whole width.
    const [beside, over] = width < 600 ? [0, 176] : [176, 152]
    slide.fit = Math.min(1, (width - beside) / size.width, (height - over) / size.height)
    put(slide, { scale: slide.fit, x: 0, y: 0 })
  }
  function zoomTo(slide: Slide, zoom: number, px = room().width / 2, py = room().height / 2): void {
    if (slide.image && slide.fit) put(slide, around(slide.place, slide.fit * Math.max(1, Math.min(ZOOM_MOST, zoom)), px, py))
  }
  /** A jump from one zoom to another is seen, a move of the hand is followed as it comes. */
  function smoothly(slide: Slide, change: () => void): void {
    slide.image?.classList.toggle('eased', !still())
    change()
    setTimeout(() => slide.image?.classList.remove('eased'), 200)
  }
  const step = (by: number): void => { const slide = now(); if (slide) smoothly(slide, () => zoomTo(slide, zoomOf(slide) * by)) }
  const rest = (): void => { const slide = now(); if (slide) smoothly(slide, () => fit(slide)) }

  const less = glyphButton('b b-quiet b-icon', 'minus', tr('Dézoomer', 'Zoom out'), () => step(1 / ZOOM_STEP))
  const percent = textButton('b b-quiet viewerzoom', '100 %', rest)
  percent.dir = 'ltr'
  percent.title = tr('Réinitialiser le zoom', 'Reset zoom')
  const more = glyphButton('b b-quiet b-icon', 'plus', tr('Zoomer', 'Zoom in'), () => step(ZOOM_STEP))
  tool.append(less, percent, more)

  // ---- what is shown
  const message = (slide: Slide, words: string): void => { slide.box.replaceChildren(el('p', 'viewerstate', words)) }
  async function read(slide: Slide): Promise<void> {
    const { file } = slide
    message(slide, '…')
    try {
      const bytes = await deps.bytes(file)
      if (slides.get(at) !== slide) return
      if (file.kind === 'pdf') {
        if (!new TextDecoder('latin1').decode(bytes.slice(0, 1024)).includes('%PDF-')) { message(slide, t.filePreviewFailed); return }
        // The browser's own reader: its pages, its zoom. A phone's browser often has none.
        if (navigator.pdfViewerEnabled === false) { message(slide, tr('Ce navigateur ne lit pas les PDF ici. Ouvre-le ou télécharge-le.', 'This browser cannot read PDFs here. Open it or download it.')); return }
        slide.blob = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
        const frame = el('iframe', 'viewerpage')
        frame.src = `${slide.blob}#view=FitH&navpanes=0`
        frame.title = file.name ?? ''
        slide.box.replaceChildren(frame)
        return
      }
      if (bytes.byteLength > TEXT_MOST) { message(slide, t.fileTooLargePreview); return }
      slide.text = new TextDecoder().decode(bytes)
      slide.markdown = isMarkdownFile(file.name, file.type)
      slide.raw = false
      slide.blocks = slide.markdown ? parseMarkdownDoc(slide.text) : undefined
      paintText(slide)
      bars()
    } catch (error) {
      deps.failed(file, error)
      if (slides.get(at) === slide) message(slide, t.filePreviewFailed)
    }
  }
  function paintText(slide: Slide): void {
    if (slide.text === undefined) return
    let page: HTMLElement
    if (slide.markdown && !slide.raw) {
      page = buildMarkdownSheet(slide.blocks ?? parseMarkdownDoc(slide.text))
    } else {
      const pre = el('pre', 'viewertext')
      pre.textContent = slide.text
      pre.tabIndex = 0
      page = pre
    }
    slide.box.replaceChildren(page)
    page.focus({ preventScroll: true })
  }
  function build(index: number): Slide {
    const file = files[index]!
    const slide: Slide = { file, box: el('div', `viewerslide ${file.kind}`), fit: 0, place: { scale: 1, x: 0, y: 0 } }
    slide.box.style.left = `${index * 100}%`
    if (file.kind === 'image') {
      const image = slide.image = el('img', 'viewerpic')
      image.draggable = false
      image.alt = file.name ?? ''
      image.addEventListener('load', () => fit(slide))
      image.addEventListener('error', () => { deps.failed(file); message(slide, t.filePreviewFailed) })
      image.src = file.url
      slide.box.append(image)
    } else if (file.kind === 'video') {
      const video = slide.video = el('video', 'viewervideo')
      video.playsInline = true
      video.preload = 'metadata'
      const savedAudio = readSavedVideoAudio()
      video.volume = savedAudio.volume
      video.muted = savedAudio.muted
      video.addEventListener('volumechange', () => saveVideoAudio(video))
      if (file.poster) video.poster = file.poster
      video.addEventListener('error', () => { if (!video.getAttribute('src')) return; deps.failed(file); message(slide, t.videoPlayFailed) })
      video.src = file.url
      slide.box.append(video)
    }
    return slide
  }
  function drop(index: number): void {
    const slide = slides.get(index)
    if (!slide) return
    pause(slide)
    if (slide.video) { slide.video.removeAttribute('src'); slide.video.load() }
    if (slide.blob) URL.revokeObjectURL(slide.blob)
    slide.box.remove()
    slides.delete(index)
  }
  function play(slide: Slide): void {
    const video = slide.video, source = slide.file.source
    if (!video) return
    const from = source && Number.isFinite(source.currentTime) ? source.currentTime : 0
    source?.pause()
    video.controls = true
    const start = (): void => {
      if (slide !== now() || box.hidden) return
      if (from > 0 && from < video.duration) video.currentTime = from
      void video.play().catch(() => undefined)
    }
    if (video.readyState >= 1) start(); else video.addEventListener('loadedmetadata', start, { once: true })
  }
  /** It stops, and the conversation's player takes the time it was at. */
  function pause(slide: Slide): void {
    const { video, file: { source } } = slide
    if (!video?.controls) return
    video.pause()
    video.controls = false
    if (source?.isConnected && video.currentTime > 0) source.currentTime = video.currentTime
  }
  function bars(): void {
    const slide = now()
    if (!slide) return
    const { file } = slide
    title.textContent = file.name ?? ''
    title.title = file.name ?? ''
    // Each part reads in its own direction: « 122 KB » stays so in an Arabic line. The place is filled in after the
    // translation: « 1 of 3 » has too few letters to be found by its holes.
    const place = files.length > 1 ? tr('{0} sur {1}', '{0} of {1}').replace('{0}', String(at + 1)).replace('{1}', String(files.length)) : ''
    says.replaceChildren(...[file.size, place].filter((one) => !!one).flatMap((one, i) => [...(i ? [' · '] : []), el('bdi', '', one)]))
    title.parentElement!.hidden = !title.textContent && !says.textContent
    const mdReady = file.kind === 'text' && !!slide.markdown && slide.text !== undefined
    modeBtn.hidden = !mdReady
    if (mdReady) {
      const showRawLabel = tr('Brut', 'Raw')
      const showRenderedLabel = tr('Rendu', 'Rendered')
      const label = slide.raw ? showRenderedLabel : showRawLabel
      modeBtn.innerHTML = `${icon(slide.raw ? 'file-text' : 'terminal')}<span></span>`
      modeBtn.lastElementChild!.textContent = label
      modeBtn.title = label
      modeBtn.setAttribute('aria-label', label)
      modeBtn.setAttribute('aria-pressed', slide.raw ? 'true' : 'false')
    }
    for (const what of Object.keys(buttons) as ViewerDo[]) buttons[what].hidden = !deps.can(what, file) || (what === 'copy' && (file.kind === 'text' ? slide.text === undefined : file.kind !== 'image'))
    // Said again for each file: the last one's « saved » is not this one's.
    dress(buttons.copy, 'copy', file.kind === 'text' ? t.copyText : t.copyImage)
    dress(buttons.save, 'download', t.downloadFile)
    tool.hidden = file.kind !== 'image'
    before.hidden = at === 0
    after.hidden = at >= files.length - 1
    box.classList.toggle('document', file.kind === 'pdf' || file.kind === 'text')
  }
  function show(index: number, eased = false): void {
    const was = now()
    if (was && index !== at) pause(was)
    at = index
    for (const near of [at, at + 1, at - 1]) if (files[near] && !slides.has(near)) { const slide = build(near); slides.set(near, slide); stage.append(slide.box) }
    for (const far of [...slides.keys()]) if (Math.abs(far - at) > 1) drop(far)
    slide(0, eased)
    const shown = now()!
    // A right click finds the one shown by this name.
    for (const one of slides.values()) { if (one.image) one.image.id = one === shown ? 'viewerimg' : ''; one.box.inert = one !== shown }
    box.classList.remove('zoomed')
    bars()
    if (shown.image) fit(shown)
    if (was !== shown) { if (was) fit(was); play(shown) }
    if ((shown.file.kind === 'pdf' || shown.file.kind === 'text') && !shown.box.childElementCount) void read(shown)
  }
  /** The row of files, moved by the hand. */
  function slide(dx: number, eased: boolean, dy = 0): void {
    stage.classList.toggle('eased', eased && !still())
    stage.style.transform = `translate(calc(${-at * 100}% + ${dx}px), ${dy}px)`
  }
  const turn = (way: -1 | 1): boolean => { if (!files[at + way]) return false; show(at + way, true); return true }
  before.addEventListener('click', () => { turn(-1) })
  after.addEventListener('click', () => { turn(1) })
  for (const what of Object.keys(buttons) as ViewerDo[]) buttons[what].addEventListener('click', () => { const one = now(); if (one) deps.run(what, one.file, buttons[what], one.text) })
  modeBtn.addEventListener('click', () => {
    const one = now()
    if (!one || !one.markdown || one.text === undefined) return
    one.raw = !one.raw
    paintText(one)
    bars()
  })
  part('viewerclose').addEventListener('click', () => viewer.close())

  addEventListener('resize', () => {
    if (box.hidden) return
    for (const one of slides.values()) if (one === now() && zoomedIn(zoomOf(one))) put(one); else fit(one)
  })

  // ---- the hand
  const point = (event: { clientX: number; clientY: number }): [number, number] => {
    // Read on the window: the row of files is itself moved.
    const { left, top } = box.getBoundingClientRect()
    return [event.clientX - left, event.clientY - top]
  }
  box.addEventListener('wheel', (event) => {
    const slide = now()
    if (!slide || slide.file.kind === 'pdf' || slide.file.kind === 'text') return
    event.preventDefault()
    if (!slide.image) return
    const lines = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? 400 : 1
    const pinched = event.ctrlKey || event.metaKey
    if (!pinched && !isNotch(event) && zoomedIn(zoomOf(slide))) {
      put(slide, { ...slide.place, x: slide.place.x - event.deltaX, y: slide.place.y - event.deltaY })
      return
    }
    const by = Math.max(-240, Math.min(240, event.deltaY * lines))
    zoomTo(slide, zoomOf(slide) * Math.exp(-by * (pinched && Math.abs(by) < 50 ? 0.01 : 0.0018)), ...point(event))
  }, { passive: false })

  // One finger or the mouse: a tap, or a drag that keeps its first direction. Two fingers: a pinch.
  const pressed = new Map<number, { x: number; y: number }>()
  let from = { x: 0, y: 0, dark: false }, axis: 'x' | 'y' | 'pan' | 'pinch' | null = null, apart = 0, moved = false
  let trail: { x: number; y: number; at: number }[] = [], tapped = { at: 0, x: 0, y: 0, bare: false }, bare = 0
  /** Beside the file: neither on it nor on a button. */
  const isDark = (target: EventTarget | null): boolean => target === box || target === stage || (target as Element).classList.contains('viewerslide')
  const mine = (event: PointerEvent): boolean => {
    const target = event.target as Element, slide = now()
    if (event.button !== 0 || !slide || leaving || target.closest('.viewerpill, .viewergo, .viewerpage, .viewertext')) return false
    if (!slide.video || !target.closest('video')) return true
    // The player keeps the mouse, and a finger on its own bar.
    return event.pointerType !== 'mouse' && event.clientY < slide.video.getBoundingClientRect().bottom - 84
  }
  box.addEventListener('pointerdown', (event) => {
    if (!pressed.size) { moved = false; axis = null; from = { x: event.clientX, y: event.clientY, dark: isDark(event.target) } }
    if (!mine(event)) return
    if ((event.target as Element).closest('.viewerpic')) event.preventDefault()
    pressed.set(event.pointerId, { x: event.clientX, y: event.clientY })
    trail = [{ x: event.clientX, y: event.clientY, at: event.timeStamp }]
    if (pressed.size !== 2) return
    const [a, b] = [...pressed.values()]
    apart = Math.hypot(a!.x - b!.x, a!.y - b!.y)
    if (axis === 'x' || axis === 'y') back()
    axis = 'pinch'
    moved = true
  })
  /** The file returns to its place, and the dark with it. */
  const back = (): void => { slide(0, true); box.style.removeProperty('--shade') }
  box.addEventListener('pointermove', (event) => {
    const was = pressed.get(event.pointerId), slide_ = now()
    if (!was || !slide_) return
    const dx = event.clientX - was.x, dy = event.clientY - was.y
    if (axis === 'pinch') {
      if (pressed.size < 2) return
      const [a0, b0] = [...pressed.values()]
      const mid0 = { x: (a0!.x + b0!.x) / 2, y: (a0!.y + b0!.y) / 2 }
      pressed.set(event.pointerId, { x: event.clientX, y: event.clientY })
      const [a, b] = [...pressed.values()]
      const next = Math.hypot(a!.x - b!.x, a!.y - b!.y), mid = { x: (a!.x + b!.x) / 2, y: (a!.y + b!.y) / 2 }
      if (!slide_.image || !apart) return
      // Two fingers that move together carry the picture along.
      slide_.place = { ...slide_.place, x: slide_.place.x + mid.x - mid0.x, y: slide_.place.y + mid.y - mid0.y }
      zoomTo(slide_, zoomOf(slide_) * (next / apart), ...point({ clientX: mid.x, clientY: mid.y }))
      apart = next
      return
    }
    const allX = event.clientX - from.x, allY = event.clientY - from.y
    if (!axis) {
      const way = axisOf(allX, allY)
      if (!way) return
      axis = zoomedIn(zoomOf(slide_)) ? 'pan' : way
      moved = true
      // Kept from here on: the hand may leave the picture, and a click that ends a drag is not one.
      try { box.setPointerCapture(event.pointerId) } catch { /* already gone */ }
      box.classList.add('moving')
    }
    trail.push({ x: event.clientX, y: event.clientY, at: event.timeStamp })
    pressed.set(event.pointerId, { x: event.clientX, y: event.clientY })
    if (axis === 'pan') put(slide_, { ...slide_.place, x: slide_.place.x + dx, y: slide_.place.y + dy })
    else if (axis === 'x') slide(pulled(allX, at, files.length), false)
    else { slide(0, false, allY); box.style.setProperty('--shade', String(shade(allY))) }
  })
  const release = (event: PointerEvent): void => {
    if (!pressed.delete(event.pointerId)) return
    const slide_ = now()
    if (!slide_) return
    if (axis === 'pinch') {
      // The finger left behind goes on by moving the picture.
      const left = [...pressed.values()][0]
      if (left) { axis = zoomedIn(zoomOf(slide_)) ? 'pan' : 'pinch'; from = { ...left, dark: false } }
      return
    }
    if (pressed.size) return
    box.classList.remove('moving')
    const dx = event.clientX - from.x, dy = event.clientY - from.y, gone = event.type === 'pointercancel'
    // How fast it was let go, over its last moments: a hand that stopped first did not throw.
    const lately = trail.find((one) => event.timeStamp - one.at < 100) ?? { x: event.clientX, y: event.clientY, at: 0 }
    const took = Math.max(1, event.timeStamp - lately.at), speed = { x: (event.clientX - lately.x) / took, y: (event.clientY - lately.y) / took }
    if (axis === 'y') { if (!gone && closes(dy, speed.y, zoomOf(slide_))) leave(dy); else back() }
    else if (axis === 'x') { const way = gone ? 0 : turns(dx, speed.x, room().width, zoomOf(slide_), at, files.length); if (way) turn(way); else back() }
    else if (!moved && !gone) tap(event, slide_)
  }
  box.addEventListener('pointerup', release)
  box.addEventListener('pointercancel', release)
  // The drag is ours alone: a browser that also reads a fling in it holds back the next tap until the fling is over.
  box.addEventListener('touchmove', (event) => { if (axis && event.cancelable) event.preventDefault() }, { passive: false })
  function tap(event: PointerEvent, slide: Slide): void {
    const twice = event.timeStamp - tapped.at < 300 && Math.hypot(event.clientX - tapped.x, event.clientY - tapped.y) < 30
    clearTimeout(bare)
    // On a slow device the first tap may have moved the bars before the second is read: they go back.
    if (twice) box.classList.toggle('bare', tapped.bare)
    tapped = twice ? { at: 0, x: 0, y: 0, bare: false } : { at: event.timeStamp, x: event.clientX, y: event.clientY, bare: box.classList.contains('bare') }
    if (twice && slide.image && !from.dark) {
      if (zoomedIn(zoomOf(slide))) rest(); else smoothly(slide, () => zoomTo(slide, ZOOM_TAP, ...point(event)))
      return
    }
    // A finger puts the bars away, or back: it never closes. A second tap may still come.
    if (event.pointerType !== 'mouse' && !slide.video) bare = window.setTimeout(() => box.classList.toggle('bare'), 260)
  }
  box.addEventListener('click', (event) => {
    if (isDark(event.target) && from.dark && !moved && (event as PointerEvent).pointerType !== 'touch') viewer.close()
  })
  /** Thrown away: it goes on where the hand sent it, then the window closes. */
  function leave(dy: number): void {
    if (still()) { viewer.close(); return }
    slide(0, true, Math.sign(dy) * box.clientHeight)
    box.style.setProperty('--shade', '0')
    leaving = window.setTimeout(() => viewer.close(), 170)
  }

  const viewer: Viewer = {
    open(what, index = 0) {
      if (viewer.shown) viewer.close()
      files = typeof what === 'string' ? [{ kind: 'image', url: what }] : 'url' in what ? [what] : what
      if (!files[index]) return
      cameFrom = document.activeElement as HTMLElement | null
      deps.opened()
      box.hidden = false
      box.tabIndex = -1
      show(index)
      // Not a button: Space on the cross would close what one wants to play.
      box.focus({ preventScroll: true })
    },
    close() {
      if (box.hidden) return
      clearTimeout(bare)
      clearTimeout(leaving)
      leaving = 0
      for (const index of [...slides.keys()]) drop(index)
      files = []
      at = 0
      pressed.clear()
      axis = null
      box.hidden = true
      box.classList.remove('zoomed', 'moving', 'bare', 'document')
      box.style.removeProperty('--shade')
      if (cameFrom?.isConnected && cameFrom !== document.body) cameFrom.focus({ preventScroll: true })
      cameFrom = null
    },
    key(event) {
      const slide = now()
      if (!slide) return false
      // A button reached with Tab keeps its own Space.
      if (event.key === ' ' && (event.target as Element | null)?.closest?.('button')?.matches(':focus-visible')) return false
      const does = keyAct(event, { kind: slide.file.kind, zoom: zoomOf(slide), count: files.length })
      if (!does) return false
      const wind = (by: number): void => { if (slide.video) slide.video.currentTime = Math.max(0, slide.video.currentTime + by) }
      const pan = (x: number, y: number): void => smoothly(slide, () => put(slide, { ...slide.place, x: slide.place.x + x, y: slide.place.y + y }))
      ;({
        close: () => viewer.close(), before: () => { turn(-1) }, after: () => { turn(1) },
        in: () => step(ZOOM_STEP), out: () => step(1 / ZOOM_STEP), fit: rest,
        play: () => { if (!event.repeat && slide.video) { if (slide.video.paused) void slide.video.play().catch(() => undefined); else slide.video.pause() } },
        back: () => wind(-5), forward: () => wind(5),
        left: () => pan(80, 0), right: () => pan(-80, 0), up: () => pan(0, 80), down: () => pan(0, -80),
      })[does]()
      return true
    },
    get shown() { return !box.hidden },
    get file() { return now()?.file ?? null },
  }
  return viewer
}
