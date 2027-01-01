/** Shared screens: watching, full screen, picture in picture and quality. */
import { enablePipDrag } from './pip-drag'
import type { CamQuality } from '../../runtime/voice/types'
import { readLayers, layerLabel, SCREEN_FPS, sizeLabel } from '../../../../shared/screen-quality'
import { STREAMS_AT_ONCE } from '../../../../shared/multiscreen'
import {
  STAGE_SPLITTER_PX,
  chunkStageRows,
  resizePairWeights,
  sanitizeStageWeight,
  stageGridColumns,
} from '../../../../shared/stage-layout'
import { createStreamPopoutManager } from '../../stream-popout'
import { currentFullscreenElement, exitDocumentFullscreen } from '../../runtime/fullscreen'
import { isClickInVideoLetterbox } from './fullscreen-hit'
import { play as sound } from '../../runtime/sounds'
import { icon } from '../../icons'
import { t, lang } from '../../words'
import { win } from '../../scene'
import { $, coreState, make, net, voice, voiceNet } from '../core'
import '../shell'
import {
  activeProfileForContext, cameraState, conversation, dismissLiveToast, face, home, iconButton,
  inboxState, isStreamerLive, menu, openDm, openSpace, paint, personOf, profileAvatarUrl, recorder, reportTelemetry,
  resolveAvatarUrl, roomMembers, roomPeopleState, searchState, setPrefs, setTab,
  settingsControlsState, showNoticeToast, thumb, togglePinCam, tr, voiceAway,
} from '../index'

/** What other parts of the app change here: one object, since a module's own variables can't be assigned from outside. */
export const screensState = {} as {
  watching: string[]
}

// ---- the screens: nobody sees one until they press LIVE on its row, nor hears it. Several are
// watched at once, side by side: LIVE adds its screen, pressed again (or « Stop watching » on it) it takes it away.

const MOBILE_FS_CLASS = 'tile-mobile-fs'

function activeMobileFsTile(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.screenview .tile.${MOBILE_FS_CLASS}`)
}

export function isTileFullscreen(tile?: HTMLElement | null): boolean {
  const doc = document as Document & { webkitFullscreenElement?: Element }
  const nativeEl = doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null
  // A tile no longer on the page is in no full screen (its text's timer stops with it).
  if (tile) return nativeEl === tile || (tile.isConnected && tile.classList.contains(MOBILE_FS_CLASS))
  return !!nativeEl || !!activeMobileFsTile()
}

export function exitTileFullscreen(): void {
  const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> | void }
  const mob = activeMobileFsTile()
  if (mob) {
    mob.classList.remove(MOBILE_FS_CLASS)
    win.classList.remove('mobile-tile-fs')
    paintScreen()
  }
  if (currentFullscreenElement(doc)) {
    void exitDocumentFullscreen(doc)
  }
}

/** At most this many at once: beyond, the oldest makes room. */
export function toggleTileFullscreen(tile: HTMLElement): void {
  const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> | void }
  const el = tile as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void }
  if (tile.classList.contains(MOBILE_FS_CLASS)) {
    tile.classList.remove(MOBILE_FS_CLASS)
    win.classList.remove('mobile-tile-fs')
    paintScreen()
    return
  }
  if (currentFullscreenElement(doc)) {
    void exitDocumentFullscreen(doc)
    return
  }
  const enterMobileFallback = (): void => {
    const vid = tile.querySelector<HTMLVideoElement>('video') as (HTMLVideoElement & {
      webkitEnterFullscreen?: () => void
      webkitSupportsFullscreen?: boolean
    }) | null
    if (vid && typeof vid.webkitEnterFullscreen === 'function' && vid.webkitSupportsFullscreen !== false && vid.readyState >= 1) {
      try {
        vid.webkitEnterFullscreen()
        return
      } catch { /* fall through to CSS pseudo-fullscreen */ }
    }
    for (const other of document.querySelectorAll(`.screenview .tile.${MOBILE_FS_CLASS}`)) {
      other.classList.remove(MOBILE_FS_CLASS)
    }
    tile.classList.add(MOBILE_FS_CLASS)
    win.classList.add('mobile-tile-fs')
    paintScreen()
  }
  if (el.requestFullscreen) {
    void el.requestFullscreen().catch(() => enterMobileFallback())
  } else if (el.webkitRequestFullscreen) {
    try {
      const res = el.webkitRequestFullscreen()
      if (res && typeof (res as Promise<void>).catch === 'function') {
        void (res as Promise<void>).catch(() => enterMobileFallback())
      }
    } catch {
      enterMobileFallback()
    }
  } else {
    enterMobileFallback()
  }
}

export const SCREENS_AT_ONCE = STREAMS_AT_ONCE
screensState.watching = []
const qualityLabels = new Map<string, string>()
const stageTileWeights = new Map<string, number>()
let stageRowWeights: number[] = []
let stageResizeDragging = false
let stageResizeObserverBound = false

function screenTiles(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>('.tile')]
}

function stageTileKey(tile: HTMLElement): string {
  return `${tile.dataset.kind ?? 'screen'}:${tile.dataset.id ?? ''}`
}

function applyStageWeights(box: HTMLElement): void {
  const resizable = box.classList.contains('stage-resizable') && !box.classList.contains('has-big')
  const rows = [...box.querySelectorAll<HTMLElement>(':scope > .stage-grid-row')]
  if (!resizable || !rows.length) {
    for (const tile of screenTiles(box)) tile.style.removeProperty('flex')
    return
  }
  rows.forEach((row, rowIdx) => {
    row.style.flex = `${sanitizeStageWeight(stageRowWeights[rowIdx])} 1 0%`
    for (const tile of row.querySelectorAll<HTMLElement>(':scope > .tile')) {
      tile.style.flex = `${sanitizeStageWeight(stageTileWeights.get(stageTileKey(tile)))} 1 0%`
    }
  })
}

function resetStageTileSizes(box: HTMLElement): void {
  stageTileWeights.clear()
  stageRowWeights = []
  applyStageWeights(box)
}

function bindStageSplitHandle(
  handle: HTMLElement,
  box: HTMLElement,
  orientation: 'vertical' | 'horizontal',
  meta: {
    leftKey?: string
    rightKey?: string
    rowIdx: number
    colCount?: number
    rowCount: number
  },
): void {
  const nudge = (direction: number): void => {
    if (orientation === 'vertical' && meta.leftKey && meta.rightKey) {
      const rowEl = box.querySelectorAll<HTMLElement>(':scope > .stage-grid-row')[meta.rowIdx]
      if (!rowEl) return
      const rowTiles = [...rowEl.querySelectorAll<HTMLElement>(':scope > .tile')]
      const totalW = rowTiles.reduce((sum, tile) => sum + sanitizeStageWeight(stageTileWeights.get(stageTileKey(tile))), 0)
      const leftStart = sanitizeStageWeight(stageTileWeights.get(meta.leftKey))
      const rightStart = sanitizeStageWeight(stageTileWeights.get(meta.rightKey))
      const [nextL, nextR] = resizePairWeights(leftStart, rightStart, direction * 100, totalW, 1000)
      stageTileWeights.set(meta.leftKey, nextL)
      stageTileWeights.set(meta.rightKey, nextR)
      applyStageWeights(box)
    } else if (orientation === 'horizontal') {
      while (stageRowWeights.length < meta.rowCount) stageRowWeights.push(1)
      const totalW = stageRowWeights.slice(0, meta.rowCount).reduce((sum, w) => sum + sanitizeStageWeight(w), 0)
      const topStart = sanitizeStageWeight(stageRowWeights[meta.rowIdx])
      const botStart = sanitizeStageWeight(stageRowWeights[meta.rowIdx + 1])
      const [nextT, nextB] = resizePairWeights(topStart, botStart, direction * 100, totalW, 1000)
      stageRowWeights[meta.rowIdx] = nextT
      stageRowWeights[meta.rowIdx + 1] = nextB
      applyStageWeights(box)
    }
  }

  handle.addEventListener('click', (ev) => ev.stopPropagation())
  handle.addEventListener('dblclick', (ev) => {
    ev.preventDefault()
    ev.stopPropagation()
    resetStageTileSizes(box)
  })
  handle.addEventListener('keydown', (ev) => {
    if (ev.key === 'Home' || ev.key === '0') {
      ev.preventDefault()
      ev.stopPropagation()
      resetStageTileSizes(box)
      return
    }
    const isRtl = getComputedStyle(box).direction === 'rtl'
    if (orientation === 'vertical' && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
      ev.preventDefault()
      ev.stopPropagation()
      const rawDir = ev.key === 'ArrowRight' ? 1 : -1
      nudge(isRtl ? -rawDir : rawDir)
    } else if (orientation === 'horizontal' && (ev.key === 'ArrowUp' || ev.key === 'ArrowDown')) {
      ev.preventDefault()
      ev.stopPropagation()
      nudge(ev.key === 'ArrowDown' ? 1 : -1)
    }
  })
  handle.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return
    ev.preventDefault()
    ev.stopPropagation()
    const isRtl = getComputedStyle(box).direction === 'rtl'
    const startPos = orientation === 'vertical' ? ev.clientX : ev.clientY
    const splitCount = Math.max(0, (orientation === 'vertical' ? (meta.colCount ?? 2) : meta.rowCount) - 1)
    const spanPx = Math.max(
      1,
      (orientation === 'vertical' ? box.clientWidth : box.clientHeight) - splitCount * STAGE_SPLITTER_PX,
    )
    let firstStart = 1
    let secondStart = 1
    let totalWeight = 2
    if (orientation === 'vertical' && meta.leftKey && meta.rightKey) {
      const rowEl = box.querySelectorAll<HTMLElement>(':scope > .stage-grid-row')[meta.rowIdx]
      const rowTiles = rowEl ? [...rowEl.querySelectorAll<HTMLElement>(':scope > .tile')] : []
      firstStart = sanitizeStageWeight(stageTileWeights.get(meta.leftKey))
      secondStart = sanitizeStageWeight(stageTileWeights.get(meta.rightKey))
      totalWeight = rowTiles.reduce((sum, tile) => sum + sanitizeStageWeight(stageTileWeights.get(stageTileKey(tile))), 0) || (firstStart + secondStart)
    } else {
      while (stageRowWeights.length < meta.rowCount) stageRowWeights.push(1)
      firstStart = sanitizeStageWeight(stageRowWeights[meta.rowIdx])
      secondStart = sanitizeStageWeight(stageRowWeights[meta.rowIdx + 1])
      totalWeight = stageRowWeights.slice(0, meta.rowCount).reduce((sum, w) => sum + sanitizeStageWeight(w), 0) || (firstStart + secondStart)
    }
    stageResizeDragging = true
    handle.classList.add('dragging')
    try { handle.setPointerCapture(ev.pointerId) } catch { /* synthetic tests without capture */ }
    const onMove = (moveEv: PointerEvent): void => {
      const rawDelta = (orientation === 'vertical' ? moveEv.clientX : moveEv.clientY) - startPos
      const delta = orientation === 'vertical' && isRtl ? -rawDelta : rawDelta
      const [nextA, nextB] = resizePairWeights(firstStart, secondStart, delta, totalWeight, spanPx)
      if (orientation === 'vertical' && meta.leftKey && meta.rightKey) {
        stageTileWeights.set(meta.leftKey, nextA)
        stageTileWeights.set(meta.rightKey, nextB)
      } else {
        stageRowWeights[meta.rowIdx] = nextA
        stageRowWeights[meta.rowIdx + 1] = nextB
      }
      applyStageWeights(box)
    }
    const finish = (): void => {
      stageResizeDragging = false
      handle.classList.remove('dragging')
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      handle.removeEventListener('lostpointercapture', finish)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    handle.addEventListener('lostpointercapture', finish)
  })
}

function syncStageGridLayout(box: HTMLElement, tiles: HTMLElement[], forceRebuild = false): void {
  if (!stageResizeObserverBound && typeof ResizeObserver !== 'undefined') {
    stageResizeObserverBound = true
    let lastNarrow = win.classList.contains('compact') || (box.clientWidth > 0 && box.clientWidth < 620)
    const ro = new ResizeObserver(() => {
      if (stageResizeDragging) return
      const nextNarrow = win.classList.contains('compact') || (box.clientWidth > 0 && box.clientWidth < 620)
      if (nextNarrow !== lastNarrow) {
        lastNarrow = nextNarrow
        const liveTiles = screenTiles(box)
        if (liveTiles.length >= 2) syncStageGridLayout(box, liveTiles, true)
      }
    })
    ro.observe(box)
  }
  const narrow = win.classList.contains('compact') || (box.clientWidth > 0 && box.clientWidth < 620)
  const resizable = tiles.length >= 2 && !bigStream
  const cols = stageGridColumns(tiles.length, narrow)
  const sig = `${resizable ? 1 : 0}|${cols}|${lang}|${tiles.map(stageTileKey).join(',')}`
  box.classList.toggle('stage-resizable', resizable)
  if (!forceRebuild && box.dataset.layoutSig === sig) {
    applyStageWeights(box)
    return
  }
  box.dataset.layoutSig = sig
  if (!resizable) {
    box.replaceChildren(...tiles)
    applyStageWeights(box)
    for (const video of box.querySelectorAll('video')) void video.play().catch(() => undefined)
    return
  }
  const rows = chunkStageRows(tiles, cols)
  const tip = tr('Glisser pour redimensionner (double-clic : réinitialiser)', 'Drag to resize (double-click to reset)')
  const colAria = tr('Redimensionner la largeur des tuiles', 'Resize tile width')
  const rowAria = tr('Redimensionner la hauteur des tuiles', 'Resize tile height')
  const frag = document.createDocumentFragment()
  rows.forEach((rowTiles, rowIdx) => {
    const rowEl = make('div', 'stage-grid-row')
    rowEl.dataset.row = String(rowIdx)
    rowTiles.forEach((tile, colIdx) => {
      rowEl.append(tile)
      if (colIdx + 1 < rowTiles.length) {
        const handle = make('div', 'stage-split stage-split-v')
        handle.setAttribute('role', 'separator')
        handle.setAttribute('aria-orientation', 'vertical')
        handle.setAttribute('aria-label', `${colAria} (${rowIdx + 1}-${colIdx + 1})`)
        handle.tabIndex = 0
        handle.title = tip
        handle.dataset.splitAxis = 'col'
        handle.dataset.splitRow = String(rowIdx)
        handle.dataset.splitCol = String(colIdx)
        const grip = make('span', 'stage-split-grip')
        grip.setAttribute('aria-hidden', 'true')
        handle.append(grip)
        bindStageSplitHandle(handle, box, 'vertical', {
          leftKey: stageTileKey(tile),
          rightKey: stageTileKey(rowTiles[colIdx + 1]!),
          rowIdx,
          colCount: rowTiles.length,
          rowCount: rows.length,
        })
        rowEl.append(handle)
      }
    })
    frag.append(rowEl)
    if (rowIdx + 1 < rows.length) {
      const handle = make('div', 'stage-split stage-split-h')
      handle.setAttribute('role', 'separator')
      handle.setAttribute('aria-orientation', 'horizontal')
      handle.setAttribute('aria-label', `${rowAria} (${rowIdx + 1}-${rowIdx + 2})`)
      handle.tabIndex = 0
      handle.title = tip
      handle.dataset.splitAxis = 'row'
      handle.dataset.splitRow = String(rowIdx)
      const grip = make('span', 'stage-split-grip')
      grip.setAttribute('aria-hidden', 'true')
      handle.append(grip)
      bindStageSplitHandle(handle, box, 'horizontal', {
        rowIdx,
        rowCount: rows.length,
      })
      frag.append(handle)
    }
  })
  box.replaceChildren(frag)
  applyStageWeights(box)
  // Moved on the page, a video stops.
  for (const video of box.querySelectorAll('video')) void video.play().catch(() => undefined)
}
export const streamPopouts = createStreamPopoutManager({
  getStream: (id) => voice.screenStream(id),
  getName: (id) => voice.call ? personOf(id).name : (net.members.get(id)?.name ?? voice.livePeers.get(id)?.name ?? ''),
  getSourceLabel: () => voice.shareLabel,
  isMine: (id) => id === voice.line.me,
  hasAudio: (id) => id === voice.line.me ? voice.sharingAudio : voice.screenSound(id),
  isAudioMuted: (id) => id === voice.line.me ? voice.shareAudioMuted : !!voice.listenTo(id).screenMuted,
  toggleAudioMute: (id) => {
    if (id === voice.line.me) voice.setShareAudioMuted(!voice.shareAudioMuted)
    else voice.setListen(id, { ...voice.listenTo(id), screenMuted: !voice.listenTo(id).screenMuted })
  },
  getQualityLabel: (id) => qualityLabels.get(id) ?? '',
  isLive: (id) => isStreamerLive(id) && screensState.watching.includes(id),
  onChanged: () => {
    voice.setKeepScreenVisible(streamPopouts.keptVisibleIds())
    paint()
  },
  onBlocked: () => showNoticeToast(t.streamPopoutBlocked, 'info'),
})
function appendWatching(id: string): void {
  if (screensState.watching.includes(id)) return
  if (screensState.watching.length >= SCREENS_AT_ONCE) {
    const dropId = screensState.watching.find((one) => !streamPopouts.has(one)) ?? screensState.watching[0]
    if (dropId) {
      screensState.watching = screensState.watching.filter((one) => one !== dropId)
      streamPopouts.close(dropId)
    }
  }
  screensState.watching = [...screensState.watching, id]
}
export function popoutStream(id: string): void {
  void exitDocumentFullscreen()
  if (!screensState.watching.includes(id)) {
    appendWatching(id)
    dismissLiveToast(id)
    voice.watch(screensState.watching)
  }
  streamPopouts.open(id)
}
export function stopWatchingStream(id: string): void {
  streamPopouts.close(id)
  if (screensState.watching.includes(id)) {
    screensState.watching = screensState.watching.filter((one) => one !== id)
    paint()
  }
}
/** The stream put big by whoever watches it, the others small under it; '' for the grid. Never one's own preview. */
export let bigStream = ''
export function setBigStream(id: string): void {
  window.clearTimeout(tileClickWait)
  bigStream = bigStream === id ? '' : id
  paint()
}
/** A tile can be put big when it is someone else's screen and there is something else to put under it. */
const canPutBig = (tiles: number, mine: boolean): boolean => tiles > 1 && !mine
/** One click on a stream puts it big (or back to the grid), a double click puts it in full screen: the click waits for a
 *  second one before it acts. */
let tileClickWait = 0
export function setWatching(id: string | null, silent = false): void {
  const was = screensState.watching.slice()
  if (!id) {
    streamPopouts.closeAll()
    screensState.watching = []
  } else if (streamPopouts.has(id)) {
    streamPopouts.redock(id)
    return
  } else if (screensState.watching.includes(id)) {
    screensState.watching = screensState.watching.filter((one) => one !== id)
    streamPopouts.close(id)
  } else {
    appendWatching(id)
  }
  if (id && screensState.watching.includes(id)) dismissLiveToast(id)
  if (!silent && id && id !== voice.line.me && was.length !== screensState.watching.length) sound('tick')
  if (screensState.watching.some((one) => !streamPopouts.has(one))) {
    if (settingsControlsState.prefs) setPrefs(false)
    // A screen shared in a room is watched from the live room; in a conversation's call, from the conversation.
    if (!voice.call) {
      if (inboxState.tab === 'friends') { home.close(); inboxState.tab = 'community' }
      roomPeopleState.browseHall = false
      searchState.readRoom = null
    }
    inboxState.reading = false
  }
  paint()
}
document.addEventListener('fullscreenchange', () => paintScreen())
/** The faces of who is in the voice, small and round, top right of a stream in full screen; who talks lights up (the
 *  voices' loop, through .fs-dot). Built only while a screen is in full screen. */
function paintFullScreenDots(): { key: string; dots: () => HTMLElement[] } | null {
  if (!isTileFullscreen()) return null
  const people = voice.call
    ? (home.calls.get(voice.call) ?? []).map((one) => ({ id: one.id, name: personOf(one.id).name, picture: personOf(one.id).picture }))
    : voice.channel ? roomMembers(voice.channel).map((m) => { const isMe = m.id === net.me; const ap = isMe ? activeProfileForContext(false) : undefined; return { id: m.id, name: ap ? ap.name : m.name, picture: ap ? profileAvatarUrl(ap) : resolveAvatarUrl(m.avatar, 'server') } }) : []
  return {
    key: JSON.stringify([lang, people]),
    dots: () => people.map((one) => {
      const dot = make('i', 'fs-dot')
      dot.dataset.id = one.id
      dot.title = one.id === net.me || one.id === home.me ? t.you : one.name
      dot.append(face(one.name, one.picture, 'round'))
      return dot
    }),
  }
}

export function paintScreen(): void {
  const box = $('#screenview')
  const screens = voice.screens
  const cams = voice.cams
  // Keep watching while the streamer is live (including mid-switch on Wayland when the video restarts seamlessly).
  screensState.watching = screensState.watching.filter((id) => isStreamerLive(id))
  cameraState.pinnedCams = cameraState.pinnedCams.filter((id) => cams.has(id))
  // Only the screens on view are heard.
  voice.watch(screensState.watching)
  streamPopouts.sync()
  voice.setKeepScreenVisible(streamPopouts.keptVisibleIds())
  const dockedWatching = screensState.watching.filter((id) => !streamPopouts.has(id))
  const items: Array<{ kind: 'screen' | 'cam' | 'card'; id: string; video: HTMLVideoElement | null }> = [
    ...dockedWatching.map((id) => ({ kind: 'screen' as const, id, video: screens.get(id) ?? null })),
    ...cameraState.pinnedCams.map((id) => ({ kind: 'cam' as const, id, video: cams.get(id) ?? null })),
  ]
  // Beside what is watched in the main window, the other lives of the room stay a card, without their picture until clicked.
  if (items.length && voice.channel && !voice.call) {
    const others = roomMembers(voice.channel).filter((m) => (m.id === net.me ? voice.sharing : !!m.voice?.screen) && !screensState.watching.includes(m.id))
    items.push(...others.map((m) => ({ kind: 'card' as const, id: m.id, video: null })))
  }
  const streamSurfaceVisible = voice.call
    ? (inboxState.tab === 'friends' && !settingsControlsState.prefs)
    : (inboxState.tab === 'community' && !settingsControlsState.prefs && !roomPeopleState.browseHall && (!searchState.readRoom || searchState.readRoom === voice.channel) && !!voice.channel)
  win.classList.toggle('watching', items.length > 0 && streamSurfaceVisible)
  if (!items.length || !streamSurfaceVisible) {
    const mobFs = activeMobileFsTile()
    if (mobFs) mobFs.classList.remove(MOBILE_FS_CLASS)
    win.classList.remove('mobile-tile-fs')
  }
  if (items.length <= 1) {
    stageTileWeights.clear()
    stageRowWeights = []
  }
  if (bigStream && (!dockedWatching.includes(bigStream) || bigStream === voice.line.me || !canPutBig(items.length, false))) bigStream = ''
  box.classList.toggle('has-big', !!bigStream)
  box.dataset.count = String(items.length)
  const tiles = screenTiles(box)
  const same = tiles.length === items.length && tiles.every((tile, at) => {
    const it = items[at]!
    return tile.dataset.id === it.id && (tile.dataset.kind ?? 'screen') === it.kind && tile.querySelector('video') === it.video
  })
  if (!same) {
    // The tile in the page's own full screen (iOS) is made again: the new one stays so, or the tabs come back.
    // Someone's camera and their screen bear the same id: the kind tells them apart.
    const mobileFs = activeMobileFsTile()?.dataset
    const nextTiles = items.map(({ kind, id, video }) => {
      const mine = id === voice.line.me
      const tile = make('div', kind === 'cam' ? 'tile cam-tile' : kind === 'card' ? 'tile live-card' : 'tile')
      tile.dataset.id = id
      tile.dataset.kind = kind
      if (kind === 'card') {
        const member = net.members.get(id)
        const ava = make('i', 'live-card-ava')
        ava.style.backgroundImage = `url("${resolveAvatarUrl(member?.avatar, 'server', member?.name ?? '?')!}")`
        const pill = make('span', 'stage-live-pill')
        pill.append(make('i', 'stage-live-dot'), make('span', '', 'LIVE'))
        const go = make('button', 'b b-main b-sm')
        go.type = 'button'
        go.dataset.watch = id
        go.innerHTML = `${icon('eye')}<span></span>`
        go.lastElementChild!.textContent = mine ? t.showPreview : t.watchNowShort
        tile.append(pill, ava, make('b', 'live-card-who', mine ? t.youShare : member?.name ?? ''), make('small', 'live-card-count'), go)
        return tile
      }
      if (kind === 'cam') {
        const bar = make('div', 'tilebar')
        const who = make('b', 'who')
        who.append(make('span', 'who-name'), make('i', 'live cam-pill', 'CAM'))
        const camQ = make('button', 'b b-soft b-sm cam-q')
        camQ.dataset.feature = 'room.camera_resolution'
        camQ.type = 'button'
        camQ.hidden = !mine
        camQ.title = t.camQuality
        camQ.textContent = `${voice.settings.camQuality}p`
        camQ.addEventListener('click', (ev) => {
          ev.stopPropagation()
          const order: CamQuality[] = ['360', '720', '1080']
          const nextQ = order[(order.indexOf(voice.settings.camQuality) + 1) % order.length]!
          void voice.setSettings({ camQuality: nextQ })
        })
        const flip = make('button', 'b b-soft b-icon b-sm')
        flip.type = 'button'
        iconButton(flip, 'refresh-cw', t.camFlip)
        flip.hidden = !mine
        flip.addEventListener('click', (ev) => { ev.stopPropagation(); void voice.flipCamera() })
        const full = make('button', 'full b b-quiet b-icon b-sm')
        full.dataset.feature = 'room.camera_fullscreen'
        full.type = 'button'
        full.dataset.full = id
        const unpin = make('button', 'stop b b-quiet b-icon b-sm')
        unpin.type = 'button'
        iconButton(unpin, 'minimize-2', tr('Réduire', 'Grid'))
        unpin.addEventListener('click', (ev) => { ev.stopPropagation(); togglePinCam(id) })
        bar.append(who, camQ, make('em'), flip, full, unpin)
        if (video) {
          video.classList.toggle('mirrored', mine && voice.settings.camMirror && voice.facing === 'user')
          tile.append(video, bar)
        } else {
          tile.append(bar)
        }
        return tile
      }
      const hear = make('button', 'hear b b-soft b-icon b-sm')
      hear.type = 'button'
      hear.dataset.hear = id
      const quality = make('button', 'quality b b-soft b-sm')
      quality.type = 'button'
      quality.dataset.quality = id
      quality.title = t.screenQuality
      quality.setAttribute('aria-haspopup', 'menu')
      quality.append(make('span', 'q-lbl', t.screenQuality))
      quality.insertAdjacentHTML('beforeend', icon('chevron-down'))
      const sw = make('button', 'switchshare b b-soft b-sm')
      sw.type = 'button'
      sw.dataset.switchshare = id
      sw.title = t.shareSwitch
      sw.innerHTML = icon('app-window')
      sw.append(make('span', '', t.shareSwitchShort))
      sw.hidden = !mine
      const level = make('input', 'level') as HTMLInputElement
      level.type = 'range'; level.min = '0'; level.max = '200'
      level.title = t.screenVolume
      level.setAttribute('aria-label', t.screenVolume)
      const initVol = Math.round((voice.listenTo(id).screenVolume ?? 1) * 100)
      level.value = String(initVol)
      level.style.setProperty('--fill', `${Math.round((initVol / 200) * 100)}%`)
      const levelPct = make('span', 'level-pct', `${initVol}%`)
      level.addEventListener('input', () => {
        const pct = Number(level.value)
        level.style.setProperty('--fill', `${Math.round((pct / 200) * 100)}%`)
        levelPct.textContent = `${pct}%`
        voice.setListen(id, { ...voice.listenTo(id), screenVolume: pct / 100 })
      })
      level.hidden = mine
      levelPct.hidden = mine
      const pop = make('button', 'popout b b-quiet b-icon b-sm')
      pop.type = 'button'
      pop.dataset.popout = id
      pop.title = t.streamPopout
      pop.setAttribute('aria-label', t.streamPopout)
      pop.innerHTML = icon('external-link')
      pop.hidden = thumb
      const pip = make('button', 'pip b b-quiet b-icon b-sm')
      pip.type = 'button'
      pip.dataset.pip = id
      pip.title = t.streamPip
      pip.setAttribute('aria-label', t.streamPip)
      pip.innerHTML = icon('picture-in-picture-2')
      pip.hidden = thumb || !document.pictureInPictureEnabled
      const clip = make('button', 'clipit b b-quiet b-icon b-sm')
      clip.type = 'button'
      clip.dataset.clipit = id
      clip.title = tr('Faire un clip', 'Make a clip')
      clip.setAttribute('aria-label', clip.title)
      clip.innerHTML = icon('scissors')
      clip.hidden = thumb || !recorder.state.supported
      const full = make('button', 'full b b-quiet b-icon b-sm')
      full.type = 'button'
      full.dataset.full = id
      const big = make('button', 'putbig b b-soft b-sm')
      big.type = 'button'
      big.dataset.big = id
      const stop = make('button', mine ? 'stop hideprev b b-quiet b-icon b-sm' : 'stop b b-quiet b-icon b-sm')
      stop.type = 'button'
      stop.dataset.watch = id
      stop.title = mine ? t.hidePreview : t.stopWatching
      stop.setAttribute('aria-label', stop.title)
      stop.innerHTML = icon(mine ? 'eye-off' : 'x')
      const endShare = make('button', 'endshare b b-danger b-icon b-sm')
      endShare.type = 'button'
      endShare.dataset.unshare = '1'
      endShare.title = t.unshare
      endShare.setAttribute('aria-label', t.unshare)
      endShare.innerHTML = icon('screen-share-off')
      endShare.hidden = !mine
      const bar = make('div', 'tilebar')
      const who = make('b', 'who')
      who.append(make('span', 'who-name'), make('i', 'live', 'LIVE'), make('small', 'source'), make('small', 'viewers'))
      bar.append(who, quality, sw, make('em'), level, levelPct, hear, clip, pip, pop, big, full, stop, endShare)
      const stateOverlay = make('div', 'coming')
      const pill = make('div', 'coming-pill')
      pill.append(make('i', 'coming-dot'), make('span', '', t.shareConnecting))
      stateOverlay.append(pill)
      const dots = make('div', 'fs-dots')
      if (video) tile.append(video, stateOverlay, dots, bar)
      else tile.append(stateOverlay, dots, bar)
      return tile
    })
    syncStageGridLayout(box, nextTiles, true)
    const stillFs = mobileFs ? screenTiles(box).find((one) => one.dataset.id === mobileFs.id && one.dataset.kind === mobileFs.kind && one.dataset.kind !== 'card') : undefined
    stillFs?.classList.add(MOBILE_FS_CLASS)
    if (mobileFs && !stillFs) win.classList.remove('mobile-tile-fs')
    tickQuality()
  } else {
    syncStageGridLayout(box, tiles, false)
  }
  const activeTiles = screenTiles(box)
  const fsDots = paintFullScreenDots()
  for (const tile of activeTiles) {
    const id = tile.dataset.id!
    const mine = id === voice.line.me
    if (tile.dataset.kind === 'card') {
      const count = tile.querySelector<HTMLElement>('.live-card-count')!
      const said = t.watchersCount(voice.viewersOf(id).length)
      if (count.textContent !== said) count.textContent = said
      continue
    }
    const fs = tile.querySelector<HTMLElement>('.fs-dots')
    if (fs && fsDots && fs.dataset.key !== fsDots.key) { fs.dataset.key = fsDots.key; fs.replaceChildren(...fsDots.dots()) }
    tile.classList.toggle('big', tile.dataset.id === bigStream && tile.dataset.kind === 'screen')
    const big = tile.querySelector<HTMLElement>('.putbig')
    if (big) {
      const on = bigStream === id
      big.hidden = !canPutBig(activeTiles.length, mine)
      const bigKey = `${on}|${lang}`
      if (big.dataset.on !== bigKey) {
        big.dataset.on = bigKey
        big.classList.toggle('on', on)
        big.textContent = on ? t.streamGrid : t.streamBig
        big.setAttribute('aria-pressed', String(on))
      }
    }
    const isCam = tile.dataset.kind === 'cam'
    const video = tile.querySelector('video')
    const whoName = voice.call ? personOf(id).name : net.members.get(id)?.name ?? ''
    const whoEl = tile.querySelector('.who .who-name')!
    if (whoEl.textContent !== whoName) whoEl.textContent = whoName
    const full = tile.querySelector<HTMLElement>('.full')!
    const whole = isTileFullscreen(tile)
    const wholeKey = `${whole}|${lang}`
    if (full.dataset.whole !== wholeKey) {
      full.dataset.whole = wholeKey
      full.title = whole ? t.fullScreenLeave : t.fullScreen
      full.setAttribute('aria-label', full.title)
      full.innerHTML = icon(whole ? 'minimize-2' : 'maximize-2')
    }
    if (isCam) {
      if (video) video.classList.toggle('mirrored', mine && voice.settings.camMirror && voice.facing === 'user')
      const camQ = tile.querySelector<HTMLButtonElement>('.cam-q')
      if (camQ) camQ.textContent = `${voice.settings.camQuality}p`
      continue
    }
    const busySwitch = mine && voice.switching
    tile.classList.toggle('switching', busySwitch)
    const coming = tile.querySelector<HTMLElement>('.coming')
    if (coming) {
      // Until the first picture of someone else's screen; one that played keeps its size, still or paused.
      coming.hidden = !!video && (mine || video.videoWidth > 0) && !busySwitch
      const label = coming.querySelector('span')
      if (label) label.textContent = busySwitch ? t.shareSwitching : t.shareConnecting
    }
    // Who watches this screen: an eye and how many, their names on hover, the desktop app's watchers too.
    const seen = tile.querySelector<HTMLElement>('.who .viewers')
    if (seen) {
      const ids = voice.viewersOf(id)
      const names = ids.map((one) => (one === voice.line.me ? t.you : (voice.call ? personOf(one).name : net.members.get(one)?.name) || voice.livePeers.get(one)?.name || '?'))
      const seenKey = `${lang}|${names.join('\n')}`
      if (seen.dataset.key !== seenKey) {
        seen.dataset.key = seenKey
        seen.hidden = !ids.length
        seen.innerHTML = `${icon('eye')}<span></span>`
        seen.lastElementChild!.textContent = String(ids.length)
        seen.title = t.streamViewers(names)
        seen.setAttribute('aria-label', seen.title)
      }
    }
    const src = tile.querySelector<HTMLElement>('.who .source')
    if (src) {
      const nextSrc = mine ? voice.shareLabel : ''
      src.textContent = nextSrc
      src.hidden = !nextSrc
    }
    const sw = tile.querySelector<HTMLButtonElement>('.switchshare')
    if (sw) {
      sw.hidden = !mine
      sw.disabled = busySwitch
      sw.classList.toggle('busy', busySwitch)
      sw.title = busySwitch ? t.shareSwitching : t.shareSwitch
      sw.setAttribute('aria-label', sw.title)
      const label = sw.querySelector('span')
      const swText = busySwitch ? t.shareSwitching : t.shareSwitchShort
      if (label && label.textContent !== swText) label.textContent = swText
    }
    const endShare = tile.querySelector<HTMLButtonElement>('.endshare')
    if (endShare) endShare.hidden = !mine
    const clipBtn = tile.querySelector<HTMLButtonElement>('.clipit')
    if (clipBtn) {
      const armed = recorder.state.videoClipsActive
      clipBtn.classList.toggle('armed', armed)
      const nextTitle = armed
        ? tr('Faire un clip (tampon vidéo actif)', 'Make a clip (video buffer active)')
        : tr('Faire un clip', 'Make a clip')
      if (clipBtn.title !== nextTitle) {
        clipBtn.title = nextTitle
        clipBtn.setAttribute('aria-label', nextTitle)
      }
    }
    const pip = tile.querySelector<HTMLButtonElement>('.pip')
    if (pip) {
      const pipOn = streamPopouts.inPip(id)
      pip.hidden = thumb || !document.pictureInPictureEnabled || !video
      pip.classList.toggle('on', pipOn)
      pip.title = pipOn ? t.streamPipExit : t.streamPip
      pip.setAttribute('aria-label', pip.title)
      pip.setAttribute('aria-pressed', String(pipOn))
    }
    const hear = tile.querySelector<HTMLButtonElement>('.hear')!
    const hasSound = mine ? voice.sharingAudio : voice.screenSound(id)
    hear.hidden = !hasSound
    const levelEl = tile.querySelector<HTMLInputElement>('.level')
    const levelPctEl = tile.querySelector<HTMLElement>('.level-pct')
    if (levelEl) {
      levelEl.hidden = mine || !hasSound
      if (!mine && document.activeElement !== levelEl) {
        const curPct = Math.round((voice.listenTo(id).screenVolume ?? 1) * 100)
        if (levelEl.value !== String(curPct)) {
          levelEl.value = String(curPct)
          levelEl.style.setProperty('--fill', `${Math.round((curPct / 200) * 100)}%`)
        }
        if (levelPctEl) levelPctEl.textContent = `${curPct}%`
      }
    }
    if (levelPctEl) levelPctEl.hidden = mine || !hasSound
    const cut = mine ? voice.shareAudioMuted : !!voice.listenTo(id).screenMuted
    const hearKey = `${mine ? 'm' : 'p'}:${cut}`
    if (hear.dataset.cut === hearKey) continue
    hear.dataset.cut = hearKey
    hear.classList.toggle('cut', cut)
    hear.title = mine ? (cut ? t.myScreenSoundOn : t.myScreenSoundOff) : (cut ? t.screenSoundOn : t.screenSoundOff)
    hear.setAttribute('aria-label', hear.title)
    hear.setAttribute('aria-pressed', String(cut))
    hear.innerHTML = icon(cut ? 'volume-x' : 'volume-2')
  }
  paintInAppPip(streamSurfaceVisible)
}

interface InAppPipSource {
  key: string
  id: string
  kind: 'screen' | 'cam'
  mine: boolean
  name: string
  stream: MediaStream
}

function returnToActiveVoiceStage(): void {
  coreState.inAppPipDismissedKey = ''
  if (voice.call) { openDm(voice.call); return }
  if (!voice.channel) return
  if (voiceAway() && voiceNet.base) {
    openSpace(voiceNet.base)
  }
  roomPeopleState.browseHall = false
  searchState.readRoom = null
  setTab('community')
}

function activeInAppPipSource(): InAppPipSource | null {
  if (!voice.channel && !voice.call) return null
  const nameOf = (id: string): string => (
    id === voice.line.me
      ? t.youShare
      : (voice.call ? personOf(id).name : (net.members.get(id)?.name ?? voice.livePeers.get(id)?.name ?? ''))
  )
  // 1. Prefer focused or first watched remote screen share not popped out.
  const remoteOrdered = bigStream && screensState.watching.includes(bigStream) && bigStream !== voice.line.me
    ? [bigStream, ...screensState.watching.filter((w) => w !== bigStream)]
    : screensState.watching
  for (const id of remoteOrdered) {
    if (id === voice.line.me || streamPopouts.has(id)) continue
    const stream = voice.screenStream(id)
    if (stream) return { key: `screen:${id}`, id, kind: 'screen', mine: false, name: nameOf(id), stream }
  }
  // 2. Own screen share if active & not popped out.
  if (voice.sharing && voice.line.me && !streamPopouts.has(voice.line.me)) {
    const stream = voice.screenStream(voice.line.me)
    if (stream) return { key: `screen:${voice.line.me}`, id: voice.line.me, kind: 'screen', mine: true, name: nameOf(voice.line.me), stream }
  }
  // 3. Remote camera (prefer pinned remote camera).
  const camOrder = [...cameraState.pinnedCams, ...voice.cams.keys()]
  for (const id of camOrder) {
    if (id === voice.line.me) continue
    const vid = voice.cams.get(id)
    if (vid?.srcObject instanceof MediaStream) {
      return { key: `cam:${id}`, id, kind: 'cam', mine: false, name: nameOf(id), stream: vid.srcObject }
    }
  }
  return null
}

function paintInAppPip(streamSurfaceVisible: boolean): void {
  const viewingStage = streamSurfaceVisible && (voice.call ? conversation() === voice.call : !voiceAway())
  const src = activeInAppPipSource()
  if (viewingStage || !src || (coreState.inAppPipDismissedKey && coreState.inAppPipDismissedKey !== src.key)) {
    coreState.inAppPipDismissedKey = ''
  }
  const shouldShow = !viewingStage && !!src && coreState.inAppPipDismissedKey !== src.key && !isTileFullscreen()
  let el = document.getElementById('inapp-pip') as HTMLElement | null
  if (!shouldShow || !src) {
    if (el) {
      const v = el.querySelector<HTMLVideoElement>('video')
      if (v) v.srcObject = null
      el.remove()
    }
    return
  }
  if (!el) {
    el = make('div', 'inapp-pip')
    el.id = 'inapp-pip'
    el.setAttribute('role', 'region')
    el.setAttribute('aria-label', t.pipReturn)
    const vid = make('video', 'inapp-pip-video') as HTMLVideoElement
    vid.autoplay = true
    vid.playsInline = true
    vid.muted = true
    const badge = make('div', 'inapp-pip-badge')
    badge.append(make('i', 'inapp-pip-dot'), make('span', 'inapp-pip-name'))
    const overlay = make('div', 'inapp-pip-overlay')
    const topActs = make('div', 'inapp-pip-top')
    const muteBtn = make('button', 'inapp-pip-btn inapp-pip-mute')
    muteBtn.type = 'button'
    const closeBtn = make('button', 'inapp-pip-btn inapp-pip-close')
    closeBtn.type = 'button'
    closeBtn.innerHTML = icon('x')
    topActs.append(muteBtn, closeBtn)
    const ret = make('div', 'inapp-pip-return')
    ret.innerHTML = `${icon('maximize-2')}<span></span>`
    overlay.append(topActs, ret)
    el.append(vid, badge, overlay)

    enablePipDrag(el, returnToActiveVoiceStage)
    muteBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      const cur = activeInAppPipSource()
      if (!cur) return
      if (cur.kind === 'screen') {
        if (cur.mine) voice.setShareAudioMuted(!voice.shareAudioMuted)
        else voice.setListen(cur.id, { ...voice.listenTo(cur.id), screenMuted: !voice.listenTo(cur.id).screenMuted })
      } else {
        voice.setListen(cur.id, { ...voice.listenTo(cur.id), muted: !voice.listenTo(cur.id).muted })
      }
      paint()
    })
    closeBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      const cur = activeInAppPipSource()
      if (cur) coreState.inAppPipDismissedKey = cur.key
      paint()
    })
    win.append(el)
  }
  const vid = el.querySelector<HTMLVideoElement>('.inapp-pip-video')!
  if (vid.srcObject !== src.stream) {
    vid.srcObject = src.stream
    void vid.play().catch(() => undefined)
  }
  const dot = el.querySelector<HTMLElement>('.inapp-pip-dot')!
  dot.classList.toggle('is-cam', src.kind === 'cam')
  el.querySelector<HTMLElement>('.inapp-pip-name')!.textContent = src.name
  const isMuted = src.kind === 'screen'
    ? (src.mine ? voice.shareAudioMuted : !!voice.listenTo(src.id).screenMuted)
    : !!voice.listenTo(src.id).muted
  const muteBtn = el.querySelector<HTMLButtonElement>('.inapp-pip-mute')!
  muteBtn.classList.toggle('muted', isMuted)
  muteBtn.title = isMuted ? t.pipUnmute : t.pipMute
  muteBtn.setAttribute('aria-label', muteBtn.title)
  muteBtn.setAttribute('aria-pressed', String(isMuted))
  muteBtn.innerHTML = icon(isMuted ? 'volume-x' : 'volume-2')
  const closeBtn = el.querySelector<HTMLButtonElement>('.inapp-pip-close')!
  closeBtn.title = t.pipDismiss
  closeBtn.setAttribute('aria-label', t.pipDismiss)
  const retSpan = el.querySelector<HTMLElement>('.inapp-pip-return span')
  if (retSpan) retSpan.textContent = t.pipReturn
  el.classList.toggle('above-composer', inboxState.tab === 'community' || inboxState.tab === 'friends')
}
/** Each screen on view as it really is: what arrives here, or for one's own what goes out, read again every second. */
let qualityTimer = 0
function tickQuality(): void {
  const tiles = screenTiles($('#screenview')).filter((tile) => tile.dataset.kind !== 'card')
  const popped = streamPopouts.poppedIds()
  if (!tiles.length && !popped.length) { clearTimeout(qualityTimer); qualityTimer = 0; return }
  clearTimeout(qualityTimer)
  qualityTimer = window.setTimeout(tickQuality, 1000)
  const seenIds = new Set<string>()
  for (const tile of tiles) {
    if (tile.dataset.kind === 'cam') continue
    const id = tile.dataset.id!
    seenIds.add(id)
    const mine = id === voice.line.me
    // The upload no longer holds what goes out: a word on one's own tile, the choice stays.
    if (mine) void voice.screenTighter().then((better) => {
      let note = tile.querySelector<HTMLElement>('.tile-tighter')
      if (!better) { note?.remove(); return }
      if (!note) { note = make('div', 'tile-tighter'); tile.append(note) }
      const text = t.screenTighter(better)
      if (note.textContent !== text) note.textContent = text
    })
    void (mine ? voice.screenSent() : voice.screenSeen(id)).then((now) => {
      if (!now?.height || !tile.isConnected) return
      const width = 'width' in now ? now.width : 0
      tile.dataset.now = (mine ? t.screenGoes : t.screenGot)(width, now.height, now.fps, now.mbps)
      const label = now.fps > 0 ? `${now.height}p${now.fps}` : `${now.height}p`
      qualityLabels.set(id, label)
      const button = tile.querySelector<HTMLElement>('.quality .q-lbl') ?? tile.querySelector<HTMLElement>('.quality')
      if (button && button.textContent !== label) button.textContent = label
      // In amber when it drops: under 720p or under 25 images a second.
      tile.querySelector('.quality')?.classList.toggle('low', now.height < 720 || (now.fps > 0 && now.fps < 25))
    })
  }
  for (const id of popped) {
    if (seenIds.has(id)) continue
    const mine = id === voice.line.me
    void (mine ? voice.screenSent() : voice.screenSeen(id)).then((now) => {
      if (!now?.height) return
      const label = now.fps > 0 ? `${now.height}p${now.fps}` : `${now.height}p`
      if (qualityLabels.get(id) !== label) {
        qualityLabels.set(id, label)
        streamPopouts.sync()
      }
    })
  }
}
export function triggerSwitchShare(): void {
  if (voice.switching) return
  const go = (): void => {
    void voice.switchShare().then((swapped) => {
      if (swapped && voice.sharing) {
        sound('shareSwitch')
        if (voice.line.me && !screensState.watching.includes(voice.line.me)) setWatching(voice.line.me, true)
      }
    }).catch((error) => console.warn('[share:switch]', error))
  }
  if (currentFullscreenElement()) void exitDocumentFullscreen().then(go)
  else go()
}
/** The layers someone's screen goes out in, as they announced them (smallest first); none from an older app. */
function screenLayersOf(id: string): { height: number; fps: number }[] {
  const raw = voice.call ? home.calls.get(voice.call)?.find((one) => one.id === id)?.layers : net.members.get(id)?.voice?.layers
  return readLayers(raw)
}
/** What a viewer may watch of someone's screen: « Auto » and each layer really sent, under who sends at most what.
 *  An app that does not say its layers offers « Auto » and its whole picture. */
export function viewerQualityItems(id: string): HTMLElement[] {
  const layers = screenLayersOf(id)
  const top = layers[layers.length - 1]
  const name = voice.call ? personOf(id).name : net.members.get(id)?.name ?? ''
  const now = voice.screenView(id)
  const held = now !== 'auto' && (layers.length ? layers.some((one) => one.height === now) : now === 0)
  return [
    menu.section(top ? t.viewSends(name, layerLabel(top)) : t.screenQuality),
    menu.item({ label: t.viewAuto, checked: !held, run: () => voice.setScreenView(id, 'auto') }),
    ...(layers.length
      ? [...layers].reverse().map((layer) => menu.item({ label: layerLabel(layer), checked: now === layer.height, run: () => voice.setScreenView(id, layer.height, layers) }))
      : [menu.item({ label: t.viewSource, checked: now === 0, run: () => voice.setScreenView(id, 0) })]),
  ]
}
/** The streamer's own quality, as in the native app: the size (1440p only from a source that tall) and the images a second. */
export function streamerQualityItems(): HTMLElement[] {
  const now = voice.screenChoice()
  // « Recommandé »: what the upload and the encoder hold, picked while nothing is chosen; a choice is kept.
  const fit = voice.screenRecommended()
  void voice.measureUpload()
  return [
    menu.section(t.screenSize),
    ...voice.screenSizes().map((size) => menu.item({ label: size === fit.size ? t.screenRecommended(sizeLabel(size)) : sizeLabel(size), checked: now.size === size, run: () => void voice.setSettings({ screenSize: size }) })),
    menu.section(t.screenFps),
    ...SCREEN_FPS.map((fps) => menu.item({ label: fps === fit.fps ? t.screenRecommended(t.screenFpsN(fps)) : t.screenFpsN(fps), checked: now.fps === fps, run: () => void voice.setSettings({ screenFps: fps }) })),
  ]
}
export function qualityMenu(button: HTMLElement): void {
  const id = button.dataset.quality!
  const tile = button.closest<HTMLElement>('.tile')
  menu.openFrom(button, (box) => {
    const now = tile?.dataset.now
    if (now) box.append(menu.note(now, 'menuhead'))
    if (id === voice.line.me) {
      box.append(
        menu.item({ icon: 'app-window', label: t.shareSwitch, run: () => void triggerSwitchShare() }),
        ...streamerQualityItems(),
      )
    } else {
      box.append(...viewerQualityItems(id))
    }
  }, { tag: `quality:${id}`, preferAbove: true, dataset: { quality: id }, ariaLabel: t.screenQuality })
}
$('#screenview').addEventListener('click', (event) => {
  const target = event.target as Element | null
  if (!target || target.closest('.tilebar, .fs-dots, .coming, .tile-tighter, .stage-split') || target.closest('button') || target.closest('input') || target.closest('textarea')) return
  const tile = target.closest<HTMLElement>('.tile')
  // In full screen, clicking the black area around the picture (outside the video element or inside its
  // object-fit: contain letterbox/pillarbox bars) leaves full screen.
  if (isTileFullscreen(tile)) {
    const video = target.closest<HTMLVideoElement>('video')
    const isContain = video ? getComputedStyle(video).objectFit === 'contain' : false
    const inBlackArea = !video || (isContain && isClickInVideoLetterbox(
      video.getBoundingClientRect(),
      video.videoWidth,
      video.videoHeight,
      event.clientX,
      event.clientY,
    ))
    if (inBlackArea) { exitTileFullscreen(); return }
  }
  if (document.fullscreenElement) return
  window.clearTimeout(tileClickWait)
  if (!tile || tile.dataset.kind !== 'screen' || event.detail > 1) return
  const id = tile.dataset.id!
  const box = $('#screenview')
  // Clicked again on the stream already big: back to the grid; on another one, it goes big.
  if (bigStream !== id && !canPutBig(screenTiles(box).length, id === voice.line.me)) return
  tileClickWait = window.setTimeout(() => setBigStream(id), 250)
})
$('#screenview').addEventListener('dblclick', (event) => {
  const target = event.target as Element | null
  if (!target || target.closest('.tilebar, .fs-dots, .stage-split') || target.closest('button') || target.closest('input')) return
  window.clearTimeout(tileClickWait)
  const one = target.closest<HTMLElement>('.tile') ?? $('#screenview')
  toggleTileFullscreen(one)
})
/** Sharing starts: the browser's own chooser opens at once (its « share audio » box decides the sound), and one's own
 *  screen opens on view as it goes out. Sound and quality are then set from the tile. */
export function startShare(): void {
  void voice.share().then(() => {
    if (!voice.sharing) return
    reportTelemetry('feat_screen_share', voice.call ? 'dm' : 'room')
    if (voice.line.me && !screensState.watching.includes(voice.line.me)) setWatching(voice.line.me, true)
  }).catch((error) => console.warn('[share]', error))
}
